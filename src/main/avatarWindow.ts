import { BrowserWindow, screen, Menu, app, powerMonitor } from 'electron';
import path from 'path';
import { hideAvatarPullout } from './avatarPulloutManager';
// 全屏舞台路由依赖（严格单向 avatarWindow→stageWindow；藏/恢复编排反向走 ipc/stageIpc）
import { isStageWindowOpen, isStageLive, sendToStage } from './stageWindow';

// 基准尺寸 = 新 100%（旧基准 300×400 的 50%，用户反馈旧 100% 偏大）；
// 上限 4.0（= 旧 200% 的物理尺寸），保留更大放大空间。
const AVATAR_BASE_WIDTH = 150;
const AVATAR_BASE_HEIGHT = 200;
// 头顶任务面板几何：窗口宽度下限（任务框固定 216px 不随模型缩放）+ 头顶任务区高度。
// 模型渲染区与窗口解耦（AvatarApp container 定值尺寸底部居中），窗口只是承载面板加宽。
const AVATAR_PANEL_WIDTH = 240;
// 头顶任务区高度：任务卡底约 59（top:8+卡高 51），模型头顶（scale 0.7 下约在窗口
// y≈HEADER+22）贴近卡底（原 92/68 与头顶间距仍偏大）。改此值须同步 avatarService.ts
// 的 HEADER_COMPACT 迁移补偿。
const AVATAR_HEADER_HEIGHT = 48;
const AVATAR_MARGIN = 0;
const AVATAR_SCALE_MIN = 0.5;
const AVATAR_SCALE_MAX = 2.0;
// 默认缩放 70%（未保存过偏好时的大小）
const AVATAR_SCALE_DEFAULT = 0.7;

let avatarWindow: BrowserWindow | null = null;
let avatarScale = AVATAR_SCALE_DEFAULT;
let dragOrigin: { x: number; y: number; winX: number; winY: number } | null = null;
// 透明区鼠标穿透期望态：窗口加宽后模型两侧是纯透明带，默认整体穿透
// （forward:true 保住 mousemove 转发），渲染层命中检测按需切回接收。
let mouseIgnored = true;
// 任务输入条打开期间窗口临时可聚焦（focusable:false 收不到键盘）；blur 兜底收尾
let inputFocusOpen = false;

// --- 输入链路自愈域（第三起事件 2026-10-07：干净回退基线上复现「hover 按钮显示但
//     点击/拖动/右键全死」，非仅隔夜——打开一段时间也会出现）---
// 两种已取证失效模式（详见 temp-code/虚拟人窗口卡穿透排查修复记录.md）：
//  模式1（electron#33281）：forward:true 转发链路静默死亡 → 渲染层收不到 mousemove
//    → 永不翻转 → 窗口卡穿透（样式位 0x8080028；此模式 hover 不显示）。
//  模式2（睡眠唤醒后取证，本次复现同症）：mousemove 正常（hover 显示）、样式位正确
//    翻转、OS 点击确实送达本窗口（WindowFromPoint 全 hit=AVATAR），但 Chromium 内部
//    把 mousedown/contextmenu 丢弃——渲染层永远收不到按键事件。
// 策略：检测只认硬证据（WndProc 钩子 vs 渲染层 capture 确认对照 / 渲染层上报 OS
// 按键位），救治分档：无感 nudge（合成 mouseUp+重注册穿透）→ 页面 reload → 窗口重建。
// 模式1 不再走「蹭动检测→脉冲」老路（8×250ms 连续移动对自然点击太苛刻、脉冲结束后
// 转发仍死即回到卡穿透）：穿透入口改主进程权威粗门控——tickCursorWatch 每拍用
// screen.getCursorScreenPoint 对模型矩形硬判，光标已进矩形而窗口还在穿透（渲染层
// hit 翻转未发生=转发链路大概率已死）就替它翻接收。翻转只朝接收方向（语义与渲染层
// 健康翻转完全一致：矩形几何同款、整窗接收），绝不代翻回穿透——出模型/出窗的回程
// 由渲染层 hit 检测与 finishCursorExit 原有路径负责，不动 hover 语义（missDwell
// 翻回穿透不发 mouseExited 导致悬停 UI 残留的旧回归，此路不走）。
const NATIVE_ACK_LAG_MS = 2500; // 模式2证据：native 按键领先渲染层确认的阈值
const NATIVE_FRESH_MS = 8000; // native 按键新鲜度窗口（过旧不判）
const EVIDENCE_RUNS = 2; // 连续确认次数（防主进程瞬时拥塞下 IPC 延迟误判）
const RENDERER_LIFE_STALE_MS = 120_000; // 渲染层存活断流阈值（心跳30s，4次未到）
const NUDGE_TO_RELOAD_MS = 5000; // nudge 后仍检出证据 → 升档 reload 的间隔
const HEAL_RELOAD_COOLDOWN_MS = 60_000;
const HEAL_RECREATE_COOLDOWN_MS = 300_000;
let lastNativeBtnDownAt = 0; // WndProc 钩子看到 WM_L/RBUTTONDOWN（OS 已送达本窗）
let lastRendererBtnAckAt = 0; // 渲染层 capture 确认收到按键事件（avatar:buttonAck）
let lastRendererLifeAt = 0; // 渲染层存活证据（did-finish-load/heartbeat/交互 IPC）
let droppedEvidenceRun = 0; // 模式2 连续确认计数
let frozenEvidenceRun = 0; // 模式3（渲染层冻结）连续确认计数
let lastNudgeAt = 0;
let lastHealReloadAt = 0;
let lastHealRecreateAt = 0;
// 自上次「输入恢复健康」证据（buttonAck——唯一证明按键链路通的信号；heartbeat/
// 穿透翻转只证明页面活着）以来的 reload 次数：≥2 次 reload 都没换来健康 → 问题在
// reload 触不到的层（浏览器侧输入路由/原生），升档窗口重建
let healReloadsSinceAck = 0;
// z 序健康（五十七轮）：TOPMOST 被摘后窗口沉到普通窗之下——点击/右键/拖拽全落在
// 覆盖窗上，四路输入检测全沉默（渲染层活着、事件确实没进来），用户侧表现与输入管线
// 死亡完全同貌。VDI 跨机重连的渐进分辨率适配是已知触发（Windows 重排窗口时摘
// TOPMOST，electron#3292/#6677 同族）。仅日志节流计数，恢复即清零。
let zOrderLostRun = 0;
let avatarRecreateHandler: (() => void) | null = null;

