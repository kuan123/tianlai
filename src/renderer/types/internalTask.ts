// 内部任务中心类型（统一 task_runs 表的渲染层契约，时间统一 ms）
// 双来源：定时任务 scheduled / IM 机器人 imbot
export type InternalTaskSource = 'scheduled' | 'imbot';

export type InternalTaskStatus = 'running' | 'success' | 'error';

/** 一次「另起任务」的执行（run；左栏会话列表条目，选中后中栏看对话、右栏看轨迹） */
export interface InternalTaskRun {
  id: string;
  source: InternalTaskSource;
  taskKey: string;
  taskName: string;
  sessionId: string | null;
  status: InternalTaskStatus;
  trigger: string;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  error: string | null;
  meta: Record<string, unknown> | null;
}
