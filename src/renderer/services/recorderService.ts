import { noiseReductionService } from './noiseReductionService';
import { voiceprintService } from './voiceprintService';
import type { VoiceprintRecognitionResult } from '../types/voiceprint';

export type NoiseReductionMode = 'rnnoise' | 'browser' | 'off';

export class RecorderService {
  private audioContext: AudioContext | null = null;
  private audioWorkletNode: AudioWorkletNode | null = null;
  private onDataAvailable: ((blob: Blob) => void) | null = null;
  private onVoiceprintResult?: ((result: VoiceprintRecognitionResult) => void) | null = null;
  private audioStream: MediaStream | null = null;
  private targetSampleRate = 16000; // 声纹识别与 ASR 下发共用的采样率
  private isStopping = false;
  private currentMode: NoiseReductionMode = 'rnnoise';
  // 存活的 worklet blob URL：延后到会话结束统一释放（见 createWorkletNode 注释）
  private workletUrls: string[] = [];
  
  // 声纹识别相关
  private voiceprintEnabled: boolean = false;
  private voiceprintRecognitionInterval: number = 200; // 默认200ms
  private lastVoiceprintRecognitionTime: number = 0;
  private audioBuffer: Int16Array[] = []; // 用于声纹识别的音频缓冲区

  async init(
    onDataAvailable: (blob: Blob) => void,
    mode: NoiseReductionMode = 'rnnoise',
    options?: {
      onVoiceprintResult?: (result: VoiceprintRecognitionResult) => void;
      voiceprintEnabled?: boolean;
      voiceprintRecognitionInterval?: number;
    }
  ): Promise<void> {
    this.onDataAvailable = onDataAvailable;
    this.currentMode = mode;

    // 声纹识别配置
    if (options?.onVoiceprintResult) {
      this.onVoiceprintResult = options.onVoiceprintResult;
    }
    if (options?.voiceprintEnabled !== undefined) {
      this.voiceprintEnabled = options.voiceprintEnabled;
    }
    if (options?.voiceprintRecognitionInterval !== undefined) {
      this.voiceprintRecognitionInterval = options.voiceprintRecognitionInterval;
    }
    
    console.log('[Recorder] Voiceprint config applied:', {
      enabled: this.voiceprintEnabled,
      recognitionInterval: this.voiceprintRecognitionInterval,
      hasCallback: !!this.onVoiceprintResult
    });
    
    // 根据模式初始化降噪
    if (mode === 'rnnoise') {
      try {
        await noiseReductionService.init();
        this.currentMode = 'rnnoise';
      } catch {
        // RNNoise初始化失败，降级到浏览器降噪
        console.warn('[Recorder] RNNoise initialization failed, falling back to browser noise reduction');
        this.currentMode = 'browser';
      }
    }
    
    // 检查声纹服务是否已准备好（已在应用启动时异步初始化）
    if (this.voiceprintEnabled && !voiceprintService.isReady()) {
      console.warn('[Recorder] Voiceprint service not ready, disabling voiceprint recognition');
      this.voiceprintEnabled = false;
    }
    
    console.log(`[Recorder] Voice mode started with noise reduction: ${this.currentMode}, voiceprint: ${this.voiceprintEnabled}`);
    
    // 设置浏览器音频配置
    const audioConstraints: MediaStreamConstraints['audio'] = {
      echoCancellation: true,
      autoGainControl: true,
      sampleRate: this.targetSampleRate,
    };
    
    // 根据降噪模式决定是否启用浏览器原生降噪
    if (mode === 'browser' || (mode === 'rnnoise' && this.currentMode === 'browser')) {
      audioConstraints.noiseSuppression = true;
    } else {
      audioConstraints.noiseSuppression = false;
    }
    
    this.audioStream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
    });
    
    // 创建 AudioContext，使用浏览器支持的采样率
    this.audioContext = new AudioContext();
    const actualSampleRate = this.audioContext.sampleRate;
    console.log(`[Recorder] AudioContext sample rate: ${actualSampleRate}`);
    
    // 计算降采样比率
    const targetSampleRate = this.targetSampleRate;
    const downsampleRatio = actualSampleRate / targetSampleRate;
    console.log(`[Recorder] Downsample ratio: ${downsampleRatio} (target: ${targetSampleRate}Hz)`);

    // 加载 AudioWorklet 处理器
    this.releaseWorkletUrls();
    const source = this.audioContext.createMediaStreamSource(this.audioStream);
    this.audioWorkletNode = await this.createWorkletNode(downsampleRatio);
    this.audioWorkletNode.port.onmessage = async (event) => {
      if (this.isStopping) return;

      if (event.data.type === 'data' && this.onDataAvailable) {
        let pcmData = new Int16Array(event.data.data); // 16kHz

        // 如果使用RNNoise模式，对音频数据进行降噪处理（16kHz）
        if (this.currentMode === 'rnnoise') {
          try {
            pcmData = noiseReductionService.process(pcmData, this.targetSampleRate);
          } catch {
            // 降噪失败，使用原始数据
          }
        }

        // 声纹识别处理
        if (this.voiceprintEnabled && voiceprintService.isEnabled()) {
          // 启用声纹识别时，只有声纹匹配才进行ASR
          await this.processVoiceprintRecognitionWithAsrControl(pcmData);
        } else {
          // 未启用声纹识别，直接进行ASR
          // （voiceprintEnabled 但服务未就绪也走此分支直落 ASR——每 100ms 分片
          // 一次，不打日志防刷屏）
          const pcmBlob = new Blob([pcmData.buffer as ArrayBuffer], { type: 'application/octet-stream' });
          this.onDataAvailable(pcmBlob);
        }
      }
    };
    
    source.connect(this.audioWorkletNode);
    this.audioWorkletNode.connect(this.audioContext.destination);
  }

  /** 构造 worklet 处理器代码（int16 降采样到 targetSampleRate + 100ms 分片） */
  private buildWorkletCode(downsampleRatio: number): string {
    const targetSampleRate = this.targetSampleRate;
    return `
        class RecorderWorkletProcessor extends AudioWorkletProcessor {
          constructor() {
            super();
            this.buffer = [];
            this.targetSampleRate = ${targetSampleRate};
            this.downsampleRatio = ${downsampleRatio};
            this.accumulator = 0;
          }

          process(inputs, outputs) {
            const input = inputs[0];
            if (!input || input.length === 0) return true;

            const inputData = input[0];

            // 降采样处理
            for (let i = 0; i < inputData.length; i++) {
              this.accumulator += 1;
              if (this.accumulator >= this.downsampleRatio) {
                this.accumulator -= this.downsampleRatio;
                const int16Sample = Math.max(-32768, Math.min(32767, inputData[i] * 32767));
                this.buffer.push(new Int16Array([int16Sample]));
              }
            }

            const targetBufferSize = this.targetSampleRate * 0.1; // 每100ms发送一次
            if (this.buffer.length >= targetBufferSize) {
              this.flushBuffer();
            }

            // 清空输出
            for (let i = 0; i < outputs.length; i++) {
              for (let j = 0; j < outputs[i].length; j++) {
                outputs[i][j].fill(0);
              }
            }

            return true;
          }

          flushBuffer() {
            const totalLength = this.buffer.reduce((acc, arr) => acc + arr.length, 0);
            const pcmData = new Int16Array(totalLength);

            let offset = 0;
            for (const chunk of this.buffer) {
              pcmData.set(chunk, offset);
              offset += chunk.length;
            }

            this.port.postMessage({
              type: 'data',
              data: pcmData.buffer,
            }, [pcmData.buffer]);

            this.buffer = [];
          }
        }

        registerProcessor('recorder-worklet-processor', RecorderWorkletProcessor);
      `;
  }

  private releaseWorkletUrls(): void {
    for (const u of this.workletUrls) { try { URL.revokeObjectURL(u); } catch { /* ignore */ } }
    this.workletUrls.length = 0;
  }

  /**
   * 注册 worklet 模块并创建节点。
   * blob URL 不能在 addModule 后立即 revoke：部分 Chromium 版本上 worklet 线程的模块
   * 注册尚未完成，提前释放会偶发 "not defined in AudioWorkletGlobalScope"。URL 统一在
   * 会话结束（stop/下次 init）释放；构造节点失败时换新 URL 重试一次（同 URL 会命中
   * 模块缓存、不会重新执行 registerProcessor，必须用新地址）。
   */
  private async createWorkletNode(downsampleRatio: number): Promise<AudioWorkletNode> {
    const ctx = this.audioContext!;
    const makeUrl = (): string => {
      const url = URL.createObjectURL(
        new Blob([this.buildWorkletCode(downsampleRatio)], { type: 'application/javascript' })
      );
      this.workletUrls.push(url);
      return url;
    };
    await ctx.audioWorklet.addModule(makeUrl());
    try {
      return new AudioWorkletNode(ctx, 'recorder-worklet-processor');
    } catch (e) {
      console.warn('[Recorder] Worklet node construct failed, retry with fresh module url:', e);
      await ctx.audioWorklet.addModule(makeUrl());
      return new AudioWorkletNode(ctx, 'recorder-worklet-processor');
    }
  }

  /** 100ms 静音帧：声纹不匹配/降级不允许时保持 ASR 连接不超时 */
  private buildSilenceFrame(): Int16Array {
    return new Int16Array(this.targetSampleRate * 0.1).fill(0);
  }

  /**
   * 处理声纹识别（控制ASR版本）
   * 根据声纹识别结果决定是否进行ASR，以减少不必要的ASR请求
   * 音频数据为 16kHz
   */
  private async processVoiceprintRecognitionWithAsrControl(pcmData: Int16Array): Promise<void> {
    const currentTime = Date.now();

    // 缓存16kHz数据用于声纹识别和定期发送给ASR
    this.audioBuffer.push(pcmData);

    // 检查是否达到识别间隔（首次调用时lastVoiceprintRecognitionTime为0，需要特殊处理）
    const timeSinceLastRecognition = currentTime - this.lastVoiceprintRecognitionTime;
    const shouldRecognize = this.lastVoiceprintRecognitionTime === 0
      ? this.audioBuffer.length >= 3  // 首次识别需要积累至少3帧数据
      : timeSinceLastRecognition >= this.voiceprintRecognitionInterval;

    // 定期发送音频数据给ASR，避免ASR超时（按照声纹识别间隔发送）
    if (shouldRecognize) {
      // 高频路径（每 200ms 一次）：识别结果由 voiceprintService 统一记一行，此处不打过程日志

      // 合并缓存的16kHz音频数据
      const totalLength = this.audioBuffer.reduce((acc, arr) => acc + arr.length, 0);
      const combinedData = new Int16Array(totalLength);

      let offset = 0;
      for (const chunk of this.audioBuffer) {
        combinedData.set(chunk, offset);
        offset += chunk.length;
      }

      // 执行声纹识别（传入16kHz）
      try {
        const result = await voiceprintService.recognize(combinedData, this.targetSampleRate);

        // 回传识别结果
        if (this.onVoiceprintResult) {
          this.onVoiceprintResult(result);
        }

        // 更新最后识别时间
        this.lastVoiceprintRecognitionTime = currentTime;

        // 根据声纹识别结果决定是否进行ASR（持续验证）
        if (result.matched) {
          // 声纹匹配成功，发送当前缓存的音频数据给ASR
          for (let i = 0; i < this.audioBuffer.length; i++) {
            const cachedBlob = new Blob([this.audioBuffer[i].buffer as ArrayBuffer], { type: 'application/octet-stream' });
            this.onDataAvailable!(cachedBlob);
          }
        } else {
          // 声纹不匹配，发送静音数据给ASR（保持连接但不识别非本人语音）
          const silenceData = this.buildSilenceFrame(); // 100ms
          const silenceBlob = new Blob([silenceData.buffer as ArrayBuffer], { type: 'application/octet-stream' });
          this.onDataAvailable!(silenceBlob);
        }

        // 清空缓冲区
        this.audioBuffer = [];
      } catch (error) {
        console.error('[Recorder] Voiceprint recognition failed:', error);

        // 识别失败，回传错误结果
        if (this.onVoiceprintResult) {
          this.onVoiceprintResult({
            matched: false,
            similarity: 0,
            templateId: null,
            error: error instanceof Error ? error.message : 'Recognition failed',
          });
        }

        // 声纹识别失败时，根据配置决定是否允许ASR
        if (voiceprintService.getAllowAsrOnFailure()) {
          // 允许降级到ASR
          for (let i = 0; i < this.audioBuffer.length; i++) {
            const cachedBlob = new Blob([this.audioBuffer[i].buffer as ArrayBuffer], { type: 'application/octet-stream' });
            this.onDataAvailable!(cachedBlob);
          }
        } else {
          // 不允许降级，发送静音
          const silenceData = this.buildSilenceFrame();
          const silenceBlob = new Blob([silenceData.buffer as ArrayBuffer], { type: 'application/octet-stream' });
          this.onDataAvailable!(silenceBlob);
        }

        // 清空缓冲区
        this.audioBuffer = [];
      }
    }
  }

  /**
   * 设置声纹识别配置
   */
  setVoiceprintConfig(enabled: boolean, interval?: number): void {
    this.voiceprintEnabled = enabled;
    if (interval !== undefined) {
      this.voiceprintRecognitionInterval = interval;
    }
    console.log(`[Recorder] Voiceprint config updated: enabled=${enabled}, interval=${this.voiceprintRecognitionInterval}ms`);
  }

  /**
   * 检查声纹识别是否已启用
   */
  isVoiceprintEnabled(): boolean {
    return this.voiceprintEnabled && voiceprintService.isEnabled();
  }

  start(): void {
    this.isStopping = false;
    this.audioBuffer = [];
    this.lastVoiceprintRecognitionTime = 0;
  }

  async stop(): Promise<void> {
    this.isStopping = true;
    this.releaseWorkletUrls();

    if (this.audioWorkletNode) {
      this.audioWorkletNode.disconnect();
      this.audioWorkletNode = null;
    }
    
    if (this.audioStream) {
      this.audioStream.getTracks().forEach(track => track.stop());
      this.audioStream = null;
    }
    
    if (this.audioContext && this.audioContext.state === 'running') {
      try {
        await this.audioContext.close();
      } catch (error) {
        console.warn('[Recorder] Error closing AudioContext:', error);
      }
      this.audioContext = null;
    } else if (this.audioContext) {
      this.audioContext = null;
    }
    
    // 清空音频缓冲区
    this.audioBuffer = [];
    
    // 重置声纹识别时间
    this.lastVoiceprintRecognitionTime = 0;
  }

  isRecording(): boolean {
    return !this.isStopping && this.audioContext !== null && this.audioContext.state === 'running';
  }

  getCurrentNoiseReductionMode(): NoiseReductionMode {
    return this.currentMode;
  }
}

export const recorderService = new RecorderService();
