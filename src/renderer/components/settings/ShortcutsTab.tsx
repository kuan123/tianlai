// ShortcutsTab —「快捷键」设置页。
// 可编辑区：settings/newChat 两键（text input，失焦即时保存，留空回退默认；search 键为历史遗留死键，不渲染）。
// 只读区：通用（剪贴板历史/全局搜索/功能列表）与语音输入（语音模式/语音输入/会议模式/文本便签）实际生效快捷键，
// 值取自主进程注册后回写的实际键位（组合键被占用时已自动降级），仅展示不可修改；存量展示模块（通用页/语音输入配置节）保持不动。
import React, { useState, useEffect } from 'react';
import { configService } from '../../services/config';
import { i18nService } from '../../services/i18n';

type ShortcutKey = 'newChat' | 'settings';

// 与 config.ts defaultConfig.shortcuts 保持一致（本地常量避免可选索引类型纠缠）
const DEFAULTS = { newChat: 'Ctrl+N', search: 'Ctrl+F', settings: 'Ctrl+,' };

const ROWS: { key: ShortcutKey; labelKey: string; hintKey: string }[] = [
  { key: 'newChat', labelKey: 'newChat', hintKey: 'shortcutsNewChatHint' },
  { key: 'settings', labelKey: 'openSettings', hintKey: 'shortcutsSettingsHint' },
];

const cardClass = 'space-y-3 rounded-xl border px-4 py-4 dark:border-claude-darkBorder border-claude-border';
const readOnlyInputClass = 'w-36 shrink-0 rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border px-3 py-1.5 text-sm text-center font-mono dark:text-claude-darkTextSecondary text-claude-textSecondary cursor-not-allowed';

// Super/Control → Win/Ctrl 展示替换（与语音输入配置节口径一致）
const prettyShortcut = (value: string, fallback: string): string =>
  (value || fallback).replace(/Super/g, 'Win').replace(/Control/g, 'Ctrl');

const ShortcutsTab: React.FC = () => {
  const [shortcuts, setShortcuts] = useState<Record<string, string | undefined>>(() => ({
    ...DEFAULTS,
    ...configService.getConfig().shortcuts,
  }));

  // 只读快捷键：主进程注册后回写的实际生效键位（一次性拉取，加载中显示 —）
  const [clipboardShortcut, setClipboardShortcut] = useState<string | null>(null);
  const [paletteShortcut, setPaletteShortcut] = useState<string | null>(null);
  const [hubShortcut, setHubShortcut] = useState<string | null>(null);
  const [meetingShortcut, setMeetingShortcut] = useState('');
  const [noteShortcut, setNoteShortcut] = useState('');
  const [voiceModeShortcut, setVoiceModeShortcut] = useState('');
  useEffect(() => {
    void window.electron.clipboardHistory.getState().then((s) => setClipboardShortcut(s?.shortcut || '')).catch(() => setClipboardShortcut(''));
    void window.electron.palette.getState().then((s) => setPaletteShortcut(s?.shortcut || '')).catch(() => setPaletteShortcut(''));
    void window.electron.hub.getState().then((s) => setHubShortcut(s?.shortcut || '')).catch(() => setHubShortcut(''));
    void window.electron.voiceInput.getConfig().then((cfg) => {
      setMeetingShortcut(cfg?.meetingShortcut || '');
      setVoiceModeShortcut(cfg?.voiceModeShortcut || '');
    }).catch(() => { /* ignore */ });
    void window.electron.quickNote.getState().then((s) => setNoteShortcut(s?.shortcut || '')).catch(() => { /* ignore */ });
  }, []);

  const handleChange = (key: ShortcutKey, value: string) => {
    setShortcuts(prev => ({ ...prev, [key]: value }));
  };

  const handleBlur = async (key: ShortcutKey) => {
    const value = shortcuts[key]?.trim();
    // 留空回退默认键位
    if (!value) {
      setShortcuts(prev => ({ ...prev, [key]: DEFAULTS[key] }));
      return;
    }
    const current = configService.getConfig().shortcuts;
    try {
      await configService.updateConfig({
        shortcuts: {
          newChat: current?.newChat ?? DEFAULTS.newChat,
          search: current?.search ?? DEFAULTS.search,
          settings: current?.settings ?? DEFAULTS.settings,
          [key]: value,
        },
      });
    } catch (err) {
      console.error('Failed to save shortcut:', err);
    }
  };

  /** 只读行：label + 禁用输入框（不可修改，仅展示实际生效键位） */
  const readOnlyRow = (label: string, value: string) => (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0 text-sm dark:text-claude-darkText text-claude-text">
        {label}
      </div>
      <input type="text" value={value} readOnly disabled className={readOnlyInputClass} />
    </div>
  );

  return (
    <div className="space-y-5">
      <div>
        <label className="block text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
          {i18nService.t('keyboardShortcuts')}
        </label>
        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mb-3">
          {i18nService.t('shortcutsTabHint')}
        </p>
        <div className={cardClass}>
          {ROWS.map(({ key, labelKey, hintKey }) => (
            <div key={key} className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-sm dark:text-claude-darkText text-claude-text">
                  {i18nService.t(labelKey)}
                </div>
                <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {i18nService.t(hintKey)}
                </div>
              </div>
              <input
                type="text"
                value={shortcuts[key] ?? ''}
                onChange={(e) => handleChange(key, e.target.value)}
                onBlur={() => { void handleBlur(key); }}
                data-shortcut-input="true"
                className="w-36 shrink-0 rounded-xl bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-1.5 text-sm text-center font-mono"
              />
            </div>
          ))}
        </div>
      </div>

      {/* 只读：通用功能快捷键（剪贴板历史 / 全局搜索 / 功能列表） */}
      <div>
        <label className="block text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
          {i18nService.t('general')}
        </label>
        <div className={cardClass}>
          {readOnlyRow(i18nService.t('clipboardHistoryTitle'), clipboardShortcut ?? '—')}
          {readOnlyRow(i18nService.t('paletteTitle'), paletteShortcut ?? '—')}
          {readOnlyRow(i18nService.t('hubTitle'), hubShortcut ?? '—')}
        </div>
      </div>

      {/* 只读：语音输入快捷键（语音模式 / 语音输入 / 会议模式(仅Windows) / 文本便签） */}
      <div>
        <label className="block text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
          {i18nService.t('voiceInputTitle')}
        </label>
        <div className={cardClass}>
          {readOnlyRow(i18nService.t('voiceModeShortcut'), prettyShortcut(voiceModeShortcut, 'Super+Alt+C'))}
          {readOnlyRow(i18nService.t('voiceInputPushShortcut'), 'Win+Alt+Space')}
          {window.electron.platform === 'win32' && (
            readOnlyRow(i18nService.t('voiceInputMeetingShortcut'), prettyShortcut(meetingShortcut, 'Super+Alt+M'))
          )}
          {readOnlyRow(i18nService.t('voiceInputNoteShortcut'), prettyShortcut(noteShortcut, 'Super+Alt+B'))}
        </div>
      </div>
    </div>
  );
};

export default ShortcutsTab;
