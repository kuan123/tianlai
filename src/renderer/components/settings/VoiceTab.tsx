import React, { useEffect, useState } from 'react';
import { piperTtsService, type PiperVoiceInfo } from '../../services/piperTtsService';
import { doubaoTtsService } from '../../services/doubaoTtsService';
import { configService } from '../../services/config';
import { i18nService } from '../../services/i18n';
import { DOUBAO_PRESET_VOICES, type TtsEngineKind } from '../../../main/libs/voiceRegistry';
import { GenderBadge } from '../ui/GenderBadge';

interface VoiceTabProps {
  /** 当前生效音色（只读展示：高亮当前角色使用的音色，切换音色请到「角色管理」） */
  selectedVoice: string;
  /** 生效音色归属引擎（与 selectedVoice 成对，高亮按 (voiceId, engine) 结构化对判定） */
  selectedVoiceEngine: TtsEngineKind;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
}

const VoiceTab: React.FC<VoiceTabProps> = ({
  selectedVoice,
  selectedVoiceEngine,
  setError,
}) => {
  // Piper 音色清单：动态注册表（内置 + userData/tts 用户音色），目录热刷新时重拉
  const [piperVoiceList, setPiperVoiceList] = useState<PiperVoiceInfo[]>(() => piperTtsService.getVoices());
  // Piper 试听状态（首次试听需加载 ~63MB 模型）
  const [piperTesting, setPiperTesting] = useState<string | null>(null);
  // 豆包凭据表单（app_config.voice.doubao；即时保存，不经本表单 Save）
  const [doubaoCfg, setDoubaoCfg] = useState(() => {
    const d = configService.getConfig().voice?.doubao;
    return { appid: d?.appid ?? '', accessToken: d?.accessToken ?? '', cluster: d?.cluster || 'volcano_tts' };
  });
  const [doubaoSaving, setDoubaoSaving] = useState(false);
  const [doubaoSaved, setDoubaoSaved] = useState(false);
  const [doubaoTesting, setDoubaoTesting] = useState(false);

  // 保存豆包凭据（updateConfig 浅合并，仅传增量；凭据仅存本地）
  const handleSaveDoubao = async () => {
    setDoubaoSaving(true);
    try {
      await configService.updateConfig({
        voice: {
          ...configService.getConfig().voice!,
          doubao: {
            appid: doubaoCfg.appid.trim(),
            accessToken: doubaoCfg.accessToken.trim(),
            cluster: doubaoCfg.cluster.trim() || 'volcano_tts',
          },
        },
      });
      setDoubaoSaved(true);
      setTimeout(() => setDoubaoSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDoubaoSaving(false);
    }
  };

  // 凭据连通性验证：预置女声试听一段（凭据/网络/音色问题都会经异常 surfaced）
  const handleDoubaoTest = async () => {
    if (doubaoTesting) return;
    setDoubaoTesting(true);
    try {
      await doubaoTtsService.testVoice('你好，这是豆包在线合成测试。', DOUBAO_PRESET_VOICES[0].voiceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ttsTestFailed'));
    } finally {
      setDoubaoTesting(false);
    }
  };

  // 语言变化时刷新界面
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => {
      forceUpdate(n => n + 1);
      setPiperVoiceList(piperTtsService.getVoices()); // 名称/描述按语言重映射
    });
    return unsubscribe;
  }, []);

  // 拉取动态音色注册表 + 订阅热刷新（用户目录增删音色即时生效）
  useEffect(() => {
    let mounted = true;
    const load = async () => {
      await piperTtsService.loadVoices();
      if (mounted) setPiperVoiceList(piperTtsService.getVoices());
    };
    void load();
    const off = window.electron?.tts?.onVoiceListChanged?.(() => { void load(); });
    return () => {
      mounted = false;
      off?.();
    };
  }, []);

  const t = (k: string) => i18nService.t(k);

  return (
    <div className="space-y-6">
      {/* 只读提示：生效音色随当前角色 */}
      <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset rounded-lg px-3 py-2">
        {t('voiceReadOnlyHint')}
      </p>

      {/* 豆包（火山引擎）在线合成凭据：用户自配、即时保存（仅存本地） */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-2">{t('ttsDoubaoTitle')}</h4>
        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mb-3">{t('ttsDoubaoHint')}</p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1.5">{t('ttsDoubaoAppid')}</label>
            <input
              type="text"
              value={doubaoCfg.appid}
              onChange={(e) => setDoubaoCfg({ ...doubaoCfg, appid: e.target.value })}
              className="w-full rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1.5">{t('ttsDoubaoCluster')}</label>
            <input
              type="text"
              value={doubaoCfg.cluster}
              placeholder="volcano_tts"
              onChange={(e) => setDoubaoCfg({ ...doubaoCfg, cluster: e.target.value })}
              className="w-full rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-sm"
            />
          </div>
          <div className="col-span-2">
            <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1.5">{t('ttsDoubaoToken')}</label>
            <input
              type="password"
              value={doubaoCfg.accessToken}
              onChange={(e) => setDoubaoCfg({ ...doubaoCfg, accessToken: e.target.value })}
              className="w-full rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-sm"
            />
          </div>
        </div>
        <div className="flex items-center gap-2 mt-3">
          <button
            type="button"
            disabled={doubaoSaving}
            onClick={() => void handleSaveDoubao()}
            className="px-3 py-1.5 text-sm rounded-lg bg-claude-accent hover:bg-claude-accentHover text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t('ttsDoubaoSave')}
          </button>
          <button
            type="button"
            disabled={doubaoTesting}
            onClick={() => void handleDoubaoTest()}
            className="px-3 py-1.5 text-sm rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {doubaoTesting ? t('ttsDoubaoTesting') : t('ttsDoubaoTest')}
          </button>
          {doubaoSaved && (
            <span className="text-xs text-green-500">{t('ttsDoubaoSaved')}</span>
          )}
        </div>
      </div>

      {/* 豆包在线预置音色（voiceId 即 voice_type；凭据/cluster 匹配才可合成） */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-4">{t('ttsDoubaoVoiceList')}</h4>
        <div className="grid grid-cols-2 gap-3">
          {DOUBAO_PRESET_VOICES.map((voice) => (
            <div
              key={voice.voiceId}
              className={`relative p-3 rounded-lg border-2 transition-all ${
                selectedVoiceEngine === 'doubao' && selectedVoice === voice.voiceId
                  ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                  : 'dark:border-claude-darkBorder border-claude-border hover:border-claude-accent/30'
              }`}
            >
              <button
                type="button"
                disabled={doubaoTesting}
                onClick={async (e) => {
                  e.stopPropagation();
                  if (doubaoTesting) return;
                  setDoubaoTesting(true);
                  try {
                    await doubaoTtsService.testVoice('今天天气真好，适合出去散步。', voice.voiceId);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : t('ttsTestFailed'));
                  } finally {
                    setDoubaoTesting(false);
                  }
                }}
                className="absolute top-2 right-2 p-1.5 rounded-full bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-accent hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                title={t('ttsTestVoice')}
              >
                <svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" viewBox="0 0 20 20" className="w-4 h-4">
                  <path d="M6.3 2.84A1.5 1.5 0 004 4.11v11.78a1.5 1.5 0 002.3 1.27l9.344-5.891a1.5 1.5 0 000-2.538L6.3 2.84z"/>
                </svg>
              </button>
              <div className="w-full text-left">
                <div className="flex items-center gap-1.5 mb-1">
                  <span className="font-medium text-sm dark:text-claude-darkText text-claude-text">{voice.name}</span>
                  <GenderBadge gender={voice.gender} />
                </div>
                <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary line-clamp-2">{voice.description}</div>
                <span className="inline-block mt-2 px-1.5 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-600 dark:bg-purple-900/30 dark:text-purple-400">
                  {t('ttsTagOnline')}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Piper 离线音色列表（本地 tts 注册表：内置 + 用户目录；只读展示 + 试听） */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-4">{t('ttsOfflineVoiceList')}</h4>
        <div className="grid grid-cols-2 gap-3">
          {piperVoiceList.map((voice) => (
            <div
              key={voice.voiceId}
              className={`relative p-3 rounded-lg border-2 transition-all ${
                !voice.available
                  ? 'opacity-50 cursor-not-allowed dark:border-claude-darkBorder border-claude-border'
                  : selectedVoiceEngine === 'piper' && selectedVoice === voice.voiceId
                  ? 'border-claude-accent bg-claude-accent/5 dark:bg-claude-accent/10'
                  : 'dark:border-claude-darkBorder border-claude-border hover:border-claude-accent/30'
              }`}
            >
              {/* 试听图标 - 右上角 */}
              {voice.available && (
                <button
                  type="button"
                  disabled={piperTesting !== null}
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (piperTesting) return;
                    setPiperTesting(voice.voiceId);
                    try {
                      await piperTtsService.testVoice('今天天气真好，适合出去散步。', voice.voiceId);
                    } catch (err) {
                      setError(err instanceof Error ? err.message : t('ttsTestFailedModelLoad'));
                    } finally {
                      setPiperTesting(null);
                    }
                  }}
                  className="absolute top-2 right-2 p-1.5 rounded-full bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-accent hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  title={piperTesting === voice.voiceId ? t('ttsTesting') : t('ttsTestVoice')}
                >
                  <svg xmlns="http://www.w3.org/2000/svg" fill="currentColor" viewBox="0 0 20 20" className="w-4 h-4">
                    <path d="M6.3 2.84A1.5 1.5 0 004 4.11v11.78a1.5 1.5 0 002.3 1.27l9.344-5.891a1.5 1.5 0 000-2.538L6.3 2.84z"/>
                  </svg>
                </button>
              )}
              {/* 音色信息（只读：生效音色随当前角色，此处高亮展示 + 试听） */}
              <div className="w-full text-left">
                <div className="flex items-center gap-1.5 mb-1">
                  <span className="font-medium text-sm dark:text-claude-darkText text-claude-text">{voice.name}</span>
                  <GenderBadge gender={voice.gender} />
                  {voice.source === 'user' && (
                    <span className="px-1 py-0.5 rounded text-[10px] bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:text-claude-darkTextSecondary text-claude-textSecondary">
                      {t('avatarPetCustomBadge')}
                    </span>
                  )}
                </div>
                <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary line-clamp-2">{voice.description}</div>
                <span
                  className={`inline-block mt-2 px-1.5 py-0.5 rounded text-xs font-medium ${
                    voice.available
                      ? 'bg-purple-100 text-purple-600 dark:bg-purple-900/30 dark:text-purple-400'
                      : 'bg-gray-100 text-gray-400 dark:bg-gray-800 dark:text-gray-500'
                  }`}
                >
                  {voice.available ? t('ttsTagOffline') : t('ttsTagUnavailable')}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default VoiceTab;
