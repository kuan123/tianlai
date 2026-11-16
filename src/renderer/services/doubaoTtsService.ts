/**
 * 豆包（火山引擎）在线 TTS 服务（渲染层 IPC 客户端）
 *
 * 合成跑在主进程（src/main/libs/doubaoTtsService.ts：HTTP 直连
 * openspeech.bytedance.com，渲染层 CORS 不可直连），本层桥接 IPC 并承载
 * 播放队列与打断控制。音频为整段 wav（decodeAudioData 解码）——无流式首句
 * 提前，起播需等网络合成完成。头像/舞台窗口同用本层 synthesize 取字节，
 * 各自经 playPcmChunks 挂口型分析器播放。
 */
import { playPcmChunks, type PcmChunkHandle } from './ttsStreamPlayer';

const GLOBAL_INSTANCE_KEY = '__DOUBAO_TTS_SERVICE_SINGLETON_INSTANCE__';

interface SpeakOptions {
  interrupt?: boolean;
  voiceId?: string;
  speed?: number;
}

interface DoubaoBridge {
  synthesize: (opts: { text: string; voiceId: string; speed?: number }) =>
    Promise<{ audio: Uint8Array }>;
}

/** 主窗口与头像窗口各自暴露的桥（preload 同时挂在两个桥上） */
function getBridge(): DoubaoBridge | null {
  const w = window as any;
  return w.electronAvatar?.doubaoTts ?? w.electron?.doubaoTts ?? null;
}

/** IPC 字节统一收敛为整段 ArrayBuffer（decodeAudioData 入参；结构化克隆出的
 *  Uint8Array 可能带 byteOffset，slice 拷平） */
function toArrayBuffer(audio: Uint8Array): ArrayBuffer {
  return audio.byteOffset === 0 && audio.byteLength === audio.buffer.byteLength
    ? (audio.buffer as ArrayBuffer)
    : (audio.slice().buffer as ArrayBuffer);
}

export class DoubaoTtsService {
  private queue: Array<{ text: string; opts: SpeakOptions }> = [];
  private draining = false;
  private audioContext: AudioContext | null = null;
  private currentChunkPlayer: PcmChunkHandle | null = null;
  private currentResolve: (() => void) | null = null;
  private generation = 0; // 打断代数：stop 后旧合成结果丢弃

  /** 合成音频字节（不播放）：头像/舞台窗口口型同步播放也走这里 */
  async synthesize(text: string, voiceId: string, speed?: number): Promise<ArrayBuffer> {
    const bridge = getBridge();
    if (!bridge) throw new Error('豆包 TTS IPC 桥不可用');
    const { audio } = await bridge.synthesize({ text, voiceId, speed });
    return toArrayBuffer(audio);
  }

  /** 入队播报；interrupt=true 时打断当前播放与排队文本 */
  speak(text: string, opts: SpeakOptions = {}): void {
    if (opts.interrupt) this.stop();
    this.queue.push({ text, opts });
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length > 0) {
        const gen = this.generation;
        const item = this.queue.shift()!;
        try {
          await this.playWhole(item.text, item.opts);
          if (this.generation !== gen) break; // 打断：丢弃余下队列
        } catch (err) {
          console.error('[DoubaoTTS] speak failed:', err);
        }
      }
    } finally {
      // 无条件复位 + 补消费（与 piperTtsService.drain 同口径）
      this.draining = false;
      if (this.queue.length > 0) void this.drain();
    }
  }

  /** 整段播报：合成 → 解码 → PCM 分块播放器一次性送入（复用打断/结算机制） */
  private playWhole(text: string, opts: SpeakOptions): Promise<void> {
    return new Promise((resolve) => {
      (async () => {
        try {
          if (!this.audioContext) this.audioContext = new AudioContext();
          const ctx = this.audioContext;
          if (ctx.state === 'suspended') {
            await ctx.resume().catch(() => undefined);
          }
          const pcm = playPcmChunks({ audioCtx: ctx });
          const settle = () => {
            if (this.currentResolve === settle) {
              this.currentResolve = null;
              this.currentChunkPlayer = null;
            }
            resolve();
          };
          this.currentChunkPlayer = pcm;
          this.currentResolve = settle;
          pcm.setOnEnded(settle);
          const wav = await this.synthesize(text, opts.voiceId || 'BV001_streaming', opts.speed);
          const decoded = await ctx.decodeAudioData(wav);
          pcm.push(decoded.getChannelData(0) as Float32Array<ArrayBuffer>, decoded.sampleRate);
          pcm.finish(null);
        } catch (err) {
          console.error('[DoubaoTTS] playback failed:', err);
          this.currentChunkPlayer?.stop();
          this.currentChunkPlayer = null;
          this.currentResolve = null;
          resolve();
        }
      })();
    });
  }

  /** 打断：停止播放并清空队列 */
  stop(): void {
    this.queue = [];
    this.generation++;
    this.currentChunkPlayer?.stop();
    this.currentChunkPlayer = null;
    const resolve = this.currentResolve;
    this.currentResolve = null;
    resolve?.();
    if (this.audioContext && this.audioContext.state === 'running') {
      try { this.audioContext.close(); } catch { /* ignore */ }
    }
    this.audioContext = null;
  }

  /** 试听：合成并播放，完成后 resolve（设置页用；凭据/音色问题经异常上抛） */
  async testVoice(text: string, voiceId: string): Promise<void> {
    const wav = await this.synthesize(text, voiceId);
    this.stop();
    await new Promise<void>((resolve) => {
      try {
        if (!this.audioContext) this.audioContext = new AudioContext();
        const ctx = this.audioContext;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }
        const pcm = playPcmChunks({ audioCtx: ctx });
        this.currentChunkPlayer = pcm;
        this.currentResolve = resolve;
        pcm.setOnEnded(() => {
          this.currentChunkPlayer = null;
          this.currentResolve = null;
          resolve();
        });
        void ctx.decodeAudioData(wav).then((decoded) => {
          pcm.push(decoded.getChannelData(0) as Float32Array<ArrayBuffer>, decoded.sampleRate);
          pcm.finish(null);
        });
      } catch (err) {
        console.error('[DoubaoTTS] test playback failed:', err);
        resolve();
      }
    });
  }

  get isActive(): boolean {
    return this.draining || this.currentChunkPlayer !== null;
  }
}

// 使用全局变量确保单例模式，防止热重载时创建多个实例
const existing = (globalThis as any)[GLOBAL_INSTANCE_KEY] as DoubaoTtsService | null;
if (existing) {
  existing.stop();
}

export const doubaoTtsService = new DoubaoTtsService();
(globalThis as any)[GLOBAL_INSTANCE_KEY] = doubaoTtsService;
