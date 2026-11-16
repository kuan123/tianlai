// 剪贴板历史（Clipboard History）：后台轮询采集系统剪贴板文本 → SQLite 沉淀去重，
// 全局快捷键唤出历史面板（搜索/置顶/删除/一键复制回剪贴板）。
// - 采集：主进程 clipboard.readText() 1s 轮询（Electron 无原生变更事件），
//   启动先取基线快照不落库；sha256 去重（同内容 bump updated_at，LRU 置顶，
//   语音输入插入链路 A→T→A 的剪贴板写回被自然吸收）
// - 敏感过滤（银行场景红线）：纯数字 11-19 位（手机号/身份证/银行卡）、
//   密码/token 键值形态、超长文本一律不入库
// - 容量：非置顶上限 500 条 + 保留 30 天，启动清理；置顶条目豁免
// - 面板：quickNote 同款 frameless 置顶小窗（nodeIntegration 内联脚本），
//   位置记忆 app_config.clipboardHistoryPosition，失焦自动隐藏
import { globalShortcut, BrowserWindow, ipcMain, screen, clipboard } from 'electron';
import crypto from 'crypto';
import path from 'path';
import type { SqlValue } from 'sql.js';
import { readAppConfig, patchAppConfig, resolveThemeFromConfig } from './appConfig';
import type { SqliteStore } from './sqliteStore';
import { showTrayBalloon } from './trayManager';
import { APP_NAME, displayAccel } from './appConstants';
import { getLoginConsent } from './libs/clientIdentity';

/** 快捷键候选（按优先级）：Win+Alt+V；与语音 Win+Alt+Space、会议 Win+Alt+M、便签 Win+Alt+B 不冲突 */
const CLIPBOARD_SHORTCUT_CANDIDATES = ['Super+Alt+V', 'Super+Alt+K', 'Control+Alt+V'];
/** 轮询间隔：Electron 无剪贴板变更事件，轮询是标准做法；1s 对肉眼即时 */
const POLL_INTERVAL_MS = 1_000;
/** 单条上限：超长文本（日志/代码整文件粘贴）不记录 */
const MAX_TEXT_LEN = 10_000;
/** 非置顶条目上限与保留天数（启动时清理，置顶豁免） */
const MAX_ENTRIES = 500;
const RETENTION_DAYS = 30;
/** 面板列表单次返回条数上限 */
const LIST_LIMIT = 200;
/** 面板尺寸 */
const WIN_W = 440;
const WIN_H = 520;

/** 敏感内容过滤：疑似隐私内容宁跳过勿记录 */
const SENSITIVE_PATTERNS: RegExp[] = [
  /^\d{11,19}$/, // 手机号 / 身份证 / 银行卡（纯数字 11-19 位）
  /(password|passwd|pwd|secret|token|apikey|api_key)\s*[:=]/i, // 密码/token 键值形态
];

export interface ClipboardHistoryEntry {
  id: string;
  /** 单行预览（≤200 字符，面板按 id 复制，不需要全文） */
  preview: string;
  length: number;
  pinned: boolean;
  useCount: number;
  updatedAt: number;
}

export class ClipboardHistoryManager {
  private panelWindow: BrowserWindow | null = null;
  private registeredAccelerators: string[] = [];
  /** 实际注册成功的快捷键（候选被占用时降级，透出给设置界面） */
  private clipboardAccelerator = '';
  private pollTimer: NodeJS.Timeout | null = null;
  /** 上一拍剪贴板内容（启动时取基线快照，历史内容不追溯入库） */
  private lastSeen = '';
  private _getStore: (() => SqliteStore | null) | null = null;
  private _getWindow: (() => BrowserWindow | null) | null = null;

  init(getStore: () => SqliteStore | null, getWindow: () => BrowserWindow | null): void {
    this._getStore = getStore;
    this._getWindow = getWindow;
    this.initTable();
    this.cleanupExpired();
    this.startPolling();
    this.registerShortcut();
    this.registerIpcHandlers();
  }

  destroy(): void {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    for (const accel of this.registeredAccelerators) {
      try { globalShortcut.unregister(accel); } catch { /* ignore */ }
    }
    this.registeredAccelerators.length = 0;
    if (this.panelWindow && !this.panelWindow.isDestroyed()) this.panelWindow.destroy();
    this.panelWindow = null;
  }

