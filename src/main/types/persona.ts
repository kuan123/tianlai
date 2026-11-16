// 角色（Persona）类型定义：VRM 模型 + 音色 + Chat 角色提示词三合一。
// 存储：sqlite kv 顶级键 'persona_config'（见 main/personaService.ts）。
// 渲染层经 type-only 引用本文件（先例 AvatarTab → main/libs/bvhMotions）。
import type { TtsEngineKind } from '../libs/voiceRegistry';

export interface Persona {
  /** 'builtin-xiaolai' | crypto.randomUUID()（小天种子已随安装包瘦身移除） */
  id: string;
  name: string;
  /** VRM 模型 staticPath（如 'models/vrm/小赖.vrm'），从 listVrmModels() 取；无可用模型时 null */
  vrmModelPath: string | null;
  /** 形象类型归属（v2）：'vrm' 仿真形象（默认）/ 'pet' 卡通形象；旧库缺字段 = 'vrm'（ensureSeedPersonas backfill） */
  rendererId?: 'vrm' | 'pet';
  /** 卡通宠物 id（rendererId='pet' 时生效，按 listPets() 校验自愈）；vrm 形象恒 null */
  petId?: string | null;
  /** 音色 id（裸 id，无前缀约定）：预置/自定义按引擎分域（同引擎内唯一、跨引擎可
   *  重名），或本地 tts 目录注册表音色 id（piper）；应用时与 ttsEngine 成对校验回退
   *  （无效兜底离线默认） */
  voiceId: string;
  /** 音色归属 TTS 引擎（与 voiceId 成对定位音色，播报路由随此；
   *  缺省（老数据）按注册表反推） */
  ttsEngine?: TtsEngineKind;
  /** 语音通话识别引擎 id（本地模型 id）；空 = 跟随「语音管理」语音输入引擎。
   *  仅通话侧读取（asrService），无镜像副作用；热词恒为全局公共配置 */
  asrModel?: string;
  /** Chat 模式角色提示词（应用时镜像写入 app_config.voice.chatModeSystemPrompt） */
  systemPrompt: string;
  /** 内置角色：不可删除、可编辑 */
  isBuiltIn: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PersonaConfig {
  activePersonaId: string | null;
  personas: Persona[];
}

/** persona:changed 主窗口广播载荷（全量快照） */
export interface PersonaChangedPayload {
  personas: Persona[];
  activePersonaId: string | null;
  /** 本次应用实际生效的音色（经注册表校验回退后）；纯实体更新（改名/同步回写）时缺省 */
  appliedVoiceId?: string;
  /** 生效音色归属引擎（与 appliedVoiceId 成对；渲染层 ttsService.setVoice 双参消费） */
  appliedVoiceEngine?: TtsEngineKind;
}
