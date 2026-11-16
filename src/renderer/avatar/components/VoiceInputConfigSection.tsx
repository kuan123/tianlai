import { useState, useEffect } from 'react';
import { i18nService } from '../../services/i18n';
import { store } from '../../store';
import { configService } from '../../services/config';
import { Toggle } from '../../components/ui/Toggle';
import { useAsrModels, type AsrModelOption } from './asrModels';

interface VoiceInputSectionConfig {
  enabled: boolean;
  asrModel?: string;
  /** 会议转写模型（缺省 zipformer-small-ctc-zh） */
  meetingAsrModel?: string;
  hotwords?: string;
  smartRewrite?: boolean;
  overlayStyle?: 'classic' | 'stack' | 'inline';
  overlayShowText?: boolean;
  /** 只读运行时信息：实际生效的会议快捷键（主进程注入） */
  meetingShortcut?: string;
  [key: string]: unknown;
}

/**
 * 智能改写依赖 LLM：检查当前选中模型的 provider 是否已配置
 * （enabled 且已填密钥；ollama 无需密钥；无 provider 信息时按全局 API 配置判断）。
 * 与 apiService.chat 实际取用的配置口径一致。
 */
function llmModelConfigured(): boolean {
  const m = store.getState().model.selectedModel;
  if (!m) return false;
  const providerKey = (m.providerKey || (m.provider || '').toLowerCase()) as string;
  const cfg = configService.getConfig();
  const p = providerKey
    ? (cfg.providers as Record<string, { enabled?: boolean; apiKey?: string } | undefined> | undefined)?.[providerKey]
    : undefined;
  if (p) return !!p.enabled && (!!p.apiKey?.trim() || providerKey === 'ollama');
  return !!cfg.api?.key?.trim();
}

/** ===== 浮层样式预览（按真实胶囊样式等比缩放渲染） ===== */

function MicCircleIcon({ circle, icon }: { circle: number; icon: number }) {
  return (
    <span className='flex items-center justify-center rounded-full bg-white shrink-0' style={{ width: circle, height: circle }}>
      <svg viewBox='0 0 24 24' style={{ width: icon, height: icon }} fill='#2AAB47'>
        <path d='M12 14a3 3 0 003-3V5a3 3 0 00-6 0v6a3 3 0 003 3zm5-3a5 5 0 01-10 0H5a7 7 0 006 6.92V21h2v-3.08A7 7 0 0019 11h-2z' />
      </svg>
    </span>
  );
}

function WaveIcon() {
  return (
    <span className='flex items-center gap-[2px]'>
      {[6, 10, 14, 10, 6].map((h, i) => (
        <span key={i} className='block w-[3px] rounded-[1px] bg-white' style={{ height: h }} />
      ))}
    </span>
  );
}

function TimerIcon() {
  return <span className='text-[9px] leading-none text-white tabular-nums tracking-wide'>0:12</span>;
}

function CapsulePreview({ style }: { style: 'classic' | 'stack' | 'inline' }) {
  return (
    <span className='inline-flex items-center justify-center gap-1.5 h-[34px] px-3 rounded-full bg-[rgba(42,171,71,0.9)]'>
      <WaveIcon />
      {style === 'classic' && <MicCircleIcon circle={16} icon={9} />}
      {style === 'stack' && (
        <span className='flex flex-col items-center gap-[2px]'>
          <TimerIcon />
          <MicCircleIcon circle={12} icon={7} />
        </span>
      )}
      {style === 'inline' && (<>
        <TimerIcon />
        <MicCircleIcon circle={16} icon={9} />
      </>)}
      {style !== 'inline' && <WaveIcon />}
    </span>
  );
}

