// 全屏舞台（虚拟主持人）编排 IPC：开/关/切窗、就绪握手（藏桌宠/路由切换）、
// 关闭恢复桌宠、背景配置持久化（stage_config KV）、舞台右键菜单、
// 语音通话记录（「通话内容」面板数据源）。
// 编排层家规：可依赖 avatarWindow + stageWindow（avatarWindow→stageWindow 单向，
// 本模块是唯一双向汇聚点）；avatarWindow 不 import 本模块。
import { ipcMain, Menu } from 'electron';
import { getStore, getMainWindow } from '../appContext';
import { showAvatar, hideAvatar, isAvatarVisible, sendToAvatar, getAvatarVoiceState } from '../avatarWindow';
import { isAvatarEnabled } from '../avatarService';
import { showAvatarPullout, hideAvatarPullout, isAvatarPulloutVisible } from '../avatarPulloutManager';
import {
  createStageWindow,
  closeStageWindow,
  getStageWindow,
  isStageWindowOpen,
  isStageLive,
  setStageReady,
  sendToStage,
  setStageClosedHandler,
} from '../stageWindow';

const isDev = process.env.NODE_ENV === 'development';

/** stage_config.background 形状（与渲染层 stage/stageBackgrounds.ts 保持一致） */
export interface StageBackgroundConfig {
  type: 'none' | 'preset' | 'custom';
  presetId?: string;
  customPath?: string;
}

/** 舞台模型布局：x=中心X / y=脚底Y / h=模型高度，均为舞台窗宽高比例（0~1）。
 *  与渲染层 StageLayout 同构；按背景分别记忆（换背景自动切构图）。 */
export interface StageLayout {
  x: number;
  y: number;
  h: number;
}

// 预设 id 白名单（与渲染层 STAGE_BG_PRESETS 同步维护；主进程无法复用该模块——
// 其 presetBgUrl 依赖 import.meta.env，进主进程构建会炸）
const STAGE_BG_PRESET_IDS = new Set(['bright-studio', 'dark-tech', 'bright-office']);
const STAGE_BG_CUSTOM_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp']);

// 默认布局：水平居中、脚底贴底、近全高（与初版舞台观感一致）
const STAGE_LAYOUT_DEFAULT: StageLayout = { x: 0.5, y: 0.98, h: 0.92 };

function normalizeBackground(bg: any): StageBackgroundConfig {
  if (!bg || typeof bg !== 'object') return { type: 'none' };
  if (bg.type === 'preset' && typeof bg.presetId === 'string' && STAGE_BG_PRESET_IDS.has(bg.presetId)) {
    return { type: 'preset', presetId: bg.presetId };
  }
  if (bg.type === 'custom' && typeof bg.customPath === 'string' && bg.customPath.trim()) {
    const ext = bg.customPath.slice(bg.customPath.lastIndexOf('.')).toLowerCase();
    if (STAGE_BG_CUSTOM_EXTS.has(ext)) {
      return { type: 'custom', customPath: bg.customPath };
    }
  }
  return { type: 'none' };
}

function normalizeLayout(layout: any): StageLayout {
  const num = (v: any): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const x = num(layout?.x);
  const y = num(layout?.y);
  const h = num(layout?.h);
  return {
    x: x === null ? STAGE_LAYOUT_DEFAULT.x : Math.min(1, Math.max(0, x)),
    y: y === null ? STAGE_LAYOUT_DEFAULT.y : Math.min(1, Math.max(0, y)),
    h: h === null ? STAGE_LAYOUT_DEFAULT.h : Math.min(1, Math.max(0.1, h)),
  };
}

/** 布局记忆键：背景身份（预设 id / 自选路径 / 无背景）——每个背景一份构图 */
function stageBgKey(background: StageBackgroundConfig): string {
  if (background.type === 'preset') return `preset:${background.presetId}`;
  if (background.type === 'custom') return `custom:${background.customPath}`;
  return 'none';
}

function getLayoutFor(background: StageBackgroundConfig): StageLayout {
  const layouts = getStore().get<any>('stage_config')?.layouts || {};
  return normalizeLayout(layouts[stageBgKey(background)]);
}

