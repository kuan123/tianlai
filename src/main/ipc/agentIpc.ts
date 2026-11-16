// Agent 域 IPC：agent CRUD/默认/复制/CLI 探测状态。
import { ipcMain } from 'electron';
import { AgentStore } from '../agentStore';
import { getStore } from '../appContext';

let agentStore: AgentStore | null = null;

export const getAgentStore = () => {
  if (!agentStore) {
    const sqliteStore = getStore();
    agentStore = new AgentStore(sqliteStore.getDatabase(), sqliteStore.getSaveFunction());
  }
  return agentStore;
};

export const registerAgentIpc = (): void => {
  ipcMain.handle('agent:listAgents', async () => {
    try {
      const agents = getAgentStore().listAgents();
      return { success: true, agents };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to list agents' };
    }
  });

  ipcMain.handle('agent:getAgent', async (_event, id: string) => {
    try {
      const agent = getAgentStore().getAgent(id);
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to get agent' };
    }
  });

  ipcMain.handle('agent:createAgent', async (_event, config: any) => {
    try {
      const agent = getAgentStore().createAgent(config);
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to create agent' };
    }
  });

  ipcMain.handle('agent:updateAgent', async (_event, id: string, update: any) => {
    try {
      const agent = getAgentStore().updateAgent(id, update);
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to update agent' };
    }
  });

  ipcMain.handle('agent:deleteAgent', async (_event, id: string) => {
    try {
      getAgentStore().deleteAgent(id);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to delete agent' };
    }
  });

  ipcMain.handle('agent:setDefaultAgent', async (_event, id: string) => {
    try {
      getAgentStore().setDefaultAgent(id);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to set default agent' };
    }
  });

  ipcMain.handle('agent:getDefaultAgent', async () => {
    try {
      const agent = getAgentStore().getDefaultAgent();
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to get default agent' };
    }
  });

  ipcMain.handle('agent:duplicateAgent', async (_event, id: string) => {
    try {
      const agent = getAgentStore().duplicateAgent(id);
      return { success: true, agent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to duplicate agent' };
    }
  });

  // 返回 claude/codex CLI 二进制探测状态（路径 + 版本），供 UI 在切到 CLI runtime 时展示
  ipcMain.handle('agent:getCliStatus', async () => {
    try {
      const { getCliStatus } = await import('../libs/runtime/cliPath');
      return { success: true, status: await getCliStatus() };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to probe CLI status' };
    }
  });

  // 返回 claude/codex CLI 详情（路径/版本/默认模型/配置文件），供「本地 CLI」子页展开卡片展示
  ipcMain.handle('agent:getCliDetail', async () => {
    try {
      const { getCliDetail } = await import('../libs/runtime/cliPath');
      return { success: true, detail: await getCliDetail() };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to probe CLI detail' };
    }
  });
};
