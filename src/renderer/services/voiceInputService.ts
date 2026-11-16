import { RecorderService } from './recorderService';
import { apiService } from './api';
import { recordVoiceSession } from './historyService';
import { processRecord } from './matterService';

export class VoiceInputService {
  // 私有录音实例（不与聊天语音共享单例）：mode 'browser' 浏览器原生降噪，
  // ASR 下发 16kHz int16 PCM（本地 sherpa-onnx）
  private recorder = new RecorderService();
  private active = false;
  private partialText = '';
  private finalText = '';
  private asrVoiceId = '';
  private audioChunks: Blob[] = [];
  // 历史记录（时间线）用：会话起始时刻与本会话录音采样率
  private startedAt = 0;
  private sessionSampleRate = 16000;
  private onPartialText: ((t: string) => void) | null = null;
  private onFinalText: ((t: string) => void) | null = null;
  private onStateChange: ((a: boolean) => void) | null = null;
  private smartRewrite = false;
  // 是否落时间线历史（便签语音填充走 recordHistory:false——文本只进便签，不双记语音记录）
  private recordHistory = true;
  // ASR 引擎：zipformer-wenetspeech（全中文本地引擎，默认）或其他本地离线引擎
  private asrModel = 'zipformer-wenetspeech';
  // 本地 sherpa 引擎会话是否已建立（模型冷加载数秒，首片语音触发建立）
  private sherpaStarted = false;
  // 会话代际：每次 start/stop/abort 自增，异步链路据此丢弃已被取代的陈旧结果，
  // 防止"旧会话收尾（插入旧文本/隐藏浮层/reset）砸掉新会话"的竞态
  private session = 0;
  // 智能改写兜底超时：LLM 流无超时可能挂起，超时后放弃改写直接用原文
  private static REWRITE_TIMEOUT_MS = 15_000;
  // ==================== 能量门控（防静音幻觉） ====================
  // 神经网络 ASR 对纯静音/环境噪声会幻觉输出无关文本（歌曲简介等）。
  // 策略：用户按下快捷键后并不立即建立 ASR 会话，检测到真正开口（能量超阈值）后
  // 才送第一片并建立本地识别会话；一旦开始就持续送流、不做中途门控。
  private gateQueue: Promise<void> = Promise.resolve();
  private speechStarted = false;
  private static SILENCE_RMS = 300;      // int16 RMS 低于此视为静音（满量程 32767）

  setCallbacks(cbs: { onPartialText?: (t: string) => void; onFinalText?: (t: string) => void; onStateChange?: (a: boolean) => void }): void {
    this.onPartialText = cbs.onPartialText || null;
    this.onFinalText = cbs.onFinalText || null;
    this.onStateChange = cbs.onStateChange || null;
  }

  setSmartRewrite(enabled: boolean): void { this.smartRewrite = enabled; }

  async start(options: { mode: string; smartRewrite?: boolean; recordHistory?: boolean; onPartialText?: (t: string) => void; onFinalText?: (t: string) => void; onStateChange?: (a: boolean) => void }): Promise<void> {
    if (this.active) return;
    this.active = true;
    this.startedAt = Date.now();
    const sid = ++this.session;
    this.partialText = '';
    this.finalText = '';
    this.asrVoiceId = crypto.randomUUID();
    this.audioChunks = [];
    this.gateQueue = Promise.resolve();
    this.speechStarted = false;
    if (options.smartRewrite !== undefined) this.smartRewrite = options.smartRewrite;
    // 是否落时间线历史（便签语音填充走 recordHistory:false——文本只进便签，不双记语音记录）
    if (options.recordHistory !== undefined) this.recordHistory = options.recordHistory;
    if (options.onPartialText) this.onPartialText = options.onPartialText;
    if (options.onFinalText) this.onFinalText = options.onFinalText;
    if (options.onStateChange) this.onStateChange = options.onStateChange;
    this.onStateChange?.(true);
    try {
      // 语音输入配置从主进程实时读取（设置界面直接写主进程 store，configService 缓存可能滞后）
      const vi = await window.electron.voiceInput.getConfig();
      if (sid !== this.session) return; // 等待期间用户已按停止/新的会话已开始：放弃本次启动
      this.asrModel = vi?.asrModel || 'zipformer-wenetspeech';
      this.sherpaStarted = false;
      this.sessionSampleRate = 16000;
      await this.recorder.init((blob: Blob) => this.onAudioChunk(blob), 'browser');
      if (sid !== this.session) {
        // init 期间会话已被取代：立即关掉刚拿到的麦克风，避免设备泄漏（mic 常亮）
        try { await this.recorder.stop(); } catch { /* ignore */ }
        return;
      }
      this.recorder.start();
    } catch (e) {
      console.error('[VoiceInput] Start error:', e);
      if (sid === this.session) {
        this.active = false;
        try { void window.electron.voiceInput.hideOverlay(); } catch { /* ignore */ }
        this.notifyFinished(); // 启动失败也要让主进程回到 idle，快捷键立即可用
      }
    }
  }

