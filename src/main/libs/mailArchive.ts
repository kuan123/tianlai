// 邮件 × 事项归档存储（二期）：mail_messages 表，与 voice_history/matters 同库。
// 每封被归档过的邮件一行快照（folder/uid 定位回 MailView + 主题/发件人/摘要供事项时间线展示），
// matterId 即挂载点（对齐 records.matterId）。归档只追加素材，不动 matters.analysis。
// 摘除保留行置 matter_id = NULL——记住「用户主动摘过」，防同线程后续回信再被自动继承回来。
import type { SqlValue } from 'sql.js';
import type { SqliteStore } from '../sqliteStore';

export interface MailArchiveEntry {
  id: string; // `${folder}:${uid}`
  folder: string;
  uid: number;
  messageId: string | null;
  threadKey: string | null;
  subject: string;
  from: string;
  date: string | null; // 本地时区 ISO（bridge dateToLocalIso）
  snippet: string; // 正文开头截断（手工归档时取，自动继承为空）
  matterId: string | null;
  archivedAt: number;
}

/** 归档写入入参（主进程不回读邮件，快照由渲染层归档时携带） */
export interface MailArchiveInput {
  folder: string;
  uid: number;
  messageId?: string | null;
  threadKey?: string | null;
  subject?: string;
  from?: string;
  date?: string | null;
  snippet?: string;
}

let db: ReturnType<SqliteStore['getDatabase']> | null = null;
let save: (() => void) | null = null;

export const initMailArchive = (store: SqliteStore): void => {
  db = store.getDatabase();
  save = store.getSaveFunction();
  db.run(`
    CREATE TABLE IF NOT EXISTS mail_messages (
      id TEXT PRIMARY KEY,
      folder TEXT NOT NULL,
      uid INTEGER NOT NULL,
      message_id TEXT,
      thread_key TEXT,
      subject TEXT NOT NULL DEFAULT '',
      from_addr TEXT NOT NULL DEFAULT '',
      date TEXT,
      snippet TEXT NOT NULL DEFAULT '',
      matter_id TEXT,
      archived_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  db.run(`CREATE INDEX IF NOT EXISTS idx_mail_messages_matter_id ON mail_messages(matter_id);`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_mail_messages_thread_key ON mail_messages(thread_key);`);
};

const queryAll = (sql: string, params: SqlValue[]): unknown[][] => {
  if (!db) return [];
  const result = db.exec(sql, params);
  return result[0]?.values ?? [];
};

const mapRow = (row: unknown[]): MailArchiveEntry => ({
  id: row[0] as string,
  folder: row[1] as string,
  uid: row[2] as number,
  messageId: (row[3] as string | null) ?? null,
  threadKey: (row[4] as string | null) ?? null,
  subject: row[5] as string,
  from: row[6] as string,
  date: (row[7] as string | null) ?? null,
  snippet: row[8] as string,
  matterId: (row[9] as string | null) ?? null,
  archivedAt: row[10] as number,
});

const COLUMNS = 'id, folder, uid, message_id, thread_key, subject, from_addr, date, snippet, matter_id, archived_at';

/** 归档（upsert）：改挂覆盖 matter_id，首次归档时间保留 */
export const archiveMessages = (items: MailArchiveInput[], matterId: string): number => {
  if (!db || !save || !matterId) return 0;
  const now = Date.now();
  let count = 0;
  for (const it of items) {
    if (!it || typeof it.folder !== 'string' || !it.folder || !Number(it.uid)) continue;
    const id = `${it.folder}:${it.uid}`;
    db.run(`
      INSERT INTO mail_messages (id, folder, uid, message_id, thread_key, subject, from_addr, date, snippet, matter_id, archived_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        matter_id = excluded.matter_id,
        subject = excluded.subject, from_addr = excluded.from_addr, date = excluded.date,
        snippet = excluded.snippet, message_id = excluded.message_id, thread_key = excluded.thread_key,
        updated_at = excluded.updated_at
    `, [
      id, it.folder, Number(it.uid),
      it.messageId ?? null, it.threadKey ?? null,
      String(it.subject ?? '').slice(0, 500),
      String(it.from ?? '').slice(0, 300),
      it.date ?? null,
      String(it.snippet ?? '').slice(0, 400),
      matterId, now, now,
    ]);
    count += 1;
  }
  if (count > 0) save();
  return count;
};

