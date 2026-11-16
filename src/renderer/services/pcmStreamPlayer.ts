// P2P 通话音频流播放器（五十三轮）：把网络下行的 Int16 PCM 16k 帧连续排进
// AudioContext 播放（AudioBuffer 声明源采样率，WebAudio 自动重采样到 ctx 率）。
// 三件防毛刺的事：
//  · 抖动垫：新帧起播点 = max(now+120ms, 上一帧末)——网络抖动落在垫里不产生缝隙；
//  · 积压丢旧：排期已领先实时 2s 以上时丢帧（对端大段合成/网络阻塞，迟到语音无价值）；
//  · 欠载重排：垫被吃空后下一帧自动顺接 now+120ms 重建垫，不进入卡顿循环。
// stop() 直接关 AudioContext（已排 source 一并终止），迟到 enqueue 因 ctx 判空自弃。

export class PcmStreamPlayer {
  private ctx: AudioContext | null = null;
  /** ctx.currentTime 坐标系里上一帧结束时刻（0=尚无排期） */
  private lastEndAt = 0;

  start(): void {
    if (this.ctx) return;
    this.ctx = new AudioContext();
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined);
    }
    this.lastEndAt = 0;
  }

  stop(): void {
    if (this.ctx) {
      try { void this.ctx.close(); } catch { /* ignore */ }
      this.ctx = null;
    }
    this.lastEndAt = 0;
  }

  /** 下行音频帧（Int16 LE PCM 16k mono，网络帧原样） */
  enqueueInt16(chunk: Uint8Array): void {
    if (!this.ctx || chunk.byteLength < 2) return;
    const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const count = Math.floor(view.byteLength / 2);
    const floats = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      floats[i] = view.getInt16(i * 2, true) / 32768;
    }
    this.schedule(floats, 16000);
  }

  /** 本端合成样本（TTS 输出，任意采样率；本端播 + 回传对端共用一份样本） */
  enqueueF32(samples: Float32Array, sampleRate: number): void {
    if (!this.ctx || samples.length === 0) return;
    // ArrayBufferLike 背板拷入确定 ArrayBuffer（copyToChannel 签名要求）再排期
    const copy = new Float32Array(samples.length);
    copy.set(samples);
    this.schedule(copy, sampleRate);
  }

  private schedule(floats: Float32Array<ArrayBuffer>, rate: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    // 积压丢旧：落后两秒以上的排期直接丢帧
    if (this.lastEndAt - now > 2) return;
    const startAt = Math.max(now + 0.12, this.lastEndAt);
    try {
      const buffer = ctx.createBuffer(1, floats.length, rate);
      buffer.copyToChannel(floats, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      // 排期表按 lastEndAt 前置推进；stop() 关 ctx 即终止全部已排 source，无需回调
      source.start(startAt);
      this.lastEndAt = startAt + floats.length / rate;
    } catch (error) {
      console.warn('[P2P-Player] schedule failed:', error);
    }
  }
}
