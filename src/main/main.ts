import { app, BrowserWindow, session, nativeTheme, nativeImage, desktopCapturer, shell } from 'electron';

import type { WebContents } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { SqliteStore } from './sqliteStore';
import { getCurrentApiConfig, setStoreGetter } from './libs/claudeSettings';
import { startCoworkOpenAICompatProxy, stopCoworkOpenAICompatProxy, setScheduledTaskDeps } from './libs/coworkOpenAICompatProxy';
import { APP_NAME } from './appConstants';
import { getSkillServiceManager } from './skillServices';
import { createTray, destroyTray, updateTrayMenu } from './trayManager';
import { quickNoteManager } from './quickNoteManager';
import { clipboardHistoryManager } from './clipboardHistoryManager';
import { stickyNoteManager } from './stickyNoteManager';
import { commandPaletteManager } from './commandPaletteManager';
import { featureHubManager } from './featureHubManager';
import {
  getAvatarWindow,
  showAvatar,
  hideAvatar,
  destroyAvatarWindow,
  sendToAvatar,
} from './avatarWindow';
import { destroyAvatarPullout } from './avatarPulloutManager';
import { voiceInputManager } from './voiceInputManager';
import { isAutoLaunched, setAutoLaunchEnabled } from './autoLaunchManager';
import { getScheduledTaskStore, getScheduler, stopScheduler, registerScheduledTaskIpc } from './ipc/scheduledTaskIpc';
import { registerInternalTaskIpc } from './ipc/internalTaskIpc';
import { initTaskRunStore } from './taskRunStore';
import { initClientIdentity, getLoginConsent } from './libs/clientIdentity';
import { initLogger } from './logger';
import { ensurePythonRuntimeReady } from './libs/pythonRuntime';
import {
  applySystemProxyEnv,
  resolveSystemProxyUrl,
  restoreOriginalProxyEnv,
  setSystemProxyEnabled,
} from './libs/systemProxy';
import { initHistoryStore, cleanupHistory } from './historyStore';
import { initMailArchive } from './libs/mailArchive';
import { initReportStore } from './reportStore';
import { sherpaAsrService } from './sherpaAsrService';
import { sherpaTtsService } from './sherpaTtsService';
// ASR/TTS 模型动态注册表（内置 + 用户 userData 目录扫描，watch 热刷新广播）
import { startAsrModelRegistry } from './libs/asrModelService';
import { startPiperVoiceRegistry } from './libs/piperVoiceService';
// 豆包（火山引擎）在线 TTS：主进程 HTTP 合成（渲染层 CORS 不可直连）
import { registerDoubaoTtsIpc } from './libs/doubaoTtsService';
import { initVoiceMcpServer, stopVoiceMcpServer } from './voiceMcpServer';
import { setStore, setMainWindow, setClientIdentity } from './appContext';
import { getCoworkStore, getCoworkRunner, registerCoworkIpc } from './ipc/coworkIpc';
import { startTrajectoryMemoryScheduler } from './libs/coworkTrajectoryMemory';
import { getSkillManager, registerSkillsIpc } from './ipc/skillsIpc';
import { registerMcpIpc } from './ipc/mcpIpc';
// 邮箱域（MailView 数据面：mailService 常驻 mail-bridge 子进程 + mail:* IPC）
import { registerMailIpc } from './ipc/mailIpc';
import { registerImBotIpc, stopImBotGateways } from './ipc/imBotIpc';
import { mailService } from './libs/mailService';
import { getAgentStore, registerAgentIpc } from './ipc/agentIpc';
import { registerAvatarIpc } from './ipc/avatarIpc';
import { registerStageIpc } from './ipc/stageIpc';
import { closeStageWindow } from './stageWindow';
import { registerToolMonitorIpc, startCcMonitor, startCodexMonitor, disposeToolMonitors } from './ipc/toolMonitorIpc';
import { registerCustomVoiceIpc } from './ipc/customVoiceIpc';
import { registerPersonaIpc } from './ipc/personaIpc';
import { registerIntentIpc } from './ipc/intentIpc';
import { registerDialogIpc } from './ipc/dialogIpc';
// 工作区文件浏览域（会话页文件树 + 内建预览器数据面 + tianlai-file:// 协议）
import { registerWorkspaceIpc, registerWorkspaceScheme } from './ipc/workspaceIpc';
import { registerApiIpc } from './ipc/apiIpc';
import { registerSystemIpc } from './ipc/systemIpc';
import { registerIdentityIpc } from './ipc/identityIpc';
import { initAvatarWindow } from './avatarService';
import { ensureSeedPersonas, getActivePersona, applyPersonaSideEffects } from './personaService';
import { resolveThemeFromConfig } from './appConfig';
import { isAllowedExternalUrl } from './libs/externalUrl';

// 设置应用程序名称
app.name = APP_NAME;
app.setName(APP_NAME);

