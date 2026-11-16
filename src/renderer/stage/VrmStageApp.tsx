// 全屏舞台（虚拟主持人）：AvatarApp 的裁剪克隆。
// 三层 DOM：背景层（预设 SVG/自选图片/纯色）→ 画布容器（水平居中、高 100%、
// aspect-ratio 3/4——相机按 150×200 竖构图调校）→ 底部字幕条。
// speak 管线与 AvatarApp 同源（队列→piper→AudioContext+Analyser→rAF 口型）；
// 删任务卡/语音条/输入条/穿透/拖拽/pet 分支。模型恒按 avatar_config.vrmModelPath
// 显示 VRM（宠物模式不进舞台）。路由由主进程 sendToAvatar 双集合决定：舞台存续
// 期只有语音交互播报（voiceInteraction）与语音流程控制会到达本窗。
// 就绪握手：首个模型加载完成后发 stage:ready，主进程才隐藏桌宠并切路由。

import { useEffect, useRef, useState, useCallback, type PointerEvent as ReactPointerEvent } from 'react';
import { AvatarStateMachine } from '../avatar/AvatarStateMachine';
import { AvatarRendererManager } from '../avatar/AvatarRendererManager';
import type { AvatarStateName, SpeechGestureLevel } from '../avatar/types';
import {
  initAvatarIpc,
  onSpeak,
  onStopSpeak,
  onSetState,
  onSwitchModel,
  onPlayGesture,
  onApplyActions,
  onPlayBvhDance,
  onStopBvhDance,
  onVoiceActivity,
  onAvatarConfigChanged,
  onRenderTuning,
  onTheme,
  notifySpeakingChanged,
  getAvatarConfig,
  listVrmModels,
  listBvhMotions,
  onBvhListChanged,
  setVrmModel,
  type AvatarSpeakPayload,
  type BvhMotionInfo,
} from '../avatar/avatarIpc';
import { piperTtsService } from '../services/piperTtsService';
import { doubaoTtsService } from '../services/doubaoTtsService';
import { playPcmChunks, type PcmChunkHandle } from '../services/ttsStreamPlayer';
import { matchVrmModel } from '../../main/libs/vrmModelMatch';
import { resolveVrmLoad, resolveBvhSource } from '../avatar/modelSource';
import {
  STAGE_BG_PRESETS,
  presetBgUrl,
  STAGE_LAYOUT_DEFAULT,
  type StageBackgroundConfig,
  type StageLayout,
} from './stageBackgrounds';

// 舞台窗专用桥（preload electronStage：ready/requestClose/requestContextMenu/
// onBackgroundChanged/getConfig），主窗 electron 桥的 dialog.readFileAsDataUrl
// 供自选背景取 dataURL（CSP 禁 file:// 直载）
const stageBridge = () => (window as any).electronStage;

/** 通话内容面板条目（主进程 stageIpc StageConversationEntry 同构）：
 *  role=user 为用户语句（final=false 流式原地更新），role=ai 为小赖应答 */
interface StageConversationEntry {
  role: 'user' | 'ai';
  text: string;
  final: boolean;
  at: number;
}

// 站立轻动作白名单（与 AvatarApp 同源）。当前清空——LaFAN staystill 动作
// 观感还不够完美，用户决定先下线插播；补齐更好的动作后填回 id 即恢复
//（白名单空则插播路径整体休眠）。
const STANDING_IDLE_MOTION_IDS: string[] = [];

