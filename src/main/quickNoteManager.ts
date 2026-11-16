// 文本便签（Quick Note）：全局快捷键唤起的快记小窗。
// - 窗口：frameless 置顶可聚焦（需支持系统输入法打字，故不用 transparent），
//   位置记忆 app_config.quickNotePosition，首次在鼠标附近弹出
// - 快捷键：候选降级注册（同会议模式 isRegistered 复核模式），全平台可用
// - 数据：保存即落 voice_history 一条 asrModel='text-note' 记录（便签窗直呼 history:addRecord），
//   草稿存 sqlite kv 独立键 quick_note_draft（Esc/失焦不丢内容）
// - 语音填充：便签窗 → 此处转发主窗口 voiceInput:start {mode:'quickNote'}，
//   主窗口 voiceInputService 的 partial/final 经 quickNote:voiceEvent 回流便签窗
import { globalShortcut, BrowserWindow, ipcMain, screen } from 'electron';
import path from 'path';
import { readAppConfig, patchAppConfig, resolveThemeFromConfig } from './appConfig';
import type { SqliteStore } from './sqliteStore';
import { showTrayBalloon } from './trayManager';
import { APP_NAME, displayAccel } from './appConstants';
import { getLoginConsent } from './libs/clientIdentity';

// 便签快捷键候选（按优先级）：Win+Alt+B；与语音 Win+Alt+Space、会议 Win+Alt+M（降级 Super+Alt+N）不冲突
const NOTE_SHORTCUT_CANDIDATES = ['Super+Alt+B', 'Super+Alt+J', 'Control+Alt+B'];
/** 草稿在 sqlite kv 的独立键（不进 app_config：文本可能较大且写回频繁） */
const DRAFT_KEY = 'quick_note_draft';
const WIN_W = 420;
const WIN_H = 300;

export class QuickNoteManager {
  private noteWindow: BrowserWindow | null = null;
  private registeredAccelerators: string[] = [];
  /** 实际注册成功的便签快捷键（候选被占用时降级，透出给设置界面） */
  private noteAccelerator = '';
  /** 便签语音填充进行中（voiceStart 后置 true，收到 final 回流重置）：隐藏窗口时兜底停录音 */
  private voiceActive = false;
  /** 图钉置顶：置顶时失焦不自动收起（会话级状态，Esc/快捷键仍可显式收起） */
  private pinned = false;
  private _getStore: (() => SqliteStore | null) | null = null;
  private _getWindow: (() => BrowserWindow | null) | null = null;

  init(getStore: () => SqliteStore | null, getWindow: () => BrowserWindow | null): void {
    this._getStore = getStore;
    this._getWindow = getWindow;
    this.registerShortcut();
    this.registerIpcHandlers();
  }

  destroy(): void {
    for (const accel of this.registeredAccelerators) {
      try { globalShortcut.unregister(accel); } catch { /* ignore */ }
    }
    this.registeredAccelerators.length = 0;
    if (this.noteWindow && !this.noteWindow.isDestroyed()) this.noteWindow.destroy();
    this.noteWindow = null;
  }

  /** 候选优先级注册快捷键（Windows 下被占用是静默失败，必须 isRegistered 复核后降级） */
  private registerShortcut(): void {
    this.noteAccelerator = '';
    for (const candidate of NOTE_SHORTCUT_CANDIDATES) {
      try {
        globalShortcut.register(candidate, () => this.onShortcut());
        if (!globalShortcut.isRegistered(candidate)) {
          try { globalShortcut.unregister(candidate); } catch { /* ignore */ }
          console.warn(`[QuickNote] Shortcut ${candidate} occupied by another app, trying fallback...`);
          continue;
        }
        this.noteAccelerator = candidate;
        this.registeredAccelerators.push(candidate);
        if (candidate !== NOTE_SHORTCUT_CANDIDATES[0]) {
          console.warn(`[QuickNote] Shortcut fallback to ${candidate}`);
        }
        return;
      } catch (e) {
        console.error(`[QuickNote] Register shortcut ${candidate} failed:`, e);
      }
    }
    console.error('[QuickNote] All shortcut candidates occupied, quick note unavailable');
  }

  /** 快捷键回调：可见则隐藏，否则唤起（未登录拦截，同语音输入） */
  private onShortcut(): void {
    if (this.noteWindow && !this.noteWindow.isDestroyed() && this.noteWindow.isVisible()) {
      this.hide();
      return;
    }
    if (!this.isLoggedIn()) {
      this.interceptForLogin();
      return;
    }
    this.show();
  }

  /** 便签快捷键实际注册值（候选降级后可能非首选，透出给全局搜索/设置界面） */
  getShortcut(): string {
    return displayAccel(this.noteAccelerator);
  }

