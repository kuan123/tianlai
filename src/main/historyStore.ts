// 语音输入历史（时间线）：记录每次语音输入的起止时间与文本，音频以 WAV 落盘
// 事项（matters）：LLM 将语音记录归类到事项，事项持有大模型生成的总结
import { app, ipcMain } from 'electron';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { SqlValue } from 'sql.js';
import type { SqliteStore } from './sqliteStore';
import { getByMatter as mailByMatter } from './libs/mailArchive';

export interface VoiceHistoryRecord {
  id: string;
  startedAt: number;
  endedAt: number;
  rawText: string;
  text: string;
  asrModel: string;
  sampleRate: number;
  durationMs: number;
  audioPath: string | null;
  createdAt: number;
  /** 归属事项（LLM 归类后写入；null=未归属） */
  matterId: string | null;
  /** 归类状态：pending 待处理 / assigned 已归属 / skipped 琐碎内容不归属 */
  matterStatus: string;
  /** 多主题拆分的父记录 id（子片段挂根记录；null=根记录/未拆分）。时间线只显示根记录 */
  parentId: string | null;
}

export interface MatterRecord {
  id: string;
  name: string;
  summary: string;
  /** 总结 JSON：{ issues, points, decisions, openQuestions: string[] } */
  analysis: string | null;
  /** pending / processing / done / failed */
  analysisStatus: string;
  createdAt: number;
  updatedAt: number;
  /** 完结时间戳（0=进行中）；完结后不再参与归类/提炼，同名新内容另建新事项 */
  completedAt: number;
}

/** 录音保留天数（启动时清理更早的记录与音频文件） */
const RETENTION_DAYS = 30;

/** 录音目录：固定 userData 下 voice-recordings（随用户数据目录整体迁移，不再单独配置） */
const getRecordingsDir = (): string => path.join(app.getPath('userData'), 'voice-recordings');

let historyStoreRef: SqliteStore | null = null;

/** 卸载标记：把当前录音目录写入 userData/uninstall-recordings.txt（UTF-16LE 无 BOM），供 NSIS 卸载界面「删除录音文件」读取 */

/** 'YYYY-MM-DD'（本地时区）→ 该日 0 点时间戳 */
const parseDateKey = (dateKey: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return null;
  const ts = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isFinite(ts) ? ts : null;
};

