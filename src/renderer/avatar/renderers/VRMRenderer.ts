// VRMRenderer - Three.js + VRM implementation of AvatarRenderer.
// three and @pixiv/three-vrm are dynamically imported so the 3D stack loads
// only when the avatar window needs it.

import type {
  AvatarRenderer,
  AvatarStateSnapshot,
  AvatarStateName,
  GestureName,
} from '../types';

// Cached bone references to avoid getNormalizedBoneNode every frame.
interface BoneCache {
  head: any;
  neck: any;
  spine: any;
  chest: any;
  hips: any;
  leftUpperArm: any;
  leftLowerArm: any;
  rightUpperArm: any;
  rightLowerArm: any;
  leftHand: any;
  rightHand: any;
  leftUpperLeg: any;
  leftLowerLeg: any;
  leftFoot: any;
  rightUpperLeg: any;
  rightLowerLeg: any;
  rightFoot: any;
  leftShoulder: any;
  rightShoulder: any;
}


let vrmInstanceCount = 0;

export class VRMRenderer implements AvatarRenderer {
  readonly id = 'vrm';
  private instanceId = ++vrmInstanceCount;
  readonly displayName = 'VRM (Three.js)';

  private scene: any = null;
  private camera: any = null;
  private renderer: any = null;
  private currentVrm: any = null;
  private currentModelId: string | null = null;
  // 已加载模型缓存（换回免重新 fetch+parse+decode+BVH 重定向）：LRU 容量 1，
  // 常驻最多"当前+1 份"。条目只在被逐出/超时/整体 dispose 时 deepDispose 释放。
  // TTL：缓存后超过 MODEL_CACHE_TTL_MS 仍未被换回，定时器自动销毁条目归还内存
  // （防来回切换的收益窗口就几分钟，长期挂着白占几十 MB 不划算）。
  private modelCache = new Map<string, { vrm: any; rigSign: number }>();
  private static readonly MODEL_CACHE_MAX = 1;
  private static readonly MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
  private modelCacheTimer: ReturnType<typeof setTimeout> | null = null;
  private currentModelPath: string | null = null;
  private clock: any = null;
  private hemiLight: any = null;
  private dirLight: any = null;
  private bones: BoneCache | null = null;
  private loadingModel = false;
  // loadModel 动态导入的 VRMUtils 缓存：dispose（同步）复用其 deepDispose 做全量释放
  private vrmUtils: any = null;
  private resizeObserver: ResizeObserver | null = null;
  private bvhMixer: any = null;
  private bvhAction: any = null;
  private bvhPlaying = false;
  // 重定向后 AnimationClip 缓存（idle 轮播会反复播放同一批文件，避免每次重新
  // fetch/parse/retarget）。键 = currentModelId + '::' + bvhPath —— retarget 结果
  // 绑定模型 T-pose 骨架，换模型必失效；只缓存 clip（track 按骨骼名绑定），
  // mixer/action 每次重建。loadModel/dispose 清空。
  private bvhClipCache = new Map<string, any>();
  // BVH 播放期间十指半握前各指节 normalized 旋转快照（停止时还原；模型随
  // loadModel 先走 stopBvhDance，快照不会跨模型）
  private bvhFingerSaved: { nb: any; x: number; y: number; z: number }[] = [];

  private restPose: { leftUpperArmZ: number; rightUpperArmZ: number } = {
    leftUpperArmZ: 0,
    rightUpperArmZ: 0,
  };
  private restHipsY = 0;
  private restHipsX = 0;

  // VRM1(1.0) 与 VRM0(0.x) 的 normalized 骨架轴约定互为镜像（探针 #2 实测：同样
  // lua.rotation.z=+1.3，v0 左手下落、v1 左手举起；两者均为右手系且仅差绕 Y 的 π，
  // 故按共轭关系对 v1 的欧拉 x/z 分量取反、y 保持）。全部程序化姿势按 v0 校准，
  // v1 需乘 rigSign(-1)。BVH 走 raw 骨骼 + 世界空间重定向，不受此影响。
  private rigSign = 1;

  private updateCount = 0;

  // --- 渲染降载参数（测试VRM弹窗热调，avatar:renderTuning）---
  // 像素比默认固定 1（不跟随 HiDPI ×2）、antialias 默认关：WARP 软渲（云主机）
  // 下像素填充/光栅是 CPU 大头。antialias 是 WebGL 上下文创建参数，改动需换
  // 上下文重建（rebuildRenderer）；pixelRatio 可热应用（setPixelRatio+resize）。
  private renderPixelRatio = 1;
  private renderAntialias = false;
  // 当前上下文实际创建时用的 antialias（attachRenderer 写入）：调参时与之
  // 对比判定是否需要换上下文重建。
  private appliedAntialias = false;

  // --- WebGL context loss recovery ---
  private THREE: any = null;
  private container: HTMLElement | null = null;
  private contextLost = false;
  private rebuilding = false;
  private restoreTimer: number | null = null;
  private lossTimestamps: number[] = [];

