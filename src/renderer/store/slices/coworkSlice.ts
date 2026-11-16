import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type {
  CoworkSession,
  CoworkSessionSummary,
  CoworkMessage,
  CoworkConfig,
  CoworkPermissionRequest,
  CoworkSessionStatus,
} from '../../types/cowork';

export interface TaskItem {
  id: string;
  content: string;
  status: 'pending' | 'processing' | 'paused' | 'completed';
  createdAt: number;
}

interface CoworkState {
  sessions: CoworkSessionSummary[];
  currentSessionId: string | null;
  currentSession: CoworkSession | null;
  draftPrompt: string;
  unreadSessionIds: string[];
  isCoworkActive: boolean;
  isStreaming: boolean;
  pendingPermissions: CoworkPermissionRequest[];
  config: CoworkConfig;
  // 任务队列相关状态
  taskQueue: TaskItem[];
  currentTaskId: string | null;
  isProcessing: boolean;
}

const initialState: CoworkState = {
  sessions: [],
  currentSessionId: null,
  currentSession: null,
  draftPrompt: '',
  unreadSessionIds: [],
  isCoworkActive: false,
  isStreaming: false,
  pendingPermissions: [],
  config: {
    workingDirectory: '',
    systemPrompt: '',
    executionMode: 'local',
    memoryEnabled: true,
    memoryImplicitUpdateEnabled: true,
    memoryLlmJudgeEnabled: false,
    memoryGuardLevel: 'strict',
    memoryUserMemoriesMaxItems: 12,
    memoryTrajectoryEnabled: true,
    memoryTrajectoryBatchEnabled: false,
    memoryTrajectoryBatchHour: 21,
  },
  // 任务队列初始状态
  taskQueue: [],
  currentTaskId: null,
  isProcessing: false,
};

const markSessionRead = (state: CoworkState, sessionId: string | null) => {
  if (!sessionId) return;
  state.unreadSessionIds = state.unreadSessionIds.filter((id) => id !== sessionId);
};

const markSessionUnread = (state: CoworkState, sessionId: string) => {
  if (state.currentSessionId === sessionId) return;
  if (state.unreadSessionIds.includes(sessionId)) return;
  state.unreadSessionIds.push(sessionId);
};

