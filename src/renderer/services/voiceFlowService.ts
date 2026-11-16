/**
 * 语音会话流程服务（语音会话流程重构）
 * 承载任务调度主流程之外的基础能力：
 * - 睡眠模式计时（60s 无输入入睡、唤醒意图放行）
 * - 唤醒意图匹配（当前角色名 + extraWakeNames 别名）
 * - 小模型判定：有意义任务 / 肯定否定应答
 * - 智能改写（模型二次加工，注入场景上下文，§3.8）
 * - 快速回答话术的上屏与播报
 * 与 taskSchedulerService 存在运行时循环引用（均延迟到方法调用期），与
 * cowork ↔ taskScheduler 既有循环同模式。
 */

import { store } from '../store';
import type { AgentConfig } from '../types/agent';
import type { CoworkSession, CoworkMessage } from '../types/cowork';
import { apiService } from './api';
import { configService } from './config';
import { ttsService } from './ttsService';
import { personaService } from './personaService';
import { coworkService } from './cowork';
import { taskSchedulerService } from './taskScheduler';
import { addMessage, setCurrentSession } from '../store/slices/coworkSlice';
import {
  startSpeaking,
  confirmAnswered,
  setSleepMode,
  setAwaitingUserTaskInput,
} from '../store/slices/voiceSlice';

/** 智能改写的场景上下文（§3.8：注入场景信息，放开表达自由度） */
export interface RefinementContext {
  /** 最近一轮用户原话（ASR 文本，最能定基调） */
  lastUserUtterance?: string;
  /** 命中的动作/意图名（如"暂停任务""已加入队列"） */
  actionName?: string;
  /** 当前场景（任务运行中 / 任务完成 / 睡眠告别 / 唤醒引导……） */
  scene?: string;
  /** 当前角色名 */
  agentName?: string;
}

/** 新增话术/配置键的内置默认值（config.voice 未配置时回退） */
const VOICE_MESSAGE_DEFAULTS = {
  sleepFarewellResponse: '那你先忙，有什么需要就呼唤我的名字',
  wakeGuideResponse: '请问您有什么需要我做的',
  sleepWakeupResponse: '我在，请讲',
} as const;

type VoiceMessageKey = keyof typeof VOICE_MESSAGE_DEFAULTS;

// 最近一轮用户原话：供智能改写定基调
let lastUserUtterance = '';

export function setLastUserUtterance(text: string): void {
  lastUserUtterance = text;
}

/** 获取当前角色名：优先激活 persona（小赖/小天等，音色页切换即时生效，
 * personaService 缓存经 persona:changed 广播实时刷新），兜底 agent 名。
 * 注意：应用已单 agent 化，默认 agent 名恒为"默认助手"，不随角色切换，故 persona 优先。 */
function getAgentName(): string {
  const personaName = personaService.getActive()?.name?.trim();
  if (personaName) return personaName;
  const agentState = store.getState().agent;
  const currentAgent: AgentConfig | undefined = agentState.agents.find(a => a.id === agentState.currentAgentId) ?? agentState.agents[0];
  return currentAgent?.name?.trim() || '小赖';
}

/** 当前 agent 的 TTS 音色配置 */
function getAgentVoiceOptions(): { voiceId?: string; speechRate?: number; ttsEngine?: AgentConfig['ttsEngine'] } {
  const agentState = store.getState().agent;
  const currentAgent: AgentConfig | undefined = agentState.agents.find(a => a.id === agentState.currentAgentId);
  if (currentAgent?.voiceId) {
    return { voiceId: currentAgent.voiceId, speechRate: currentAgent.speechRate, ttsEngine: currentAgent.ttsEngine };
  }
  return {};
}

/** 组装智能改写上下文（自动携带最近用户原话与角色名） */
export function buildRefinementContext(scene?: string, actionName?: string): RefinementContext {
  return {
    lastUserUtterance: lastUserUtterance || undefined,
    actionName,
    scene,
    agentName: getAgentName(),
  };
}

