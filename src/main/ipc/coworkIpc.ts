// Cowork 域 IPC：会话生命周期/权限/语音确认/配置 handler，
// 以及 CoworkStore/CoworkRunner 懒单例（含 8 个事件转发器定向发送 cowork:stream:* 到主窗）。
import path from 'path';
import fs from 'fs';
import { ipcMain } from 'electron';
import { CoworkStore } from '../coworkStore';
import { CoworkRunner } from '../libs/coworkRunner';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { probeCoworkModelReadiness } from '../libs/coworkUtil';
import { getStore, getMainWindow } from '../appContext';
import { isAvatarAudioEnabled, notifyAvatarState } from '../avatarService';
import { sendToAvatar, isAvatarVisible } from '../avatarWindow';
import { aggregateAvatarTaskStatus } from '../libs/avatarTaskStatus';
import { generateCoworkTaskSubject } from '../libs/taskSubjectService';
import { getMcpStore } from './mcpIpc';
import { getAgentStore } from './agentIpc';
import { getSkillManager } from './skillsIpc';
import {
  truncateIpcString,
  sanitizeCoworkMessageForIpc,
  sanitizePermissionRequestForIpc,
  IPC_UPDATE_CONTENT_MAX_CHARS,
} from './ipcSanitize';

let coworkStore: CoworkStore | null = null;
let coworkRunner: CoworkRunner | null = null;

export const getCoworkStore = () => {
  if (!coworkStore) {
    const sqliteStore = getStore();
    coworkStore = new CoworkStore(sqliteStore.getDatabase(), sqliteStore.getSaveFunction());
    const cleaned = coworkStore.autoDeleteNonPersonalMemories();
    if (cleaned > 0) {
      console.info(`[cowork-memory] Auto-deleted ${cleaned} non-personal/procedural memories`);
    }
    // 单任务"小赖"模式：清理历史竞态产生的无消息同名空会话
    const deduped = coworkStore.dedupeEmptyXiaolaiSessions();
    if (deduped > 0) {
      console.info(`[cowork] Removed ${deduped} duplicate empty xiaolai session(s)`);
    }
  }
  return coworkStore;
};

export const getCoworkRunner = () => {
  if (!coworkRunner) {
    coworkRunner = new CoworkRunner(getCoworkStore());

    // Provide MCP server configuration to the runner
    coworkRunner.setMcpServerProvider(() => {
      return getMcpStore().getEnabledServers();
    });
    coworkRunner.setAgentStore(getAgentStore());

    // Set up event listeners to forward to renderer
    // 定向发送主窗：cowork:stream:* 的唯一消费者是主窗渲染层（services/cowork.ts），
    // 原 getAllWindows 广播会把流式 messageUpdate（每 token 一次）结构化克隆投递给
    // avatar/overlay/palette 等无监听窗口，纯浪费序列化与 IPC 开销。
    const sendToMainWindow = (channel: string, payload: unknown) => {
      const win = getMainWindow();
      if (win && !win.isDestroyed()) {
        try {
          win.webContents.send(channel, payload);
        } catch (error) {
          console.error(`Failed to forward ${channel}:`, error);
        }
      }
    };

    coworkRunner.on('message', (sessionId: string, message: any) => {
      const safeMessage = sanitizeCoworkMessageForIpc(message);
      sendToMainWindow('cowork:stream:message', { sessionId, message: safeMessage });
      scheduleAvatarTaskStatusPush();
    });

    coworkRunner.on('messageUpdate', (sessionId: string, messageId: string, content: string) => {
      const safeContent = truncateIpcString(content, IPC_UPDATE_CONTENT_MAX_CHARS);
      sendToMainWindow('cowork:stream:messageUpdate', { sessionId, messageId, content: safeContent });
    });

    coworkRunner.on('permissionRequest', (sessionId: string, request: any) => {
      if (coworkRunner?.getSessionConfirmationMode(sessionId) === 'text') {
        return;
      }
      const safeRequest = sanitizePermissionRequestForIpc(request);
      sendToMainWindow('cowork:stream:permission', { sessionId, request: safeRequest });
    });

    coworkRunner.on('complete', (sessionId: string, claudeSessionId: string | null) => {
      sendToMainWindow('cowork:stream:complete', { sessionId, claudeSessionId });
      scheduleAvatarTaskStatusPush();
    });

    coworkRunner.on('error', (sessionId: string, error: string) => {
      sendToMainWindow('cowork:stream:error', { sessionId, error });
      scheduleAvatarTaskStatusPush();
    });

    coworkRunner.on('ttsSegment', (sessionId: string, segment: { messageId: string | null; kind: string; text: string; actions?: unknown }) => {
      // 定向主窗；渲染层 ttsService.speak() 自行处理 avatar 路由
      sendToMainWindow('cowork:stream:ttsSegment', { sessionId, segment });
    });

    coworkRunner.on('voiceConfirmRequest', (sessionId: string, request: { requestId: string; messageId: string | null; text: string }) => {
      sendToMainWindow('cowork:stream:voiceConfirmRequest', { sessionId, request });
      // Notify avatar of confirm state
      if (isAvatarAudioEnabled()) {
        notifyAvatarState('confirm');
      }
    });

    coworkRunner.on('voiceCloseRequest', (sessionId: string, data: { text: string }) => {
      sendToMainWindow('cowork:stream:voiceCloseRequest', { sessionId, data });
      // Notify avatar of close state
      if (isAvatarAudioEnabled()) {
        notifyAvatarState('happy');
      }
    });
  }
  return coworkRunner;
};

