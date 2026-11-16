import { VoiceprintExtractor } from './VoiceprintExtractor';
import { VoiceprintMatcher } from './VoiceprintMatcher';
import { modelManager } from './modelManager';
import { configService } from './config';
import type {
  VoiceprintConfig,
  VoiceprintTemplate,
  VoiceprintRecognitionResult,
  VoiceprintRegistrationProgress,
  VoiceprintModelType,
  ThresholdMode,
} from '../types/voiceprint';
import { defaultVoiceprintConfig, voiceprintGuideTexts } from '../types/voiceprint';

/**
 * 声纹服务
 * 提供声纹注册、识别、管理的核心接口
 */
export class VoiceprintService {
  private extractor: VoiceprintExtractor;
  private matcher: VoiceprintMatcher;
  private config: VoiceprintConfig;
  private isInitialized: boolean = false;
  private registrationProgress: VoiceprintRegistrationProgress | null = null;
  private registrationGe2eEmbeddings: number[][] = [];
  private registrationMfccEmbeddings: number[][] = []; // MFCC 备份特征
  private registrationName: string = '';

  constructor() {
    this.config = defaultVoiceprintConfig;
    this.extractor = new VoiceprintExtractor();
    this.matcher = new VoiceprintMatcher();
  }

  /**
   * 初始化声纹服务
   */
  async init(): Promise<void> {
    console.log('[VoiceprintService] init() called');
    
    if (this.isInitialized) {
      console.log('[VoiceprintService] Already initialized, skipping');
      return;
    }

    try {
      console.log('[VoiceprintService] Loading config...');
      // 加载配置
      const appConfig = await configService.getConfig();
      this.config = appConfig.voiceprint || defaultVoiceprintConfig;
      console.log('[VoiceprintService] Config loaded, modelType:', this.config.modelType);

      console.log('[VoiceprintService] Initializing model manager...');
      // 初始化模型管理器
      await modelManager.init();
      console.log('[VoiceprintService] Model manager initialized');

      console.log('[VoiceprintService] Initializing extractor...');
      // 初始化特征提取器（即使模型加载失败也不抛出异常，会自动降级到 MFCC）
      try {
        await this.extractor.init();
        console.log('[VoiceprintService] Extractor initialized');
        
        // 同步模型类型（配置中的模型类型可能与 extractor 默认值不同）
        if (this.config.modelType !== this.extractor.getModelType()) {
          console.log(`[VoiceprintService] Syncing model type from ${this.extractor.getModelType()} to ${this.config.modelType}`);
          this.extractor.switchModel(this.config.modelType);
        }
      } catch (error) {
        console.warn('[VoiceprintService] Extractor initialization failed, will use MFCC fallback:', error);
      }

      // 初始化匹配器
      this.matcher.setThresholdMode(this.config.thresholdMode);

      this.isInitialized = true;

      // ONNX 模型延迟预热（错峰：avatar+5s / TTS+20s / ASR+30s / 声纹+45s），
      // 避免启动内存峰值导致渲染进程 OOM；期间首次识别/注册会经 ensureModel 按需加载
      if (this.config.enabled && this.config.modelType !== 'mfcc') {
        const warmupModel = this.config.modelType;
        setTimeout(() => {
          this.extractor.ensureModel(warmupModel).then((ok) => {
            if (!ok) console.warn('[VoiceprintService] deferred model warmup failed, MFCC fallback in effect');
          });
        }, 45_000);
      }
    } catch (error) {
      console.error('[VoiceprintService] Initialization failed:', error);
      // 即使配置加载失败，也尝试设置为已初始化状态，允许使用默认配置和 MFCC 模式
      this.isInitialized = true;
      console.warn('[VoiceprintService] Continuing with default config and MFCC fallback');
    }
  }

  /**
   * 获取当前配置
   */
  getConfig(): VoiceprintConfig {
    return this.config;
  }

  /**
   * 更新配置
   */
  async updateConfig(newConfig: Partial<VoiceprintConfig>): Promise<void> {
    this.config = { ...this.config, ...newConfig };

    // 更新匹配器阈值模式
    if (newConfig.thresholdMode) {
      this.matcher.setThresholdMode(newConfig.thresholdMode);
    }

    // 更新模型（同步切换，模型已在启动时预加载）
    if (newConfig.modelType && newConfig.modelType !== this.extractor.getModelType()) {
      this.extractor.switchModel(newConfig.modelType);
      modelManager.switchModel(newConfig.modelType);
    }

    // 保存配置
    const appConfig = await configService.getConfig();
    appConfig.voiceprint = this.config;
    await configService.updateConfig(appConfig);

    console.log('[VoiceprintService] Config updated');
  }

