import { store } from '../store';
import {
  setSessions,
  setCurrentSession,
  addSession,
  updateSessionStatus,
  addMessage,
  updateMessageContent,
  setStreaming,
  updateSessionTitle,
  enqueuePendingPermission,
  dequeuePendingPermission,
  setConfig,
  clearCurrentSession,
} from '../store/slices/coworkSlice';
import {
  startSpeaking,
  finishSpeaking,
  requestConfirm,
  requestClose,
} from '../store/slices/voiceSlice';
import { ttsService } from './ttsService';
import { taskSchedulerService } from './taskScheduler';
import { parsePermissionQuestions } from './voiceFlowService';
import type { AgentConfig } from '../types/agent';

// Get the current agent's voice config for TTS
function getAgentVoiceOptions(): { voiceId?: string; speechRate?: number; ttsEngine?: AgentConfig['ttsEngine'] } {
  const agentState = store.getState().agent;
  const currentAgent: AgentConfig | undefined = agentState.agents.find(a => a.id === agentState.currentAgentId);
  if (currentAgent?.voiceId) {
    return { voiceId: currentAgent.voiceId, speechRate: currentAgent.speechRate, ttsEngine: currentAgent.ttsEngine };
  }
  return {};
}
import type {
  CoworkSession,
  CoworkSessionSummary,
  CoworkConfigUpdate,
  CoworkApiConfig,
  CoworkPermissionRequest,
  CoworkPermissionResult,
  CoworkStartOptions,
  CoworkContinueOptions,
  CoworkUserMemoryEntry,
  CoworkMemoryStats,
} from '../types/cowork';

/** 单任务"小赖"模式的常驻会话标题（跨重启唯一复用） */
export const XIAOLAI_SESSION_TITLE = '小赖';

/**
 * 语音模式内权限框弹出时播报问题与选项，引导用户口头作答
 * （口答由 taskScheduler 的 D2 分支映射回权限应答）。
 * 多题向导只念第 1 题概要；label/题干预截断防爆长。
 */
function speakPermissionGuidance(request: CoworkPermissionRequest): void {
  const questions = parsePermissionQuestions(request.toolInput);
  let text: string;
  if (!questions.length) {
    text = '有一个操作需要你确认，请说允许或拒绝';
  } else {
    const first = questions[0];
    const optionText = first.options.map(o => o.label.slice(0, 20)).join('、');
    const suffix = questions.length > 1 ? `（共 ${questions.length} 个问题，可以一起回答）` : '';
    text = `有一个问题需要你确认：${first.question.slice(0, 40)}。选项有：${optionText}。请直接说出你的选择${suffix}`;
  }
  // 仅语音通话内播报（调用方 isInCall 门控）：全屏舞台期上舞台的语音交互播报
  ttsService.speak(text, { kind: 'notify', interrupt: true, voiceInteraction: true });
}

class CoworkService {
  private streamListenerCleanups: Array<() => void> = [];
  private initPromise: Promise<void> | null = null;

  init(): Promise<void> {
    // 并发调用复用同一 Promise：原 initialized 标志在完成后才置位，
    // StrictMode 双挂载等并发 init 会双重执行 ensureXiaolaiSession，
    // 产生重复"小赖"会话（主进程另有启动去重兜底）
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInit();
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    // Load initial config
    await this.loadConfig();

    // Load sessions list
    await this.loadSessions();

    // 单任务"小赖"模式：确保常驻会话存在（不自动进入）
    await this.ensureXiaolaiSession();

    // Set up stream listeners
    this.setupStreamListeners();

    // Sync avatar enabled state with ttsService
    this.syncAvatarState();
  }

