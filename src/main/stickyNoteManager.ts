// 桌面置顶便签（Sticky Note）：便签小窗「钉到桌面」转存的常驻置顶小窗，可多张并存。
// 设计与交互规格见 temp-code/sticky-note-design.md：
// - 数据：SQLite sticky_notes 表（content + 窗口位置尺寸），应用启动时全量恢复
// - 窗口：frameless / alwaysOnTop / resizable / 不失焦隐藏（与快记小窗的本质区别）；
//   move/resize 防抖 300ms 写回 bounds（不进 app_config，便签可多张）
// - 页面 stickyNote.html 经 URL search 携带 id（nodeIntegration 直连 IPC）
// - 不落 voice_history、不进事项归类、无语音填充（桌面备忘而非碎片捕获）
import { BrowserWindow, ipcMain, screen, dialog, shell } from 'electron';
import { isAllowedExternalUrl } from './libs/externalUrl';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { SqliteStore } from './sqliteStore';
import { readAppConfig, resolveThemeFromConfig } from './appConfig';

interface StickyRow {
  id: string;
  content: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULT_W = 320;
const DEFAULT_H = 240;
const MIN_W = 220;
const MIN_H = 160;
/** 单条内容上限（与便签草稿一致） */
const MAX_CONTENT_LEN = 20_000;

const mapRow = (row: unknown[]): StickyRow => ({
  id: row[0] as string,
  content: (row[1] as string) ?? '',
  x: row[2] as number,
  y: row[3] as number,
  w: row[4] as number,
  h: row[5] as number,
});

export class StickyNoteManager {
  private windows = new Map<string, BrowserWindow>();
  private _getStore: (() => SqliteStore | null) | null = null;

  init(getStore: () => SqliteStore | null): void {
    this._getStore = getStore;
    this.initTable();
    this.registerIpcHandlers();
    this.restoreAll();
  }

  destroy(): void {
    for (const w of this.windows.values()) {
      try { if (!w.isDestroyed()) w.destroy(); } catch { /* ignore */ }
    }
    this.windows.clear();
  }

  private getStore(): SqliteStore | null {
    return this._getStore ? this._getStore() : null;
  }

  private initTable(): void {
    const store = this.getStore();
    if (!store) return;
    store.getDatabase().run(`
      CREATE TABLE IF NOT EXISTS sticky_notes (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        x INTEGER NOT NULL DEFAULT 0,
        y INTEGER NOT NULL DEFAULT 0,
        w INTEGER NOT NULL DEFAULT ${DEFAULT_W},
        h INTEGER NOT NULL DEFAULT ${DEFAULT_H}
      );
    `);
    store.getSaveFunction()();
  }

  private listRows(): StickyRow[] {
    const store = this.getStore();
    if (!store) return [];
    try {
      const result = store.getDatabase().exec('SELECT id, content, x, y, w, h FROM sticky_notes ORDER BY created_at ASC');
      return (result[0]?.values ?? []).map(mapRow);
    } catch (error) {
      console.error('[StickyNote] list failed:', error);
      return [];
    }
  }

  /** 启动恢复：每行一张窗（桌面便签的常驻语义） */
  private restoreAll(): void {
    for (const row of this.listRows()) this.openWindow(row);
  }

  /** 新建便签（便签小窗「钉到桌面」入口）：内容转存 + 开窗 */
  createNote(content: string): { id: string } | null {
    const store = this.getStore();
    if (!store) return null;
    const id = crypto.randomUUID();
    const now = Date.now();
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    // 首个位置在鼠标附近，多张级联偏移避免完全重叠，clamp 到工作区内
    const cursor = screen.getCursorScreenPoint();
    const offset = (this.windows.size % 8) * 28;
    const x = Math.min(Math.max(cursor.x + 16 + offset, 8), Math.max(8, width - DEFAULT_W));
    const y = Math.min(Math.max(cursor.y + 16 + offset, 8), Math.max(8, height - DEFAULT_H));
    store.getDatabase().run(
      'INSERT INTO sticky_notes (id, content, created_at, updated_at, x, y, w, h) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, content.slice(0, MAX_CONTENT_LEN), now, now, x, y, DEFAULT_W, DEFAULT_H]
    );
    store.getSaveFunction()();
    const row: StickyRow = { id, content, x, y, w: DEFAULT_W, h: DEFAULT_H };
    this.openWindow(row);
    return { id };
  }

