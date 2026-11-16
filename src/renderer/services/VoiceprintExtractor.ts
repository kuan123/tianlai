import type { VoiceprintModelType } from '../types/voiceprint';

/**
 * ONNX 模型会话缓存项
 */
interface OnnxSessionCache {
  session: any;
  verified: boolean;
}

/**
 * 声纹特征提取器
 * 将音频数据转换为声纹特征向量（embeddings）
 * 支持：
 * 1. 通用 MFCC 特征提取（默认）
 * 2. GE2E ONNX 模型
 *
 * 改进：支持预加载多个模型，切换模型时无需重新加载
 */
export class VoiceprintExtractor {
  private modelType: VoiceprintModelType;
  private isLoaded: boolean = false;

  // ONNX 模型缓存 - 支持同时加载多个模型
  private onnxSessions: Map<VoiceprintModelType, OnnxSessionCache> = new Map();

  // 加载去重：同一模型的并发 ensureModel 只触发一次加载
  private loadPromises: Map<VoiceprintModelType, Promise<void>> = new Map();

  // 支持的模型列表
  private supportedModels: VoiceprintModelType[] = ['ge2e', 'mfcc'];

  constructor(modelType: VoiceprintModelType = 'ge2e') {
    this.modelType = modelType;
  }

  /**
   * 初始化特征提取器（轻量：不加载模型，模型由 ensureModel 按需/延迟预热加载，
   * 避免启动时与 ASR/TTS/VRM 同时抢占内存导致渲染进程 OOM）
   */
  async init(): Promise<void> {
    console.log('[VoiceprintExtractor] Initializing (models lazy-loaded on demand)...');
    this.isLoaded = true;
    console.log('[VoiceprintExtractor] Initialized');
  }

  /**
   * 按需加载指定 ONNX 模型（已加载则直接返回；MFCC 无需模型恒为 true）
   * @returns 模型是否可用（加载失败返回 false，调用方可降级 MFCC）
   */
  async ensureModel(modelType: VoiceprintModelType): Promise<boolean> {
    if (modelType === 'mfcc') return true;
    if (this.isModelLoaded(modelType)) return true;
    let p = this.loadPromises.get(modelType);
    if (!p) {
      p = this.loadOnnxModel(modelType).finally(() => this.loadPromises.delete(modelType));
      this.loadPromises.set(modelType, p);
    }
    await p;
    return this.isModelLoaded(modelType);
  }

  /**
   * 加载指定的 ONNX 模型
   */
  private async loadOnnxModel(modelType: VoiceprintModelType): Promise<void> {
    try {
      // 动态导入 ONNX Runtime
      const ort = await import('onnxruntime-web');
      
      // 设置 ONNX Runtime 配置 - 使用纯 CPU 后端避免 WASM 问题
      const sessionOptions: Record<string, unknown> = {
        executionProviders: ['cpu'],
      };
      
      // 构建模型路径
      const modelPath = `/models/voiceprint/${modelType}.onnx`;
      
      console.log(`[VoiceprintExtractor] Trying to load ONNX model from: ${modelPath}`);
      
      // 尝试加载模型
      const session = await ort.InferenceSession.create(modelPath, sessionOptions);
      
      // 缓存模型会话
      this.onnxSessions.set(modelType, {
        session,
        verified: true
      });
      
      console.log(`[VoiceprintExtractor] ONNX model preloaded: ${modelType}`);
    } catch (error) {
      console.warn(`[VoiceprintExtractor] Failed to preload ONNX model ${modelType}:`, error);
      // 不存储失败的模型，保持 Map 为空或标记为未加载
    }
  }

  /**
   * 切换当前使用的模型（无需重新加载）
   */
  switchModel(modelType: VoiceprintModelType): void {
    if (this.supportedModels.includes(modelType)) {
      this.modelType = modelType;
      console.log(`[VoiceprintExtractor] Switched to model: ${modelType}`);
    } else {
      throw new Error(`Unsupported model type: ${modelType}`);
    }
  }

  /**
   * 检查指定模型是否已加载
   */
  isModelLoaded(modelType: VoiceprintModelType): boolean {
    // MFCC模型不需要ONNX文件，始终认为是已加载的
    if (modelType === 'mfcc') {
      return true;
    }
    const cache = this.onnxSessions.get(modelType);
    return cache !== undefined && cache.verified;
  }