/** 读安装器写入的用户数据目录（HKCU\Software\Tianlai\DataDir，NSIS「用户数据目录」页） */
const readRegistryDataDir = (): string | null => {
  if (process.platform !== 'win32') return null;
  try {
    const { execSync } = require('child_process') as typeof import('child_process');
    const out = execSync('reg query "HKCU\\Software\\Tianlai" /v DataDir', {
      timeout: 5000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const value = out.match(/DataDir\s+REG_SZ\s+(.+)/i)?.[1]?.trim();
    return value && path.isAbsolute(value) ? value : null;
  } catch {
    return null;
  }
};

/** 旧默认目录有数据且目标为空时整树搬迁（安装器 robocopy 失败的兜底；同盘 rename 瞬时，跨盘复制+删除） */
const migrateLegacyUserData = (fromDir: string, toDir: string): boolean => {
  try {
    if (!fs.existsSync(fromDir)) return false;
    const entries = fs.readdirSync(fromDir);
    if (entries.length === 0) return false;
    fs.mkdirSync(toDir, { recursive: true });
    // 目标已有内容时不覆盖（可能安装器已迁移一半或用户自行放过文件），保留现状
    if (fs.readdirSync(toDir).filter((name) => !name.startsWith('.tianlai-setup-probe')).length > 0) {
      return false;
    }
    for (const name of entries) {
      const src = path.join(fromDir, name);
      const dst = path.join(toDir, name);
      try {
        fs.renameSync(src, dst);
      } catch {
        fs.cpSync(src, dst, { recursive: true });
        fs.rmSync(src, { recursive: true, force: true });
      }
    }
    try { fs.rmdirSync(fromDir); } catch { /* 目录被占用/非空则保留 */ }
    console.log(`[Main] userData migrated: ${fromDir} -> ${toDir} (${entries.length} item(s))`);
    return true;
  } catch (error) {
    console.warn('[Main] userData migration failed:', error);
    return false;
  }
};

const configureUserDataPath = (): void => {
  const appDataPath = app.getPath('appData');
  const defaultUserDataPath = path.join(appDataPath, APP_NAME);
  let preferredUserDataPath = defaultUserDataPath;

  // 安装器选择的自定义数据目录优先；旧默认目录有数据且目标为空时先整体迁移
  const customDataDir = readRegistryDataDir();
  if (customDataDir && path.resolve(customDataDir) !== path.resolve(defaultUserDataPath)) {
    const resolved = path.resolve(customDataDir);
    migrateLegacyUserData(defaultUserDataPath, resolved);
    preferredUserDataPath = resolved;
  }

  const currentUserDataPath = app.getPath('userData');
  if (currentUserDataPath !== preferredUserDataPath) {
    app.setPath('userData', preferredUserDataPath);
    console.log(`[Main] userData path updated: ${currentUserDataPath} -> ${preferredUserDataPath}`);
  }
};

configureUserDataPath();
initLogger();

// Windows in this app load local UI only. Block page-initiated top-level navigation
// and deny popups unless a window explicitly handles safe external links below.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});

const isDev = process.env.NODE_ENV === 'development';
const isLinux = process.platform === 'linux';
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const DEV_SERVER_URL = process.env.ELECTRON_START_URL || 'http://localhost:5175';
const enableVerboseLogging =
  process.env.ELECTRON_ENABLE_LOGGING === '1' ||
  process.env.ELECTRON_ENABLE_LOGGING === 'true';
const disableGpu =
  process.env.LOBSTERAI_DISABLE_GPU === '1' ||
  process.env.LOBSTERAI_DISABLE_GPU === 'true' ||
  process.env.ELECTRON_DISABLE_GPU === '1' ||
  process.env.ELECTRON_DISABLE_GPU === 'true';
const reloadOnChildProcessGone =
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === '1' ||
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === 'true';
const TITLEBAR_HEIGHT = 48;
const TITLEBAR_COLORS = {
  dark: { color: '#0F1117', symbolColor: '#E4E5E9' },
  // Align light title bar with app light surface-muted tone to reduce visual contrast.
  light: { color: '#F3F4F6', symbolColor: '#1A1D23' },
} as const;

// 自包含内联脚本页面（nodeIntegration + contextIsolation:false + vite 多页原样分发的
// raw html，无外部脚本）：打包版 CSP 的 script-src 无 'unsafe-inline'，注入会整页
// 拦死其唯一逻辑。CSP 注入处按文件名豁免这些页面。新增此类页面须同步登记。
const INLINE_SCRIPT_PAGES = [
  'avatarPullout.html',
  'clipboardHistory.html',
  'commandPalette.html',
  'featureHub.html',
  'quickNote.html',
  'stickyNote.html',
  'voiceInputOverlay.html',
] as const;



// 配置应用
if (isLinux) {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-dev-shm-usage');
}
if (disableGpu) {
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  // 禁用硬件加速
  app.disableHardwareAcceleration();
}
if (enableVerboseLogging) {
  app.commandLine.appendSwitch('enable-logging');
  app.commandLine.appendSwitch('v', '1');
}

// tianlai-file:// 协议特权注册（内建 HTML 预览用，必须在 app ready 前调用）
registerWorkspaceScheme();

// 配置网络服务
app.on('ready', () => {
  // 配置网络服务重启策略
  app.configureHostResolver({
    enableBuiltInResolver: true,
    secureDnsMode: 'off'
  });
});

// 添加错误处理
app.on('render-process-gone', (_event, webContents, details) => {
  console.error('Render process gone:', details);
  const shouldReload =
    details.reason === 'crashed' ||
    details.reason === 'killed' ||
    details.reason === 'oom' ||
    details.reason === 'launch-failed' ||
    details.reason === 'integrity-failure';
  if (shouldReload) {
    scheduleReload(`render-process-gone (${details.reason})`, webContents);
  }
});

app.on('child-process-gone', (_event, details) => {
  console.error('Child process gone:', details);
  if (reloadOnChildProcessGone && (details.type === 'GPU' || details.type === 'Utility')) {
    scheduleReload(`child-process-gone (${details.type}/${details.reason})`);
  }
});

// 处理未捕获的异常
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
});

