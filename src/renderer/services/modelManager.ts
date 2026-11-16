import type { VoiceprintModelType, VoiceprintModelInfo } from '../types/voiceprint';

/**
 * 声纹模型管理器
 * 管理声纹模型的加载、切换和状态
 */
export class ModelManager {
  private availableModels: Map<VoiceprintModelType, VoiceprintModelInfo> = new Map();
  private currentModel: VoiceprintModelType = 'ge2e';
  private isInitialized: boolean = false;

  constructor() {
    this.registerDefaultModels();
  }

  /**
   * 注册默认模型
   */
  private registerDefaultModels(): void {
    // GE2E 模型（推荐）
    this.availableModels.set('ge2e', {
      type: 'ge2e',
      name: 'GE2E',
      description: '通用声纹识别模型，训练灵活，适合自定义场景',
      loaded: false,
      path: 'models/voiceprint/ge2e.onnx',
    });

    // MFCC 模型（传统方法，不需要ONNX文件）
    this.availableModels.set('mfcc', {
      type: 'mfcc',
      name: 'MFCC',
      description: '传统声纹识别方法，基于信号处理，轻量级但准确率较低',
      loaded: true, // MFCC始终可用，不需要加载
      path: '', // MFCC不需要ONNX文件
    });
  }

  /**
   * 检查文件是否存在（通过 HTTP HEAD 请求，如果失败则尝试 GET 请求的前几个字节）
   */
  private async fileExists(url: string): Promise<boolean> {
    console.log(`[ModelManager] Checking file: ${url}`);
    
    // 首先尝试 HEAD 请求（更高效）
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000); // 增加超时时间到10秒
      
      const response = await fetch(url, { 
        method: 'HEAD',
        signal: controller.signal
      });
      
      clearTimeout(timeoutId);
      console.log(`[ModelManager] File check result: ${url} - ${response.ok ? 'exists' : 'not found'} (status: ${response.status})`);
      return response.ok;
    } catch (error) {
      console.log(`[ModelManager] HEAD request failed for ${url}: ${error instanceof Error ? error.message : 'unknown error'}`);
      console.log(`[ModelManager] Falling back to GET request for ${url}`);
    }
    
    // 如果 HEAD 请求失败，尝试 GET 请求（只获取前几个字节）
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000); // 增加超时时间到15秒
      
      const response = await fetch(url, { 
        method: 'GET',
        signal: controller.signal,
        headers: {
          'Range': 'bytes=0-1023' // 只请求前1KB
        }
      });
      
      clearTimeout(timeoutId);
      console.log(`[ModelManager] GET fallback result: ${url} - ${response.ok || response.status === 206 ? 'exists' : 'not found'} (status: ${response.status})`);
      return response.ok || response.status === 206; // 206表示部分内容成功
    } catch (error) {
      console.log(`[ModelManager] GET fallback also failed for ${url}: ${error instanceof Error ? error.message : 'unknown error'}`);
      return false;
    }
  }

  /**
   * 初始化模型管理器
   */
  async init(): Promise<void> {
    console.log('[ModelManager] init() called, isInitialized:', this.isInitialized);
    
    if (this.isInitialized) {
      console.log('[ModelManager] Already initialized, skipping');
      return;
    }

    try {
      console.log('[ModelManager] Checking model files...');
      // 检查并更新所有模型的状态
      for (const [modelType, modelInfo] of this.availableModels) {
        // 跳过MFCC模型（不需要ONNX文件）
        if (modelType === 'mfcc') {
          console.log(`[ModelManager] Skipping MFCC model (no ONNX file needed)`);
          continue;
        }
        
        const fullPath = `/${modelInfo.path}`;
        const exists = await this.fileExists(fullPath);
        modelInfo.loaded = exists;
        
        if (exists) {
          console.log(`[ModelManager] Model file exists: ${modelType}`);
        } else {
          console.log(`[ModelManager] Model file not found: ${modelType} (${fullPath})`);
        }
      }
      
      this.isInitialized = true;
      console.log('[ModelManager] Initialized successfully');
    } catch (error) {
      console.error('[ModelManager] Initialization failed:', error);
      // 即使检查失败，也标记为已初始化，避免阻塞后续流程
      this.isInitialized = true;
      console.log('[ModelManager] Marked as initialized despite errors');
    }
  }

  /**
   * 加载指定模型（检查文件是否存在）
   */
  async loadModel(modelType: VoiceprintModelType): Promise<void> {
    const modelInfo = this.availableModels.get(modelType);
    
    if (!modelInfo) {
      throw new Error(`Model ${modelType} not registered`);
    }

    try {
      const fullPath = `/${modelInfo.path}`;
      const exists = await this.fileExists(fullPath);
      
      if (exists) {
        modelInfo.loaded = true;
        console.log(`[ModelManager] Model file found: ${modelType}`);
      } else {
        modelInfo.loaded = false;
        console.log(`[ModelManager] Model file not found: ${modelType} (${fullPath})`);
      }
    } catch (error) {
      modelInfo.loaded = false;
      console.error(`[ModelManager] Failed to check model ${modelType}:`, error);
      throw error;
    }
  }

  /**
   * 切换模型（无需重新加载，模型已在启动时预加载）
   */
  switchModel(modelType: VoiceprintModelType): void {
    if (!this.availableModels.has(modelType)) {
      throw new Error(`Model ${modelType} not available`);
    }

    const modelInfo = this.availableModels.get(modelType)!;
    this.currentModel = modelType;
    
    console.log(`[ModelManager] Switched to model ${modelType} (loaded: ${modelInfo.loaded})`);
  }

  /**
   * 获取当前模型类型
   */
  getCurrentModel(): VoiceprintModelType {
    return this.currentModel;
  }

  /**
   * 获取当前模型信息
   */
  getCurrentModelInfo(): VoiceprintModelInfo | null {
    return this.availableModels.get(this.currentModel) || null;
  }

  /**
   * 获取所有可用模型列表
   */
  getAvailableModels(): VoiceprintModelInfo[] {
    return Array.from(this.availableModels.values());
  }

  /**
   * 检查模型是否已加载（文件是否存在）
   */
  isModelLoaded(modelType: VoiceprintModelType): boolean {
    const modelInfo = this.availableModels.get(modelType);
    return modelInfo?.loaded || false;
  }

  /**
   * 注册自定义模型
   */
  registerCustomModel(modelInfo: VoiceprintModelInfo): void {
    this.availableModels.set(modelInfo.type, modelInfo);
    console.log(`[ModelManager] Registered custom model ${modelInfo.type}`);
  }

  /**
   * 移除自定义模型
   */
  removeCustomModel(modelType: VoiceprintModelType): boolean {
    if (modelType === 'ge2e') {
      console.warn('[ModelManager] Cannot remove default models');
      return false;
    }

    const removed = this.availableModels.delete(modelType);
    if (removed) {
      console.log(`[ModelManager] Removed custom model ${modelType}`);

      // 如果移除的是当前模型，切换到默认模型
      if (this.currentModel === modelType) {
        this.currentModel = 'ge2e';
      }
    }
    
    return removed;
  }

  /**
   * 检查管理器是否已初始化
   */
  isReady(): boolean {
    return this.isInitialized;
  }

  /**
   * 销毁管理器
   */
  destroy(): void {
    // 释放所有模型资源
    for (const [_, modelInfo] of this.availableModels) {
      modelInfo.loaded = false;
    }
    
    this.isInitialized = false;
    console.log('[ModelManager] Destroyed');
  }
}

// 默认实例
export const modelManager = new ModelManager();