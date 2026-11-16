import type { AgentConfig, AgentConfigCreate } from './agent';
import type { Persona } from '../../main/types/persona';
import type { ExternalMcpServer } from './mcp';
import type { WorkspaceDirEntry } from './workspace';
import type {
  IMPlatform,
  IMGatewayConfig,
  IMGatewayStatus,
  IMMessage,
  IMConnectivityTestResult,
} from './im';
import type {
  ScheduledTask,
  ScheduledTaskInput,
  ScheduledTaskRun,
  ScheduledTaskStatusEvent,
  ScheduledTaskRunEvent,
} from './scheduledTask';
import type {
  InternalTaskRun,
} from './internalTask';
interface ApiResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  data: any;
  error?: string;
}

interface ApiStreamResponse {
  ok: boolean;
  status: number;
  statusText: string;
  error?: string;
}

/** ASR 模型注册表条目（主进程 asrModelService 扫描内置 + userData/asr 生成） */
interface AsrModelInfo {
  id: string;
  /** 展示名（zh/en 来自目录 asr.json 元数据，缺省回落目录名） */
  name: string;
  nameEn: string;
  description?: string;
  descriptionEn?: string;
  /** transducer（支持热词）/ ctc */
  layout: 'transducer' | 'ctc';
  source: 'builtin' | 'user';
  /** 设置页热词区块是否展示 */
  hotwords: boolean;
}

/** Piper 离线音色注册表条目（主进程扫描内置 + userData/tts 生成） */
interface PiperVoiceListInfo {
  voiceId: string;
  name: string;
  nameEn: string;
  description?: string;
  descriptionEn?: string;
  gender?: 'male' | 'female' | 'child';
  source: 'builtin' | 'user';
}

// Cowork types for IPC
interface CoworkSession {
  id: string;
  title: string;
  agentId: string;
  claudeSessionId: string | null;
  status: 'idle' | 'running' | 'completed' | 'error';
  pinned: boolean;
  cwd: string;
  systemPrompt: string;
  executionMode: 'auto' | 'local' | 'sandbox';
  activeSkillIds: string[];
  messages: CoworkMessage[];
  createdAt: number;
  updatedAt: number;
}