  /**
   * 检查当前模型是否已加载
   */
  isOnnxModelLoaded(): boolean {
    // MFCC模型不是ONNX模型
    if (this.modelType === 'mfcc') {
      return false;
    }
    return this.isModelLoaded(this.modelType);
  }

  /**
   * 获取已加载的模型列表
   */
  getLoadedModels(): VoiceprintModelType[] {
    const loaded: VoiceprintModelType[] = ['mfcc']; // MFCC始终可用
    this.onnxSessions.forEach((cache, modelType) => {
      if (cache.session && cache.verified) {
        loaded.push(modelType);
      }
    });
    return loaded;
  }
      
  /**
   * 使用 ONNX 模型提取特征
   */
  private async extractWithOnnx(audioData: Int16Array, sampleRate: number): Promise<number[]> {
    const cache = this.onnxSessions.get(this.modelType);
    
    if (!cache || !cache.session) {
      throw new Error('ONNX model not loaded');
    }

    try {
      // 将 Int16Array 转换为 Float32Array 并归一化
      const floatData = new Float32Array(audioData.length);
      for (let i = 0; i < audioData.length; i++) {
        floatData[i] = audioData[i] / 32768.0;
      }

      // 如果采样率不是 16kHz，进行重采样
      let processedData: Float32Array = floatData;
      if (sampleRate !== 16000) {
        processedData = this.resample(floatData, sampleRate, 16000);
      }

      // 根据模型类型计算梅尔频谱图
      // GE2E: (batch, frames, 40)
      const numMelFilters = 40;
      const melSpectrogram = this.calculateMelSpectrogram(processedData, 16000, numMelFilters);

      // 创建 ONNX 输入张量
      const ort = await import('onnxruntime-web');
      
      // 将 2D 数组转换为 1D Float32Array
      const flatData = new Float32Array(melSpectrogram.length * numMelFilters);
      let offset = 0;
      for (const frame of melSpectrogram) {
        flatData.set(frame, offset);
        offset += numMelFilters;
      }
      
      // 创建张量：形状为 [1, frames, n_mels]
      const inputTensor = new ort.Tensor('float32', flatData, [1, melSpectrogram.length, numMelFilters]);

      // 运行推理（使用当前模型的会话）
      // 尝试多种常见的输入名称，以兼容不同的模型
      const inputNames = ['mel_spectrogram', 'input', 'audio', 'waveform', 'x'];
      let results: Record<string, unknown> | null = null;
      
      for (const inputName of inputNames) {
        try {
          results = await cache.session.run({ [inputName]: inputTensor });
          break;
        } catch (e) {
          // 尝试下一个输入名称
        }
      }
      
      if (!results) {
        // 尝试获取模型的输入输出信息
        try {
          const modelInputs = cache.session.inputNames;

          // 尝试使用模型实际的输入名称
          for (const inputName of modelInputs) {
            try {
              results = await cache.session.run({ [inputName]: inputTensor });
              break;
            } catch (e) {
              // 尝试下一个输入名称
            }
          }
        } catch (e) {
          console.log(`[VoiceprintExtractor] Could not get model metadata: ${e}`);
        }
      }
      
      if (!results) {
        throw new Error('Could not find valid input name for ONNX model');
      }
      
      // 获取输出
      const output = (results.output ? results.output : results[Object.keys(results)[0]]) as { data: Float32Array };
      const embedding = Array.from(output.data) as number[];

      return embedding;
    } catch (error) {
      console.error('[VoiceprintExtractor] ONNX extraction failed:', error);
      throw error;
    }
  }

  /**
   * 计算梅尔频谱图（用于 ONNX 模型输入）
   * GE2E模型期望非log-mel频谱（功率mel频谱）
   */
  private calculateMelSpectrogram(audioData: Float32Array, sampleRate: number, numMelFilters: number): Float32Array[] {
    // 参数配置
    const frameSize = Math.floor(sampleRate * 0.025); // 25ms 帧长
    const frameStep = Math.floor(sampleRate * 0.01);  // 10ms 帧移

    // 预加重滤波器
    const preEmphasized = this.preEmphasize(audioData, 0.97);

    // 分帧
    const frames = this.frameSignal(preEmphasized, frameSize, frameStep);

    // 加窗（汉明窗）
    const windowedFrames = frames.map(frame => this.applyHammingWindow(frame));

    // 计算功率谱
    const powerSpectrums = windowedFrames.map(frame => this.computePowerSpectrum(frame));

    // 计算梅尔滤波器组
    const melFilters = this.createMelFilterBank(numMelFilters, frameSize, sampleRate);

    // 应用梅尔滤波器
    const melSpectrogram = powerSpectrums.map(spectrum => 
      this.applyMelFilters(spectrum, melFilters)
    );

    // GE2E: 直接返回功率mel频谱，不取对数
    return melSpectrogram.map(bin => new Float32Array(bin));
  }