const dateKeyOf = (ts: number): string => {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export const initHistoryStore = (store: SqliteStore): void => {
  historyStoreRef = store;
  const db = store.getDatabase();
  const save = store.getSaveFunction();

  db.run(`
    CREATE TABLE IF NOT EXISTS voice_history (
      id TEXT PRIMARY KEY,
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL,
      raw_text TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL DEFAULT '',
      asr_model TEXT NOT NULL DEFAULT '',
      sample_rate INTEGER NOT NULL DEFAULT 16000,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      audio_path TEXT,
      created_at INTEGER NOT NULL,
      matter_id TEXT,
      matter_status TEXT NOT NULL DEFAULT 'pending',
      parent_id TEXT
    );
  `);
  db.run(`CREATE INDEX IF NOT EXISTS idx_voice_history_started_at ON voice_history(started_at);`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_voice_history_matter_id ON voice_history(matter_id);`);

  db.run(`
    CREATE TABLE IF NOT EXISTS matters (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      analysis TEXT,
      analysis_status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER NOT NULL DEFAULT 0
    );
  `);

  const queryAll = (sql: string, params: SqlValue[]): unknown[][] => {
    const result = db.exec(sql, params);
    return result[0]?.values ?? [];
  };

  // 多主题拆分迁移：老库补 parent_id 列（新库建表语句已含）
  try {
    const cols = queryAll('PRAGMA table_info(voice_history)', []);
    if (cols.length > 0 && !cols.some((c) => c[1] === 'parent_id')) {
      db.run('ALTER TABLE voice_history ADD COLUMN parent_id TEXT');
    }
  } catch (error) {
    console.warn('[History] parent_id migration failed:', error);
  }
  // 事项完结标记迁移：老库补 completed_at 列（新库建表语句已含）
  try {
    const cols = queryAll('PRAGMA table_info(matters)', []);
    if (cols.length > 0 && !cols.some((c) => c[1] === 'completed_at')) {
      db.run('ALTER TABLE matters ADD COLUMN completed_at INTEGER NOT NULL DEFAULT 0');
    }
  } catch (error) {
    console.warn('[History] completed_at migration failed:', error);
  }
  db.run(`CREATE INDEX IF NOT EXISTS idx_voice_history_parent_id ON voice_history(parent_id);`);

  const mapRow = (row: unknown[]): VoiceHistoryRecord => ({
    id: row[0] as string,
    startedAt: row[1] as number,
    endedAt: row[2] as number,
    rawText: row[3] as string,
    text: row[4] as string,
    asrModel: row[5] as string,
    sampleRate: row[6] as number,
    durationMs: row[7] as number,
    audioPath: (row[8] as string | null) ?? null,
    createdAt: row[9] as number,
    matterId: (row[10] as string | null) ?? null,
    matterStatus: (row[11] as string) ?? 'pending',
    parentId: (row[12] as string | null) ?? null,
  });

  const mapMatterRow = (row: unknown[]): MatterRecord => ({
    id: row[0] as string,
    name: row[1] as string,
    summary: row[2] as string,
    analysis: (row[3] as string | null) ?? null,
    analysisStatus: row[4] as string,
    createdAt: row[5] as number,
    updatedAt: row[6] as number,
    completedAt: (row[7] as number) ?? 0,
  });

  const RECORD_COLUMNS = 'id, started_at, ended_at, raw_text, text, asr_model, sample_rate, duration_ms, audio_path, created_at, matter_id, matter_status, parent_id';

  ipcMain.handle('history:addRecord', (_e, record: Omit<VoiceHistoryRecord, 'audioPath' | 'createdAt' | 'matterId' | 'matterStatus'>, audioWav?: ArrayBuffer) => {
    try {
      let audioPath: string | null = null;
      if (audioWav && audioWav.byteLength > 44) {
        const dir = getRecordingsDir();
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        audioPath = `${record.id}.wav`;
        fs.writeFileSync(path.join(dir, audioPath), Buffer.from(audioWav));
      }
      const now = Date.now();
      db.run(`
        INSERT OR REPLACE INTO voice_history
          (id, started_at, ended_at, raw_text, text, asr_model, sample_rate, duration_ms, audio_path, created_at, matter_id, matter_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending')
      `, [record.id, record.startedAt, record.endedAt, record.rawText, record.text, record.asrModel,
          record.sampleRate, record.durationMs, audioPath, now]);
      save();
      return { success: true, audioPath };
    } catch (error) {
      console.error('[History] addRecord failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to add record' };
    }
  });

  // 某月（本地时区）每天的记录数：{ 'YYYY-MM-DD': count }
  ipcMain.handle('history:getMonthCounts', (_e, year: number, month: number) => {
    try {
      const monthStart = new Date(year, month - 1, 1).getTime();
      const monthEnd = new Date(year, month, 1).getTime();
      const rows = queryAll(
        'SELECT started_at FROM voice_history WHERE started_at >= ? AND started_at < ? AND parent_id IS NULL',
        [monthStart, monthEnd]
      );
      const counts: Record<string, number> = {};
      for (const row of rows) {
        const key = dateKeyOf(row[0] as number);
        counts[key] = (counts[key] ?? 0) + 1;
      }
      return counts;
    } catch (error) {
      console.error('[History] getMonthCounts failed:', error);
      return {};
    }
  });

  // 某天（本地时区 'YYYY-MM-DD'）的记录，按开始时间升序
  ipcMain.handle('history:getDay', (_e, dateKey: string) => {
    try {
      const dayStart = parseDateKey(dateKey);
      if (dayStart === null) return [];
      const rows = queryAll(
        `SELECT ${RECORD_COLUMNS} FROM voice_history WHERE started_at >= ? AND started_at < ? AND parent_id IS NULL ORDER BY started_at ASC`,
        [dayStart, dayStart + 86_400_000]
      );
      return rows.map(mapRow);
    } catch (error) {
      console.error('[History] getDay failed:', error);
      return [];
    }
  });

  ipcMain.handle('history:getRecord', (_e, id: string) => {
    try {
      const rows = queryAll(`SELECT ${RECORD_COLUMNS} FROM voice_history WHERE id = ?`, [id]);
      return rows[0] ? mapRow(rows[0]) : null;
    } catch (error) {
      console.error('[History] getRecord failed:', error);
      return null;
    }
  });

  // 时间范围内的记录（周报生成用），按开始时间升序
  ipcMain.handle('history:getRange', (_e, start: number, end: number) => {
    try {
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
      const rows = queryAll(
        `SELECT ${RECORD_COLUMNS} FROM voice_history WHERE started_at >= ? AND started_at < ? AND parent_id IS NULL ORDER BY started_at ASC`,
        [start, end]
      );
      return rows.map(mapRow);
    } catch (error) {
      console.error('[History] getRange failed:', error);
      return [];
    }
  });

  // 读取录音文件（渲染层转 Blob URL 播放）；不存在返回 null
  ipcMain.handle('history:readAudio', (_e, id: string) => {
    try {
      const rows = queryAll('SELECT audio_path FROM voice_history WHERE id = ?', [id]);
      const audioPath = rows[0]?.[0] as string | null | undefined;
      if (!audioPath) return null;
      const filePath = path.join(getRecordingsDir(), audioPath);
      if (!fs.existsSync(filePath)) return null;
      const buf = fs.readFileSync(filePath);
      // 去掉 Buffer 视图，返回底层 ArrayBuffer 的拷贝（结构化克隆安全）
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    } catch (error) {
      console.error('[History] readAudio failed:', error);
      return null;
    }
  });

  // 删除单条记录：DB 行 + 对应录音文件；该记录删空所属事项后顺带清掉空事项（与启动清理同口径）
  ipcMain.handle('history:deleteRecord', (_e, id: string) => {
    try {
      const rows = queryAll('SELECT audio_path FROM voice_history WHERE id = ?', [id]);
      const audioPath = rows[0]?.[0] as string | null | undefined;
      if (audioPath) {
        const filePath = path.join(getRecordingsDir(), audioPath);
        try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* ignore */ }
      }
      // 级联删除子片段（多主题拆分的 parent_id 挂本记录；音频文件与根共享，只删一次）
      db.run('DELETE FROM voice_history WHERE id = ? OR parent_id = ?', [id, id]);
      db.run('DELETE FROM matters WHERE id NOT IN (SELECT DISTINCT matter_id FROM voice_history WHERE matter_id IS NOT NULL)');
      save();
      return { success: true };
    } catch (error) {
      console.error('[History] deleteRecord failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to delete record' };
    }
  });

  // ==================== 事项（matters） ====================

  // 事项列表（含语音段/归档邮件数量），按更新时间倒序
  ipcMain.handle('matter:list', () => {
    try {
      const rows = queryAll(`
        SELECT m.id, m.name, m.summary, m.analysis, m.analysis_status, m.created_at, m.updated_at, m.completed_at,
               (SELECT COUNT(*) FROM voice_history v WHERE v.matter_id = m.id) AS segment_count,
               (SELECT COUNT(*) FROM mail_messages mm WHERE mm.matter_id = m.id) AS mail_count
        FROM matters m
        ORDER BY m.updated_at DESC
      `, []);
      return rows.map((row) => ({
        ...mapMatterRow(row),
        segmentCount: row[8] as number,
        mailCount: row[9] as number,
      }));
    } catch (error) {
      console.error('[Matter] list failed:', error);
      return [];
    }
  });

  // 单个事项 + 归属的语音段（按时间升序，含便签 text-note）+ 归档邮件（三源）
  ipcMain.handle('matter:get', (_e, id: string) => {
    try {
      const rows = queryAll('SELECT id, name, summary, analysis, analysis_status, created_at, updated_at, completed_at FROM matters WHERE id = ?', [id]);
      if (!rows[0]) return null;
      const segments = queryAll(
        `SELECT ${RECORD_COLUMNS} FROM voice_history WHERE matter_id = ? ORDER BY started_at ASC`,
        [id]
      ).map(mapRow);
      return { matter: mapMatterRow(rows[0]), segments, mailMessages: mailByMatter(id) };
    } catch (error) {
      console.error('[Matter] get failed:', error);
      return null;
    }
  });

  ipcMain.handle('matter:create', (_e, name: string, summary: string) => {
    try {
      const now = Date.now();
      const id = crypto.randomUUID();
      db.run(
        'INSERT INTO matters (id, name, summary, analysis, analysis_status, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)',
        [id, name, summary || '', 'pending', now, now]
      );
      save();
      return { id };
    } catch (error) {
      console.error('[Matter] create failed:', error);
      return null;
    }
  });

  // 更新事项（名称/摘要/总结/总结状态/完结标记），并刷新 updated_at
  ipcMain.handle('matter:update', (_e, id: string, patch: { name?: string; summary?: string; analysis?: string; analysisStatus?: string; completedAt?: number }) => {
    try {
      const sets: string[] = [];
      const params: SqlValue[] = [];
      if (patch.name !== undefined) { sets.push('name = ?'); params.push(patch.name); }
      if (patch.summary !== undefined) { sets.push('summary = ?'); params.push(patch.summary); }
      if (patch.analysis !== undefined) { sets.push('analysis = ?'); params.push(patch.analysis); }
      if (patch.analysisStatus !== undefined) { sets.push('analysis_status = ?'); params.push(patch.analysisStatus); }
      if (patch.completedAt !== undefined) { sets.push('completed_at = ?'); params.push(patch.completedAt); }
      if (sets.length === 0) return { success: false, error: 'Empty patch' };
      sets.push('updated_at = ?');
      params.push(Date.now(), id);
      db.run(`UPDATE matters SET ${sets.join(', ')} WHERE id = ?`, params);
      save();
      return { success: true };
    } catch (error) {
      console.error('[Matter] update failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update matter' };
    }
  });

  // 将语音段归入事项（assigned）/ 标记为不归属（skipped）
  ipcMain.handle('history:assignMatter', (_e, recordId: string, matterId: string | null, status: 'assigned' | 'skipped') => {
    try {
      db.run('UPDATE voice_history SET matter_id = ?, matter_status = ? WHERE id = ?', [matterId, status, recordId]);
      save();
      return { success: true };
    } catch (error) {
      console.error('[History] assignMatter failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to assign matter' };
    }
  });

  // 多主题拆分：一通通话含多个主题时，按 LLM 给出的片段拆成多条子记录
  // （id = 根id#k，parent_id 挂根），各归各事项；子记录共享根的录音文件，
  // 时长/起止按片段文本占比在整段内分摊（事项段列表时间自然有序）。
  // 根记录置 matter_id=NULL / assigned（已处理；时间线查询只取根，仍显示一行）。
  ipcMain.handle('history:splitRecord', (_e, recordId: string, fragments: { text: string; matterId: string }[]) => {
    try {
      const rows = queryAll(`SELECT ${RECORD_COLUMNS} FROM voice_history WHERE id = ?`, [recordId]);
      const root = rows[0] ? mapRow(rows[0]) : null;
      if (!root) return { success: false, error: 'Record not found' };
      const valid = (Array.isArray(fragments) ? fragments : [])
        .filter((f) => f && typeof f.text === 'string' && f.text.trim() && typeof f.matterId === 'string' && f.matterId)
        .slice(0, 6);
      if (valid.length < 2) return { success: false, error: 'Need at least 2 fragments' };
      const totalLen = valid.reduce((s, f) => s + f.text.length, 0) || 1;
      let offset = 0;
      const now = Date.now();
      valid.forEach((f, i) => {
        const dur = Math.max(0, Math.round(root.durationMs * (f.text.length / totalLen)));
        const startedAt = root.startedAt + offset;
        offset += dur;
        db.run(`
          INSERT OR REPLACE INTO voice_history
            (id, started_at, ended_at, raw_text, text, asr_model, sample_rate, duration_ms, audio_path, created_at, matter_id, matter_status, parent_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'assigned', ?)
        `, [`${recordId}#${i + 1}`, startedAt, startedAt + dur, f.text, f.text, root.asrModel, root.sampleRate, dur, root.audioPath, now, f.matterId, recordId]);
      });
      db.run("UPDATE voice_history SET matter_id = NULL, matter_status = 'assigned' WHERE id = ?", [recordId]);
      save();
      console.log(`[History] splitRecord: ${recordId} -> ${valid.length} fragments`);
      return { success: true, count: valid.length };
    } catch (error) {
      console.error('[History] splitRecord failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to split record' };
    }
  });

  // 待归类（LLM 加工）的语音段，按时间升序，limit 条。
  // 顺带把卡在 claiming（处理中崩溃残留）超过 10 分钟的记录重置为 pending，保证可重试。
  ipcMain.handle('history:getPending', (_e, limit: number) => {
    try {
      db.run(
        "UPDATE voice_history SET matter_status = 'pending' WHERE matter_status = 'claiming' AND ended_at < ?",
        [Date.now() - 10 * 60_000]
      );
      const rows = queryAll(
        `SELECT ${RECORD_COLUMNS} FROM voice_history WHERE matter_status = 'pending' ORDER BY started_at ASC LIMIT ?`,
        [Math.max(1, Math.min(limit || 100, 500))]
      );
      return rows.map(mapRow);
    } catch (error) {
      console.error('[History] getPending failed:', error);
      return [];
    }
  });

  // 原子认领：pending → claiming。返回是否认领成功（已认领/已处理返回 false），
  // 防止"输入结束触发"与"打开事项页补处理"并发时同一条记录被双重归类。
  ipcMain.handle('history:claimRecord', (_e, recordId: string) => {
    try {
      db.run("UPDATE voice_history SET matter_status = 'claiming' WHERE id = ? AND matter_status = 'pending'", [recordId]);
      const modified = db.getRowsModified();
      if (modified > 0) save();
      return { claimed: modified > 0 };
    } catch (error) {
      console.error('[History] claimRecord failed:', error);
      return { claimed: false };
    }
  });

  // 认领失败后的归还：claiming → pending（下次可重试）
  ipcMain.handle('history:releaseRecord', (_e, recordId: string) => {
    try {
      db.run("UPDATE voice_history SET matter_status = 'pending' WHERE id = ? AND matter_status = 'claiming'", [recordId]);
      if (db.getRowsModified() > 0) save();
      return { success: true };
    } catch (error) {
      console.error('[History] releaseRecord failed:', error);
      return { success: false };
    }
  });

  // 录音目录固定 userData\voice-recordings：卸载界面按数据根目录下同名子目录清理，
  // 不再需要应用侧写 uninstall-recordings.txt 标记（随录音目录自定义能力一并移除）
};