  private setupStreamListeners(): void {
    const cowork = window.electron?.cowork;
    if (!cowork) return;

    // Clean up any existing listeners
    this.cleanupListeners();

    // Message listener - also check if session exists (for IM-created sessions)
    const messageCleanup = cowork.onStreamMessage(async ({ sessionId, message }) => {
      // Check if session exists in current list
      const state = store.getState().cowork;
      const sessionExists = state.sessions.some(s => s.id === sessionId);

      if (!sessionExists) {
        // Session was created by IM or another source, refresh the session list
        await this.loadSessions();
      }

      // A new user turn means this session is actively running again
      // (especially important for IM-triggered turns that do not call continueSession from renderer).
      if (message.type === 'user') {
        store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
      }

      // Do not force status back to "running" on arbitrary messages.
      // Late stream chunks can arrive after an error/complete event.
      store.dispatch(addMessage({ sessionId, message }));
    });
    this.streamListenerCleanups.push(messageCleanup);

    // Message update listener (for streaming content updates)
    const messageUpdateCleanup = cowork.onStreamMessageUpdate(({ sessionId, messageId, content }) => {
      store.dispatch(updateMessageContent({ sessionId, messageId, content }));
    });
    this.streamListenerCleanups.push(messageUpdateCleanup);

    // Permission request listener
    const permissionCleanup = cowork.onStreamPermission(({ sessionId, request }) => {
      const isDuplicate = store.getState().cowork.pendingPermissions.some(p => p.requestId === request.requestId);
      store.dispatch(enqueuePendingPermission({
        sessionId,
        toolName: request.toolName,
        toolInput: request.toolInput,
        requestId: request.requestId,
        toolUseId: request.toolUseId ?? null,
      }));
      // 语音模式内：播报问题+选项引导口头应答（taskScheduler D2 分支消费口答）
      if (!isDuplicate && store.getState().voice.isInCall) {
        speakPermissionGuidance(request);
      }
    });
    this.streamListenerCleanups.push(permissionCleanup);

    // Complete listener
    const completeCleanup = cowork.onStreamComplete(({ sessionId }) => {
      store.dispatch(updateSessionStatus({ sessionId, status: 'completed' }));
      // 大模型返回后启动空闲超时计时器，等待用户反馈
      taskSchedulerService.startIdleTimeout();
    });
    this.streamListenerCleanups.push(completeCleanup);

    // Error listener
    const errorCleanup = cowork.onStreamError(({ sessionId }) => {
      store.dispatch(updateSessionStatus({ sessionId, status: 'error' }));
    });
    this.streamListenerCleanups.push(errorCleanup);

    // TTS segment listener
    const ttsCleanup = cowork.onStreamTtsSegment(({ sessionId, segment }) => {
      const voiceSegment = { ...segment, kind: segment.kind as 'reply' | 'notify' | 'confirm' | 'close' };
      store.dispatch(startSpeaking(voiceSegment));
      // ttsService.speak() routes to avatar when enabled, or plays locally when disabled
      // sessionId 随话术下发：avatar 多任务卡按归属路由（谁的消息显示到谁的卡）。
      // voiceInteraction：语音通话中的会话话术才算语音交互（全屏舞台期上舞台），
      // 打字聊天等非语音来源同一入口到此不带标记
      ttsService.speak(segment.text, { kind: voiceSegment.kind, interrupt: false, actions: segment.actions, sessionId: sessionId ?? undefined, voiceInteraction: store.getState().voice.isInCall, ...getAgentVoiceOptions() });
    });
    this.streamListenerCleanups.push(ttsCleanup);

    // Voice confirm request listener
    const confirmCleanup = cowork.onStreamVoiceConfirmRequest(({ sessionId, request }) => {
      store.dispatch(requestConfirm({
        sessionId,
        messageId: request.messageId,
        text: request.text,
        requestId: request.requestId,
      }));
    });
    this.streamListenerCleanups.push(confirmCleanup);

    // Voice close request listener
    const closeCleanup = cowork.onStreamVoiceCloseRequest(({ sessionId, data }) => {
      store.dispatch(requestClose(sessionId));
      // 语音流程收尾话术（挂断告别）：语音交互播报
      ttsService.speak(data.text, { kind: 'close', interrupt: true, sessionId: sessionId ?? undefined, voiceInteraction: true, ...getAgentVoiceOptions() });
    });
    this.streamListenerCleanups.push(closeCleanup);

    // Avatar speaking state listener - sync isSpeaking state when avatar handles audio
    const avatarBridge = window.electron?.avatar;
    if (avatarBridge?.onSpeakingChanged) {
      const avatarSpeakCleanup = avatarBridge.onSpeakingChanged(({ speaking }) => {
        if (!speaking) {
          store.dispatch(finishSpeaking());
        }
      });
      this.streamListenerCleanups.push(avatarSpeakCleanup);
    }
  }

  private cleanupListeners(): void {
    this.streamListenerCleanups.forEach(cleanup => cleanup());
    this.streamListenerCleanups = [];
  }

  /**
   * Sync avatar enabled state with ttsService so that ttsService.speak()
   * routes to the avatar window (lip-sync + text bubble) when avatar is active.
   * 舞台存活态同口径同步：形象关闭时舞台即展示面，语音播报经 avatar 漏斗上舞台
   * （字幕/口型/通话面板），否则本地直放会漏字幕漏 AI 应答记录。
   */
  private syncAvatarState(): void {
    const avatarBridge = window.electron?.avatar;
    if (!avatarBridge) return;

    // Check initial state
    avatarBridge.getEnabled().then((enabled) => {
      ttsService.setAvatarEnabled(enabled);
    });

    // Listen for visibility changes (show/hide from tray, settings, etc.)
    const visibilityCleanup = avatarBridge.onVisibilityChanged(({ visible }) => {
      ttsService.setAvatarEnabled(visible);
    });
    this.streamListenerCleanups.push(visibilityCleanup);

    // 舞台存活沿（初始拉取兜底主窗重载场景：主进程侧舞台可能早已就绪）
    window.electron?.stage?.getState?.().then((s) => {
      ttsService.setStageLive(Boolean(s?.live));
    }).catch(() => { /* 拉取失败维持默认 false，本地直放 */ });
    const stageCleanup = window.electron?.stage?.onStateChanged?.(({ live }) => {
      ttsService.setStageLive(Boolean(live));
    });
    if (stageCleanup) this.streamListenerCleanups.push(stageCleanup);
  }

