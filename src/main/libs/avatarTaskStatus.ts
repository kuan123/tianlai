// avatar 窗口任务状态聚合：coworkRunner 活跃会话 → 头顶任务框数据。
// 主进程只产出纯字符串（toolName 或 null），i18n（进行中/执行中 xxx）留给渲染层，
// 主进程零语言依赖。算法对齐 CoworkSessionDetail.tsx StreamingActivityBar.getStatusText。

import type { CoworkRunner } from './coworkRunner';
import type { CoworkStore, CoworkMessage } from '../coworkStore';
import { listCliAvatarTasks } from './cliTaskRegistry';
import { getCoworkTaskSubject, getCoworkTaskExcerpt, taskTitleExcerpt } from './taskSubjectService';
import { getActivePersona } from '../personaService';
import { getTaskRunStoreOrNull } from '../taskRunStore';

/** 单个任务条目（avatar:taskStatus 推送 / avatar:getTaskStatus 拉取同构） */
export interface AvatarTaskEntry {
  sessionId: string;
  /** 任务摘要（标题，截 50 字符防 IPC 载荷过长） */
  title: string;
  /** 当前步骤=最新未闭合 tool_use 的工具名；取不到为 null（渲染层显示「进行中」） */
  toolName: string | null;
  /** CLI 卡最新工具事件状态（hook 驱动）：running=PreToolUse / done=PostToolUse /
   *  failed=PostToolUseFailure。cowork 卡不经 hooks，恒 undefined（沿用「执行中 xxx」推导） */
  toolStatus?: 'running' | 'done' | 'failed';
  /** 最新工具事件时间戳：多 CLI 会话并存时播报框第二行取最新一条；cowork 卡不填 */
  toolUpdatedAt?: number;
  /** 任务来源：cowork=小赖主窗会话（默认，旧载荷可省；电话+终止两键）；internal=内部任务
   *  会话（定时任务/IM机器人——task_runs 表反查认定，只终止键不电话键，且不算
   *  「小赖执行中」）；cli=外部 Claude Code/Codex 任务（无电话/停止键） */
  kind?: 'cowork' | 'cli' | 'internal';
}

// 倒序找最新未闭合 tool_use：先收集全部 tool_result 的 toolUseId，再从尾遍历
// 找第一个不在结果集里的 tool_use（对齐主窗 StreamingActivityBar 的推导逻辑）。
function findRunningToolName(messages: CoworkMessage[]): string | null {
  const toolResultIds = new Set<string>();
  for (const msg of messages) {
    const id = msg.metadata?.toolUseId;
    if (typeof id === 'string' && msg.type === 'tool_result') {
      toolResultIds.add(id);
    }
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.type === 'tool_use') {
      const id = msg.metadata?.toolUseId;
      if (typeof id === 'string' && !toolResultIds.has(id)) {
        return typeof msg.metadata?.toolName === 'string' ? (msg.metadata.toolName as string) : null;
      }
    }
  }
  return null;
}

// cowork 任务卡标题拼装：「角色名·摘要/前几个字」。角色名取当前 persona（小天/
// 小赖，与 voiceFlowService 口径一致——应用已单 agent 化，agent 名恒「默认助手」）；
// 智能话术开=LLM 提炼摘要（taskSubjectService 缓存），关/失败=任务 prompt 前 12
// 字（taskSubjectService 回退缓存；小赖单任务会话 session.title 恒为角色名，不能
// 依赖 title 截取）。特例：body 恰为角色名时不拼出「小赖·小赖」。
function composeCoworkTitle(sessionId: string, sessionTitle: string): string {
  const personaName = getActivePersona()?.name ?? '';
  const subject = getCoworkTaskSubject(sessionId);
  const body = subject || getCoworkTaskExcerpt(sessionId) || taskTitleExcerpt(sessionTitle, 12);
  if (!personaName) return (body || '任务').slice(0, 50);
  if (!body || body === personaName) return personaName.slice(0, 50);
  return `${personaName}·${body}`.slice(0, 50);
}

export function aggregateAvatarTaskStatus(runner: CoworkRunner, store: CoworkStore): AvatarTaskEntry[] {
  const tasks: AvatarTaskEntry[] = [];
  for (const sessionId of runner.getActiveSessionIds()) {
    const session = store.getSession(sessionId);
    if (!session) continue;
    // CLI runtime 轮次结束后 ActiveSession 按设计保活（多轮复用 backend），仅
    // running 轮次上头顶；completed/error/idle（含停止）不显示。续跑入口
    // startSession/continueSession 都会先置回 'running'，不会误杀续跑会话；
    // 两轮之间等待用户输入时同样不显示（空闲会话不出现在头顶）。
    if (session.status !== 'running') continue;
    // 内部任务会话（定时任务/IM机器人）统一按 task_runs 权威表反查认定——
    // 会话在表中有 run 行即内部任务（主窗小赖会话从不写 task_runs）：头顶显示进度卡但
    // 只带终止键（无电话键——语音通话管线在主窗会话上），且不算「小赖执行中」（待机条
    // 电话/纸飞机不受内部任务影响，仍可显示）。早期表未初始化时退化为 cowork 口径。
    const isInternal = Boolean(getTaskRunStoreOrNull()?.locateBySession(sessionId));
    tasks.push({
      sessionId,
      title: composeCoworkTitle(sessionId, String(session.title || '')),
      toolName: findRunningToolName(session.messages),
      kind: isInternal ? 'internal' : 'cowork',
    });
  }
  // 外部 CLI（Claude Code/Codex）活跃任务合流（内部已做 stale 清理）
  return [...tasks, ...listCliAvatarTasks()];
}