/** 小模型选择：优先小模型，无则当前选中模型 */
function getQuickReplyModel() {
  const state = store.getState();
  const selectedModel = state.model.selectedModel;
  const availableModels = state.model.availableModels || [];
  return { quickReplyModel: availableModels.find(m => m.isSmallModel) || selectedModel, selectedModel };
}

/**
 * 智能改写（§3.8）：以当前角色口吻现场组织回应，注入场景上下文。
 * 未开启智能改写 / 超时 / 失败均回退原话术。
 */
export async function refineMessage(originalMessage: string, context?: RefinementContext): Promise<string> {
  const config = configService.getConfig();
  const enabled = config.quickReply?.useModelRefinement ?? false;
  const timeout = config.quickReply?.refinementTimeout ?? 3000;

  if (!enabled || !originalMessage.trim()) {
    return originalMessage;
  }

  const { quickReplyModel, selectedModel } = getQuickReplyModel();
  const ctx = context ?? {};
  const scene = ctx.scene || '语音对话';
  const agentName = ctx.agentName || getAgentName();
  const userLine = ctx.lastUserUtterance
    ? `用户刚才说："${ctx.lastUserUtterance}"`
    : '用户刚才没有说话';
  const actionLine = ctx.actionName ? `你命中的操作：${ctx.actionName}` : '';

  const systemPrompt = `
你是语音助手「${agentName}」，正在与用户进行语音对话。
当前场景：${scene}
${userLine}
${actionLine}
你的基础话术："${originalMessage}"

请以「${agentName}」的口吻，现场组织一句回应来替代基础话术。
要求：
1. 意思与基础话术等价，但表达完全自由——不得照抄原句句式或用词
2. 可以口语化、增删语气词、带一点情绪，可以自然呼应用户刚才说的话
3. 核心动作语义与关键信息（数字、任务名等）不可改变
4. 严禁编造任务状态、进度或结果——只能表达基础话术本身的含义："已加入队列"只能说已记下/在排队等待，不能说成已开始执行或进展顺利；"任务已结束"不能说成"跑完了/结果出来了/可以验收了"（结束也可能是被中断，不代表成功完成）；呼应用户的话时只能提及其中的任务名，不得臆测执行情况
5. 只输出一条纯文本回应，长度与原句相当，不要任何解释或说明

示例（同一基础话术"好的，已加入队列"在不同语境下的不同改写）：
- 用户说"帮我记一下等会查天气" → "好嘞，天气这条我记下了，忙完手头的就给你查"
- 用户说"再排一个写周报的" → "周报收到，排上了，前面还有点事没忙完呢"
禁止的改写（编造了状态与结果，绝对不允许）：
- 把"好的，已加入队列"改写成"那个编程任务已经跑完啦，结果都出来了"
- 把"任务已结束"改写成"全部跑完，可以验收了"
  `.trim();

  const timeoutPromise = new Promise<null>((resolve) => {
    setTimeout(() => resolve(null), timeout);
  });

  const refinementPromise = (async (): Promise<string | null> => {
    try {
      const result = await apiService.chat(systemPrompt, undefined, [], { model: quickReplyModel, disableThinking: true });
      const refined = result.content.trim();
      return refined || null;
    } catch (error) {
      console.error('[VoiceFlow] [智能改写] 小模型调用失败:', error);
      if (quickReplyModel.id !== selectedModel.id) {
        try {
          const result = await apiService.chat(systemPrompt, undefined, [], { model: selectedModel, disableThinking: true });
          const refined = result.content.trim();
          return refined || null;
        } catch (fallbackError) {
          console.error('[VoiceFlow] [智能改写] 回退调用也失败:', fallbackError);
        }
      }
      return null;
    }
  })();

  const refined = await Promise.race([timeoutPromise, refinementPromise]);
  return refined ?? originalMessage;
}

