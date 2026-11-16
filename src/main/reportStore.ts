// 周报生成历史（weekly_reports 表）：每次生成成功自动存档，Modal 可载入/删除。
// 设计见 temp-code/weekly-report-enhance-design.md。独立于 historyStore 的记录/事项两表语义。
import { ipcMain } from 'electron';
import crypto from 'crypto';
import type { SqliteStore } from './sqliteStore';

/** 单份周报上限（Markdown 文本足够） */
const MAX_CONTENT_LEN = 100_000;
/** 历史列表单次返回条数 */
const LIST_LIMIT = 50;

export interface WeeklyReportRow {
  id: string;
  title: string;
  rangeStart: number;
  rangeEnd: number;
  content: string;
  createdAt: number;
}

export const initReportStore = (store: SqliteStore): void => {
  const db = store.getDatabase();
  const save = store.getSaveFunction();

  db.run(`
    CREATE TABLE IF NOT EXISTS weekly_reports (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      range_start INTEGER NOT NULL,
      range_end INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  save();

  ipcMain.handle('report:save', (_e, payload: unknown) => {
    const p = payload as Partial<WeeklyReportRow> | null;
    if (!p || typeof p.title !== 'string' || !Number.isFinite(Number(p.rangeStart)) || !Number.isFinite(Number(p.rangeEnd)) || typeof p.content !== 'string') {
      return { success: false, error: 'bad payload' };
    }
    const id = crypto.randomUUID();
    db.run(
      'INSERT INTO weekly_reports (id, title, range_start, range_end, content, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, p.title.slice(0, 100), Number(p.rangeStart), Number(p.rangeEnd), p.content.slice(0, MAX_CONTENT_LEN), Date.now()]
    );
    save();
    return { success: true, id };
  });

  ipcMain.handle('report:list', () => {
    try {
      const result = db.exec('SELECT id, title, range_start, range_end, created_at FROM weekly_reports ORDER BY created_at DESC LIMIT ?', [LIST_LIMIT]);
      return (result[0]?.values ?? []).map((row) => ({
        id: row[0] as string,
        title: row[1] as string,
        rangeStart: row[2] as number,
        rangeEnd: row[3] as number,
        createdAt: row[4] as number,
      }));
    } catch (error) {
      console.error('[ReportStore] list failed:', error);
      return [];
    }
  });

  ipcMain.handle('report:get', (_e, id: unknown) => {
    if (typeof id !== 'string') return null;
    try {
      const result = db.exec('SELECT id, title, range_start, range_end, content, created_at FROM weekly_reports WHERE id = ?', [id]);
      const row = result[0]?.values[0];
      if (!row) return null;
      return {
        id: row[0] as string,
        title: row[1] as string,
        rangeStart: row[2] as number,
        rangeEnd: row[3] as number,
        content: row[4] as string,
        createdAt: row[5] as number,
      } satisfies WeeklyReportRow;
    } catch (error) {
      console.error('[ReportStore] get failed:', error);
      return null;
    }
  });

  ipcMain.handle('report:delete', (_e, id: unknown) => {
    if (typeof id !== 'string') return { success: false };
    db.run('DELETE FROM weekly_reports WHERE id = ?', [id]);
    save();
    return { success: true };
  });
};
