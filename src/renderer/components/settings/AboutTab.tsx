import React, { useCallback, useEffect, useState } from 'react';
import { i18nService } from '../../services/i18n';
import { configService } from '../../services/config';
import { exportLogsAndReveal } from '../../services/logs';
import { Toggle } from '../ui/Toggle';

const ABOUT_USER_MANUAL_URL = '';
const ABOUT_SERVICE_TERMS_URL = '';

interface AboutTabProps {
  testMode: boolean;
  setTestMode: React.Dispatch<React.SetStateAction<boolean>>;
  /** 「帮助中心」入口：跳整页帮助视图（三十一轮；错误屏 Settings 不传则按钮隐藏） */
  onShowHelp?: () => void;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
  setNoticeMessage: React.Dispatch<React.SetStateAction<string | null>>;
}

const AboutTab: React.FC<AboutTabProps> = ({
  testMode,
  setTestMode,
  onShowHelp,
  setError,
  setNoticeMessage,
}) => {
  const [appVersion, setAppVersion] = useState('');
  const [buildTime, setBuildTime] = useState('');
  // R3：用户名展示/修改
  const [username, setUsername] = useState('');
  const [usernameSource, setUsernameSource] = useState<'real' | 'anonymous'>('anonymous');
  const [editingUsername, setEditingUsername] = useState(false);
  const [usernameInput, setUsernameInput] = useState('');
  const [savingUsername, setSavingUsername] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [isExportingLogs, setIsExportingLogs] = useState(false);
  const [logoClickCount, setLogoClickCount] = useState(0);
  const [testModeUnlocked, setTestModeUnlocked] = useState(false);

  useEffect(() => {
    window.electron.appInfo.getVersion().then(setAppVersion);
    // 构建时间经 identity:get 通道（主进程 buildEnv 读取 buildInfo.json）
    void window.electron.identity.get().catch(() => null).then((identity) => {
      if (identity?.buildTime) {
        setBuildTime(identity.buildTime);
      }
      if (identity?.usernameSource === 'real' && identity.username) {
        setUsername(identity.username);
        setUsernameSource('real');
      }
    });
  }, []);

  // 已保存的测试模式配置视为已解锁
  useEffect(() => {
    if (testMode) {
      setTestModeUnlocked(true);
    }
  }, [testMode]);

  // R3：用户名编辑——保存后更新本地展示（clientId 不变，主进程已触发即时上报）
  const handleStartEditUsername = useCallback(() => {
    setUsernameInput(username);
    setUsernameError(null);
    setEditingUsername(true);
  }, [username]);

  const handleCancelEditUsername = useCallback(() => {
    setEditingUsername(false);
    setUsernameInput('');
    setUsernameError(null);
  }, []);

  const handleSaveUsername = useCallback(async () => {
    const next = usernameInput.trim();
    if (!next) {
      setUsernameError(i18nService.t('aboutUsernameEmptyError'));
      return;
    }
    setSavingUsername(true);
    setUsernameError(null);
    try {
      const result = await window.electron.identity.setUsername(next);
      if (!result.success || !result.data) {
        setUsernameError(result.error || i18nService.t('aboutUsernameEmptyError'));
        return;
      }
      setUsername(result.data.username);
      setUsernameSource(result.data.usernameSource);
      setEditingUsername(false);
      setUsernameInput('');
      setNoticeMessage(i18nService.t('aboutUsernameSaved'));
    } catch (saveError) {
      setUsernameError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSavingUsername(false);
    }
  }, [usernameInput, setNoticeMessage]);


  const handleOpenUserManual = useCallback(() => {
    void window.electron.shell.openExternal(ABOUT_USER_MANUAL_URL);
  }, []);

  const handleOpenServiceTerms = useCallback(() => {
    void window.electron.shell.openExternal(ABOUT_SERVICE_TERMS_URL);
  }, []);

  // 导出日志：共用 helper（log.exportZip → 打开所在目录 → 组装成功/部分缺失文案），
  // 头像菜单「帮助 → 导出日志」同一实现（三十一轮）
  const handleExportLogs = useCallback(async () => {
    if (isExportingLogs) {
      return;
    }

    setError(null);
    setNoticeMessage(null);
    setIsExportingLogs(true);
    try {
      const outcome = await exportLogsAndReveal();
      if (outcome.canceled) {
        return;
      }
      if (outcome.ok) {
        setNoticeMessage(outcome.message);
      } else {
        setError(outcome.message);
      }
    } finally {
      setIsExportingLogs(false);
    }
  }, [isExportingLogs, setError, setNoticeMessage]);

  return (
    <div className="flex min-h-full flex-col items-center pt-6 pb-3">
      {/* Logo & App Name */}
      <img
        src="logo.png"
        alt="Tianlai"
        className="w-16 h-16 mb-3 cursor-pointer select-none"
        onClick={() => {
          const next = logoClickCount + 1;
          setLogoClickCount(next);
          if (next >= 10 && !testModeUnlocked) {
            setTestModeUnlocked(true);
          }
        }}
      />
      <h3 className="text-lg font-semibold dark:text-claude-darkText text-claude-text">Tianlai</h3>
      <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-1">v{appVersion}</span>
      {buildTime && (
        <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mt-0.5">
          {i18nService.t('aboutBuildTime')}: {buildTime.slice(0, 19).replace('T', ' ')}
        </span>
      )}

      {/* Info Card */}
      <div className="w-full mt-8 rounded-xl border border-claude-border dark:border-claude-darkBorder overflow-hidden">
        {/* R3：用户名展示/修改 */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border dark:border-claude-darkBorder gap-3">
          <span className="text-sm dark:text-claude-darkText text-claude-text shrink-0">{i18nService.t('aboutUsername')}</span>
          {editingUsername ? (
            <div className="flex items-center gap-2 min-w-0">
              <input
                type="text"
                value={usernameInput}
                maxLength={64}
                autoFocus
                onChange={(e) => {
                  setUsernameInput(e.target.value);
                  if (usernameError) setUsernameError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSaveUsername();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    handleCancelEditUsername();
                  }
                }}
                className={`flex-1 min-w-0 px-2 py-1 text-sm rounded-md border bg-transparent dark:text-claude-darkText text-claude-text focus:outline-none focus:ring-1 ${
                  usernameError
                    ? 'border-red-400 focus:ring-red-400'
                    : 'border-claude-border dark:border-claude-darkBorder focus:ring-claude-accent'
                }`}
                placeholder={i18nService.t('aboutUsername')}
                disabled={savingUsername}
              />
              <button
                type="button"
                disabled={savingUsername}
                onClick={() => void handleSaveUsername()}
                className="text-xs px-2 py-0.5 rounded-md bg-claude-accent text-white hover:bg-claude-accentHover transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
              >
                {savingUsername ? '...' : i18nService.t('aboutUsernameSave')}
              </button>
              <button
                type="button"
                disabled={savingUsername}
                onClick={handleCancelEditUsername}
                className="text-xs px-2 py-0.5 rounded-md border border-claude-border dark:border-claude-darkBorder dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-accent dark:hover:text-claude-accent transition-colors disabled:opacity-50 shrink-0"
              >
                {i18nService.t('aboutUsernameCancel')}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary truncate" title={username}>
                {usernameSource === 'real' && username ? username : i18nService.t('aboutUsernameUnset')}
              </span>
              <button
                type="button"
                onClick={handleStartEditUsername}
                className="text-xs px-2 py-0.5 rounded-md border border-claude-border dark:border-claude-darkBorder dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-accent dark:hover:text-claude-accent hover:border-claude-accent dark:hover:border-claude-accent transition-colors shrink-0"
              >
                {usernameSource === 'real' && username ? i18nService.t('aboutUsernameEdit') : i18nService.t('aboutUsernameSave')}
              </button>
            </div>
          )}
        </div>
        {editingUsername && usernameError && (
          <div className="px-4 pb-2 -mt-1 text-right text-xs text-red-500 dark:text-red-400">{usernameError}</div>
        )}
        <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border dark:border-claude-darkBorder">
          <span className="text-sm dark:text-claude-darkText text-claude-text">{i18nService.t('aboutVersion')}</span>
          <div className="flex items-center gap-2">
            <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">{appVersion}</span>
          </div>
        </div>
        <div className="flex items-center justify-between px-4 py-3 border-b border-claude-border dark:border-claude-darkBorder">
          <span className="text-sm dark:text-claude-darkText text-claude-text">{i18nService.t('aboutDevTools')}</span>
          <button
            type="button"
            onClick={() => { void window.electron.devtools.toggle(); }}
            className="text-xs px-2 py-0.5 rounded-md border border-claude-border dark:border-claude-darkBorder dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-accent dark:hover:text-claude-accent
hover:border-claude-accent dark:hover:border-claude-accent transition-colors"
          >
            {i18nService.t('aboutDevToolsOpen')}
          </button>
        </div>
        {/* 手册 URL 未配置时整行隐藏（配置后自动恢复显示） */}
        {Boolean(ABOUT_USER_MANUAL_URL) && (
          <div className={`flex items-center justify-between px-4 py-3${testModeUnlocked ? ' border-b border-claude-border dark:border-claude-darkBorder' : ''}`}>
            <span className="text-sm dark:text-claude-darkText text-claude-text">{i18nService.t('aboutUserManual')}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleOpenUserManual();
              }}
              className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-accent dark:hover:text-claude-accent bg-transparent border-none appearance-none px-1.5 py-0.5 -mx-1.5 -my-0.5 rounded-md cursor-pointer focus:outline-none dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
            >
              {ABOUT_USER_MANUAL_URL}
            </button>
          </div>
        )}
        {testModeUnlocked && (
          <div className="flex items-center justify-between px-4 py-3">
            <span className="text-sm dark:text-claude-darkText text-claude-text">{i18nService.t('testMode')}</span>
            <Toggle
              on={testMode}
              onClick={() => {
                const next = !testMode;
                setTestMode(next);
                // 即时保存：关于页不走底部「保存」按钮
                void configService.updateConfig({
                  app: { ...configService.getConfig().app, testMode: next },
                });
              }}
            />
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="mt-auto w-full pt-14 pb-2 flex flex-col items-center">
        <div className="flex items-center justify-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {/* 服务条款 URL 未配置时隐藏链接与分隔符（配置后自动恢复显示） */}
          {Boolean(ABOUT_SERVICE_TERMS_URL) && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenServiceTerms();
                }}
                className="bg-transparent border-none appearance-none px-1.5 py-0.5 -mx-1.5 -my-0.5 rounded-md cursor-pointer hover:text-claude-accent dark:hover:text-claude-accent transition-colors"
              >
                {i18nService.t('aboutServiceTerms')}
              </button>
              <span className="mx-3 text-xs opacity-40">|</span>
            </>
          )}
          {/* 帮助中心（三十一轮）：改跳整页帮助视图（App→SettingsView→Settings 链路注入；
              错误屏 Settings 不传则整组隐藏，含分隔符） */}
          {onShowHelp && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onShowHelp();
                }}
                className="bg-transparent border-none appearance-none px-1.5 py-0.5 -mx-1.5 -my-0.5 rounded-md cursor-pointer hover:text-claude-accent dark:hover:text-claude-accent transition-colors"
              >
                {i18nService.t('aboutManual')}
              </button>
              <span className="mx-3 text-xs opacity-40">|</span>
            </>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleExportLogs();
            }}
            disabled={isExportingLogs}
            className="bg-transparent border-none appearance-none px-1.5 py-0.5 -mx-1.5 -my-0.5 rounded-md cursor-pointer hover:text-claude-accent dark:hover:text-claude-accent transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isExportingLogs ? i18nService.t('aboutExportingLogs') : i18nService.t('aboutExportLogs')}
          </button>
        </div>

        <p className="mt-5 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {i18nService.t('aboutCopyright')}
        </p>
        <p className="mt-1 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
          Copyright &copy; {new Date().getFullYear()} NetEase Youdao &amp; Tianlai Contributors.
        </p>
      </div>
    </div>
  );
};

export default AboutTab;
