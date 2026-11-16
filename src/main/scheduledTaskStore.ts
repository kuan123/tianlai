import { Database } from 'sql.js';
import { v4 as uuidv4 } from 'uuid';
import { CronExpressionParser } from 'cron-parser';
import type { TaskRunRow } from './taskRunStore';

// Types for scheduled tasks (main process side)
export type TaskLastStatus = 'success' | 'error' | 'running' | null;

export interface TaskState {
  nextRunAtMs: number | null;
  lastRunAtMs: number | null;
  lastStatus: TaskLastStatus;
  lastError: string | null;
  lastDurationMs: number | null;
  runningAtMs: number | null;
  consecutiveErrors: number;
}

export interface Schedule {
  type: 'at' | 'interval' | 'cron';
  datetime?: string;
  intervalMs?: number;
  unit?: 'minutes' | 'hours' | 'days';
  value?: number;
  expression?: string;
}

export interface ScheduledTask {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  schedule: Schedule;
  prompt: string;
  workingDirectory: string;
  systemPrompt: string;
  executionMode: 'auto' | 'local' | 'sandbox';
  expiresAt: string | null;
  state: TaskState;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledTaskRun {
  id: string;
  taskId: string;
  sessionId: string | null;
  status: 'running' | 'success' | 'error';
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
  trigger: 'scheduled' | 'manual';
}

export interface ScheduledTaskInput {
  name: string;
  description: string;
  schedule: Schedule;
  prompt: string;
  workingDirectory: string;
  systemPrompt: string;
  executionMode: 'auto' | 'local' | 'sandbox';
  expiresAt: string | null;
  enabled: boolean;
}

// Raw DB row types
interface TaskRow {
  id: string;
  name: string;
  description: string;
  enabled: number;
  schedule_json: string;
  prompt: string;
  working_directory: string;
  system_prompt: string;
  execution_mode: string;
  expires_at: string | null;
  next_run_at_ms: number | null;
  last_run_at_ms: number | null;
  last_status: string | null;
  last_error: string | null;
  last_duration_ms: number | null;
  running_at_ms: number | null;
  consecutive_errors: number;
  created_at: string;
  updated_at: string;
}

export class ScheduledTaskStore {
  private db: Database;
  private saveDb: () => void;

  constructor(db: Database, saveDb: () => void) {
    this.db = db;
    this.saveDb = saveDb;
    this.resetStuckRunningTasks();
  }

  // Helper method to get a single row from query result
  private getOne<T>(sql: string, params: (string | number | null)[] = []): T | undefined {
    const result = this.db.exec(sql, params);
    if (!result[0]?.values[0]) return undefined;
    const columns = result[0].columns;
    const values = result[0].values[0];
    const row: Record<string, unknown> = {};
    columns.forEach((col, i) => {
      row[col] = values[i];
    });
    return row as T;
  }

  // Helper method to get all rows from query result
  private getAll<T>(sql: string, params: (string | number | null)[] = []): T[] {
    const result = this.db.exec(sql, params);
    if (!result[0]?.values) return [];
    const columns = result[0].columns;
    return result[0].values.map((values) => {
      const row: Record<string, unknown> = {};
      columns.forEach((col, i) => {
        row[col] = values[i];
      });
      return row as T;
    });
  }

  // --- Startup ---

  private resetStuckRunningTasks(): void {
    try {
      // 运行行的启动重置在 taskRunStore.resetStuckRunning（统一表）；这里只重置任务状态
      this.db.run(`
        UPDATE scheduled_tasks
        SET running_at_ms = NULL,
            last_status = 'error',
            last_error = 'Application was closed during execution'
        WHERE running_at_ms IS NOT NULL
      `);

      this.saveDb();
    } catch (error) {
      console.warn('Failed to reset stuck running tasks:', error);
    }
  }

  // --- Task CRUD ---

  listTasks(): ScheduledTask[] {
    const rows = this.getAll<TaskRow>(
      'SELECT * FROM scheduled_tasks ORDER BY created_at DESC'
    );
    return rows.map((row) => this.rowToTask(row));
  }

  getTask(id: string): ScheduledTask | null {
    const row = this.getOne<TaskRow>(
      'SELECT * FROM scheduled_tasks WHERE id = ?',
      [id]
    );
    return row ? this.rowToTask(row) : null;
  }