/** 唤醒名集合：当前角色名（激活 persona，切换即时生效）+ 配置别名（去重、大小写不敏感） */
export function getWakeNames(): string[] {
  const config = configService.getConfig();
  const names = [getAgentName(), ...(config.voice?.extraWakeNames ?? [])];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of names) {
    const trimmed = name?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/** 唤醒意图匹配：句中包含任一唤醒名（大小写不敏感） */
export function matchesWakeName(text: string): boolean {
  const lower = text.toLowerCase();
  return getWakeNames().some(name => lower.includes(name.toLowerCase()));
}

/** 小模型通用调用：超时/失败返回 null（调用方按 fail-safe 语义处理） */
async function chatWithSmallModel(prompt: string, timeoutMs: number): Promise<string | null> {
  const { quickReplyModel } = getQuickReplyModel();
  const timeoutPromise = new Promise<null>((resolve) => {
    setTimeout(() => resolve(null), timeoutMs);
  });
  const chatPromise = (async (): Promise<string | null> => {
    try {
      const result = await apiService.chat(prompt, undefined, [], { model: quickReplyModel, disableThinking: true });
      return result.content.trim() || null;
    } catch (error) {
      console.error('[VoiceFlow] 小模型调用失败:', error);
      return null;
    }
  })();
  return Promise.race([timeoutPromise, chatPromise]);
}

/** 从模型输出中提取 JSON 对象文本（容忍代码块围栏与前后缀文本） */
function extractJsonText(raw: string): string | null {
  const match = raw.match(/\{[\s\S]*\}/);
  return match ? match[0] : null;
}

/**
 * 有意义任务判定（§3.4）：本句是否包含明确可执行的任务指令（动作+对象）。
 * 超时/失败默认无意义（fail-safe：宁可多问一句引导语，不误执行任务）。
 */
export async function isMeaningfulTask(text: string): Promise<boolean> {
  const config = configService.getConfig();
  const timeout = config.quickReply?.refinementTimeout ?? 3000;

  const prompt = `
判断下面这句用户语音是否包含明确可执行的任务指令（既有动作又有对象）。
用户说："${text}"
无意义示例：单纯感叹（"哎"、"哈哈哈"）、只有称呼（"小赖"）、打招呼（"你好呀"）、自我更正（"我说错了"）
有意义示例："帮我查下天气"、"把刚才的结果整理成文档"、"打开音乐"
只输出 JSON：{"meaningful": true} 或 {"meaningful": false}
  `.trim();

  const raw = await chatWithSmallModel(prompt, timeout);
  if (!raw) return false;

  try {
    const parsed = JSON.parse(extractJsonText(raw) ?? '');
    return parsed.meaningful === true;
  } catch {
    return false;
  }
}

/**
 * 肯定/否定应答判定（确认态 B/C 直通用）。
 * 返回 'yes' | 'no' | 'unknown'；注意先判 unknown（'unknown'.includes('no') 为 true 的陷阱）。
 */
export async function judgeAffirmative(text: string, question: string): Promise<'yes' | 'no' | 'unknown'> {
  const config = configService.getConfig();
  const timeout = config.quickReply?.refinementTimeout ?? 3000;

  const prompt = `
你刚才向用户提出了一个问题：「${question}」
用户回复："${text}"
请判断该回复是肯定、否定还是无法确定。
只输出 yes、no、unknown 三者之一，不要输出任何其他内容。
  `.trim();

  const raw = await chatWithSmallModel(prompt, timeout);
  if (!raw) return 'unknown';

  const lower = raw.toLowerCase();
  if (lower.includes('unknown') || lower.includes('不确定')) return 'unknown';
  if (lower.includes('yes') || lower.includes('是') || lower.includes('好')) return 'yes';
  if (lower.includes('no') || lower.includes('不') || lower.includes('没')) return 'no';
  return 'unknown';
}

// ---------- 权限确认框语音应答（选择题映射） ----------

/** 选择题视图（AskUserQuestion toolInput.questions 解析形；引导播报与语音应答共用） */
export interface SpeechQuestionView {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

/**
 * 解析权限请求 toolInput.questions → SpeechQuestionView[]。
 * 解析口径与 CoworkPermissionModal 一致：只认对象形 options（string[] 丢弃）。
 */
export function parsePermissionQuestions(toolInput: unknown): SpeechQuestionView[] {
  if (!toolInput || typeof toolInput !== 'object') return [];
  const rawQuestions = (toolInput as Record<string, unknown>).questions;
  if (!Array.isArray(rawQuestions)) return [];

  return rawQuestions
    .map((question) => {
      if (!question || typeof question !== 'object') return null;
      const record = question as Record<string, unknown>;
      const options = Array.isArray(record.options)
        ? record.options
            .map((option) => {
              if (!option || typeof option !== 'object') return null;
              const optionRecord = option as Record<string, unknown>;
              if (typeof optionRecord.label !== 'string') return null;
              return {
                label: optionRecord.label,
                description: typeof optionRecord.description === 'string' ? optionRecord.description : undefined,
              };
            })
            .filter(Boolean) as { label: string; description?: string }[]
        : [];
      if (typeof record.question !== 'string' || options.length === 0) return null;
      return {
        question: record.question,
        header: typeof record.header === 'string' ? record.header : undefined,
        options,
        multiSelect: Boolean(record.multiSelect),
      } as SpeechQuestionView;
    })
    .filter(Boolean) as SpeechQuestionView[];
}

/** 删除类安全审批特征（对齐 src/main/libs/coworkSafetyPolicy 的常量）：两选项恰为 允许/拒绝本次操作 */
export function isSafetyApprovalQuestions(questions: SpeechQuestionView[]): boolean {
  return (
    questions.length === 1 &&
    questions[0].options.length === 2 &&
    questions[0].options[0].label === '允许本次操作' &&
    questions[0].options[1].label === '拒绝本次操作'
  );
}

/** 语音应答 → 选项映射结果（select 带选项下标/自由文本；deny 明确拒绝；unrelated 与题目无关不消费） */
export type SpeechQuestionMapping =
  | { action: 'select'; answers: Array<{ q: number; indices: number[]; other?: string }> }
  | { action: 'deny' }
  | { action: 'unrelated' };

/**
 * 把用户口答映射为选择题选项/自由文本/拒绝/无关。
 * 返回 null = 小模型超时/解析失败（调用方按「没听清」引导重说）。
 * 关键设计：返回选项下标而非 label 原文——渲染层按下标取精确 label 组装 answers，
 * 避免小模型复述 label 错一字导致主进程（安全审批校验/SDK answers）匹配失败。
 */
export async function mapSpeechToQuestionAnswers(
  speech: string,
  questions: SpeechQuestionView[],
  timeoutMs?: number,
): Promise<SpeechQuestionMapping | null> {
  const config = configService.getConfig();
  const timeout = timeoutMs ?? config.quickReply?.refinementTimeout ?? 3000;

  const listText = questions
    .map((q, i) => {
      const options = q.options
        .map((o, j) => `[${j}] ${o.label}${o.description ? `（${o.description}）` : ''}`)
        .join('、');
      return `Q${i}：${q.question}（${q.multiSelect ? '多选' : '单选'}）选项：${options}`;
    })
    .join('\n');

  const prompt = `
系统正在向用户弹出选择题，用户用语音作出了回答。请把回答映射为具体选项。
【题目】
${listText}
【用户说】"${speech}"
判断规则：
1. 用户表达指向某个/某些选项（说法可以近似，如"第一个""方案B"，也可按选项描述语义匹配）→ action=select，answers 每项 q=题号、indices=选项下标数组（单选恰好 1 个，多选可多个）
2. 用户给的是自由文本回答（问题期待具体内容如文件名、名字，不对应任何选项）→ action=select，answers 该项 indices 为空数组、other 字段携带用户原话
3. 用户明确想取消/拒绝/不做了 → action=deny
4. 用户的话与题目完全无关（自言自语、别的指令）→ action=unrelated（仅当完全无关才选它；语义接近任何选项就按规则 1/2 处理）
只输出 JSON：{"action":"select","answers":[{"q":0,"indices":[0],"other":""}]} 或 {"action":"deny"} 或 {"action":"unrelated"}
  `.trim();

  const raw = await chatWithSmallModel(prompt, timeout);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(extractJsonText(raw) ?? '');
    if (parsed.action === 'deny' || parsed.action === 'unrelated') {
      return { action: parsed.action };
    }
    if (parsed.action === 'select' && Array.isArray(parsed.answers)) {
      const answers = parsed.answers
        .map((a: { q?: unknown; indices?: unknown; other?: unknown }) => {
          const q = Number(a.q);
          if (!Number.isInteger(q) || q < 0 || q >= questions.length) return null;
          const indices = Array.isArray(a.indices)
            ? a.indices.map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < questions[q].options.length)
            : [];
          const other = typeof a.other === 'string' ? a.other.trim() : '';
          if (!indices.length && !other) return null;
          return { q, indices, other: other || undefined };
        })
        .filter(Boolean) as Array<{ q: number; indices: number[]; other?: string }>;
      if (answers.length) return { action: 'select', answers };
    }
  } catch {
    // 解析失败按「没听清」处理
  }
  return null;
}

