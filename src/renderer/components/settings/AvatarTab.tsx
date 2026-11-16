import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { i18nService } from '../../services/i18n';
import { personaService } from '../../services/personaService';
import { Toggle } from '../ui/Toggle';
import { AvatarRendererManager } from '../../avatar/AvatarRendererManager';
import { AvatarStateMachine } from '../../avatar/AvatarStateMachine';
import type { AvatarStateName, GestureName, VrmBlendShapeName } from '../../avatar/types';
import type { PetAnimationName } from '../../avatar/renderers/petAtlas';
import { PetSpriteIcon, VrmThumb, petSheetUrl, type PetItem } from './avatarPreviews';
import type { Persona } from '../../../main/types/persona';
import { filterBvhMotionsByGroup, type BvhMotionGroup } from '../../../main/libs/bvhMotions';
import { GenderBadge } from '../ui/GenderBadge';
import { matchVrmModel } from '../../../main/libs/vrmModelMatch';
import { resolveVrmLoad, resolveBvhSource } from '../../avatar/modelSource';
import type { VrmModelInfo, BvhMotionInfo } from '../../avatar/avatarIpc';

interface AvatarTabProps {
  /** 跳转「角色」页（Settings 注入 setActiveTab('persona')） */
  onManagePersona?: () => void;
  /** 关闭设置并预填主界面输入框（App 注入，如「创建卡通形象」按钮） */
  onChatPrefill?: (text: string) => void;
}

/** 展示舞台预览目标：rendererId + 载入键（vrm=staticPath / pet=图集 dataURL 或 staticPath） */
interface ShowcaseTarget {
  rendererId: 'vrm' | 'pet';
  key: string | null;
}

/** 舞台对外动作句柄：右侧动作面板 / 更多动作区 / 渲染调参弹框经此驱动舞台 */
export interface StageHandle {
  /** VRM 一次性手势：先取消进行中的手势再播（连点必播） */
  playGesture(gesture: GestureName): void;
  /** 宠物固定动画：锁定持续播放（跨模型切换由舞台自动重放） */
  playPetAnimation(name: string): void;
  /** 渲染调参即时作用于舞台（持久化/桌面推送由调用方走 IPC） */
  setRenderTuning(tuning: { fps?: number; pixelRatio?: number; antialias?: boolean }): void;
  /** 表情状态（idle/listening/...）：setState + 通知渲染器（口径同 AvatarApp） */
  playAvatarState(state: AvatarStateName): void;
  /** BlendShape 表情：applyActions 驱动（VRM 渲染器能力），clearActions 复位 */
  playExpression(expr: VrmBlendShapeName): void;
  resetExpression(): void;
  /** BVH 全身动作：motionOverride 门控程序化通道，避免骨骼双驱动 */
  playBvh(bvhPath: string): void;
  stopBvh(): void;
}

// 宠物动作面板 9 项（Codex ACTIONS 同名同序：待机/挥手/跳跃/向左跑/向右跑/工作/等待/检查/沮丧）
const PET_ACTIONS: { id: PetAnimationName; labelKey: string }[] = [
  { id: 'idle', labelKey: 'petActionIdle' },
  { id: 'waving', labelKey: 'petActionWaving' },
  { id: 'jumping', labelKey: 'petActionJumping' },
  { id: 'running-left', labelKey: 'petActionRunningLeft' },
  { id: 'running-right', labelKey: 'petActionRunningRight' },
  { id: 'running', labelKey: 'petActionRunning' },
  { id: 'waiting', labelKey: 'petActionWaiting' },
  { id: 'review', labelKey: 'petActionReview' },
  { id: 'failed', labelKey: 'petActionFailed' },
];

// VRM 手势面板（自测试VRM弹窗迁入，i18n 键沿用 avatarGesture*）
const VRM_GESTURES: GestureName[] = ['wave', 'nod', 'shake', 'bow', 'twist', 'cheer', 'think', 'salute', 'stop'];
const gestureLabelKey = (g: string) => 'avatarGesture' + g.charAt(0).toUpperCase() + g.slice(1);

