/**
 * Piper 离线 TTS 服务（渲染层 IPC 客户端）
 *
 * 合成引擎跑在主进程 worker 线程（src/main/sherpaTtsService.ts + sherpaTtsWorker.ts）：
 *   - sherpa-onnx OfflineTts，lexicon（拼音）与 espeak 两类前端自动识别
 *   - 文本规整由原生 ruleFsts 完成（phone->date->number：手机号逐位读、日期/数值正确展开）
 *   - 多音字消歧 g2pw 内置
 * 本层职责：桥接 IPC（主窗口走 window.electron，头像窗口走 window.electronAvatar）、
 * 播放队列与打断控制。samples 为 float32 PCM mono，头像窗口可直接用于口型同步。
 */
import { piperVoices } from '../../main/libs/voiceRegistry';
import { i18nService } from './i18n';
import { playPcmChunks, type PcmChunkHandle } from './ttsStreamPlayer';

export interface PiperVoiceInfo {
  voiceId: string;
  name: string;
  description: string;
  available: boolean;
  gender?: import('../../main/libs/voiceRegistry').VoiceGender;
  source?: 'builtin' | 'user';
}

/** 注册表原始条目（中英字段齐备，getVoices 按当前语言映射） */
interface RawVoiceEntry {
  voiceId: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  gender?: import('../../main/libs/voiceRegistry').VoiceGender;
  source: 'builtin' | 'user';
}

// 内置静态兜底清单（编译期与 voiceRegistry 一致）；主窗口经 IPC 拉取动态注册表
// （内置 public/models/tts + 用户 userData/tts）后覆盖，头像窗口无
// electron 桥时保留兜底。
const BUILTIN_RAW: RawVoiceEntry[] = piperVoices().map((v) => ({
  voiceId: v.voiceId,
  name: v.name,
  nameEn: v.name,
  description: v.description,
  descriptionEn: v.description,
  gender: v.gender,
  source: 'builtin' as const,
}));

const DEFAULT_PIPER_VOICE = 'piper_xiaoya';

const GLOBAL_INSTANCE_KEY = '__PIPER_TTS_SERVICE_SINGLETON_INSTANCE__';

interface SpeakOptions {
  interrupt?: boolean;
  voiceId?: string;
  speed?: number;
}

interface TtsBridge {
  // IPC 结构化克隆产出的 TypedArray 由普通 ArrayBuffer 背书（可直接 copyToChannel）
  synthesize: (opts: { text: string; voiceId: string; speed?: number }) =>
    Promise<{ samples: Float32Array<ArrayBuffer>; sampleRate: number }>;
  preload: (voiceId: string) => Promise<{ success: boolean; error?: string }>;
  synthesizeStream: (opts: { text: string; voiceId: string; speed?: number }) =>
    Promise<{ reqId: number | null; error?: string }>;
  cancelStream: (reqId: number) => void;
  onStreamChunk: (callback: (data: { reqId: number; samples: Float32Array<ArrayBuffer>; sampleRate: number }) => void) => () => void;
  onStreamResult: (callback: (data: { reqId: number; samples: Float32Array<ArrayBuffer>; sampleRate: number }) => void) => () => void;
  onStreamError: (callback: (data: { reqId: number; error: string }) => void) => () => void;
}

/** 主窗口与头像窗口各自暴露的桥（preload 同时挂在两个桥上） */
function getBridge(): TtsBridge | null {
  const w = window as any;
  return w.electronAvatar?.sherpaTts ?? w.electron?.sherpaTts ?? null;
}

export class PiperTtsService {
  private currentVoice = DEFAULT_PIPER_VOICE;
  private rawVoices: RawVoiceEntry[] = BUILTIN_RAW;
  private queue: Array<{ text: string; opts: SpeakOptions }> = [];
  private draining = false;
  private audioContext: AudioContext | null = null;
  private currentSource: AudioBufferSourceNode | null = null;
  private currentResolve: (() => void) | null = null;
  // 流式播报句柄（speak 队列本地直放路径）：stop 统一停播 + 取消 worker 合成
  private currentChunkPlayer: PcmChunkHandle | null = null;
  private currentStreamCancel: (() => void) | null = null;
  private generation = 0; // 打断代数：stop 后旧合成结果丢弃
  // init 已跑标记（幂等）：loadVoices + voiceListChanged 订阅只做一次
  private initialized = false;

