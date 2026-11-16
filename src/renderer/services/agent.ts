import type { AgentConfig, AgentConfigCreate, AgentConfigUpdate } from '../types/agent';
import type { CliBinaryDetail } from '../types/electron';

class AgentService {
  async listAgents(): Promise<AgentConfig[]> {
    const result = await window.electron.agent.listAgents();
    if (!result.success) throw new Error(result.error);
    return result.agents || [];
  }

  async getAgent(id: string): Promise<AgentConfig | null> {
    const result = await window.electron.agent.getAgent(id);
    if (!result.success) throw new Error(result.error);
    return result.agent || null;
  }

  async createAgent(config: AgentConfigCreate): Promise<AgentConfig> {
    const result = await window.electron.agent.createAgent(config);
    if (!result.success) throw new Error(result.error);
    return result.agent!;
  }

  async updateAgent(id: string, update: AgentConfigUpdate): Promise<AgentConfig> {
    const result = await window.electron.agent.updateAgent(id, update);
    if (!result.success) throw new Error(result.error);
    // 主进程 agent 不存在时返回 success+agent:null——此前原样透传，消费方
    // dispatch(null) 在 reducer 里 TypeError 再被上层空 catch 吞成「点了没反应」
    if (!result.agent) throw new Error(`Agent ${id} not found`);
    return result.agent;
  }

  async deleteAgent(id: string): Promise<void> {
    const result = await window.electron.agent.deleteAgent(id);
    if (!result.success) throw new Error(result.error);
  }

  async setDefaultAgent(id: string): Promise<void> {
    const result = await window.electron.agent.setDefaultAgent(id);
    if (!result.success) throw new Error(result.error);
  }

  async getDefaultAgent(): Promise<AgentConfig> {
    const result = await window.electron.agent.getDefaultAgent();
    if (!result.success) throw new Error(result.error);
    return result.agent!;
  }

  async duplicateAgent(id: string): Promise<AgentConfig> {
    const result = await window.electron.agent.duplicateAgent(id);
    if (!result.success) throw new Error(result.error);
    return result.agent!;
  }

  async getCliStatus(): Promise<{ claude: { path: string | null; version: string | null }; codex: { path: string | null; version: string | null } }> {
    const result = await window.electron.agent.getCliStatus();
    if (!result.success || !result.status) {
      return { claude: { path: null, version: null }, codex: { path: null, version: null } };
    }
    return result.status;
  }

  /** CLI 详情（路径/版本/默认模型/配置文件），「本地 CLI」子页展开卡片展示 */
  async getCliDetail(): Promise<{ claude: CliBinaryDetail; codex: CliBinaryDetail }> {
    const empty: CliBinaryDetail = { path: null, version: null, model: null, configPath: null };
    const result = await window.electron.agent.getCliDetail();
    if (!result.success || !result.detail) {
      return { claude: empty, codex: { ...empty } };
    }
    return result.detail;
  }
}

export const agentService = new AgentService();
export default agentService;