/** 摘除：置 NULL 保留行（线程后续回信不再自动继承这封的归属） */
export const detachMessage = (folder: string, uid: number): boolean => {
  if (!db || !save) return false;
  db.run('UPDATE mail_messages SET matter_id = NULL, updated_at = ? WHERE id = ?', [Date.now(), `${folder}:${uid}`]);
  save();
  return true;
};

/** 全量归档索引（渲染层算徽标 / 同线程未归档清单 / 自动继承预判） */
export const getArchiveIndex = (): MailArchiveEntry[] =>
  queryAll(`SELECT ${COLUMNS} FROM mail_messages ORDER BY archived_at DESC`, []).map(mapRow);

/** 某事项下的邮件（matter:get 三源之一，按时间正序供时间线混排） */
export const getByMatter = (matterId: string): MailArchiveEntry[] =>
  queryAll(
    `SELECT ${COLUMNS} FROM mail_messages WHERE matter_id = ? AND date IS NOT NULL ORDER BY date ASC`,
    [matterId],
  ).map(mapRow);

const timeOf = (iso: string | null): number => (iso ? new Date(iso).getTime() || 0 : 0);

/**
 * 线程自动继承（§4.4）：已归档线程的后续回信静默挂同一事项。
 * 列表拉取后调用——只对「晚于该线程已归档邮件中最晚一封」的消息生效，
 * 更早的同线程邮件不回头挂载（那些留给手工归档时的「一并归档这串」）。
 */
export const autoInherit = (folder: string, msgs: {
  uid: number; messageId?: string | null; threadKey?: string | null;
  subject?: string; from?: string; date?: string | null;
}[]): number => {
  if (!db || !save) return 0;
  const candidates = msgs.filter((m) => m && m.threadKey && Number(m.uid) && timeOf(m.date ?? null) > 0);
  if (candidates.length === 0) return 0;
  const threadKeys = [...new Set(candidates.map((m) => m.threadKey as string))];
  const placeholders = threadKeys.map(() => '?').join(', ');
  // 各线程「已归属」的最新一封：继承锚点（matter_id 非空的行才代表线程当前归属）
  const anchors = queryAll(
    `SELECT thread_key, matter_id, MAX(date) FROM mail_messages
     WHERE matter_id IS NOT NULL AND thread_key IN (${placeholders}) GROUP BY thread_key, matter_id`,
    threadKeys,
  );
  const anchorOf = new Map<string, { matterId: string; lastDate: number }>();
  for (const row of anchors) {
    const key = row[0] as string;
    const lastDate = timeOf(row[2] as string | null);
    const prev = anchorOf.get(key);
    if (!prev || lastDate > prev.lastDate) anchorOf.set(key, { matterId: row[1] as string, lastDate });
  }
  if (anchorOf.size === 0) return 0;

  const existing = new Set(queryAll(
    `SELECT id FROM mail_messages WHERE folder = ? AND uid IN (${candidates.map(() => '?').join(', ')})`,
    [folder, ...candidates.map((m) => Number(m.uid))],
  ).map((r) => r[0] as string));

  const now = Date.now();
  let count = 0;
  for (const m of candidates) {
    const id = `${folder}:${m.uid}`;
    if (existing.has(id)) continue;
    const anchor = anchorOf.get(m.threadKey as string);
    if (!anchor) continue;
    if (timeOf(m.date ?? null) <= anchor.lastDate) continue; // 只继承「后续」回信
    db.run(`
      INSERT INTO mail_messages (id, folder, uid, message_id, thread_key, subject, from_addr, date, snippet, matter_id, archived_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET matter_id = excluded.matter_id, updated_at = excluded.updated_at
    `, [
      id, folder, Number(m.uid), m.messageId ?? null, m.threadKey ?? null,
      String(m.subject ?? '').slice(0, 500), String(m.from ?? '').slice(0, 300),
      m.date ?? null, anchor.matterId, now, now,
    ]);
    count += 1;
  }
  if (count > 0) save();
  return count;
};
