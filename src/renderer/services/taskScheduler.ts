/**
 * 任务调度服务
 * 处理语音模式下的任务队列管理和意图识别
 * 语音会话流程重构：handleVoiceInput 为主流程编排器（设计 §3.2），
 * 覆盖层（睡眠/聆听/静默）→ 交互模式（chat/任务）→ 确认态直通 →
 * 控制意图 → 唤醒门槛 → 有意义任务判定 → 入队/立即执行。
 */

import { store } from '../store';
import { recognizeIntent, getIntentResponseKey, getActionResponseKey, type IntentType } from './intentRecognition';
import { intentService } from './intentService';
import { configService } from './config';
import { coworkService } from './cowork';
import {
  addToQueue,
  updateTaskStatus,
  setCurrentTask,
  clearQueue,
  pauseCurrentTask,
  resumePausedTask,
  completeCurrentTask,
} from '../store/slices/coworkSlice';
import {
  startSpeaking,
  appendToListenBuffer,
  confirmAnswered,
  setSleepMode,
  setAwaitingUserTaskInput,
  setAwaitingTaskSupplement,
  enterChatMode,
  enterAgentMode,
} from '../store/slices/voiceSlice';
import { ttsService } from './ttsService';
import { quickReplyService } from './quickReplyService';
import {
  voiceFlowService,
  refineMessage,
  buildRefinementContext,
  matchesWakeName,
  isMeaningfulTask,
  judgeAffirmative,
  setLastUserUtterance,
  mapSpeechToQuestionAnswers,
  parsePermissionQuestions,
  isSafetyApprovalQuestions,
  type SpeechQuestionView,
} from './voiceFlowService';
import type { CoworkPermissionRequest } from '../types/cowork';

const MAX_QUEUE_SIZE = 3;
const IDLE_TIMEOUT_MS = 30000; // 30秒无操作超时

// 确认态 D3（暂停等待补充）下仍按常规处理的控制意图：
// 命中先清补充态再落回 N 分支（resume 除外——其守卫依赖补充态判定"有暂停"，
// 由 resume case 自身清态）。chatOnly 不在其中——N 里空闲时返回 false
// 会掉进唤醒门槛，补充态需保留到用户说出真正的补充指令/控制意图。
const SUPPLEMENT_CONTROL_INTENTS: ReadonlyArray<IntentType> = [
  'delete', 'deleteAll', 'clear', 'confirmNext', 'rejectNext', 'enterChatMode', 'enterAgentMode',
];

/**
 * 主流程处置结果：
 * - handled：已处理（含播报/入队），用户消息不上屏
 * - ignored：静默忽略（不上屏/不落库/不重置睡眠计时；TTS 打断保留在入口全局处理）
 * - chat：纯聊天链路（调用方走 apiService.chat）
 * - agent：任务直通链路（调用方走小赖会话 runner）
 */
export type VoiceFlowDisposition = 'handled' | 'ignored' | 'chat' | 'agent';

// 动作播报话术内置默认值（原「动作与话术」设置页已删除，此处即唯一默认源；
// 意图未配置专属话术时按此播报，意图设置页也读它展示/预填各动作的生效默认话术）
const DEFAULT_ACTION_MESSAGES: Record<string, string> = {
  listenModeBufferingResponse: '好的，继续说',
  queueFullResponse: '任务队列已满，请稍后再说',
  addToQueueResponse: '好的，已加入队列',
  busyChatResponse: '正在处理任务，请稍后再说',
  pauseAwaitSupplementResponse: '任务已暂停，请说出补充要求，我会继续执行',
  noRunningTaskResponse: '当前没有正在执行的任务',
  noPausedTaskResponse: '当前没有暂停的任务',
  resumeResponse: '已继续任务',
  deleteResponse: '已结束任务',
  deleteAllResponse: '已删除所有任务',
  clearResponse: '已清空任务队列',
  confirmNextResponse: '好的，开始执行下一个任务',
  rejectNextResponse: '好的，已取消下一个任务',
  nextTaskCancelledResponse: '已取消执行下一个任务',
  askEndTaskResponse: '是否结束当前任务？',
  askStartNextTaskResponse: '是否开始执行下一个任务？',
  startingNextTaskResponse: '好的，开始处理下一个任务',
  taskEndedResponse: '任务已结束',
  enterChatModeResponse: '已切换到聊天模式',
  enterAgentModeResponse: '已切换到任务模式',
  enterListenModeResponse: '已进入聆听模式，请说',
  exitListenModeResponse: '好的，已收到您的需求',
  exitListenModeEmptyResponse: '没有收到内容，已退出聆听模式',
  enterSilentModeResponse: '已进入静默模式',
  exitSilentModeResponse: '好的，我在听',
};

/**
 * 获取动作的生效默认播报话术：优先用户在旧版配置的 taskScheduler 话术，
 * 否则用内置默认值。无对应话术的动作（如纯聊天/快速回答）返回 undefined。
 * 供意图设置页展示与预填，与运行时 speakConfiguredMessage 回退链一致。
 */