export function getStageConfig(): { background: StageBackgroundConfig; layout: StageLayout; conversationPanel: boolean } {
  const stored = getStore().get<any>('stage_config') || {};
  const background = normalizeBackground(stored.background);
  return { background, layout: getLayoutFor(background), conversationPanel: getConversationPanelEnabled() };
}

// --- 语音通话记录（舞台「通话内容」面板数据源，仅内存态不落库） ---
// 主进程整档留底：主窗 CoworkView 上报用户语句（stage:userUtterance，partial
// 流式 / final 落定），语音交互播报（avatarIpc speakWithOptions 漏斗）记 AI 应答；
// 语音模式开启沿（avatarIpc 检测 false→true）清空重开新篇，通话结束后留档到
// 下次开启。每次变更整表推送舞台（stage:conversation），舞台晚开经 stage:ready
// 也能拿到全程。
export interface StageConversationEntry {
  role: 'user' | 'ai';
  text: string;
  /** 用户语句是否已落定（final）；false=流式 partial，原地更新同一条 */
  final: boolean;
  at: number;
}
const STAGE_CONVERSATION_MAX = 200;
let stageConversation: StageConversationEntry[] = [];

function pushStageConversation(): void {
  if (isStageWindowOpen()) sendToStage('stage:conversation', stageConversation);
}

/** 用户语句：末条未落定用户条目原地更新（partial 流式→final 整句替换封口），否则新起一条 */
export function appendStageUserUtterance(kind: 'partial' | 'final', text: string): void {
  const t = String(text || '').trim();
  if (!t) return;
  const last = stageConversation[stageConversation.length - 1];
  if (last && last.role === 'user' && !last.final) {
    last.text = t;
    last.final = kind === 'final';
    last.at = Date.now();
  } else {
    stageConversation.push({ role: 'user', text: t, final: kind === 'final', at: Date.now() });
  }
  if (stageConversation.length > STAGE_CONVERSATION_MAX) {
    stageConversation = stageConversation.slice(-STAGE_CONVERSATION_MAX);
  }
  pushStageConversation();
}

/** AI 应答：流式（kind=partial）末条未落定原地更新、（kind=final）收口。chat 模式
 *  渲染层边生成边报 partial，reply 闭合先发 final；avatarIpc 播报漏斗随后的 final
 *  同文去重不重复起泡。非流式来源（任务话术等漏斗直发）末条已落定/异文 → 新起一段 */
export function appendStageAiReply(kind: 'partial' | 'final', text: string): void {
  const t = String(text || '').trim();
  if (!t) return;
  const last = stageConversation[stageConversation.length - 1];
  if (last && last.role === 'ai' && !last.final) {
    last.text = t;
    last.final = kind === 'final';
    last.at = Date.now();
  } else if (!(kind === 'final' && last && last.role === 'ai' && last.final && last.text === t)) {
    stageConversation.push({ role: 'ai', text: t, final: kind === 'final', at: Date.now() });
  }
  if (stageConversation.length > STAGE_CONVERSATION_MAX) {
    stageConversation = stageConversation.slice(-STAGE_CONVERSATION_MAX);
  }
  pushStageConversation();
}

/** 语音模式开启沿清空（avatarIpc voiceStateChanged 检测 false→true 时调用） */
export function resetStageConversation(): void {
  stageConversation = [];
  pushStageConversation();
}

// --- 通话内容面板开关（stage_config.conversationPanel，默认开；舞台右键菜单切换） ---
function getConversationPanelEnabled(): boolean {
  return getStore().get<any>('stage_config')?.conversationPanel !== false;
}

function setConversationPanelEnabled(enabled: boolean): void {
  const stored = getStore().get<any>('stage_config') || {};
  stored.conversationPanel = enabled;
  getStore().set('stage_config', stored);
  if (isStageWindowOpen()) {
    sendToStage('stage:conversationPanelChanged', { enabled });
  }
}

