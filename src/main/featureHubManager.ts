// 功能列表（Feature Hub）：Win+Alt+H 唤出的独立卡片网格面板 + 各小窗右键功能菜单。
// 设计与交互规格见 temp-code/global-search-design.md §9：
// - 定位：快捷键太多记不住 → 一个「只需要记住的键」聚合全部核心功能入口；
//   方块卡片展示功能名称 / 实际生效快捷键 / 一句话描述，点击即触发（行为同按下各自快捷键）
// - 独立界面：不复用 commandPalette.html，全局搜索面板功能保持原样
// - 快捷键：候选降级注册 Win+Alt+H（Hub）→ Super+Alt+G → Control+Alt+H（与既有 Space/M/N/B/J/V/K/P/F 均不冲突）
// - 右键功能菜单：各小窗（便签/剪贴板/全局搜索/桌面便签）右键非编辑区 →
//   featureHub:featureMenu → 原生 Menu.popup；各面板失焦自动隐藏，无需显式关窗
// - 窗口：clipboardHistory 同款 frameless 置顶小窗（nodeIntegration 内联脚本），
//   位置记忆 app_config.hubPosition，失焦自动隐藏
// - 登录门：快捷键入口与其他入口一致（interceptForLogin）；右键菜单触发的功能同样受登录门保护
import { globalShortcut, BrowserWindow, ipcMain, screen, Menu } from 'electron';
import path from 'path';
import { readAppConfig, patchAppConfig, resolveThemeFromConfig } from './appConfig';
import type { SqliteStore } from './sqliteStore';
import { showTrayBalloon } from './trayManager';
import { APP_NAME, displayAccel } from './appConstants';
import { getLoginConsent } from './libs/clientIdentity';
import { voiceInputManager } from './voiceInputManager';
import { getAvatarVoiceState } from './avatarWindow';
import { quickNoteManager } from './quickNoteManager';
import { clipboardHistoryManager } from './clipboardHistoryManager';
import { commandPaletteManager } from './commandPaletteManager';

/** 快捷键候选（按优先级）：Win+Alt+H（Hub）；与语音 Space、会议 M/N、便签 B/J、剪贴板 V/K、搜索 P/F 均不冲突 */
const HUB_SHORTCUT_CANDIDATES = ['Super+Alt+H', 'Super+Alt+G', 'Control+Alt+H'];
/** 面板尺寸（2 列 x 3 行卡片网格） */
const WIN_W = 620;
const WIN_H = 540;

export interface HubFeature {
  id: string;
  title: string;
  desc: string;
  /** 实际生效快捷键（Win 风格展示；无快捷键的功能为空串） */
  shortcut: string;
}