export function getActionDefaultResponse(actionId: string): string | undefined {
  const key = getActionResponseKey(actionId);
  if (!key) return undefined;
  const config = configService.getConfig();
  return config.taskScheduler?.[key as keyof typeof config.taskScheduler] || DEFAULT_ACTION_MESSAGES[key];
}

class TaskSchedulerService {
  private idleTimeout: ReturnType<typeof setTimeout> | null = null;
  private awaitingNextTaskConfirmation = false;
  // 确认态 C：30s 空闲超时询问"是否结束当前任务"后的等待应答标志（原无标志缺陷，本次补齐）
  private awaitingEndTaskConfirmation = false;
  // 确认态 B/C 的提问文本快照（小模型判定肯定否定时作为上下文）
  private lastConfirmQuestion = '';

  /**
   * 处理语音输入（主流程编排器，设计 §3.2）
   * @param text ASR 识别的文本
   * @returns 处置结果（见 VoiceFlowDisposition）
   */
  async handleVoiceInput(text: string): Promise<VoiceFlowDisposition> {
    const trimmedText = text?.trim();
    if (!trimmedText) {
      return 'chat';
    }

    // 记录最近用户原话，供智能改写定基调
    setLastUserUtterance(trimmedText);

    const disposition = await this.processVoiceInput(trimmedText);

    // 有效输入重置睡眠计时（静默忽略路径不重置，照常入睡）
    if (disposition !== 'ignored') {
      voiceFlowService.armSleepTimer();
    }
    return disposition;
  }

