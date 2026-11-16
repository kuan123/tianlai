// 角色（Persona）核心枢纽：五合一（形象类型 + VRM 模型 + 宠物 + 音色 + Chat 提示词）
// 的种子、应用与双向同步。
//
// 核心策略——镜像写入：persona 切换/编辑时把字段原子写入既有全局配置位：
//   avatar_config.{vrmModelPath, rendererId, petId} + app_config.voice.{selectedVoice,
//   selectedVoiceEngine, chatModeSystemPrompt}，全部既有消费链路（getAvatarVoiceId/
//   getAvatarTtsEngine、ttsService.currentVoice/currentEngine、CoworkView 每轮现读、
//   AvatarApp 加载）零改动即正确。
//   反向同步（AvatarTab 换模型 / AvatarApp 自愈 / 宠物删除回退）经
//   syncActivePersonaModel / syncActivePersonaPet 单向回写实体，不回镜像位，防互踢死循环。
import { randomUUID } from 'crypto';
import { getStore, getMainWindow } from './appContext';
import { sendToAvatar } from './avatarWindow';
import { refreshAvatarPulloutLabel } from './avatarPulloutManager';
import { listVrmModels, listPets, resolveDefaultPetId } from './avatarService';
import { matchVrmModel } from './libs/vrmModelMatch';
import { DEFAULT_PIPER_VOICE, TtsEngineKind } from './libs/voiceRegistry';
import { findPiperVoice } from './libs/piperVoiceService';
import type { Persona, PersonaConfig } from './types/persona';

const PERSONA_CONFIG_KEY = 'persona_config';
export const BUILTIN_PERSONA_XIAOLAI = 'builtin-xiaolai';

/** 小赖默认提示词 = 渲染层 config.ts voice.chatModeSystemPrompt 默认值的镜像
 *  （升级用户由 ensureSeedPersonas 吸收其现存配置，此常量仅全新安装兜底） */
const XIAOLAI_DEFAULT_PROMPT =
  '你叫小赖，是一个活泼可爱的AI助手。请用自然、亲切的语气与用户交流，就像朋友之间的对话一样。输出文本要求：\n' +
  '1. 不要包含表情符号\n' +
  '2. 回复要简洁自然，不要太长\n' +
  '3. 不要罗列很多内容，正常人与人的交互不会这样说话\n' +
  '4. 保持活泼可爱的语气，但不要过度卖萌';

// ---------- 读写 ----------

const emptyConfig = (): PersonaConfig => ({ activePersonaId: null, personas: [] });

function readConfig(): PersonaConfig | null {
  return getStore().get<PersonaConfig>(PERSONA_CONFIG_KEY) ?? null;
}

export function getPersonaConfig(): PersonaConfig | null {
  return readConfig();
}

export function getActivePersona(): Persona | null {
  const cfg = readConfig();
  if (!cfg) return null;
  return cfg.personas.find((p) => p.id === cfg.activePersonaId) ?? null;
}

/** 实体字段更新（不触发镜像应用）；返回更新后的 persona */
function updatePersonaEntity(
  id: string,
  patch: Partial<Pick<Persona, 'name' | 'vrmModelPath' | 'voiceId' | 'ttsEngine' | 'systemPrompt' | 'rendererId' | 'petId' | 'asrModel'>>,
): Persona | null {
  const cfg = getStore().mutate<PersonaConfig>(PERSONA_CONFIG_KEY, (cur) => {
    const base = cur ?? emptyConfig();
    return {
      ...base,
      personas: base.personas.map((p) => (p.id === id ? { ...p, ...patch, updatedAt: Date.now() } : p)),
    };
  });
  return cfg.personas.find((p) => p.id === id) ?? null;
}

/** 主窗口全量快照广播（渲染层 personaService 缓存刷新 + configService.reload + TTS 热更） */
function broadcastPersonaChanged(applied?: { voiceId: string; ttsEngine: TtsEngineKind }): void {
  const cfg = readConfig();
  if (!cfg) return;
  const payload = applied
    ? { personas: cfg.personas, activePersonaId: cfg.activePersonaId, appliedVoiceId: applied.voiceId, appliedVoiceEngine: applied.ttsEngine }
    : { personas: cfg.personas, activePersonaId: cfg.activePersonaId };
  getMainWindow()?.webContents.send('persona:changed', payload);
  // 拉手文案含角色名，角色切换/改名后即时刷新（拉手未显示时为 no-op）
  refreshAvatarPulloutLabel();
}

// ---------- 引擎校验 ----------

/** 生效音色解析：piper 校本地 tts 目录注册表（内置 + userData/tts），无效 id（音色
 *  被删/脏数据）兜底离线默认；doubao 音色为在线 voice_type（有效性由凭据/控制台
 *  决定，本地不校验），空 id 兜底离线默认。 */
