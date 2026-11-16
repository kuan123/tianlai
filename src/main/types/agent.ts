// Agent configuration types for multi-Agent support (main process copy)
// Kept in sync with src/renderer/types/agent.ts
import type { TtsEngineKind } from '../libs/voiceRegistry';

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
  // 运行时类型，默认 'agent-sdk'（保留现状、零回归）
  runtime?: AgentRuntime;

  // Prompt configuration
  systemPrompt: string;

  // Skill configuration
  enabledSkillIds: string[];

  // MCP configuration
  enabledMcpServerIds: string[];

  // Voice configuration
  voiceId: string;
  /** 音色归属 TTS 引擎（结构化字段；缺省回退当前角色生效引擎）。agent 音色暂无
   *  设置 UI，字段先行与 persona 同口径 */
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
