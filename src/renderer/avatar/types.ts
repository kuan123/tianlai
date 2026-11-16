// Avatar type definitions - shared across renderers, state machine, and manager

export type AvatarStateName =
  | 'idle'
  | 'speaking'
  | 'listening'
  | 'thinking'
  | 'confirm'
  | 'happy';

// 播报肢体动作档位（avatar_config.speechGesture，设置页可调）：
// off 不自动触发手势且说话律动归零（LLM 语义手势仍可用）/ subtle 小幅低频+律动减半 /
// expressive 全量较高频+律动原幅
export type SpeechGestureLevel = 'off' | 'subtle' | 'expressive';

// One-shot gesture names triggered via IPC or state transitions.
// 会话手势（palmOpen~welcome）：说话期随语音节奏自动触发 / LLM 语义手势触发，
// 精确姿势由渲染层 pose 手势分支驱动（同 wave/think/salute/stop 机制）。
export type GestureName =
  | 'wave'
  | 'nod'
  | 'shake'
  | 'bow'
  | 'twist'
  | 'cheer'
  | 'think'
  | 'salute'
  | 'stop'
  | 'dance'
  | 'palmOpen'
  | 'emphasize'
  | 'countOff'
  | 'clasp'
  | 'shrug'
  | 'pressDown'
  | 'welcome';

export interface GestureState {
  name: GestureName;
  startTime: number;  // ms timestamp
  duration: number;   // ms total
}

// Per-frame snapshot produced by the state machine, consumed by every renderer.
export interface AvatarStateSnapshot {
  state: AvatarStateName;
  mouthOpen: number;      // 0~1, driven by audio analyser
  blinkProgress: number;  // 0~1 (1 = fully closed)
  bodyBob: number;        // 说话音量律动弹跳（hips 上下平移，伴随屈膝；呼吸不再走此通道）
  breath: number;         // 0..1 说话期呼吸包络（吸气=1）：渲染层驱动 chest 微仰+双肩微升，不做全身平移
  headTilt: number;       // radians, Z-axis head tilt
  armSwing: number;       // radians, base arm oscillation
  // --- Extended pose fields (radians unless noted) ---
  headYaw: number;        // Y-axis: look left/right
  headPitch: number;      // X-axis: look up/down
  bodyYaw: number;        // Y-axis: torso twist (3D depth)
  bodyPitch: number;      // X-axis: lean forward/back
  bodyRoll: number;       // Z-axis: body sway
  leftArmRaise: number;   // 0=rest, 1=arm horizontal, >1=raised overhead (cheer V)
  rightArmRaise: number;  // 0=rest, 1=arm horizontal, >1=raised overhead (cheer V)
  rightArmWave: number;   // -1..1: centered hand waving oscillation
  // --- 说话身体律动（状态机生成；BVH 播放期间互斥不叠加） ---
  legSwingL: number;      // -0.2..0.2 大腿前后微摆（正=前摆）
  legSwingR: number;
  kneeBendL: number;      // 0..0.35 屈膝（正=膝弯）
  kneeBendR: number;
  hipShift: number;       // -1..1 重心横移（正=向角色左侧）
  gesture: GestureState | null;  // active one-shot gesture, if any
  blendShapes: VrmBlendShapes | null;  // VRM multi-weight blendshapes from actions JSON
}

// Unified renderer interface. VRM and External (future) all implement this.
export interface AvatarRenderer {
  readonly id: string;
  readonly displayName: string;

  init(container: HTMLElement): Promise<void>;
  dispose(): void;

  // Called every frame by AvatarRendererManager with the latest snapshot.
  update(state: AvatarStateSnapshot, timeMs: number): void;

  // One-shot callback on state transition (for triggering motions).
  onStateChange?(from: AvatarStateName, to: AvatarStateName): void;

  // Model/resource loading (VRM needs this).
  // data 用户提供时走 parse 分支（用户 userData 模型经 IPC 二进制下发）
  loadModel?(modelPath: string, data?: Uint8Array): Promise<void>;
  getCurrentModelId?(): string | null;
  listAvailableModels?(): string[];

  // Resize handling when the container dimensions change.
  resize?(width: number, height: number): void;
  // 返回 clip 时长（秒）；idle 随机轮播按自然时长播完（不掐断）。
  // text 用户提供时走 parse 分支（user-bvh:// 标记经 IPC 文本下发）
  playBvhDance?(bvhPath: string, text?: string): Promise<number>;
  stopBvhDance?(): void;

  // 点击部位拾取（NDC 坐标）：按命中点世界 Y 与 neck/hips 骨骼世界 Y 分区，
  // 模型高矮自适应；未命中模型返回 null（点空白）。
  pickBodyPart?(ndcX: number, ndcY: number): 'head' | 'torso' | 'legs' | null;

  // 渲染降载调参（测试VRM弹窗调试）：fps 由 Manager 自理（帧间隔字段），
  // pixelRatio 热应用，antialias 是上下文创建参数需重建生效。
  setRenderTuning?(tuning: { fps?: number; pixelRatio?: number; antialias?: boolean }): void;

  // 固定动画通道（「形象」展示页动作面板/右键随机动作）：渲染器按名字持续锁定
  // 播放该动画，优先级高于状态映射与手势覆盖；未实现（如 VRM）或名字非法返回 false。
  playAnimation?(name: string): boolean;
  // 解除固定动画（随机动作到时收场/打断）：回到状态机驱动；未实现则忽略。
  unpinAnimation?(): void;
}

// VRM actions JSON structure output by the LLM in <actions> tags.
export type VrmBlendShapeName = 'happy' | 'angry' | 'sad' | 'relaxed' | 'surprised' | 'neutral';

export type VrmBlendShapes = Partial<Record<VrmBlendShapeName, number>>;

export interface VrmHead {
  nod: boolean;
  shake: boolean;
  tilt: number;
}

export interface VrmGaze {
  target: 'user' | 'up' | 'down' | 'left' | 'right';
  intensity: number;
}

// LLM <actions> 手势词表：会话类（palm_open~welcome）按语义选用，
// 未命中时渲染层仍会按语音节奏自动触发，模型无需每句都配手势。
export type VrmGestureName =
  | 'none'
  | 'nod_head'
  | 'wave'
  | 'salute'
  | 'think'
  | 'stop'
  | 'palm_open'
  | 'emphasize'
  | 'count_off'
  | 'clasp'
  | 'shrug'
  | 'press_down'
  | 'welcome';

export interface VrmActions {
  blendShapes: VrmBlendShapes;
  head: VrmHead;
  gaze: VrmGaze;
  gesture: VrmGestureName;
  duration: number;
  // Optional full-body BVH motion id (see bvhMotions.ts). Absent/null/'none' = no motion.
  motion?: string | null;
}