  private openWindow(row: StickyRow): void {
    if (this.windows.has(row.id)) {
      const w = this.windows.get(row.id)!;
      if (!w.isDestroyed()) { w.show(); w.focus(); }
      return;
    }
    // 主题随主窗：URL search 携带初始主题（与 id 并列），运行期切换走 app:theme 广播
    const theme = resolveThemeFromConfig(readAppConfig(this.getStore()));
    // 保存的位置可能因分辨率/显示器布局变化落在所有屏幕之外，回退到工作区右下
    let { x, y } = row;
    const onScreen = screen.getAllDisplays().some(d => {
      const b = d.bounds;
      return x + row.w > b.x + 20 && x < b.x + b.width - 20 && y + row.h > b.y + 20 && y < b.y + b.height - 20;
    });
    if (!onScreen) {
      const { width, height } = screen.getPrimaryDisplay().workAreaSize;
      x = Math.max(8, width - row.w - 24);
      y = Math.max(8, height - row.h - 24);
    }
    const w = new BrowserWindow({
      width: row.w, height: row.h,
      x: Math.max(0, x), y: Math.max(0, y),
      minWidth: MIN_W, minHeight: MIN_H,
      // 不用 transparent：Windows 透明窗口与中文输入法候选框有兼容问题
      frame: false, transparent: false, resizable: true,
      alwaysOnTop: true, skipTaskbar: true,
      focusable: true, show: true,
      backgroundColor: theme === 'dark' ? '#26220F' : '#FFFDE7',
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    const isDev = process.env.NODE_ENV === 'development';
    const htmlPath = isDev ? path.join(__dirname, '../src/renderer/stickyNote.html') : path.join(__dirname, '../dist/src/renderer/stickyNote.html');
    w.loadFile(htmlPath, { search: `id=${row.id}&theme=${theme}` });
    // 便签内 markdown 链接（stickyNote.html 转 <a target="_blank"> 无拦截）：转系统
    // 浏览器打开，不开新 Electron 窗口（默认行为是无 preload 的应用副本/空白窗口）
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });
    // 位置尺寸防抖写回（拖动/缩放后 300ms 持久化，重启按原样恢复）
    let boundsTimer: NodeJS.Timeout | null = null;
    const scheduleSaveBounds = () => {
      if (boundsTimer) clearTimeout(boundsTimer);
      boundsTimer = setTimeout(() => {
        boundsTimer = null;
        if (w.isDestroyed()) return;
        const [nx, ny] = w.getPosition();
        const [nw, nh] = w.getSize();
        const store = this.getStore();
        if (!store) return;
        store.getDatabase().run('UPDATE sticky_notes SET x = ?, y = ?, w = ?, h = ?, updated_at = ? WHERE id = ?', [nx, ny, nw, nh, Date.now(), row.id]);
        store.getSaveFunction()();
      }, 300);
    };
    w.on('move', scheduleSaveBounds);
    w.on('resize', scheduleSaveBounds);
    w.on('closed', () => this.windows.delete(row.id));
    this.windows.set(row.id, w);
  }

  /** 删除便签：销窗 + 删行 */
  private deleteNote(id: string): void {
    const store = this.getStore();
    const w = this.windows.get(id);
    if (w && !w.isDestroyed()) w.destroy();
    this.windows.delete(id);
    if (store) {
      store.getDatabase().run('DELETE FROM sticky_notes WHERE id = ?', [id]);
      store.getSaveFunction()();
    }
  }

  /** 导出便签原文到 .md/.txt 文件（Markdown 源码，非渲染 HTML） */
  private async exportNote(id: string): Promise<{ success: boolean; canceled?: boolean; error?: string }> {
    const store = this.getStore();
    if (!store) return { success: false, error: 'store unavailable' };
    const result = store.getDatabase().exec('SELECT content FROM sticky_notes WHERE id = ?', [id]);
    const content = result[0]?.values[0]?.[0] as string | undefined;
    if (content === undefined) return { success: false, error: 'not found' };
    const w = this.windows.get(id);
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const parent = w && !w.isDestroyed() ? w : undefined;
    const choice = await dialog.showSaveDialog(parent!, {
      title: '导出便签',
      defaultPath: `便签-${stamp}.md`,
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] },
      ],
    });
    if (choice.canceled || !choice.filePath) return { success: true, canceled: true };
    try {
      fs.writeFileSync(choice.filePath, content, 'utf8');
      return { success: true };
    } catch (error) {
      console.error('[StickyNote] export failed:', error);
      return { success: false, error: String(error) };
    }
  }

  private registerIpcHandlers(): void {
    ipcMain.handle('stickyNote:create', (_e, content: unknown) => this.createNote(typeof content === 'string' ? content : ''));

    ipcMain.handle('stickyNote:get', (_e, id: unknown) => {
      const store = this.getStore();
      if (!store || typeof id !== 'string') return { content: '' };
      const result = store.getDatabase().exec('SELECT content FROM sticky_notes WHERE id = ?', [id]);
      return { content: (result[0]?.values[0]?.[0] as string | undefined) ?? '' };
    });

    ipcMain.handle('stickyNote:saveContent', (_e, id: unknown, content: unknown) => {
      const store = this.getStore();
      if (!store || typeof id !== 'string') return { success: false };
      const v = typeof content === 'string' ? content.slice(0, MAX_CONTENT_LEN) : '';
      store.getDatabase().run('UPDATE sticky_notes SET content = ?, updated_at = ? WHERE id = ?', [v, Date.now(), id]);
      store.getSaveFunction()();
      return { success: true };
    });

    ipcMain.handle('stickyNote:delete', (_e, id: unknown) => {
      if (typeof id !== 'string') return { success: false };
      this.deleteNote(id);
      return { success: true };
    });

    ipcMain.handle('stickyNote:export', (_e, id: unknown) => {
      if (typeof id !== 'string') return { success: false, error: 'bad id' };
      return this.exportNote(id);
    });
  }
}

export const stickyNoteManager = new StickyNoteManager();