// --- avatar 窗口任务状态推送（头顶任务框数据源） ---
// 聚合活跃会话 {sessionId,title,toolName} 推 avatar:taskStatus；avatar 可见才发。
// message/complete/error 挂 200ms trailing 节流（messageUpdate 每 token 一次不挂），
// 会话启停直推（startSession 异步注册活跃表，直推+延迟各一次兜住两种时序）。
let avatarTaskStatusTimer: NodeJS.Timeout | null = null;
function pushAvatarTaskStatus(): void {
  if (!coworkRunner) return;
  if (!isAvatarVisible()) return;
  try {
    sendToAvatar('avatar:taskStatus', { tasks: aggregateAvatarTaskStatus(coworkRunner, getCoworkStore()) });
  } catch (error) {
    console.warn('[coworkIpc] failed to push avatar task status:', error);
  }
}
// 导出供 toolMonitorIpc 喂 CLI 任务事件后触发推送（依赖方向 toolMonitorIpc → coworkIpc 已存在）
export function scheduleAvatarTaskStatusPush(): void {
  if (avatarTaskStatusTimer) clearTimeout(avatarTaskStatusTimer);
  avatarTaskStatusTimer = setTimeout(() => {
    avatarTaskStatusTimer = null;
    pushAvatarTaskStatus();
  }, 200);
}

// 智能话术开启时异步提炼任务摘要（≤12字动宾短语），完成后刷新头顶任务卡
// 标题为「角色名·摘要」（关闭/失败保持「角色名·前几个字」，见 composeCoworkTitle）。
// start 与 continue 共用：小赖单任务模式的后续任务走 continue 路径，摘要与回退
// 文本需跟随最新一轮 prompt 重算（同 sessionId 覆盖写），否则头顶卡标题停在首
// 任务/角色名兜底。
function refreshTaskSubject(sessionId: string, prompt: string): void {
  void generateCoworkTaskSubject(
    sessionId,
    prompt,
    getCoworkStore().getAppLanguage() === 'en' ? 'en' : 'zh'
  ).then((subject) => {
    if (subject) scheduleAvatarTaskStatusPush();
  });
}

const MIN_MEMORY_USER_MEMORIES_MAX_ITEMS = 1;
const MAX_MEMORY_USER_MEMORIES_MAX_ITEMS = 60;

const resolveTaskWorkingDirectory = (workspaceRoot: string): string => {
  const resolvedWorkspaceRoot = path.resolve(workspaceRoot);
  fs.mkdirSync(resolvedWorkspaceRoot, { recursive: true });
  if (!fs.statSync(resolvedWorkspaceRoot).isDirectory()) {
    throw new Error(`Selected workspace is not a directory: ${resolvedWorkspaceRoot}`);
  }
  return resolvedWorkspaceRoot;
};

