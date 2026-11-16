// Avatar state machine.
// Produces unified AvatarStateSnapshot for renderers.
// Expression driven by VRM actions (blendShapes) from LLM <actions> tag.
//
// Posture system: each state defines target values for head (tilt/yaw/pitch),
// body (bob/roll/yaw/pitch), and arms (swing/raise/wave). A one-shot gesture
// system can temporarily override these for animations like waving, nodding, etc.

import type { AvatarStateName, AvatarStateSnapshot, GestureName, SpeechGestureLevel, VrmActions } from './types';

// Full posture targets per state. All angles in radians.
interface PostureTarget {
  headTilt: number;
  headYaw: number;
  headPitch: number;
  bodyRoll: number;
  bodyYaw: number;
  bodyPitch: number;
  armSwing: number;
  leftArmRaise: number;
  rightArmRaise: number;
}

const STATE_TARGETS: Record<AvatarStateName, PostureTarget> = {
  idle: {
    headTilt: 0, headYaw: 0, headPitch: 0,
    bodyRoll: 0, bodyYaw: 0, bodyPitch: 0,
    armSwing: 0, leftArmRaise: 0, rightArmRaise: 0,
  },
  speaking: {
    headTilt: 0.02, headYaw: 0, headPitch: 0,
    bodyRoll: 0, bodyYaw: 0, bodyPitch: 0,
    armSwing: 0.08, leftArmRaise: 0.15, rightArmRaise: 0.15,
  },
  listening: {
    headTilt: 0.12, headYaw: 0.05, headPitch: 0.03,
    bodyRoll: 0.02, bodyYaw: 0.03, bodyPitch: 0,
    armSwing: 0, leftArmRaise: 0, rightArmRaise: 0,
  },
  thinking: {
    headTilt: -0.08, headYaw: -0.1, headPitch: 0.1,
    bodyRoll: -0.03, bodyYaw: -0.05, bodyPitch: 0,
    armSwing: 0, leftArmRaise: 0.3, rightArmRaise: 0,
  },
  confirm: {
    headTilt: 0.15, headYaw: 0, headPitch: -0.05,
    bodyRoll: 0, bodyYaw: 0, bodyPitch: 0,
    armSwing: 0, leftArmRaise: 0.1, rightArmRaise: 0.1,
  },
  happy: {
    headTilt: 0, headYaw: 0, headPitch: -0.03,
    bodyRoll: 0, bodyYaw: 0, bodyPitch: 0,
    armSwing: 0.15, leftArmRaise: 0.4, rightArmRaise: 0.4,
  },
};

// One-shot gesture definitions. Each gesture runs for `duration` ms and produces
// override values computed by its `eval` function (0..1 progress -> override or null).
interface GestureDef {
  duration: number;
  eval: (p: number, timeMs: number) => Partial<AvatarStateSnapshot> | null;
}

