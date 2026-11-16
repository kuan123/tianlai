import type { VoiceprintTemplate, ThresholdMode, VoiceprintRecognitionResult, VoiceprintModelType } from '../types/voiceprint';
import { thresholdRanges, mfccThresholdRanges } from '../types/voiceprint';

/**
 * 声纹匹配器
 * 计算特征向量相似度，判断是否匹配
 */
export class VoiceprintMatcher {
  private thresholdMode: ThresholdMode;

  constructor(thresholdMode: ThresholdMode = 'standard') {
    this.thresholdMode = thresholdMode;
  }

  /**
   * 计算两个特征向量的余弦相似度
   * @param embedding1 - 第一个特征向量
   * @param embedding2 - 第二个特征向量
   * @returns 相似度分数 (0-1)
   */
  calculateCosineSimilarity(embedding1: number[], embedding2: number[]): number {
    if (embedding1.length !== embedding2.length) {
      throw new Error('Embedding dimensions must match');
    }
    
    let dotProduct = 0;
    let norm1 = 0;
    let norm2 = 0;
    
    for (let i = 0; i < embedding1.length; i++) {
      dotProduct += embedding1[i] * embedding2[i];
      norm1 += embedding1[i] ** 2;
      norm2 += embedding2[i] ** 2;
    }
    
    norm1 = Math.sqrt(norm1);
    norm2 = Math.sqrt(norm2);
    
    if (norm1 === 0 || norm2 === 0) {
      return 0;
    }
    
    return dotProduct / (norm1 * norm2);
  }

  /**
   * 计算与模板的相似度（使用中位数而非均值，更鲁棒）
   * 模板可能包含多个特征向量（多次录制）
   * @param embedding - 待匹配的特征向量
   * @param template - 声纹模板
   * @returns 相似度分数
   */
  calculateTemplateSimilarity(embedding: number[], template: VoiceprintTemplate): number {
    if (!template.embeddings || template.embeddings.length === 0) {
      return 0;
    }
    
    // 计算与模板中所有特征向量的相似度
    const similarities = template.embeddings.map(templateEmbedding => 
      this.calculateCosineSimilarity(embedding, templateEmbedding)
    );
    
    // 对相似度排序
    similarities.sort((a, b) => a - b);
    
    // 使用中位数相似度（更鲁棒，不受极端值影响）
    const mid = Math.floor(similarities.length / 2);
    const medianSimilarity = similarities.length % 2 !== 0 
      ? similarities[mid] 
      : (similarities[mid - 1] + similarities[mid]) / 2;
    
    return medianSimilarity;
  }

  /**
   * 判断是否匹配
   * @param similarity - 相似度分数
   * @param modelType - 模型类型（用于选择正确的阈值）
   * @returns 是否匹配
   */
  isMatch(similarity: number, modelType?: VoiceprintModelType): boolean {
    const threshold = this.getThreshold(modelType);
    return similarity >= threshold;
  }

  /**
   * 获取当前阈值（支持根据模型类型选择不同阈值）
   * @param modelType - 模型类型
   */
  getThreshold(modelType?: VoiceprintModelType): number {
    // 如果是MFCC模型，使用MFCC专用阈值
    if (modelType === 'mfcc') {
      return mfccThresholdRanges[this.thresholdMode].default;
    }
    // 其他模型使用默认阈值
    return thresholdRanges[this.thresholdMode].default;
  }

  /**
   * 设置阈值模式
   */
  setThresholdMode(mode: ThresholdMode): void {
    this.thresholdMode = mode;
  }

  /**
   * 获取当前阈值模式
   */
  getThresholdMode(): ThresholdMode {
    return this.thresholdMode;
  }

  /**
   * 匹配声纹
   * @param embedding - 待匹配的特征向量
   * @param template - 声纹模板
   * @param modelType - 模型类型（用于选择正确的阈值）
   * @returns 匹配结果
   */
  match(embedding: number[], template: VoiceprintTemplate, modelType?: VoiceprintModelType): VoiceprintRecognitionResult {
    try {
      // 检查特征向量质量
      const embeddingQuality = this.checkEmbeddingQuality(embedding);
      if (embeddingQuality < 0.1) {
        return {
          matched: false,
          similarity: 0,
          templateId: null,
          error: 'Low quality audio input',
        };
      }

      const similarity = this.calculateTemplateSimilarity(embedding, template);
      
      // 添加置信度评估
      const confidence = this.calculateConfidence(similarity, template, modelType);
      const matched = this.isMatch(similarity, modelType);
      
      console.log(`[VoiceprintMatcher] Match result: similarity=${similarity.toFixed(4)}, threshold=${this.getThreshold(modelType).toFixed(4)}, matched=${matched}, confidence=${confidence.toFixed(2)}, modelType=${modelType}`);
      
      return {
        matched,
        similarity,
        templateId: matched ? template.id : null,
      };
    } catch (error) {
      console.error('[VoiceprintMatcher] Matching failed:', error);
      return {
        matched: false,
        similarity: 0,
        templateId: null,
        error: error instanceof Error ? error.message : 'Matching failed',
      };
    }
  }

