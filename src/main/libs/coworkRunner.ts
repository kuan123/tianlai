import { EventEmitter } from 'events';
import { type ChildProcessByStdio } from 'child_process';
import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import type { Readable } from 'stream';
import { v4 as uuidv4 } from 'uuid';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import type { CoworkStore, CoworkMessage, CoworkExecutionMode } from '../coworkStore';
import type { AgentStore } from '../agentStore';
import { getCurrentApiConfig } from './claudeSettings';
import { AgentSdkBackend } from './runtime/agentSdkBackend';
import { ClaudeCliBackend } from './runtime/claudeCliBackend';
import { CodexBackend } from './runtime/codexBackend';
import type { AgentRuntime, McpServerSpec } from './runtime/types';
import { getEnhancedEnv, getSkillsRoot } from './coworkUtil';
import { coworkLog, getCoworkLogPath } from './coworkLogger';
import { ensurePythonPipReady, ensurePythonRuntimeReady, isPythonPipBashCommand, isPythonRelatedBashCommand } from './pythonRuntime';
import { cpRecursiveSync } from '../fsCompat';
import { type CoworkMemoryGuardLevel } from './coworkMemoryExtractor';
import { z } from 'zod';
import { ensureSandboxReady, getSandboxRuntimeInfoIfReady, type SandboxRuntimeInfo } from './coworkSandboxRuntime';
import { COWORK_VOICE_SYSTEM_PROMPT, getVrmActionsPrompt, VoiceTagParser } from './coworkVoiceTags';
import { escapeRegExp, findSkillsMarkerIndex, isPathWithin, resolveSkillPathFromRoots, SKILLS_MARKER } from './coworkSkillPathResolver';
import { formatSandboxSpawnError } from './coworkSandboxDiagnostics';
import { extractHostFromUrl, mergeNoProxyList, summarizeEndpointForLog } from './coworkUrlUtils';
import { isStageLive } from '../stageWindow';

// 保留原模块导出面：语音标签类型自 coworkVoiceTags 再导出
export type { VoiceTagKind } from './coworkVoiceTags';
import {
  buildSandboxRequest,
  collectSkillFilesForSandbox,
  ensureCoworkSandboxDirs,
  findFreePort,
  readSandboxStream,
  resolveSandboxCwd,
  spawnCoworkSandboxVm,
  SANDBOX_WORKSPACE_GUEST_ROOT,
  type SandboxCwdMapping,
  type SandboxExtraMount,
  VirtioSerialBridge,
  waitForVmReady,
} from './coworkVmRunner';
import {
  collectHostSkillsRoots,
  enforceSandboxWorkspacePrompt,
  isDirectory,
  resolveAutoRoutingForSandbox,
  resolveSandboxSkillsConfig,
  rewriteSkillLocationForSandbox,
  rewriteSkillPathsForSandbox,
  rewriteSkillReferencesForSandbox,
  type SandboxSkillRewriteOptions,
  type SandboxSkillRootMount,
} from './coworkSandboxSkills';
import {
  augmentPromptWithReferencedWorkspaceFiles,
  findAttachmentsOutsideCwd,
  parseAttachmentEntries,
  preparePromptForSandbox,
  pushStagedAttachmentsToSandbox,
  resolveAttachmentPath,
} from './coworkAttachmentStaging';
import {
  buildHistoryBlocks,
  buildSandboxHistoryBlocks,
  LOCAL_HISTORY_MAX_MESSAGES,
  LOCAL_HISTORY_MAX_TOTAL_CHARS,
  LOCAL_HISTORY_MAX_MESSAGE_CHARS,
} from './coworkHistoryBlocks';
import { truncateLargeContent, sanitizeToolPayload, appendStreamingDelta, shouldEmitStreamingUpdate } from './coworkStreamSanitize';
import { buildSandboxEnv } from './coworkSandboxEnv';
import { inferWorkspaceRootFromSessionCwd, mapSandboxGuestCwdToHost, normalizeWorkspaceRoot } from './coworkWorkspacePaths';
import { extractText, formatToolResultContent, normalizeSdkError, resolveAssistantEventError } from './coworkEventText';
import { markAppClaudeSession } from './appClaudeSessions';
import {
  buildLocalTimeContextPrompt,
  buildWindowsBundledRuntimePrompt,
  buildWindowsEncodingPrompt,
  buildWorkspaceSafetyPrompt,
} from './coworkPromptBuilders';
import {
  buildSafetyQuestionInput,
  extractToolCommand,
  isDeleteOperation,
  isSafetyApproval,
  truncateCommandPreview,
} from './coworkSafetyPolicy';
import {
  escapeXml,
  formatChatSearchOutput,
  formatMemoryUserEditsResult,
  sanitizeMemoryToolText,
  validateMemoryToolText,
} from './coworkMemoryText';
import { runTurnTrajectoryExtraction } from './coworkTrajectoryMemory';

const STREAMING_TEXT_MAX_CHARS = 120_000;
const STREAMING_THINKING_MAX_CHARS = 60_000;
const FINAL_RESULT_MAX_CHARS = 120_000;
const PERMISSION_RESPONSE_TIMEOUT_MS = 60_000;

// Event types emitted by the runner
export interface CoworkRunnerEvents {
  message: (sessionId: string, message: CoworkMessage) => void;
  messageUpdate: (sessionId: string, messageId: string, content: string) => void;
  permissionRequest: (sessionId: string, request: PermissionRequest) => void;
  complete: (sessionId: string, claudeSessionId: string | null) => void;
  error: (sessionId: string, error: string) => void;
}

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
}

interface ActiveSession {
  sessionId: string;
  claudeSessionId: string | null;
  workspaceRoot: string;
  confirmationMode: 'modal' | 'text';
  pendingPermission: PermissionRequest | null;
  abortController: AbortController;
  /** Agent runtime driving this session. */
  runtime: AgentRuntime;
  /** Reasoning effort override (Claude --effort / Codex reasoning_effort). */
  thinkingLevel?: string;
  /** Codex service tier (e.g. 'priority'). */
  serviceTier?: string;
  /** Kept-alive CLI backend for this session (claude / codex). Spawned on first
   *  turn and reused for subsequent turns to avoid cold-start overhead per turn.
   *  Agent-sdk runtime does not use this (it manages its own subprocess). */
  cliBackend?: import('./runtime/types').RuntimeBackend;
  // Track the current streaming message for incremental updates
  currentStreamingMessageId: string | null;
  currentStreamingContent: string;
  // Track thinking block streaming
  currentStreamingThinkingMessageId: string | null;
  currentStreamingThinking: string;
  // Track which block type is currently streaming (to distinguish on content_block_stop)
  currentStreamingBlockType: 'thinking' | 'text' | null;
  currentStreamingTextTruncated: boolean;
  currentStreamingThinkingTruncated: boolean;
  lastStreamingTextUpdateAt: number;
  lastStreamingThinkingUpdateAt: number;
  hasAssistantTextOutput: boolean;
  hasAssistantThinkingOutput: boolean;
  executionMode: CoworkExecutionMode;
  sandboxProcess?: ChildProcessByStdio<null, Readable, Readable>;
  sandboxIpcDir?: string;
  ipcBridge?: VirtioSerialBridge;
  sandboxSkillsGuestPath?: string;
  sandboxSkillMounts?: Record<string, { tag: string; guestPath: string }>;
  sandboxSkillRootMounts?: SandboxSkillRootMount[];
  /** Resolve callback for the current sandbox turn; called by the result event handler. */
  sandboxTurnResolve?: (result: { status: 'ok' } | { status: 'error'; message: string; hvfDenied: boolean; memoryFailed: boolean }) => void;
  /** When true, enable voice mode with TTS tags */
  voiceMode?: boolean;
  /** Parser for voice TTS tags */
  voiceTagParser?: VoiceTagParser;
  agentApiConfig?: { apiKey: string; baseURL: string; model: string; apiType?: string };
  agentMcpServerIds?: string[];
  /** 本轮计时（轨迹 P1）：startedAt=本轮用户消息时间；firstOutputAt=首个模型输出到达
   *  时刻（TTFT 用）。result 事件收口成 turnSummary 统计消息后清空。 */
  turnTiming?: { startedAt: number; firstOutputAt: number | null };
}

interface PendingPermission {
  sessionId: string;
  resolve: (result: PermissionResult) => void;
}

interface SandboxPendingPermission {
  sessionId: string;
  responsePath: string;
}

interface QueuedTurnMemoryUpdate {
  key: string;
  sessionId: string;
  userText: string;
  assistantText: string;
  implicitEnabled: boolean;
  memoryLlmJudgeEnabled: boolean;
  guardLevel: CoworkMemoryGuardLevel;
  userMessageId?: string;
  assistantMessageId?: string;
  enqueuedAt: number;
}

export class CoworkRunner extends EventEmitter {
  private store: CoworkStore;
  private activeSessions: Map<string, ActiveSession> = new Map();
  private pendingPermissions: Map<string, PendingPermission> = new Map();
  private sandboxPermissions: Map<string, SandboxPendingPermission> = new Map();
  private stoppedSessions: Set<string> = new Set();
  private turnMemoryQueue: QueuedTurnMemoryUpdate[] = [];
  private turnMemoryQueueKeys: Set<string> = new Set();
  private lastTurnMemoryKeyBySession: Map<string, string> = new Map();
  private drainingTurnMemoryQueue = false;
  private pendingVoiceConfirms: Map<string, { resolve: (answer: string) => void; signal: AbortSignal }> = new Map();
  private mcpServerProvider?: () => Array<{
    name: string;
    transportType: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
  }>;
  private agentStore?: AgentStore;

  constructor(store: CoworkStore) {
    super();
    this.store = store;
  }

  setMcpServerProvider(provider: () => Array<{
    name: string;
    transportType: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
  }>): void {
    this.mcpServerProvider = provider;
  }

  setAgentStore(store: AgentStore): void {
    this.agentStore = store;
  }

  private isSessionStopRequested(sessionId: string, activeSession?: ActiveSession): boolean {
    return this.stoppedSessions.has(sessionId) || Boolean(activeSession?.abortController.signal.aborted);
  }

  private async processVoiceTags(sessionId: string, activeSession: ActiveSession, deltaText?: string): Promise<void> {
    if (!activeSession.voiceTagParser) return;

    // 使用增量内容进行解析，避免重复播报
    const segments = activeSession.voiceTagParser.feed(deltaText || activeSession.currentStreamingContent);
    for (const seg of segments) {
      if (this.isSessionStopRequested(sessionId, activeSession)) {
        return;
      }

      if (seg.kind === 'reply' || seg.kind === 'notify') {
        this.emit('ttsSegment', sessionId, {
          messageId: activeSession.currentStreamingMessageId,
          kind: seg.kind,
          text: seg.text,
          actions: seg.actions,
        });
      } else if (seg.kind === 'confirm') {
        // requestId 与 pendingVoiceConfirms 键同源透传，渲染层应答才能命中 pending
        const confirmId = `${sessionId}:${uuidv4()}`;
        this.emit('voiceConfirmRequest', sessionId, {
          requestId: confirmId,
          messageId: activeSession.currentStreamingMessageId,
          text: seg.text,
        });
        const answer = await this.waitForVoiceConfirm(sessionId, activeSession.abortController.signal, confirmId);
        if (answer) {
          await this.continueSession(sessionId, answer);
        }
      } else if (seg.kind === 'close') {
        this.emit('ttsSegment', sessionId, {
          messageId: activeSession.currentStreamingMessageId,
          kind: 'close',
          text: seg.text,
          actions: seg.actions,
        });
        this.emit('voiceCloseRequest', sessionId, { text: seg.text });
        this.stopSession(sessionId);
      }
    }
  }

