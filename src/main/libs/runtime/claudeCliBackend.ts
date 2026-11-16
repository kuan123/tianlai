// Claude CLI 运行时后端（claude runtime）。
//
// spawn PATH 探测到的 `claude` CLI，走 stream-json over stdio，与 AgentSdkBackend 平级。
// 不经过 @anthropic-ai/claude-agent-sdk 的 query()，直接 spawn 二进制并解析协议。
//
// 协议（对照 @anthropic-ai/claude-agent-sdk 的内部实现 sdk.mjs，逐一复刻）：
//   1. 首轮（冷启动）：spawn claude → control_request initialize（带 systemPrompt）
//      → 等 control_response —— systemPrompt 经 init 传入，避免 argv 长度/转义问题
//   2. 每轮（含首轮）：stdin 写 user message frame（prompt + 图片 content blocks）
//   3. stdout 逐行 JSON 分发：
//      - control_response → 匹配 pending request（init 等）
//      - control_request（subtype=can_use_tool）→ 调 opts.canUseTool → 写 control_response
//      - 其余（system/assistant/user/result/stream_event）原样 yield 给 handleClaudeEvent
//
// 进程保活：子进程首轮 execute() 时 spawn，后续 execute() 复用同一进程（跳过 spawn +
// initialize 握手，省 1~3s），由 dispose() 清理。交互模式（无 -p），stdin 保持打开，
// result 后进程存活等待下一轮 user frame。

import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { coworkLog } from '../coworkLogger';
import { getEnhancedEnvWithTmpdir } from '../coworkUtil';
import { getClaudeCliPath } from './cliPath';
import type { McpServerSpec, NormalizedEvent, RuntimeBackend, RuntimeExecOptions } from './types';

const STDERR_TAIL_MAX_CHARS = 24_000;
const SDK_STARTUP_TIMEOUT_MS = 30_000;
const SDK_STARTUP_TIMEOUT_WITH_USER_MCP_MS = 120_000;

const STDERR_FATAL_PATTERNS = [
  /authentication[_ ]error/i,
  /invalid[_ ]api[_ ]key/i,
  /unauthorized/i,
  /model[_ ]not[_ ]found/i,
  /connection[_ ]refused/i,
  /ECONNREFUSED/,
  /could not connect/i,
  /api[_ ]key[_ ]not[_ ]valid/i,
  /permission[_ ]denied/i,
  /access[_ ]denied/i,
  /rate[_ ]limit/i,
  /quota[_ ]exceeded/i,
  /billing/i,
  /overloaded/i,
];

