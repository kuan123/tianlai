// PetRenderer — 卡通宠物渲染器（Codex v2 Sprite 图集，规范常量见 petAtlas.ts）。
// 渲染方式与 Codex Desktop 保持一致：透明窗口内一个 div 以 CSS 精灵切帧——
// background-image 指向图集、background-size: cols×100% rows×100%、
// background-position: col/(cols-1)*100% row/(rows-1)*100% 选帧、
// image-rendering: pixelated；无 Canvas、无 drawImage。
// 帧推进按 ANIMATIONS 逐帧时长累积 dt，帧索引变化才写一次 style（多数 update no-op）。
// 能力降级：不实现 pickBodyPart（点空白无反应）与 playBvhDance（调用方回退程序化手势）。

import type { AvatarRenderer, AvatarStateSnapshot, AvatarStateName, GestureName } from '../types';
import {
  CELL_W,
  CELL_H,
  PET_ANIMATIONS,
  GAZE_MIN_ROWS,
  gazeIndexFromHead,
  gazeCell,
  type PetAnimationName,
} from './petAtlas';

/** 状态机状态 → 宠物动画（行号与逐帧时长见 PET_ANIMATIONS） */
const STATE_ANIM: Record<AvatarStateName, PetAnimationName> = {
  idle: 'idle',          // 站立呼吸
  speaking: 'running',   // 说话=跑步帧的活力感
  thinking: 'review',    // 思考=审查
  listening: 'waiting',  // 听=等待
  confirm: 'waving',     // 确认=挥手
  happy: 'jumping',      // 开心=跳跃
};

/** 一次性手势 → 宠物动画（无对应动作的手势忽略，保持状态动画） */
const GESTURE_ANIM: Partial<Record<GestureName, PetAnimationName>> = {
  wave: 'waving',
  salute: 'waving',
  cheer: 'jumping',
  dance: 'jumping',
  think: 'review',
  stop: 'waiting',
};

/** 注视死区：头姿偏移低于该值视为正视（idle 常态小幅噪声不切注视帧） */
const GAZE_DEAD_ZONE = 0.2;

/** 单帧 dt 钳制上限：暂停恢复/掉帧时不一次跳掉整段动画 */
const MAX_DT_MS = 500;

export class PetRenderer implements AvatarRenderer {
  readonly id = 'pet';
  readonly displayName = 'Pet';

  private el: HTMLDivElement | null = null;
  private cols = 8;
  private rows = 9;
  private sheetReady = false;

  private curAnim: PetAnimationName = 'idle';
  private frameIdx = 0;
  private frameElapsed = 0;
  private lastUpdateAt: number | null = null;
  private lastFrameKey = '';
  // 固定动画（动作面板锁定播放）：优先于状态映射与手势覆盖；null=跟随状态机
  private pinnedAnim: PetAnimationName | null = null;

  async init(container: HTMLElement): Promise<void> {
    const el = document.createElement('div');
    // 底部对齐居中（字幕在窗口底部，预留约 14% 空隙）：div 按 192/208 单元比例
    // 定形，图集经 background-size 百分比缩放到 div 大小，pixelated 保像素锐利。
    el.style.position = 'absolute';
    el.style.left = '50%';
    el.style.bottom = '6%';
    el.style.height = '86%';
    el.style.setProperty('aspect-ratio', `${CELL_W} / ${CELL_H}`);
    el.style.transform = 'translateX(-50%)';
    el.style.backgroundRepeat = 'no-repeat';
    el.style.imageRendering = 'pixelated';
    el.style.pointerEvents = 'none';
    container.appendChild(el);
    this.el = el;
  }

  dispose(): void {
    this.el?.remove();
    this.el = null;
    this.sheetReady = false;
  }

