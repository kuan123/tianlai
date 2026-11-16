// 全屏舞台窗口（虚拟主持人）：纯窗口管理模块。
// 家规同 avatarPulloutManager——不 import avatarWindow（严格单向 avatarWindow→
// stageWindow）；藏/恢复桌宠与播报路由编排全在 ipc/stageIpc.ts。
// 全屏采用 bounds=主屏 + ready-to-show 后 setFullScreen(true)+show()：弃构造参数
// fullscreen:true（与 show:false 组合在 Windows 上偶发黑屏）、弃 kiosk（退出行为不定）。
import { BrowserWindow, app, screen } from 'electron';
import path from 'path';

let stageWindow: BrowserWindow | null = null;
let stageReady = false;
// 窗口关闭回调（stageIpc 注入：恢复桌宠）。closed 事件里窗口已销毁、引用已清，
// 回调执行时 isStageWindowOpen() 必为 false，恢复路径不会被 showAvatar 守卫误挡。
let stageClosedHandler: (() => void) | null = null;

function getStageHtmlPath(isDev: boolean): string {
  if (isDev) {
    const devUrl = process.env.ELECTRON_START_URL || 'http://localhost:5175';
    return `${devUrl}/stage.html`;
  }
  return path.join(__dirname, '../dist/stage.html');
}

function getPreloadPath(): string {
  return app.isPackaged
    ? path.join(__dirname, 'preload.js')
    : path.join(__dirname, '../dist-electron/preload.js');
}

export interface StageWindowOptions {
  isDev: boolean;
}

export function createStageWindow(opts: StageWindowOptions): BrowserWindow {
  if (stageWindow && !stageWindow.isDestroyed()) {
    return stageWindow;
  }
  stageReady = false;

  const bounds = screen.getPrimaryDisplay().bounds;
  stageWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    // Windows 下 resizable:false 会挡住 setFullScreen 真全屏切换——窗口进不了
    // 全屏态、任务栏盖不掉（electron#18190）：开 resizable 才能盖任务栏，再用
    // thickFrame:false 关掉无边框窗的隐形拖拽边（用户无从边缘 resize）
    resizable: true,
    thickFrame: false,
    fullscreenable: true,
    // 留任务栏入口：可点任务栏图标唤回/Alt+F4 退出（舞台非模态展示）
    skipTaskbar: false,
    backgroundColor: '#101014',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      preload: getPreloadPath(),
      backgroundThrottling: false,
      // TTS AudioContext 免用户手势放行（语音交互播报直达）
      autoplayPolicy: 'no-user-gesture-required',
      devTools: true,
      spellcheck: false,
      enableWebSQL: false,
    },
  });
  try {
    // 无边框窗本无菜单，防御性再清一次（防 Alt 唤出）
    stageWindow.setMenu(null);
  } catch { /* 平台不支持时忽略 */ }

  stageWindow.once('ready-to-show', () => {
    if (!stageWindow || stageWindow.isDestroyed()) return;
    stageWindow.setFullScreen(true);
    stageWindow.show();
    stageWindow.focus();
  });

  stageWindow.on('closed', () => {
    stageWindow = null;
    stageReady = false;
    stageClosedHandler?.();
  });

  const htmlPath = getStageHtmlPath(opts.isDev);
  if (opts.isDev) {
    stageWindow.loadURL(htmlPath).catch((err) => {
      console.error('[StageWindow] Failed to load:', err);
      closeStageWindow();
    });
  } else {
    stageWindow.loadFile(htmlPath).catch((err) => {
      console.error('[StageWindow] Failed to load file:', err);
      closeStageWindow();
    });
  }

  return stageWindow;
}

export function closeStageWindow(): void {
  if (stageWindow && !stageWindow.isDestroyed()) {
    stageWindow.close();
  }
}

export function getStageWindow(): BrowserWindow | null {
  return stageWindow && !stageWindow.isDestroyed() ? stageWindow : null;
}

/** 舞台窗口存在（含渲染层加载窗）——deskpet 复活守卫用：创建中即挡，防加载期桌宠闪现 */
export function isStageWindowOpen(): boolean {
  return Boolean(stageWindow && !stageWindow.isDestroyed());
}

/** 舞台存活（存在且渲染层就绪握手完成）——播报路由切换门槛 */
export function isStageLive(): boolean {
  return isStageWindowOpen() && stageReady;
}

export function setStageReady(ready: boolean): void {
  stageReady = ready;
}

export function sendToStage(channel: string, data?: unknown): void {
  if (stageWindow && !stageWindow.isDestroyed() && stageWindow.webContents) {
    stageWindow.webContents.send(channel, data);
  }
}

export function setStageClosedHandler(handler: (() => void) | null): void {
  stageClosedHandler = handler;
}