  /**
   * 检查声纹识别是否已启用
   */
  isEnabled(): boolean {
    return this.config.enabled && this.config.template !== null;
  }

  /**
   * 开始声纹注册流程
   * @param name - 用户自定义名称
   * @param onProgress - 进度回调
   */
  async startRegistration(
    name: string,
    onProgress?: (progress: VoiceprintRegistrationProgress) => void
  ): Promise<void> {
    this.registrationName = name;
    this.registrationGe2eEmbeddings = [];
    this.registrationMfccEmbeddings = []; // 清空 MFCC 备份
    this.registrationProgress = {
      step: 1,
      totalSteps: 3,
      status: 'recording',
      message: '请朗读引导语句进行录制',
    };

    onProgress?.(this.registrationProgress);
    console.log(`[VoiceprintService] Registration started for ${name}`);
  }

  /**
   * 处理注册音频
   * @param audioData - Int16Array 音频数据
   * @param step - 当前步骤 (1-3)
   * @param sampleRate - 音频采样率，默认 16000
   * @param onProgress - 进度回调
   */
  async processRegistrationAudio(
    audioData: Int16Array,
    step: number,
    sampleRate: number = 16000,
    onProgress?: (progress: VoiceprintRegistrationProgress) => void
  ): Promise<void> {
    if (!this.registrationProgress) {
      throw new Error('Registration not started');
    }

    try {
      // 更新进度：处理中
      this.registrationProgress = {
        step,
        totalSteps: 3,
        status: 'processing',
        message: `正在处理第 ${step} 次录制...`,
      };
      onProgress?.(this.registrationProgress);

      console.log(`[VoiceprintService] Processing registration audio: step=${step}, sampleRate=${sampleRate}, samples=${audioData.length}`);

      // 为 GE2E 模型提取特征（懒加载：首次注册时按需加载模型）
      if (await this.extractor.ensureModel('ge2e')) {
        try {
          const ge2eEmbedding = await this.extractor.extractWithModel(audioData, sampleRate, 'ge2e');
          this.registrationGe2eEmbeddings.push(ge2eEmbedding);
          console.log('[VoiceprintService] Registration step:', step, '- GE2E embedding:', ge2eEmbedding.length, 'dimensions');
        } catch (error) {
          console.warn('[VoiceprintService] GE2E extraction failed:', error);
        }
      }

      // 同时提取 MFCC 特征作为降级备份（无论选择哪个模型都生成）
      const mfccEmbedding = this.extractor.extractMFCC(audioData, sampleRate);
      this.registrationMfccEmbeddings.push(mfccEmbedding);
      console.log('[VoiceprintService] Registration step:', step, '- MFCC embedding:', mfccEmbedding.length, 'dimensions');

      // 更新进度：完成当前步骤
      if (step < 3) {
        this.registrationProgress = {
          step: step + 1,
          totalSteps: 3,
          status: 'recording',
          message: '请朗读引导语句进行录制',
        };
      } else {
        this.registrationProgress = {
          step: 3,
          totalSteps: 3,
          status: 'completed',
          message: '声纹注册完成',
        };
      }

      onProgress?.(this.registrationProgress);
      console.log(`[VoiceprintService] Registration step ${step} processed`);
    } catch (error) {
      this.registrationProgress = {
        step,
        totalSteps: 3,
        status: 'error',
        message: error instanceof Error ? error.message : '处理失败',
      };
      onProgress?.(this.registrationProgress);
      throw error;
    }
  }