function writeMcpConfigFile(servers: McpServerSpec[], sessionId: string): string | null {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const s of servers) {
    if (s.transportType === 'stdio') {
      mcpServers[s.name] = {
        type: 'stdio',
        command: s.command || '',
        args: s.args || [],
        ...(s.env && Object.keys(s.env).length > 0 ? { env: s.env } : {}),
      };
    } else if (s.transportType === 'sse' || s.transportType === 'http') {
      mcpServers[s.name] = { type: s.transportType, url: s.url || '' };
    }
  }
  const dir = path.join(os.tmpdir(), 'tianlai-claude-mcp');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sessionId}.mcp.json`);
  fs.writeFileSync(file, JSON.stringify({ mcpServers }, null, 2), 'utf8');
  return file;
}

/**
 * Per-turn mutable context. The shared process pipes events through the
 * long-lived stream readers; the turn context provides the turn-specific
 * abort signal, permission gate, and event queue.
 */
interface TurnContext {
  /** Turn-level abort signal. Cleared and re-registered each execute(). */
  abortController: AbortController;
  /** Turn-level tool-permission callback (per execute() opts). */
  canUseTool: RuntimeExecOptions['canUseTool'];
  /** Turn-level stop check. */
  isStopRequested: () => boolean;
  /** Queue of normalized events to be consumed by the turn's read loop. */
  queue: (NormalizedEvent | null)[];
  /** Waiter for the turn's read loop (null when the loop isn't awaiting). */
  waiter: ((e: NormalizedEvent | null) => void) | null;
  /** Pending control_request → resolve map for this turn. */
  pending: Map<string, (resp: { subtype: string; response?: unknown; error?: string }) => void>;
}

/**
 * Long-lived state for a spawned claude process. Created once on the first
 * execute(); stdout/stderr listeners survive across turns.
 */
interface ClaudeProcess {
  child: ChildProcess;
  writeStdin: (obj: unknown) => void;
  /** True when the process exited unexpectedly or a fatal stderr pattern fired. */
  dead: boolean;
}

export class ClaudeCliBackend implements RuntimeBackend {
  readonly kind = 'claude' as const;

  private proc: ClaudeProcess | null = null;
  private currentTurn: TurnContext | null = null;

  dispose(): void {
    this.detachTurn();
    if (this.proc) {
      try { this.proc.child.stdin?.end(); } catch { /* ignore */ }
      try { this.proc.child.kill(); } catch { /* ignore */ }
    }
    this.proc = null;
  }

  private detachTurn(): void {
    if (!this.currentTurn) return;
    // Reject any pending control-request promises so nothing hangs.
    for (const [, h] of this.currentTurn.pending) {
      h({ subtype: 'error', error: 'turn ended' });
    }
    this.currentTurn.pending.clear();
    // Wake a stuck read loop.
    if (this.currentTurn.waiter) {
      this.currentTurn.waiter(null);
      this.currentTurn.waiter = null;
    }
    this.currentTurn = null;
  }

  private attachTurn(opts: RuntimeExecOptions): TurnContext {
    this.detachTurn();
    const ctx: TurnContext = {
      abortController: opts.abortController,
      canUseTool: opts.canUseTool,
      isStopRequested: opts.isStopRequested ?? (() => opts.abortController.signal.aborted),
      queue: [],
      waiter: null,
      pending: new Map(),
    };
    // When the turn-level abort fires, reject pending requests so the turn
    // can unwind cleanly without killing the long-lived process.
    const onTurnAbort = () => {
      for (const [, h] of ctx.pending) {
        h({ subtype: 'error', error: 'aborted' });
      }
      ctx.pending.clear();
    };
    ctx.abortController.signal.addEventListener('abort', onTurnAbort, { once: true });
    this.currentTurn = ctx;
    return ctx;
  }

  async *execute(opts: RuntimeExecOptions): AsyncIterable<NormalizedEvent> {
    const { cwd, systemPrompt, prompt, imageAttachments } = opts;
    const stopRequested = () =>
      (opts.isStopRequested?.() ?? opts.abortController.signal.aborted) || opts.abortController.signal.aborted;
    if (stopRequested()) return;

    // ---- Attach turn context ----
    const turn = this.attachTurn(opts);

    // ---- Ensure process is running (spawn + initialize on first turn) ----
    if (!this.proc || this.proc.dead) {
      if (this.proc) this.dispose(); // clean up dead process

      const claudeBin = await getClaudeCliPath();
      if (!claudeBin) {
        throw new Error(
          'claude CLI 未在 PATH 找到（也未设 TIANLAI_CLAUDE_PATH）。请安装 claude 或设置 TIANLAI_CLAUDE_PATH 指向 claude 可执行文件。',
        );
      }

      // 权限模式不传 --permission-mode：跟随用户 ~/.claude/settings.json 的
      // permissions.defaultMode（及 allow/deny 规则），与终端 CLI 行为一致。
      const args = [
        '--output-format', 'stream-json',
        '--input-format', 'stream-json',
        '--verbose',
        // 流式增量帧（stream_event）：渲染层逐字流式 + 语音模式 VoiceTagParser 解析
        // <reply>/<notify> 播报标签的唯一数据源（coworkRunner handleStreamEvent）。
        // agentSdkBackend 的 includePartialMessages:true 同义；此前 CLI 后端没开，
        // 本地 runtime 语音标签从不解析、文本整段蹦出。
        '--include-partial-messages',
        '--disallowedTools', 'AskUserQuestion',
      ];
      if (opts.resumeSessionId) {
        args.push('--resume', opts.resumeSessionId);
      }
      if (opts.thinkingLevel) {
        args.push('--effort', opts.thinkingLevel);
      }
      let mcpConfigPath: string | null = null;
      const mcpServers = opts.mcpServers ?? [];
      if (mcpServers.length > 0) {
        mcpConfigPath = writeMcpConfigFile(mcpServers, opts.sessionId);
        if (mcpConfigPath) {
          args.push('--mcp-config', mcpConfigPath);
        }
      }
      // 只加载上面 --mcp-config 注入的应用 MCP：CLI 默认还会读用户级 ~/.claude.json
      // 的 mcpServers（开发机上的 codegraph 每会话 spawn 且其 npm-shim 不带
      // windowsHide 会弹控制台），用户个人配置不应泄进产品会话。
      args.push('--strict-mcp-config');

      const baseEnv = await getEnhancedEnvWithTmpdir(cwd, 'local');
      const env: NodeJS.ProcessEnv = { ...baseEnv } as NodeJS.ProcessEnv;
      for (const k of [
        'ANTHROPIC_AUTH_TOKEN',
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_MODEL',
        'LOBSTERAI_API_BASE_URL',
      ]) {
        delete env[k];
      }

      const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(claudeBin);
      const child: ChildProcess = spawn(claudeBin, args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: needsShell,
      });

      const writeStdin = (obj: unknown) => {
        try {
          child.stdin?.write(JSON.stringify(obj) + '\n');
        } catch (e) {
          coworkLog('WARN', 'ClaudeCliProcess', `stdin write failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      };

      // 本轮 spawn 的进程对象先入闭包再挂事件：close/error 回调引用 proc 而非
      // this.proc——dispose 置 null 后迟到的 close 不再对 null 赋值（主进程
      // Uncaught Exception 崩溃根因），重生后旧进程的迟到 close 也不会误标新进程。
      const proc: ClaudeProcess = { child, writeStdin, dead: false };

      // ---- Shared stdout: routes to the current turn's queue ----
      let stdoutBuf = '';
      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString();
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line.trim()) continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(line) as Record<string, unknown>;
          } catch {
            coworkLog('WARN', 'ClaudeCliProcess', `non-JSON stdout line: ${line.slice(0, 200)}`);
            continue;
          }
          const type = String(evt.type ?? '');
          const cur = this.currentTurn;
          if (type === 'control_response') {
            const resp = (evt.response ?? {}) as Record<string, unknown>;
            const rid = String(resp.request_id ?? '');
            if (cur) {
              const handler = cur.pending.get(rid);
              if (handler) {
                cur.pending.delete(rid);
                handler(resp as { subtype: string; response?: unknown; error?: string });
              }
            }
            continue;
          }
          if (type === 'control_request') {
            if (cur) {
              void this.handleControlRequest(cur, evt, writeStdin);
            }
            continue;
          }
          // Route to current turn's queue
          if (cur) {
            if (cur.waiter) {
              const w = cur.waiter;
              cur.waiter = null;
              w(evt as NormalizedEvent);
            } else {
              cur.queue.push(evt as NormalizedEvent);
            }
          }
        }
      });

      child.on('close', () => {
        proc.dead = true;
        // 已被替换/释放的旧进程：迟到关闭只标记自身，不动当前进程与读循环
        if (this.proc !== proc) return;
        // Wake current turn's reader
        const cur = this.currentTurn;
        if (cur) {
          if (cur.waiter) {
            cur.waiter(null);
            cur.waiter = null;
          } else {
            cur.queue.push(null);
          }
        }
      });

      // spawn 失败（ENOENT/EACCES 等）无 error 监听会直接抛未捕获异常（与 close 同口径兜底）
      child.on('error', (e) => {
        proc.dead = true;
        coworkLog('ERROR', 'ClaudeCliProcess', 'spawn error', { error: e.message });
        if (this.proc !== proc) return;
        const cur = this.currentTurn;
        if (cur) {
          if (cur.waiter) {
            cur.waiter(null);
            cur.waiter = null;
          } else {
            cur.queue.push(null);
          }
        }
      });

      // ---- Shared stderr: fatal-pattern detection triggers abort ----
      child.stderr?.on('data', (chunk: Buffer) => {
        const msg = chunk.toString();
        coworkLog('WARN', 'ClaudeCliProcess', 'stderr', { stderr: msg });
        for (const pattern of STDERR_FATAL_PATTERNS) {
          if (pattern.test(msg)) {
            coworkLog('ERROR', 'ClaudeCliProcess', 'fatal stderr, aborting', {
              pattern: pattern.toString(),
              stderr: msg,
            });
            const cur = this.currentTurn;
            if (cur && !cur.abortController.signal.aborted) {
              cur.abortController.abort();
            }
            break;
          }
        }
      });

      this.proc = proc;

      // ---- initialize 握手（仅冷启动时）----
      const startupTimeoutMs = mcpServers.length > 0
        ? SDK_STARTUP_TIMEOUT_WITH_USER_MCP_MS
        : SDK_STARTUP_TIMEOUT_MS;
      let startupTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        coworkLog('ERROR', 'ClaudeCliProcess', 'startup timeout, aborting', { timeoutMs: startupTimeoutMs });
        if (!opts.abortController.signal.aborted) {
          opts.abortController.abort();
        }
      }, startupTimeoutMs);

      try {
        coworkLog('INFO', 'ClaudeCliProcess', 'spawning claude CLI (cold start)', {
          claudeBin, args, cwd, hasMcp: mcpServers.length > 0,
        });

        // 将 initialize control_request 注入当前 turn 的 pending map
        const request = (req: Record<string, unknown>): Promise<unknown> =>
          new Promise((resolve, reject) => {
            const requestId = `req-${Math.random().toString(36).slice(2, 10)}`;
            turn.pending.set(requestId, (resp) => {
              if (resp.subtype === 'success') {
                resolve(resp.response);
              } else {
                reject(new Error(resp.error || 'control request failed'));
              }
            });
            writeStdin({ type: 'control_request', request_id: requestId, request: req });
          });

        await request({
          subtype: 'initialize',
          systemPrompt: systemPrompt || undefined,
        });
        if (startupTimer) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
      } catch (error) {
        if (startupTimer) clearTimeout(startupTimer);
        this.dispose();
        if (stopRequested()) return;
        throw error;
      }
    } else {
      coworkLog('INFO', 'ClaudeCliProcess', 'reusing existing claude process (warm turn)');
    }

    const proc = this.proc;

    // ---- 每轮：写 user message frame ----
    const contentBlocks: Array<Record<string, unknown>> = [];
    if (prompt.trim()) {
      contentBlocks.push({ type: 'text', text: prompt });
    }
    if (imageAttachments) {
      for (const img of imageAttachments) {
        contentBlocks.push({
          type: 'image',
          source: { type: 'base64', media_type: img.mimeType, data: img.base64Data },
        });
      }
    }
    proc.writeStdin({
      type: 'user',
      message: { role: 'user', content: contentBlocks },
      parent_tool_use_id: null,
      session_id: '',
    });

    // ---- 读事件循环（control_response/control_request 已在 data 回调内联分发）----
    try {
      while (true) {
        const evt = await new Promise<NormalizedEvent | null>((resolve) => {
          if (turn.queue.length) {
            resolve(turn.queue.shift() ?? null);
          } else {
            turn.waiter = resolve;
          }
        });

        if (evt === null) {
          break; // 进程退出
        }

        yield evt;

        if (stopRequested()) {
          break;
        }

        // result 事件 = 一轮完成。进程保活，generator 退出走 coworkRunner 收尾；
        // 子进程保持存活等待下一轮 execute()。
        if (String(evt.type) === 'result') {
          break;
        }
      }
    } catch (error) {
      if (stopRequested()) return;
      const msg = error instanceof Error ? error.message : String(error);
      coworkLog('ERROR', 'ClaudeCliProcess', 'turn failed', { msg });
      throw new Error(msg);
    } finally {
      this.detachTurn();
    }
  }

  /**
   * Handle a control_request from the CLI (e.g. can_use_tool permission check).
   * Runs on the shared stdout data callback — must not block the stream.
   */
  private async handleControlRequest(
    turn: TurnContext,
    evt: Record<string, unknown>,
    writeStdin: (obj: unknown) => void,
  ): Promise<void> {
    const req = (evt.request ?? {}) as Record<string, unknown>;
    const requestId = String(evt.request_id ?? '');
    try {
      if (req.subtype === 'can_use_tool') {
        if (!turn.canUseTool) {
          writeStdin({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: requestId,
              response: { behavior: 'allow', toolUseID: req.tool_use_id },
            },
          });
          return;
        }
        const result = await turn.canUseTool(
          String(req.tool_name ?? ''),
          (req.input ?? {}) as Record<string, unknown>,
          turn.abortController.signal,
        );
        writeStdin({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: requestId,
            response: { ...result, toolUseID: req.tool_use_id },
          },
        });
      } else {
        writeStdin({
          type: 'control_response',
          response: {
            subtype: 'error',
            request_id: requestId,
            error: `unsupported control request subtype: ${req.subtype}`,
          },
        });
      }
    } catch (e) {
      writeStdin({
        type: 'control_response',
        response: {
          subtype: 'error',
          request_id: requestId,
          error: e instanceof Error ? e.message : String(e),
        },
      });
    }
  }
}