// --- 就绪握手与桌宠恢复（核心机制：窗口创建→渲染层加载约 1s 空窗期路由不生效，
// 渲染层首个模型加载完成发 stage:ready 后才藏桌宠/切路由，杜绝双声与丢播报） ---
let deskPetWasVisible = false;
// 开舞台前拉手是否可见（桌宠被手动藏过）：全屏期一并收起防浮在舞台上方，
// 退出且桌宠不恢复时原样还回（保持用户的召回入口）
let pulloutWasVisible = false;

/** 舞台存活沿广播主窗：主窗 ttsService 据此把语音播报路由进 avatar 漏斗（形象
 *  关闭时舞台即展示面，本地直放会导致舞台无字幕、通话面板无 AI 应答） */
function broadcastStageState(): void {
  const mainWindow = getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('stage:stateChanged', { open: isStageWindowOpen(), live: isStageLive() });
  }
}

const handleStageReady = (): void => {
  if (!isStageWindowOpen() || isStageLive()) return;
  // ① 掐掉桌宠在途音频（防过渡期双声）
  sendToAvatar('avatar:stopSpeak');
  // ② 记录桌宠可见性（退出时按此恢复：开舞台前藏着就保持藏）
  deskPetWasVisible = isAvatarVisible();
  // ③ 直调 hideAvatar：不走 requestHide（那会亮右下角拉手）、不 setEnabled(false)
  //（那会销毁拉手破坏功能开关语义）；拉手若在显示则记下并收起
  hideAvatar();
  pulloutWasVisible = isAvatarPulloutVisible();
  if (pulloutWasVisible) hideAvatarPullout();
  // ④ 最后置 ready：此后 sendToAvatar 路由切到舞台
  setStageReady(true);
  broadcastStageState();
  console.log(`[Stage] ready: 藏桌宠（此前可见=${deskPetWasVisible}）`);
};

const handleStageClosed = (): void => {
  setStageReady(false);
  broadcastStageState();
  console.log(`[Stage] closed: 恢复判定 桌宠此前可见=${deskPetWasVisible} 形象开关=${isAvatarEnabled()}`);
  // 桌宠恢复：开舞台前可见才恢复（保持隐藏则维持现状）。窗口已销毁，
  // isStageWindowOpen()=false，showAvatar 的舞台守卫放行（其内部还会收掉拉手）。
  if (deskPetWasVisible && isAvatarEnabled()) {
    showAvatar();
    sendToAvatar('avatar:show');
  } else if (pulloutWasVisible) {
    showAvatarPullout();
  }
  deskPetWasVisible = false;
  pulloutWasVisible = false;
};

export function openStage(): void {
  const existing = getStageWindow();
  if (existing) {
    existing.show();
    existing.focus();
    return;
  }
  deskPetWasVisible = false;
  createStageWindow({ isDev });
}

export function closeStage(): void {
  closeStageWindow();
}

function popUpStageContextMenu(): void {
  const win = getStageWindow();
  if (!win) return;
  const lang = getStore().get<{ language?: string }>('app_config')?.language;
  const isEn = lang === 'en';
  const inVoiceCall = getAvatarVoiceState().voiceModeEnabled;
  const menu = Menu.buildFromTemplate([
    {
      label: isEn ? 'Open Settings' : '打开设置',
      click: () => {
        const mainWindow = getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      },
    },
    {
      // 语音模式开/停（虚拟主持人主用法）：桌宠期可点头顶按钮开启，舞台期此前无
      // 入口（ASR/TTS 全无声）。转发主窗口 CoworkView 同款 quickAction 管线，
      // 状态镜像回显 label；开启后说话走 ASR→回复→舞台播报全链路（录音管线在
      // 隐藏的主窗照常跑，无需恢复主窗可见）。
      label: inVoiceCall ? (isEn ? 'Stop Voice Mode' : '停止语音模式') : (isEn ? 'Start Voice Mode' : '开启语音模式'),
      click: () => {
        const mainWindow = getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) return;
        mainWindow.webContents.send('avatar:quickAction', { action: inVoiceCall ? 'endCall' : 'startCall' });
      },
    },
    {
      // 通话内容面板开关：右侧半透明聊天栏（语音模式对话流水，用户语句流式上屏、
      // 小赖应答逐段成泡；记录自主进程留档，见上方通话记录模块）
      label: isEn ? 'Conversation Panel' : '显示通话内容',
      type: 'checkbox',
      checked: getConversationPanelEnabled(),
      click: (menuItem) => {
        setConversationPanelEnabled(Boolean(menuItem.checked));
      },
    },
    { type: 'separator' },
    {
      label: isEn ? 'Exit Stage' : '退出舞台',
      click: () => {
        closeStage();
      },
    },
  ]);
  menu.popup({ window: win });
}

