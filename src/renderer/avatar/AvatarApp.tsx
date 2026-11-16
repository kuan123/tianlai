import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { AvatarStateMachine } from './AvatarStateMachine';
import { AvatarRendererManager } from './AvatarRendererManager';
import type { AvatarStateName, SpeechGestureLevel } from './types';
import {
  initAvatarIpc,
  onSpeak,
  onStopSpeak,
  onSetState,
  onShow,
  onHide,
  onSwitchModel,
  onSwitchRenderer,
  onSwitchPet,
  onPlayGesture,
  onApplyActions,
  onPlayBvhDance,
  onStopBvhDance,
  onVoiceActivity,
  onAvatarConfigChanged,
  onRenderTuning,
  onTheme,
  notifySpeakingChanged,
  requestContextMenu,
  requestHide,
  startDrag,
  dragMove,
  endDrag,
  getAvatarConfig,
  listVrmModels,
  listPets,
  listBvhMotions,
  onBvhListChanged,
  setVrmModel,
  onVoiceState,
  onVoiceInput,
  onTaskStatus,
  onContentScale,
  onInputClosed,
  onMouseExited,
  getTaskStatus,
  setMousePassthrough,
  requestInputFocus,
  buttonAck,
  notifyInputStuck,
  heartbeat,
  quickAction,
  type AvatarSpeakPayload,
  type AvatarRenderTuning,
  type BvhMotionInfo,
  type AvatarTaskEntry,
  type AvatarVoiceStatePayload,
  type AvatarVoiceInputPayload,
  cleanupAvatarIpc,
} from './avatarIpc';
import { piperTtsService } from '../services/piperTtsService';
import { doubaoTtsService } from '../services/doubaoTtsService';
import { playPcmChunks, type PcmChunkHandle } from '../services/ttsStreamPlayer';
import { matchVrmModel } from '../../main/libs/vrmModelMatch';
import { resolveVrmLoad, resolveBvhSource } from './modelSource';

// --- 头顶任务面板：固定宽度 216（不随模型缩放；窗口宽下限 240 承载） ---
// 与主进程 avatarWindow 常量同源镜像（渲染层无法 import 主进程模块，其依赖 electron）
const AVATAR_MODEL_BASE_W = 150;
const AVATAR_MODEL_BASE_H = 200;
const TASK_PANEL_WIDTH = 216;

// 任务卡叠层（codex 风格）：多卡常显重叠——正前卡全显，所有后卡统一右下错位
//（+6px/+8px）露边、半透明（只示意「还有多张」，不逐层级联）；点击按顺序轮换
// 置前。层级序 taskOrder 由「最新进展置前」驱动（avatar:taskStatus 签名变化 /
// 有归属播报到达的卡自动置前）。
const STACK_OFFSET_X = 6;
const STACK_OFFSET_Y = 8;
// 任务卡基准高度（行1 标题按钮 28px + 行2 步骤 17px + 上下内边距）：叠层容器
// 高度 = 卡高 + 后卡错位（n>1 时），随任务数伸缩
const TASK_CARD_HEIGHT = 51;

// 语音模式常驻播报卡键（不与 sessionId/CLI 键冲突）：同栈混排，
// 任务状态差分/剔除时同样放过
const BROADCAST_CARD_KEY = '__broadcast__';
const isProtectedStackKey = (id: string) => id === BROADCAST_CARD_KEY;

// 宠物随机动作池（右键「随机动作」的宠物语义）：图集全部表演动作随机挑一个 pin 播
//（idle 是常态呼吸不算表演；VRM 侧对应「非 idle 组 BVH 动作库随机挑一个」）。
const PET_RANDOM_ANIMS = ['waving', 'jumping', 'running-left', 'running-right', 'running', 'waiting', 'review', 'failed'];

// 站立轻动作白名单（播报中插播 + 静默期空闲插播共用）。当前清空——LaFAN
// staystill 动作实测效果不明显，2026-10 连同 ss_* 动作文件一并从内置库移除；
// 动作库后续补齐更好的再填回 id 即恢复（机制保留：白名单空则插播路径整体
// 休眠；LaFAN 骨架适配仍在渲染层保留，拷入用户目录即可播）。
const STANDING_IDLE_MOTION_IDS: string[] = [];

// --- avatar 窗 UI 主题（随主窗 app:theme 广播实时切换，getConfig 初始下发）：
// dark=深色半透明胶囊浅字（原样式），light=白底深字；绿/红快捷键色块两主题通用 ---
const buildAvatarUiStyles = (theme: 'light' | 'dark') => {
  const dark = theme === 'dark';
  return {
    // 播报气泡（无任务时退化形态）
    bubble: {
      maxWidth: TASK_PANEL_WIDTH,
      boxSizing: 'border-box',
      maxHeight: '40px',
      overflowY: 'auto',
      scrollbarWidth: 'none',
      msOverflowStyle: 'none',
      padding: '6px 12px',
      background: dark ? 'rgba(45, 45, 55, 0.88)' : 'rgba(255, 255, 255, 0.94)',
      color: dark ? '#F0F0F5' : '#2A2C33',
      fontSize: '12px',
      lineHeight: '16px',
      borderRadius: '10px',
      textAlign: 'center',
      pointerEvents: 'none',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
    } as React.CSSProperties,
    // 任务卡片（任务/播报卡共用底板）：行1 标题+按钮组，行2 步骤/播报
    card: {
      width: TASK_PANEL_WIDTH,
      boxSizing: 'border-box',
      padding: '6px 8px',
      background: dark ? 'rgba(45, 45, 55, 0.92)' : 'rgba(255, 255, 255, 0.95)',
      color: dark ? '#F0F0F5' : '#2A2C33',
      borderRadius: '12px',
      boxShadow: '0 2px 8px rgba(0, 0, 0, 0.25)',
      pointerEvents: 'auto',
    } as React.CSSProperties,
    // 无任务待机条：紧凑两键（电话/纸飞机），悬停模型时出现
    standby: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '6px',
      padding: '4px 8px',
      background: dark ? 'rgba(45, 45, 55, 0.88)' : 'rgba(255, 255, 255, 0.94)',
      borderRadius: '999px',
      pointerEvents: 'auto',
    } as React.CSSProperties,
    // 任务输入条（纸飞机点开）
    inputBar: {
      width: TASK_PANEL_WIDTH,
      boxSizing: 'border-box',
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      padding: '4px 5px 4px 10px',
      background: dark ? 'rgba(45, 45, 55, 0.95)' : 'rgba(255, 255, 255, 0.97)',
      borderRadius: '10px',
      boxShadow: '0 2px 8px rgba(0, 0, 0, 0.25)',
      pointerEvents: 'auto',
    } as React.CSSProperties,
    input: {
      flex: 1,
      minWidth: 0,
      background: 'transparent',
      border: 'none',
      outline: 'none',
      color: dark ? '#F0F0F5' : '#2A2C33',
      fontSize: '12px',
      lineHeight: '18px',
    } as React.CSSProperties,
    // 快捷键底样式（绿/红态经 quickBtnGreen/Red 覆写）
    quickBtn: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: '22px',
      height: '22px',
      padding: 0,
      borderRadius: '999px',
      border: 'none',
      cursor: 'pointer',
      color: dark ? '#F0F0F5' : '#2A2C33',
      background: dark ? 'rgba(70, 70, 82, 0.9)' : 'rgba(226, 228, 234, 0.95)',
      transition: 'filter .15s',
      flex: 'none',
    } as React.CSSProperties,
    // 卡片行2 / 语音条次级文字
    subText: dark ? 'rgba(240, 240, 245, 0.78)' : 'rgba(42, 44, 51, 0.75)',
    // 常驻播报卡正文 / 占位
    broadcastText: dark ? '#F0F0F5' : '#2A2C33',
    broadcastPlaceholder: dark ? 'rgba(240, 240, 245, 0.55)' : 'rgba(42, 44, 51, 0.5)',
    // 底部语音条
    voiceBarBackground: dark ? 'rgba(45, 45, 55, 0.92)' : 'rgba(255, 255, 255, 0.95)',
    voiceBarText: dark ? 'rgba(240, 240, 245, 0.85)' : 'rgba(42, 44, 51, 0.8)',
  };
};
// 绿/红快捷键态：图标恒浅色（浅色主题下白图标在绿/红底上仍可读）
const quickBtnGreen: React.CSSProperties = { background: 'rgba(42, 171, 71, 0.92)', color: '#F0F0F5' };
const quickBtnRed: React.CSSProperties = { background: 'rgba(214, 69, 65, 0.92)', color: '#F0F0F5' };
// 电话图标（slash=true 为挂断斜杠样式）；任务键双态（同主页输入框语义）：
// 无进行中任务=纸飞机（点击唤起主窗发起新任务），流式中=红色停止方块（终止任务）
const PhoneIcon = ({ slash }: { slash?: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} style={{ flex: 'none' }}>
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"
    />
    {slash && <path strokeLinecap="round" d="M4 4l16 16" />}
  </svg>
);
const PaperPlaneIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ flex: 'none' }}>
    <path d="M3.478 2.404a.75.75 0 00-.926.941l2.432 7.905H13.5a.75.75 0 010 1.5H4.984l-2.432 7.905a.75.75 0 00.926.94 60.519 60.519 0 0018.445-8.986.75.75 0 000-1.218A60.517 60.517 0 003.478 2.404z" />
  </svg>
);
const StopIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ flex: 'none' }}>
    <path d="M7 7h10v10H7z" />
  </svg>
);
// 语音输入麦克风（底部语音条：未录音=绿键开启，录音中=红键停止）
const MicIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ flex: 'none' }}>
    <path d="M12 14a3 3 0 003-3V5a3 3 0 00-6 0v6a3 3 0 003 3zm5-3a5 5 0 01-10 0H5a7 7 0 006 6.92V21h2v-3.08A7 7 0 0019 11h-2z" />
  </svg>
);
// 会议模式（多人双通道录音：未录音=绿键开启，录音中=红键停止）
const MeetingIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style={{ flex: 'none' }}>
    <path fillRule="evenodd" clipRule="evenodd" d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z" />
    <path d="M17.5 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM16 13.5a4.5 4.5 0 00-2 1.2 6 6 0 011.9 3.3H21v-.5a4 4 0 00-5-4z" />
  </svg>
);
// 文本便签（底部效率面板：点击唤起便签窗口）
const NoteIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} style={{ flex: 'none' }}>
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"
    />
  </svg>
);
// 剪贴板历史（底部效率面板：点击唤起剪贴板历史面板）
const ClipboardIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} style={{ flex: 'none' }}>
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M15.666 3.888A2.25 2.25 0 0013.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 01-.75.75H9a.75.75 0 01-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 01-2.25 2.25H6.75A2.25 2.25 0 014.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 011.927-.184"
    />
  </svg>
);
// 功能列表 Hub（底部效率面板：点击唤起功能列表窗口）
const HubIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} style={{ flex: 'none' }}>
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z"
    />
  </svg>
);

// avatar 窗文案表（zh/en 双态：avatar 独立入口不走 i18nService，语言随主窗 getConfig）
const avatarStrings = {
  zh: {
    taskStepRunning: (tool: string) => `执行中 ${tool}…`,
    taskStepInProgress: '进行中',
    toolStatusRunning: (tool: string) => `${tool} · 执行中`,
    toolStatusDone: (tool: string) => `${tool} · 完成`,
    toolStatusFailed: (tool: string) => `${tool} · 失败`,
    taskInputPlaceholder: '输入任务，回车提交…',
    taskSubmit: '提交任务',
    startVoice: '开启语音模式',
    stopVoice: '停止语音模式',
    voiceBoxPlaceholder: '语音模式已开启',
    chatModeLabel: '聊天模式',
    agentModeLabel: '任务模式',
    stopTask: '终止该任务',
    terminateRunning: '终止执行中的任务',
    startNewTask: '发起新任务',
    meetingRecording: '会议录音中',
    rewriting: '智能改写中',
    listening: '请说话...',
    startVoiceInput: '开始语音输入',
    stopVoiceInput: '停止语音输入',
    startMeeting: '开启会议模式',
    stopMeeting: '停止会议录音',
    openNote: '打开便签',
    openClipboard: '剪贴板历史',
    openHub: '功能列表',
  },
  en: {
    taskStepRunning: (tool: string) => `Running ${tool}…`,
    taskStepInProgress: 'In progress',
    toolStatusRunning: (tool: string) => `${tool} · running`,
    toolStatusDone: (tool: string) => `${tool} · done`,
    toolStatusFailed: (tool: string) => `${tool} · failed`,
    taskInputPlaceholder: 'Type a task and press Enter…',
    taskSubmit: 'Submit task',
    startVoice: 'Start voice mode',
    stopVoice: 'Stop voice mode',
    voiceBoxPlaceholder: 'Voice mode on',
    chatModeLabel: 'Chat mode',
    agentModeLabel: 'Task mode',
    stopTask: 'Terminate this task',
    terminateRunning: 'Terminate running task',
    startNewTask: 'Start a new task',
    meetingRecording: 'Meeting recording',
    rewriting: 'Rewriting…',
    listening: 'Listening...',
    startVoiceInput: 'Start voice input',
    stopVoiceInput: 'Stop voice input',
    startMeeting: 'Start meeting mode',
    stopMeeting: 'Stop meeting recording',
    openNote: 'Open note',
    openClipboard: 'Clipboard history',
    openHub: 'Feature hub',
  },
} as const;

