// AvatarRendererManager - selects/switches renderers and drives the rAF loop.
// Renders are pluggable: VRM, Pet (Codex 式卡通宠物), External (future). The
// manager owns the loop and feeds each renderer a per-frame snapshot from the
// state machine.

import type { AvatarRenderer, AvatarStateSnapshot, AvatarStateName } from './types';
import type { AvatarStateMachine } from './AvatarStateMachine';

export type RendererId = 'vrm' | 'pet' | 'external';

export interface RendererSwitchResult {
  ok: boolean;
  error?: string;
  fallback?: RendererId;
}

export class AvatarRendererManager {
  private container: HTMLElement;
  private stateMachine: AvatarStateMachine;
  private current: AvatarRenderer | null = null;
  private currentId: RendererId | null = null;
  private rafId = 0;
  private lastTime = 0;
  // 上一帧实际渲染时刻：rAF 仍按显示器频率触发，但循环体按 30fps 上限节流
  private lastFrameAt = 0;
  // 桌面宠物 30fps 足够（口型/动作平滑无感知差异），骨骼更新+光栅成本减半——
  // WebGL 走 WARP 软渲（云主机无真实 GPU）时这是 CPU 占用的绝对大头。
  // 实例字段（非 static）：测试VRM弹窗可热调（avatar:renderTuning）。
  private frameIntervalMs = 1000 / 30;
  private switching = false;
  // 窗口隐藏时暂停渲染循环（backgroundThrottling:false 下隐藏仍满帧渲染是纯浪费）
  private paused = false;
  // 渲染循环异常节流：同一错误只打印一次（或 5s 后再打印）
  private lastUpdateError = '';
  private lastUpdateErrorAt = 0;

  // VRM renderer is dynamically imported so three.js loads only when needed.
  private vrmRendererFactory: (() => Promise<AvatarRenderer>) | null = null;
  // Pet renderer (DOM/CSS Sprite) is likewise dynamically imported.
  private petRendererFactory: (() => Promise<AvatarRenderer>) | null = null;

  constructor(container: HTMLElement, stateMachine: AvatarStateMachine) {
    this.container = container;
    this.stateMachine = stateMachine;
  }

  // Allow lazy registration of the VRM factory (set when VRM module loads).
  setVrmRendererFactory(factory: (() => Promise<AvatarRenderer>) | null): void {
    this.vrmRendererFactory = factory;
  }

  // Allow lazy registration of the pet factory (set when PetRenderer module loads).
  setPetRendererFactory(factory: (() => Promise<AvatarRenderer>) | null): void {
    this.petRendererFactory = factory;
  }

  getCurrentId(): RendererId | null {
    return this.currentId;
  }

  isSwitching(): boolean {
    return this.switching;
  }

  // Initialize with a given renderer. Defaults to vrm.
  async init(id: RendererId = 'vrm'): Promise<RendererSwitchResult> {
    return this.switchRenderer(id);
  }