export function resolveAppliedVoice(voiceId: string, ttsEngine?: TtsEngineKind): { voiceId: string; ttsEngine: TtsEngineKind } {
  if (ttsEngine === 'doubao') {
    return voiceId ? { voiceId, ttsEngine: 'doubao' } : { voiceId: DEFAULT_PIPER_VOICE, ttsEngine: 'piper' };
  }
  return voiceId && findPiperVoice(voiceId)
    ? { voiceId, ttsEngine: 'piper' }
    : { voiceId: DEFAULT_PIPER_VOICE, ttsEngine: 'piper' };
}

// ---------- 种子 ----------

/** 升级迁移（v2 形象类型归属 persona）：旧库实体缺 rendererId 字段时补齐——
 *  active 吸收当前全局 avatar_config.{rendererId, petId}（petId 对 listPets 校验，
 *  失效回退 pets[0]，宠物全空降级 'vrm'）；非 active 默认 'vrm'/null。 */
function backfillPersonaRenderers(): void {
  const store = getStore();
  const cfg = store.get<PersonaConfig>(PERSONA_CONFIG_KEY);
  if (!cfg?.personas?.length) return;
  if (!cfg.personas.some((p) => p.rendererId === undefined)) return;
  const avatarConfig = store.get<{ rendererId?: string; petId?: string | null }>('avatar_config') || {};
  const pets = listPets();
  const personas = cfg.personas.map((p) => {
    if (p.rendererId !== undefined) return p;
    if (p.id === cfg.activePersonaId && avatarConfig.rendererId === 'pet' && pets.length) {
      let petId: string | null = avatarConfig.petId ?? null;
      if (!petId || !pets.some((x) => x.id === petId)) petId = resolveDefaultPetId(pets);
      return { ...p, rendererId: 'pet' as const, petId };
    }
    return { ...p, rendererId: 'vrm' as const, petId: null };
  });
  store.set(PERSONA_CONFIG_KEY, { ...cfg, personas });
}

/** 幂等种子：小赖=默认卡通形象翟小美 + 离线小雅音色（vrmModelPath 仍解析留存，供切回仿真形象）。
 *  小天已随安装包瘦身移除种子（小天.vrm 在 models 子模块精选模型，仅全量包内置可选） */