/** 终极救治（窗口重建）回调注入：avatarWindow 不能反向 import avatarService（循环），
 *  由 avatarIpc 注册块接线 destroy→init。 */
export function setAvatarRecreateHandler(fn: () => void): void {
  avatarRecreateHandler = fn;
}

/** 渲染层存活证据：avatar 页任何主动 IPC（heartbeat/buttonAck/穿透翻转/拖拽）都刷新。 */
export function noteAvatarRendererLife(): void {
  lastRendererLifeAt = Date.now();
  droppedEvidenceRun = 0;
  frozenEvidenceRun = 0;
}

/** 渲染层按键确认（capture 阶段 mousedown/mouseup/contextmenu → avatar:buttonAck）：
 *  与 lastNativeBtnDownAt 对照即模式2 硬证据；也是「输入链路恢复健康」的唯一证明，
 *  清零 reload 升档计数。 */
export function noteAvatarButtonAck(): void {
  lastRendererBtnAckAt = Date.now();
  healReloadsSinceAck = 0;
  noteAvatarRendererLife();
}

// 确定性失效场景主动重刷（历史取证：睡眠唤醒/分辨率变化是两类损坏的已知触发，
// 安全桌面会摘低级鼠标钩子）+ 渲染层宽限重置（睡眠期间 timer 全冻结，防断流误判）
let inputHealEventsRegistered = false;
function registerInputHealEvents(): void {
  if (inputHealEventsRegistered) return;
  inputHealEventsRegistered = true;
  powerMonitor.on('resume', onPowerResumeForInputHeal);
  powerMonitor.on('unlock-screen', onPowerResumeForInputHeal);
  screen.on('display-metrics-changed', onDisplayChangedForInputHeal);
  screen.on('display-added', onDisplayChangedForInputHeal);
  screen.on('display-removed', onDisplayChangedForInputHeal);
}

function onPowerResumeForInputHeal(): void {
  lastRendererLifeAt = Date.now();
  if (avatarWindow && !avatarWindow.isDestroyed() && avatarWindow.isVisible()) {
    console.warn('[AvatarWindow][input-heal] power resume: refresh input');
    refreshAvatarWindowInput();
    applyAvatarMouseIgnore();
  }
}

function onDisplayChangedForInputHeal(): void {
  if (!avatarWindow || avatarWindow.isDestroyed() || !avatarWindow.isVisible()) return;
  console.warn('[AvatarWindow][input-heal] display changed: refresh input');
  refreshAvatarWindowInput();
  // VDI 跨机重连的分辨率自适应是渐进多波的（客户端探测→中途分辨率→最终分辨率），
  // 最后一波摘 TOPMOST/改几何时首拍已跑过：1s 后补一记（z 序自愈兜底在轮询里常驻）
  setTimeout(refreshAvatarWindowInput, 1000);
  // 系统可能把窗口挪出可见区：不与任何显示器工作区相交时回落右下角默认位
  const b = avatarWindow.getBounds();
  const visible = screen.getAllDisplays().some((d) => {
    const w = d.workArea;
    return (
      b.x + b.width > w.x + 20 &&
      b.x < w.x + w.width - 20 &&
      b.y + b.height > w.y + 20 &&
      b.y < w.y + w.height - 20
    );
  });
  if (!visible) resetAvatarPosition();
}

