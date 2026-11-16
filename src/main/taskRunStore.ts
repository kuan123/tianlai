// taskRunStore — 内部任务中心统一执行记录（task_runs 表）：定时任务 / IM 机器人拉起的
// 会话，每次「另起任务」的执行都落一行（状态/起止/
// 耗时/触发/错误/来源私有 meta），run↔cowork 会话经 session_id 绑定（轨迹查看入口）。
// 渲染层「内部任务」视图左栏直接列最近运行（会话），中栏只读对话流、右栏轨迹抽屉按需展开。
//
// 定时任务域的运行记录自本表起收口（原 scheduled_task_runs 一次性 JS 迁移入内后删表）；
// 老契约（ScheduledTaskRun 形状/ISO 时间戳）的转换在 scheduledTaskIpc 层做，本表统一存 ms。
import type { Database } from 'sql.js';
import type { SqliteStore } from './sqliteStore';
import { v4 as uuidv4 } from 'uuid';

export type TaskRunSource = 'scheduled' | 'imbot';

export type TaskRunStatus = 'running' | 'success' | 'error';

/** task_runs 行（meta 已反序列化；时间统一 ms） */
export interface TaskRunRow {
  id: string;
  source: TaskRunSource;
  taskKey: string;
  taskName: string;
  sessionId: string | null;
  status: TaskRunStatus;
  trigger: string;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  error: string | null;
  meta: Record<string, unknown> | null;
}

interface RawRunRow {
  id: string;
  source: string;
  task_key: string;
  task_name: string;
  session_id: string | null;
  status: string;
  trigger: string;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  error: string | null;
  meta_json: string | null;
}

export class TaskRunStore {
  private db: Database;
  private saveDb: () => void;

  constructor(store: SqliteStore) {
    this.db = store.getDatabase();
    this.saveDb = store.getSaveFunction();
    this.ensureTable();
    this.migrateScheduledRuns();
    this.resetStuckRunning();
  }

