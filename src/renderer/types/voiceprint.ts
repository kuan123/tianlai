// 声纹识别相关类型定义

/**
 * 声纹模型类型
 */
export type VoiceprintModelType = 'ge2e' | 'mfcc' | string;

/**
 * 识别阈值模式
 */
export type ThresholdMode = 'strict' | 'standard' | 'relaxed';

/**
 * 声纹模板结构（单个）
 */
export interface VoiceprintTemplate {
  id: string;                    // 模板ID
  name: string;                  // 用户自定义名称
  ge2eEmbeddings?: number[][];   // GE2E 模型特征向量集合
  mfccEmbeddings?: number[][];   // MFCC 特征向量集合（降级备份）
  embeddings?: number[][];       // 运行时特征向量集合（VoiceprintMatcher 输入，由 ge2e/mfcc 集合派生，不持久化）
  createdAt: number;             // 创建时间
  updatedAt: number;             // 更新时间
}

/**
 * 声纹配置结构
 */
export interface VoiceprintConfig {
  enabled: boolean;              // 是否开启声纹识别
  modelType: VoiceprintModelType; // 当前使用模型
  thresholdMode: ThresholdMode;  // 识别阈值模式
  recognitionInterval: number;   // 声纹识别间隔(ms)，默认200ms
  template: VoiceprintTemplate | null; // 单个声纹模板
  allowAsrOnFailure: boolean;    // 声纹识别失败时是否允许ASR识别，默认true
}

/**
 * 声纹识别结果
 */
export interface VoiceprintRecognitionResult {
  matched: boolean;              // 是否匹配成功
  similarity: number;            // 相似度分数 (0-1)
  templateId: string | null;     // 匹配的模板ID
  error?: string;                // 错误信息
}

/**
 * 声纹注册进度
 */
export interface VoiceprintRegistrationProgress {
  step: number;                  // 当前步骤 (1-3)
  totalSteps: number;            // 总步骤数
  status: 'recording' | 'processing' | 'completed' | 'error';
  message: string;               // 进度消息
}

/**
 * 声纹模型信息
 */
export interface VoiceprintModelInfo {
  type: VoiceprintModelType;
  name: string;
  description: string;
  loaded: boolean;
  path?: string;                 // 模型文件路径
}

/**
 * 默认声纹配置
 */
export const defaultVoiceprintConfig: VoiceprintConfig = {
  enabled: false,
  modelType: 'ge2e',
  thresholdMode: 'standard',
  recognitionInterval: 200,
  template: null,
  allowAsrOnFailure: true,
};

/**
 * 阈值模式对应的相似度阈值范围
 */
export const thresholdRanges: Record<ThresholdMode, { min: number; max: number; default: number }> = {
  strict: { min: 0.85, max: 0.95, default: 0.90 },
  standard: { min: 0.70, max: 0.85, default: 0.75 },
  relaxed: { min: 0.55, max: 0.70, default: 0.60 },
};

/**
 * MFCC模型的阈值模式对应的相似度阈值范围（MFCC相似度分布与深度学习模型不同）
 */
export const mfccThresholdRanges: Record<ThresholdMode, { min: number; max: number; default: number }> = {
  strict: { min: 0.60, max: 0.75, default: 0.65 },
  standard: { min: 0.45, max: 0.60, default: 0.50 },
  relaxed: { min: 0.30, max: 0.45, default: 0.35 },
};

/**
 * 预置引导语句（用于声纹录制）
 */
export const voiceprintGuideTexts: string[] = [
  '你好，我是小赖，很高兴认识你',
  '今天天气真好，适合出去散步',
  '我是一名AI助手，随时为你服务',
];