export class FeatureHubManager {
  private hubWindow: BrowserWindow | null = null;
  private registeredAccelerators: string[] = [];
  /** 实际注册成功的快捷键（候选被占用时降级，透出给设置界面） */
  private hubAccelerator = '';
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
    if (this.hubWindow && !this.hubWindow.isDestroyed()) this.hubWindow.destroy();
    this.hubWindow = null;
  }

  private getStore(): SqliteStore | null {
    return this._getStore ? this._getStore() : null;
  }

  // ==================== 功能定义与分发 ====================

  /** 功能卡片清单（快捷键取各 manager 实际生效值，会议标题随录音状态动态切换） */
  features(): HubFeature[] {
    return [
      {
        id: 'voice-input',
        title: '语音输入',
        desc: '按一次开始说话，再按一次结束，文本自动插入光标处',
        shortcut: voiceInputManager.getMainShortcut(),
      },
      {
        id: 'toggle-meeting',
        title: voiceInputManager.isMeetingRecording() ? '结束会议录音' : '会议模式',
        desc: '同时录制麦克风与扬声器，停止后自动转写并标注「我/对方」',
        shortcut: voiceInputManager.getMeetingShortcut(),
      },
      {
        id: 'toggle-voice-mode',
        title: getAvatarVoiceState().voiceModeEnabled ? '停止语音模式' : '语音模式',
        desc: '开启虚拟人语音通话，说话交互、回复自动播报（全屏舞台/桌宠通用）',
        shortcut: voiceInputManager.getVoiceModeShortcut(),
      },
      {
        id: 'new-note',
        title: '文本便签',
        desc: '随时唤起小窗快记想法，支持语音填充，保存自动归类到事项',
        shortcut: quickNoteManager.getShortcut(),
      },
      {
        id: 'clipboard-panel',
        title: '剪贴板历史',
        desc: '自动记录复制过的文本，搜索、置顶、一键复制回剪贴板',
        shortcut: clipboardHistoryManager.getShortcut(),
      },
      {
        id: 'palette-search',
        title: '全局搜索',
        desc: '一处搜索语音、会议、便签、桌面便签、剪贴板、事项与周报',
        shortcut: commandPaletteManager.getShortcut(),
      },
      {
        id: 'open-home',
        title: '打开主页',
        desc: '事项管理、时间线与周报生成',
        shortcut: '',
      },
    ];
  }

  /** 功能触发分发（行为同按下各自快捷键）；feature-hub 仅右键菜单暴露 */
  private runFeature(id: string): boolean {
    switch (id) {
      case 'voice-input':
        voiceInputManager.toggleVoiceInput();
        return true;
      case 'toggle-meeting':
        voiceInputManager.toggleMeeting();
        return true;
      case 'toggle-voice-mode':
        voiceInputManager.toggleVoiceMode();
        return true;
      case 'new-note':
        quickNoteManager.show();
        return true;
      case 'clipboard-panel':
        clipboardHistoryManager.show();
        return true;
      case 'palette-search':
        commandPaletteManager.show();
        return true;
      case 'feature-hub':
        this.show();
        return true;
      case 'open-home': {
        const win = this._getWindow ? this._getWindow() : null;
        if (win && !win.isDestroyed()) {
          if (!win.isVisible()) win.show();
          win.focus();
        }
        return true;
      }
      default:
        return false;
    }
  }

  /** open-home / feature-hub 无需登录，其余功能与其他快捷键入口同一登录门 */
  private needsLogin(id: string): boolean {
    return id !== 'open-home' && id !== 'feature-hub';
  }

  // ==================== 快捷键与面板窗口 ====================

  /** 候选优先级注册快捷键（Windows 下被占用是静默失败，必须 isRegistered 复核后降级） */
  private registerShortcut(): void {
    this.hubAccelerator = '';
    for (const candidate of HUB_SHORTCUT_CANDIDATES) {
      try {
        globalShortcut.register(candidate, () => this.onShortcut());
        if (!globalShortcut.isRegistered(candidate)) {
          try { globalShortcut.unregister(candidate); } catch { /* ignore */ }
          console.warn(`[FeatureHub] Shortcut ${candidate} occupied by another app, trying fallback...`);
          continue;
        }
        this.hubAccelerator = candidate;
        this.registeredAccelerators.push(candidate);
        if (candidate !== HUB_SHORTCUT_CANDIDATES[0]) {
          console.warn(`[FeatureHub] Shortcut fallback to ${candidate}`);
        }
        return;
      } catch (e) {
        console.error(`[FeatureHub] Register shortcut ${candidate} failed:`, e);
      }
    }
    console.error('[FeatureHub] All shortcut candidates occupied, feature hub unavailable');
  }

  /** 快捷键回调：可见则隐藏，否则唤起（未登录拦截，同其他快捷键入口） */
  private onShortcut(): void {
    if (this.hubWindow && !this.hubWindow.isDestroyed() && this.hubWindow.isVisible()) {
      this.hide();
      return;
    }
    if (!this.isLoggedIn()) {
      this.interceptForLogin();
      return;
    }
    this.show();
  }

  private createWindow(): BrowserWindow {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const savedPos = (readAppConfig(this.getStore()).hubPosition ?? null) as { x: number; y: number } | null;
    // 主题随主窗：URL search 携带初始主题（页内同步应用防闪白），运行期切换走 app:theme 广播
    const theme = resolveThemeFromConfig(readAppConfig(this.getStore()));
    // 首次弹出：屏幕中上部居中（功能面板的总入口心智）
    const cursor = screen.getCursorScreenPoint();
    let x = savedPos?.x ?? Math.min(Math.max(cursor.x - WIN_W / 2, 8), width - WIN_W);
    let y = savedPos?.y ?? Math.min(Math.max(cursor.y - 120, 8), height - WIN_H);
    // 保存的位置可能因分辨率/显示器布局变化落在所有屏幕之外，回退到主屏中上部
    const onScreen = screen.getAllDisplays().some(d => {
      const b = d.bounds;
      return x + WIN_W > b.x + 20 && x < b.x + b.width - 20 && y + WIN_H > b.y + 20 && y < b.y + b.height - 20;
    });
    if (!onScreen) { x = Math.floor((width - WIN_W) / 2); y = Math.max(8, Math.floor(height * 0.18)); }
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
    const htmlPath = isDev ? path.join(__dirname, '../src/renderer/featureHub.html') : path.join(__dirname, '../dist/src/renderer/featureHub.html');
    w.loadFile(htmlPath, { search: `theme=${theme}` });
    // 拖动记忆位置（move 防抖后持久化，同便签/剪贴板/搜索面板模式）
    let moveSaveTimer: NodeJS.Timeout | null = null;
    w.on('move', () => {
      if (moveSaveTimer) clearTimeout(moveSaveTimer);
      moveSaveTimer = setTimeout(() => {
        moveSaveTimer = null;
        if (w.isDestroyed()) return;
        const [nx, ny] = w.getPosition();
        patchAppConfig(this.getStore(), { hubPosition: { x: nx, y: ny } });
      }, 300);
    });
    // 失焦自动隐藏（即点即走，无图钉态）
    w.on('blur', () => {
      if (!w.isDestroyed() && w.isVisible()) this.hide();
    });
    return w;
  }

  show(): void {
    if (!this.hubWindow || this.hubWindow.isDestroyed()) this.hubWindow = this.createWindow();
    const w = this.hubWindow;
    if (!w.isDestroyed()) {
      w.show();
      w.focus();
      this.sendToHub('featureHub:shown');
    }
  }

  hide(): void {
    if (this.hubWindow && !this.hubWindow.isDestroyed()) this.hubWindow.hide();
  }

  private sendToHub(channel: string, data?: any): void {
    if (this.hubWindow && !this.hubWindow.isDestroyed()) this.hubWindow.webContents.send(channel, data);
  }

  private isLoggedIn(): boolean {
    // tianlai 登录态在 login_consent kv（clientIdentity）
    const s = this.getStore();
    return !!s && getLoginConsent(s) !== null;
  }

  /** 未登录拦截：弹设置窗口登录门 + 托盘气泡说明（同其他快捷键入口） */
  private interceptForLogin(): void {
    const win = this._getWindow ? this._getWindow() : null;
    if (win && !win.isDestroyed()) {
      if (!win.isVisible()) win.show();
      win.focus();
    }
    showTrayBalloon(APP_NAME, '功能列表暂不可用：请先完成本地账号临时登录');
  }

  // ==================== 右键功能菜单（各小窗共用） ====================

  /** 在指定小窗上弹出原生功能菜单（label 内嵌 Win 风格快捷键，accelerator 属性不做全局注册） */
  private showFeatureMenu(win: BrowserWindow | null): void {
    if (!win || win.isDestroyed()) return;
    const fmt = (a: string) => (a ? `（${displayAccel(a).replace(/\+/g, ' + ')}）` : '');
    const items: Array<{ id: string; title: string; shortcut: string }> = [
      { id: 'feature-hub', title: '功能列表', shortcut: this.hubAccelerator },
      ...this.features(),
    ];
    const menu = Menu.buildFromTemplate([
      ...items.map((f) => ({
        label: `${f.title}${fmt(f.shortcut)}`,
        click: () => { this.runFeatureGuarded(f.id); },
      })),
    ]);
    menu.popup({ window: win });
  }

  /** 右键菜单触发入口：统一登录门后再分发 */
  private runFeatureGuarded(id: string): boolean {
    if (this.needsLogin(id) && !this.isLoggedIn()) {
      this.interceptForLogin();
      return false;
    }
    return this.runFeature(id);
  }

  // ==================== IPC ====================

  private registerIpcHandlers(): void {
    // 设置页：实际生效快捷键
    ipcMain.handle('featureHub:getState', () => ({
      shortcut: displayAccel(this.hubAccelerator),
      visible: !!(this.hubWindow && !this.hubWindow.isDestroyed() && this.hubWindow.isVisible()),
    }));

    // 面板：功能卡片清单（会议标题随录音状态动态，每次唤起重取）
    ipcMain.handle('featureHub:getFeatures', () => this.features());

    ipcMain.handle('featureHub:runFeature', (_e, featureId: unknown) => {
      if (typeof featureId !== 'string') return { success: false };
      // 面板入口已在快捷键处过登录门，右键菜单走 runFeatureGuarded 的同一保护
      return { success: this.runFeatureGuarded(featureId) };
    });

    ipcMain.on('featureHub:hide', () => this.hide());

    // 各小窗右键功能菜单（便签/剪贴板/全局搜索/桌面便签非编辑区）
    ipcMain.on('featureHub:featureMenu', (e) => {
      this.showFeatureMenu(BrowserWindow.fromWebContents(e.sender));
    });
  }
}

export const featureHubManager = new FeatureHubManager();
