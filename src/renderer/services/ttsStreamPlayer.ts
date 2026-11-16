// --- 离线 piper 句级 PCM 分块播放 ---
// worker generateAsync 逐句回样本（maxNumSentences:1，与整段 generate 同源同音频，
// 无韵律差），分块连续排程边合成边播——首句合成完即起播不等全文。finish(full)
// 用最终全量补「已播帧之后」的尾差：分块累计与全量的对齐关系随版本而异，按
// 帧数偏移切片永不重复播（全量更短则不补）。

export interface PcmChunkHandle {
  /** 追加一块 float32 PCM（同一合成会话采样率恒定，首块生效） */
  push(samples: Float32Array<ArrayBuffer>, sampleRate: number): void;
  /** 流结束：full 为最终全量样本（累计已播帧之后的部分补播；null=无全量） */
  finish(full: Float32Array<ArrayBuffer> | null): void;
  /** 打断：停播拆图（不触发 onEnded） */
  stop(): void;
  setOnEnded(fn: () => void): void;
  /** 是否仍有已排程未播完的音频（会话 finish 的防挂兜底判定用：false=放尽/从未起播） */
  hasPendingAudio(): boolean;
}

export function playPcmChunks(opts: { audioCtx: AudioContext; onAnalyser?: (analyser: AnalyserNode) => void }): PcmChunkHandle {
  const ctx = opts.audioCtx;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.6;
  analyser.connect(ctx.destination);
  opts.onAnalyser?.(analyser); // 首块到达前读数全 0，口型自然闭合

  let stopped = false;
  let settled = false;
  let finished = false;
  let sampleRate = 0;
  let playedFrames = 0;
  let nextStart = 0; // 下一块计划起始时刻（连续排程块间无缝；供应断档后贴当前时刻）
  let tail: AudioBufferSourceNode | null = null;
  let tailEnded = false; // 尾块已自然播完但流未 finish（finish 晚到时立即结算）
  let endedFn: (() => void) | null = null;
  const sources: AudioBufferSourceNode[] = [];

  const settle = () => {
    if (stopped || settled) return;
    settled = true;
    try { analyser.disconnect(); } catch { /* noop */ }
    endedFn?.();
  };

  const schedule = (samples: Float32Array<ArrayBuffer>) => {
    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples, 0);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(analyser);
    const now = ctx.currentTime;
    if (nextStart < now + 0.005) nextStart = now + 0.02; // 首块/断档追上：留 20ms 起播缝
    src.start(nextStart);
    nextStart += buffer.duration;
    playedFrames += samples.length;
    tail = src;
    tailEnded = false;
    sources.push(src);
    src.onended = () => {
      if (stopped || settled) return;
      if (tail !== src) return; // 中途块结束不结算
      if (finished) settle();
      else tailEnded = true;
    };
  };

  return {
    push(samples, sr) {
      if (stopped || settled || samples.length === 0) return;
      if (!sampleRate) sampleRate = sr;
      schedule(samples);
    },
    finish(full) {
      if (stopped || settled) return;
      finished = true;
      // 尾差补播：全量比已播长才补（等长/更短说明分块已覆盖，不重复）
      if (full && full.length > playedFrames) {
        schedule(full.subarray(playedFrames) as Float32Array<ArrayBuffer>);
      }
      // 从未推过块（空文本/合成失败）或尾块早已播完：立即结算，否则等尾块 onended
      if (!tail || tailEnded) settle();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const src of sources) {
        try { src.onended = null; src.stop(); } catch { /* already stopped */ }
      }
      sources.length = 0;
      tail = null;
      try { analyser.disconnect(); } catch { /* noop */ }
    },
    setOnEnded(fn) {
      endedFn = fn;
    },
    hasPendingAudio() {
      return !!tail && !tailEnded;
    },
  };
}