  private async processVoiceInput(trimmedText: string): Promise<VoiceFlowDisposition> {
    // 重置空闲超时计时器（用户有输入，说明对话继续）
    this.resetIdleTimeout();

    let state = store.getState();

    // ========== B：睡眠覆盖层——只响应唤醒意图，未命中装没听见 ==========
    if (state.voice.sleepModeEnabled) {
      if (!matchesWakeName(trimmedText)) {
        console.log('[TaskScheduler] Sleep mode: no wake name, ignoring');
        return 'ignored';
      }
      // 命中唤醒：退出睡眠，原句重入主流程
      console.log('[TaskScheduler] Wake name matched, exiting sleep mode');
      store.dispatch(setSleepMode(false));
      await voiceFlowService.speakVoiceMessage('sleepWakeupResponse', '唤醒确认', true);
      state = store.getState();
    }

    // ========== C：聆听覆盖层——退出意图提交缓冲，其余入缓冲截断 ==========
    if (state.voice.listenModeEnabled) {
      const listenRecognition = recognizeIntent(trimmedText, await intentService.listIntents());
      if (listenRecognition.intent === 'exitListen') {
        console.log('[TaskScheduler] Exit listen intent detected, exiting listen mode');
        await intentService.handleVoiceModeIntent(
          'exitListen',
          state.voice.listenModeBuffer,
          listenRecognition.matchedIntent?.response
        );
        return 'handled';
      }
      store.dispatch(appendToListenBuffer(trimmedText));
      return 'handled'; // 截断处理，不创建任务
    }

    // ========== D：静默覆盖层——退出意图恢复，其余丢弃截断 ==========
    if (state.voice.silentModeEnabled) {
      const silentRecognition = recognizeIntent(trimmedText, await intentService.listIntents());
      if (silentRecognition.intent === 'exitSilent') {
        console.log('[TaskScheduler] Exit silent intent detected, exiting silent mode');
        await intentService.handleVoiceModeIntent(
          'exitSilent',
          state.voice.listenModeBuffer,
          silentRecognition.matchedIntent?.response
        );
        return 'handled';
      }
      return 'handled'; // 截断处理，丢弃内容
    }

    // ========== D2：权限确认直通（语音应答确认框） ==========
    // 弹框期间语音此前会被误当新任务：这里把口答交给小模型映射为选项/填充内容，
    // respondToPermission 自动恢复 LLM 流程。取 [0] 与 UI 展示（App.tsx）一致。
    // 必须在 E 意图识别/G 模式分流/L 确认态（A 态整句转发）之前。
    const pendingPerm = state.cowork.pendingPermissions[0];
    if (pendingPerm) {
      const disposition = await this.handlePermissionVoiceAnswer(pendingPerm, trimmedText);
      if (disposition !== 'passthrough') {
        return disposition;
      }
      // unrelated：不消费，落回常规流程（那句话可能是指令或闲聊）
    }

    // ========== E：意图识别（现状逻辑不变，单意图 best-match） ==========
    const awaitingConfirm = this.awaitingNextTaskConfirmation || this.awaitingEndTaskConfirmation;
    const recognitionResult = recognizeIntent(trimmedText, await intentService.listIntents(), awaitingConfirm);
    const intent = recognitionResult.intent;
    // 命中意图自带的话术（意图识别里配置），播报时优先使用
    const intentResponse = recognitionResult.matchedIntent?.response;

    // ========== F：聆听/静默全局意图——任意模式下执行（互斥切换由 intentService 处理） ==========
    if (intent === 'enterListen' || intent === 'exitListen' || intent === 'enterSilent' || intent === 'exitSilent') {
      await intentService.handleVoiceModeIntent(intent, state.voice.listenModeBuffer, intentResponse);
      return 'handled';
    }

    const isChatMode = state.voice.voiceInteractionMode === 'chat';

    // ========== G：交互模式分流 ==========
    if (isChatMode) {
      // H：命中「开启任务模式」→ 切换任务模式 + 播报（先于 quickReply，防语料截胡）
      if (intent === 'enterAgentMode') {
        await this.handleIntent(intent, intentResponse);
        return 'handled';
      }
      if (intent === 'enterChatMode') {
        return 'ignored'; // 已在 chat 模式，无事可做
      }

      // I：quickReply 判定（子串命中即播报话术并终止）
      const quickReply = await quickReplyService.match(trimmedText);
      if (quickReply && quickReply.trim()) {
        const refined = await refineMessage(quickReply, buildRefinementContext('快速回答'));
        await voiceFlowService.speakQuickReply(trimmedText, refined);
        return 'handled';
      }

      // J：纯聊天（现有链路，apiService.chat）
      return 'chat';
    }

    // ========== 任务模式分支 ==========
    // K：命中「进入聊天模式」→ 停当前任务 + 清空队列 + 切回 chat + 播报
    if (intent === 'enterChatMode') {
      await this.handleIntent(intent, intentResponse);
      return 'handled';
    }
    if (intent === 'enterAgentMode') {
      return 'ignored'; // 已在任务模式，无事可做
    }

    // ========== L：确认态直通（优先级 A > B=C > D） ==========
    // A：语音确认问答——整句作答案送回模型
    const pendingConfirm = state.voice.pendingConfirm;
    if (pendingConfirm) {
      console.log('[TaskScheduler] Confirm state A: forwarding answer to model');
      try {
        await window.electron.cowork.respondVoiceConfirm({
          requestId: pendingConfirm.requestId,
          answer: trimmedText,
        });
      } catch (error) {
        console.error('[TaskScheduler] respondVoiceConfirm failed:', error);
      }
      store.dispatch(confirmAnswered());
      return 'handled';
    }

    // B：等待"是否执行下一个任务"应答——小模型判肯定/否定（摆脱语料局限）
    if (this.awaitingNextTaskConfirmation) {
      const answer = await judgeAffirmative(trimmedText, this.lastConfirmQuestion || '是否开始执行下一个任务？');
      if (answer === 'yes') {
        await this.startNextTask();
        return 'handled';
      }
      if (answer === 'no') {
        this.awaitingNextTaskConfirmation = false;
        this.lastConfirmQuestion = '';
        await this.speakActionMessage('rejectNextResponse', undefined, '任务完成');
        return 'handled';
      }
      // unknown：落回常规判定（可能是控制意图等其他说法）
    }

    // C：等待"是否结束当前任务"应答——小模型判肯定/否定
    if (this.awaitingEndTaskConfirmation) {
      const answer = await judgeAffirmative(trimmedText, this.lastConfirmQuestion || '是否结束当前任务？');
      if (answer === 'yes') {
        this.awaitingEndTaskConfirmation = false;
        this.lastConfirmQuestion = '';
        await this.endCurrentTask();
        return 'handled';
      }
      if (answer === 'no') {
        this.awaitingEndTaskConfirmation = false;
        this.lastConfirmQuestion = '';
        return 'handled'; // 不播报，等用户继续说
      }
      // unknown：落回常规判定
    }

    // D：等待用户补充任务——整句直接作为任务文本（不再要求角色名）。
    // 入口有二：唤醒引导后（P 判无意义）/ 切入任务模式后（H1 首句免唤醒）
    if (state.voice.awaitingUserTaskInput) {
      console.log('[TaskScheduler] Confirm state D: dispatching supplemented task');
      store.dispatch(setAwaitingUserTaskInput(false));
      return await this.dispatchTaskText(trimmedText);
    }

    // ========== D3：暂停后等待用户补充（确认态，优先级 A > B=C > D > D3） ==========
    // 非控制意图的整句作为补充指令注入当前任务会话并自动继续；
    // 控制意图先清补充态落回 N 常规处理（聆听/静默意图在 F 分支已消化，到不了这里）
    if (state.voice.awaitingTaskSupplement) {
      if (intent === 'pause') {
        // 已在暂停等待态，重复喊暂停 → 重复引导（不清态）
        console.log('[TaskScheduler] Confirm state D3: already paused, re-guiding');
        await this.speakConfiguredMessage('pauseAwaitSupplementResponse', '任务暂停', true);
        return 'handled';
      }
      if (intent === 'resume') {
        // 不清态直接落 N 真恢复：resume 守卫以补充态判定"有暂停"，其自身负责清态
        console.log('[TaskScheduler] Confirm state D3: resume intent, resuming via N');
      } else if (!intent || !SUPPLEMENT_CONTROL_INTENTS.includes(intent)) {
        console.log('[TaskScheduler] Confirm state D3: injecting supplement and resuming');
        return await this.dispatchTaskSupplement(trimmedText);
      } else {
        console.log(`[TaskScheduler] Confirm state D3: control intent ${intent}, falling through`);
        store.dispatch(setAwaitingTaskSupplement(false));
      }
    }

    // ========== N：任务控制意图（模型运行中/全部结束均可执行） ==========
    if (intent) {
      const handled = await this.handleIntent(intent, intentResponse);
      if (handled) {
        return 'handled';
      }
      // chatOnly 空闲等返回 false 的场景继续向下判定
    }

    // ========== O：唤醒门槛——未命中角色名，静默装作没听见 ==========
    if (!matchesWakeName(trimmedText)) {
      console.log('[TaskScheduler] No wake name in agent mode, ignoring');
      return 'ignored';
    }

    // ========== P：小模型判定本句是否为有意义的任务 ==========
    if (!(await isMeaningfulTask(trimmedText))) {
      console.log('[TaskScheduler] Wake hit but not a meaningful task, guiding');
      await voiceFlowService.speakVoiceMessage('wakeGuideResponse', '唤醒引导', true);
      store.dispatch(setAwaitingUserTaskInput(true));
      return 'handled';
    }

    // ========== Q：走现有逻辑（入队/立即执行） ==========
    return await this.dispatchTaskText(trimmedText);
  }

