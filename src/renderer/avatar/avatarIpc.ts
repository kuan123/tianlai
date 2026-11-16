// IPC bridge for the avatar window

import type { VrmActions } from './types';
import type { TtsEngineKind } from '../../main/libs/voiceRegistry';

export interface AvatarSpeakPayload {
  text: string;
  kind: string;
  voiceId: string;
  speechRate: number;
  // 合成引擎：'piper' 离线本地合成 / 'doubao' 豆包在线合成（主进程 HTTP）
  ttsEngine?: TtsEngineKind;
  actions?: VrmActions | null;  // VRM actions from LLM actions tag (blendShapes/head/gaze/gesture/duration)
  // 话术归属（cowork 会话 id / CLI 注册表键 `${source}:${sessionId}`）：命中任务卡
  // 时文本显示到自己的卡行2 并置前；缺省=无归属（全局播报）
  sessionId?: string;
  // 静默播报（「提醒声音」关）：文本照常上卡/气泡与清屏，仅跳过 TTS 合成与口型
  muted?: boolean;
  // 语音模式用户交互播报标记（voiceFlowService/intentService 打上）：全屏舞台期
  // 仅此类播报上舞台，邮件/CLI 等其他来源静默丢弃（主进程路由依据）
  voiceInteraction?: boolean;
}

export interface AvatarStatePayload {
  state: string;
}

export interface AvatarSwitchModelPayload {
  modelPath: string;
}

export interface AvatarSwitchRendererPayload {
  rendererId: string;   // 'vrm' | 'pet'
  petId?: string | null;
}

export interface AvatarSwitchPetPayload {
  petId: string;
}

/** 宠物条目（avatar:listPets，与主进程 avatarService.listPets 同构） */
export interface PetInfo {
  id: string;
  displayName: string;
  description: string;
  source: 'builtin' | 'user';
  staticPath?: string;
  sheetDataUrl?: string;
}

/** VRM 模型条目（avatar:listVrmModels，与主进程 avatarService.VrmModelInfo 同构）：
 *  builtin 走静态路径直载；user 走 user-vrm://<目录名> 标记 + readVrmModel IPC 二进制。 */
export interface VrmModelInfo {
  id: string;
  fileName: string;
  displayName: string;
  description?: string;
  gender?: 'female' | 'male' | 'child' | 'unset';
  source: 'builtin' | 'user';
  staticPath: string;
  thumbPath?: string;
  thumbDataUrl?: string;
}

/** BVH 动作条目（avatar:listBvhMotions，与主进程 bvhMotionService.BvhMotionEntry 同构）：
 *  builtin 走静态路径直载；user 走 user-bvh://<目录名> 标记 + readBvhMotion IPC 文本。 */
export interface BvhMotionInfo {
  id: string;
  file: string;
  zh: string;
  en: string;
  group: 'dance' | 'martial' | 'locomotion' | 'idle';
  source: 'builtin' | 'user';
  path: string;
}

// 设置页可热更新的 avatar 运行时配置（avatar:configChanged 推送）
export interface AvatarRuntimeConfig {
  idleRandomBvh: boolean;
  autoHideEnabled: boolean;
  autoHideTimeoutMs: number;
}

// 渲染降载调参（测试VRM弹窗，avatar:renderTuning 推送）：fps 上限/像素比/抗锯齿
export interface AvatarRenderTuning {
  fps: number;
  pixelRatio: number;
  antialias: boolean;
}

/** 头顶任务框条目（avatar:taskStatus 推送 / avatar:getTaskStatus 拉取，主进程 avatarTaskStatus 同构） */
export interface AvatarTaskEntry {
  sessionId: string;
  title: string;
  toolName: string | null;
  /** CLI 卡最新工具事件状态（hook 驱动）：running=PreToolUse / done=PostToolUse /
   *  failed=PostToolUseFailure；cowork 卡不填（沿用「执行中 xxx」推导） */
  toolStatus?: 'running' | 'done' | 'failed';
  /** 最新工具事件时间戳：多 CLI 会话并存时播报框第二行取最新一条；cowork 卡不填 */
  toolUpdatedAt?: number;
  /** 任务来源：cowork=小赖主窗会话（默认，旧载荷可省；电话+终止两键）；internal=内部任务
   *  会话（定时任务/IM机器人——task_runs 表反查认定，只终止键不电话键）；
   *  cli=外部 Claude Code/Codex 任务（无电话/停止键） */
  kind?: 'cowork' | 'cli' | 'internal';
}