  /** 音色清单（按当前语言映射名称/描述；loadVoices 拉取后含用户音色） */
  getVoices(): PiperVoiceInfo[] {
    const en = i18nService.getLanguage() === 'en';
    return this.rawVoices.map((v) => ({
      voiceId: v.voiceId,
      name: (en ? v.nameEn : v.name) || v.name || v.voiceId,
      description: (en ? v.descriptionEn : v.description) || '',
      available: true,
      gender: v.gender,
      source: v.source,
    }));
  }

  /** 主窗口拉取动态音色注册表（内置 + userData/tts），失败/无桥保留兜底 */
  async loadVoices(): Promise<void> {
    const api = (window as any).electron?.tts;
    if (!api?.listPiperVoices) return;
    try {
      const list: RawVoiceEntry[] = await api.listPiperVoices();
      if (Array.isArray(list) && list.length > 0) this.rawVoices = list;
    } catch { /* ignore：保留兜底 */ }
  }

  /** App 级初始化（幂等）：拉取注册表并订阅目录热刷新——isAvailable 是渲染层
   *  引擎路由依据（ttsService.speak / PersonaTab 分组），必须
   *  全程保鲜，不依赖设置页挂载。头像/舞台窗口无 electron.tts 桥，no-op 保留
   *  静态兜底（它们按主进程算好的 payload.ttsEngine 分支，不需要动态注册表） */
  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.loadVoices();
    (window as any).electron?.tts?.onVoiceListChanged?.(() => { void this.loadVoices(); });
  }

  /** 音色是否在本地 tts 注册表（含 userData/tts 用户音色，无前缀约定） */
  isAvailable(voiceId: string): boolean {
    return this.rawVoices.some((v) => v.voiceId === voiceId);
  }

  setVoice(voiceId: string): void {
    // 用户音色可能在 IPC 拉取完成前设置（注册表校验在主进程合成侧），仅拒绝空值
    if (!voiceId) return;
    this.currentVoice = voiceId;
  }

  /** 预加载音色模型（worker 内缓存，首次约数秒） */
  async preload(voiceId?: string): Promise<void> {
    const bridge = getBridge();
    if (!bridge) throw new Error('TTS IPC 桥不可用');
    const res = await bridge.preload(voiceId || this.currentVoice);
    if (!res?.success) throw new Error(res?.error || '模型预加载失败');
  }

  /** 合成音频（不播放）：头像窗口口型同步播放也走这里 */
  async synthesize(text: string, voiceId?: string): Promise<{ samples: Float32Array<ArrayBuffer>; sampleRate: number }> {
    const bridge = getBridge();
    if (!bridge) throw new Error('TTS IPC 桥不可用');
    return bridge.synthesize({ text, voiceId: voiceId || this.currentVoice });
  }

  /** 流式合成会话句柄：cancel 让 worker 提前停止合成（不再空转到全文完） */
  synthesizeStream(
    text: string,
    voiceId: string | undefined,
    cbs: {
      /** 逐句分块（与整段同源同音频，先行即播） */
      onChunk: (samples: Float32Array<ArrayBuffer>, sampleRate: number) => void;
      /** 最终全量（消费方按已播帧数补尾差，不重复播） */
      onDone: (full: Float32Array<ArrayBuffer>, sampleRate: number) => void;
      onError?: (err: string) => void;
    }
  ): { cancel: () => void } {
    const bridge = getBridge();
    if (!bridge) {
      cbs.onError?.('TTS IPC 桥不可用');
      return { cancel: () => { /* noop */ } };
    }
    let cancelled = false;
    let reqId: number | null = null;
    const offs: Array<() => void> = [];
    const detach = () => { for (const off of offs.splice(0)) off(); };
    void bridge.synthesizeStream({ text, voiceId: voiceId || this.currentVoice })
      .then((res) => {
        if (cancelled) return;
        if (!res?.reqId) {
          cbs.onError?.(res?.error || '流式合成发起失败');
          return;
        }
        reqId = res.reqId;
        offs.push(bridge.onStreamChunk((d) => { if (d.reqId === reqId) cbs.onChunk(d.samples, d.sampleRate); }));
        offs.push(bridge.onStreamResult((d) => { if (d.reqId === reqId) { detach(); cbs.onDone(d.samples, d.sampleRate); } }));
        offs.push(bridge.onStreamError((d) => { if (d.reqId === reqId) { detach(); cbs.onError?.(d.error || '合成失败'); } }));
      })
      .catch((err) => { if (!cancelled) cbs.onError?.(String(err)); });
    return {
      cancel: () => {
        cancelled = true;
        detach();
        if (reqId !== null) bridge.cancelStream(reqId);
      },
    };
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
          await this.speakStreamed(item.text, item.opts.voiceId);
          if (this.generation !== gen) break; // 打断：丢弃余下队列
        } catch (err) {
          console.error('[PiperTTS] stream speak failed:', err);
        }
      }
    } finally {
      // 无条件复位：打断（generation 变更）退出时也必须释放，否则后续 speak 全被入口挡住
      this.draining = false;
      // 打断退出瞬间可能有新 speak() 入队（其 drain 调用被本循环挡住），补一次消费
      if (this.queue.length > 0) void this.drain();
    }
  }

  /** 流式播报（本地直放路径）：逐句边合成边播，自然播完/打断/失败 resolve */
  private speakStreamed(text: string, voiceId?: string): Promise<void> {
    return new Promise((resolve) => {
      try {
        if (!this.audioContext) this.audioContext = new AudioContext();
        const ctx = this.audioContext;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }
        const pcm = playPcmChunks({ audioCtx: ctx });
        const settle = () => {
          if (this.currentResolve === settle) {
            this.currentResolve = null;
            this.currentChunkPlayer = null;
            this.currentStreamCancel = null;
          }
          resolve();
        };
        this.currentChunkPlayer = pcm;
        this.currentResolve = settle;
        pcm.setOnEnded(settle);
        const session = this.synthesizeStream(text, voiceId, {
          onChunk: (samples, sampleRate) => pcm.push(samples, sampleRate),
          onDone: (full) => pcm.finish(full),
          onError: (err) => {
            console.error('[PiperTTS] stream failed:', err);
            pcm.finish(null); // 已播部分照常收尾；一块未播则立即结算
          },
        });
        this.currentStreamCancel = () => session.cancel();
      } catch (err) {
        console.error('[PiperTTS] playback failed:', err);
        resolve();
      }
    });
  }

  private playSamples(samples: Float32Array<ArrayBuffer>, sampleRate: number): Promise<void> {
    return new Promise((resolve) => {
      try {
        if (!this.audioContext) this.audioContext = new AudioContext();
        const ctx = this.audioContext;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => undefined);
        }
        const buffer = ctx.createBuffer(1, samples.length, sampleRate);
        buffer.copyToChannel(samples, 0);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.onended = () => {
          if (this.currentSource === source) {
            this.currentSource = null;
            this.currentResolve = null;
          }
          resolve();
        };
        this.currentSource = source;
        this.currentResolve = resolve;
        source.start();
      } catch (err) {
        console.error('[PiperTTS] playback failed:', err);
        resolve();
      }
    });
  }

  /** 打断：停止播放并清空队列；流式合成同时取消（worker 提前返回，不再空转） */
  stop(): void {
    this.queue = [];
    this.generation++;
    this.currentStreamCancel?.();
    this.currentStreamCancel = null;
    this.currentChunkPlayer?.stop();
    this.currentChunkPlayer = null;
    if (this.currentSource) {
      try {
        this.currentSource.onended = null;
        this.currentSource.stop();
      } catch { /* already stopped */ }
      this.currentSource = null;
    }
    // onended 已被摘除，需手动 resolve 挂起中的 playSamples，否则 drain 协程永久挂起
    const resolve = this.currentResolve;
    this.currentResolve = null;
    resolve?.();
    if (this.audioContext && this.audioContext.state === 'running') {
      try { this.audioContext.close(); } catch { /* ignore */ }
    }
    this.audioContext = null;
  }

  /** 试听：合成并播放，完成后 resolve（设置页用） */
  async testVoice(text: string, voiceId: string): Promise<void> {
    const { samples, sampleRate } = await this.synthesize(text, voiceId);
    this.stop();
    await this.playSamples(samples, sampleRate);
  }

  get isActive(): boolean {
    return this.draining || this.currentSource !== null || this.currentChunkPlayer !== null;
  }
}

// 使用全局变量确保单例模式，防止热重载时创建多个实例
const existing = (globalThis as any)[GLOBAL_INSTANCE_KEY] as PiperTtsService | null;
if (existing) {
  existing.stop();
}

export const piperTtsService = new PiperTtsService();
(globalThis as any)[GLOBAL_INSTANCE_KEY] = piperTtsService;