export function ensureSeedPersonas(): void {
  const store = getStore();
  if (store.get(PERSONA_CONFIG_KEY)) {
    backfillPersonaRenderers();
    return;
  }
  const appConfig = store.get<{ voice?: { chatModeSystemPrompt?: string; selectedVoice?: string } }>('app_config');
  const legacyPrompt = appConfig?.voice?.chatModeSystemPrompt || XIAOLAI_DEFAULT_PROMPT;
  // 默认音色 = 离线小雅（piper 本地注册表，开箱可用）
  const legacyVoice = appConfig?.voice?.selectedVoice || DEFAULT_PIPER_VOICE;
  const avatarConfig = store.get<{ vrmModelPath?: string | null }>('avatar_config');
  const models = listVrmModels();
  // 旧扁平路径（如 models/vrm/小赖.vrm）经 basename 重匹配自愈到目录化路径
  const resolveModel = (preferred?: string | null): string | null =>
    matchVrmModel(models, preferred)?.staticPath ?? models[0]?.staticPath ?? null;
  const findByDisplayName = (displayName: string): string | null =>
    models.find((m) => m.displayName === displayName)?.staticPath ?? null;
  const now = Date.now();
  const config: PersonaConfig = {
    activePersonaId: BUILTIN_PERSONA_XIAOLAI,
    personas: [
      {
        id: BUILTIN_PERSONA_XIAOLAI,
        name: '小赖',
        vrmModelPath: resolveModel(avatarConfig?.vrmModelPath ?? findByDisplayName('小赖')),
        // 默认卡通形象：翟小美（petId 失效由 applyPersonaSideEffects 自愈）
        rendererId: 'pet',
        petId: 'zhai-xiaomei',
        voiceId: legacyVoice,
        ttsEngine: 'piper',
        systemPrompt: legacyPrompt,
        isBuiltIn: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
  store.set(PERSONA_CONFIG_KEY, config);
}

// ---------- 应用（镜像写入） ----------

/** persona → 全局配置位的原子镜像序列（v2：形象类型归属 persona）：
 *  1) vrm 自愈（指向的 vrm 被删时回退第一个可用并回写 persona，无可用置 null）
 *  2) pet 自愈（rendererId='pet' 且 petId 失效→pets[0]；宠物全空降级 'vrm'，变更回写 persona）
 *  3) 单次 mutate 写全镜像三字段 avatar_config.{vrmModelPath, rendererId, petId}
 *  4) 三元组变化才推 avatar:switchRenderer {rendererId, petId}——AvatarApp 的 vrm 分支
 *     自行按镜像配置重载模型（单推送防模型双载）；无变化不推（防改名等无关编辑触发渲染器销毁重建闪断）
 *  5) app_config.voice.selectedVoice（注册表校验回退）+ chatModeSystemPrompt
 *  6) persona:changed 主窗口广播 */
export function applyPersonaSideEffects(persona: Persona): { appliedVoiceId: string; appliedVoiceEngine: TtsEngineKind } {
  const store = getStore();
  let target = persona;
  // 1. vrm 自愈（旧扁平路径 basename 重匹配；指向的 vrm 被删时回退第一个可用）
  const models = listVrmModels();
  const modelHit = matchVrmModel(models, target.vrmModelPath);
  const modelPath = modelHit ? modelHit.staticPath : (models[0]?.staticPath ?? null);
  if (modelPath !== target.vrmModelPath) {
    target = updatePersonaEntity(target.id, { vrmModelPath: modelPath }) ?? target;
  }
  // 2. pet 自愈（'pet' 且 petId 失效→默认宠物；全空降级 'vrm'）
  let rendererId: 'vrm' | 'pet' = target.rendererId === 'pet' ? 'pet' : 'vrm';
  let petId: string | null = target.petId ?? null;
  if (rendererId === 'pet') {
    const pets = listPets();
    if (!pets.length) {
      rendererId = 'vrm';
      petId = null;
      target = updatePersonaEntity(target.id, { rendererId, petId }) ?? target;
    } else if (!petId || !pets.some((p) => p.id === petId)) {
      petId = resolveDefaultPetId(pets);
      target = updatePersonaEntity(target.id, { petId }) ?? target;
    }
  }
  // 3. 单次镜像写库（先取旧三元组，供 no-op 推送守卫比对）
  const prev = store.get<Record<string, unknown>>('avatar_config') || {};
  const prevTriple = {
    vrmModelPath: (prev.vrmModelPath as string | null | undefined) ?? null,
    rendererId: prev.rendererId === 'pet' ? ('pet' as const) : ('vrm' as const),
    petId: (prev.petId as string | null | undefined) ?? null,
  };
  store.mutate<Record<string, unknown>>('avatar_config', (cur) => ({
    ...(cur ?? {}),
    vrmModelPath: modelPath,
    rendererId,
    petId,
  }));
  // 4. 热切换（三元组变化才推；窗口未创建时 sendToAvatar 空安全 no-op）
  if (
    prevTriple.vrmModelPath !== modelPath ||
    prevTriple.rendererId !== rendererId ||
    prevTriple.petId !== petId
  ) {
    sendToAvatar('avatar:switchRenderer', { rendererId, petId });
  }
  // 5. 音色 + 引擎 + 提示词镜像：音色校 piper 注册表，无效 id 兜底离线默认。引擎镜像位
  //    selectedVoiceEngine 随音色一并写入（主进程播报组装 getAvatarTtsEngine / 渲染层消费）
  const applied = resolveAppliedVoice(target.voiceId, target.ttsEngine);
  store.mutate<{ voice?: Record<string, unknown> }>('app_config', (cur) => ({
    ...(cur ?? {}),
    voice: { ...(cur?.voice ?? {}), selectedVoice: applied.voiceId, selectedVoiceEngine: applied.ttsEngine, chatModeSystemPrompt: target.systemPrompt },
  }));
  // 6. 广播
  broadcastPersonaChanged(applied);
  return { appliedVoiceId: applied.voiceId, appliedVoiceEngine: applied.ttsEngine };
}

/** avatar:setModel 钩子：AvatarTab 换模型 / AvatarApp 自愈回写 → 单向同步进当前角色实体。
 *  只写 persona 实体（不回写 avatar_config、不 sendToAvatar），防互踢死循环。 */
export function syncActivePersonaModel(modelPath: string): void {
  const cfg = readConfig();
  if (!cfg?.activePersonaId) return;
  const active = cfg.personas.find((p) => p.id === cfg.activePersonaId);
  if (!active || active.vrmModelPath === modelPath) return;
  updatePersonaEntity(active.id, { vrmModelPath: modelPath });
  broadcastPersonaChanged();
}

/** 宠物回写钩子（avatarService 宠物删除回退 / AvatarApp 自愈）：单向同步进当前角色实体。
 *  仅 'pet' 角色响应（'vrm' 角色镜像 petId 恒 null，不参与回写）；只写 persona 实体
 *  （不回写 avatar_config、不 sendToAvatar），防互踢死循环。 */
export function syncActivePersonaPet(petId: string): void {
  const cfg = readConfig();
  if (!cfg?.activePersonaId) return;
  const active = cfg.personas.find((p) => p.id === cfg.activePersonaId);
  if (!active || active.rendererId !== 'pet' || active.petId === petId) return;
  updatePersonaEntity(active.id, { petId });
  broadcastPersonaChanged();
}

// ---------- CRUD ----------

export function createPersona(options: {
  name: string;
  vrmModelPath?: string | null;
  rendererId?: 'vrm' | 'pet';
  petId?: string | null;
  voiceId?: string;
  ttsEngine?: TtsEngineKind;
  asrModel?: string;
  systemPrompt?: string;
}): Persona {
  const name = options.name.trim();
  if (!name) throw new Error('角色名称不能为空');
  const rendererId: 'vrm' | 'pet' = options.rendererId === 'pet' ? 'pet' : 'vrm';
  const now = Date.now();
  const persona: Persona = {
    id: randomUUID(),
    name,
    vrmModelPath: options.vrmModelPath ?? null,
    // 归一：vrm 形象不携带宠物绑定（镜像位 petId 恒 null，自愈/回写逻辑口径一致）
    rendererId,
    petId: rendererId === 'pet' ? options.petId ?? null : null,
    // 默认离线小雅（与全新安装/角色页新建同口径：在线端点内网不可达，在线默认 = 无声）
    voiceId: options.voiceId || DEFAULT_PIPER_VOICE,
    // 引擎随入参（角色页选择成对携带；缺省留给应用时注册表反推）
    ttsEngine: options.ttsEngine,
    asrModel: options.asrModel || '',
    systemPrompt: options.systemPrompt || '',
    isBuiltIn: false,
    createdAt: now,
    updatedAt: now,
  };
  getStore().mutate<PersonaConfig>(PERSONA_CONFIG_KEY, (cur) => {
    const base = cur ?? emptyConfig();
    return { ...base, personas: [...base.personas, persona] };
  });
  broadcastPersonaChanged();
  return persona;
}

/** 更新实体；触及当前角色的三件套字段时重新应用（编辑当前角色即时生效） */
export function updatePersona(
  id: string,
  patch: {
    name?: string;
    vrmModelPath?: string | null;
    rendererId?: 'vrm' | 'pet';
    petId?: string | null;
    voiceId?: string;
    ttsEngine?: TtsEngineKind;
    asrModel?: string;
    systemPrompt?: string;
  },
): Persona | null {
  const normalized: typeof patch = { ...patch };
  if (normalized.name !== undefined) {
    normalized.name = normalized.name.trim();
    if (!normalized.name) throw new Error('角色名称不能为空');
  }
  if (normalized.asrModel !== undefined) {
    normalized.asrModel = String(normalized.asrModel || '').trim();
  }
  if (normalized.rendererId !== undefined) {
    // 归一：非法值归 'vrm'；切回 vrm 时清宠物绑定（镜像位 petId 恒 null，口径一致）
    normalized.rendererId = normalized.rendererId === 'pet' ? 'pet' : 'vrm';
    if (normalized.rendererId === 'vrm') normalized.petId = null;
  }
  const updated = updatePersonaEntity(id, normalized);
  if (!updated) return null;
  if (readConfig()?.activePersonaId === id) {
    applyPersonaSideEffects(updated); // 内部已广播；模型自愈可能再改实体，以库内为准
    return getActivePersona() ?? updated;
  }
  broadcastPersonaChanged();
  return updated;
}

export function deletePersona(id: string): void {
  const cfg = readConfig();
  const target = cfg?.personas.find((p) => p.id === id);
  if (!cfg || !target) throw new Error('角色不存在');
  if (target.isBuiltIn) throw new Error('内置角色不可删除');
  const remaining = cfg.personas.filter((p) => p.id !== id);
  if (cfg.activePersonaId === id) {
    if (!remaining.length) throw new Error('至少保留一个角色');
    const next = remaining[0];
    getStore().mutate<PersonaConfig>(PERSONA_CONFIG_KEY, (cur) => {
      const base = cur ?? emptyConfig();
      return { ...base, activePersonaId: next.id, personas: remaining };
    });
    applyPersonaSideEffects(next); // 删除当前角色自动切换并应用
    return;
  }
  getStore().mutate<PersonaConfig>(PERSONA_CONFIG_KEY, (cur) => {
    const base = cur ?? emptyConfig();
    return { ...base, personas: remaining };
  });
  broadcastPersonaChanged();
}

export function setActivePersona(id: string): Persona {
  const cfg = readConfig();
  const target = cfg?.personas.find((p) => p.id === id);
  if (!cfg || !target) throw new Error('角色不存在');
  if (cfg.activePersonaId !== id) {
    getStore().mutate<PersonaConfig>(PERSONA_CONFIG_KEY, (cur) => {
      const base = cur ?? emptyConfig();
      return { ...base, activePersonaId: id };
    });
  }
  applyPersonaSideEffects(target);
  return getActivePersona() ?? target;
}