  createTask(input: ScheduledTaskInput): ScheduledTask {
    const id = uuidv4();
    const now = new Date().toISOString();
    const nextRunAtMs = input.enabled ? this.calculateNextRunTime(input.schedule, null) : null;

    this.db.run(`
      INSERT INTO scheduled_tasks
        (id, name, description, enabled, schedule_json, prompt,
         working_directory, system_prompt, execution_mode, expires_at,
         next_run_at_ms, consecutive_errors, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `, [
      id, input.name, input.description,
      input.enabled ? 1 : 0,
      JSON.stringify(input.schedule),
      input.prompt,
      input.workingDirectory, input.systemPrompt, input.executionMode,
      input.expiresAt ?? null,
      nextRunAtMs,
      now, now,
    ]);

    this.saveDb();
    return this.getTask(id)!;
  }

  updateTask(id: string, input: Partial<ScheduledTaskInput>): ScheduledTask | null {
    const existing = this.getTask(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const name = input.name ?? existing.name;
    const description = input.description ?? existing.description;
    const enabled = input.enabled ?? existing.enabled;
    const schedule = input.schedule ?? existing.schedule;
    const prompt = input.prompt ?? existing.prompt;
    const workingDirectory = input.workingDirectory ?? existing.workingDirectory;
    const systemPrompt = input.systemPrompt ?? existing.systemPrompt;
    const executionMode = input.executionMode ?? existing.executionMode;
    const expiresAt = input.expiresAt !== undefined ? input.expiresAt : existing.expiresAt;

    // Recalculate next run if schedule or enabled changed
    let nextRunAtMs = existing.state.nextRunAtMs;
    if (input.schedule !== undefined || input.enabled !== undefined) {
      nextRunAtMs = enabled
        ? this.calculateNextRunTime(schedule, existing.state.lastRunAtMs)
        : null;
    }

    this.db.run(`
      UPDATE scheduled_tasks
      SET name = ?, description = ?, enabled = ?, schedule_json = ?,
          prompt = ?, working_directory = ?, system_prompt = ?,
          execution_mode = ?, expires_at = ?,
          next_run_at_ms = ?, updated_at = ?
      WHERE id = ?
    `, [
      name, description,
      enabled ? 1 : 0,
      JSON.stringify(schedule),
      prompt, workingDirectory,
      systemPrompt, executionMode,
      expiresAt,
      nextRunAtMs, now, id,
    ]);

    this.saveDb();
    return this.getTask(id)!;
  }

  deleteTask(id: string): boolean {
    // 运行行的连带清理在 scheduledTaskIpc.delete 调 taskRunStore.deleteByTask（统一表）
    this.db.run('DELETE FROM scheduled_tasks WHERE id = ?', [id]);
    this.saveDb();
    return true;
  }

  toggleTask(id: string, enabled: boolean): { task: ScheduledTask | null; warning: string | null } {
    const task = this.updateTask(id, { enabled });
    if (!task || !enabled) return { task, warning: null };

    const warning = this.validateTaskActivation(task);
    return { task, warning };
  }

  /**
   * Check if a task can meaningfully run after being enabled.
   * Returns a warning string if the task will never fire, null otherwise.
   */
  validateTaskActivation(task: ScheduledTask): string | null {
    const now = Date.now();
    const todayStr = new Date().toISOString().slice(0, 10);

    // Check: "at" type task with past datetime → will never fire
    if (task.schedule.type === 'at' && task.schedule.datetime) {
      const targetMs = new Date(task.schedule.datetime).getTime();
      if (targetMs <= now) {
        return 'TASK_AT_PAST';
      }
    }

    // Check: expiresAt is today or in the past → task expired
    if (task.expiresAt && task.expiresAt <= todayStr) {
      return 'TASK_EXPIRED';
    }

    return null;
  }

  // --- Task State Updates (called by Scheduler) ---

  markTaskRunning(id: string, runningAtMs: number): void {
    this.db.run(`
      UPDATE scheduled_tasks
      SET running_at_ms = ?, last_status = 'running', updated_at = ?
      WHERE id = ?
    `, [runningAtMs, new Date().toISOString(), id]);
    this.saveDb();
  }

  markTaskCompleted(
    id: string,
    success: boolean,
    durationMs: number,
    error: string | null,
    schedule: Schedule
  ): void {
    const now = Date.now();
    const task = this.getTask(id);
    const consecutiveErrors = success ? 0 : (task?.state.consecutiveErrors ?? 0) + 1;
    const nextRunAtMs = task?.enabled ? this.calculateNextRunTime(schedule, now) : null;

    this.db.run(`
      UPDATE scheduled_tasks
      SET running_at_ms = NULL,
          last_run_at_ms = ?,
          last_status = ?,
          last_error = ?,
          last_duration_ms = ?,
          consecutive_errors = ?,
          next_run_at_ms = ?,
          updated_at = ?
      WHERE id = ?
    `, [
      now,
      success ? 'success' : 'error',
      error,
      durationMs,
      consecutiveErrors,
      nextRunAtMs,
      new Date().toISOString(),
      id,
    ]);

    this.saveDb();
  }

  // --- Run History ---
  // 运行记录 CRUD 已并入统一 task_runs 表（taskRunStore.ts，内部任务中心）；
  // 渲染层 ScheduledTaskRun 契约的查询与转换见 scheduledTaskIpc（rowToScheduledRun）。

  // --- Scheduler Queries ---

  getDueTasks(nowMs: number): ScheduledTask[] {
    const todayStr = new Date(nowMs).toISOString().slice(0, 10);
    const rows = this.getAll<TaskRow>(`
      SELECT * FROM scheduled_tasks
      WHERE enabled = 1
        AND next_run_at_ms IS NOT NULL
        AND next_run_at_ms <= ?
        AND running_at_ms IS NULL
        AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY next_run_at_ms ASC
    `, [nowMs, todayStr]);
    return rows.map((row) => this.rowToTask(row));
  }

  getNextDueTimeMs(): number | null {
    const todayStr = new Date().toISOString().slice(0, 10);
    const row = this.getOne<{ min_time: number | null }>(
      `SELECT MIN(next_run_at_ms) as min_time
       FROM scheduled_tasks
       WHERE enabled = 1
         AND next_run_at_ms IS NOT NULL
         AND running_at_ms IS NULL
         AND (expires_at IS NULL OR expires_at > ?)`,
      [todayStr]
    );
    return row?.min_time ?? null;
  }

  // --- Helpers ---

  calculateNextRunTime(schedule: Schedule, lastRunAtMs: number | null): number | null {
    const now = Date.now();

    switch (schedule.type) {
      case 'at': {
        if (!schedule.datetime) return null;
        const targetMs = new Date(schedule.datetime).getTime();
        return targetMs > now ? targetMs : null;
      }
      case 'interval': {
        const intervalMs = schedule.intervalMs ?? 60000;
        if (lastRunAtMs) {
          return Math.max(lastRunAtMs + intervalMs, now);
        }
        return now + intervalMs;
      }
      case 'cron': {
        if (!schedule.expression) return null;
        return this.getNextCronTime(schedule.expression, now);
      }
      default:
        return null;
    }
  }

  private getNextCronTime(expression: string, afterMs: number): number | null {
    try {
      const interval = CronExpressionParser.parse(expression, {
        currentDate: new Date(afterMs),
      });
      return interval.next().toDate().getTime();
    } catch {
      return null;
    }
  }

  private rowToTask(row: TaskRow): ScheduledTask {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      enabled: row.enabled === 1,
      schedule: JSON.parse(row.schedule_json),
      prompt: row.prompt,
      workingDirectory: row.working_directory,
      systemPrompt: row.system_prompt,
      executionMode: row.execution_mode as 'auto' | 'local' | 'sandbox',
      expiresAt: row.expires_at,
      state: {
        nextRunAtMs: row.next_run_at_ms,
        lastRunAtMs: row.last_run_at_ms,
        lastStatus: row.last_status as TaskLastStatus,
        lastError: row.last_error,
        lastDurationMs: row.last_duration_ms,
        runningAtMs: row.running_at_ms,
        consecutiveErrors: row.consecutive_errors,
      },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

/** 统一表行 → 渲染层 ScheduledTaskRun 契约（ISO 时间戳；scheduler 推送与 IPC 查询共用） */
export const rowToScheduledRun = (row: TaskRunRow): ScheduledTaskRun => ({
  id: row.id,
  taskId: row.taskKey,
  sessionId: row.sessionId,
  status: row.status,
  startedAt: new Date(row.startedAt).toISOString(),
  finishedAt: row.finishedAt != null ? new Date(row.finishedAt).toISOString() : null,
  durationMs: row.durationMs,
  error: row.error,
  trigger: row.trigger === 'manual' ? 'manual' : 'scheduled',
});