process.on('unhandledRejection', (error) => {
  console.error('Unhandled Rejection:', error);
});

process.on('exit', (code) => {
  console.log(`[Main] Process exiting with code: ${code}`);
});

let store: SqliteStore | null = null;
let storeInitPromise: Promise<SqliteStore> | null = null;

const initStore = async (): Promise<SqliteStore> => {
  if (!storeInitPromise) {
    if (!app.isReady()) {
      throw new Error('Store accessed before app is ready.');
    }
    storeInitPromise = Promise.race([
      SqliteStore.create(app.getPath('userData')),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Store initialization timed out after 15s')), 15_000)
      ),
    ]);
  }
  return storeInitPromise;
};

const getStore = (): SqliteStore => {
  if (!store) {
    throw new Error('Store not initialized. Call initStore() first.');
  }
  return store;
};

// 获取正确的预加载脚本路径
const PRELOAD_PATH = app.isPackaged 
  ? path.join(__dirname, 'preload.js')
  : path.join(__dirname, '../dist-electron/preload.js');

// 获取应用图标路径（Windows 使用 .ico，其他平台使用 .png）
const getAppIconPath = (): string | undefined => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return undefined;
  const basePath = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(__dirname, '..', 'resources', 'tray');
  return process.platform === 'win32'
    ? path.join(basePath, 'tray-icon.ico')
    : path.join(basePath, 'tray-icon.png');
};

// 保存对主窗口的引用
let mainWindow: BrowserWindow | null = null;

let isQuitting = false;

let lastReloadAt = 0;
const MIN_RELOAD_INTERVAL_MS = 5000;
type AppConfigSettings = {
  theme?: string;
  language?: string;
  useSystemProxy?: boolean;
};

const getUseSystemProxyFromConfig = (config?: { useSystemProxy?: boolean }): boolean => {
  return config?.useSystemProxy === true;
};

const getInitialTheme = (): 'light' | 'dark' => {
  const config = getStore().get<AppConfigSettings>('app_config');
  return resolveThemeFromConfig(config);
};

const getTitleBarOverlayOptions = () => {
  const config = getStore().get<AppConfigSettings>('app_config');
  const theme = resolveThemeFromConfig(config);
  return {
    color: TITLEBAR_COLORS[theme].color,
    symbolColor: TITLEBAR_COLORS[theme].symbolColor,
    height: TITLEBAR_HEIGHT,
  };
};

const updateTitleBarOverlay = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isMac && !isWindows) {
    mainWindow.setTitleBarOverlay(getTitleBarOverlayOptions());
  }
  // Also update the window background color to match the theme
  const config = getStore().get<AppConfigSettings>('app_config');
  const theme = resolveThemeFromConfig(config);
  mainWindow.setBackgroundColor(theme === 'dark' ? '#0F1117' : '#F8F9FB');
};

/** 广播生效主题到全部窗口：手写小窗与 avatar 窗/召回拉手监听 app:theme（配置变更或 system 模式下 OS 明暗切换时实时换肤） */
const broadcastThemeToAllWindows = () => {
  const theme = resolveThemeFromConfig(getStore().get<AppConfigSettings>('app_config'));
  BrowserWindow.getAllWindows().forEach((win) => {
    if (!win.isDestroyed()) win.webContents.send('app:theme', theme);
  });
};

const applyProxyPreference = async (useSystemProxy: boolean): Promise<void> => {
  try {
    await session.defaultSession.setProxy({ mode: useSystemProxy ? 'system' : 'direct' });
  } catch (error) {
    console.error('[Main] Failed to apply session proxy mode:', error);
  }

  setSystemProxyEnabled(useSystemProxy);

  if (!useSystemProxy) {
    restoreOriginalProxyEnv();
    console.log('[Main] System proxy disabled (direct mode).');
    return;
  }

  const proxyUrl = await resolveSystemProxyUrl('https://openrouter.ai');
  applySystemProxyEnv(proxyUrl);

  if (proxyUrl) {
    console.log('[Main] System proxy enabled for process env:', proxyUrl);
  } else {
    console.warn('[Main] System proxy mode enabled, but no proxy endpoint was resolved (DIRECT).');
  }
};


const emitWindowState = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('window:state-changed', {
    isMaximized: mainWindow.isMaximized(),
    isFullscreen: mainWindow.isFullScreen(),
    isFocused: mainWindow.isFocused(),
  });
};

const scheduleReload = (reason: string, webContents?: WebContents) => {
  const target = webContents ?? mainWindow?.webContents;
  if (!target || target.isDestroyed()) {
    return;
  }
  const now = Date.now();
  if (now - lastReloadAt < MIN_RELOAD_INTERVAL_MS) {
    console.warn(`Skipping reload (${reason}); last reload was ${now - lastReloadAt}ms ago.`);
    return;
  }
  lastReloadAt = now;
  console.warn(`Reloading window due to ${reason}`);
  target.reloadIgnoringCache();
};


