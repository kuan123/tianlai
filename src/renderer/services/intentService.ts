/**
 * 意图管理服务
 * 提供意图的CRUD操作和识别逻辑
 */

import { Intent, IntentAction, IntentCorpus, PRESET_INTENTS, PRESET_ACTIONS } from '../types/intent';
import { recognizeIntent, IntentType } from './intentRecognition';
import { store } from '../store';
import {
  setListenMode,
  clearListenBuffer,
  setSilentMode,
} from '../store/slices/voiceSlice';
import { ttsService } from './ttsService';
import { configService } from './config';
import { coworkService } from './cowork';

// 缓存意图数据
let cachedIntents: Intent[] = [];
let lastCacheTime = 0;
const CACHE_DURATION = 5000; // 5秒缓存

/**
 * 意图管理服务类
 */
class IntentService {
  /**
   * 获取所有意图（包含语料）
   */
  async listIntents(): Promise<Intent[]> {
    // 检查缓存
    const now = Date.now();
    if (now - lastCacheTime < CACHE_DURATION && cachedIntents.length > 0) {
      return cachedIntents;
    }

    try {
      const result = await window.electron.intent.list();
      
      if (result.success) {
        const intents: Intent[] = result.intents || [];
        
        // 如果数据库中没有意图，初始化预置意图
        if (intents.length === 0) {
          await this.initializePresetIntents();
          return PRESET_INTENTS;
        }
        
        // 获取每个意图的语料
        const intentsWithCorpus = await Promise.all(
          intents.map(async (intent) => {
            const corpusResult = await window.electron.intent.listCorpus(intent.id);
            const corpusList: IntentCorpus[] = corpusResult.success && corpusResult.corpusList ? corpusResult.corpusList : [];
            return { ...intent, corpusList };
          })
        );
        
        cachedIntents = intentsWithCorpus;
        lastCacheTime = now;
        return intentsWithCorpus;
      } else {
        console.error('Failed to list intents:', result.error);
        return PRESET_INTENTS;
      }
    } catch (error) {
      console.error('Error listing intents:', error);
      return PRESET_INTENTS;
    }
  }

  /**
   * 获取单个意图
   */
  async getIntent(id: string): Promise<Intent | null> {
    try {
      const result = await window.electron.intent.get(id);
      
      if (result.success && result.intent) {
        const corpusResult = await window.electron.intent.listCorpus(id);
        const corpusList: IntentCorpus[] = corpusResult.success && corpusResult.corpusList ? corpusResult.corpusList : [];
        return { ...result.intent, corpusList };
      }
      
      return null;
    } catch (error) {
      console.error('Error getting intent:', error);
      return null;
    }
  }

  /**
   * 保存意图
   */
  async saveIntent(intent: Intent): Promise<boolean> {
    try {
      const result = await window.electron.intent.save({
        id: intent.id,
        name: intent.name,
        description: intent.description,
        actionId: intent.actionId,
        isPreset: intent.isPreset,
        response: intent.response,
      });
      
      if (result.success) {
        // 保存语料
        for (const corpus of intent.corpusList) {
          await window.electron.intent.addCorpus({
            intentId: intent.id,
            corpusId: corpus.id,
            text: corpus.text,
          });
        }
        
        // 清除缓存
        this.clearCache();
        return true;
      }
      
      console.error('Failed to save intent:', result.error);
      return false;
    } catch (error) {
      console.error('Error saving intent:', error);
      return false;
    }
  }

  /**
   * 删除意图
   */
  async deleteIntent(id: string): Promise<boolean> {
    try {
      const result = await window.electron.intent.delete(id);
      
      if (result.success) {
        this.clearCache();
        return true;
      }
      
      console.error('Failed to delete intent:', result.error);
      return false;
    } catch (error) {
      console.error('Error deleting intent:', error);
      return false;
    }
  }