  async stop(): Promise<void> {
    this.session++; // 使尚未完成的 start() 异步链路失效
    if (!this.active) { this.notifyFinished(); return; }
    this.active = false;
    try { await this.recorder.stop(); } catch { /* ignore */ }
    // 即时反馈：按下停止立刻切换浮层状态（改写开启时），不等 ASR 结束片/LLM 返回
    if (this.smartRewrite) {
      try { void window.electron.voiceInput.overlayStatus({ phase: 'rewriting' }); } catch { /* ignore */ }
    }
    this.sendEndFrame();
    this.onStateChange?.(false);
  }

  /** 主进程兜底超时（收尾挂起 30s）强制中止：丢弃一切未完成链路，静默回收资源 */
  abort(): void {
    this.session++;
    this.active = false;
    this.recorder.stop().catch(() => { /* ignore */ });
    this.reset();
  }

  /** 通知主进程本会话已完全结束（插入完成/失败中止），快捷键状态机回到 idle */
  private notifyFinished(): void {
    try { void window.electron.voiceInput.notifyFinished(); } catch { /* ignore */ }
  }

  private sendEndFrame(): void {
    void this.sendEndFrameSherpa();
  }


  private onAudioChunk(blob: Blob): void {
    if (!this.active) return;
    this.audioChunks.push(blob);
    // 串行门控后再送识别，保证分片顺序
    this.gateQueue = this.gateQueue.then(() => this.gateAndRecognize(blob));
  }

  /** 能量门控：仅在会话建立前生效——静音不启动 ASR；开始后持续送流，不做任何中途控制 */
  private async gateAndRecognize(blob: Blob): Promise<void> {
    if (!this.speechStarted) {
      const rms = await this.chunkRms(blob);
      if (rms < VoiceInputService.SILENCE_RMS) return; // 开口前的环境音/静音：丢弃，不建立会话
      this.speechStarted = true; // 第一片有效语音触发建立本地识别会话
    }
    await this.recognizeChunkSherpa(blob);
  }

  private async chunkRms(blob: Blob): Promise<number> {
    const s = new Int16Array(await blob.arrayBuffer());
    let sum = 0;
    for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
    return Math.sqrt(sum / s.length);
  }

  // ==================== 本地 sherpa-onnx ASR（sherpa-onnx） ====================
  // 识别器常驻主进程并预热；未预热成功时首片触发按需加载（数秒），
  // gateQueue 串行保证期间音频不丢（后续分片排队追赶）。单流会话：partial 即整段累积文本。

  private async recognizeChunkSherpa(blob: Blob): Promise<void> {
    try {
      if (!this.active) return;
      if (!this.sherpaStarted) {
        await window.electron.sherpaAsr.start();
        this.sherpaStarted = true;
      }
      const r = await window.electron.sherpaAsr.feed(await blob.arrayBuffer());
      this.partialText = r.partial || '';
      if (!this.active) return;
      this.onPartialText?.(this.finalText + this.partialText);
    } catch (e) { console.error('[VoiceInput] Sherpa ASR error:', e); }
  }

