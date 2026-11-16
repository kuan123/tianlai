import { piperTtsService } from './piperTtsService';
import { doubaoTtsService } from './doubaoTtsService';
import type { TtsEngineKind } from '../../main/libs/voiceRegistry';

export interface TtsSpeakOptions {
  kind: 'reply' | 'notify' | 'confirm' | 'close';
  interrupt?: boolean;
  voiceId?: string;
  /** 音色归属引擎（结构化字段，随 agent/角色音色成对携带；缺省随全局生效引擎） */
  ttsEngine?: TtsEngineKind;
  speechRate?: number;
  actions?: any | null;
  /** 话术归属（cowork 会话 id / CLI 注册表键）：avatar 多任务卡「谁的消息谁的卡」 */
  sessionId?: string;
  /** 语音模式用户交互播报标记：全屏舞台期仅此类播报上舞台（邮件/CLI 等静默丢弃）。
   *  只有 voiceFlowService/intentService 这类「用户开口交互」路径置 true。 */
  voiceInteraction?: boolean;
}

// 全局唯一实例键
const GLOBAL_INSTANCE_KEY = '__TTS_SERVICE_SINGLETON_INSTANCE__';

export class TtsService {
  private currentVoice = 'piper_xiaoya';
  // 当前生效引擎（persona 镜像 selectedVoiceEngine 随 setVoice 成对写入：离线
  // piper / 在线豆包）
  private currentEngine: TtsEngineKind = 'piper';
  private avatarEnabled = false;
  // 全屏舞台存活（cowork 同步）：形象关闭时舞台即展示面，语音播报同样要路由进
  // avatar 漏斗上舞台（音频/字幕/口型/通话记录）——本地直放会漏字幕漏通话面板
  private stageLive = false;
  private instanceId: string;

  constructor() {
    this.instanceId = `TTS_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  speak(text: string, opts: TtsSpeakOptions): void {
    const voiceId = opts.voiceId || this.currentVoice;
    const engine: TtsEngineKind = opts.ttsEngine || this.currentEngine;
    // Route to avatar window when avatar is enabled (lip-sync + text bubble);
    // 形象关闭但舞台存活时同样路由（主进程漏斗按舞台期规则转发舞台：语音交互
    // 播报上字幕+记通话面板，其余来源静默丢弃）
    if (this.avatarEnabled || this.stageLive) {
      // avatar 窗口内部有播报队列：同一轮多条话术（reply+notify 等）入队顺序播报，
      // 此处不再按 interrupt 先行 stopSpeak（否则每段都清队互相打断、后段永远听不到）；
      // 打断统一留给 stop()——用户开口（ASR 出字）/挂断/终止经 ttsService.stop() →
      // avatar.stopSpeak 清空队列并终结当前段
      const bridge = window.electron as any;
      if (bridge?.avatar?.speakWithOptions) {
        bridge.avatar.speakWithOptions({
          text,
          kind: opts.kind,
          actions: opts.actions,
          voiceId,
          ttsEngine: engine,
          speechRate: opts.speechRate,
          sessionId: opts.sessionId,
          voiceInteraction: opts.voiceInteraction === true,
        });
      } else {
        bridge?.avatar?.testSpeak(text);
      }
      return;
    }
    // 本地直放路径（形象/舞台关闭）：引擎分流（piper 离线流式 / 豆包在线整段）
    if (engine === 'doubao') {
      doubaoTtsService.speak(text, { interrupt: opts.interrupt, voiceId, speed: opts.speechRate });
    } else {
      piperTtsService.speak(text, { interrupt: opts.interrupt, voiceId });
    }
  }

  stop(): void {
    piperTtsService.stop();
    doubaoTtsService.stop();
    if (this.avatarEnabled || this.stageLive) {
      window.electron?.avatar?.stopSpeak?.();
    }
  }

  /** 在播/在队（语音对话抢占判定用；两条本地直放链路取或） */
  get isActive(): boolean {
    return piperTtsService.isActive || doubaoTtsService.isActive;
  }

  setAvatarEnabled(enabled: boolean): void {
    this.avatarEnabled = enabled;
  }

  isAvatarEnabled(): boolean {
    return this.avatarEnabled;
  }

  setStageLive(live: boolean): void {
    this.stageLive = live;
  }

  isStageLive(): boolean {
    return this.stageLive;
  }

  /** 音色/引擎成对生效（persona 镜像 selectedVoice+selectedVoiceEngine 广播链调用；
   *  piper 侧仅登记注册表内音色，豆包音色合成时直传 voice_type） */
  setVoice(voiceId: string, engine?: TtsEngineKind): void {
    this.currentVoice = voiceId;
    this.currentEngine = engine === 'doubao' ? 'doubao' : 'piper';
    if (this.currentEngine === 'piper' && piperTtsService.isAvailable(voiceId)) {
      piperTtsService.setVoice(voiceId);
    }
  }

  getCurrentVoice(): string {
    return this.currentVoice;
  }

  getCurrentEngine(): TtsEngineKind {
    return this.currentEngine;
  }

  getInstanceId(): string {
    return this.instanceId;
  }
}

// 使用全局变量确保单例模式，防止热重载时创建多个实例
const existingInstance = (globalThis as any)[GLOBAL_INSTANCE_KEY] as TtsService | null;

if (existingInstance) {
  existingInstance.stop();
}

export const ttsService = new TtsService();
(globalThis as any)[GLOBAL_INSTANCE_KEY] = ttsService;