  private getStore(): SqliteStore | null {
    return this._getStore ? this._getStore() : null;
  }

  private initTable(): void {
    const store = this.getStore();
    if (!store) return;
    store.getDatabase().run(`
      CREATE TABLE IF NOT EXISTS clipboard_history (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        length INTEGER NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        use_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_clipboard_history_hash ON clipboard_history(content_hash);
    `);
    store.getSaveFunction()();
  }

  /** 启动清理：过期非置顶删除 + 非置顶容量裁剪（置顶豁免） */
  private cleanupExpired(): void {
    const store = this.getStore();
    if (!store) return;
    const db = store.getDatabase();
    const expireBefore = Date.now() - RETENTION_DAYS * 24 * 3600 * 1000;
    db.run('DELETE FROM clipboard_history WHERE pinned = 0 AND updated_at < ?', [expireBefore]);
    db.run(`
      DELETE FROM clipboard_history WHERE pinned = 0 AND id NOT IN (
        SELECT id FROM clipboard_history WHERE pinned = 0 ORDER BY updated_at DESC LIMIT ?
      )
    `, [MAX_ENTRIES]);
    store.getSaveFunction()();
  }

  // ==================== 采集（轮询） ====================

  private startPolling(): void {
    try { this.lastSeen = clipboard.readText() || ''; } catch { this.lastSeen = ''; }
    this.pollTimer = setInterval(() => this.poll(), POLL_INTERVAL_MS);
  }

  private poll(): void {
    let text = '';
    try { text = clipboard.readText(); } catch { return; }
    if (!text || text === this.lastSeen) return;
    this.lastSeen = text;
    this.record(text);
  }

  /** 入库：过滤 → sha256 去重（重复只 bump updated_at）→ 容量裁剪 */
  private record(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (text.length > MAX_TEXT_LEN) return;
    if (SENSITIVE_PATTERNS.some((re) => re.test(trimmed))) return;

    const store = this.getStore();
    if (!store) return;
    const db = store.getDatabase();
    const now = Date.now();
    const hash = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
    const existing = db.exec('SELECT id FROM clipboard_history WHERE content_hash = ?', [hash]);
    if (existing[0]?.values.length) {
      db.run('UPDATE clipboard_history SET updated_at = ? WHERE content_hash = ?', [now, hash]);
    } else {
      db.run(`
        INSERT INTO clipboard_history (id, content, content_hash, length, pinned, use_count, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 0, ?, ?)
      `, [crypto.randomUUID(), text, hash, text.length, now, now]);
      db.run(`
        DELETE FROM clipboard_history WHERE pinned = 0 AND id NOT IN (
          SELECT id FROM clipboard_history WHERE pinned = 0 ORDER BY updated_at DESC LIMIT ?
        )
      `, [MAX_ENTRIES]);
    }
    store.getSaveFunction()();
  }

  // ==================== 查询与操作 ====================

