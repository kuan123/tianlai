/**
 * 意图识别服务
 * 基于关键词匹配和相似度计算识别用户的任务控制意图
 */

import { Intent, IntentActionType, PRESET_ACTIONS, PRESET_INTENTS } from '../types/intent';

export type IntentType = 'pause' | 'resume' | 'delete' | 'deleteAll' | 'clear' | 'chatOnly' | 'confirmNext' | 'rejectNext' | 'enterListen' | 'exitListen' | 'enterSilent' | 'exitSilent' | 'enterChatMode' | 'enterAgentMode' | null;

/**
 * 意图识别结果
 */
export interface IntentRecognitionResult {
  intent: IntentType;
  actionType: IntentActionType | null;
  score: number;
  matchedIntent?: Intent;
}

/**
 * 文本预处理
 * 去除标点、语气词、重复片段，转换为小写
 */
function preprocess(text: string): string {
  if (!text) return '';
  
  let processed = text.trim().toLowerCase();
  
  // 去除标点符号
  processed = processed.replace(/[，,。.！!？?；;：:、/\\\|@#$%^&*(){}[\]<>""''`~·…—]/g, '');
  
  // 去除常见语气词
  const modalParticles = ['啊', '呀', '吧', '呢', '吗', '哦', '哈', '嘿', '唉', '嗯', '哦', '呀'];
  modalParticles.forEach(particle => {
    processed = processed.split(particle).join('');
  });
  
  // 去除重复字符（连续重复3次以上）
  processed = processed.replace(/(.)\1{2,}/g, '$1$1');
  
  // 去除多余空格
  processed = processed.replace(/\s+/g, '').trim();
  
  return processed;
}

/**
 * Jaccard相似度计算
 */
function jaccardSimilarity(text1: string, text2: string): number {
  if (!text1 || !text2) return 0;
  
  const set1 = new Set(text1.split(''));
  const set2 = new Set(text2.split(''));
  
  const intersection = [...set1].filter(x => set2.has(x)).length;
  const union = set1.size + set2.size - intersection;
  
  return union === 0 ? 0 : intersection / union;
}

/**
 * 计算文本相似度得分
 * 使用多种方法综合计算
 */
function calculateScore(inputText: string, corpusText: string): number {
  const processedInput = preprocess(inputText);
  const processedCorpus = preprocess(corpusText);
  
  if (!processedInput || !processedCorpus) return 0;
  
  // 完全匹配得分
  if (processedInput === processedCorpus) {
    return 1.0;
  }
  
  // 包含匹配得分
  if (processedInput.includes(processedCorpus)) {
    return 0.9;
  }
  
  // Jaccard相似度
  const jaccard = jaccardSimilarity(processedInput, processedCorpus);
  
  return jaccard;
}

/**
 * 从数据库意图转换为简单意图类型
 */
function mapActionTypeToIntentType(actionType: IntentActionType): IntentType {
  switch (actionType) {
    case 'pauseTask':
      return 'pause';
    case 'resumeTask':
      return 'resume';
    case 'endTask':
      return 'delete';
    case 'deleteAllTasks':
      return 'deleteAll';
    case 'clearQueue':
      return 'clear';
    case 'chatOnly':
      return 'chatOnly';
    case 'confirmNextTask':
      return 'confirmNext';
    case 'rejectNextTask':
      return 'rejectNext';
    case 'enterListenMode':
      return 'enterListen';
    case 'exitListenMode':
      return 'exitListen';
    case 'enterSilentMode':
      return 'enterSilent';
    case 'exitSilentMode':
      return 'exitSilent';
    case 'enterChatMode':
      return 'enterChatMode';
    case 'enterAgentMode':
      return 'enterAgentMode';
    default:
      return null;
  }
}

/**
 * 获取动作类型对应的意图类型
 */
function getActionTypeFromActionId(actionId: string): IntentActionType | null {
  const action = PRESET_ACTIONS.find(a => a.id === actionId);
  return action?.type || null;
}

/**
 * 对给定意图列表打分取最高分（原 recognizeIntent 主循环原样抽出，评分算法不变）
 */
function scoreIntentList(
  text: string,
  intents: Intent[],
  awaitingConfirmation?: boolean,
): { intent: IntentType; score: number; matchedIntent: Intent | null } {
  let bestIntent: IntentType = null;
  let bestScore = 0;
  // 命中的具体意图实体（携带 intent.response 意图话术，供播报时优先使用）
  let matchedIntent: Intent | null = null;

  for (const intent of intents) {
    // 快速回答意图由 quickReplyService 独立消费（先于本函数执行且命中即终止），
    // 此处跳过，避免其语料高分匹配抢占任务意图的打分结果
    if (getActionTypeFromActionId(intent.actionId) === 'quickReply') continue;
    for (const corpus of intent.corpusList) {
      let score = calculateScore(text, corpus.text);

      // 当系统正在等待用户确认下一个任务时，调整意图优先级
      if (awaitingConfirmation) {
        const actionType = getActionTypeFromActionId(intent.actionId);
        const mappedIntent = actionType ? mapActionTypeToIntentType(actionType) : null;

        // 提高确认/拒绝下一个任务意图的权重
        if (mappedIntent === 'confirmNext' || mappedIntent === 'rejectNext') {
          score = Math.min(1.0, score * 1.2); // 增加20%权重
        }

        // 降低纯聊天意图的权重（避免"好的"被识别为纯聊天）
        if (mappedIntent === 'chatOnly') {
          score = score * 0.7; // 降低30%权重
        }
      }

      if (score > bestScore) {
        bestScore = score;
        const actionType = getActionTypeFromActionId(intent.actionId);
        bestIntent = actionType ? mapActionTypeToIntentType(actionType) : null;
        matchedIntent = intent;
      }
    }
  }

  return { intent: bestIntent, score: bestScore, matchedIntent };
}

/**
 * 识别用户输入的意图（增强版）
 * 支持完全匹配和模糊匹配
 * @param text 用户输入的文本
 * @param intents 意图列表（可选，从数据库获取）
 * @param awaitingConfirmation 是否正在等待用户确认下一个任务
 * @returns 识别到的意图类型和匹配得分
 */
export function recognizeIntent(text: string, intents?: Intent[], awaitingConfirmation?: boolean): { intent: IntentType; score: number; matchedIntent: Intent | null } {
  if (!text || typeof text !== 'string') {
    return { intent: null, score: 0, matchedIntent: null };
  }

  // 使用传入的意图列表或预置意图
  const availableIntents = intents && intents.length > 0 ? intents : PRESET_INTENTS;

  // 设置阈值，低于阈值不匹配
  const threshold = 0.5;

  const primary = scoreIntentList(text, availableIntents, awaitingConfirmation);
  if (primary.intent && primary.score >= threshold) {
    return primary;
  }

  // 内置语料兜底：数据库意图列表低于阈值时，回落预置语料再判一轮。
  // 评分算法不变，仅数据源回落——存量库语料漂移/缺失不再导致任务控制指令
  // 漏识别（漏识别会落入唤醒门槛被当成新任务）。用户自定义意图在第一轮
  // 优先；兜底轮不携带意图话术（matchedIntent 置 null，播报走全局默认）。
  if (availableIntents !== PRESET_INTENTS) {
    const fallback = scoreIntentList(text, PRESET_INTENTS, awaitingConfirmation);
    if (fallback.intent && fallback.score >= threshold) {
      console.log(`[IntentRecognition] DB intents below threshold, preset fallback hit: ${fallback.intent} (${fallback.score})`);
      return { intent: fallback.intent, score: fallback.score, matchedIntent: null };
    }
  }

  return { intent: null, score: 0, matchedIntent: null };
}

/**
 * 获取意图对应的话术配置键名
 * @param intent 意图类型
 * @returns 对应的话术配置键名
 */
export function getIntentResponseKey(intent: IntentType): string | null {
  if (!intent) return null;

  const responseKeys: Record<string, string> = {
    pause: 'pauseAwaitSupplementResponse',
    resume: 'resumeResponse',
    delete: 'deleteResponse',
    deleteAll: 'deleteAllResponse',
    clear: 'clearResponse',
    confirmNext: 'confirmNextResponse',
    rejectNext: 'rejectNextResponse',
    enterChatMode: 'enterChatModeResponse',
    enterAgentMode: 'enterAgentModeResponse',
  };

  return responseKeys[intent] || null;
}

/**
 * 获取动作ID对应的话术配置键名（含聆听/静默模式动作，
 * 供意图设置页展示各动作的生效默认话术）
 */
export function getActionResponseKey(actionId: string): string | null {
  const modeKeys: Record<string, string> = {
    enterListen: 'enterListenModeResponse',
    exitListen: 'exitListenModeResponse',
    enterSilent: 'enterSilentModeResponse',
    exitSilent: 'exitSilentModeResponse',
  };
  const actionType = getActionTypeFromActionId(actionId);
  if (!actionType) return null;
  const intentType = mapActionTypeToIntentType(actionType);
  if (!intentType) return null;
  return getIntentResponseKey(intentType) || modeKeys[intentType] || null;
}