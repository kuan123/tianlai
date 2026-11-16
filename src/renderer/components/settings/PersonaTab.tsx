import React, { useEffect, useState } from 'react';
import { XCircleIcon } from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import { personaService } from '../../services/personaService';
import { piperTtsService } from '../../services/piperTtsService';
import { doubaoTtsService } from '../../services/doubaoTtsService';
import { DEFAULT_PIPER_VOICE, DOUBAO_PRESET_VOICES, type TtsEngineKind, type VoiceGender } from '../../../main/libs/voiceRegistry';
import { GenderBadge } from '../ui/GenderBadge';
import { PetSpriteIcon, petSheetUrl, VrmThumb, type PetItem } from './avatarPreviews';
import type { Persona } from '../../../main/types/persona';
import { matchVrmModel } from '../../../main/libs/vrmModelMatch';
import type { VrmModelInfo } from '../../avatar/avatarIpc';
import { useAsrModels, type AsrModelOption } from '../../avatar/components/asrModels';

interface PersonaTabProps {
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setNoticeMessage: React.Dispatch<React.SetStateAction<string | null>>;
}

interface EditingState {
  id: string | null; // null = 新建
  name: string;
  rendererId: 'vrm' | 'pet';
  vrmModelPath: string | null;
  petId: string | null;
  voiceId: string;
  /** 音色归属 TTS 引擎（与 voiceId 成对携带；老角色未带字段时打开编辑即反推固化） */
  ttsEngine?: TtsEngineKind;
  /** 语音通话识别引擎（空 = 跟随「语音管理」语音输入引擎） */
  asrModel: string;
  systemPrompt: string;
}