  /**
   * 完成声纹注册
   */
  async completeRegistration(): Promise<VoiceprintTemplate> {
    // 检查至少有一个模型的特征或 MFCC 特征
    const hasGe2e = this.registrationGe2eEmbeddings.length >= 3;
    const hasMfcc = this.registrationMfccEmbeddings.length >= 3;

    if (!hasGe2e && !hasMfcc) {
      throw new Error('Registration incomplete: need 3 recordings');
    }

    // 对每组特征向量进行内部一致性验证
    // 检查3次录制的两两相似度，质量差的模板会提示用户重新录制
    const qualityErrors: string[] = [];

    if (hasGe2e) {
      const quality = this.matcher.validateTemplateQuality({
        id: 'temp', name: '', embeddings: this.registrationGe2eEmbeddings,
        createdAt: 0, updatedAt: 0,
      });
      console.log('[VoiceprintService] GE2E template quality:', quality);
      if (!quality.valid) {
        qualityErrors.push(`GE2E: ${quality.message}`);
      }
    }

    if (hasMfcc) {
      const quality = this.matcher.validateTemplateQuality({
        id: 'temp', name: '', embeddings: this.registrationMfccEmbeddings,
        createdAt: 0, updatedAt: 0,
      });
      console.log('[VoiceprintService] MFCC template quality:', quality);
      if (!quality.valid) {
        qualityErrors.push(`MFCC: ${quality.message}`);
      }
    }

    // 如果有特征质量不足，但是否全部特征都不可用？
    // 只要至少有一种特征通过验证，就允许注册
    if (qualityErrors.length >= (hasGe2e ? 1 : 0) + (hasMfcc ? 1 : 0)) {
      // 所有可用特征都未通过验证
      throw new Error(`声纹质量不足，请重新录制：${qualityErrors.join('；')}`);
    }

    // 创建声纹模板（包含所有模型的特征和 MFCC 备份特征）
    const template: VoiceprintTemplate = {
      id: `voiceprint_${Date.now()}`,
      name: this.registrationName,
      ge2eEmbeddings: hasGe2e ? this.registrationGe2eEmbeddings : undefined,
      mfccEmbeddings: hasMfcc ? this.registrationMfccEmbeddings : undefined,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    // 更新配置
    await this.updateConfig({ template });

    // 清理注册状态
    this.registrationGe2eEmbeddings = [];
    this.registrationMfccEmbeddings = [];
    this.registrationProgress = null;

    console.log('[VoiceprintService] Registration completed:', template.id);
    if (qualityErrors.length > 0) {
      console.warn('[VoiceprintService] Some features had quality warnings:', qualityErrors);
    }
    return template;
  }

  /**
   * 取消注册流程
   */
  cancelRegistration(): void {
    this.registrationGe2eEmbeddings = [];
    this.registrationMfccEmbeddings = [];
    this.registrationProgress = null;
    console.log('[VoiceprintService] Registration cancelled');
  }

  /**
   * 获取注册进度
   */
  getRegistrationProgress(): VoiceprintRegistrationProgress | null {
    return this.registrationProgress;
  }

  /**
   * 获取引导语句（随机选择）
   */
  getGuideText(): string {
    return voiceprintGuideTexts[Math.floor(Math.random() * voiceprintGuideTexts.length)];
  }

  /**
   * 获取指定步骤的引导语句（注册流程用，每步不同文本）
   * @param step - 当前步骤 (1-3)
   */
  getGuideTextForStep(step: number): string {
    return voiceprintGuideTexts[(step - 1) % voiceprintGuideTexts.length];
  }

  /**
   * 识别声纹
   * @param audioData - Int16Array 音频数据
   * @param sampleRate - 音频采样率，默认 16000
   * @returns 识别结果
   */
  async recognize(audioData: Int16Array, sampleRate: number = 16000): Promise<VoiceprintRecognitionResult> {
    // 高频路径（通话中每 200ms 一次）：不打过程日志，只留最终结果一行与错误

    if (!this.isEnabled()) {
      console.warn('[VoiceprintService] Recognition not enabled or no template');
      return {
        matched: false,
        similarity: 0,
        templateId: null,
        error: 'Voiceprint recognition not enabled or no template registered',
      };
    }

    try {
      // 按需确保当前模型已加载（懒加载：首次识别等待加载完成）
      await this.extractor.ensureModel(this.config.modelType);

      // 检查当前是否使用 MFCC 模式（ONNX 模型不可用）
      const usingMfcc = !this.extractor.isOnnxModelLoaded();

      // 根据当前模式提取特征
      const embedding = usingMfcc
        ? this.extractor.extractMFCC(audioData, sampleRate) // 使用 MFCC
        : await this.extractor.extract(audioData, sampleRate); // 使用当前选择的模型
      
      // 选择用于匹配的模板特征（根据当前模型类型选择）
      let templateEmbeddings: number[][] | undefined;
      let usingBackup = false;
      
      if (!usingMfcc) {
        // 使用 ONNX 模型，根据当前模型类型选择对应的模板特征
        if (this.config.modelType === 'ge2e') {
          templateEmbeddings = this.config.template!.ge2eEmbeddings;
        }
        
        // 如果当前模型的特征不存在，尝试使用 MFCC 备份
        if (!templateEmbeddings || templateEmbeddings.length === 0) {
          templateEmbeddings = this.config.template!.mfccEmbeddings;
          usingBackup = true;
        }
      } else {
        // 使用 MFCC 模式
        templateEmbeddings = this.config.template!.mfccEmbeddings;
        usingBackup = true;
      }
      
      // 检查是否有可用的模板特征
      if (!templateEmbeddings || templateEmbeddings.length === 0) {
        console.error('[VoiceprintService] No matching template embeddings found');
        return {
          matched: false,
          similarity: 0,
          templateId: this.config.template!.id,
          error: 'No matching template embeddings found for current model',
        };
      }
      
      // 匹配模板
      const templateToMatch = {
        ...this.config.template!,
        embeddings: templateEmbeddings
      };
      
      // 确定当前使用的模型类型（用于选择正确的阈值）
      const currentModelType: VoiceprintModelType = usingBackup ? 'mfcc' : this.config.modelType;
      
      const result = this.matcher.match(embedding, templateToMatch, currentModelType);

      return result;
    } catch (error) {
      console.error('[VoiceprintService] Recognition failed:', error);
      return {
        matched: false,
        similarity: 0,
        templateId: null,
        error: error instanceof Error ? error.message : 'Recognition failed',
      };
    }
  }

  /**
   * 删除声纹模板
   */
  async deleteTemplate(): Promise<void> {
    await this.updateConfig({ template: null });
    console.log('[VoiceprintService] Template deleted');
  }

  /**
   * 更新声纹模板名称
   */
  async updateTemplateName(name: string): Promise<void> {
    if (!this.config.template) {
      throw new Error('No template registered');
    }

    const updatedTemplate: VoiceprintTemplate = {
      ...this.config.template,
      name,
      updatedAt: Date.now(),
    };

    await this.updateConfig({ template: updatedTemplate });
    console.log('[VoiceprintService] Template name updated');
  }

  /**
   * 切换模型
   * @param modelType - 目标模型类型
   * @returns 切换结果，包含是否需要重新注册的提示
   */
  async switchModel(modelType: VoiceprintModelType): Promise<{ success: boolean; message?: string; requiresReRegistration: boolean }> {
    const currentTemplate = this.config.template;
    const oldModelType = this.config.modelType;
    
    if (oldModelType === modelType) {
      return { 
        success: true, 
        message: '已是当前模型，无需切换',
        requiresReRegistration: false 
      };
    }
    
    await this.updateConfig({ modelType });
    
    console.log(`[VoiceprintService] Model switched from ${oldModelType} to ${modelType}`);
    
    // 如果有模板，检查是否包含当前模型的特征向量
    if (currentTemplate) {
      // 检查当前模型类型对应的特征向量是否存在
      const hasEmbeddings = currentTemplate.ge2eEmbeddings && currentTemplate.ge2eEmbeddings.length > 0;
      
      if (!hasEmbeddings) {
        console.warn(`[VoiceprintService] Model switched to ${modelType}, but template doesn't have embeddings for this model.`);
        
        return {
          success: true,
          message: `模型已切换为 ${modelType}，但您的声纹模板中没有该模型的特征，请重新录制声纹`,
          requiresReRegistration: true,
        };
      }
    }
    
    return {
      success: true,
      message: `模型已成功切换为 ${modelType}`,
      requiresReRegistration: false,
    };
  }

  /**
   * 设置阈值模式
   */
  async setThresholdMode(mode: ThresholdMode): Promise<void> {
    await this.updateConfig({ thresholdMode: mode });
    console.log(`[VoiceprintService] Threshold mode set to ${mode}`);
  }

  /**
   * 设置识别间隔
   */
  async setRecognitionInterval(interval: number): Promise<void> {
    await this.updateConfig({ recognitionInterval: interval });
    console.log(`[VoiceprintService] Recognition interval set to ${interval}ms`);
  }

  /**
   * 设置识别失败时的行为
   */
  async setAllowAsrOnFailure(allow: boolean): Promise<void> {
    await this.updateConfig({ allowAsrOnFailure: allow });
    console.log(`[VoiceprintService] Allow ASR on failure: ${allow}`);
  }

  /**
   * 获取识别失败时是否允许ASR
   */
  getAllowAsrOnFailure(): boolean {
    return this.config.allowAsrOnFailure ?? false;
  }

  /**
   * 获取可用模型列表
   */
  getAvailableModels() {
    return modelManager.getAvailableModels();
  }

  /**
   * 检查服务是否已初始化
   */
  isReady(): boolean {
    return this.isInitialized;
  }

  /**
   * 获取特征提取器实例
   */
  getExtractor(): VoiceprintExtractor {
    return this.extractor;
  }

  /**
   * 销毁服务
   */
  destroy(): void {
    this.extractor.destroy();
    modelManager.destroy();
    this.isInitialized = false;
    console.log('[VoiceprintService] Destroyed');
  }
}

// 默认实例
export const voiceprintService = new VoiceprintService();