function applyAvatarMouseIgnore(): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  try {
    avatarWindow.setIgnoreMouseEvents(mouseIgnored, mouseIgnored ? { forward: true } : undefined);
  } catch (error) {
    console.warn('[AvatarWindow] failed to apply mouse ignore state:', error);
  }
}

function clampAvatarScale(scale: number): number {
  const n = Number(scale);
  if (!Number.isFinite(n)) return AVATAR_SCALE_DEFAULT;
  return Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, n));
}

function getAvatarIntendedSize(): { width: number; height: number } {
  const modelW = Math.round(AVATAR_BASE_WIDTH * avatarScale);
  return {
    // 窗口宽 = max(面板下限, 模型宽)：常用缩放（<1.6）窗口恒宽，任务框宽度不随缩放变化
    width: Math.max(AVATAR_PANEL_WIDTH, modelW),
    // 高 = 模型高 + 头顶任务区（任务卡贴近模型头顶）
    height: Math.round(AVATAR_BASE_HEIGHT * avatarScale) + AVATAR_HEADER_HEIGHT,
  };
}

// 旧布局（窗口=模型满幅）时代保存的 position 迁移到面板布局：模型在新窗口内底部
// 水平居中，按「模型水平中心不动」校正一次左上角 x，防止升级后虚拟人整体右跳。
// 幂等保护由调用方（avatarService）用 avatar_config.panelLayoutV2 标记控制。
export function correctSavedPositionForPanel(
  pos: { x: number; y: number },
  scale: number
): { x: number; y: number } {
  const s = clampAvatarScale(scale);
  const modelW = Math.round(AVATAR_BASE_WIDTH * s);
  const panelW = Math.max(AVATAR_PANEL_WIDTH, modelW);
  return { x: Math.round(pos.x - (panelW - modelW) / 2), y: pos.y };
}

// 窗口实际尺寸偏离预期时立即纠正。Windows 下透明无边框窗口跨不同 DPI
// 显示器拖动时，系统 WM_DPICHANGED 缩放会产生累积漂移（Electron 已知问题），
// 每次系统 resize 后强制回归预期尺寸，漂移无法留存。比对预期值保证无循环。
function enforceAvatarIntendedSize(): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  const bounds = avatarWindow.getBounds();
  const { width, height } = getAvatarIntendedSize();
  if (bounds.width !== width || bounds.height !== height) {
    avatarWindow.setBounds({ x: bounds.x, y: bounds.y, width, height });
  }
}

function getAvatarHtmlPath(isDev: boolean): string {
  if (isDev) {
    const devUrl = process.env.ELECTRON_START_URL || 'http://localhost:5175';
    return `${devUrl}/avatar.html`;
  }
  return path.join(__dirname, '../dist/avatar.html');
}

function getPreloadPath(): string {
  return app.isPackaged
    ? path.join(__dirname, 'preload.js')
    : path.join(__dirname, '../dist-electron/preload.js');
}

function getDefaultPosition(): { x: number; y: number } {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  const size = getAvatarIntendedSize();
  return {
    x: Math.floor(width - size.width - AVATAR_MARGIN),
    y: Math.floor(height - size.height - AVATAR_MARGIN),
  };
}

// 恢复坐标按拖拽同款「至少留 80px 可见」钳制：基准尺寸缩小后，旧大窗口时代
// 拖至大半出屏的坐标（如 x=-520）在新小窗口下可能完全不可见且右键无从召回，
// 越界则回落默认右下角位置。
function clampSavedPosition(pos: { x: number; y: number }): { x: number; y: number } {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  const size = getAvatarIntendedSize();
  const minX = -(size.width - 80);
  const minY = -(size.height - 80);
  if (pos.x >= minX && pos.x <= width - 80 && pos.y >= minY && pos.y <= height - 80) {
    return pos;
  }
  return getDefaultPosition();
}

export interface AvatarWindowOptions {
  isDev: boolean;
  savedPosition?: { x: number; y: number } | null;
  scale?: number;
}

