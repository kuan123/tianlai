// Runtime abstraction layer.
//
// tianlai 的 Cowork agent 现在支持多个 agent runtime（Claude Agent SDK、Codex CLI…）。
// 每个 runtime 实现 RuntimeBackend 接口，execute() 产出统一形状的 NormalizedEvent，
// 由 coworkRunner.handleClaudeEvent() 消费——下游 streaming/voice/权限/记忆/落库全部复用。
//
// NormalizedEvent 的形状对齐 Claude Agent SDK 的事件结构（stream_event / assistant /
// user(tool_result) / result / system / auth_status），因此 Codex backend 须把 codex 的
// JSON-RPC 通知归一化成同一形状（见 codexBackend.ts，后续阶段实现）。

import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';

export type AgentRuntime = 'agent-sdk' | 'claude' | 'codex';

// 归一化事件 = Claude Agent SDK 的事件形状（handleClaudeEvent 已消费）。
// 用 Record<string, unknown> & { type: string } 保留 SDK 事件的任意字段，仅约束 type。
export type NormalizedEvent = Record<string, unknown> & { type: string };

export interface McpServerSpec {
  name: string;
  transportType: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

export interface AgentApiConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  apiType?: string;
}

export interface ImageAttachment {
  name: string;
  mimeType: string;
  base64Data: string;
}

// 执行一个 agent runtime turn 的输入。Claude 与 Codex 共享同一份契约。
export interface RuntimeExecOptions {
  sessionId: string;
  cwd: string;
  systemPrompt: string;
  prompt: string;
  imageAttachments?: ImageAttachment[];
  // agent-sdk runtime 必填；claude/codex CLI runtime 忽略（复用各自 CLI 的登录与模型）
  apiConfig?: AgentApiConfig;
  // 上一轮 runtime 返回的 session_id：claude/agent-sdk 经 --resume、codex 经
  // thread/resume 恢复原生会话上下文（替代 prompt 注入历史；claude/codex 保活
  // 子进程存在时不传，由进程自身维护）。undefined=新会话。
  resumeSessionId?: string;
  // reasoning effort / service tier：Claude 走 --effort flag（后续），Codex 走 RPC params
  thinkingLevel?: string;
  serviceTier?: string;
  // 已解析（并按 agent 过滤）的用户 MCP server 列表；backend 负责注入到 runtime 原生位置
  mcpServers?: McpServerSpec[];
  abortController: AbortController;
  // 通用交互回调（Claude/Codex 各自映射到原生权限通道）
  canUseTool?: (
    toolName: string,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<PermissionResult>;
  isStopRequested?: () => boolean;
  addSystemMessage?: (content: string) => void;
}

export interface RuntimeBackend {
  readonly kind: AgentRuntime;
  execute(opts: RuntimeExecOptions): AsyncIterable<NormalizedEvent>;
  dispose?(): void;
}
