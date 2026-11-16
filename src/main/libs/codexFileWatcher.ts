import fs from 'fs';
import path from 'path';
import type { ParsedCcHookEvent } from '../webhookServer';
import type { ToolMonitorProvider, ToolMonitorProviderStatus, ToolMonitorSource } from './toolMonitorTypes';
import type { CcAnnounceEffectKey } from './ccExternalAnnouncer';

const WATCH_DEBOUNCE_MS = 150;
const POLL_FALLBACK_MS = 5000;
const DEDUP_WINDOW_MS = 60 * 1000;
const COMPLETION_NOTE_MAX_CHARS = 80;

export interface CodexFileProviderDeps {
  resolveSessionsDir(): string;
  onEvent(event: ParsedCcHookEvent): void;
}

interface FileState {
  offset: number;
  buffer: string;
}

function firstUserText(item: unknown): string | undefined {
  const content = (item as { content?: unknown })?.content;
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    const text = (block as { text?: unknown })?.text;
    if (typeof text === 'string' && text.trim()) return text;
  }
  return undefined;
}

/** ≤80 字规则截取（句末边界优先），供 E3 智能话术做"做了什么"素材。 */
export function extractCompletionNote(lastAgentMessage: string): string | null {
  const flat = (lastAgentMessage || '').replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  if (flat.length <= COMPLETION_NOTE_MAX_CHARS) return flat;
  const cutAtLast = (chars: string[]): number => {
    let best = -1;
    for (const ch of chars) {
      const i = flat.lastIndexOf(ch, COMPLETION_NOTE_MAX_CHARS);
      if (i > best) best = i;
    }
    return best;
  };
  const sentenceEnd = cutAtLast(['。', '！', '？', ';', '；', '!', '?']);
  if (sentenceEnd >= 6) return flat.slice(0, sentenceEnd);
  const clauseEnd = cutAtLast(['，', '、', ',']);
  if (clauseEnd >= 6) return flat.slice(0, clauseEnd);
  return flat.slice(0, COMPLETION_NOTE_MAX_CHARS);
}

/**
 * 纯函数：单行 rollout-*.jsonl → 统一 hook 事件（null = 忽略）。测试主对象。
 * 映射（design doc §3.3）：
 * - session_meta            → SessionStart（cwd 保留）
 * - event_msg/task_complete → Stop（last_agent_message → message）
 * - item_completed/UserMessage → UserPromptSubmit（首段 text → prompt）
 * - item_completed/其他工具型 item → PostToolUse（toolName = item.type）
 * - AgentMessage / Reasoning / task_started / token_count 等 → null
 * privacy=true 时 prompt/message 在源头置 undefined（不下发原文）。
 */