  /**
   * 重采样函数
   */
  private resample(input: Float32Array, inputRate: number, outputRate: number): Float32Array {
    const ratio = outputRate / inputRate;
    const outputLength = Math.round(input.length * ratio);
    const output = new Float32Array(outputLength);
    
    for (let i = 0; i < outputLength; i++) {
      const inputIndex = i / ratio;
      const lowerIndex = Math.floor(inputIndex);
      const upperIndex = Math.min(lowerIndex + 1, input.length - 1);
      const fraction = inputIndex - lowerIndex;
      
      // 线性插值
      output[i] = input[lowerIndex] * (1 - fraction) + input[upperIndex] * fraction;
    }
    
    return output;
  }

  /**
   * 计算梅尔频率倒谱系数（MFCC）
   * 使用帧级统计方法生成固定长度的特征向量
   * @param audioData - Int16Array 音频数据
   * @param sampleRate - 采样率
   * @returns MFCC 特征向量
   */
  private calculateMFCC(audioData: Int16Array, sampleRate: number): number[] {
    // 转换为 Float32Array
    const floatData = new Float32Array(audioData.length);
    for (let i = 0; i < audioData.length; i++) {
      floatData[i] = audioData[i] / 32768;
    }

    // 如果采样率不是16000Hz，进行重采样
    let processedData: Float32Array = floatData;
    let processedSampleRate = sampleRate;
    
    if (sampleRate !== 16000) {
      processedData = this.resample(floatData, sampleRate, 16000);
      processedSampleRate = 16000;
    }

    // 参数配置（基于16000Hz）
    const frameSize = Math.floor(processedSampleRate * 0.025); // 25ms 帧长 = 400采样点
    const frameStep = Math.floor(processedSampleRate * 0.01);  // 10ms 帧移 = 160采样点
    const numMelFilters = 26;
    const numCoefficients = 13;

    // 预加重滤波器
    const preEmphasized = this.preEmphasize(processedData, 0.97);

    // 分帧
    const frames = this.frameSignal(preEmphasized, frameSize, frameStep);

    // 加窗（汉明窗）
    const windowedFrames = frames.map(frame => this.applyHammingWindow(frame));

    // 计算功率谱
    const powerSpectrums = windowedFrames.map(frame => this.computePowerSpectrum(frame));

    // 计算梅尔滤波器组
    const melFilters = this.createMelFilterBank(numMelFilters, frameSize, processedSampleRate);

    // 应用梅尔滤波器
    const melSpectrogram = powerSpectrums.map(spectrum => 
      this.applyMelFilters(spectrum, melFilters)
    );

    // 取对数
    const logMelSpectrogram = melSpectrogram.map(bin => 
      bin.map(value => Math.log(value + 1e-10))
    );

    // DCT 变换获取 MFCC
    const mfccs = logMelSpectrogram.map(spec => 
      this.computeDCT(spec, numCoefficients)
    );

    // 计算动态特征（一阶差分和二阶差分）
    const delta1 = this.computeDelta(mfccs);
    const delta2 = this.computeDelta(delta1);

    // 使用帧级统计方法：计算每帧特征的均值和标准差
    
    // 计算所有帧的MFCC、delta1、delta2的均值和标准差
    const stats: number[] = [];
    
    for (let dim = 0; dim < numCoefficients; dim++) {
      // MFCC 统计
      const mfccValues = mfccs.map(frame => frame[dim]);
      stats.push(this.mean(mfccValues));
      stats.push(this.std(mfccValues));
      
      // Delta1 统计
      const delta1Values = delta1.map(frame => frame[dim]);
      stats.push(this.mean(delta1Values));
      stats.push(this.std(delta1Values));
      
      // Delta2 统计
      const delta2Values = delta2.map(frame => frame[dim]);
      stats.push(this.mean(delta2Values));
      stats.push(this.std(delta2Values));
    }

    // 归一化
    const normalized = this.normalizeFeatures(stats);

    // 确保输出192维
    const result = this.reduceDimension(normalized, 192);

    return result;
  }