const PersonaTab: React.FC<PersonaTabProps> = ({ setError, setNoticeMessage }) => {
  const t = (k: string) => i18nService.t(k);
  const [, forceUpdate] = useState(0);

  const [personas, setPersonas] = useState<Persona[]>(() => personaService.getPersonas());
  const [activePersonaId, setActivePersonaId] = useState<string | null>(() => personaService.getActivePersonaId());
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<Persona | null>(null);
  const [testingVoice, setTestingVoice] = useState<string | null>(null);

  // Piper 音色选项：动态注册表（内置 + userData/tts 用户音色），目录热刷新时重拉
  const [piperVoiceOptions, setPiperVoiceOptions] = useState<Array<{ voiceId: string; name: string; gender?: VoiceGender }>>(
    () => piperTtsService.getVoices().map((v) => ({ voiceId: v.voiceId, name: v.name, gender: v.gender })),
  );
  // 豆包自定义音色（custom_voices 表 engine='doubao'：控制台开通音色手填 voice_type）
  const [doubaoCustomVoices, setDoubaoCustomVoices] = useState<Array<{ voiceId: string; name: string }>>([]);
  const [newVoiceType, setNewVoiceType] = useState('');
  const [newVoiceName, setNewVoiceName] = useState('');
  const [vrmModels, setVrmModels] = useState<VrmModelInfo[]>([]);
  // ASR 引擎清单（主进程注册表 IPC）+ 语音输入当前引擎（「跟随」选项的当前值展示）
  const asrModels = useAsrModels();
  const [viAsrModel, setViAsrModel] = useState('');
  // 宠物列表（形象绑定选择；petListChanged 动态刷新——pet-creator 生成/删除即时出现）
  const [pets, setPets] = useState<PetItem[]>([]);
  const [hoverPet, setHoverPet] = useState<string | null>(null);

  // 语言变化时刷新界面
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => forceUpdate((n) => n + 1));
    return unsubscribe;
  }, []);

  // persona 缓存订阅（切角色/编辑/删除/模型回写均经 persona:changed 回流）
  useEffect(() => {
    const unsubscribe = personaService.subscribe(() => {
      setPersonas(personaService.getPersonas());
      setActivePersonaId(personaService.getActivePersonaId());
    });
    return unsubscribe;
  }, []);

  // 首次挂载拉取（服务可能早于本组件 init 完成）
  useEffect(() => {
    void personaService.refresh().then(() => {
      setPersonas(personaService.getPersonas());
      setActivePersonaId(personaService.getActivePersonaId());
    });
  }, []);

  // 模型清单（vrmListChanged 动态刷新：用户 vrm 目录增删热出现）
  useEffect(() => {
    window.electron.voiceInput.getConfig().then((vi) => { if (vi) setViAsrModel(vi.asrModel || ''); }).catch(() => {});
    const refreshVrmModels = () => {
      window.electron.avatar.listVrmModels().then((models) => setVrmModels(models || [])).catch(() => {});
    };
    refreshVrmModels();
    const offVrmListChanged = window.electron?.avatar?.onVrmListChanged?.(refreshVrmModels);
    return () => {
      offVrmListChanged?.();
    };
  }, []);

  // 宠物列表拉取 + pet-creator 生成/删除动态刷新（同 AvatarTab 口径）
  useEffect(() => {
    const refreshPets = () => {
      window.electron?.avatar?.listPets?.().then((list) => setPets(list || []));
    };
    refreshPets();
    const offPetListChanged = window.electron?.avatar?.onPetListChanged?.(refreshPets);
    return () => {
      offPetListChanged?.();
    };
  }, []);

  // Esc 关闭弹窗（capture 捕获阶段 stopPropagation，先于 Settings 冒泡层 Esc 消费）
  useEffect(() => {
    if (!deleteConfirm && !editing) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (deleteConfirm) {
          setDeleteConfirm(null);
        } else {
          setEditing(null);
        }
      }
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [deleteConfirm, editing]);

  // 拉取动态 Piper 音色注册表 + 订阅热刷新（用户目录增删音色即时生效）
  useEffect(() => {
    let mounted = true;
    const load = async () => {
      await piperTtsService.loadVoices();
      if (mounted) {
        setPiperVoiceOptions(piperTtsService.getVoices().map((v) => ({ voiceId: v.voiceId, name: v.name, gender: v.gender })));
      }
    };
    void load();
    const off = window.electron?.tts?.onVoiceListChanged?.(() => { void load(); });
    return () => {
      mounted = false;
      off?.();
    };
  }, []);

  // 豆包自定义音色清单（custom_voices 表；预置音色来自 voiceRegistry 静态表）
  const loadDoubaoCustomVoices = async () => {
    try {
      const r = await window.electron.customVoice.list();
      setDoubaoCustomVoices(
        (r.voices ?? [])
          .filter((v) => v.engine === 'doubao')
          .map((v) => ({ voiceId: v.voiceId, name: v.name || v.voiceId })),
      );
    } catch { /* ignore：清单失败仅影响展示名 */ }
  };

  useEffect(() => { void loadDoubaoCustomVoices(); }, []);

  // 卡片摘要音色名：按角色引擎分域取名（piper 注册表 / 豆包预置+自定义）
  const voiceNameOf = (p: Persona): string => {
    if (p.ttsEngine === 'doubao') {
      return DOUBAO_PRESET_VOICES.find((v) => v.voiceId === p.voiceId)?.name
        || doubaoCustomVoices.find((v) => v.voiceId === p.voiceId)?.name
        || p.voiceId;
    }
    return piperVoiceOptions.find((v) => v.voiceId === p.voiceId)?.name || p.voiceId;
  };
  const modelNameOf = (modelPath: string | null): string => {
    if (!modelPath) return t('personaModelNone');
    // 旧扁平持久化路径经 basename 重匹配（迁移后 displayName 不丢）
    const hit = vrmModels.find((m) => m.staticPath === modelPath) ?? matchVrmModel(vrmModels, modelPath);
    return hit?.displayName || modelPath;
  };
  // 卡片摘要按形象类型显示：宠物名 / VRM 模型名
  const petNameOf = (petId: string | null | undefined): string =>
    (petId && pets.find((x) => x.id === petId)?.displayName) || t('avatarRendererPet');
  /** ASR 引擎展示名（跟随主窗语言；用户目录模型加「用户」角标） */
  const asrModelLabel = (m: AsrModelOption): string =>
    (i18nService.getLanguage() === 'en' ? m.nameEn : m.name) + (m.source === 'user' ? ` ·${t('asrUserModelBadge')}` : '');

  const startEdit = (p: Persona) => {
    setEditing({
      id: p.id,
      name: p.name,
      rendererId: p.rendererId === 'pet' ? 'pet' : 'vrm',
      vrmModelPath: p.vrmModelPath,
      petId: p.petId ?? null,
      voiceId: p.voiceId,
      ttsEngine: p.ttsEngine === 'doubao' ? 'doubao' : 'piper',
      asrModel: p.asrModel ?? '',
      systemPrompt: p.systemPrompt,
    });
  };

  const startCreate = () => {
    setEditing({
      id: null,
      name: '',
      rendererId: 'vrm',
      vrmModelPath: vrmModels[0]?.staticPath ?? null,
      petId: null,
      // 默认音色：离线小雅
      voiceId: DEFAULT_PIPER_VOICE,
      ttsEngine: 'piper',
      asrModel: '',
      systemPrompt: '',
    });
  };

  const handleSave = async () => {
    if (!editing) return;
    if (!editing.name.trim()) {
      setError(t('personaNameRequired'));
      return;
    }
    const payload = {
      name: editing.name.trim(),
      rendererId: editing.rendererId,
      vrmModelPath: editing.vrmModelPath,
      petId: editing.rendererId === 'pet' ? editing.petId : null,
      voiceId: editing.voiceId,
      ttsEngine: editing.ttsEngine,
      asrModel: editing.asrModel,
      systemPrompt: editing.systemPrompt,
    };
    const r = editing.id
      ? await window.electron.persona.update(editing.id, payload)
      : await window.electron.persona.create(payload);
    if (!r.success) {
      setError(r.error || t('personaSaveFailed'));
      return;
    }
    await personaService.refresh();
    setPersonas(personaService.getPersonas());
    setActivePersonaId(personaService.getActivePersonaId());
    setEditing(null);
    setNoticeMessage(t('personaSavedNotice'));
  };

  const handleSetActive = async (id: string) => {
    const r = await window.electron.persona.setActive(id);
    if (!r.success) {
      setError(r.error || t('personaSetActiveFailed'));
      return;
    }
    await personaService.refresh();
    setPersonas(personaService.getPersonas());
    setActivePersonaId(personaService.getActivePersonaId());
    setNoticeMessage(t('personaSetActiveNotice'));
  };

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    const target = deleteConfirm;
    setDeleteConfirm(null);
    const r = await window.electron.persona.delete(target.id);
    if (!r.success) {
      setError(r.error || t('personaDeleteFailed'));
      return;
    }
    await personaService.refresh();
    setPersonas(personaService.getPersonas());
    setActivePersonaId(personaService.getActivePersonaId());
    if (editing && editing.id === target.id) setEditing(null);
  };

  const handleTestVoice = async (voiceId: string, engine: TtsEngineKind) => {
    if (testingVoice) return;
    setTestingVoice(voiceId);
    try {
      // 试听按引擎分流：piper 离线合成（首次需加载模型）/ 豆包在线合成（需凭据）
      if (engine === 'doubao') {
        await doubaoTtsService.testVoice('今天天气真好，适合出去散步。', voiceId);
      } else {
        await piperTtsService.testVoice('今天天气真好，适合出去散步。', voiceId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ttsTestFailed'));
    } finally {
      setTestingVoice(null);
    }
  };

  // 添加豆包自定义音色：voice_type 直存 custom_voices(engine='doubao') 并选中新音色
  const handleAddDoubaoVoice = async () => {
    const voiceType = newVoiceType.trim();
    if (!voiceType) {
      setError(t('ttsDoubaoVoiceTypeRequired'));
      return;
    }
    const r = await window.electron.customVoice.save({
      voiceId: voiceType,
      name: newVoiceName.trim() || voiceType,
      description: '',
      engine: 'doubao',
    });
    if (!r.success) {
      setError(r.error || t('ttsDoubaoAddFailed'));
      return;
    }
    setNewVoiceType('');
    setNewVoiceName('');
    await loadDoubaoCustomVoices();
    setEditing((cur) => (cur ? { ...cur, voiceId: voiceType, ttsEngine: 'doubao' } : cur));
  };

  // 删除豆包自定义音色（引用它的角色编辑态回落预置女声）
  const handleDeleteDoubaoVoice = async (voiceId: string) => {
    const r = await window.electron.customVoice.delete(voiceId, 'doubao');
    if (!r.success) {
      setError(r.error || t('ttsDoubaoDeleteFailed'));
      return;
    }
    await loadDoubaoCustomVoices();
    setEditing((cur) => (cur && cur.voiceId === voiceId
      ? { ...cur, voiceId: DOUBAO_PRESET_VOICES[0].voiceId }
      : cur));
  };

  return (
    <div className="space-y-4">
      {/* 页头：角色定义描述 + 新建角色入口 */}
      <div className="flex items-start justify-between gap-4">
        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('personaIntroHint')}</p>
        <button
          type="button"
          onClick={startCreate}
          className="px-3 py-1.5 text-sm bg-claude-accent hover:bg-claude-accentHover text-white rounded-lg transition-colors shrink-0"
        >
          + {t('personaNewBtn')}
        </button>
      </div>

      {/* 角色卡片列表（两列布局） */}
      <div className="grid grid-cols-2 gap-3">
        {personas.map((p) => {
          const active = p.id === activePersonaId;
          const promptFirstLine = p.systemPrompt.split('\n')[0] || t('personaEmptyPrompt');
          return (
            <div
              key={p.id}
              className={`border rounded-xl p-3 transition-colors ${
                active
                  ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                  : 'dark:border-claude-darkBorder border-claude-border'
              }`}
            >
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium dark:text-claude-darkText text-claude-text">{p.name}</span>
                {active && (
                  <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-claude-accent/10 text-claude-accent">
                    {t('personaCurrentBadge')}
                  </span>
                )}
                {p.isBuiltIn && (
                  <span className="px-1.5 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                    {t('personaBuiltInBadge')}
                  </span>
                )}
              </div>
              <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-1.5 truncate">
                {p.rendererId === 'pet' ? petNameOf(p.petId) : modelNameOf(p.vrmModelPath)} ｜ {voiceNameOf(p)}
              </p>
              <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary truncate">
                {promptFirstLine}
              </p>
              <div className="flex items-center gap-2 mt-3 flex-wrap">
                {!active && (
                  <button
                    type="button"
                    onClick={() => void handleSetActive(p.id)}
                    className="px-3 py-1.5 text-sm rounded-lg bg-claude-accent text-white hover:opacity-80 transition-opacity"
                  >
                    {t('personaSetActive')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => startEdit(p)}
                  className="px-3 py-1.5 text-sm rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                >
                  {t('personaEditBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteConfirm(p)}
                  disabled={p.isBuiltIn}
                  title={p.isBuiltIn ? t('personaDeleteBuiltInError') : undefined}
                  className="px-3 py-1.5 text-sm rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-red-500 hover:text-white hover:border-red-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  {t('deleteLabel')}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* 编辑 / 新建弹窗（批次8规范：fixed 全屏 + modal-backdrop + 背景点击取消） */}
      {editing && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center">
          <div className="absolute inset-0 modal-backdrop" onClick={() => setEditing(null)} />
          <div
            className="relative w-[720px] max-w-[90vw] max-h-[85vh] overflow-y-auto rounded-xl shadow-2xl dark:bg-claude-darkSurface bg-claude-surface border dark:border-claude-darkBorder border-claude-border p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text">
              {editing.id ? t('personaEditTitle') : t('personaNewBtn')}
            </h4>

            {/* 名称 */}
            <div>
              <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                {t('personaNameLabel')}
              </label>
              <input
                type="text"
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder={t('personaNamePlaceholder')}
                className="w-full rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-sm"
              />
            </div>

            {/* 形象类型（v2 归属角色）：仿真 VRM / 卡通宠物，决定下方展示模型/宠物选择区 */}
            <div>
              <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                {t('avatarRendererType')}
              </label>
              <div className="inline-flex p-1 rounded-lg border border-claude-border dark:border-claude-darkBorder bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset">
                {([['vrm', 'avatarRendererVrm'], ['pet', 'avatarRendererPet']] as const).map(([id, key]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() =>
                      setEditing(id === 'vrm' ? { ...editing, rendererId: id, petId: null } : { ...editing, rendererId: id })
                    }
                    className={`px-4 py-1.5 text-sm rounded-md transition-colors ${
                      editing.rendererId === id
                        ? 'bg-claude-accent text-white'
                        : 'text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                    }`}
                  >
                    {t(key)}
                  </button>
                ))}
              </div>
            </div>

            {/* 卡通宠物（形象类型=卡通形象时）：卡片图标取精灵图 idle 行帧，hover 播放动画 */}
            {editing.rendererId === 'pet' && (
              <div>
                <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                  {t('avatarPetList')}
                </label>
                {pets.length === 0 ? (
                  <p className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">{t('avatarPetEmpty')}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {pets.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        title={p.description}
                        onMouseEnter={() => setHoverPet(p.id)}
                        onMouseLeave={() => setHoverPet((cur) => (cur === p.id ? null : cur))}
                        onClick={() => setEditing({ ...editing, petId: p.id })}
                        className={`w-[104px] flex flex-col items-center gap-1.5 p-2 rounded-lg border transition-colors ${
                          editing.petId === p.id
                            ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                            : 'border-claude-border dark:border-claude-darkBorder hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                        }`}
                      >
                        <PetSpriteIcon sheetUrl={petSheetUrl(p)} animate={hoverPet === p.id} />
                        <span className="text-xs text-claude-text dark:text-claude-darkText truncate w-full text-center">
                          {p.displayName}
                          {p.source === 'user' && (
                            <span className="ml-1 px-1 rounded bg-claude-accent/15 text-claude-accent text-[10px]">
                              {t('avatarPetCustomBadge')}
                            </span>
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* VRM 模型（形象类型=仿真形象时）：缩略图卡片（目录截图/GLB 内嵌图/首字母
                回退，VrmThumb 与「形象」展示页共用），网格结构与卡通形象选择一致 */}
            {editing.rendererId !== 'pet' && (
            <div>
              <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                {t('avatarVrmModel')}
              </label>
              {vrmModels.length === 0 ? (
                <p className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                  {t('avatarNoVrmModels')}
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing({ ...editing, vrmModelPath: null })}
                    className={`w-[104px] flex flex-col items-center gap-1.5 p-2 rounded-lg border transition-colors ${
                      editing.vrmModelPath === null
                        ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                        : 'border-claude-border dark:border-claude-darkBorder hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                    }`}
                  >
                    <div className="w-[72px] h-[72px] rounded-lg flex items-center justify-center bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset text-claude-textSecondary dark:text-claude-darkTextSecondary text-xl font-semibold">
                      —
                    </div>
                    <span className="text-xs text-claude-text dark:text-claude-darkText truncate w-full text-center">
                      {t('personaModelNone')}
                    </span>
                  </button>
                  {vrmModels.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      title={m.description || m.displayName}
                      onClick={() => setEditing({ ...editing, vrmModelPath: m.staticPath })}
                      className={`w-[104px] flex flex-col items-center gap-1.5 p-2 rounded-lg border transition-colors ${
                        editing.vrmModelPath === m.staticPath
                          ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                          : 'border-claude-border dark:border-claude-darkBorder hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                      }`}
                    >
                      <VrmThumb model={m} />
                      <span className="text-xs text-claude-text dark:text-claude-darkText truncate w-full text-center">
                        {m.displayName}
                      </span>
                      {(m.source === 'user' || (m.gender && m.gender !== 'unset')) && (
                        <div className="flex items-center justify-center gap-1">
                          {m.source === 'user' && (
                            <span className="px-1 rounded bg-claude-accent/15 text-claude-accent text-[10px]">
                              {t('avatarPetCustomBadge')}
                            </span>
                          )}
                          {m.gender && m.gender !== 'unset' && <GenderBadge gender={m.gender} />}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
            )}

            {/* 音色：合成引擎分流（piper 离线注册表 / 豆包在线预置+自定义 voice_type） */}
            <div>
              <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                {t('personaVoiceLabel')}
              </label>
              {/* 引擎切换（与形象类型同款分段控件）：切换即改写 editing.ttsEngine，
                  音色选择按引擎域展示（voiceId 跨引擎可重名，成对存储） */}
              <div className="inline-flex p-1 mb-3 rounded-lg border border-claude-border dark:border-claude-darkBorder bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset">
                {([['piper', 'ttsEnginePiper'], ['doubao', 'ttsEngineDoubao']] as const).map(([id, key]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setEditing({
                      ...editing,
                      ttsEngine: id,
                      voiceId: id === 'doubao' ? DOUBAO_PRESET_VOICES[0].voiceId : DEFAULT_PIPER_VOICE,
                    })}
                    className={`px-4 py-1.5 text-sm rounded-md transition-colors ${
                      (editing.ttsEngine ?? 'piper') === id
                        ? 'bg-claude-accent text-white'
                        : 'text-claude-text dark:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                    }`}
                  >
                    {t(key)}
                  </button>
                ))}
              </div>

              {(editing.ttsEngine ?? 'piper') === 'doubao' ? (
                <div className="space-y-3">
                  {/* 豆包音色：预置（voiceRegistry）+ 自定义（custom_voices engine='doubao'） */}
                  <div className="flex flex-wrap gap-2">
                    {DOUBAO_PRESET_VOICES.map((v) => (
                      <div
                        key={v.voiceId}
                        className={`flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-lg border transition-colors ${
                          editing.voiceId === v.voiceId
                            ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                            : 'dark:border-claude-darkBorder border-claude-border hover:border-claude-accent/30'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setEditing({ ...editing, voiceId: v.voiceId, ttsEngine: 'doubao' })}
                          className="flex items-center gap-1.5 py-0.5 text-sm dark:text-claude-darkText text-claude-text"
                        >
                          {v.name}
                          <GenderBadge gender={v.gender} />
                        </button>
                        <button
                          type="button"
                          disabled={testingVoice !== null}
                          onClick={() => void handleTestVoice(v.voiceId, 'doubao')}
                          className="p-1 rounded-full bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-accent hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          title={t('ttsTestVoice')}
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" viewBox="0 0 20 20" className="w-3.5 h-3.5">
                            <path d="M6.3 2.84A1.5 1.5 0 004 4.11v11.78a1.5 1.5 0 002.3 1.27l9.344-5.891a1.5 1.5 0 000-2.538L6.3 2.84z" />
                          </svg>
                        </button>
                      </div>
                    ))}
                    {doubaoCustomVoices.map((v) => (
                      <div
                        key={v.voiceId}
                        className={`flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-lg border transition-colors ${
                          editing.voiceId === v.voiceId
                            ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                            : 'dark:border-claude-darkBorder border-claude-border hover:border-claude-accent/30'
                        }`}
                      >
                        <button
                          type="button"
                          title={v.voiceId}
                          onClick={() => setEditing({ ...editing, voiceId: v.voiceId, ttsEngine: 'doubao' })}
                          className="flex items-center gap-1.5 py-0.5 text-sm dark:text-claude-darkText text-claude-text"
                        >
                          {v.name}
                          <span className="px-1 rounded bg-claude-accent/15 text-claude-accent text-[10px]">{t('avatarPetCustomBadge')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={testingVoice !== null}
                          onClick={() => void handleTestVoice(v.voiceId, 'doubao')}
                          className="p-1 rounded-full bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-accent hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          title={t('ttsTestVoice')}
                        >
                          <svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" viewBox="0 0 20 20" className="w-3.5 h-3.5">
                            <path d="M6.3 2.84A1.5 1.5 0 004 4.11v11.78a1.5 1.5 0 002.3 1.27l9.344-5.891a1.5 1.5 0 000-2.538L6.3 2.84z" />
                          </svg>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteDoubaoVoice(v.voiceId)}
                          className="p-1 rounded-full dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-red-500 hover:text-white transition-colors"
                          title={t('deleteLabel')}
                        >
                          <XCircleIcon className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                  {/* 添加自定义音色：控制台开通音色手填 voice_type（无克隆上传，凭据侧按量计费） */}
                  <div className="rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset p-3">
                    <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">{t('ttsDoubaoAddHint')}</p>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="text"
                        value={newVoiceType}
                        onChange={(e) => setNewVoiceType(e.target.value)}
                        placeholder={t('ttsDoubaoVoiceTypeLabel')}
                        className="flex-1 min-w-[160px] rounded-lg bg-claude-surface dark:bg-claude-darkSurface dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-1.5 text-sm"
                      />
                      <input
                        type="text"
                        value={newVoiceName}
                        onChange={(e) => setNewVoiceName(e.target.value)}
                        placeholder={t('ttsDoubaoAddVoiceName')}
                        className="flex-1 min-w-[120px] rounded-lg bg-claude-surface dark:bg-claude-darkSurface dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-1.5 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => void handleAddDoubaoVoice()}
                        className="px-3 py-1.5 text-sm rounded-lg bg-claude-accent hover:bg-claude-accentHover text-white transition-colors shrink-0"
                      >
                        + {t('ttsDoubaoAddBtn')}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                /* piper 离线注册表：内置 + 用户目录，动态热刷新 */
                <div className="flex flex-wrap gap-2">
                  {piperVoiceOptions.map((v) => (
                    <div
                      key={v.voiceId}
                      className={`flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-lg border transition-colors ${
                        editing.voiceId === v.voiceId
                          ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                          : 'dark:border-claude-darkBorder border-claude-border hover:border-claude-accent/30'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setEditing({ ...editing, voiceId: v.voiceId, ttsEngine: 'piper' })}
                        className="flex items-center gap-1.5 py-0.5 text-sm dark:text-claude-darkText text-claude-text"
                      >
                        {v.name}
                        <GenderBadge gender={v.gender} />
                      </button>
                      <button
                        type="button"
                        disabled={testingVoice !== null}
                        onClick={() => void handleTestVoice(v.voiceId, 'piper')}
                        className="p-1 rounded-full bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-accent hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        title={t('ttsTestVoice')}
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" viewBox="0 0 20 20" className="w-3.5 h-3.5">
                          <path d="M6.3 2.84A1.5 1.5 0 004 4.11v11.78a1.5 1.5 0 002.3 1.27l9.344-5.891a1.5 1.5 0 000-2.538L6.3 2.84z" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 通话识别（角色独立 ASR 引擎）：默认跟随「语音管理」语音输入引擎，
                可按角色切换；热词为全局公共配置（「ASR 模型」设置页维护） */}
            <div>
              <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                {t('personaAsrLabel')}
              </label>
              <select
                value={editing.asrModel}
                onChange={(e) => setEditing({ ...editing, asrModel: e.target.value })}
                className="w-full rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-sm"
              >
                <option value="">
                  {`${t('personaAsrFollow')}（${t('personaAsrFollowCurrentPrefix')}${
                    asrModelLabel(asrModels.find((m) => m.id === (viAsrModel || 'zipformer-wenetspeech')) ?? asrModels[0])
                  }）`}
                </option>
                {asrModels.map((m) => (
                  <option key={m.id} value={m.id}>{asrModelLabel(m)}</option>
                ))}
              </select>
              <p className="text-xs text-gray-400 mt-1">{t('personaAsrHint')}</p>
            </div>

            {/* 系统提示词 */}
            <div>
              <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                {t('ttsChatPromptLabel')}
              </label>
              <textarea
                value={editing.systemPrompt}
                onChange={(e) => setEditing({ ...editing, systemPrompt: e.target.value })}
                rows={6}
                className="w-full rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-sm resize-none"
                placeholder={t('ttsChatPromptPlaceholder')}
              />
              <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-1 text-right">
                {editing.systemPrompt.length} {t('charCountUnit')}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSave()}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-claude-accent text-white hover:opacity-80 transition-opacity"
              >
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="px-4 py-2 text-sm rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
              >
                {t('cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除确认弹窗（批次8规范：fixed 全屏 + modal-backdrop + 背景点击取消） */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center">
          <div className="absolute inset-0 modal-backdrop" onClick={() => setDeleteConfirm(null)} />
          <div
            className="relative w-80 rounded-xl shadow-2xl dark:bg-claude-darkSurface bg-claude-surface border dark:border-claude-darkBorder border-claude-border p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-col items-center text-center">
              <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mb-3">
                <XCircleIcon className="w-5 h-5 text-red-500" />
              </div>
              <h3 className="text-sm font-semibold dark:text-claude-darkText text-claude-text mb-2">
                {t('personaDeleteTitle')}
              </h3>
              <p className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary mb-5">
                {t('personaDeleteConfirmPrefix')} "{deleteConfirm.name}"{t('personaDeleteConfirmSuffix')}
              </p>
              <div className="flex items-center gap-3 w-full">
                <button
                  type="button"
                  onClick={() => setDeleteConfirm(null)}
                  className="flex-1 px-4 py-2 text-sm rounded-lg dark:text-claude-darkText text-claude-text border dark:border-claude-darkBorder border-claude-border hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete()}
                  className="flex-1 px-4 py-2 text-sm rounded-lg bg-red-500 text-white hover:bg-red-600 transition-colors"
                >
                  {t('deleteLabel')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default PersonaTab;