  async loadSessions(): Promise<void> {
    const result = await window.electron?.cowork?.listSessions();
    if (result?.success && result.sessions) {
      store.dispatch(setSessions(result.sessions));
    }
  }

  /**
   * 单任务"小赖"模式：确保存在名为"小赖"的常驻会话（跨重启复用）。
   * 仅创建并放入列表，不自动进入；进入由界面上的"小赖"入口或首页输入触发。
   */
  async ensureXiaolaiSession(): Promise<void> {
    const existing = this.getXiaolaiSession();
    if (existing) return;

    const result = await window.electron?.cowork?.createSession(XIAOLAI_SESSION_TITLE, '');
    if (result?.success && result.session) {
      store.dispatch(addSession(result.session));
    } else {
      console.error('[CoworkService] ensureXiaolaiSession failed:', result?.error);
    }
  }

  /** 从 redux 会话列表中查找"小赖"会话 */
  getXiaolaiSession(): CoworkSessionSummary | null {
    const sessions = store.getState().cowork.sessions;
    return sessions.find(s => s.title === XIAOLAI_SESSION_TITLE) ?? null;
  }

  getXiaolaiSessionId(): string | null {
    return this.getXiaolaiSession()?.id ?? null;
  }

  async loadConfig(): Promise<void> {
    const result = await window.electron?.cowork?.getConfig();
    if (result?.success && result.config) {
      store.dispatch(setConfig(result.config));
    }
  }

