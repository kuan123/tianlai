// 语音通话 ASR：本地 sherpa-onnx 离线引擎（16kHz，无服务端 VAD，客户端能量检测断句）。
// 引擎取当前角色 Persona.asrModel（角色页「通话识别」），空 = 跟随"语音管理"设置的
// asrModel；模型清单由主进程 asrModelService 动态注册，热词由主进程识别器直接读
// 语音输入配置（init 时实时读主进程，设置界面直接写主进程 store，configService 缓存可能滞后）。
import { personaService } from './personaService';

export interface AsrResult {
  text: string;
  isFinal: boolean;
  seq: number;
  voiceId: string;
}

export class AsrService {
  private voiceId: string = '';
  private seq: number = 0;
  // ASR 引擎（init 时从主进程语音输入配置读取）
  private asrModel = 'zipformer-wenetspeech';
  // 本地 sherpa 会话状态与客户端能量 VAD
  private sherpaStarted = false;
  private sherpaFailed = false;
  private sherpaPartial = '';
  private hasVoice = false;
  private lastVoiceAt = 0;
  // 分片串行队列：保证分片按序到达、响应按序应用
  private queue: Promise<AsrResult> = Promise.resolve({ text: '', isFinal: false, seq: 0, voiceId: '' });

  // int16 RMS 低于此视为静音（与语音输入链路口径一致）
  private static SILENCE_RMS = 300;
  // 本地引擎静音超过此时长且有识别文本，判定整句结束（无服务端 VAD 的兜底断句）
  private static UTTERANCE_END_MS = 1200;

  async init(voiceId: string): Promise<void> {
    this.voiceId = voiceId;
    this.reset();
    // 实时读主进程配置：跟随语音管理中设置的 ASR 模型
    let asrModel = 'zipformer-wenetspeech';
    try {
      const vi = await window.electron.voiceInput.getConfig();
      asrModel = vi?.asrModel || 'zipformer-wenetspeech';
      // 角色独立引擎优先（角色页「通话识别」Persona.asrModel）：非注册表 id
      // （本地模型目录被删等）容错回退跟随语音输入引擎，不报错不打断通话
      const personaAsr = personaService.getActive()?.asrModel?.trim() || '';
      if (personaAsr) {
        try {
          const list = await window.electron.asr.listModels();
          if (Array.isArray(list) && list.some((m: any) => m?.id === personaAsr)) {
            asrModel = personaAsr;
          } else {
            console.warn('[ASR] persona asrModel not in registry, follow voice input:', personaAsr);
          }
        } catch { /* 清单拉取失败按跟随语音输入处理 */ }
      }
    } catch (e) {
      // 配置读取失败：回退默认本地引擎，保证通话可用
      console.warn('[ASR] Read voiceInput config failed, fallback to default model:', e);
    }
    this.asrModel = asrModel;
    console.log('[ASR] Engine:', this.asrModel);
    // 预建会话（模型冷加载数秒，与通话建立并行，避免开口首片等待）；
    // 显式传引擎 id——角色独立引擎可能与语音输入不同，主进程按需换识别器（同模型 no-op）
    void window.electron.sherpaAsr.start(this.asrModel).then(() => { this.sherpaStarted = true; }).catch(() => { /* 首片语音时按需重试 */ });
  }

  async recognize(audioBlob: Blob): Promise<AsrResult> {
    // 串行队列保序：分片按序到达、响应按序应用
    const result = this.queue.then(() => this.recognizeSherpa(audioBlob));
    this.queue = result.catch<AsrResult>(() => ({ text: '', isFinal: false, seq: this.seq, voiceId: this.voiceId }));
    return result;
  }

  // ==================== 本地 sherpa-onnx（16kHz，客户端能量断句） ====================

  private chunkRms(ab: ArrayBuffer): number {
    const s = new Int16Array(ab);
    let sum = 0;
    for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
    return Math.sqrt(sum / s.length);
  }

  /** 整句结束：丢弃当前流，下一句话开口时重建（模型已加载，重建开销极小） */
  private resetSherpaStream(): void {
    this.sherpaPartial = '';
    this.hasVoice = false;
    this.sherpaStarted = false;
    try { void window.electron.sherpaAsr.stop(); } catch { /* ignore */ }
  }

  private async recognizeSherpa(audioBlob: Blob): Promise<AsrResult> {
    const fallback: AsrResult = { text: '', isFinal: false, seq: this.seq, voiceId: this.voiceId };
    if (this.sherpaFailed) return fallback;
    try {
      const ab = await audioBlob.arrayBuffer();
      // 能量跟踪（本地引擎无服务端 VAD）
      const rms = this.chunkRms(ab);
      if (rms >= AsrService.SILENCE_RMS) {
        this.hasVoice = true;
        this.lastVoiceAt = Date.now();
      }
      // 能量门控：开口前的静音/环境音不建会话不送流，防静音幻觉（与语音输入链路口径一致）
      if (!this.hasVoice) return fallback;

      if (!this.sherpaStarted) {
        await window.electron.sherpaAsr.start();
        this.sherpaStarted = true;
      }
      const r = await window.electron.sherpaAsr.feed(ab);
      const partial = (r?.partial || '').trim();
      if (partial) this.sherpaPartial = partial;

      // 说过话 + 持续静音 + 已有识别文本 → 判定整句结束
      if (
        this.hasVoice
        && this.sherpaPartial
        && Date.now() - this.lastVoiceAt > AsrService.UTTERANCE_END_MS
      ) {
        const text = this.sherpaPartial;
        this.resetSherpaStream();
        return { text, isFinal: true, seq: ++this.seq, voiceId: this.voiceId };
      }
      return { text: this.sherpaPartial, isFinal: false, seq: this.seq, voiceId: this.voiceId };
    } catch (e) {
      console.error('[ASR] Sherpa recognize error:', e);
      // 本地引擎不可用（模型文件缺失等）：本通电话内不再重试，避免每片请求都失败
      this.sherpaFailed = true;
      this.sherpaStarted = false;
      return fallback;
    }
  }

  reset(): void {
    this.seq = 0;
    this.sherpaPartial = '';
    this.hasVoice = false;
    if (this.sherpaStarted) {
      this.sherpaStarted = false;
      try { void window.electron.sherpaAsr.stop(); } catch { /* ignore */ }
    }
  }

  stop(): void {
    // 停止时重置状态
    this.reset();
  }
}

export const asrService = new AsrService();
