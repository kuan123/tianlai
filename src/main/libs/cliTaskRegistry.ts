// CLI（Claude Code / Codex 等外部工具）活跃任务注册表：外部 CLI 任务进虚拟人头顶
// 任务框的数据源。toolMonitorIpc.handleCcHookEvent 在播报过滤（announcer 未建/
// 事件开关/节流）之前喂入全量事件（UserPromptSubmit=开始 / Pre+Post+PostFailure=
// 工具名+状态（不播报，改任务卡行2 与播报框第二行显示）/ Stop=结束），
// avatarTaskStatus 聚合时经 listCliAvatarTasks 合流——模块放 libs 下
// 保持 toolMonitorIpc 与 coworkIpc 单向依赖（前者已 import 后者，无循环）。

import type { AvatarTaskEntry } from './avatarTaskStatus';

// 工具来源标识：开放字符串（不写死枚举），provider 各自上报（如 'claude'/'codex'，
// 未来 cursor/gemini 等）——ParsedCcHookEvent.source 即 string。
export type CliTaskSource = string;

// 来源 → 播报显示名。接入新工具在此加一行即可；未登记的来源按首字母大写兜底。
const CLI_SOURCE_DISPLAY: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  gemini: 'Gemini',
};

export function cliSourceDisplayName(source: CliTaskSource): string {
  const known = CLI_SOURCE_DISPLAY[source];
  if (known) return known;
  return source ? source.charAt(0).toUpperCase() + source.slice(1) : 'CLI';
}

interface CliTaskEntry {
  title: string;
  toolName: string | null;
  /** 最新工具事件状态：running=PreToolUse / done=PostToolUse / failed=PostToolUseFailure */
  toolStatus: 'running' | 'done' | 'failed' | null;
  /** 最新工具事件时间戳（播报框第二行多会话并存取最新） */
  toolUpdatedAt: number | null;
  source: CliTaskSource;
  lastEventAt: number;
}

// key = `${source}:${sessionId}`。Codex 的 sessionId 是 turn_id（每轮变化，per-turn
// 一条自洽：UserPromptSubmit 建条、同轮 Stop 删条）；CC 是会话级稳定 id（每轮
// UserPromptSubmit 复用同 key 覆盖更新标题，Stop 删条）。
const registry = new Map<string, CliTaskEntry>();
// 每个 source 最近一条活跃 key：Codex 换 turn（新 UserPromptSubmit）时若旧 turn 的
// Stop 丢失（task_complete 可能回退 thread_id 导致 key 对不上），在此兜底关闭防堆积。
const lastActiveKeyBySource = new Map<CliTaskSource, string>();
// stale 兜底：Stop 永久丢失的条目 30 分钟无事件自动清除（惰性清理，无定时器）。
const CLI_TASK_STALE_MS = 30 * 60 * 1000;

function pruneStale(now = Date.now()): void {
  for (const [key, entry] of registry) {
    if (now - entry.lastEventAt > CLI_TASK_STALE_MS) {
      registry.delete(key);
      for (const [source, lastKey] of lastActiveKeyBySource) {
        if (lastKey === key) lastActiveKeyBySource.delete(source);
      }
    }
  }
}

function makeKey(source: CliTaskSource, sessionId: string): string {
  return `${source}:${sessionId}`;
}

export function upsertCliTask(
  source: CliTaskSource,
  sessionId: string,
  patch: { title?: string; toolName?: string | null; toolStatus?: 'running' | 'done' | 'failed' },
  opts?: { sequentialSessions?: boolean }
): void {
  if (!sessionId) return;
  pruneStale();
  const key = makeKey(source, sessionId);
  // sequential 语义（Codex：sessionId=turn_id 逐轮换新且旧轮 Stop 可能对不上
  // key）：同 source 新 key 出现即收掉旧活跃条兜底防堆积。并行语义（CC：会话级
  // 稳定 id，多开是常态，默认）：多 key 共存，各自 Stop 删各自的——不能互删，
  // 否则开第二个 CLI 会把第一个的任务卡误删（只显示 1 个）。
  if (opts?.sequentialSessions) {
    const lastKey = lastActiveKeyBySource.get(source);
    if (lastKey && lastKey !== key) {
      registry.delete(lastKey);
    }
  }
  lastActiveKeyBySource.set(source, key);
  const prev = registry.get(key);
  registry.set(key, {
    title: patch.title !== undefined ? patch.title : (prev?.title ?? ''),
    toolName: patch.toolName !== undefined ? patch.toolName : (prev?.toolName ?? null),
    // 工具名与状态成对更新（toolName 单独更新时保留旧状态，显示层兜底「执行中」）
    toolStatus: patch.toolStatus !== undefined ? patch.toolStatus : (prev?.toolStatus ?? null),
    toolUpdatedAt: patch.toolName !== undefined || patch.toolStatus !== undefined ? Date.now() : (prev?.toolUpdatedAt ?? null),
    source,
    lastEventAt: Date.now(),
  });
}

export function removeCliTask(source: CliTaskSource, sessionId: string): boolean {
  pruneStale();
  const key = makeKey(source, sessionId);
  const existed = registry.delete(key);
  if (lastActiveKeyBySource.get(source) === key) {
    lastActiveKeyBySource.delete(source);
  }
  return existed;
}

/** 监控开关关闭 / removeHooks 时清空（用户明确不想再看 CLI 活动） */
export function clearCliTasks(): void {
  registry.clear();
  lastActiveKeyBySource.clear();
}

/** 聚合出口：AvatarTaskEntry 形态（kind:'cli'；sessionId 字段=注册表 key 供渲染层 React key 用） */
export function listCliAvatarTasks(): AvatarTaskEntry[] {
  pruneStale();
  return Array.from(registry.entries()).map(([key, entry]) => ({
    sessionId: key,
    // 标题为空兜底（如仅收到 PostToolUse 未收到 UserPromptSubmit 的半途事件）
    title: entry.title.slice(0, 50) || cliSourceDisplayName(entry.source),
    toolName: entry.toolName,
    toolStatus: entry.toolStatus ?? undefined,
    toolUpdatedAt: entry.toolUpdatedAt ?? undefined,
    kind: 'cli' as const,
  }));
}