  async startSession(options: CoworkStartOptions): Promise<CoworkSession | null> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return null;
    }

    store.dispatch(setStreaming(true));

    // 单任务模式：未显式指定 agent 时，取当前选中的 agent（含 runtime/API 配置），
    // 否则主进程会落回 agent-sdk 默认运行时，CLI（claude/codex）选择不生效。
    const result = await cowork.startSession({
      ...options,
      agentId: options.agentId || store.getState().agent.currentAgentId || undefined,
    });
    if (result.success && result.session) {
      if (options.sessionId) {
        // 复用既有会话（单任务"小赖"模式）：upsert 当前会话，避免列表重复
        store.dispatch(setCurrentSession(result.session));
      } else {
        store.dispatch(addSession(result.session));
      }
      if (result.session.status !== 'running') {
        store.dispatch(setStreaming(false));
      }
      return result.session;
    }

    store.dispatch(setStreaming(false));
    console.error('Failed to start session:', result.error);
    return null;
  }

  async continueSession(options: CoworkContinueOptions): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return false;
    }

    store.dispatch(setStreaming(true));
    store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: 'running' }));

    const result = await cowork.continueSession({
      sessionId: options.sessionId,
      prompt: options.prompt,
      // 未显式指定 agent 时兜底当前选中 agent：常驻"小赖"会话创建时不带 agentId，
      // 且统一选择器切换 runtime 后，续聊必须带最新 agent 才能让 CLI runtime 生效。
      agentId: options.agentId || store.getState().agent.currentAgentId || undefined,
      systemPrompt: options.systemPrompt,
      activeSkillIds: options.activeSkillIds,
      imageAttachments: options.imageAttachments,
      voiceMode: options.voiceMode,
    });
    if (!result.success) {
      store.dispatch(setStreaming(false));
      store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: 'error' }));
      console.error('Failed to continue session:', result.error);
      return false;
    }

    return true;
  }

  async stopSession(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await cowork.stopSession(sessionId);
    if (result.success) {
      store.dispatch(setStreaming(false));
      store.dispatch(updateSessionStatus({ sessionId, status: 'idle' }));
      return true;
    }

    console.error('Failed to stop session:', result.error);
    return false;
  }

  async renameSession(sessionId: string, title: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.renameSession) return false;

    const normalizedTitle = title.trim();
    if (!normalizedTitle) return false;

    const result = await cowork.renameSession({ sessionId, title: normalizedTitle });
    if (result.success) {
      store.dispatch(updateSessionTitle({ sessionId, title: normalizedTitle }));
      return true;
    }

    console.error('Failed to rename session:', result.error);
    return false;
  }

  /**
   * 会话页中途切换项目目录：更新会话 cwd（文件树/预览围栏/消息链接随之切换），
   * 成功后整会话刷新进 redux。注意已启动任务的 agent 工作目录不随此变更。
   */
  async setSessionCwd(sessionId: string, cwd: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.setSessionCwd) return false;

    const normalizedCwd = cwd.trim();
    if (!normalizedCwd) return false;

    const result = await cowork.setSessionCwd({ sessionId, cwd: normalizedCwd });
    if (result.success && result.session) {
      store.dispatch(setCurrentSession(result.session));
      return true;
    }

    console.error('Failed to set session cwd:', result.error);
    return false;
  }

  async loadSession(sessionId: string): Promise<CoworkSession | null> {
    const cowork = window.electron?.cowork;
    if (!cowork) return null;

    const result = await cowork.getSession(sessionId);
    if (result.success && result.session) {
      store.dispatch(setCurrentSession(result.session));
      store.dispatch(setStreaming(result.session.status === 'running'));
      return result.session;
    }

    console.error('Failed to load session:', result.error);
    return null;
  }

  async respondToPermission(requestId: string, result: CoworkPermissionResult): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const response = await cowork.respondToPermission({ requestId, result });
    if (response.success) {
      store.dispatch(dequeuePendingPermission({ requestId }));
      return true;
    }

    console.error('Failed to respond to permission:', response.error);
    return false;
  }

  async updateConfig(config: CoworkConfigUpdate): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await cowork.setConfig(config);
    if (result.success) {
      const currentConfig = store.getState().cowork.config;
      store.dispatch(setConfig({ ...currentConfig, ...config }));
      return true;
    }

    console.error('Failed to update config:', result.error);
    return false;
  }

  async getApiConfig(): Promise<CoworkApiConfig | null> {
    if (!window.electron?.getApiConfig) {
      return null;
    }
    return window.electron.getApiConfig();
  }

  async checkApiConfig(options?: { probeModel?: boolean }): Promise<{ hasConfig: boolean; config: CoworkApiConfig | null; error?: string } | null> {
    if (!window.electron?.checkApiConfig) {
      return null;
    }
    return window.electron.checkApiConfig(options);
  }

  async saveApiConfig(config: CoworkApiConfig): Promise<{ success: boolean; error?: string } | null> {
    if (!window.electron?.saveApiConfig) {
      return null;
    }
    return window.electron.saveApiConfig(config);
  }

  async generateSessionTitle(prompt: string | null): Promise<string | null> {
    if (!window.electron?.generateSessionTitle) {
      return null;
    }
    return window.electron.generateSessionTitle(prompt);
  }

  async getRecentCwds(limit?: number): Promise<string[]> {
    if (!window.electron?.getRecentCwds) {
      return [];
    }
    return window.electron.getRecentCwds(limit);
  }

  // 记忆条目管理（设置页「记忆」Tab 消费）
  async listMemoryEntries(input: {
    query?: string;
    status?: 'created' | 'stale' | 'deleted' | 'all';
    includeDeleted?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<CoworkUserMemoryEntry[]> {
    const api = window.electron?.cowork?.listMemoryEntries;
    if (!api) return [];
    const result = await api(input);
    if (!result?.success || !result.entries) return [];
    return result.entries;
  }

  async createMemoryEntry(input: {
    text: string;
    confidence?: number;
    isExplicit?: boolean;
  }): Promise<CoworkUserMemoryEntry | null> {
    const api = window.electron?.cowork?.createMemoryEntry;
    if (!api) return null;
    const result = await api(input);
    if (!result?.success || !result.entry) return null;
    return result.entry;
  }

  async updateMemoryEntry(input: {
    id: string;
    text?: string;
    confidence?: number;
    status?: 'created' | 'stale' | 'deleted';
    isExplicit?: boolean;
  }): Promise<CoworkUserMemoryEntry | null> {
    const api = window.electron?.cowork?.updateMemoryEntry;
    if (!api) return null;
    const result = await api(input);
    if (!result?.success || !result.entry) return null;
    return result.entry;
  }

  async deleteMemoryEntry(input: { id: string }): Promise<boolean> {
    const api = window.electron?.cowork?.deleteMemoryEntry;
    if (!api) return false;
    const result = await api(input);
    return Boolean(result?.success);
  }

  async getMemoryStats(): Promise<CoworkMemoryStats | null> {
    const api = window.electron?.cowork?.getMemoryStats;
    if (!api) return null;
    const result = await api();
    if (!result?.success || !result.stats) return null;
    return result.stats;
  }

  clearSession(): void {
    store.dispatch(clearCurrentSession());
  }

  destroy(): void {
    this.cleanupListeners();
    this.initPromise = null;
  }
}

export const coworkService = new CoworkService();