export const registerCoworkIpc = (): void => {
  ipcMain.handle('cowork:session:start', async (_event, options: {
    prompt: string;
    cwd?: string;
    systemPrompt?: string;
    title?: string;
    activeSkillIds?: string[];
    imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>;
    voiceMode?: boolean;
    agentId?: string;
    // 传入时复用既有会话（单任务"小赖"模式），不再新建
    sessionId?: string;
  }) => {
    try {
      const coworkStoreInstance = getCoworkStore();
      const config = coworkStoreInstance.getConfig();
      const systemPrompt = options.systemPrompt ?? config.systemPrompt;
      const selectedWorkspaceRoot = (options.cwd || config.workingDirectory || '').trim();

      if (!selectedWorkspaceRoot) {
        return {
          success: false,
          error: 'Please select a task folder before submitting.',
        };
      }

      let session: ReturnType<typeof coworkStoreInstance.createSession> | null = null;
      if (options.sessionId) {
        // 复用既有会话（保留标题），按需补齐运行参数
        const existing = coworkStoreInstance.getSession(options.sessionId);
        if (!existing) {
          return { success: false, error: `Session not found: ${options.sessionId}` };
        }
        coworkStoreInstance.updateSession(options.sessionId, {
          ...(existing.cwd ? {} : { cwd: resolveTaskWorkingDirectory(selectedWorkspaceRoot) }),
          ...(existing.systemPrompt ? {} : { systemPrompt }),
          ...(existing.agentId ? {} : { agentId: options.agentId || '' }),
        });
        session = existing;
      } else {
        // Generate title from first line of prompt
        const fallbackTitle = options.prompt.split('\n')[0].slice(0, 50) || 'New Session';
        const title = options.title?.trim() || fallbackTitle;
        const taskWorkingDirectory = resolveTaskWorkingDirectory(selectedWorkspaceRoot);

        session = coworkStoreInstance.createSession(
          title,
          taskWorkingDirectory,
          systemPrompt,
          config.executionMode || 'local',
          options.activeSkillIds || [],
          undefined,
          options.agentId || ''
        );
      }
      // Build metadata, include imageAttachments if present
      const messageMetadata: Record<string, unknown> = {};
      if (options.activeSkillIds?.length) {
        messageMetadata.skillIds = options.activeSkillIds;
      }
      if (options.imageAttachments?.length) {
        messageMetadata.imageAttachments = options.imageAttachments;
      }
      coworkStoreInstance.addMessage(session.id, {
        type: 'user',
        content: options.prompt,
        metadata: Object.keys(messageMetadata).length > 0 ? messageMetadata : undefined,
      });

      // 仅 agent-sdk runtime 需要探测应用内 API 模型可用性；claude/codex 复用各自 CLI 的
      // 登录与模型配置，跳过探测（否则无匹配 provider 时会误报并阻断 CLI 会话）。
      const agent = options.agentId ? getAgentStore().getAgent(options.agentId) : null;
      const agentRuntime = agent?.runtime ?? 'agent-sdk';
      if (agentRuntime === 'agent-sdk') {
        const probe = await probeCoworkModelReadiness();
        if (probe.ok === false) {
          coworkStoreInstance.updateSession(session.id, { status: 'error' });
          coworkStoreInstance.addMessage(session.id, {
            type: 'system',
            content: `Error: ${probe.error}`,
            metadata: { error: probe.error },
          });
          const failedSession = coworkStoreInstance.getSession(session.id) || {
            ...session,
            status: 'error' as const,
          };
          return { success: true, session: failedSession };
        }
      }

      const runner = getCoworkRunner();

      // Update session status to 'running' before starting async task
      // This ensures the frontend receives the correct status immediately
      coworkStoreInstance.updateSession(session.id, { status: 'running' });

      // Start the session asynchronously (skip initial user message since we already added it)
      runner.startSession(session.id, options.prompt, {
        skipInitialUserMessage: true,
        skillIds: options.activeSkillIds,
        workspaceRoot: selectedWorkspaceRoot,
        confirmationMode: 'modal',
        imageAttachments: options.imageAttachments,
        voiceMode: options.voiceMode ?? false,
        agentId: options.agentId,
      }).catch(error => {
        console.error('Cowork session error:', error);
      });

      // avatar 头顶任务框：新任务出现（startSession 异步注册活跃表，直推+延迟兜底）
      pushAvatarTaskStatus();
      scheduleAvatarTaskStatusPush();

      // 智能话术开启时异步提炼任务摘要（完成后刷新头顶任务卡标题）
      refreshTaskSubject(session.id, options.prompt || session.title);

      const sessionWithMessages = coworkStoreInstance.getSession(session.id) || {
        ...session,
        status: 'running' as const,
      };
      return { success: true, session: sessionWithMessages };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start session',
      };
    }
  });

  ipcMain.handle('cowork:session:continue', async (_event, options: {
    sessionId: string;
    prompt: string;
    systemPrompt?: string;
    activeSkillIds?: string[];
    imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>;
    voiceMode?: boolean;
    agentId?: string;
  }) => {
    try {
      const runner = getCoworkRunner();
      runner.continueSession(options.sessionId, options.prompt, {
        systemPrompt: options.systemPrompt,
        skillIds: options.activeSkillIds,
        imageAttachments: options.imageAttachments,
        voiceMode: options.voiceMode ?? false,
        agentId: options.agentId,
      }).catch(error => {
        console.error('Cowork continue error:', error);
      });

      scheduleAvatarTaskStatusPush();

      // 续跑新轮次刷新任务摘要：小赖单任务模式的后续任务走 continue 路径，
      // 头顶任务卡标题需跟随最新一轮 prompt（正常会话续聊同样刷新——单 agent 语义）
      refreshTaskSubject(options.sessionId, options.prompt);

      const session = getCoworkStore().getSession(options.sessionId);
      return { success: true, session };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to continue session',
      };
    }
  });

  ipcMain.handle('cowork:session:stop', async (_event, sessionId: string) => {
    try {
      const runner = getCoworkRunner();
      runner.stopSession(sessionId);
      scheduleAvatarTaskStatusPush();
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop session',
      };
    }
  });

  // avatar 窗口拉取当前任务状态（启动补帧：推送可能早于 avatar 窗口加载完成落空）
  ipcMain.handle('avatar:getTaskStatus', () => {
    try {
      return { tasks: aggregateAvatarTaskStatus(getCoworkRunner(), getCoworkStore()) };
    } catch {
      return { tasks: [] };
    }
  });

  ipcMain.handle('cowork:session:addMessage', async (_event, sessionId: string, message: { type: 'user' | 'assistant'; content: string; metadata?: any }) => {
    try {
      const coworkStoreInstance = getCoworkStore();
      const result = coworkStoreInstance.addMessage(sessionId, message);
      return { success: true, message: result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add message',
      };
    }
  });

  ipcMain.handle('cowork:session:create', async (_event, title: string, systemPrompt: string = '') => {
    try {
      const coworkStoreInstance = getCoworkStore();
      const session = coworkStoreInstance.createSession(title, '', systemPrompt);
      return { success: true, session };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create session',
      };
    }
  });

  ipcMain.handle('cowork:session:updateStatus', async (_event, sessionId: string, status: 'idle' | 'running' | 'completed' | 'error') => {
    try {
      const coworkStoreInstance = getCoworkStore();
      coworkStoreInstance.updateSession(sessionId, { status });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update session status',
      };
    }
  });

  ipcMain.handle('cowork:session:rename', async (_event, options: { sessionId: string; title: string }) => {
    try {
      const title = options.title.trim();
      if (!title) {
        return { success: false, error: 'Title is required' };
      }
      const coworkStoreInstance = getCoworkStore();
      coworkStoreInstance.updateSession(options.sessionId, { title });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to rename session',
      };
    }
  });

  // 会话页中途切换项目目录：更新会话 cwd（文件树/预览围栏/消息链接随之切换），
  // 并联动默认工作目录（下次新任务默认 + 技能根迁移）。注意已启动任务的 agent
  // 工作目录在启动时绑定，不随本调用变更。
  ipcMain.handle('cowork:session:setCwd', async (_event, options: { sessionId: string; cwd: string }) => {
    try {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      const rawCwd = typeof options?.cwd === 'string' ? options.cwd.trim() : '';
      if (!sessionId || !rawCwd) {
        return { success: false, error: 'Missing sessionId or cwd' };
      }
      const resolved = path.resolve(rawCwd);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        return { success: false, error: `Directory not found: ${resolved}` };
      }
      const coworkStoreInstance = getCoworkStore();
      if (!coworkStoreInstance.getSession(sessionId)) {
        return { success: false, error: `Session not found: ${sessionId}` };
      }
      coworkStoreInstance.updateSession(sessionId, { cwd: resolved });
      const previousWorkingDir = coworkStoreInstance.getConfig().workingDirectory;
      if ((previousWorkingDir || '') !== resolved) {
        coworkStoreInstance.setConfig({ workingDirectory: resolved });
        getSkillManager().handleWorkingDirectoryChange();
      }
      return { success: true, session: coworkStoreInstance.getSession(sessionId) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set session cwd',
      };
    }
  });

  ipcMain.handle('cowork:session:get', async (_event, sessionId: string) => {
    try {
      const session = getCoworkStore().getSession(sessionId);
      return { success: true, session };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get session',
      };
    }
  });

  ipcMain.handle('cowork:session:list', async () => {
    try {
      const sessions = getCoworkStore().listSessions();
      return { success: true, sessions };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list sessions',
      };
    }
  });

  // 账号及登录视图用量统计（三十一轮）：全表扫推导（turn 级 usage + 活跃日连续天数），纯本地
  ipcMain.handle('cowork:usageStats', async () => {
    try {
      const stats = getCoworkStore().collectUsageStats();
      return { success: true, stats };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to collect usage stats',
      };
    }
  });

  ipcMain.handle('cowork:permission:respond', async (_event, options: {
    requestId: string;
    result: PermissionResult;
  }) => {
    try {
      const runner = getCoworkRunner();
      runner.respondToPermission(options.requestId, options.result);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to respond to permission',
      };
    }
  });

  ipcMain.handle('cowork:voice:confirm', async (_event, options: {
    requestId: string;
    answer: string;
  }) => {
    try {
      const runner = getCoworkRunner();
      runner.respondVoiceConfirm(options.requestId, options.answer);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to respond to voice confirm',
      };
    }
  });

  ipcMain.handle('cowork:config:get', async () => {
    try {
      const config = getCoworkStore().getConfig();
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get config',
      };
    }
  });

  ipcMain.handle('cowork:config:set', async (_event, config: {
    workingDirectory?: string;
    executionMode?: 'auto' | 'local' | 'sandbox';
    memoryEnabled?: boolean;
    memoryImplicitUpdateEnabled?: boolean;
    memoryLlmJudgeEnabled?: boolean;
    memoryGuardLevel?: 'strict' | 'standard' | 'relaxed';
    memoryUserMemoriesMaxItems?: number;
    memoryTrajectoryEnabled?: boolean;
    memoryTrajectoryBatchEnabled?: boolean;
    memoryTrajectoryBatchHour?: number;
  }) => {
    try {
      const normalizedMemoryEnabled = typeof config.memoryEnabled === 'boolean'
        ? config.memoryEnabled
        : undefined;
      const normalizedMemoryImplicitUpdateEnabled = typeof config.memoryImplicitUpdateEnabled === 'boolean'
        ? config.memoryImplicitUpdateEnabled
        : undefined;
      const normalizedMemoryLlmJudgeEnabled = typeof config.memoryLlmJudgeEnabled === 'boolean'
        ? config.memoryLlmJudgeEnabled
        : undefined;
      const normalizedMemoryGuardLevel = config.memoryGuardLevel === 'strict'
        || config.memoryGuardLevel === 'standard'
        || config.memoryGuardLevel === 'relaxed'
        ? config.memoryGuardLevel
        : undefined;
      const normalizedMemoryUserMemoriesMaxItems =
        typeof config.memoryUserMemoriesMaxItems === 'number' && Number.isFinite(config.memoryUserMemoriesMaxItems)
          ? Math.max(
            MIN_MEMORY_USER_MEMORIES_MAX_ITEMS,
            Math.min(MAX_MEMORY_USER_MEMORIES_MAX_ITEMS, Math.floor(config.memoryUserMemoriesMaxItems))
          )
        : undefined;
      const normalizedMemoryTrajectoryEnabled = typeof config.memoryTrajectoryEnabled === 'boolean'
        ? config.memoryTrajectoryEnabled
        : undefined;
      const normalizedMemoryTrajectoryBatchEnabled = typeof config.memoryTrajectoryBatchEnabled === 'boolean'
        ? config.memoryTrajectoryBatchEnabled
        : undefined;
      const normalizedMemoryTrajectoryBatchHour =
        typeof config.memoryTrajectoryBatchHour === 'number' && Number.isFinite(config.memoryTrajectoryBatchHour)
          ? Math.max(0, Math.min(23, Math.floor(config.memoryTrajectoryBatchHour)))
        : undefined;
      const normalizedConfig = {
        ...config,
        memoryEnabled: normalizedMemoryEnabled,
        memoryImplicitUpdateEnabled: normalizedMemoryImplicitUpdateEnabled,
        memoryLlmJudgeEnabled: normalizedMemoryLlmJudgeEnabled,
        memoryGuardLevel: normalizedMemoryGuardLevel,
        memoryUserMemoriesMaxItems: normalizedMemoryUserMemoriesMaxItems,
        memoryTrajectoryEnabled: normalizedMemoryTrajectoryEnabled,
        memoryTrajectoryBatchEnabled: normalizedMemoryTrajectoryBatchEnabled,
        memoryTrajectoryBatchHour: normalizedMemoryTrajectoryBatchHour,
      };
      const previousWorkingDir = getCoworkStore().getConfig().workingDirectory;
      getCoworkStore().setConfig(normalizedConfig);
      if (normalizedConfig.workingDirectory !== undefined && normalizedConfig.workingDirectory !== previousWorkingDir) {
        getSkillManager().handleWorkingDirectoryChange();
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set config',
      };
    }
  });

  // 记忆条目管理（设置页「记忆」Tab 消费）
  ipcMain.handle('cowork:memory:listEntries', async (_event, input: {
    query?: string;
    status?: 'created' | 'stale' | 'deleted' | 'all';
    includeDeleted?: boolean;
    limit?: number;
    offset?: number;
  }) => {
    try {
      const entries = getCoworkStore().listUserMemories({
        query: input?.query?.trim() || undefined,
        status: input?.status || 'all',
        includeDeleted: Boolean(input?.includeDeleted),
        limit: input?.limit,
        offset: input?.offset,
      });
      return { success: true, entries };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list memory entries',
      };
    }
  });

  ipcMain.handle('cowork:memory:createEntry', async (_event, input: {
    text: string;
    confidence?: number;
    isExplicit?: boolean;
  }) => {
    try {
      const entry = getCoworkStore().createUserMemory({
        text: input.text,
        confidence: input.confidence,
        isExplicit: input?.isExplicit,
      });
      return { success: true, entry };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create memory entry',
      };
    }
  });

  ipcMain.handle('cowork:memory:updateEntry', async (_event, input: {
    id: string;
    text?: string;
    confidence?: number;
    status?: 'created' | 'stale' | 'deleted';
    isExplicit?: boolean;
  }) => {
    try {
      const entry = getCoworkStore().updateUserMemory({
        id: input.id,
        text: input.text,
        confidence: input.confidence,
        status: input.status,
        isExplicit: input.isExplicit,
      });
      if (!entry) {
        return { success: false, error: 'Memory entry not found' };
      }
      return { success: true, entry };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update memory entry',
      };
    }
  });

  ipcMain.handle('cowork:memory:deleteEntry', async (_event, input: {
    id: string;
  }) => {
    try {
      const success = getCoworkStore().deleteUserMemory(input.id);
      return success
        ? { success: true }
        : { success: false, error: 'Memory entry not found' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete memory entry',
      };
    }
  });

  ipcMain.handle('cowork:memory:getStats', async () => {
    try {
      const stats = getCoworkStore().getUserMemoryStats();
      return { success: true, stats };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get memory stats',
      };
    }
  });
};