/** 启动清理：删除超过保留期的记录与录音文件（含目录内孤儿文件）、无语音段的事项 */
export const cleanupHistory = (retentionDays = RETENTION_DAYS): void => {
  try {
    const store = historyStoreRef;
    const dir = getRecordingsDir();
    const cutoff = Date.now() - retentionDays * 86_400_000;

    if (store) {
      const db = store.getDatabase();
      const save = store.getSaveFunction();
      const rows = db.exec("SELECT id, audio_path FROM voice_history WHERE started_at < ?", [cutoff]);
      const values = rows[0]?.values ?? [];
      for (const row of values) {
        const audioPath = row[1] as string | null;
        if (audioPath) {
          const filePath = path.join(dir, audioPath);
          try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* ignore */ }
        }
      }
      if (values.length > 0) {
        db.run("DELETE FROM voice_history WHERE started_at < ?", [cutoff]);
        // 清掉已无任何语音段的事项（其内容已随录音清理）
        db.run('DELETE FROM matters WHERE id NOT IN (SELECT DISTINCT matter_id FROM voice_history WHERE matter_id IS NOT NULL)');
        save();
        console.log(`[History] cleanup removed ${values.length} expired record(s)`);
      }
    }

    // 孤儿音频文件（无对应记录）按文件修改时间清理
    if (fs.existsSync(dir)) {
      for (const name of fs.readdirSync(dir)) {
        const filePath = path.join(dir, name);
        try {
          const stat = fs.statSync(filePath);
          if (stat.isFile() && stat.mtimeMs < cutoff) fs.unlinkSync(filePath);
        } catch { /* ignore */ }
      }
    }
  } catch (error) {
    console.error('[History] cleanup failed:', error);
  }
};
