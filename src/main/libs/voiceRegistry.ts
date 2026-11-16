// 音色注册表：piper 离线音色与豆包（火山引擎）在线预置音色的 id/名称/描述/性别单一事实源。
// 渲染层 piperTtsService 内置兜底清单引用本表；
// piper 运行时清单走主进程动态注册表（libs/piperVoiceService：内置 + userData/tts）；
// 豆包音色 voiceId 即接口 voice_type（在线侧无本地文件，合成凭据见 config.voice.doubao）。
// 本模块保持纯数据（不 import electron/node 专属 API），主进程与渲染层共用。

export type VoiceGender = 'male' | 'female' | 'child';
export type TtsEngineKind = 'piper' | 'doubao';

export interface RegisteredVoice {
  voiceId: string;
  name: string;
  description: string;
  engine: TtsEngineKind;
  gender: VoiceGender;
}

export const VOICE_REGISTRY: RegisteredVoice[] = [
  // piper 离线合成（sherpa-onnx worker）
  { voiceId: 'piper_xiaoya', name: '小雅（离线）', description: '本地离线合成 · 女声，自然亲和', engine: 'piper', gender: 'female' },
  { voiceId: 'piper_chaowen', name: '超文（离线）', description: '本地离线合成 · 男声，语速平稳', engine: 'piper', gender: 'male' },
  { voiceId: 'piper_huayan', name: 'Huayan（离线）', description: '本地离线合成 · espeak 音素体系女声', engine: 'piper', gender: 'female' },
];

export const DEFAULT_PIPER_VOICE = 'piper_xiaoya';

/** 豆包（火山引擎）在线合成公开预置音色：voiceId 即接口 voice_type。
 *  默认 cluster=volcano_tts（精品音色）；开通大模型音色（BV700_streaming 等）需在
 *  「音色」页把 cluster 改为对应值，或经角色页「自定义音色」手填 voice_type。 */
export const DOUBAO_PRESET_VOICES: RegisteredVoice[] = [
  { voiceId: 'BV001_streaming', name: '通用女声（豆包）', description: '火山引擎在线合成 · 通用女声', engine: 'doubao', gender: 'female' },
  { voiceId: 'BV002_streaming', name: '通用男声（豆包）', description: '火山引擎在线合成 · 通用男声', engine: 'doubao', gender: 'male' },
];

export const piperVoices = (): RegisteredVoice[] =>
  VOICE_REGISTRY.filter((v) => v.engine === 'piper');

/** 按音色 id 查注册表项（自定义音色不在册，返回 null） */
export const findRegisteredVoice = (voiceId: string): RegisteredVoice | null =>
  VOICE_REGISTRY.find((v) => v.voiceId === voiceId) ?? null;
