import crypto from 'crypto';
import { Database } from 'sql.js';
import type { AgentConfig, AgentConfigCreate, AgentConfigUpdate, AgentApiType, AgentRuntime } from './types/agent';

interface AgentRow {
  id: string;
  name: string;
  description: string;
  icon: string;
  is_default: number;
  is_built_in: number;
  api_key: string;
  base_url: string;
  model: string;
  api_type: string;
  runtime: string;
  system_prompt: string;
  enabled_skill_ids: string;
  enabled_mcp_server_ids: string;
  voice_id: string;
  tts_engine: string;
  speech_rate: number;
  created_at: number;
  updated_at: number;
}

function parseJsonArray(value: string): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function normalizeRuntime(value: string | undefined | null): AgentRuntime {
  return value === 'claude' || value === 'codex' ? value : 'agent-sdk';
}

function rowToAgent(row: AgentRow): AgentConfig {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    icon: row.icon ?? '',
    isDefault: row.is_default === 1,
    isBuiltIn: row.is_built_in === 1,
    apiKey: row.api_key ?? '',
    baseURL: row.base_url ?? '',
    model: row.model ?? '',
    apiType: (row.api_type === 'openai' ? 'openai' : 'anthropic') as AgentApiType,
    runtime: normalizeRuntime(row.runtime),
    systemPrompt: row.system_prompt ?? '',
    enabledSkillIds: parseJsonArray(row.enabled_skill_ids),
    enabledMcpServerIds: parseJsonArray(row.enabled_mcp_server_ids),
    voiceId: row.voice_id ?? '',
    ttsEngine: (row.tts_engine || undefined) as AgentConfig['ttsEngine'],
    speechRate: typeof row.speech_rate === 'number' ? row.speech_rate : 1.0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const AGENT_SELECT_COLUMNS =
  'id, name, description, icon, is_default, is_built_in, api_key, base_url, model, api_type, runtime, system_prompt, enabled_skill_ids, enabled_mcp_server_ids, voice_id, tts_engine, speech_rate, created_at, updated_at';

function rowToAgentRow(row: unknown[]): AgentRow {
  return {
    id: row[0] as string,
    name: row[1] as string,
    description: row[2] as string,
    icon: row[3] as string,
    is_default: row[4] as number,
    is_built_in: row[5] as number,
    api_key: row[6] as string,
    base_url: row[7] as string,
    model: row[8] as string,
    api_type: row[9] as string,
    runtime: (row[10] as string) ?? 'agent-sdk',
    system_prompt: row[11] as string,
    enabled_skill_ids: row[12] as string,
    enabled_mcp_server_ids: row[13] as string,
    voice_id: row[14] as string,
    tts_engine: (row[15] as string) ?? '',
    speech_rate: row[16] as number,
    created_at: row[17] as number,
    updated_at: row[18] as number,
  };
}

export class AgentStore {
  private db: Database;
  private saveDb: () => void;

  constructor(db: Database, saveDb: () => void) {
    this.db = db;
    this.saveDb = saveDb;
  }

  listAgents(): AgentConfig[] {
    const result = this.db.exec(
      `SELECT ${AGENT_SELECT_COLUMNS} FROM agents ORDER BY is_default DESC, created_at ASC`,
    );
    if (!result[0]) return [];
    return result[0].values.map((row) => rowToAgent(rowToAgentRow(row)));
  }

  getAgent(id: string): AgentConfig | null {
    const result = this.db.exec(
      `SELECT ${AGENT_SELECT_COLUMNS} FROM agents WHERE id = ?`,
      [id],
    );
    if (!result[0]?.values[0]) return null;
    return rowToAgent(rowToAgentRow(result[0].values[0]));
  }

  createAgent(config: AgentConfigCreate): AgentConfig {
    const id = crypto.randomUUID();
    const now = Date.now();
    const apiType: AgentApiType = config.apiType === 'openai' ? 'openai' : 'anthropic';
    const runtime: AgentRuntime = normalizeRuntime(config.runtime);

    // If this agent is marked default, clear other defaults first
    if (config.isDefault) {
      this.db.run('UPDATE agents SET is_default = 0');
    }

    this.db.run(
      `INSERT INTO agents (id, name, description, icon, is_default, is_built_in, api_key, base_url, model, api_type, runtime, system_prompt, enabled_skill_ids, enabled_mcp_server_ids, voice_id, tts_engine, speech_rate, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        config.name,
        config.description ?? '',
        config.icon ?? '',
        config.isDefault ? 1 : 0,
        config.isBuiltIn ? 1 : 0,
        config.apiKey ?? '',
        config.baseURL ?? '',
        config.model ?? '',
        apiType,
        runtime,
        config.systemPrompt ?? '',
        JSON.stringify(config.enabledSkillIds ?? []),
        JSON.stringify(config.enabledMcpServerIds ?? []),
        config.voiceId ?? '',
        config.ttsEngine ?? '',
        config.speechRate ?? 1.0,
        now,
        now,
      ],
    );
    this.saveDb();

    return this.getAgent(id)!;
  }

  updateAgent(id: string, update: AgentConfigUpdate): AgentConfig | null {
    const existing = this.getAgent(id);
    if (!existing) return null;

    const now = Date.now();
    const setClauses: string[] = ['updated_at = ?'];
    const values: (string | number | null)[] = [now];

    if (update.name !== undefined) {
      setClauses.push('name = ?');
      values.push(update.name);
    }
    if (update.description !== undefined) {
      setClauses.push('description = ?');
      values.push(update.description);
    }
    if (update.icon !== undefined) {
      setClauses.push('icon = ?');
      values.push(update.icon);
    }
    if (update.apiKey !== undefined) {
      setClauses.push('api_key = ?');
      values.push(update.apiKey);
    }
    if (update.baseURL !== undefined) {
      setClauses.push('base_url = ?');
      values.push(update.baseURL);
    }
    if (update.model !== undefined) {
      setClauses.push('model = ?');
      values.push(update.model);
    }
    if (update.apiType !== undefined) {
      setClauses.push('api_type = ?');
      values.push(update.apiType);
    }
    if (update.runtime !== undefined) {
      setClauses.push('runtime = ?');
      values.push(normalizeRuntime(update.runtime));
    }
    if (update.systemPrompt !== undefined) {
      setClauses.push('system_prompt = ?');
      values.push(update.systemPrompt);
    }
    if (update.enabledSkillIds !== undefined) {
      setClauses.push('enabled_skill_ids = ?');
      values.push(JSON.stringify(update.enabledSkillIds));
    }
    if (update.enabledMcpServerIds !== undefined) {
      setClauses.push('enabled_mcp_server_ids = ?');
      values.push(JSON.stringify(update.enabledMcpServerIds));
    }
    if (update.voiceId !== undefined) {
      setClauses.push('voice_id = ?');
      values.push(update.voiceId);
    }
    if (update.ttsEngine !== undefined) {
      setClauses.push('tts_engine = ?');
      values.push(update.ttsEngine ?? '');
    }
    if (update.speechRate !== undefined) {
      setClauses.push('speech_rate = ?');
      values.push(update.speechRate);
    }
    if (update.isDefault !== undefined) {
      // Setting a new default clears all other defaults
      if (update.isDefault) {
        this.db.run('UPDATE agents SET is_default = 0');
      }
      setClauses.push('is_default = ?');
      values.push(update.isDefault ? 1 : 0);
    }

    values.push(id);
    this.db.run(
      `UPDATE agents SET ${setClauses.join(', ')} WHERE id = ?`,
      values,
    );
    this.saveDb();

    return this.getAgent(id);
  }

  deleteAgent(id: string): boolean {
    const existing = this.getAgent(id);
    if (!existing) return false;

    // Cannot delete the last remaining agent
    const allAgents = this.listAgents();
    if (allAgents.length <= 1) {
      throw new Error('Cannot delete the last remaining agent');
    }

    // If deleting the default agent, make the first remaining one the new default
    if (existing.isDefault) {
      this.db.run(
        `UPDATE agents SET is_default = 1 WHERE id = (SELECT id FROM agents WHERE id != ? ORDER BY created_at ASC LIMIT 1)`,
        [id],
      );
    }

    this.db.run('DELETE FROM agents WHERE id = ?', [id]);
    this.saveDb();
    return true;
  }

  setDefaultAgent(id: string): void {
    const existing = this.getAgent(id);
    if (!existing) {
      throw new Error(`Agent ${id} not found`);
    }
    this.db.run('UPDATE agents SET is_default = 0');
    this.db.run('UPDATE agents SET is_default = 1, updated_at = ? WHERE id = ?', [Date.now(), id]);
    this.saveDb();
  }

  getDefaultAgent(): AgentConfig | null {
    const result = this.db.exec(
      `SELECT ${AGENT_SELECT_COLUMNS} FROM agents WHERE is_default = 1 LIMIT 1`,
    );
    if (!result[0]?.values[0]) {
      // Fallback: return first agent
      return this.listAgents()[0] ?? null;
    }
    return rowToAgent(rowToAgentRow(result[0].values[0]));
  }

  ensureDefaultAgent(globalConfig: {
    apiKey: string;
    baseURL: string;
    model: string;
    apiType?: string;
    systemPrompt: string;
  }): AgentConfig {
    const existing = this.getDefaultAgent();
    if (existing) return existing;

    return this.createAgent({
      name: '默认助手',
      description: '默认AI助手，使用全局配置',
      icon: '🤖',
      isDefault: true,
      isBuiltIn: true,
      apiKey: globalConfig.apiKey || '',
      baseURL: globalConfig.baseURL || '',
      model: globalConfig.model || '',
      apiType: (globalConfig.apiType === 'openai' ? 'openai' : 'anthropic') as AgentApiType,
      systemPrompt: globalConfig.systemPrompt || '',
      enabledSkillIds: [],
      enabledMcpServerIds: [],
      voiceId: '',
      speechRate: 1.0,
    });
  }

  duplicateAgent(id: string): AgentConfig | null {
    const source = this.getAgent(id);
    if (!source) return null;

    return this.createAgent({
      name: `${source.name} (副本)`,
      description: source.description,
      icon: source.icon,
      isDefault: false,
      isBuiltIn: false,
      apiKey: source.apiKey,
      baseURL: source.baseURL,
      model: source.model,
      apiType: source.apiType,
      runtime: source.runtime,
      systemPrompt: source.systemPrompt,
      enabledSkillIds: [...source.enabledSkillIds],
      enabledMcpServerIds: [...source.enabledMcpServerIds],
      voiceId: source.voiceId,
      ttsEngine: source.ttsEngine,
      speechRate: source.speechRate,
    });
  }
}
