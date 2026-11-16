import React, { useState, useEffect, useRef, useMemo } from 'react';
import { configService } from '../services/config';
import { apiService } from '../services/api';
import { themeService } from '../services/theme';
import { i18nService, LanguageType } from '../services/i18n';
import ErrorMessage from './ErrorMessage';
import { XMarkIcon, Cog6ToothIcon, CubeIcon, InformationCircleIcon, ChatBubbleLeftRightIcon, UserCircleIcon, BellIcon, BookmarkSquareIcon, CommandLineIcon, SignalIcon } from '@heroicons/react/24/outline';
import McpVoiceConfigSection from './settings/McpVoiceConfigSection';
import IMSettings from './im/IMSettings';
import GeneralTab from './settings/GeneralTab';
import ModelTab from './settings/ModelTab';
import VoiceConversationTab from './settings/voiceConversation/VoiceConversationTab';
import PersonaTab from './settings/PersonaTab';
import AsrModelTab from './settings/AsrModelTab';
import VoiceTab from './settings/VoiceTab';
import VoiceManagerTab from './settings/VoiceManagerTab';
import AvatarTab from './settings/AvatarTab';
import AvatarSettingsTab from './settings/AvatarSettingsTab';
import CoworkMemoryTab from './settings/CoworkMemoryTab';
import ShortcutsTab from './settings/ShortcutsTab';
import AboutTab from './settings/AboutTab';
import {
  providerKeys,
  getDefaultActiveProvider,
  getDefaultProviders,
  getEffectiveApiFormat,
  resolveBaseUrl,
  type ProviderType,
  type ProvidersConfig,
  type ProviderConfig,
} from './settings/providerConfig';
import { useDispatch } from 'react-redux';
import { setAvailableModels, collectModelsFromProviders } from '../store/slices/modelSlice';
import { personaService } from '../services/personaService';

type TabType = 'general' | 'model' | 'voiceConversation' | 'persona' | 'voice' | 'asr' | 'voiceManager' | 'voiceMcp' | 'coworkMemory' | 'imbot' | 'shortcuts' | 'avatar' | 'avatarSettings' | 'about';

// 参与底部「保存/取消」(handleSubmit)的 Tab；其余 Tab（语音对话/角色/语音管理/语音MCP/ASR模型/形象/形象设置/关于）均为即时保存，不显示 footer
const FOOTER_TABS: ReadonlySet<TabType> = new Set<TabType>(['general', 'model', 'voice']);

export type SettingsOpenOptions = {
  initialTab?: TabType;
  notice?: string;
};

interface SettingsProps extends SettingsOpenOptions {
  onClose: () => void;
  /** 关闭设置并跳主界面对话（App 注入，如形象页「创建卡通形象」按钮） */
  onChatPrefill?: (text: string) => void;
  /** 关于页「帮助中心」链接：跳整页帮助视图（三十一轮） */
  onShowHelp?: () => void;
  /** 内嵌主视图模式：去掉弹窗遮罩/定位与固定尺寸，撑满容器（App 的 settings 视图用）；默认弹窗形态 */
  embedded?: boolean;
}