  private waitForVoiceConfirm(sessionId: string, signal: AbortSignal, key: string): Promise<string> {
    return new Promise((resolve) => {
      this.pendingVoiceConfirms.set(key, { resolve, signal });

      const timer = setTimeout(() => {
        if (this.pendingVoiceConfirms.has(key)) {
          this.pendingVoiceConfirms.delete(key);
          resolve('');
        }
      }, 60_000);

      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        this.pendingVoiceConfirms.delete(key);
        resolve('');
      });
    });
  }

  public respondVoiceConfirm(requestId: string, answer: string): void {
    const pending = this.pendingVoiceConfirms.get(requestId);
    if (pending) {
      pending.resolve(answer);
      this.pendingVoiceConfirms.delete(requestId);
    }
  }

  private applyTurnMemoryUpdatesForSession(sessionId: string): void {
    const config = this.store.getConfig();
    if (!config.memoryEnabled) {
      return;
    }

    const session = this.store.getSession(sessionId);
    if (!session || session.messages.length === 0) {
      return;
    }

    const lastUser = [...session.messages].reverse().find((message) => message.type === 'user' && message.content?.trim());
    const lastAssistant = [...session.messages].reverse().find((message) => {
      if (message.type !== 'assistant') return false;
      if (!message.content?.trim()) return false;
      if (message.metadata?.isThinking) return false;
      return true;
    });

    if (!lastUser || !lastAssistant) {
      return;
    }

    const key = `${sessionId}:${lastUser.id}:${lastAssistant.id}`;
    if (this.lastTurnMemoryKeyBySession.get(sessionId) === key || this.turnMemoryQueueKeys.has(key)) {
      return;
    }
    this.turnMemoryQueueKeys.add(key);
    this.turnMemoryQueue.push({
      key,
      sessionId,
      userText: lastUser.content,
      assistantText: lastAssistant.content,
      implicitEnabled: config.memoryImplicitUpdateEnabled,
      memoryLlmJudgeEnabled: config.memoryLlmJudgeEnabled,
      guardLevel: config.memoryGuardLevel,
      userMessageId: lastUser.id,
      assistantMessageId: lastAssistant.id,
      enqueuedAt: Date.now(),
    });
    void this.drainTurnMemoryQueue();

    // 轨迹记忆旁路：本轮工具行为 → LLM 提炼偏好（与上面文本记忆共用 key 去重门）。
    // fire-and-forget：提取失败/超时只 WARN，不影响任务主流程；模块内互斥防多会话并发超频。
    if (config.memoryTrajectoryEnabled) {
      const runtime = this.resolveSessionRuntime(session.agentId);
      void runTurnTrajectoryExtraction({
        store: this.store,
        sessionId,
        runtime,
        messages: session.messages,
        userMessageId: lastUser.id,
      });
    }
  }

  /** 会话 runtime 解析（轨迹记忆提取用）：agentId → agent.runtime，缺省 agent-sdk */
  private resolveSessionRuntime(agentId: string): AgentRuntime {
    if (agentId && this.agentStore) {
      const runtime = this.agentStore.getAgent(agentId)?.runtime;
      if (runtime) return runtime;
    }
    return 'agent-sdk';
  }

  private getSandboxUnavailableFallbackNotice(errorMessage: string): string {
    if (this.store.getAppLanguage() === 'en') {
      return `Sandbox VM is unavailable. Falling back to local execution. (${errorMessage})`;
    }
    return `沙箱 VM 当前不可用，已回退为本地执行。（${errorMessage}）`;
  }

  private async drainTurnMemoryQueue(): Promise<void> {
    if (this.drainingTurnMemoryQueue) {
      return;
    }
    this.drainingTurnMemoryQueue = true;
    try {
      while (this.turnMemoryQueue.length > 0) {
        const job = this.turnMemoryQueue.shift();
        if (!job) continue;
        try {
          const result = await this.store.applyTurnMemoryUpdates({
            sessionId: job.sessionId,
            userText: job.userText,
            assistantText: job.assistantText,
            implicitEnabled: job.implicitEnabled,
            memoryLlmJudgeEnabled: job.memoryLlmJudgeEnabled,
            guardLevel: job.guardLevel,
            userMessageId: job.userMessageId,
            assistantMessageId: job.assistantMessageId,
          });
          coworkLog('INFO', 'memory:turnUpdateAsync', 'Applied turn memory updates asynchronously', {
            sessionId: job.sessionId,
            queueSize: this.turnMemoryQueue.length,
            latencyMs: Math.max(0, Date.now() - job.enqueuedAt),
            ...result,
          });
        } catch (error) {
          coworkLog('WARN', 'memory:turnUpdateAsync', 'Failed to apply turn memory updates asynchronously', {
            sessionId: job.sessionId,
            queueSize: this.turnMemoryQueue.length,
            error: error instanceof Error ? error.message : String(error),
          });
        } finally {
          this.lastTurnMemoryKeyBySession.set(job.sessionId, job.key);
          this.turnMemoryQueueKeys.delete(job.key);
        }
      }
    } finally {
      this.drainingTurnMemoryQueue = false;
      if (this.turnMemoryQueue.length > 0) {
        void this.drainTurnMemoryQueue();
      }
    }
  }

  /** 记忆注入（scope 分池）：只注入 scope ∈ {all, 当前会话 runtime} 的记忆——
   *  配置模型看不到 claude CLI 的工具偏好，反之亦然 */
  private buildUserMemoriesXml(runtime: AgentRuntime): string {
    const config = this.store.getConfig();
    if (!config.memoryEnabled) {
      return '<userMemories></userMemories>';
    }

    const memories = this.store.listUserMemories({
      status: 'created',
      includeDeleted: false,
      limit: config.memoryUserMemoriesMaxItems,
      offset: 0,
      runtimeScope: runtime,
    });

    if (memories.length === 0) {
      return '<userMemories></userMemories>';
    }

    const MAX_ITEM_CHARS = 200;
    const MAX_TOTAL_CHARS = 2000;
    let totalChars = 0;
    const lines: string[] = [];
    for (const memory of memories) {
      const text = memory.text.length > MAX_ITEM_CHARS
        ? memory.text.slice(0, MAX_ITEM_CHARS) + '...'
        : memory.text;
      const line = `- ${escapeXml(text)}`;
      if (totalChars + line.length > MAX_TOTAL_CHARS) break;
      lines.push(line);
      totalChars += line.length;
    }
    return `<userMemories>\n${lines.join('\n')}\n</userMemories>`;
  }

  private runConversationSearchTool(args: {
    query: string;
    max_results?: number;
    before?: string;
    after?: string;
  }): string {
    const chats = this.store.conversationSearch({
      query: args.query,
      maxResults: args.max_results,
      before: args.before,
      after: args.after,
    });
    return formatChatSearchOutput(chats);
  }

  private runRecentChatsTool(args: {
    n?: number;
    sort_order?: 'asc' | 'desc';
    before?: string;
    after?: string;
  }): string {
    const chats = this.store.recentChats({
      n: args.n,
      sortOrder: args.sort_order,
      before: args.before,
      after: args.after,
    });
    return formatChatSearchOutput(chats);
  }

  private runMemoryUserEditsTool(args: {
    action: 'list' | 'add' | 'update' | 'delete';
    id?: string;
    text?: string;
    confidence?: number;
    status?: 'created' | 'stale' | 'deleted';
    is_explicit?: boolean;
    limit?: number;
    query?: string;
  }): { text: string; isError: boolean } {
    if (args.action === 'list') {
      const entries = this.store.listUserMemories({
        query: args.query,
        status: 'all',
        includeDeleted: true,
        limit: args.limit ?? 20,
        offset: 0,
      });
      const payload = entries.length === 0
        ? 'memories=(empty)'
        : entries
          .map((entry) => `${entry.id} | ${entry.status} | explicit=${entry.isExplicit ? 1 : 0} | ${entry.text}`)
          .join('\n');
      return {
        text: formatMemoryUserEditsResult({
          action: 'list',
          successCount: entries.length,
          failedCount: 0,
          changedIds: entries.map((entry) => entry.id),
          payload,
        }),
        isError: false,
      };
    }

    if (args.action === 'add') {
      const text = args.text?.trim();
      if (!text) {
        return {
          text: formatMemoryUserEditsResult({
            action: 'add',
            successCount: 0,
            failedCount: 1,
            changedIds: [],
            reason: 'text is required',
          }),
          isError: true,
        };
      }
      const validation = validateMemoryToolText(text);
      if (!validation.ok) {
        return {
          text: formatMemoryUserEditsResult({
            action: 'add',
            successCount: 0,
            failedCount: 1,
            changedIds: [],
            reason: validation.reason,
          }),
          isError: true,
        };
      }
      const entry = this.store.createUserMemory({
        text: validation.text,
        confidence: args.confidence,
        isExplicit: args.is_explicit ?? true,
      });
      return {
        text: formatMemoryUserEditsResult({
          action: 'add',
          successCount: 1,
          failedCount: 0,
          changedIds: [entry.id],
        }),
        isError: false,
      };
    }

    if (args.action === 'update') {
      if (!args.id?.trim()) {
        return {
          text: formatMemoryUserEditsResult({
            action: 'update',
            successCount: 0,
            failedCount: 1,
            changedIds: [],
            reason: 'id is required',
          }),
          isError: true,
        };
      }
      if (typeof args.text === 'string') {
        const validation = validateMemoryToolText(args.text);
        if (!validation.ok) {
          return {
            text: formatMemoryUserEditsResult({
              action: 'update',
              successCount: 0,
              failedCount: 1,
              changedIds: [],
              reason: validation.reason,
            }),
            isError: true,
          };
        }
        args.text = validation.text;
      }
      const updated = this.store.updateUserMemory({
        id: args.id.trim(),
        text: args.text,
        confidence: args.confidence,
        status: args.status,
        isExplicit: args.is_explicit,
      });
      if (!updated) {
        return {
          text: formatMemoryUserEditsResult({
            action: 'update',
            successCount: 0,
            failedCount: 1,
            changedIds: [],
            reason: 'memory not found',
          }),
          isError: true,
        };
      }
      return {
        text: formatMemoryUserEditsResult({
          action: 'update',
          successCount: 1,
          failedCount: 0,
          changedIds: [updated.id],
        }),
        isError: false,
      };
    }

    if (!args.id?.trim()) {
      return {
        text: formatMemoryUserEditsResult({
          action: 'delete',
          successCount: 0,
          failedCount: 1,
          changedIds: [],
          reason: 'id is required',
        }),
        isError: true,
      };
    }

    const deleted = this.store.deleteUserMemory(args.id.trim());
    return {
      text: formatMemoryUserEditsResult({
        action: 'delete',
        successCount: deleted ? 1 : 0,
        failedCount: deleted ? 0 : 1,
        changedIds: deleted ? [args.id.trim()] : [],
        reason: deleted ? undefined : 'memory not found',
      }),
      isError: !deleted,
    };
  }

  private injectSandboxHistoryPrompt(sessionId: string, currentPrompt: string, effectivePrompt: string): string {
    const session = this.store.getSession(sessionId);
    if (!session) {
      return effectivePrompt;
    }

    const historyBlocks = buildSandboxHistoryBlocks(session.messages, currentPrompt);
    if (historyBlocks.length === 0) {
      return effectivePrompt;
    }

    return [
      'The sandbox VM was restarted. Continue using the reconstructed conversation context below.',
      'Use this context for continuity and do not quote it unless necessary.',
      '<conversation_history>',
      ...historyBlocks,
      '</conversation_history>',
      '',
      '<current_user_request>',
      effectivePrompt,
      '</current_user_request>',
    ].join('\n');
  }

  /**
   * Inject conversation history into a local-mode prompt when the session is
   * restarted after a stop (subprocess was killed, no SDK session to resume).
   */
  private injectLocalHistoryPrompt(sessionId: string, currentPrompt: string, effectivePrompt: string): string {
    const session = this.store.getSession(sessionId);
    if (!session) {
      return effectivePrompt;
    }

    const historyBlocks = buildHistoryBlocks(session.messages, currentPrompt, {
      maxMessages: LOCAL_HISTORY_MAX_MESSAGES,
      maxTotalChars: LOCAL_HISTORY_MAX_TOTAL_CHARS,
      maxMessageChars: LOCAL_HISTORY_MAX_MESSAGE_CHARS,
    });
    if (historyBlocks.length === 0) {
      return effectivePrompt;
    }

    return [
      'The session was interrupted and restarted. Continue using the conversation history below.',
      'Use this context for continuity and do not quote it unless necessary.',
      '<conversation_history>',
      ...historyBlocks,
      '</conversation_history>',
      '',
      '<current_user_request>',
      effectivePrompt,
      '</current_user_request>',
    ].join('\n');
  }

  private resolveHostWorkspaceFallback(workspaceRoot: string): string | null {
    const candidates = [
      workspaceRoot,
      this.store.getConfig().workingDirectory,
      process.cwd(),
    ];

    for (const candidate of candidates) {
      const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
      if (!trimmed) continue;
      const resolved = path.resolve(trimmed);
      if (isDirectory(resolved)) {
        return resolved;
      }
    }
    return null;
  }

  private resolveSessionCwdForExecution(sessionId: string, cwd: string, workspaceRoot: string): string {
    const trimmed = cwd.trim();
    const directResolved = path.resolve(trimmed || workspaceRoot || process.cwd());
    if (isDirectory(directResolved)) {
      return directResolved;
    }

    const fallbackRoot = this.resolveHostWorkspaceFallback(workspaceRoot);
    if (!fallbackRoot) {
      return directResolved;
    }

    const mapped = mapSandboxGuestCwdToHost(trimmed || directResolved, fallbackRoot);
    if (!mapped) {
      return directResolved;
    }

    const resolvedMapped = path.resolve(mapped);
    if (resolvedMapped !== directResolved) {
      coworkLog('WARN', 'resolveSessionCwd', 'Mapped sandbox guest cwd to host workspace path', {
        sessionId,
        originalCwd: cwd,
        mappedCwd: resolvedMapped,
        fallbackRoot,
      });
    }
    return resolvedMapped;
  }

  private composeEffectiveSystemPrompt(
    baseSystemPrompt: string,
    workspaceRoot: string,
    cwd: string,
    confirmationMode: 'modal' | 'text',
    memoryEnabled: boolean,
    voiceMode: boolean
  ): string {
    const safetyPrompt = buildWorkspaceSafetyPrompt(workspaceRoot, cwd, confirmationMode);
    const windowsEncodingPrompt = buildWindowsEncodingPrompt();
    const windowsBundledRuntimePrompt = buildWindowsBundledRuntimePrompt();
    const memoryRecallPrompt = [
      '## Memory Strategy',
      '- Historical retrieval is tool-first: when the user references previous chats, earlier outputs, prior decisions, or says "还记得/之前/上次/刚才", call `conversation_search` or `recent_chats` before answering.',
      '- Do not guess historical facts from partial context. If retrieval returns no evidence, explicitly say not found.',
      '- Do not call history tools for every request; only use them when historical context is required.',
      '- If retrieved history conflicts with the latest explicit user instruction, follow the latest explicit user instruction.',
    ];
    if (memoryEnabled) {
      memoryRecallPrompt.push(
        '- User memories are injected as <userMemories> facts and should be treated as stable personal context.',
        '- Use `memory_user_edits` only when the user explicitly asks to remember, update, list, or delete memory facts.',
        '- Never write transient conversation facts, news content, or source citations into user memory unless the user explicitly asks.'
      );
    }
    const sections: string[] = [
      safetyPrompt,
      windowsEncodingPrompt,
      windowsBundledRuntimePrompt,
      memoryRecallPrompt.join('\n'),
    ];
    if (voiceMode) {
      sections.push(COWORK_VOICE_SYSTEM_PROMPT);
      const avatarCfg = this.store.getAvatarConfig();
      // 形象关闭但舞台存活时播报同样上舞台（舞台消费 actions/motion），动作提示词
      // 门控与播报路由同口径（avatarWindow/isStageLive）
      if (avatarCfg?.enabled || isStageLive()) {
        // 动作列表读 bvhMotionService 注册表缓存（含用户动作目录），零文件系统 IO
        sections.push(getVrmActionsPrompt());
      }
    }
    const trimmedBasePrompt = baseSystemPrompt?.trim();
    if (trimmedBasePrompt) {
      sections.push(trimmedBasePrompt);
    }
    const effectivePrompt = sections.filter((section): section is string => Boolean(section?.trim())).join('\n\n');
    
    const hasVoicePrompt = effectivePrompt.includes('Voice Interaction Mode');
    console.log(`[Cowork] Voice mode: ${voiceMode}, Has voice prompt: ${hasVoicePrompt}, Prompt length: ${effectivePrompt.length} chars`);
    
    return effectivePrompt;
  }

  /**
   * Build a dynamic prompt prefix containing time context and user memories.
   * These are prepended to the user message (not the system prompt) so that
   * the system prompt stays stable across turns and can benefit from prompt caching.
   */
  private buildPromptPrefix(runtime: AgentRuntime): string {
    const localTimePrompt = buildLocalTimeContextPrompt();
    const userMemoriesXml = this.buildUserMemoriesXml(runtime);
    return [localTimePrompt, userMemoriesXml]
      .filter((section) => section?.trim())
      .join('\n\n');
  }

  private async requestSafetyApproval(
    sessionId: string,
    signal: AbortSignal,
    activeSession: ActiveSession,
    question: string,
    requestedToolName: string,
    requestedToolInput: Record<string, unknown>
  ): Promise<boolean> {
    const request: PermissionRequest = {
      requestId: uuidv4(),
      toolName: 'AskUserQuestion',
      toolInput: buildSafetyQuestionInput(question, requestedToolName, requestedToolInput),
    };

    activeSession.pendingPermission = request;
    this.emit('permissionRequest', sessionId, request);

    const result = await this.waitForPermissionResponse(sessionId, request.requestId, signal);
    if (activeSession.abortController.signal.aborted || signal.aborted) {
      return false;
    }
    return isSafetyApproval(result, question);
  }

  private async enforceToolSafetyPolicy(
    sessionId: string,
    signal: AbortSignal,
    activeSession: ActiveSession,
    toolName: string,
    toolInput: Record<string, unknown>
  ): Promise<PermissionResult | null> {
    if (isDeleteOperation(toolName, toolInput)) {
      const commandPreview = toolName === 'Bash'
        ? truncateCommandPreview(extractToolCommand(toolInput))
        : '';
      const deleteDetail = commandPreview ? ` 命令: ${commandPreview}` : '';
      const deleteQuestion = `工具 "${toolName}" 将执行删除操作。根据安全策略，删除必须人工确认。是否允许本次操作？${deleteDetail}`;
      const approved = await this.requestSafetyApproval(
        sessionId,
        signal,
        activeSession,
        deleteQuestion,
        toolName,
        toolInput
      );
      if (!approved) {
        return { behavior: 'deny', message: 'Delete operation denied by user.' };
      }
    }

    return null;
  }

  private async ensureWindowsPythonRuntimeForCommand(
    sessionId: string,
    command: string
  ): Promise<{ ok: boolean; reason?: string }> {
    if (process.platform !== 'win32' || !isPythonRelatedBashCommand(command)) {
      return { ok: true };
    }

    const isPipCommand = isPythonPipBashCommand(command);
    const runtimeResult = isPipCommand
      ? await ensurePythonPipReady()
      : await ensurePythonRuntimeReady();
    if (runtimeResult.success) {
      return { ok: true };
    }

    const reason = runtimeResult.error
      || (isPipCommand ? 'Bundled Python pip environment is unavailable.' : 'Bundled Python runtime is unavailable.');
    const summary = truncateCommandPreview(command, 140);
    coworkLog('ERROR', 'python-runtime', 'Windows python command blocked: runtime unavailable', {
      sessionId,
      command: summary,
      reason,
    });
    return {
      ok: false,
      reason: isPipCommand
        ? `[python-runtime] Windows 内置 Python pip 环境不可用，已阻止执行该 pip 命令。\n原因: ${reason}\n请重装应用或联系管理员修复内置运行时。`
        : `[python-runtime] Windows 内置 Python 运行时不可用，已阻止执行该 Python 命令。\n原因: ${reason}\n请重装应用或联系管理员修复内置运行时。`,
    };
  }

  async startSession(
    sessionId: string,
    prompt: string,
    options: {
      skipInitialUserMessage?: boolean;
      skillIds?: string[];
      systemPrompt?: string;
      workspaceRoot?: string;
      confirmationMode?: 'modal' | 'text';
      imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>;
      voiceMode?: boolean;
      agentId?: string;
    } = {}
  ): Promise<void> {
    this.stoppedSessions.delete(sessionId);
    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    // Mark session as running
    this.store.updateSession(sessionId, { status: 'running' });

    let turnStartedAt = Date.now();
    if (!options.skipInitialUserMessage) {
      // Add user message with skill info and imageAttachments
      const messageMetadata: Record<string, unknown> = {};
      if (options.skillIds?.length) {
        messageMetadata.skillIds = options.skillIds;
      }
      if (options.imageAttachments?.length) {
        messageMetadata.imageAttachments = options.imageAttachments;
      }
      const userMessage = this.store.addMessage(sessionId, {
        type: 'user',
        content: prompt,
        metadata: Object.keys(messageMetadata).length > 0 ? messageMetadata : undefined,
      });
      turnStartedAt = userMessage.timestamp;
      this.emit('message', sessionId, userMessage);
    }

    // Create abort controller
    const abortController = new AbortController();
    const preferredWorkspaceRoot = options.workspaceRoot?.trim()
      ? path.resolve(options.workspaceRoot)
      : inferWorkspaceRootFromSessionCwd(session.cwd);
    const sessionCwd = this.resolveSessionCwdForExecution(sessionId, session.cwd, preferredWorkspaceRoot);

    // Store active session
    const activeSession: ActiveSession = {
      sessionId,
      claudeSessionId: session.claudeSessionId,
      workspaceRoot: options.workspaceRoot?.trim()
        ? path.resolve(options.workspaceRoot)
        : inferWorkspaceRootFromSessionCwd(sessionCwd),
      confirmationMode: options.confirmationMode ?? 'modal',
      pendingPermission: null,
      abortController,
      currentStreamingMessageId: null,
      currentStreamingContent: '',
      currentStreamingThinkingMessageId: null,
      currentStreamingThinking: '',
      currentStreamingBlockType: null,
      currentStreamingTextTruncated: false,
      currentStreamingThinkingTruncated: false,
      lastStreamingTextUpdateAt: 0,
      lastStreamingThinkingUpdateAt: 0,
      hasAssistantTextOutput: false,
      hasAssistantThinkingOutput: false,
      executionMode: 'local',
      runtime: 'agent-sdk',
      voiceMode: options.voiceMode ?? false,
      voiceTagParser: options.voiceMode ? new VoiceTagParser() : undefined,
      turnTiming: { startedAt: turnStartedAt, firstOutputAt: null },
    };
    this.activeSessions.set(sessionId, activeSession);
    if (session.cwd !== sessionCwd) {
      this.store.updateSession(sessionId, { cwd: sessionCwd });
    }

    // Load agent config if agentId is provided
    if (options.agentId && this.agentStore) {
      const agent = this.agentStore.getAgent(options.agentId);
      if (agent) {
        activeSession.agentApiConfig = {
          apiKey: agent.apiKey,
          baseURL: agent.baseURL,
          model: agent.model,
          apiType: agent.apiType,
        };
        // 注入运行时类型（agent-sdk 现状 / claude CLI / codex CLI）
        activeSession.runtime = agent.runtime ?? 'agent-sdk';
        if (agent.enabledMcpServerIds?.length) {
          activeSession.agentMcpServerIds = agent.enabledMcpServerIds;
        }
        if (!options.systemPrompt && agent.systemPrompt) {
          options.systemPrompt = agent.systemPrompt;
        }
        if (!options.skillIds?.length && agent.enabledSkillIds?.length) {
          options.skillIds = agent.enabledSkillIds;
        }
      }
    }

    const baseSystemPrompt = options.systemPrompt ?? session.systemPrompt;
    const effectiveSystemPrompt = this.composeEffectiveSystemPrompt(
      baseSystemPrompt,
      normalizeWorkspaceRoot(activeSession.workspaceRoot, sessionCwd),
      sessionCwd,
      activeSession.confirmationMode,
      this.store.getConfig().memoryEnabled,
      activeSession.voiceMode
    );

    // Run claude-code using the SDK
    try {
      const promptPrefix = this.buildPromptPrefix(activeSession.runtime);
      let effectivePrompt = promptPrefix ? `${promptPrefix}\n\n---\n\n${prompt}` : prompt;

      // If the session already has messages (restarted after stop), inject
      // conversation history so the model retains context from prior turns.
      // claude/codex runtime 用 --resume / thread/resume 恢复原生会话上下文；
      // agent-sdk 有 claudeSessionId 时同样走原生 resume——这两种情况都不拼历史
      // 进 prompt（resume 失败由 runClaudeCodeLocal 降级注入兜底）。
      const currentSession = this.store.getSession(sessionId);
      if (currentSession && currentSession.messages.length > 0
        && activeSession.runtime !== 'claude' && activeSession.runtime !== 'codex'
        && !activeSession.claudeSessionId) {
        effectivePrompt = this.injectLocalHistoryPrompt(sessionId, prompt, effectivePrompt);
      }

      await this.runClaudeCode(activeSession, effectivePrompt, sessionCwd, effectiveSystemPrompt, options.imageAttachments, prompt);
    } catch (error) {
      console.error('Cowork session error:', error);
    }
  }

  async continueSession(sessionId: string, prompt: string, options: { systemPrompt?: string; skillIds?: string[]; imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>; voiceMode?: boolean; agentId?: string } = {}): Promise<void> {
    this.stoppedSessions.delete(sessionId);
    const activeSession = this.activeSessions.get(sessionId);
    
    if (!activeSession) {
      // Check if session exists in database
      const existingSession = this.store.getSession(sessionId);
      
      if (!existingSession) {
        // Session doesn't exist in database (e.g., temporary session from renderer)
        // Create a new session with default values
        console.log(`[CoworkRunner] Session ${sessionId} not found in database, creating new session`);
        
        // Use prompt as title (truncated) or default title
        const title = prompt.split('\n')[0].slice(0, 50) || 'Cowork Session';
        
        // Create session with default cwd from config and use the provided sessionId
        const config = this.store.getConfig();
        this.store.createSession(
          title,
          config.workingDirectory || process.cwd(),
          options.systemPrompt || config.systemPrompt || '',
          config.executionMode || 'local',
          options.skillIds || [],
          sessionId,  // Pass the sessionId to ensure it's used
          options.agentId || ''
        );
        
        // Verify session was created successfully
        const createdSession = this.store.getSession(sessionId);
        if (!createdSession) {
          console.error(`[CoworkRunner] ERROR: Session ${sessionId} was not created! createSession returned but getSession still returns null`);
          
          // Try direct SQL query to debug
          const db = (this.store as any).db;
          if (db) {
            const result = db.exec('SELECT id FROM cowork_sessions WHERE id = ?', [sessionId]);
            console.log(`[CoworkRunner] Direct SQL query result:`, result);
          }
        } else {
          console.log(`[CoworkRunner] Session ${sessionId} created successfully with title: ${createdSession.title}`);
        }
      }
      
      // If not active, start a new run
      await this.startSession(sessionId, prompt, {
        skillIds: options.skillIds,
        systemPrompt: options.systemPrompt,
        imageAttachments: options.imageAttachments,
        voiceMode: options.voiceMode,
        agentId: options.agentId,
      });
      return;
    }

    // Always update voice mode from options to ensure consistency
    const newVoiceMode = options.voiceMode ?? activeSession.voiceMode ?? false;
    activeSession.voiceMode = newVoiceMode;
    if (newVoiceMode) {
      if (!activeSession.voiceTagParser) {
        activeSession.voiceTagParser = new VoiceTagParser();
      }
    } else {
      activeSession.voiceTagParser = undefined;
    }

    // 每轮重新加载 agent 配置（runtime / apiConfig / MCP），支持会话中途切换运行时或改 API 凭证。
    // 原 `!activeSession.agentApiConfig` 守卫会跳过已加载会话，导致中途切 runtime 不生效。
    if (options.agentId && this.agentStore) {
      const agent = this.agentStore.getAgent(options.agentId);
      if (agent) {
        activeSession.runtime = agent.runtime ?? 'agent-sdk';
        activeSession.agentApiConfig = {
          apiKey: agent.apiKey,
          baseURL: agent.baseURL,
          model: agent.model,
          apiType: agent.apiType,
        };
        if (agent.enabledMcpServerIds?.length) {
          activeSession.agentMcpServerIds = agent.enabledMcpServerIds;
        }
      }
    }

    // Ensure status returns to running for resumed turns on active sessions.
    this.store.updateSession(sessionId, { status: 'running' });

    // Add user message with skill info and imageAttachments
    const messageMetadata: Record<string, unknown> = {};
    if (options.skillIds?.length) {
      messageMetadata.skillIds = options.skillIds;
    }
    if (options.imageAttachments?.length) {
      messageMetadata.imageAttachments = options.imageAttachments;
    }
    const userMessage = this.store.addMessage(sessionId, {
      type: 'user',
      content: prompt,
      metadata: Object.keys(messageMetadata).length > 0 ? messageMetadata : undefined,
    });
    this.emit('message', sessionId, userMessage);
    // 新一轮开始：重置本轮计时（上一轮已在 result 事件收口落 turnSummary 统计消息）
    activeSession.turnTiming = { startedAt: userMessage.timestamp, firstOutputAt: null };

    // Continue with the existing session
    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    const sessionCwd = this.resolveSessionCwdForExecution(sessionId, session.cwd, activeSession.workspaceRoot);
    if (session.cwd !== sessionCwd) {
      this.store.updateSession(sessionId, { cwd: sessionCwd });
    }

    // Use provided systemPrompt (e.g. with updated skill routing) or fall back to session's stored one.
    // Always prepend workspace safety prompt so folder boundary rules are enforced at prompt level.
    let baseSystemPrompt = options.systemPrompt ?? session.systemPrompt;

    // On follow-up turns without new skill selection, strip the full available_skills
    // block to reduce prompt size — the skill was already routed on the first turn.
    if (!options.skillIds?.length && baseSystemPrompt?.includes('<available_skills>')) {
      baseSystemPrompt = baseSystemPrompt.replace(
        /## Skills \(mandatory\)[\s\S]*?<\/available_skills>/,
        '## Skills\nSkill already loaded for this session. Continue following its instructions.'
      );
    }

    const effectiveSystemPrompt = this.composeEffectiveSystemPrompt(
      baseSystemPrompt,
      normalizeWorkspaceRoot(activeSession.workspaceRoot, sessionCwd),
      sessionCwd,
      activeSession.confirmationMode,
      this.store.getConfig().memoryEnabled,
      activeSession.voiceMode ?? false
    );

    try {
      const promptPrefix = this.buildPromptPrefix(activeSession.runtime);
      const effectivePrompt = promptPrefix ? `${promptPrefix}\n\n---\n\n${prompt}` : prompt;
      await this.runClaudeCode(activeSession, effectivePrompt, sessionCwd, effectiveSystemPrompt, options.imageAttachments, prompt);
    } catch (error) {
      console.error('Cowork continue error:', error);
    }
  }

  stopSession(sessionId: string): void {
    this.stoppedSessions.add(sessionId);
    const activeSession = this.activeSessions.get(sessionId);
    if (activeSession) {
      activeSession.abortController.abort();
      if (activeSession.ipcBridge) {
        try {
          activeSession.ipcBridge.close();
        } catch (error) {
          console.warn('Failed to close IPC bridge:', error);
        }
        activeSession.ipcBridge = undefined;
      }
      if (activeSession.sandboxProcess) {
        try {
          activeSession.sandboxProcess.kill('SIGKILL');
        } catch (error) {
          console.warn('Failed to kill sandbox process:', error);
        }
      }
      if (activeSession.cliBackend) {
        try { activeSession.cliBackend.dispose?.(); } catch (error) {
          console.warn('Failed to dispose CLI backend:', error);
        }
        activeSession.cliBackend = undefined;
      }
      activeSession.pendingPermission = null;
      this.activeSessions.delete(sessionId);
    }
    this.clearPendingPermissions(sessionId);
    this.clearSandboxPermissions(sessionId);
    this.store.updateSession(sessionId, { status: 'idle' });
  }

  respondToPermission(requestId: string, result: PermissionResult): void {
    const sandboxPermission = this.sandboxPermissions.get(requestId);
    if (sandboxPermission) {
      // Write file-based response (used by 9p/file-mode IPC)
      try {
        fs.writeFileSync(sandboxPermission.responsePath, JSON.stringify(result));
      } catch (error) {
        console.error('Failed to write sandbox permission response:', error);
      }
      // Also send via virtio-serial bridge if available (used on Windows)
      const activeSession = this.activeSessions.get(sandboxPermission.sessionId);
      if (activeSession?.ipcBridge) {
        activeSession.ipcBridge.sendPermissionResponse(requestId, result as unknown as Record<string, unknown>);
      }
      this.sandboxPermissions.delete(requestId);
      if (activeSession) {
        activeSession.pendingPermission = null;
      }
      return;
    }

    const pending = this.pendingPermissions.get(requestId);
    if (!pending) return;

    pending.resolve(result);
    this.pendingPermissions.delete(requestId);

    const activeSession = this.activeSessions.get(pending.sessionId);
    if (activeSession) {
      activeSession.pendingPermission = null;
    }
  }

  private handleHostToolExecution(payload: Record<string, unknown>): { success: boolean; text: string } {
    const toolName = String(payload.toolName ?? payload.name ?? '');
    const rawInput = payload.toolInput ?? payload.input ?? {};
    const toolInput =
      rawInput && typeof rawInput === 'object'
        ? (rawInput as Record<string, unknown>)
        : {};

    try {
      if (toolName === 'conversation_search') {
        const text = this.runConversationSearchTool({
          query: String(toolInput.query ?? ''),
          max_results: typeof toolInput.max_results === 'number' ? toolInput.max_results : undefined,
          before: typeof toolInput.before === 'string' ? toolInput.before : undefined,
          after: typeof toolInput.after === 'string' ? toolInput.after : undefined,
        });
        return { success: true, text };
      }

      if (toolName === 'recent_chats') {
        const sortOrder = toolInput.sort_order === 'asc' || toolInput.sort_order === 'desc'
          ? toolInput.sort_order
          : undefined;
        const text = this.runRecentChatsTool({
          n: typeof toolInput.n === 'number' ? toolInput.n : undefined,
          sort_order: sortOrder,
          before: typeof toolInput.before === 'string' ? toolInput.before : undefined,
          after: typeof toolInput.after === 'string' ? toolInput.after : undefined,
        });
        return { success: true, text };
      }

      if (toolName === 'memory_user_edits') {
        const action = toolInput.action;
        if (action !== 'list' && action !== 'add' && action !== 'update' && action !== 'delete') {
          return {
            success: false,
            text: formatMemoryUserEditsResult({
              action: 'list',
              successCount: 0,
              failedCount: 1,
              changedIds: [],
              reason: 'action is required: list|add|update|delete',
            }),
          };
        }
        const result = this.runMemoryUserEditsTool({
          action,
          id: typeof toolInput.id === 'string' ? toolInput.id : undefined,
          text: typeof toolInput.text === 'string' ? toolInput.text : undefined,
          confidence: typeof toolInput.confidence === 'number' ? toolInput.confidence : undefined,
          status: toolInput.status === 'created' || toolInput.status === 'stale' || toolInput.status === 'deleted'
            ? toolInput.status
            : undefined,
          is_explicit: typeof toolInput.is_explicit === 'boolean' ? toolInput.is_explicit : undefined,
          limit: typeof toolInput.limit === 'number' ? toolInput.limit : undefined,
          query: typeof toolInput.query === 'string' ? toolInput.query : undefined,
        });
        return {
          success: !result.isError,
          text: result.text,
        };
      }

      return { success: false, text: `Unsupported host tool: ${toolName || '(empty)'}` };
    } catch (error) {
      return {
        success: false,
        text: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private writeSandboxHostToolResponse(
    activeSession: ActiveSession,
    responsesDir: string,
    requestId: string,
    payload: Record<string, unknown>
  ): void {
    const responsePath = path.join(responsesDir, `${requestId}.host-tool.json`);
    try {
      fs.writeFileSync(responsePath, JSON.stringify(payload));
    } catch (error) {
      coworkLog('WARN', 'sandbox:hostTool', 'Failed to write host tool response file', {
        requestId,
        responsePath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (activeSession.ipcBridge) {
      activeSession.ipcBridge.sendHostToolResponse(requestId, payload);
    }
  }

  private writeSandboxPermissionResponse(
    activeSession: ActiveSession,
    responsesDir: string,
    requestId: string,
    result: PermissionResult
  ): void {
    const responsePath = path.join(responsesDir, `${requestId}.json`);
    try {
      fs.writeFileSync(responsePath, JSON.stringify(result));
    } catch (error) {
      coworkLog('WARN', 'sandbox:permission', 'Failed to write permission response file', {
        requestId,
        responsePath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (activeSession.ipcBridge) {
      activeSession.ipcBridge.sendPermissionResponse(requestId, result as unknown as Record<string, unknown>);
    }
  }

  private async runClaudeCodeLocal(
    activeSession: ActiveSession,
    prompt: string,
    cwd: string,
    systemPrompt: string,
    imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>,
    rawPrompt?: string
  ): Promise<void> {
    const { sessionId, abortController } = activeSession;

    if (this.isSessionStopRequested(sessionId, activeSession)) {
      this.store.updateSession(sessionId, { status: 'idle' });
      this.clearPendingPermissions(sessionId);
      this.activeSessions.delete(sessionId);
      return;
    }

    // Reset per-turn output dedupe flags.
    activeSession.hasAssistantTextOutput = false;
    activeSession.hasAssistantThinkingOutput = false;
    activeSession.currentStreamingTextTruncated = false;
    activeSession.currentStreamingThinkingTruncated = false;
    activeSession.lastStreamingTextUpdateAt = 0;
    activeSession.lastStreamingThinkingUpdateAt = 0;

    const apiConfig = activeSession.agentApiConfig ?? getCurrentApiConfig('local');
    // CLI runtime（claude/codex）复用各自 CLI 的登录与模型配置，不需要应用侧 API 凭证；
    // 仅 agent-sdk runtime 必须有 apiConfig（SDK 经 getEnhancedEnvWithTmpdir 读 ANTHROPIC_*）。
    if (activeSession.runtime === 'agent-sdk' && !apiConfig) {
      this.handleError(sessionId, 'API configuration not found. Please configure model settings.');
      this.clearPendingPermissions(sessionId);
      this.activeSessions.delete(sessionId);
      return;
    }
    if (apiConfig) {
      coworkLog('INFO', 'runClaudeCodeLocal', 'Resolved API config', {
        apiType: apiConfig.apiType,
        baseURL: apiConfig.baseURL,
        model: apiConfig.model,
        hasApiKey: Boolean(apiConfig.apiKey),
      });
    }

    // Resolve and filter user-configured MCP servers (local mode only).
    // SDK 驱动、命令改写、注入等细节交给 AgentSdkBackend；此处只准备列表。
    let userMcpServers: McpServerSpec[] = [];
    if (this.mcpServerProvider) {
      try {
        let enabledMcpServers = this.mcpServerProvider();
        if (activeSession.agentMcpServerIds?.length) {
          enabledMcpServers = enabledMcpServers.filter((s) => activeSession.agentMcpServerIds!.includes(s.name));
        }
        userMcpServers = enabledMcpServers as McpServerSpec[];
      } catch (error) {
        coworkLog('WARN', 'runClaudeCodeLocal', `Failed to load user MCP servers: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    // 会话延续：把上一轮 claudeSessionId 传给 backend，由 CLI --resume（claude/
    // agent-sdk）/ thread/resume（codex）恢复原生会话上下文。agent-sdk 每轮新起
    // 子进程，必须每轮都传；claude/codex 在保活生命周期内复用同一子进程，resume
    // 由进程自身维护，无需再传。resume 失败（跨 cwd/跨 runtime 重启、会话文件缺失
    // 等）由下方 catch 降级为「新会话 + 历史注入」兜底。
    const backendExists = activeSession.cliBackend?.kind === activeSession.runtime;
    const keepAlive = backendExists && (activeSession.runtime === 'claude' || activeSession.runtime === 'codex');
    const resumeSessionId = !keepAlive
      ? activeSession.claudeSessionId ?? undefined
      : undefined;
    // Don't clear claudeSessionId here — it's still needed if the backend dies
    // and needs to be recreated with --resume. Let handleClaudeEvent overwrite it.

    // 应用自拉起的 claude 会话预登记（sdk/claude runtime，见 appClaudeSessions）：
    // --resume 的会话 id 派生前已知，先登记保证本轮 UserPromptSubmit hook 到达时
    // 外部 CLI 监控过滤已生效；冷启动新会话由 handleClaudeEvent 的 system/init 补登记
    if (activeSession.runtime !== 'codex' && activeSession.claudeSessionId) {
      markAppClaudeSession(activeSession.claudeSessionId);
    }

    // codex runtime 现已实现（CodexBackend，spawn codex app-server + JSON-RPC）。
    // 进程保活：cli runtime 的 backend 实例在 ActiveSession 生命周期内复用。
    // 首轮 spawn + initialize/thread.start，后续轮跳过这些握手直接发 turn。
    let backend = activeSession.cliBackend;
    const needNewBackend = !backend || backend.kind !== activeSession.runtime;
    if (needNewBackend) {
      // Runtime changed or first turn: dispose the old backend, create a new one.
      if (backend) {
        try { backend.dispose?.(); } catch { /* ignore */ }
      }
      backend = activeSession.runtime === 'claude'
        ? new ClaudeCliBackend()
        : activeSession.runtime === 'codex'
          ? new CodexBackend()
          : new AgentSdkBackend({
            buildMemoryTools: (tool: any) => this.buildClaudeMemoryTools(tool),
          });
      activeSession.cliBackend = backend;
    }

    // 单轮执行（backend 事件循环 + 收尾）：抽成内部函数，resume 失败降级时
    // 以不同 prompt / 不带 resume 复用同一函数重跑。
    const runTurn = async (turnPrompt: string, turnResumeSessionId?: string): Promise<void> => {
      for await (const event of backend.execute({
        sessionId,
        cwd,
        systemPrompt,
        prompt: turnPrompt,
        imageAttachments,
        apiConfig: apiConfig ?? undefined,
        resumeSessionId: turnResumeSessionId,
        abortController,
        mcpServers: userMcpServers,
        canUseTool: (toolName: string, input: unknown, signal: AbortSignal) =>
          this.canUseToolForClaude(sessionId, activeSession, toolName, input, signal),
        isStopRequested: () => this.isSessionStopRequested(sessionId, activeSession),
        addSystemMessage: (content: string) => this.addSystemMessage(sessionId, content),
      })) {
        if (this.isSessionStopRequested(sessionId, activeSession)) {
          break;
        }
        await this.handleClaudeEvent(sessionId, event);
      }

      if (this.stoppedSessions.has(sessionId)) {
        this.store.updateSession(sessionId, { status: 'idle' });
        return;
      }

      // Ensure any remaining streaming content is saved to database
      this.finalizeStreamingContent(activeSession);

      const session = this.store.getSession(sessionId);
      if (session?.status !== 'error') {
        this.store.updateSession(sessionId, { status: 'completed' });
        this.applyTurnMemoryUpdatesForSession(sessionId);
        this.emit('complete', sessionId, activeSession.claudeSessionId);
      }
    };

    // 错误收口（降级重跑也失败时共用）：落日志 + 会话错误态 + 上抛
    const failTurn = (error: unknown): never => {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      coworkLog('ERROR', 'runClaudeCodeLocal', 'Claude Code process failed', {
        errorMessage,
        errorStack: error instanceof Error ? error.stack : undefined,
      });
      this.handleError(sessionId, errorMessage);
      throw error;
    };

    try {
      await runTurn(prompt, resumeSessionId);
    } catch (error) {
      if (this.stoppedSessions.has(sessionId)) {
        this.store.updateSession(sessionId, { status: 'idle' });
        return;
      }
      // agent-sdk resume 失败降级（跨 cwd/跨 runtime 重启、会话文件缺失，CLI 报
      // "No conversation found"）：放弃 resume，改走「新会话 + 历史注入」重跑一次，
      // 对话不中断、上下文不丢（与 startSession 无会话 id 场景同款注入路径）。
      const resumeFailed = Boolean(resumeSessionId)
        && activeSession.runtime === 'agent-sdk'
        && !abortController.signal.aborted
        && error instanceof Error
        && /no conversation found/i.test(error.message);
      if (resumeFailed) {
        coworkLog('WARN', 'runClaudeCodeLocal', 'Resume failed, falling back to fresh session with injected history', {
          sessionId,
          resumeSessionId,
        });
        activeSession.claudeSessionId = null; // 本轮降级为新会话；init/result 事件会回写新 id
        try {
          await runTurn(this.injectLocalHistoryPrompt(sessionId, rawPrompt ?? prompt, prompt), undefined);
          return;
        } catch (fallbackError) {
          failTurn(fallbackError);
        }
      }
      failTurn(error);
    } finally {
      this.clearPendingPermissions(sessionId);
      // For CLI runtimes: keep the ActiveSession alive so the kept-alive backend
      // survives across turns. Only reset the per-turn abort controller. If the
      // session was stopped, the ActiveSession was already removed — skip reset.
      const currentSession = this.activeSessions.get(sessionId);
      if (currentSession && !this.stoppedSessions.has(sessionId)) {
        currentSession.abortController = new AbortController();
      }
    }
  }

  // Memory tools for the in-process Claude SDK MCP server. Moved verbatim from the
  // former inline construction in runClaudeCodeLocal; handlers stay bound to this runner.
  private buildClaudeMemoryTools(tool: any): any[] {
    const config = this.store.getConfig();
    const memoryTools: any[] = [
      tool(
        'conversation_search',
        'Search prior conversations by query and return Claude-style <chat> blocks.',
        {
          query: z.string().min(1),
          max_results: z.number().int().min(1).max(10).optional(),
          before: z.string().optional(),
          after: z.string().optional(),
        },
        async (args: {
          query: string;
          max_results?: number;
          before?: string;
          after?: string;
        }) => {
          const text = this.runConversationSearchTool(args);
          return {
            content: [
              {
                type: 'text',
                text,
              },
            ],
          } as any;
        }
      ),
      tool(
        'recent_chats',
        'List recent chats and return Claude-style <chat> blocks.',
        {
          n: z.number().int().min(1).max(20).optional(),
          sort_order: z.enum(['asc', 'desc']).optional(),
          before: z.string().optional(),
          after: z.string().optional(),
        },
        async (args: {
          n?: number;
          sort_order?: 'asc' | 'desc';
          before?: string;
          after?: string;
        }) => {
          const text = this.runRecentChatsTool(args);
          return {
            content: [{ type: 'text', text }],
          } as any;
        }
      ),
    ];
    if (config.memoryEnabled) {
      memoryTools.push(
        tool(
          'memory_user_edits',
          'Manage user memories. action=list|add|update|delete.',
          {
            action: z.enum(['list', 'add', 'update', 'delete']),
            id: z.string().optional(),
            text: z.string().optional(),
            confidence: z.number().min(0).max(1).optional(),
            status: z.enum(['created', 'stale', 'deleted']).optional(),
            is_explicit: z.boolean().optional(),
            limit: z.number().int().min(1).max(200).optional(),
            query: z.string().optional(),
          },
          async (args: {
            action: 'list' | 'add' | 'update' | 'delete';
            id?: string;
            text?: string;
            confidence?: number;
            status?: 'created' | 'stale' | 'deleted';
            is_explicit?: boolean;
            limit?: number;
            query?: string;
          }) => {
            try {
              const result = this.runMemoryUserEditsTool(args);
              return {
                content: [{
                  type: 'text',
                  text: result.text,
                }],
                isError: result.isError,
              } as any;
            } catch (error) {
              return {
                content: [{
                  type: 'text',
                  text: formatMemoryUserEditsResult({
                    action: args.action,
                    successCount: 0,
                    failedCount: 1,
                    changedIds: [],
                    reason: error instanceof Error ? error.message : String(error),
                  }),
                }],
                isError: true,
              } as any;
            }
          }
        )
      );
    }
    return memoryTools;
  }

  // Permission gate for the Claude SDK's canUseTool. Moved verbatim from the former
  // inline closure in runClaudeCodeLocal's options object.
  private async canUseToolForClaude(
    sessionId: string,
    activeSession: ActiveSession,
    toolName: string,
    toolInput: unknown,
    signal: AbortSignal,
  ): Promise<PermissionResult> {
    const { abortController } = activeSession;
    if (abortController.signal.aborted || signal.aborted) {
      return { behavior: 'deny', message: 'Session aborted' };
    }

    const resolvedName = String(toolName ?? 'unknown');
    const resolvedInput =
      toolInput && typeof toolInput === 'object'
        ? (toolInput as Record<string, unknown>)
        : { value: toolInput };

    if (resolvedName === 'Bash') {
      const command = extractToolCommand(resolvedInput);
      const pythonRuntimeCheck = await this.ensureWindowsPythonRuntimeForCommand(sessionId, command);
      if (!pythonRuntimeCheck.ok) {
        const reason = pythonRuntimeCheck.reason || 'Python runtime unavailable.';
        this.addSystemMessage(sessionId, reason);
        return {
          behavior: 'deny',
          message: reason,
        };
      }
    }

    if (resolvedName !== 'AskUserQuestion') {
      const policyResult = await this.enforceToolSafetyPolicy(
        sessionId,
        signal,
        activeSession,
        resolvedName,
        resolvedInput
      );
      if (policyResult) {
        return policyResult;
      }
    }

    if (resolvedName !== 'AskUserQuestion') {
      return { behavior: 'allow', updatedInput: resolvedInput };
    }

    const request: PermissionRequest = {
      requestId: uuidv4(),
      toolName: resolvedName,
      toolInput: sanitizeToolPayload(resolvedInput) as Record<string, unknown>,
    };

    activeSession.pendingPermission = request;
    this.emit('permissionRequest', sessionId, request);

    const result = await this.waitForPermissionResponse(sessionId, request.requestId, signal);
    if (abortController.signal.aborted || signal.aborted) {
      return { behavior: 'deny', message: 'Session aborted' };
    }

    if (result.behavior === 'deny') {
      return result.message
        ? result
        : { behavior: 'deny', message: 'Permission denied' };
    }

    const updatedInput = result.updatedInput ?? resolvedInput;
    const hasAnswers = updatedInput && typeof updatedInput === 'object' && 'answers' in updatedInput;
    if (!hasAnswers) {
      return { behavior: 'deny', message: 'No answers provided' };
    }

    return { behavior: 'allow', updatedInput };
  }

  private async runClaudeCode(
    activeSession: ActiveSession,
    prompt: string,
    cwd: string,
    systemPrompt: string,
    imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>,
    rawPrompt?: string
  ): Promise<void> {
    const { sessionId } = activeSession;
    if (this.isSessionStopRequested(sessionId, activeSession)) {
      this.store.updateSession(sessionId, { status: 'idle' });
      this.clearPendingPermissions(sessionId);
      this.activeSessions.delete(sessionId);
      return;
    }
    const config = this.store.getConfig();
    let executionMode: CoworkExecutionMode = config.executionMode || 'local';
    // CLI runtime（claude/codex）仅支持 local；sandbox 模式静默降级为 local 并提示。
    if (activeSession.runtime !== 'agent-sdk' && executionMode !== 'local') {
      this.addSystemMessage(
        sessionId,
        `当前 runtime（${activeSession.runtime}）仅支持本地执行模式，已从 ${executionMode} 降级为 local。`,
      );
      executionMode = 'local';
    }
    const resolvedCwd = path.resolve(cwd);

    if (!fs.existsSync(resolvedCwd)) {
      this.handleError(sessionId, `Working directory does not exist: ${resolvedCwd}`);
      this.clearPendingPermissions(sessionId);
      this.activeSessions.delete(sessionId);
      return;
    }

    const shouldPrepareSandboxPrompt = executionMode !== 'local' || activeSession.executionMode === 'sandbox';
    let effectivePrompt = augmentPromptWithReferencedWorkspaceFiles(prompt, resolvedCwd);
    let unresolvedSandboxAttachments: string[] = [];
    if (shouldPrepareSandboxPrompt) {
      const prepared = preparePromptForSandbox(effectivePrompt, resolvedCwd, sessionId);
      effectivePrompt = prepared.prompt;
      unresolvedSandboxAttachments = prepared.unresolved;
    }

    const outsideAttachments = Array.from(new Set([
      ...findAttachmentsOutsideCwd(effectivePrompt, resolvedCwd),
      ...unresolvedSandboxAttachments,
    ]));
    const hasActiveSandboxVm = (
      activeSession.executionMode === 'sandbox'
      && activeSession.sandboxProcess
      && !activeSession.sandboxProcess.killed
      && activeSession.ipcBridge
    );
    if (outsideAttachments.length > 0 && (executionMode !== 'local' || hasActiveSandboxVm)) {
      const detail = outsideAttachments.join(', ');
      if (executionMode === 'sandbox' || hasActiveSandboxVm) {
        this.handleError(
          sessionId,
          `Attachment paths outside working directory are not available in sandbox mode: ${detail}`
        );
        this.clearPendingPermissions(sessionId);
        this.activeSessions.delete(sessionId);
        return;
      }

      this.addSystemMessage(
        sessionId,
        `Attachments outside the working directory are not available in the Sandbox VM. Falling back to local execution.`
      );
      activeSession.executionMode = 'local';
      this.store.updateSession(sessionId, { executionMode: 'local' });
      await this.runClaudeCodeLocal(activeSession, effectivePrompt, resolvedCwd, systemPrompt, imageAttachments, rawPrompt);
      return;
    }

    // If there's already a running sandbox VM with IPC bridge, send a
    // continuation request to the same VM instead of spawning a new one.
    if (hasActiveSandboxVm) {
      await this.continueSandboxTurn(activeSession, effectivePrompt, resolvedCwd, systemPrompt, imageAttachments);
      return;
    }

    if (executionMode === 'local') {
      activeSession.executionMode = 'local';
      this.store.updateSession(sessionId, { executionMode: 'local' });
      await this.runClaudeCodeLocal(activeSession, effectivePrompt, resolvedCwd, systemPrompt, imageAttachments, rawPrompt);
      return;
    }

    const sandboxReady = executionMode === 'auto'
      ? getSandboxRuntimeInfoIfReady()
      : await ensureSandboxReady();
    if (!sandboxReady.ok) {
      const errorMessage = 'error' in sandboxReady ? sandboxReady.error : 'Sandbox VM unavailable.';
      coworkLog('WARN', 'runClaudeCode', 'Sandbox not ready', { errorMessage, executionMode });
      if (executionMode === 'sandbox') {
        this.handleError(sessionId, errorMessage);
        this.clearPendingPermissions(sessionId);
        this.activeSessions.delete(sessionId);
        return;
      }

      if (executionMode !== 'auto') {
        this.addSystemMessage(
          sessionId,
          this.getSandboxUnavailableFallbackNotice(errorMessage)
        );
      }
      activeSession.executionMode = 'local';
      this.store.updateSession(sessionId, { executionMode: 'local' });
      await this.runClaudeCodeLocal(activeSession, effectivePrompt, resolvedCwd, systemPrompt, imageAttachments, rawPrompt);
      return;
    }

    try {
      const sandboxPrompt = this.injectSandboxHistoryPrompt(sessionId, prompt, effectivePrompt);
      activeSession.executionMode = 'sandbox';
      this.store.updateSession(sessionId, { executionMode: 'sandbox' });
      coworkLog('INFO', 'runClaudeCode', 'Starting sandbox execution', {
        sessionId,
        runtimeBinary: sandboxReady.runtimeInfo.runtimeBinary,
        imagePath: sandboxReady.runtimeInfo.imagePath,
        platform: sandboxReady.runtimeInfo.platform,
        arch: sandboxReady.runtimeInfo.arch,
      });
      await this.runClaudeCodeInSandbox(activeSession, sandboxPrompt, resolvedCwd, systemPrompt, sandboxReady.runtimeInfo, imageAttachments);
      // If the sandbox VM is still alive, keep the activeSession for multi-turn continuation.
      // Otherwise (VM exited), clean up.
      if (!activeSession.sandboxProcess || activeSession.sandboxProcess.killed) {
        this.activeSessions.delete(sessionId);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown sandbox error';
      if (executionMode === 'sandbox') {
        this.handleError(sessionId, message);
        this.activeSessions.delete(sessionId);
        return;
      }

      this.addSystemMessage(
        sessionId,
        `Sandbox VM execution failed. Falling back to local execution. (${message})`
      );
      activeSession.executionMode = 'local';
      this.store.updateSession(sessionId, { executionMode: 'local' });
      this.activeSessions.set(sessionId, activeSession);
      await this.runClaudeCodeLocal(activeSession, effectivePrompt, resolvedCwd, systemPrompt, imageAttachments);
    }
  }

  private async runClaudeCodeInSandbox(
    activeSession: ActiveSession,
    prompt: string,
    cwd: string,
    systemPrompt: string,
    runtimeInfo: SandboxRuntimeInfo,
    imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>
  ): Promise<void> {
    const { sessionId, abortController } = activeSession;

    if (this.isSessionStopRequested(sessionId, activeSession)) {
      this.store.updateSession(sessionId, { status: 'idle' });
      this.clearPendingPermissions(sessionId);
      this.activeSessions.delete(sessionId);
      return;
    }

    const apiConfig = activeSession.agentApiConfig ?? getCurrentApiConfig('sandbox');
    if (!apiConfig) {
      this.handleError(sessionId, 'API configuration not found. Please configure model settings.');
      this.clearPendingPermissions(sessionId);
      this.activeSessions.delete(sessionId);
      return;
    }

    const paths = ensureCoworkSandboxDirs(sessionId);
    const cwdMapping = resolveSandboxCwd(cwd);
    const env = await getEnhancedEnv('sandbox');
    const hostSkillsRoots = collectHostSkillsRoots(env, cwdMapping, systemPrompt);
    const sandboxSkills = resolveSandboxSkillsConfig(hostSkillsRoots, runtimeInfo.platform);
    const sandboxEnv = buildSandboxEnv(env, sandboxSkills.guestSkillsRoot);
    coworkLog('INFO', 'runSandbox', 'Resolved sandbox API endpoint', {
      sessionId,
      anthropicBaseUrl: summarizeEndpointForLog(sandboxEnv.ANTHROPIC_BASE_URL),
      anthropicModel: sandboxEnv.ANTHROPIC_MODEL ?? null,
      httpProxy: summarizeEndpointForLog(sandboxEnv.HTTP_PROXY ?? sandboxEnv.http_proxy),
      noProxy: sandboxEnv.NO_PROXY ?? sandboxEnv.no_proxy ?? null,
      directHostRouting: !(sandboxEnv.HTTP_PROXY || sandboxEnv.http_proxy),
    });
    const sandboxSystemPrompt = enforceSandboxWorkspacePrompt(systemPrompt, cwdMapping.guestPath);
    const resolvedSystemPrompt = resolveAutoRoutingForSandbox(sandboxSystemPrompt, {
      guestSkillsRoot: sandboxSkills.guestSkillsRoot,
      hostSkillsRoots: hostSkillsRoots,
      hostSkillsRootMounts: sandboxSkills.rootMounts,
    });
    activeSession.sandboxSkillsGuestPath = sandboxSkills.guestSkillsRoot ?? undefined;
    activeSession.sandboxSkillMounts = Object.keys(sandboxSkills.skillMounts).length > 0
      ? sandboxSkills.skillMounts
      : undefined;
    activeSession.sandboxSkillRootMounts = sandboxSkills.rootMounts.length > 0
      ? sandboxSkills.rootMounts
      : undefined;

    const mounts: Record<string, { tag: string; guestPath: string }> = {
      work: {
        tag: cwdMapping.mountTag,
        guestPath: cwdMapping.guestPath,
      },
      ipc: {
        tag: 'ipc',
        guestPath: '/workspace/ipc',
      },
      ...sandboxSkills.skillMounts,
    };

    const input: Record<string, unknown> = {
      prompt,
      cwd: cwdMapping.guestPath,
      workspaceRoot: cwdMapping.guestPath,
      hostWorkspaceRoot: cwdMapping.hostPath,
      memoryEnabled: this.store.getConfig().memoryEnabled,
      confirmationMode: activeSession.confirmationMode,
      env: sandboxEnv,
      mounts,
    };

    if (imageAttachments && imageAttachments.length > 0) {
      input.imageAttachments = imageAttachments;
    }

    // NOTE: Do NOT pass activeSession.claudeSessionId here.  This method always
    // starts a fresh VM, so any previous SDK session ID (e.g. from a prior app
    // run stored in the DB) is unreachable by the new VM process.  Continuation
    // within the same running VM is handled by continueSandboxTurn() instead.
    // Clear the stale value so the new SDK session's ID will replace it.
    activeSession.claudeSessionId = null;

    if (resolvedSystemPrompt) {
      input.systemPrompt = resolvedSystemPrompt;
    }

    let currentChild: ChildProcessByStdio<null, Readable, Readable> | undefined;

    const isHvfDenied = (message: string) => message.includes('HV_DENIED');
    const isWhpxFailed = (message: string) =>
      /WHPX|whpx/.test(message) && /fail|error|not.*support|unavailable/i.test(message);
    const isMemoryAllocationFailed = (message: string) =>
      message.includes('cannot set up guest memory');

    const runOnce = async (
      accelOverride?: string | null,
      launcherOverride?: 'direct' | 'launchctl',
      memoryMb?: number,
    ): Promise<{ status: 'ok' } | { status: 'error'; message: string; hvfDenied: boolean; memoryFailed: boolean }> => {
      if (this.isSessionStopRequested(sessionId, activeSession)) {
        this.store.updateSession(sessionId, { status: 'idle' });
        return { status: 'ok' };
      }
      const startTime = Date.now();
      const accelMode = accelOverride ?? (process.platform === 'darwin' ? 'hvf' : process.platform === 'win32' ? 'whpx' : 'default');
      console.log(`Starting sandbox VM with acceleration: ${accelMode}, launcher: ${launcherOverride ?? 'direct'}, memory: ${memoryMb ?? 4096}MB`);

      // Remove stale serial.log from previous attempt to avoid Windows file-lock conflicts
      const serialLogPath = path.join(paths.ipcDir, 'serial.log');
      try {
        fs.unlinkSync(serialLogPath);
        coworkLog('INFO', 'runSandbox', 'Removed stale serial.log');
      } catch (e) {
        // File may not exist (first attempt) or still locked (process not yet exited)
        const code = e && typeof e === 'object' && 'code' in e ? (e as { code: string }).code : '';
        if (code && code !== 'ENOENT') {
          coworkLog('WARN', 'runSandbox', `Failed to remove serial.log: ${code}`, {
            serialLogPath,
          });
        }
      }

      // On Windows, allocate a TCP port for virtio-serial IPC bridge
      let ipcPort: number | undefined;
      if (runtimeInfo.platform === 'win32') {
        try {
          ipcPort = await findFreePort();
          console.log(`Allocated IPC port ${ipcPort} for virtio-serial bridge`);
        } catch (error) {
          const message = `Failed to allocate IPC port: ${error instanceof Error ? error.message : String(error)}`;
          return { status: 'error', message, hvfDenied: false, memoryFailed: false };
        }
      }

      let child: ChildProcessByStdio<null, Readable, Readable>;
      try {
        child = spawnCoworkSandboxVm({
          runtime: runtimeInfo,
          ipcDir: paths.ipcDir,
          cwdMapping,
          extraMounts: sandboxSkills.extraMounts,
          accelOverride,
          launcher: launcherOverride,
          ipcPort,
          memoryMb,
        });
      } catch (error) {
        const message = formatSandboxSpawnError(error, runtimeInfo);
        return { status: 'error', message, hvfDenied: isHvfDenied(message), memoryFailed: false };
      }

      console.log(`Sandbox VM spawned in ${Date.now() - startTime}ms`);
      currentChild = child;
      activeSession.sandboxProcess = child;
      activeSession.sandboxIpcDir = paths.ipcDir;

      if (this.isSessionStopRequested(sessionId, activeSession)) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore kill race
        }
        return { status: 'ok' };
      }

      let stderrBuffer = '';

      coworkLog('INFO', 'runSandbox', 'Sandbox VM spawned', {
        sessionId,
        runtimeBinary: runtimeInfo.runtimeBinary,
        imagePath: runtimeInfo.imagePath,
        platform: runtimeInfo.platform,
        arch: runtimeInfo.arch,
        ipcPort: ipcPort ?? null,
        ipcDir: paths.ipcDir,
        accelMode,
        launcher: launcherOverride ?? 'direct',
        pid: child.pid,
      });

      const handleLine = async (line: string) => {
        if (this.isSessionStopRequested(sessionId, activeSession)) {
          return;
        }
        const trimmed = line.trim();
        if (!trimmed) return;

        let payload: Record<string, unknown> | null = null;
        try {
          payload = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }

        const messageType = String(payload.type ?? '');
        if (messageType === 'sdk_event' && payload.event) {
          await this.handleClaudeEvent(sessionId, payload.event);
          return;
        }

        if (messageType === 'host_tool_request') {
          const requestId = String(payload.requestId ?? '');
          if (!requestId) return;

          const result = this.handleHostToolExecution(payload);
          this.writeSandboxHostToolResponse(activeSession, paths.responsesDir, requestId, {
            type: 'host_tool_response',
            requestId,
            success: result.success,
            text: result.text,
            error: result.success ? undefined : result.text,
          });
          return;
        }

        if (messageType === 'permission_request') {
          const requestId = String(payload.requestId ?? '');
          if (!requestId) return;

          const toolName = String(payload.toolName ?? 'AskUserQuestion');
          const toolInputRaw = payload.toolInput;
          const toolInput =
            toolInputRaw && typeof toolInputRaw === 'object'
              ? (toolInputRaw as Record<string, unknown>)
              : {};


          const responsePath = path.join(paths.responsesDir, `${requestId}.json`);
          this.sandboxPermissions.set(requestId, { sessionId, responsePath });

          const request: PermissionRequest = {
            requestId,
            toolName,
            toolInput: sanitizeToolPayload(toolInput) as Record<string, unknown>,
          };

          activeSession.pendingPermission = request;
          this.emit('permissionRequest', sessionId, request);
        }
      };

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString();
        stderrBuffer += text;
        if (stderrBuffer.length > 10000) {
          stderrBuffer = stderrBuffer.slice(-10000);
        }
        // Log QEMU stderr in real-time for diagnostics
        coworkLog('WARN', 'QEMUStderr', text.trim());
      });
      // Drain stdout to avoid backpressure blocking the VM process.
      child.stdout.on('data', () => {});

      const streamAbort = new AbortController();
      let streamPromise: Promise<void> | null = null;

      try {
        // On Windows, connect the virtio-serial bridge BEFORE waiting for VM ready,
        // because the bridge receives heartbeat messages and writes them to the local
        // file that waitForVmReady polls.
        if (ipcPort && runtimeInfo.platform === 'win32') {
          const bridge = new VirtioSerialBridge(paths.ipcDir, cwdMapping.hostPath);
          try {
            await bridge.connect(ipcPort);
            activeSession.ipcBridge = bridge;
            coworkLog('INFO', 'runSandbox', `IPC bridge connected on port ${ipcPort}`);
            console.log(`IPC bridge connected on port ${ipcPort}`);
          } catch (error) {
            bridge.close();
            // Kill the QEMU process to release serial.log file lock before retry
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
            // Check if QEMU stderr reveals acceleration or memory failure
            const stderrSnippet = stderrBuffer.trim();
            const accelFailed = isHvfDenied(stderrSnippet) || isWhpxFailed(stderrSnippet);
            const memFailed = isMemoryAllocationFailed(stderrSnippet);
            let message = `Failed to connect IPC bridge: ${error instanceof Error ? error.message : String(error)}`;
            if (stderrSnippet) {
              message += `\nQEMU stderr: ${stderrSnippet.slice(-1000)}`;
            }
            coworkLog('ERROR', 'runSandbox', 'IPC bridge connection failed', {
              port: ipcPort,
              errorMessage: error instanceof Error ? error.message : String(error),
              qemuStderr: stderrSnippet.slice(-2000) || '(empty)',
              accelFailed,
              memoryFailed: memFailed,
              processExited: child.killed || !child.pid,
            });
            return { status: 'error', message, hvfDenied: accelFailed, memoryFailed: memFailed };
          }
        }

        // Wait for the VM to be ready before sending requests.
        // Windows TCG can be significantly slower than hardware acceleration.
        const vmReadyTimeoutOverride = Number.parseInt(
          process.env.COWORK_SANDBOX_VM_READY_TIMEOUT_MS ?? '',
          10
        );
        const defaultVmReadyTimeout =
          runtimeInfo.platform === 'win32' && accelMode === 'tcg'
            ? 300000
            : 180000;
        const vmReadyTimeoutMs =
          Number.isFinite(vmReadyTimeoutOverride) && vmReadyTimeoutOverride > 0
            ? vmReadyTimeoutOverride
            : defaultVmReadyTimeout;

        coworkLog('INFO', 'runSandbox', 'Waiting for VM heartbeat', {
          timeoutMs: vmReadyTimeoutMs,
          accelMode,
          platform: runtimeInfo.platform,
        });

        const vmReady = await waitForVmReady(paths.ipcDir, child, vmReadyTimeoutMs, {
          platform: runtimeInfo.platform,
          accelMode,
        });
        if (!vmReady) {
          const stderrSnippet = stderrBuffer.trim();
          let message = 'VM failed to become ready';
          if (stderrSnippet) {
            message += `\nQEMU stderr: ${stderrSnippet.slice(-1000)}`;
          }
          // Check serial.log for additional boot diagnostics
          try {
            const serialLog = fs.readFileSync(path.join(paths.ipcDir, 'serial.log'), 'utf8').trim();
            if (serialLog) {
              message += `\nSerial log (last 1500 chars): ${serialLog.slice(-1500)}`;
            }
          } catch { /* serial log may not exist */ }
          const accelFailed = isHvfDenied(stderrSnippet) || isWhpxFailed(stderrSnippet);
          const memFailed = isMemoryAllocationFailed(stderrSnippet);
          coworkLog('ERROR', 'runSandbox', 'VM failed to become ready', {
            elapsed: Date.now() - startTime,
            qemuStderr: stderrSnippet.slice(-2000) || '(empty)',
            accelFailed,
            memoryFailed: memFailed,
          });
          // Kill the QEMU process and close IPC bridge to release serial.log file lock before retry
          try { child.kill('SIGKILL'); } catch { /* ignore */ }
          if (activeSession.ipcBridge) {
            try { activeSession.ipcBridge.close(); } catch { /* ignore */ }
            activeSession.ipcBridge = undefined;
          }
          return { status: 'error', message, hvfDenied: accelFailed, memoryFailed: memFailed };
        }

        if (this.isSessionStopRequested(sessionId, activeSession)) {
          return { status: 'ok' };
        }

        // On Windows (serial mode), push skill files into the sandbox
        // since 9p filesystem sharing is not available.
        if (activeSession.ipcBridge && sandboxSkills.guestSkillsRoot && sandboxSkills.skillEntries.length > 0) {
          coworkLog('INFO', 'runSandbox', 'Preparing to push skill files via serial bridge', {
            guestSkillsRoot: sandboxSkills.guestSkillsRoot,
            skillCount: sandboxSkills.skillEntries.length,
          });
          try {
            let pushedFileCount = 0;
            let pushedSkillCount = 0;
            for (const skillEntry of sandboxSkills.skillEntries) {
              if (!fs.existsSync(skillEntry.hostPath)) {
                coworkLog('WARN', 'runSandbox', 'Skill directory does not exist, skip push', {
                  skillId: skillEntry.skillId,
                  hostPath: skillEntry.hostPath,
                });
                continue;
              }

              const skillFiles = collectSkillFilesForSandbox(skillEntry.hostPath);
              for (const file of skillFiles) {
                activeSession.ipcBridge.pushFile(skillEntry.guestPath, file.path, file.data);
              }
              pushedSkillCount += 1;
              pushedFileCount += skillFiles.length;
              coworkLog('INFO', 'runSandbox', 'Pushed skill files to sandbox', {
                skillId: skillEntry.skillId,
                hostPath: skillEntry.hostPath,
                guestPath: skillEntry.guestPath,
                fileCount: skillFiles.length,
              });
            }
            coworkLog('INFO', 'runSandbox', 'Finished pushing skill files to sandbox via serial bridge', {
              pushedSkillCount,
              pushedFileCount,
            });
          } catch (error) {
            coworkLog('ERROR', 'runSandbox', 'Failed to push skill files to sandbox', {
              error: error instanceof Error ? error.message : String(error),
            });
          }
        } else if (activeSession.ipcBridge) {
          coworkLog('INFO', 'runSandbox', 'No sandbox skills to push via serial bridge', {
            hostSkillsRoots: hostSkillsRoots.join(', '),
          });
        } else {
          coworkLog('INFO', 'runSandbox', 'No IPC bridge (9p mode), skill files shared via virtfs mounts', {
            skillCount: sandboxSkills.skillEntries.length,
            skillPaths: sandboxSkills.skillEntries.map((entry) => entry.hostPath).join(', '),
          });
        }

        // On Windows (serial mode), push staged attachment files into the sandbox
        if (activeSession.ipcBridge) {
          pushStagedAttachmentsToSandbox(activeSession.ipcBridge, cwd, sessionId);
        }

        const { requestId, streamPath } = buildSandboxRequest(paths, input);
        streamPromise = readSandboxStream(streamPath, handleLine, streamAbort.signal);

        // On Windows, send the request via virtio-serial bridge instead of file
        if (activeSession.ipcBridge) {
          activeSession.ipcBridge.sendRequest(requestId, input);
          console.log(`Sandbox request ${requestId} sent via virtio-serial bridge`);
        }

        return await new Promise((resolve) => {
          // Allow the result event handler to resolve this turn without killing the VM
          activeSession.sandboxTurnResolve = resolve;

          child.on('error', (error) => {
            activeSession.sandboxTurnResolve = undefined;
            activeSession.sandboxProcess = undefined;
            activeSession.sandboxIpcDir = undefined;
            const message = formatSandboxSpawnError(error, runtimeInfo);
            resolve({ status: 'error', message, hvfDenied: isHvfDenied(message), memoryFailed: isMemoryAllocationFailed(message) });
          });

          child.on('close', (code) => {
            activeSession.sandboxProcess = undefined;
            activeSession.sandboxIpcDir = undefined;

            // If already resolved by result event, just clean up — don't resolve again
            if (!activeSession.sandboxTurnResolve) {
              return;
            }
            activeSession.sandboxTurnResolve = undefined;

            if (this.isSessionStopRequested(sessionId, activeSession)) {
              this.store.updateSession(sessionId, { status: 'idle' });
              resolve({ status: 'ok' });
              return;
            }

            this.finalizeStreamingContent(activeSession);

            if (code !== 0) {
              const message = stderrBuffer.trim() || `Sandbox VM exited with code ${code}`;
              resolve({ status: 'error', message, hvfDenied: isHvfDenied(message), memoryFailed: isMemoryAllocationFailed(message) });
              return;
            }

            // Only update status if not already completed (may have been set by result event)
            const session = this.store.getSession(sessionId);
            if (session?.status !== 'error' && session?.status !== 'completed') {
              this.store.updateSession(sessionId, { status: 'completed' });
              this.applyTurnMemoryUpdatesForSession(sessionId);
              this.emit('complete', sessionId, activeSession.claudeSessionId);
            }
            resolve({ status: 'ok' });
          });
        });
      } finally {
        streamAbort.abort();
        if (streamPromise) {
          try {
            await streamPromise;
          } catch (error) {
            console.warn('Sandbox stream reader error:', error);
          }
        }

        // If the VM is still alive (turn completed via result event), keep it
        // running for potential multi-turn continuation.
        const vmStillAlive = activeSession.sandboxProcess && !activeSession.sandboxProcess.killed;
        if (vmStillAlive) {
          // Only clear turn-specific state, keep VM and bridge alive
          this.clearSandboxPermissions(sessionId);
          this.clearPendingPermissions(sessionId);
          activeSession.pendingPermission = null;
        } else {
          // VM exited or errored — full cleanup
          if (child && !child.killed) {
            try {
              child.kill('SIGTERM');
              // Give it a moment to terminate gracefully, then force kill
              setTimeout(() => {
                if (!child.killed) {
                  child.kill('SIGKILL');
                }
              }, 1000);
            } catch (error) {
              console.warn('Failed to kill sandbox process in cleanup:', error);
            }
          }
          this.clearSandboxPermissions(sessionId);
          this.clearPendingPermissions(sessionId);
          activeSession.pendingPermission = null;
          // Close virtio-serial bridge if active
          if (activeSession.ipcBridge) {
            try {
              activeSession.ipcBridge.close();
            } catch (error) {
              console.warn('Failed to close IPC bridge in cleanup:', error);
            }
            activeSession.ipcBridge = undefined;
          }
        }
      }
    };

    abortController.signal.addEventListener('abort', () => {
      if (!currentChild) return;
      try {
        currentChild.kill('SIGKILL');
      } catch (error) {
        console.warn('Failed to kill sandbox process on abort:', error);
      }
    }, { once: true });

    let accelOverride: string | null | undefined;
    let launcherOverride: 'direct' | 'launchctl' | undefined;
    let memoryMb: number | undefined;
    const MEMORY_FALLBACK_STEPS = [2048, 1024];
    let memoryFallbackIndex = 0;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      // Wait briefly between retries for the previous QEMU process to fully exit
      // and release file locks (especially serial.log on Windows)
      if (attempt > 0) {
        await new Promise(r => setTimeout(r, 1000));
      }
      coworkLog('INFO', 'runSandbox', `Sandbox attempt ${attempt + 1}/5`, {
        accelOverride: accelOverride ?? 'default',
        launcher: launcherOverride ?? 'direct',
        memoryMb: memoryMb ?? 4096,
      });
      const result = await runOnce(accelOverride, launcherOverride, memoryMb);
      if (result.status === 'ok') {
        return;
      }

      coworkLog('WARN', 'runSandbox', `Sandbox attempt ${attempt + 1} failed`, {
        hvfDenied: result.hvfDenied,
        memoryFailed: result.memoryFailed,
        message: result.message.slice(0, 500),
      });

      // Memory allocation failure — retry with reduced memory
      if (result.memoryFailed && memoryFallbackIndex < MEMORY_FALLBACK_STEPS.length) {
        const nextMemory = MEMORY_FALLBACK_STEPS[memoryFallbackIndex++];
        this.addSystemMessage(
          sessionId,
          `Sandbox VM failed to allocate memory (${memoryMb ?? 4096}MB). Retrying with ${nextMemory}MB.`
        );
        coworkLog('INFO', 'runSandbox', `Memory allocation failed, reducing to ${nextMemory}MB`, {
          previousMemory: memoryMb ?? 4096,
          nextMemory,
        });
        memoryMb = nextMemory;
        continue;
      }

      if (result.hvfDenied && launcherOverride !== 'launchctl' && process.platform === 'darwin') {
        this.addSystemMessage(
          sessionId,
          'HVF acceleration is denied in the app sandbox. Retrying via launchctl.'
        );
        launcherOverride = 'launchctl';
        continue;
      }

      if (result.hvfDenied && accelOverride !== 'tcg') {
        if (process.platform === 'win32') {
          // On Windows, WHPX/Hyper-V may not be enabled. Try TCG (software emulation) as fallback.
          this.addSystemMessage(
            sessionId,
            'Hardware virtualization (WHPX/Hyper-V) is unavailable. Retrying with software emulation (TCG).'
          );
          // TCG boots faster and more reliably with lower guest memory on typical Windows hosts.
          if (!memoryMb || memoryMb > 2048) {
            memoryMb = 2048;
          }
          accelOverride = 'tcg';
          continue;
        }
        // HVF acceleration unavailable - instead of using slow TCG emulation,
        // throw an error to trigger fallback to local execution mode
        this.addSystemMessage(
          sessionId,
          'HVF acceleration is unavailable. Falling back to local execution mode for better performance.'
        );
        throw new Error('HVF unavailable, fallback to local mode');
      }

      throw new Error(result.message);
    }

  }

  /**
   * Send a continuation request to an already-running sandbox VM.
   * Reuses the existing QEMU process and IPC bridge.
   */
  private async continueSandboxTurn(
    activeSession: ActiveSession,
    prompt: string,
    cwd: string,
    systemPrompt: string,
    imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>
  ): Promise<void> {
    const { sessionId } = activeSession;

    if (this.isSessionStopRequested(sessionId, activeSession)) {
      this.store.updateSession(sessionId, { status: 'idle' });
      return;
    }

    // Reset per-turn output dedupe flags
    activeSession.hasAssistantTextOutput = false;
    activeSession.hasAssistantThinkingOutput = false;
    activeSession.currentStreamingTextTruncated = false;
    activeSession.currentStreamingThinkingTruncated = false;
    activeSession.lastStreamingTextUpdateAt = 0;
    activeSession.lastStreamingThinkingUpdateAt = 0;

    const apiConfig = activeSession.agentApiConfig ?? getCurrentApiConfig('sandbox');
    if (!apiConfig) {
      this.handleError(sessionId, 'API configuration not found. Please configure model settings.');
      return;
    }

    const paths = ensureCoworkSandboxDirs(sessionId);
    const cwdMapping = resolveSandboxCwd(cwd);
    const env = await getEnhancedEnv('sandbox');
    const hostSkillsRoots = collectHostSkillsRoots(env, cwdMapping, systemPrompt);
    const sandboxSystemPrompt = enforceSandboxWorkspacePrompt(systemPrompt, cwdMapping.guestPath);
    const resolvedSystemPrompt = resolveAutoRoutingForSandbox(sandboxSystemPrompt, {
      guestSkillsRoot: activeSession.sandboxSkillsGuestPath ?? null,
      hostSkillsRoots: hostSkillsRoots,
      hostSkillsRootMounts: activeSession.sandboxSkillRootMounts,
    });
    const sandboxEnv = buildSandboxEnv(env, activeSession.sandboxSkillsGuestPath ?? null);
    coworkLog('INFO', 'runSandbox', 'Resolved sandbox API endpoint (continue)', {
      sessionId,
      anthropicBaseUrl: summarizeEndpointForLog(sandboxEnv.ANTHROPIC_BASE_URL),
      anthropicModel: sandboxEnv.ANTHROPIC_MODEL ?? null,
      httpProxy: summarizeEndpointForLog(sandboxEnv.HTTP_PROXY ?? sandboxEnv.http_proxy),
      noProxy: sandboxEnv.NO_PROXY ?? sandboxEnv.no_proxy ?? null,
      directHostRouting: !(sandboxEnv.HTTP_PROXY || sandboxEnv.http_proxy),
    });

    // Ensure the bridge has the latest host CWD for file sync
    if (activeSession.ipcBridge) {
      activeSession.ipcBridge.setHostCwd(cwdMapping.hostPath);
    }

    const mounts: Record<string, { tag: string; guestPath: string }> = {
      work: {
        tag: cwdMapping.mountTag,
        guestPath: cwdMapping.guestPath,
      },
      ipc: {
        tag: 'ipc',
        guestPath: '/workspace/ipc',
      },
      ...(activeSession.sandboxSkillMounts ?? {}),
    };

    const input: Record<string, unknown> = {
      prompt,
      cwd: cwdMapping.guestPath,
      workspaceRoot: cwdMapping.guestPath,
      hostWorkspaceRoot: cwdMapping.hostPath,
      memoryEnabled: this.store.getConfig().memoryEnabled,
      confirmationMode: activeSession.confirmationMode,
      env: sandboxEnv,
      mounts,
    };

    if (imageAttachments && imageAttachments.length > 0) {
      input.imageAttachments = imageAttachments;
    }

    if (activeSession.claudeSessionId) {
      input.sessionId = activeSession.claudeSessionId;
    }

    if (resolvedSystemPrompt) {
      input.systemPrompt = resolvedSystemPrompt;
    }

    // On Windows (serial mode), push staged attachment files into the sandbox
    if (activeSession.ipcBridge) {
      pushStagedAttachmentsToSandbox(activeSession.ipcBridge, cwd, sessionId);
    }

    const { requestId, streamPath } = buildSandboxRequest(paths, input);
    const streamAbort = new AbortController();

    const handleLine = async (line: string) => {
      if (this.isSessionStopRequested(sessionId, activeSession)) {
        return;
      }
      const trimmed = line.trim();
      if (!trimmed) return;

      let payload: Record<string, unknown> | null = null;
      try {
        payload = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      const messageType = String(payload.type ?? '');
      if (messageType === 'sdk_event' && payload.event) {
        await this.handleClaudeEvent(sessionId, payload.event);
        return;
      }

      if (messageType === 'host_tool_request') {
        const reqId = String(payload.requestId ?? '');
        if (!reqId) return;
        const result = this.handleHostToolExecution(payload);
        this.writeSandboxHostToolResponse(activeSession, paths.responsesDir, reqId, {
          type: 'host_tool_response',
          requestId: reqId,
          success: result.success,
          text: result.text,
          error: result.success ? undefined : result.text,
        });
        return;
      }

      if (messageType === 'permission_request') {
        const reqId = String(payload.requestId ?? '');
        if (!reqId) return;

        const toolName = String(payload.toolName ?? 'AskUserQuestion');
        const toolInputRaw = payload.toolInput;
        const toolInput =
          toolInputRaw && typeof toolInputRaw === 'object'
            ? (toolInputRaw as Record<string, unknown>)
            : {};


        const responsePath = path.join(paths.responsesDir, `${reqId}.json`);
        this.sandboxPermissions.set(reqId, { sessionId, responsePath });

        const request: PermissionRequest = {
          requestId: reqId,
          toolName,
          toolInput: sanitizeToolPayload(toolInput) as Record<string, unknown>,
        };

        activeSession.pendingPermission = request;
        this.emit('permissionRequest', sessionId, request);
      }
    };

    const streamPromise = readSandboxStream(streamPath, handleLine, streamAbort.signal);

    if (this.isSessionStopRequested(sessionId, activeSession)) {
      streamAbort.abort();
      return;
    }

    // Send continuation request via IPC bridge
    activeSession.ipcBridge!.sendRequest(requestId, input);
    console.log(`Sandbox continuation request ${requestId} sent via virtio-serial bridge`);

    try {
      await new Promise<void>((resolve, reject) => {
        // Allow the result event handler to resolve this turn
        activeSession.sandboxTurnResolve = (result) => {
          activeSession.sandboxTurnResolve = undefined;
          if (result.status === 'ok') {
            resolve();
          } else {
            reject(new Error(result.message));
          }
        };

        // Handle unexpected process exit during this turn
        const onClose = (code: number | null) => {
          if (!activeSession.sandboxTurnResolve) return;
          activeSession.sandboxTurnResolve = undefined;
          activeSession.sandboxProcess = undefined;
          activeSession.sandboxIpcDir = undefined;
          if (activeSession.ipcBridge) {
            try { activeSession.ipcBridge.close(); } catch { /* ignore */ }
            activeSession.ipcBridge = undefined;
          }

          if (this.isSessionStopRequested(sessionId, activeSession)) {
            this.store.updateSession(sessionId, { status: 'idle' });
            resolve();
            return;
          }

          this.finalizeStreamingContent(activeSession);

          if (code !== 0) {
            reject(new Error(`Sandbox VM exited with code ${code}`));
            return;
          }
          resolve();
        };

        activeSession.sandboxProcess!.on('close', onClose);

        if (this.isSessionStopRequested(sessionId, activeSession)) {
          activeSession.sandboxTurnResolve = undefined;
          resolve();
        }
      });
    } finally {
      streamAbort.abort();
      if (streamPromise) {
        try {
          await streamPromise;
        } catch { /* ignore */ }
      }
      this.clearSandboxPermissions(sessionId);
      this.clearPendingPermissions(sessionId);
      activeSession.pendingPermission = null;
    }
  }

  private async handleClaudeEvent(sessionId: string, event: unknown): Promise<void> {
    const activeSession = this.activeSessions.get(sessionId);
    if (!activeSession) return;
    if (this.isSessionStopRequested(sessionId, activeSession)) {
      return;
    }
    const markAssistantTextOutput = () => {
      activeSession.hasAssistantTextOutput = true;
    };
    const markAssistantThinkingOutput = () => {
      activeSession.hasAssistantThinkingOutput = true;
    };

    if (typeof event === 'string') {
      const message = this.store.addMessage(sessionId, {
        type: 'assistant',
        content: event,
      });
      markAssistantTextOutput();
      this.emit('message', sessionId, message);
      return;
    }

    if (!event || typeof event !== 'object') {
      return;
    }

    const payload = event as Record<string, unknown>;
    const eventType = String(payload.type ?? '');

    // TTFT：记录本轮首个模型侧输出（流式增量或完整 assistant 消息）到达时刻
    if (
      activeSession.turnTiming
      && activeSession.turnTiming.firstOutputAt === null
      && (eventType === 'stream_event' || eventType === 'assistant')
    ) {
      activeSession.turnTiming.firstOutputAt = Date.now();
    }

    // Handle streaming events (SDKPartialAssistantMessage)
    if (eventType === 'stream_event') {
      await this.handleStreamEvent(sessionId, activeSession, payload);
      return;
    }

    if (eventType === 'system') {
      const subtype = String(payload.subtype ?? '');
      if (subtype === 'init' && typeof payload.session_id === 'string') {
        activeSession.claudeSessionId = payload.session_id;
        this.store.updateSession(sessionId, { claudeSessionId: payload.session_id });
        // 应用自拉起的 claude 会话登记（外部 CLI 监控整链路忽略，见 appClaudeSessions）
        if (activeSession.runtime !== 'codex') markAppClaudeSession(payload.session_id);
      }
      return;
    }

    if (eventType === 'auth_status') {
      const authError = normalizeSdkError(payload.error);
      if (authError) {
        this.handleError(sessionId, authError);
      }
      return;
    }

    if (eventType === 'result') {
      // result 事件也带 session_id（与 system init 一致），作为兜底捕获，
      // 供 claude runtime 下一轮 --resume 用。
      if (typeof payload.session_id === 'string' && payload.session_id) {
        activeSession.claudeSessionId = payload.session_id;
        this.store.updateSession(sessionId, { claudeSessionId: payload.session_id });
        // 同 system/init：登记应用自拉起的 claude 会话（外部 CLI 监控过滤）
        if (activeSession.runtime !== 'codex') markAppClaudeSession(payload.session_id);
      }
      // Log token usage for observability
      const usage = (payload.usage ?? (payload.result && typeof payload.result === 'object' ? (payload.result as Record<string, unknown>).usage : undefined)) as Record<string, unknown> | undefined;
      if (usage) {
        coworkLog('INFO', 'tokenUsage', 'Turn token usage', {
          sessionId,
          inputTokens: usage.input_tokens,
          outputTokens: usage.output_tokens,
          cacheReadInputTokens: usage.cache_read_input_tokens,
          cacheCreationInputTokens: usage.cache_creation_input_tokens,
        });
      }

      // P1：turn 级统计落库（此前 usage 只打日志）。content 留空 → 对话视图 hasText
      // 过滤自动隐藏，轨迹面板按消息所在 turn 消费；错误轮同样落（失败前也有真实消耗）。
      // 老会话/无 usage 的 runtime 则面板降级为 timestamp 推导值。
      const turnTiming = activeSession.turnTiming;
      if (turnTiming) {
        const toTokenCount = (value: unknown): number | undefined =>
          typeof value === 'number' && Number.isFinite(value) ? value : undefined;
        const summaryMessage = this.store.addMessage(sessionId, {
          type: 'system',
          content: '',
          metadata: {
            turnSummary: {
              usage: usage
                ? {
                  inputTokens: toTokenCount(usage.input_tokens),
                  outputTokens: toTokenCount(usage.output_tokens),
                  cacheReadTokens: toTokenCount(usage.cache_read_input_tokens),
                  cacheCreationTokens: toTokenCount(usage.cache_creation_input_tokens),
                }
                : undefined,
              startedAt: turnTiming.startedAt,
              endedAt: Date.now(),
              ttftMs: turnTiming.firstOutputAt !== null
                ? Math.max(0, turnTiming.firstOutputAt - turnTiming.startedAt)
                : null,
            },
          },
        });
        this.emit('message', sessionId, summaryMessage);
        activeSession.turnTiming = undefined;
      }

      const subtype = String(payload.subtype ?? 'success');
      if (subtype !== 'success') {
        const errors = Array.isArray(payload.errors)
          ? payload.errors
            .filter((error) => typeof error === 'string')
            .map((error) => (error as string).trim())
            .filter((error) => error && error.toLowerCase() !== 'unknown')
          : [];
        const payloadError = normalizeSdkError(payload.error);
        const errorMessage =
          errors.length > 0
            ? errors.join('\n')
            : payloadError
              ? payloadError
              : 'Claude run failed';
        this.handleError(sessionId, errorMessage);
        return;
      }

      if (typeof payload.result === 'string' && payload.result.trim()) {
        this.persistFinalResult(sessionId, activeSession, payload.result);
        markAssistantTextOutput();
      }

      // For sandbox mode, mark session as completed when we receive a successful result.
      // Keep the VM alive for multi-turn conversations instead of killing it.
      if (activeSession.executionMode === 'sandbox') {
        this.finalizeStreamingContent(activeSession);
        const session = this.store.getSession(sessionId);
        if (session?.status !== 'error' && session?.status !== 'completed') {
          this.store.updateSession(sessionId, { status: 'completed' });
          this.applyTurnMemoryUpdatesForSession(sessionId);
          this.emit('complete', sessionId, activeSession.claudeSessionId);
        }
        // Signal turn completion — keep VM alive for multi-turn sandbox sessions
        if (activeSession.sandboxTurnResolve) {
          const resolve = activeSession.sandboxTurnResolve;
          activeSession.sandboxTurnResolve = undefined;
          resolve({ status: 'ok' });
        }
      }
      return;
    }

    if (eventType === 'user') {
      const messagePayload = payload.message;
      if (!messagePayload || typeof messagePayload !== 'object') {
        return;
      }

      const contentBlocks = (messagePayload as Record<string, unknown>).content;
      const blocks = Array.isArray(contentBlocks)
        ? contentBlocks
        : contentBlocks && typeof contentBlocks === 'object'
          ? [contentBlocks]
          : [];

      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue;
        const record = block as Record<string, unknown>;
        const blockType = String(record.type ?? '');
        if (blockType !== 'tool_result') continue;

        const content = formatToolResultContent(record);
        const isError = Boolean(record.is_error);
        const message = this.store.addMessage(sessionId, {
          type: 'tool_result',
          content,
          metadata: {
            toolResult: content,
            toolUseId: typeof record.tool_use_id === 'string' ? record.tool_use_id : null,
            error: isError ? content || 'Tool execution failed' : undefined,
            isError,
          },
        });
        this.emit('message', sessionId, message);
      }
      return;
    }

    if (eventType !== 'assistant') {
      return;
    }

    const assistantEventError = resolveAssistantEventError(payload);
    if (assistantEventError) {
      this.handleError(sessionId, assistantEventError);
    }

    // Check if we already have assistant text output from streaming
    // Use hasAssistantTextOutput flag instead of streaming state, because
    // content_block_stop may have already cleared the streaming state
    const hasStreamedText = activeSession.hasAssistantTextOutput;
    const hasStreamedThinking = activeSession.hasAssistantThinkingOutput;

    // Persist any pending streaming content before applying fallback assistant parsing.
    // This prevents losing streamed text when assistant event arrives before stop events.
    const hadPendingTextStreaming =
      activeSession.currentStreamingMessageId !== null || activeSession.currentStreamingContent !== '';
    const hadPendingThinkingStreaming =
      activeSession.currentStreamingThinkingMessageId !== null || activeSession.currentStreamingThinking !== '';
    if (hadPendingTextStreaming || hadPendingThinkingStreaming) {
      this.finalizeStreamingContent(activeSession);
    }

    const messagePayload = payload.message;
    if (!messagePayload || typeof messagePayload !== 'object') {
      // Skip text messages if we already have streamed text output
      if (hasStreamedText || hadPendingTextStreaming) return;
      const content = extractText(messagePayload);
      if (content) {
        const message = this.store.addMessage(sessionId, {
          type: 'assistant',
          content,
        });
        markAssistantTextOutput();
        this.emit('message', sessionId, message);
      }
      return;
    }

    const contentBlocks = (messagePayload as Record<string, unknown>).content;
    if (!Array.isArray(contentBlocks)) {
      // Skip text messages if we already have streamed text output
      if (hasStreamedText || hadPendingTextStreaming) return;
      const content = extractText(contentBlocks ?? messagePayload);
      if (!content) return;
      const message = this.store.addMessage(sessionId, {
        type: 'assistant',
        content,
      });
      markAssistantTextOutput();
      this.emit('message', sessionId, message);
      return;
    }

    const textParts: string[] = [];
    const flushTextParts = () => {
      // Skip text messages if we already have streamed text output
      if (hasStreamedText || hadPendingTextStreaming || textParts.length === 0) return;
      const message = this.store.addMessage(sessionId, {
        type: 'assistant',
        content: textParts.join(''),
      });
      markAssistantTextOutput();
      this.emit('message', sessionId, message);
      textParts.length = 0;
    };
    for (const block of contentBlocks) {
      if (typeof block === 'string') {
        textParts.push(block);
        continue;
      }
      if (!block || typeof block !== 'object') continue;

      const record = block as Record<string, unknown>;
      const blockType = String(record.type ?? '');

      if (blockType === 'thinking' && typeof record.thinking === 'string' && record.thinking.trim()) {
        if (hasStreamedThinking || hadPendingThinkingStreaming) {
          continue;
        }
        flushTextParts();
        const message = this.store.addMessage(sessionId, {
          type: 'assistant',
          content: record.thinking,
          metadata: { isThinking: true },
        });
        markAssistantThinkingOutput();
        this.emit('message', sessionId, message);
        continue;
      }

      if (blockType === 'text' && typeof record.text === 'string') {
        textParts.push(record.text);
        continue;
      }

      if (blockType === 'tool_use') {
        flushTextParts();
        const toolName = String(record.name ?? 'unknown');
        const toolInputRaw = record.input ?? {};
        const toolInput = toolInputRaw && typeof toolInputRaw === 'object'
          ? (toolInputRaw as Record<string, unknown>)
          : { value: toolInputRaw };
        const toolUseId = typeof record.id === 'string' ? record.id : null;

        const message = this.store.addMessage(sessionId, {
          type: 'tool_use',
          content: `Using tool: ${toolName}`,
          metadata: {
            toolName,
            toolInput: sanitizeToolPayload(toolInput) as Record<string, unknown>,
            toolUseId,
          },
        });
        this.emit('message', sessionId, message);
        continue;
      }

      if (blockType === 'tool_result') {
        flushTextParts();
        const content = formatToolResultContent(record);
        const isError = Boolean(record.is_error);
        const message = this.store.addMessage(sessionId, {
          type: 'tool_result',
          content,
          metadata: {
            toolResult: content,
            toolUseId: typeof record.tool_use_id === 'string' ? record.tool_use_id : null,
            error: isError ? content || 'Tool execution failed' : undefined,
            isError,
          },
        });
        this.emit('message', sessionId, message);
      }
    }

    flushTextParts();
  }

  private async handleStreamEvent(
    sessionId: string,
    activeSession: ActiveSession,
    payload: Record<string, unknown>
  ): Promise<void> {
    // SDKPartialAssistantMessage structure:
    // { type: 'stream_event', event: BetaRawMessageStreamEvent, ... }
    const event = payload.event as Record<string, unknown> | undefined;
    if (!event || typeof event !== 'object') return;

    const eventType = String(event.type ?? '');

    // Handle content_block_start - create a new streaming message
    if (eventType === 'content_block_start') {
      const contentBlock = event.content_block as Record<string, unknown> | undefined;
      if (!contentBlock) return;

      const blockType = String(contentBlock.type ?? '');

      if (blockType === 'thinking') {
        // Start a new thinking message for streaming
        const initialThinkingRaw = typeof contentBlock.thinking === 'string' ? contentBlock.thinking : '';
        const initialThinking = truncateLargeContent(initialThinkingRaw, STREAMING_THINKING_MAX_CHARS);
        activeSession.currentStreamingThinking = initialThinking;
        activeSession.currentStreamingThinkingTruncated = initialThinking.length < initialThinkingRaw.length;
        activeSession.lastStreamingThinkingUpdateAt = 0;
        activeSession.currentStreamingBlockType = 'thinking';

        if (initialThinking.length > 0) {
          const message = this.store.addMessage(sessionId, {
            type: 'assistant',
            content: initialThinking,
            metadata: { isThinking: true, isStreaming: true },
          });
          activeSession.hasAssistantThinkingOutput = true;
          activeSession.currentStreamingThinkingMessageId = message.id;
          this.emit('message', sessionId, message);
        } else {
          activeSession.currentStreamingThinkingMessageId = null;
        }
      } else if (blockType === 'text') {
        // Start a new assistant message for streaming
        const initialTextRaw = typeof contentBlock.text === 'string' ? contentBlock.text : '';
        const initialText = truncateLargeContent(initialTextRaw, STREAMING_TEXT_MAX_CHARS);
        activeSession.currentStreamingContent = initialText;
        activeSession.currentStreamingTextTruncated = initialText.length < initialTextRaw.length;
        activeSession.lastStreamingTextUpdateAt = 0;
        activeSession.currentStreamingBlockType = 'text';

        if (initialText.length > 0) {
          const message = this.store.addMessage(sessionId, {
            type: 'assistant',
            content: initialText,
            metadata: { isStreaming: true },
          });
          activeSession.hasAssistantTextOutput = true;
          activeSession.currentStreamingMessageId = message.id;
          this.emit('message', sessionId, message);
        } else {
          activeSession.currentStreamingMessageId = null;
        }
      }
      return;
    }

    // Handle content_block_delta - update the streaming message
    if (eventType === 'content_block_delta') {
      const delta = event.delta as Record<string, unknown> | undefined;
      if (!delta) return;

      const deltaType = String(delta.type ?? '');

      if (deltaType === 'thinking_delta' && typeof delta.thinking === 'string') {
        if (delta.thinking.length === 0) return;
        const next = appendStreamingDelta(
          activeSession.currentStreamingThinking,
          delta.thinking,
          STREAMING_THINKING_MAX_CHARS,
          activeSession.currentStreamingThinkingTruncated
        );
        activeSession.currentStreamingThinking = next.content;
        activeSession.currentStreamingThinkingTruncated = next.truncated;
        activeSession.hasAssistantThinkingOutput = true;

        if (activeSession.currentStreamingThinkingMessageId) {
          if (!next.changed) {
            return;
          }
          const streamTick = shouldEmitStreamingUpdate(activeSession.lastStreamingThinkingUpdateAt);
          if (streamTick.emit) {
            activeSession.lastStreamingThinkingUpdateAt = streamTick.now;
            this.emit('messageUpdate', sessionId, activeSession.currentStreamingThinkingMessageId, activeSession.currentStreamingThinking);
          }
        } else {
          // No thinking message yet, create one
          const message = this.store.addMessage(sessionId, {
            type: 'assistant',
            content: activeSession.currentStreamingThinking,
            metadata: { isThinking: true, isStreaming: true },
          });
          activeSession.currentStreamingThinkingMessageId = message.id;
          activeSession.lastStreamingThinkingUpdateAt = Date.now();
          this.emit('message', sessionId, message);
        }
        return;
      }

      if (deltaType === 'text_delta' && typeof delta.text === 'string') {
        if (delta.text.length === 0) return;
        const next = appendStreamingDelta(
          activeSession.currentStreamingContent,
          delta.text,
          STREAMING_TEXT_MAX_CHARS,
          activeSession.currentStreamingTextTruncated
        );
        activeSession.currentStreamingContent = next.content;
        activeSession.currentStreamingTextTruncated = next.truncated;

        // Parse voice TTS tags if voice mode is enabled
        // 传入增量内容（delta.text）而不是完整内容，避免重复解析
        if (activeSession.voiceMode && activeSession.voiceTagParser && next.changed) {
          await this.processVoiceTags(sessionId, activeSession, delta.text);
        }

        // If we have a streaming message, emit update; otherwise create one
        if (activeSession.currentStreamingMessageId) {
          activeSession.hasAssistantTextOutput = true;
          if (!next.changed) {
            return;
          }
          const streamTick = shouldEmitStreamingUpdate(activeSession.lastStreamingTextUpdateAt);
          if (streamTick.emit) {
            activeSession.lastStreamingTextUpdateAt = streamTick.now;
            this.emit('messageUpdate', sessionId, activeSession.currentStreamingMessageId, activeSession.currentStreamingContent);
          }
        } else {
          // No message yet, create one
          const message = this.store.addMessage(sessionId, {
            type: 'assistant',
            content: activeSession.currentStreamingContent,
            metadata: { isStreaming: true },
          });
          activeSession.hasAssistantTextOutput = true;
          activeSession.currentStreamingMessageId = message.id;
          activeSession.lastStreamingTextUpdateAt = Date.now();
          this.emit('message', sessionId, message);
        }
      }
      return;
    }

    // Handle content_block_stop - finalize the streaming message
    if (eventType === 'content_block_stop') {
      const blockType = activeSession.currentStreamingBlockType;

      if (blockType === 'thinking') {
        // Finalize thinking message
        if (activeSession.currentStreamingThinkingMessageId && activeSession.currentStreamingThinking) {
          this.updateMessageMerged(sessionId, activeSession.currentStreamingThinkingMessageId, {
            content: activeSession.currentStreamingThinking,
            metadata: { isStreaming: false },
          });
          this.emit('messageUpdate', sessionId, activeSession.currentStreamingThinkingMessageId, activeSession.currentStreamingThinking);
        }
        activeSession.currentStreamingThinkingMessageId = null;
        activeSession.currentStreamingThinking = '';
        activeSession.currentStreamingThinkingTruncated = false;
        activeSession.lastStreamingThinkingUpdateAt = 0;
      } else {
        // Finalize text message (existing behavior)
        if (activeSession.currentStreamingMessageId && activeSession.currentStreamingContent) {
          this.updateMessageMerged(sessionId, activeSession.currentStreamingMessageId, {
            content: activeSession.currentStreamingContent,
            metadata: { isStreaming: false },
          });
          this.emit('messageUpdate', sessionId, activeSession.currentStreamingMessageId, activeSession.currentStreamingContent);
        }
        activeSession.currentStreamingMessageId = null;
        activeSession.currentStreamingContent = '';
        activeSession.currentStreamingTextTruncated = false;
        activeSession.lastStreamingTextUpdateAt = 0;
      }

      activeSession.currentStreamingBlockType = null;
      return;
    }

    // Handle message_stop - ensure everything is finalized
    if (eventType === 'message_stop') {
      // Finalize any pending thinking message
      if (activeSession.currentStreamingThinkingMessageId && activeSession.currentStreamingThinking) {
        this.updateMessageMerged(sessionId, activeSession.currentStreamingThinkingMessageId, {
          content: activeSession.currentStreamingThinking,
          metadata: { isStreaming: false },
        });
        this.emit('messageUpdate', sessionId, activeSession.currentStreamingThinkingMessageId, activeSession.currentStreamingThinking);
      }
      activeSession.currentStreamingThinkingMessageId = null;
      activeSession.currentStreamingThinking = '';
      activeSession.currentStreamingThinkingTruncated = false;
      activeSession.lastStreamingThinkingUpdateAt = 0;

      // Finalize any pending text message
      if (activeSession.currentStreamingMessageId && activeSession.currentStreamingContent) {
        this.updateMessageMerged(sessionId, activeSession.currentStreamingMessageId, {
          content: activeSession.currentStreamingContent,
          metadata: { isStreaming: false },
        });
        this.emit('messageUpdate', sessionId, activeSession.currentStreamingMessageId, activeSession.currentStreamingContent);
      }
      activeSession.currentStreamingMessageId = null;
      activeSession.currentStreamingContent = '';
      activeSession.currentStreamingTextTruncated = false;
      activeSession.lastStreamingTextUpdateAt = 0;
      activeSession.currentStreamingBlockType = null;
      return;
    }
  }

  private finalizeStreamingContent(activeSession: ActiveSession): void {
    const { sessionId } = activeSession;

    // Finalize any pending thinking message
    if (activeSession.currentStreamingThinkingMessageId) {
      this.updateMessageMerged(sessionId, activeSession.currentStreamingThinkingMessageId, {
        content: activeSession.currentStreamingThinking,
        metadata: { isStreaming: false },
      });
      this.emit('messageUpdate', sessionId, activeSession.currentStreamingThinkingMessageId, activeSession.currentStreamingThinking);
    }
    activeSession.currentStreamingThinkingMessageId = null;
    activeSession.currentStreamingThinking = '';
    activeSession.currentStreamingThinkingTruncated = false;
    activeSession.lastStreamingThinkingUpdateAt = 0;

    // Finalize any pending text message
    const { currentStreamingMessageId, currentStreamingContent } = activeSession;
    if (currentStreamingMessageId) {
      this.updateMessageMerged(sessionId, currentStreamingMessageId, {
        content: currentStreamingContent,
        metadata: { isStreaming: false },
      });
      this.emit('messageUpdate', sessionId, currentStreamingMessageId, currentStreamingContent);
    }
    activeSession.currentStreamingMessageId = null;
    activeSession.currentStreamingContent = '';
    activeSession.currentStreamingTextTruncated = false;
    activeSession.lastStreamingTextUpdateAt = 0;
    activeSession.currentStreamingBlockType = null;
  }

  private waitForPermissionResponse(
    sessionId: string,
    requestId: string,
    signal?: AbortSignal
  ): Promise<PermissionResult> {
    return new Promise(resolve => {
      let settled = false;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      const abortHandler = () => finalize({ behavior: 'deny', message: 'Session aborted' });

      const finalize = (result: PermissionResult) => {
        if (settled) return;
        settled = true;
        if (timeoutId) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        if (signal) {
          signal.removeEventListener('abort', abortHandler);
        }
        this.pendingPermissions.delete(requestId);
        resolve(result);
      };

      this.pendingPermissions.set(requestId, {
        sessionId,
        resolve: finalize,
      });

      timeoutId = setTimeout(() => {
        finalize({
          behavior: 'deny',
          message: 'Permission request timed out after 60s',
        });
      }, PERMISSION_RESPONSE_TIMEOUT_MS);

      if (signal) {
        signal.addEventListener('abort', abortHandler, { once: true });
      }
    });
  }

  private clearPendingPermissions(sessionId: string): void {
    for (const [requestId, pending] of this.pendingPermissions.entries()) {
      if (pending.sessionId === sessionId) {
        pending.resolve({ behavior: 'deny', message: 'Session aborted' });
        this.pendingPermissions.delete(requestId);
      }
    }
  }

  private clearSandboxPermissions(sessionId: string): void {
    for (const [requestId, pending] of this.sandboxPermissions.entries()) {
      if (pending.sessionId === sessionId) {
        this.sandboxPermissions.delete(requestId);
      }
    }
  }

  private addSystemMessage(sessionId: string, content: string): void {
    const session = this.store.getSession(sessionId);
    const lastMessage = session?.messages[session.messages.length - 1];
    if (
      lastMessage?.type === 'system'
      && lastMessage.content.trim() === content.trim()
    ) {
      return;
    }
    const message = this.store.addMessage(sessionId, {
      type: 'system',
      content,
    });
    this.emit('message', sessionId, message);
  }

  private getMessageById(sessionId: string, messageId: string): CoworkMessage | undefined {
    const session = this.store.getSession(sessionId);
    return session?.messages.find((message) => message.id === messageId);
  }

  private updateMessageMerged(
    sessionId: string,
    messageId: string,
    updates: { content?: string; metadata?: CoworkMessage['metadata'] }
  ): void {
    const existing = this.getMessageById(sessionId, messageId);
    const mergedMetadata = updates.metadata
      ? { ...(existing?.metadata ?? {}), ...updates.metadata }
      : undefined;

    this.store.updateMessage(sessionId, messageId, {
      content: updates.content,
      metadata: mergedMetadata,
    });
  }

  private persistFinalResult(
    sessionId: string,
    activeSession: ActiveSession,
    resultText: string
  ): void {
    const safeResultText = truncateLargeContent(resultText, FINAL_RESULT_MAX_CHARS);
    const trimmed = safeResultText.trim();
    if (!trimmed) return;

    // If we have an active streaming message, prefer updating it with the final result.
    // This avoids duplicate assistant messages when result arrives before streaming completes.
    if (activeSession.currentStreamingMessageId) {
      // 优先保留已累积的流式内容，只有在流式内容为空时才使用 resultText
      // 这样可以防止 result 事件覆盖已接收的流式内容
      const finalContent = activeSession.currentStreamingContent.trim()
        ? activeSession.currentStreamingContent
        : safeResultText;

      this.updateMessageMerged(sessionId, activeSession.currentStreamingMessageId, {
        content: finalContent,
        metadata: { isFinal: true, isStreaming: false },
      });
      this.emit('messageUpdate', sessionId, activeSession.currentStreamingMessageId, finalContent);

      // 更新后立即重置状态，防止被后续事件重复处理
      activeSession.currentStreamingMessageId = null;
      activeSession.currentStreamingContent = '';
      return;
    }

    // Check if we already have assistant output with the same content
    // This catches the case where streaming is complete but hasAssistantTextOutput is set
    if (activeSession.hasAssistantTextOutput) {
      const session = this.store.getSession(sessionId);
      const lastAssistant = session?.messages.slice().reverse().find((message) => message.type === 'assistant');
      if (lastAssistant && lastAssistant.content?.trim() === trimmed) {
        // Content is the same, just update metadata
        this.updateMessageMerged(sessionId, lastAssistant.id, {
          metadata: { isFinal: true, isStreaming: false },
        });
        return;
      }
    }

    const session = this.store.getSession(sessionId);
    const lastAssistant = session?.messages.slice().reverse().find((message) => message.type === 'assistant');
    const lastAssistantText = lastAssistant?.content?.trim() ?? '';

    // If the last assistant message is a streaming placeholder (empty or still marked streaming),
    // update it with the final result instead of adding a new message.
    if (lastAssistant && (lastAssistant.metadata?.isStreaming || lastAssistantText.length === 0)) {
      this.updateMessageMerged(sessionId, lastAssistant.id, {
        content: safeResultText,
        metadata: { isFinal: true, isStreaming: false },
      });
      this.emit('messageUpdate', sessionId, lastAssistant.id, safeResultText);
      return;
    }

    if (lastAssistant && lastAssistantText === trimmed) {
      this.updateMessageMerged(sessionId, lastAssistant.id, {
        content: safeResultText,
        metadata: { isFinal: true, isStreaming: false },
      });
      this.emit('messageUpdate', sessionId, lastAssistant.id, safeResultText);
      return;
    }

    const message = this.store.addMessage(sessionId, {
      type: 'assistant',
      content: safeResultText,
      metadata: { isFinal: true },
    });
    this.emit('message', sessionId, message);
  }

  private handleError(sessionId: string, error: string): void {
    if (this.stoppedSessions.has(sessionId)) {
      return;
    }
    coworkLog('ERROR', 'CoworkRunner', `Session error: ${sessionId}`, { error });
    this.store.updateSession(sessionId, { status: 'error' });
    const message = this.store.addMessage(sessionId, {
      type: 'system',
      content: `Error: ${error}`,
      metadata: { error },
    });
    this.emit('message', sessionId, message);
    this.emit('error', sessionId, error);
  }

  isSessionActive(sessionId: string): boolean {
    return this.activeSessions.has(sessionId);
  }

  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null {
    return this.activeSessions.get(sessionId)?.confirmationMode ?? null;
  }

  getActiveSessionIds(): string[] {
    return Array.from(this.activeSessions.keys());
  }

  stopAllSessions(): void {
    const sessionIds = this.getActiveSessionIds();
    for (const sessionId of sessionIds) {
      try {
        this.stopSession(sessionId);
      } catch (error) {
        console.error(`Failed to stop session ${sessionId}:`, error);
      }
    }
  }
}