// 确保应用程序只有一个实例
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    console.log('[Main] second-instance event', { commandLine, workingDirectory });
    // 如果尝试启动第二个实例，则聚焦到主窗口
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      if (!mainWindow.isFocused()) mainWindow.focus();
    }
  });

  // IPC 处理程序（系统域：store/log/autolaunch/window/appinfo/permissions/api-config/devtools）
  registerSystemIpc();

  registerAvatarIpc();

  // 全屏舞台（虚拟主持人）域：开/关/背景配置 + 就绪握手 + 桌宠藏/恢复编排
  registerStageIpc();

  // ASR 模型动态注册表（内置 + userData/asr 用户目录）：列表 IPC + watch 热刷新 + 选中自愈
  startAsrModelRegistry();
  // Piper 离线音色动态注册表（内置 + userData/tts 用户目录）：列表 IPC + watch 热刷新 + 选中自愈
  startPiperVoiceRegistry();
  // 豆包在线 TTS 合成 IPC（凭据读 app_config.voice.doubao）
  registerDoubaoTtsIpc();

  // 多工具外部监控域（Claude Code hooks + Codex 会话文件监听）
  registerToolMonitorIpc();

  registerSkillsIpc();

  registerMcpIpc();

  // 邮箱域（MailView 三栏客户端数据面）
  registerMailIpc();

  registerCoworkIpc();

  // IM 机器人域（五十九轮找回恢复：8 平台网关配置/启停/连通性；注册尾自动重连启用中平台）
  registerImBotIpc();

  // 轨迹记忆定时批量提取调度器（60s tick，到点跨会话聚合提炼偏好记忆）
  startTrajectoryMemoryScheduler({ getCoworkStore, getAgentStore });

  // 定时任务域（任务 CRUD + 调度器懒单例）
  registerScheduledTaskIpc();

  // 内部任务中心（统一 task_runs 聚合/明细/会话反查）
  registerInternalTaskIpc();

  // 自定义音色管理域
  registerCustomVoiceIpc();

  // 意图管理域
  registerIntentIpc();

  registerAgentIpc();

  registerDialogIpc();

  // 工作区文件浏览域（文件树目录/文本/二进制读取 + tianlai-file:// 协议 handler）
  registerWorkspaceIpc();

  // 身份/登录门域
  registerIdentityIpc();

  registerApiIpc();

  // 角色域（VRM 模型 + 音色 + Chat 提示词三合一，镜像写入既有全局配置位）
  registerPersonaIpc();

  // 设置 Content Security Policy
  const setContentSecurityPolicy = () => {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      // 自包含内联脚本页面（nodeIntegration + vite 多页原样分发的 raw html）：
      // 内联脚本是页面唯一逻辑，注入无 'unsafe-inline' 的 script-src 会整页拦死
      // （打包版拉手点击无反应/文案停留「虚拟形象」即此因，dev 因 CSP 含
      // 'unsafe-inline' 不复现）。按文件名豁免，主应用页面 CSP 收紧不受影响。
      // loadFile 带 search（拉手页 ?lang=&theme=&label=）时 URL 挂 query，先剥再比对
      const urlNoQuery = details.url.split('?')[0];
      const exemptPage = urlNoQuery.startsWith('file:')
        && INLINE_SCRIPT_PAGES.some((page) => urlNoQuery.endsWith('/' + page));
      if (exemptPage) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }
      // tianlai-file://（工作区内建 HTML 预览）：iframe sandbox 已隔离，注入 CSP 反而会
      // 误伤页面自身的脚本/相对资源（opaque origin 下 'self' 匹配不到任何来源）
      if (details.url.startsWith('tianlai-file:')) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }
      const devPort = process.env.ELECTRON_START_URL?.match(/:(\d+)/)?.[1] || '5175';
      const cspDirectives = [
        "default-src 'self'",
        isDev 
          ? `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: http://localhost:${devPort} ws://localhost:${devPort}` 
          : "script-src 'self' 'wasm-unsafe-eval' blob:",
        "style-src 'self' 'unsafe-inline'",
        // blob: 供 three-vrm VRMMetaLoaderPlugin 加载模型内嵌缩略图（meta.thumbnail）
        "img-src 'self' data: blob: https: http:",
        // 允许连接到所有域名，不做限制
        "connect-src * blob: data:",
        "font-src 'self' data:",
        "media-src 'self' blob: data:",
        "worker-src 'self' blob:",
        // tianlai-file: 供会话页内建 HTML 预览 iframe（协议本身有围栏+MIME 白名单）
        "frame-src 'self' tianlai-file:"
      ];

      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': cspDirectives.join('; ')
        }
      });
    });
  };

  // 创建主窗口
  const createWindow = () => {
    // 如果窗口已经存在，就不再创建新窗口
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      if (!mainWindow.isFocused()) mainWindow.focus();
      return;
    }

    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      title: APP_NAME,
      icon: getAppIconPath(),
      ...(isMac
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 12, y: 20 },
          }
        : isWindows
          ? {
              frame: false,
              titleBarStyle: 'hidden' as const,
            }
          : {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: getTitleBarOverlayOptions(),
          }),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        preload: PRELOAD_PATH,
        backgroundThrottling: false,
        devTools: true,
        spellcheck: false,
        enableWebSQL: false,
        // 语音助手需免手势发声（定时任务播报/全局快捷键意图回复在 avatar 关闭时
        // 走本窗口 Piper 播放），与 avatar 窗口一致取宽松策略；初始模板的严格策略
        // 会导致启动后首次播报被 AudioContext 挂起静音
        autoplayPolicy: 'no-user-gesture-required',
        disableDialogs: true,
        navigateOnDragDrop: false
      },
      backgroundColor: getInitialTheme() === 'dark' ? '#0F1117' : '#F8F9FB',
      show: false,
      autoHideMenuBar: true,
      enableLargerThanScreen: false
    });
    setMainWindow(mainWindow);

    // 设置 macOS Dock 图标（开发模式下 Electron 默认图标不是应用 Logo）
    if (isMac && isDev) {
      const iconPath = path.join(__dirname, '../build/icons/png/512x512.png');
      if (fs.existsSync(iconPath)) {
        app.dock.setIcon(nativeImage.createFromPath(iconPath));
      }
    }

    // target=_blank 统一兜底（markdown 兜底链接/未来漏拦处）：不开新 Electron 窗口
    // ——默认行为是另开无 preload 的应用副本窗口（白屏）；http(s)/mailto 转系统默认程序
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    // 禁用窗口菜单
    mainWindow.setMenu(null);

    // 设置窗口的最小尺寸
    mainWindow.setMinimumSize(800, 600);

    // 设置窗口加载超时（dev 下 vite 首次构建可超过 30s，放宽避免误判重载）
    const loadTimeout = setTimeout(() => {
      if (mainWindow && mainWindow.webContents.isLoadingMainFrame()) {
        console.log('Window load timed out, attempting to reload...');
        scheduleReload('load-timeout');
      }
    }, isDev ? 120000 : 30000);

    // 清除超时
    mainWindow.webContents.once('did-finish-load', () => {
      clearTimeout(loadTimeout);
    });
    mainWindow.webContents.on('did-finish-load', () => {
      emitWindowState();
    });

    // 处理窗口关闭
    mainWindow.on('close', (e) => {
      // In development, close should actually quit so `npm run electron:dev`
      // restarts from a clean process. In production we keep tray behavior.
      if (mainWindow && !isQuitting) {
        e.preventDefault();
        mainWindow.hide();
      }
    });

    // 处理渲染进程崩溃或退出
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      console.error('Window render process gone:', details);
      scheduleReload('webContents-crashed');
    });

    // 渲染进程 console 报错/警告转投主进程日志：渲染层 JS 异常（如 React 炸树白屏）
    // 主进程此前毫无感知、main.log 无记录（白屏排查盲区），转发后不开 DevTools 也能事后还原
    mainWindow.webContents.on('console-message', (event) => {
      const level = String(event.level);
      if (level !== 'error' && level !== 'warning') return;
      const location = event.sourceId ? ` (${event.sourceId}:${event.lineNumber})` : '';
      const line = `[Renderer]${location} ${event.message}`;
      if (level === 'error') console.error(line);
      else console.warn(line);
    });

    if (isDev) {
      // 开发环境
      const maxRetries = 3;
      let retryCount = 0;

      const tryLoadURL = () => {
        mainWindow?.loadURL(DEV_SERVER_URL).catch((err) => {
          console.error('Failed to load URL:', err);
          retryCount++;
          
          if (retryCount < maxRetries) {
            console.log(`Retrying to load URL (${retryCount}/${maxRetries})...`);
            setTimeout(tryLoadURL, 3000);
          } else {
            console.error('Failed to load URL after maximum retries');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.loadFile(path.join(__dirname, '../resources/error.html'));
            }
          }
        });
      };

      tryLoadURL();

      // 打开开发者工具
      mainWindow.webContents.openDevTools();
    } else {
      // 生产环境
      mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
      // 测试包调试：TIANLAI_DEVTOOLS=1 时打包版也打开 DevTools（Network 面板看接口调用）
      if (process.env.TIANLAI_DEVTOOLS === '1') {
        mainWindow.webContents.once('did-finish-load', () => {
          mainWindow.webContents.openDevTools({ mode: 'detach' });
        });
      }
      // Ctrl+Shift+I / F12 切换 DevTools（打包版默认不注册，统一注册）
      mainWindow.webContents.on('before-input-event', (_e, input) => {
        if (input.type === 'keyDown' && (
          (input.control && input.shift && input.key.toLowerCase() === 'i')
          || input.key === 'F12'
        )) {
          mainWindow.webContents.toggleDevTools();
          _e.preventDefault();
        }
      });
    }

    // 添加错误处理
    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
      console.error('Page failed to load:', errorCode, errorDescription);
      // 如果加载失败，尝试重新加载
      if (isDev) {
        setTimeout(() => {
          scheduleReload('did-fail-load');
        }, 3000);
      }
    });

    // 当窗口关闭时，清除引用
    mainWindow.on('closed', () => {
      mainWindow = null;
      setMainWindow(null);
    });

    const forwardWindowState = () => emitWindowState();
    mainWindow.on('maximize', forwardWindowState);
    mainWindow.on('unmaximize', forwardWindowState);
    mainWindow.on('enter-full-screen', forwardWindowState);
    mainWindow.on('leave-full-screen', forwardWindowState);
    mainWindow.on('focus', forwardWindowState);
    mainWindow.on('blur', forwardWindowState);

    // 等待内容加载完成后再显示窗口
    mainWindow.once('ready-to-show', () => {
      emitWindowState();
      // 开机自启时不显示窗口，仅显示托盘图标
      if (!isAutoLaunched()) {
        mainWindow?.show();
      }
      // 窗口就绪后创建系统托盘
      createTray(() => mainWindow, getStore(), {
        onShow: () => {
          const avatarConfig = getStore().get<any>('avatar_config') || {};
          avatarConfig.enabled = true;
          getStore().set('avatar_config', avatarConfig);
          if (!getAvatarWindow()) {
            initAvatarWindow();

          }
          showAvatar();
          sendToAvatar('avatar:show');
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('avatar:visibilityChanged', { visible: true });
          }
        },
        onHide: () => {
          const avatarConfig = getStore().get<any>('avatar_config') || {};
          avatarConfig.enabled = false;
          getStore().set('avatar_config', avatarConfig);
          hideAvatar();
          sendToAvatar('avatar:hide');
          // 托盘隐藏 = 功能整体关闭：拉手一并销毁
          destroyAvatarPullout();
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('avatar:visibilityChanged', { visible: false });
          }
        },
      }, createWindow);

      // Initialize avatar window if enabled（延迟 5s：three.js/VRM 错峰加载，避免与主窗口启动抢内存）
      setTimeout(() => initAvatarWindow(), 5_000);

      // Start local Claude Code hook monitor (reconciles hooks per switch state)
      startCcMonitor();
      // Start Codex session file watcher (no-op when the codex switch is off)
      startCodexMonitor();
      voiceInputManager.init(getStore, mainWindow);
      // 文本便签（Win+Alt+B 快记小窗）：主窗口就绪后再 init（语音填充需转发主窗口）
      quickNoteManager.init(getStore, () => mainWindow);
      // 剪贴板历史（Win+Alt+V 面板）：1s 轮询采集 + sqlite 沉淀去重
      clipboardHistoryManager.init(getStore, () => mainWindow);
      // 桌面置顶便签：启动全量恢复（便签小窗「钉到桌面」/功能列表入口）
      stickyNoteManager.init(getStore);
      // 全局搜索/命令面板（Win+Alt+P）：六类数据统一检索 + 命令聚合
      commandPaletteManager.init(getStore, () => mainWindow);
      // 功能列表 Hub（Win+Alt+H）：聚合全部功能入口 + 各小窗右键菜单（最后 init，依赖上面各 manager）
      featureHubManager.init(getStore, () => mainWindow);
      // 本地 sherpa ASR：已配置本地模型时启动即预热
      sherpaAsrService.init(getStore);
      // 本地 sherpa TTS（Piper 离线合成）：注册 IPC，模型由渲染层按需预热
      sherpaTtsService.init();

      // 定时任务调度器：随启动运行（到点执行定时任务，事件推送到各窗口）
      getScheduler().start();

    });
  };

  let isCleanupFinished = false;
  let isCleanupInProgress = false;

  const runAppCleanup = async (): Promise<void> => {
    console.log('[Main] App is quitting, starting cleanup...');
    destroyTray();
    // 全屏舞台先关（closed 兜底会走桌宠恢复，但退出流程里 avatar 随即销毁，无害）
    closeStageWindow();
    destroyAvatarWindow();
    destroyAvatarPullout();
    // 停止 TTS worker（终止可能仍在进行的合成）
    sherpaTtsService.dispose();
    // Stop CC monitor & Codex session file watcher（reconcile off + 停监听 + 停 webhook server）
    disposeToolMonitors();
    // 杀掉 mail-bridge 子进程并落盘邮件缓存
    mailService.stop();
    voiceInputManager.destroy();
    quickNoteManager.destroy();
    clipboardHistoryManager.destroy();
    stickyNoteManager.destroy();
    commandPaletteManager.destroy();
    featureHubManager.destroy();
    stopVoiceMcpServer();
    // IM 机器人：断开启用中的平台网关（不阻塞关机）
    stopImBotGateways();
    if (store) {
      getSkillManager().stopWatching();

      // Stop Cowork sessions without blocking shutdown.
      console.log('[Main] Stopping cowork sessions...');
      getCoworkRunner().stopAllSessions();
    }

    await stopCoworkOpenAICompatProxy().catch((error) => {
      console.error('Failed to stop OpenAI compatibility proxy:', error);
    });

    // Stop skill services.
    const skillServices = getSkillServiceManager();
    await skillServices.stopAll();

    // Stop the scheduler
    stopScheduler();
  };

  app.on('before-quit', (e) => {
    if (isCleanupFinished) return;

    e.preventDefault();
    if (isCleanupInProgress) {
      return;
    }

    isCleanupInProgress = true;
    isQuitting = true;

    void runAppCleanup()
      .catch((error) => {
        console.error('[Main] Cleanup error:', error);
      })
      .finally(() => {
        isCleanupFinished = true;
        isCleanupInProgress = false;
        app.exit(0);
      });
  });

  const handleTerminationSignal = (signal: NodeJS.Signals) => {
    if (isCleanupFinished || isCleanupInProgress) {
      return;
    }
    console.log(`[Main] Received ${signal}, running cleanup before exit...`);
    isCleanupInProgress = true;
    isQuitting = true;
    void runAppCleanup()
      .catch((error) => {
        console.error(`[Main] Cleanup error during ${signal}:`, error);
      })
      .finally(() => {
        isCleanupFinished = true;
        isCleanupInProgress = false;
        app.exit(0);
      });
  };

  process.once('SIGINT', () => handleTerminationSignal('SIGINT'));
  process.once('SIGTERM', () => handleTerminationSignal('SIGTERM'));

  // 初始化应用
  const initApp = async () => {
    console.log('[Main] initApp: waiting for app.whenReady()');
    await app.whenReady();
    console.log('[Main] initApp: app is ready');

    // Note: Calendar permission is checked on-demand when calendar operations are requested
    // We don't trigger permission dialogs at startup to avoid annoying users

    // Ensure default working directory exists
    const defaultProjectDir = path.join(os.homedir(), 'lobsterai', 'project');
    if (!fs.existsSync(defaultProjectDir)) {
      fs.mkdirSync(defaultProjectDir, { recursive: true });
      console.log('Created default project directory:', defaultProjectDir);
    }
    console.log('[Main] initApp: default project dir ensured');

    console.log('[Main] initApp: starting initStore()');
    store = await initStore();
    setStore(store);
    console.log('[Main] initApp: store initialized');

    // 语音时间线/事项：建表 + 启动清理过期录音（30 天保留）
    initHistoryStore(store);
    cleanupHistory();
    // 邮件×事项归档：mail_messages 表（与事项同库，二期三源之一）
    initMailArchive(store);
    // 内部任务中心统一执行记录（task_runs 表；scheduled_task_runs 存量启动迁移）
    initTaskRunStore(store);
    // IDLE 新邮件监听：已配置即布防（关注目录常驻推送；运行中才配置的走 getState 补布防）
    mailService.maybeStartIdleWatch();
    // 周报历史存档：weekly_reports 表 + report:* IPC
    initReportStore(store);
    // 本地语音 MCP 服务：语音历史只读暴露给本机 AI 工具（默认关闭，设置中开启）
    initVoiceMcpServer(store);

    // 客户端身份（同步生成身份 <50ms，不阻塞窗口创建）
    try {
      const clientIdentity = initClientIdentity(store);
      setClientIdentity(clientIdentity);
      if (!getLoginConsent(store)) {
        console.info('[Main] No valid login consent — login gate will be shown');
      }
    } catch (identityError) {
      console.error('[Main] initApp: client identity init failed:', identityError);
    }

    // Defensive recovery: app may be force-closed during execution and leave
    // stale running flags in DB. Normalize them on startup.
    const resetCount = getCoworkStore().resetRunningSessions();
    console.log('[Main] initApp: resetRunningSessions done, count:', resetCount);
    if (resetCount > 0) {
      console.log(`[Main] Reset ${resetCount} stuck cowork session(s) from running -> idle`);
    }
    // Inject store getter into claudeSettings
    setStoreGetter(() => store);
    console.log('[Main] initApp: setStoreGetter done');

    // 确保存在默认 Agent（全新安装时创建，幂等）
    try {
      const apiConfig = getCurrentApiConfig();
      const coworkConfig = getCoworkStore().getConfig();
      getAgentStore().ensureDefaultAgent({
        apiKey: apiConfig?.apiKey || '',
        baseURL: apiConfig?.baseURL || '',
        model: apiConfig?.model || '',
        apiType: apiConfig?.apiType,
        systemPrompt: coworkConfig?.systemPrompt || '',
      });
      console.log('[Main] initApp: default agent ensured');
    } catch (error) {
      console.error('[Main] initApp: ensure default agent failed:', error);
    }

    // 角色三合一种子：内置 小赖（active，吸收现存全局配置）；幂等，不阻断启动
    try {
      ensureSeedPersonas();
      // 启动即应用 active persona 的镜像副作用（avatar_config 三件套 + 音色）。
      // 此前只在编辑/切换角色时应用——全新安装种子写入后镜像位为空，虚拟人窗口
      // 读 avatar_config.rendererId 归一为 'vrm'，默认翟小美宠物形象不生效；
      // 每次启动跑一遍还兼作自愈（镜像漂移/pet 失效回退），幂等无副作用
      const activePersona = getActivePersona();
      if (activePersona) applyPersonaSideEffects(activePersona);
      console.log('[Main] initApp: seed personas ensured');
    } catch (error) {
      console.error('[Main] initApp: ensure seed personas failed:', error);
    }
    const manager = getSkillManager();
    console.log('[Main] initApp: getSkillManager done');

    // Non-critical: sync bundled skills to user data.
    // Wrapped in try-catch so a failure here does not block window creation.
    try {
      manager.syncBundledSkillsToUserData();
      console.log('[Main] initApp: syncBundledSkillsToUserData done');
    } catch (error) {
      console.error('[Main] initApp: syncBundledSkillsToUserData failed:', error);
    }

    try {
      const runtimeResult = await ensurePythonRuntimeReady();
      if (!runtimeResult.success) {
        console.error('[Main] initApp: ensurePythonRuntimeReady failed:', runtimeResult.error);
      } else {
        console.log('[Main] initApp: ensurePythonRuntimeReady done');
      }
    } catch (error) {
      console.error('[Main] initApp: ensurePythonRuntimeReady threw:', error);
    }

    try {
      manager.startWatching();
      console.log('[Main] initApp: startWatching done');
    } catch (error) {
      console.error('[Main] initApp: startWatching failed:', error);
    }

    // Start skill services (non-critical)
    try {
      const skillServices = getSkillServiceManager();
      console.log('[Main] initApp: getSkillServiceManager done');
      await skillServices.startAll();
      console.log('[Main] initApp: skill services started');
    } catch (error) {
      console.error('[Main] initApp: skill services failed:', error);
    }

    const appConfig = getStore().get<AppConfigSettings>('app_config');
    await applyProxyPreference(getUseSystemProxyFromConfig(appConfig));

    await startCoworkOpenAICompatProxy().catch((error) => {
      console.error('Failed to start OpenAI compatibility proxy:', error);
    });

    // Inject scheduled task dependencies into the proxy server
    setScheduledTaskDeps({ getScheduledTaskStore, getScheduler });

    // 设置安全策略
    setContentSecurityPolicy();

    // 会议模式：拦截渲染进程 getDisplayMedia 请求，静默授权"第一块屏幕"（视频轨随后立即停用），
    // 音频在 Windows 上走系统 loopback（WASAPI）拿到扬声器输出混音
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      if (!request.audioRequested) { callback({}); return; }
      desktopCapturer.getSources({ types: ['screen'] }).then((sources) => {
        const opts: Electron.Streams = {
          video: sources[0],
          ...(process.platform === 'win32' ? { audio: 'loopback' as const } : {}),
        };
        callback(opts);
      }).catch(() => callback({}));
    });

    // 创建窗口
    console.log('[Main] initApp: creating window');
    createWindow();
    console.log('[Main] initApp: window created');

    // 后台预探测 claude/codex CLI 路径（填充 30min 缓存），避免模型选择器
    // 首次拉取时阻塞等待 spawnSync。fire-and-forget，不阻塞 UI 渲染。
    import('./libs/runtime/cliPath').then(({ getCliStatus }) => getCliStatus()).catch(() => {});

    // 预热 cowork 环境探测缓存（Windows 注册表 PATH、git-bash 解析、node shim）。
    // 这些探测若由首条会话消息触发，会在主线程同步执行（实测首条消息冻结 11-14s）；
    // 启动 2s 后预热把成本挪到用户尚未交互的空闲窗口期，首条消息时缓存全命中。
    // 与上方 cliPath 预热错峰执行。fire-and-forget，失败不影响任何流程。
    setTimeout(() => {
      import('./libs/coworkUtil')
        .then(({ getEnhancedEnv }) => getEnhancedEnv('local'))
        .catch((error) => {
          console.warn('[Main] Failed to warm up cowork env probes:', error);
        });
    }, 2_000);

    // 首次启动时默认开启开机自启动（先写标记再设置，避免崩溃后重复设置）
    if (!getStore().get('auto_launch_initialized')) {
      getStore().set('auto_launch_initialized', true);
      getStore().set('auto_launch_enabled', true);
      setAutoLaunchEnabled(true);
    }

    let lastLanguage = getStore().get<AppConfigSettings>('app_config')?.language;
    let lastUseSystemProxy = getUseSystemProxyFromConfig(getStore().get<AppConfigSettings>('app_config'));
    getStore().onDidChange<AppConfigSettings>('app_config', (newConfig, oldConfig) => {
      updateTitleBarOverlay();
      broadcastThemeToAllWindows();
      // 仅在语言变更时刷新托盘菜单文本
      const currentLanguage = newConfig?.language;
      if (currentLanguage !== lastLanguage) {
        lastLanguage = currentLanguage;
        updateTrayMenu(() => mainWindow, getStore(), {
          onShow: () => {
            const avatarConfig = getStore().get<any>('avatar_config') || {};
            avatarConfig.enabled = true;
            getStore().set('avatar_config', avatarConfig);
            if (!getAvatarWindow()) {
              initAvatarWindow();
            }
            showAvatar();
            sendToAvatar('avatar:show');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('avatar:visibilityChanged', { visible: true });
            }
          },
          onHide: () => {
            const avatarConfig = getStore().get<any>('avatar_config') || {};
            avatarConfig.enabled = false;
            getStore().set('avatar_config', avatarConfig);
            hideAvatar();
            sendToAvatar('avatar:hide');
            // 托盘隐藏 = 功能整体关闭：拉手一并销毁
            destroyAvatarPullout();
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('avatar:visibilityChanged', { visible: false });
            }
          },
        }, createWindow);
      }

      const previousUseSystemProxy = oldConfig
        ? getUseSystemProxyFromConfig(oldConfig)
        : lastUseSystemProxy;
      const currentUseSystemProxy = getUseSystemProxyFromConfig(newConfig);
      if (currentUseSystemProxy !== previousUseSystemProxy) {
        void applyProxyPreference(currentUseSystemProxy);
      }
      lastUseSystemProxy = currentUseSystemProxy;
    });

    // system 主题模式下 OS 明暗切换不触发 app_config 变更，单独监听并广播（小窗实时换肤）
    nativeTheme.on('updated', () => {
      broadcastThemeToAllWindows();
    });

    // 在 macOS 上，当点击 dock 图标时显示已有窗口或重新创建
    app.on('activate', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (!mainWindow.isVisible()) mainWindow.show();
        if (!mainWindow.isFocused()) mainWindow.focus();
        return;
      }
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  };

  // 启动应用
  initApp().catch(console.error);

  // 当所有窗口关闭时退出应用
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
} 