  /**
   * 检查特征向量质量
   * 通过计算特征向量的方差来评估质量
   * 对于已经归一化的特征向量（如 GE2E），使用不同的评估方法
   */
  private checkEmbeddingQuality(embedding: number[]): number {
    if (embedding.length === 0) return 0;
    
    // 计算 L2 范数
    const norm = Math.sqrt(embedding.reduce((sum, val) => sum + val * val, 0));
    
    // 如果已经是归一化的向量（范数接近 1），质量直接设为高
    if (norm > 0.9 && norm < 1.1) {
      return 1.0;
    }
    
    // 否则使用方差评估
    const mean = embedding.reduce((a, b) => a + b, 0) / embedding.length;
    const variance = embedding.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / embedding.length;
    
    return variance;
  }

  /**
   * 计算匹配置信度
   */
  private calculateConfidence(similarity: number, template: VoiceprintTemplate, modelType?: VoiceprintModelType): number {
    const threshold = this.getThreshold(modelType);
    
    if (similarity >= threshold) {
      // 匹配时的置信度
      const margin = (similarity - threshold) / (1 - threshold);
      const templateQuality = template.embeddings && template.embeddings.length >= 3 ? 1.0 : 0.7;
      return margin * templateQuality;
    } else {
      // 不匹配时的置信度
      const margin = (threshold - similarity) / threshold;
      return margin;
    }
  }

  /**
   * 批量匹配多个模板
   * @param embedding - 待匹配的特征向量
   * @param templates - 声纹模板列表
   * @returns 最佳匹配结果
   */
  matchBest(embedding: number[], templates: VoiceprintTemplate[]): VoiceprintRecognitionResult {
    if (templates.length === 0) {
      return {
        matched: false,
        similarity: 0,
        templateId: null,
        error: 'No templates available',
      };
    }
    
    // 计算所有模板的相似度
    const results = templates.map(template => ({
      template,
      similarity: this.calculateTemplateSimilarity(embedding, template),
    }));
    
    // 找到最高相似度的模板
    const bestResult = results.reduce((best, current) => 
      current.similarity > best.similarity ? current : best
    );
    
    const matched = this.isMatch(bestResult.similarity);
    
    return {
      matched,
      similarity: bestResult.similarity,
      templateId: matched ? bestResult.template.id : null,
    };
  }

  /**
   * 验证模板质量
   * 检查同一人多次录制的相似度是否一致
   */
  validateTemplateQuality(template: VoiceprintTemplate): { valid: boolean; consistency: number; message: string } {
    if (!template.embeddings || template.embeddings.length < 2) {
      return {
        valid: false,
        consistency: 0,
        message: 'Template requires at least 2 recordings',
      };
    }

    // 计算所有录制之间的相似度
    const similarities: number[] = [];
    const embeddings = template.embeddings;
    
    for (let i = 0; i < embeddings.length; i++) {
      for (let j = i + 1; j < embeddings.length; j++) {
        similarities.push(this.calculateCosineSimilarity(embeddings[i], embeddings[j]));
      }
    }

    // 计算平均相似度作为一致性指标
    const consistency = similarities.reduce((a, b) => a + b, 0) / similarities.length;
    
    if (consistency >= 0.7) {
      return {
        valid: true,
        consistency,
        message: `Template quality is good (consistency: ${consistency.toFixed(2)})`,
      };
    } else if (consistency >= 0.5) {
      return {
        valid: true,
        consistency,
        message: `Template quality is moderate (consistency: ${consistency.toFixed(2)}). Consider re-recording for better accuracy.`,
      };
    } else {
      return {
        valid: false,
        consistency,
        message: `Template quality is poor (consistency: ${consistency.toFixed(2)}). Please re-record.`,
      };
    }
  }
}