import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { RootState } from './store';
import Settings, { type SettingsOpenOptions } from './components/Settings';
import SettingsView from './components/SettingsView';
import Sidebar from './components/Sidebar';
import Toast from './components/Toast';
import LoginGate from './components/LoginGate';
import WindowTitleBar from './components/window/WindowTitleBar';
import { CoworkView } from './components/cowork';
import { SkillsView } from './components/skills';
import { McpView } from './components/mcp';
import TimelineView from './components/timeline/TimelineView';
import MattersView from './components/matters/MattersView';
import MailView from './components/mail/MailView';
import AccountsView from './components/accounts/AccountsView';
import HelpCenterView from './components/help/HelpCenterView';
import { ScheduledTasksView } from './components/scheduledTasks';
import InternalTasksView from './components/internalTasks/InternalTasksView';
import CoworkPermissionModal from './components/cowork/CoworkPermissionModal';
import CoworkQuestionWizard from './components/cowork/CoworkQuestionWizard';
import { configService } from './services/config';
import { apiService } from './services/api';
import { ttsService } from './services/ttsService';
import { piperTtsService } from './services/piperTtsService';
import { personaService } from './services/personaService';
import { themeService } from './services/theme';
import { coworkService } from './services/cowork';
import { scheduledTaskService } from './services/scheduledTask';
import { recordJump } from './services/internalTaskJump';
import { voiceprintService } from './services/voiceprintService';
import { intentService } from './services/intentService';

import { defaultConfig } from './config';
import { setAvailableModels, setSelectedModel, collectModelsFromProviders } from './store/slices/modelSlice';
import { setAgents, setCurrentAgentId } from './store/slices/agentSlice';
import { agentService } from './services/agent';
import type { ApiConfig } from './services/api';
import type { CoworkPermissionResult } from './types/cowork';
import { ChatBubbleLeftRightIcon } from '@heroicons/react/24/outline';
import { i18nService } from './services/i18n';
import { matchesShortcut } from './services/shortcuts';
import { voiceInputService } from './services/voiceInputService';
import { meetingService } from './services/meetingService';
import { processRecord } from './services/matterService';
import { runMailExtraction } from './services/mailExtractService';
import { runMailAnnounce } from './services/mailAnnounceService';

// 主界面视图（settings=设置页，原弹窗迁移为普通视图；accounts=账号及登录、help=帮助中心，
// 三十一轮新增；cowork 常驻仅隐藏见下方注释）
type MainView = 'cowork' | 'skills' | 'mcp' | 'timeline' | 'matters' | 'scheduledTasks' | 'internalTasks' | 'mail' | 'settings' | 'accounts' | 'help';

