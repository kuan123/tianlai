// Codex CLI 运行时后端（codex runtime）。
//
// spawn `codex app-server --listen stdio://`，走 JSON-RPC 2.0 over stdio
//（tianlai 是 client，codex app-server 是 server），把 codex 通知归一化为
// Claude Agent SDK 的事件形状，喂 coworkRunner.handleClaudeEvent。
//
// 协议（对照 multica server/pkg/agent/codex.go + codex app-server generate-ts）：
//   1. 首轮（冷启动）：spawn codex app-server → request initialize → notify initialized
//      → request thread/start（或 thread/resume 续接）→ 拿 threadID
//      - systemPrompt 经 developerInstructions 注入（实测 codex 0.147.0 生效）
//   2. 每轮（含首轮）：request turn/start {threadId, input, effort} → 等通知
//   3. 收通知循环直至 turn/completed
//   4. 审批：item/commandExecution/requestApproval 等 server request -> canUseTool -> respond
//
// 进程保活：子进程首轮 execute() 时 spawn，后续 execute() 复用同一进程 + 同一 thread
//（跳过 spawn + initialize + thread/start，省 ~2-4s），由 dispose() 清理。
//
// 归一化映射（codex 通知 -> Claude SDK 事件，handleClaudeEvent 已消费）：
//   - thread/started -> system {subtype:init, session_id}
//   - item/agentMessage/delta -> stream_event content_block_delta(text_delta)
//   - item/reasoning/summaryTextDelta -> stream_event content_block_delta(thinking_delta)
//   - item/completed + agentMessage -> assistant 事件
//   - item/started + commandExecution -> assistant 事件含 tool_use 块
//   - item/completed + commandExecution -> user 事件含 tool_result 块
//   - turn/completed -> result 事件（带 usage）

import { spawn, type ChildProcess } from 'child_process';
import os from 'os';
import path from 'path';
import { coworkLog } from '../coworkLogger';
import { getEnhancedEnvWithTmpdir } from '../coworkUtil';
import { getCodexCliPath } from './cliPath';
import type { NormalizedEvent, RuntimeBackend, RuntimeExecOptions } from './types';

const STDERR_TAIL_MAX_CHARS = 24_000;
const HANDSHAKE_TIMEOUT_MS = 60_000;
const TURN_TIMEOUT_MS = 1_200_000;

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  method: string;
}

/**
 * Per-turn mutable context. The shared stdio json-rpc pipeline feeds responses
 * and notifications to the current turn; the turn context provides the turn-
 * specific abort signal, permission gate, and event queue.
 */
interface CodexTurnContext {
  abortController: AbortController;
  canUseTool: RuntimeExecOptions['canUseTool'];
  stopRequested: () => boolean;
  queue: (NormalizedEvent | null)[];
  waiter: ((e: NormalizedEvent | null) => void) | null;
}

/**
 * Long-lived state for a spawned codex app-server process.
 */
interface CodexProcess {
  child: ChildProcess;
  writeMsg: (obj: unknown) => void;
  nextId: number;
  pending: Map<number, PendingRpc>;
  /** True when the process exited unexpectedly. */
  dead: boolean;
  /** The thread id from the first thread/start or thread/resume. */
  threadId: string;
  /** Set to true after the first turn/start succeeds, so subsequent turns skip thread/start. */
  threadReady: boolean;
}

/**
 * For extracting the thread id from thread/start or thread/resume results.
 */
function extractThreadId(result: Record<string, unknown> | undefined): string {
  if (!result) return '';
  const thread = result.thread as Record<string, unknown> | undefined;
  if (thread && typeof thread.id === 'string') return thread.id;
  if (typeof result.threadId === 'string') return result.threadId;
  if (typeof result.id === 'string') return result.id;
  return '';
}

export class CodexBackend implements RuntimeBackend {
  readonly kind = 'codex' as const;

  private proc: CodexProcess | null = null;
  private currentTurn: CodexTurnContext | null = null;
  private lastAgentText = '';
  private usage: Record<string, unknown> | undefined;

  dispose(): void {
    this.detachTurn();
    if (this.proc && !this.proc.child.killed) {
      try { this.proc.child.stdin?.end(); } catch { /* ignore */ }
      try { this.proc.child.kill(); } catch { /* ignore */ }
    }
    this.proc = null;
  }