class VoiceFlowService {
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private wasBusy = true;

  /**
   * 初始化（CoworkView 挂载时调用）：订阅 store，监控"忙→静"转换启动睡眠计时。
   * 忙 = 通话外 / TTS 播报中 / 大模型运行中 / 聆听 / 静默 / 睡眠。
   * store.voice.isSpeaking 仅头像模式下可靠（onSpeakingChanged 回传清零）；
   * 本地 TTS 由 ttsService.isActive 覆盖（piper 播报队列）。
   */
  init(): void {
    if (this.unsubscribeStore) return;
    this.wasBusy = true;
    this.unsubscribeStore = store.subscribe(() => {
      const busy = this.isBusyState();
      if (busy) {
        this.wasBusy = true;
        this.clearSleepTimer();
      } else if (this.wasBusy) {
        // 忙→静转换：机器人说完话或任务完成，启动睡眠计时
        this.wasBusy = false;
        this.armSleepTimer();
      }
    });
  }

  dispose(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.clearSleepTimer();
  }

  private isBusyState(): boolean {
    const state = store.getState();
    const voice = state.voice;
    if (!voice.isInCall || voice.sleepModeEnabled || voice.listenModeEnabled || voice.silentModeEnabled) {
      return true;
    }
    if (state.cowork.isStreaming) {
      return true;
    }
    if (voice.isSpeaking && ttsService.isAvatarEnabled()) {
      return true;
    }
    return ttsService.isActive;
  }

