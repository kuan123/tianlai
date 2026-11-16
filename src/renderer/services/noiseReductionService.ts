/**
 * 基于 RNNoise 的音频降噪服务
 * 使用 @shiguredo/rnnoise-wasm 进行实时降噪处理
 */

export class NoiseReductionService {
  private rnnoiseModule: any = null;
  private denoiseState: any = null;
  private isInitialized = false;
  private initPromise: Promise<void> | null = null;
  
  // RNNoise 配置
  private readonly SAMPLE_RATE = 48000;
  private readonly FRAME_SIZE = 480; // 每帧采样数（10ms @ 48kHz）
  
  /**
   * 初始化降噪处理器
   */
  async init(): Promise<void> {
    if (this.isInitialized) return;
    if (this.initPromise) return this.initPromise;
    
    this.initPromise = this.doInit();
    return this.initPromise;
  }
  
  private async doInit(): Promise<void> {
    try {
      // 动态加载 RNNoise WebAssembly 模块
      const { Rnnoise } = await import('@shiguredo/rnnoise-wasm');
      
      // 初始化模块
      this.rnnoiseModule = await Rnnoise.load();
      
      // 创建降噪状态机
      this.denoiseState = await this.rnnoiseModule.createDenoiseState();
      this.isInitialized = true;
    } catch (error) {
      console.error('[NoiseReduction] Failed to initialize RNNoise:', error);
      // 如果初始化失败，标记为已初始化（降级到不降噪）
      this.isInitialized = true;
      throw error;
    }
  }
  
  /**
   * 对 PCM 音频数据进行降噪处理
   * @param inputData - 输入的 PCM 音频数据（Int16Array）
   * @param inputSampleRate - 输入数据的采样率
   * @returns 降噪后的 PCM 数据（Int16Array）
   */
  process(inputData: Int16Array, inputSampleRate: number): Int16Array {
    if (!this.denoiseState) {
      return inputData;
    }
    
    try {
      // 1. 将 Int16 转换为 Float32
      const floatData = new Float32Array(inputData.length);
      for (let i = 0; i < inputData.length; i++) {
        floatData[i] = inputData[i] / 32768.0;
      }
      
      // 2. 如果采样率不同，进行重采样
      let processedData: Float32Array = floatData;
      if (inputSampleRate !== this.SAMPLE_RATE) {
        processedData = this.resample(floatData, inputSampleRate, this.SAMPLE_RATE) as Float32Array;
      }
      
      // 3. 按帧处理降噪
      const outputFrames: Float32Array[] = [];
      let offset = 0;
      
      while (offset < processedData.length) {
        // 获取当前帧数据
        const frameSize = Math.min(this.FRAME_SIZE, processedData.length - offset);
        const frame = new Float32Array(this.FRAME_SIZE);
        
        // 复制数据到帧缓冲区，不足部分填充 0
        for (let i = 0; i < frameSize; i++) {
          frame[i] = processedData[offset + i];
        }
        for (let i = frameSize; i < this.FRAME_SIZE; i++) {
          frame[i] = 0;
        }
        
        // 处理帧 - RNNoise 的 processFrame 是原地修改模式，返回值是 VAD 概率
        this.denoiseState.processFrame(frame);
        
        // 使用处理后的帧数据（已经被原地修改）
        const outputSlice = frame.slice(0, frameSize);
        outputFrames.push(outputSlice);
        
        offset += frameSize;
      }
      
      // 4. 合并所有帧
      const totalLength = outputFrames.reduce((acc, frame) => acc + frame.length, 0);
      const outputData = new Float32Array(totalLength);
      let outputOffset = 0;
      for (const frame of outputFrames) {
        outputData.set(frame, outputOffset);
        outputOffset += frame.length;
      }
      
      // 5. 如果需要，重新采样回原始采样率
      if (inputSampleRate !== this.SAMPLE_RATE) {
        const resampled = this.resample(outputData, this.SAMPLE_RATE, inputSampleRate);
        return this.floatToInt16(resampled);
      }
      
      // 6. 转换回 Int16
      return this.floatToInt16(outputData);
      
    } catch {
      return inputData;
    }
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
   * 将 Float32 转换为 Int16
   */
  private floatToInt16(input: Float32Array): Int16Array {
    const output = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      output[i] = Math.max(-32768, Math.min(32767, Math.round(input[i] * 32767)));
    }
    return output;
  }
  
  /**
   * 释放资源
   */
  destroy(): void {
    if (this.denoiseState) {
      this.denoiseState.destroy();
      this.denoiseState = null;
    }
    this.rnnoiseModule = null;
    this.isInitialized = false;
    this.initPromise = null;
  }
  
  /**
   * 检查是否已初始化
   */
  get isReady(): boolean {
    return this.isInitialized && this.denoiseState !== null;
  }
}

export const noiseReductionService = new NoiseReductionService();