// 表情测试状态与 BlendShape 表情（自测试VRM弹窗迁入，驱动舞台渲染链）
const VRM_STATES: AvatarStateName[] = ['idle', 'listening', 'speaking', 'thinking', 'confirm', 'happy'];
const VRM_EXPRESSIONS: VrmBlendShapeName[] = ['happy', 'angry', 'sad', 'relaxed', 'surprised', 'neutral'];

// BVH 动作分组（CMU 动捕库，自测试VRM弹窗迁入）
const BVH_GROUPS: { group: BvhMotionGroup; labelKey: string }[] = [
  { group: 'idle', labelKey: 'avatarBvhIdleGroup' },
  { group: 'dance', labelKey: 'avatarBvhDanceGroup' },
  { group: 'martial', labelKey: 'avatarBvhMartialGroup' },
  { group: 'locomotion', labelKey: 'avatarBvhLocomotionGroup' },
];

// 舞台定时随机手势池（仅 VRM：宠物由动作面板 pin 驱动，随机手势不乱入）。
// v4：移除 dance/cheer —— 两者均双手高举（dance 还带大幅左右摇摆，时长 16s），
// 用户未操作时突然出现观感怪异（反馈"双手举起来左右晃动"），随机池只留小幅自然动作。
const SHOWCASE_GESTURES: GestureName[] = ['wave', 'nod', 'bow', 'think'];

