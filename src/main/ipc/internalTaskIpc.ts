// 内部任务中心 IPC：统一 task_runs 表（taskRunStore）的最近运行/会话反查 handler。
// 「另起的任务」（定时任务 / IM 机器人）的执行情况在此合并
// 查看：渲染层左栏直接列最近运行（会话），中栏只读对话流，右栏轨迹抽屉按需展开
// （各域执行记录列表点击 internalTask:open 跳转到渲染层内部任务视图，本域只供数据）。
import { ipcMain } from 'electron';
import { getTaskRunStore, TaskRunSource } from '../taskRunStore';
import { getCoworkRunner } from './coworkIpc';

const isSource = (value: unknown): value is TaskRunSource =>
  value === 'scheduled' || value === 'imbot';

export const registerInternalTaskIpc = (): void => {
  // 左栏最近运行列表（可选来源过滤，跨任务按启动时间倒序）
  ipcMain.handle('internalTask:listRecentRuns', async (_event, source?: string, limit?: number) => {
    try {
      const runs = getTaskRunStore().listRecentRuns(
        isSource(source) ? source : undefined,
        typeof limit === 'number' && limit > 0 ? Math.min(limit, 500) : 200,
      );
      return { success: true, runs };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to list recent runs' };
    }
  });

  // 会话反查（internalTask:viewSession 跳转定位：sessionId → 运行行，直接选中看对话/轨迹）
  ipcMain.handle('internalTask:locateBySession', async (_event, sessionId: string) => {
    try {
      const run = getTaskRunStore().locateBySession(sessionId);
      return { success: true, run };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to locate session' };
    }
  });

  // 手动终止（内部任务中心「终止」钮）：反查运行行 → 停会话 →
  // 先收口 error（终态不可变保护下各域迟到的收口不再覆盖——startSession 被停后必
  // resolve，scheduler/imbot 的成功收口晚于本处即被挡下）
  ipcMain.handle('internalTask:stopSession', async (_event, sessionId: string) => {
    try {
      const id = String(sessionId ?? '');
      if (!id) return { success: false, error: 'sessionId is required' };
      const run = getTaskRunStore().locateBySession(id);
      if (!run || !run.sessionId || run.status !== 'running') {
        return { success: false, error: 'No running task for this session' };
      }
      getCoworkRunner().stopSession(run.sessionId);
      getTaskRunStore().completeRun(run.id, 'error', '手动终止');
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to stop session' };
    }
  });
};
