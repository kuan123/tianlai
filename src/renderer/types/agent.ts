// Agent configuration types for multi-Agent support

import type { TtsEngineKind } from '../../main/libs/voiceRegistry';

export type AgentApiType = 'anthropic' | 'openai';

// 运行时类型：agent-sdk（现状，默认）/ claude（CLI，stream-json）/ codex（CLI，JSON-RPC）
export type AgentRuntime = 'agent-sdk' | 'claude' | 'codex';

export interface AgentConfig {
  id: string;
  name: string;
  description: string;
  icon: string;
  isDefault: boolean;
  isBuiltIn: boolean;

  // API configuration
  apiKey: string;
  baseURL: string;
  model: string;
  apiType: AgentApiType;
  runtime?: AgentRuntime;

  // Prompt configuration
  systemPrompt: string;

  // Skill configuration
  enabledSkillIds: string[];

  // MCP configuration
  enabledMcpServerIds: string[];

  // Voice configuration
  voiceId: string;
  /** 音色归属 TTS 引擎（agent 音色暂无设置 UI，字段先行；缺省回退当前角色生效引擎） */
  ttsEngine?: TtsEngineKind;
  speechRate: number;

  createdAt: number;
  updatedAt: number;
}

export type AgentConfigCreate = Omit<AgentConfig, 'id' | 'createdAt' | 'updatedAt'>;

export interface AgentConfigUpdate {
  name?: string;
  description?: string;
  icon?: string;
  isDefault?: boolean;

  apiKey?: string;
  baseURL?: string;
  model?: string;
  apiType?: AgentApiType;
  runtime?: AgentRuntime;

  systemPrompt?: string;
  enabledSkillIds?: string[];
  enabledMcpServerIds?: string[];
  voiceId?: string;
  ttsEngine?: TtsEngineKind;
  speechRate?: number;
}

// IPC result types
export interface AgentResult {
  success: boolean;
  agent?: AgentConfig;
  error?: string;
}

export interface AgentListResult {
  success: boolean;
  agents?: AgentConfig[];
  error?: string;
}