export function createAvatarWindow(opts: AvatarWindowOptions): BrowserWindow {
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    return avatarWindow;
  }

  avatarScale = clampAvatarScale(opts.scale ?? AVATAR_SCALE_DEFAULT);
  const pos = opts.savedPosition ? clampSavedPosition(opts.savedPosition) : getDefaultPosition();
  const intendedSize = getAvatarIntendedSize();

  avatarWindow = new BrowserWindow({
    width: intendedSize.width,
    height: intendedSize.height,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: false,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      preload: getPreloadPath(),
      backgroundThrottling: false,
      // 无条件允许 DevTools（仅允许、不自开）：关于页「开发者工具」按钮联动打开
      // avatar 窗口 DevTools，生产包也需可用（主窗口同为无条件 true；打开入口只有
      // 主进程 devtools:toggle，渲染层无快捷键/菜单触达）
      devTools: true,
      spellcheck: false,
      enableWebSQL: false,
    },
  });

  // 窗口创建后默认整体穿透（模型两侧透明带不挡下层应用点击）；
  // forward:true 保留 mousemove 转发，渲染层命中检测（模型/任务框/输入条）切回接收。
  mouseIgnored = true;
  applyAvatarMouseIgnore();

  // Load the avatar page
  const htmlPath = getAvatarHtmlPath(opts.isDev);
  if (opts.isDev) {
    avatarWindow.loadURL(htmlPath).catch((err) => {
      console.error('[AvatarWindow] Failed to load:', err);
    });
  } else {
    avatarWindow.loadFile(htmlPath).catch((err) => {
      console.error('[AvatarWindow] Failed to load file:', err);
    });
  }

  // 输入链路取证钩子（Windows）：WndProc 级看到按键按下 = OS 已把点击送进本窗口；
  // 与渲染层 capture 确认（avatar:buttonAck）对照，native 有而渲染层无 = 模式2
  //（Chromium 内部丢按键）。钩子不可用时静默降级（渲染层 foreign-hold 上报仍有效）。
  if (process.platform === 'win32') {
    try {
      const onBtnDown = (): void => {
        lastNativeBtnDownAt = Date.now();
      };
      avatarWindow.hookWindowMessage(0x0201, onBtnDown); // WM_LBUTTONDOWN
      avatarWindow.hookWindowMessage(0x0204, onBtnDown); // WM_RBUTTONDOWN
    } catch (error) {
      console.warn('[AvatarWindow] hookWindowMessage unavailable, input-heal detection degraded:', error);
    }
  }
  // 渲染层存活基线：页面每次加载完成即记一次（此后靠 heartbeat/交互 IPC 刷新）
  avatarWindow.webContents.on('did-finish-load', () => {
    lastRendererLifeAt = Date.now();
  });
  registerInputHealEvents();

  avatarWindow.once('ready-to-show', () => {
    // Window will be shown via showAvatar() when config enables it
    if (opts.isDev) {
      avatarWindow.webContents.openDevTools({ mode: 'detach' });
    }
  });

  // Clean up reference on close
  avatarWindow.on('closed', () => {
    avatarWindow = null;
    dragOrigin = null;
    stopCursorWatch();
  });

  // 输入条打开期间窗口临时可聚焦：焦点被抢（点了别处/别的应用）时自动收尾，
  // 恢复不可聚焦并通知渲染层关输入条（防「点了输入框外面输入条悬空收不到键盘」）
  avatarWindow.on('blur', () => {
    if (inputFocusOpen) {
      inputFocusOpen = false;
      try {
        avatarWindow?.setFocusable(false);
      } catch { /* window may be closing */ }
      sendToAvatar('avatar:inputClosed');
    }
  });

  // 系统级尺寸变化（如跨 DPI 显示器）后立即回归预期尺寸
  avatarWindow.on('resize', enforceAvatarIntendedSize);

  return avatarWindow;
}

export function getAvatarWindow(): BrowserWindow | null {
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    return avatarWindow;
  }
  return null;
}

// Windows 下透明分层窗口 hide→show 后原生鼠标命中测试可能失同步（点击/右键/拖拽全部
// 无响应，electron#1340 同类问题），单一手段不可靠，组合刷新：
// 1) 翻转穿透标记重刷 WS_EX_TRANSPARENT；2) 1px 尺寸抖动强制分层窗口原生表面重建
// （resize 事件里 enforceAvatarIntendedSize 会自动回归预期尺寸）；3) 重设置顶 + moveTop。
function refreshAvatarWindowInput(): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  try {
    // 翻转穿透标记重刷 WS_EX_TRANSPARENT 后，回到穿透期望态（旧代码固定 false，
    // 会把默认穿透的窗口意外切回全窗接收）
    avatarWindow.setIgnoreMouseEvents(!mouseIgnored);
    applyAvatarMouseIgnore();
    const bounds = avatarWindow.getBounds();
    avatarWindow.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height - 1 });
    avatarWindow.setBounds(bounds);
    avatarWindow.setAlwaysOnTop(true);
    avatarWindow.moveTop();
  } catch (error) {
    console.warn('[AvatarWindow] failed to refresh mouse input after show:', error);
  }
}

export function showAvatar(): void {
  // 全屏舞台存续期（含渲染层加载窗）：桌宠让位。4 个播报源唤起、托盘 onShow、
  // avatar:show handle、拉手召回等全部复活路径经此单点挡下；退出恢复由 stageIpc
  // 的 closed 兜底负责（彼时窗口已销毁，守卫放行）。
  if (isStageWindowOpen()) return;
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    if (!avatarWindow.isVisible()) {
      avatarWindow.show();
      if (process.platform === 'win32') {
        // 原生 show 为异步完成，立即刷一次、延时再补两次，覆盖两种时序；600ms 档
        // 专为全屏舞台退出路径——全屏窗销毁后系统仍会重排窗口一段时间，150ms 内
        // 的重设顶可能被其覆盖
        refreshAvatarWindowInput();
        setTimeout(refreshAvatarWindowInput, 150);
        setTimeout(refreshAvatarWindowInput, 600);
      }
      console.log(`[AvatarWindow] shown (topmost=${avatarWindow.isAlwaysOnTop()} ignore=${mouseIgnored})`);
    }
    // 可见期间常驻光标轮询：出窗收尾（原职责）+ 穿透门控与模式0/2/3 输入自愈检测
    startCursorWatch();
  }
  // 虚拟形象重新可见 → 右下角拉出拉手失去存在意义。
  // 单点钩子覆盖全部唤起路径（IPC avatar:show/setEnabled、托盘、播报 re-show、启动恢复）。
  hideAvatarPullout();
}

