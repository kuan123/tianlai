import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { RootState, store } from '../../store';
import type { AgentConfig } from '../../types/agent';

// Get the current agent's voice config for TTS
function getAgentVoiceOptions(): { voiceId?: string; speechRate?: number; ttsEngine?: AgentConfig['ttsEngine'] } {
  const agentState = store.getState().agent;
  const currentAgent: AgentConfig | undefined = agentState.agents.find(a => a.id === agentState.currentAgentId);
  if (currentAgent?.voiceId) {
    return { voiceId: currentAgent.voiceId, speechRate: currentAgent.speechRate, ttsEngine: currentAgent.ttsEngine };
  }
  return {};
}
import { setCurrentSession, setStreaming, addMessage, updateMessageContent } from '../../store/slices/coworkSlice';
import { clearActiveSkills, setActiveSkillIds } from '../../store/slices/skillSlice';
import { setActions, selectAction, clearSelection } from '../../store/slices/quickActionSlice';
import { startCall, endCall, setRecordingStatus, setAsrStatus, updateTranscript, clearTranscript, setAwaitingNextRound, setVoiceMode } from '../../store/slices/voiceSlice';
import { coworkService, XIAOLAI_SESSION_TITLE } from '../../services/cowork';
import { skillService } from '../../services/skill';
import { quickActionService } from '../../services/quickAction';
import { quickReplyService } from '../../services/quickReplyService';
import { i18nService } from '../../services/i18n';
import { asrService } from '../../services/asrService';
import { recorderService } from '../../services/recorderService';
import { ttsService } from '../../services/ttsService';
import { parseVoiceReply, streamingReplyDisplay, stripActionsTags } from '../../services/voiceReplyActionsParser';
import { buildVrmActionsPrompt, CHAT_REPLY_PROMPT } from '../../services/vrmPrompt';
import { taskSchedulerService } from '../../services/taskScheduler';
import { voiceFlowService } from '../../services/voiceFlowService';
import { apiService } from '../../services/api';
import { configService } from '../../services/config';
import { personaService } from '../../services/personaService';
import { ChatMessagePayload } from '../../types/chat';
import CoworkPromptInput, { type CoworkPromptInputRef } from './CoworkPromptInput';
import CoworkSessionDetail from './CoworkSessionDetail';
import WindowTitleBar from '../window/WindowTitleBar';
import { QuickActionBar, PromptPanel } from '../quick-actions';
import type { SettingsOpenOptions } from '../Settings';
import type { CoworkSession, CoworkMessage, CoworkImageAttachment } from '../../types/cowork';

/** chat 模式通话内历史滚动窗口（user/assistant 条目数上限，超出丢最旧轮次；
 *  小模型低延迟优先，窗口克制） */
const CHAT_HISTORY_MAX = 12;

export interface CoworkViewProps {
  onRequestAppSettings?: (options?: SettingsOpenOptions) => void;
  onShowSkills?: () => void;
  isSidebarCollapsed?: boolean;
  /** 对话输入框预填请求（App 注入，如形象页「创建卡通形象」）：seq 变化触发一次 */
  chatPrefill?: { text: string; seq: number } | null;
  onChatPrefillConsumed?: () => void;
}