  private ensureTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS task_runs (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        task_key TEXT NOT NULL,
        task_name TEXT NOT NULL DEFAULT '',
        session_id TEXT,
        status TEXT NOT NULL,
        trigger TEXT NOT NULL DEFAULT '',
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        duration_ms INTEGER,
        error TEXT,
        meta_json TEXT
      );
    `);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_task_runs_task ON task_runs(source, task_key);`);
    this.db.run(`CREATE INDEX IF NOT EXISTS idx_task_runs_started ON task_runs(started_at DESC);`);
  }

  /** 一次性迁移：scheduled_task_runs → task_runs（幂等：新表已有 scheduled 行即跳过；
   *  ISO 时间戳转 ms、task_name 经 scheduled_tasks 回填）。迁移后老表删除 */
  private migrateScheduledRuns(): void {
    try {
      const hasOldTable = this.db.exec(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='scheduled_task_runs'",
      ).length > 0;
      if (!hasOldTable) return;
      const migrated = this.db.exec(
        "SELECT COUNT(*) FROM task_runs WHERE source = 'scheduled'",
      )[0]?.values?.[0]?.[0];
      if (Number(migrated) > 0) return;
      const rows = this.db.exec(
        `SELECT r.id, r.task_id, r.session_id, r.status, r.started_at, r.finished_at,
                r.duration_ms, r.error, r.trigger_type,
                COALESCE((SELECT name FROM scheduled_tasks WHERE id = r.task_id), '') AS task_name
         FROM scheduled_task_runs r`,
      )[0];
      if (rows?.values?.length) {
        const columns = rows.columns;
        for (const values of rows.values) {
          const row: Record<string, unknown> = {};
          columns.forEach((col, i) => { row[col] = values[i]; });
          const toMs = (iso: unknown): number | null =>
            typeof iso === 'string' && iso ? new Date(iso).getTime() : null;
          this.db.run(
            `INSERT OR IGNORE INTO task_runs
               (id, source, task_key, task_name, session_id, status, trigger, started_at, finished_at, duration_ms, error, meta_json)
             VALUES (?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
            [
              String(row.id), String(row.task_key ?? row.task_id), String(row.task_name ?? ''),
              row.session_id ? String(row.session_id) : null,
              String(row.status ?? 'error'), String(row.trigger_type ?? 'scheduled'),
              toMs(row.started_at) ?? Date.now(), toMs(row.finished_at),
              typeof row.duration_ms === 'number' ? row.duration_ms : null,
              row.error ? String(row.error) : null,
            ],
          );
        }
        this.saveDb();
        console.log(`[TaskRunStore] migrated ${rows.values.length} scheduled_task_runs rows into task_runs`);
      }
      this.db.run('DROP TABLE IF EXISTS scheduled_task_runs');
      this.saveDb();
    } catch (error) {
      console.warn('[TaskRunStore] scheduled runs migration failed:', error);
    }
  }

  /** 应用关闭时挂在 running 的运行统一改判失败（scheduledTaskStore.resetStuckRunningTasks 同款；
   *  duration 留空——中断时刻不可知）。只在构造时调用一次，不影响启动后新建的 running */
  private resetStuckRunning(): void {
    try {
      this.db.run(
        `UPDATE task_runs SET status = 'error', finished_at = ?, duration_ms = NULL,
            error = 'Application was closed during execution'
         WHERE status = 'running'`,
        [Date.now()],
      );
      this.saveDb();
    } catch (error) {
      console.warn('[TaskRunStore] reset stuck running failed:', error);
    }
  }

  // ---------- 写入 ----------

  createRunning(
    source: TaskRunSource,
    taskKey: string,
    taskName: string,
    trigger: string,
    meta: Record<string, unknown> | null = null,
  ): TaskRunRow {
    const id = uuidv4();
    this.db.run(
      `INSERT INTO task_runs (id, source, task_key, task_name, status, trigger, started_at, meta_json)
       VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`,
      [id, source, taskKey, taskName.slice(0, 200), trigger, Date.now(), meta ? JSON.stringify(meta) : null],
    );
    this.saveDb();
    return this.getRun(id)!;
  }

  /** 带终态直插（executions.json 存量迁移用：起止/状态外域已知，不经 running 中转） */
  insertRun(row: Omit<TaskRunRow, 'id'>): TaskRunRow {
    const id = uuidv4();
    this.db.run(
      `INSERT INTO task_runs
         (id, source, task_key, task_name, session_id, status, trigger, started_at, finished_at, duration_ms, error, meta_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, row.source, row.taskKey, row.taskName.slice(0, 200), row.sessionId,
        row.status, row.trigger, row.startedAt, row.finishedAt, row.durationMs,
        row.error, row.meta ? JSON.stringify(row.meta) : null,
      ],
    );
    this.saveDb();
    return this.getRun(id)!;
  }

  /** 会话建立后回填绑定（记录先行落库，会话稍后创建） */
  bindSession(runId: string, sessionId: string): void {
    this.db.run('UPDATE task_runs SET session_id = ? WHERE id = ?', [sessionId, runId]);
    this.saveDb();
  }

  /** 终态收口：duration 由 started_at 差值现算；error 不截断（读侧截断）。终态不可变——
   *  只对 running 行生效（多收口源先到先得：手动终止先收口 error 后，各域迟到的
   *  success 收口不再覆盖） */
  completeRun(runId: string, status: 'success' | 'error', error: string | null = null): void {
    this.db.run(
      `UPDATE task_runs SET status = ?, finished_at = ?, duration_ms = ? - started_at, error = ? WHERE id = ? AND status = 'running'`,
      [status, Date.now(), Date.now(), error, runId],
    );
    this.saveDb();
  }

  /** 按任务收口最新一条 running（IM 会话终态钩子用；无 running 行时 no-op——
   *  IM「新拉起会话=一次运行」，后续 turn 的 complete 事件找不到 running 自然跳过） */
  completeLatestRunning(source: TaskRunSource, taskKey: string, status: 'success' | 'error', error: string | null = null): void {
    const rows = this.getAll<{ id: string }>(
      `SELECT id FROM task_runs WHERE source = ? AND task_key = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1`,
      [source, taskKey],
    );
    if (rows.length === 0) return;
    this.completeRun(rows[0].id, status, error);
  }

  /** 删除任务时连带清运行（定时任务 deleteTask 调用） */
  deleteByTask(source: TaskRunSource, taskKey: string): void {
    this.db.run('DELETE FROM task_runs WHERE source = ? AND task_key = ?', [source, taskKey]);
    this.saveDb();
  }

  /** 每任务保留最近 keep 条（定时任务完成时调用，100 条/任务口径不变） */
  pruneByTask(source: TaskRunSource, taskKey: string, keep = 100): void {
    const keepRows = this.getAll<{ id: string }>(
      `SELECT id FROM task_runs WHERE source = ? AND task_key = ? ORDER BY started_at DESC LIMIT ?`,
      [source, taskKey, keep],
    );
    if (keepRows.length === 0) return;
    const placeholders = keepRows.map(() => '?').join(',');
    this.db.run(
      `DELETE FROM task_runs WHERE source = ? AND task_key = ? AND id NOT IN (${placeholders})`,
      [source, taskKey, ...keepRows.map((r) => r.id)],
    );
    this.saveDb();
  }

  // ---------- 查询 ----------

  getRun(id: string): TaskRunRow | null {
    const rows = this.getAll<RawRunRow>('SELECT * FROM task_runs WHERE id = ?', [id]);
    return rows.length > 0 ? this.rowToRun(rows[0]) : null;
  }

  /** 按会话反查（internalTask:viewSession 跳转定位：sessionId → 所属任务） */
  locateBySession(sessionId: string): TaskRunRow | null {
    const rows = this.getAll<RawRunRow>(
      'SELECT * FROM task_runs WHERE session_id = ? ORDER BY started_at DESC LIMIT 1',
      [sessionId],
    );
    return rows.length > 0 ? this.rowToRun(rows[0]) : null;
  }

  listRuns(source: TaskRunSource, taskKey: string, limit = 100, offset = 0): TaskRunRow[] {
    return this.getAll<RawRunRow>(
      `SELECT * FROM task_runs WHERE source = ? AND task_key = ? ORDER BY started_at DESC LIMIT ? OFFSET ?`,
      [source, taskKey, limit, offset],
    ).map((row) => this.rowToRun(row));
  }

  /** 跨任务最近运行（内部任务左栏会话列表：可选来源过滤，按启动时间倒序） */
  listRecentRuns(source?: TaskRunSource, limit = 200): TaskRunRow[] {
    const where = source ? 'WHERE source = ?' : '';
    const params: (string | number)[] = source ? [source, limit] : [limit];
    return this.getAll<RawRunRow>(
      `SELECT * FROM task_runs ${where} ORDER BY started_at DESC LIMIT ?`,
      params,
    ).map((row) => this.rowToRun(row));
  }

  /** 任务维度行数（IM 复用旧映射时的「认领」判据：从未记过 run 才补记） */
  countByTask(source: TaskRunSource, taskKey: string): number {
    const result = this.db.exec(
      'SELECT COUNT(*) FROM task_runs WHERE source = ? AND task_key = ?',
      [source, taskKey],
    );
    return Number(result[0]?.values?.[0]?.[0] ?? 0);
  }

  // ---------- 内部 ----------

  private getAll<T>(sql: string, params: (string | number | null)[] = []): T[] {
    const result = this.db.exec(sql, params);
    if (!result[0]?.values) return [];
    const columns = result[0].columns;
    return result[0].values.map((values) => {
      const row: Record<string, unknown> = {};
      columns.forEach((col, i) => { row[col] = values[i]; });
      return row as T;
    });
  }

  private rowToRun(row: RawRunRow): TaskRunRow {
    let meta: Record<string, unknown> | null = null;
    if (row.meta_json) {
      try { meta = JSON.parse(row.meta_json); } catch { meta = null; }
    }
    return {
      id: row.id,
      source: row.source as TaskRunSource,
      taskKey: row.task_key,
      taskName: row.task_name,
      sessionId: row.session_id,
      status: row.status as TaskRunStatus,
      trigger: row.trigger,
      startedAt: Number(row.started_at),
      finishedAt: row.finished_at != null ? Number(row.finished_at) : null,
      durationMs: row.duration_ms != null ? Number(row.duration_ms) : null,
      error: row.error,
      meta,
    };
  }
}

// ---------- 模块单例（main.ts whenReady 内 initStore 之后 init；各域懒取） ----------

let taskRunStoreInstance: TaskRunStore | null = null;

export const initTaskRunStore = (store: SqliteStore): void => {
  taskRunStoreInstance = new TaskRunStore(store);
};

export const getTaskRunStore = (): TaskRunStore => {
  if (!taskRunStoreInstance) {
    throw new Error('TaskRunStore not initialized. Call initTaskRunStore() first.');
  }
  return taskRunStoreInstance;
};

/** 未初始化时安全取（可选消费方用；主路径用 getTaskRunStore 显式失败） */
export const getTaskRunStoreOrNull = (): TaskRunStore | null => taskRunStoreInstance;