  private createWindow(): BrowserWindow {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const savedPos = (readAppConfig(this.getStore()).quickNotePosition ?? null) as { x: number; y: number } | null;
    // 主题随主窗：URL search 携带初始主题（页内同步应用防闪白），运行期切换走 app:theme 广播
    const theme = resolveThemeFromConfig(readAppConfig(this.getStore()));
    // 首次弹出：鼠标所在位置附近（clamp 到主屏工作区内）
    const cursor = screen.getCursorScreenPoint();
    let x = savedPos?.x ?? Math.min(cursor.x + 16, width - WIN_W);
    let y = savedPos?.y ?? Math.min(cursor.y + 16, height - WIN_H);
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
    const htmlPath = isDev ? path.join(__dirname, '../src/renderer/quickNote.html') : path.join(__dirname, '../dist/src/renderer/quickNote.html');
    w.loadFile(htmlPath, { search: `theme=${theme}` });
    // 拖动记忆位置（move 防抖后持久化，同语音浮层模式）
    let moveSaveTimer: NodeJS.Timeout | null = null;
    w.on('move', () => {
      if (moveSaveTimer) clearTimeout(moveSaveTimer);
      moveSaveTimer = setTimeout(() => {
        moveSaveTimer = null;
        if (w.isDestroyed()) return;
        const [nx, ny] = w.getPosition();
        patchAppConfig(this.getStore(), { quickNotePosition: { x: nx, y: ny } });
      }, 300);
    });
    // 失焦自动隐藏（草稿由便签窗防抖保存，不丢内容）；图钉置顶时取消失焦隐藏（边看边抄场景）
    w.on('blur', () => {
      if (this.pinned) return;
      if (!w.isDestroyed() && w.isVisible()) this.hide();
    });
    return w;
  }

  show(): void {
    if (!this.noteWindow || this.noteWindow.isDestroyed()) this.noteWindow = this.createWindow();
    const w = this.noteWindow;
    if (!w.isDestroyed()) {
      w.show();
      w.focus();
      this.sendToNote('note:shown');
    }
  }

  hide(): void {
    // 隐藏前若语音填充仍在进行，兜底通知主窗口停止（便签窗自身也会发 voiceStop，双保险）
    if (this.voiceActive) {
      this.voiceActive = false;
      this.notifyMainWindow('voiceInput:stop', {});
    }
    if (this.noteWindow && !this.noteWindow.isDestroyed()) this.noteWindow.hide();
  }

  private sendToNote(channel: string, data?: any): void {
    if (this.noteWindow && !this.noteWindow.isDestroyed()) this.noteWindow.webContents.send(channel, data);
  }

  private notifyMainWindow(channel: string, data?: any): void {
    const win = this._getWindow ? this._getWindow() : null;
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  }

  private getStore(): SqliteStore | null {
    return this._getStore ? this._getStore() : null;
  }

  private isLoggedIn(): boolean {
    // tianlai 登录态在 login_consent kv（clientIdentity）
    const s = this.getStore();
    return !!s && getLoginConsent(s) !== null;
  }

  /** 未登录拦截：弹设置窗口登录门 + 托盘气泡说明（同语音输入） */
  private interceptForLogin(): void {
    const win = this._getWindow ? this._getWindow() : null;
    if (win && !win.isDestroyed()) {
      if (!win.isVisible()) win.show();
      win.focus();
    }
    showTrayBalloon(APP_NAME, '便签暂不可用：请先完成本地账号临时登录');
  }

  private registerIpcHandlers(): void {
    ipcMain.handle('quickNote:getState', () => ({
      shortcut: this.noteAccelerator,
      visible: !!(this.noteWindow && !this.noteWindow.isDestroyed() && this.noteWindow.isVisible()),
      pinned: this.pinned,
    }));

    // 图钉置顶切换（便签窗标题栏图钉按钮；主进程持有状态，blur 隐藏逻辑据此判断）
    ipcMain.on('quickNote:setPinned', (_e, v: unknown) => {
      this.pinned = !!v;
    });

    ipcMain.handle('quickNote:getDraft', () => {
      const s = this.getStore();
      return (s?.get<string>(DRAFT_KEY) ?? '') || '';
    });

    ipcMain.handle('quickNote:saveDraft', (_e, draft: unknown) => {
      const s = this.getStore();
      if (!s) return { success: false };
      const v = typeof draft === 'string' ? draft.slice(0, 20_000) : '';
      s.set(DRAFT_KEY, v);
      return { success: true };
    });

    ipcMain.on('quickNote:hide', () => this.hide());

    // 语音填充：登录校验后转发主窗口开始（mode='quickNote' 由 App.tsx 分流到便签回调）
    ipcMain.on('quickNote:voiceStart', () => {
      if (!this.isLoggedIn()) {
        this.sendToNote('note:voice', { kind: 'error', text: '请先完成本地账号临时登录' });
        return;
      }
      this.voiceActive = true;
      this.notifyMainWindow('voiceInput:start', { mode: 'quickNote' });
    });

    ipcMain.on('quickNote:voiceStop', () => {
      if (!this.voiceActive) return;
      this.voiceActive = false;
      this.notifyMainWindow('voiceInput:stop', {});
    });

    // 主窗口 voiceInputService 的 partial/final 回流便签窗；final 同时复位语音态
    ipcMain.handle('quickNote:voiceEvent', (_e, payload: { kind: string; text: string }) => {
      if (payload?.kind === 'final') this.voiceActive = false;
      this.sendToNote('note:voice', payload);
      return { success: true };
    });

    // 便签保存成功（记录已由便签窗直呼 history:addRecord 落库）→ 通知主窗口触发事项归类
    ipcMain.on('quickNote:saved', (_e, recordId: string) => {
      if (recordId) this.notifyMainWindow('quickNote:saved', recordId);
    });
  }
}

export const quickNoteManager = new QuickNoteManager();
