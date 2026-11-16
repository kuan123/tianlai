// IM 机器人域（五十九轮整体找回恢复）：8 平台网关（钉钉/飞书/QQ/Telegram/Discord/
// 云信NIM/小蜜蜂/企微）配置、启停、连通性诊断与状态查询。域代码在 src/main/im/
//（2026-08-27 d100fb7 裁撤，本次自该提交前形态原样恢复，仅 http.ts 的 node-fetch
// 兜底改为原生 fetch）。通道用 imBot: 前缀——im: 前缀与 preload 的 im 命名空间已被
// 四十五轮「IM 消息同步域」占用（那是拉取归档，不是机器人）。
import { BrowserWindow, ipcMain } from 'electron';
import { IMGatewayManager, type IMGatewayConfig, type IMPlatform } from '../im';
import { getStore } from '../appContext';
import { resolveDirectSmallModelConfig } from '../libs/claudeSettings';
import { getCoworkRunner, getCoworkStore } from './coworkIpc';
import { getSkillManager } from './skillsIpc';

let imGatewayManager: IMGatewayManager | null = null;

export const getIMGatewayManager = (): IMGatewayManager => {
  if (!imGatewayManager) {
    const sqliteStore = getStore();

    // Cowork 依赖：IM 来信走 cowork 会话处理（coworkHandler 恒优先，纯聊仅兜底）
    imGatewayManager = new IMGatewayManager(
      sqliteStore.getDatabase(),
      sqliteStore.getSaveFunction(),
      {
        coworkRunner: getCoworkRunner(),
        coworkStore: getCoworkStore(),
      }
    );

    // LLM 配置：老实现读 app_config 首个 enabled provider；现统一走
    // resolveDirectSmallModelConfig（优先小模型直连，返回 {model, baseURL, apiKey,
    // apiFormat}，映射到老 LLMConfig 的 baseUrl/provider 字段名）
    imGatewayManager.initialize({
      getLLMConfig: async () => {
        const config = resolveDirectSmallModelConfig();
        if (!config) return null;
        return {
          apiKey: config.apiKey,
          baseUrl: config.baseURL,
          model: config.model,
          provider: config.apiFormat,
        };
      },
      getSkillsPrompt: async () => {
        return getSkillManager().buildAutoRoutingPrompt();
      },
    });

    // 事件转发到渲染层
    imGatewayManager.on('statusChange', (status) => {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('imBot:status:change', status);
        }
      });
    });

    imGatewayManager.on('message', (message) => {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('imBot:message:received', message);
        }
      });
    });

    imGatewayManager.on('error', ({ platform, error }) => {
      console.error(`[IM Gateway] ${platform} error:`, error);
    });
  }
  return imGatewayManager;
};

// 退出清理（main.ts cleanup 链调用）：不实例化从未用过的单例
export const stopImBotGateways = (): void => {
  imGatewayManager?.stopAll();
};

export const registerImBotIpc = (): void => {
  // ==================== IM Bot Gateway IPC Handlers ====================

  ipcMain.handle('imBot:config:get', async () => {
    try {
      const config = getIMGatewayManager().getConfig();
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get IM config',
      };
    }
  });

  ipcMain.handle('imBot:config:set', async (_event, config: Partial<IMGatewayConfig>) => {
    try {
      getIMGatewayManager().setConfig(config);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set IM config',
      };
    }
  });

  ipcMain.handle('imBot:gateway:start', async (_event, platform: IMPlatform) => {
    try {
      // 持久化启用态，重启后 startAllEnabled 自动重连
      const manager = getIMGatewayManager();
      manager.setConfig({ [platform]: { enabled: true } });
      await manager.startGateway(platform);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start gateway',
      };
    }
  });

  ipcMain.handle('imBot:gateway:stop', async (_event, platform: IMPlatform) => {
    try {
      // 持久化停用态
      const manager = getIMGatewayManager();
      manager.setConfig({ [platform]: { enabled: false } });
      await manager.stopGateway(platform);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop gateway',
      };
    }
  });

  ipcMain.handle('imBot:gateway:test', async (
    _event,
    platform: IMPlatform,
    configOverride?: Partial<IMGatewayConfig>
  ) => {
    try {
      const result = await getIMGatewayManager().testGateway(platform, configOverride);
      return { success: true, result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to test gateway connectivity',
      };
    }
  });

  ipcMain.handle('imBot:status:get', async () => {
    try {
      const status = getIMGatewayManager().getStatus();
      return { success: true, status };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get IM status',
      };
    }
  });

  // 网络恢复重连（systemIpc 注册时的 removeAllListeners 先于本注册执行，安全）
  ipcMain.on('network:status-change', (_event, status: 'online' | 'offline') => {
    if (status === 'online' && imGatewayManager) {
      imGatewayManager.reconnectAllDisconnected();
    }
  });

  // 重启后自动重连启用中的平台（老 main.ts 启动段行为）。registerXIpc 全体在模块顶层
  // 执行而 initStore 要到 app.whenReady() 之后——急切构造会撞「Store not initialized」
  // 崩进程，故延迟首拍（initImSyncScheduler 同款惯例），内部再兜一层容错
  setTimeout(() => {
    try {
      void getIMGatewayManager().startAllEnabled();
    } catch (err) {
      console.warn('[IMBot] startup auto-reconnect failed:', err instanceof Error ? err.message : err);
    }
  }, 15_000).unref?.();
};
