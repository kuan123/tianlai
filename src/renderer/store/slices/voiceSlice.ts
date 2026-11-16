import { createSlice, PayloadAction } from '@reduxjs/toolkit';

export interface VoiceSegment {
  messageId: string | null;
  kind: 'reply' | 'notify' | 'confirm' | 'close';
  text: string;
}

export interface VoiceConfirmRequest {
  sessionId: string;
  messageId: string | null;
  text: string;
  requestId: string;
}

interface VoiceState {
  isSpeaking: boolean;
  currentSegment: VoiceSegment | null;
  pendingConfirm: VoiceConfirmRequest | null;
  isCloseRequested: boolean;
  voiceModeEnabled: boolean;

  // 通话相关状态
  isInCall: boolean;
  recordingStatus: 'idle' | 'recording';
  asrStatus: 'idle' | 'recognizing';
  currentTranscript: string;
  isAwaitingNextRound: boolean;
  voiceId: string;

  // 语音交互模式: chat模式(仅对话) 或 agent模式(可执行任务)
  voiceInteractionMode: 'chat' | 'agent';

  // 聆听模式相关
  listenModeEnabled: boolean;
  listenModeBuffer: string[];

  // 静默模式相关
  silentModeEnabled: boolean;

  // 睡眠模式相关（60s 无输入自动入睡，仅响应唤醒意图；私有不暴露 UI）
  sleepModeEnabled: boolean;

  // 确认态 D：唤醒后等待用户补充任务（下一句整句直接作为任务文本）
  awaitingUserTaskInput: boolean;

  // 确认态 D3：任务暂停后等待用户补充（下一句整句注入当前任务并自动继续）
  awaitingTaskSupplement: boolean;
}

const initialState: VoiceState = {
  isSpeaking: false,
  currentSegment: null,
  pendingConfirm: null,
  isCloseRequested: false,
  voiceModeEnabled: false,

  // 通话相关状态
  isInCall: false,
  recordingStatus: 'idle',
  asrStatus: 'idle',
  currentTranscript: '',
  isAwaitingNextRound: false,
  voiceId: '',

  // 语音交互模式: 默认chat模式
  voiceInteractionMode: 'chat',

  // 聆听模式相关
  listenModeEnabled: false,
  listenModeBuffer: [],

  // 静默模式相关
  silentModeEnabled: false,

  // 睡眠模式相关
  sleepModeEnabled: false,

  // 等待用户补充任务
  awaitingUserTaskInput: false,

  // 任务暂停后等待用户补充
  awaitingTaskSupplement: false,
};