  /**
   * 计算均值
   */
  private mean(values: number[]): number {
    if (values.length === 0) return 0;
    return values.reduce((a, b) => a + b, 0) / values.length;
  }

  /**
   * 计算标准差
   */
  private std(values: number[]): number {
    if (values.length === 0) return 0;
    const avg = this.mean(values);
    const variance = values.reduce((sum, v) => sum + Math.pow(v - avg, 2), 0) / values.length;
    return Math.sqrt(variance);
  }

  /**
   * 预加重滤波器
   */
  private preEmphasize(signal: Float32Array, alpha: number): Float32Array {
    const result = new Float32Array(signal.length);
    result[0] = signal[0];
    for (let i = 1; i < signal.length; i++) {
      result[i] = signal[i] - alpha * signal[i - 1];
    }
    return result;
  }

  /**
   * 分帧
   */
  private frameSignal(signal: Float32Array, frameSize: number, frameStep: number): Float32Array[] {
    const frames: Float32Array[] = [];
    for (let i = 0; i + frameSize <= signal.length; i += frameStep) {
      frames.push(signal.slice(i, i + frameSize));
    }
    return frames;
  }

  /**
   * 应用汉明窗
   */
  private applyHammingWindow(frame: Float32Array): Float32Array {
    const result = new Float32Array(frame.length);
    for (let i = 0; i < frame.length; i++) {
      result[i] = frame[i] * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (frame.length - 1)));
    }
    return result;
  }

  /**
   * 计算功率谱
   */
  private computePowerSpectrum(frame: Float32Array): Float32Array {
    const fftSize = this.nextPowerOfTwo(frame.length);
    const complexData = new Float32Array(fftSize * 2);
    
    for (let i = 0; i < frame.length; i++) {
      complexData[i * 2] = frame[i];
      complexData[i * 2 + 1] = 0;
    }

    this.fft(complexData);

    const powerSpectrum = new Float32Array(fftSize / 2);
    for (let i = 0; i < fftSize / 2; i++) {
      const real = complexData[i * 2];
      const imag = complexData[i * 2 + 1];
      powerSpectrum[i] = (real * real + imag * imag) / fftSize;
    }

    return powerSpectrum;
  }

  /**
   * 下一个2的幂
   */
  private nextPowerOfTwo(n: number): number {
    let result = 1;
    while (result < n) {
      result *= 2;
    }
    return result;
  }

  /**
   * Cooley-Tukey FFT 算法
   */
  private fft(data: Float32Array): void {
    const n = data.length / 2;
    const logN = Math.log2(n);
    
    for (let i = 0; i < n; i++) {
      const j = this.reverseBits(i, logN);
      if (i < j) {
        const tempReal = data[i * 2];
        const tempImag = data[i * 2 + 1];
        data[i * 2] = data[j * 2];
        data[i * 2 + 1] = data[j * 2 + 1];
        data[j * 2] = tempReal;
        data[j * 2 + 1] = tempImag;
      }
    }

    for (let s = 1; s <= logN; s++) {
      const m = 1 << s;
      const wmReal = Math.cos(-2 * Math.PI / m);
      const wmImag = Math.sin(-2 * Math.PI / m);
      
      for (let k = 0; k < n; k += m) {
        let wReal = 1;
        let wImag = 0;
        
        for (let j = 0; j < m / 2; j++) {
          const tReal = wReal * data[(k + j + m / 2) * 2] - wImag * data[(k + j + m / 2) * 2 + 1];
          const tImag = wReal * data[(k + j + m / 2) * 2 + 1] + wImag * data[(k + j + m / 2) * 2];
          const uReal = data[(k + j) * 2];
          const uImag = data[(k + j) * 2 + 1];
          
          data[(k + j) * 2] = uReal + tReal;
          data[(k + j) * 2 + 1] = uImag + tImag;
          data[(k + j + m / 2) * 2] = uReal - tReal;
          data[(k + j + m / 2) * 2 + 1] = uImag - tImag;
          
          const nextWReal = wReal * wmReal - wImag * wmImag;
          const nextWImag = wReal * wmImag + wImag * wmReal;
          wReal = nextWReal;
          wImag = nextWImag;
        }
      }
    }
  }

  /**
   * 位反转
   */
  private reverseBits(n: number, bits: number): number {
    let result = 0;
    for (let i = 0; i < bits; i++) {
      result = (result << 1) | ((n >> i) & 1);
    }
    return result;
  }

  /**
   * 创建梅尔滤波器组
   */
  private createMelFilterBank(numFilters: number, fftSize: number, sampleRate: number): Float32Array[] {
    const filters: Float32Array[] = [];
    const lowFreq = 0;
    const highFreq = sampleRate / 2;
    
    const lowMel = this.freqToMel(lowFreq);
    const highMel = this.freqToMel(highFreq);
    
    const melPoints = new Float32Array(numFilters + 2);
    for (let i = 0; i < numFilters + 2; i++) {
      melPoints[i] = lowMel + (highMel - lowMel) * i / (numFilters + 1);
    }
    
    const freqPoints = melPoints.map(mel => this.melToFreq(mel));
    const binIndices = freqPoints.map(freq => Math.floor((fftSize + 1) * freq / sampleRate));
    
    for (let i = 0; i < numFilters; i++) {
      const filter = new Float32Array(fftSize / 2);
      for (let j = binIndices[i]; j < binIndices[i + 1]; j++) {
        filter[j] = (j - binIndices[i]) / (binIndices[i + 1] - binIndices[i]);
      }
      for (let j = binIndices[i + 1]; j < binIndices[i + 2]; j++) {
        filter[j] = (binIndices[i + 2] - j) / (binIndices[i + 2] - binIndices[i + 1]);
      }
      filters.push(filter);
    }
    
    return filters;
  }

  /**
   * 频率转梅尔刻度
   */
  private freqToMel(freq: number): number {
    return 2595 * Math.log10(1 + freq / 700);
  }

  /**
   * 梅尔刻度转频率
   */
  private melToFreq(mel: number): number {
    return 700 * (Math.pow(10, mel / 2595) - 1);
  }

  /**
   * 应用梅尔滤波器
   */
  private applyMelFilters(powerSpectrum: Float32Array, filters: Float32Array[]): number[] {
    return filters.map(filter => {
      let sum = 0;
      for (let i = 0; i < filter.length && i < powerSpectrum.length; i++) {
        sum += filter[i] * powerSpectrum[i];
      }
      return sum;
    });
  }

  /**
   * 计算 DCT
   */
  private computeDCT(signal: number[], numCoefficients: number): number[] {
    const result: number[] = [];
    const N = signal.length;
    
    for (let k = 0; k < numCoefficients; k++) {
      let sum = 0;
      for (let n = 0; n < N; n++) {
        sum += signal[n] * Math.cos(Math.PI / N * (n + 0.5) * k);
      }
      result.push(sum);
    }
    
    return result;
  }

  /**
   * 计算差分
   */
  private computeDelta(features: number[][]): number[][] {
    const result: number[][] = [];
    const N = features.length;
    const K = 2;
    
    for (let n = 0; n < N; n++) {
      const delta: number[] = [];
      for (let d = 0; d < features[0].length; d++) {
        let numerator = 0;
        let denominator = 0;
        
        for (let k = -K; k <= K; k++) {
          const index = n + k;
          if (index >= 0 && index < N) {
            numerator += k * features[index][d];
            denominator += k * k;
          }
        }
        
        delta.push(denominator > 0 ? numerator / denominator : 0);
      }
      result.push(delta);
    }
    
    return result;
  }

  /**
   * 归一化特征
   */
  private normalizeFeatures(features: number[]): number[] {
    const mean = features.reduce((a, b) => a + b, 0) / features.length;
    const variance = features.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / features.length;
    const std = Math.sqrt(variance);
    
    return features.map(x => (x - mean) / (std || 1));
  }

  /**
   * 降维到固定长度
   */
  private reduceDimension(features: number[], targetLength: number): number[] {
    if (features.length <= targetLength) {
      const result = [...features];
      while (result.length < targetLength) {
        result.push(0);
      }
      return result;
    }
    
    const result: number[] = [];
    const step = features.length / targetLength;
    
    for (let i = 0; i < targetLength; i++) {
      const start = Math.floor(i * step);
      const end = Math.floor((i + 1) * step);
      let sum = 0;
      let count = 0;
      
      for (let j = start; j < end; j++) {
        if (j < features.length) {
          sum += features[j];
          count++;
        }
      }
      
      result.push(count > 0 ? sum / count : 0);
    }
    
    return result;
  }

  /**
   * 从音频数据提取声纹特征（指定模型类型）
   * @param audioData - Int16Array 音频数据
   * @param sampleRate - 采样率
   * @param modelType - 指定的模型类型
   * @returns Promise<number[]> - 声纹特征向量
   */
  async extractWithModel(audioData: Int16Array, sampleRate: number, modelType: VoiceprintModelType): Promise<number[]> {
    if (!this.isLoaded) {
      throw new Error('Extractor not initialized');
    }

    try {
      // 保存当前模型类型
      const originalModelType = this.modelType;

      // 按需加载目标模型（首次使用时加载，失败由调用方降级）
      await this.ensureModel(modelType);

      // 切换到指定模型
      this.modelType = modelType;

      // 提取特征
      const embedding = await this.extractWithOnnx(audioData, sampleRate);
      
      // 恢复原模型类型
      this.modelType = originalModelType;
      
      return embedding;
    } catch (error) {
      console.error(`[VoiceprintExtractor] Feature extraction with model ${modelType} failed:`, error);
      throw error;
    }
  }

  /**
   * 从音频数据提取声纹特征
   * @param audioData - Int16Array 音频数据
   * @param sampleRate - 采样率
   * @returns Promise<number[]> - 声纹特征向量
   */
  async extract(audioData: Int16Array, sampleRate: number = 16000): Promise<number[]> {
    if (!this.isLoaded) {
      throw new Error('Extractor not initialized');
    }

    try {
      // 如果选择的是MFCC模型，直接使用MFCC提取
      if (this.modelType === 'mfcc') {
        return this.calculateMFCC(audioData, sampleRate);
      }
      
      // 按需加载当前模型（首次调用等待加载完成，避免静默降级 MFCC）
      await this.ensureModel(this.modelType);

      // 如果当前模型的 ONNX 已加载且已验证可用，使用 ONNX 提取
      const cache = this.onnxSessions.get(this.modelType);
      if (cache && cache.session && cache.verified) {
        return await this.extractWithOnnx(audioData, sampleRate);
      }

      // 否则使用 MFCC 提取（降级逻辑）
      return this.calculateMFCC(audioData, sampleRate);
    } catch (error) {
      console.error('[VoiceprintExtractor] Feature extraction failed:', error);
      // 如果 ONNX 提取失败，回退到 MFCC 并标记模型不可用
      const cache = this.onnxSessions.get(this.modelType);
      if (cache && cache.session) {
        console.warn('[VoiceprintExtractor] Falling back to MFCC, marking ONNX as unverified');
        cache.verified = false;
        return this.calculateMFCC(audioData, sampleRate);
      }
      throw error;
    }
  }

  /**
   * 提取 MFCC 特征（公开方法，用于备份）
   * @param audioData - Int16Array 音频数据
   * @param sampleRate - 采样率
   * @returns number[] - MFCC 特征向量
   */
  extractMFCC(audioData: Int16Array, sampleRate: number = 16000): number[] {
    if (!this.isLoaded) {
      throw new Error('Extractor not initialized');
    }
    return this.calculateMFCC(audioData, sampleRate);
  }

  /**
   * 获取当前模型类型
   */
  getModelType(): VoiceprintModelType {
    return this.modelType;
  }

  /**
   * 检查是否已加载
   */
  isReady(): boolean {
    return this.isLoaded;
  }

  /**
   * 销毁提取器
   */
  destroy(): void {
    // 释放所有 ONNX 模型会话
    this.onnxSessions.forEach((cache) => {
      if (cache.session) {
        cache.session.release?.();
      }
    });
    this.onnxSessions.clear();
    
    this.isLoaded = false;
    console.log('[VoiceprintExtractor] Destroyed');
  }
}

// 默认实例
export const voiceprintExtractor = new VoiceprintExtractor();