  /** 启动/重置睡眠计时（有效输入后重置；静默忽略路径不调用，照常入睡；
   *  设置「超时自动静默」关闭时不武装——持续保持语音模式） */
  armSleepTimer(): void {
    const state = store.getState();
    if (!state.voice.isInCall) return;
    this.clearSleepTimer();
    const config = configService.getConfig();
    if (config.voice?.sleepTimeoutEnabled === false) return;
    const timeoutMs = config.voice?.sleepTimeoutMs ?? 60000;
    this.sleepTimer = setTimeout(() => {
      this.handleSleepTimeout();
    }, timeoutMs);
  }

  private clearSleepTimer(): void {
    if (this.sleepTimer) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
  }

  /** 睡眠到期：确认态无应答一并取消（评审#3），播告别后入睡 */
  private async handleSleepTimeout(): Promise<void> {
    this.sleepTimer = null;
    // 计时期间开关被关掉：不再入睡（armSleepTimer 拦截后续武装，此处兜底在途计时）
    if (configService.getConfig().voice?.sleepTimeoutEnabled === false) return;
    if (this.isBusyState()) {
      // 到期时仍在忙（如长播报未结束）：重挂计时再等一轮，而不是死返回导致永不入睡
      this.armSleepTimer();
      return;
    }

    await this.cancelPendingConfirmations();

    const farewell = await this.getVoiceMessage('sleepFarewellResponse');
    const message = await refineMessage(farewell, buildRefinementContext('睡眠告别'));
    store.dispatch(startSpeaking({ messageId: null, kind: 'close', text: message }));
    ttsService.speak(message, { kind: 'close', voiceInteraction: true, ...getAgentVoiceOptions() });

    store.dispatch(setSleepMode(true));
  }

  /** 读取 config.voice 话术键（未配置回退内置默认值） */
  private getVoiceMessage(key: VoiceMessageKey): string {
    const config = configService.getConfig();
    return config.voice?.[key] || VOICE_MESSAGE_DEFAULTS[key];
  }