/** 语音输入配置（核心功能的配置界面：ASR 模型、浮层样式、智能改写；热词已迁「ASR 模型」设置页作公共配置；功能默认启用，快捷键见「快捷键」设置页） */
export function VoiceInputConfigSection() {
  const [config, setConfig] = useState<VoiceInputSectionConfig | null>(null);
  const [, forceUpdate] = useState(0);
  // 本地模型加载状态（切换 ASR 时的加载反馈与防重复点击）
  const [asrLoading, setAsrLoading] = useState(false);
  const [asrStatus, setAsrStatus] = useState<{ kind: 'loading' | 'ready' | 'error'; text: string } | null>(null);
  // 智能改写开启门禁提示（未配置模型时阻止开启并显示）
  const [rewriteHint, setRewriteHint] = useState<string | null>(null);
  // ASR 模型清单（主进程注册表 IPC；用户 userData/asr 目录增删自动热刷新）
  const asrModels = useAsrModels();
  useEffect(() => {
    loadConfig();
    const unsub = i18nService.subscribe(() => forceUpdate(n => n + 1));
    return () => { unsub(); };
  }, []);
  const loadConfig = async () => {
    try {
      const cfg = await window.electron.voiceInput.getConfig();
      if (cfg) {
        setConfig(cfg as unknown as VoiceInputSectionConfig);
      }
    } catch (e) { console.error(e); }
  };
  const updateField = (field: 'asrModel' | 'meetingAsrModel' | 'smartRewrite' | 'overlayStyle' | 'overlayShowText', value: string | boolean) => {
    if (!config) return;
    setConfig({ ...config, [field]: value });
    void window.electron.voiceInput.updateConfig({ [field]: value } as Partial<VoiceInputSectionConfig>);
  };
  if (!config) return null;
  const t = (k: string) => i18nService.t(k);
  /** 模型展示名（跟随主窗语言；注册表清单自带 zh/en 名称） */
  const asrModelLabel = (m: AsrModelOption): string =>
    (i18nService.getLanguage() === 'en' ? m.nameEn : m.name) + (m.source === 'user' ? ` ·${t('asrUserModelBadge')}` : '');
  const findAsrModel = (id: string): AsrModelOption | undefined => asrModels.find((m) => m.id === id);
  /** ASR 切换即生效：写配置后本地模型在主进程加载，此处等待完成并反馈状态（加载期间锁定下拉框防重复点击） */
  const changeAsrModel = async (value: string) => {
    if (asrLoading) return;
    updateField('asrModel', value);
    setAsrLoading(true);
    setAsrStatus({ kind: 'loading', text: t('asrModelLoading') });
    try {
      const r = await window.electron.sherpaAsr.preload();
      setAsrStatus(r?.local && !r.ready
        ? { kind: 'error', text: t('asrLoadFailedPrefix') + (r.error || t('vpUnknownError')) }
        : { kind: 'ready', text: t('asrModelReady') });
    } catch (e: any) {
      setAsrStatus({ kind: 'error', text: t('asrLoadFailedPrefix') + (e?.message || e) });
    } finally {
      setAsrLoading(false);
    }
  };
  /** 开启智能改写前置检查：LLM 模型未配置时阻止开启并提示（关闭不受限） */
  const toggleSmartRewrite = () => {
    if (!config) return;
    const next = !config.smartRewrite;
    if (next && !llmModelConfigured()) {
      setRewriteHint(t('rewriteHintNoModel'));
      return;
    }
    setRewriteHint(null);
    updateField('smartRewrite', next);
  };
  return (<div className='space-y-4'>
        {/* 语音输入模型（听写/语音模式跟随的默认引擎；角色通话可按角色覆盖，见角色页「通话识别」） */}
        <div>
          <label className='text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary'>{t('voiceInputAsrModel')}</label>
          <select value={config.asrModel || 'zipformer-wenetspeech'} onChange={(e) => void changeAsrModel(e.target.value)} disabled={asrLoading}
            className='mt-1 w-full px-3 py-2 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder bg-white dark:bg-claude-darkInput text-claude-text dark:text-claude-darkText disabled:opacity-60 disabled:cursor-not-allowed'>
            {asrModels.map((m) => (
              <option key={m.id} value={m.id}>{asrModelLabel(m)}</option>
            ))}
          </select>
          {/* 所选模型描述（来自注册表清单；用户目录自定义模型自动热出现） */}
          {(() => {
            const sel = findAsrModel(config.asrModel || 'zipformer-wenetspeech');
            const desc = sel ? (i18nService.getLanguage() === 'en' ? sel.descriptionEn : sel.description) : undefined;
            return desc ? <p className='text-xs text-gray-400 mt-1'>{desc}</p> : null;
          })()}
          {asrStatus && (
            <p className={'mt-1 text-xs ' + (asrStatus.kind === 'error' ? 'text-red-500' : asrStatus.kind === 'loading' ? 'text-claude-accent animate-pulse' : 'text-gray-400')}>
              {asrStatus.text}
            </p>
          )}
        </div>
        {/* 会议转写模型（仅 Windows：会议模式扬声器 loopback 采集后后台转写，长音频建议轻量模型） */}
        {window.electron.platform === 'win32' && (
        <div>
          <label className='text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary block'>{t('voiceInputMeetingAsrModel')}</label>
          <select
            value={config.meetingAsrModel || 'zipformer-small-ctc-zh'}
            onChange={(e) => updateField('meetingAsrModel', e.target.value)}
            disabled={asrLoading}
            className='mt-1 w-full px-3 py-2 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder bg-white dark:bg-claude-darkInput text-claude-text dark:text-claude-darkText disabled:opacity-60 disabled:cursor-not-allowed'>
            {asrModels.map((m) => (
              <option key={m.id} value={m.id}>{asrModelLabel(m)}</option>
            ))}
          </select>
          <p className='text-xs text-gray-400 mt-1'>{t('voiceInputMeetingAsrModelHint')}</p>
        </div>
        )}
        {/* 热词已迁「ASR 模型」设置页（全局公共配置，语音输入与角色通话共用） */}
        <div>
          <label className='text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary'>{t('voiceInputOverlayStyle')}</label>
          <p className='text-xs text-gray-400 mt-1'>{t('voiceInputOverlayStyleHint')}</p>
          {/* 三个真实胶囊样式预览并列可点选，直观选择（不显示样式名） */}
          <div className='grid grid-cols-3 gap-2 mt-2'>
            {(['classic', 'stack', 'inline'] as const).map(s => (
              <button key={s} type='button' onClick={() => updateField('overlayStyle', s)}
                className={'flex items-center justify-center rounded-lg border py-3 transition-colors ' + (
                  (config.overlayStyle || 'stack') === s
                    ? 'border-claude-accent bg-claude-accent/5'
                    : 'border-claude-border dark:border-claude-darkBorder hover:border-claude-accent/40'
                )}>
                <CapsulePreview style={s} />
              </button>
            ))}
          </div>
        </div>
        {/* 是否显示说话文本：关闭后浮层仅显示胶囊，不再显示上方白色文本框 */}
        <div className='flex items-center justify-between'>
          <div>
            <label className='text-sm dark:text-claude-darkText text-claude-text'>{t('voiceInputOverlayShowText')}</label>
            <p className='text-xs text-gray-400 mt-1'>{t('voiceInputOverlayShowTextHint')}</p>
          </div>
          <Toggle on={config.overlayShowText !== false} onClick={() => updateField('overlayShowText', config.overlayShowText === false)} />
        </div>
        <div className='flex items-center justify-between'>
          <div>
            <label className='text-sm dark:text-claude-darkText text-claude-text'>{t('voiceInputSmartRewrite')}</label>
            <p className='text-xs text-gray-400 mt-1'>{t('voiceInputSmartRewriteHint')}</p>
            {rewriteHint && <p className='text-xs text-red-500 mt-1'>{rewriteHint}</p>}
          </div>
          <Toggle on={!!config.smartRewrite} onClick={toggleSmartRewrite} />
        </div>
    </div>
  );
}