  // 加载宠物图集。内置宠物传相对静态路径（渲染器内拼 BASE_URL，同 VRMRenderer），
  // 用户宠物传主进程转好的 data: URL（避免新增自定义协议）。
  async loadModel(modelPath: string): Promise<void> {
    if (!this.el) throw new Error('pet renderer not initialized');
    if (!modelPath) throw new Error('pet spritesheet path is empty');
    const url = /^data:/.test(modelPath)
      ? modelPath
      : `${import.meta.env.BASE_URL || '/'}${modelPath.replace(/^\/+/, '')}`;

    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error(`pet spritesheet load failed: ${modelPath}`));
      img.src = url;
    });

    // 网格从图集自然尺寸推导（v1 1536×1872=9 行 / v2 1536×2288=11 行都兼容）
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w < CELL_W || h < CELL_H) {
      throw new Error(`invalid pet spritesheet size ${w}x${h}`);
    }
    this.cols = Math.max(1, Math.round(w / CELL_W));
    this.rows = Math.max(1, Math.round(h / CELL_H));

    // await 图集解码期间渲染器可能已被 dispose（离开形象页/换渲染器竞态）：
    // el 已摘除则静默放弃（该实例已废弃，写样式无意义），不再空引用报错
    const el = this.el;
    if (!el) return;
    el.style.backgroundImage = `url("${url}")`;
    el.style.backgroundSize = `${this.cols * 100}% ${this.rows * 100}%`;
    this.sheetReady = true;
    // 换图集重置动画进度并立即画第 0 帧（pin 由调用方在 loadModel 后重放恢复）
    this.curAnim = this.pinnedAnim ?? 'idle';
    this.frameIdx = 0;
    this.frameElapsed = 0;
    this.lastUpdateAt = null;
    this.lastFrameKey = '';
    this.writeFrame(PET_ANIMATIONS[this.curAnim].row, 0);
  }

  // 固定动画（动作面板/随机动作）：名字对图集动画表校验，设置后从第 0 帧循环播放，
  // 直到下一次 playAnimation 覆盖或 unpinAnimation 解除（回到状态机驱动）。
  playAnimation(name: string): boolean {
    if (!(name in PET_ANIMATIONS)) return false;
    this.pinnedAnim = name as PetAnimationName;
    this.curAnim = this.pinnedAnim;
    this.frameIdx = 0;
    this.frameElapsed = 0;
    return true;
  }

  // 解除固定动画（随机动作到时收场/说话打断）：清 pin 后 update 按状态机与
  // 手势重选动画（idle 呼吸/注视、speaking 活力帧等即刻恢复）。
  unpinAnimation(): void {
    this.pinnedAnim = null;
  }

  update(state: AvatarStateSnapshot, timeMs: number): void {
    if (!this.sheetReady) return;

    const last = this.lastUpdateAt ?? timeMs;
    this.lastUpdateAt = timeMs;
    const dt = Math.max(0, Math.min(MAX_DT_MS, timeMs - last));

    // 动画选择：固定动画（动作面板）> 一次性手势 > 状态
    let anim: PetAnimationName = STATE_ANIM[state.state];
    const gesture = state.gesture;
    if (gesture) {
      anim = GESTURE_ANIM[gesture.name] ?? anim;
    }
    if (this.pinnedAnim) {
      anim = this.pinnedAnim;
    }

    // idle 注视：v2 图集（rows>=11）+ 无 pin/手势 + 头姿超出死区 → 注视帧直接
    // 替换 idle 帧，不推进 idle 动画（回正后从原进度继续呼吸）
    if (anim === 'idle' && !gesture && !this.pinnedAnim && this.rows >= GAZE_MIN_ROWS) {
      const { headYaw, headPitch } = state;
      if (Math.abs(headYaw) + Math.abs(headPitch) > GAZE_DEAD_ZONE) {
        const cell = gazeCell(gazeIndexFromHead(headYaw, headPitch));
        this.writeFrame(cell.row, cell.col);
        return;
      }
    }

    if (anim !== this.curAnim) {
      this.curAnim = anim;
      this.frameIdx = 0;
      this.frameElapsed = 0;
    }

    const durations = PET_ANIMATIONS[this.curAnim].durations;
    this.frameElapsed += dt;
    // 逐帧时长推进（单帧最长 1.92s，dt 已钳制，循环次数有限）
    while (this.frameElapsed >= durations[this.frameIdx]) {
      this.frameElapsed -= durations[this.frameIdx];
      this.frameIdx = (this.frameIdx + 1) % durations.length;
    }

    this.writeFrame(PET_ANIMATIONS[this.curAnim].row, this.frameIdx);
  }

  // 写当前帧（去重：帧未变化不碰 style）。百分比切帧公式与 Codex 一致，
  // 分母取 (n-1)：background-position 百分比按「容器-图像」差值对齐定位，
  // n-1 档恰好让每格对齐容器，整张图集无缝平铺。
  private writeFrame(row: number, col: number): void {
    const el = this.el;
    if (!el) return;
    const key = `${row}:${col}`;
    if (key === this.lastFrameKey) return;
    this.lastFrameKey = key;
    const x = this.cols > 1 ? (col / (this.cols - 1)) * 100 : 0;
    const y = this.rows > 1 ? (row / (this.rows - 1)) * 100 : 0;
    el.style.backgroundPosition = `${x}% ${y}%`;
  }
}