  /**
   * D2：权限确认框语音应答——小模型把口答映射为选项选择/填充内容/拒绝，
   * respondToPermission 自动恢复 LLM 流程。
   * @returns 'handled' 本句已消费；'passthrough' 判定为与题目无关，不消费落回常规流程
   */
  private async handlePermissionVoiceAnswer(
    pendingPerm: CoworkPermissionRequest,
    text: string,
  ): Promise<'handled' | 'passthrough'> {
    const speakNotice = (message: string) => {
      store.dispatch(startSpeaking({ messageId: null, kind: 'notify', text: message }));
      // voiceInteraction：权限口答反馈属用户交互（全屏舞台期上舞台播报）
      ttsService.speak(message, { kind: 'notify', interrupt: true, voiceInteraction: true });
    };

    const questions = parsePermissionQuestions(pendingPerm.toolInput);

    // 安全审批（删除类操作）：是/否语义，复用 judgeAffirmative
    if (isSafetyApprovalQuestions(questions)) {
      const answer = await judgeAffirmative(text, questions[0].question);
      if (answer === 'yes') {
        await this.respondPermissionSelection(pendingPerm, questions, [{ q: 0, indices: [0] }]);
        return 'handled';
      }
      if (answer === 'no') {
        await this.respondPermissionDeny(pendingPerm);
        speakNotice('好的，已拒绝');
        return 'handled';
      }
      // unknown 必须消费：放行会被误当新任务执行（最危险分支）
      speakNotice('没听清，请说允许或拒绝');
      return 'handled';
    }

    // 非选择题的权限请求（主进程理论上只对 AskUserQuestion 弹框，兜底按允许/拒绝处理）
    if (!questions.length) {
      const answer = await judgeAffirmative(text, `是否允许执行 ${pendingPerm.toolName} 工具？`);
      if (answer === 'yes') {
        const ok = await coworkService.respondToPermission(pendingPerm.requestId, {
          behavior: 'allow',
          updatedInput: pendingPerm.toolInput ?? {},
        });
        if (ok) speakNotice('好的，已允许');
        return 'handled';
      }
      if (answer === 'no') {
        await this.respondPermissionDeny(pendingPerm);
        speakNotice('好的，已拒绝');
        return 'handled';
      }
      speakNotice('没听清，请说允许或拒绝');
      return 'handled';
    }

    const mapping = await mapSpeechToQuestionAnswers(text, questions);
    if (!mapping) {
      // 小模型超时/解析失败：引导重说并消费，不落回任务分发
      speakNotice('没听清，请直接说出选项内容');
      return 'handled';
    }

    if (mapping.action === 'deny') {
      await this.respondPermissionDeny(pendingPerm);
      speakNotice('好的，已拒绝');
      return 'handled';
    }

    if (mapping.action === 'unrelated') {
      return 'passthrough';
    }

    await this.respondPermissionSelection(pendingPerm, questions, mapping.answers);
    return 'handled';
  }