export interface AvatarTaskStatusPayload {
  tasks: AvatarTaskEntry[];
}

/** 语音输入会话事件（avatar:voiceInput 推送，voiceInputManager 双路径咽喉点分流） */
export interface AvatarVoiceInputPayload {
  visible?: boolean;
  kind?: 'voice' | 'meeting';
  text?: string;
  phase?: 'recording' | 'rewriting';
}

/** 语音/任务/录音状态（avatar:voiceState 推送，主窗 voice 与主进程录音/会议合并） */
export interface AvatarVoiceStatePayload {
  voiceModeEnabled: boolean;
  isInCall: boolean;
  isStreaming: boolean;
  isRecording: boolean;
  isMeetingActive: boolean;
  /** 语音交互模式（chat=聊天/agent=任务）：常驻播报卡标题用；旧载荷缺省按 chat */
  voiceInteractionMode?: 'chat' | 'agent';
  /** 当前角色名（主窗激活 persona）：常驻播报卡标题用；缺省回落「小赖」 */
  agentName?: string;
}

let speakHandler: ((payload: AvatarSpeakPayload) => void) | null = null;
let stopSpeakHandler: (() => void) | null = null;
let stateHandler: ((payload: AvatarStatePayload) => void) | null = null;
let showHandler: (() => void) | null = null;
let hideHandler: (() => void) | null = null;
let switchModelHandler: ((payload: AvatarSwitchModelPayload) => void) | null = null;
let switchRendererHandler: ((payload: AvatarSwitchRendererPayload) => void) | null = null;
let switchPetHandler: ((payload: AvatarSwitchPetPayload) => void) | null = null;
let playBvhDanceHandler: ((payload: { bvhPath: string; stopAfterMs?: number }) => void) | null = null;
let stopBvhDanceHandler: (() => void) | null = null;
let voiceActivityHandler: (() => void) | null = null;
let playGestureHandler: ((payload: { gesture: string }) => void) | null = null;
let applyActionsHandler: ((payload: { actions: AvatarSpeakPayload['actions'] }) => void) | null = null;
let configHandler: ((payload: AvatarRuntimeConfig) => void) | null = null;
let renderTuningHandler: ((payload: AvatarRenderTuning) => void) | null = null;
let themeHandler: ((theme: string) => void) | null = null;
let voiceStateHandler: ((payload: AvatarVoiceStatePayload) => void) | null = null;
let voiceInputHandler: ((payload: AvatarVoiceInputPayload) => void) | null = null;
let bvhListChangedHandler: (() => void) | null = null;
let taskStatusHandler: ((payload: AvatarTaskStatusPayload) => void) | null = null;
let contentScaleHandler: ((scale: number) => void) | null = null;
let inputClosedHandler: (() => void) | null = null;
let mouseExitedHandler: (() => void) | null = null;

const cleanupFns: Array<() => void> = [];