const GESTURES: Record<GestureName, GestureDef> = {
  wave: {
    duration: 2800,
    eval: (p, timeMs) => {
      // 抬臂入场(0.2) → 持续挥手(0.6) → 放下(0.2)，包络避免起止瞬间的生硬弹跳
      const env = p < 0.2 ? p / 0.2 : p > 0.8 ? (1 - p) / 0.2 : 1;
      // 以 0 为中心的左右摆动（-1..1），肘部上弯由 renderer 按 raise 自动叠加
      const osc = Math.sin(timeMs * 0.014);
      return {
        rightArmRaise: 0.85 * env,
        rightArmWave: osc * env,
        leftArmRaise: 0,
      };
    },
  },
  nod: {
    duration: 1500,
    eval: (p) => {
      // Two nods: down-up-down-up
      const cycle = p * 4; // 0..4
      const nodPhase = Math.sin(cycle * Math.PI);
      return { headPitch: nodPhase * 0.25 };
    },
  },
  shake: {
    duration: 1500,
    eval: (p) => {
      // Three shakes: left-right-left-right-left
      const cycle = p * 6;
      const shakePhase = Math.sin(cycle * Math.PI);
      return { headYaw: shakePhase * 0.3 };
    },
  },
  bow: {
    duration: 2000,
    eval: (p) => {
      // Bow down then back up: ease in-out
      if (p < 0.4) {
        const t = p / 0.4;
        return { bodyPitch: -(t * 0.4), headPitch: -(t * 0.2) };
      } else if (p < 0.6) {
        return { bodyPitch: -0.4, headPitch: -0.2 };
      } else {
        const t = (p - 0.6) / 0.4;
        return { bodyPitch: -((1 - t) * 0.4), headPitch: -((1 - t) * 0.2) };
      }
    },
  },
  twist: {
    duration: 2000,
    eval: (p) => {
      // Twist torso left then right, showing 3D depth
      const twist = Math.sin(p * Math.PI * 2) * 0.35;
      return { bodyYaw: twist, headYaw: twist * 0.5 };
    },
  },
cheer: {
    duration: 2600,
    eval: (p, timeMs) => {
      // 双臂高举过头成 V 形（raise>1 = 举过肩），随节奏上举，身体弹跳，头微仰
      const env = p < 0.2 ? p / 0.2 : p > 0.8 ? (1 - p) / 0.2 : 1;
      const pump = 0.5 + 0.5 * Math.sin(timeMs * 0.012); // 0..1 欢呼节奏
      const raise = (1.3 + pump * 0.25) * env;
      return {
        leftArmRaise: raise,
        rightArmRaise: raise,
        headPitch: -0.12 * env,
        bodyYaw: Math.sin(timeMs * 0.006) * 0.06,
      };
    },
  },

  salute: {
    duration: 2000,
    eval: (p) => {
      // Right arm raised to forehead, forearm bent inward.
      if (p < 0.3) {
        const t = p / 0.3;
        return { rightArmRaise: t, rightArmWave: t * 0.3 };
      } else if (p < 0.7) {
        return { rightArmRaise: 1, rightArmWave: 0.3 };
      } else {
        const t = (p - 0.7) / 0.3;
        return { rightArmRaise: 1 - t, rightArmWave: (1 - t) * 0.3 };
      }
    },
  },
  stop: {
    duration: 1500,
    eval: (p) => {
      // Both arms forward push, palms out.
      if (p < 0.3) {
        const t = p / 0.3;
        return { leftArmRaise: t * 0.5, rightArmRaise: t * 0.5, bodyPitch: t * 0.1 };
      } else if (p < 0.7) {
        return { leftArmRaise: 0.5, rightArmRaise: 0.5, bodyPitch: 0.1 };
      } else {
        const t = (p - 0.7) / 0.3;
        return { leftArmRaise: (1 - t) * 0.5, rightArmRaise: (1 - t) * 0.5, bodyPitch: (1 - t) * 0.1 };
      }
    },
  },

  think: {
    duration: 3000,
    eval: (p) => {
      // Hand to chin (left arm raised), head tilted.
      // 带 20% 收尾释放：结束时 leftArmRaise 已归零，避免手势结束后
      // raise=0.7 残留被通用分支接管，造成手臂向侧平举跳变。
      const raise = p < 0.25 ? p / 0.25 : p > 0.8 ? (1 - p) / 0.2 : 1;
      return {
        leftArmRaise: 0.7 * raise,
        headTilt: -0.12 * raise,
        headYaw: -0.08 * raise,
        headPitch: 0.08 * raise,
      };
    },
  },

  dance: {
    duration: 16000,
    eval: (p, timeMs) => {
      // 内置程序化舞蹈（节拍驱动，左右交替律动）：作为 BVH 舞蹈文件的回退
      const beat = timeMs * 0.006; // ~1 拍/秒
      const phase = Math.sin(beat);
      const b2 = Math.sin(beat * 2);
      const env = p < 0.05 ? p / 0.05 : p > 0.95 ? (1 - p) / 0.05 : 1;
      return {
        leftArmRaise: (0.9 + 0.35 * phase) * env,
        rightArmRaise: (0.9 - 0.35 * phase) * env,
        rightArmWave: b2 * 0.6 * env,
        armSwing: b2 * 0.18 * env,
        bodyYaw: phase * 0.22 * env,
        bodyRoll: Math.sin(beat + 1) * 0.1 * env,
        bodyPitch: Math.sin(beat + 2) * 0.06 * env,
        bodyBob: b2 * 2.5 * env,
        headYaw: phase * 0.14 * env,
        headPitch: Math.sin(beat * 2 + 0.5) * 0.07 * env,
      };
    },
  },

  // --- 会话手势（说话期自动 / LLM 语义触发）---
  // 精确手臂姿势由渲染层 pose 手势分支逐关节驱动（同 wave/salute 机制）；
  // 此处 eval 只给头/躯干小点缀，避免通用 raise 通道把双臂对称张开
  // （历史反馈：交互中双臂张开不自然，宁可短时单侧/收拢姿势）。
  palmOpen: {
    duration: 2200,
    eval: (p) => {
      // 双手摊开（掌心向上示意）：伴随轻微歪头
      const env = p < 0.2 ? p / 0.2 : p > 0.8 ? (1 - p) / 0.2 : 1;
      return { headTilt: 0.06 * env, headPitch: -0.03 * env };
    },
  },
  emphasize: {
    duration: 1800,
    eval: (p) => {
      // 右掌向前推压强调：头微仰 + 上身前倾一点点
      const env = p < 0.2 ? p / 0.2 : p > 0.8 ? (1 - p) / 0.2 : 1;
      return { headPitch: -0.05 * env, bodyPitch: 0.04 * env };
    },
  },
  countOff: {
    duration: 2400,
    eval: (p) => {
      // 列举比划（手在胸前横向点数）：头随节拍轻摆
      const env = p < 0.15 ? p / 0.15 : p > 0.85 ? (1 - p) / 0.15 : 1;
      return { headYaw: Math.sin(p * Math.PI * 3) * 0.05 * env };
    },
  },
  clasp: {
    duration: 2600,
    eval: (p) => {
      // 双手交叠腹前（陈述/倾听姿态）：静态保持，轻微颔首
      const env = p < 0.25 ? p / 0.25 : p > 0.8 ? (1 - p) / 0.2 : 1;
      return { headPitch: 0.05 * env, bodyPitch: 0.03 * env };
    },
  },
  shrug: {
    duration: 1600,
    eval: (p) => {
      // 耸肩（无奈/不确定）：歪头 + 肩部上提（肩骨骼在渲染层驱动）
      const env = p < 0.25 ? p / 0.25 : p > 0.7 ? (1 - p) / 0.3 : 1;
      return { headTilt: 0.12 * env };
    },
  },
  pressDown: {
    duration: 1800,
    eval: (p) => {
      // 双手手心下压（"就是这样/稍安勿躁"）：随下压轻颔首两次
      const env = p < 0.2 ? p / 0.2 : p > 0.8 ? (1 - p) / 0.2 : 1;
      return { headPitch: Math.sin(p * Math.PI * 2) * 0.06 * env };
    },
  },
  welcome: {
    duration: 2000,
    eval: (p, timeMs) => {
      // 小幅欢迎摆手（胸前高度，比 wave 短小）：头随摆动轻晃
      const env = p < 0.2 ? p / 0.2 : p > 0.8 ? (1 - p) / 0.2 : 1;
      return { headYaw: Math.sin(timeMs * 0.011) * 0.05 * env };
    },
  },
};