const coworkSlice = createSlice({
  name: 'cowork',
  initialState,
  reducers: {
    setCoworkActive(state, action: PayloadAction<boolean>) {
      state.isCoworkActive = action.payload;
    },

    setSessions(state, action: PayloadAction<CoworkSessionSummary[]>) {
      state.sessions = action.payload;
      const validSessionIds = new Set(action.payload.map((session) => session.id));
      state.unreadSessionIds = state.unreadSessionIds.filter((id) => {
        return validSessionIds.has(id) && id !== state.currentSessionId;
      });
    },

    setCurrentSessionId(state, action: PayloadAction<string | null>) {
      state.currentSessionId = action.payload;
      markSessionRead(state, action.payload);
    },

    setCurrentSession(state, action: PayloadAction<CoworkSession | null>) {
      state.currentSession = action.payload;
      if (action.payload) {
        state.currentSessionId = action.payload.id;
        if (!action.payload.id.startsWith('temp-')) {
          const { id, title, status, pinned, createdAt, updatedAt } = action.payload;
          const summary: CoworkSessionSummary = {
            id,
            title,
            status,
            pinned: pinned ?? false,
            createdAt,
            updatedAt,
          };
          const sessionIndex = state.sessions.findIndex((session) => session.id === id);
          if (sessionIndex !== -1) {
            state.sessions[sessionIndex] = {
              ...state.sessions[sessionIndex],
              ...summary,
            };
          } else {
            state.sessions.unshift(summary);
          }
        }
        markSessionRead(state, action.payload.id);
      }
    },

    setDraftPrompt(state, action: PayloadAction<string>) {
      state.draftPrompt = action.payload;
    },

    addSession(state, action: PayloadAction<CoworkSession>) {
      const summary: CoworkSessionSummary = {
        id: action.payload.id,
        title: action.payload.title,
        status: action.payload.status,
        pinned: action.payload.pinned ?? false,
        createdAt: action.payload.createdAt,
        updatedAt: action.payload.updatedAt,
      };
      state.sessions.unshift(summary);
      state.currentSession = action.payload;
      state.currentSessionId = action.payload.id;
      markSessionRead(state, action.payload.id);
    },

    updateSessionStatus(state, action: PayloadAction<{ sessionId: string; status: CoworkSessionStatus }>) {
      const { sessionId, status } = action.payload;

      // Update in sessions list
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].status = status;
        state.sessions[sessionIndex].updatedAt = Date.now();
      }

      // Update current session if applicable
      if (state.currentSession?.id === sessionId) {
        state.currentSession.status = status;
        state.currentSession.updatedAt = Date.now();
        // Streaming state is tied to the currently opened session only
        state.isStreaming = status === 'running';
      }
    },

    addMessage(state, action: PayloadAction<{ sessionId: string; message: CoworkMessage }>) {
      const { sessionId, message } = action.payload;

      if (state.currentSession?.id === sessionId) {
        // 检查消息是否已存在（通过ID）
        const existsById = state.currentSession.messages.some((item) => item.id === message.id);
        
        // 对于来自流式处理的用户消息，只比对「尾部一条」防重复投递（loadSession 与
        // 流式消息交叠、IPC 重复投递都是刚插入那条的重复）。绝不能扫全历史：历史里
        // 任何同文本提问（如重复问天气）都会让新的提问被静默吞掉——表现为提问不上屏、
        // 回复正常，刷新（loadSession 全量加载不走此去重）后才显示。
        // quick-reply 乐观消息（msg-local-*）命中后直接 return 不触发主进程 emit，
        // 不存在「乐观消息+流式回传」双条场景，无需按前缀豁免。
        const isStreamUserMessage = message.type === 'user';
        const lastMessage = state.currentSession.messages[state.currentSession.messages.length - 1];
        const existsByContent = isStreamUserMessage
          ? Boolean(lastMessage && lastMessage.type === 'user' && lastMessage.content === message.content)
          : false;
        
        if (!existsById && !existsByContent) {
          state.currentSession.messages.push(message);
          state.currentSession.updatedAt = message.timestamp;
        }
      }

      // Update session in list
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].updatedAt = message.timestamp;
      }

      markSessionUnread(state, sessionId);
    },

    updateMessageContent(state, action: PayloadAction<{ sessionId: string; messageId: string; content: string }>) {
      const { sessionId, messageId, content } = action.payload;

      if (state.currentSession?.id === sessionId) {
        const messageIndex = state.currentSession.messages.findIndex(m => m.id === messageId);
        if (messageIndex !== -1) {
          state.currentSession.messages[messageIndex].content = content;
        }
      }

      markSessionUnread(state, sessionId);
    },

    setStreaming(state, action: PayloadAction<boolean>) {
      state.isStreaming = action.payload;
    },

    updateSessionTitle(state, action: PayloadAction<{ sessionId: string; title: string }>) {
      const { sessionId, title } = action.payload;
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].title = title;
        state.sessions[sessionIndex].updatedAt = Date.now();
      }
      if (state.currentSession?.id === sessionId) {
        state.currentSession.title = title;
        state.currentSession.updatedAt = Date.now();
      }
    },

    enqueuePendingPermission(state, action: PayloadAction<CoworkPermissionRequest>) {
      const alreadyQueued = state.pendingPermissions.some(
        (permission) => permission.requestId === action.payload.requestId
      );
      if (alreadyQueued) return;
      state.pendingPermissions.push(action.payload);
    },

    dequeuePendingPermission(state, action: PayloadAction<{ requestId?: string } | undefined>) {
      const requestId = action.payload?.requestId;
      if (!requestId) {
        state.pendingPermissions.shift();
        return;
      }
      state.pendingPermissions = state.pendingPermissions.filter(
        (permission) => permission.requestId !== requestId
      );
    },

    clearPendingPermissions(state) {
      state.pendingPermissions = [];
    },

    setConfig(state, action: PayloadAction<CoworkConfig>) {
      state.config = action.payload;
    },

    updateConfig(state, action: PayloadAction<Partial<CoworkConfig>>) {
      state.config = { ...state.config, ...action.payload };
    },

    clearCurrentSession(state) {
      state.currentSessionId = null;
      state.currentSession = null;
      state.isStreaming = false;
    },

    // 任务队列相关 actions
    addToQueue(state, action: PayloadAction<TaskItem>) {
      state.taskQueue.push(action.payload);
    },

    removeFromQueue(state, action: PayloadAction<string>) {
      state.taskQueue = state.taskQueue.filter(task => task.id !== action.payload);
    },

    updateTaskStatus(state, action: PayloadAction<{ taskId: string; status: TaskItem['status'] }>) {
      const task = state.taskQueue.find(t => t.id === action.payload.taskId);
      if (task) {
        task.status = action.payload.status;
      }
    },

    setCurrentTask(state, action: PayloadAction<string | null>) {
      state.currentTaskId = action.payload;
      state.isProcessing = action.payload !== null;
    },

    clearQueue(state) {
      state.taskQueue = [];
      state.currentTaskId = null;
      state.isProcessing = false;
    },

    // 一键清理（侧边栏任务队列）：只清排队/暂停/已完成任务，保留执行中任务与 currentTaskId
    clearQueuedTasks(state) {
      state.taskQueue = state.taskQueue.filter(task => task.status === 'processing');
    },

    pauseCurrentTask(state) {
      if (state.currentTaskId) {
        const task = state.taskQueue.find(t => t.id === state.currentTaskId);
        if (task) {
          task.status = 'paused';
        }
      }
    },

    completeCurrentTask(state) {
      if (state.currentTaskId) {
        const task = state.taskQueue.find(t => t.id === state.currentTaskId);
        if (task) {
          task.status = 'completed';
        }
        state.currentTaskId = null;
        state.isProcessing = false;
      }
    },

    resumePausedTask(state) {
      const pausedTask = state.taskQueue.find(t => t.status === 'paused');
      if (pausedTask) {
        pausedTask.status = 'processing';
        state.currentTaskId = pausedTask.id;
        state.isProcessing = true;
      }
    },
  },
});

export const {
  setCoworkActive,
  setSessions,
  setCurrentSessionId,
  setCurrentSession,
  setDraftPrompt,
  addSession,
  updateSessionStatus,
  addMessage,
  updateMessageContent,
  setStreaming,
  updateSessionTitle,
  enqueuePendingPermission,
  dequeuePendingPermission,
  clearPendingPermissions,
  setConfig,
  updateConfig,
  clearCurrentSession,
  // 任务队列相关 actions
  addToQueue,
  removeFromQueue,
  updateTaskStatus,
  setCurrentTask,
  clearQueue,
  clearQueuedTasks,
  pauseCurrentTask,
  resumePausedTask,
  completeCurrentTask,
} = coworkSlice.actions;

export default coworkSlice.reducer;