export function initAvatarIpc(): void {
  const bridge = (window as any).electronAvatar;
  if (!bridge) {
    console.error('[Avatar] electronAvatar bridge not found');
    return;
  }

  cleanupFns.push(
    bridge.onSpeak((payload: AvatarSpeakPayload) => {
      speakHandler?.(payload);
    })
  );
  cleanupFns.push(
    bridge.onStopSpeak(() => {
      stopSpeakHandler?.();
    })
  );
  cleanupFns.push(
    bridge.onSetState((payload: AvatarStatePayload) => {
      stateHandler?.(payload);
    })
  );
  cleanupFns.push(
    bridge.onShow(() => {
      showHandler?.();
    })
  );
  cleanupFns.push(
    bridge.onHide(() => {
      hideHandler?.();
    })
  );
  if (bridge.onSwitchModel) {
    cleanupFns.push(
      bridge.onSwitchModel((payload: AvatarSwitchModelPayload) => {
        switchModelHandler?.(payload);
      })
    );
  }
  if (bridge.onSwitchRenderer) {
    cleanupFns.push(
      bridge.onSwitchRenderer((payload: AvatarSwitchRendererPayload) => {
        switchRendererHandler?.(payload);
      })
    );
  }
  if (bridge.onSwitchPet) {
    cleanupFns.push(
      bridge.onSwitchPet((payload: AvatarSwitchPetPayload) => {
        switchPetHandler?.(payload);
      })
    );
  }
  if (bridge.onPlayGesture) {
    cleanupFns.push(
      bridge.onPlayGesture((payload: { gesture: string }) => {
        playGestureHandler?.(payload);
      })
    );
  }
  if (bridge.onApplyActions) {
    cleanupFns.push(
      bridge.onApplyActions((payload: { actions: AvatarSpeakPayload['actions'] }) => {
        applyActionsHandler?.(payload);
      })
    );
  }
  if (bridge.onPlayBvhDance) {
    cleanupFns.push(
      bridge.onPlayBvhDance((payload: { bvhPath: string; stopAfterMs?: number }) => {
        playBvhDanceHandler?.(payload);
      })
    );
  }
  if (bridge.onStopBvhDance) {
    cleanupFns.push(
      bridge.onStopBvhDance(() => {
        stopBvhDanceHandler?.();
      })
    );
  }
  if (bridge.onVoiceActivity) {
    cleanupFns.push(
      bridge.onVoiceActivity(() => {
        voiceActivityHandler?.();
      })
    );
  }
  if (bridge.onConfigChanged) {
    cleanupFns.push(
      bridge.onConfigChanged((payload: AvatarRuntimeConfig) => {
        configHandler?.(payload);
      })
    );
  }
  if (bridge.onRenderTuning) {
    cleanupFns.push(
      bridge.onRenderTuning((payload: AvatarRenderTuning) => {
        renderTuningHandler?.(payload);
      })
    );
  }
  if (bridge.onTheme) {
    cleanupFns.push(
      bridge.onTheme((theme: string) => {
        themeHandler?.(theme);
      })
    );
  }
  if (bridge.onVoiceState) {
    cleanupFns.push(
      bridge.onVoiceState((payload: { voiceModeEnabled: boolean; isInCall: boolean; isStreaming: boolean; isRecording: boolean; isMeetingActive: boolean }) => {
        voiceStateHandler?.(payload);
      })
    );
  }
  if (bridge.onVoiceInput) {
    cleanupFns.push(
      bridge.onVoiceInput((payload: AvatarVoiceInputPayload) => {
        voiceInputHandler?.(payload);
      })
    );
  }
  if (bridge.onBvhListChanged) {
    cleanupFns.push(
      bridge.onBvhListChanged(() => {
        bvhListChangedHandler?.();
      })
    );
  }
  if (bridge.onTaskStatus) {
    cleanupFns.push(
      bridge.onTaskStatus((payload: AvatarTaskStatusPayload) => {
        taskStatusHandler?.(payload);
      })
    );
  }
  if (bridge.onContentScale) {
    cleanupFns.push(
      bridge.onContentScale((scale: number) => {
        contentScaleHandler?.(scale);
      })
    );
  }
  if (bridge.onInputClosed) {
    cleanupFns.push(
      bridge.onInputClosed(() => {
        inputClosedHandler?.();
      })
    );
  }
  if (bridge.onMouseExited) {
    cleanupFns.push(
      bridge.onMouseExited(() => {
        mouseExitedHandler?.();
      })
    );
  }
}

export function onSpeak(fn: (payload: AvatarSpeakPayload) => void): void {
  speakHandler = fn;
}

export function onStopSpeak(fn: () => void): void {
  stopSpeakHandler = fn;
}

