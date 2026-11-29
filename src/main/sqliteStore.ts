import { app } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import initSqlJs, { Database, SqlJsStatic } from 'sql.js';
import { DB_FILENAME } from './appConstants';

type ChangePayload<T = unknown> = {
  key: string;
  newValue: T | undefined;
  oldValue: T | undefined;
};

// Pre-read the sql.js WASM binary from disk.
// Using fs.readFileSync (which handles non-ASCII paths via Windows wide-char APIs)
// and passing the buffer directly to initSqlJs bypasses Emscripten's file loading,
// which can fail or hang when the install path contains Chinese characters on Windows.
function loadWasmBinary(): ArrayBuffer {
  const wasmPath = app.isPackaged
    ? path.join(
        process.resourcesPath,
        'app.asar.unpacked/node_modules/sql.js/dist/sql-wasm.wasm'
      )
    : path.join(app.getAppPath(), 'node_modules/sql.js/dist/sql-wasm.wasm');
  const buf = fs.readFileSync(wasmPath);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

export class SqliteStore {
  private db: Database;
  private dbPath: string;
  private emitter = new EventEmitter();
  private static sqlPromise: Promise<SqlJsStatic> | null = null;
  // 写盘节流：短时间内多次 set() 合并为一次全量导出写盘（sql.js 只能整库导出，
  // 逐次同步写会放大 IO；退出时 flush 兜底，窗口内仅损失毫秒级变更）
  private saveTimer: NodeJS.Timeout | null = null;
  private static SAVE_DEBOUNCE_MS = 100;

  private constructor(db: Database, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
    // 退出前兜底落盘（防抖挂起时进程退出导致最后一批变更丢失）
    app.on('will-quit', () => this.flush());
  }

  static async create(userDataPath?: string): Promise<SqliteStore> {
    const basePath = userDataPath ?? app.getPath('userData');
    const dbPath = path.join(basePath, DB_FILENAME);

    // Initialize SQL.js with WASM file path (cached promise for reuse)
    if (!SqliteStore.sqlPromise) {
      const wasmBinary = loadWasmBinary();
      SqliteStore.sqlPromise = initSqlJs({
        wasmBinary,
      });
    }
    const SQL = await SqliteStore.sqlPromise;

    // Load existing database or create new one
    let db: Database;
    if (fs.existsSync(dbPath)) {
      const buffer = fs.readFileSync(dbPath);
      db = new SQL.Database(buffer);
    } else {
      db = new SQL.Database();
    }

    const store = new SqliteStore(db, dbPath);
    store.initializeTables();
    return store;
  }

  private initializeTables() {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Create cowork tables
    this.db.run(`
      CREATE TABLE IF NOT EXISTS cowork_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        claude_session_id TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        pinned INTEGER NOT NULL DEFAULT 0,
        cwd TEXT NOT NULL,
        system_prompt TEXT NOT NULL DEFAULT '',
        execution_mode TEXT,
        active_skill_ids TEXT,
        agent_id TEXT DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Existing databases predate agent selection. CREATE TABLE IF NOT EXISTS
    // leaves their schema unchanged, so add the column before creating its index.
    const coworkSessionCols = this.db.exec('PRAGMA table_info(cowork_sessions)');
    if (!(coworkSessionCols[0]?.values ?? []).some((row) => row[1] === 'agent_id')) {
      this.db.run("ALTER TABLE cowork_sessions ADD COLUMN agent_id TEXT DEFAULT ''");
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS cowork_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        sequence INTEGER,
        FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
      );
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_cowork_messages_session_id ON cowork_messages(session_id);
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS cowork_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Create custom voices table（音色 id 按引擎分域：复合主键 (voice_id, engine)，
    // 同引擎内唯一、跨引擎可重名）
    this.db.run(`
      CREATE TABLE IF NOT EXISTS custom_voices (
        voice_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        gender TEXT,
        engine TEXT NOT NULL DEFAULT 'piper',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (voice_id, engine)
      );
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS user_memories (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.75,
        is_explicit INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'created',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_used_at INTEGER,
        scope TEXT NOT NULL DEFAULT 'all'
      );
    `);
    // user_memories.scope 列迁移：旧库无此列时补加（轨迹记忆按 runtime 分池，存量行归 'all'）
    const userMemoryCols = this.db.exec('PRAGMA table_info(user_memories)');
    if (!(userMemoryCols[0]?.values ?? []).some((row) => row[1] === 'scope')) {
      this.db.run("ALTER TABLE user_memories ADD COLUMN scope TEXT NOT NULL DEFAULT 'all'");
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS user_memory_sources (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        session_id TEXT,
        message_id TEXT,
        role TEXT NOT NULL DEFAULT 'system',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (memory_id) REFERENCES user_memories(id) ON DELETE CASCADE
      );
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_user_memories_status_updated_at
      ON user_memories(status, updated_at DESC);
    `);
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_user_memories_fingerprint
      ON user_memories(fingerprint);
    `);
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_user_memory_sources_session_id
      ON user_memory_sources(session_id, is_active);
    `);
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_user_memory_sources_memory_id
      ON user_memory_sources(memory_id, is_active);
    `);

    // Create scheduled tasks tables
    this.db.run(`
      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        schedule_json TEXT NOT NULL,
        prompt TEXT NOT NULL,
        working_directory TEXT NOT NULL DEFAULT '',
        system_prompt TEXT NOT NULL DEFAULT '',
        execution_mode TEXT NOT NULL DEFAULT 'auto',
        expires_at TEXT,
        next_run_at_ms INTEGER,
        last_run_at_ms INTEGER,
        last_status TEXT,
        last_error TEXT,
        last_duration_ms INTEGER,
        running_at_ms INTEGER,
        consecutive_errors INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_next_run
        ON scheduled_tasks(enabled, next_run_at_ms);
    `);

    // 运行记录表已并入 task_runs（taskRunStore.ts 统一维护，内部任务中心；
    // 老库 scheduled_task_runs 存量由 taskRunStore 启动迁移后删除）

    // Create MCP servers table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        transport_type TEXT NOT NULL DEFAULT 'stdio',
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    // Create intent tables
    this.db.run(`
      CREATE TABLE IF NOT EXISTS intents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        action_id TEXT NOT NULL,
        is_preset INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        response TEXT
      );
    `);
    // intents.response 列迁移：旧库无此列时补加（PRAGMA 探测，幂等）——「快速回答」动作意图的回复话术
    const intentCols = this.db.exec('PRAGMA table_info(intents)');
    if (!(intentCols[0]?.values ?? []).some((row) => row[1] === 'response')) {
      this.db.run('ALTER TABLE intents ADD COLUMN response TEXT');
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS intent_corpus (
        id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (intent_id) REFERENCES intents(id) ON DELETE CASCADE
      );
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_intent_corpus_intent_id ON intent_corpus(intent_id);
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_cowork_sessions_agent_id ON cowork_sessions(agent_id);
    `);

    // Create agents table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        icon TEXT DEFAULT '',
        is_default INTEGER DEFAULT 0,
        is_built_in INTEGER DEFAULT 0,
        api_key TEXT NOT NULL,
        base_url TEXT NOT NULL,
        model TEXT NOT NULL,
        api_type TEXT DEFAULT 'anthropic',
        runtime TEXT DEFAULT 'agent-sdk',
        system_prompt TEXT DEFAULT '',
        enabled_skill_ids TEXT DEFAULT '[]',
        enabled_mcp_server_ids TEXT DEFAULT '[]',
        voice_id TEXT DEFAULT '',
        speech_rate REAL DEFAULT 1.0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_agents_is_default ON agents(is_default);
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_agents_is_built_in ON agents(is_built_in);
    `);

    // agents.tts_engine 列迁移：agent 音色归属引擎（voiceRegistry TtsEngineKind 字符串；
    // '' = 未设置，播报时回退当前角色生效引擎）
    const agentCols = this.db.exec('PRAGMA table_info(agents)');
    if (!(agentCols[0]?.values ?? []).some((row) => row[1] === 'tts_engine')) {
      this.db.run("ALTER TABLE agents ADD COLUMN tts_engine TEXT DEFAULT ''");
    }

    this.save();
  }

  save() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, SqliteStore.SAVE_DEBOUNCE_MS);
  }

  /** 立即同步落盘：先写临时文件再原子替换，崩溃时不会留下半截损坏的库文件 */
  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const data = this.db.export();
    const buffer = Buffer.from(data);
    const tmpPath = `${this.dbPath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, this.dbPath);
    } catch {
      // 原子替换失败（如杀软/索引服务短暂占用目标文件）时回退直接覆写
      fs.writeFileSync(this.dbPath, buffer);
    }
  }

  onDidChange<T = unknown>(key: string, callback: (newValue: T | undefined, oldValue: T | undefined) => void) {
    const handler = (payload: ChangePayload<T>) => {
      if (payload.key !== key) return;
      callback(payload.newValue, payload.oldValue);
    };
    this.emitter.on('change', handler);
    return () => this.emitter.off('change', handler);
  }

  get<T = unknown>(key: string): T | undefined {
    const result = this.db.exec('SELECT value FROM kv WHERE key = ?', [key]);
    if (!result[0]?.values[0]) return undefined;
    const value = result[0].values[0][0] as string;
    try {
      return JSON.parse(value) as T;
    } catch (error) {
      console.warn(`Failed to parse store value for ${key}`, error);
      return undefined;
    }
  }

  set<T = unknown>(key: string, value: T): void {
    const oldValue = this.get<T>(key);
    const now = Date.now();
    this.db.run(`
      INSERT INTO kv (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `, [key, JSON.stringify(value), now]);
    this.save();
    this.emitter.emit('change', { key, newValue: value, oldValue } as ChangePayload<T>);
  }

  /**
   * 原子读改写：读取-修改-写入在同一同步调用内完成。
   * app_config 等被主/渲染多写入方共享的 key 必须走这里（而非先 get 后 set），
   * 主进程单线程串行执行可消除多写入方交错覆盖导致的丢字段竞态。
   */
  mutate<T = unknown>(key: string, mutator: (current: T | undefined) => T): T {
    const current = this.get<T>(key);
    const next = mutator(current);
    this.set(key, next);
    return next;
  }

  delete(key: string): void {
    const oldValue = this.get(key);
    this.db.run('DELETE FROM kv WHERE key = ?', [key]);
    this.save();
    this.emitter.emit('change', { key, newValue: undefined, oldValue } as ChangePayload);
  }

  // Expose database for cowork operations
  getDatabase(): Database {
    return this.db;
  }

  // Expose save method for external use (e.g., CoworkStore)
  getSaveFunction(): () => void {
    return () => this.save();
  }

  // Custom voices operations
  listCustomVoices(): Array<{ voiceId: string; name: string; description: string; gender?: 'male' | 'female' | 'child'; engine?: string }> {
    const result = this.db.exec('SELECT voice_id, name, description, gender, engine FROM custom_voices ORDER BY created_at DESC');
    if (!result[0]?.values) return [];
    return result[0].values.map(row => ({
      voiceId: row[0] as string,
      name: row[1] as string,
      description: row[2] as string,
      gender: (row[3] as 'male' | 'female' | 'child' | null) ?? undefined,
      engine: (row[4] as string | null) ?? undefined,
    }));
  }

  saveCustomVoice(voiceId: string, name: string, description: string, gender?: 'male' | 'female' | 'child', engine?: string): void {
    const now = Date.now();
    // 引擎分域 UPSERT：冲突键 (voice_id, engine)——同引擎重名覆盖更新，跨引擎并存
    this.db.run(`
      INSERT INTO custom_voices (voice_id, name, description, gender, engine, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(voice_id, engine) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        gender = excluded.gender,
        updated_at = excluded.updated_at
    `, [voiceId, name, description, gender ?? null, engine ?? 'piper', now, now]);
    this.save();
  }

  deleteCustomVoice(voiceId: string, engine: string): void {
    // 引擎分域删除：只删 (voice_id, engine) 命中行，跨引擎同名音色不受影响
    this.db.run('DELETE FROM custom_voices WHERE voice_id = ? AND engine = ?', [voiceId, engine]);
    this.save();
  }

  // Intent operations
  listIntents(): Array<{ id: string; name: string; description: string; actionId: string; response?: string; isPreset: boolean; createdAt: number; updatedAt: number }> {
    const result = this.db.exec('SELECT id, name, description, action_id, is_preset, created_at, updated_at, response FROM intents ORDER BY updated_at DESC');
    if (!result[0]?.values) return [];
    return result[0].values.map(row => ({
      id: row[0] as string,
      name: row[1] as string,
      description: row[2] as string,
      actionId: row[3] as string,
      isPreset: (row[4] as number) === 1,
      createdAt: row[5] as number,
      updatedAt: row[6] as number,
      response: (row[7] as string) || undefined,
    }));
  }

  getIntent(id: string): { id: string; name: string; description: string; actionId: string; response?: string; isPreset: boolean; createdAt: number; updatedAt: number } | null {
    const result = this.db.exec('SELECT id, name, description, action_id, is_preset, created_at, updated_at, response FROM intents WHERE id = ?', [id]);
    if (!result[0]?.values?.[0]) return null;
    const row = result[0].values[0];
    return {
      id: row[0] as string,
      name: row[1] as string,
      description: row[2] as string,
      actionId: row[3] as string,
      isPreset: (row[4] as number) === 1,
      createdAt: row[5] as number,
      updatedAt: row[6] as number,
      response: (row[7] as string) || undefined,
    };
  }

  saveIntent(id: string, name: string, description: string, actionId: string, isPreset: boolean, response?: string): void {
    const now = Date.now();
    this.db.run(`
      INSERT INTO intents (id, name, description, action_id, is_preset, created_at, updated_at, response)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        action_id = excluded.action_id,
        updated_at = excluded.updated_at,
        response = excluded.response
    `, [id, name, description, actionId, isPreset ? 1 : 0, now, now, response ?? null]);
    this.save();
  }

  deleteIntent(id: string): void {
    this.db.run('DELETE FROM intents WHERE id = ?', [id]);
    this.save();
  }

  // Intent corpus operations
  listIntentCorpus(intentId: string): Array<{ id: string; text: string; createdAt: number }> {
    const result = this.db.exec('SELECT id, text, created_at FROM intent_corpus WHERE intent_id = ? ORDER BY created_at DESC', [intentId]);
    if (!result[0]?.values) return [];
    return result[0].values.map(row => ({
      id: row[0] as string,
      text: row[1] as string,
      createdAt: row[2] as number,
    }));
  }

  addIntentCorpus(intentId: string, corpusId: string, text: string): void {
    const now = Date.now();
    this.db.run(`
      INSERT INTO intent_corpus (id, intent_id, text, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        text = excluded.text,
        created_at = excluded.created_at
    `, [corpusId, intentId, text, now]);
    this.save();
  }

  removeIntentCorpus(intentId: string, corpusId: string): void {
    this.db.run('DELETE FROM intent_corpus WHERE intent_id = ? AND id = ?', [intentId, corpusId]);
    this.save();
  }
}