  // Hot-switch renderers: dispose old, init new. Accepts brief blank frame.
  async switchRenderer(id: RendererId): Promise<RendererSwitchResult> {
    console.log('[Manager] switchRenderer START:', id, 'switching=', this.switching, 'current=', this.currentId);
    if (this.switching) {
      return { ok: false, error: 'switch-in-progress' };
    }
    this.switching = true;

    // Stop the loop during switch.
    this.stopLoop();

    // Dispose previous renderer and clear the container.
    if (this.current) {
      try {
        this.current.dispose();
      } catch (err) {
        console.error('[AvatarRendererManager] dispose error:', err);
      }
      this.current = null;
    }
    this.container.innerHTML = '';

    let renderer: AvatarRenderer;
    try {
      console.log('[Manager] creating renderer:', id);
      renderer = await this.createRenderer(id);
      console.log('[Manager] renderer created, calling init...');
      await renderer.init(this.container);
      console.log('[Manager] renderer init done');
    } catch (err) {
      console.error('[Manager] FAILED to init', id, ':', err);
      this.switching = false;
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    this.current = renderer;
    this.currentId = id;
    this.switching = false;
    if (!this.paused) this.startLoop();
    console.log('[Manager] switchRenderer DONE:', id, 'loop started');
    return { ok: true };
  }

  private async createRenderer(id: RendererId): Promise<AvatarRenderer> {
    switch (id) {
      case 'vrm':
        if (!this.vrmRendererFactory) {
          throw new Error('VRM renderer factory not registered');
        }
        return this.vrmRendererFactory();
      case 'pet':
        if (!this.petRendererFactory) {
          throw new Error('pet renderer factory not registered');
        }
        return this.petRendererFactory();
      case 'external':
        throw new Error('external renderer not implemented yet');
      default:
        throw new Error(`unknown renderer: ${id}`);
    }
  }

  // Forward a model switch to the current renderer.
  // data 用户提供时走 parse 分支（用户 userData 模型经 IPC 二进制下发）。
  async switchModel(modelPath: string, data?: Uint8Array): Promise<void> {
    console.log('[Manager] switchModel:', modelPath, 'current=', this.currentId, 'hasLoadModel=', !!this.current?.loadModel);
    if (this.current?.loadModel) {
      await this.current.loadModel(modelPath, data);
    }
  }

  // Notify the current renderer of a state transition.
  notifyStateChange(from: AvatarStateName, to: AvatarStateName): void {
    this.current?.onStateChange?.(from, to);
  }

  // 渲染降载调参（测试VRM弹窗）：fps 改自身帧间隔（下一帧即生效），
  // pixelRatio/antialias 转发当前渲染器（热应用/换上下文重建）。
  setRenderTuning(tuning: { fps?: number; pixelRatio?: number; antialias?: boolean }): void {
    if (tuning.fps !== undefined && Number.isFinite(tuning.fps)) {
      const fps = Math.max(5, Math.min(120, tuning.fps));
      this.frameIntervalMs = 1000 / fps;
      console.log('[Manager] render fps cap set to', fps);
    }
    this.current?.setRenderTuning?.(tuning);
  }

  // Forward BVH dance playback to current renderer (VRM only);
  // resolves clip duration in seconds (0 when unavailable).
  async playBvhDance(bvhPath: string, text?: string): Promise<number> {
    if (this.current?.playBvhDance) {
      return await this.current.playBvhDance(bvhPath, text);
    }
    return 0;
  }

  stopBvhDance(): void {
    this.current?.stopBvhDance?.();
  }

  // 点击部位拾取转发（渲染器未实现/无模型时返回 null = 点空白）
  pickBodyPart(ndcX: number, ndcY: number): 'head' | 'torso' | 'legs' | null {
    return this.current?.pickBodyPart?.(ndcX, ndcY) ?? null;
  }

  // 固定动画转发（宠物动作面板）：当前渲染器实现了 playAnimation 且名字合法
  // 才生效（VRM 无此能力返回 false）。
  playAnimation(name: string): boolean {
    return this.current?.playAnimation?.(name) ?? false;
  }

  // 解除固定动画转发（随机动作到时收场/打断）：渲染器未实现则忽略。
  unpinAnimation(): void {
    this.current?.unpinAnimation?.();
  }

  private startLoop(): void {
    this.lastTime = performance.now();
    this.lastFrameAt = 0;
    const loop = (time: number) => {
      // 帧率节流：距上一帧不足间隔则跳过（rAF 继续排程，JS 开销仅一次比较）。
      // delta 跨被跳过的帧累计，时间驱动的动画推进量保持正确。
      if (time - this.lastFrameAt >= this.frameIntervalMs) {
        const delta = time - this.lastTime;
        this.lastTime = time;
        this.lastFrameAt = time;
        const snapshot: AvatarStateSnapshot = this.stateMachine.tick(delta, time);
        try {
          this.current?.update(snapshot, time);
        } catch (err) {
          // 60fps 循环内的持续性异常按节流打印（同一错误 5s 一次），避免 60 条/s 刷屏本身成为负担
          const msg = err instanceof Error ? err.message : String(err);
          const now = performance.now();
          if (msg !== this.lastUpdateError || now - this.lastUpdateErrorAt > 5000) {
            this.lastUpdateError = msg;
            this.lastUpdateErrorAt = now;
            console.error('[AvatarRendererManager] update error:', err);
          }
        }
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private stopLoop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  // 暂停渲染循环（窗口隐藏）：不可见仍以满帧率跑 VRM 更新+渲染是持续的 CPU/GPU 浪费。
  pause(): void {
    this.paused = true;
    this.stopLoop();
  }

  // 恢复渲染循环（窗口显示）：仅在有渲染器且循环未在跑时启动，防 rAF 叠加。
  resume(): void {
    this.paused = false;
    if (this.current && !this.rafId) this.startLoop();
  }

  dispose(): void {
    console.log('[Manager] dispose START: current=', this.currentId);
    this.stopLoop();
    if (this.current) {
      try {
        this.current.dispose();
      } catch (err) {
        console.error('[AvatarRendererManager] dispose error:', err);
      }
    }
    this.current = null;
    this.currentId = null;
  }
}