export function hideAvatar(): void {
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    if (avatarWindow.isVisible()) {
      avatarWindow.hide();
    }
    // 恢复穿透期望态（防下次 show 携带残留接收态）+ 通知渲染层收起悬停 UI
    finishCursorExit();
  }
  // 拖拽随窗口隐藏终结（渲染层 mouseup 收尾不会再到）：残留 dragOrigin 会让
  // tickCursorWatch 首行短路——整个输入自愈域（含模式0 z 序检测）集体静默，
  // hide→show（全屏舞台开→关即此路径）后穿透卡死将无告警无救治
  dragOrigin = null;
  // 停轮询并清检测计数（隐藏期无输入可言）
  stopCursorWatch();
  droppedEvidenceRun = 0;
  frozenEvidenceRun = 0;
}

export function isAvatarVisible(): boolean {
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    return avatarWindow.isVisible();
  }
  return false;
}

export function destroyAvatarWindow(): void {
  stopCursorWatch();
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    avatarWindow.destroy();
  }
  avatarWindow = null;
  dragOrigin = null;
}

// --- Drag support ---
export function startAvatarDrag(_screenX: number, _screenY: number): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  noteAvatarRendererLife(); // 渲染层收到 mousedown 并发起拖拽 = 输入链路健康
  const bounds = avatarWindow.getBounds();
  dragOrigin = { x: _screenX, y: _screenY, winX: bounds.x, winY: bounds.y };
  // Disable pass-through while dragging
  avatarWindow.setIgnoreMouseEvents(false);
}

export function moveAvatarDrag(dx: number, dy: number): void {
  if (!avatarWindow || avatarWindow.isDestroyed() || !dragOrigin) return;
  noteAvatarRendererLife();
  const newX = dragOrigin.winX + dx;
  const newY = dragOrigin.winY + dy;

  // Allow partial off-screen: keep at least 80px visible for dragging back.
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  const size = getAvatarIntendedSize();
  const clampedX = Math.max(-(size.width - 80), Math.min(newX, width - 80));
  const clampedY = Math.max(-(size.height - 80), Math.min(newY, height - 80));

  avatarWindow.setPosition(clampedX, clampedY, false);
}

// 设置虚拟形象缩放（0.5~4.0）。窗口存在时以底部中心为锚点立即生效：
// 角色脚底位置不动，窗口向四周生长/收缩；模型渲染区尺寸由 avatar 窗口按
// contentScale 自行计算（窗口与模型渲染已解耦），随缩放下发保持同步。
export function setAvatarScale(scale: number): number {
  avatarScale = clampAvatarScale(scale);
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    const size = getAvatarIntendedSize();
    const bounds = avatarWindow.getBounds();
    const centerX = bounds.x + bounds.width / 2;
    const bottom = bounds.y + bounds.height;
    avatarWindow.setBounds({
      x: Math.round(centerX - size.width / 2),
      y: Math.round(bottom - size.height),
      width: size.width,
      height: size.height,
    });
    sendToAvatar('avatar:contentScale', avatarScale);
  }
  return avatarScale;
}

export function endAvatarDrag(): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) {
    dragOrigin = null;
    return;
  }
  dragOrigin = null;
  // 拖拽期间强制接收鼠标；结束后回到穿透期望态（渲染层 mousemove 命中检测
  // 会按需再切回接收，无需担心悬停模型上时短暂穿透）
  applyAvatarMouseIgnore();
}

// 任务输入条临时键盘焦点：avatar 窗口默认 focusable:false 收不到键盘输入，
// 打开输入条时切可聚焦并抢焦点，提交/取消/失焦后恢复不可聚焦。
export function setAvatarInputFocus(open: boolean): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  inputFocusOpen = open;
  try {
    if (open) {
      avatarWindow.setFocusable(true);
      avatarWindow.focus();
      // Windows 个别版本 setFocusable 后首次 focus 不落键盘焦点，webContents 补一次
      avatarWindow.webContents.focus();
      avatarWindow.moveTop();
    } else {
      avatarWindow.setFocusable(false);
    }
  } catch (error) {
    console.warn('[AvatarWindow] failed to toggle input focus:', error);
  }
}

