import React, { useEffect, useState } from 'react';
import { i18nService } from '../../services/i18n';
import { personaService } from '../../services/personaService';
import { useAsrModels, type AsrModelOption } from '../../avatar/components/asrModels';

// 「ASR 模型」设置页（基础分组，音色之后）：当前可用的识别引擎/模型清单（描述 +
// 能力徽章 + 各使用方当前选用标记）+ 热词公共配置（自「语音管理」迁入，全局一份，
// 同时作用于语音输入与角色通话，仅对支持热词的引擎生效）。
// 引擎选用入口分散在各使用方：语音输入/会议转写在「语音管理」，角色通话在角色编辑弹窗。

/** 能力徽章文案：本地离线、采样率 16k、断句方式、热词支持 */
const capabilityChips = (m: AsrModelOption, t: (k: string) => string): string[] => [
  t('asrCapLocal'),
  '16kHz',
  t('asrVadClient'),
  m.hotwords ? t('asrHotwordsYes') : t('asrHotwordsNo'),
];

const AsrModelTab: React.FC = () => {
  const t = (k: string) => i18nService.t(k);
  const [, forceUpdate] = useState(0);
  const asrModels = useAsrModels();

  // 各使用方当前选用（语音输入/会议转写自主进程配置实时读；角色通话 = 当前角色
  // asrModel，空则跟随语音输入引擎）
  const [viAsrModel, setViAsrModel] = useState('');
  const [meetingAsrModel, setMeetingAsrModel] = useState('');
  // 热词编辑草稿（失焦或点“保存并生效”后写配置并触发主进程重建识别器）
  const [hotwordsDraft, setHotwordsDraft] = useState('');
  const [savedHotwords, setSavedHotwords] = useState('');
  const [applying, setApplying] = useState(false);
  const [hwStatus, setHwStatus] = useState<{ kind: 'loading' | 'ready' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const unsub = i18nService.subscribe(() => forceUpdate((n) => n + 1));
    return unsub;
  }, []);

  // 配置 + 角色变更均回流刷新（角色切换经 persona:changed 广播）
  useEffect(() => {
    const load = () => {
      window.electron.voiceInput.getConfig().then((cfg: any) => {
        if (!cfg) return;
        setViAsrModel(cfg.asrModel || '');
        setMeetingAsrModel(cfg.meetingAsrModel || '');
        const hw = typeof cfg.hotwords === 'string' ? cfg.hotwords : '';
        setSavedHotwords(hw);
        setHotwordsDraft(hw);
      }).catch(() => { /* 拉取失败保持现状 */ });
    };
    load();
    const offPersona = personaService.subscribe(load);
    return () => { offPersona(); };
  }, []);

  const personaAsr = personaService.getActive()?.asrModel?.trim() || '';
  const callAsrModel = personaAsr || viAsrModel || 'zipformer-wenetspeech';

  /** 热词保存并生效：写配置（主进程按新热词重建识别器），等待重建完成给出反馈；
   *  通话侧引擎的识别器在通话建立时才创建，天然读到新热词 */
  const applyHotwords = async () => {
    if (applying) return;
    if (hotwordsDraft === savedHotwords) return; // 无变化
    setApplying(true);
    setSavedHotwords(hotwordsDraft);
    await window.electron.voiceInput.updateConfig({ hotwords: hotwordsDraft });
    setHwStatus({ kind: 'loading', text: t('hwApplying') });
    try {
      const r = await window.electron.sherpaAsr.preload();
      setHwStatus(r?.local && !r.ready
        ? { kind: 'error', text: t('hwApplyFailedPrefix') + (r.error || t('vpUnknownError')) }
        : { kind: 'ready', text: t('hwApplied') });
    } catch (e: any) {
      setHwStatus({ kind: 'error', text: t('hwApplyFailedPrefix') + (e?.message || e) });
    } finally {
      setApplying(false);
    }
  };

  const hotwordCount = hotwordsDraft.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).length;
  const hotwordsDirty = hotwordsDraft !== savedHotwords;
  const chipClass = 'px-1.5 py-0.5 rounded text-[11px] leading-none';

  return (
    <div className="space-y-6">
      <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('asrTabIntro')}</p>

      {/* 引擎/模型清单（两列卡片）：名称 + 描述 + 能力徽章 + 当前使用方标记 */}
      <div className="grid grid-cols-2 gap-3">
        {asrModels.map((m) => {
          const usages: string[] = [];
          if (m.id === (viAsrModel || 'zipformer-wenetspeech')) usages.push(t('asrUseVoiceInput'));
          if (m.id === (meetingAsrModel || 'zipformer-small-ctc-zh')) usages.push(t('asrUseMeeting'));
          if (m.id === callAsrModel) usages.push(t('asrUseCall'));
          const desc = i18nService.getLanguage() === 'en' ? m.descriptionEn : m.description;
          return (
            <div key={m.id} className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium dark:text-claude-darkText text-claude-text">
                  {i18nService.getLanguage() === 'en' ? m.nameEn : m.name}
                </span>
                {m.source === 'user' && (
                  <span className={`${chipClass} bg-claude-accent/15 text-claude-accent`}>{t('asrUserModelBadge')}</span>
                )}
                {usages.map((u) => (
                  <span key={u} className={`${chipClass} bg-claude-accent/10 text-claude-accent font-medium`}>{u}</span>
                ))}
              </div>
              {desc && <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-1.5">{desc}</p>}
              <div className="flex flex-wrap gap-1.5 mt-2">
                {capabilityChips(m, t).map((c) => (
                  <span key={c} className={`${chipClass} bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:text-claude-darkTextSecondary text-claude-textSecondary`}>{c}</span>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      {/* 热词公共配置（自「语音管理」迁入）：全局一份，语音输入与角色通话共用 */}
      <div className="border rounded-xl dark:border-claude-darkBorder border-claude-border p-4">
        <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-4">{t('hwTitle')}</h4>
        <p className="text-xs text-gray-400 -mt-2 mb-2">{t('asrHwShared')}</p>
        <p className="text-xs text-gray-400 mb-1">{t('hwDesc')}</p>
        <textarea
          value={hotwordsDraft}
          onChange={(e) => setHotwordsDraft(e.target.value)}
          onBlur={() => { if (hotwordsDirty) void applyHotwords(); }}
          disabled={applying}
          rows={4}
          spellCheck={false}
          placeholder={t('hwPlaceholder')}
          className='mt-1 w-full px-3 py-2 text-sm rounded-lg border border-claude-border dark:border-claude-darkBorder bg-white dark:bg-claude-darkInput text-claude-text dark:text-claude-darkText resize-y disabled:opacity-60 disabled:cursor-not-allowed placeholder:text-gray-400 dark:placeholder:text-gray-500'
        />
        <div className='mt-1 flex items-center justify-between gap-2'>
          <span className='text-xs text-gray-400'>
            {hotwordCount > 0
              ? `${t('hwConfiguredPrefix')}${hotwordCount}${t(hotwordCount > 1 ? 'hwConfiguredSuffixPlural' : 'hwConfiguredSuffix')}`
              : t('hwNone')}
          </span>
          {hotwordsDirty && (
            <button type='button' onClick={() => void applyHotwords()} disabled={applying}
              className='text-xs px-2.5 py-1 rounded-md bg-claude-accent text-white hover:opacity-90 disabled:opacity-60 disabled:cursor-not-allowed'>
              {t('hwSaveApply')}
            </button>
          )}
        </div>
        {hwStatus && (
          <p className={'mt-1 text-xs ' + (hwStatus.kind === 'error' ? 'text-red-500' : hwStatus.kind === 'loading' ? 'text-claude-accent animate-pulse' : 'text-gray-400')}>
            {hwStatus.text}
          </p>
        )}
      </div>
    </div>
  );
};

export default AsrModelTab;
