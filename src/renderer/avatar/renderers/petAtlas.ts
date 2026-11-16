// Codex v2 宠物 Sprite 图集规范常量（规范全文见 temp-code/仿codex宠物形象设计.md）：
// 单元格 192×208、固定 8 列；行 0-8 = 动画（经典 v1 图集 1536×1872 到此为止），
// v2 图集 1536×2288 多出行 9-10 = 共 16 个注视方向（0=正上、顺时针每档 22.5°）。
// 网格运行时从图集自然尺寸推导（rows>=11 才有注视行），两种版本都兼容。

export const CELL_W = 192;
export const CELL_H = 208;
export const COLS = 8;
// 注视方向所在行（v2）：索引 0-7 在行 9、8-15 在行 10
export const GAZE_ROW_A = 9;
export const GAZE_ROW_B = 10;
export const GAZE_MIN_ROWS = 11;
export const GAZE_DIRECTIONS = 16;

export type PetAnimationName =
  | 'idle'
  | 'running-right'
  | 'running-left'
  | 'waving'
  | 'jumping'
  | 'failed'
  | 'waiting'
  | 'running'
  | 'review';

export interface PetAnimation {
  row: number;
  /** 逐帧时长 ms（帧数 = durations.length，<= 8） */
  durations: number[];
}

/** ANIMATIONS 逐帧时长表（ms），与 Codex 实现逐帧对齐 */
export const PET_ANIMATIONS: Record<PetAnimationName, PetAnimation> = {
  idle: { row: 0, durations: [1680, 660, 660, 840, 840, 1920] },
  'running-right': { row: 1, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  'running-left': { row: 2, durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  waving: { row: 3, durations: [140, 140, 140, 280] },
  jumping: { row: 4, durations: [140, 140, 140, 140, 280] },
  failed: { row: 5, durations: [140, 140, 140, 140, 140, 140, 140, 240] },
  waiting: { row: 6, durations: [150, 150, 150, 150, 150, 260] },
  running: { row: 7, durations: [120, 120, 120, 120, 120, 220] },
  review: { row: 8, durations: [150, 150, 150, 150, 150, 280] },
};

/**
 * headYaw/headPitch（-1..1）→ 16 注视方向索引（0=正上、顺时针每档 22.5°）。
 * 屏幕坐标：x=右、y=上；从正上方顺时针量角。
 */
export function gazeIndexFromHead(headYaw: number, headPitch: number): number {
  const x = Math.max(-1, Math.min(1, headYaw));
  // headPitch 正=低头（与快照注释一致取负为抬头）
  const y = Math.max(-1, Math.min(1, -headPitch));
  const deg = Math.atan2(x, y) * (180 / Math.PI); // -180..180，0=正上
  const idx = Math.round(deg / (360 / GAZE_DIRECTIONS));
  return ((idx % GAZE_DIRECTIONS) + GAZE_DIRECTIONS) % GAZE_DIRECTIONS;
}

/** 注视方向索引 → 图集行列（索引 0-7 在行 9、8-15 在行 10） */
export function gazeCell(index: number): { row: number; col: number } {
  const i = ((index % GAZE_DIRECTIONS) + GAZE_DIRECTIONS) % GAZE_DIRECTIONS;
  return i < 8
    ? { row: GAZE_ROW_A, col: i }
    : { row: GAZE_ROW_B, col: i - 8 };
}