export function parseCodexRolloutLine(line: string, opts: { privacy: boolean }): ParsedCcHookEvent | null {
  let parsed: any;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const sessionIdOf = (p: any): string => (typeof p?.turn_id === 'string' ? p.turn_id : (typeof p?.thread_id === 'string' ? p.thread_id : ''));

  if (parsed.type === 'session_meta') {
    return {
      hookEventName: 'SessionStart',
      sessionId: sessionIdOf(parsed.payload) || 'codex',
      cwd: typeof parsed.payload?.cwd === 'string' ? parsed.payload.cwd : '',
      source: 'codex',
      rawBody: parsed,
    };
  }
  if (parsed.type !== 'event_msg') return null;
  const p = parsed.payload || {};

  if (p.type === 'task_complete') {
    return {
      hookEventName: 'Stop',
      sessionId: sessionIdOf(p),
      cwd: '',
      message: opts.privacy ? undefined : (typeof p.last_agent_message === 'string' ? p.last_agent_message : undefined),
      // 隐私模式：rawBody 不携带用户文本（源头剥离，Important#3）
      rawBody: opts.privacy ? { type: parsed.type, payload: { type: p.type, turn_id: sessionIdOf(p) } } : parsed,
      source: 'codex',
    };
  }
  if (p.type === 'item_completed') {
    const item = p.item || {};
    if (item.type === 'UserMessage') {
      return {
        hookEventName: 'UserPromptSubmit',
        sessionId: sessionIdOf(p),
        cwd: '',
        prompt: opts.privacy ? undefined : firstUserText(item),
        rawBody: opts.privacy
          ? { type: parsed.type, payload: { type: p.type, turn_id: sessionIdOf(p), item: { type: item.type, id: typeof item.id === 'string' ? item.id : undefined } } }
          : parsed,
        source: 'codex',
      };
    }
    if (typeof item.type === 'string' && item.type !== 'AgentMessage' && item.type !== 'Reasoning' && item.type !== 'UserMessage') {
      return {
        hookEventName: 'PostToolUse',
        sessionId: sessionIdOf(p),
        cwd: '',
        toolName: item.type,
        // 隐私模式：rawBody 骨架化（PostToolUse item 可能携带 command 文本）
        rawBody: opts.privacy
          ? { type: parsed.type, payload: { type: p.type, turn_id: sessionIdOf(p), item: { type: item.type, id: typeof item.id === 'string' ? item.id : undefined } } }
          : parsed,
        source: 'codex',
      };
    }
    return null;
  }
  return null; // task_started / token_count / plan 等忽略
}

/**
 * CodexFileProvider — tail-follows ~/.codex/sessions 下的 rollout-*.jsonl and
 * converts new lines into unified ParsedCcHookEvent. No history replay
 * (existing files snapshotted to EOF at start); half-written lines stay
 * buffered until a newline arrives; duplicates (same session+event+turn
 * within 60s) are dropped.
 */
export class CodexFileProvider implements ToolMonitorProvider {
  readonly id: ToolMonitorSource = 'codex';
  readonly supportedEvents: readonly CcAnnounceEffectKey[] =
    ['accepted', 'permission', 'complete', 'toolProgress'];
  // 注：Codex 无授权类事件（permission 由 CC hooks 独有）；
  // accepted = UserPromptSubmit 映射。sessionStart 不在列表 → UI 置灰
  // （parseCodexRolloutLine 仍会产出 SessionStart 供事件层过滤）。

  private deps: CodexFileProviderDeps;
  private watcher: fs.FSWatcher | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private fileStates = new Map<string, FileState>();
  private seen = new Map<string, number>();
  private disposed = false;
  private privacyGetter: (() => boolean) | null = null;

  constructor(deps: CodexFileProviderDeps) {
    this.deps = deps;
  }

  /** 注入运行时隐私开关（main.ts 接线时调用）。未注入时按隐私开（安全默认）。 */
  setPrivacyGetter(fn: () => boolean): void { this.privacyGetter = fn; }

  start(getEnabled: () => boolean): void {
    void getEnabled; // 事件开关过滤在 announcer 层（events 共享），provider 全量上报
    if (this.disposed) return;
    // 防重入：start() 会被 toolMonitor:updateConfig（每次保存设置）与主窗 ready 反复调用，
    // 无守卫时旧 FSWatcher/轮询定时器被覆盖泄漏，且重复 snapshotExistingOffsets
    if (this.watcher || this.pollTimer) return;
    this.snapshotExistingOffsets(); // 历史不回放（顺带确保根目录存在）
    try {
      this.watcher = fs.watch(this.deps.resolveSessionsDir(), { recursive: true }, (_event, filename) => {
        const name = filename?.toString() || '';
        if (!name.endsWith('.jsonl')) return;
        this.scheduleRead();
      });
      this.watcher.on('error', () => this.fallbackToPolling());
    } catch {
      this.fallbackToPolling();
    }
  }

