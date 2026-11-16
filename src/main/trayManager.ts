import { app, Tray, Menu, nativeImage, BrowserWindow } from 'electron';
import path from 'path';
import { APP_NAME } from './appConstants';
import type { SqliteStore } from './sqliteStore';

let tray: Tray | null = null;
let contextMenu: Menu | null = null;
let clickHandler: (() => void) | null = null;
let rightClickHandler: (() => void) | null = null;

function getTrayIconPath(): string {
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';

  const basePath = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(__dirname, '..', 'resources', 'tray');

  if (isMac) {
    return path.join(basePath, 'tray-icon-mac.png');
  }
  if (isWin) {
    return path.join(basePath, 'tray-icon.ico');
  }
  // Linux
  return path.join(basePath, 'tray-icon.png');
}

function getLabels(store: SqliteStore): { showWindow: string; settings: string; showAvatar: string; hideAvatar: string; quit: string } {
  try {
    const config = store.get<{ language?: string }>('app_config');
    const lang = config?.language === 'en' ? 'en' : 'zh';
    return lang === 'en'
      ? { showWindow: 'Open Tianlai', settings: 'Settings', showAvatar: 'Show Avatar', hideAvatar: 'Hide Avatar', quit: 'Quit' }
      : { showWindow: '打开 Tianlai', settings: '设置', showAvatar: '显示虚拟形象', hideAvatar: '隐藏虚拟形象', quit: '退出' };
  } catch {
    return { showWindow: '打开 Tianlai', settings: '设置', showAvatar: '显示虚拟形象', hideAvatar: '隐藏虚拟形象', quit: '退出' };
  }
}

function buildContextMenu(getWindow: () => BrowserWindow | null, store: SqliteStore, avatarCallbacks?: { onShow: () => void; onHide: () => void }, ensureWindow?: () => void): Menu {
  const labels = getLabels(store);

  const getOrCreate = (): BrowserWindow | null => {
    let win = getWindow();
    if (!win || win.isDestroyed()) {
      if (ensureWindow) { ensureWindow(); win = getWindow(); }
    }
    if (win && !win.isDestroyed()) {
      if (!win.isVisible()) win.show();
      if (!win.isFocused()) win.focus();
    }
    return win && !win.isDestroyed() ? win : null;
  };

  return Menu.buildFromTemplate([
    {
      label: labels.showWindow,
      click: () => { getOrCreate(); },
    },
    { type: "separator" },
    {
      label: labels.settings,
      click: () => {
        const win = getOrCreate();
        win?.webContents.send("app:openSettings");
      },
    },
    { type: "separator" },
    {
      label: labels.showAvatar,
      click: () => { avatarCallbacks?.onShow(); },
    },
    {
      label: labels.hideAvatar,
      click: () => { avatarCallbacks?.onHide(); },
    },
    { type: "separator" },
    {
      label: labels.quit,
      click: () => { app.quit(); },
    },
  ]);
}

export function createTray(getWindow: () => BrowserWindow | null, store: SqliteStore, avatarCallbacks?: { onShow: () => void; onHide: () => void }, ensureWindow?: () => void): Tray {
  if (tray) {
    return tray;
  }

  const iconPath = getTrayIconPath();
  let icon = nativeImage.createFromPath(iconPath);

  if (process.platform === 'darwin') {
    icon.setTemplateImage(false);
    // Keep the tray icon within macOS menu bar bounds.
    if (icon.getSize().height > 18) {
      icon = icon.resize({ height: 18 });
      icon.setTemplateImage(false);
    }
  }

  tray = new Tray(icon);
  tray.setToolTip(APP_NAME);

  contextMenu = buildContextMenu(getWindow, store, avatarCallbacks, ensureWindow);

  clickHandler = () => {
    let win = getWindow();
    if (!win || win.isDestroyed()) {
      if (ensureWindow) ensureWindow();
      win = getWindow();
    }
    if (!win || win.isDestroyed()) return;
    if (!win.isVisible()) win.show();
    if (!win.isFocused()) win.focus();
  };

  rightClickHandler = () => {
    if (contextMenu) {
      tray?.popUpContextMenu(contextMenu);
    }
  };

  tray.on('click', clickHandler);
  tray.on('right-click', rightClickHandler);

  return tray;
}

export function updateTrayMenu(getWindow: () => BrowserWindow | null, store: SqliteStore, avatarCallbacks?: { onShow: () => void; onHide: () => void }, ensureWindow?: () => void): void {
  if (!tray) return;
  contextMenu = buildContextMenu(getWindow, store, undefined, ensureWindow);
}

export function destroyTray(): void {
  if (tray) {
    if (clickHandler) tray.removeListener('click', clickHandler);
    if (rightClickHandler) tray.removeListener('right-click', rightClickHandler);
    tray.destroy();
    tray = null;
    contextMenu = null;
    clickHandler = null;
    rightClickHandler = null;
  }
}

/** 托盘气泡通知（displayBalloon 为 Windows 专用 API，其他平台静默跳过） */
export function showTrayBalloon(title: string, content: string): void {
  if (process.platform !== 'win32' || !tray) return;
  try { tray.displayBalloon({ title, content }); } catch { /* ignore */ }
}