const Settings: React.FC<SettingsProps> = ({ onClose, initialTab, notice, onChatPrefill, onShowHelp, embedded }) => {
  const dispatch = useDispatch();
  // 状态
  const [activeTab, setActiveTab] = useState<TabType>(initialTab ?? 'general');
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>('system');
  const [language, setLanguage] = useState<LanguageType>('zh');
  const [autoLaunch, setAutoLaunchState] = useState(false);
  const [useSystemProxy, setUseSystemProxy] = useState(false);
  const [isUpdatingAutoLaunch, setIsUpdatingAutoLaunch] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(notice ?? null);
  const [noticeType, setNoticeType] = useState<'success' | 'error'>('success'); // 通知类型
  const initialThemeRef = useRef<'light' | 'dark' | 'system'>(themeService.getTheme());
  const initialLanguageRef = useRef<LanguageType>(i18nService.getLanguage());
  const didSaveRef = useRef(false);

  // Add state for active provider
  const [activeProvider, setActiveProvider] = useState<ProviderType>(getDefaultActiveProvider());

  // Add state for providers configuration
  const [providers, setProviders] = useState<ProvidersConfig>(() => getDefaultProviders());

  // 创建引用来确保内容区域的滚动
  const contentRef = useRef<HTMLDivElement>(null);

  // 音色展示状态（音色/引擎选择归「角色管理」；selectedVoice+selectedVoiceEngine
  // 仅展示用高亮（结构化成对））
  const [selectedVoice, setSelectedVoice] = useState('piper_xiaoya');
  const [selectedVoiceEngine, setSelectedVoiceEngine] = useState<'piper' | 'doubao'>('piper');
  // 降噪模式配置
  const [noiseReductionMode, setNoiseReductionMode] = useState<'rnnoise' | 'browser' | 'off'>('rnnoise');

  const [testMode, setTestMode] = useState(false);

  useEffect(() => {
    try {
      const config = configService.getConfig();

      // Set general settings
      initialThemeRef.current = config.theme;
      initialLanguageRef.current = config.language;
      setTheme(config.theme);
      setLanguage(config.language);
      setUseSystemProxy(config.useSystemProxy ?? false);
      setTestMode(config.app?.testMode ?? false);

      // Load auto-launch setting
      window.electron.autoLaunch.get().then(({ enabled }) => {
        setAutoLaunchState(enabled);
      }).catch(err => {
        console.error('Failed to load auto-launch setting:', err);
      });

      // Set up providers based on saved config

      // Load provider-specific configurations if available
      // 合并已保存的配置和默认配置，确保新添加的 provider 能被显示
      if (config.providers) {
        setProviders(prev => {
          const merged = {
            ...prev,  // 保留默认的 providers（包括新添加的 anthropic）
            ...config.providers,  // 覆盖已保存的配置
          };

          // After merging, find the first enabled provider to set as activeProvider
          // This ensures we don't use stale activeProvider from old config.api.baseUrl
          const firstEnabledProvider = providerKeys.find(providerKey => merged[providerKey]?.enabled);
          if (firstEnabledProvider) {
            setActiveProvider(firstEnabledProvider);
          }

          return Object.fromEntries(
            Object.entries(merged).map(([providerKey, providerConfig]) => {
              const models = providerConfig.models?.map(model => ({
                ...model,
                supportsImage: model.supportsImage ?? false,
              }));
              return [
                providerKey,
                {
                  ...providerConfig,
                  apiFormat: getEffectiveApiFormat(providerKey, (providerConfig as ProviderConfig).apiFormat),
                  models,
                },
              ];
            })
          ) as ProvidersConfig;
        });
      }

      // 加载音色配置（selectedVoice/Engine 仅展示：高亮当前角色音色；切换归「角色管理」）
      if (config.voice) {
        setSelectedVoice(config.voice.selectedVoice || 'piper_xiaoya');
        setSelectedVoiceEngine(config.voice.selectedVoiceEngine || 'piper');
        if (config.voice.noiseReductionMode) {
          setNoiseReductionMode(config.voice.noiseReductionMode);
        }
      }
    } catch (error) {
      setError('Failed to load settings');
    }
  }, []);

  useEffect(() => {
    return () => {
      if (didSaveRef.current) {
        return;
      }
      themeService.setTheme(initialThemeRef.current);
      i18nService.setLanguage(initialLanguageRef.current, { persist: false });
    };
  }, []);

  // 监听标签页切换，确保内容区域滚动到顶部
  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  useEffect(() => {
    setNoticeMessage(notice ?? null);
  }, [notice]);

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  // Subscribe to language changes
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => {
      setLanguage(i18nService.getLanguage());
    });
    return unsubscribe;
  }, []);

  // persona 变更同步（切角色/编辑当前角色时刷新展示用高亮音色/引擎）
  useEffect(() => {
    const unsubscribe = personaService.subscribe((data) => {
      if (data.appliedVoiceId) setSelectedVoice(data.appliedVoiceId);
      if (data.appliedVoiceEngine) setSelectedVoiceEngine(data.appliedVoiceEngine);
    });
    return unsubscribe;
  }, []);

  // Esc 关闭（冒泡阶段监听；语义等同「取消」：未保存的编辑随 onClose 丢弃）
  // 注意：Tab 内嵌套的确认小弹窗（VoiceTab/IntentPage/AvatarTab）使用 capture 捕获阶段监听并 stopPropagation，先于此层消费 Esc
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onClose]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsSaving(true);
    setError(null);

    try {
      const normalizedProviders = Object.fromEntries(
        Object.entries(providers).map(([providerKey, providerConfig]) => {
          const apiFormat = getEffectiveApiFormat(providerKey, providerConfig.apiFormat);
          return [
            providerKey,
            {
              ...providerConfig,
              apiFormat,
              baseUrl: resolveBaseUrl(providerKey as ProviderType, providerConfig.baseUrl, apiFormat),
            },
          ];
        })
      ) as ProvidersConfig;

      // Find the first enabled provider to use as the primary API
      const firstEnabledProvider = Object.entries(normalizedProviders).find(
        ([_, config]) => config.enabled
      );

      const primaryProvider = firstEnabledProvider
        ? firstEnabledProvider[1]
        : normalizedProviders[activeProvider];

      await configService.updateConfig({
        api: {
          key: primaryProvider.apiKey,
          baseUrl: primaryProvider.baseUrl,
        },
        providers: normalizedProviders, // Save all providers configuration
        theme,
        language,
        useSystemProxy,
        // 展开式写入：镜像位（selectedVoice/chatModeSystemPrompt，归「角色管理」写）与
        // 「语音管理」字段（defaultInteractionMode/sleepTimeoutMs 等）不归本表单，
        // 整写会静默清掉——只覆盖本表单真正拥有的两项
        voice: {
          ...configService.getConfig().voice!,
          noiseReductionMode,
        },
        app: {
          ...configService.getConfig().app,
          testMode,
        },
        voiceInput: await (window as any).electron?.voiceInput?.getConfig?.() || configService.getConfig().voiceInput,
      });

      // 应用主题
      themeService.setTheme(theme);

      // 应用语言
      i18nService.setLanguage(language, { persist: false });

      // 音色/引擎无本表单字段（归「角色管理」），无 TTS 应用逻辑

      // Set API with the primary provider
      apiService.setConfig({
        apiKey: primaryProvider.apiKey,
        baseUrl: primaryProvider.baseUrl,
      });

      // 更新 Redux store 中的可用模型列表
      dispatch(setAvailableModels(collectModelsFromProviders(normalizedProviders)));

      didSaveRef.current = true;
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Failed to save settings');
    } finally {
      setIsSaving(false);
    }
  };

  // 阻止点击设置窗口时事件传播到背景
  const handleSettingsClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    console.log('[Settings] handleSettingsClick called');
    console.log('[Settings] Event target:', e.target);
    console.log('[Settings] Event currentTarget:', e.currentTarget);
    console.log('[Settings] Event type:', e.type);
  };

  // 渲染标签页（侧边栏分组：基础[通用/模型/形象/音色/ASR模型] / 语音与对话[角色/语音管理/语音对话/语音MCP/形象管理/记忆] / 其他[快捷键/关于]）
  const sidebarGroups: { titleKey?: string; tabs: { key: TabType; label: string; icon: React.ReactNode }[] }[] = useMemo(() => [
    {
      titleKey: 'settingsGroupBasic',
      tabs: [
        { key: 'general', label: i18nService.t('general'), icon: <Cog6ToothIcon className="h-5 w-5" /> },
        { key: 'model',   label: i18nService.t('model'),   icon: <CubeIcon className="h-5 w-5" /> },
        { key: 'avatar',  label: i18nService.t('appearanceTab'), icon: <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-5 w-5"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" /></svg> },
        { key: 'voice',   label: i18nService.t('settingsVoiceTab'), icon: <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-5 w-5"><path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a6 6 0 006-6v-1.5m-6 7.5a6 6 0 01-6-6v-1.5m6 7.5v3.75m-3.75 0h7.5M12 15.75a3 3 0 01-3-3V4.5a3 3 0 116 0v8.25a3 3 0 01-3 3z" /></svg> },
        { key: 'asr',     label: i18nService.t('settingsAsrTab'),   icon: <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-5 w-5"><path strokeLinecap="round" strokeLinejoin="round" d="M3 12h1.5M6.75 8.25v7.5M10.5 4.5v15M14.25 7.5v9M18 10.5v3M21 12h-1.5" /></svg> },
      ],
    },
    {
      titleKey: 'settingsGroupVoice',
      tabs: [
        { key: 'persona',      label: i18nService.t('personaTab'),               icon: <UserCircleIcon className="h-5 w-5" /> },
        { key: 'voiceManager', label: i18nService.t('settingsVoiceManagerTab'), icon: <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-5 w-5"><path strokeLinecap="round" strokeLinejoin="round" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" /></svg> },
        { key: 'voiceConversation', label: i18nService.t('voiceConversationTab'), icon: <ChatBubbleLeftRightIcon className="h-5 w-5" /> },
        { key: 'voiceMcp',     label: i18nService.t('voiceMcpTab'),             icon: <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-5 w-5"><path strokeLinecap="round" strokeLinejoin="round" d="M5.25 14.25h13.5m-13.5 0a3 3 0 01-3-3m3 3a3 3 0 100 6h13.5a3 3 0 100-6m-16.5-3a3 3 0 013-3h13.5a3 3 0 013 3m-19.5 0a4.5 4.5 0 01.9-2.7L5.737 5.1a3.375 3.375 0 012.7-1.35h7.126c1.062 0 2.062.5 2.7 1.35l2.587 3.45a4.5 4.5 0 01.9 2.7m0 0a3 3 0 01-3 3m0 3h.008v.008h-.008v-.008zm0-6h.008v.008h-.008v-.008zm-3 6h.008v.008h-.008v-.008zm0-6h.008v.008h-.008v-.008z" /></svg> },
        { key: 'avatarSettings', label: i18nService.t('avatarSettingsTab'),   icon: <BellIcon className="h-5 w-5" /> },
        { key: 'coworkMemory', label: i18nService.t('coworkMemoryTab'),         icon: <BookmarkSquareIcon className="h-5 w-5" /> },
      ],
    },
    {
      titleKey: 'settingsGroupOther',
      tabs: [
        // IM 机器人（五十九轮找回恢复：8 平台网关配置/启停/连通性诊断）
        { key: 'imbot', label: i18nService.t('imBot'), icon: <SignalIcon className="h-5 w-5" /> },
        { key: 'shortcuts', label: i18nService.t('shortcutsTab'), icon: <CommandLineIcon className="h-5 w-5" /> },
        { key: 'about', label: i18nService.t('about'), icon: <InformationCircleIcon className="h-5 w-5" /> },
      ],
    },
  ], [language]);

  const activeTabLabel = useMemo(() => {
    return sidebarGroups.flatMap((g) => g.tabs).find((t) => t.key === activeTab)?.label ?? '';
  }, [activeTab, sidebarGroups]);

  const showFooter = FOOTER_TABS.has(activeTab);

  const renderTabContent = () => {
    switch(activeTab) {
      case 'general':
        return (
          <GeneralTab
            theme={theme}
            setTheme={setTheme}
            language={language}
            setLanguage={setLanguage}
            autoLaunch={autoLaunch}
            setAutoLaunchState={setAutoLaunchState}
            isUpdatingAutoLaunch={isUpdatingAutoLaunch}
            setIsUpdatingAutoLaunch={setIsUpdatingAutoLaunch}
            useSystemProxy={useSystemProxy}
            setUseSystemProxy={setUseSystemProxy}
            setError={setError}
          />
        );
      case 'model':
        return (
          <ModelTab
            providers={providers}
            setProviders={setProviders}
            activeProvider={activeProvider}
            setActiveProvider={setActiveProvider}
            language={language}
            setError={setError}
            setNoticeMessage={setNoticeMessage}
          />
        );
      case 'voiceConversation':
        return <VoiceConversationTab />;
      case 'persona':
        return <PersonaTab setError={setError} setNoticeMessage={setNoticeMessage} />;
      case 'voice':
        return (
          <VoiceTab
            selectedVoice={selectedVoice}
            selectedVoiceEngine={selectedVoiceEngine}
            setError={setError}
          />
        );
      case 'asr':
        return <AsrModelTab />;
      case 'voiceManager':
        return (
          <VoiceManagerTab
            noiseReductionMode={noiseReductionMode}
            setNoiseReductionMode={setNoiseReductionMode}
            setNoticeMessage={setNoticeMessage}
            setNoticeType={setNoticeType}
          />
        );
      case 'voiceMcp':
        return <McpVoiceConfigSection />;
      case 'coworkMemory':
        return <CoworkMemoryTab />;
      case 'imbot':
        return <IMSettings />;
      case 'shortcuts':
        return <ShortcutsTab />;
      case 'avatar':
        return <AvatarTab onManagePersona={() => setActiveTab('persona')} onChatPrefill={onChatPrefill} />;
      case 'avatarSettings':
        return <AvatarSettingsTab />;
      case 'about':
        return (
          <AboutTab
            testMode={testMode}
            setTestMode={setTestMode}
            onShowHelp={onShowHelp}
            setError={setError}
            setNoticeMessage={setNoticeMessage}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div
      className={embedded ? 'w-full h-full' : 'fixed inset-0 z-50 modal-backdrop flex items-center justify-center'}
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      <div
        className={embedded
          ? 'relative flex w-full h-full overflow-hidden modal-content'
          : 'relative flex w-[900px] h-[80vh] rounded-2xl dark:border-claude-darkBorder border-claude-border border shadow-modal overflow-hidden modal-content'}
        onClick={handleSettingsClick}
      >
        {/* Left sidebar */}
        <div className={`w-[220px] shrink-0 flex flex-col dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted border-r dark:border-claude-darkBorder border-claude-border overflow-y-auto ${embedded ? '' : 'rounded-l-2xl'}`}>
          <nav className="flex flex-col gap-0.5 px-3 pt-4 pb-4">
            {sidebarGroups.map((group, groupIndex) => (
              <React.Fragment key={group.titleKey ?? `group-${groupIndex}`}>
                {group.titleKey ? (
                  <p className="px-3 pt-4 pb-1.5 text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {i18nService.t(group.titleKey)}
                  </p>
                ) : null}
                {group.tabs.map((tab) => (
                  <button
                    key={tab.key}
                    onClick={() => setActiveTab(tab.key)}
                    className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left ${
                      activeTab === tab.key
                        ? 'bg-claude-accent/10 text-claude-accent'
                        : 'dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover'
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                  </button>
                ))}
              </React.Fragment>
            ))}
          </nav>
        </div>

        {/* Right content */}
        <div className={`relative flex-1 flex flex-col min-w-0 overflow-hidden dark:bg-claude-darkBg bg-claude-bg ${embedded ? '' : 'rounded-r-2xl'}`}>
          {/* Content header（标题随内容列 max-w-3xl 居中对齐；关闭按钮仅弹窗形态保留） */}
          <div className="px-6 pt-5 pb-3 shrink-0">
            <div className="mx-auto w-full max-w-3xl flex justify-between items-center">
              <h3 className="text-lg font-semibold dark:text-claude-darkText text-claude-text">{activeTabLabel}</h3>
              {!embedded && (
                <button
                  onClick={onClose}
                  className="dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text p-1.5 dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover rounded-lg transition-colors"
                >
                  <XMarkIcon className="h-5 w-5" />
                </button>
              )}
            </div>
          </div>

          {noticeMessage && (
            <div className="px-6">
              <div className={`flex items-center justify-between text-white p-4 rounded-xl shadow-lg m-3 backdrop-blur-sm transition-all duration-200 ${
                noticeType === 'error'
                  ? 'bg-gradient-to-r from-red-500/90 to-rose-500/90'
                  : 'bg-gradient-to-r from-green-500/90 to-emerald-500/90'
              }`}>
                <div className="flex items-center space-x-3">
                  {noticeType === 'error' ? (
                    <svg className="h-5 w-5 text-white flex-shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  ) : (
                    <svg className="h-5 w-5 text-white flex-shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                  <span className="text-sm font-medium">{noticeMessage}</span>
                </div>
                <button
                  onClick={() => setNoticeMessage(null)}
                  className="ml-2 text-white hover:text-green-100 rounded-full p-1 hover:bg-white/10 transition-colors"
                >
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="px-6">
              <ErrorMessage
                message={error}
                onClose={() => setError(null)}
              />
            </div>
          )}

          {/* 即时保存 Tab 不渲染 form（无提交按钮也避免 Enter 隐式提交触发 handleSubmit） */}
          {showFooter ? (
            <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
              <div
                ref={contentRef}
                className="px-6 py-4 flex-1 overflow-y-auto"
                style={{ scrollbarGutter: 'stable' }}
              >
                <div className="mx-auto w-full max-w-3xl">
                  {renderTabContent()}
                </div>
              </div>

              {/* Footer buttons */}
              <div className="flex justify-end space-x-4 p-4 dark:border-claude-darkBorder border-claude-border border-t dark:bg-claude-darkBg bg-claude-bg shrink-0">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover rounded-xl transition-colors text-sm font-medium border dark:border-claude-darkBorder border-claude-border active:scale-[0.98]"
                >
                  {i18nService.t('cancel')}
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-4 py-2 bg-claude-accent hover:bg-claude-accentHover text-white rounded-lg transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98]"
                >
                  {isSaving ? i18nService.t('saving') : i18nService.t('save')}
                </button>
              </div>
            </form>
          ) : (
            <div className="flex flex-col flex-1 overflow-hidden">
              <div
                ref={contentRef}
                className="px-6 py-4 flex-1 overflow-y-auto"
                style={{ scrollbarGutter: 'stable' }}
              >
                <div className="mx-auto w-full max-w-3xl">
                  {renderTabContent()}
                </div>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
};

export default Settings;