  /**
   * 按小模型映射的选项下标组装 answers（与手点 allow 完全同构：multiSelect 以 ||| 拼接，
   * 自由文本 other 优先），应答成功后播简短反馈。
   */
  private async respondPermissionSelection(
    pendingPerm: CoworkPermissionRequest,
    questions: SpeechQuestionView[],
    mapped: Array<{ q: number; indices: number[]; other?: string }>,
  ): Promise<void> {
    // 竞态防护：与手点/超时双发时以最新状态为准
    const stillPending = store
      .getState()
      .cowork.pendingPermissions.some(p => p.requestId === pendingPerm.requestId);
    if (!stillPending) return;

    const answers: Record<string, string> = {};
    const chosenLabels: string[] = [];
    for (const a of mapped) {
      const q = questions[a.q];
      if (!q) continue;
      const labels = a.indices.map(i => q.options[i]?.label).filter((l): l is string => Boolean(l));
      if (q.multiSelect) {
        const parts = [...labels, ...(a.other?.trim() ? [a.other.trim()] : [])];
        if (parts.length) {
          answers[q.question] = parts.join('|||');
          chosenLabels.push(...parts);
        }
      } else {
        const value = a.other?.trim() || labels[0];
        if (value) {
          answers[q.question] = value;
          chosenLabels.push(value);
        }
      }
    }
    if (!Object.keys(answers).length) return;

    const ok = await coworkService.respondToPermission(pendingPerm.requestId, {
      behavior: 'allow',
      updatedInput: { ...(pendingPerm.toolInput ?? {}), answers },
    });
    if (ok) {
      const labelSummary = chosenLabels.slice(0, 3).join('、');
      const message = labelSummary ? `好的，已选择${labelSummary}` : '好的，已确认';
      store.dispatch(startSpeaking({ messageId: null, kind: 'notify', text: message }));
      // voiceInteraction：权限口答确认属用户交互（全屏舞台期上舞台播报）
      ttsService.speak(message, { kind: 'notify', interrupt: true, voiceInteraction: true });
    }
  }

  /** 拒绝权限请求（对齐 CoworkPermissionModal.handleDeny 的 deny 形状） */
  private async respondPermissionDeny(pendingPerm: CoworkPermissionRequest): Promise<void> {
    await coworkService.respondToPermission(pendingPerm.requestId, {
      behavior: 'deny',
      message: 'Permission denied',
    });
  }

  /**
   * 任务分发：模型运行中入队（上限3，播报"已加入队列"），空闲立即执行（返回 agent 由调用方走 runner）
   */
  private async dispatchTaskText(trimmedText: string): Promise<VoiceFlowDisposition> {
    const state = store.getState();
    const isStreaming = state.cowork.isStreaming;

    if (isStreaming) {
      const taskQueue = state.cowork.taskQueue;
      if (taskQueue.length >= MAX_QUEUE_SIZE) {
        console.log(`[TaskScheduler] Queue full (${taskQueue.length}/${MAX_QUEUE_SIZE}), speaking queueFullResponse`);
        await this.speakConfiguredMessage('queueFullResponse', '任务运行中');
        return 'handled';
      }
      console.log(`[TaskScheduler] Adding task to queue (length: ${taskQueue.length})`);
      this.addTaskToQueue(trimmedText);
      await this.speakConfiguredMessage('addToQueueResponse', '任务运行中');
      return 'handled';
    }

    // 大模型空闲，直接处理新输入
    return 'agent';
  }

  /**
   * 确认态 D3 落点：补充指令注入当前任务会话并自动继续。
   * 补充指令本身即继续触发（无需再拼"继续"）；复用 startNextTask 的
   * continueSession 模式。无会话时退回常规分发兜底。
   */
  private async dispatchTaskSupplement(text: string): Promise<VoiceFlowDisposition> {
    const state = store.getState();
    store.dispatch(setAwaitingTaskSupplement(false));
    store.dispatch(resumePausedTask());

    if (state.cowork.currentSessionId) {
      console.log('[TaskScheduler] Injecting supplement into current session and resuming');
      await coworkService.continueSession({
        sessionId: state.cowork.currentSessionId,
        prompt: text,
        voiceMode: true,
      });
      return 'handled';
    }

    // 异常兜底：暂停态理应有会话，没有则按普通任务分发
    console.warn('[TaskScheduler] Supplement with no session, falling back to dispatchTaskText');
    return await this.dispatchTaskText(text);
  }