export function onSetState(fn: (payload: AvatarStatePayload) => void): void {
  stateHandler = fn;
}

export function onShow(fn: () => void): void {
  showHandler = fn;
}

export function onHide(fn: () => void): void {
  hideHandler = fn;
}

export function onSwitchModel(fn: (payload: AvatarSwitchModelPayload) => void): void {
  switchModelHandler = fn;
}

export function onSwitchRenderer(fn: (payload: AvatarSwitchRendererPayload) => void): void {
  switchRendererHandler = fn;
}

export function onSwitchPet(fn: (payload: AvatarSwitchPetPayload) => void): void {
  switchPetHandler = fn;
}

// Send events to main process
export function notifySpeakingChanged(speaking: boolean): void {
  (window as any).electronAvatar?.notifySpeakingChanged(speaking);
}

export function notifyPositionChanged(x: number, y: number): void {
  (window as any).electronAvatar?.notifyPositionChanged(x, y);
}

export function requestHide(): void {
  (window as any).electronAvatar?.requestHide();
}

export function requestContextMenu(x: number, y: number): void {
  (window as any).electronAvatar?.requestContextMenu(x, y);
}

export function startDrag(): void {
  (window as any).electronAvatar?.startDrag();
}

export function dragMove(dx: number, dy: number): void {
  (window as any).electronAvatar?.dragMove(dx, dy);
}

export function endDrag(): void {
  (window as any).electronAvatar?.endDrag();
}

export function getAvatarConfig(): Promise<any> {
  return (window as any).electronAvatar?.getConfig();
}

export function listVrmModels(): Promise<VrmModelInfo[]> {
  return (window as any).electronAvatar?.listVrmModels?.() ?? Promise.resolve([]);
}

// 读取用户 VRM 模型二进制（user-vrm:// 标记；渲染层 GLTFLoader.parse 消费）
export function readVrmModel(pathMarker: string): Promise<Uint8Array | false> {
  return (window as any).electronAvatar?.readVrmModel?.(pathMarker) ?? Promise.resolve(false);
}

// BVH 动作注册表（avatar:listBvhMotions / readBvhMotion / getBvhPromptList；读主进程缓存）
export function listBvhMotions(): Promise<BvhMotionInfo[]> {
  return (window as any).electronAvatar?.listBvhMotions?.() ?? Promise.resolve([]);
}

// 读取用户 BVH 动作文本（user-bvh:// 标记；渲染层 BVHLoader.parse 消费）
export function readBvhMotion(pathMarker: string): Promise<string | false> {
  return (window as any).electronAvatar?.readBvhMotion?.(pathMarker) ?? Promise.resolve(false);
}

// LLM 提示词动作列表（预计算字符串缓存；watch 事件重建后自动更新）
export function getBvhPromptList(): Promise<string> {
  return (window as any).electronAvatar?.getBvhPromptList?.() ?? Promise.resolve('');
}

export function listPets(): Promise<PetInfo[]> {
  return (window as any).electronAvatar?.listPets?.() ?? Promise.resolve([]);
}

export function setVrmModel(modelPath: string): Promise<any> {
  return (window as any).electronAvatar?.setModel?.(modelPath) ?? Promise.resolve();
}

export function onPlayGesture(fn: (payload: { gesture: string }) => void): void {
  playGestureHandler = fn;
}

/** 播报中迟到的 actions 补投（chat 模式流式：reply 闭合先起播，actions 后到） */
export function onApplyActions(fn: (payload: { actions: AvatarSpeakPayload['actions'] }) => void): void {
  applyActionsHandler = fn;
}

export function onPlayBvhDance(fn: (payload: { bvhPath: string; stopAfterMs?: number }) => void): void {
  playBvhDanceHandler = fn;
}

export function onStopBvhDance(fn: () => void): void {
  stopBvhDanceHandler = fn;
}

export function onVoiceActivity(fn: () => void): void {
  voiceActivityHandler = fn;
}

export function onAvatarConfigChanged(fn: (payload: AvatarRuntimeConfig) => void): void {
  configHandler = fn;
}