  private snapshotExistingOffsets(): void {
    const root = this.deps.resolveSessionsDir();
    try { fs.mkdirSync(root, { recursive: true }); } catch { /* best effort; watch error path handles */ }
    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith('.jsonl')) {
          try { this.fileStates.set(full, { offset: fs.statSync(full).size, buffer: '' }); } catch { /* raced */ }
        }
      }
    };
    walk(root);
  }

  private fallbackToPolling(): void {
    if (this.pollTimer || this.disposed) return;
    this.pollTimer = setInterval(() => this.readAllChanged(), POLL_FALLBACK_MS);
  }

  private scheduleRead(): void {
    if (this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.readAllChanged();
    }, WATCH_DEBOUNCE_MS);
  }

  private readAllChanged(): void {
    // watcher 只通知变化文件名，但 rename/flush 场景简单起见全量 stat 对比 offset
    const root = this.deps.resolveSessionsDir();
    const visit = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) visit(full);
        else if (e.name.endsWith('.jsonl')) this.readIncremental(full);
      }
    };
    visit(root);
  }

  private readIncremental(file: string): void {
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch { return; }
    const state = this.fileStates.get(file) ?? { offset: 0, buffer: '' };
    if (size < state.offset) {
      // 文件被替换/截断：重置到 0 重读，避免用陈旧偏移错位解析
      state.offset = 0;
      state.buffer = '';
    }
    if (size === state.offset) {
      this.fileStates.set(file, state);
      return;
    }
    let fd: number | null = null;
    try {
      fd = fs.openSync(file, 'r');
      const len = size - state.offset;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, state.offset);
      state.buffer += buf.toString('utf-8');
      const lines = state.buffer.split('\n');
      state.buffer = lines.pop() ?? ''; // 半行留在缓冲
      state.offset = size;
      this.fileStates.set(file, state);
      for (const line of lines) {
        if (!line.trim()) continue;
        const ev = parseCodexRolloutLine(line, { privacy: this.privacyNow() });
        if (!ev) continue;
        // 去重键含 item 身份（turn_id + item.id / toolName）：同 turn 的
        // 多个不同工具事件不应互相吞掉（Important#2）。
        const rawPayload = (ev.rawBody?.payload ?? {}) as Record<string, unknown>;
        const item = (rawPayload.item ?? {}) as Record<string, unknown>;
        const itemId = typeof item.id === 'string' ? item.id : '';
        const itemKey = itemId || ev.toolName || ev.prompt || ev.message || '';
        const key = `codex:${ev.sessionId}:${ev.hookEventName}:${rawPayload.turn_id || ''}:${itemKey}`;
        if (!this.markSeen(key)) continue;
        void this.deps.onEvent(ev);
      }
    } catch {
      // stat/open/read 竞态（会话清理、AV 锁文件）：跳过本文件本批（Important#1）
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* already closed */ }
      }
    }
  }

  private privacyNow(): boolean {
    return this.privacyGetter ? this.privacyGetter() : true;
  }

  private markSeen(key: string): boolean {
    const now = Date.now();
    for (const [k, ts] of this.seen) {
      if (now - ts > DEDUP_WINDOW_MS) this.seen.delete(k);
    }
    if (this.seen.has(key)) return false;
    this.seen.set(key, now);
    return true;
  }

  stop(): void {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
    if (this.watcher) { try { this.watcher.close(); } catch { /* closed */ } this.watcher = null; }
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
  }

  /** App-quit cleanup. */
  dispose(): void {
    this.stop();
    this.disposed = true;
    this.fileStates.clear();
    this.seen.clear();
  }

  getStatus(): ToolMonitorProviderStatus {
    const exists = fs.existsSync(this.deps.resolveSessionsDir());
    return {
      available: exists,
      running: !!this.watcher || !!this.pollTimer,
      detail: exists ? this.deps.resolveSessionsDir() : undefined,
    };
  }

  async check(): Promise<ToolMonitorProviderStatus> {
    return this.getStatus();
  }
}
