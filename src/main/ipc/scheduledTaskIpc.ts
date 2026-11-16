// 定时任务域 IPC：任务 CRUD/启停/手动执行 handler，
// 以及 ScheduledTaskStore/Scheduler 懒单例（scheduler 状态事件广播推送渲染层）。
// 运行记录自统一 task_runs 表查询（taskRunStore，内部任务中心）。
import path from 'path';
import fs from 'fs';
import { ipcMain } from 'electron';
import { ScheduledTaskStore, ScheduledTaskInput, rowToScheduledRun } from '../scheduledTaskStore';
import { Scheduler } from '../libs/scheduler';
import { getStore } from '../appContext';
import { getTaskRunStore } from '../taskRunStore';
import { getCoworkStore, getCoworkRunner } from './coworkIpc';
import { getSkillManager } from './skillsIpc';

let scheduledTaskStore: ScheduledTaskStore | null = null;
let scheduler: Scheduler | null = null;

export const getScheduledTaskStore = () => {
  if (!scheduledTaskStore) {
    const sqliteStore = getStore();
    scheduledTaskStore = new ScheduledTaskStore(sqliteStore.getDatabase(), sqliteStore.getSaveFunction());
  }
  return scheduledTaskStore;
};

export const getScheduler = () => {
  if (!scheduler) {
    scheduler = new Scheduler({
      scheduledTaskStore: getScheduledTaskStore(),
      coworkStore: getCoworkStore(),
      getCoworkRunner,
      getSkillsPrompt: async () => {
        return getSkillManager().buildAutoRoutingPrompt();
      },
    });
  }
  return scheduler;
};

// 退出清理：仅在已实例化时停止（避免清理路径反向触发懒加载建 store）
export const stopScheduler = () => {
  if (scheduler) {
    scheduler.stop();
  }
};

// 校验工作目录存在且为目录（create/update 的 workingDirectory 回落链终点）
const resolveExistingTaskWorkingDirectory = (workspaceRoot: string): string => {
  const trimmed = workspaceRoot.trim();
  if (!trimmed) {
    throw new Error('Please select a task folder before submitting.');
  }
  const resolvedWorkspaceRoot = path.resolve(trimmed);
  if (!fs.existsSync(resolvedWorkspaceRoot) || !fs.statSync(resolvedWorkspaceRoot).isDirectory()) {
    throw new Error(`Task folder does not exist or is not a directory: ${resolvedWorkspaceRoot}`);
  }
  return resolvedWorkspaceRoot;
};

export const registerScheduledTaskIpc = (): void => {
  ipcMain.handle('scheduledTask:list', async () => {
    try {
      const tasks = getScheduledTaskStore().listTasks();
      return { success: true, tasks };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to list tasks' };
    }
  });

  ipcMain.handle('scheduledTask:get', async (_event, id: string) => {
    try {
      const task = getScheduledTaskStore().getTask(id);
      return { success: true, task };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to get task' };
    }
  });

  ipcMain.handle('scheduledTask:create', async (_event, input: unknown) => {
    try {
      const coworkConfig = getCoworkStore().getConfig();
      const normalizedInput = input && typeof input === 'object' ? { ...input } : {};
      const candidateWorkingDirectory = typeof (normalizedInput as Record<string, unknown>).workingDirectory === 'string' && String((normalizedInput as Record<string, unknown>).workingDirectory).trim()
        ? (normalizedInput as Record<string, string>).workingDirectory
        : coworkConfig.workingDirectory;
      (normalizedInput as Record<string, string>).workingDirectory = resolveExistingTaskWorkingDirectory(candidateWorkingDirectory);

      const task = getScheduledTaskStore().createTask(normalizedInput as ScheduledTaskInput);
      getScheduler().reschedule();
      return { success: true, task };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to create task' };
    }
  });

  ipcMain.handle('scheduledTask:update', async (_event, id: string, input: unknown) => {
    try {
      const taskStore = getScheduledTaskStore();
      const existingTask = taskStore.getTask(id);
      if (!existingTask) {
        return { success: false, error: `Task not found: ${id}` };
      }

      const coworkConfig = getCoworkStore().getConfig();
      const normalizedInput = input && typeof input === 'object' ? { ...input } : {};
      const candidateWorkingDirectory = typeof (normalizedInput as Record<string, unknown>).workingDirectory === 'string'
        ? (String((normalizedInput as Record<string, unknown>).workingDirectory).trim() || existingTask.workingDirectory || coworkConfig.workingDirectory)
        : (existingTask.workingDirectory || coworkConfig.workingDirectory);
      (normalizedInput as Record<string, string>).workingDirectory = resolveExistingTaskWorkingDirectory(candidateWorkingDirectory);

      const task = taskStore.updateTask(id, normalizedInput);
      getScheduler().reschedule();
      return { success: true, task };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update task' };
    }
  });

  ipcMain.handle('scheduledTask:delete', async (_event, id: string) => {
    try {
      getScheduler().stopTask(id);
      const result = getScheduledTaskStore().deleteTask(id);
      // 运行记录连带清理（统一 task_runs 表；未发布不留孤儿历史）
      getTaskRunStore().deleteByTask('scheduled', id);
      getScheduler().reschedule();
      return { success: true, result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to delete task' };
    }
  });

  ipcMain.handle('scheduledTask:toggle', async (_event, id: string, enabled: boolean) => {
    try {
      const { task, warning } = getScheduledTaskStore().toggleTask(id, enabled);
      getScheduler().reschedule();
      return { success: true, task, warning };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to toggle task' };
    }
  });

  ipcMain.handle('scheduledTask:runManually', async (_event, id: string) => {
    try {
      getScheduler().runManually(id).catch((err) => {
        console.error(`[IPC] Manual run failed for ${id}:`, err);
      });
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to run task' };
    }
  });

  ipcMain.handle('scheduledTask:stop', async (_event, id: string) => {
    try {
      const result = getScheduler().stopTask(id);
      return { success: true, result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to stop task' };
    }
  });

  // 运行记录查询走统一 task_runs 表（内部任务中心），出口转渲染层 ScheduledTaskRun 契约。
  // countRuns/listAllRuns 已随 AllRunsHistory「历史」tab 移除而删除（全量视角由内部任务视图接管）。
  ipcMain.handle('scheduledTask:listRuns', async (_event, taskId: string, limit?: number, offset?: number) => {
    try {
      const runs = getTaskRunStore()
        .listRuns('scheduled', taskId, limit ?? 100, offset ?? 0)
        .map((row) => rowToScheduledRun(row));
      return { success: true, runs };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to list runs' };
    }
  });
};