  /**
   * 添加语料
   */
  async addCorpus(intentId: string, text: string): Promise<boolean> {
    try {
      const corpusId = `corpus_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      const result = await window.electron.intent.addCorpus({
        intentId,
        corpusId,
        text,
      });
      
      if (result.success) {
        this.clearCache();
        return true;
      }
      
      console.error('Failed to add corpus:', result.error);
      return false;
    } catch (error) {
      console.error('Error adding corpus:', error);
      return false;
    }
  }

  /**
   * 删除语料
   */
  async removeCorpus(intentId: string, corpusId: string): Promise<boolean> {
    try {
      const result = await window.electron.intent.removeCorpus({
        intentId,
        corpusId,
      });
      
      if (result.success) {
        this.clearCache();
        return true;
      }
      
      console.error('Failed to remove corpus:', result.error);
      return false;
    } catch (error) {
      console.error('Error removing corpus:', error);
      return false;
    }
  }

  /**
   * 初始化预置意图
   */
  private async initializePresetIntents(): Promise<void> {
    for (const intent of PRESET_INTENTS) {
      await this.saveIntent(intent);
    }
  }

  /**
   * 同步预置意图（添加新的预置意图，不覆盖已存在的）。
   * 按 id 与 name 双重去重：name 命中同样跳过——旧版快速回答迁移种子使用随机 id，
   * 仅按 id 去重会与其预置条目（如打招呼/道谢/自我介绍）产生同名重复。
   * 另补种缺失的预置语料：预置意图新增语料后（如模式切换口语语料），存量库中
   * 同 id 意图不会自动获得——按语料 id 幂等补种（用户自定义语料不受影响）。
   */
  async syncPresetIntents(): Promise<void> {
    const existingIntents = await this.listIntents();
    const existingIds = new Set(existingIntents.map(i => i.id));
    const existingNames = new Set(existingIntents.map(i => i.name));
    let corpusSeeded = false;

    for (const preset of PRESET_INTENTS) {
      if (!existingIds.has(preset.id) && !existingNames.has(preset.name)) {
        console.log(`[IntentService] Adding new preset intent: ${preset.name}`);
        await this.saveIntent(preset);
        continue;
      }

      // 同 id 且同为预置的意图：补种缺失的预置语料
      // （仅按 id 命中；name 命中的旧迁移种子 id 不同，不在此列）
      const existing = existingIntents.find(i => i.id === preset.id);
      if (existing?.isPreset && preset.corpusList.length > 0) {
        const existingCorpusIds = new Set(existing.corpusList.map(c => c.id));
        for (const corpus of preset.corpusList) {
          if (!existingCorpusIds.has(corpus.id)) {
            await window.electron.intent.addCorpus({
              intentId: preset.id,
              corpusId: corpus.id,
              text: corpus.text,
            });
            corpusSeeded = true;
          }
        }
      }
    }

    if (corpusSeeded) {
      this.clearCache();
    }
  }

  /**
   * 清除缓存
   */
  clearCache(): void {
    cachedIntents = [];
    lastCacheTime = 0;
  }

  /**
   * 处理语音模式切换意图
   * @param intent 模式意图类型
   * @param listenBuffer 聆听模式缓冲区（退出时使用）
   * @returns 是否处理成功
   */
  async handleVoiceModeIntent(
    intent: 'enterListen' | 'exitListen' | 'enterSilent' | 'exitSilent',
    listenBuffer: string[],
    intentResponse?: string
  ): Promise<boolean> {
    const state = store.getState();

    // 默认话术配置
    const defaultMessages: Record<string, string> = {
      enterListenModeResponse: '已进入聆听模式，请说',
      exitListenModeResponse: '好的，已收到您的需求',
      exitListenModeEmptyResponse: '没有收到内容，已退出聆听模式',
      listenModeBufferingResponse: '好的，继续说',
      enterSilentModeResponse: '已进入静默模式',
      exitSilentModeResponse: '好的，我在听',
    };

    // 辅助方法：播报配置的话术。主播报（preferCustom）优先意图自带话术（与其他动作一致），
    // 未配置则回退全局配置/内置默认；模式切换过程中的附带播报不使用意图话术。
    // voiceInteraction：语音控制应答属用户交互，全屏舞台期上舞台播报
    const speakMessage = async (configKey: string, preferCustom = false) => {
      const config = configService.getConfig();
      const custom = preferCustom ? intentResponse?.trim() : '';
      const message = custom || config.taskScheduler?.[configKey as keyof typeof config.taskScheduler] || defaultMessages[configKey];
      if (message) {
        store.dispatch({ type: 'voice/startSpeaking', payload: { messageId: null, kind: 'notify', text: message } });
        await ttsService.speak(message, { kind: 'notify', voiceInteraction: true });
      }
    };

    switch (intent) {
      case 'enterListen': {
        // 如果已在静默模式，先退出
        if (state.voice.silentModeEnabled) {
          store.dispatch(setSilentMode(false));
          await speakMessage('exitSilentModeResponse');
        }
        // 进入聆听模式
        store.dispatch(setListenMode(true));
        store.dispatch(clearListenBuffer());
        await speakMessage('enterListenModeResponse', true);
        return true;
      }

      case 'exitListen': {
        if (!state.voice.listenModeEnabled) return true; // 不在聆听模式，不处理

        const buffer = [...listenBuffer]; // 复制缓冲区
        store.dispatch(setListenMode(false));
        store.dispatch(clearListenBuffer());

        await speakMessage(buffer.length > 0 ? 'exitListenModeResponse' : 'exitListenModeEmptyResponse', true);

        // 如果有累积内容，创建新任务
        if (buffer.length > 0) {
          const combinedContent = buffer.join('\n');
          const currentSession = state.cowork.currentSession;

          if (currentSession) {
            // 继续已有会话
            await coworkService.continueSession({
              sessionId: currentSession.id,
              prompt: combinedContent,
              voiceMode: true,
            });
          } else {
            // 创建新会话
            await coworkService.startSession({
              prompt: combinedContent,
              voiceMode: true,
            });
          }
        }
        return true;
      }

      case 'enterSilent': {
        // 如果已在聆听模式，先退出
        if (state.voice.listenModeEnabled) {
          store.dispatch(setListenMode(false));
          store.dispatch(clearListenBuffer());
          await speakMessage('exitListenModeResponse');
        }
        // 进入静默模式
        store.dispatch(setSilentMode(true));
        await speakMessage('enterSilentModeResponse', true);
        return true;
      }

      case 'exitSilent': {
        if (!state.voice.silentModeEnabled) return true; // 不在静默模式，不处理
        store.dispatch(setSilentMode(false));
        await speakMessage('exitSilentModeResponse', true);
        return true;
      }

      default:
        return false;
    }
  }

  /**
   * 识别意图（使用数据库中的意图）
   */
  async recognize(text: string): Promise<{ intent: Intent | null; score: number; intentType: IntentType }> {
    const intents = await this.listIntents();
    const result = recognizeIntent(text, intents);
    
    // 找到匹配的完整意图对象
    const matchedIntent = intents.find(intent => {
      const actionType = PRESET_ACTIONS.find(a => a.id === intent.actionId)?.type;
      switch (actionType) {
        case 'pauseTask':
          return result.intent === 'pause';
        case 'resumeTask':
          return result.intent === 'resume';
        case 'endTask':
          return result.intent === 'delete';
        case 'deleteAllTasks':
          return result.intent === 'deleteAll';
        case 'clearQueue':
          return result.intent === 'clear';
        default:
          return false;
      }
    }) || null;
    
    return {
      intent: matchedIntent,
      score: result.score,
      intentType: result.intent,
    };
  }

  /**
   * 获取所有可用动作
   */
  getAvailableActions(): IntentAction[] {
    return PRESET_ACTIONS;
  }

  /**
   * 创建新意图（response 仅快速回答动作使用）
   */
  createNewIntent(name: string, description: string, actionId: string, response?: string): Intent {
    return {
      id: `intent_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      name,
      description,
      actionId,
      response,
      corpusList: [],
      isPreset: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }
}

// 创建单例服务
export const intentService = new IntentService();