interface CoworkMessage {
  id: string;
  type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
  content: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

interface CoworkSessionSummary {
  id: string;
  title: string;
  status: 'idle' | 'running' | 'completed' | 'error';
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

/** 账号及登录视图用量统计（主进程全表扫推导值，三十一轮） */
export interface CoworkUsageStats {
  /** 累计 token（input+output+cacheRead+cacheCreation 全求和） */
  totalTokens: number;
  /** 单日 token 合计峰值 */
  peakDayTokens: number;
  /** 单轮（任务）最长用时 ms */
  longestTaskMs: number;
  /** 最长连续活跃天数 */
  longestStreakDays: number;
  /** 当前连续活跃天数（今日未活跃自昨日起算） */
  currentStreakDays: number;
  /** 最早一条消息日期 'YYYY-MM-DD'（统计起点；空库 ''） */
  sinceDate: string;
}

interface CoworkConfig {
  workingDirectory: string;
  systemPrompt: string;
  executionMode: 'auto' | 'local' | 'sandbox';
  memoryEnabled: boolean;
  memoryImplicitUpdateEnabled: boolean;
  memoryLlmJudgeEnabled: boolean;
  memoryGuardLevel: 'strict' | 'standard' | 'relaxed';
  memoryUserMemoriesMaxItems: number;
  memoryTrajectoryEnabled: boolean;
  memoryTrajectoryBatchEnabled: boolean;
  memoryTrajectoryBatchHour: number;
}

type CoworkConfigUpdate = Partial<Pick<
  CoworkConfig,
  | 'workingDirectory'
  | 'executionMode'
  | 'memoryEnabled'
  | 'memoryImplicitUpdateEnabled'
  | 'memoryLlmJudgeEnabled'
  | 'memoryGuardLevel'
  | 'memoryUserMemoriesMaxItems'
  | 'memoryTrajectoryEnabled'
  | 'memoryTrajectoryBatchEnabled'
  | 'memoryTrajectoryBatchHour'
>>;

interface CoworkUserMemoryEntry {
  id: string;
  text: string;
  confidence: number;
  isExplicit: boolean;
  status: 'created' | 'stale' | 'deleted';
  scope: 'all' | 'agent-sdk' | 'claude' | 'codex';
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
}

interface CoworkMemoryStats {
  total: number;
  created: number;
  stale: number;
  deleted: number;
  explicit: number;
  implicit: number;
}

interface CoworkPermissionRequest {
  sessionId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  requestId: string;
  toolUseId?: string | null;
}

interface CoworkApiConfig {
  apiKey: string;
  baseURL: string;
  model: string;
  apiType?: 'anthropic' | 'openai';
}

interface CoworkSandboxStatus {
  supported: boolean;
  runtimeReady: boolean;
  imageReady: boolean;
  downloading: boolean;
  progress?: CoworkSandboxProgress;
  error?: string | null;
}

interface CoworkSandboxProgress {
  stage: 'runtime' | 'image';
  received: number;
  total?: number;
  percent?: number;
  url?: string;
}

interface WindowState {
  isMaximized: boolean;
  isFullscreen: boolean;
  isFocused: boolean;
}

/** 全屏舞台背景配置（stage_config KV；与渲染层 stage/stageBackgrounds.ts 同构） */
interface StageBackgroundShape {
  type: 'none' | 'preset' | 'custom';
  presetId?: string;
  customPath?: string;
}

/** 全屏舞台模型布局：x=中心X / y=脚底Y / h=模型高度（舞台窗宽高比例 0~1），随背景各自记忆 */
interface StageLayoutShape {
  x: number;
  y: number;
  h: number;
}

interface Skill {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  isOfficial: boolean;
  isBuiltIn: boolean;
  updatedAt: number;
  prompt: string;
  skillPath: string;
}

// 邮箱技能（imap-smtp-email）连通性测试结果
type EmailConnectivityCheckCode = 'imap_connection' | 'smtp_connection';
type EmailConnectivityCheckLevel = 'pass' | 'fail';
type EmailConnectivityVerdict = 'pass' | 'fail';

export interface EmailConnectivityCheck {
  code: EmailConnectivityCheckCode;
  level: EmailConnectivityCheckLevel;
  message: string;
  durationMs: number;
}

export interface EmailConnectivityTestResult {
  testedAt: number;
  verdict: EmailConnectivityVerdict;
  checks: EmailConnectivityCheck[];
}

// 邮箱主视图（MailView，mail:* IPC → mailService → mail-bridge）数据类型
export interface MailFolder {
  name: string;
  delimiter?: string;
  special?: boolean;
}

export interface MailMessageSummary {
  uid: number;
  /** 归属目录（聚合视图跨目录合并后定位用） */
  folder: string;
  messageId: string | null;
  inReplyTo: string | null;
  /** References 根 Message-ID 归一（线程聚合键，二期事项融合用） */
  threadKey: string | null;
  from: string;
  to: string;
  subject: string;
  date: string | null;
  seen: boolean;
}

export interface MailListResult {
  folder: string;
  uidvalidity: number;
  uidnext: number;
  messages: MailMessageSummary[];
}

export interface MailAttachmentMeta {
  filename: string;
  contentType: string;
  size: number;
  cid: string | null;
}

export interface MailMessageDetail extends MailMessageSummary {
  folder: string;
  cc: string;
  html: string | null;
  text: string | null;
  attachments: MailAttachmentMeta[];
}

export interface MailState {
  configured: boolean;
  account: string;
  watchedFolders: string[];
  lastSyncAt: number | null;
  /** 定时批量提炼（§4.3，默认关） */
  autoExtract: boolean;
  extractHour: number;
}

export interface MailSyncResult {
  folders: MailFolder[];
  watched: MailListResult[];
}

// ==================== 邮件 × 事项归档（二期） ====================

/** 归档索引行（mail_messages 表，MailArchiveEntry 镜像） */
export interface MailArchiveEntry {
  id: string;
  folder: string;
  uid: number;
  messageId: string | null;
  threadKey: string | null;
  subject: string;
  from: string;
  date: string | null;
  snippet: string;
  matterId: string | null;
  archivedAt: number;
}

/** 归档写入入参（快照由归档时的渲染层携带，主进程不回读邮件） */
export interface MailArchiveInput {
  folder: string;
  uid: number;
  messageId?: string | null;
  threadKey?: string | null;
  subject?: string;
  from?: string;
  date?: string | null;
  snippet?: string;
}

type CoworkPermissionResult =
  | {
      behavior: 'allow';
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: Record<string, unknown>[];
      toolUseID?: string;
    }
  | {
      behavior: 'deny';
      message: string;
      interrupt?: boolean;
      toolUseID?: string;
    };

interface McpServerConfigIPC {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  transportType: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  isBuiltIn: boolean;
  githubUrl?: string;
  registryId?: string;
  createdAt: number;
  updatedAt: number;
}

interface CliBinaryStatus {
  path: string | null;
  version: string | null;
}

/** CLI 详情：path/version 之外附默认模型与其配置文件来源 */
export interface CliBinaryDetail {
  path: string | null;
  version: string | null;
  model: string | null;
  configPath: string | null;
}

interface CliStatus {
  claude: CliBinaryStatus;
  codex: CliBinaryStatus;
}

/** 语音输入配置（配置读写保留，供设置界面与后续运行时使用） */
interface VoiceInputConfig {
  enabled: boolean;
  asrModel: string;
  /** 会议转写模型（本地模型 id；缺省 zipformer-small-ctc-zh） */
  meetingAsrModel?: string;
  /** 热词（每行一个），仅 transducer 本地模型生效 */
  hotwords?: string;
  smartRewrite: boolean;
  overlayPosition?: { x: number; y: number } | null;
  /** 浮层胶囊样式：classic（原始无时长）/ stack（时长+麦克风竖排居中）/ inline（波纹+时长+麦克风） */
  overlayStyle?: 'classic' | 'stack' | 'inline';
  /** 浮层是否显示上方说话文本框（默认 true） */
  overlayShowText?: boolean;
  /** 只读运行时信息：实际生效的会议模式快捷键（Win+Alt+M 被占用时自动降级，如 Super+Alt+N） */
  meetingShortcut?: string;
  /** 只读运行时信息：实际生效的语音模式快捷键（Win+Alt+C 被占用时自动降级） */
  voiceModeShortcut?: string;
  /** 只读运行时信息：会议模式当前状态（浮层窗口首次加载时用于补红色胶囊状态） */
  meetingState?: 'idle' | 'recording';
}

/** 语音输入历史记录（时间线）：一次按快捷键说完的话 */
export interface VoiceHistoryRecord {
  id: string;
  startedAt: number;
  endedAt: number;
  rawText: string;
  text: string;
  asrModel: string;
  sampleRate: number;
  durationMs: number;
  audioPath: string | null;
  createdAt: number;
  /** 归属事项（LLM 归类后写入；null=未归属） */
  matterId: string | null;
  /** pending 待处理 / assigned 已归属 / skipped 琐碎内容不归属 */
  matterStatus: string;
  /** 多主题拆分的父记录 id（null/未填=根记录）。时间线只显示根记录 */
  parentId?: string | null;
}

/** 事项：多条语音记录聚合，持有大模型生成的总结 */
export interface MatterRecord {
  id: string;
  name: string;
  summary: string;
  /** 总结 JSON：{ issues, points, decisions, openQuestions: string[] } */
  analysis: string | null;
  /** pending / processing / done / failed */
  analysisStatus: string;
  createdAt: number;
  updatedAt: number;
  /** 完结时间戳（0=进行中）；完结后不再参与归类/提炼，同名新内容另建新事项 */
  completedAt: number;
}

export interface MatterListItem extends MatterRecord {
  segmentCount: number;
  /** 归档邮件数（二期三源之一；老 IPC 无此字段时兜底 0） */
  mailCount?: number;
}

interface IElectronAPI {
  platform: string;
  arch: string;
  store: {
    get: (key: string) => Promise<any>;
    set: (key: string, value: any) => Promise<void>;
    remove: (key: string) => Promise<void>;
    patch: (key: string, patch: Record<string, unknown>) => Promise<{ success: boolean }>;
  };
  skills: {
    list: () => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    setEnabled: (options: { id: string; enabled: boolean }) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    download: (source: string) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    /** 同步本软件安装的技能到本地 CLI 技能目录（claude → ~/.claude/skills，codex → ~/.codex/skills） */
    syncToCli: (options: { id: string; target: 'claude' | 'codex' }) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    getRoot: () => Promise<{ success: boolean; path?: string; error?: string }>;
    autoRoutingPrompt: () => Promise<{ success: boolean; prompt?: string | null; error?: string }>;
    getConfig: (skillId: string) => Promise<{ success: boolean; config?: Record<string, string>; error?: string }>;
    setConfig: (skillId: string, config: Record<string, string>) => Promise<{ success: boolean; error?: string }>;
    testEmailConnectivity: (
      skillId: string,
      config: Record<string, string>
    ) => Promise<{ success: boolean; result?: EmailConnectivityTestResult; error?: string }>;
    onChanged: (callback: () => void) => () => void;
  };
  /** 工作区文件浏览（会话页文件树 + 内建预览器；root 为围栏根=会话 cwd，主进程校验路径不得越出） */
  workspace: {
    readDir: (root: string, dirPath?: string) => Promise<{ success: boolean; entries?: WorkspaceDirEntry[]; truncated?: boolean; error?: string }>;
    readText: (root: string, filePath: string) => Promise<{ success: boolean; text?: string; error?: string }>;
    readFileBase64: (root: string, filePath: string) => Promise<{ success: boolean; base64?: string; mime?: string; error?: string }>;
    /** tianlai-file:// 协议围栏根声明（null 清除：无活动预览时协议一律 403） */
    setActiveRoot: (root: string | null) => Promise<{ success: boolean }>;
  };
  /** 邮箱主视图（MailView）：状态/目录/列表/详情/标记已读/附件/关注目录/同步 */
  mail: {
    getState: () => Promise<{ success: boolean; state?: MailState; error?: string }>;
    getCachedFolders: () => Promise<{ success: boolean; folders?: MailFolder[]; error?: string }>;
    listFolders: () => Promise<{ success: boolean; folders?: MailFolder[]; error?: string }>;
    getCachedMessages: (folder: string) => Promise<{ success: boolean; messages?: MailMessageSummary[]; error?: string }>;
    listMessages: (folder: string, limit?: number) => Promise<{ success: boolean; result?: MailListResult; error?: string }>;
    getMessage: (folder: string, uid: number) => Promise<{ success: boolean; message?: MailMessageDetail; error?: string }>;
    markSeen: (folder: string, uids: number[]) => Promise<{ success: boolean; error?: string }>;
    getAttachment: (
      folder: string,
      uid: number,
      filename: string
    ) => Promise<{ success: boolean; attachment?: { filename: string; contentType: string; base64: string }; error?: string }>;
    setWatchedFolders: (folders: string[]) => Promise<{ success: boolean; watchedFolders?: string[]; error?: string }>;
    sync: () => Promise<{ success: boolean; folders?: MailFolder[]; watched?: MailListResult[]; error?: string }>;
    archive: (
      messages: MailArchiveInput[],
      matterId: string
    ) => Promise<{ success: boolean; count?: number; error?: string }>;
    detach: (folder: string, uid: number) => Promise<{ success: boolean; error?: string }>;
    getArchiveIndex: () => Promise<{ success: boolean; entries?: MailArchiveEntry[]; error?: string }>;
    setAutoExtract: (
      enabled: boolean,
      hour: number
    ) => Promise<{ success: boolean; autoExtract?: boolean; extractHour?: number; error?: string }>;
    reportExtract: (days: string[], ok: boolean) => Promise<{ success: boolean; error?: string }>;
    /** 新邮件播报（三期前移）：摘要文本回传 → 虚拟人 */
    announce: (text: string) => Promise<{ success: boolean; error?: string }>;
  };
  // IM 机器人域（8 平台网关配置/启停/连通性）
  imBot: {
    getConfig: () => Promise<{ success: boolean; config?: IMGatewayConfig; error?: string }>;
    setConfig: (config: Partial<IMGatewayConfig>) => Promise<{ success: boolean; error?: string }>;
    startGateway: (platform: IMPlatform) => Promise<{ success: boolean; error?: string }>;
    stopGateway: (platform: IMPlatform) => Promise<{ success: boolean; error?: string }>;
    testGateway: (
      platform: IMPlatform,
      configOverride?: Partial<IMGatewayConfig>
    ) => Promise<{ success: boolean; result?: IMConnectivityTestResult; error?: string }>;
    getStatus: () => Promise<{ success: boolean; status?: IMGatewayStatus; error?: string }>;
    onStatusChange: (callback: (status: IMGatewayStatus) => void) => () => void;
    onMessageReceived: (callback: (message: IMMessage) => void) => () => void;
  };
  mcp: {
    list: () => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    create: (data: any) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    update: (id: string, data: any) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    setEnabled: (options: { id: string; enabled: boolean }) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    /** 本机其他工具配置文件里的 MCP server 只读扫描（Claude Code / Claude Desktop / Codex / Cursor） */
    listExternal: () => Promise<{ success: boolean; servers?: ExternalMcpServer[]; error?: string }>;
  };
  api: {
    fetch: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      /** 二进制 body 经 IPC 结构化克隆透传 */
      body?: string | ArrayBuffer;
    }) => Promise<ApiResponse>;
    stream: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
      requestId: string;
    }) => Promise<ApiStreamResponse>;
    cancelStream: (requestId: string) => Promise<boolean>;
    onStreamData: (requestId: string, callback: (chunk: string) => void) => () => void;
    onStreamDone: (requestId: string, callback: () => void) => () => void;
    onStreamError: (requestId: string, callback: (error: string) => void) => () => void;
    onStreamAbort: (requestId: string, callback: () => void) => () => void;
  };
  getApiConfig: () => Promise<CoworkApiConfig | null>;
  checkApiConfig: (options?: { probeModel?: boolean }) => Promise<{ hasConfig: boolean; config: CoworkApiConfig | null; error?: string }>;
  saveApiConfig: (config: CoworkApiConfig) => Promise<{ success: boolean; error?: string }>;
  generateSessionTitle: (userInput: string | null) => Promise<string>;
  getRecentCwds: (limit?: number) => Promise<string[]>;
  ipcRenderer: {
    send: (channel: string, ...args: any[]) => void;
    on: (channel: string, func: (...args: any[]) => void) => () => void;
  };
  window: {
    minimize: () => void;
    toggleMaximize: () => void;
    close: () => void;
    isMaximized: () => Promise<boolean>;
    showSystemMenu: (position: { x: number; y: number }) => void;
    onStateChanged: (callback: (state: WindowState) => void) => () => void;
  };
  cowork: {
    startSession: (options: { prompt: string; agentId?: string; cwd?: string; systemPrompt?: string; title?: string; activeSkillIds?: string[]; imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>; voiceMode?: boolean }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    continueSession: (options: { sessionId: string; prompt: string; agentId?: string; systemPrompt?: string; activeSkillIds?: string[]; imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>; voiceMode?: boolean }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    stopSession: (sessionId: string) => Promise<{ success: boolean; error?: string }>;
    addMessage: (sessionId: string, message: { type: 'user' | 'assistant'; content: string; metadata?: any }) => Promise<{ success: boolean; message?: CoworkMessage; error?: string }>;
    updateSessionStatus: (sessionId: string, status: CoworkSession['status']) => Promise<{ success: boolean; error?: string }>;
    createSession: (title: string, systemPrompt?: string) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    renameSession: (options: { sessionId: string; title: string }) => Promise<{ success: boolean; error?: string }>;
    setSessionCwd: (options: { sessionId: string; cwd: string }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    getSession: (sessionId: string) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    listSessions: () => Promise<{ success: boolean; sessions?: CoworkSessionSummary[]; error?: string }>;
    /** 账号及登录视图用量统计（全表扫推导：token 累计/单日峰值/最长任务/连续天数，纯本地） */
    usageStats: () => Promise<{ success: boolean; stats?: CoworkUsageStats; error?: string }>;
    respondToPermission: (options: { requestId: string; result: CoworkPermissionResult }) => Promise<{ success: boolean; error?: string }>;
    getConfig: () => Promise<{ success: boolean; config?: CoworkConfig; error?: string }>;
    setConfig: (config: CoworkConfigUpdate) => Promise<{ success: boolean; error?: string }>;
    listMemoryEntries: (input: {
      query?: string;
      status?: 'created' | 'stale' | 'deleted' | 'all';
      includeDeleted?: boolean;
      limit?: number;
      offset?: number;
    }) => Promise<{ success: boolean; entries?: CoworkUserMemoryEntry[]; error?: string }>;
    createMemoryEntry: (input: {
      text: string;
      confidence?: number;
      isExplicit?: boolean;
    }) => Promise<{ success: boolean; entry?: CoworkUserMemoryEntry; error?: string }>;
    updateMemoryEntry: (input: {
      id: string;
      text?: string;
      confidence?: number;
      status?: 'created' | 'stale' | 'deleted';
      isExplicit?: boolean;
    }) => Promise<{ success: boolean; entry?: CoworkUserMemoryEntry; error?: string }>;
    deleteMemoryEntry: (input: { id: string }) => Promise<{ success: boolean; error?: string }>;
    getMemoryStats: () => Promise<{ success: boolean; stats?: CoworkMemoryStats; error?: string }>;
    onStreamMessage: (callback: (data: { sessionId: string; message: CoworkMessage }) => void) => () => void;
    onStreamMessageUpdate: (callback: (data: { sessionId: string; messageId: string; content: string }) => void) => () => void;
    onStreamPermission: (callback: (data: { sessionId: string; request: CoworkPermissionRequest }) => void) => () => void;
    onStreamComplete: (callback: (data: { sessionId: string; claudeSessionId: string | null }) => void) => () => void;
    onStreamError: (callback: (data: { sessionId: string; error: string }) => void) => () => void;
    onStreamTtsSegment: (callback: (data: { sessionId: string; segment: { messageId: string | null; kind: string; text: string; actions?: any | null } }) => void) => () => void;
    onStreamVoiceConfirmRequest: (callback: (data: { sessionId: string; request: { requestId: string; messageId: string | null; text: string } }) => void) => () => void;
    onStreamVoiceCloseRequest: (callback: (data: { sessionId: string; data: { text: string } }) => void) => () => void;
    respondVoiceConfirm: (options: { requestId: string; answer: string }) => Promise<{ success: boolean; error?: string }>;
  };
  scheduledTasks: {
    list: () => Promise<{ success: boolean; tasks?: ScheduledTask[]; error?: string }>;
    get: (id: string) => Promise<{ success: boolean; task?: ScheduledTask | null; error?: string }>;
    create: (input: ScheduledTaskInput) => Promise<{ success: boolean; task?: ScheduledTask; error?: string }>;
    update: (id: string, input: Partial<ScheduledTaskInput>) => Promise<{ success: boolean; task?: ScheduledTask; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; result?: boolean; error?: string }>;
    toggle: (id: string, enabled: boolean) => Promise<{ success: boolean; task?: ScheduledTask; warning?: string | null; error?: string }>;
    runManually: (id: string) => Promise<{ success: boolean; error?: string }>;
    stop: (id: string) => Promise<{ success: boolean; result?: boolean; error?: string }>;
    listRuns: (taskId: string, limit?: number, offset?: number) => Promise<{ success: boolean; runs?: ScheduledTaskRun[]; error?: string }>;
    onStatusUpdate: (callback: (data: ScheduledTaskStatusEvent) => void) => () => void;
    onRunUpdate: (callback: (data: ScheduledTaskRunEvent) => void) => () => void;
  };
  internalTasks: {
    /** 内部任务中心：最近运行列表（跨任务倒序）/会话反查（时间统一 ms）/手动终止运行中会话 */
    listRecentRuns: (source?: InternalTaskRun['source'], limit?: number) => Promise<{ success: boolean; runs?: InternalTaskRun[]; error?: string }>;
    locateBySession: (sessionId: string) => Promise<{ success: boolean; run?: InternalTaskRun | null; error?: string }>;
    stopSession: (sessionId: string) => Promise<{ success: boolean; error?: string }>;
  };
  dialog: {
    selectDirectory: () => Promise<{ success: boolean; path: string | null }>;
    selectFile: (options?: { title?: string; filters?: { name: string; extensions: string[] }[] }) => Promise<{ success: boolean; path: string | null }>;
    selectFiles: (options?: { title?: string; filters?: { name: string; extensions: string[] }[] }) => Promise<{ success: boolean; paths: string[] }>;
    saveInlineFile: (options: { dataBase64: string; fileName?: string; mimeType?: string; cwd?: string }) => Promise<{ success: boolean; path: string | null; error?: string }>;
    readFileAsDataUrl: (filePath: string) => Promise<{ success: boolean; dataUrl?: string; error?: string }>;
  };
  /** 全屏舞台（虚拟主持人）：设置页入口——开/关/切窗 + 状态回显 + 背景/布局配置 */
  stage: {
    open: () => Promise<{ success: boolean }>;
    close: () => Promise<{ success: boolean }>;
    toggle: () => Promise<{ success: boolean }>;
    getState: () => Promise<{ live: boolean; open: boolean; background: StageBackgroundShape; layout: StageLayoutShape }>;
    setBackground: (background: StageBackgroundShape) => Promise<{ success: boolean; background: StageBackgroundShape; layout: StageLayoutShape }>;
    setLayout: (layout: StageLayoutShape) => Promise<{ success: boolean; layout: StageLayoutShape }>;
    /** 舞台存活沿（ready 握手完成/关闭）：主窗 ttsService 据此切播报路由（形象关闭时舞台即展示面） */
    onStateChanged: (callback: (state: { open: boolean; live: boolean }) => void) => () => void;
  };
  shell: {
    openPath: (filePath: string) => Promise<{ success: boolean; error?: string }>;
    showItemInFolder: (filePath: string) => Promise<{ success: boolean; error?: string }>;
    openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;
  };
  autoLaunch: {
    get: () => Promise<{ enabled: boolean }>;
    set: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  };
  appInfo: {
    getVersion: () => Promise<string>;
    getSystemLocale: () => Promise<string>;
  };
  identity: {
    get: () => Promise<{
      clientId: string;
      usernameSource: 'real' | 'anonymous';
      username: string;
      channel: 'stable' | 'beta';
      buildTime: string;
      apiBase: string;
    } | null>;
    setUsername: (username: string) => Promise<{
      success: boolean;
      error?: string;
      data?: { clientId: string; usernameSource: 'real' | 'anonymous'; username: string };
    }>;
  };
  login: {
    getStatus: () => Promise<{
      needLogin: boolean;
      /** 英文名（归集用） */
      username: string | null;
      /** 全名（如 "zhangsan(张三)"，可能为 null） */
      userFullName: string | null;
      /** 中文名（从全名解析，可能为 null） */
      chineseName: string | null;
      /** 展示名：全名优先，缺省英文名 */
      displayName: string | null;
      suggestedUsername: string;
    }>;
    agree: (username: string) => Promise<{ success: boolean; error?: string; data?: { username: string } }>;
    decline: () => Promise<{ success: boolean }>;
    logout: () => Promise<{ success: boolean; error?: string }>;
  };
  devtools: {
    toggle: () => Promise<{ success: boolean; error?: string }>;
  };
  log: {
    getPath: () => Promise<string>;
    openFolder: () => Promise<void>;
    exportZip: () => Promise<{
      success: boolean;
      canceled?: boolean;
      path?: string;
      missingEntries?: string[];
      error?: string;
    }>;
  };
  customVoice: {
    list: () => Promise<{ success: boolean; voices?: Array<{ voiceId: string; name: string; description: string; gender?: 'male' | 'female' | 'child'; engine?: string }>; error?: string }>;
    save: (options: { voiceId: string; name: string; description: string; gender?: 'male' | 'female' | 'child'; engine?: string }) => Promise<{ success: boolean; error?: string }>;
    delete: (voiceId: string, engine: string) => Promise<{ success: boolean; error?: string }>;
  };
  persona: {
    getAll: () => Promise<{ success: boolean; personas?: Persona[]; activePersonaId?: string | null; error?: string }>;
    getActive: () => Promise<{ success: boolean; persona?: Persona | null; error?: string }>;
    create: (options: { name: string; vrmModelPath?: string | null; rendererId?: 'vrm' | 'pet'; petId?: string | null; voiceId?: string; ttsEngine?: Persona['ttsEngine']; systemPrompt?: string }) =>
      Promise<{ success: boolean; persona?: Persona; error?: string }>;
    update: (id: string, patch: { name?: string; vrmModelPath?: string | null; rendererId?: 'vrm' | 'pet'; petId?: string | null; voiceId?: string; ttsEngine?: Persona['ttsEngine']; systemPrompt?: string }) =>
      Promise<{ success: boolean; persona?: Persona; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    setActive: (id: string) => Promise<{ success: boolean; persona?: Persona; error?: string }>;
    onChanged: (callback: (data: { personas: Persona[]; activePersonaId: string | null; appliedVoiceId?: string; appliedVoiceEngine?: Persona['ttsEngine'] }) => void) => () => void;
  };
  permissions: {
    checkCalendar: () => Promise<{ success: boolean; status?: string; error?: string; autoRequested?: boolean }>;
    requestCalendar: () => Promise<{ success: boolean; granted?: boolean; status?: string; error?: string }>;
  };
  intent: {
    list: () => Promise<{ success: boolean; intents?: any[]; error?: string }>;
    get: (id: string) => Promise<{ success: boolean; intent?: any; error?: string }>;
    save: (options: { id: string; name: string; description: string; actionId: string; isPreset: boolean; response?: string }) => Promise<{ success: boolean; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; error?: string }>;
    listCorpus: (intentId: string) => Promise<{ success: boolean; corpusList?: any[]; error?: string }>;
    addCorpus: (options: { intentId: string; corpusId: string; text: string }) => Promise<{ success: boolean; error?: string }>;
    removeCorpus: (options: { intentId: string; corpusId: string }) => Promise<{ success: boolean; error?: string }>;
  };
  networkStatus: {
    send: (status: 'online' | 'offline') => void;
  };
  avatar: {
    getConfig: () => Promise<any>;
    getEnabled: () => Promise<boolean>;
    setEnabled: (enabled: boolean) => Promise<{ success: boolean }>;
    show: () => Promise<{ success: boolean }>;
    hide: () => Promise<{ success: boolean }>;
    setState: (state: string) => Promise<{ success: boolean }>;
    testSpeak: (text: string) => Promise<{ success: boolean }>;
    stopSpeak: () => Promise<void>;
    onVisibilityChanged: (callback: (data: { visible: boolean }) => void) => () => void;
    onSpeakingChanged: (callback: (data: { speaking: boolean }) => void) => () => void;
    speakWithOptions: (opts: { text: string; kind?: string; actions?: any | null; voiceId?: string; ttsEngine?: Persona['ttsEngine']; speechRate?: number; sessionId?: string }) => Promise<{ success: boolean }>;
    // VRM 模型目录化：vrm.json 元数据（displayName/gender/description）；builtin 走静态路径，user 走 user-vrm:// 标记 + IPC 二进制
    listVrmModels: () => Promise<{
      id: string;
      fileName: string;
      displayName: string;
      description?: string;
      gender?: 'female' | 'male' | 'child' | 'unset';
      source: 'builtin' | 'user';
      staticPath: string;
      thumbPath?: string;
      thumbDataUrl?: string;
    }[]>;
    readVrmModel: (pathMarker: string) => Promise<Uint8Array | false>;
    onVrmListChanged: (callback: () => void) => () => void;
    // BVH 动作注册表：目录化动态列表（motion.json 元数据）；builtin 走静态路径，user 走 user-bvh:// 标记 + IPC 文本
    listBvhMotions: () => Promise<{
      id: string;
      file: string;
      zh: string;
      en: string;
      group: 'dance' | 'martial' | 'locomotion' | 'idle';
      source: 'builtin' | 'user';
      path: string;
    }[]>;
    readBvhMotion: (pathMarker: string) => Promise<string | false>;
    getBvhPromptList: () => Promise<string>;
    onBvhListChanged: (callback: () => void) => () => void;
    setModel: (modelPath: string) => Promise<{ success: boolean }>;
    // 卡通宠物（Codex v2 Sprite 图集）：列表 / 动态加载变更（形象类型与宠物绑定在 persona IPC）
    listPets: () => Promise<{ id: string; displayName: string; description: string; source: 'builtin' | 'user'; staticPath?: string; sheetDataUrl?: string }[]>;
    onPetListChanged: (callback: () => void) => () => void;
    setScale: (scale: number) => Promise<{ success: boolean; scale: number }>;
    playGesture: (gesture: string) => Promise<{ success: boolean }>;
    /** 播报中迟到的 actions 补投（chat 模式流式：reply 闭合先起播，actions 后到） */
    applyActions: (actions: Record<string, unknown>) => Promise<{ success: boolean }>;
    playBvhDance: (bvhPath: string, stopAfterMs?: number) => Promise<{ success: boolean }>;
    stopBvhDance: () => Promise<{ success: boolean }>;
    updateConfig: (patch: { idleRandomBvh?: boolean; autoHideEnabled?: boolean; autoHideTimeoutMs?: number; speechGesture?: 'off' | 'subtle' | 'expressive' }) => Promise<{ success: boolean }>;
    setRenderTuning: (tuning: { fps?: number; pixelRatio?: number; antialias?: boolean }) => Promise<{ success: boolean; renderTuning: { fps: number; pixelRatio: number; antialias: boolean } }>;
    notifyVoiceActivity: () => void;
  };
  agent: {
    listAgents: () => Promise<{ success: boolean; agents?: AgentConfig[]; error?: string }>;
    getAgent: (id: string) => Promise<{ success: boolean; agent?: AgentConfig; error?: string }>;
    createAgent: (config: AgentConfigCreate) => Promise<{ success: boolean; agent?: AgentConfig; error?: string }>;
    updateAgent: (id: string, update: Partial<AgentConfig>) => Promise<{ success: boolean; agent?: AgentConfig; error?: string }>;
    deleteAgent: (id: string) => Promise<{ success: boolean; error?: string }>;
    setDefaultAgent: (id: string) => Promise<{ success: boolean; error?: string }>;
    getDefaultAgent: () => Promise<{ success: boolean; agent?: AgentConfig; error?: string }>;
    duplicateAgent: (id: string) => Promise<{ success: boolean; agent?: AgentConfig; error?: string }>;
    getCliStatus: () => Promise<{ success: boolean; status?: CliStatus; error?: string }>;
    getCliDetail: () => Promise<{ success: boolean; detail?: { claude: CliBinaryDetail; codex: CliBinaryDetail }; error?: string }>;
  };
  voiceInput: {
    getConfig: () => Promise<VoiceInputConfig | null>;
    updateConfig: (patch: Partial<VoiceInputConfig>) => Promise<{ success: boolean } | null>;
    onStart: (callback: (data: { mode: string }) => void) => () => void;
    onStop: (callback: () => void) => () => void;
    onAbort: (callback: () => void) => () => void;
    notifyFinished: () => Promise<{ success: boolean } | undefined>;
    overlayText: (text: string) => Promise<{ success: boolean } | undefined>;
    overlayStatus: (status: { phase: 'recording' | 'rewriting' }) => Promise<{ success: boolean } | undefined>;
    hideOverlay: () => Promise<{ success: boolean } | undefined>;
    insertText: (text: string) => Promise<{ success: boolean } | undefined>;
  };
  /** 文本便签：设置界面读取实际生效快捷键（便签窗走 nodeIntegration 直连） */
  quickNote: {
    getState: () => Promise<{ shortcut: string; visible: boolean; pinned: boolean }>;
    voiceEvent: (payload: { kind: 'partial' | 'final' | 'error'; text: string }) => Promise<{ success: boolean }>;
  };
  /** 剪贴板历史：设置界面读取实际生效快捷键与条目数/清空历史（面板窗走 nodeIntegration 直连） */
  clipboardHistory: {
    getState: () => Promise<{ shortcut: string; visible: boolean; count: number }>;
    clearAll: () => Promise<{ success: boolean }>;
  };
  /** 全局搜索/命令面板：设置界面读取实际生效快捷键与各数据源条目数（面板窗走 nodeIntegration 直连） */
  palette: {
    getState: () => Promise<{
      shortcut: string;
      visible: boolean;
      counts: { voice: number; meeting: number; note: number; sticky: number; clipboard: number; matter: number; report: number };
    }>;
  };
  /** 功能列表 Hub：设置界面读取实际生效快捷键（面板窗走 nodeIntegration 直连） */
  hub: {
    getState: () => Promise<{ shortcut: string; visible: boolean }>;
  };
  /** 周报历史存档：生成成功自动存档，Modal 可载入/删除 */
  report: {
    save: (payload: { title: string; rangeStart: number; rangeEnd: number; content: string }) =>
      Promise<{ success: boolean; id?: string; error?: string }>;
    list: () => Promise<Array<{ id: string; title: string; rangeStart: number; rangeEnd: number; createdAt: number }>>;
    get: (id: string) => Promise<{ id: string; title: string; rangeStart: number; rangeEnd: number; content: string; createdAt: number } | null>;
    delete: (id: string) => Promise<{ success: boolean }>;
  };
  /** 本地 sherpa-onnx 流式 ASR（远程 ASR 不可用时的本地兜底），音频为 int16 PCM @16kHz */
  sherpaAsr: {
    /** model 显式指定本地模型（会议转写固定本地引擎），缺省跟随语音输入配置 */
    start: (model?: string) => Promise<{ success: boolean; error?: string }>;
    feed: (pcm: ArrayBuffer) => Promise<{ partial: string }>;
    end: () => Promise<{ text: string }>;
    stop: () => Promise<{ success: boolean }>;
    /** 等待当前所选本地模型加载完成（远程引擎立即返回 local:false） */
    preload: () => Promise<{ local: boolean; ready: boolean; model?: string; error?: string }>;
  };
  /** ASR 模型动态注册表（主进程扫描内置 + userData/asr 生成；用户目录增删热刷新广播） */
  asr: {
    listModels: () => Promise<AsrModelInfo[]>;
    onListChanged: (callback: () => void) => () => void;
  };
  /** Piper 离线音色动态注册表（主进程扫描内置 + userData/tts 生成；用户目录增删热刷新广播） */
  tts: {
    listPiperVoices: () => Promise<PiperVoiceListInfo[]>;
    onVoiceListChanged: (callback: () => void) => () => void;
  };
  /** 本地 sherpa-onnx 离线 TTS（Piper 音色，主进程 worker 合成），samples 为 float32 PCM mono */
  sherpaTts: {
    synthesize: (opts: { text: string; voiceId: string; speed?: number }) =>
      Promise<{ samples: Float32Array; sampleRate: number }>;
    /** 预加载音色模型（首次使用需数秒），后台预热用 */
    preload: (voiceId: string) => Promise<{ success: boolean; error?: string }>;
    /** 流式合成：立即回 reqId（null=发起失败）；chunk/result/error 事件按 reqId 消费 */
    synthesizeStream: (opts: { text: string; voiceId: string; speed?: number }) =>
      Promise<{ reqId: number | null; error?: string }>;
    /** 取消流式合成（worker 提前停止，不再空转） */
    cancelStream: (reqId: number) => void;
    onStreamChunk: (callback: (data: { reqId: number; samples: Float32Array; sampleRate: number }) => void) => () => void;
    onStreamResult: (callback: (data: { reqId: number; samples: Float32Array; sampleRate: number }) => void) => () => void;
    onStreamError: (callback: (data: { reqId: number; error: string }) => void) => () => void;
  };
  /** 豆包（火山引擎）在线 TTS：主进程 HTTP 合成（渲染层 CORS 不可直连），
   *  audio 为整段 wav 字节（decodeAudioData 消费；voiceId 即接口 voice_type） */
  doubaoTts: {
    synthesize: (opts: { text: string; voiceId: string; speed?: number }) => Promise<{ audio: Uint8Array }>;
  };
  /** 语音输入历史（时间线）：记录读写 + 录音回放 */
  history: {
    addRecord: (
      record: Omit<VoiceHistoryRecord, 'audioPath' | 'createdAt' | 'matterId' | 'matterStatus'>,
      audioWav?: ArrayBuffer
    ) => Promise<{ success: boolean; audioPath?: string | null; error?: string }>;
    /** 某月（本地时区）每天的记录数：{ 'YYYY-MM-DD': count } */
    getMonthCounts: (year: number, month: number) => Promise<Record<string, number>>;
    /** 某天（'YYYY-MM-DD'）的记录，按开始时间升序 */
    getDay: (dateKey: string) => Promise<VoiceHistoryRecord[]>;
    /** 时间范围内的记录（周报生成用），按开始时间升序 */
    getRange: (start: number, end: number) => Promise<VoiceHistoryRecord[]>;
    getRecord: (id: string) => Promise<VoiceHistoryRecord | null>;
    /** 读取录音 WAV（不存在返回 null） */
    readAudio: (id: string) => Promise<ArrayBuffer | null>;
    /** 删除单条记录（文本 + 录音文件），删空的所属事项一并清理 */
    deleteRecord: (id: string) => Promise<{ success: boolean; error?: string }>;
    /** 将语音段归入事项 / 标记为不归属 */
    assignMatter: (recordId: string, matterId: string | null, status: 'assigned' | 'skipped') => Promise<{ success: boolean; error?: string }>;
    /** 多主题拆分：一通通话按主题片段拆成多条子记录（时间线仍只显示一行） */
    splitRecord: (recordId: string, fragments: { text: string; matterId: string }[]) => Promise<{ success: boolean; count?: number; error?: string }>;
    /** 待归类的语音段（matter_status=pending），按时间升序 */
    getPending: (limit?: number) => Promise<VoiceHistoryRecord[]>;
    /** 原子认领（pending→claiming），防并发重复处理 */
    claimRecord: (recordId: string) => Promise<{ claimed: boolean }>;
    /** 认领后处理失败时归还（claiming→pending） */
    releaseRecord: (recordId: string) => Promise<{ success: boolean }>;
  };
  /** 事项：语音记录经大模型归类后聚合，事项持有大模型生成的总结 */
  matter: {
    list: () => Promise<MatterListItem[]>;
    get: (id: string) => Promise<{ matter: MatterRecord; segments: VoiceHistoryRecord[]; mailMessages?: MailArchiveEntry[] } | null>;
    create: (name: string, summary: string) => Promise<{ id: string } | null>;
    update: (id: string, patch: { name?: string; summary?: string; analysis?: string; analysisStatus?: string; completedAt?: number }) => Promise<{ success: boolean; error?: string }>;
  };
  /** 本地语音 MCP 服务：语音历史/事项只读暴露给本机 AI 工具（Streamable HTTP，127.0.0.1 + Bearer Token） */
  voiceMcp: {
    getState: () => Promise<{
      enabled: boolean;
      port: number;
      token: string;
      running: boolean;
      error: string | null;
      /** 随应用生成的 stdio→HTTP 桥接脚本路径（供 Codex / Claude Desktop 等使用） */
      bridgePath: string;
      /** 各 AI 工具接入状态（开关 + 目标文件与将写入的配置片段） */
      tools: Array<{
        key: string;
        name: string;
        /** 实际写入的配置文件路径（homedir 缩写为 ~） */
        targetPath: string;
        /** stdio 桥接（需本机 Node.js） */
        needNode: boolean;
        /** 我们写入的配置片段（与落盘内容一致） */
        snippet: string;
        enabled: boolean;
      }>;
    }>;
    setConfig: (patch: { enabled?: boolean; port?: number }) => Promise<{ success: boolean; error?: string }>;
    regenerateToken: () => Promise<{ success: boolean; token?: string; error?: string }>;
    /** 单个 AI 工具接入开关：ON 写入/更新配置段，OFF 只删我们那一段 */
    setToolEnabled: (tool: string, enabled: boolean) => Promise<{ success: boolean; action?: 'none' | 'written' | 'removed'; error?: string }>;
  };
}

declare global {
  interface Window {
    electron: IElectronAPI;
  }
}

export {}; 