const App: React.FC = () => {
  // showSettings 仅剩「初始化错误屏」弹窗形态在用；正常流程设置是 mainView='settings' 主视图
  const [showSettings, setShowSettings] = useState(false);
  const [settingsOptions, setSettingsOptions] = useState<SettingsOpenOptions>({});
  // settingsOpenSeq：每次打开设置递增，作为 SettingsView 的 key 让 initialTab/notice 重新生效
  const [settingsOpenSeq, setSettingsOpenSeq] = useState(0);
  const [mainView, setMainView] = useState<MainView>('cowork');
  // mainViewRef 供回调内即时读取当前视图（不等重渲染）；previousMainViewRef 记录进入设置前的视图供返回
  const mainViewRef = useRef<MainView>('cowork');
  const previousMainViewRef = useRef<MainView>('cowork');
  // 对话输入框预填请求（如形象页「创建卡通形象」按钮）：seq 保证同文本可重复触发
  const [chatPrefill, setChatPrefill] = useState<{ text: string; seq: number } | null>(null);
  const [isInitialized, setIsInitialized] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [, forceLanguageRefresh] = useState(0);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  // 登录门：首次/升级后需确认登录（检测在 mount effect 异步完成，默认不阻断）
  const [needLoginGate, setNeedLoginGate] = useState(false);
  // 当前登录展示名（全名优先；未登录为 null）
  const [loginUser, setLoginUser] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const hasInitialized = useRef(false);
  const dispatch = useDispatch();
  const selectedModel = useSelector((state: RootState) => state.model.selectedModel);
  const pendingPermissions = useSelector((state: RootState) => state.cowork.pendingPermissions);
  const pendingPermission = pendingPermissions[0] ?? null;
  const isWindows = window.electron.platform === 'win32';

  useEffect(() => {
    const w = window as any;
    const vi = w.electron?.voiceInput;
    if (!vi?.onStart || !vi?.onStop) return;
    const startVoiceInput = async ({ mode }: { mode?: string } = {}) => {
      const cfg = await vi.getConfig();
      try {
        await voiceInputService.start({
          mode: mode ?? 'push',
          smartRewrite: cfg?.smartRewrite ?? false,
          onPartialText: (t) => { void vi.overlayText(t); },
          onFinalText: (t) => {
            void vi.insertText(t);
            void vi.hideOverlay();
          },
        });
      } catch (e) {
        console.error('[App] voice input start failed:', e);
        void vi.hideOverlay();
      }
    };
    // 便签语音填充：复用语音输入引擎链路（三引擎/能量门控/会话代际），
    // partial/final 经主进程回流便签窗；不落语音历史（文本只进便签，不双记）、不走浮层
    const startNoteVoiceInput = async () => {
      try {
        await voiceInputService.start({
          mode: 'quickNote',
          smartRewrite: false,
          recordHistory: false,
          onPartialText: (t) => { void w.electron?.quickNote?.voiceEvent({ kind: 'partial', text: t }); },
          onFinalText: (t) => { void w.electron?.quickNote?.voiceEvent({ kind: 'final', text: t }); },
        });
      } catch (e) {
        console.error('[App] note voice input start failed:', e);
        void w.electron?.quickNote?.voiceEvent({ kind: 'error', text: '语音输入启动失败' });
      }
    };
    const unsubStart = vi.onStart((data: any) => {
      // 会议模式（Win+Alt+M）：走双通道采集服务，停止后后台离线转写
      if (data?.mode === 'meeting') { void meetingService.start(); return; }
      // 便签语音填充（便签窗麦克风按钮触发）
      if (data?.mode === 'quickNote') { void startNoteVoiceInput(); return; }
      void startVoiceInput(data);
    });
    const unsubStop = vi.onStop(() => {
      if (meetingService.isActive()) { void meetingService.stop(); return; }
      void voiceInputService.stop();
    });
    // 主进程收尾兜底超时强制中止：丢弃未完成链路，恢复可响应状态
    const unsubAbort = vi.onAbort ? vi.onAbort(() => {
      if (meetingService.isActive()) { meetingService.abort(); return; }
      voiceInputService.abort();
    }) : null;
    return () => {
      unsubStart?.();
      unsubStop?.();
      unsubAbort?.();
    };
  }, []);

  // 便签保存后触发事项归类：与语音输入结束后的加工同一条串行队列
  useEffect(() => {
    const w = window as any;
    const unsub = w.electron?.ipcRenderer?.on('quickNote:saved', (recordId: string) => {
      if (recordId) processRecord(recordId);
    });
    return () => { unsub?.(); };
  }, []);

  // 定时批量提炼到点（二期 §4.3，主进程分钟级调度下发）：渲染层执行 LLM 判定后回报
  useEffect(() => {
    const w = window as any;
    const unsub = w.electron?.ipcRenderer?.on('mail:extractDue', (payload: { days?: string[] }) => {
      const days = Array.isArray(payload?.days) ? payload.days : [];
      if (days.length === 0) return;
      void runMailExtraction(days)
        .then(({ done, allOk }) => { void w.electron?.mail?.reportExtract(done, allOk); })
        .catch(() => { void w.electron?.mail?.reportExtract([], false); });
    });
    return () => { unsub?.(); };
  }, []);

  // 新邮件播报（IDLE 关注目录来信，主进程累积窗收口整批下发）：渲染层批量择要摘要 → 回主进程虚拟人播报
  useEffect(() => {
    const w = window as any;
    const unsub = w.electron?.ipcRenderer?.on('mail:newMailAnnounce', (payload: { batches?: { folder?: unknown; uids?: unknown }[] }) => {
      const batches = (Array.isArray(payload?.batches) ? payload.batches : [])
        .map((b) => ({
          folder: typeof b?.folder === 'string' ? b.folder : '',
          uids: Array.isArray(b?.uids) ? b.uids.map(Number).filter(Boolean) : [],
        }))
        .filter((b) => b.folder && b.uids.length > 0);
      if (batches.length === 0) return;
      void runMailAnnounce(batches);
    });
    return () => { unsub?.(); };
  }, []);

  const waitWithTimeout = useCallback(
    async <T,>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
      return await new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        promise.then(
          (value) => {
            window.clearTimeout(timer);
            resolve(value);
          },
          (error) => {
            window.clearTimeout(timer);
            reject(error);
          }
        );
      });
    },
    []
  );

  // 初始化应用
  useEffect(() => {
    if (hasInitialized.current) {
      return;
    }
    hasInitialized.current = true;

    const initializeApp = async () => {
      try {
        console.info('[App] initializeApp: start');
        // 标记平台，用于 CSS 条件样式（如 Windows 标题栏按钮区域留白）
        document.documentElement.classList.add(`platform-${window.electron.platform}`);

        // 初始化配置
        console.info('[App] initializeApp: configService.init');
        await waitWithTimeout(configService.init(), 5000, 'configService.init');
        
        // 初始化主题
        console.info('[App] initializeApp: themeService.initialize');
        themeService.initialize();

        // 初始化语言
        console.info('[App] initializeApp: i18nService.initialize');
        await waitWithTimeout(i18nService.initialize(), 5000, 'i18nService.initialize');
        
        console.info('[App] initializeApp: configService.getConfig');
        const config = await configService.getConfig();
        
        const apiConfig: ApiConfig = {
          apiKey: config.api.key,
          baseUrl: config.api.baseUrl,
        };
        apiService.setConfig(apiConfig);

        // 拉取动态 Piper 音色注册表（内置 + userData/tts 用户音色）：isAvailable 是
        // 渲染层引擎路由依据，必须在首次 setVoice/speak 前就绪（含用户自加无前缀音色）
        await waitWithTimeout(piperTtsService.init(), 3000, 'piperTtsService.init')
          .catch((error) => console.warn('[App] piper registry init failed:', error));
        if (config.voice?.selectedVoice) {
          ttsService.setVoice(config.voice.selectedVoice, config.voice.selectedVoiceEngine);
        }
        // 离线 piper 延迟预热（主进程 worker，错峰：avatar+5s / TTS+20s /
        // ASR+30s / 声纹+45s），避免启动内存峰值；首次播报经 synthesize 仍会按需加载。
        setTimeout(() => {
          piperTtsService.preload().catch((error) => {
            console.warn('[App] piper model preload failed:', error);
          });
        }, 20_000);

        // 初始化角色缓存（persona:changed 广播回流时联动 configService.reload + TTS 热更）
        console.info('[App] initializeApp: personaService.init');
        await waitWithTimeout(personaService.init(), 5000, 'personaService.init');

        // 异步初始化声纹服务（预加载所有模型），不阻塞应用启动
        console.info('[App] initializeApp: voiceprintService.init (async)');
        voiceprintService.init().then(() => {
          console.info('[App] voiceprintService initialized successfully');
        }).catch((error) => {
          console.error('[App] voiceprintService initialization failed:', error);
        });

        // 从 providers 配置中加载可用模型列表到 Redux
        const resolvedModels = collectModelsFromProviders(config.providers);
        if (resolvedModels.length > 0) {
          dispatch(setAvailableModels(resolvedModels));
          const preferredModel = resolvedModels.find(
            model => model.id === config.model.defaultModel
              && (!config.model.defaultModelProvider || model.providerKey === config.model.defaultModelProvider)
          ) ?? resolvedModels[0];
          dispatch(setSelectedModel(preferredModel));
        }

        setIsInitialized(true);
        console.info('[App] initializeApp: shell ready');

        // 同步预置意图（添加新的预置意图到数据库）
        void intentService.syncPresetIntents().catch((error) => {
          console.error('[App] initializeApp: intentService.syncPresetIntents failed:', error);
        });

        // 加载单 agent 列表并选定当前 agent（原由 Sidebar 的 AgentSelector 完成，单 agent 化后上提）
        try {
          const list = await agentService.listAgents();
          dispatch(setAgents(list));
          const def = list.find(a => a.isDefault) ?? list[0];
          if (def) {
            dispatch(setCurrentAgentId(def.id));
          }
        } catch (error) {
          console.error('[App] initializeApp: agentService.listAgents failed:', error);
        }

        // 初始化定时任务（事件监听 + 任务列表加载）
        await waitWithTimeout(scheduledTaskService.init(), 5000, 'scheduledTaskService.init').catch((error) => {
          console.error('[App] initializeApp: scheduledTaskService.init failed:', error);
        });

      } catch (error) {
        console.error('Failed to initialize app:', error);
        setInitError(i18nService.t('initializationError'));
        setIsInitialized(true);
      }
    };

    void initializeApp();
  }, [dispatch, waitWithTimeout]);

  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => {
      forceLanguageRefresh((prev) => prev + 1);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  // Network status monitoring
  useEffect(() => {
    const handleOnline = () => {
      console.log('[Renderer] Network online');
      window.electron.networkStatus.send('online');
    };

    const handleOffline = () => {
      console.log('[Renderer] Network offline');
      window.electron.networkStatus.send('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!isInitialized || !selectedModel?.id) return;
    const config = configService.getConfig();
    if (
      config.model.defaultModel === selectedModel.id
      && (config.model.defaultModelProvider ?? '') === (selectedModel.providerKey ?? '')
    ) {
      return;
    }
    void configService.updateConfig({
      model: {
        ...config.model,
        defaultModel: selectedModel.id,
        defaultModelProvider: selectedModel.providerKey,
      },
    });
  }, [isInitialized, selectedModel?.id, selectedModel?.providerKey]);

  // 设置关闭/切走后的配置重同步：apiService 拿最新 key/baseUrl，模型列表刷新进 Redux
  const syncConfigAfterSettingsClose = useCallback(() => {
    const config = configService.getConfig();
    apiService.setConfig({
      apiKey: config.api.key,
      baseUrl: config.api.baseUrl,
    });

    const allModels = collectModelsFromProviders(config.providers);
    if (allModels.length > 0) {
      dispatch(setAvailableModels(allModels));
    }
  }, [dispatch]);

  // 统一视图切换入口：从设置切走（无论关闭还是点侧栏其他导航）都先做配置重同步
  const switchMainView = useCallback((next: MainView) => {
    if (mainViewRef.current === 'settings' && next !== 'settings') {
      syncConfigAfterSettingsClose();
    }
    mainViewRef.current = next;
    setMainView(next);
  }, [syncConfigAfterSettingsClose]);

  const handleShowSettings = useCallback((options?: SettingsOpenOptions) => {
    setSettingsOptions({
      initialTab: options?.initialTab,
      notice: options?.notice,
    });
    // 初始化错误屏没有主界面可切换，仍用弹窗形态
    if (initError) {
      setShowSettings(true);
      return;
    }
    if (mainViewRef.current !== 'settings') {
      // 仅首次进入时递增 key 重挂载（应用 initialTab/notice）；已在设置页时重复打开
      // 不重置未保存的表单编辑（与旧弹窗行为一致）
      previousMainViewRef.current = mainViewRef.current;
      setSettingsOpenSeq((seq) => seq + 1);
      switchMainView('settings');
    }
  }, [initError, switchMainView]);

  const handleShowSkills = useCallback(() => {
    switchMainView('skills');
  }, [switchMainView]);

    const handleShowMcp = useCallback(() => {
    switchMainView('mcp');
  }, [switchMainView]);

  const handleShowTimeline = useCallback(() => {
    switchMainView('timeline');
  }, [switchMainView]);

  const handleShowMatters = useCallback(() => {
    switchMainView('matters');
  }, [switchMainView]);

  const handleShowScheduledTasks = useCallback(() => {
    switchMainView('scheduledTasks');
  }, [switchMainView]);

  const handleShowInternalTasks = useCallback(() => {
    switchMainView('internalTasks');
  }, [switchMainView]);

  const handleShowMail = useCallback(() => {
    switchMainView('mail');
  }, [switchMainView]);

  // 账号及登录 / 帮助中心（三十一轮）：照 handleShowSettings 记录来源视图，× 返回
  const handleShowAccounts = useCallback(() => {
    if (mainViewRef.current !== 'accounts') {
      previousMainViewRef.current = mainViewRef.current;
      switchMainView('accounts');
    }
  }, [switchMainView]);

  const handleShowHelp = useCallback(() => {
    if (mainViewRef.current !== 'help') {
      previousMainViewRef.current = mainViewRef.current;
      switchMainView('help');
    }
  }, [switchMainView]);

  const handleCloseOverlayView = useCallback(() => {
    // accounts/help 共用：回来源视图（从设置跳来时 switchMainView 自带配置重同步）
    switchMainView(previousMainViewRef.current);
  }, [switchMainView]);

  // 跨视图跳转（二期三源时间线）：切到邮箱视图并定位某封邮件（folder/uid）
  const [mailLocate, setMailLocate] = useState<{ folder: string; uid: number } | null>(null);
  const handleShowMailAt = useCallback((folder: string, uid: number) => {
    setMailLocate({ folder, uid });
    switchMainView('mail');
  }, [switchMainView]);
  const handleMailLocated = useCallback(() => setMailLocate(null), []);

  const handleToggleSidebar = useCallback(() => {
    setIsSidebarCollapsed((prev) => !prev);
  }, []);

  // 单任务"小赖"模式：进入（或回到）唯一常驻的"小赖"会话
  const handleOpenXiaolai = useCallback(async () => {
    switchMainView('cowork');
    const xiaolaiId = coworkService.getXiaolaiSessionId();
    if (xiaolaiId) {
      await coworkService.loadSession(xiaolaiId);
    }
  }, [switchMainView]);

  // 刷新侧栏登录展示名（启动检测 / 登录门成功共用）
  const refreshLoginStatus = useCallback(() => {
    window.electron.login.getStatus().then((status) => {
      setLoginUser(status.displayName ?? status.username ?? null);
    }).catch(() => {
      // 检测失败不阻断使用
    });
  }, []);

  // 退出登录：清除登录态并回到登录门
  const handleLogout = useCallback(() => {
    window.electron.login.logout()
      .then((result) => {
        if (result.success) {
          setLoginUser(null);
          setNeedLoginGate(true);
        }
      })
      .catch(() => { /* ignore */ });
  }, []);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2200);
  }, []);

  const handlePermissionResponse = useCallback(async (result: CoworkPermissionResult) => {
    if (!pendingPermission) return;
    await coworkService.respondToPermission(pendingPermission.requestId, result);
  }, [pendingPermission]);

  const handleCloseSettings = useCallback(() => {
    setShowSettings(false);
    syncConfigAfterSettingsClose();
    // 主视图形态下回到进入设置前的视图（错误屏弹窗形态时 mainView 不是 settings，跳过）
    if (mainViewRef.current === 'settings') {
      switchMainView(previousMainViewRef.current);
    }
  }, [syncConfigAfterSettingsClose, switchMainView]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;

      const { shortcuts } = configService.getConfig();
      const activeShortcuts = {
        ...defaultConfig.shortcuts,
        ...(shortcuts ?? {}),
      };

      if (matchesShortcut(event, activeShortcuts.newChat)) {
        event.preventDefault();
        void handleOpenXiaolai();
      }

      if (matchesShortcut(event, activeShortcuts.settings)) {
        event.preventDefault();
        handleShowSettings();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [handleShowSettings, handleOpenXiaolai]);

  // 内部任务中心跳转协议（双监听器模式）：App 负责切到视图 + 把跳转请求转存单例——事件
  // dispatch 时 InternalTasksView 往往尚未挂载（其自身监听器要等渲染后才注册，收不到
  // 本次事件），视图挂载时经 internalTaskJump 单例取走消费（internalTask:open
  // {source,taskKey}；internalTask:viewSession {sessionId}）
  useEffect(() => {
    const switchToInternalTasks = (event: Event): void => {
      const detail = (event as CustomEvent).detail ?? {};
      if (event.type === 'internalTask:open') {
        if (detail.source && detail.taskKey) {
          recordJump({ kind: 'open', source: detail.source, taskKey: detail.taskKey });
        }
      } else if (detail.sessionId) {
        recordJump({ kind: 'viewSession', sessionId: detail.sessionId });
      }
      switchMainView('internalTasks');
    };
    window.addEventListener('internalTask:open', switchToInternalTasks);
    window.addEventListener('internalTask:viewSession', switchToInternalTasks);
    return () => {
      window.removeEventListener('internalTask:open', switchToInternalTasks);
      window.removeEventListener('internalTask:viewSession', switchToInternalTasks);
    };
  }, [switchMainView]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Listen for toast events from child components
  useEffect(() => {
    const handler = (e: Event) => {
      const message = (e as CustomEvent<string>).detail;
      if (message) showToast(message);
    };
    window.addEventListener('app:showToast', handler);
    return () => window.removeEventListener('app:showToast', handler);
  }, [showToast]);

  // 监听托盘菜单打开设置的 IPC 事件
  useEffect(() => {
    const unsubscribe = window.electron.ipcRenderer.on('app:openSettings', () => {
      handleShowSettings();
    });
    return unsubscribe;
  }, [handleShowSettings]);

  // 登录门：启动检测登录态（首次使用/版本更新后 needLogin=true）
  useEffect(() => {
    window.electron.login.getStatus().then((status) => {
      setLoginUser(status.displayName ?? status.username ?? null);
      if (status.needLogin) {
        setNeedLoginGate(true);
      }
    }).catch(() => {
      // 检测失败不阻断使用
    });
  }, []);

  // 根据场景选择使用哪个权限组件
  const permissionModal = useMemo(() => {
    if (!pendingPermission) return null;

    // 检查是否为 AskUserQuestion 且有多个问题 -> 使用向导式组件
    const isQuestionTool = pendingPermission.toolName === 'AskUserQuestion';
    if (isQuestionTool && pendingPermission.toolInput) {
      const rawQuestions = (pendingPermission.toolInput as Record<string, unknown>).questions;
      const hasMultipleQuestions = Array.isArray(rawQuestions) && rawQuestions.length > 1;

      if (hasMultipleQuestions) {
        return (
          <CoworkQuestionWizard
            permission={pendingPermission}
            onRespond={handlePermissionResponse}
          />
        );
      }
    }

    // 其他情况使用原有的权限模态框
    return (
      <CoworkPermissionModal
        permission={pendingPermission}
        onRespond={handlePermissionResponse}
      />
    );
  }, [pendingPermission, handlePermissionResponse]);

  const isOverlayActive = showSettings || pendingPermissions.length > 0;
  const windowsStandaloneTitleBar = isWindows ? (
    <div className="draggable relative h-9 shrink-0 dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted">
      <WindowTitleBar isOverlayActive={isOverlayActive} />
    </div>
  ) : null;

  if (!isInitialized) {
    return (
      <div className="h-screen overflow-hidden flex flex-col">
        {windowsStandaloneTitleBar}
        <div className="flex-1 flex items-center justify-center dark:bg-claude-darkBg bg-claude-bg">
          <div className="flex flex-col items-center space-y-4">
            <div className="w-16 h-16 rounded-full bg-gradient-to-br from-claude-accent to-claude-accentHover flex items-center justify-center shadow-glow-accent animate-pulse">
              <ChatBubbleLeftRightIcon className="h-8 w-8 text-white" />
            </div>
            <div className="w-24 h-1 rounded-full bg-claude-accent/20 overflow-hidden">
              <div className="h-full w-1/2 rounded-full bg-claude-accent animate-shimmer" />
            </div>
            <div className="dark:text-claude-darkText text-claude-text text-xl font-medium">{i18nService.t('loading')}</div>
          </div>
        </div>
      </div>
    );
  }

  if (initError) {
    return (
      <div className="h-screen overflow-hidden flex flex-col">
        {windowsStandaloneTitleBar}
        <div className="flex-1 flex flex-col items-center justify-center dark:bg-claude-darkBg bg-claude-bg">
          <div className="flex flex-col items-center space-y-6 max-w-md px-6">
            <div className="w-16 h-16 rounded-full bg-red-500 flex items-center justify-center shadow-lg">
              <ChatBubbleLeftRightIcon className="h-8 w-8 text-white" />
            </div>
            <div className="dark:text-claude-darkText text-claude-text text-xl font-medium text-center">{initError}</div>
            <button
              onClick={() => handleShowSettings()}
              className="px-4 py-2 bg-claude-accent hover:bg-claude-accentHover text-white rounded-lg shadow-md transition-colors text-sm font-medium"
            >
              {i18nService.t('openSettings')}
            </button>
          </div>
          {showSettings && (
            <Settings
              onClose={handleCloseSettings}
              initialTab={settingsOptions.initialTab}
              notice={settingsOptions.notice}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen overflow-hidden flex flex-col dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted">
      {toastMessage && (
        <Toast message={toastMessage} onClose={() => setToastMessage(null)} />
      )}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <Sidebar
          onShowSettings={handleShowSettings}
          activeView={mainView}
          onShowXiaolai={() => { void handleOpenXiaolai(); }}
          onShowSkills={handleShowSkills}
          onShowMcp={handleShowMcp}
          onShowTimeline={handleShowTimeline}
          onShowMatters={handleShowMatters}
          onShowScheduledTasks={handleShowScheduledTasks}
          onShowInternalTasks={handleShowInternalTasks}
          onShowMail={handleShowMail}
          onShowAccounts={handleShowAccounts}
          onShowHelp={handleShowHelp}
          loginUser={loginUser}
          onLogout={handleLogout}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={handleToggleSidebar}
        />
        <div className={`flex-1 min-w-0 py-1.5 pr-1.5 ${isSidebarCollapsed ? 'pl-1.5' : ''}`}>
          <div className="h-full min-h-0 rounded-xl dark:bg-claude-darkBg bg-claude-bg overflow-hidden">
            {/* 语音模式跨视图保持：CoworkView 常驻挂载（切走仅隐藏不卸载）——语音通话
                管线（ASR/录音回调/虚拟形象快捷工具条监听）都挂在该组件上，条件渲染卸载
                会让通话断线且工具条失效。其余视图按需挂载在其上。 */}
            <div className={mainView === 'cowork' ? 'h-full min-h-0' : 'hidden'}>
              <CoworkView
                onRequestAppSettings={handleShowSettings}
                onShowSkills={handleShowSkills}
                isSidebarCollapsed={isSidebarCollapsed}
                chatPrefill={chatPrefill}
                onChatPrefillConsumed={() => setChatPrefill(null)}
              />
            </div>
            {mainView === 'skills' && (
              <SkillsView
                isSidebarCollapsed={isSidebarCollapsed}
              />
            )}
            {mainView === 'mcp' && (
              <McpView
                isSidebarCollapsed={isSidebarCollapsed}
              />
            )}
            {mainView === 'timeline' && (
              <TimelineView
                isSidebarCollapsed={isSidebarCollapsed}
              />
            )}
            {mainView === 'matters' && (
              <MattersView
                isSidebarCollapsed={isSidebarCollapsed}
                onShowMailAt={handleShowMailAt}
              />
            )}
            {mainView === 'scheduledTasks' && (
              <ScheduledTasksView
                isSidebarCollapsed={isSidebarCollapsed}
              />
            )}
            {mainView === 'internalTasks' && (
              <InternalTasksView
                isSidebarCollapsed={isSidebarCollapsed}
              />
            )}
            {mainView === 'mail' && (
              <MailView
                isSidebarCollapsed={isSidebarCollapsed}
                locate={mailLocate}
                onLocated={handleMailLocated}
                onShowAccounts={handleShowAccounts}
              />
            )}
            {mainView === 'accounts' && (
              <AccountsView
                onClose={handleCloseOverlayView}
                onLogout={handleLogout}
                isSidebarCollapsed={isSidebarCollapsed}
              />
            )}
            {mainView === 'help' && (
              <HelpCenterView
                onClose={handleCloseOverlayView}
                isSidebarCollapsed={isSidebarCollapsed}
              />
            )}
            {mainView === 'settings' && (
              <SettingsView
                key={settingsOpenSeq}
                onClose={handleCloseSettings}
                initialTab={settingsOptions.initialTab}
                notice={settingsOptions.notice}
                onChatPrefill={(text) => {
                  handleCloseSettings();
                  switchMainView('cowork');
                  setChatPrefill({ text, seq: Date.now() });
                }}
                onShowHelp={handleShowHelp}
                isSidebarCollapsed={isSidebarCollapsed}
              />
            )}
          </div>
        </div>
      </div>

      {permissionModal}

      {/* 登录门：首次使用确认登录（最高优先级，盖过其他遮罩） */}
      {needLoginGate && (
        <LoginGate
          onAgreed={() => {
            setNeedLoginGate(false);
            // 登录成功后刷新侧边栏展示名与头像
            refreshLoginStatus();
          }}
        />
      )}
      
    </div>
  );
};

export default App; 