export default function VrmStageApp() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stateMachineRef = useRef(new AvatarStateMachine());
  const managerRef = useRef<AvatarRendererManager | null>(null);

  // --- 背景配置（stage:backgroundChanged 热切换） ---
  const [background, setBackground] = useState<StageBackgroundConfig | null>(null);
  const [customBgUrl, setCustomBgUrl] = useState<string | null>(null);
  // --- 模型布局（随背景各自记忆；舞台内拖拽/滚轮直接改写） ---
  const [layout, setLayout] = useState<StageLayout>(STAGE_LAYOUT_DEFAULT);
  const layoutRef = useRef<StageLayout>(STAGE_LAYOUT_DEFAULT);
  const layoutDragRef = useRef<{ px: number; py: number; layout: StageLayout } | null>(null);
  const [dragging, setDragging] = useState(false);
  const layoutPersistTimerRef = useRef<number | null>(null);
  // --- 字幕条 ---
  const [subtitle, setSubtitle] = useState<string | null>(null);
  const hideSubtitleTimerRef = useRef<number | null>(null);
  // --- 通话内容面板（语音模式对话记录：主进程整表推送，用户流式/AI 应答） ---
  const [conversationPanel, setConversationPanel] = useState(true);
  const [conversation, setConversation] = useState<StageConversationEntry[]>([]);
  const convListRef = useRef<HTMLDivElement | null>(null);
  // 贴底标记：面板滚动距底 <60px 才跟随新内容自动滚底（上翻回看时不打扰）
  const convStickBottomRef = useRef(true);
  // --- UI ---
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [lang, setLang] = useState<'zh' | 'en'>('zh');
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsTimerRef = useRef<number | null>(null);

  // --- 播报管线状态（与 AvatarApp 同构） ---
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  // 流式播放器当前句柄（piper PCM 分块流；stopAudio 统一打断：停播 + 拆音频图）
  const streamPlayerRef = useRef<PcmChunkHandle | null>(null);
  const freqDataRef = useRef(new Uint8Array(128));
  const smoothVolRef = useRef(0);
  // 口型滚动峰值（慢衰减 AGC）：开口度按「音量/峰值」归一映射，见口型循环
  const peakVolRef = useRef(0);
  // 口型静音门限连帧计数（迟滞开口用，stopAudio 归零）
  const mouthGateRef = useRef<number>(0);
  // 连续出声起始时刻（秒）：持续语音触发音节化颌开合调制，见口型循环
  const gateOpenSinceRef = useRef<number>(-1);
  const rafLipSyncRef = useRef(0);
  const isSpeakingRef = useRef(false);
  const speakQueueRef = useRef<AvatarSpeakPayload[]>([]);
  const drainingSpeakRef = useRef(false);
  const segmentDoneRef = useRef<(() => void) | null>(null);
  // --- BVH 动作 ---
  const motionEpochRef = useRef(0);
  const motionPlayingRef = useRef(false);
  const idleMotionStopTimerRef = useRef<number | null>(null);
  const idleRandomBvhRef = useRef(false);
  const bvhMotionsRef = useRef<BvhMotionInfo[]>([]);
  const idleQueueRef = useRef<string[]>([]);
  const idleMotionStartedRef = useRef(false);
  const idleMotionTimerRef = useRef<number | null>(null);
  // --- 播报肢体动作档位（avatar_config.speechGesture 热生效，与 AvatarApp 同构） ---
  const speechGestureRef = useRef<SpeechGestureLevel>('subtle');
  // 站立轻动作插播记账：本次播报开始时间 / 上次插播时间 / 上次插播时的短语计数
  const speechStartAtRef = useRef(0);
  const speechInterludeAtRef = useRef(0);
  const speechInterludePhraseBaseRef = useRef(0);
  const maybeSpeechInterludeRef = useRef<() => void>(() => {});

  // --- 口型同步（AvatarApp 照抄） ---
  const stopLipSync = useCallback(() => {
    if (rafLipSyncRef.current) {
      cancelAnimationFrame(rafLipSyncRef.current);
      rafLipSyncRef.current = 0;
    }
  }, []);
  const startLipSync = useCallback(() => {
    if (rafLipSyncRef.current) return; // 已在运行
    const tick = () => {
      const analyser = analyserRef.current;
      const sm = stateMachineRef.current;
      if (analyser && sm) {
        const freqData = freqDataRef.current;
        analyser.getByteFrequencyData(freqData);
        let sum = 0;
        const voiceBins = 4;
        for (let i = 0; i < voiceBins; i++) sum += freqData[i];
        const avgVol = sum / voiceBins / 255;
        smoothVolRef.current = smoothVolRef.current * 0.6 + avgVol * 0.4;
        // 滚动峰值（半衰 ~2.3s，AvatarApp 同构）：开口度按「音量/峰值」归一映射，
        // 音节波谷自然闭嘴（嘴一张一合），不按绝对音量恒定大开
        peakVolRef.current = Math.max(smoothVolRef.current, peakVolRef.current * 0.995);
        // 静音门限（迟滞 + 连帧确认，AvatarApp 同构）：连续 3 帧过开口阈才开口，
        // 跌破闭口阈立即闭嘴——滤掉 TTS 首尾静音/句间呼吸/底噪的「没出声嘴在动」
        const OPEN_T = 0.08;
        const CLOSE_T = 0.045;
        if (smoothVolRef.current >= OPEN_T) {
          mouthGateRef.current = Math.min(3, mouthGateRef.current + 1);
        } else if (smoothVolRef.current < CLOSE_T) {
          mouthGateRef.current = 0;
        } // 迟滞带内维持现状
        // 归一 <0.3 视为音节间隙闭嘴；峰值开口上限 0.55（此前满量程映射嘴恒偏大）
        const norm = peakVolRef.current > 0.1 ? smoothVolRef.current / peakVolRef.current : 0;
        // 时间维度音节化（AvatarApp 同构）：持续出声 >0.3s 后按 ~4.6Hz 颌开合节律
        // 调制开口度（轻微软变速去节拍器感），波谷闭嘴；短音节不调制保持原生包络
        const nowS = performance.now() * 0.001;
        if (mouthGateRef.current >= 3) {
          if (gateOpenSinceRef.current < 0) gateOpenSinceRef.current = nowS;
        } else {
          gateOpenSinceRef.current = -1;
        }
        const flap = 0.5 - 0.5 * Math.cos(2 * Math.PI * nowS * (4.6 + 0.8 * Math.sin(nowS * 0.9)));
        const vDur = gateOpenSinceRef.current >= 0 ? nowS - gateOpenSinceRef.current : 0;
        const mod = Math.min(1, Math.max(0, (vDur - 0.3) / 0.3));
        const mouthOpen = mouthGateRef.current >= 3
          ? Math.max(0, Math.min(1, (norm - 0.3) / 0.7)) * 0.55 * (1 - mod + mod * flap)
          : 0;
        sm.setMouthOpen(mouthOpen);
        // 播报中站立轻动作插播（仅 expressive 档）：随口型循环低频轮询条件
        maybeSpeechInterludeRef.current();
      }
      rafLipSyncRef.current = requestAnimationFrame(tick);
    };
    rafLipSyncRef.current = requestAnimationFrame(tick);
  }, []);

  const setState = useCallback((state: AvatarStateName) => {
    const sm = stateMachineRef.current;
    const prev = sm.getState();
    sm.setState(state);
    managerRef.current?.notifyStateChange(prev, state);
  }, []);

  // --- BVH：停动作 / 统一播放入口（AvatarApp 裁剪，去 pet 分支） ---
  const stopBvhMotion = useCallback(() => {
    motionEpochRef.current++;
    if (idleMotionStopTimerRef.current) {
      clearTimeout(idleMotionStopTimerRef.current);
      idleMotionStopTimerRef.current = null;
    }
    stateMachineRef.current.setMotionOverride(false);
    if (motionPlayingRef.current) {
      motionPlayingRef.current = false;
      managerRef.current?.stopBvhDance();
      stateMachineRef.current.cancelGesture();
    }
  }, []);

  const playMotionWithAutoStopRef = useRef<(path: string, durationMs: number, opts?: { source?: 'idle' | 'manual'; onEnded?: () => void }) => Promise<boolean>>(async () => false);
  const playMotionWithAutoStop = useCallback(async (
    path: string,
    durationMs: number,
    opts?: { source?: 'idle' | 'manual'; onEnded?: () => void }
  ): Promise<boolean> => {
    const manager = managerRef.current;
    if (!manager || !path || manager.getCurrentId() !== 'vrm') return false;
    const src = await resolveBvhSource(path);
    if (!src) return false;
    const epoch = motionEpochRef.current;
    let clipSec = 0;
    try {
      clipSec = await manager.playBvhDance(src.path, src.text);
    } catch {
      return false;
    }
    if (epoch !== motionEpochRef.current) { manager.stopBvhDance(); return false; }
    motionPlayingRef.current = true;
    stateMachineRef.current.setMotionOverride(true);
    const stopMs = durationMs > 0 ? durationMs : (clipSec > 0 ? clipSec * 1000 + 400 : 10000);
    if (idleMotionStopTimerRef.current) clearTimeout(idleMotionStopTimerRef.current);
    idleMotionStopTimerRef.current = window.setTimeout(() => {
      idleMotionStopTimerRef.current = null;
      stopBvhMotion();
      opts?.onEnded?.();
    }, stopMs);
    return true;
  }, [stopBvhMotion]);
  playMotionWithAutoStopRef.current = playMotionWithAutoStop;

  // 播报中站立轻动作插播（仅 expressive 档，与 AvatarApp 同构）：长播报（≥15s）
  // 每 ≥30s 插一段 8s 站立小动作 BVH 换姿态；与说话律动互斥（motionOverride 期间
  // 程序化手势/律动让位，口型照常走表情层）。
  const maybeSpeechInterlude = useCallback(() => {
    if (STANDING_IDLE_MOTION_IDS.length === 0) return; // 白名单空：插播下线，等动作库补齐
    if (speechGestureRef.current !== 'expressive' || !isSpeakingRef.current) return;
    if (motionPlayingRef.current || document.hidden) return;
    const now = performance.now();
    if (now - speechStartAtRef.current < 15000) return;
    if (speechInterludeAtRef.current > 0 && now - speechInterludeAtRef.current < 30000) return;
    const sm = stateMachineRef.current;
    if (sm.getSpeechPhraseCount() - speechInterludePhraseBaseRef.current < 5) return;
    const pool = bvhMotionsRef.current.filter((m) => STANDING_IDLE_MOTION_IDS.includes(m.id));
    if (pool.length === 0) return;
    const entry = pool[Math.floor(Math.random() * pool.length)];
    // 无论成败都记账：失败（文件缺失等）不重试，等下个窗口
    speechInterludeAtRef.current = now;
    speechInterludePhraseBaseRef.current = sm.getSpeechPhraseCount();
    void playMotionWithAutoStopRef.current(entry.path, 8000, { source: 'manual' });
  }, []);
  maybeSpeechInterludeRef.current = maybeSpeechInterlude;

  // --- 空闲随机动作（配置开关热生效，AvatarApp 同构） ---
  // 开=全库洗牌轮播（一轮不重复，自然时长播完，段间 3-8s）；关（默认）=静默期
  // 低频插播白名单站立轻动作（15-40s 一段自然播完，说话/交互随时打断）。白名单
  // 当前清空，此路径休眠=站立不动，待机生动性由状态机 fidget 负责。
  const scheduleIdleMotionRef = useRef<() => void>(() => {});
  const pickIdleMotion = useCallback(() => {
    const motions = bvhMotionsRef.current;
    if (motions.length === 0) return null;
    if (idleQueueRef.current.length === 0) {
      idleQueueRef.current = motions.map((m) => m.id);
      for (let i = idleQueueRef.current.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = idleQueueRef.current[i];
        idleQueueRef.current[i] = idleQueueRef.current[j];
        idleQueueRef.current[j] = tmp;
      }
    }
    const id = idleQueueRef.current.shift() ?? null;
    return id ? motions.find((m) => m.id === id) ?? null : null;
  }, []);
  const scheduleIdleMotion = useCallback(() => {
    if (idleMotionTimerRef.current) {
      clearTimeout(idleMotionTimerRef.current);
      idleMotionTimerRef.current = null;
    }
    // 关（默认）：静默期低频白名单插播（15-40s 一段自然播完）；白名单动作不在
    // 库（内置目录被删且用户目录无同名）时不再空转重排，僵立由 fidget 兜底
    if (!idleRandomBvhRef.current) {
      if (STANDING_IDLE_MOTION_IDS.length === 0) return;
      idleMotionTimerRef.current = window.setTimeout(async () => {
        idleMotionTimerRef.current = null;
        if (isSpeakingRef.current || document.hidden) { scheduleIdleMotionRef.current(); return; }
        const manager = managerRef.current;
        if (!manager || manager.getCurrentId() !== 'vrm') { scheduleIdleMotionRef.current(); return; }
        // 等待期间开关被打开：交回全库轮播节奏
        if (idleRandomBvhRef.current) { scheduleIdleMotionRef.current(); return; }
        // 有动作在播（LLM/菜单 manual，自有收场定时）：让位稍后再排
        if (motionPlayingRef.current) { scheduleIdleMotionRef.current(); return; }
        const pool = bvhMotionsRef.current.filter((m) => STANDING_IDLE_MOTION_IDS.includes(m.id));
        if (pool.length === 0) return;
        const entry = pool[Math.floor(Math.random() * pool.length)];
        const ok = await playMotionWithAutoStopRef.current(entry.path, 0, { source: 'idle', onEnded: () => scheduleIdleMotionRef.current() });
        if (!ok) scheduleIdleMotionRef.current(); // 失败（文件缺失等）按节奏重排
      }, 15000 + Math.random() * 25000);
      return;
    }
    const delay = idleMotionStartedRef.current ? 3000 + Math.random() * 5000 : 2000 + Math.random() * 3000;
    idleMotionTimerRef.current = window.setTimeout(async () => {
      idleMotionTimerRef.current = null;
      if (isSpeakingRef.current || document.hidden) { scheduleIdleMotionRef.current(); return; }
      const manager = managerRef.current;
      if (!manager || manager.getCurrentId() !== 'vrm') { scheduleIdleMotionRef.current(); return; }
      if (!idleRandomBvhRef.current) return;
      // 有动作在播（LLM/菜单 manual，自有收场定时）：让位稍后再排
      if (motionPlayingRef.current) { scheduleIdleMotionRef.current(); return; }
      const entry = pickIdleMotion();
      const ok = entry
        ? await playMotionWithAutoStopRef.current(entry.path, 0, { source: 'idle', onEnded: () => scheduleIdleMotionRef.current() })
        : false;
      if (ok) {
        idleMotionStartedRef.current = true;
      } else {
        scheduleIdleMotionRef.current();
      }
    }, delay);
  }, [pickIdleMotion]);
  scheduleIdleMotionRef.current = scheduleIdleMotion;

  const stopAudio = useCallback(() => {
    // 流式播放器打断（幂等：自然播完路径 onEnded 里也会走到这里）
    streamPlayerRef.current?.stop();
    streamPlayerRef.current = null;
    if (analyserRef.current) { analyserRef.current.disconnect(); analyserRef.current = null; }
    stopLipSync();
    stateMachineRef.current.setMouthOpen(0);
    smoothVolRef.current = 0;
    peakVolRef.current = 0;
    mouthGateRef.current = 0;
    gateOpenSinceRef.current = -1;
  }, [stopLipSync]);

  const settleSegment = useCallback(() => {
    const done = segmentDoneRef.current;
    segmentDoneRef.current = null;
    done?.();
  }, []);

  const handleStopSpeak = useCallback(() => {
    speakQueueRef.current = [];
    settleSegment();
    stopAudio();
    stopBvhMotion();
    scheduleIdleMotionRef.current();
    setState('idle');
    setSubtitle(null);
    if (hideSubtitleTimerRef.current) {
      clearTimeout(hideSubtitleTimerRef.current);
      hideSubtitleTimerRef.current = null;
    }
    stateMachineRef.current.clearActions();
    if (isSpeakingRef.current) {
      isSpeakingRef.current = false;
      notifySpeakingChanged(false);
    }
  }, [stopAudio, setState, stopBvhMotion, settleSegment]);

  // 单段播放（AvatarApp playSegment 裁剪：任务卡归属路由去掉，文本恒上字幕条）
  const playSegment = useCallback(
    async (payload: AvatarSpeakPayload) => {
      let settle!: () => void;
      const finished = new Promise<void>((resolve) => { settle = resolve; });
      segmentDoneRef.current = settle;

      stopAudio();
      stopBvhMotion();
      // Apply VRM actions (blendShapes, head, gaze, gesture) from LLM.
      if (payload.actions) {
        stateMachineRef.current.applyActions(payload.actions);
      }
      // LLM 指定的全身 BVH 动作（actions.motion）：约 12s 后自动收场，缺失时忽略
      const motionId = payload.actions ? String((payload.actions as any).motion || '') : '';
      const motionEntry = motionId && motionId !== 'none'
        ? bvhMotionsRef.current.find((m) => m.id === motionId || m.file === motionId) ?? null
        : null;
      if (motionEntry) {
        void playMotionWithAutoStopRef.current(motionEntry.path, 12000, { source: 'manual' });
      }
      setState('speaking');
      setSubtitle(payload.text);
      if (hideSubtitleTimerRef.current) {
        clearTimeout(hideSubtitleTimerRef.current);
        hideSubtitleTimerRef.current = null;
      }

      if (!isSpeakingRef.current) {
        isSpeakingRef.current = true;
        notifySpeakingChanged(true);
        // 播报会话开始：重置站立轻动作插播记账（起算 15s 门槛与短语增量）
        speechStartAtRef.current = performance.now();
        speechInterludeAtRef.current = 0;
        speechInterludePhraseBaseRef.current = stateMachineRef.current.getSpeechPhraseCount();
      }

      // 静默段（「提醒声音」关）：字幕照常显示，跳过 TTS 合成与口型
      if (payload.muted) {
        const displayMs = Math.min(8000, Math.max(2000, payload.text.length * 150));
        window.setTimeout(() => {
          if (segmentDoneRef.current !== settle) return;
          setState('idle');
          stateMachineRef.current.clearActions();
          scheduleIdleMotionRef.current();
          hideSubtitleTimerRef.current = window.setTimeout(() => {
            setSubtitle(null);
            hideSubtitleTimerRef.current = null;
          }, 2000);
          if (isSpeakingRef.current) {
            isSpeakingRef.current = false;
            notifySpeakingChanged(false);
          }
          settleSegment();
        }, displayMs);
        await finished;
        return;
      }

      try {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioContext();
        }
        const audioCtx = audioCtxRef.current;

        if (audioCtx.state === 'suspended') {
          await audioCtx.resume();
        }

        // 段落自然播完的统一收尾
        const finishPlayback = () => {
          stopAudio();
          setState('idle');
          stateMachineRef.current.clearActions();
          scheduleIdleMotionRef.current();

          hideSubtitleTimerRef.current = window.setTimeout(() => {
            setSubtitle(null);
            hideSubtitleTimerRef.current = null;
          }, 2000);

          if (payload.kind === 'close') {
            setState('happy');
            setTimeout(() => setState('idle'), 2000);
          }

          if (isSpeakingRef.current) {
            isSpeakingRef.current = false;
            notifySpeakingChanged(false);
          }
          settleSegment();
        };

        // 引擎分流合成播放：piper 离线流式（逐句边合成边播）/ 豆包在线整段
        // （主进程 HTTP 取回 wav 解码后一次性送入，口型分析器同链路）
        const pcm = playPcmChunks({
          audioCtx,
          onAnalyser: (a) => {
            analyserRef.current = a;
            startLipSync();
          },
        });
        streamPlayerRef.current = pcm;
        pcm.setOnEnded(finishPlayback);
        if (payload.ttsEngine === 'doubao') {
          // 整段无流式首句提前：等网络合成完成才起播；失败未起播立即结算收尾
          try {
            const wav = await doubaoTtsService.synthesize(payload.text, payload.voiceId, payload.speechRate);
            const decoded = await audioCtx.decodeAudioData(wav);
            pcm.push(decoded.getChannelData(0) as Float32Array<ArrayBuffer>, decoded.sampleRate);
            pcm.finish(null);
          } catch (err) {
            console.error('[Stage] doubao TTS error:', err);
            pcm.finish(null);
          }
        } else {
          // 离线 piper 合成（流式）：worker maxNumSentences:1 本就逐句合成拼接，
          // generateAsync 把同样的样本逐句提前交出（与整段同源无韵律差），
          // 首句合成完即起播不等全文
          piperTtsService.synthesizeStream(payload.text, payload.voiceId, {
            onChunk: (samples, sampleRate) => pcm.push(samples, sampleRate),
            onDone: (full) => pcm.finish(full),
            onError: () => pcm.finish(null), // 已播部分照常收尾；一块未播立即结算
          });
        }
      } catch (err) {
        console.error('[Stage] TTS playback error:', err);
        // Fallback: 按文本长度模拟播报时序（字幕照常显示收尾）；不再模拟口型
        // ——没声音就不张嘴（用户反馈：不说话嘴也动不好）
        const estimatedMs = Math.max(1500, payload.text.length * 150);
        setTimeout(() => {
          if (segmentDoneRef.current !== settle) return;
          setState('idle');
          stateMachineRef.current.clearActions();
          if (isSpeakingRef.current) {
            isSpeakingRef.current = false;
            notifySpeakingChanged(false);
          }
          settleSegment();
        }, estimatedMs);
      }
      await finished;
    },
    [setState, stopAudio, stopBvhMotion, startLipSync, settleSegment]
  );

  const drainSpeakQueue = useCallback(async () => {
    if (drainingSpeakRef.current) return;
    drainingSpeakRef.current = true;
    try {
      while (speakQueueRef.current.length > 0) {
        const payload = speakQueueRef.current.shift();
        if (payload) await playSegment(payload);
      }
    } finally {
      drainingSpeakRef.current = false;
    }
  }, [playSegment]);

  const handleSpeak = useCallback(
    (payload: AvatarSpeakPayload) => {
      speakQueueRef.current.push(payload);
      void drainSpeakQueue();
    },
    [drainSpeakQueue]
  );

  const handleSetState = useCallback(
    (payload: { state: string }) => {
      const validStates: AvatarStateName[] = ['idle', 'speaking', 'listening', 'thinking', 'confirm', 'happy'];
      if (validStates.includes(payload.state as AvatarStateName)) {
        setState(payload.state as AvatarStateName);
      }
    },
    [setState]
  );

  const handleSwitchModel = useCallback(async (payload: { modelPath: string }) => {
    // 切模型前停掉进行中的 BVH 动作，防旧模型收场定时器晚到误杀新动作
    stopBvhMotion();
    try {
      const source = await resolveVrmLoad(payload.modelPath);
      if (!source) {
        console.warn('[Stage] switchModel: model unreadable:', payload.modelPath);
        return;
      }
      await managerRef.current?.switchModel(source.modelPath, source.data);
    } catch (err) {
      console.error('[Stage] switchModel failed:', err);
    }
  }, [stopBvhMotion]);

  const handlePlayGesture = useCallback(
    (payload: { gesture: string }) => {
      const validGestures = ['wave', 'nod', 'shake', 'bow', 'twist', 'cheer', 'think', 'salute', 'stop', 'dance'];
      if (validGestures.includes(payload.gesture)) {
        stateMachineRef.current.playGesture(payload.gesture as any);
      }
    },
    []
  );

  const handlePlayBvhDance = useCallback(
    async (payload: { bvhPath: string; stopAfterMs?: number }) => {
      if (!payload.bvhPath) return;
      const ok = await playMotionWithAutoStopRef.current(payload.bvhPath, payload.stopAfterMs ?? 12000, { source: 'manual' });
      if (!ok) {
        stateMachineRef.current.playGesture('dance' as any);
      }
    },
    []
  );

  const handleConfigChanged = useCallback((payload: { idleRandomBvh?: boolean; speechGesture?: string }) => {
    idleRandomBvhRef.current = Boolean(payload?.idleRandomBvh);
    // 播报肢体动作档位热切换（off/subtle/expressive，非法值忽略）
    if (payload?.speechGesture === 'off' || payload?.speechGesture === 'subtle' || payload?.speechGesture === 'expressive') {
      speechGestureRef.current = payload.speechGesture;
      stateMachineRef.current.setSpeechGestureLevel(payload.speechGesture);
    }
  }, []);

  const handleRenderTuning = useCallback((payload: { fps: number; pixelRatio: number; antialias: boolean }) => {
    managerRef.current?.setRenderTuning({
      fps: Number(payload.fps) > 0 ? Number(payload.fps) : undefined,
      pixelRatio: Number(payload.pixelRatio) > 0 ? Number(payload.pixelRatio) : undefined,
      antialias: typeof payload.antialias === 'boolean' ? payload.antialias : undefined,
    });
  }, []);

  // BVH 注册表（主进程动态列表 IPC 拉取）：启动加载 + 目录增删热刷新
  useEffect(() => {
    let alive = true;
    const reload = () => {
      listBvhMotions().then((motions) => {
        if (!alive || !Array.isArray(motions)) return;
        bvhMotionsRef.current = motions;
        idleQueueRef.current = [];
      }).catch(() => { /* 拉取失败保持现状 */ });
    };
    reload();
    onBvhListChanged(reload);
    return () => { alive = false; };
  }, []);

  // IPC 接线 + 渲染管理器初始化 + 就绪握手
  useEffect(() => {
    initAvatarIpc();
    onSpeak(handleSpeak);
    onStopSpeak(handleStopSpeak);
    onSetState(handleSetState);
    onSwitchModel(handleSwitchModel);
    onPlayGesture(handlePlayGesture);
    // 播报中迟到的 actions 补投（chat 模式流式：reply 闭合先起播，actions 后到）：
    // 表情/手势仅播报中生效（防静默期凭空做表情）；全身动作无条件播——短回复
    // 跳舞请求 actions 晚到时语音可能已收尾，动作意图仍应执行
    onApplyActions((payload: { actions: AvatarSpeakPayload['actions'] }) => {
      if (!payload?.actions) return;
      const motionId = String((payload.actions as any).motion || '');
      const hasMotion = Boolean(motionId) && motionId !== 'none';
      if (!hasMotion && !isSpeakingRef.current) return;
      stateMachineRef.current.applyActions(payload.actions);
      const motionEntry = hasMotion
        ? bvhMotionsRef.current.find((m) => m.id === motionId || m.file === motionId) ?? null
        : null;
      if (motionEntry) {
        void playMotionWithAutoStopRef.current(motionEntry.path, 12000, { source: 'manual' });
      }
    });
    onPlayBvhDance(handlePlayBvhDance);
    onStopBvhDance(stopBvhMotion);
    // 用户开口（语音模式逐句 voiceActivity）：切倾听态 + 打断 BVH 插播（与桌宠
    // AvatarApp 同语义；舞台期该通道由 sendToAvatar 独占路由到本窗）
    onVoiceActivity(() => {
      setState('listening');
      stopBvhMotion();
    });
    onAvatarConfigChanged(handleConfigChanged);
    onRenderTuning(handleRenderTuning);
    onTheme((t) => {
      setTheme(t === 'light' ? 'light' : 'dark');
    });

    const container = containerRef.current;
    if (!container) return;

    const manager = new AvatarRendererManager(container, stateMachineRef.current);
    managerRef.current = manager;
    if (document.hidden) manager.pause();
    // 窗口最小化/切走暂停渲染，回来恢复（舞台无 avatar:show/onHide 通道）
    const onVisibility = () => {
      if (document.hidden) manager.pause();
      else manager.resume();
    };
    document.addEventListener('visibilitychange', onVisibility);

    // Lazy-register VRM factory so three.js is only loaded when needed.
    manager.setVrmRendererFactory(async () => {
      const { VRMRenderer } = await import('../avatar/renderers/VRMRenderer');
      return new VRMRenderer();
    });

    let cancelled = false;
    getAvatarConfig().then(async (config: any) => {
      if (cancelled) return;
      setLang(config?.language === 'en' ? 'en' : 'zh');
      setTheme(config?.theme === 'light' ? 'light' : 'dark');
      idleRandomBvhRef.current = Boolean(config?.idleRandomBvh);
      // 播报肢体动作档位（默认 subtle；非法值回落 subtle）
      const gestureLevel: SpeechGestureLevel =
        config?.speechGesture === 'off' || config?.speechGesture === 'expressive' ? config.speechGesture : 'subtle';
      speechGestureRef.current = gestureLevel;
      stateMachineRef.current.setSpeechGestureLevel(gestureLevel);
      const result = await manager.init('vrm');
      if (cancelled) return;
      if (!result.ok) {
        // 舞台无宠物回退：VRM 初始化失败只留背景（仍发 ready，路由与桌宠隐藏照常）
        console.error('[Stage] VRM init failed:', result.error);
      } else {
        const rt = config?.renderTuning;
        if (rt) {
          manager.setRenderTuning({
            fps: Number(rt.fps) > 0 ? Number(rt.fps) : undefined,
            pixelRatio: Number(rt.pixelRatio) > 0 ? Number(rt.pixelRatio) : undefined,
            antialias: typeof rt.antialias === 'boolean' ? rt.antialias : undefined,
          });
        }
        // 舞台恒 VRM：按配置模型加载（旧路径重匹配/缺失回退第一个可用模型）
        try {
          const models = await listVrmModels();
          const hit = matchVrmModel(models, config?.vrmModelPath) ?? models[0] ?? null;
          const modelPath = hit ? hit.staticPath : null;
          if (modelPath && modelPath !== config?.vrmModelPath) {
            try { await setVrmModel(modelPath); } catch { /* 回写失败不阻断显示 */ }
          }
          if (modelPath) {
            const source = await resolveVrmLoad(modelPath);
            if (source) await manager.switchModel(source.modelPath, source.data);
            else console.warn('[Stage] VRM model unreadable:', modelPath);
          } else {
            console.warn('[Stage] No VRM models available');
          }
        } catch (err) {
          console.error('[Stage] initial model load failed:', err);
        }
      }
      if (!cancelled) {
        // 就绪握手：主进程收到后才隐藏桌宠并把播报路由切到舞台
        stageBridge()?.ready?.();
        scheduleIdleMotionRef.current();
      }
    });

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisibility);
      manager.dispose();
      managerRef.current = null;
    };
  }, [handleSpeak, handleStopSpeak, handleSetState, handleSwitchModel, handlePlayGesture, handlePlayBvhDance, stopBvhMotion, handleConfigChanged, handleRenderTuning]);

  // --- 模型布局：状态+ref 同步写（拖拽/滚轮实时跟手，松手/停轮再持久化） ---
  const applyLayout = useCallback((next: StageLayout) => {
    layoutRef.current = next;
    setLayout(next);
  }, []);

  const persistLayout = useCallback((next: StageLayout) => {
    stageBridge()?.setLayout?.(next);
  }, []);

  // 滚轮缩放去抖持久化（滚轮连发，只在停轮 400ms 后落库一次）
  const persistLayoutDebounced = useCallback((next: StageLayout) => {
    if (layoutPersistTimerRef.current) clearTimeout(layoutPersistTimerRef.current);
    layoutPersistTimerRef.current = window.setTimeout(() => {
      layoutPersistTimerRef.current = null;
      persistLayout(next);
    }, 400);
  }, [persistLayout]);

  // 拖拽改位置：按下记起点，移动按窗口宽高比例换算跟手，松手持久化
  const handleLayoutPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    layoutDragRef.current = { px: e.clientX, py: e.clientY, layout: layoutRef.current };
    setDragging(true);
  }, []);

  const handleLayoutPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const st = layoutDragRef.current;
    if (!st) return;
    const dx = (e.clientX - st.px) / Math.max(1, window.innerWidth);
    const dy = (e.clientY - st.py) / Math.max(1, window.innerHeight);
    applyLayout({
      x: Math.min(1, Math.max(0, st.layout.x + dx)),
      y: Math.min(1, Math.max(0, st.layout.y + dy)),
      h: st.layout.h,
    });
  }, [applyLayout]);

  const handleLayoutPointerUp = useCallback(() => {
    if (!layoutDragRef.current) return;
    layoutDragRef.current = null;
    setDragging(false);
    persistLayout(layoutRef.current);
  }, [persistLayout]);

  // 滚轮缩放（React onWheel 走 passive 根监听无法 preventDefault，原生非 passive 挂载）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.05 : 1 / 1.05;
      const cur = layoutRef.current;
      const next: StageLayout = {
        ...cur,
        h: Math.min(1, Math.max(0.1, cur.h * factor)),
      };
      applyLayout(next);
      persistLayoutDebounced(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyLayout, persistLayoutDebounced]);

  useEffect(() => () => {
    if (layoutPersistTimerRef.current) clearTimeout(layoutPersistTimerRef.current);
  }, []);

  // 背景配置：启动拉取 + 热切换监听（切换连同该背景记忆的布局一并下发）
  useEffect(() => {
    const bridge = stageBridge();
    bridge?.getConfig?.()?.then((cfg: { background?: StageBackgroundConfig; layout?: StageLayout; conversationPanel?: boolean } | undefined) => {
      if (cfg?.background) setBackground(cfg.background);
      if (cfg?.layout) applyLayout(cfg.layout);
      setConversationPanel(cfg?.conversationPanel !== false);
    })?.catch(() => { /* 拉取失败保持默认 */ });
    const dispose = bridge?.onBackgroundChanged?.((cfg: { background: StageBackgroundConfig; layout?: StageLayout }) => {
      setBackground(cfg?.background);
      if (cfg?.layout) applyLayout(cfg.layout);
    });
    const disposeLayout = bridge?.onLayoutChanged?.((layout: StageLayout) => {
      applyLayout(layout);
    });
    // 通话记录整表替换（主进程保证全量，渲染层无合并逻辑）+ 面板开关热切换
    const disposeConversation = bridge?.onConversation?.((entries: unknown) => {
      setConversation(Array.isArray(entries) ? entries as StageConversationEntry[] : []);
    });
    const disposeConversationPanel = bridge?.onConversationPanelChanged?.((payload: { enabled?: boolean }) => {
      setConversationPanel(Boolean(payload?.enabled));
    });
    return () => { dispose?.(); disposeLayout?.(); disposeConversation?.(); disposeConversationPanel?.(); };
  }, [applyLayout]);

  // 通话面板新内容/流式更新自动滚底（仅贴底时跟随，上翻回看不打扰）
  const handleConvScroll = useCallback(() => {
    const el = convListRef.current;
    if (el) convStickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  }, []);
  useEffect(() => {
    if (!convStickBottomRef.current) return;
    const el = convListRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [conversation]);

  // 自选背景：本地图片经 IPC 取 dataURL（CSP 禁 file:// 直载；≤20MB 现有上限）
  useEffect(() => {
    const path = background?.type === 'custom' ? background.customPath : null;
    if (!path) {
      setCustomBgUrl(null);
      return;
    }
    let alive = true;
    (window as any).electron?.dialog?.readFileAsDataUrl?.(path).then((res: { success: boolean; dataUrl?: string; error?: string }) => {
      if (!alive) return;
      if (res?.success && res.dataUrl) setCustomBgUrl(res.dataUrl);
      else {
        console.warn('[Stage] custom background unreadable:', res?.error);
        setCustomBgUrl(null);
      }
    }).catch(() => { /* 读取失败回落纯色 */ });
    return () => { alive = false; };
  }, [background?.type, background?.customPath]);

  // Esc 退出全屏舞台（Electron 全屏不自动退，显式接管行为确定）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        stageBridge()?.requestClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 右上角控件：3s 无鼠标活动自动隐藏，动一下即现
  useEffect(() => {
    const bump = () => {
      setControlsVisible(true);
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
      controlsTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
        controlsTimerRef.current = null;
      }, 3000);
    };
    bump();
    window.addEventListener('mousemove', bump);
    return () => {
      window.removeEventListener('mousemove', bump);
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    };
  }, []);

  const preset = background?.type === 'preset'
    ? STAGE_BG_PRESETS.find((p) => p.id === background.presetId) ?? null
    : null;
  const bgImage = preset
    ? presetBgUrl(preset.file)
    : background?.type === 'custom' && customBgUrl
      ? customBgUrl
      : null;

  const dark = theme === 'dark';
  const exitLabel = lang === 'en' ? 'Exit Stage' : '退出舞台';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        overflow: 'hidden',
        background: '#101014',
        cursor: 'default',
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        stageBridge()?.requestContextMenu?.();
      }}
    >
      {/* 背景层：预设 SVG / 自选图片 / 纯色兜底 */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundColor: '#101014',
          backgroundImage: bgImage ? `url("${bgImage}")` : undefined,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
        }}
      />
      {/* 画布容器：3/4 竖构图（相机按 150×200 调校），位置/大小由布局驱动
          （x=中心X / 脚底锚定 y / 高 h），拖拽移动、滚轮缩放，随背景各自记忆 */}
      <div
        ref={containerRef}
        onPointerDown={handleLayoutPointerDown}
        onPointerMove={handleLayoutPointerMove}
        onPointerUp={handleLayoutPointerUp}
        onPointerCancel={handleLayoutPointerUp}
        style={{
          position: 'absolute',
          left: `${layout.x * 100}%`,
          transform: 'translateX(-50%)',
          bottom: `${(1 - layout.y) * 100}%`,
          height: `${layout.h * 100}%`,
          aspectRatio: '3 / 4',
          touchAction: 'none',
          cursor: dragging ? 'grabbing' : 'grab',
        }}
      />
      {/* 字幕条：底部半透明胶囊大字，播报显示、播完 2s 清（面板开启时铺满
          剩余宽度：左起面板右缘+24px、右留 24px，不再悬浮居中） */}
      {subtitle && (
        <div
          style={{
            position: 'absolute',
            left: conversationPanel ? 'calc(min(400px, 34vw) + 24px)' : '50%',
            right: conversationPanel ? '24px' : undefined,
            bottom: '7%',
            transform: conversationPanel ? 'none' : 'translateX(-50%)',
            maxWidth: conversationPanel ? 'none' : '72%',
            boxSizing: 'border-box',
            padding: '18px 36px',
            borderRadius: '22px',
            background: dark ? 'rgba(16, 16, 20, 0.72)' : 'rgba(255, 255, 255, 0.82)',
            color: dark ? '#F5F5FA' : '#23252C',
            fontSize: '26px',
            lineHeight: '38px',
            fontWeight: 500,
            textAlign: 'center',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            boxShadow: '0 6px 28px rgba(0, 0, 0, 0.35)',
            pointerEvents: 'none',
          }}
        >
          {subtitle}
        </div>
      )}
      {/* 通话内容面板（右键菜单可开关）：语音模式从开启到当前的对话流水——
          用户右侧绿泡流式更新（未落定带 … 且半透明）、小赖左侧浅泡；
          左缘整高贴合背景（无圆角/高透明/毛玻璃，与背景一体），
          避开右上退出按钮；主进程整表推送，通话中途才开舞台也能拉到全程 */}
      {conversationPanel && (
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            bottom: 0,
            width: 'min(400px, 34vw)',
            display: 'flex',
            flexDirection: 'column',
            background: dark ? 'rgba(16, 16, 20, 0.35)' : 'rgba(255, 255, 255, 0.42)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
            borderRight: `1px solid ${dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)'}`,
          }}
        >
          <div
            style={{
              padding: '14px 18px 10px',
              fontSize: 15,
              fontWeight: 600,
              color: dark ? '#F5F5FA' : '#23252C',
              borderBottom: `1px solid ${dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.08)'}`,
            }}
          >
            {lang === 'en' ? 'Conversation' : '通话内容'}
          </div>
          <div
            ref={convListRef}
            className="stage-conv-list"
            onScroll={handleConvScroll}
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            {conversation.length === 0 ? (
              <div
                style={{
                  margin: 'auto',
                  fontSize: 13,
                  lineHeight: '20px',
                  textAlign: 'center',
                  color: dark ? '#9CA0AC' : '#8A8FA0',
                }}
              >
                {lang === 'en' ? 'Start voice mode — the call transcript will appear here' : '开启语音模式后，通话内容将显示在这里'}
              </div>
            ) : conversation.map((entry, idx) => (
              <div
                key={idx}
                style={{ display: 'flex', justifyContent: entry.role === 'user' ? 'flex-end' : 'flex-start' }}
              >
                <div
                  style={{
                    maxWidth: '84%',
                    padding: '8px 12px',
                    borderRadius: 12,
                    borderTopRightRadius: entry.role === 'user' ? 4 : 12,
                    borderTopLeftRadius: entry.role === 'ai' ? 4 : 12,
                    fontSize: 14,
                    lineHeight: '21px',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    background: entry.role === 'user'
                      ? 'rgba(42, 171, 71, 0.88)'
                      : dark ? 'rgba(45, 45, 55, 0.9)' : 'rgba(240, 241, 244, 0.95)',
                    color: entry.role === 'user' ? '#FFFFFF' : dark ? '#E8E8F0' : '#2A2C33',
                    opacity: !entry.final ? 0.78 : 1,
                  }}
                >
                  {entry.text}
                  {!entry.final && (
                    <span style={{ opacity: 0.7 }}>…</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {/* 右上角退出按钮（3s 无操作隐藏；Esc/右键菜单同效） */}
      <button
        type="button"
        onClick={() => stageBridge()?.requestClose?.()}
        style={{
          position: 'absolute',
          top: 20,
          right: 24,
          padding: '8px 20px',
          borderRadius: '10px',
          border: 'none',
          background: dark ? 'rgba(30, 30, 38, 0.78)' : 'rgba(255, 255, 255, 0.86)',
          color: dark ? '#E8E8F0' : '#2A2C33',
          fontSize: '14px',
          cursor: 'pointer',
          opacity: controlsVisible ? 1 : 0,
          transition: 'opacity 0.3s ease',
          pointerEvents: controlsVisible ? 'auto' : 'none',
        }}
      >
        {exitLabel}
      </button>
    </div>
  );
}