// 「形象」展示舞台：主窗内复用头像窗口渲染链（Manager + StateMachine + 两渲染器工厂），
// 参照 Codex 宠物页舞台（点阵背景 + 居中形象 + 定时小动作）。
// 载入请求经 promise 链串行化：VRMRenderer 加载中的新 loadModel 会被静默丢弃（SKIP 语义），
// 不排队会"点了没反应"；排队保证最终显示=最后一次点击项。
const AvatarStage = forwardRef<StageHandle, { target: ShowcaseTarget | null; onBusy?: (busy: boolean) => void }>(
  ({ target, onBusy }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const stateMachineRef = useRef<AvatarStateMachine>(new AvatarStateMachine());
    const managerRef = useRef<AvatarRendererManager | null>(null);
    const loadQueueRef = useRef<Promise<void>>(Promise.resolve());
    const pendingRef = useRef(0);
    // 宠物固定动画 pin：switchRenderer 重建渲染器实例会丢 pin，loadModel 完成后重放
    const pinnedPetAnimRef = useRef<string | null>(null);

    useImperativeHandle(ref, () => ({
      playGesture: (gesture) => {
        const sm = stateMachineRef.current;
        sm.cancelGesture(); // 单槽手势：先取消进行中的，保证用户连点必播
        sm.playGesture(gesture);
      },
      playPetAnimation: (name) => {
        pinnedPetAnimRef.current = name;
        managerRef.current?.playAnimation(name);
      },
      setRenderTuning: (tuning) => {
        managerRef.current?.setRenderTuning(tuning);
      },
      playAvatarState: (state) => {
        const sm = stateMachineRef.current;
        const prev = sm.getState();
        sm.setState(state);
        managerRef.current?.notifyStateChange(prev, state);
      },
      playExpression: (expr) => {
        stateMachineRef.current.applyActions({
          blendShapes: { [expr]: 0.7 },
          head: { nod: false, shake: false, tilt: 0 },
          gaze: { target: 'user', intensity: 0.8 },
          gesture: 'none',
          duration: 2000,
        });
      },
      resetExpression: () => {
        stateMachineRef.current.clearActions();
      },
      playBvh: (bvhPath) => {
        // 用户动作（user-bvh:// 标记）先经 IPC 取文本，builtin 直接静态 URL；
        // 读取/加载失败静默（按钮自测场景，用户换下一个即可）
        void (async () => {
          try {
            const src = await resolveBvhSource(bvhPath);
            if (!src) return;
            // motionOverride 让位程序化律动/随机手势，避免 BVH mixer 与快照参数双驱动骨骼
            stateMachineRef.current.setMotionOverride(true);
            await managerRef.current?.playBvhDance(src.path, src.text);
          } catch { /* ignore */ }
        })();
      },
      stopBvh: () => {
        managerRef.current?.stopBvhDance();
        stateMachineRef.current.setMotionOverride(false);
      },
    }), []);

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;
      const manager = new AvatarRendererManager(container, stateMachineRef.current);
      managerRef.current = manager;
      // three.js / PetRenderer 均动态 import：主窗 bundle 不因形象页膨胀
      manager.setVrmRendererFactory(async () => {
        const { VRMRenderer } = await import('../../avatar/renderers/VRMRenderer');
        return new VRMRenderer();
      });
      manager.setPetRendererFactory(async () => {
        const { PetRenderer } = await import('../../avatar/renderers/PetRenderer');
        return new PetRenderer();
      });
      // 定时随机手势（约 6s 一个，仅 VRM）：舞台形象持续"会做各种动作"
      const gestureTimer = window.setInterval(() => {
        if (managerRef.current?.getCurrentId() !== 'vrm') return;
        stateMachineRef.current.playGesture(SHOWCASE_GESTURES[Math.floor(Math.random() * SHOWCASE_GESTURES.length)]);
      }, 6000);
      return () => {
        window.clearInterval(gestureTimer);
        manager.dispose();
        managerRef.current = null;
      };
    }, []);

    useEffect(() => {
      const manager = managerRef.current;
      if (!manager || !target) return;
      const t = target;
      const wasIdle = pendingRef.current === 0;
      pendingRef.current += 1;
      if (wasIdle) onBusy?.(true);
      loadQueueRef.current = loadQueueRef.current
        .then(async () => {
          if (manager.getCurrentId() !== t.rendererId) {
            const result = await manager.switchRenderer(t.rendererId);
            if (!result.ok) {
              console.error('[Showcase] switchRenderer failed:', result.error);
              return;
            }
          }
          // 用户模型（user-vrm:// 标记）经 IPC 取二进制 parse；内置走静态 URL
          if (t.key) {
            const source = await resolveVrmLoad(t.key);
            if (source) await manager.switchModel(source.modelPath, source.data);
          }
          // 宠物：换渲染器/换图集后重放 pin（渲染器实例重建会丢）
          if (t.rendererId === 'pet' && pinnedPetAnimRef.current) {
            manager.playAnimation(pinnedPetAnimRef.current);
          }
        })
        .catch((err) => console.error('[Showcase] load failed:', err))
        .finally(() => {
          pendingRef.current -= 1;
          if (pendingRef.current === 0) onBusy?.(false);
        });
    }, [target, onBusy]);

    return (
      <div
        ref={containerRef}
        className="w-full h-[280px] relative overflow-hidden rounded-xl border border-claude-border dark:border-claude-darkBorder bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset"
        style={{
          backgroundImage: 'radial-gradient(rgba(128,128,128,0.30) 0.75px, transparent 0.75px)',
          backgroundSize: '18px 18px',
        }}
      />
    );
  },
);
AvatarStage.displayName = 'AvatarStage';

