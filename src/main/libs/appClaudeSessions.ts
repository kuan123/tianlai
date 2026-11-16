// 应用自拉起的 claude 会话注册表（主进程内存，无持久化）。
// 背景：cowork runtime（agent-sdk / 本地 claude CLI 后端）派生的 claude 进程与用户
// 终端共用 ~/.claude/settings.json hooks，其 CC hook 事件会流进工具监控管线——但
// 这些会话已有 cowork 任务卡与应用内播报/权限弹窗，再按外部 CLI 任务展示即双重
// 显示（任务卡标题还会被注入的 Local Time Context 前导污染成「本地时间上下文」）。
// coworkRunner 在派生前（--resume 会话 id 已知）与收到 system/init/result 事件时
// 登记，toolMonitorIpc 据此整链路忽略（不建卡、不播报、不进工具状态行）。
// TTL 30min 懒清理（自最后活动起算，命中即续期）：应用会话结束后短时间内用户若在
// 终端手动 --resume 同一会话也被忽略，属可接受代价；超时自动失忆避免永久屏蔽。
const APP_CLAUDE_SESSION_TTL_MS = 30 * 60 * 1000;
const appClaudeSessions = new Map<string, number>();

function pruneAppClaudeSessions(now: number): void {
  for (const [id, at] of appClaudeSessions) {
    if (now - at > APP_CLAUDE_SESSION_TTL_MS) appClaudeSessions.delete(id);
  }
}

export function markAppClaudeSession(claudeSessionId: string): void {
  if (!claudeSessionId) return;
  const now = Date.now();
  appClaudeSessions.set(claudeSessionId, now);
  pruneAppClaudeSessions(now);
}

export function isAppClaudeSession(claudeSessionId: string): boolean {
  if (!claudeSessionId) return false;
  const now = Date.now();
  pruneAppClaudeSessions(now);
  if (!appClaudeSessions.has(claudeSessionId)) return false;
  // 活跃会话续期：清理阈值自最后一次登记/命中起算，长任务不漏
  appClaudeSessions.set(claudeSessionId, now);
  return true;
}