  private list(query: string, limit: number): ClipboardHistoryEntry[] {
    const store = this.getStore();
    if (!store) return [];
    const q = query.trim();
    let sql = 'SELECT id, content, pinned, use_count, updated_at FROM clipboard_history';
    const params: SqlValue[] = [];
    if (q) {
      // %/_ 通配符转义，避免查询词本身含 % 时全量命中
      sql += " WHERE content LIKE ? ESCAPE '\\'";
      params.push(`%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    }
    sql += ' ORDER BY pinned DESC, updated_at DESC LIMIT ?';
    params.push(limit);
    try {
      const result = store.getDatabase().exec(sql, params);
      return (result[0]?.values ?? []).map((row) => ({
        id: row[0] as string,
        preview: String(row[1] ?? '').replace(/\s+/g, ' ').slice(0, 200),
        length: String(row[1] ?? '').length,
        pinned: !!row[2],
        useCount: (row[3] as number) ?? 0,
        updatedAt: (row[4] as number) ?? 0,
      }));
    } catch (error) {
      console.error('[ClipboardHistory] list failed:', error);
      return [];
    }
  }

  private count(): number {
    const store = this.getStore();
    if (!store) return 0;
    try {
      const result = store.getDatabase().exec('SELECT COUNT(*) FROM clipboard_history');
      return Number(result[0]?.values[0]?.[0] ?? 0);
    } catch {
      return 0;
    }
  }

  // ==================== 快捷键与面板窗口 ====================

  /** 候选优先级注册快捷键（Windows 下被占用是静默失败，必须 isRegistered 复核后降级） */
  private registerShortcut(): void {
    this.clipboardAccelerator = '';
    for (const candidate of CLIPBOARD_SHORTCUT_CANDIDATES) {
      try {
        globalShortcut.register(candidate, () => this.onShortcut());
        if (!globalShortcut.isRegistered(candidate)) {
          try { globalShortcut.unregister(candidate); } catch { /* ignore */ }
          console.warn(`[ClipboardHistory] Shortcut ${candidate} occupied by another app, trying fallback...`);
          continue;
        }
        this.clipboardAccelerator = candidate;
        this.registeredAccelerators.push(candidate);
        if (candidate !== CLIPBOARD_SHORTCUT_CANDIDATES[0]) {
          console.warn(`[ClipboardHistory] Shortcut fallback to ${candidate}`);
        }
        return;
      } catch (e) {
        console.error(`[ClipboardHistory] Register shortcut ${candidate} failed:`, e);
      }
    }
    console.error('[ClipboardHistory] All shortcut candidates occupied, clipboard history unavailable');
  }

  /** 快捷键回调：可见则隐藏，否则唤起（未登录拦截，同语音输入/便签） */
  private onShortcut(): void {
    if (this.panelWindow && !this.panelWindow.isDestroyed() && this.panelWindow.isVisible()) {
      this.hide();
      return;
    }
    if (!this.isLoggedIn()) {
      this.interceptForLogin();
      return;
    }
    this.show();
  }

  /** 剪贴板快捷键实际注册值（候选降级后可能非首选，透出给全局搜索/设置界面） */
  getShortcut(): string {
    return displayAccel(this.clipboardAccelerator);
  }

  private createWindow(): BrowserWindow {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const savedPos = (readAppConfig(this.getStore()).clipboardHistoryPosition ?? null) as { x: number; y: number } | null;
    // 主题随主窗：URL search 携带初始主题（页内同步应用防闪白），运行期切换走 app:theme 广播
    const theme = resolveThemeFromConfig(readAppConfig(this.getStore()));
    // 首次弹出：鼠标所在位置附近（clamp 到主屏工作区内）
    const cursor = screen.getCursorScreenPoint();
    let x = savedPos?.x ?? Math.min(Math.max(cursor.x - WIN_W - 16, 8), width - WIN_W);
    let y = savedPos?.y ?? Math.min(Math.max(cursor.y - 32, 8), height - WIN_H);
    // 保存的位置可能因分辨率/显示器布局变化落在所有屏幕之外，回退到工作区右下
    const onScreen = screen.getAllDisplays().some(d => {
      const b = d.bounds;
      return x + WIN_W > b.x + 20 && x < b.x + b.width - 20 && y + WIN_H > b.y + 20 && y < b.y + b.height - 20;
    });
    if (!onScreen) { x = width - WIN_W - 24; y = height - WIN_H - 24; }
    const w = new BrowserWindow({
      width: WIN_W, height: WIN_H,
      x: Math.max(0, x), y: Math.max(0, y),
      // 不用 transparent：Windows 透明窗口与中文输入法候选框有兼容问题
      frame: false, transparent: false, resizable: false,
      alwaysOnTop: true, skipTaskbar: true,
      focusable: true, show: false,
      backgroundColor: theme === 'dark' ? '#1A1D27' : '#FFFFFF',
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    const isDev = process.env.NODE_ENV === 'development';
    const htmlPath = isDev ? path.join(__dirname, '../src/renderer/clipboardHistory.html') : path.join(__dirname, '../dist/src/renderer/clipboardHistory.html');
    w.loadFile(htmlPath, { search: `theme=${theme}` });
    // 拖动记忆位置（move 防抖后持久化，同便签/语音浮层模式）
    let moveSaveTimer: NodeJS.Timeout | null = null;
    w.on('move', () => {
      if (moveSaveTimer) clearTimeout(moveSaveTimer);
      moveSaveTimer = setTimeout(() => {
        moveSaveTimer = null;
        if (w.isDestroyed()) return;
        const [nx, ny] = w.getPosition();
        patchAppConfig(this.getStore(), { clipboardHistoryPosition: { x: nx, y: ny } });
      }, 300);
    });
    // 失焦自动隐藏（剪贴板面板即取即走，无图钉态）
    w.on('blur', () => {
      if (!w.isDestroyed() && w.isVisible()) this.hide();
    });
    return w;
  }

  show(): void {
    if (!this.panelWindow || this.panelWindow.isDestroyed()) this.panelWindow = this.createWindow();
    const w = this.panelWindow;
    if (!w.isDestroyed()) {
      w.show();
      w.focus();
      this.sendToPanel('clipboard:shown');
    }
  }

  hide(): void {
    if (this.panelWindow && !this.panelWindow.isDestroyed()) this.panelWindow.hide();
  }

  private sendToPanel(channel: string, data?: any): void {
    if (this.panelWindow && !this.panelWindow.isDestroyed()) this.panelWindow.webContents.send(channel, data);
  }

  private isLoggedIn(): boolean {
    // tianlai 登录态在 login_consent kv（clientIdentity）
    const s = this.getStore();
    return !!s && getLoginConsent(s) !== null;
  }

  /** 未登录拦截：弹设置窗口登录门 + 托盘气泡说明（同语音输入/便签） */
  private interceptForLogin(): void {
    const win = this._getWindow ? this._getWindow() : null;
    if (win && !win.isDestroyed()) {
      if (!win.isVisible()) win.show();
      win.focus();
    }
    showTrayBalloon(APP_NAME, '剪贴板历史暂不可用：请先完成本地账号临时登录');
  }

  // ==================== IPC ====================

  private registerIpcHandlers(): void {
    // 设置页：实际生效快捷键 + 条目总数
    ipcMain.handle('clipboardHistory:getState', () => ({
      shortcut: displayAccel(this.clipboardAccelerator),
      visible: !!(this.panelWindow && !this.panelWindow.isDestroyed() && this.panelWindow.isVisible()),
      count: this.count(),
    }));

    ipcMain.handle('clipboardHistory:list', (_e, query: unknown, limit: unknown) =>
      this.list(typeof query === 'string' ? query : '', Number.isFinite(Number(limit)) ? Math.min(Number(limit), 500) : LIST_LIMIT));

    // 复制回剪贴板：use_count+1 并置顶（轮询器随后同内容 bump，无害幂等）
    ipcMain.handle('clipboardHistory:copy', (_e, id: unknown) => {
      const store = this.getStore();
      if (!store || typeof id !== 'string') return { success: false };
      const result = store.getDatabase().exec('SELECT content FROM clipboard_history WHERE id = ?', [id]);
      const content = result[0]?.values[0]?.[0] as string | undefined;
      if (content === undefined) return { success: false };
      clipboard.writeText(content);
      store.getDatabase().run('UPDATE clipboard_history SET use_count = use_count + 1, updated_at = ? WHERE id = ?', [Date.now(), id]);
      store.getSaveFunction()();
      return { success: true };
    });

    ipcMain.handle('clipboardHistory:delete', (_e, id: unknown) => {
      const store = this.getStore();
      if (!store || typeof id !== 'string') return { success: false };
      store.getDatabase().run('DELETE FROM clipboard_history WHERE id = ?', [id]);
      store.getSaveFunction()();
      return { success: true };
    });

    ipcMain.handle('clipboardHistory:togglePin', (_e, id: unknown) => {
      const store = this.getStore();
      if (!store || typeof id !== 'string') return { success: false, pinned: false };
      const db = store.getDatabase();
      db.run('UPDATE clipboard_history SET pinned = 1 - pinned WHERE id = ?', [id]);
      const result = db.exec('SELECT pinned FROM clipboard_history WHERE id = ?', [id]);
      store.getSaveFunction()();
      return { success: true, pinned: !!(result[0]?.values[0]?.[0]) };
    });

    // 设置页「清空历史」：置顶条目保留
    ipcMain.handle('clipboardHistory:clearAll', () => {
      const store = this.getStore();
      if (!store) return { success: false };
      store.getDatabase().run('DELETE FROM clipboard_history WHERE pinned = 0');
      store.getSaveFunction()();
      this.sendToPanel('clipboard:changed');
      return { success: true };
    });

    ipcMain.on('clipboardHistory:hide', () => this.hide());
  }
}

export const clipboardHistoryManager = new ClipboardHistoryManager();