const CoworkView: React.FC<CoworkViewProps> = ({ onRequestAppSettings, onShowSkills, isSidebarCollapsed, chatPrefill, onChatPrefillConsumed }) => {
  const dispatch = useDispatch();
  const isMac = window.electron.platform === 'darwin';
  const [isInitialized, setIsInitialized] = useState(false);
  // Track if we're starting a session to prevent duplicate submissions
  const isStartingRef = useRef(false);
  // Track pending start request so stop can cancel delayed startup.
  const pendingStartRef = useRef<{ requestId: number; cancelled: boolean } | null>(null);
  const startRequestIdRef = useRef(0);
  // Ref for CoworkPromptInput
  const promptInputRef = useRef<CoworkPromptInputRef>(null);
  // Refs for callback functions to maintain stable references
  const handleStartSessionRef = useRef<typeof handleStartSession | null>(null);
  const handleContinueSessionRef = useRef<typeof handleContinueSession | null>(null);
  // Track if TTS has been interrupted during current call
  const hasInterruptedTTSRef = useRef(false);
  // Chat 模式通话内多轮历史（user/assistant 逐轮累积，仅本次通话存活；挂断清空，
  // 超窗滚动截断——小模型低延迟优先，不无限堆上下文）
  const chatHistoryRef = useRef<ChatMessagePayload[]>([]);

  const {
    currentSession,
    isStreaming,
    config,
  } = useSelector((state: RootState) => state.cowork);

  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const skills = useSelector((state: RootState) => state.skill.skills);
  const quickActions = useSelector((state: RootState) => state.quickAction.actions);
  const selectedActionId = useSelector((state: RootState) => state.quickAction.selectedActionId);
  const voiceModeEnabled = useSelector((state: RootState) => state.voice.voiceModeEnabled);
  const isInCall = useSelector((state: RootState) => state.voice.isInCall);
  const voiceInteractionMode = useSelector((state: RootState) => state.voice.voiceInteractionMode);

  // 当前 agent 的 runtime：agent-sdk 需要应用内 API 凭证；
  // claude/codex 复用 CLI 自带登录与模型，跳过 checkApiConfig 弹窗。
  const agents = useSelector((state: RootState) => state.agent.agents);
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const currentAgent = agents.find(a => a.id === currentAgentId) ?? agents[0];
  const currentRuntime = currentAgent?.runtime ?? 'agent-sdk';

  // 读取当前 runtime 的稳定函数（供异步回调里取最新值，避免闭包陈旧）
  const runtimeRef = useRef(currentRuntime);
  runtimeRef.current = currentRuntime;
  
  // 通话相关状态（从 store 获取最新状态）
  // 注：语音模式不再自动收缩/展开侧边栏（用户手动控制；任务队列常驻侧边栏）

  const handleToggleCall = useCallback(async () => {
    // 使用 store.getState() 获取最新的通话状态，避免闭包问题
    const currentState = store.getState();
    const isCurrentlyInCall = currentState.voice.isInCall;

    if (isCurrentlyInCall) {
      // 挂断清理确认态：A 回空答案（与 runner 超时等价），B/C/D 清标志（睡眠态由 endCall reducer 清）
      void voiceFlowService.cancelPendingConfirmations();

      // 结束通话 - 使用 try-catch 确保所有清理操作都执行
      try {
        // 立即停止 TTS 播放
        ttsService.stop();

        // 停止 ASR 服务
        asrService.stop();

        // 更新状态
        dispatch(endCall());
        dispatch(setVoiceMode(false));
        dispatch(setRecordingStatus('idle'));
        dispatch(setAsrStatus('idle'));
        dispatch(clearTranscript());
        dispatch(setAwaitingNextRound(false));

        // 重置打断标记 + 清空通话内 chat 历史
        hasInterruptedTTSRef.current = false;
        chatHistoryRef.current = [];

        // 停止录音（异步操作）
        await recorderService.stop();
      } catch (error) {
        console.error('[Call] ========== Error ending call ==========', error);
        // 即使出错也要确保状态更新
        dispatch(endCall());
        dispatch(setVoiceMode(false));
        dispatch(setRecordingStatus('idle'));
        dispatch(setAsrStatus('idle'));
        dispatch(clearTranscript());
        dispatch(setAwaitingNextRound(false));
        chatHistoryRef.current = [];
      }
    } else {
      // 开始通话（初始交互模式从配置读入：设置页「语音管理·语音模式默认进入」，默认任务模式）
      console.log('[Call] Starting call...');
      dispatch(startCall(configService.getConfig().voice?.defaultInteractionMode === 'chat' ? 'chat' : 'agent'));
      dispatch(setRecordingStatus('recording'));
      window.electron?.avatar?.notifyVoiceActivity?.();
      dispatch(setAwaitingNextRound(true));
      dispatch(setVoiceMode(true));

      // 初始化 ASR 服务，使用 voiceId（startCall 已生成）；
      // 引擎跟随"语音管理"设置的 asrModel（本地 sherpa）
      const state = store.getState();
      const currentVoiceId = state.voice.voiceId;
      await asrService.init(currentVoiceId);
      
      // 初始化录音和 ASR
      // 使用 ref 来跟踪打断状态，以便在通话结束时重置
      hasInterruptedTTSRef.current = false;
      chatHistoryRef.current = [];
      
      // Chat模式下的异步回复处理函数（仅处理AI回复，不添加用户消息）
      const handleChatModeReplyAsync = async (userText: string) => {
        const state = store.getState();
        const selectedModel = state.model.selectedModel;
        const availableModels = state.model.availableModels || [];
        const latestSession = state.cowork.currentSession;
        
        const quickReplyModel = availableModels.find(m => m.isSmallModel) || selectedModel;

        // reply 标签是否已闭合起播（catch 需感知：已播轮不追播错误话术）
        let replyDispatched = false;

        try {
          const config = configService.getConfig();
          // persona 优先（主进程切换/编辑时已镜像写入 chatModeSystemPrompt，此处双保险兜底）
          const activePersona = personaService.getActive();
          const baseChatPrompt = activePersona?.systemPrompt ?? (config.voice?.chatModeSystemPrompt || '');

          // Chat mode always uses reply tag format (unified with agent mode).
          // When VRM is enabled, also append actions tag instructions.
          // 形象关闭但舞台存活时播报同样上台（ttsService 路由口径），舞台也消费
          // actions/motion——动作提示词门控与路由同口径，否则舞台期模型不知道能跳舞
          const ttsEnabled = ttsService.isAvatarEnabled() || ttsService.isStageLive();
          // 标签指令用强提示词块（MANDATORY+规则+示例，与 agent 模式同级）：实测
          // 一行薄指令下小模型频繁漏写 <reply>，漏标 = 流式输入建不了单（整段回退）
          let fullChatPrompt = baseChatPrompt + '\n\n' + CHAT_REPLY_PROMPT;
          if (ttsEnabled) {
            // 动作列表动态化（BVH 注册表）：主进程预计算缓存字符串经 IPC 取回拼装，
            // 每次 LLM 请求只发生一次字符串克隆，不触碰文件系统
            let promptList = '';
            try { promptList = await window.electron.avatar.getBvhPromptList(); } catch { /* 桥不可用则动作列表留空 */ }
            fullChatPrompt = fullChatPrompt + '\n\n' + buildVrmActionsPrompt(promptList);
          }

          // 通话内多轮上下文：system + 通话开始至今的历史轮次（滚动窗口，挂断清空）
          const history: ChatMessagePayload[] = [
            ...(fullChatPrompt ? [{ role: 'system' as const, content: fullChatPrompt }] : []),
            ...chatHistoryRef.current,
          ];

          // 流式消费（标签感知三路输出）：LLM 边生成——① 主窗会话消息占位后原地
          // 流式更新（落库仍收口结尾整条写）；② 舞台通话面板 AI 气泡流式（主进程
          // 末条未落定原地更新）；③ reply 标签闭合即刻整段送 TTS（一次请求韵律
          // 完整，音频级流式照旧边下边播；actions 段后到再补投），首音不等全文
          const assistantMsgId = `msg-assistant-${Date.now()}`;
          let replyMsgAdded = false; // 主窗占位消息已建
          const stageAiReply = (kind: 'partial' | 'final', text: string) => {
            window.electron?.ipcRenderer?.send('stage:aiReply', { kind, text });
          };

          // 通话内语音回复走 speakWithOptions 整段起播（piper 离线合成在窗口侧流式
          // 进行，首句即起播不等全文）；通知类播报（CLI/邮件）时延不敏感同路径
          const agentVoiceOpts = getAgentVoiceOptions();

          const result = await apiService.chat(userText, (acc) => {
            // reply 已闭合起播：可见文本此后不再变化（后续是 actions 段），不再发
            // partial/更新展示——舞台侧末条已 final，迟到的 partial 会另起重复气泡
            if (replyDispatched) return;
            const visible = streamingReplyDisplay(acc);
            if (visible) {
              if (latestSession) {
                if (!replyMsgAdded) {
                  replyMsgAdded = true;
                  dispatch(addMessage({
                    sessionId: latestSession.id,
                    message: {
                      id: assistantMsgId,
                      type: 'assistant',
                      content: visible,
                      timestamp: Date.now(),
                      metadata: undefined,
                    } as CoworkMessage,
                  }));
                } else {
                  dispatch(updateMessageContent({ sessionId: latestSession.id, messageId: assistantMsgId, content: visible }));
                }
              }
              stageAiReply('partial', visible);
            }
            const closed = acc.match(/<reply>([\s\S]*?)<\/reply>/);
            if (!replyDispatched && closed) {
              replyDispatched = true;
              // 模型把 actions 并进 reply 内时剥掉，动作 JSON 不得进 TTS
              const replyText = stripActionsTags(closed[1]);
              // 记入通话内历史（assistant 侧取实际播报文本；超窗丢最旧轮次）。
              // assistant 内容带 <reply> 标签回存：历史是模型的少样本语境，存剥掉
              // 标签的裸文本会教模型「我的历史输出都没带标签」→越聊越漏写标签，
              // 流式输入建不了单（实测 14:56 通话内交替漏标、15:03 起整通全漏）
              chatHistoryRef.current = [
                ...chatHistoryRef.current,
                { role: 'user' as const, content: userText },
                { role: 'assistant' as const, content: `<reply>${replyText}</reply>` },
              ].slice(-CHAT_HISTORY_MAX);
              stageAiReply('final', replyText);
              // voiceInteraction：语音通话内的会话回复属用户交互（全屏舞台期上舞台播报）
              ttsService.speak(replyText, { kind: 'reply', interrupt: true, sessionId: latestSession?.id, voiceInteraction: true, ...agentVoiceOpts });
            }
          }, history, {
            model: quickReplyModel,
            disableThinking: true
          });

          const rawReply = result.content.trim();

          // Parse reply + actions tags
          const parsed = parseVoiceReply(rawReply);
          const replyContent = parsed.displayText;
          const now = Date.now();

          if (!replyDispatched) {
            // 模型未闭合 reply 标签（截断/格式漂移）：整段兜底（历史 + 舞台 final + 带 actions 起播）
            chatHistoryRef.current = [
              ...chatHistoryRef.current,
              { role: 'user' as const, content: userText },
              // 漏标轮也带标签回存：历史少样本统一教正确格式（见上方闭合路径注释）
              { role: 'assistant' as const, content: `<reply>${parsed.replyText || rawReply}</reply>` },
            ].slice(-CHAT_HISTORY_MAX);
            stageAiReply('final', parsed.replyText || rawReply);
            ttsService.speak(parsed.replyText, { kind: 'reply', interrupt: true, actions: parsed.actions, sessionId: latestSession?.id, voiceInteraction: true, ...agentVoiceOpts });
          } else if (parsed.actions) {
            // actions 后到补投（reply 先行起播，prompt 约定 reply 前 actions 后）。
            // 此处不做播报中判断——avatar 转发路径 ttsService.isSpeaking 恒 false，
            // 门控会把补投整个掐死；播没播完由窗口侧精准判定（表情/手势仅播报中
            // 生效，全身动作无条件播：短回复跳舞请求语音收尾后动作仍应执行）
            window.electron?.avatar?.applyActions?.(parsed.actions)?.catch(() => {});
          }

          if (latestSession) {
            if (replyMsgAdded) {
              // 收口：流式占位与最终 displayText 对齐（剥标签回退等边角情形）
              dispatch(updateMessageContent({ sessionId: latestSession.id, messageId: assistantMsgId, content: replyContent }));
            } else {
              dispatch(addMessage({
                sessionId: latestSession.id,
                message: {
                  id: assistantMsgId,
                  type: 'assistant',
                  content: replyContent,
                  timestamp: now,
                  metadata: undefined,
                } as CoworkMessage,
              }));
            }

            dispatch(setStreaming(false));

            await window.electron.cowork.addMessage(latestSession.id, {
              type: 'assistant',
              content: replyContent,
              metadata: undefined,
            });
          }
        } catch (error) {
          console.error('[Call] [Chat Mode Async] Failed to get reply:', error);
          
          const errorMessage = error instanceof Error ? error.message : '';
          if (errorMessage.includes('aborted') || errorMessage.includes('Abort')) {
            console.log('[Call] [Chat Mode Async] Operation was aborted, skipping TTS');
            return;
          }
          if (replyDispatched) {
            // 回复已起播/已入历史（actions 段网络中断等后段失败）：听到的就是对话
            // 事实，不追播错误话术、不重复入历史
            console.warn('[Call] [Chat Mode Async] Stream failed after reply dispatched, keep spoken reply');
            return;
          }

          const errorReply = '抱歉，我暂时无法回答你的问题';
          // 失败轮也入历史（用户听到的话就是对话事实；中断轮除外，上面已 return）
          chatHistoryRef.current = [
            ...chatHistoryRef.current,
            { role: 'user' as const, content: userText },
            { role: 'assistant' as const, content: `<reply>${errorReply}</reply>` },
          ].slice(-CHAT_HISTORY_MAX);
          ttsService.speak(errorReply, { kind: 'reply', interrupt: true, sessionId: latestSession?.id, voiceInteraction: true, ...getAgentVoiceOptions() });
        }
      };

      // Agent模式下的异步回复处理函数（仅处理AI回复，不添加用户消息）
      const handleAgentModeReplyAsync = async (userText: string) => {
        const latestState = store.getState();
        const latestSession = latestState.cowork.currentSession;

        if (latestSession) {
          // 检查是否是临时会话（temp-chat-/temp- 开头，均不经 runner 续聊）
          const isTempSession = latestSession.id.startsWith('temp-');

          if (isTempSession) {
            const startFn = handleStartSessionRef.current;
            if (startFn) {
              await startFn(userText, undefined, undefined, true);
            } else {
              console.error('[Call] [Agent Mode Async] handleStartSession ref is null');
            }
          } else {
            const continueFn = handleContinueSessionRef.current;
            if (continueFn) {
              await continueFn(userText, undefined, undefined, true);
            } else {
              console.error('[Call] [Agent Mode Async] handleContinueSession ref is null');
            }
          }
        } else {
          const startFn = handleStartSessionRef.current;
          if (startFn) {
            await startFn(userText, undefined, undefined, true);
          } else {
            console.error('[Call] [Agent Mode Async] handleStartSession ref is null');
          }
        }
      };

      // 非阻塞处理最终识别结果：主流程编排见 taskSchedulerService.handleVoiceInput（设计 §3.2）
      // handled/ignored（含静默忽略）不上屏不落库；chat 走纯聊天链路；agent 走任务直通链路
      const handleFinalResultNonBlocking = async (text: string) => {
        dispatch(updateTranscript(text));
        // 舞台通话面板：用户语句落定（final）上报主进程记档（未开舞台时仅留档不推送）
        window.electron?.ipcRenderer?.send('stage:userUtterance', { kind: 'final', text });
        dispatch(setAsrStatus('idle'));

        const disposition = await taskSchedulerService.handleVoiceInput(text);
        if (disposition === 'handled' || disposition === 'ignored') {
          return;
        }

        if (disposition === 'chat') {
          // 预写用户消息（chat 模式本地写，不经 runner）
          const now = Date.now();
          const userMessage: CoworkMessage = {
            id: `msg-user-${now}`,
            type: 'user',
            content: text,
            timestamp: now,
            metadata: activeSkillIds.length > 0 ? { skillIds: activeSkillIds } : undefined,
          };

          // 单任务"小赖"模式：无当前会话时进入常驻"小赖"会话（沿用其既有工作目录），
          // 不再新建 temp-chat 临时会话（其 cwd 恒为空，且对它续聊会被主进程固化成新任务）
          let latestSession = store.getState().cowork.currentSession;
          if (!latestSession) {
            const xiaolaiId = coworkService.getXiaolaiSessionId();
            if (xiaolaiId) {
              const xiaolai = await coworkService.loadSession(xiaolaiId);
              if (xiaolai) latestSession = xiaolai;
            }
          }

          if (latestSession) {
            dispatch(addMessage({
              sessionId: latestSession.id,
              message: userMessage,
            }));
            if (!latestSession.id.startsWith('temp-')) {
              await window.electron.cowork.addMessage(latestSession.id, {
                type: 'user',
                content: text,
                metadata: userMessage.metadata,
              });
            }
          } else {
            const tempSession: CoworkSession = {
              id: `temp-chat-${now}`,
              title: text.slice(0, 50) || '聊天',
              agentId: '',
              claudeSessionId: null,
              status: 'running',
              pinned: false,
              createdAt: now,
              updatedAt: now,
              cwd: '',
              systemPrompt: '',
              executionMode: 'local',
              activeSkillIds: [],
              messages: [userMessage],
            };
            dispatch(setCurrentSession(tempSession));
          }

          handleChatModeReplyAsync(text).catch(console.error);
          return;
        }

        // 'agent'：任务直通（用户消息由 runner 统一 add+emit，此处预写会重复入库）
        handleAgentModeReplyAsync(text).catch(console.error);
      };
      
      // 获取配置中的降噪模式
      const config = configService.getConfig();
      const noiseReductionMode = config.voice?.noiseReductionMode || 'rnnoise';
      
      // 获取声纹识别配置
      const voiceprintEnabled = config.voiceprint?.enabled || false;
      const voiceprintRecognitionInterval = config.voiceprint?.recognitionInterval || 200;

      // 初始化录音服务
      await recorderService.init((blob: Blob) => {
        // 检查是否还在通话中
        if (!store.getState().voice.isInCall) {
          return;
        }
        
        // 完全异步处理，不阻塞音频回调
        processAudioFrame(blob).catch(console.error);
      }, noiseReductionMode, {
        voiceprintEnabled,
        voiceprintRecognitionInterval,
        onVoiceprintResult: (result) => {
          // 如果声纹识别失败且配置不允许ASR，停止处理
          if (!result.matched && !config.voiceprint?.allowAsrOnFailure) {
            return;
          }
        },
      });
      
      // 异步处理音频帧，确保不阻塞音频采集
      const processAudioFrame = async (blob: Blob) => {
        // 检查是否还在通话中
        if (!store.getState().voice.isInCall) {
          return;
        }

        dispatch(setAsrStatus('recognizing'));
        const result = await asrService.recognize(blob);

        // ASR返回文本即表示用户在说话，立即打断TTS
        if (result.text && !hasInterruptedTTSRef.current) {
          ttsService.stop();
          hasInterruptedTTSRef.current = true;
        }

        // 用户开口（逐句、含 partial）：通知头像切倾听态——桌宠/舞台同管道，
        // 虚拟人从播报完的 idle 回到倾听，打断空闲 BVH 插播。低频 IPC（每分片
        // 一次）无节流必要，setState 幂等。
        if (result.text) {
          window.electron?.avatar?.notifyVoiceActivity?.();
        }

        if (result.isFinal && result.text.trim()) {
          // 重置打断标记，允许下次打断
          hasInterruptedTTSRef.current = false;
          // 非阻塞方式处理最终结果：立即显示用户消息，后台异步调用大模型
          handleFinalResultNonBlocking(result.text).catch(console.error);
        } else if (result.text) {
          // 部分结果，更新显示
          dispatch(updateTranscript(result.text));
          // 舞台通话面板：用户语句流式（partial）上报，同一气泡原地更新
          window.electron?.ipcRenderer?.send('stage:userUtterance', { kind: 'partial', text: result.text });
        }
      };
      
      await recorderService.start();
    }
  }, [dispatch]);

  const buildApiConfigNotice = (error?: string) => {
    const baseNotice = i18nService.t('coworkModelSettingsRequired');
    if (!error) {
      return baseNotice;
    }
    const normalizedError = error.trim();
    if (
      normalizedError.startsWith('No enabled provider found for model:')
      || normalizedError === 'No available model configured in enabled providers.'
    ) {
      return baseNotice;
    }
    return `${baseNotice} (${error})`;
  };

  useEffect(() => {
    const init = async () => {
      await coworkService.init();
      // Load quick actions with localization
      try {
        quickActionService.initialize();
        const actions = await quickActionService.getLocalizedActions();
        dispatch(setActions(actions));
      } catch (error) {
        console.error('Failed to load quick actions:', error);
      }
      try {
        // 仅 agent-sdk runtime 需要应用内 API 凭证；claude/codex 复用 CLI 登录，跳过弹窗
        if (runtimeRef.current === 'agent-sdk') {
          const apiConfig = await coworkService.checkApiConfig();
          if (apiConfig && !apiConfig.hasConfig) {
            onRequestAppSettings?.({
              initialTab: 'model',
              notice: buildApiConfigNotice(apiConfig.error),
            });
          }
        }
      } catch (error) {
        console.error('Failed to check cowork API config:', error);
      }
      setIsInitialized(true);
    };
    init();

    // Subscribe to language changes to reload quick actions
    const unsubscribe = quickActionService.subscribe(async () => {
      try {
        const actions = await quickActionService.getLocalizedActions();
        dispatch(setActions(actions));
      } catch (error) {
        console.error('Failed to reload quick actions:', error);
      }
    });

    return () => {
      unsubscribe();
    };
  }, [dispatch]);

  const handleStartSession = async (prompt: string, skillPrompt?: string, imageAttachments?: CoworkImageAttachment[], skipUserMessage: boolean = false) => {
    // Prevent duplicate submissions
    if (isStartingRef.current) return;
    isStartingRef.current = true;
    const requestId = ++startRequestIdRef.current;
    pendingStartRef.current = { requestId, cancelled: false };
    const isPendingStartCancelled = () => {
      const pending = pendingStartRef.current;
      return !pending || pending.requestId !== requestId || pending.cancelled;
    };

    try {
      // 检查快速回答（仅语音模式且无图片附件；语音非阻塞链路 skipUserMessage=true 时上游已处理过，避免重复回复）
      const quickReplyAnswer = !imageAttachments?.length && !skipUserMessage ? await quickReplyService.getReply(prompt) : null;

      // 单任务"小赖"模式：复用常驻会话
      const xiaolaiId = coworkService.getXiaolaiSessionId();
      if (xiaolaiId) {
        const xiaolaiFull = await coworkService.loadSession(xiaolaiId);
        if (xiaolaiFull && xiaolaiFull.messages.length > 0) {
          // 已有历史：进入该会话并按 continue 流程追加本轮对话
          await handleContinueSession(prompt, skillPrompt, imageAttachments, skipUserMessage);
          return;
        }
        // 无历史：继续走首条消息流程，但落在这个会话上（下方 startSession 带 sessionId）
      }

      // Create a temporary session with user message to show immediately
      const tempSessionId = xiaolaiId || `temp-${Date.now()}`;
      const fallbackTitle = xiaolaiId
        ? XIAOLAI_SESSION_TITLE
        : (prompt.split('\n')[0].slice(0, 50) || i18nService.t('coworkNewSession'));
      const now = Date.now();

      // Capture active skill IDs before clearing them
      const sessionSkillIds = [...activeSkillIds];

      // 构建用户消息（用于非跳过模式或快速回答）
      const userMessage: CoworkMessage = {
        id: `msg-${now}`,
        type: 'user',
        content: prompt,
        timestamp: now,
        metadata: (sessionSkillIds.length > 0 || (imageAttachments && imageAttachments.length > 0))
          ? {
            ...(sessionSkillIds.length > 0 ? { skillIds: sessionSkillIds } : {}),
            ...(imageAttachments && imageAttachments.length > 0 ? { imageAttachments } : {}),
          }
          : undefined,
      };

      // 如果跳过用户消息，只包含快速回答
      const tempSessionMessages: CoworkMessage[] = skipUserMessage ? [] : [userMessage];

      const tempSession: CoworkSession = {
        id: tempSessionId,
        title: fallbackTitle,
        agentId: store.getState().agent.currentAgentId || '',
        claudeSessionId: null,
        status: quickReplyAnswer ? 'completed' : 'running',
        pinned: false,
        createdAt: now,
        updatedAt: now,
        cwd: config.workingDirectory || '',
        systemPrompt: '',
        executionMode: config.executionMode || 'local',
        activeSkillIds: sessionSkillIds,
        messages: tempSessionMessages,
      };

      // 如果匹配到快速回答，添加助手回复
      if (quickReplyAnswer) {
        tempSession.messages.push({
          id: `msg-${now + 1}`,
          type: 'assistant',
          content: quickReplyAnswer,
          timestamp: now + 1,
          metadata: undefined,
        });
      }

      // Immediately show the session detail page with user message
      dispatch(setCurrentSession(tempSession));
      dispatch(setStreaming(!quickReplyAnswer));

      // Clear active skills and quick action selection after starting session
      // so they don't persist to next session
      dispatch(clearActiveSkills());
      dispatch(clearSelection());

      // 快速回答命中：播报话术后直接结束，不调用 Claude
      if (quickReplyAnswer) {
        // 触发语音播报，中断当前播放
        const currentVoiceMode = store.getState().voice.voiceModeEnabled;
        if (currentVoiceMode) {
          ttsService.speak(quickReplyAnswer, { kind: 'reply', interrupt: true, voiceInteraction: true, ...getAgentVoiceOptions() });
        }

        return;
      }

      try {
        // 仅 agent-sdk runtime 需要应用内 API 凭证校验；claude/codex 复用 CLI 登录，放行
        if (runtimeRef.current === 'agent-sdk') {
          const apiConfig = await coworkService.checkApiConfig();
          if (apiConfig && !apiConfig.hasConfig) {
            onRequestAppSettings?.({
              initialTab: 'model',
              notice: buildApiConfigNotice(apiConfig.error),
            });
            isStartingRef.current = false;
            return;
          }
        }
      } catch (error) {
        console.error('Failed to check cowork API config:', error);
      }

      // Combine skill prompt with system prompt
      // If no manual skill selected, use auto-routing prompt
      let effectiveSkillPrompt = skillPrompt;
      if (!skillPrompt) {
        effectiveSkillPrompt = await skillService.getAutoRoutingPrompt() || undefined;
      }
      const combinedSystemPrompt = [effectiveSkillPrompt, config.systemPrompt]
        .filter(p => p?.trim())
        .join('\n\n') || undefined;

      // Start the actual session immediately with fallback title
      // 获取最新的 voiceMode 状态，避免闭包问题
      const currentVoiceMode = store.getState().voice.voiceModeEnabled;

      const startedSession = await coworkService.startSession({
        prompt,
        title: fallbackTitle,
        agentId: store.getState().agent.currentAgentId || undefined,
        cwd: config.workingDirectory || undefined,
        systemPrompt: combinedSystemPrompt,
        activeSkillIds: sessionSkillIds,
        imageAttachments,
        voiceMode: currentVoiceMode,
        // 单任务"小赖"模式：复用常驻会话
        sessionId: xiaolaiId ?? undefined,
      });

      // 单任务模式标题固定为"小赖"，跳过后台自动改名
      if (startedSession && !xiaolaiId) {
        coworkService.generateSessionTitle(prompt).then(generatedTitle => {
          const betterTitle = generatedTitle?.trim();
          if (betterTitle && betterTitle !== fallbackTitle) {
            coworkService.renameSession(startedSession.id, betterTitle);
          }
        }).catch(error => {
          console.error('Failed to generate cowork session title:', error);
        });
      }

      // Stop immediately if user cancelled while startup request was in flight.
      if (isPendingStartCancelled() && startedSession) {
        await coworkService.stopSession(startedSession.id);
      }
    } finally {
      if (pendingStartRef.current?.requestId === requestId) {
        pendingStartRef.current = null;
      }
      isStartingRef.current = false;
    }
  };

  const handleContinueSession = async (prompt: string, skillPrompt?: string, imageAttachments?: CoworkImageAttachment[], skipUserMessage: boolean = false) => {
    // 获取最新的会话状态，避免闭包问题
    const latestState = store.getState();
    const latestSession = latestState.cowork.currentSession;
    
    if (!latestSession) {
      return;
    }

    // 单任务"小赖"模式：临时会话（temp-*）不经 runner 续聊——主进程会把未知会话 id
    // 固化成新任务（coworkRunner.continueSession 自动建库）；改走 handleStartSession
    // 的常驻会话复用链路（其内部会切入"小赖"或以其为载体落库）
    if (latestSession.id.startsWith('temp-')) {
      const startFn = handleStartSessionRef.current;
      if (startFn) {
        await startFn(prompt, skillPrompt, imageAttachments, skipUserMessage);
      } else {
        console.error('[CoworkView] handleStartSession ref is null');
      }
      return;
    }

    // 检查快速回答（仅语音模式且无图片附件；语音非阻塞链路 skipUserMessage=true 时上游已处理过，避免重复回复）
    const quickReplyAnswer = !imageAttachments?.length && !skipUserMessage ? await quickReplyService.getReply(prompt) : null;

    // 如果匹配到快速回答
    if (quickReplyAnswer) {
      // 只有在不跳过用户消息时才添加（用户消息已在非阻塞模式下添加）
      if (!skipUserMessage) {
        const userMessage: CoworkMessage = {
          id: `msg-local-${Date.now()}`,
          type: 'user',
          content: prompt,
          timestamp: Date.now(),
          metadata: activeSkillIds.length > 0 ? { skillIds: activeSkillIds } : undefined,
        };
        dispatch(addMessage({ sessionId: latestSession.id, message: userMessage }));
      }
      
      // 再添加快速回答消息
      const quickReplyMessage: CoworkMessage = {
        id: `quick-reply-${Date.now()}`,
        type: 'assistant',
        content: quickReplyAnswer,
        timestamp: Date.now() + 1,
        metadata: undefined,
      };
      dispatch(addMessage({ sessionId: latestSession.id, message: quickReplyMessage }));
      
      // 触发语音播报，中断当前播放
      const currentVoiceMode = store.getState().voice.voiceModeEnabled;
      if (currentVoiceMode) {
        ttsService.speak(quickReplyAnswer, { kind: 'reply', interrupt: true, voiceInteraction: true, ...getAgentVoiceOptions() });
      }

      // 快速回答命中：播报话术后直接结束，不调用 Claude
      return;
    }

    // Capture active skill IDs before clearing
    const sessionSkillIds = [...activeSkillIds];

    // Clear active skills after capturing so they don't persist to next message
    if (sessionSkillIds.length > 0) {
      dispatch(clearActiveSkills());
    }

    // Combine skill prompt with system prompt for continuation
    // If no manual skill selected, use auto-routing prompt
    let effectiveSkillPrompt = skillPrompt;
    if (!skillPrompt) {
      effectiveSkillPrompt = await skillService.getAutoRoutingPrompt() || undefined;
    }
    const combinedSystemPrompt = [effectiveSkillPrompt, config.systemPrompt]
      .filter(p => p?.trim())
      .join('\n\n') || undefined;

    // 获取最新的 voiceMode 状态，避免闭包问题
    const currentVoiceMode = store.getState().voice.voiceModeEnabled;

    // 任务执行中追加指令 = interrupt：先停当前执行再续聊。主进程对 running 会话的
    // continueSession 会并发起第二条执行循环（双跑互踩流式状态），stopSession 走
    // abort → 按 claudeSessionId 历史重注入路径，新指令携带完整上下文接续
    if (store.getState().cowork.isStreaming) {
      await coworkService.stopSession(latestSession.id);
    }

    await coworkService.continueSession({
      sessionId: latestSession.id,
      prompt,
      // 优先当前选中的 agent（统一选择器切 runtime 后立即生效），会话存的 agentId 仅作兜底
      agentId: latestState.agent.currentAgentId || latestSession.agentId || undefined,
      systemPrompt: combinedSystemPrompt,
      activeSkillIds: sessionSkillIds.length > 0 ? sessionSkillIds : undefined,
      imageAttachments,
      voiceMode: currentVoiceMode,
    });
  };

  // 更新函数 refs，确保它们始终指向最新的函数
  useEffect(() => {
    handleStartSessionRef.current = handleStartSession;
    handleContinueSessionRef.current = handleContinueSession;
  }, [handleStartSession, handleContinueSession]);

  const handleStopSession = async () => {
    if (!currentSession) return;
    if (currentSession.id.startsWith('temp-') && pendingStartRef.current) {
      pendingStartRef.current.cancelled = true;
    }
    await coworkService.stopSession(currentSession.id);
  };

  // --- 语音会话流程服务：睡眠计时随主窗生命周期（本组件常驻挂载，切视图仅隐藏不卸载） ---
  useEffect(() => {
    voiceFlowService.init();
    return () => {
      voiceFlowService.dispose();
    };
  }, []);

  // --- 虚拟形象头顶动作（avatar 窗口 → 主进程转发）：开启/停止语音模式、终止任务、提交新任务 ---
  // 本组件在 App 中常驻挂载（切视图仅隐藏不卸载），语音通话管线（ASR/录音回调）与
  // 本监听随组件跨视图存活——任意界面下语音模式维持、任务框可挂断/终止/发起。
  useEffect(() => {
    const off = window.electron.ipcRenderer.on('avatar:quickAction', (payload: { action: string; text?: string; sessionId?: string } | string) => {
      // 主进程现统一发对象载荷；字符串兼容旧 preload（热重载窗口期）
      const msg = typeof payload === 'string' ? { action: payload } : payload;
      const voice = store.getState().voice;
      if (msg.action === 'startCall') {
        // 幂等保护：handleToggleCall 是切换语义，通话中误按"开启"不能把通话挂断
        if (!voice.isInCall) void handleToggleCall();
      } else if (msg.action === 'endCall') {
        if (voice.isInCall) void handleToggleCall();
      } else if (msg.action === 'submitTask') {
        // 虚拟人输入条直接提交：已有正式会话（非临时）走 continue 管线——流式中经
        // handleContinueSession 的 interrupt 语义安全追加（直接 startSession 会对
        // running 会话双跑）；无会话/临时会话走主页同款发起管线
        const text = String(msg.text || '').trim();
        if (!text) return;
        const session = store.getState().cowork.currentSession;
        if (session && !session.id.startsWith('temp-')) {
          void handleContinueSessionRef.current?.(text);
        } else {
          void handleStartSessionRef.current?.(text);
        }
      } else if (msg.action === 'stopTask') {
        // 带 sessionId 定点终止（多任务框各自停止键）；缺省终止当前会话
        if (msg.sessionId) {
          if (msg.sessionId.startsWith('temp-') && pendingStartRef.current) {
            pendingStartRef.current.cancelled = true;
          }
          void coworkService.stopSession(msg.sessionId);
          return;
        }
        // 与 handleStopSession 同语义，但经 store.getState() 现取避免闭包陈旧
        const session = store.getState().cowork.currentSession;
        if (!session) return;
        if (session.id.startsWith('temp-') && pendingStartRef.current) {
          pendingStartRef.current.cancelled = true;
        }
        void coworkService.stopSession(session.id);
      }
    });
    return off;
  }, [handleToggleCall]);

  // 语音/任务状态回传虚拟形象窗口（快捷工具条按钮样式跟随：语音键配色、任务键纸飞机/停止双态；
  // voiceInteractionMode/agentName 供常驻播报卡标题「角色名·会话模式」，agentName 取
  // 激活 persona，切换后下次状态变化自愈）
  useEffect(() => {
    window.electron.ipcRenderer.send('avatar:voiceStateChanged', {
      voiceModeEnabled,
      isInCall,
      isStreaming,
      voiceInteractionMode,
      agentName: personaService.getActive()?.name || undefined,
    });
  }, [voiceModeEnabled, isInCall, isStreaming, voiceInteractionMode]);

  // Get selected quick action
  const selectedAction = React.useMemo(() => {
    return quickActions.find(action => action.id === selectedActionId);
  }, [quickActions, selectedActionId]);

  // Handle quick action button click: select action + activate skill in one batch
  const handleActionSelect = (actionId: string) => {
    dispatch(selectAction(actionId));
    const action = quickActions.find(a => a.id === actionId);
    if (action) {
      const targetSkill = skills.find(s => s.id === action.skillMapping);
      if (targetSkill) {
        dispatch(setActiveSkillIds([targetSkill.id]));
      }
    }
  };

  // When the mapped skill is deactivated from input area, restore the QuickActionBar
  useEffect(() => {
    if (!selectedActionId) return;
    const action = quickActions.find(a => a.id === selectedActionId);
    if (action) {
      const skillStillActive = activeSkillIds.includes(action.skillMapping);
      if (!skillStillActive) {
        dispatch(clearSelection());
      }
    }
  }, [activeSkillIds]);

  // Handle prompt selection from QuickAction
  const handleQuickActionPromptSelect = (prompt: string) => {
    // Fill the prompt into input
    promptInputRef.current?.setValue(prompt);
    promptInputRef.current?.focus();
  };

  // 外部预填输入框（App 入口如形象页「创建卡通形象」）：首页/会话详情两个输入分支
  // 经下传的 promptInputRef 共用同一 ref，会话进行中也能正确填入当前输入框
  useEffect(() => {
    if (!chatPrefill) return;
    promptInputRef.current?.setValue(chatPrefill.text);
    promptInputRef.current?.focus();
    onChatPrefillConsumed?.();
  }, [chatPrefill, onChatPrefillConsumed]);

  // 注：单任务"小赖"模式下不再有"新建会话"快捷键（cowork:shortcut:new-session 监听已移除）

  if (!isInitialized) {
    return (
      <div className="flex-1 h-full flex flex-col dark:bg-claude-darkBg bg-claude-bg">
        <div className="draggable flex h-12 items-center justify-end px-4 border-b dark:border-claude-darkBorder border-claude-border shrink-0">
          <WindowTitleBar inline />
        </div>
        <div className="flex-1 flex items-center justify-center">
          <div className="dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {i18nService.t('loading')}
          </div>
        </div>
      </div>
    );
  }

  // When there's a current session, show the session detail view
  if (currentSession) {
    return (
      <>
        <CoworkSessionDetail
          onManageSkills={() => onShowSkills?.()}
          onContinue={handleContinueSession}
          onStop={handleStopSession}
          isSidebarCollapsed={isSidebarCollapsed}
          onToggleCall={handleToggleCall}
          voiceModeEnabled={voiceModeEnabled}
          promptInputRef={promptInputRef}
        />
      </>
    );
  }

  // Home view - no current session
  return (
    <div className="flex-1 flex flex-col dark:bg-claude-darkBg bg-claude-bg h-full">
      {/* Header */}
      <div className="draggable flex h-12 items-center justify-between px-4 border-b dark:border-claude-darkBorder border-claude-border shrink-0">
        <div className="non-draggable h-8 flex items-center">
          {isSidebarCollapsed && (
            <div className={`flex items-center gap-1 mr-2 ${isMac ? 'pl-[68px]' : ''}`}>
            </div>
          )}
        </div>
        <WindowTitleBar inline />
      </div>

      {/* Main Content - Trae IDE 风格：增加留白间距 */}
      <div className="flex-1 overflow-y-auto min-h-0">
        <div className="max-w-3xl mx-auto px-6 py-20 space-y-16">
          {/* Welcome Section with better visual */}
          <div className="text-center space-y-8 empty-state-enter">
            {/* Trae 风格 Logo 区域 - 更大的发光效果 */}
            <div className="relative inline-flex items-center justify-center">
              <div className="absolute inset-0 w-24 h-24 bg-claude-intelligent/15 rounded-full blur-2xl animate-pulse" />
              <div className="absolute inset-0 w-16 h-16 bg-claude-accent/10 rounded-full blur-xl animate-pulse" style={{ animationDelay: '0.5s' }} />
              <img 
                src="logo.png" 
                alt="logo" 
                className="relative w-16 h-16 mx-auto rounded-2xl shadow-elevated hover:shadow-modal transition-all duration-300 hover:scale-105"
              />
            </div>
            {/* Trae 风格标题 - 更紧凑但清晰 */}
            <div className="space-y-3">
              <h2 className="text-3xl font-bold tracking-tight dark:text-claude-darkText text-claude-text">
                {i18nService.t('coworkWelcome')}
              </h2>
              <p className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary max-w-lg mx-auto leading-relaxed">
                {i18nService.t('coworkDescription')}
              </p>
            </div>
            {/* Trae 风格功能徽章 - 使用智能绿点缀 */}
            <div className="flex items-center justify-center gap-3 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium dark:bg-claude-darkSurface bg-claude-surface dark:text-claude-darkTextSecondary text-claude-textSecondary dark:border-claude-darkBorder border-claude-border/50">
                <span className="w-1.5 h-1.5 rounded-full bg-claude-intelligent" />
                {i18nService.t('coworkBadgeAiCollab')}
              </span>
              <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium dark:bg-claude-darkSurface bg-claude-surface dark:text-claude-darkTextSecondary text-claude-textSecondary dark:border-claude-darkBorder border-claude-border/50">
                <span className="w-1.5 h-1.5 rounded-full bg-claude-accent" />
                {i18nService.t('coworkBadgeVoice')}
              </span>
              <span className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium dark:bg-claude-darkSurface bg-claude-surface dark:text-claude-darkTextSecondary text-claude-textSecondary dark:border-claude-darkBorder border-claude-border/50">
                <span className="w-1.5 h-1.5 rounded-full bg-purple-500" />
                {i18nService.t('coworkBadgeMultiModel')}
              </span>
            </div>
          </div>

          {/* Prompt Input Area - Trae 风格：突出 AI 对话核心 */}
          <div className="space-y-4 empty-state-enter" style={{ animationDelay: '0.1s' }}>
            <div className="rounded-2xl">
              <CoworkPromptInput
                ref={promptInputRef}
                onSubmit={handleStartSession}
                onStop={handleStopSession}
                isStreaming={isStreaming}
                placeholder={i18nService.t('coworkPlaceholder')}
                size="large"
                workingDirectory={config.workingDirectory}
                onWorkingDirectoryChange={async (dir: string) => {
                  await coworkService.updateConfig({ workingDirectory: dir });
                }}
                showFolderSelector={!voiceModeEnabled}
                showModelSelector={!voiceModeEnabled}
                onManageSkills={() => onShowSkills?.()}
                onToggleCall={handleToggleCall}
                voiceModeEnabled={voiceModeEnabled}
              />
            </div>
          </div>

          {/* Quick Actions */}
          <div className="space-y-4 empty-state-enter" style={{ animationDelay: '0.2s' }}>
            {selectedAction ? (
              <PromptPanel
                action={selectedAction}
                onPromptSelect={handleQuickActionPromptSelect}
              />
            ) : (
              <QuickActionBar actions={quickActions} onActionSelect={handleActionSelect} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default CoworkView;