const AvatarTab: React.FC<AvatarTabProps> = ({ onManagePersona, onChatPrefill }) => {
  // 当前角色（初始预览与绑定角标用；切角色经 persona:changed 回流刷新）
  const [persona, setPersona] = useState<Persona | null>(() => personaService.getActive());
  const [avatarVrmModels, setAvatarVrmModels] = useState<VrmModelInfo[]>([]);
  // BVH 动作列表（主进程动态注册表 IPC 拉取，bvhListChanged 动态刷新）
  const [bvhMotions, setBvhMotions] = useState<BvhMotionInfo[]>([]);
  // 形象展示：宠物列表（petListChanged 动态刷新）、预览目标与切换忙碌态
  const [pets, setPets] = useState<PetItem[]>([]);
  const [previewTarget, setPreviewTarget] = useState<ShowcaseTarget | null>(null);
  const [showcaseBusy, setShowcaseBusy] = useState(false);
  const [hoverPet, setHoverPet] = useState<string | null>(null);
  // 动作面板：宠物当前 pin 的固定动画（持久高亮；VRM 手势一次性无高亮态）
  const [pinnedPetAnim, setPinnedPetAnim] = useState<string | null>(null);
  // 更多动作区（仅 VRM）：表情状态 / BlendShape / BVH 全身动作（自测试VRM弹窗迁入驱动舞台）
  const [moreOpen, setMoreOpen] = useState(false);
  // 渲染调参弹框（仅仿真形象，舞台右下角「自定义」唤起；默认 30fps / ×1 / 抗锯齿关）
  const [tuningOpen, setTuningOpen] = useState(false);
  const stageRef = useRef<StageHandle>(null);
  const [renderFps, setRenderFps] = useState(30);
  const [renderPixelRatio, setRenderPixelRatio] = useState(1);
  const [renderAntialias, setRenderAntialias] = useState(false);

  // 双派发：IPC（持久化 + 推桌面头像窗）+ 舞台即时生效
  const applyTuning = async (patch: { fps?: number; pixelRatio?: number; antialias?: boolean }) => {
    if (patch.fps !== undefined) setRenderFps(patch.fps);
    if (patch.pixelRatio !== undefined) setRenderPixelRatio(patch.pixelRatio);
    if (patch.antialias !== undefined) setRenderAntialias(patch.antialias);
    stageRef.current?.setRenderTuning(patch);
    try {
      await window.electron?.avatar?.setRenderTuning?.(patch);
    } catch (err) {
      console.error('Failed to apply render tuning:', err);
    }
  };

  // 渲染调参弹框 Esc 捕获（嵌套于 Settings 弹窗内：capture 阶段先消费，避免连带关闭设置）
  useEffect(() => {
    if (!tuningOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setTuningOpen(false);
      }
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [tuningOpen]);

  useEffect(() => {
    window.electron?.avatar?.getConfig?.().then((cfg) => {
      const rt = cfg?.renderTuning;
      if (rt) {
        if (Number(rt.fps) > 0) setRenderFps(Number(rt.fps));
        if (Number(rt.pixelRatio) > 0) setRenderPixelRatio(Number(rt.pixelRatio));
        setRenderAntialias(rt.antialias === true);
      }
    });
    // VRM 模型列表拉取 + vrmListChanged 动态刷新（用户 vrm 目录增删/覆盖内置）
    const refreshVrmModels = () => {
      window.electron?.avatar?.listVrmModels?.().then((models) => {
        setAvatarVrmModels(models || []);
      });
    };
    refreshVrmModels();
    const offVrmListChanged = window.electron?.avatar?.onVrmListChanged?.(refreshVrmModels);
    // BVH 动作列表拉取 + 用户 bvh 目录增删动态刷新
    const refreshBvhMotions = () => {
      window.electron?.avatar?.listBvhMotions?.().then((motions) => {
        setBvhMotions(motions || []);
      });
    };
    refreshBvhMotions();
    const offBvhListChanged = window.electron?.avatar?.onBvhListChanged?.(refreshBvhMotions);
    // 宠物列表拉取 + pet-creator 生成/删除动态刷新
    const refreshPets = () => {
      window.electron?.avatar?.listPets?.().then((list) => setPets(list || []));
    };
    refreshPets();
    const offPetListChanged = window.electron?.avatar?.onPetListChanged?.(refreshPets);
    void personaService.refresh().then(() => setPersona(personaService.getActive()));
    return () => {
      offPetListChanged?.();
      offBvhListChanged?.();
      offVrmListChanged?.();
    };
  }, []);

  // 初始预览目标 = 当前角色绑定项（persona/宠物列表双就绪后一次性设定；此后仅用户点击切换）
  const previewInitRef = useRef(false);
  useEffect(() => {
    if (previewInitRef.current || !persona) return;
    if (persona.rendererId === 'pet') {
      if (!pets.length) return; // 宠物列表未就绪，等下一轮
      const pet = pets.find((p) => p.id === persona.petId)
        ?? pets.find((p) => p.id === 'zhai-xiaomei') // 主进程 DEFAULT_PET_ID 同步值
        ?? pets[0];
      previewInitRef.current = true;
      setPreviewTarget({ rendererId: 'pet', key: pet.sheetDataUrl ?? pet.staticPath ?? null });
    } else {
      if (!avatarVrmModels.length) return; // 模型列表未就绪，等下一轮
      // 旧扁平持久化路径经 basename 重匹配自愈；失效/未配置回退第一个
      const hit = matchVrmModel(avatarVrmModels, persona.vrmModelPath) ?? avatarVrmModels[0];
      previewInitRef.current = true;
      setPreviewTarget({ rendererId: 'vrm', key: hit.staticPath });
    }
  }, [persona, pets, avatarVrmModels]);

  // persona 变更回流（切角色/编辑当前角色/模型回写）：刷新绑定角标
  useEffect(() => {
    const unsubscribe = personaService.subscribe(() => {
      setPersona(personaService.getActive());
    });
    return unsubscribe;
  }, []);

  const isVrmPreview = previewTarget?.rendererId !== 'pet';
  // 当前角色绑定的 VRM 模型（旧扁平持久化路径经 basename 重匹配，迁移后角标不丢）
  const boundVrmModel = persona != null && persona.rendererId !== 'pet'
    ? (avatarVrmModels.find((m) => m.staticPath === persona.vrmModelPath) ?? matchVrmModel(avatarVrmModels, persona.vrmModelPath))
    : null;

  return (
    <div className="space-y-8">
      {/* 「形象」展示模块 Panel：舞台+右侧动作面板 + 下方两类缩略图（点击仅预览，绑定在角色页） */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <div className="flex items-center justify-between gap-3 mb-3">
          <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text">
            {i18nService.t('appearanceShowcaseTitle') || '形象展示'}
          </h4>
          {onManagePersona && (
            <button
              type="button"
              onClick={onManagePersona}
              className="shrink-0 px-3 py-1.5 text-sm rounded-lg border border-claude-accent text-claude-accent hover:bg-claude-accent/10 transition-colors"
            >
              {i18nService.t('personaManageBtn')}
            </button>
          )}
        </div>

        {/* 舞台行：左放大实时动画 + 右动作面板（参照 Codex 宠物页 controls 布局） */}
        <div className="flex items-stretch gap-3">
          <div className="flex-1 min-w-0 relative">
            <AvatarStage ref={stageRef} target={previewTarget} onBusy={setShowcaseBusy} />
            {/* 自定义按钮（仅仿真形象）：舞台右下角，唤起渲染调参弹框 */}
            {isVrmPreview && (
              <button
                type="button"
                onClick={() => setTuningOpen(true)}
                className="absolute bottom-2 right-2 px-2.5 py-1 text-xs rounded-lg border border-claude-border dark:border-claude-darkBorder bg-claude-surface/90 dark:bg-claude-darkSurface/90 backdrop-blur-sm text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
              >
                {i18nService.t('avatarCustomizeBtn') || '自定义'}
              </button>
            )}
          </div>
          <div className="w-[248px] shrink-0 flex flex-col gap-3">
            {/* 动作面板：宠物=9 种固定动画（持久高亮）/ VRM=一次性手势 + 更多动作入口 */}
            <div className="flex-1 border rounded-xl dark:border-claude-darkBorder border-claude-border p-3 flex flex-col">
              <h5 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
                {i18nService.t('avatarActionsTitle') || '动作'}
              </h5>
              <p className="text-[11px] text-claude-textSecondary dark:text-claude-darkTextSecondary mb-2">
                {i18nService.t('avatarActionsHint') || '点击动作在舞台即时播放'}
              </p>
              {previewTarget === null ? (
                <div className="flex-1 flex items-center justify-center text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                  …
                </div>
              ) : isVrmPreview ? (
                <div className="grid grid-cols-3 gap-1.5">
                  {VRM_GESTURES.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => stageRef.current?.playGesture(g)}
                      className="px-1 py-1.5 text-xs rounded-lg border border-claude-border dark:border-claude-darkBorder text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors truncate"
                    >
                      {i18nService.t(gestureLabelKey(g)) || g}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-1.5">
                  {PET_ACTIONS.map(({ id, labelKey }) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={pinnedPetAnim === id}
                      onClick={() => {
                        setPinnedPetAnim(id);
                        stageRef.current?.playPetAnimation(id);
                      }}
                      className={`px-1 py-1.5 text-xs rounded-lg border transition-colors truncate ${
                        pinnedPetAnim === id
                          ? 'border-claude-accent bg-claude-accent/10 text-claude-accent'
                          : 'border-claude-border dark:border-claude-darkBorder text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                      }`}
                    >
                      {i18nService.t(labelKey) || id}
                    </button>
                  ))}
                </div>
              )}
              {/* 更多动作（仅 VRM）：展开舞台下方的表情/BlendShape/BVH 区（测试VRM弹窗迁入） */}
              {isVrmPreview && (
                <div className="flex justify-end mt-2">
                  <button
                    type="button"
                    onClick={() => setMoreOpen((v) => !v)}
                    className="px-2.5 py-1 text-xs rounded-lg border border-claude-border dark:border-claude-darkBorder text-claude-textSecondary dark:text-claude-darkTextSecondary hover:text-claude-accent hover:border-claude-accent transition-colors"
                  >
                    {moreOpen ? i18nService.t('collapse') || '收起' : i18nService.t('more') || '更多'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 更多动作区（仅 VRM 展开）：表情状态 / BlendShape 表情 / BVH 全身动作，全部驱动舞台 */}
        {moreOpen && isVrmPreview && (
          <div className="mt-3 border rounded-xl dark:border-claude-darkBorder border-claude-border p-3 space-y-4">
            {/* 表情状态 */}
            <div>
              <h5 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-2">
                {i18nService.t('avatarStateTest') || '表情测试'}
              </h5>
              <div className="flex flex-wrap gap-2">
                {VRM_STATES.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => stageRef.current?.playAvatarState(s)}
                    className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                  >
                    {i18nService.t('avatarState' + s.charAt(0).toUpperCase() + s.slice(1)) || s}
                  </button>
                ))}
              </div>
            </div>

            {/* BlendShape 表情（applyActions 驱动，需复位时点 neutral 或切换预览） */}
            <div>
              <h5 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-2">
                {i18nService.t('avatarBlendShapeTest') || 'BlendShape 表情测试'}
              </h5>
              <div className="flex flex-wrap gap-2">
                {VRM_EXPRESSIONS.map((expr) => (
                  <button
                    key={expr}
                    type="button"
                    onClick={() => stageRef.current?.playExpression(expr)}
                    className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                  >
                    {i18nService.t('avatarExpr' + expr.charAt(0).toUpperCase() + expr.slice(1)) || expr}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => stageRef.current?.resetExpression()}
                  className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder text-claude-textSecondary dark:text-claude-darkTextSecondary hover:text-claude-accent hover:border-claude-accent transition-colors"
                >
                  {i18nService.t('clear') || '清空'}
                </button>
              </div>
            </div>

            {/* BVH 全身动作（CMU 动捕库，VRM 渲染链） */}
            <div>
              <h5 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-2">
                {i18nService.t('avatarBvhDanceTest') || 'BVH 动作测试'}
              </h5>
              <div className="space-y-3">
                {BVH_GROUPS.map(({ group, labelKey }) => (
                  <div key={group}>
                    <p className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary mb-2">
                      {i18nService.t(labelKey)}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {filterBvhMotionsByGroup(bvhMotions, group).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => stageRef.current?.playBvh(m.path)}
                          className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                        >
                          {i18nService.getLanguage() === 'zh' ? m.zh : m.en}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => stageRef.current?.stopBvh()}
                    className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                  >
                    {i18nService.t('avatarBvhDanceStop') || '停止动作'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <p className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary mt-2">
          {i18nService.t('appearanceShowcaseHint') ||
            '点击下方缩略图仅预览效果；虚拟形象实际使用的形象在「角色」页中绑定'}
        </p>

        {/* 仿真形象（VRM）缩略图：当前角色绑定项高亮描边 + 角标 */}
        <div className="mt-4">
          <div className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-2">
            {i18nService.t('avatarRendererVrm') || '仿真形象'}
          </div>
          <div className="flex flex-wrap gap-2">
            {avatarVrmModels.map((m) => {
              const bound = boundVrmModel != null && boundVrmModel.staticPath === m.staticPath;
              return (
                <button
                  key={m.id}
                  type="button"
                  title={m.description || m.displayName}
                  disabled={showcaseBusy}
                  onClick={() => setPreviewTarget({ rendererId: 'vrm', key: m.staticPath })}
                  className={`w-[88px] flex flex-col items-center gap-1.5 p-2 rounded-lg border transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                    bound
                      ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                      : 'border-claude-border dark:border-claude-darkBorder hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                  }`}
                >
                  <VrmThumb model={m} />
                  <span className="text-xs text-claude-text dark:text-claude-darkText truncate w-full text-center">
                    {m.displayName}
                    {m.source === 'user' && (
                      <span className="ml-1 px-1 rounded bg-claude-accent/15 text-claude-accent text-[10px]">
                        {i18nService.t('avatarPetCustomBadge') || '自定义'}
                      </span>
                    )}
                    {m.gender && m.gender !== 'unset' && <GenderBadge gender={m.gender} />}
                  </span>
                  {bound && (
                    <span className="px-1 rounded bg-claude-accent/15 text-claude-accent text-[10px]">
                      {i18nService.t('appearanceBoundBadge') || '当前使用'}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* 卡通宠物缩略图：hover 播放 idle 动画预览 */}
        <div className="mt-4">
          <div className="flex items-center justify-between gap-3 mb-2">
            <div className="text-sm font-medium dark:text-claude-darkText text-claude-text">
              {i18nService.t('avatarRendererPet') || '卡通形象'}
            </div>
            {onChatPrefill && (
              <button
                type="button"
                onClick={() => onChatPrefill(i18nService.t('avatarPetCreatePrompt'))}
                className="shrink-0 px-3 py-1 text-xs rounded-lg border border-claude-accent text-claude-accent hover:bg-claude-accent/10 transition-colors"
              >
                {i18nService.t('avatarPetCreateBtn') || '创建卡通形象'}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {pets.map((p) => {
              const bound = persona != null && persona.rendererId === 'pet' && persona.petId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  title={p.description}
                  disabled={showcaseBusy}
                  onMouseEnter={() => setHoverPet(p.id)}
                  onMouseLeave={() => setHoverPet((cur) => (cur === p.id ? null : cur))}
                  onClick={() => setPreviewTarget({ rendererId: 'pet', key: p.sheetDataUrl ?? p.staticPath ?? null })}
                  className={`w-[104px] flex flex-col items-center gap-1.5 p-2 rounded-lg border transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                    bound
                      ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                      : 'border-claude-border dark:border-claude-darkBorder hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                  }`}
                >
                  <PetSpriteIcon sheetUrl={petSheetUrl(p)} animate={hoverPet === p.id} />
                  <span className="text-xs text-claude-text dark:text-claude-darkText truncate w-full text-center">
                    {p.displayName}
                    {p.source === 'user' && (
                      <span className="ml-1 px-1 rounded bg-claude-accent/15 text-claude-accent text-[10px]">
                        {i18nService.t('avatarPetCustomBadge') || '自定义'}
                      </span>
                    )}
                  </span>
                  {bound && (
                    <span className="px-1 rounded bg-claude-accent/15 text-claude-accent text-[10px]">
                      {i18nService.t('appearanceBoundBadge') || '当前使用'}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary mt-2">
            {i18nService.t('avatarPetCreateHint') ||
              '想拥有专属卡通形象？点击右上角「创建卡通形象」跳到对话直接生成，生成后自动出现在这里'}
          </p>
        </div>
      </div>

      {/* 渲染调参弹框（仅仿真形象，「自定义」唤起；双派发生效） */}
      {tuningOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center modal-backdrop"
          onClick={() => setTuningOpen(false)}
        >
          <div
            className="dark:bg-claude-darkSurface bg-claude-surface dark:border-claude-darkBorder border-claude-border border rounded-2xl p-6 w-[420px] max-w-[90vw] max-h-[80vh] overflow-y-auto shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold dark:text-claude-darkText text-claude-text">
                {i18nService.t('avatarRenderTuningTitle') || '渲染调参'}
              </h3>
              <button
                type="button"
                onClick={() => setTuningOpen(false)}
                className="px-3 py-1.5 text-sm rounded-lg border border-claude-border dark:border-gray-600 text-claude-text dark:text-claude-darkText hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                {i18nService.t('close') || '关闭'}
              </button>
            </div>
            <div className="space-y-3">
              {/* FPS 上限 */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {i18nService.t('avatarRenderFps') || '帧率上限（FPS）'}
                  </span>
                  <span className="text-xs tabular-nums dark:text-claude-darkText text-claude-text w-8 text-right">
                    {renderFps}
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={60}
                  step={5}
                  value={renderFps}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    if (Number.isFinite(v)) void applyTuning({ fps: v });
                  }}
                  className="w-full accent-claude-accent cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-claude-textSecondary dark:text-claude-darkTextSecondary mt-0.5">
                  <span>10</span>
                  <span>{i18nService.t('avatarRenderFpsDefault') || '30（默认）'}</span>
                  <span>60</span>
                </div>
              </div>

              {/* 像素比 */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {i18nService.t('avatarRenderPixelRatio') || '像素比（pixelRatio）'}
                  </span>
                  <span className="text-xs tabular-nums dark:text-claude-darkText text-claude-text w-8 text-right">
                    ×{renderPixelRatio.toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.25}
                  value={renderPixelRatio}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    if (Number.isFinite(v)) void applyTuning({ pixelRatio: v });
                  }}
                  className="w-full accent-claude-accent cursor-pointer"
                />
                <div className="flex justify-between text-[10px] text-claude-textSecondary dark:text-claude-darkTextSecondary mt-0.5">
                  <span>×0.50</span>
                  <span>{i18nService.t('avatarRenderPixelRatioDefault') || '×1（默认）'}</span>
                  <span>×2.00</span>
                </div>
              </div>

              {/* 抗锯齿（切换需换 WebGL 上下文，画面会闪一下） */}
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary pr-2">
                  {i18nService.t('avatarRenderAntialias') || '抗锯齿'}
                </span>
                <Toggle on={renderAntialias} onClick={() => void applyTuning({ antialias: !renderAntialias })} />
              </label>

              <button
                type="button"
                onClick={() => void applyTuning({ fps: 30, pixelRatio: 1, antialias: false })}
                className="w-full px-3 py-1.5 text-xs rounded-lg border border-claude-border dark:border-claude-darkBorder text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
              >
                {i18nService.t('avatarRenderReset') || '恢复默认'}
              </button>
              <p className="text-[10px] text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {i18nService.t('avatarRenderHint') || ''}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AvatarTab;