const voiceSlice = createSlice({
  name: 'voice',
  initialState,
  reducers: {
    setVoiceMode(state, action: PayloadAction<boolean>) {
      state.voiceModeEnabled = action.payload;
    },

    startSpeaking(state, action: PayloadAction<VoiceSegment>) {
      state.isSpeaking = true;
      state.currentSegment = action.payload;
    },

    finishSpeaking(state) {
      state.isSpeaking = false;
      state.currentSegment = null;
    },

    requestConfirm(state, action: PayloadAction<VoiceConfirmRequest>) {
      state.pendingConfirm = action.payload;
    },

    cancelConfirm(state) {
      state.pendingConfirm = null;
    },

    confirmAnswered(state) {
      state.pendingConfirm = null;
    },

    requestClose(state, _action: PayloadAction<string>) {
      state.isCloseRequested = true;
    },

    clearCloseRequest(state) {
      state.isCloseRequested = false;
    },

    resetVoiceState(state) {
      state.isSpeaking = false;
      state.currentSegment = null;
      state.pendingConfirm = null;
      state.isCloseRequested = false;
    },

    // 通话相关 actions
    // payload = 通话进入时的交互模式（调用方从配置 voice.defaultInteractionMode 读入；
    // 未传回落 agent——与配置默认一致，语音更多用于交代任务）
    startCall(state, action: PayloadAction<'chat' | 'agent' | undefined>) {
      state.isInCall = true;
      state.recordingStatus = 'idle';
      state.asrStatus = 'idle';
      state.currentTranscript = '';
      state.isAwaitingNextRound = true;
      // 生成唯一的 voiceId，用于整通通话
      state.voiceId = `call_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      state.voiceInteractionMode = action.payload ?? 'agent';
      // 防御性清理：新通话不应携带上一通的睡眠/确认态
      state.sleepModeEnabled = false;
      state.awaitingUserTaskInput = false;
      state.awaitingTaskSupplement = false;
    },

    endCall(state) {
      state.isInCall = false;
      state.recordingStatus = 'idle';
      state.asrStatus = 'idle';
      state.currentTranscript = '';
      state.isAwaitingNextRound = false;
      // 清除模式状态
      state.listenModeEnabled = false;
      state.listenModeBuffer = [];
      state.silentModeEnabled = false;
      state.sleepModeEnabled = false;
      state.awaitingUserTaskInput = false;
      state.awaitingTaskSupplement = false;
    },

    setRecordingStatus(state, action: PayloadAction<'idle' | 'recording'>) {
      state.recordingStatus = action.payload;
    },

    setAsrStatus(state, action: PayloadAction<'idle' | 'recognizing'>) {
      state.asrStatus = action.payload;
    },

    updateTranscript(state, action: PayloadAction<string>) {
      state.currentTranscript = action.payload;
    },

    clearTranscript(state) {
      state.currentTranscript = '';
    },

    setAwaitingNextRound(state, action: PayloadAction<boolean>) {
      state.isAwaitingNextRound = action.payload;
    },

    // 聆听模式相关 reducers
    setListenMode(state, action: PayloadAction<boolean>) {
      state.listenModeEnabled = action.payload;
    },

    appendToListenBuffer(state, action: PayloadAction<string>) {
      state.listenModeBuffer.push(action.payload);
    },

    clearListenBuffer(state) {
      state.listenModeBuffer = [];
    },

    // 静默模式相关 reducers
    setSilentMode(state, action: PayloadAction<boolean>) {
      state.silentModeEnabled = action.payload;
    },

    // 睡眠模式相关 reducers
    setSleepMode(state, action: PayloadAction<boolean>) {
      state.sleepModeEnabled = action.payload;
    },

    // 等待用户补充任务
    setAwaitingUserTaskInput(state, action: PayloadAction<boolean>) {
      state.awaitingUserTaskInput = action.payload;
    },

    // 任务暂停后等待用户补充
    setAwaitingTaskSupplement(state, action: PayloadAction<boolean>) {
      state.awaitingTaskSupplement = action.payload;
    },

    // 语音交互模式相关 reducers
    setVoiceInteractionMode(state, action: PayloadAction<'chat' | 'agent'>) {
      state.voiceInteractionMode = action.payload;
    },

    enterChatMode(state) {
      state.voiceInteractionMode = 'chat';
    },

    enterAgentMode(state) {
      state.voiceInteractionMode = 'agent';
    },
  },
});

export const {
  setVoiceMode,
  startSpeaking,
  finishSpeaking,
  requestConfirm,
  cancelConfirm,
  confirmAnswered,
  requestClose,
  clearCloseRequest,
  resetVoiceState,
  startCall,
  endCall,
  setRecordingStatus,
  setAsrStatus,
  updateTranscript,
  clearTranscript,
  setAwaitingNextRound,
  // 聆听模式 actions
  setListenMode,
  appendToListenBuffer,
  clearListenBuffer,
  // 静默模式 actions
  setSilentMode,
  // 睡眠模式 actions
  setSleepMode,
  // 等待用户补充任务
  setAwaitingUserTaskInput,
  // 任务暂停后等待用户补充
  setAwaitingTaskSupplement,
  // 语音交互模式 actions
  setVoiceInteractionMode,
  enterChatMode,
  enterAgentMode,
} = voiceSlice.actions;

export default voiceSlice.reducer;