  private detachTurn(): void {
    if (!this.currentTurn) return;
    const t = this.currentTurn;
    if (t.waiter) {
      t.waiter(null);
      t.waiter = null;
    }
    this.currentTurn = null;
  }

  // ---- notification normalization (stateless pure functions, called from the shared stdout handler) ----

  private handleNotificationStatic(
    method: string,
    params: Record<string, unknown>,
    turn: CodexTurnContext,
    proc: CodexProcess,
  ): void {
    const notifThreadId = typeof params.threadId === 'string' ? params.threadId : '';
    if (proc.threadId && notifThreadId && notifThreadId !== proc.threadId) return;

    if (method === 'thread/started') {
      const thread = params.thread as Record<string, unknown> | undefined;
      const tid = thread && typeof thread.id === 'string' ? thread.id : '';
      if (tid) proc.threadId = tid;
      this.enqueue(turn, { type: 'system', subtype: 'init', session_id: proc.threadId });
      return;
    }
    if (method === 'turn/completed') {
      const turnParam = params.turn as Record<string, unknown> | undefined;
      const status = String(turnParam?.status ?? 'completed');
      const turnFailed = status === 'failed';
      const turnErr = turnParam?.error as Record<string, unknown> | undefined;
      const turnError = typeof turnErr?.message === 'string' ? turnErr.message : (turnFailed ? 'codex turn failed' : '');
      this.enqueue(turn, {
        type: 'result',
        subtype: status === 'completed' ? 'success' : 'error',
        result: this.lastAgentText,
        usage: this.usage,
        ...(turnError ? { errors: [turnError] } : {}),
      });
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      const tu = params.tokenUsage as Record<string, unknown> | undefined;
      const total = tu?.total as Record<string, unknown> | undefined;
      if (total) {
        this.usage = {
          input_tokens: total.inputTokens,
          output_tokens: total.outputTokens,
          cache_read_input_tokens: total.cachedInputTokens,
          cache_creation_input_tokens: total.cacheWriteInputTokens,
        };
      }
      return;
    }
    if (method === 'error') {
      const errObj = params.error as Record<string, unknown> | undefined;
      const errMsg = typeof errObj?.message === 'string'
        ? errObj.message
        : (typeof params.message === 'string' ? params.message : '');
      const willRetry = params.willRetry === true;
      if (errMsg && !willRetry) {
        this.enqueue(turn, {
          type: 'result',
          subtype: 'error',
          result: this.lastAgentText,
          errors: [String(errMsg)],
        });
      }
      return;
    }
    if (method === 'item/agentMessage/delta') {
      const delta = typeof params.delta === 'string' ? params.delta : '';
      if (delta) {
        this.enqueue(turn, {
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: delta } },
        });
      }
      return;
    }
    if (method === 'item/reasoning/summaryTextDelta') {
      const delta = typeof params.delta === 'string' ? params.delta : '';
      if (delta) {
        this.enqueue(turn, {
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: delta } },
        });
      }
      return;
    }
    if (method.startsWith('item/')) {
      this.handleItemNotification(method, params, turn);
    }
  }

  private handleItemNotification(
    method: string,
    params: Record<string, unknown>,
    turn: CodexTurnContext,
  ): void {
    const item = params.item as Record<string, unknown> | undefined;
    if (!item) return;
    const itemType = String(item.type ?? '');
    const itemId = typeof item.id === 'string' ? item.id : '';

    if (method === 'item/started' && itemType === 'commandExecution') {
      const command = typeof item.command === 'string' ? item.command : '';
      this.enqueue(turn, {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: itemId, name: 'Bash', input: { command } }],
        },
      });
      return;
    }
    if (method === 'item/completed' && itemType === 'commandExecution') {
      const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '';
      const status = String(item.status ?? 'completed');
      this.enqueue(turn, {
        type: 'user',
        message: {
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: itemId,
            content: output,
            is_error: status === 'failed' || status === 'declined',
          }],
        },
      });
      return;
    }
    if (method === 'item/completed' && itemType === 'agentMessage') {
      const text = typeof item.text === 'string' ? item.text : '';
      if (text) this.lastAgentText = text;
      this.enqueue(turn, {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text }] },
      });
      return;
    }
    if (method === 'item/started' && itemType === 'fileChange') {
      this.enqueue(turn, {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: itemId, name: 'Write', input: {} }],
        },
      });
      return;
    }
    if (method === 'item/completed' && itemType === 'fileChange') {
      const status = String(item.status ?? 'completed');
      this.enqueue(turn, {
        type: 'user',
        message: {
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: itemId,
            content: `file change: ${status}`,
            is_error: status === 'failed',
          }],
        },
      });
    }
  }

  private enqueue(turn: CodexTurnContext, e: NormalizedEvent): void {
    if (turn.waiter) {
      const w = turn.waiter;
      turn.waiter = null;
      w(e);
    } else {
      turn.queue.push(e);
    }
  }

  // ---- execute ----

  async *execute(opts: RuntimeExecOptions): AsyncIterable<NormalizedEvent> {
    const { cwd, systemPrompt, prompt, imageAttachments, thinkingLevel, serviceTier } = opts;
    const stopRequested = () =>
      (opts.isStopRequested?.() ?? opts.abortController.signal.aborted) || opts.abortController.signal.aborted;
    if (stopRequested()) return;

    const turn: CodexTurnContext = {
      abortController: opts.abortController,
      canUseTool: opts.canUseTool,
      stopRequested,
      queue: [],
      waiter: null,
    };
    this.currentTurn = turn;

    // ---- Ensure process is running ----
    if (!this.proc || this.proc.dead) {
      if (this.proc) this.dispose();

      const codexBin = await getCodexCliPath();
      if (!codexBin) {
        throw new Error(
          'codex CLI 未在 PATH 找到（也未设 TIANLAI_CODEX_PATH）。请安装 codex 或设置 TIANLAI_CODEX_PATH 指向 codex 可执行文件。',
        );
      }

      const baseEnv = await getEnhancedEnvWithTmpdir(cwd, 'local');
      const env: NodeJS.ProcessEnv = { ...baseEnv } as NodeJS.ProcessEnv;

      const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(codexBin);
      const child: ChildProcess = spawn(
        codexBin,
        ['app-server', '--listen', 'stdio://'],
        { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: needsShell },
      );

      const proc: CodexProcess = {
        child,
        writeMsg: (obj: unknown) => {
          try { child.stdin?.write(JSON.stringify(obj) + '\n'); } catch { /* ignore */ }
        },
        nextId: 0,
        pending: new Map(),
        dead: false,
        threadId: '',
        threadReady: false,
      };
      this.proc = proc;

      // ---- Shared stdout: JSON-RPC dispatch (routes to current turn) ----
      let stdoutBuf = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString();
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line.trim()) continue;
          let raw: Record<string, unknown>;
          try {
            raw = JSON.parse(line) as Record<string, unknown>;
          } catch {
            coworkLog('WARN', 'CodexProcess', `non-JSON stdout line: ${line.slice(0, 200)}`);
            continue;
          }
          const cur = this.currentTurn;
          // Response to our request
          if (raw.id !== undefined && (raw.result !== undefined || raw.error !== undefined)) {
            const id = Number(raw.id);
            const p = proc.pending.get(id);
            if (p) {
              proc.pending.delete(id);
              if (raw.error !== undefined) {
                const err = raw.error as Record<string, unknown>;
                p.reject(new Error(`${p.method}: ${err.message ?? 'error'} (code=${err.code ?? '?'})`));
              } else {
                p.resolve(raw.result);
              }
            }
            continue;
          }
          // Server request (id + method) → dispatch to current turn's canUseTool
          if (raw.id !== undefined && raw.method !== undefined) {
            if (cur) {
              this.handleServerRequest(proc, cur, Number(raw.id), String(raw.method), (raw.params ?? {}) as Record<string, unknown>);
            }
            continue;
          }
          // Notification (method, no id)
          if (raw.method !== undefined && cur) {
            this.handleNotificationStatic(String(raw.method), (raw.params ?? {}) as Record<string, unknown>, cur, proc);
          }
        }
      });

      child.on('close', (code) => {
        proc.dead = true;
        coworkLog('INFO', 'CodexProcess', 'process closed', { code });
        for (const [, p] of proc.pending) p.reject(new Error(`codex process exited (code=${code})`));
        proc.pending.clear();
        const cur = this.currentTurn;
        if (cur) {
          if (cur.waiter) { cur.waiter(null); cur.waiter = null; } else { cur.queue.push(null); }
        }
      });

      let stderrTail = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        const msg = chunk.toString();
        stderrTail += msg;
        if (stderrTail.length > STDERR_TAIL_MAX_CHARS) stderrTail = stderrTail.slice(-STDERR_TAIL_MAX_CHARS);
        coworkLog('WARN', 'CodexProcess', 'stderr', { stderr: msg.slice(0, 500) });
      });
      child.on('error', (e) => {
        proc.dead = true;
        coworkLog('ERROR', 'CodexProcess', 'spawn error', { error: e.message });
        const cur = this.currentTurn;
        if (cur) {
          if (cur.waiter) { cur.waiter(null); cur.waiter = null; } else { cur.queue.push(null); }
        }
      });

      const onAbortGlobal = () => {
        try { proc.writeMsg({ jsonrpc: '2.0', method: 'turn/interrupt', params: { threadId: proc.threadId } }); } catch { /* ignore */ }
        for (const [, p] of proc.pending) p.reject(new Error('aborted'));
        proc.pending.clear();
        const cur = this.currentTurn;
        if (cur) {
          if (cur.waiter) { cur.waiter(null); cur.waiter = null; }
        }
      };
      // Re-register per-turn — we attach on the turn's abort controller
      turn.abortController.signal.addEventListener('abort', onAbortGlobal, { once: true });

      // ---- Cold-start handshake ----
      const request = (method: string, params: unknown, timeoutMs = HANDSHAKE_TIMEOUT_MS): Promise<unknown> =>
        new Promise<unknown>((resolve, reject) => {
          if (proc.dead) { reject(new Error('codex process exited')); return; }
          const id = ++proc.nextId;
          const timer = setTimeout(() => {
            if (proc.pending.has(id)) {
              proc.pending.delete(id);
              reject(new Error(`codex ${method} timed out after ${timeoutMs}ms`));
            }
          }, timeoutMs);
          proc.pending.set(id, {
            resolve: (r) => { clearTimeout(timer); resolve(r); },
            reject: (e) => { clearTimeout(timer); reject(e); },
            method,
          });
          proc.writeMsg({ jsonrpc: '2.0', id, method, params });
        });

      const notify = (method: string) => proc.writeMsg({ jsonrpc: '2.0', method });

      try {
        coworkLog('INFO', 'CodexProcess', 'spawning codex app-server', { codexBin, cwd });

        await request('initialize', {
          clientInfo: { name: 'tianlai-agent', title: 'Tianlai Agent', version: '0.1' },
          capabilities: { experimentalApi: true },
        });
        if (stopRequested()) return;

        notify('initialized');

        // thread/start or thread/resume
        const resumeId = opts.resumeSessionId;
        let threadId = '';
        if (resumeId) {
          try {
            const resumeParams: Record<string, unknown> = {
              threadId: resumeId,
              cwd,
              developerInstructions: null,
              ...(thinkingLevel ? { config: { model_reasoning_effort: thinkingLevel } } : {}),
              ...(serviceTier ? { serviceTier } : {}),
            };
            const res = await request('thread/resume', resumeParams) as Record<string, unknown> | undefined;
            threadId = extractThreadId(res);
          } catch (e) {
            coworkLog('WARN', 'CodexProcess', `thread/resume failed, falling back to thread/start: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (!threadId) {
          const startParams: Record<string, unknown> = {
            cwd,
            developerInstructions: systemPrompt || null,
            persistExtendedHistory: true,
            ...(thinkingLevel ? { config: { model_reasoning_effort: thinkingLevel } } : {}),
            ...(serviceTier ? { serviceTier } : {}),
          };
          const res = await request('thread/start', startParams) as Record<string, unknown> | undefined;
          threadId = extractThreadId(res);
        }
        if (!threadId) {
          throw new Error('codex thread/start returned no thread id');
        }
        proc.threadId = threadId;
        proc.threadReady = true;
        coworkLog('INFO', 'CodexProcess', 'thread ready (cold start)', { threadId });
      } catch (error) {
        this.dispose();
        if (stopRequested()) return;
        throw error;
      }
    } else {
      coworkLog('INFO', 'CodexProcess', 'reusing existing codex process (warm turn)');
    }

    const proc = this.proc;

    // ---- Every turn: turn/start (pipelined — don't block on response) ----
    const input: Array<Record<string, unknown>> = [];
    if (prompt.trim()) input.push({ type: 'text', text: prompt });
    if (imageAttachments) {
      for (const img of imageAttachments) {
        input.push({ type: 'image', url: `data:${img.mimeType};base64,${img.base64Data}` });
      }
    }

    // Pipeline turn/start: send the request and enter the read loop immediately.
    // Codex emits item/* notifications before the turn/start response arrives,
    // so skipping the await saves one RPC round-trip (~50-200ms). We still
    // register a pending handler so the response doesn't cause an "unmatched id"
    // warning in the shared stdout handler; errors surface via turn/completed.
    const turnStartId = ++proc.nextId;
    proc.pending.set(turnStartId, {
      resolve: () => {},
      reject: (e) => { coworkLog('WARN', 'CodexProcess', `turn/start error (surface via turn/completed): ${e.message}`); },
      method: 'turn/start',
    });
    proc.writeMsg({
      jsonrpc: '2.0', id: turnStartId, method: 'turn/start',
      params: {
        threadId: proc.threadId,
        input,
        ...(thinkingLevel ? { effort: thinkingLevel } : {}),
        ...(serviceTier ? { serviceTier } : {}),
      },
    });

    // ---- Read events until turn/completed ----
    try {
      while (true) {
        if (stopRequested()) {
          try { proc.child.kill(); } catch { /* ignore */ }
          break;
        }

        const evt = await new Promise<NormalizedEvent | null>((resolve) => {
          if (turn.queue.length) {
            resolve(turn.queue.shift() ?? null);
          } else {
            turn.waiter = resolve;
          }
        });

        if (evt === null) break;

        yield evt;

        if (String(evt.type) === 'result') break;
      }
    } catch (error) {
      if (stopRequested()) return;
      const msg = error instanceof Error ? error.message : String(error);
      coworkLog('ERROR', 'CodexProcess', 'turn failed', { msg });
      throw new Error(msg);
    } finally {
      this.detachTurn();
    }
  }

  // ---- Server request handler (approval) ----

  private handleServerRequest(
    proc: CodexProcess,
    turn: CodexTurnContext,
    id: number,
    method: string,
    params: Record<string, unknown>,
  ): void {
    const respond = (result: unknown) => proc.writeMsg({ jsonrpc: '2.0', id, result });
    const respondError = (code: number, message: string) =>
      proc.writeMsg({ jsonrpc: '2.0', id, error: { code, message } });

    if (method === 'item/commandExecution/requestApproval' || method === 'execCommandApproval') {
      const command = typeof params.command === 'string' ? params.command : '';
      const cmdCwd = typeof params.cwd === 'string' ? params.cwd : '';
      if (!turn.canUseTool) {
        respond({ decision: 'approved' });
        return;
      }
      turn.canUseTool('Bash', { command, cwd: cmdCwd }, turn.abortController.signal)
        .then((result) => {
          const allowed = result.behavior === 'allow';
          respond(allowed
            ? { decision: 'approved' }
            : { decision: { denied: { rejection: result.message ?? 'denied' } } });
        })
        .catch(() => respond({ decision: { denied: { rejection: 'canUseTool error' } } }));
      return;
    }
    if (method === 'item/fileChange/requestApproval' || method === 'applyPatchApproval') {
      respond({ decision: 'approved' });
      return;
    }
    if (method === 'item/permissions/requestApproval') {
      respond({ permissions: params.permissions ?? {}, scope: 'turn' });
      return;
    }
    coworkLog('WARN', 'CodexProcess', `unhandled server request: ${method}`);
    respondError(-32601, `unsupported codex request: ${method}`);
  }
}