// 会话手势自动触发的候选池：subtle 只上小幅/收拢类（含点头、托腮），
// expressive 加手臂比划类；off 不进自动触发（LLM 语义手势不受限）
const SPEECH_GESTURES_SUBTLE: GestureName[] = ['nod', 'think', 'clasp', 'pressDown', 'palmOpen'];
const SPEECH_GESTURES_EXPRESSIVE: GestureName[] = [...SPEECH_GESTURES_SUBTLE, 'emphasize', 'countOff', 'shrug', 'welcome'];

export class AvatarStateMachine {
  private state: AvatarStateName = 'idle';
  private headYawOverride = 0;  // gaze-driven head yaw override
  private headPitchOverride = 0;  // gaze-driven head pitch override
  private headTiltOverride = 0;  // actions head tilt override

  private params: AvatarStateSnapshot = {
    state: 'idle',
    mouthOpen: 0,
    blinkProgress: 0,
    bodyBob: 0,
    breath: 0,
    headTilt: 0,
    armSwing: 0,
    headYaw: 0,
    headPitch: 0,
    bodyRoll: 0,
    bodyYaw: 0,
    bodyPitch: 0,
    leftArmRaise: 0,
    rightArmRaise: 0,
    rightArmWave: 0,
    legSwingL: 0,
    legSwingR: 0,
    kneeBendL: 0,
    kneeBendR: 0,
    hipShift: 0,
    gesture: null,
    blendShapes: null,
  };

