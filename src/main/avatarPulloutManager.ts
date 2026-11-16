// Avatar 拉出拉手：虚拟形象「隐藏但保持启用」期间的右下角召回入口。
// 痛点：空闲自动隐藏 / 右键隐藏后，虚拟形象从屏幕消失且无任何召回入口（只能等下一次播报）。
// 方案：贴屏幕右缘的小拉手窗（透明无边框置顶、不抢焦点），点击经 avatarIpc 的
// avatarPullout:click 拉回虚拟形象。
//
// 生命周期语义（与 enabled 标志对齐）：
// - show   仅两处调用：avatar:requestHide（空闲自动隐藏）与 avatar 右键「隐藏虚拟形象」
//         （二者均只藏窗口、enabled 保持 true，语义是"暂时收起，可召回"）
// - hide   avatarWindow.showAvatar() 单点钩子（覆盖 IPC/托盘/播报 re-show 全部唤起路径）
// - destroy 功能关闭（avatar:hide / setEnabled(false) / 托盘隐藏）与退出清理
//
// 依赖方向单向：avatarWindow → 本模块（本模块不 import avatarWindow，避免循环引用）。
import { BrowserWindow, screen } from 'electron';
import path from 'path';
import { getStore } from './appContext';
import { resolveThemeFromConfig } from './appConfig';
import type { PersonaConfig } from './types/persona';

const PULLOUT_W = 28;
const PULLOUT_H = 72;
// 拉手距屏幕底部默认间距（原 200 偏高，下移到 120）
const DEFAULT_BOTTOM_GAP = 120;

let pulloutWindow: BrowserWindow | null = null;
let pulloutDragOrigin: { startY: number; winY: number } | null = null;

// 读取持久化的拉手距底间距（分辨率变化时由 clamp 兜底）
function getSavedBottomGap(): number {
  const saved = getStore()?.get<{ bottomGap?: number }>('avatar_pullout')?.bottomGap;
  return typeof saved === 'number' && Number.isFinite(saved) && saved >= 0 ? saved : DEFAULT_BOTTOM_GAP;
}

// Windows 下透明无边框窗口移动时可能产生尺寸累积漂移（Electron 已知问题，同 avatar
// 窗口的 enforceAvatarIntendedSize 先例），每次系统 resize 后强制回归预期尺寸
function enforcePulloutIntendedSize(): void {
  if (!pulloutWindow || pulloutWindow.isDestroyed()) return;
  const b = pulloutWindow.getBounds();
  // x 同样从屏幕宽度重算（贴右缘是不变量，不从 getBounds 读回，防漂移累积）
  const x = screen.getPrimaryDisplay().workAreaSize.width - PULLOUT_W;
  if (b.width !== PULLOUT_W || b.height !== PULLOUT_H || b.x !== x) {
    pulloutWindow.setBounds({ x, y: b.y, width: PULLOUT_W, height: PULLOUT_H });
  }
}