// --- 全屏舞台期播报路由（sendToAvatar 是全部 7 个播报源的单一汇聚点） ---
// 舞台就绪（isStageLive）后：语音流程驱动的独占通道只发舞台；播报只放行语音模式
// 用户交互（voiceInteraction 标记——voiceFlowService/intentService 控制应答、语音
// 通话中的 cowork 会话话术/权限引导/收尾告别/快速回答），邮件/CLI/打字
// 聊天/定时任务等其他来源静默丢弃（桌宠已藏，也不回发桌宠）。同步类消息双窗广播，
// 防关舞台后桌宠停留旧模型/旧配置。舞台未就绪（渲染层加载窗）一切照旧发桌宠。
const STAGE_EXCLUSIVE_CHANNELS = new Set([
  'avatar:stopSpeak',
  'avatar:setState',
  'avatar:playGesture',
  // 播报中迟到的 actions 补投（chat 模式流式）：播报期动作与 playGesture 同类，
  // 舞台期独占路由舞台（漏进白名单会落到已隐藏的桌宠窗——舞台上虚拟人不动）
  'avatar:applyActions',
  'avatar:playBvhDance',
  'avatar:stopBvhDance',
  // 语音流程事件（用户开口）：舞台期头像要切倾听态/打断 BVH 插播，与桌宠同语义
  'avatar:voiceActivity',
]);
const STAGE_BROADCAST_CHANNELS = new Set([
  'avatar:switchModel',
  'avatar:switchRenderer',
  'avatar:switchPet',
  'avatar:renderTuning',
  'avatar:configChanged',
  'avatar:bvhListChanged',
  // 语音状态镜像（开/停/模式）：双窗都收，舞台右键菜单据此显示语音模式开关态
  'avatar:voiceState',
]);

// Send events to avatar window
export function sendToAvatar(channel: string, data?: unknown): void {
  if (isStageWindowOpen()) {
    if (channel === 'avatar:speak') {
      if (isStageLive()) {
        if ((data as { voiceInteraction?: boolean } | undefined)?.voiceInteraction) {
          sendToStage(channel, data);
        } else {
          // 舞台期非语音交互来源：静默丢弃（用户明确要求邮件/CLI 等全部不管）
          return;
        }
        return;
      }
      // 舞台未就绪：照旧发桌宠（桌宠仍可见，路由尚未切换）
    } else if (isStageLive() && STAGE_EXCLUSIVE_CHANNELS.has(channel)) {
      sendToStage(channel, data);
      return;
    } else if (STAGE_BROADCAST_CHANNELS.has(channel)) {
      sendToStage(channel, data);
    }
  }
  if (avatarWindow && !avatarWindow.isDestroyed() && avatarWindow.webContents) {
    avatarWindow.webContents.send(channel, data);
  } else {
    console.log("[AvatarWindow] sendToAvatar: avatar window not available, channel:", channel);
  }
}

// --- 光标轮询（可见期间常驻）+ 输入链路自愈 ---
// 穿透态的 forward:true 只转发 mousemove、不派发 mouseenter/mouseleave：鼠标在穿透
// 态"进入"窗口时移出不触发 onMouseLeave（悬停 UI 残留），由主进程轮询屏幕光标在
// 接收态出窗时收尾。轮询不再随穿透态停表——穿透态恰恰是模式1（转发死亡）最需要
// 检测的态；生命周期归窗口可见性管理（showAvatar 启动 / hide+destroy 停）。
let cursorWatchTimer: NodeJS.Timeout | null = null;
const CURSOR_WATCH_INTERVAL_MS = 250;

function stopCursorWatch(): void {
  if (cursorWatchTimer) {
    clearInterval(cursorWatchTimer);
    cursorWatchTimer = null;
  }
}

function finishCursorExit(): void {
  // 恢复穿透期望态并通知渲染层收起悬停 UI。不停轮询表（穿透态仍需跑门控检测）。
  mouseIgnored = true;
  applyAvatarMouseIgnore();
  sendToAvatar('avatar:mouseExited');
}

/** 模型渲染区屏幕矩形（AvatarApp 容器：窗口内底部水平居中定值尺寸）——穿透门控检测区 */
function getAvatarModelRect(b: { x: number; y: number; width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const modelW = Math.round(AVATAR_BASE_WIDTH * avatarScale);
  const modelH = Math.round(AVATAR_BASE_HEIGHT * avatarScale);
  return {
    x: b.x + Math.round((b.width - modelW) / 2),
    y: b.y + b.height - modelH,
    width: modelW,
    height: modelH,
  };
}

/** 无感救治第一档：合成 mouseUp 清 Chromium 内部「按键按下态」卡住（无配对 down
 *  会被 Blink 忽略，零副作用）+ 重注册穿透/转发链路。 */
function nudgeAvatarInput(reason: string): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  lastNudgeAt = Date.now();
  console.warn(`[AvatarWindow][input-heal] nudge: ${reason}`);
  try {
    const b = avatarWindow.getBounds();
    const c = screen.getCursorScreenPoint();
    const x = Math.max(0, Math.min(b.width, c.x - b.x));
    const y = Math.max(0, Math.min(b.height, c.y - b.y));
    avatarWindow.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    avatarWindow.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'right', clickCount: 1 });
  } catch (error) {
    console.warn('[AvatarWindow][input-heal] sendInputEvent failed:', error);
  }
  applyAvatarMouseIgnore();
}

