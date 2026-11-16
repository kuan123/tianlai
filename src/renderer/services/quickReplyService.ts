// 快速回答服务 - 意图管理中「快速回答」动作意图的即时回复引擎
// 原独立的规则引擎（config.quickReply.rules）已并入意图管理：
// 匹配 = 关联动作为 action_quick_reply 的意图语料子串命中；命中即播报意图话术并终止（不调用大模型）。
// 启用开关与模型二次加工配置仍保留在 config.quickReply。

import { store } from '../store';
import { apiService } from './api';
import { configService } from './config';
import { intentService } from './intentService';
import type { Intent } from '../types/intent';

const QUICK_REPLY_ACTION_ID = 'action_quick_reply';

class QuickReplyService {
  private enabled = true;
  private migrationPromise: Promise<void> | null = null;

  /**
   * 旧规则迁移（幂等）：config.quickReply.rules !== undefined 表示已迁移（[] 为哨兵）。
   * 写入哨兵放在 finally 中——即使意图写入失败也不会每次启动重复迁移。
   * 默认规则不再在此迁移：已全量预置进意图库（PRESET_INTENTS 的 action_quick_reply 条目，
   * 启动时 syncPresetIntents 补种）；此处仅迁移用户自定义的闲聊类（isChatOnly）规则。
   */
  async ensureMigrated(): Promise<void> {
    if (!this.migrationPromise) {
      this.migrationPromise = this.runMigration().catch((error) => {
        this.migrationPromise = null; // 失败后允许重试
        throw error;
      });
    }
    return this.migrationPromise;
  }

  private async runMigration(): Promise<void> {
    const config = configService.getConfig();
    const legacyConfigRules = config.quickReply?.rules;
    if (legacyConfigRules !== undefined && legacyConfigRules.length === 0) return; // 已迁移（[] 为哨兵）

    // 旧规则来源：仅用户自定义的闲聊类规则（默认规则已由预置意图覆盖）
    const legacyRules = legacyConfigRules
      ? legacyConfigRules
          .filter((r) => r.isChatOnly)
          .map((r) => ({ name: r.keywords[0] ?? '快速回答', keywords: r.keywords, reply: r.reply }))
      : [];

    try {
      if (legacyRules.length > 0) {
        // 触发意图库初始化（空库时 listIntents 会自动写入预置意图）；按 name 去重防与预置意图重复
        const existing = await intentService.listIntents();
        const existingNames = new Set(existing.map((i) => i.name));
        for (const rule of legacyRules) {
          if (!rule.reply || rule.keywords.length === 0 || existingNames.has(rule.name)) continue;
          const intent = intentService.createNewIntent(
            rule.name,
            '快速回答：命中语料直接播报话术',
            QUICK_REPLY_ACTION_ID,
            rule.reply
          );
          intent.corpusList = rule.keywords.map((kw) => ({
            id: `corpus_qr_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
            text: kw,
            createdAt: Date.now(),
          }));
          await intentService.saveIntent(intent);
        }
      }
    } finally {
      // 无论是否成功写入意图，写入哨兵避免每次启动重复迁移
      const quickReply = configService.getConfig().quickReply;
      configService.updateConfig({
        quickReply: { ...quickReply, enabled: quickReply?.enabled ?? true, rules: [] },
      });
    }
  }

  /**
   * 获取所有「快速回答」动作的意图
   */
  private async getQuickReplyIntents(): Promise<Intent[]> {
    await this.ensureMigrated();
    const intents = await intentService.listIntents();
    return intents.filter((i) => i.actionId === QUICK_REPLY_ACTION_ID);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  // 获取模型二次加工配置
  private getRefinementConfig(): { enabled: boolean; timeout: number } {
    const config = configService.getConfig();
    return {
      enabled: config.quickReply?.useModelRefinement ?? false,
      timeout: config.quickReply?.refinementTimeout ?? 3000,
    };
  }

  // 使用强匹配（子串匹配）在快速回答意图的语料中查找命中，返回该意图的话术
  async match(text: string): Promise<string | null> {
    // 优先读持久化配置（应用重启后开关状态仍生效）；未持久化时退回内存标志
    const effectiveEnabled = configService.getConfig().quickReply?.enabled ?? this.enabled;
    if (!effectiveEnabled) return null;

    // 快速回答仅语音模式生效（为语音通话提供即时 TTS 回执），文本输入不走规则匹配
    if (!store.getState().voice.voiceModeEnabled) return null;

    const trimmedText = text.trim();
    if (!trimmedText) return null;

    const intents = await this.getQuickReplyIntents();
    for (const intent of intents) {
      for (const corpus of intent.corpusList) {
        if (trimmedText.includes(corpus.text)) {
          return intent.response || '';
        }
      }
    }
    return null;
  }

  // 使用模型对回复进行二次加工
  async refineReply(originalReply: string, userInput: string): Promise<string> {
    const config = this.getRefinementConfig();
    const state = store.getState();
    const selectedModel = state.model.selectedModel;

    // 优先使用小模型，没有则使用当前选中的模型
    const availableModels = state.model.availableModels || [];
    const quickReplyModel = availableModels.find(m => m.isSmallModel) || selectedModel;

    if (!config.enabled) {
      return originalReply;
    }

    const timeoutPromise = new Promise<string>((_, reject) => {
      setTimeout(() => {
        reject(new Error('Model refinement timeout'));
      }, config.timeout);
    });

    const refinementPromise = (async (): Promise<string> => {
      const systemPrompt = `
你是一个话术优化助手。我会给你一个用户输入和一个基础回复，请你将基础回复优化得更加自然、友好、流畅，保持原意不变。

用户输入：${userInput}
基础回复：${originalReply}

要求：
1. 只返回一条最优回复，不要列出多个选项
2. 直接输出优化后的回复文本，不要有任何额外解释或说明
3. 回复要简洁自然，适合口语表达

输出：
        `.trim();

      try {
        const result = await apiService.chat(systemPrompt, undefined, [], { model: quickReplyModel, disableThinking: true });
        const refinedReply = result.content.trim();

        if (refinedReply && refinedReply.length > 0) {
          return refinedReply;
        } else {
          return originalReply;
        }
      } catch (error: any) {
        console.error('[QuickReplyService] [模型二次加工] 调用失败:', error);

        // 如果是小模型调用失败，尝试回退到当前选中的模型
        if (quickReplyModel.id !== selectedModel.id) {
          try {
            const result = await apiService.chat(systemPrompt, undefined, [], { model: selectedModel, disableThinking: true });
            const refinedReply = result.content.trim();
            if (refinedReply && refinedReply.length > 0) {
              return refinedReply;
            }
          } catch (fallbackError) {
            console.error('[QuickReplyService] [模型二次加工] 回退调用也失败:', fallbackError);
          }
        }

        throw error;
      }
    })();

    try {
      return await Promise.race([timeoutPromise, refinementPromise]);
    } catch (error) {
      console.error('[QuickReplyService] [模型二次加工] 超时或错误，使用回退:', error);
      return originalReply;
    }
  }

  // 获取匹配的回复并根据配置决定是否进行模型二次加工
  async getReply(text: string): Promise<string | null> {
    const originalReply = await this.match(text);
    if (!originalReply) {
      return null;
    }

    const config = this.getRefinementConfig();
    if (!config.enabled) {
      return originalReply;
    }

    try {
      return await this.refineReply(originalReply, text);
    } catch (error) {
      console.error('[QuickReplyService] [getReply] 二次加工失败:', error);
      return originalReply;
    }
  }
}

export const quickReplyService = new QuickReplyService();