  private onWebglContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    console.error('[VRMRenderer#' + this.instanceId + '] WebGL context LOST');
    if (this.restoreTimer !== null) { clearTimeout(this.restoreTimer); this.restoreTimer = null; }
    const now = performance.now();
    this.lossTimestamps = this.lossTimestamps.filter((t) => now - t < 60_000);
    this.lossTimestamps.push(now);
    // 反复丢失时拉长重建间隔（2s → 5s → 15s），避免死循环空耗；底层恢复后自动回来
    const n = this.lossTimestamps.length;
    const delay = n <= 1 ? 2000 : n === 2 ? 5000 : 15000;
    if (n > 1) console.warn('[VRMRenderer#' + this.instanceId + '] context lost ' + n + 'x in 60s, rebuild in ' + delay + 'ms');
    // 浏览器未自动恢复（webglcontextrestored）则到点换新上下文重建
    this.restoreTimer = window.setTimeout(() => {
      this.restoreTimer = null;
      if (this.contextLost) this.rebuildRenderer();
    }, delay);
  };

  private onWebglContextRestored = (): void => {
    console.log('[VRMRenderer#' + this.instanceId + '] WebGL context restored');
    this.contextLost = false;
    if (this.restoreTimer !== null) { clearTimeout(this.restoreTimer); this.restoreTimer = null; }
  };

  // 创建 WebGLRenderer（新 canvas 新上下文）；scene/camera/model 由调用方持有并复用
  private attachRenderer(container: HTMLElement): void {
    // 降载三件套（云主机 WARP 软渲场景，像素填充/光栅成本大降）：
    // antialias 关（WARP 下 MSAA 开销显著）、pixelRatio 固定 1（不再跟随 HiDPI ×2）
    const renderer = new this.THREE.WebGLRenderer({ alpha: true, antialias: this.renderAntialias });
    // 诊断：WebGL 实际后端（UNMASKED_RENDERER_WEBGL）。SwiftShader/llvmpipe/software
    // = 软件渲染（CPU，吃主线程）；显卡名（Intel/NVIDIA/AMD）= 硬件加速（GPU）。
    // 排查"虚拟形象为什么用 CPU 渲染"的第一手证据，上下文重建时同样会打出。
    try {
      const gl = renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null;
      const backend = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'info-unavailable';
      // WARP 判定：Microsoft Basic Render Driver 是 Windows 无真实显卡时的纯 CPU 模拟
      // 适配器（云主机常见），走 D3D11 接口但底层 CPU 光栅，必须归为软渲。
      const isSoftware = /swiftshader|llvmpipe|software|basic render driver|warp/i.test(backend);
      console.log(`[VRMRenderer#${this.instanceId}] WebGL backend: ${backend} (${isSoftware ? 'SOFTWARE / CPU' : 'HARDWARE / GPU'})`);
    } catch { /* 诊断失败不影响渲染 */ }
    renderer.setPixelRatio(this.renderPixelRatio);
    this.appliedAntialias = this.renderAntialias;
    renderer.setClearColor(0x000000, 0);
    const canvas = renderer.domElement as HTMLCanvasElement;
    // Ensure canvas fills the container (fixes model offset when CSS size != buffer size).
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.addEventListener('webglcontextlost', this.onWebglContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.onWebglContextRestored, false);
    container.appendChild(canvas);
    this.renderer = renderer;
    this.contextLost = false;
    this.rebuilding = false;
    this.resize(container.clientWidth || 600, container.clientHeight || 800);
  }

  private teardownRenderer(): void {
    if (this.restoreTimer !== null) { clearTimeout(this.restoreTimer); this.restoreTimer = null; }
    if (this.renderer) {
      const canvas = this.renderer.domElement as HTMLCanvasElement;
      canvas.removeEventListener('webglcontextlost', this.onWebglContextLost);
      canvas.removeEventListener('webglcontextrestored', this.onWebglContextRestored);
      try { this.renderer.dispose(); } catch { /* ignore */ }
      canvas.parentNode?.removeChild(canvas);
      this.renderer = null;
    }
  }

  // 上下文丢失且未自动恢复：丢弃死上下文，换新 canvas 原地重建（模型无需重载）
  private rebuildRenderer(): void {
    if (this.rebuilding || !this.container) return;
    this.rebuilding = true;
    console.warn('[VRMRenderer#' + this.instanceId + '] rebuilding WebGL renderer after context loss');
    try {
      this.teardownRenderer();
      this.attachRenderer(this.container);
      console.log('[VRMRenderer#' + this.instanceId + '] WebGL renderer rebuilt');
    } catch (e) {
      console.error('[VRMRenderer#' + this.instanceId + '] rebuild FAILED:', e);
      // 新上下文也拿不到：保持丢失态，按退避节奏继续重试
      this.contextLost = true;
      if (this.restoreTimer === null) {
        this.restoreTimer = window.setTimeout(() => {
          this.restoreTimer = null;
          if (this.contextLost) this.rebuildRenderer();
        }, 15000);
      }
    } finally {
      this.rebuilding = false;
    }
  }

  async init(container: HTMLElement): Promise<void> {
    console.log('[VRMRenderer#' + this.instanceId + '] init starting');
    const THREE = await import('three');
    this.THREE = THREE;
    this.container = container;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 20);
    this.camera.position.set(0, 0.9, 3.0);
    this.camera.lookAt(0, 0.95, 0);
    this.attachRenderer(container);
    console.log("[VRMRenderer#" + this.instanceId + "] container size: " + (container.clientWidth || 0) + "x" + (container.clientHeight || 0) + " window: " + window.innerWidth + "x" + window.innerHeight);
    // Observe container size changes and keep canvas in sync.
    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const cw = entry.contentRect.width;
        const ch = entry.contentRect.height;
        if (cw > 0 && ch > 0) {
          this.resize(cw, ch);
        }
      }
    });
    this.resizeObserver.observe(container);

    console.log('[VRMRenderer#' + this.instanceId + '] WebGLRenderer context:', !!this.renderer?.getContext(), 'canvas size:', container.clientWidth, 'x', container.clientHeight);
    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0x444444, 1.0);
    this.hemiLight.position.set(0, 1, 0);
    this.scene.add(this.hemiLight);
    this.dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    this.dirLight.position.set(1, 1.5, 1);
    this.scene.add(this.dirLight);
    this.clock = new THREE.Clock();
    console.log('[VRMRenderer#' + this.instanceId + '] init complete');
  }

  async loadModel(modelPath: string, data?: Uint8Array): Promise<void> {
    if (!this.scene) { console.log('[VRMRenderer#' + this.instanceId + '] loadModel SKIP: no scene'); return; }
    if (this.loadingModel) { console.log('[VRMRenderer#' + this.instanceId + '] loadModel SKIP: already loading'); return; }
    this.loadingModel = true;
    console.log('[VRMRenderer#' + this.instanceId + '] loadModel START:', modelPath);
    try {
      const THREElib: any = await import('three');
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const { VRMLoaderPlugin, VRMUtils } = await import('@pixiv/three-vrm');
      this.vrmUtils = VRMUtils;
      if (this.currentVrm) {
        // 先停掉进行中的 BVH 动作：mixer/clipAction 绑定旧模型骨骼，不清理会让
        // 整个旧模型（场景树+几何+材质，~20MB JS 堆）滞留在 bvhMixer 引用链上无法 GC；
        // 且 bvhPlaying 残留 true 会让新模型僵住（autoUpdateHumanBones=false + update 早退）。
        // 必须在 currentVrm 置空前调用（uncacheRoot/同步标志恢复依赖旧模型引用）。
        this.stopBvhDance();
        this.scene.remove(this.currentVrm.scene);
        // 旧模型入缓存（换回时免重新加载），容量外逐出并销毁；
        // 重复选同一路径不缓存，保持"重选同模型=重新加载"的原语义
        const prevPath = this.currentModelPath;
        if (prevPath && prevPath !== modelPath) {
          this.modelCache.set(prevPath, { vrm: this.currentVrm, rigSign: this.rigSign });
          this.evictModelCache(VRMUtils);
          this.armModelCacheTimer();
        } else {
          VRMUtils.deepDispose(this.currentVrm.scene);
        }
        this.currentVrm = null;
        this.bones = null;
        // 缓存 clip 绑定旧模型骨架，随旧模型卸载一并失效（换回时重定向重新计算）
        this.bvhClipCache.clear();
      }

      // 缓存命中：直接复用已加载模型。rotateVRM0/水平居中/手臂姿势已在首次加载时
      // 施加（居中是非幂等的相对变换，不重复施加），此处仅重新提取骨骼引用并挂回场景。
      const cached = this.modelCache.get(modelPath);
      if (cached) {
        this.modelCache.delete(modelPath);
        // 容量 1：命中后缓存已空，撤掉超时定时器（模型已回到场景使用中）
        this.clearModelCacheTimer();
        this.rigSign = cached.rigSign;
        this.setupVrmBones(cached.vrm);
        this.scene.add(cached.vrm.scene);
        this.currentVrm = cached.vrm;
        this.currentModelId = modelPath.split('/').pop() || modelPath;
        this.currentModelPath = modelPath;
        console.log('[VRMRenderer#' + this.instanceId + '] loadModel DONE (cache hit):', this.currentModelId, 'bones:', !!this.bones);
        return;
      }

      const loader = new GLTFLoader();
      loader.register((parser: any) => new VRMLoaderPlugin(parser));
      let gltf: any;
      if (data) {
        // 用户模型（user-vrm:// 标记经 IPC 二进制下发）：parse 直接消费。
        // byteOffset/byteLength 防视图偏移，必要时取精确切片。
        const ab = (
          data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
            ? data.buffer
            : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        ) as ArrayBuffer;
        gltf = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject));
      } else {
        const baseUrl = import.meta.env.BASE_URL || '/';
        const url = baseUrl + modelPath;
        console.log('[VRMRenderer#' + this.instanceId + '] loadModel: loading URL:', url);
        gltf = await loader.loadAsync(url);
      }
      if (!this.scene) { console.log('[VRMRenderer#' + this.instanceId + '] loadModel ABORT: scene disposed during load'); return; }
      const vrm = gltf.userData.vrm;
      if (!vrm) throw new Error('Loaded file is not a valid VRM model');
      console.log('[VRMRenderer#' + this.instanceId + '] loadModel: gltf loaded, vrm:', !!vrm);
      // rotateVRM0 把 v0 模型从原生 −Z 转到 +Z，与 v1 原生朝向对齐（探针实测：
      // keito/toma 原生 −Z、mira/nan 原生 +Z）。之后所有模型统一面向 +Z（镜头），
      // 左手位于 +X —— 程序化姿势与 BVH 重定向均按此帧校准。切勿再叠加 π：
      // 会把 v1 模型转到背对镜头，左右镜像导致动作全乱。
      VRMUtils.rotateVRM0(vrm);
      // vendored three-vrm 的 metaVersion 取值为 "0"/"1"（官方包是 "0.x"/"1.0"，此处兼容两种）
      const metaVer = String((vrm.meta as any)?.metaVersion ?? '');
      this.rigSign = metaVer.startsWith('0') ? 1 : -1;

      // Center the model horizontally: compute bounding box and offset X so the
      // model midpoint aligns with the camera center (X=0).
      const box = new THREElib.Box3().setFromObject(vrm.scene);
      const centerX = (box.min.x + box.max.x) / 2;
      vrm.scene.position.x -= centerX;
      this.setupVrmBones(vrm);
      this.scene.add(vrm.scene);
      this.currentVrm = vrm;
      this.currentModelId = modelPath.split('/').pop() || modelPath;
      this.currentModelPath = modelPath;
      console.log('[VRMRenderer#' + this.instanceId + '] loadModel DONE:', this.currentModelId, 'bones:', !!this.bones, 'humanoid:', !!vrm.humanoid);
    } catch (e) {
      console.error('[VRMRenderer#' + this.instanceId + '] loadModel FAILED:', e);
      throw e;
    } finally {
      this.loadingModel = false;
    }
  }

  /** 应用手臂自然下垂姿势并提取骨骼引用/静止位姿（首次加载与缓存命中复用共用；
   *  旋转均为绝对赋值，幂等可重复调用） */
  private setupVrmBones(vrm: any): void {
    const humanoid = vrm.humanoid;
    this.bones = null;
    if (!humanoid) return;
    const k = this.rigSign;
    const leftUpperArm = humanoid.getNormalizedBoneNode('leftUpperArm');
    const rightUpperArm = humanoid.getNormalizedBoneNode('rightUpperArm');
    if (leftUpperArm) leftUpperArm.rotation.z = 1.3 * k;
    if (rightUpperArm) rightUpperArm.rotation.z = -1.3 * k;
    const leftLowerArm = humanoid.getNormalizedBoneNode('leftLowerArm');
    const rightLowerArm = humanoid.getNormalizedBoneNode('rightLowerArm');
    if (leftLowerArm) leftLowerArm.rotation.y = -0.2;
    if (rightLowerArm) rightLowerArm.rotation.y = 0.2;
    this.bones = {
      head: humanoid.getNormalizedBoneNode('head'),
      neck: humanoid.getNormalizedBoneNode('neck'),
      spine: humanoid.getNormalizedBoneNode('spine'),
      chest: humanoid.getNormalizedBoneNode('chest'),
      hips: humanoid.getNormalizedBoneNode('hips'),
      leftUpperArm,
      leftLowerArm,
      rightUpperArm,
      rightLowerArm,
      leftHand: humanoid.getNormalizedBoneNode('leftHand'),
      rightHand: humanoid.getNormalizedBoneNode('rightHand'),
      leftShoulder: humanoid.getNormalizedBoneNode('leftShoulder'),
      rightShoulder: humanoid.getNormalizedBoneNode('rightShoulder'),
      leftUpperLeg: humanoid.getNormalizedBoneNode('leftUpperLeg'),
      leftLowerLeg: humanoid.getNormalizedBoneNode('leftLowerLeg'),
      leftFoot: humanoid.getNormalizedBoneNode('leftFoot'),
      rightUpperLeg: humanoid.getNormalizedBoneNode('rightUpperLeg'),
      rightLowerLeg: humanoid.getNormalizedBoneNode('rightLowerLeg'),
      rightFoot: humanoid.getNormalizedBoneNode('rightFoot'),
    };
    this.restPose.leftUpperArmZ = leftUpperArm?.rotation.z ?? 0;
    this.restPose.rightUpperArmZ = rightUpperArm?.rotation.z ?? 0;
    const hipsNode = humanoid.getNormalizedBoneNode('hips');
    if (hipsNode) { this.restHipsY = hipsNode.position.y; this.restHipsX = hipsNode.position.x; }
  }

  /** 模型缓存容量控制：超出上限逐出最旧条目并 deepDispose 释放 GPU 资源 */
  private evictModelCache(VRMUtils: any): void {
    while (this.modelCache.size > VRMRenderer.MODEL_CACHE_MAX) {
      const oldestKey = this.modelCache.keys().next().value;
      if (oldestKey === undefined) break;
      const entry = this.modelCache.get(oldestKey);
      this.modelCache.delete(oldestKey);
      if (entry) {
        try { VRMUtils.deepDispose(entry.vrm.scene); } catch { /* ignore */ }
      }
    }
    if (this.modelCache.size === 0) this.clearModelCacheTimer();
  }

  /** 超时自动清缓存：TTL 内未被换回的缓存模型 deepDispose 归还内存 */
  private armModelCacheTimer(): void {
    this.clearModelCacheTimer();
    this.modelCacheTimer = setTimeout(() => {
      this.modelCacheTimer = null;
      if (this.modelCache.size === 0) return;
      const entries = [...this.modelCache.values()];
      this.modelCache.clear();
      for (const entry of entries) {
        try { this.vrmUtils?.deepDispose?.(entry.vrm.scene); } catch { /* ignore */ }
      }
      console.log('[VRMRenderer#' + this.instanceId + '] model cache expired after TTL, disposed:', entries.length);
    }, VRMRenderer.MODEL_CACHE_TTL_MS);
  }

  private clearModelCacheTimer(): void {
    if (this.modelCacheTimer) {
      clearTimeout(this.modelCacheTimer);
      this.modelCacheTimer = null;
    }
  }

  getCurrentModelId(): string | null { return this.currentModelId; }
  listAvailableModels(): string[] { return []; }

  update(state: AvatarStateSnapshot, timeMs: number): void {
    this.updateCount++;

    // 上下文丢失/重建期间跳过渲染，避免对死上下文刷错误日志
    if (this.contextLost || this.rebuilding) return;

    // 1. Update VRM spring bones first (may reset bone rotations)
    const delta = this.clock?.getDelta?.() ?? 0.016;
    // BVH dance: mixer drives raw bones directly. vrm.update() 的 normalized→raw
    // 人形同步会覆盖 mixer 姿态，而 AnimationMixer 的变更检测（PropertyMixer 对
    // 与上一帧相同的累积值跳过 setValue）无法把被覆盖的值写回——瞬时静止的骨骼
    // 会跳回 normalized 姿态闪碎。跳舞期间关闭人形同步（autoUpdateHumanBones），
    // 表情/注视/弹簧/材质照常更新，mixer 仍在 vrm.update 之后执行。
    if (this.bvhPlaying && this.bvhMixer) {
      if (this.currentVrm) {
        const humanoid: any = this.currentVrm.humanoid;
        if (humanoid) humanoid.autoUpdateHumanBones = false;
        try { this.currentVrm.update(delta); }
        catch (e) { console.error('[VRMRenderer] vrm.update FAILED:', e); }
        // BVH 期间同样要应用表情/口型（必须在 vrm.update 之后，否则被其重置），
        // 否则"说话 + LLM motion"时嘴型表情全部冻结。
        this.applyExpressions(state);
      }
      try { this.bvhMixer.update(delta); } catch { /* noop */ }
      if (this.renderer && this.scene && this.camera) {
        try { this.renderer.render(this.scene, this.camera); }
        catch (e) { console.error('[VRMRenderer] render FAILED:', e); }
      }
      return;
    }
    if (this.currentVrm) {
      try { this.currentVrm.update(delta); }
      catch (e) { console.error('[VRMRenderer] vrm.update FAILED:', e); }
    }
    // 2. Apply blendShapes from VRM actions (after vrm.update, before render)
    this.applyExpressions(state);


    // 3. Apply bone rotations AFTER vrm.update (which may reset them)
    const b = this.bones;
    if (b) {
      const k = this.rigSign; // v1 镜像骨架：x/z 欧拉分量取反（y 不变），详见字段注释
      if (b.head) { b.head.rotation.z = k * state.headTilt; b.head.rotation.y = state.headYaw; b.head.rotation.x = k * state.headPitch; }
      if (b.neck) { b.neck.rotation.z = k * state.headTilt * 0.5; b.neck.rotation.y = state.headYaw * 0.4; b.neck.rotation.x = k * state.headPitch * 0.4; }
      if (b.chest) { b.chest.rotation.z = k * state.bodyRoll; b.chest.rotation.y = state.bodyYaw; b.chest.rotation.x = k * state.bodyPitch; }
      if (b.spine) { b.spine.rotation.z = k * state.bodyRoll * 0.4; b.spine.rotation.y = state.bodyYaw * 0.3; b.spine.rotation.x = k * state.bodyPitch * 0.3; }
      // 需要精确手臂姿势的手势（通用 raise 通道表达不了"前伸/托腮/贴额头"）：
      // 由渲染层按手势名直接驱动骨骼，带 smoothstep 入场/收场包络。
      // 会话手势（palmOpen~welcome）同走此层：短时精确姿势，避免通用通道
      // 把双臂对称张开（历史反馈：交互中双臂张开不自然）。数值为初版标定，
      // 姿势观感待视觉复验后微调（同 wave/salute 的迭代口径）。
      const g = state.gesture;
      const POSE_GESTURES = ['wave', 'think', 'salute', 'stop',
        'palmOpen', 'emphasize', 'countOff', 'clasp', 'shrug', 'pressDown', 'welcome'] as const;
      type PoseGesture = typeof POSE_GESTURES[number];
      const isPoseGesture = (n: GestureName): n is PoseGesture =>
        (POSE_GESTURES as readonly string[]).includes(n);
      let poseGesture: PoseGesture | null = null;
      let e = 0;
      if (g && isPoseGesture(g.name)) {
        poseGesture = g.name;
        const p = Math.max(0, Math.min(1, (timeMs - g.startTime) / g.duration));
        const env = p < 0.2 ? p / 0.2 : p > 0.8 ? (1 - p) / 0.2 : 1;
        e = env * env * (3 - 2 * env);
      }

      // 前臂静止基准（与通用分支 raise=0 时的写入值一致，e→0 无缝回归）；x 基准随骨架镜像取反
      const lowerRestX = -0.45 * k;
      const lowerRestYL = -0.2;
      const lowerRestYR = 0.2;

      if (poseGesture === 'wave') {
        // 挥手：右上臂抬至侧前（z 因子 0.85）前摆向胸前（y 0.8，手 −0.25/1.45 收到
        // 胸前右前侧，不再甩向右外侧），前臂上折（z 1.55，肘角≈89°）方向≈+Y，
        // 掌心法线 −X 主导（侧对画面，随臂前摆略偏观众）；前臂在矢状面正弦摆动
        // （lower x −0.20∓0.30·osc → 手朝观众前后移动，非左右摆），频率与状态机
        // rightArmWave 通道一致（0.014）。左臂垂放。
        const osc = Math.sin(timeMs * 0.014);
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.85 * e);
          b.rightUpperArm.rotation.y = 0.80 * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) + 0.15 * e;
          b.rightLowerArm.rotation.z = k * 1.55 * e;
          b.rightLowerArm.rotation.x = e * k * (-0.20 - 0.30 * osc);
        }
        if (b.rightHand) {
          b.rightHand.rotation.x = 0;
          b.rightHand.rotation.y = 0;
          b.rightHand.rotation.z = 0;
        }
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ;
          b.leftUpperArm.rotation.y = 0;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL;
          b.leftLowerArm.rotation.z = 0;
          b.leftLowerArm.rotation.x = lowerRestX;
        }
      } else if (poseGesture === 'think') {
        // 托腮思考（2026-10-28 回退原系数：掌心翻正/全臂 IK 两轮重标定观感均
        // 不理想，用户拍板不再迭代——肘沉胸口、前臂深屈朝上、手到下巴，腕在
        // 脸颊 (0.06,1.39,0.16) 的原始版本）。上臂近垂放（z 因子 0.05）肘沉
        // 胸口，前臂深屈（y −2.40）并外旋（x 0.65）令前臂朝上、手到下巴，
        // 掌心朝上内——肘低手高。右臂垂放。
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ * (1 - 0.05 * e);
          b.leftUpperArm.rotation.y = -0.20 * e;
          b.leftUpperArm.rotation.x = k * 0.70 * e;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL * (1 - e) - 2.40 * e;
          b.leftLowerArm.rotation.z = k * 0.65 * e;
          b.leftLowerArm.rotation.x = lowerRestX * (1 - e) + k * 0.65 * e;
        }
        if (b.leftHand) {
          b.leftHand.rotation.y = -0.35 * e;
          b.leftHand.rotation.z = k * 0.4 * e;
        }
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ;
          b.rightUpperArm.rotation.y = 0;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR;
          b.rightLowerArm.rotation.z = 0;
          b.rightLowerArm.rotation.x = lowerRestX;
        }
      } else if (poseGesture === 'salute') {
        // 敬礼：右上臂抬至近肩高（0.7）前摆适中（y 1.0，臂朝右前而非正前，手 −0.22
        // 在右眉侧），前臂上折近竖直（z 1.55、屈曲 y 1.65，肘角 90°），指尖到眉
        // （1.43，眉≈1.47）；手指朝上（+Y 0.95），腕 x 0.8/z −0.5 令掌心法线≈
        // (0.94,−0.26,−0.20) 朝内下、对脖子方向余弦 0.82，观众看手背侧缘。
        // 左臂垂放。
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.7 * e);
          b.rightUpperArm.rotation.y = 1.00 * e;
          b.rightUpperArm.rotation.x = k * 0.1 * e;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) + 1.65 * e;
          b.rightLowerArm.rotation.z = k * 1.55 * e;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) - k * 0.15 * e;
        }
        if (b.rightHand) {
          b.rightHand.rotation.x = k * 0.8 * e;
          b.rightHand.rotation.y = 0;
          b.rightHand.rotation.z = -0.5 * e * k;
        }
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ;
          b.leftUpperArm.rotation.y = 0;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL;
          b.leftLowerArm.rotation.z = 0;
          b.leftLowerArm.rotation.x = lowerRestX;
        }
      } else if (poseGesture === 'stop') {
        // 停止：双上臂半抬（z 因子 0.55）前送（y ±0.95）肘收体侧，前臂上折（z ∓0.95，
        // 肘角≈58°）方向朝前上，双手推至胸前（高 1.25，前 0.31），掌心朝观众
        // （法线 Z≈0.92）。旧版前臂近伸直（肘角 38°）掌心朝下已废弃。
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ * (1 - 0.55 * e);
          b.leftUpperArm.rotation.y = -0.95 * e;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.55 * e);
          b.rightUpperArm.rotation.y = 0.95 * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL * (1 - e) - 0.40 * e;
          b.leftLowerArm.rotation.z = -0.95 * e * k;
          b.leftLowerArm.rotation.x = lowerRestX * (1 - e) - k * 0.1 * e;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) + 0.40 * e;
          b.rightLowerArm.rotation.z = 0.95 * e * k;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) - k * 0.1 * e;
        }
        if (b.leftHand) {
          b.leftHand.rotation.y = -0.3 * e;
          b.leftHand.rotation.z = -0.7 * e * k;
        }
        if (b.rightHand) {
          b.rightHand.rotation.y = 0.3 * e;
          b.rightHand.rotation.z = 0.7 * e * k;
        }
      } else if (poseGesture === 'palmOpen') {
        // 双手摊开：双上臂半抬前送（z 因子 0.30，y ∓0.50），肘中等内折（z ∓0.90），
        // 前臂外旋（y 向掌心向上）+ 手腕展开（z 外撇）——"你看/就是这样"的开放姿态。
        // 左右镜像：左臂 y/前臂 z 取负号（与 stop 分支同规）。
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ * (1 - 0.30 * e);
          b.leftUpperArm.rotation.y = -0.50 * e;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.30 * e);
          b.rightUpperArm.rotation.y = 0.50 * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL * (1 - e) + 0.55 * e;
          b.leftLowerArm.rotation.z = -0.90 * e * k;
          b.leftLowerArm.rotation.x = lowerRestX * (1 - e) + k * 0.10 * e;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) - 0.55 * e;
          b.rightLowerArm.rotation.z = 0.90 * e * k;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) + k * 0.10 * e;
        }
        if (b.leftHand) {
          b.leftHand.rotation.x = -0.20 * e * k;
          b.leftHand.rotation.z = -0.35 * e * k;
        }
        if (b.rightHand) {
          b.rightHand.rotation.x = -0.20 * e * k;
          b.rightHand.rotation.z = 0.35 * e * k;
        }
      } else if (poseGesture === 'emphasize') {
        // 右掌前推强调：右上臂抬至侧前（z 因子 0.45）前摆（y 0.88，随 1.6Hz 泵动
        // ±0.08 前后推收），肘半折（z 0.70）前臂微外旋掌心朝观众，左臂垂放。
        const pump = 0.5 + 0.5 * Math.sin(timeMs * 0.008);
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.45 * e);
          b.rightUpperArm.rotation.y = (0.88 + 0.08 * pump) * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) - 0.15 * e;
          b.rightLowerArm.rotation.z = 0.70 * e * k;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) - k * 0.05 * e;
        }
        if (b.rightHand) {
          b.rightHand.rotation.x = -0.25 * e * k;
          b.rightHand.rotation.y = 0;
          b.rightHand.rotation.z = 0.15 * e * k;
        }
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ;
          b.leftUpperArm.rotation.y = 0;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL;
          b.leftLowerArm.rotation.z = 0;
          b.leftLowerArm.rotation.x = lowerRestX;
        }
      } else if (poseGesture === 'countOff') {
        // 列举比划：右上臂半抬前送（z 因子 0.35，y 0.72 基线），肘上折（z 1.15）
        // 前臂横在胸前，上臂 y 随 ~1.3Hz 水平轻点（±0.16，约三下），手微收（point 姿态）。
        const tick = Math.sin(timeMs * 0.008);
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.35 * e);
          b.rightUpperArm.rotation.y = (0.72 + 0.16 * tick) * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) - 0.30 * e;
          b.rightLowerArm.rotation.z = 1.15 * e * k;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) - k * 0.05 * e;
        }
        if (b.rightHand) {
          b.rightHand.rotation.x = -0.15 * e * k;
          b.rightHand.rotation.y = 0.30 * e;
          b.rightHand.rotation.z = 0;
        }
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ;
          b.leftUpperArm.rotation.y = 0;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL;
          b.leftLowerArm.rotation.z = 0;
          b.leftLowerArm.rotation.x = lowerRestX;
        }
      } else if (poseGesture === 'clasp') {
        // 双手交叠腹前（陈述/倾听）：双上臂轻前送（z 因子 0.18，y ∓0.30），肘内折
        // （z ∓1.05）前臂旋向中线（y ±0.50），手在中线附近相搭——静态保持无摆动。
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ * (1 - 0.18 * e);
          b.leftUpperArm.rotation.y = -0.30 * e;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.18 * e);
          b.rightUpperArm.rotation.y = 0.30 * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL * (1 - e) + 0.50 * e;
          b.leftLowerArm.rotation.z = -1.05 * e * k;
          b.leftLowerArm.rotation.x = lowerRestX * (1 - e) + k * 0.15 * e;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) - 0.50 * e;
          b.rightLowerArm.rotation.z = 1.05 * e * k;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) + k * 0.15 * e;
        }
        if (b.leftHand) {
          b.leftHand.rotation.y = 0.45 * e;
          b.leftHand.rotation.z = -0.20 * e * k;
        }
        if (b.rightHand) {
          b.rightHand.rotation.y = -0.45 * e;
          b.rightHand.rotation.z = 0.20 * e * k;
        }
      } else if (poseGesture === 'shrug') {
        // 耸肩：双肩上提（shoulder z ±0.25，符号待视觉复验——写入统一在下方基础
        // 路径的肩部块，与说话期呼吸的肩部微升叠加），双上臂近垂放微张
        // （z 因子 0.12），肘外折（z ∓0.80）前臂外旋掌心向上外（y ±0.40），手腕放松。
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ * (1 - 0.12 * e);
          b.leftUpperArm.rotation.y = -0.15 * e;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.12 * e);
          b.rightUpperArm.rotation.y = 0.15 * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL * (1 - e) + 0.40 * e;
          b.leftLowerArm.rotation.z = -0.80 * e * k;
          b.leftLowerArm.rotation.x = lowerRestX * (1 - e) - k * 0.15 * e;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) - 0.40 * e;
          b.rightLowerArm.rotation.z = 0.80 * e * k;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) - k * 0.15 * e;
        }
        if (b.leftHand) {
          b.leftHand.rotation.x = -0.25 * e * k;
          b.leftHand.rotation.z = -0.30 * e * k;
        }
        if (b.rightHand) {
          b.rightHand.rotation.x = -0.25 * e * k;
          b.rightHand.rotation.z = 0.30 * e * k;
        }
      } else if (poseGesture === 'pressDown') {
        // 双手下压：双上臂半抬前送（z 因子 0.40，y ∓0.70），肘浅折（z ∓(0.30+0.12泵动)）
        // 掌心朝下（hand x 0.30），随 ~1.3Hz 两下下压——"就这样/稍安勿躁"。
        const push = 0.5 + 0.5 * Math.sin(timeMs * 0.008);
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ * (1 - 0.40 * e);
          b.leftUpperArm.rotation.y = -0.70 * e;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.40 * e);
          b.rightUpperArm.rotation.y = 0.70 * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL;
          b.leftLowerArm.rotation.z = -(0.30 + 0.12 * push) * e * k;
          b.leftLowerArm.rotation.x = lowerRestX * (1 - e) + k * 0.20 * e;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR;
          b.rightLowerArm.rotation.z = (0.30 + 0.12 * push) * e * k;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) + k * 0.20 * e;
        }
        if (b.leftHand) {
          b.leftHand.rotation.x = 0.30 * e * k;
          b.leftHand.rotation.z = -0.10 * e * k;
        }
        if (b.rightHand) {
          b.rightHand.rotation.x = 0.30 * e * k;
          b.rightHand.rotation.z = 0.10 * e * k;
        }
      } else if (poseGesture === 'welcome') {
        // 小幅欢迎摆手：右臂抬至胸前高度（z 因子 0.50，y 0.55），肘上折（z 1.30）
        // 前臂在胸前小幅度左右摆（y ±0.22 @ ~1.75Hz，比 wave 短小轻快），左臂垂放。
        const osc = Math.sin(timeMs * 0.011);
        if (b.rightUpperArm) {
          b.rightUpperArm.rotation.z = this.restPose.rightUpperArmZ * (1 - 0.50 * e);
          b.rightUpperArm.rotation.y = 0.55 * e;
          b.rightUpperArm.rotation.x = 0;
        }
        if (b.rightLowerArm) {
          b.rightLowerArm.rotation.y = lowerRestYR * (1 - e) + (0.10 + 0.22 * osc) * e;
          b.rightLowerArm.rotation.z = 1.30 * e * k;
          b.rightLowerArm.rotation.x = lowerRestX * (1 - e) - k * 0.10 * e;
        }
        if (b.rightHand) {
          b.rightHand.rotation.x = 0;
          b.rightHand.rotation.y = 0;
          b.rightHand.rotation.z = 0;
        }
        if (b.leftUpperArm) {
          b.leftUpperArm.rotation.z = this.restPose.leftUpperArmZ;
          b.leftUpperArm.rotation.y = 0;
          b.leftUpperArm.rotation.x = 0;
        }
        if (b.leftLowerArm) {
          b.leftLowerArm.rotation.y = lowerRestYL;
          b.leftLowerArm.rotation.z = 0;
          b.leftLowerArm.rotation.x = lowerRestX;
        }
      } else {
      // 手臂抬升语义：0=自然垂放 1=侧平举 >1=举过肩（如欢呼 V 形）。
      // 会话区（raise≤0.55，对应 speaking 0.15 / thinking 0.3 / happy 0.4 等状态）：
      //   手臂保持自然垂放，仅轻微前送（uy ∓0.35），不抬臂、不折肘——近伸直姿态下
      //   抬臂/屈肘都会把双手向外撇（实测 hand-x 随两者增大）。交互中双臂张开不
      //   自然（用户反馈：说话/开心时尤甚，宁可双手垂放）。
      // 高抬区（raise≥0.55）：保持旧映射（liftOf 与 0.25+0.75r 逐值恒等、肘弯
      //   (r-0.45)/0.45），欢呼 V（raise≥1.3）与舞蹈行为完全不变。
      // 上臂高度 g(r)：会话区（≤0.4）恒 0（纯垂放），0.55→0.6625（衔接旧公式），1→1。
      // raise=0 时各写入值与姿势手势分支 e→0 的静止基准完全一致，无缝衔接。
      // 挥手摆动（rightArmWave，以 0 为中心）叠加在肘弯之上，左右臂镜像。
      const lr = state.leftArmRaise;
      const rr = state.rightArmRaise;
      const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
      // 会话插值因子：raise 0→0.4 线性到 1，0.4→0.55 淡出；smoothstep 缓动，
      // 低抬幅（speaking）基本垂放、中抬幅（thinking/happy）轻屈肘，两端 0/1 不变
      const conv = (r: number) => {
        const v = clamp01(r / 0.4) * clamp01((0.55 - r) / 0.15);
        return v * v * (3 - 2 * v);
      };
      // 高抬区肘弯（旧公式）
      const bendOf = (r: number) => clamp01((r - 0.45) / 0.45);
      // 上臂抬升比例 g：分段线性；0.55~1 区间化简后 = 0.25+0.75r，与旧公式恒等
      const liftOf = (r: number) => (r <= 0.4 ? 0 : r <= 0.55 ? 4.417 * (r - 0.4) : r <= 1 ? 0.6625 + 0.75 * (r - 0.55) : r);
      const armPose = (r: number, restZ: number, side: number, lowerRestY: number) => {
        const c = conv(r);
        const bh = bendOf(r);
        const uz = restZ * (1 - liftOf(r));
        const uy = -side * 0.35 * c;                      // 轻前送扭转（左臂 side=+1 → uy 负）
        const lz = k * -side * 0.85 * bh;                 // 肘屈曲仅高抬区；会话区不折（折臂会外撇）
        const ly = lowerRestY;                            // 保持静止基准前臂外旋，与垂放一致
        const lx = k * (-Math.max(0, 1 - r) * 0.45 * (1 - c) - 0.05 * c - 0.25 * bh);
        return { uz, uy, lz, ly, lx };
      };
      const pl = armPose(lr, this.restPose.leftUpperArmZ, 1, lowerRestYL);
      const pr = armPose(rr, this.restPose.rightUpperArmZ, -1, lowerRestYR);
      if (b.leftUpperArm) {
        b.leftUpperArm.rotation.z = pl.uz;
        b.leftUpperArm.rotation.x = k * state.armSwing * 0.3;
        b.leftUpperArm.rotation.y = pl.uy;
      }
      if (b.rightUpperArm) {
        b.rightUpperArm.rotation.z = pr.uz;
        b.rightUpperArm.rotation.x = k * state.armSwing * 0.3;
        b.rightUpperArm.rotation.y = pr.uy;
      }
      if (b.leftLowerArm) {
        b.leftLowerArm.rotation.z = pl.lz;
        b.leftLowerArm.rotation.y = pl.ly;
        b.leftLowerArm.rotation.x = pl.lx;
      }
      if (b.rightLowerArm) {
        // pr.lz 已带右侧符号（side=−1 → +值），镜像左臂；wave 叠加同旧版
        b.rightLowerArm.rotation.z = pr.lz + k * state.rightArmWave * 0.3;
        b.rightLowerArm.rotation.y = pr.ly;
        b.rightLowerArm.rotation.x = pr.lx;
      }
      }
      // 说话腿部律动（状态机 S6 通道）：右手系推导——大腿前摆为负 x、屈膝为正 x
      // （与 armSwing 同规），v1 镜像骨架 x 分量随 k 取反；重心横移作用于 hips 位置
      // （位置分量不乘 k，与 hips.y bob 同规）。数值很小（≤0.16rad/2cm），符号待
      // v0/v1 视觉复验。BVH 播放期间 update 早退不经过此块，天然互斥。
      if (b.leftUpperLeg) b.leftUpperLeg.rotation.x = k * -state.legSwingL;
      if (b.rightUpperLeg) b.rightUpperLeg.rotation.x = k * -state.legSwingR;
      if (b.leftLowerLeg) b.leftLowerLeg.rotation.x = k * state.kneeBendL;
      if (b.rightLowerLeg) b.rightLowerLeg.rotation.x = k * state.kneeBendR;
      // 说话期呼吸（breath 通道）：chest 微仰 + 双肩微升——正常人呼吸是胸腔起伏，
      // 不做 hips 全身垂直平移（平移会让嘴随头整体移动，空闲期被感知为「不说话
      // 嘴也在张合」）。肩部在此统一写入（姿势手势不写肩）：耸肩分量 + 呼吸分量。
      if (b.chest) b.chest.rotation.x += k * 0.015 * state.breath;
      const shrugZ = poseGesture === 'shrug' ? 0.25 * e : 0;
      if (b.leftShoulder) b.leftShoulder.rotation.z = (shrugZ + 0.03 * state.breath) * k;
      if (b.rightShoulder) b.rightShoulder.rotation.z = -(shrugZ + 0.03 * state.breath) * k;
      if (b.hips) {
        b.hips.position.x = this.restHipsX + state.hipShift * 0.02;
        // bodyBob 仅由手势（欢呼/舞蹈弹跳）写入；说话路径不再产生 hips 垂直
        // 平移（用户反馈：播报期脚不能离地、不能有竖向位移）
        b.hips.position.y = this.restHipsY + state.bodyBob * 0.005;
      }
    }

    // 3b. VRM native lookAt - drive eye gaze toward head direction.
    // Wrapped in try-catch: different VRM library versions have different lookAt APIs.
    try {
      if (this.currentVrm?.lookAt) {
        const lx = state.headYaw * 2.0;
        const ly = 1.4 + state.headPitch * 1.5;
        const lz = 2.0;
        const lookAt = this.currentVrm.lookAt;
        if (lookAt.target && typeof lookAt.target.set === 'function') {
          lookAt.target.set(lx, ly, lz);
        }
      }
    } catch (e) { /* lookAt not supported on this model, skip */ }

    // 4. Render LAST (after all state applied)
    if (this.renderer && this.scene && this.camera) {
      try { this.renderer.render(this.scene, this.camera); }
      catch (e) { console.error('[VRMRenderer#' + this.instanceId + '] render FAILED:', e); }
    }
  }

  // 表情/口型应用（blendShapes + aa/oh/ih + blink）。必须在 vrm.update() 之后调用
  // （vrm.update 会重置表情权重）；BVH 分支与程序化分支共用，保证动作期间嘴型不冻结。
  private applyExpressions(state: AvatarStateSnapshot): void {
    if (!this.currentVrm) return;
    const em = this.currentVrm.expressionManager;
    if (!em) return;
    const bs = state.blendShapes;
    if (bs) {
      em.setValue('happy', bs.happy ?? 0);
      em.setValue('angry', bs.angry ?? 0);
      em.setValue('sad', bs.sad ?? 0);
      em.setValue('relaxed', bs.relaxed ?? 0);
      em.setValue('surprised', bs.surprised ?? 0);
      em.setValue('neutral', bs.neutral ?? 0);
    } else {
      em.setValue('happy', 0);
      em.setValue('angry', 0);
      em.setValue('sad', 0);
      em.setValue('relaxed', 0);
      em.setValue('surprised', 0);
      em.setValue('neutral', 0);
    }
    // Limit mouth opening when expressive blendshapes are active to avoid oversized mouth.
    const happyW = bs ? (bs.happy ?? 0) : 0;
    const surprisedW = bs ? (bs.surprised ?? 0) : 0;
    // happy/surprised 本身已扩嘴型（咧嘴笑/惊愕），说话时需强压制 aa 并同步
    // 缩放 oh/ih，避免"咧嘴大喊"观感（用户反馈：开心表情说话嘴张太大）。
    const mouthScale = 1 - Math.max(happyW, surprisedW) * 0.85;
    em.setValue('aa', state.mouthOpen * mouthScale);
    em.setValue('oh', state.mouthOpen * 0.2 * mouthScale);
    em.setValue('ih', state.mouthOpen * 0.1 * mouthScale);
    em.setValue('blink', state.blinkProgress);
  }

  onStateChange(_from: AvatarStateName, _to: AvatarStateName): void {}

  // 点击部位拾取：raycast 蒙皮网格取最近命中，按命中世界 Y 与 neck/hips 骨骼
  // 世界 Y 分区（模型高矮自适应，不硬编码阈值）。渲染循环每帧更新世界矩阵，
  // 此处可直接取用。长裙类 mesh 可能误分区（可接受）。
  private raycaster: any = null;
  pickBodyPart(ndcX: number, ndcY: number): 'head' | 'torso' | 'legs' | null {
    if (!this.currentVrm || !this.camera || !this.THREE) return null;
    try {
      if (!this.raycaster) this.raycaster = new this.THREE.Raycaster();
      this.raycaster.setFromCamera({ x: ndcX, y: ndcY } as any, this.camera);
      const hits = this.raycaster.intersectObject(this.currentVrm.scene, true);
      if (!hits || hits.length === 0) return null;
      const y = hits[0].point.y;
      const neckNode = this.bones?.neck ?? this.bones?.head;
      const hipsNode = this.bones?.hips;
      const v = new this.THREE.Vector3();
      const neckY = neckNode ? neckNode.getWorldPosition(v).y : undefined;
      const hipsY = hipsNode ? hipsNode.getWorldPosition(v).y : undefined;
      if (neckY !== undefined && y >= neckY) return 'head';
      if (hipsY !== undefined && y >= hipsY) return 'torso';
      return hipsY !== undefined || neckY !== undefined ? 'legs' : null;
    } catch {
      return null;
    }
  }

  resize(width: number, height: number): void {
    if (this.renderer && this.camera) {
      this.renderer.setSize(width, height, true);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
  }

  // 渲染降载调参（fps 归 Manager 不在此处理）：pixelRatio 热应用（换像素比
  // 后需重设画布尺寸刷新 drawing buffer）；antialias 是上下文创建参数，值变化
  // 时丢弃旧上下文换新 canvas 原地重建（模型无需重载）。值未变时幂等无动作。
  setRenderTuning(tuning: { pixelRatio?: number; antialias?: boolean }): void {
    if (tuning.pixelRatio !== undefined && Number.isFinite(tuning.pixelRatio)) {
      this.renderPixelRatio = Math.max(0.25, Math.min(3, tuning.pixelRatio));
    }
    if (tuning.antialias !== undefined) this.renderAntialias = Boolean(tuning.antialias);
    if (!this.renderer || !this.container) return;
    if (this.renderAntialias !== this.appliedAntialias) {
      // 换上下文重建：attachRenderer 按新 antialias/pixelRatio 创建，场景/模型复用
      console.log(`[VRMRenderer#${this.instanceId}] render tuning: antialias ${this.appliedAntialias} -> ${this.renderAntialias}, rebuilding context`);
      this.rebuildRenderer();
      return;
    }
    this.renderer.setPixelRatio(this.renderPixelRatio);
    this.resize(this.container.clientWidth || 600, this.container.clientHeight || 800);
    console.log(`[VRMRenderer#${this.instanceId}] render tuning applied: pixelRatio=${this.renderPixelRatio} antialias=${this.renderAntialias}`);
  }

    // --- BVH Dance playback ---

  async playBvhDance(bvhPath: string, text?: string): Promise<number> {
    if (!this.currentVrm) throw new Error('no VRM model loaded');
    // Stop existing dance if any.
    this.stopBvhDance();
    try {
      const THREE: any = await import('three');
      const cacheKey = (this.currentModelId ?? '') + '::' + bvhPath;
      let retargeted = this.bvhClipCache.get(cacheKey);
      if (!retargeted) {
        const { BVHLoader } = await import('../vendor/BVHLoader.js');
        const bvhLoader = new BVHLoader();
        let result: any;
        if (text) {
          // 用户动作（user-bvh:// 标记经 IPC 文本下发）：parse 直接消费
          result = bvhLoader.parse(text);
        } else {
          const baseUrl = import.meta.env.BASE_URL || '/';
          const url = bvhPath.startsWith('/') ? baseUrl + bvhPath.slice(1) : baseUrl + bvhPath;
          result = await new Promise((resolve, reject) => {
            bvhLoader.load(url, resolve, undefined, reject);
          });
        }
        if (!result?.clip) throw new Error('BVH clip empty: ' + bvhPath);
        // Retarget BVH tracks to VRM bones.
        retargeted = this.retargetBvhClip(result.clip, THREE, result.skeleton);
        if (!retargeted) throw new Error('BVH retarget produced no tracks: ' + bvhPath);
        this.bvhClipCache.set(cacheKey, retargeted);
      }
      // 十指放松半握（必须在 mixer 建立前落到 raw；重定向成功后才施加，失败不留半握）
      this.setBvhFingerCurl(true);
      this.bvhMixer = new THREE.AnimationMixer(this.currentVrm.scene);
      this.bvhAction = this.bvhMixer.clipAction(retargeted);
      this.bvhAction.setLoop(THREE.LoopRepeat, Infinity);
      this.bvhAction.reset();
      this.bvhAction.play();
      this.bvhPlaying = true;
      console.log('[VRMRenderer] BVH dance started');
      return retargeted.duration ?? 0;
    } catch (e) {
      console.error('[VRMRenderer] BVH dance failed:', e);
      this.setBvhFingerCurl(false);
      // 上抛给 AvatarApp 回退到内置程序化舞蹈
      throw e;
    }
  }

  // BVH 期间手指放松半握：BVH 无手指轨道，程序化手势也只驱动到手根骨，十指
  // 全程停在模型绑定姿态（多为五指伸直张开），举手/伸展类动作里观感僵硬。
  // 在 normalized 空间给每节指骨绕 Z 设置弯向掌心的固定半握角（v1 规范 T-pose
  // 指尖 ±X、掌心 -Y，左手 -Z / 右手 +Z；v0 与 v1 normalized 欧拉 z 互反，同
  // 手臂下垂基姿 1.3*k 的标定口径乘 rigSign），一次 update(0) 同步到 raw（随后
  // update() 分支关闭人形同步，mixer 只接管有轨道的身体骨，手指 raw 保持半握）；
  // 停止时还原 normalized 并靠恢复的同步回到绑定姿态。
  private setBvhFingerCurl(on: boolean): void {
    if (!on) {
      // 还原不依赖当前模型（节点已失效时写入无副作用），务必清空快照
      for (const s of this.bvhFingerSaved) s.nb.rotation.set(s.x, s.y, s.z);
      this.bvhFingerSaved = [];
      return;
    }
    const vrm: any = this.currentVrm;
    const humanoid: any = vrm?.humanoid;
    if (!vrm || !humanoid) return;
    // 放松半握角（弧度，拇指略小）：三节合计约 45°，指根大、指梢小
    const ANGLES: Record<string, number> = { Proximal: 0.34, Intermediate: 0.28, Distal: 0.16 };
    const THUMB: Record<string, number> = { Proximal: 0.26, Intermediate: 0.2, Distal: 0.12 };
    if (this.bvhFingerSaved.length === 0) {
      for (const side of ['left', 'right']) {
        const dir = (side === 'left' ? 1 : -1) * this.rigSign;
        for (const digit of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) {
          for (const joint of ['Proximal', 'Intermediate', 'Distal']) {
            // VRM0 骨名 Intermediate 叫 Middle：normalized 名通常已归一，兜底直查旧名
            const nb = humanoid.getNormalizedBoneNode(side + digit + joint)
              ?? (joint === 'Intermediate' ? humanoid.getNormalizedBoneNode(side + digit + 'Middle') : undefined);
            if (!nb) continue;
            this.bvhFingerSaved.push({ nb, x: nb.rotation.x, y: nb.rotation.y, z: nb.rotation.z });
            const ang = digit === 'Thumb' ? THUMB[joint] : ANGLES[joint];
            nb.rotation.set(0, 0, dir * ang);
          }
        }
      }
    }
    try {
      humanoid.autoUpdateHumanBones = true;
      vrm.update(0);
    } catch { /* ignore */ }
  }

  stopBvhDance(): void {
    this.setBvhFingerCurl(false);
    if (this.bvhAction) {
      try { this.bvhAction.stop(); } catch { /* noop */ }
      this.bvhAction = null;
    }
    if (this.bvhMixer) {
      try { this.bvhMixer.uncacheRoot(this.currentVrm?.scene); } catch { /* noop */ }
      this.bvhMixer = null;
    }
    this.bvhPlaying = false;
    // 恢复 normalized→raw 人形同步（舞蹈期间被关闭），下次 update 回到程序化姿态
    const humanoid: any = this.currentVrm?.humanoid;
    if (humanoid) humanoid.autoUpdateHumanBones = true;
  }

  // Retarget BVH clip to VRM raw bones in WORLD space (character frame).
  // CMU BVH and the rendered model both face +Z with the left hand at +X
  // (verified via bone probes on the loaded model), so no mirror / frame
  // conversion is needed (G = identity).
  //
  // Per frame f and mapped bone b:
  //   ΔW(f)   = Qsrc_world(f) · Qsrc_world(0)⁻¹   world rotation since frame 0
  //   Wdes(f) = ΔW(f) · Qtgt_rest_world           T-pose world orientation
  //   L(f)    = Wdes(parent, f)⁻¹ · Wdes(b, f)    local quaternion for the mixer
  // Source worlds are chained over the FULL BVH hierarchy, so animation on
  // zero-offset wrapper joints (LowerBack / Neck / LHipJoint / Shoulders)
  // propagates into children instead of being dropped. Hips keeps all 6 DOF:
  // rotation as above, position p_t(f) = p_t_rest + s · (p_s(f) − p_s(0)).
  private retargetBvhClip(clip: any, THREE: any, skeleton: any): any {
    // One BVH bone per VRM bone; wrapper joints (Neck, LHipJoint, RHipJoint)
    // stay unmapped — their motion reaches children through world chaining.
    // LaFAN1 骨架（整理版：Y-up/朝 +Z/cm，帧 0 为自然站姿手臂下垂）：脊柱链
    // 命名错一节 + 脖子/脚趾命名不同，用别名覆盖映射。
    const skelBones: any[] = skeleton?.bones ?? [];
    const isLaFAN = skelBones.some((b) => b.name === 'Spine2');
    const bvhToVrm: Record<string, string> = {
      Hips: 'hips',
      LowerBack: 'spine', Spine: 'chest', Spine1: 'upperChest',
      Neck1: 'neck', Head: 'head',
      LeftShoulder: 'leftShoulder', RightShoulder: 'rightShoulder',
      LeftArm: 'leftUpperArm', LeftForeArm: 'leftLowerArm', LeftHand: 'leftHand',
      RightArm: 'rightUpperArm', RightForeArm: 'rightLowerArm', RightHand: 'rightHand',
      LeftUpLeg: 'leftUpperLeg', LeftLeg: 'leftLowerLeg', LeftFoot: 'leftFoot',
      RightUpLeg: 'rightUpperLeg', RightLeg: 'rightLowerLeg', RightFoot: 'rightFoot',
      LeftToeBase: 'leftToes', RightToeBase: 'rightToes',
      ...(isLaFAN ? {
        Spine: 'spine', Spine1: 'chest', Spine2: 'upperChest',
        Neck: 'neck', LeftToe: 'leftToes', RightToe: 'rightToes',
      } : {}),
    };
    const humanoid = this.currentVrm?.humanoid;
    if (!humanoid) return null;

    // Mapped targets: raw node -> bvh name (reverse map used for parent lookup).
    const bvhOfNode = new Map<any, string>();
    for (const [bvhName, vrmName] of Object.entries(bvhToVrm)) {
      const node = humanoid.humanBones?.[vrmName]?.node;
      if (node && !bvhOfNode.has(node)) bvhOfNode.set(node, bvhName);
    }
    if (bvhOfNode.size === 0) return null;
    const hipsNode = humanoid.humanBones?.hips?.node;
    if (!hipsNode) return null;

    // --- Put the model in T-pose so the captured rest orientations are exact ---
    // Normalized-rig bones are identity-rotated in T-pose by spec; vrm.update
    // syncs that back to the raw rig. Capture, then restore the previous pose.
    const savedPose: { nb: any; x: number; y: number; z: number }[] = [];
    for (const vrmName of Object.keys(humanoid.humanBones ?? {})) {
      const nb = humanoid.getNormalizedBoneNode(vrmName);
      if (nb) savedPose.push({ nb, x: nb.rotation.x, y: nb.rotation.y, z: nb.rotation.z });
    }
    for (const s of savedPose) s.nb.rotation.set(0, 0, 0);
    const normHips = humanoid.getNormalizedBoneNode('hips');
    const savedHipsY = normHips ? normHips.position.y : 0;
    if (normHips && this.restHipsY) normHips.position.y = this.restHipsY;
    const syncPose = () => {
      try { this.currentVrm.update(0); } catch { /* ignore */ }
      this.currentVrm.scene.updateMatrixWorld(true);
    };
    syncPose();
    const restQ = new Map<any, any>();
    for (const node of bvhOfNode.keys()) {
      restQ.set(node, node.getWorldQuaternion(new THREE.Quaternion()));
    }
    const restHipsPos = hipsNode.getWorldPosition(new THREE.Vector3());
    for (const s of savedPose) s.nb.rotation.set(s.x, s.y, s.z);
    if (normHips) normHips.position.y = savedHipsY;
    syncPose();

    // Static world rotation of the hips parent (scene root with Ry(π)).
    const rootQ = new THREE.Quaternion();
    hipsNode.parent?.getWorldQuaternion(rootQ);
    const hipsParentMInv = new THREE.Matrix4().copy(hipsNode.parent?.matrixWorld ?? new THREE.Matrix4()).invert();

    // --- Source hierarchy and tracks ---
    const bones: any[] = skeleton?.bones ?? [];
    if (bones.length === 0) return null;
    const boneIdx = new Map<string, number>();
    bones.forEach((b, i) => boneIdx.set(b.name, i));
    const quatVals: (ArrayLike<number> | null)[] = bones.map((b) => {
      const t = clip.tracks.find((tr: any) => tr.name === b.name + '.quaternion');
      return t ? t.values : null;
    });
    const master = clip.tracks.find((tr: any) => tr.name === 'Hips.quaternion')
      ?? clip.tracks.find((tr: any) => tr.name.endsWith('.quaternion'));
    if (!master) return null;
    const times = master.times;
    const N = times.length;

    // --- Source world quats per frame (pre-order: parent before child) ---
    const worldQ: any[][] = bones.map(() => new Array(N));
    for (let f = 0; f < N; f++) {
      for (let bi = 0; bi < bones.length; bi++) {
        const q = new THREE.Quaternion();
        const vals = quatVals[bi];
        if (vals && vals.length >= 4) {
          const o = Math.min(f, (vals.length >> 2) - 1) << 2;
          q.set(vals[o], vals[o + 1], vals[o + 2], vals[o + 3]);
        }
        const pIdx = bones[bi].parent ? boneIdx.get(bones[bi].parent.name) : -1;
        if (pIdx !== undefined && pIdx >= 0) q.premultiply(worldQ[pIdx][f]);
        worldQ[bi][f] = q;
      }
    }

    // --- LaFAN1 参考姿态合成：帧 0 是自然站姿（手臂下垂），不能直接当参考 ---
    //（否则 T-pose 被「冻结」：所有帧增量以垂臂姿态为基准，手臂全程横在侧平
    // 举附近）。按骨类构造 R_i 把该骨标准 T-pose 世界朝向对齐到源帧 0 长轴，
    // W_ref = R_i⁻¹·worldQ[0]；可证替换后每帧 avatar 骨长轴世界方向 = 源骨长
    // 轴世界方向（帧 0 即还原源站姿，无 T-pose 闪跳、无循环接缝）。
    // CMU 帧 0 本就是 T-pose，refQ 为空退化回原行为。
    const refQ = new Map<number, any>();
    if (isLaFAN) {
      const CANON: Record<string, [number, number, number]> = {
        Hips: [0, 1, 0], Spine: [0, 1, 0], Spine1: [0, 1, 0], Spine2: [0, 1, 0], Neck: [0, 1, 0],
        LeftShoulder: [1, 0, 0], LeftArm: [1, 0, 0], LeftForeArm: [1, 0, 0],
        RightShoulder: [-1, 0, 0], RightArm: [-1, 0, 0], RightForeArm: [-1, 0, 0],
        LeftUpLeg: [0, -1, 0], LeftLeg: [0, -1, 0], RightUpLeg: [0, -1, 0], RightLeg: [0, -1, 0],
        LeftFoot: [0, 0, 1], RightFoot: [0, 0, 1],
      };
      const CHILD: Record<string, string> = {
        Hips: 'Spine', Spine: 'Spine1', Spine1: 'Spine2', Spine2: 'Neck', Neck: 'Head',
        LeftShoulder: 'LeftArm', LeftArm: 'LeftForeArm', LeftForeArm: 'LeftHand',
        RightShoulder: 'RightArm', RightArm: 'RightForeArm', RightForeArm: 'RightHand',
        LeftUpLeg: 'LeftLeg', LeftLeg: 'LeftFoot', LeftFoot: 'LeftToe',
        RightUpLeg: 'RightLeg', RightLeg: 'RightFoot', RightFoot: 'RightToe',
      };
      const Rof = new Map<number, any>();
      for (const [name, child] of Object.entries(CHILD)) {
        const bi = boneIdx.get(name);
        const ci = boneIdx.get(child);
        if (bi === undefined || ci === undefined) continue;
        const canon = new THREE.Vector3(CANON[name][0], CANON[name][1], CANON[name][2]);
        const cAxis = bones[ci].position.clone().applyQuaternion(worldQ[bi][0]).normalize();
        const R = new THREE.Quaternion().setFromUnitVectors(canon, cAxis);
        Rof.set(bi, R);
        refQ.set(bi, R.clone().invert().multiply(worldQ[bi][0]));
      }
      // 叶骨（头/双手/双脚趾）无子骨可定长轴：沿用父骨的参考修正
      for (const leaf of ['Head', 'LeftHand', 'RightHand', 'LeftToe', 'RightToe']) {
        const bi = boneIdx.get(leaf);
        if (bi === undefined || refQ.has(bi)) continue;
        const pi = bones[bi].parent ? boneIdx.get(bones[bi].parent.name) : undefined;
        const Rp = pi !== undefined ? Rof.get(pi) : undefined;
        if (Rp) refQ.set(bi, Rp.clone().invert().multiply(worldQ[bi][0]));
      }
    }
    const refOf = (bi: number): any => (refQ.get(bi) ?? worldQ[bi][0]);

    // --- Retargeted local quats for every mapped bone ---
    const newTracks: any[] = [];
    for (const [node, bvhName] of bvhOfNode) {
      const si = boneIdx.get(bvhName);
      if (si === undefined) continue;
      const local = new Float32Array(N * 4);
      for (let f = 0; f < N; f++) {
        const wChild = worldQ[si][f].clone()
          .multiply(refOf(si).clone().invert())
          .multiply(restQ.get(node).clone());
        const pNode = node.parent;
        const pBvh = pNode ? bvhOfNode.get(pNode) : undefined;
        const psi = pBvh !== undefined ? boneIdx.get(pBvh) : undefined;
        const wParent = (psi !== undefined && restQ.has(pNode))
          ? worldQ[psi][f].clone()
            .multiply(refOf(psi).clone().invert())
            .multiply(restQ.get(pNode).clone())
          : rootQ;
        const l = wParent.clone().invert().multiply(wChild);
        const o = f * 4;
        local[o] = l.x; local[o + 1] = l.y; local[o + 2] = l.z; local[o + 3] = l.w;
      }
      newTracks.push(new THREE.QuaternionKeyframeTrack(node.name + '.quaternion', times.slice(), local));
    }

    // --- Hips position: root translation, scaled to model height ---
    // XZ 走"原地化 + 软限制"：自由半径内的小位移原样保留（舞台漂移、太极
    // 重心、idle 换脚仍有空间感），超出后按 tanh 渐近压缩到硬上限——走路/
    // 跑步类长位移片段人物始终留在画面内（原地走观感，桌宠通行做法）。
    // Y 通道（跳跃、重心起伏）不受影响。
    const posVals: ArrayLike<number> | undefined = clip.tracks.find((tr: any) => tr.name === 'Hips.position')?.values;
    if (posVals && posVals.length >= 3) {
      let srcY0 = posVals[1];
      // LaFAN：BVHLoader 把 ROOT 头部偏移加进了位置轨道，帧 0 的 y 是负的，
      // 减回偏移拿真髋高（cm）；比例下限同步放宽（LaFAN s≈0.010 < CMU 的 0.02）
      if (isLaFAN) {
        const hipsBi = boneIdx.get('Hips');
        if (hipsBi !== undefined && bones[hipsBi]?.position) srcY0 -= bones[hipsBi].position.y;
      }
      let s = 0.055;
      if (srcY0 > 1) s = restHipsPos.y / srcY0;
      s = Math.max(isLaFAN ? 0.002 : 0.02, Math.min(0.15, s));
      const sXZ = s * 0.4; // 舞台漂移基础衰减（进入软限制前）
      const R0 = 0.12;     // 自由漫游半径（米）：以内位移原样保留
      const RMAX = 0.25;   // 硬上限（米）：tanh 渐近压缩，永不超出
      const softClamp = (d: number): number =>
        d <= R0 ? d : R0 + (RMAX - R0) * Math.tanh((d - R0) / (RMAX - R0));
      const pLocal = new Float32Array(N * 3);
      const v = new THREE.Vector3();
      const frames = posVals.length / 3 | 0;
      for (let f = 0; f < N; f++) {
        const o = Math.min(f, frames - 1) * 3;
        let dx = (posVals[o] - posVals[0]) * sXZ;
        let dz = (posVals[o + 2] - posVals[2]) * sXZ;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist > 1e-6) {
          const k = softClamp(dist) / dist;
          dx *= k;
          dz *= k;
        }
        v.set(
          restHipsPos.x + dx,
          restHipsPos.y + (posVals[o + 1] - posVals[1]) * s,
          restHipsPos.z + dz,
        );
        v.applyMatrix4(hipsParentMInv);
        const lo = f * 3;
        pLocal[lo] = v.x; pLocal[lo + 1] = v.y; pLocal[lo + 2] = v.z;
      }
      newTracks.push(new THREE.VectorKeyframeTrack(hipsNode.name + '.position', times.slice(), pLocal));
    }

    if (newTracks.length === 0) return null;
    return new THREE.AnimationClip('bvh_dance', clip.duration, newTracks, clip.blendMode);
  }


  dispose(): void {
    this.stopBvhDance();
    console.log('[VRMRenderer#' + this.instanceId + '] dispose START: vrm=' + !!this.currentVrm + ' renderer=' + !!this.renderer + ' scene=' + !!this.scene);
    if (this.resizeObserver) { this.resizeObserver.disconnect(); this.resizeObserver = null; }
    this.bones = null;
    this.bvhClipCache.clear();
    if (this.currentVrm?.scene) {
      // 与 loadModel 换模型路径对齐：deepDispose 全量释放 geometry/skeleton/material/
      // 全部纹理（MToon 贴图与 shader uniforms 内纹理）。原手动 traverse 只释放
      // geometry+material，纹理与骨架要等 WebGL 上下文 GC 间接回收，显存滞后。
      try {
        if (this.vrmUtils?.deepDispose) {
          this.vrmUtils.deepDispose(this.currentVrm.scene);
        } else {
          this.currentVrm.scene.traverse((o: any) => { if (o.geometry) o.geometry.dispose?.(); if (o.material) { if (Array.isArray(o.material)) o.material.forEach((m:any)=>m.dispose?.()); else o.material.dispose?.(); } });
        }
      } catch { /* ignore */ }
      this.currentVrm = null;
    }
    // 缓存条目虽未挂场景仍持有 GPU 资源：连同超时定时器一并清理销毁
    this.clearModelCacheTimer();
    for (const entry of this.modelCache.values()) {
      try {
        if (this.vrmUtils?.deepDispose) {
          this.vrmUtils.deepDispose(entry.vrm.scene);
        } else {
          entry.vrm.scene.traverse((o: any) => { if (o.geometry) o.geometry.dispose?.(); if (o.material) { if (Array.isArray(o.material)) o.material.forEach((m:any)=>m.dispose?.()); else o.material.dispose?.(); } });
        }
      } catch { /* ignore */ }
    }
    this.modelCache.clear();
    this.teardownRenderer();
    this.scene = null;
    this.camera = null;
    this.container = null;
    console.log('[VRMRenderer#' + this.instanceId + '] dispose DONE');
  }
}