/** 救治第二档：页面 reload——Blink 输入状态/浏览器侧输入路由随导航整体重建（模式2
 *  主救治；位置/缩放都在主进程侧，页面侧状态由启动拉取补帧，无失）。两次 reload
 *  之间没有 buttonAck（输入恢复健康的唯一证明）→ 问题在 reload 触不到的层，升档重建。 */
function healReloadAvatar(reason: string): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  const now = Date.now();
  if (now - lastHealReloadAt < HEAL_RELOAD_COOLDOWN_MS) return;
  if (healReloadsSinceAck >= 2) {
    healReloadsSinceAck = 0;
    healRecreateAvatar(`${reason} (reload exhausted without input recovery)`);
    return;
  }
  lastHealReloadAt = now;
  healReloadsSinceAck += 1;
  console.warn(`[AvatarWindow][input-heal] reload page: ${reason}`);
  lastNativeBtnDownAt = 0;
  lastRendererBtnAckAt = 0;
  mouseIgnored = true;
  applyAvatarMouseIgnore();
  try {
    avatarWindow.webContents.reload();
  } catch (error) {
    console.warn('[AvatarWindow][input-heal] reload failed:', error);
  }
}

/** 救治第三档：窗口重建（reload 后仍失效——原生层/转发链路整体重来）。 */
function healRecreateAvatar(reason: string): void {
  const now = Date.now();
  if (now - lastHealRecreateAt < HEAL_RECREATE_COOLDOWN_MS) return;
  if (!avatarRecreateHandler) {
    console.warn('[AvatarWindow][input-heal] recreate skipped: no handler registered');
    return;
  }
  lastHealRecreateAt = now;
  console.warn(`[AvatarWindow][input-heal] recreate window: ${reason}`);
  avatarRecreateHandler();
}

/** 分档救治入口（模式2/3 与渲染层 foreign-hold 上报共用）：先无感 nudge，
 *  NUDGE_TO_RELOAD_MS 内仍检出证据再升档 reload。 */
export function graduateAvatarInputHeal(reason: string): void {
  const now = Date.now();
  if (now - lastNudgeAt > NUDGE_TO_RELOAD_MS) {
    nudgeAvatarInput(reason);
  } else {
    healReloadAvatar(`${reason} (nudge ineffective)`);
  }
}

function tickCursorWatch(): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) {
    stopCursorWatch();
    return;
  }
  if (!avatarWindow.isVisible()) {
    // 窗口隐藏时光标必在窗外：恢复期望态（防下次 show 携带残留接收态）后停表
    finishCursorExit();
    stopCursorWatch();
    return;
  }
  // 模式0（z 序）：TOPMOST 丢失 → 窗口被普通窗盖住，点击全落覆盖窗。只认硬证据
  // isAlwaysOnTop()===false，250ms 一拍即恢复（surgical：仅重设顶+moveTop，不做
  // 1px 尺寸抖动，抖动属输入管线救治手段，z 序丢失动它属于过度医疗）。置于
  // dragOrigin 短路之前：拖拽中/z 序被动过的任何时刻置顶都必须守（全屏舞台
  // 开→关即「窗口未经 hide→show、仅 z 序被系统重排」的已知触发路径）
  try {
    if (!avatarWindow.isAlwaysOnTop()) {
      zOrderLostRun += 1;
      if (zOrderLostRun === 1) {
        console.warn('[AvatarWindow][input-heal] topmost lost (buried under other windows), re-assert');
      }
      avatarWindow.setAlwaysOnTop(true);
      avatarWindow.moveTop();
    } else {
      zOrderLostRun = 0;
    }
  } catch {
    // 窗口关闭竞态：下一拍自愈分支兜底
  }
  if (dragOrigin) return; // 拖拽期间光标跟随窗口，跳过检测（dragMove 刷新存活证据）
  const now = Date.now();
  const { x, y } = screen.getCursorScreenPoint();
  const b = avatarWindow.getBounds();
  const inside = x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;

  // 模式3：渲染层存活断流（JS 冻结/渲染进程假死；睡眠唤醒由 resume 事件重置宽限）
  if (lastRendererLifeAt > 0 && now - lastRendererLifeAt > RENDERER_LIFE_STALE_MS) {
    frozenEvidenceRun += 1;
    if (frozenEvidenceRun >= EVIDENCE_RUNS) {
      frozenEvidenceRun = 0;
      graduateAvatarInputHeal(`renderer-frozen (life stale ${now - lastRendererLifeAt}ms)`);
    }
    return;
  }
  frozenEvidenceRun = 0;

  if (!mouseIgnored) {
    // 接收态：光标出窗 → 恢复穿透期望态 + 收起悬停 UI（原职责）
    if (!inside) {
      finishCursorExit();
      return;
    }
    // 模式2：WndProc 钩子看到按键送达（native）而渲染层从未确认（ack）——Chromium
    // 内部丢按键。连续 EVIDENCE_RUNS 次确认才动手（防主进程拥塞下 IPC 延迟误判）。
    if (
      lastNativeBtnDownAt > 0 &&
      lastNativeBtnDownAt - lastRendererBtnAckAt > NATIVE_ACK_LAG_MS &&
      now - lastNativeBtnDownAt < NATIVE_FRESH_MS
    ) {
      droppedEvidenceRun += 1;
      if (droppedEvidenceRun >= EVIDENCE_RUNS) {
        droppedEvidenceRun = 0;
        graduateAvatarInputHeal(`buttons-dropped (native=${lastNativeBtnDownAt} ack=${lastRendererBtnAckAt})`);
      }
    } else {
      droppedEvidenceRun = 0;
    }
    return;
  }

  // 穿透态：主进程权威粗门控（模式1 正解）。光标已进模型矩形而窗口仍在穿透——
  // 转发链路健康时渲染层 hit 检测早在上一帧就翻了（矩形几何与渲染层 .avatar-hit
  // 挂载 div 同款：底部居中 modelW×modelH，vrm/pet 同一挂载点），没翻=转发死亡
  // （electron#33281，全屏舞台开→关的 hide→show 是已取证触发）。替它翻接收：
  // 真实事件自此直达渲染层，hit 翻转舞步（出模型翻回穿透、hover UI 收展）即刻
  // 恢复自转，穿透入口不再依赖转发链路。健康路径无感（渲染层先翻，此分支不再
  // 进入）；只有进矩形这一跳由主进程兜底，回程永远留给渲染层/finishCursorExit。
  const m = getAvatarModelRect(b);
  if (inside && x >= m.x && x <= m.x + m.width && y >= m.y && y <= m.y + m.height) {
    console.warn('[AvatarWindow][input-heal] cursor on model while pass-through (forward dead?), gate to receiving');
    mouseIgnored = false;
    applyAvatarMouseIgnore();
  }
}