  // --- 说话身体律动（仅程序化微动作，不叠加 BVH） ---
  // 语音能量包络：快攻（直取 mouthOpen）慢放（每帧 ×0.92），驱动律动幅度
  private speechEnergy = 0;
  // BVH 播放期间置 true：律动与随机会话手势全部让位（mixer 驱动 raw 骨骼）
  private motionOverride = false;
  // 会话手势下次可触发时间
  private nextAutoGestureAt = 0;
  // 播报肢体动作档位（avatar_config.speechGesture 热下发）：off 不自动触发
  private speechGestureLevel: SpeechGestureLevel = 'subtle';
  // 短语边界检测：能量低谷挂起 armed，回升越阈 = 一句话开头（计一次 phrase）
  private phraseArmed = false;
  private phraseCount = 0;
  // 上一次自动手势与它所在的 phrase 序号：手势只在 phrase 开头触发 + 尽量不连播
  private lastAutoGesture: GestureName | null = null;
  private lastGesturePhrase = -1;

  // Blink bookkeeping
  private nextBlinkAt = 2000;
  // 呼吸包络（0..1，说话期→1）：驱动 breath 通道（渲染层 chest 起伏），lerp 平滑启停
  private breathEnv = 0;
  // --- 空闲随机微动作（fidget）：非说话期低频随机动作，待机不再只会眨眼。
  // 轻动作（看一眼/歪头/轻颔首/换重心）走 override 通道；大动作（扭腰/托腮思考）
  // 直接触发一次性手势（形象展示同款姿势，渲染层精确驱动）。与手势/BVH 互斥
  //（playGesture 清 fidget，motionOverride 期间不触发）。 ---
  private activeFidget: { kind: 'glance' | 'tilt' | 'nod' | 'shift'; start: number; dur: number; sign: number } | null = null;
  private nextFidgetAt = 7000;
  private blinking = false;
  private blinkStart = 0;

  // Active gesture state
  private activeGesture: GestureName | null = null;
  private gestureStart = 0;
  private gestureDuration = 0;

  // External lip-sync input (set each frame from audio analyser).
  setMouthOpen(value: number): void {
    this.params.mouthOpen = Math.max(0, Math.min(1, value));
  }

  getMouthOpen(): number {
    return this.params.mouthOpen;
  }

  setState(newState: AvatarStateName): void {
    if (this.state === newState) return;
    this.state = newState;
  }

  // BVH 播放互斥开关：true 时说话律动与随机会话手势全部归零/不触发（AvatarApp 在
  // BVH 起/停时切换）。归零通道 lerp 回落，避免恢复时跳变。
  setMotionOverride(v: boolean): void {
    this.motionOverride = v;
  }

  // 播报肢体动作档位（avatar_config.speechGesture，configChanged 热下发）
  setSpeechGestureLevel(level: SpeechGestureLevel): void {
    this.speechGestureLevel = level;
  }

  // 语音短语计数（App 层轮询：expressive 档长播报时偶尔插播站立轻动作 BVH）
  getSpeechPhraseCount(): number {
    return this.phraseCount;
  }

  getState(): AvatarStateName {
    return this.state;
  }

  // Apply VRM actions (from LLM actions tag). Drives blendShapes, head, gaze, gesture.
  applyActions(actions: VrmActions): void {
    // Apply blendShapes to snapshot for VRM renderer.
    this.params.blendShapes = { ...actions.blendShapes };

    // head.nod / head.shake trigger one-shot gestures.
    if (actions.head?.nod && !this.activeGesture) {
      this.playGesture('nod');
    } else if (actions.head?.shake && !this.activeGesture) {
      this.playGesture('shake');
    }

    // gesture maps to one-shot gesture system.
    // 会话类词表（palm_open 等）按语义主动配手势；渲染层另有语音节奏自动触发，
    // 模型不必每句都配（提示词已注明 80% 场景 gesture=none）。
    const gestureMap: Record<string, GestureName> = {
      nod_head: 'nod', wave: 'wave', salute: 'salute', think: 'think', stop: 'stop',
      cheer: 'cheer', bow: 'bow', twist: 'twist',
      palm_open: 'palmOpen', emphasize: 'emphasize', count_off: 'countOff',
      clasp: 'clasp', shrug: 'shrug', press_down: 'pressDown', welcome: 'welcome',
    };
    const gname = actions.gesture ? gestureMap[actions.gesture] : undefined;
    if (gname && !this.activeGesture) {
      this.playGesture(gname);
    }

    // gaze target maps to head yaw/pitch override.
    const gazeMap: Record<string, [number, number]> = {
      user: [0, 0], up: [0, -0.15], down: [0, 0.15], left: [0.2, 0], right: [-0.2, 0],
    };
    const gp = actions.gaze ? gazeMap[actions.gaze.target] || [0, 0] : [0, 0];
    const gi = actions.gaze?.intensity ?? 0.8;
    this.headYawOverride = gp[0] * gi;
    this.headPitchOverride = gp[1] * gi;

    // head.tilt override.
    if (actions.head?.tilt !== undefined) {
      this.headTiltOverride = actions.head.tilt * 0.3;
    }
  }