  /**
   * 处理意图操作
   * @param intent 意图类型
   * @param intentResponse 命中意图自带的话术（可选，播报时优先于全局配置）
   */
  private async handleIntent(intent: IntentType, intentResponse?: string): Promise<boolean> {
    // 处理 chatOnly 意图（纯聊天）
    if (intent === 'chatOnly') {
      const state = store.getState();
      const isProcessing = state.cowork.isProcessing;
      const isStreaming = state.cowork.isStreaming;
      const isBusy = isProcessing || isStreaming;

      if (isBusy) {
        await this.speakConfiguredMessage('busyChatResponse', '任务运行中');
        return true;
      }
      // 无任务执行中，正常处理
      return false; // 让调用者继续处理
    }

    const responseKey = getIntentResponseKey(intent);
    if (!responseKey) {
      return false;
    }

    switch (intent) {
      case 'pause': {
        // 真挂起：stopSession 中止 runner（会话保留可 continue，同 CoworkView 中断模式），
        // 置确认态 D3 等待用户补充——下一句整句注入当前任务并自动继续（processVoiceInput D3）
        const st = store.getState();
        if (st.voice.awaitingTaskSupplement) {
          // 双保险：D3 分支已拦截重复暂停，这里兜底（如经其他入口进来）
          await this.speakConfiguredMessage('pauseAwaitSupplementResponse', '任务暂停', true);
          return true;
        }
        const hasRunning = st.cowork.isStreaming || st.cowork.currentTaskId;
        if (!hasRunning) {
          console.log('[TaskScheduler] Pause: no running task');
          await this.speakConfiguredMessage('noRunningTaskResponse', '任务暂停', true);
          return true;
        }
        console.log('[TaskScheduler] Pausing: stopping session and awaiting supplement');
        if (st.cowork.isStreaming && st.cowork.currentSessionId) {
          await coworkService.stopSession(st.cowork.currentSessionId);
        }
        if (st.cowork.currentTaskId) {
          store.dispatch(pauseCurrentTask());
        }
        store.dispatch(setAwaitingTaskSupplement(true));
        await this.speakConfiguredMessage('pauseAwaitSupplementResponse', '任务暂停', true);
        return true;
      }
      case 'resume': {
        // 真恢复：continueSession 续跑当前任务（补充态下用户直接喊"继续"即原样续跑）
        const st = store.getState();
        const hasPaused = st.voice.awaitingTaskSupplement
          || st.cowork.taskQueue.some(t => t.status === 'paused')
          || (!st.cowork.isStreaming && st.cowork.currentTaskId);
        if (!hasPaused) {
          console.log('[TaskScheduler] Resume: no paused task');
          await this.speakConfiguredMessage('noPausedTaskResponse', '任务暂停', true);
          return true;
        }
        console.log('[TaskScheduler] Resuming: continuing session');
        store.dispatch(setAwaitingTaskSupplement(false));
        store.dispatch(resumePausedTask());
        if (st.cowork.currentSessionId) {
          await coworkService.continueSession({
            sessionId: st.cowork.currentSessionId,
            prompt: '继续执行当前任务',
            voiceMode: true,
          });
        }
        await this.speakActionMessage('resumeResponse', intentResponse, '任务运行中', true);
        return true;
      }
      case 'delete': {
        // 用户主动结束当前任务（已经包含播报逻辑）
        await this.endCurrentTask();
        return true; // 直接返回，不执行后面的播报
      }
      case 'deleteAll': {
        // 删除所有任务：流式中先真停（只清记账流照跑是假成功）
        const st = store.getState();
        if (st.cowork.isStreaming && st.cowork.currentSessionId) {
          await coworkService.stopSession(st.cowork.currentSessionId);
        }
        store.dispatch(clearQueue());
        break;
      }
      case 'clear': {
        // 清空所有任务（与deleteAll相同）
        const st = store.getState();
        if (st.cowork.isStreaming && st.cowork.currentSessionId) {
          await coworkService.stopSession(st.cowork.currentSessionId);
        }
        store.dispatch(clearQueue());
        break;
      }
      case 'confirmNext': {
        // 用户确认执行下一个任务
        if (this.awaitingNextTaskConfirmation) {
          await this.startNextTask();
        }
        return true;
      }
      case 'rejectNext': {
        // 用户拒绝执行下一个任务
        if (this.awaitingNextTaskConfirmation) {
          this.awaitingNextTaskConfirmation = false;
          this.lastConfirmQuestion = '';
          await this.speakActionMessage('rejectNextResponse', intentResponse, '任务完成');
        }
        return true;
      }
      case 'enterChatMode': {
        // K1：停止当前任务 + 清空队列 + 取消确认态 + 切回 chat + 播报
        console.log('[TaskScheduler] Switching to chat mode (stopping task & clearing queue)');
        const state = store.getState();
        if (state.cowork.isStreaming && state.cowork.currentSessionId) {
          await coworkService.stopSession(state.cowork.currentSessionId);
        }
        store.dispatch(clearQueue());
        await voiceFlowService.cancelPendingConfirmations();
        store.dispatch(enterChatMode());
        await this.speakActionMessage('enterChatModeResponse', intentResponse, '模式切换');
        return true;
      }
      case 'enterAgentMode': {
        // H1：切换任务模式 + 播报 + 置"等待补充任务"态（确认态 D）。
        // 单任务"小赖"模式下不建新会话（原 temp-chat 升级分支已删除，所有任务落小赖会话）
        // 首句免唤醒：用户刚显式切换，下一句就是任务指令——置 D 态后不经唤醒门槛，
        // 整句直接送模型（生命周期复用 D 态：下一句消费即清，挂断/入睡/切回 chat 均清）
        console.log('[TaskScheduler] Switching to agent mode');
        store.dispatch(enterAgentMode());
        store.dispatch(setAwaitingUserTaskInput(true));
        await this.speakActionMessage('enterAgentModeResponse', intentResponse, '模式切换');
        return true;
      }
      default:
        return false;
    }

    await this.speakActionMessage(responseKey, intentResponse);
    return true;
  }