function startCursorWatch(): void {
  if (cursorWatchTimer) return; // 已在轮询
  cursorWatchTimer = setInterval(tickCursorWatch, CURSOR_WATCH_INTERVAL_MS);
}

// Toggle mouse pass-through from renderer（渲染层命中检测按需翻转；记录期望态，
// 供 refreshAvatarWindowInput/endAvatarDrag 恢复）
export function setAvatarMousePassthrough(ignore: boolean): void {
  // 渲染层主动 IPC = 存活证据
  noteAvatarRendererLife();
  mouseIgnored = Boolean(ignore);
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    applyAvatarMouseIgnore();
  }
}

// avatar 窗口状态镜像：主窗 voice（语音模式/通话/流式）+ voiceInputManager（录音/会议）
// 双源合并进 avatar:voiceState 单通道推送，渲染层工具条/语音条按钮样式跟随。
// 各源只 patch 自己的字段（ Partial 语义），互不覆盖。
export interface AvatarVoiceState {
  voiceModeEnabled: boolean;
  isInCall: boolean;
  isStreaming: boolean;
  isRecording: boolean;
  isMeetingActive: boolean;
  /** 语音交互模式（chat=聊天/agent=任务）：常驻播报卡标题用 */
  voiceInteractionMode: 'chat' | 'agent';
  /** 当前角色名（主窗激活 persona）：常驻播报卡标题用 */
  agentName: string;
}
let avatarVoiceState: AvatarVoiceState = {
  voiceModeEnabled: false,
  isInCall: false,
  isStreaming: false,
  isRecording: false,
  isMeetingActive: false,
  voiceInteractionMode: 'chat',
  agentName: '小赖',
};
export function updateAvatarVoiceState(patch: Partial<AvatarVoiceState>): void {
  avatarVoiceState = { ...avatarVoiceState, ...patch };
  sendToAvatar('avatar:voiceState', avatarVoiceState);
}

/** 语音状态镜像读取（命令面板/功能列表等主进程侧消费方用） */
export function getAvatarVoiceState(): AvatarVoiceState {
  return avatarVoiceState;
}

// Show context menu for avatar
export function popUpAvatarContextMenu(
  getMenuItems: () => Electron.MenuItemConstructorOptions[]
): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  const menu = Menu.buildFromTemplate(getMenuItems());
  menu.popup({ window: avatarWindow });
}

export function getAvatarBounds(): { x: number; y: number } | null {
  if (avatarWindow && !avatarWindow.isDestroyed()) {
    const bounds = avatarWindow.getBounds();
    return { x: bounds.x, y: bounds.y };
  }
  return null;
}

export function resetAvatarPosition(): void {
  if (!avatarWindow || avatarWindow.isDestroyed()) return;
  const pos = getDefaultPosition();
  avatarWindow.setPosition(pos.x, pos.y, false);
}