  /**
   * 播报 config.voice 话术（走智能改写链路）。
   * @param key config.voice 话术键
   * @param scene 智能改写场景
   * @param interrupt 是否打断当前播报
   */
  async speakVoiceMessage(key: VoiceMessageKey, scene: string, interrupt = false): Promise<void> {
    const original = this.getVoiceMessage(key);
    const message = await refineMessage(original, buildRefinementContext(scene));
    store.dispatch(startSpeaking({ messageId: null, kind: 'notify', text: message }));
    ttsService.speak(message, { kind: 'notify', interrupt, voiceInteraction: true, ...getAgentVoiceOptions() });
  }

  /**
   * 取消全部确认态（睡眠入睡时 / 切回 chat 模式 / 挂断时调用）：
   * A 主动回空答案（与 runner 自身 60s 超时等价，模型按空答案继续）；
   * B/C 清任务调度确认标志；D 清等待补充任务标志。
   */
  async cancelPendingConfirmations(): Promise<void> {
    const state = store.getState();

    // A：语音确认问答
    const pendingConfirm = state.voice.pendingConfirm;
    if (pendingConfirm) {
      try {
        await window.electron.cowork.respondVoiceConfirm({ requestId: pendingConfirm.requestId, answer: '' });
      } catch (error) {
        console.error('[VoiceFlow] respondVoiceConfirm failed on cancel:', error);
      }
      store.dispatch(confirmAnswered());
    }

    // B/C：任务调度确认标志
    taskSchedulerService.clearConfirmationStates();

    // D：等待补充任务
    if (store.getState().voice.awaitingUserTaskInput) {
      store.dispatch(setAwaitingUserTaskInput(false));
    }
  }

  /** 解析语音会话落点：当前会话，无则复用常驻"小赖"会话 */
  private async resolveVoiceSession(): Promise<CoworkSession | null> {
    let session = store.getState().cowork.currentSession;
    if (!session) {
      const xiaolaiId = coworkService.getXiaolaiSessionId();
      if (xiaolaiId) {
        session = await coworkService.loadSession(xiaolaiId);
      }
    }
    return session;
  }

  /**
   * 快速回答命中：上屏 + 落库（temp- 会话不落库）+ 播报话术并终止。
   * @param userText 用户原话
   * @param reply 已改写的话术
   */
  async speakQuickReply(userText: string, reply: string): Promise<void> {
    const now = Date.now();
    const skillIds = store.getState().skill.activeSkillIds;
    const userMessage: CoworkMessage = {
      id: `msg-user-${now}`,
      type: 'user',
      content: userText,
      timestamp: now,
      metadata: skillIds.length > 0 ? { skillIds } : undefined,
    };
    const replyMessage: CoworkMessage = {
      id: `quick-reply-${now + 1}`,
      type: 'assistant',
      content: reply,
      timestamp: now + 1,
      metadata: undefined,
    };

    const session = await this.resolveVoiceSession();
    if (session) {
      store.dispatch(addMessage({ sessionId: session.id, message: userMessage }));
      store.dispatch(addMessage({ sessionId: session.id, message: replyMessage }));
      if (!session.id.startsWith('temp-')) {
        await window.electron.cowork.addMessage(session.id, {
          type: 'user',
          content: userText,
          metadata: userMessage.metadata,
        });
        await window.electron.cowork.addMessage(session.id, {
          type: 'assistant',
          content: reply,
          metadata: undefined,
        });
      }
    } else {
      // 无任何会话：临时会话承载展示（不落库）
      const tempSession: CoworkSession = {
        id: `temp-chat-${now}`,
        title: userText.slice(0, 50) || '聊天',
        agentId: '',
        claudeSessionId: null,
        status: 'completed',
        pinned: false,
        createdAt: now,
        updatedAt: now,
        cwd: '',
        systemPrompt: '',
        executionMode: 'local',
        activeSkillIds: [],
        messages: [userMessage, replyMessage],
      };
      store.dispatch(setCurrentSession(tempSession));
    }

    ttsService.speak(reply, { kind: 'reply', interrupt: true, voiceInteraction: true, ...getAgentVoiceOptions() });
  }
}

export const voiceFlowService = new VoiceFlowService();