function createPulloutWindow(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const lang = getPulloutLang();
  // 竖直位置：距底间距优先用户拖动后持久化的值，clamp 保证在可视工作区内
  const y = Math.max(0, Math.min(height - PULLOUT_H, height - PULLOUT_H - getSavedBottomGap()));
  const w = new BrowserWindow({
    width: PULLOUT_W,
    height: PULLOUT_H,
    // 贴屏幕右缘、虚拟形象默认站位附近（右下区域，避开系统托盘）
    x: width - PULLOUT_W,
    y,
    frame: false,
    transparent: true, // 圆角拉手；页内无输入框，透明窗口与输入法的兼容问题不适用
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: false, // 点击不抢焦点（同 avatar 窗口；鼠标事件仍正常派发）
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  const isDev = process.env.NODE_ENV === 'development';
  const htmlPath = isDev
    ? path.join(__dirname, '../src/renderer/avatarPullout.html')
    : path.join(__dirname, '../dist/src/renderer/avatarPullout.html');
  // 主题随主窗：URL search 携带初始主题（页内同步应用防闪白），运行期切换走 app:theme 广播
  w.loadFile(htmlPath, { search: `lang=${lang}&theme=${getPulloutTheme()}&label=${encodeURIComponent(getPulloutLabel(lang))}` });
  w.on('closed', () => {
    pulloutWindow = null;
  });
  // 拖动过程中的尺寸漂移强制回归预期尺寸
  w.on('resize', enforcePulloutIntendedSize);
  return w;
}

export function showAvatarPullout(): void {
  if (!pulloutWindow || pulloutWindow.isDestroyed()) {
    pulloutWindow = createPulloutWindow();
  }
  if (!pulloutWindow.isVisible()) {
    pulloutWindow.show();
  }
  // 窗口复用（hide 后再次 show）时刷新文案，覆盖角色切换/改名后的陈旧名字
  refreshAvatarPulloutLabel();
}

// 语言随主窗（拉手文案 zh/en）
function getPulloutLang(): 'zh' | 'en' {
  return getStore()?.get<{ language?: string }>('app_config')?.language === 'en' ? 'en' : 'zh';
}

// 主题随主窗（拉手胶囊配色 light/dark）
function getPulloutTheme(): 'light' | 'dark' {
  return resolveThemeFromConfig(getStore()?.get<{ theme?: string }>('app_config'));
}

/**
 * 拉手文案：「唤起{当前角色名}」（en: Wake {name}）；无激活角色或名字为空时回退「虚拟形象」。
 * 直读 store 的 persona_config 而不 import personaService：personaService → avatarWindow →
 * 本模块，反向引用会成环（type-only 引用 types/persona 无运行时依赖）。
 */
function getPulloutLabel(lang: 'zh' | 'en'): string {
  const fallback = lang === 'en' ? 'Avatar' : '虚拟形象';
  try {
    const cfg = getStore()?.get<PersonaConfig>('persona_config');
    const name = cfg?.personas.find((p) => p.id === cfg.activePersonaId)?.name?.trim();
    if (!name) return fallback;
    const label = lang === 'en' ? `Wake ${name}` : `唤起${name}`;
    // 竖排文案过长会溢出 72px 高的拉手，超长截断（5 字 + 省略号为满宽）
    return label.length > 5 ? `${label.slice(0, 4)}…` : label;
  } catch {
    return fallback;
  }
}

/** 向拉手页推送最新文案（角色切换/改名时由 personaService 调用；页面加载前发送会被丢弃，初始值走 URL query） */
export function refreshAvatarPulloutLabel(): void {
  if (!pulloutWindow || pulloutWindow.isDestroyed()) return;
  try {
    pulloutWindow.webContents.send('avatarPullout:label', getPulloutLabel(getPulloutLang()));
  } catch (error) {
    console.warn('[AvatarPullout] failed to refresh label:', error);
  }
}

export function hideAvatarPullout(): void {
  if (pulloutWindow && !pulloutWindow.isDestroyed() && pulloutWindow.isVisible()) {
    pulloutWindow.hide();
  }
}

/** 拉手当前是否可见（全屏舞台就绪时收起拉手并记忆，退出后按需恢复） */
export function isAvatarPulloutVisible(): boolean {
  return Boolean(pulloutWindow && !pulloutWindow.isDestroyed() && pulloutWindow.isVisible());
}

export function destroyAvatarPullout(): void {
  if (pulloutWindow && !pulloutWindow.isDestroyed()) {
    pulloutWindow.destroy();
  }
  pulloutWindow = null;
  pulloutDragOrigin = null;
}

// --- 上下拖动支持（仅 Y 轴，X 恒贴屏幕右缘） ---

export function startPulloutDrag(screenY: number): void {
  if (!pulloutWindow || pulloutWindow.isDestroyed()) return;
  pulloutDragOrigin = { startY: screenY, winY: pulloutWindow.getBounds().y };
}

export function movePulloutDrag(dy: number): void {
  if (!pulloutWindow || pulloutWindow.isDestroyed() || !pulloutDragOrigin) return;
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const newY = Math.max(0, Math.min(height - PULLOUT_H, pulloutDragOrigin.winY + dy));
  // 每帧显式带固定尺寸 setBounds（x/y 均从屏幕几何重算，不从 getBounds 读回）：
  // Windows 透明无边框窗口反复 setPosition 会累积尺寸/位置漂移，显式全量覆盖杜绝
  pulloutWindow.setBounds({ x: width - PULLOUT_W, y: newY, width: PULLOUT_W, height: PULLOUT_H });
}

export function endPulloutDrag(): void {
  if (pulloutWindow && !pulloutWindow.isDestroyed()) {
    // 拖动结束持久化距底间距，重启后保持用户摆放的位置
    const { height } = screen.getPrimaryDisplay().workAreaSize;
    const bottomGap = height - (pulloutWindow.getBounds().y + PULLOUT_H);
    try {
      getStore()?.set('avatar_pullout', { bottomGap: Math.max(0, bottomGap) });
    } catch (error) {
      console.warn('[AvatarPullout] failed to persist bottom gap:', error);
    }
  }
  pulloutDragOrigin = null;
}