  clearActions(): void {
    this.params.blendShapes = null;
    this.headYawOverride = 0;
    this.headPitchOverride = 0;
    this.headTiltOverride = 0;
  }

  // Trigger a one-shot gesture. Returns false if a gesture is already active.
  playGesture(name: GestureName): boolean {
    if (this.activeGesture) return false;
    const def = GESTURES[name];
    if (!def) return false;
    this.activeFidget = null; // 手势优先：打断进行中的空闲微动作
    this.activeGesture = name;
    this.gestureStart = performance.now();
    this.gestureDuration = def.duration;
    return true;
  }

  // Cancel the active gesture (e.g. stop dance); channels lerp back to state targets.
  cancelGesture(): void {
    this.activeGesture = null;
  }
  // Advance animation by deltaMs; returns a snapshot for rendering.
  tick(deltaMs: number, timeMs: number): AvatarStateSnapshot {
    const dt = Math.min(deltaMs, 50); // clamp to avoid jumps
    const target = STATE_TARGETS[this.state];

    const lerpSpeed = 0.006 * dt;
    const lerp = (cur: number, tgt: number) => cur + (tgt - cur) * Math.min(1, lerpSpeed);

    // 语音能量包络（快攻慢放）：直取 mouthOpen、每帧 ×0.92 衰减，
    // 非说话/BVH 互斥期加速归零，驱动说话身体律动幅度
    this.speechEnergy = Math.max(this.params.mouthOpen, this.speechEnergy * 0.92);
    if (this.state !== 'speaking' || this.motionOverride) {
      this.speechEnergy *= 0.8;
    }

    // --- Gesture overrides (computed first, may replace target values) ---
    let gestureOverrides: Partial<AvatarStateSnapshot> | null = null;
    if (this.activeGesture) {
      const elapsed = timeMs - this.gestureStart;
      if (elapsed >= this.gestureDuration) {
        this.activeGesture = null;
      } else {
        const progress = elapsed / this.gestureDuration;
        const def = GESTURES[this.activeGesture];
        gestureOverrides = def.eval(progress, timeMs);
      }
    }

    // --- 空闲随机微动作（fidget）：非说话期每 5~13s 随机来一个动作 ---
    // 适用状态：idle / listening（倾听用户）/ thinking / confirm；说话与欢呼期、
    // 手势进行中、BVH 播放（motionOverride）不触发。轻动作走 override 通道
    //（包络与手势同款 smoothstep 0.25 入 0.75 出，sign 随机方向）；扭腰/托腮直接
    // playGesture（复用形象展示同款手势，渲染层精确姿势驱动）。覆盖头/腰/手/腿。
    // 初版 arm 微抬走 raise 通道实测不可见已弃用：渲染层把低抬幅（≤0.4）刻意映射
    // 为垂放（修「说话双臂张开」的历史改动），raise 0.16 落在该区被完全吃掉
    //（用户实测空闲只有头部动作可见）——手部动作改由托腮手势承担。
    let fidgetOverrides: Partial<AvatarStateSnapshot> | null = null;
    if (this.activeFidget) {
      const f = this.activeFidget;
      const p = (timeMs - f.start) / f.dur;
      if (p >= 1) {
        this.activeFidget = null;
      } else if (!this.motionOverride) {
        const env = p < 0.25 ? p / 0.25 : p > 0.75 ? (1 - p) / 0.25 : 1;
        const s = env * env * (3 - 2 * env);
        const g = f.sign * s;
        switch (f.kind) {
          case 'glance': // 随机方向看一眼（头转 + 轻微歪头）
            fidgetOverrides = { headYaw: g * 0.24, headTilt: g * 0.04 };
            break;
          case 'tilt':   // 歪头
            fidgetOverrides = { headTilt: g * 0.13 };
            break;
          case 'nod':    // 轻颔首一下（正弦自带起止归零）
            fidgetOverrides = { headPitch: Math.sin(p * Math.PI) * 0.09 };
            break;
          case 'shift':  // 换重心：腰转 + 侧倾 + 头微歪 + 双膝不对称屈（初版 ±0.06/0.05
            // 实测不可见已加大——hips 不横移，靠躯干侧倾+膝差呈现重心变化）
            fidgetOverrides = f.sign > 0
              ? { bodyYaw: g * 0.15, bodyRoll: g * 0.06, headTilt: g * 0.06, kneeBendL: s * 0.12, kneeBendR: s * 0.04 }
              : { bodyYaw: g * 0.15, bodyRoll: g * 0.06, headTilt: g * 0.06, kneeBendL: s * 0.04, kneeBendR: s * 0.12 };
            break;
        }
      }
    } else if (!this.activeGesture && !this.motionOverride
      && (this.state === 'idle' || this.state === 'listening' || this.state === 'thinking' || this.state === 'confirm')
      && timeMs >= this.nextFidgetAt) {
      const r = Math.random();
      // 倾听态（用户说话中）动作池换"专注"味：颔首/看向用户为主，不放托腮/扭腰
      //（低头托腮、大幅扭腰都是"没在听"的观感）
      const listening = this.state === 'listening';
      if (!listening && r < 0.15) {
        this.playGesture('think'); // 托腮思考：手部动作主力（渲染层精确姿势）
      } else if (!listening && r < 0.30) {
        this.playGesture('twist'); // 扭腰：腰部动作主力（形象展示同款大幅扭转）
      } else {
        const kind: 'glance' | 'tilt' | 'nod' | 'shift' = listening
          ? (r < 0.35 ? 'nod' : r < 0.65 ? 'glance' : r < 0.85 ? 'tilt' : 'shift')
          : (r < 0.55 ? 'glance' : r < 0.72 ? 'tilt' : r < 0.86 ? 'shift' : 'nod');
        const baseDur: Record<string, number> = { glance: 1600, tilt: 2200, nod: 1100, shift: 2600 };
        this.activeFidget = {
          kind,
          start: timeMs,
          dur: baseDur[kind] * (0.85 + Math.random() * 0.3),
          sign: Math.random() < 0.5 ? -1 : 1,
        };
      }
      this.nextFidgetAt = timeMs + 5000 + Math.random() * 8000;
    }

    // --- Head ---
    const headTiltTarget = this.headTiltOverride || target.headTilt;
    let headYawTarget = this.headYawOverride || target.headYaw;
    let headPitchTarget = this.headPitchOverride || target.headPitch;
    if (this.state === 'speaking' || this.state === 'happy') {
      // Subtle head sway for liveliness
      headYawTarget += Math.sin(timeMs * 0.002) * 0.06;
      headPitchTarget += Math.sin(timeMs * 0.003) * 0.03;
    }
    if (this.state === 'listening') {
      headYawTarget += Math.sin(timeMs * 0.0015) * 0.04;
      // 微微低头关注（倾听的头姿：略向下看用户，正弦缓慢起伏避免僵直）
      headPitchTarget += 0.03 + Math.sin(timeMs * 0.0011) * 0.02;
    }

    this.params.headTilt = lerp(this.params.headTilt, headTiltTarget);
    this.params.headYaw = lerp(this.params.headYaw, headYawTarget);
    this.params.headPitch = lerp(this.params.headPitch, headPitchTarget);

    // --- Body ---
    let bodyRollTarget = target.bodyRoll;
    let bodyYawTarget = target.bodyYaw;
    let bodyPitchTarget = target.bodyPitch;
    if (this.state === 'listening') {
      // 倾听微前倾（bow 的 bodyPitch 为负=前倾，取其 6% 量级的关注感前倾）
      bodyPitchTarget -= 0.025;
    }
    if (this.state === 'speaking' || this.state === 'happy') {
      // Gentle torso sway showing 3D depth
      bodyYawTarget += Math.sin(timeMs * 0.0018) * 0.08;
      bodyRollTarget += Math.sin(timeMs * 0.0022) * 0.03;
    }
    if (this.state === 'idle') {
      // Very subtle idle sway
      bodyYawTarget += Math.sin(timeMs * 0.0008) * 0.03;
    }

    this.params.bodyRoll = lerp(this.params.bodyRoll, bodyRollTarget);
    this.params.bodyYaw = lerp(this.params.bodyYaw, bodyYawTarget);
    this.params.bodyPitch = lerp(this.params.bodyPitch, bodyPitchTarget);

    // --- Arms ---
    const oscFactor = (this.state === 'speaking' || this.state === 'happy')
      ? Math.sin(timeMs * 0.003) * 0.03
      : 0;
    this.params.armSwing = lerp(this.params.armSwing, target.armSwing + oscFactor);
    this.params.leftArmRaise = lerp(this.params.leftArmRaise, target.leftArmRaise);
    this.params.rightArmRaise = lerp(this.params.rightArmRaise, target.rightArmRaise);

    // Right arm wave decays to 0 when not actively waving
    this.params.rightArmWave = lerp(this.params.rightArmWave, 0);

    // --- 呼吸：说话期 chest 起伏（breath 通道），不再做 hips 全身垂直平移 ---
    // 全身平移会让嘴随头上下移动，被用户感知为「不说话嘴也在张合」（二分实测确认，
    // 空闲期已禁用）；且正常人呼吸是胸腔起伏而非整体上下平移。现改由渲染层做
    // chest 微仰 + 双肩微升，说话期口型在动不突兀，空闲期归零保证嘴绝对静止。
    const breathTarget = (this.state === 'speaking' && !this.motionOverride) ? 1 : 0;
    this.breathEnv = lerp(this.breathEnv, breathTarget);
    this.params.breath = this.breathEnv * (0.5 + 0.5 * Math.sin(timeMs * 0.002)); // ~3.1s 周期

    // --- 说话身体律动（仅程序化微动作，不触碰手臂 conv() 通道；
    // 幅度随播报肢体动作档位缩放：off=0（只留呼吸）/ subtle=减半 / expressive=原幅。
    // 重心左右移（hipShift 通道）已按用户反馈移除——hips 横向平移有"相对地面
    // 滑动"的漂浮感，任何档位都不再做重心横移（通道恒 0，渲染层写回静止位）。
    // 垂直弹跳同理：说话路径不再写 bodyBob（播报期脚不离地、无竖向位移），
    // 通道留给欢呼/舞蹈类手势的离地弹跳，此处只负责手势结束后回落归零。
    // BVH 互斥期间目标为 0，lerp 平滑回落） ---
    const motionLevel = this.speechGestureLevel === 'off' ? 0 : this.speechGestureLevel === 'subtle' ? 0.5 : 1;
    const e = (this.state === 'speaking' && !this.motionOverride) ? this.speechEnergy * motionLevel : 0;
    const beat = Math.sin(timeMs * 0.006);      // ~1Hz 律动踩点
    const sway = Math.sin(timeMs * 0.003);      // 迈步节拍
    this.params.bodyBob = lerp(this.params.bodyBob, 0);
    this.params.kneeBendL = lerp(this.params.kneeBendL, e * (0.10 + 0.06 * beat));
    this.params.kneeBendR = lerp(this.params.kneeBendR, e * (0.10 - 0.06 * beat));
    this.params.legSwingL = lerp(this.params.legSwingL, e * -0.08 * sway);
    this.params.legSwingR = lerp(this.params.legSwingR, e * 0.08 * sway);

    // 随机会话手势（语音节奏驱动）：能量「骤降→回升」≈ 一句话开头，在短语
    // 边界触发，比固定定时器更贴说话节奏。档位分池：subtle 小幅/收拢类低频，
    // expressive 全量较高频，off 不自动触发（LLM 语义手势不受档位限制）。
    if (this.state === 'speaking' && !this.motionOverride) {
      if (this.speechEnergy < 0.08) {
        this.phraseArmed = true;
      } else if (this.phraseArmed && this.speechEnergy > 0.16) {
        this.phraseArmed = false;
        this.phraseCount += 1;
      }
      const pool = this.speechGestureLevel === 'expressive' ? SPEECH_GESTURES_EXPRESSIVE : SPEECH_GESTURES_SUBTLE;
      if (this.speechGestureLevel !== 'off' && !this.activeGesture
          && this.speechEnergy > 0.05 && timeMs > this.nextAutoGestureAt
          && this.phraseCount > this.lastGesturePhrase) {
        let pick = pool[Math.floor(Math.random() * pool.length)];
        if (pick === this.lastAutoGesture && pool.length > 1) {
          pick = pool[(pool.indexOf(pick) + 1) % pool.length]; // 尽量不连播同一个
        }
        this.playGesture(pick);
        this.lastAutoGesture = pick;
        this.lastGesturePhrase = this.phraseCount;
        this.nextAutoGestureAt = timeMs
          + (this.speechGestureLevel === 'expressive' ? 4000 + Math.random() * 4000 : 6000 + Math.random() * 5000);
      }
    }

    this.updateBlink(timeMs);

    // mouthOpen 无条件向 0 回落：真播报时口型循环每帧 setMouthOpen 绝对值覆盖
    // （lerp 软化可忽略）；无音频喂入的任何时刻（合成间隙/状态卡在 speaking/
    // 异常路径）嘴型都平滑闭合——不出声不张嘴。
    this.params.mouthOpen = lerp(this.params.mouthOpen, 0);

    // --- Apply fidget overrides（直写不 lerp；时序上与手势互斥，先应用让手势兜底优先）---
    if (fidgetOverrides) {
      const o = fidgetOverrides;
      if (o.headTilt !== undefined) this.params.headTilt = o.headTilt;
      if (o.headYaw !== undefined) this.params.headYaw = o.headYaw;
      if (o.headPitch !== undefined) this.params.headPitch = o.headPitch;
      if (o.bodyRoll !== undefined) this.params.bodyRoll = o.bodyRoll;
      if (o.bodyYaw !== undefined) this.params.bodyYaw = o.bodyYaw;
      if (o.kneeBendL !== undefined) this.params.kneeBendL = o.kneeBendL;
      if (o.kneeBendR !== undefined) this.params.kneeBendR = o.kneeBendR;
    }

    // --- Apply gesture overrides (direct set, not lerp, for snappy motion) ---
    if (gestureOverrides) {
      const o = gestureOverrides;
      if (o.headTilt !== undefined) this.params.headTilt = o.headTilt;
      if (o.headYaw !== undefined) this.params.headYaw = o.headYaw;
      if (o.headPitch !== undefined) this.params.headPitch = o.headPitch;
      if (o.bodyRoll !== undefined) this.params.bodyRoll = o.bodyRoll;
      if (o.bodyYaw !== undefined) this.params.bodyYaw = o.bodyYaw;
      if (o.bodyPitch !== undefined) this.params.bodyPitch = o.bodyPitch;
      if (o.bodyBob !== undefined) this.params.bodyBob = o.bodyBob;
      if (o.armSwing !== undefined) this.params.armSwing = o.armSwing;
      if (o.leftArmRaise !== undefined) this.params.leftArmRaise = o.leftArmRaise;
      if (o.rightArmRaise !== undefined) this.params.rightArmRaise = o.rightArmRaise;
      if (o.rightArmWave !== undefined) this.params.rightArmWave = o.rightArmWave;
      if (o.legSwingL !== undefined) this.params.legSwingL = o.legSwingL;
      if (o.legSwingR !== undefined) this.params.legSwingR = o.legSwingR;
      if (o.kneeBendL !== undefined) this.params.kneeBendL = o.kneeBendL;
      if (o.kneeBendR !== undefined) this.params.kneeBendR = o.kneeBendR;
      if (o.hipShift !== undefined) this.params.hipShift = o.hipShift;
    }

    // Update gesture field in snapshot for renderer awareness.
    this.params.gesture = this.activeGesture
      ? { name: this.activeGesture, startTime: this.gestureStart, duration: this.gestureDuration }
      : null;

    this.params.state = this.state;

    return { ...this.params };
  }

  private updateBlink(timeMs: number): void {
    if (!this.blinking && timeMs >= this.nextBlinkAt) {
      this.blinking = true;
      this.blinkStart = timeMs;
    }

    if (this.blinking) {
      const elapsed = timeMs - this.blinkStart;
      // blink lasts ~150ms: close in 60ms, open in 90ms
      if (elapsed < 60) {
        this.params.blinkProgress = elapsed / 60;
      } else if (elapsed < 150) {
        this.params.blinkProgress = 1 - (elapsed - 60) / 90;
      } else {
        this.params.blinkProgress = 0;
        this.blinking = false;
        // next blink in 2~6 seconds
        this.nextBlinkAt = timeMs + 2000 + Math.random() * 4000;
      }
    }
  }
}