  private async sendEndFrameSherpa(): Promise<void> {
    try {
      await this.gateQueue; // 等所有分片送完再收尾
      const base = this.finalText + this.partialText;
      if (!this.sherpaStarted) { this.handleFinalText(base); return; }
      const r = await window.electron.sherpaAsr.end();
      this.sherpaStarted = false;
      this.handleFinalText((r.text || '').trim() || base);
    } catch (e) {
      console.error('[VoiceInput] Sherpa ASR endFrame error:', e);
      this.handleFinalText(this.finalText + this.partialText);
    }
  }

  private async rewriteWithLLM(text: string): Promise<string> {
    if (!text.trim() || !this.smartRewrite) return text;
    try {
      const prompt = '请将以下ASR语音识别结果进行智能改写。要求：1. 去除语气词(嗯、啊、哦等)和重复词; 2. 修正错别字; 3. 保持原意和原始语序,不要改写表达方式; 4. 只输出改写后的结果,不要任何解释。';
      console.log('[VoiceInput] Smart rewrite BEFORE:', text);
      // 改写要求快速响应，关闭思考模式
      const result = await apiService.chat(prompt + '\n' + text, undefined, [], { disableThinking: true });
      const rewritten = (result.content || text).trim();
      console.log('[VoiceInput] Smart rewrite AFTER:', rewritten);
      return rewritten;
    } catch (e) { console.error('[VoiceInput] Rewrite error:', e); return text; }
  }

  private async handleFinalText(text: string): Promise<void> {
    const sid = this.session;
    let finalText = text;
    if (this.smartRewrite && text.trim()) {
      // 改写耗时较长，浮层胶囊切换为"智能改写中"状态，让用户感知流程仍在进行
      try { void window.electron.voiceInput.overlayStatus({ phase: 'rewriting' }); } catch { /* ignore */ }
      finalText = await this.rewriteWithTimeout(text);
    }
    if (sid !== this.session) return; // 会话已被取代/中止：丢弃结果，禁止插入旧文本、隐藏浮层、回写状态机
    this.onFinalText?.(finalText);
    // 时间线历史：有有效文本才记录，且未被调用方关闭（便签语音填充 recordHistory:false 不双记）
    if (finalText.trim() && this.recordHistory) {
      void recordVoiceSession({
        id: this.asrVoiceId,
        startedAt: this.startedAt,
        endedAt: Date.now(),
        rawText: text,
        text: finalText,
        asrModel: this.asrModel,
        sampleRate: this.sessionSampleRate,
        durationMs: Date.now() - this.startedAt,
        audioChunks: this.audioChunks,
      }).then((recordId) => {
        // 事项加工：归类到已有/新建事项并生成总结（串行队列，失败保持 pending 可重试）
        if (recordId) processRecord(recordId);
      });
    }
    this.reset();
    this.notifyFinished();
  }

  /** 带超时的改写：LLM 流本身无超时机制，挂起时超时放弃改写并取消底层请求，回落原文 */
  private async rewriteWithTimeout(text: string): Promise<string> {
    try {
      return await new Promise<string>((resolve) => {
        const timer = setTimeout(() => {
          console.warn('[VoiceInput] Smart rewrite timeout, fallback to raw text');
          try { apiService.cancelOngoingRequest(); } catch { /* ignore */ }
          resolve(text);
        }, VoiceInputService.REWRITE_TIMEOUT_MS);
        this.rewriteWithLLM(text).then(
          v => { clearTimeout(timer); resolve(v); },
          () => { clearTimeout(timer); resolve(text); }
        );
      });
    } catch {
      return text;
    }
  }

  isActive(): boolean { return this.active; }
  getPartialText(): string { return this.partialText; }
  reset(): void {
    this.active = false; this.partialText = ''; this.finalText = '';
    this.audioChunks = [];
    this.gateQueue = Promise.resolve();
    this.speechStarted = false;
    if (this.sherpaStarted) {
      this.sherpaStarted = false;
      try { void window.electron.sherpaAsr.stop(); } catch { /* ignore */ }
    }
  }
}

export const voiceInputService = new VoiceInputService();