const AvatarApp: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);
  const stateMachineRef = useRef<AvatarStateMachine>(new AvatarStateMachine());
  const managerRef = useRef<AvatarRendererManager | null>(null);
    const [displayText, setDisplayText] = useState<string | null>(null);
  // 最近一次全局（无任务归属）播报文本：语音模式常驻播报卡内容，粘性保留——
  // 打断/播完/窗口隐藏都不清，仅下一段全局播报覆写；从未播报过显示占位
  const [voiceLastText, setVoiceLastText] = useState<string | null>(null);
  // 快捷工具条：文案语言（随主窗）与回传状态（语音模式/通话中/任务流式中，按钮样式跟随）
  const [lang, setLang] = useState<'zh' | 'en'>('zh');
  // UI 主题（随主窗：getConfig 初始下发 + app:theme 广播实时切换）
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  // 悬停泛化：鼠标命中可交互区域（模型/任务框/输入条/待机条）即唤出随悬停的 UI；
  // 透明区命中不到 → 窗口保持穿透，点击落到下层应用
  const [hoverActive, setHoverActive] = useState(false);
  const [voiceState, setVoiceState] = useState<AvatarVoiceStatePayload>({ voiceModeEnabled: false, isInCall: false, isStreaming: false, isRecording: false, isMeetingActive: false, voiceInteractionMode: 'chat', agentName: '小赖' });
  // 语音输入会话（avatar:voiceInput，voiceInputManager 双路径分流）：开启虚拟形象后
  // 语音输入/会议 UI 不弹浮层，改渲染在虚拟人底部语音条
  const [voiceInput, setVoiceInput] = useState<{ active: boolean; kind: 'voice' | 'meeting'; text: string; phase: 'recording' | 'rewriting' }>({ active: false, kind: 'voice', text: '', phase: 'recording' });
  // --- 头顶任务面板数据（主进程聚合推送 avatar:taskStatus / 启动拉取补帧） ---
  const [tasks, setTasks] = useState<AvatarTaskEntry[]>([]);
  // tasks 镜像（playSegment 播报归属路由查卡用，避免回调依赖 tasks 重建）
  const tasksRef = useRef<AvatarTaskEntry[]>([]);
  // 叠层级序（前=正前卡）：任务状态签名变化（最新进展）/ 有归属播报到达时自动
  // 置前；点击正前卡=下一张置前、点后卡露边=该卡置前
  const [taskOrder, setTaskOrder] = useState<string[]>([]);
  // 有归属播报文本（卡键 → 行2 文案）：TTS 串行播放，同一时刻至多一张卡有文本，
  // 新段起播整体覆写（旧段音频已结束）、播完 2s 清空
  const [cardTexts, setCardTexts] = useState<Record<string, string>>({});
  // 当前播放段归属卡键（null=全局播报）：播完 2s 定时据此清对应文本
  const activeCardKeyRef = useRef<string | null>(null);
  // 任务签名（标题+工具）镜像：taskStatus 全量推送差分出「哪些卡有新进展」
  const taskSigRef = useRef<Map<string, string>>(new Map());
  // 纸飞机点开的任务输入条：打开时窗口临时切 focusable 收键盘；流式中不显示入口
  const [taskInputOpen, setTaskInputOpen] = useState(false);
  const [taskInputValue, setTaskInputValue] = useState('');
  const taskInputRef = useRef<HTMLInputElement | null>(null);
  // 模型渲染区缩放（container 尺寸与窗口解耦：窗口加宽承载 216 任务框，模型大小不变）
  const [contentScale, setContentScale] = useState(0.7);
  // 穿透命中检测：上次命中结果（仅状态翻转时发 IPC，避免 mousemove 高频发送）
  const hitTestRef = useRef(false);
  // 粘性 hover 收起定时器：hit=false 后延迟隐藏随悬停 UI（期间再命中则取消），
  // 防语音条随 partial 文本宽度伸缩在边缘瞬时进出引起闪烁
  const hoverHideTimerRef = useRef<number | null>(null);
  // 模式2取证：OS 报告左键按下（mousemove.buttons 位）但本页从未收到对应 mousedown
  // 的持续起点（按住拖动 ≥4s 仍无按下事件 = 输入链路已坏，上报主进程救治）
  const foreignHoldSinceRef = useRef<number | null>(null);
  
  // Audio refs
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  // 流式播放器当前句柄（piper PCM 分块流；stopAudio 统一打断：停播 + 拆音频图）
  const streamPlayerRef = useRef<PcmChunkHandle | null>(null);
  const freqDataRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(new ArrayBuffer(128)));
  const smoothVolRef = useRef<number>(0);
  // 口型滚动峰值（慢衰减 AGC）：开口度按「音量/峰值」归一映射，见口型循环
  const peakVolRef = useRef<number>(0);
  // 口型静音门限连帧计数（迟滞开口用，stopAudio 归零）
  const mouthGateRef = useRef<number>(0);
  // 连续出声起始时刻（秒）：持续语音触发音节化颌开合调制，见口型循环
  const gateOpenSinceRef = useRef<number>(-1);
  const rafLipSyncRef = useRef<number>(0);
  const isSpeakingRef = useRef<boolean>(false);
  // --- 播报队列：同一轮多条话术（reply+notify 等）顺序播报；人开口（stopSpeak）或窗口隐藏才清队打断 ---
  const speakQueueRef = useRef<AvatarSpeakPayload[]>([]);
  const drainingSpeakRef = useRef(false);
  // 当前段"播完/被打断"的结算回调：stopAudio 会先摘掉 onended，靠它兜底解锁 drain 协程
  const segmentDoneRef = useRef<(() => void) | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const resetIdleTimerRef = useRef<(() => void) | null>(null);
  const hideBubbleTimerRef = useRef<number | null>(null);
  // --- BVH 全身动作状态（LLM actions.motion + 空闲轮播 + 点击/菜单反应共用一套停止/定时） ---
  const idleMotionTimerRef = useRef<number | null>(null);
  const idleMotionStopTimerRef = useRef<number | null>(null);
  const motionPlayingRef = useRef(false);
  // 宠物 pin 动画到时解除定时（随机动作自动收场；打断走 stopBvhMotion 统一清理）
  const petPinStopTimerRef = useRef<number | null>(null);
  // 每次 stopBvhMotion 递增；playBvhDance 异步加载完成后核对，防止"停止后才加载完"的迟到启动
  const motionEpochRef = useRef(0);
  // 当前动作来源：'idle'（空闲轮播，可被模式切换打断）| 'manual'（LLM/菜单/点击，不随开关切换打断）
  const motionSourceRef = useRef<'idle' | 'manual' | null>(null);
  // 空闲动作模式（设置页"空闲随机舞蹈"开关，热生效）：false=站立不动（默认，
  // 待机微动作由状态机 fidget 负责），true=全库随机轮播
  const idleRandomBvhRef = useRef(false);
  // 播报肢体动作档位（设置页 avatar_config.speechGesture，热生效）：
  // off=不自动比划 / subtle=小幅低频（默认）/ expressive=全量较高频 + 长播报插站立轻动作
  const speechGestureRef = useRef<SpeechGestureLevel>('subtle');
  // 播报中站立轻动作插播记账（仅 expressive 档）：本次播报开始时间 / 上次插播时间 /
  // 上次插播时的短语计数（插播条件：播报≥15s、新增≥5 个短语、距上次≥30s）
  const speechStartAtRef = useRef(0);
  const speechInterludeAtRef = useRef(0);
  const speechInterludePhraseBaseRef = useRef(0);
  // 全库洗牌队列（一轮内不重复，播完一轮重新洗牌）
  const idleQueueRef = useRef<string[]>([]);
  // BVH 注册表镜像（主进程动态列表经 IPC 拉取）：idle 轮播/LLM motion/点击彩蛋查表用，
  // 不再静态 import 注册表常量（用户动作目录增删后列表会变）
  const bvhMotionsRef = useRef<BvhMotionInfo[]>([]);
  // 是否已播过至少一段 idle 动作（首段 2-5s，之后 3-8s 间隙）
  const idleMotionStartedRef = useRef(false);
  // 播报中站立轻动作插播（实现定义在 playMotionWithAutoStop 之后，经 ref 供口型循环调用）
  const maybeSpeechInterludeRef = useRef<() => void>(() => {});

  // --- Lip-sync loop: analyse audio spectrum, feed mouthOpen to state machine ---
  // 按需启停：仅 TTS 播放（analyser 接入）期间运行，说完/打断即停——
  // 不说话的绝大部分时间常驻 rAF 是纯空转的每帧唤醒
  const stopLipSync = useCallback(() => {
    if (rafLipSyncRef.current) {
      cancelAnimationFrame(rafLipSyncRef.current);
      rafLipSyncRef.current = 0;
    }
  }, []);
  const startLipSync = useCallback(() => {
    if (rafLipSyncRef.current) return; // 已在运行
    const tick = () => {
      const analyser = analyserRef.current;
      const sm = stateMachineRef.current;
      if (analyser && sm) {
        const freqData = freqDataRef.current;
        analyser.getByteFrequencyData(freqData);
        // Human voice fundamental ~85-255Hz; with fftSize=256 each bin ~172Hz.
        let sum = 0;
        const voiceBins = 4;
        for (let i = 0; i < voiceBins; i++) sum += freqData[i];
        const avgVol = sum / voiceBins / 255;
        smoothVolRef.current = smoothVolRef.current * 0.6 + avgVol * 0.4;
        // 滚动峰值（半衰 ~2.3s）：开口度改为按「音量/峰值」归一映射——连续语句的
        // 音节波谷自然闭嘴（嘴一张一合），不再按绝对音量恒定大开
        peakVolRef.current = Math.max(smoothVolRef.current, peakVolRef.current * 0.995);
        // 静音门限（迟滞 + 连帧确认）：平滑音量连续 3 帧过开口阈才开口，跌破闭口阈
        // 立即闭嘴——滤掉 TTS 首尾静音/句间呼吸/底噪导致的「没出声嘴在动」
        const OPEN_T = 0.08;
        const CLOSE_T = 0.045;
        if (smoothVolRef.current >= OPEN_T) {
          mouthGateRef.current = Math.min(3, mouthGateRef.current + 1);
        } else if (smoothVolRef.current < CLOSE_T) {
          mouthGateRef.current = 0;
        } // 迟滞带内维持现状
        // 归一 <0.3 视为音节间隙闭嘴；峰值开口上限 0.55（此前满量程映射，嘴恒偏大）
        const norm = peakVolRef.current > 0.1 ? smoothVolRef.current / peakVolRef.current : 0;
        // 时间维度音节化（用户反馈：连续语句嘴恒开不合）：持续出声 >0.3s 后，按
        // ~4.6Hz 颌开合节律调制开口度（轻微软变速去节拍器感），波谷闭嘴；短促
        // 单音节（<0.3s）不调制保持音量原生包络，0.3-0.6s 淡入调制深度
        const nowS = performance.now() * 0.001;
        if (mouthGateRef.current >= 3) {
          if (gateOpenSinceRef.current < 0) gateOpenSinceRef.current = nowS;
        } else {
          gateOpenSinceRef.current = -1;
        }
        const flap = 0.5 - 0.5 * Math.cos(2 * Math.PI * nowS * (4.6 + 0.8 * Math.sin(nowS * 0.9)));
        const vDur = gateOpenSinceRef.current >= 0 ? nowS - gateOpenSinceRef.current : 0;
        const mod = Math.min(1, Math.max(0, (vDur - 0.3) / 0.3));
        const mouthOpen = mouthGateRef.current >= 3
          ? Math.max(0, Math.min(1, (norm - 0.3) / 0.7)) * 0.55 * (1 - mod + mod * flap)
          : 0;
        sm.setMouthOpen(mouthOpen);
        // 播报中站立轻动作插播（仅 expressive 档）：随口型循环低频轮询条件
        maybeSpeechInterludeRef.current();
      }
      rafLipSyncRef.current = requestAnimationFrame(tick);
    };
    rafLipSyncRef.current = requestAnimationFrame(tick);
  }, []);

  // --- State management ---
  const setState = useCallback((state: AvatarStateName) => {
    const sm = stateMachineRef.current;
    const prev = sm.getState();
    sm.setState(state);
        managerRef.current?.notifyStateChange(prev, state);
  }, []);
  // --- Idle auto-hide logic ---
  // 自动隐藏开关与等待时长（设置页可配，avatar:configChanged 热生效）
  const autoHideEnabledRef = useRef(true);
  const autoHideTimeoutMsRef = useRef(3 * 60 * 1000);
  const WAVE_DURATION_MS = 2500;

  // Play wave gesture and hide avatar window via IPC.
  const playWaveAndHide = useCallback(() => {
    const sm = stateMachineRef.current;
    sm.playGesture('wave' as any);
    setState('happy');
    setTimeout(() => {
      setState('idle');
      requestHide();
    }, WAVE_DURATION_MS);
  }, [setState]);

  // --- BVH 全身动作：LLM actions.motion / 空闲轮播 / 点击与菜单反应 ---
  // 停止当前 BVH 动作。打断语义（用户开口/新语音/停止播报/隐藏窗口）：
  // stopBvhDance 恢复 normalized→raw 人形同步，表情与姿势回到状态机驱动。
  const stopBvhMotion = useCallback(() => {
    motionEpochRef.current++;
    if (idleMotionStopTimerRef.current) {
      clearTimeout(idleMotionStopTimerRef.current);
      idleMotionStopTimerRef.current = null;
    }
    // 宠物 pin 动作同语义打断：清定时并解除 pin（回状态机驱动）
    if (petPinStopTimerRef.current) {
      clearTimeout(petPinStopTimerRef.current);
      petPinStopTimerRef.current = null;
      managerRef.current?.unpinAnimation();
    }
    motionSourceRef.current = null;
    stateMachineRef.current.setMotionOverride(false);
    if (motionPlayingRef.current) {
      motionPlayingRef.current = false;
      managerRef.current?.stopBvhDance();
      stateMachineRef.current.cancelGesture();
    }
  }, []);

  // 宠物随机动作：从图集表演动作池随机 pin 一个，durationMs 后自动解除回状态机
  //（打断语义同 BVH：说话/停止播报/隐藏统一走 stopBvhMotion 清 pin）。
  const playPetRandomAction = useCallback((durationMs: number) => {
    const manager = managerRef.current;
    if (!manager || manager.getCurrentId() !== 'pet') return;
    const pick = PET_RANDOM_ANIMS[Math.floor(Math.random() * PET_RANDOM_ANIMS.length)];
    if (!pick || !manager.playAnimation(pick)) return;
    if (petPinStopTimerRef.current) clearTimeout(petPinStopTimerRef.current);
    petPinStopTimerRef.current = window.setTimeout(() => {
      petPinStopTimerRef.current = null;
      managerRef.current?.unpinAnimation();
    }, Math.max(3000, durationMs));
  }, []);

  // 统一的 BVH 播放入口（所有入口禁止直调 manager.playBvhDance）：
  // epoch 防迟到启动，durationMs 后自动收场；返回是否成功开播。
  // durationMs <= 0 表示按动作自然时长播完（playBvhDance 返回 clip 时长，
  // 短动作自然结束、长动作不掐断）；onEnded 在自动收场后回调（idle 轮播衔接下一段）。
  const playMotionWithAutoStopRef = useRef<(path: string, durationMs: number, opts?: { source?: 'idle' | 'manual'; onEnded?: () => void }) => Promise<boolean>>(async () => false);
  const playMotionWithAutoStop = useCallback(async (
    path: string,
    durationMs: number,
    opts?: { source?: 'idle' | 'manual'; onEnded?: () => void }
  ): Promise<boolean> => {
    const manager = managerRef.current;
    // 宠物渲染器不支持 BVH：pet 模式直接不开播（调用方回退程序化手势）
    if (!manager || !path || manager.getCurrentId() !== 'vrm') return false;
    // 用户动作（user-bvh:// 标记）经 IPC 取文本；读取失败按未开播处理（调用方回退）
    const src = await resolveBvhSource(path);
    if (!src) return false;
    const epoch = motionEpochRef.current;
    let clipSec = 0;
    try {
      clipSec = await manager.playBvhDance(src.path, src.text);
    } catch {
      return false;
    }
    // 加载期间被停止/打断（用户开口、新语音、隐藏）：别让动作迟到启动
    if (epoch !== motionEpochRef.current) { manager.stopBvhDance(); return false; }
    motionPlayingRef.current = true;
    motionSourceRef.current = opts?.source ?? 'manual';
    // BVH 期间关闭程序化说话律动/随机会话手势（mixer 驱动 raw 骨骼，互斥）
    stateMachineRef.current.setMotionOverride(true);
    // 自然时长：单遍时长 + 400ms 缓冲（LoopRepeat 下恰好回到起始姿态收场）
    const stopMs = durationMs > 0 ? durationMs : (clipSec > 0 ? clipSec * 1000 + 400 : 10000);
    if (idleMotionStopTimerRef.current) clearTimeout(idleMotionStopTimerRef.current);
    idleMotionStopTimerRef.current = window.setTimeout(() => {
      idleMotionStopTimerRef.current = null;
      stopBvhMotion();
      opts?.onEnded?.();
    }, stopMs);
    return true;
  }, [stopBvhMotion]);
  playMotionWithAutoStopRef.current = playMotionWithAutoStop;

  // 播报中站立轻动作插播（仅 expressive 档）：长播报（≥15s）里每 ≥30s 插一段 8s
  // 站立小动作 BVH 换换姿态。白名单只取缓和站立类（CMU 池无会话手势类动作，
  // 精确比划由程序化会话手势负责，此处只做低频调剂）；与说话律动互斥
  // （motionOverride 期间程序化手势/律动让位，口型照常走表情层）。
  const maybeSpeechInterlude = useCallback(() => {
    if (STANDING_IDLE_MOTION_IDS.length === 0) return; // 白名单空：插播下线，等动作库补齐
    if (speechGestureRef.current !== 'expressive' || !isSpeakingRef.current) return;
    if (motionPlayingRef.current || document.hidden) return;
    const now = performance.now();
    if (now - speechStartAtRef.current < 15000) return;
    if (speechInterludeAtRef.current > 0 && now - speechInterludeAtRef.current < 30000) return;
    const sm = stateMachineRef.current;
    if (sm.getSpeechPhraseCount() - speechInterludePhraseBaseRef.current < 5) return;
    const pool = bvhMotionsRef.current.filter((m) => STANDING_IDLE_MOTION_IDS.includes(m.id));
    if (pool.length === 0) return;
    const entry = pool[Math.floor(Math.random() * pool.length)];
    // 无论成败都记账：失败（文件缺失等）不重试，等下个窗口
    speechInterludeAtRef.current = now;
    speechInterludePhraseBaseRef.current = sm.getSpeechPhraseCount();
    void playMotionWithAutoStopRef.current(entry.path, 8000, { source: 'manual' });
  }, []);
  maybeSpeechInterludeRef.current = maybeSpeechInterlude;

  // 空闲动作调度（回调时读 idleRandomBvhRef，开关热切换即时生效）：
  // - 开：全库洗牌队列轮播（一轮内不重复，播完一轮重新洗牌），每段按动作
  //   自身时长播完（durationMs=0 自然收场，短动作自然结束、长动作不掐断），
  //   首段 2-5s，上一段结束后 3-8s 播下一段。
  // - 关（默认）：静默期低频插播白名单站立轻动作（15-40s 一段自然播完，说话/
  //   交互随时打断）。白名单当前清空（LaFAN 动作观感待改进），此路径休眠=
  //   站立不动，待机生动性由状态机 fidget 负责；填回 id 即恢复。
  const scheduleIdleMotionRef = useRef<() => void>(() => {});
  const pickIdleMotion = useCallback(() => {
    const motions = bvhMotionsRef.current;
    if (motions.length === 0) return null;
    // 洗牌队列：一轮播完再重新洗牌，保证同一轮不重复
    if (idleQueueRef.current.length === 0) {
      idleQueueRef.current = motions.map((m) => m.id);
      for (let i = idleQueueRef.current.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = idleQueueRef.current[i];
        idleQueueRef.current[i] = idleQueueRef.current[j];
        idleQueueRef.current[j] = tmp;
      }
    }
    const id = idleQueueRef.current.shift() ?? null;
    return id ? motions.find((m) => m.id === id) ?? null : null;
  }, []);
  const scheduleIdleMotion = useCallback(() => {
    if (idleMotionTimerRef.current) {
      clearTimeout(idleMotionTimerRef.current);
      idleMotionTimerRef.current = null;
    }
    // 关（默认）：静默期低频白名单插播（15-40s 一段自然播完）；白名单动作不在
    // 库（内置目录被删且用户目录无同名）时不再空转重排，僵立由 fidget 兜底
    if (!idleRandomBvhRef.current) {
      if (STANDING_IDLE_MOTION_IDS.length === 0) return;
      idleMotionTimerRef.current = window.setTimeout(async () => {
        idleMotionTimerRef.current = null;
        if (isSpeakingRef.current || document.hidden) { scheduleIdleMotionRef.current(); return; }
        const manager = managerRef.current;
        if (!manager || manager.getCurrentId() !== 'vrm') { scheduleIdleMotionRef.current(); return; }
        // 等待期间开关被打开：交回全库轮播节奏
        if (idleRandomBvhRef.current) { scheduleIdleMotionRef.current(); return; }
        // 有动作在播（LLM/菜单 manual，自有收场定时）：让位稍后再排
        if (motionPlayingRef.current) { scheduleIdleMotionRef.current(); return; }
        const pool = bvhMotionsRef.current.filter((m) => STANDING_IDLE_MOTION_IDS.includes(m.id));
        if (pool.length === 0) return;
        const entry = pool[Math.floor(Math.random() * pool.length)];
        const ok = await playMotionWithAutoStopRef.current(entry.path, 0, { source: 'idle', onEnded: () => scheduleIdleMotionRef.current() });
        if (!ok) scheduleIdleMotionRef.current(); // 失败（文件缺失等）按节奏重排
      }, 15000 + Math.random() * 25000);
      return;
    }
    const delay = idleMotionStartedRef.current ? 3000 + Math.random() * 5000 : 2000 + Math.random() * 3000;
    idleMotionTimerRef.current = window.setTimeout(async () => {
      idleMotionTimerRef.current = null;
      if (isSpeakingRef.current || document.hidden) { scheduleIdleMotionRef.current(); return; }
      const manager = managerRef.current;
      if (!manager || manager.getCurrentId() !== 'vrm') { scheduleIdleMotionRef.current(); return; }
      // 开关在等待期间被关掉：别起播
      if (!idleRandomBvhRef.current) return;
      // 有动作在播（LLM/菜单 manual，自有收场定时）：让位稍后再排
      if (motionPlayingRef.current) { scheduleIdleMotionRef.current(); return; }
      const entry = pickIdleMotion();
      const ok = entry
        ? await playMotionWithAutoStopRef.current(entry.path, 0, { source: 'idle', onEnded: () => scheduleIdleMotionRef.current() })
        : false;
      if (ok) {
        idleMotionStartedRef.current = true;
      } else {
        // 文件缺失/加载失败：按节奏重排（下载脚本补齐文件后自动恢复）
        scheduleIdleMotionRef.current();
      }
    }, delay);
  }, [pickIdleMotion]);
  scheduleIdleMotionRef.current = scheduleIdleMotion;

  // Reset idle timers (3min auto-hide + idle random motion scheduling). Does NOT stop a
  // playing BVH motion so an LLM-requested dance can outlive its speech (own auto-stop ends it).
  const resetIdleTimer = useCallback(() => {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
    }
    // 自动隐藏关闭：只清计时不重排（站立不隐藏）
    if (autoHideEnabledRef.current) {
      idleTimerRef.current = window.setTimeout(() => {
        playWaveAndHide();
      }, autoHideTimeoutMsRef.current);
    } else {
      idleTimerRef.current = null;
    }
    scheduleIdleMotionRef.current();
  }, [playWaveAndHide]);

  // Assign resetIdleTimer to ref so earlier callbacks (handleSpeak etc) can use it.
  resetIdleTimerRef.current = resetIdleTimer;

  // 交互打断：停掉进行中的 BVH 动作并重置空闲计时（用户开口/新语音）。
  const interruptBvhAndResetIdle = useCallback(() => {
    stopBvhMotion();
    resetIdleTimerRef.current?.();
  }, [stopBvhMotion]);


  const stopAudio = useCallback(() => {
    // 流式播放器打断（幂等：自然播完路径 onEnded 里也会走到这里）
    streamPlayerRef.current?.stop();
    streamPlayerRef.current = null;
    if (analyserRef.current) { analyserRef.current.disconnect(); analyserRef.current = null; }
    stopLipSync();
    stateMachineRef.current.setMouthOpen(0);
    smoothVolRef.current = 0;
    peakVolRef.current = 0;
    mouthGateRef.current = 0;
    gateOpenSinceRef.current = -1;
  }, [stopLipSync]);
  // 结算当前播报段：自然播完（onended）/合成失败兜底定时/stopSpeak 打断共用，重复调用无害
  const settleSegment = useCallback(() => {
    const done = segmentDoneRef.current;
    segmentDoneRef.current = null;
    done?.();
  }, []);

  const handleStopSpeak = useCallback(() => {
    // 人开口/手动停止：清空待播队列并结算当前段（stopAudio 摘掉 onended，不结算则 drain 永久挂起）
    speakQueueRef.current = [];
    settleSegment();
    stopAudio();
    stopBvhMotion();
    resetIdleTimerRef.current?.();
    setState('idle');
    setDisplayText(null);
    setCardTexts({});
    activeCardKeyRef.current = null;
    stateMachineRef.current.clearActions();
    if (isSpeakingRef.current) {
      isSpeakingRef.current = false;
      notifySpeakingChanged(false);
    }
  }, [stopAudio, setState, stopBvhMotion, settleSegment]);

  // 单段播放（原 handleSpeak 主体改 Promise 语义）：段自然播完（onended）、合成失败兜底
  // 定时到点或被打断（settleSegment）时结算，drainSpeakQueue 据此串行播放下一段
  const playSegment = useCallback(
    async (payload: AvatarSpeakPayload) => {
      let settle!: () => void;
      const finished = new Promise<void>((resolve) => { settle = resolve; });
      segmentDoneRef.current = settle;

      stopAudio();
      stopBvhMotion();
      // Apply VRM actions (blendShapes, head, gaze, gesture) from LLM.
      if (payload.actions) {
        stateMachineRef.current.applyActions(payload.actions);
      }
      // LLM 指定的全身 BVH 动作（actions.motion）：VRM 渲染下播放，约 12s 后自动收场。
      // 统一走 playMotionWithAutoStop（BVH 缺失时忽略，表情与手势照常）。
      const motionId = payload.actions ? String((payload.actions as any).motion || '') : '';
      // 动作注册表运行时化：按 id/文件名查表（与主进程 findBvhMotion 同口径），缺失时忽略
      const motionEntry = motionId && motionId !== 'none'
        ? bvhMotionsRef.current.find((m) => m.id === motionId || m.file === motionId) ?? null
        : null;
      if (motionEntry) {
        void playMotionWithAutoStopRef.current(motionEntry.path, 12000, { source: 'manual' });
      }
      resetIdleTimerRef.current?.();
      setState('speaking');
      // 文本归属路由：payload.sessionId 命中任务卡（cowork 会话 id / CLI 注册表
      // 键）→ 文本上自己的卡行2 并置前（谁的消息谁的卡）；未带归属或未命中
      //（语音速答/提醒/任务结束后才到达的收尾话术）→ 全局播报框（语音模式常驻
      // 框/普通气泡，不上任务卡行2）
      const cardKey = typeof payload.sessionId === 'string' && payload.sessionId
        && tasksRef.current.some((t) => t.sessionId === payload.sessionId)
        ? payload.sessionId
        : null;
      activeCardKeyRef.current = cardKey;
      if (cardKey) {
        setCardTexts({ [cardKey]: payload.text });
        setDisplayText(null);
        setTaskOrder((prev) => (prev.includes(cardKey) ? [cardKey, ...prev.filter((id) => id !== cardKey)] : prev));
      } else {
        setDisplayText(payload.text);
        setVoiceLastText(payload.text);
        setCardTexts({});
        // 全局播报到达：常驻播报卡置前（最新话术可见；卡未入栈时不动）
        setTaskOrder((prev) => (prev.includes(BROADCAST_CARD_KEY)
          ? [BROADCAST_CARD_KEY, ...prev.filter((id) => id !== BROADCAST_CARD_KEY)]
          : prev));
      }

      if (!isSpeakingRef.current) {
        isSpeakingRef.current = true;
        notifySpeakingChanged(true);
        // 播报会话开始：重置站立轻动作插播记账（起算 15s 门槛与短语增量）
        speechStartAtRef.current = performance.now();
        speechInterludeAtRef.current = 0;
        speechInterludePhraseBaseRef.current = stateMachineRef.current.getSpeechPhraseCount();
      }

      if (hideBubbleTimerRef.current) {
        clearTimeout(hideBubbleTimerRef.current);
        hideBubbleTimerRef.current = null;
      }

      // 静默段（「提醒声音」关）：播报框/任务卡文本照常显示，跳过 TTS 合成与口
      // 型——按文本长度模拟显示时长，到点走与 onended 相同的清屏收尾（2s 后清文本）
      if (payload.muted) {
        const displayMs = Math.min(8000, Math.max(2000, payload.text.length * 150));
        window.setTimeout(() => {
          // 已被打断结算（handleStopSpeak/settleSegment 会清空 segmentDoneRef）或
          // 已轮到新段：迟到的定时器不得动新段的文本与状态
          if (segmentDoneRef.current !== settle) return;
          setState('idle');
          stateMachineRef.current.clearActions();
          resetIdleTimerRef.current?.();
          hideBubbleTimerRef.current = window.setTimeout(() => {
            if (activeCardKeyRef.current) setCardTexts({});
            else setDisplayText(null);
            hideBubbleTimerRef.current = null;
          }, 2000);
          if (isSpeakingRef.current) {
            isSpeakingRef.current = false;
            notifySpeakingChanged(false);
          }
          settleSegment();
        }, displayMs);
        await finished;
        return;
      }

      try {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioContext();
        }
        const audioCtx = audioCtxRef.current;

        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }

        // 段落自然播完的统一收尾
        const finishPlayback = () => {
          stopAudio();
          setState('idle');
          stateMachineRef.current.clearActions();
          // 自然说完：重新武装空闲计时（不打断仍在进行的 LLM BVH 动作，其自动收场定时自己负责）
          resetIdleTimerRef.current?.();

          hideBubbleTimerRef.current = window.setTimeout(() => {
            // 播完清屏：按本段归属清对应文本（卡文本/全局气泡；语音模式常驻
            // 播报卡的粘性文本走 voiceLastText，不受此影响）
            if (activeCardKeyRef.current) setCardTexts({});
            else setDisplayText(null);
            hideBubbleTimerRef.current = null;
          }, 2000);

          if (payload.kind === 'close') {
            setState('happy');
            setTimeout(() => setState('idle'), 2000);
          }

          if (isSpeakingRef.current) {
            isSpeakingRef.current = false;
            notifySpeakingChanged(false);
          }
          settleSegment();
        };

        // 引擎分流合成播放：piper 离线流式（逐句边合成边播）/ 豆包在线整段
        // （主进程 HTTP 取回 wav 解码后一次性送入，口型分析器同链路）
        const pcm = playPcmChunks({
          audioCtx,
          onAnalyser: (a) => {
            analyserRef.current = a;
            startLipSync();
          },
        });
        streamPlayerRef.current = pcm;
        pcm.setOnEnded(finishPlayback);
        if (payload.ttsEngine === 'doubao') {
          // 整段无流式首句提前：等网络合成完成才起播；失败未起播立即结算收尾
          try {
            const wav = await doubaoTtsService.synthesize(payload.text, payload.voiceId, payload.speechRate);
            const decoded = await audioCtx.decodeAudioData(wav);
            pcm.push(decoded.getChannelData(0) as Float32Array<ArrayBuffer>, decoded.sampleRate);
            pcm.finish(null);
          } catch (err) {
            console.error('[Avatar] doubao TTS error:', err);
            pcm.finish(null);
          }
        } else {
          // 离线 piper 合成（流式）：worker maxNumSentences:1 本就逐句合成拼接，
          // generateAsync 把同样的样本逐句提前交出（与整段同源无韵律差），
          // 首句合成完即起播不等全文
          piperTtsService.synthesizeStream(payload.text, payload.voiceId, {
            onChunk: (samples, sampleRate) => pcm.push(samples, sampleRate),
            onDone: (full) => pcm.finish(full),
            onError: () => pcm.finish(null), // 已播部分照常收尾；一块未播立即结算
          });
        }
      } catch (err) {
        console.error('[Avatar] TTS playback error:', err);
        // Fallback: 按文本长度模拟播报时序（文本框照常显示收尾）；不再模拟口型
        // ——没声音就不张嘴（用户反馈：不说话嘴也动不好）
        const estimatedMs = Math.max(1500, payload.text.length * 150);
        setTimeout(() => {
          setState('idle');
          stateMachineRef.current.clearActions();
          if (isSpeakingRef.current) {
            isSpeakingRef.current = false;
            notifySpeakingChanged(false);
          }
          settleSegment();
        }, estimatedMs);
      }
      await finished;
    },
    [setState, stopAudio, stopBvhMotion, startLipSync, settleSegment]
  );

  const drainSpeakQueue = useCallback(async () => {
    if (drainingSpeakRef.current) return;
    drainingSpeakRef.current = true;
    try {
      while (speakQueueRef.current.length > 0) {
        const payload = speakQueueRef.current.shift();
        if (payload) await playSegment(payload);
      }
    } finally {
      drainingSpeakRef.current = false;
    }
  }, [playSegment]);

  // 播报入队：同帧到达的 reply/notify 等多段话术顺序播报，不再互相打断
  const handleSpeak = useCallback(
    (payload: AvatarSpeakPayload) => {
      speakQueueRef.current.push(payload);
      void drainSpeakQueue();
    },
    [drainSpeakQueue]
  );

  const handleSetState = useCallback(
    (payload: { state: string }) => {
      const validStates: AvatarStateName[] = [
        'idle',
        'speaking',
        'listening',
        'thinking',
        'confirm',
        'happy',
      ];
      if (validStates.includes(payload.state as AvatarStateName)) {
        setState(payload.state as AvatarStateName);
      }
    },
    [setState]
  );

  // Renderer / model switch handlers (new VRM support).
  const handleSwitchModel = useCallback(async (payload: { modelPath: string }) => {
      console.log('[Avatar] handleSwitchModel called:', payload.modelPath);
    // pet 模式不理会 VRM 模型切换（切回 vrm 时会按配置重载模型）
    if (managerRef.current?.getCurrentId() === 'pet') return;
    // 切模型前停掉进行中的 BVH 动作：清掉挂起的停止定时器，避免旧模型的
    // 收场定时器晚到误杀新模型上后来开始的动作。
    stopBvhMotion();
    try {
      // 用户模型（user-vrm:// 标记）先经 IPC 取二进制再 parse；读取失败静默跳过
      const source = await resolveVrmLoad(payload.modelPath);
      if (!source) {
        console.warn('[Avatar] switchModel: model unreadable:', payload.modelPath);
        return;
      }
      await managerRef.current?.switchModel(source.modelPath, source.data);
    } catch (err) {
      console.error('[Avatar] switchModel failed:', err);
    }
  }, [stopBvhMotion]);

  // 加载宠物图集进当前 pet 渲染器：petId 未指定/不存在回退第一只；
  // 内置宠物传相对静态路径（PetRenderer 内拼 BASE_URL），用户宠物用 dataURL。
  const loadPetSheet = useCallback(async (petId: string | null | undefined): Promise<void> => {
    const manager = managerRef.current;
    if (!manager) return;
    try {
      const pets = await listPets();
      if (pets.length === 0) {
        console.warn('[Avatar] No pets available');
        return;
      }
      // 默认宠物与小赖种子一致（主进程 DEFAULT_PET_ID，渲染层无法 import 主进程模块，保持同步）
      const pet = pets.find((p) => p.id === petId) ?? pets.find((p) => p.id === 'zhai-xiaomei') ?? pets[0];
      const sheet = pet.sheetDataUrl ?? pet.staticPath;
      if (!sheet) {
        console.warn('[Avatar] Pet has no spritesheet:', pet.id);
        return;
      }
      await manager.switchModel(sheet);
    } catch (err) {
      console.error('[Avatar] load pet spritesheet failed:', err);
    }
  }, []);

  // 形象类型切换（avatar:switchRenderer）：仿真 VRM / 卡通宠物热切换。
  // 切到 pet 加载图集；切回 vrm 按配置恢复模型（模型不丢）。
  const handleSwitchRenderer = useCallback(async (payload: { rendererId: string; petId?: string | null }) => {
    const manager = managerRef.current;
    if (!manager) return;
    const id = payload.rendererId === 'pet' ? 'pet' : 'vrm';
    stopBvhMotion();
    const result = await manager.switchRenderer(id);
    if (!result.ok) {
      console.error('[Avatar] switchRenderer failed:', result.error);
      return;
    }
    if (id === 'pet') {
      await loadPetSheet(payload.petId ?? null);
      return;
    }
    try {
      const config = await getAvatarConfig();
      const models = await listVrmModels();
      // 旧扁平路径 basename 重匹配自愈；失效/未配置回退第一个可用模型
      const hit = matchVrmModel(models, config?.vrmModelPath) ?? models[0] ?? null;
      if (hit) {
        const source = await resolveVrmLoad(hit.staticPath);
        if (source) await manager.switchModel(source.modelPath, source.data);
        else console.warn('[Avatar] VRM model unreadable after renderer switch:', hit.staticPath);
      }
    } catch (err) {
      console.error('[Avatar] reload VRM model after renderer switch failed:', err);
    }
  }, [stopBvhMotion, loadPetSheet]);

  // 宠物热切换（avatar:switchPet）：仅 pet 模式响应，加载新图集
  const handleSwitchPet = useCallback(async (payload: { petId: string }) => {
    if (managerRef.current?.getCurrentId() !== 'pet') return;
    await loadPetSheet(payload.petId);
  }, [loadPetSheet]);

  const handlePlayGesture = useCallback(
    (payload: { gesture: string }) => {
      const validGestures = ['wave', 'nod', 'shake', 'bow', 'twist', 'cheer', 'think', 'salute', 'stop', 'dance'];
      if (validGestures.includes(payload.gesture)) {
        stateMachineRef.current.playGesture(payload.gesture as any);
      }
    },
    []
  );

  // BVH dance playback handlers. BVH 文件缺失/失败时回退到内置程序化舞蹈。
  // 统一走 playMotionWithAutoStop：默认 12s 自动收场（stopAfterMs 可由右键菜单等指定）。
  const handlePlayBvhDance = useCallback(
    async (payload: { bvhPath: string; stopAfterMs?: number }) => {
      if (!payload.bvhPath) return;
      // 宠物渲染器无 BVH 通道：改走图集随机动作池（pin + 到时自动解除），不再落入
      // dance 手势回退——宠物侧 dance 恒映射 jumping，表现为「随机动作只会跳」。
      if (managerRef.current?.getCurrentId() === 'pet') {
        playPetRandomAction(payload.stopAfterMs ?? 12000);
        return;
      }
      const ok = await playMotionWithAutoStopRef.current(
        payload.bvhPath,
        payload.stopAfterMs ?? 12000,
        { source: 'manual' }
      );
      if (!ok) {
        console.warn('[Avatar] BVH dance unavailable, falling back to built-in dance gesture');
        stateMachineRef.current.playGesture('dance');
      }
    },
    [playPetRandomAction]
  );
  const handleStopBvhDance = useCallback(() => {
    // 统一清理：epoch 递增防迟到启动 + 停 mixer + 清停止定时 + 取消回退手势
    stopBvhMotion();
  }, [stopBvhMotion]);

  // 设置页 avatar 配置热切换（空闲动作开关 + 自动隐藏开关/时长）：
  // - idleRandomBvh 切换：切关立即停 idle 动作（站立不动，微动作走状态机 fidget）；
  //   切开清队列按新节奏起播。LLM/菜单动作（manual）有自己的收场定时，不打扰。
  // - autoHide 更新：经 resetIdleTimer 重臂隐藏计时，新时长/开关立即生效。
  const handleConfigChanged = useCallback((payload: { idleRandomBvh: boolean; autoHideEnabled: boolean; autoHideTimeoutMs: number; speechGesture?: string }) => {
    const idleModeChanged = idleRandomBvhRef.current !== Boolean(payload.idleRandomBvh);
    idleRandomBvhRef.current = Boolean(payload.idleRandomBvh);
    autoHideEnabledRef.current = Boolean(payload.autoHideEnabled);
    // 播报肢体动作档位热切换（off/subtle/expressive，非法值忽略）
    if (payload.speechGesture === 'off' || payload.speechGesture === 'subtle' || payload.speechGesture === 'expressive') {
      speechGestureRef.current = payload.speechGesture;
      stateMachineRef.current.setSpeechGestureLevel(payload.speechGesture);
    }
    if (Number(payload.autoHideTimeoutMs) > 0) autoHideTimeoutMsRef.current = Number(payload.autoHideTimeoutMs);
    if (idleModeChanged) {
      idleQueueRef.current = [];
      idleMotionStartedRef.current = false;
      if (motionSourceRef.current === 'idle') {
        stopBvhMotion();
      }
      scheduleIdleMotionRef.current();
    }
    resetIdleTimerRef.current?.();
  }, [stopBvhMotion]);

  // 渲染降载调参（测试VRM弹窗 → 主进程 avatar:renderTuning 推送）：
  // fps/pixelRatio/antialias 即时下发生效（antialias 由渲染器换上下文重建）
  const handleRenderTuning = useCallback((payload: AvatarRenderTuning) => {
    managerRef.current?.setRenderTuning({
      fps: Number(payload?.fps) > 0 ? Number(payload.fps) : undefined,
      pixelRatio: Number(payload?.pixelRatio) > 0 ? Number(payload.pixelRatio) : undefined,
      antialias: typeof payload?.antialias === 'boolean' ? payload.antialias : undefined,
    });
  }, []);

  // 头顶任务面板数据：主进程聚合推送（running 会话 + CLI 任务 + 最新工具名），
  // 全量接收。层级随进展自动重排：签名（标题+工具）新增或变化的卡视为「最新
  // 进展」置前（同帧多变时按推送序取最后变化者最前），未变化卡保持原相对层级。
  const handleTaskStatus = useCallback((payload: { tasks?: AvatarTaskEntry[] }) => {
    const list = Array.isArray(payload?.tasks) ? payload.tasks : [];
    setTasks(list);
    tasksRef.current = list;
    const sigs = new Map(list.map((t) => [t.sessionId, `${t.title}|${t.toolName ?? ''}`]));
    const changed: string[] = [];
    for (const t of list) {
      if (taskSigRef.current.get(t.sessionId) !== sigs.get(t.sessionId)) changed.push(t.sessionId);
    }
    taskSigRef.current = sigs;
    if (changed.length > 0) {
      setTaskOrder((prev) => {
        // 初次（含 avatar 窗启动补帧）：按推送序（cowork 在前、CLI 按注册序）
        if (prev.length === 0) return list.map((t) => t.sessionId);
        const changedSet = new Set(changed);
        const rest = prev.filter((id) => !changedSet.has(id) && (sigs.has(id) || isProtectedStackKey(id)));
        // changed 反转后前置：最后变化者（最新进展）落在最前
        return [...changed.slice().reverse(), ...rest];
      });
    } else {
      // 无变化仅剔除已消失的卡（会话结束/CLI Stop；播报卡键放过）
      setTaskOrder((prev) => prev.filter((id) => sigs.has(id) || isProtectedStackKey(id)));
    }
  }, []);

  // 叠层点击轮换置前：点正前卡=按顺序下一张置前（原正前卡移到队尾）；点后卡
  // 露边=该卡直接置前
  const handleTaskCardClick = useCallback((sessionId: string) => {
    setTaskOrder((prev) => {
      if (prev.length <= 1) return prev;
      if (prev[0] === sessionId) return [...prev.slice(1), sessionId];
      return [sessionId, ...prev.filter((id) => id !== sessionId)];
    });
  }, []);

  // 任务输入条：打开时主进程临时切 focusable + focus；关闭（提交/Esc/失焦/主进程
  // blur 兜底 onInputClosed）恢复不可聚焦。notifyMain=false 供主进程侧已收尾时静默关闭。
  const closeTaskInput = useCallback((notifyMain: boolean = true) => {
    setTaskInputOpen(false);
    setTaskInputValue('');
    if (notifyMain) requestInputFocus(false);
  }, []);
  const openTaskInput = useCallback(() => {
    setTaskInputOpen(true);
    requestInputFocus(true);
  }, []);
  const submitTaskInput = useCallback(() => {
    const text = taskInputValue.trim();
    if (text) quickAction('submitTask', { text });
    closeTaskInput();
  }, [taskInputValue, closeTaskInput]);
  // 输入条渲染后聚焦：主进程 focusable 切换经 IPC 异步生效，稍等再抢 DOM 焦点
  useEffect(() => {
    if (!taskInputOpen) return;
    const t = window.setTimeout(() => taskInputRef.current?.focus(), 100);
    return () => window.clearTimeout(t);
  }, [taskInputOpen]);
  // 流式开始后隐藏输入入口（已有任务执行中不发起新任务）
  useEffect(() => {
    if (voiceState.isStreaming && taskInputOpen) closeTaskInput();
  }, [voiceState.isStreaming, taskInputOpen, closeTaskInput]);

  // 语音模式开关 ↔ 常驻播报卡入栈/出栈：开启置前（活动语音 UI），关闭移除
  //（叠层其余卡不受影响；后续层级随全局播报到达置前/点击轮换）
  useEffect(() => {
    setTaskOrder((prev) => {
      if (voiceState.voiceModeEnabled) {
        return prev.includes(BROADCAST_CARD_KEY) ? prev : [BROADCAST_CARD_KEY, ...prev];
      }
      return prev.filter((id) => id !== BROADCAST_CARD_KEY);
    });
  }, [voiceState.voiceModeEnabled]);

  // 文案表（lang 切换取对应语言对象，S 引用随 lang 稳定）
  const S = avatarStrings[lang];
  // UI 样式集（theme 切换取对应调色板：卡片/语音条/输入条/快捷键）
  const U = buildAvatarUiStyles(theme);
  // CLI 工具状态文案（hook 驱动，「工具名+状态」）：Pre=执行中 / Post=完成 /
  // PostFailure=失败；工具事件不再 TTS 播报，任务卡行2 与播报框第二行共用此文案
  const cliToolStatusText = useCallback((task: AvatarTaskEntry): string => {
    const tool = task.toolName ?? '';
    if (task.toolStatus === 'done') return S.toolStatusDone(tool);
    if (task.toolStatus === 'failed') return S.toolStatusFailed(tool);
    return S.toolStatusRunning(tool);
  }, [S]);
  // 播报框第二行数据源：多 CLI 会话并存取最新工具事件的一条（toolUpdatedAt 最新）
  const latestCliToolTask = useMemo(() => {
    let best: AvatarTaskEntry | null = null;
    for (const t of tasks) {
      if (t.kind !== 'cli' || !t.toolName || !t.toolUpdatedAt) continue;
      if (!best || (t.toolUpdatedAt ?? 0) > (best.toolUpdatedAt ?? 0)) best = t;
    }
    return best;
  }, [tasks]);
  const cliToolLine = latestCliToolTask ? cliToolStatusText(latestCliToolTask) : null;
  // 任务卡片行2 文案：自己的播报（有归属 avatar:speak）> 当前步骤（CLI 卡带状态
  // 的「工具名+状态」，cowork 卡工具名/进行中）。全局（无归属）播报只在独立播报
  // 框显示，不上任务卡行2（CLI 卡不再被语音速答文本占用）
  const taskStepText = useCallback((task: AvatarTaskEntry) => {
    const own = cardTexts[task.sessionId];
    if (own) return own;
    if (task.kind === 'cli' && task.toolName && task.toolStatus) return cliToolStatusText(task);
    if (task.toolName) return S.taskStepRunning(task.toolName);
    return S.taskStepInProgress;
  }, [cardTexts, S, cliToolStatusText]);

  // BVH 注册表（主进程动态列表 IPC 拉取）：启动加载 + 用户动作目录增删热刷新；
  // 列表变化清空洗牌队列重新入列，避免播到已删除的动作
  useEffect(() => {
    let alive = true;
    const reload = () => {
      listBvhMotions().then((motions) => {
        if (!alive || !Array.isArray(motions)) return;
        bvhMotionsRef.current = motions;
        idleQueueRef.current = [];
      }).catch(() => { /* 拉取失败保持现状 */ });
    };
    reload();
    onBvhListChanged(reload);
    return () => { alive = false; };
  }, []);

  // Initialize IPC listeners + renderer manager on mount.
  useEffect(() => {
    initAvatarIpc();
    onSpeak(handleSpeak);
    onStopSpeak(handleStopSpeak);
    onSetState(handleSetState);
    onSwitchModel(handleSwitchModel);
    onSwitchRenderer(handleSwitchRenderer);
    onSwitchPet(handleSwitchPet);
    onPlayGesture(handlePlayGesture);
    // 播报中迟到的 actions 补投（chat 模式流式：reply 闭合先起播，actions 后到）：
    // 表情/手势仅播报中生效（防静默期凭空做表情）；全身动作无条件播——短回复
    // 跳舞请求 actions 晚到时语音可能已收尾，动作意图仍应执行
    onApplyActions((payload: { actions: AvatarSpeakPayload['actions'] }) => {
      if (!payload?.actions) return;
      const motionId = String((payload.actions as any).motion || '');
      const hasMotion = Boolean(motionId) && motionId !== 'none';
      if (!hasMotion && !isSpeakingRef.current) return;
      stateMachineRef.current.applyActions(payload.actions);
      const motionEntry = hasMotion
        ? bvhMotionsRef.current.find((m) => m.id === motionId || m.file === motionId) ?? null
        : null;
      if (motionEntry) {
        void playMotionWithAutoStopRef.current(motionEntry.path, 12000, { source: 'manual' });
      }
    });
    onPlayBvhDance(handlePlayBvhDance);
    onStopBvhDance(handleStopBvhDance);
    onAvatarConfigChanged(handleConfigChanged);
    onRenderTuning(handleRenderTuning);
    // 主题随主窗（app:theme 全窗广播）：UI 配色实时切换
    onTheme((t) => {
      setTheme(t === 'light' ? 'light' : 'dark');
    });
    onVoiceState((payload) => {
      setVoiceState({
        voiceModeEnabled: Boolean(payload?.voiceModeEnabled),
        isInCall: Boolean(payload?.isInCall),
        isStreaming: Boolean(payload?.isStreaming),
        isRecording: Boolean(payload?.isRecording),
        isMeetingActive: Boolean(payload?.isMeetingActive),
        voiceInteractionMode: payload?.voiceInteractionMode === 'agent' ? 'agent' : 'chat',
        agentName: typeof payload?.agentName === 'string' && payload.agentName.trim() ? payload.agentName.trim() : '小赖',
      });
    });
    // 语音输入会话事件（voiceInputManager 咽喉点分流到 avatar 路径）：
    // visible=true 起会话（kind 区分普通/会议）、false 收起；text=partial 实时刷新；
    // phase=rewriting 收尾改写。非会话期的迟到事件忽略（防跨路径残留）。
    onVoiceInput((payload: AvatarVoiceInputPayload) => {
      if (payload?.visible === false) {
        setVoiceInput((v) => ({ ...v, active: false, text: '' }));
        return;
      }
      if (payload?.visible === true) {
        setVoiceInput({ active: true, kind: payload.kind === 'meeting' ? 'meeting' : 'voice', text: '', phase: 'recording' });
        return;
      }
      if (typeof payload?.text === 'string') {
        setVoiceInput((v) => (v.active ? { ...v, text: payload.text as string } : v));
        return;
      }
      if (payload?.phase) {
        setVoiceInput((v) => (v.active ? { ...v, phase: payload.phase === 'rewriting' ? 'rewriting' : 'recording' } : v));
      }
    });
    // 头顶任务面板：推送订阅 + 启动拉取补帧（avatar 窗晚于首个推送时）
    onTaskStatus(handleTaskStatus);
    getTaskStatus().then((payload) => {
      if (payload?.tasks) handleTaskStatus(payload);
    }).catch(() => { /* 拉取失败保持空态 */ });
    // 模型渲染区缩放（setScale 下发）：container 尺寸随动，模型视觉大小不变
    onContentScale((scale) => {
      const n = Number(scale);
      if (n > 0) setContentScale(n);
    });
    // 输入条打开期间窗口失焦（主进程 blur 兜底）：静默关闭输入条
    onInputClosed(() => closeTaskInput(false));
    onVoiceActivity(() => {
      setState('listening');
      // 用户开口：打断进行中的 BVH 动作，恢复状态机表情驱动
      interruptBvhAndResetIdle();
    });

    onShow(() => {
      // 恢复渲染循环（onHide 时已暂停）
      managerRef.current?.resume();
      setState('listening');
      setTimeout(() => setState('idle'), 3000);
      resetIdleTimer();
      // 显示补拉任务列表：隐藏期间 avatar:taskStatus 推送被主进程 isAvatarVisible
      // 门控丢弃（如 Stop 删卡时窗口隐藏、随后播报才唤起显示），列表会停留在
      // 旧状态——补拉一次自愈（与启动补帧同一入口）
      getTaskStatus().then((payload) => {
        if (payload?.tasks) handleTaskStatus(payload);
      }).catch(() => { /* 拉取失败保持现状 */ });
    });
    onHide(() => {
      // 暂停渲染循环：窗口已不可见，满帧渲染是纯 CPU/GPU 浪费
      managerRef.current?.pause();
      // Clear idle timer to prevent double-hide.
      if (idleTimerRef.current) { clearTimeout(idleTimerRef.current); idleTimerRef.current = null; }
      if (idleMotionTimerRef.current) { clearTimeout(idleMotionTimerRef.current); idleMotionTimerRef.current = null; }
      stopBvhMotion();
      stopAudio();
      // 隐藏窗口同样清空播报队列并结算当前段（stopAudio 摘掉 onended，需兜底解锁 drain 协程）
      speakQueueRef.current = [];
      settleSegment();
      setDisplayText(null);
      setCardTexts({});
      activeCardKeyRef.current = null;
      // Wave goodbye then the window will be hidden by IPC after gesture.
      const sm = stateMachineRef.current;
      sm.playGesture('wave' as any);
      setState('happy');
      setTimeout(() => { setState('idle'); }, 2500);
    });

    return () => {
      // Remove all IPC listeners so React StrictMode remount doesn't duplicate them.
      cleanupAvatarIpc();
      stopAudio();
      if (idleMotionTimerRef.current) { clearTimeout(idleMotionTimerRef.current); idleMotionTimerRef.current = null; }
      stopBvhMotion();
      if (hideBubbleTimerRef.current) {
        clearTimeout(hideBubbleTimerRef.current);
      }
      if (hoverHideTimerRef.current) {
        clearTimeout(hoverHideTimerRef.current);
        hoverHideTimerRef.current = null;
      }
    };
  }, [handleSpeak, handleStopSpeak, handleSetState, handleSwitchModel, handleSwitchRenderer, handleSwitchPet, handlePlayGesture, handlePlayBvhDance, handleStopBvhDance, handleConfigChanged, handleRenderTuning, handleTaskStatus, closeTaskInput, setState, stopAudio, stopBvhMotion, interruptBvhAndResetIdle, resetIdleTimer]);

  // Create renderer manager once the container is mounted.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const manager = new AvatarRendererManager(container, stateMachineRef.current);
    managerRef.current = manager;
    // 窗口加载时可能仍处于隐藏态（show:false 创建）：先暂停，待 avatar:show 再恢复
    if (document.hidden) manager.pause();

    // Lazy-register VRM factory so three.js is only loaded in VRM mode.
    manager.setVrmRendererFactory(async () => {
      const { VRMRenderer } = await import('./renderers/VRMRenderer');
      return new VRMRenderer();
    });
    // 卡通宠物（Codex v2 Sprite 图集，DOM/CSS 精灵帧）：pet 模式才动态加载
    manager.setPetRendererFactory(async () => {
      const { PetRenderer } = await import('./renderers/PetRenderer');
      return new PetRenderer();
    });

    let cancelled = false;

    // Load config, then init the configured renderer (VRM 默认/宠物) and load its model.
    getAvatarConfig().then(async (config: any) => {
      console.log("[Avatar] init: config received", JSON.stringify(config));
      if (cancelled) return;
      setLang(config?.language === 'en' ? 'en' : 'zh');
      setTheme(config?.theme === 'light' ? 'light' : 'dark');
      const cfgScale = Number(config?.scale);
      if (cfgScale > 0) setContentScale(cfgScale);
      idleRandomBvhRef.current = Boolean(config?.idleRandomBvh);
      autoHideEnabledRef.current = config?.autoHideEnabled !== false;
      // 播报肢体动作档位（默认 subtle；非法值回落 subtle）
      const gestureLevel: SpeechGestureLevel =
        config?.speechGesture === 'off' || config?.speechGesture === 'expressive' ? config.speechGesture : 'subtle';
      speechGestureRef.current = gestureLevel;
      stateMachineRef.current.setSpeechGestureLevel(gestureLevel);
      const cfgTimeout = Number(config?.autoHideTimeoutMs);
      if (cfgTimeout > 0) autoHideTimeoutMsRef.current = cfgTimeout;
      let rendererId: 'vrm' | 'pet' = config?.rendererId === 'pet' ? 'pet' : 'vrm';
      let result = await manager.init(rendererId);
      if (!result.ok && rendererId === 'vrm') {
        // VRM 初始化失败（three.js 加载失败等）回退宠物渲染器，窗口不留空白
        console.warn('[Avatar] VRM init failed, falling back to pet renderer:', result.error);
        rendererId = 'pet';
        result = await manager.init('pet');
      }
      console.log("[Avatar] init: manager.init result ok=" + result.ok);
      if (cancelled) return;
      if (result.ok) {
        // 持久化的渲染降载参数（测试VRM弹窗写入）：随窗口启动一并生效
        const rt = config?.renderTuning;
        if (rt) {
          manager.setRenderTuning({
            fps: Number(rt.fps) > 0 ? Number(rt.fps) : undefined,
            pixelRatio: Number(rt.pixelRatio) > 0 ? Number(rt.pixelRatio) : undefined,
            antialias: typeof rt.antialias === 'boolean' ? rt.antialias : undefined,
          });
        }
        if (manager.getCurrentId() === 'pet') {
          // 宠物模式：加载选中宠物图集（petId 缺失/失效回退第一只）
          await loadPetSheet(config?.petId);
        } else {
          // 未配置模型时自动加载第一个可用模型；旧扁平持久化路径经 basename
          // 重匹配自愈到目录化路径；已配置但文件已不存在（模型被删除/重命名）
          // 时同样回退第一个并回写配置自愈——否则请求命中 dev server 的
          // index.html 回退，GLTFLoader 解析 HTML 报 "Unexpected token '<'" 错误。
          try {
            const models = await listVrmModels();
            const hit = matchVrmModel(models, config?.vrmModelPath) ?? models[0] ?? null;
            const modelPath = hit ? hit.staticPath : null;
            if (modelPath && modelPath !== config?.vrmModelPath) {
              try { await setVrmModel(modelPath); } catch (e) {
                console.warn('[Avatar] Failed to persist resolved VRM model:', e);
              }
            }
            if (modelPath) {
              // 用户模型（user-vrm:// 标记）经 IPC 取二进制 parse 加载
              const source = await resolveVrmLoad(modelPath);
              if (source) await manager.switchModel(source.modelPath, source.data);
              else console.warn('[Avatar] VRM model unreadable:', modelPath);
            } else {
              console.warn('[Avatar] No VRM models available');
            }
          } catch (err) {
            console.error('[Avatar] initial model load failed:', err);
          }
        }
      }
      // 启动空闲随机动作调度（开关开时 2-5s 后起播，站立不动则内部直接跳过）
      resetIdleTimerRef.current?.();
    });

    return () => {
      cancelled = true;
      manager.dispose();
      managerRef.current = null;
    };
  }, [loadPetSheet]);

  // Mouse interaction: drag + context menu.
  const dragStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const isDraggingRef = useRef<boolean>(false);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button === 0) {
        dragStartPosRef.current = { x: e.screenX, y: e.screenY };
        isDraggingRef.current = false;
        startDrag();
      } else if (e.button === 2) {
        e.preventDefault();
        requestContextMenu(e.clientX, e.clientY);
      }
    },
    []
  );

  // 穿透命中检测：命中 .avatar-hit 标记区域（模型渲染区/任务卡片/输入条/待机条）时
  // 切回鼠标接收（可交互可拖拽），移到透明区恢复穿透（点击落到下层应用）。
  // 仅命中状态翻转时发 IPC；forward:true 下穿透态 mousemove 仍派发，检测持续可用。
  // 命中判定用 Element 而非 HTMLElement：按钮内图标是 <svg>（SVGElement 不是
  // HTMLElement 子类），旧写法悬停图标上会误判未命中 → 语音条闪烁 + 穿透误切。
  const updateHitTest = useCallback((clientX: number, clientY: number) => {
    const el = document.elementFromPoint(clientX, clientY);
    const hit = Boolean(el instanceof Element && el.closest('.avatar-hit'));
    if (hit !== hitTestRef.current) {
      hitTestRef.current = hit;
      setMousePassthrough(!hit);
    }
    // 粘性 hover：命中立即唤出随悬停 UI；离开延迟收起（穿透 IPC 保持即时翻转，
    // 只影响透明区点击落点，边缘 1-2px 瞬时切换无感知）
    if (hit) {
      if (hoverHideTimerRef.current) {
        clearTimeout(hoverHideTimerRef.current);
        hoverHideTimerRef.current = null;
      }
      setHoverActive(true);
    } else if (!hoverHideTimerRef.current) {
      hoverHideTimerRef.current = window.setTimeout(() => {
        hoverHideTimerRef.current = null;
        setHoverActive(false);
      }, 250);
    }
  }, []);

  // 鼠标整窗离场：恢复穿透期望态并收起悬停 UI（下次入场重新检测；离场立即收起不走粘性延迟）
  const handleRootMouseLeave = useCallback(() => {
    if (hoverHideTimerRef.current) {
      clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
    if (hitTestRef.current) {
      hitTestRef.current = false;
      setMousePassthrough(true);
    }
    setHoverActive(false);
  }, []);

  // 光标离窗兜底（主进程接收态轮询 avatar:mouseExited）：穿透 forward 模式不派发
  // mouseleave，鼠标出窗后渲染层收不到任何事件（悬停 UI 残留的根因），复用整窗
  // 离场处理收起随悬停 UI 并恢复穿透期望态
  useEffect(() => {
    onMouseExited(handleRootMouseLeave);
  }, [handleRootMouseLeave]);

  // 输入链路自愈数据面（模式2「Chromium 内部丢按键」）：capture 阶段确认任何送达的
  // 按键事件（mousedown/mouseup/contextmenu 全量，早于任何 stopPropagation/React
  // 合成层），主进程与 WndProc 钩子对照——native 有而这里无 = 按键被丢，分档救治；
  // 30s 存活心跳（JS 冻结时断流，主进程 reload 自愈）
  useEffect(() => {
    const ack = () => buttonAck();
    window.addEventListener('mousedown', ack, { capture: true });
    window.addEventListener('mouseup', ack, { capture: true });
    window.addEventListener('contextmenu', ack, { capture: true });
    const hb = window.setInterval(() => heartbeat(), 30_000);
    return () => {
      window.removeEventListener('mousedown', ack, { capture: true });
      window.removeEventListener('mouseup', ack, { capture: true });
      window.removeEventListener('contextmenu', ack, { capture: true });
      window.clearInterval(hb);
    };
  }, []);

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      // 拖拽窗口（按键按住）时不做命中切换，避免拖动经过时按钮闪烁
      if (!(e.buttons & 1)) {
        updateHitTest(e.clientX, e.clientY);
      }
      // 模式2取证（OS 按键位按下而本页从未收到 mousedown）：鼠标捕获语义下外部
      // 应用按住拖入本窗不会派发 buttons≠0 的 move，出现即说明按键在本窗被按下
      // 却被 Chromium 丢弃——按住 ≥4s 持续命中可交互区即上报主进程分档救治
      if (e.buttons & 1 && hitTestRef.current && !dragStartPosRef.current) {
        if (foreignHoldSinceRef.current === null) {
          foreignHoldSinceRef.current = e.timeStamp;
        } else if (e.timeStamp - foreignHoldSinceRef.current > 4000) {
          foreignHoldSinceRef.current = null;
          notifyInputStuck();
        }
      } else {
        foreignHoldSinceRef.current = null;
      }
      if (dragStartPosRef.current && e.buttons & 1) {
        const dx = e.screenX - dragStartPosRef.current.x;
        const dy = e.screenY - dragStartPosRef.current.y;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
          isDraggingRef.current = true;
          dragMove(dx, dy);
        }
      }
    },
    [updateHitTest]
  );

  // --- 点击交互（按部位反馈）：head=开心表情/撩头发，torso=挥手，legs=看鞋 ---
  const lastClickAtRef = useRef(0);
  const handleClickInteraction = useCallback(
    (clientX: number, clientY: number) => {
      const now = performance.now();
      if (now - lastClickAtRef.current < 1500) return; // 节流防连点
      const container = containerRef.current;
      const manager = managerRef.current;
      if (!container || !manager) return;
      const rect = container.getBoundingClientRect();
      const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
      const part = manager.pickBodyPart(ndcX, ndcY);
      if (!part) return; // 点空白：无反应（idle 计时已在 mouseUp 侧重置）
      lastClickAtRef.current = now;
      const sm = stateMachineRef.current;
      // 说话中降级为仅表情反馈（不打断播报、不抢 LLM 动作），2s 后归还控制
      if (isSpeakingRef.current) {
        sm.applyActions({
          blendShapes: { happy: 0.9 },
          head: { nod: false, shake: false, tilt: 0 },
          gaze: { target: 'user', intensity: 0.8 },
          gesture: 'none',
          duration: 2000,
        });
        setTimeout(() => { if (isSpeakingRef.current) sm.clearActions(); }, 2000);
        return;
      }
      // 正在播 BVH：先统一停掉再反应
      if (motionPlayingRef.current) stopBvhMotion();
      if (part === 'torso') {
        sm.playGesture('wave');
      } else if (part === 'head') {
        // 50% 概率 idle_look_around；动作可能被用户删除，缺失降级程序化 happy 反馈
        const look = Math.random() < 0.5 ? null : bvhMotionsRef.current.find((m) => m.id === 'idle_look_around');
        if (look) {
          void playMotionWithAutoStopRef.current(look.path, 6000, { source: 'manual' });
        } else {
          sm.applyActions({
            blendShapes: { happy: 0.9 },
            head: { nod: false, shake: false, tilt: 0 },
            gaze: { target: 'user', intensity: 0.8 },
            gesture: 'none',
            duration: 2000,
          });
          setTimeout(() => sm.clearActions(), 2000);
        }
      } else {
        // idle_weight_shift 可能被用户删除：缺失降级托腮思考手势
        const shift = bvhMotionsRef.current.find((m) => m.id === 'idle_weight_shift');
        if (shift) {
          void playMotionWithAutoStopRef.current(shift.path, 6000, { source: 'manual' });
        } else {
          sm.playGesture('think');
        }
      }
    },
    [stopBvhMotion]
  );

  const handleMouseUp = useCallback(
    (e: React.MouseEvent) => {
      if (e.button === 0) {
        endDrag();
        const wasDragging = isDraggingRef.current;
        dragStartPosRef.current = null;
        isDraggingRef.current = false;
        // 单击（非拖拽收尾）：重置 3min 隐藏计时并按部位反馈
        if (!wasDragging) {
          resetIdleTimerRef.current?.();
          handleClickInteraction(e.clientX, e.clientY);
        }
      }
    },
    [handleClickInteraction]
  );

  // 模型渲染区尺寸（与窗口解耦）：脚底贴窗口底边、水平居中，不随任务框宽度变化
  const modelW = Math.round(AVATAR_MODEL_BASE_W * contentScale);
  const modelH = Math.round(AVATAR_MODEL_BASE_H * contentScale);

  // 底部语音条文本：会议录音 > 智能改写 > partial 实时文本 > 请说话占位
  const voiceBarText = voiceState.isMeetingActive
    ? S.meetingRecording
    : voiceInput.phase === 'rewriting'
      ? S.rewriting
      : (voiceInput.text || S.listening);

  // 统一卡片叠层（任务会话卡 + 播报卡同栈混排）：codex 风格常显重叠
  // ——全部卡按 taskOrder 层级渲染（pos 0=正前卡全显，所有后卡统一右下错位
  // +6px/+8px 露边、半透明 0.6，不逐层级联），层级变化时 translate/zIndex 过渡
  // 产生「置前」滑动动画。正前卡右下「+N-1」徽标示意后卡数。
  // 应用内（小赖）任务是否存在：待机条（电话/纸飞机）仅随它隐藏——只有外部 CLI
  // 任务或内部任务（定时任务/IM机器人，kind:'internal'）在跑时仍显示独立
  // 按钮（CLI 卡无按钮承载；内部任务卡只有终止键无电话键）；
  // 同时是「单一播报框」开关：cowork 任务卡在场时常驻播报卡退场（任务卡的
  // 按钮组+行2 播报即当前模式的播报框），不再两框并存
  const hasCoworkTask = tasks.some((t) => !t.kind || t.kind === 'cowork');
  const orderedKeys: string[] = taskOrder.filter(
    (id) =>
      (id !== BROADCAST_CARD_KEY || !hasCoworkTask) &&
      (id === BROADCAST_CARD_KEY || tasks.some((t) => t.sessionId === id))
  );
  // 兜底：order 未覆盖的卡（理论不出现）追加队尾防丢卡
  for (const t of tasks) {
    if (!orderedKeys.includes(t.sessionId)) orderedKeys.push(t.sessionId);
  }
  const totalCards = orderedKeys.length;
  // 单一播报框的粘性文本卫生：会话模式切换 / cowork 任务启动（false→true 沿）时
  // 清上一模式的全局播报残留（切到什么模式就只看这个模式的播报）。任务结束播报
  // 卡回归时不清——保留任务期间到达的全局播报（如收尾话术）与紧随的新播报
  const prevHasCoworkTaskRef = useRef(false);
  useEffect(() => {
    if (hasCoworkTask && !prevHasCoworkTaskRef.current) {
      setVoiceLastText(null);
    }
    prevHasCoworkTaskRef.current = hasCoworkTask;
  }, [hasCoworkTask]);
  useEffect(() => {
    setVoiceLastText(null);
  }, [voiceState.voiceInteractionMode]);

  const renderTaskCard = (task: AvatarTaskEntry, pos: number) => {
    const n = totalCards;
    const isFront = pos === 0;
    const stepText = taskStepText(task);
    return (
    <div
      key={task.sessionId}
      className="avatar-hit avatar-fade"
      style={{
        ...U.card,
        position: 'absolute',
        top: 0,
        left: 0,
        transform: `translate(${pos > 0 ? STACK_OFFSET_X : 0}px, ${pos > 0 ? STACK_OFFSET_Y : 0}px)`,
        zIndex: n - pos,
        opacity: isFront ? 1 : 0.6,
        transition: 'transform .25s ease, opacity .25s ease',
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        handleTaskCardClick(task.sessionId);
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ flex: 1, minWidth: 0, fontSize: '12px', lineHeight: '16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {task.title}
        </div>
        {/* 按钮组按来源：小赖主窗任务（!kind/'cowork'）电话+终止两键；内部任务（'internal'
            = 定时任务/IM机器人）只终止键（语音通话管线在主窗会话上）；外部
            CLI（kind:'cli'）无键 */}
        {(!task.kind || task.kind === 'cowork' || task.kind === 'internal') && (
          <>
            {(!task.kind || task.kind === 'cowork') && (
              <button
                type="button"
                className="avatar-quick-btn"
                style={{ ...U.quickBtn, ...(voiceState.isInCall ? quickBtnRed : quickBtnGreen) }}
                title={voiceState.isInCall ? S.stopVoice : S.startVoice}
                onClick={(e) => {
                  e.stopPropagation();
                  quickAction(voiceState.isInCall ? 'endCall' : 'startCall');
                }}
              >
                {voiceState.isInCall ? <PhoneIcon slash /> : <PhoneIcon />}
              </button>
            )}
            <button
              type="button"
              className="avatar-quick-btn"
              style={{ ...U.quickBtn, ...quickBtnRed }}
              title={S.stopTask}
              onClick={(e) => {
                e.stopPropagation();
                quickAction('stopTask', { sessionId: task.sessionId });
              }}
            >
              <StopIcon />
            </button>
          </>
        )}
      </div>
      <div key={stepText} className="avatar-fade" style={{ marginTop: 2, fontSize: '11px', lineHeight: '15px', color: U.subText, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {stepText}
      </div>
      {isFront && n > 1 && (
        <div
          className="avatar-fade"
          style={{
            position: 'absolute',
            right: -6,
            bottom: -6,
            padding: '1px 6px',
            borderRadius: 999,
            background: 'rgba(214, 69, 65, 0.92)',
            color: '#F0F0F5',
            fontSize: '10px',
            lineHeight: '14px',
            zIndex: 3,
            pointerEvents: 'none',
          }}
        >
          +{n - 1}
        </div>
      )}
    </div>
    );
  };

  // 语音模式常驻播报卡（与任务卡同栈同形态混排，同错位/透明度/点击轮换）：
  // 行1 标题=角色名·会话模式（agentName/voiceInteractionMode 随 voiceState 载荷），
  // 行2=CLI 工具名+状态（hook 驱动实时刷新，CLI 任务 Stop 删卡后回落）＞ 最近一次
  // 全局播报（粘性——打断/播完都不清，仅下段覆写）＞ 占位。右侧电话=开/停语音
  // 通话，流式中追加终止任务键。
  const renderBroadcastCard = (pos: number) => {
    const isFront = pos === 0;
    const title = `${voiceState.agentName}·${voiceState.voiceInteractionMode === 'agent' ? S.agentModeLabel : S.chatModeLabel}`;
    const text = cliToolLine ?? voiceLastText ?? S.voiceBoxPlaceholder;
    return (
      <div
        key={BROADCAST_CARD_KEY}
        className="avatar-hit avatar-fade"
        style={{
          ...U.card,
          position: 'absolute',
          top: 0,
          left: 0,
          transform: `translate(${pos > 0 ? STACK_OFFSET_X : 0}px, ${pos > 0 ? STACK_OFFSET_Y : 0}px)`,
          zIndex: totalCards - pos,
          opacity: isFront ? 1 : 0.6,
          transition: 'transform .25s ease, opacity .25s ease',
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onMouseUp={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          handleTaskCardClick(BROADCAST_CARD_KEY);
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div style={{ flex: 1, minWidth: 0, fontSize: '12px', lineHeight: '16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {title}
          </div>
          <button
            type="button"
            className="avatar-quick-btn"
            style={{ ...U.quickBtn, ...(voiceState.isInCall ? quickBtnRed : quickBtnGreen) }}
            title={voiceState.isInCall ? S.stopVoice : S.startVoice}
            onClick={(e) => {
              e.stopPropagation();
              quickAction(voiceState.isInCall ? 'endCall' : 'startCall');
            }}
          >
            {voiceState.isInCall ? <PhoneIcon slash /> : <PhoneIcon />}
          </button>
          {voiceState.isStreaming && (
            <button
              type="button"
              className="avatar-quick-btn"
              style={{ ...U.quickBtn, ...quickBtnRed }}
              title={S.stopTask}
              onClick={(e) => {
                e.stopPropagation();
                quickAction('stopTask');
              }}
            >
              <StopIcon />
            </button>
          )}
        </div>
        <div key={text} className="avatar-fade" style={{ marginTop: 2, fontSize: '11px', lineHeight: '15px', color: (cliToolLine || voiceLastText) ? U.broadcastText : U.broadcastPlaceholder, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {text}
        </div>
        {isFront && totalCards > 1 && (
          <div
            className="avatar-fade"
            style={{
              position: 'absolute',
              right: -6,
              bottom: -6,
              padding: '1px 6px',
              borderRadius: 999,
              background: 'rgba(214, 69, 65, 0.92)',
              color: '#F0F0F5',
              fontSize: '10px',
              lineHeight: '14px',
              zIndex: 3,
              pointerEvents: 'none',
            }}
          >
            +{totalCards - 1}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        cursor: 'grab',
        userSelect: 'none',
        position: 'relative',
      }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleRootMouseLeave}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* 隐藏字幕滚动条（inline style 无法表达 ::-webkit-scrollbar） */}
      <style>{'.avatar-subtitle::-webkit-scrollbar{display:none}.avatar-quick-btn:hover{filter:brightness(1.18)}.avatar-fade{animation:avatarFadeIn .18s ease}@keyframes avatarFadeIn{from{opacity:0}to{opacity:1}}'}</style>
      {/* Renderer mount point (VRM)：绝对定位底部居中定值尺寸（窗口加宽只承载头顶任务面板） */}
      <div
        ref={containerRef}
        className="avatar-hit"
        style={{
          position: 'absolute',
          bottom: 0,
          left: '50%',
          transform: 'translateX(-50%)',
          width: modelW,
          height: modelH,
        }}
      />

      {/* 头顶任务面板：固定宽度 216（不随模型缩放；窗口宽下限 240 承载）。
          容器 pointerEvents:none（不挡透明区穿透），可交互子元素自带 auto + .avatar-hit。
          任务框常显；无任务播报退化为单行气泡（播完 2s 淡出）；待机条悬停才出现。 */}
      <div
        style={{
          position: 'absolute',
          top: 8,
          left: 0,
          right: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 6,
          pointerEvents: 'none',
        }}
      >
        {/* 任务输入条（纸飞机点开；流式中不显示）。Enter 提交经主进程转发主页执行，
            Esc/失焦/窗口 blur 兜底关闭。 */}
        {taskInputOpen && !voiceState.isStreaming && (
          <div
            className="avatar-hit avatar-fade"
            style={U.inputBar}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={taskInputRef}
              style={U.input}
              value={taskInputValue}
              placeholder={S.taskInputPlaceholder}
              onChange={(e) => setTaskInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submitTaskInput();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  closeTaskInput();
                }
              }}
              onBlur={() => closeTaskInput()}
            />
            <button
              type="button"
              className="avatar-quick-btn"
              style={{ ...U.quickBtn, ...quickBtnGreen }}
              title={S.taskSubmit}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                submitTaskInput();
              }}
            >
              <PaperPlaneIcon />
            </button>
          </div>
        )}

        {/* 统一卡片叠层（任务会话卡 + 播报卡同形态混排，左侧色条区分
            类型，点击顺序置前）；无卡且语音模式关时播报退化为单行气泡 */}
        {totalCards > 0 ? (
          <div style={{ position: 'relative', width: TASK_PANEL_WIDTH, height: TASK_CARD_HEIGHT + (totalCards > 1 ? STACK_OFFSET_Y : 0) }}>
            {orderedKeys.map((key, pos) => {
              if (key === BROADCAST_CARD_KEY) return renderBroadcastCard(pos);
              const task = tasks.find((t) => t.sessionId === key);
              if (task) return renderTaskCard(task, pos);
              return null;
            })}
          </div>
        ) : displayText !== null && !voiceState.voiceModeEnabled && (
          <div className="avatar-subtitle avatar-fade" style={U.bubble}>{displayText}</div>
        )}

        {/* 无小赖任务待机条（悬停出现）：电话开/停语音 + 纸飞机发起新任务（流式中变
            终止）。语音模式开启时常驻播报卡已带等价按钮，独立待机条隐藏；仅应用内
            cowork 任务运行时也隐藏（按钮已在任务卡右侧）；CLI/定时任务运行时仍独立
            显示 */}
        {!voiceState.voiceModeEnabled && !hasCoworkTask && displayText === null && hoverActive && (
          <div
            className="avatar-hit avatar-fade"
            style={U.standby}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="avatar-quick-btn"
              style={{ ...U.quickBtn, ...(voiceState.isInCall ? quickBtnRed : quickBtnGreen) }}
              title={voiceState.isInCall ? S.stopVoice : S.startVoice}
              onClick={() => quickAction(voiceState.isInCall ? 'endCall' : 'startCall')}
            >
              {voiceState.isInCall ? <PhoneIcon slash /> : <PhoneIcon />}
            </button>
            <button
              type="button"
              className="avatar-quick-btn"
              style={{ ...U.quickBtn, ...(voiceState.isStreaming ? quickBtnRed : null) }}
              title={voiceState.isStreaming ? S.terminateRunning : S.startNewTask}
              onClick={() => {
                if (voiceState.isStreaming) quickAction('stopTask');
                else openTaskInput();
              }}
            >
              {voiceState.isStreaming ? <StopIcon /> : <PaperPlaneIcon />}
            </button>
          </div>
        )}
      </div>

      {/* 底部语音条：空闲五键（语音输入/会议模式开停 + 便签/剪贴板历史/功能列表
          效率面板，均与全局快捷键同源——点击经 avatar:quickAction → 主进程直调）。
          会话中常显（partial/请说话/改写中/会议录音），空闲随悬停出现；开启虚拟
          形象后语音 UI 不再弹浮层（voiceInputManager 双路径咽喉点分流）。 */}
      {(hoverActive || voiceState.isRecording || voiceState.isMeetingActive) && (
        <div
          className="avatar-hit avatar-fade"
          style={{
            position: 'absolute',
            bottom: 8,
            left: '50%',
            transform: 'translateX(-50%)',
            maxWidth: TASK_PANEL_WIDTH,
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 8px',
            background: U.voiceBarBackground,
            borderRadius: '999px',
            boxShadow: '0 2px 8px rgba(0, 0, 0, 0.25)',
            pointerEvents: 'auto',
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {(voiceState.isRecording || voiceState.isMeetingActive) && (
            <div
              style={{
                flex: 1,
                minWidth: 0,
                maxHeight: 36,
                overflow: 'hidden',
                fontSize: '11px',
                lineHeight: '15px',
                color: U.voiceBarText,
                whiteSpace: 'nowrap',
                textOverflow: 'ellipsis',
              }}
            >
              {voiceBarText}
            </div>
          )}
          {/* 互斥双态：空闲=绿 Mic+Meeting 双键；开启其中一个时另一个隐藏、激活键变
              红色方块停止键（与浮层结束按钮同语义）。智能改写中（voice 输入
              finalizing，isRecording 仍 true）隐藏停止键只留文本——主进程对
              finalizing 的 toggle 是刻意 no-op，不给可点却无效的按钮。 */}
          {!voiceState.isRecording && !voiceState.isMeetingActive && (
            <>
              <button
                type="button"
                className="avatar-quick-btn"
                style={{ ...U.quickBtn, ...quickBtnGreen }}
                title={S.startVoiceInput}
                onClick={() => quickAction('toggleVoiceInput')}
              >
                <MicIcon />
              </button>
              <button
                type="button"
                className="avatar-quick-btn"
                style={{ ...U.quickBtn, ...quickBtnGreen }}
                title={S.startMeeting}
                onClick={() => quickAction('toggleMeeting')}
              >
                <MeetingIcon />
              </button>
              <button
                type="button"
                className="avatar-quick-btn"
                style={U.quickBtn}
                title={S.openNote}
                onClick={() => quickAction('openNote')}
              >
                <NoteIcon />
              </button>
              <button
                type="button"
                className="avatar-quick-btn"
                style={U.quickBtn}
                title={S.openClipboard}
                onClick={() => quickAction('openClipboard')}
              >
                <ClipboardIcon />
              </button>
              <button
                type="button"
                className="avatar-quick-btn"
                style={U.quickBtn}
                title={S.openHub}
                onClick={() => quickAction('openHub')}
              >
                <HubIcon />
              </button>
            </>
          )}
          {voiceState.isRecording && voiceInput.phase !== 'rewriting' && (
            <button
              type="button"
              className="avatar-quick-btn"
              style={{ ...U.quickBtn, ...quickBtnRed }}
              title={S.stopVoiceInput}
              onClick={() => quickAction('toggleVoiceInput')}
            >
              <StopIcon />
            </button>
          )}
          {voiceState.isMeetingActive && (
            <button
              type="button"
              className="avatar-quick-btn"
              style={{ ...U.quickBtn, ...quickBtnRed }}
              title={S.stopMeeting}
              onClick={() => quickAction('toggleMeeting')}
            >
              <StopIcon />
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default AvatarApp;