// 渲染降载调参（测试VRM弹窗 → 主进程 → avatar 窗口）：manager/renderer 即时生效
export function onRenderTuning(fn: (payload: AvatarRenderTuning) => void): void {
  renderTuningHandler = fn;
}

// 主题随主窗（app:theme 全窗广播）：卡片/语音条/输入条配色实时切换
export function onTheme(fn: (theme: string) => void): void {
  themeHandler = fn;
}

// 语音/任务状态回传（主窗口 → 主进程 → avatar 窗口）：工具条按钮样式跟随
export function onVoiceState(fn: (payload: AvatarVoiceStatePayload) => void): void {
  voiceStateHandler = fn;
}

// 语音输入会话事件（voiceInputManager → avatar 窗口）：语音条可见性/partial 文本/改写阶段
export function onVoiceInput(fn: (payload: AvatarVoiceInputPayload) => void): void {
  voiceInputHandler = fn;
}

// 用户 BVH 动作目录增删热刷新（userData/bvh watcher → 重拉列表/清空随机队列）
export function onBvhListChanged(fn: () => void): void {
  bvhListChangedHandler = fn;
}

// 头顶快捷动作：语音模式开停/终止任务（转发主窗口执行）、提交任务（submitTask 带
// text，主窗 handleStartSession 代为发起）、唤起主窗（focusMain 主进程直处理）、
// 底部效率面板三键 openNote/openClipboard/openHub（主进程直调对应面板窗口）
export function quickAction(
  action: 'startCall' | 'endCall' | 'stopTask' | 'focusMain' | 'submitTask' | 'toggleVoiceInput' | 'toggleMeeting' | 'openNote' | 'openClipboard' | 'openHub',
  payload?: { text?: string; sessionId?: string }
): void {
  (window as any).electronAvatar?.quickAction?.(action, payload);
}

// --- 头顶任务框数据（主进程聚合推送 + 拉取补帧） ---
export function getTaskStatus(): Promise<AvatarTaskStatusPayload | null> {
  return (window as any).electronAvatar?.getTaskStatus?.() ?? Promise.resolve(null);
}

export function onTaskStatus(fn: (payload: AvatarTaskStatusPayload) => void): void {
  taskStatusHandler = fn;
}

// 模型渲染区缩放（窗口与模型渲染解耦，主进程 setScale 下发）
export function onContentScale(fn: (scale: number) => void): void {
  contentScaleHandler = fn;
}

// 输入条打开期间窗口失焦（主进程 blur 兜底）：关闭输入条
export function onInputClosed(fn: () => void): void {
  inputClosedHandler = fn;
}

// 光标离窗兜底（主进程接收态轮询 avatar:mouseExited）：收起随悬停 UI 并恢复穿透期望态
export function onMouseExited(fn: () => void): void {
  mouseExitedHandler = fn;
}

// 穿透命中检测：进入可交互区域切回接收（true=恢复穿透）
export function setMousePassthrough(ignore: boolean): void {
  (window as any).electronAvatar?.setMousePassthrough?.(ignore);
}

// 输入链路自愈数据面：按键事件送达确认（capture 阶段监听，早于任何 stopPropagation；
// 主进程与 WndProc 钩子对照检测「Chromium 内部丢按键」）；卡死上报（OS 按键位已按下
// 但本页从未收到对应 mousedown）；存活心跳（断流=JS 冻结，主进程 reload 自愈）
export function buttonAck(): void {
  (window as any).electronAvatar?.buttonAck?.();
}

export function notifyInputStuck(): void {
  (window as any).electronAvatar?.notifyInputStuck?.();
}

export function heartbeat(): void {
  (window as any).electronAvatar?.heartbeat?.();
}

// 任务输入条临时键盘焦点（窗口默认 focusable:false 收不到键盘）
export function requestInputFocus(open: boolean): void {
  (window as any).electronAvatar?.requestInputFocus?.(open);
}

export function cleanupAvatarIpc(): void {
  cleanupFns.forEach(fn => fn());
  cleanupFns.length = 0;
}