export const registerStageIpc = (): void => {
  // 关闭恢复钩子（Esc/右键菜单/Alt+F4/加载失败四路统一走 'closed' 事件）
  setStageClosedHandler(handleStageClosed);

  // 渲染层首个模型加载完成 → 握手序列（见 handleStageReady）
  ipcMain.on('stage:ready', () => {
    handleStageReady();
    // 就绪即下发当前通话记录（通话中途/结束后才开舞台也能看到全程对话）
    sendToStage('stage:conversation', stageConversation);
  });

  // 舞台窗主动退出请求（Esc/右上角按钮）
  ipcMain.on('stage:requestClose', () => {
    closeStage();
  });

  // 舞台窗右键菜单请求（渲染层 onContextMenu 转发）
  ipcMain.on('stage:contextMenu', () => {
    popUpStageContextMenu();
  });

  // 主窗语音通话 ASR 上报（用户语句流式/落定）→ 记入通话记录并推舞台
  ipcMain.on('stage:userUtterance', (_event, payload: { kind?: string; text?: string }) => {
    const kind = payload?.kind === 'final' ? 'final' : 'partial';
    const text = typeof payload?.text === 'string' ? payload.text : '';
    appendStageUserUtterance(kind, text);
  });

  // 主窗 chat 模式 LLM 流式回复上报（AI 应答流式/落定，与用户语句同构）→ 记档推舞台
  ipcMain.on('stage:aiReply', (_event, payload: { kind?: string; text?: string }) => {
    const kind = payload?.kind === 'final' ? 'final' : 'partial';
    const text = typeof payload?.text === 'string' ? payload.text : '';
    appendStageAiReply(kind, text);
  });

  ipcMain.handle('stage:open', () => {
    openStage();
    return { success: true };
  });

  ipcMain.handle('stage:close', () => {
    closeStage();
    return { success: true };
  });

  ipcMain.handle('stage:toggle', () => {
    if (isStageWindowOpen()) closeStage();
    else openStage();
    return { success: true };
  });

  // 设置页回显：live=播报路由在舞台；background=当前生效配置
  ipcMain.handle('stage:getState', () => {
    return { live: isStageLive(), open: isStageWindowOpen(), ...getStageConfig() };
  });

  // 舞台窗启动拉取背景+布局
  ipcMain.handle('stage:getConfig', () => {
    return getStageConfig();
  });

  // 背景设置（设置页/舞台窗）：校验 → 持久化 → 舞台窗热切换（连同该背景记忆的布局）
  ipcMain.handle('stage:setBackground', (_event, background: any) => {
    const normalized = normalizeBackground(background);
    const stored = getStore().get<any>('stage_config') || {};
    stored.background = normalized;
    getStore().set('stage_config', stored);
    const layout = getLayoutFor(normalized);
    if (isStageWindowOpen()) {
      sendToStage('stage:backgroundChanged', { background: normalized, layout });
    }
    return { success: true, background: normalized, layout };
  });

  // 模型布局设置（舞台窗拖拽/滚轮、设置页滑杆）：记入当前背景名下 → 舞台窗热生效
  ipcMain.handle('stage:setLayout', (_event, layout: any) => {
    const normalized = normalizeLayout(layout);
    const stored = getStore().get<any>('stage_config') || {};
    const layouts = { ...(stored.layouts || {}) };
    layouts[stageBgKey(normalizeBackground(stored.background))] = normalized;
    stored.layouts = layouts;
    getStore().set('stage_config', stored);
    if (isStageWindowOpen()) {
      sendToStage('stage:layoutChanged', normalized);
    }
    return { success: true, layout: normalized };
  });
};
