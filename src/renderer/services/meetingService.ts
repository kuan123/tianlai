// 会议模式服务（Win+Alt+M）：麦克风 + 扬声器（系统 loopback）双通道录音。
// 停止后在后台离线转写：每声道独立能量 VAD 切句 → 本地 sherpa 流式引擎逐段快进识别 →
// 两通道按句首时间归并，标注「我 / 对方」；立体声 WAV（左=麦克风，右=扬声器）写入时间线，
// 并触发事项归类与总结。转写串行队列执行，期间语音输入快捷键可正常使用。
import { recordMeetingSession } from './historyService';
import { processRecord } from './matterService';

/** 会议转写模型缺省（CTC 轻量中文：长音频快进解码最快；设置页「语音与对话」可改） */
const DEFAULT_MEETING_ASR_MODEL = 'zipformer-small-ctc-zh';
const TARGET_RATE = 16000;
/** 单次会议最长时长（内存保护：16k·双通道·int16 ≈ 230MB/小时） */
const MAX_MEETING_MS = 2 * 60 * 60 * 1000;

interface ChannelBuffer {
  chunks: Int16Array[];
}

interface VadSegment {
  startSec: number;
  endSec: number;
}

interface Utterance {
  speaker: 'me' | 'other';
  startSec: number;
  text: string;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
/** 快捷键显示名：Super→Win、Control→Ctrl（实际生效键可能因占用降级，从配置读取） */
const prettyAccel = (a: string) => a.replace(/Super/g, 'Win').replace(/Control/g, 'Ctrl');
const clockOf = (ts: number) => {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

/** 合并分片为单个 int16 数组 */
const concatI16 = (chunks: Int16Array[]): Int16Array => {
  const n = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Int16Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
};

/**
 * 能量 VAD 切句：32ms 帧计算 RMS，噪声底/峰值自适应阈值 + 进出迟滞；
 * 段最短 0.3s，超长 30s 强切（控制单段送 ASR 的长度），前后各留 0.2s/0.3s 缓冲。
 */
const vadSegments = (pcm: Int16Array): VadSegment[] => {
  const frame = 512; // 32ms @16k
  const frames = Math.floor(pcm.length / frame);
  if (frames < 10) return [];
  const rms = new Array<number>(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const off = f * frame;
    for (let i = 0; i < frame; i++) { const v = pcm[off + i]; sum += v * v; }
    rms[f] = Math.sqrt(sum / frame);
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const noise = sorted[Math.floor(frames * 0.2)];
  const peak = sorted[Math.floor(frames * 0.95)];
  if (peak < 200) return []; // 整通道近乎无声（未开会/静音）
  const threshold = Math.max(180, noise * 2.2, peak * 0.12);

  const ENTER = 3;    // 连续 ~96ms 超阈值 → 开口
  const EXIT = 25;    // 连续 ~800ms 低于阈值 → 一句结束
  const MIN_SEG = 0.3;
  const MAX_SEG = 30;
  const PRE = 0.2;
  const POST = 0.3;
  const frameSec = frame / TARGET_RATE;

  const segs: VadSegment[] = [];
  let inSpeech = false;
  let hot = 0;
  let cold = 0;
  let segStart = 0;
  for (let f = 0; f < frames; f++) {
    const voiced = rms[f] > threshold;
    if (!inSpeech) {
      hot = voiced ? hot + 1 : 0;
      if (hot >= ENTER) {
        inSpeech = true;
        cold = 0;
        segStart = Math.max(0, f - ENTER - Math.round(PRE / frameSec));
      }
    } else {
      cold = voiced ? 0 : cold + 1;
      const tooLong = (f - segStart) * frameSec >= MAX_SEG;
      if (cold >= EXIT || tooLong) {
        const end = Math.min(frames, f + Math.round(POST / frameSec));
        if ((end - segStart) * frameSec >= MIN_SEG) {
          segs.push({ startSec: segStart * frameSec, endSec: end * frameSec });
        }
        inSpeech = false;
        hot = 0;
        cold = 0;
      }
    }
  }
  if (inSpeech && (frames - segStart) * frameSec >= MIN_SEG) {
    segs.push({ startSec: segStart * frameSec, endSec: frames * frameSec });
  }
  return segs;
};

export class MeetingService {
  private active = false;
  private session = 0;
  private startedAt = 0;
  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private sysStream: MediaStream | null = null;
  private workletNodes: AudioWorkletNode[] = [];
  private mic: ChannelBuffer = { chunks: [] };
  private spk: ChannelBuffer = { chunks: [] };
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  // 转写串行队列：多次会议先后停止时按序处理，避免 sherpa 会话交错
  private transcribeQueue: Promise<void> = Promise.resolve();

  isActive(): boolean { return this.active; }

  async start(): Promise<void> {
    if (this.active) return;
    const sid = ++this.session;
    this.active = true;
    this.startedAt = Date.now();
    this.mic = { chunks: [] };
    this.spk = { chunks: [] };
    try {
      if (window.electron.platform !== 'win32') {
        throw new Error('会议模式仅支持 Windows（扬声器 loopback 采集）');
      }
      // 麦克风：回声消除开（尽量压掉外放串入的对方声音）
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (sid !== this.session) { this.teardown(); return; }
      // 扬声器：getDisplayMedia 由主进程 handler 静默授权（视频轨拿到即停）
      this.sysStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      this.sysStream.getVideoTracks().forEach((t) => t.stop());
      if (this.sysStream.getAudioTracks().length === 0) {
        throw new Error('未能捕获系统声音（扬声器 loopback）');
      }
      if (sid !== this.session) { this.teardown(); return; }

      this.audioCtx = new AudioContext();
      const ctx = this.audioCtx;
      // 两个声道先后接入共享 AudioContext，同一录音时钟
      const micBuf = this.mic;
      const spkBuf = this.spk;
      await this.loadWorkletModule(ctx); // 处理器模块每个 AudioContext 仅注册一次，两通道共用
      this.attachChannel(ctx, this.micStream, (c) => micBuf.chunks.push(c));
      this.attachChannel(ctx, this.sysStream, (c) => spkBuf.chunks.push(c));
      if (sid !== this.session) { this.teardown(); return; }

      // 浮层提示（文本框是否显示由浮层自身的 overlayShowText 配置决定）；结束按键用实际生效的快捷键
      try {
        let endKey = 'Win+Alt+M';
        const cfg = await window.electron.voiceInput.getConfig();
        if (cfg?.meetingShortcut) endKey = prettyAccel(cfg.meetingShortcut);
        void window.electron.voiceInput.overlayText(`会议录制中，再按 ${endKey} 结束`);
      } catch { /* ignore */ }

      // 时长上限自动收尾，防止内存无限增长
      this.maxTimer = setTimeout(() => { void this.stop(); }, MAX_MEETING_MS);
    } catch (e) {
      console.error('[Meeting] start failed:', e);
      this.teardown();
      if (sid === this.session) {
        this.active = false;
        try { void window.electron.voiceInput.hideOverlay(); } catch { /* ignore */ }
        try { void window.electron.voiceInput.notifyFinished(); } catch { /* ignore */ }
        this.toast(e instanceof Error && e.message ? `会议模式启动失败：${e.message}` : '会议模式启动失败');
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.active) return;
    this.session++;
    this.active = false;
    const sid = this.session;
    const startedAt = this.startedAt;
    const mic = this.mic;
    const spk = this.spk;
    this.teardown();
    // 立即隐藏浮层并交还快捷键：转写完全后台串行进行
    try { void window.electron.voiceInput.hideOverlay(); } catch { /* ignore */ }
    try { void window.electron.voiceInput.notifyFinished(); } catch { /* ignore */ }
    this.toast('会议录音结束，后台转写中…');
    this.transcribeQueue = this.transcribeQueue
      .then(() => this.finalize(sid, startedAt, mic, spk))
      .catch((e) => console.error('[Meeting] finalize error:', e));
  }

  /** 主进程兜底中止（会议无 finalize 定时器，此路径实际少见）：丢弃一切未完成数据 */
  abort(): void {
    this.session++;
    this.active = false;
    this.teardown();
    try { void window.electron.voiceInput.hideOverlay(); } catch { /* ignore */ }
    try { void window.electron.voiceInput.notifyFinished(); } catch { /* ignore */ }
  }

  /** 停止采集并释放资源（不清空已采数据——stop 需要带走缓冲做转写） */
  private teardown(): void {
    if (this.maxTimer) { clearTimeout(this.maxTimer); this.maxTimer = null; }
    for (const n of this.workletNodes) { try { n.disconnect(); } catch { /* ignore */ } }
    this.workletNodes = [];
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.micStream = null;
    this.sysStream?.getTracks().forEach((t) => t.stop());
    this.sysStream = null;
    if (this.audioCtx) {
      try { void this.audioCtx.close(); } catch { /* ignore */ }
      this.audioCtx = null;
    }
  }

  /** 注册 16k 降采样采集处理器模块（同一 AudioContext 的 worklet 作用域里同名处理器只能注册一次，
   *  重复 addModule 会抛 NotSupportedError，因此模块加载与节点创建分离，两通道各建独立节点实例） */
  private async loadWorkletModule(ctx: AudioContext): Promise<void> {
    const ratio = ctx.sampleRate / TARGET_RATE;
    const code = `
      class MeetingCaptureProcessor extends AudioWorkletProcessor {
        constructor() { super(); this.buffer = []; this.ratio = ${ratio}; this.acc = 0; }
        process(inputs, outputs) {
          const input = inputs[0];
          if (input && input.length > 0) {
            const data = input[0];
            for (let i = 0; i < data.length; i++) {
              this.acc += 1;
              if (this.acc >= this.ratio) {
                this.acc -= this.ratio;
                this.buffer.push(Math.max(-32768, Math.min(32767, data[i] * 32767)));
              }
            }
            if (this.buffer.length >= ${TARGET_RATE * 0.2}) {
              const out = Int16Array.from(this.buffer);
              this.port.postMessage({ data: out.buffer }, [out.buffer]);
              this.buffer = [];
            }
          }
          for (let i = 0; i < outputs.length; i++) {
            for (let j = 0; j < outputs[i].length; j++) outputs[i][j].fill(0);
          }
          return true;
        }
      }
      registerProcessor('meeting-capture-processor', MeetingCaptureProcessor);`;
    const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url); // addModule resolve 后模块已拷贝，立即释放
    }
  }

  /** 把一路 MediaStream 接入已加载 worklet 模块的 AudioContext（16k 降采样 + 200ms 分片，每路独立节点实例） */
  private attachChannel(ctx: AudioContext, stream: MediaStream, onChunk: (chunk: Int16Array) => void): void {
    const node = new AudioWorkletNode(ctx, 'meeting-capture-processor');
    node.port.onmessage = (e) => onChunk(new Int16Array(e.data.data));
    ctx.createMediaStreamSource(stream).connect(node);
    node.connect(ctx.destination); // worklet 输出清零，不会把系统声音回放出去
    this.workletNodes.push(node);
  }

  /** 后台收尾：分通道 VAD + 逐段识别 → 归并 → 立体声 WAV 落库 → 事项加工 */
  private async finalize(sid: number, startedAt: number, mic: ChannelBuffer, spk: ChannelBuffer): Promise<void> {
    void sid; // 已采集数据无论会话状态如何都完整处理（stop 时即定稿）
    const endedAt = Date.now();
    const micPcm = concatI16(mic.chunks);
    const spkPcm = concatI16(spk.chunks);
    if (micPcm.length === 0 && spkPcm.length === 0) return;

    // 会议转写模型（设置页可选本地模型；读取失败回落缺省轻量模型）
    let asrModel = DEFAULT_MEETING_ASR_MODEL;
    try {
      const vi = await window.electron.voiceInput.getConfig();
      if (typeof vi?.meetingAsrModel === 'string' && vi.meetingAsrModel) asrModel = vi.meetingAsrModel;
    } catch { /* ignore：回落缺省 */ }

    // sherpaAsrService 为单流会话：两通道必须串行识别
    const mine = await this.transcribeChannel(micPcm, 'me', asrModel);
    const others = await this.transcribeChannel(spkPcm, 'other', asrModel);

    const merged = [...mine, ...others].sort((a, b) =>
      a.startSec === b.startSec ? (a.speaker === 'me' ? -1 : 1) : a.startSec - b.startSec
    );
    const text = merged
      .map((u) => `[${clockOf(startedAt + u.startSec * 1000)}] ${u.speaker === 'me' ? '我' : '对方'}: ${u.text}`)
      .join('\n');
    console.log(`[Meeting] transcript ${merged.length} 句（我 ${mine.length} / 对方 ${others.length}）`);

    const recordId = await recordMeetingSession({
      id: crypto.randomUUID(),
      startedAt,
      endedAt,
      text,
      asrModel: `meeting:${asrModel}`,
      durationMs: endedAt - startedAt,
      left: micPcm,
      right: spkPcm,
    });
    if (recordId) {
      processRecord(recordId);
      this.toast('会议转写完成，已存入时间线并归入事项');
    } else if (merged.length > 0) {
      this.toast('会议转写完成，但录音保存失败');
    }
  }

  /** 单个声道：VAD 分段后逐段送本地 ASR（快进式 start → feed 整段 → end），空文本段丢弃 */
  private async transcribeChannel(pcm: Int16Array, speaker: 'me' | 'other', asrModel: string): Promise<Utterance[]> {
    const out: Utterance[] = [];
    for (const seg of vadSegments(pcm)) {
      const from = Math.floor(seg.startSec * TARGET_RATE);
      const to = Math.min(pcm.length, Math.ceil(seg.endSec * TARGET_RATE));
      const text = await this.asrSegment(pcm.subarray(from, to), asrModel);
      if (text) out.push({ speaker, startSec: seg.startSec, text });
    }
    return out;
  }

  /** 单段音频快进识别：start（指定本地模型）→ feed 整段 → end */
  private async asrSegment(seg: Int16Array, asrModel: string): Promise<string> {
    try {
      await window.electron.sherpaAsr.start(asrModel);
      const copy = seg.slice().buffer as ArrayBuffer;
      await window.electron.sherpaAsr.feed(copy);
      const r = await window.electron.sherpaAsr.end();
      return (r.text || '').trim();
    } catch (e) {
      console.error('[Meeting] segment ASR failed:', e);
      return '';
    }
  }

  private toast(msg: string): void {
    try { window.dispatchEvent(new CustomEvent('app:showToast', { detail: msg })); } catch { /* ignore */ }
  }
}

export const meetingService = new MeetingService();