  /**
   * 添加任务到队列
   * @param content 任务内容
   */
  private addTaskToQueue(content: string): void {
    const task = {
      id: `task_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      content,
      status: 'pending' as const,
      createdAt: Date.now(),
    };

    store.dispatch(addToQueue(task));
  }

  /**
   * 播报动作话术：意图自带话术优先（与快速回答一致，在意图识别里按意图配置），
   * 未配置则回退全局配置/内置默认。
   * @param configKey 全局话术配置键名
   * @param intentResponse 命中意图自带的话术（可选）
   * @param scene 智能改写场景（可选）
   * @param interrupt 是否打断当前 TTS 积压（控制反馈需打断，对齐 D2 权限播报惯例）
   */
  private async speakActionMessage(configKey: string, intentResponse?: string, scene?: string, interrupt = false): Promise<void> {
    const custom = intentResponse?.trim();
    if (custom) {
      const message = await refineMessage(custom, buildRefinementContext(scene));
      store.dispatch(startSpeaking({ messageId: null, kind: 'notify', text: message }));
      // voiceInteraction：意图动作话术属用户交互（全屏舞台期上舞台播报）
      ttsService.speak(message, { kind: 'notify', interrupt, voiceInteraction: true });
      return;
    }
    await this.speakConfiguredMessage(configKey, scene, interrupt);
  }

  /**
   * 播报配置的话术（支持模型二次加工）
   * @param configKey 配置键名
   * @param scene 智能改写场景（可选）
   * @param interrupt 是否打断当前 TTS 积压（可选）
   */
  private async speakConfiguredMessage(configKey: string, scene?: string, interrupt = false): Promise<void> {
    const config = configService.getConfig();
    const originalMessage = config.taskScheduler?.[configKey as keyof typeof config.taskScheduler] || DEFAULT_ACTION_MESSAGES[configKey];

    if (!originalMessage) {
      return;
    }

    // 根据配置决定是否进行模型二次加工（注入场景上下文）
    const message = await refineMessage(originalMessage, buildRefinementContext(scene));

    store.dispatch(startSpeaking({ messageId: null, kind: 'notify', text: message }));
    // voiceInteraction：配置话术（意图回退路径）同属用户交互（全屏舞台期上舞台播报）
    ttsService.speak(message, { kind: 'notify', interrupt, voiceInteraction: true });
  }

  /**
   * 获取当前任务队列状态
   */
  getQueueState() {
    const state = store.getState();
    return {
      queue: state.cowork.taskQueue,
      currentTaskId: state.cowork.currentTaskId,
      isProcessing: state.cowork.isProcessing,
    };
  }

  /**
   * 开始处理下一个任务
   */
  processNextTask(): void {
    const state = store.getState();
    const { taskQueue, currentTaskId } = state.cowork;

    // 找到下一个pending状态的任务
    const nextTask = taskQueue.find(task => task.status === 'pending');

    if (nextTask) {
      store.dispatch(updateTaskStatus({ taskId: nextTask.id, status: 'processing' }));
      store.dispatch(setCurrentTask(nextTask.id));
    } else if (!currentTaskId) {
      // 没有当前任务也没有待处理任务，设置isProcessing为false
      store.dispatch(setCurrentTask(null));
    }
  }

  /**
   * 重置空闲超时计时器
   */
  private resetIdleTimeout(): void {
    this.clearIdleTimeout();
    // 只有在有当前任务且大模型已经返回时才启动超时
    // 这里暂时不自动启动，等待会话完成后由外部调用 startIdleTimeout
  }

  /**
   * 启动空闲超时计时器
   * 大模型返回后开始计时，30秒无用户反馈则询问是否结束/执行下一个任务
   */
  startIdleTimeout(): void {
    this.clearIdleTimeout();
    this.idleTimeout = setTimeout(() => {
      this.handleIdleTimeout();
    }, IDLE_TIMEOUT_MS);
  }

  /**
   * 清除空闲超时计时器
   */
  private clearIdleTimeout(): void {
    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }
  }

  /**
   * 读取配置话术文本（不播报，用于快照确认提问）
   */
  private getConfiguredMessageText(configKey: string): string {
    const config = configService.getConfig();
    return config.taskScheduler?.[configKey as keyof typeof config.taskScheduler] || DEFAULT_ACTION_MESSAGES[configKey] || '';
  }

  /**
   * 处理空闲超时
   * 询问用户是否结束当前任务或开始下一个任务（补齐 C 态标志）
   */
  private async handleIdleTimeout(): Promise<void> {
    const state = store.getState();
    const { currentTaskId, taskQueue } = state.cowork;

    // 如果队列中没有待处理的任务，不需要询问（用户可能只是在聊天）
    const hasPendingTasks = taskQueue.some(task => task.status === 'pending');

    if (!hasPendingTasks) {
      return;
    }

    // 如果有当前任务，询问是否结束当前任务（确认态 C）
    if (currentTaskId) {
      this.awaitingEndTaskConfirmation = true;
      this.lastConfirmQuestion = this.getConfiguredMessageText('askEndTaskResponse');
      await this.speakConfiguredMessage('askEndTaskResponse', '任务完成');
    } else {
      // 没有当前任务但有待处理任务，询问是否开始下一个任务（确认态 B）
      this.awaitingNextTaskConfirmation = true;
      this.lastConfirmQuestion = this.getConfiguredMessageText('askStartNextTaskResponse');
      await this.speakConfiguredMessage('askStartNextTaskResponse', '任务完成');
    }
  }

  /**
   * 清除全部确认态标志（B/C/D3）与空闲计时器。
   * 睡眠入睡时 / 任务模式切回 chat / 挂断时经 voiceFlowService.cancelPendingConfirmations 调用。
   */
  clearConfirmationStates(): void {
    this.awaitingNextTaskConfirmation = false;
    this.awaitingEndTaskConfirmation = false;
    this.lastConfirmQuestion = '';
    store.dispatch(setAwaitingTaskSupplement(false));
    this.clearIdleTimeout();
  }

  /**
   * 开始下一个任务
   */
  private async startNextTask(): Promise<void> {
    const state = store.getState();
    const { taskQueue, currentSessionId } = state.cowork;

    // 找到下一个pending状态的任务
    const nextTask = taskQueue.find(task => task.status === 'pending');

    if (nextTask) {
      console.log(`[TaskScheduler] Starting next task: ${nextTask.id}`);
      this.awaitingNextTaskConfirmation = false;
      this.awaitingEndTaskConfirmation = false;
      this.lastConfirmQuestion = '';
      store.dispatch(updateTaskStatus({ taskId: nextTask.id, status: 'processing' }));
      store.dispatch(setCurrentTask(nextTask.id));
      await this.speakConfiguredMessage('startingNextTaskResponse', '任务运行中');

      // 触发会话继续处理下一个任务
      if (currentSessionId) {
        await coworkService.continueSession({
          sessionId: currentSessionId,
          prompt: nextTask.content,
          voiceMode: true,
        });
      }
    } else {
      this.awaitingNextTaskConfirmation = false;
      this.lastConfirmQuestion = '';
    }
  }

  /**
   * 完成当前任务
   */
  completeCurrentTask(): void {
    const state = store.getState();
    const { currentTaskId } = state.cowork;

    if (currentTaskId) {
      // 使用 Redux action 将任务标记为完成状态
      store.dispatch(completeCurrentTask());
    }

    // 检查是否有待处理的任务
    const pendingTasks = state.cowork.taskQueue.filter(task => task.status === 'pending');

    if (pendingTasks.length > 0) {
      // 有待处理任务，询问用户是否开始下一个（确认态 B）
      this.awaitingNextTaskConfirmation = true;
      this.lastConfirmQuestion = this.getConfiguredMessageText('askStartNextTaskResponse');
    }
    // 如果没有待处理任务，不需要做任何操作
  }

  /**
   * 用户主动结束任务
   */
  async endCurrentTask(): Promise<void> {
    const state = store.getState();
    const { currentTaskId, currentSessionId } = state.cowork;

    // 清除超时计时器与暂停补充态（任务已结束，补充语义失效）
    this.clearIdleTimeout();
    this.awaitingEndTaskConfirmation = false;
    store.dispatch(setAwaitingTaskSupplement(false));

    // 如果有正在运行的会话，先停止它
    if (currentSessionId) {
      await coworkService.stopSession(currentSessionId);
    }

    // 如果有当前任务，标记为完成
    if (currentTaskId) {
      store.dispatch(completeCurrentTask());
    }

    // 检查是否有待处理任务（使用最新状态）
    const latestState = store.getState();
    const pendingTasks = latestState.cowork.taskQueue.filter(task => task.status === 'pending');

    if (pendingTasks.length > 0) {
      // 有待处理任务，询问用户是否开始下一个（确认态 B）
      this.awaitingNextTaskConfirmation = true;
      this.lastConfirmQuestion = this.getConfiguredMessageText('askStartNextTaskResponse');
      await this.speakConfiguredMessage('askStartNextTaskResponse', '任务完成');
    } else {
      this.lastConfirmQuestion = '';
      // 场景用中性词"任务结束"：endCurrentTask 也覆盖用户中断场景，"任务完成"会误导改写模型编造结果
      await this.speakConfiguredMessage('taskEndedResponse', '任务结束');
    }
  }
}

export const taskSchedulerService = new TaskSchedulerService();
