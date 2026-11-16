// 轨迹记忆提取：把任务执行轨迹（工具调用序列）变成用户偏好记忆。
// 与既有「对话文本记忆」（coworkMemoryExtractor 正则 + judge）完全旁路：
// 输入是模型实际做了什么（tool_use/tool_result 结构化成对），不是说了什么。
// 双模式：①每轮收口后自动提取（runTurnTrajectoryExtraction，runner 挂钩）；
// ②定时批量跨会话聚合提取（runTrajectoryMemoryBatch + startTrajectoryMemoryScheduler）。
// LLM 走主进程直连 fetch（先例 coworkMemoryJudge.judgeWithLlm：resolveCurrentApiConfig
// + x-api-key + AbortController 超时 + 围栏容错解析）；入库走 store.addTrajectoryMemories
// （与对话记忆同池 createOrRevive 去重，source role:'tool' 溯源）。
import type { CoworkStore, CoworkMessage, CoworkUserMemoryScope } from '../coworkStore';
import type { AgentStore } from '../agentStore';
import type { AgentRuntime } from './runtime/types';
import { resolveCurrentApiConfig } from './claudeSettings';
import { coworkLog } from './coworkLogger';
import { isQuestionLikeMemoryText } from './coworkMemoryExtractor';
import { buildAnthropicMessagesUrl, extractTextFromAnthropicResponse } from './coworkMemoryJudge';

// ---- 成本控制参数 ----
/** 本轮 tool_use 数门槛：低于此值不值得一次 LLM 调用（预筛） */
const TURN_MIN_TOOL_USES = 3;
/** 单次提取 LLM 输出上限 / 超时 / 候选条数上限 */
const LLM_MAX_TOKENS = 500;
const LLM_TIMEOUT_MS = 15_000;
const MAX_CANDIDATES = 3;
/** 轨迹文本预算：单轮（prompt 输入）/ 会话（批量 prompt 输入） */
const TURN_TRAJECTORY_MAX_CHARS = 4_000;
const SESSION_TRAJECTORY_MAX_CHARS = 6_000;
/** 批量：单次跑批最多处理的会话数（防一次开太多 LLM 调用） */
const BATCH_MAX_SESSIONS = 10;
/** 批量 lastRun 持久化键（cowork_config 内部键，只进不出用户可见配置） */
const BATCH_LAST_RUN_KEY = 'memoryTrajectoryLastBatchAt';
/** 调度器 tick 间隔（同 mailService.autoExtract 惯例） */
const SCHEDULER_TICK_MS = 60_000;

export interface TrajectoryMemoryCandidate {
  text: string;
  confidence: number;
  scope: CoworkUserMemoryScope;
}

// ---------------------------------------------------------------------------
// 工具输入摘要（主进程版，不依赖 i18n；渲染层同名能力在 coworkTurns.getToolInputSummary）
// ---------------------------------------------------------------------------

const clip = (value: string, max: number): string => {
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, max)}...` : normalized;
};

const pickString = (input: Record<string, unknown>, keys: string[]): string => {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
};

/** 单次工具调用的一行摘要：Bash→command、文件类→file_path、检索类→pattern、Web→url/query */
export function summarizeToolUse(toolName: string, toolInput: unknown): string {
  const input = toolInput && typeof toolInput === 'object' && !Array.isArray(toolInput)
    ? toolInput as Record<string, unknown>
    : {};
  const primary = (() => {
    switch (toolName) {
      case 'Bash':
        return pickString(input, ['command', 'script']);
      case 'Read':
      case 'Write':
      case 'Edit':
      case 'MultiEdit':
      case 'NotebookEdit':
        return pickString(input, ['file_path', 'notebook_path', 'filePath']);
      case 'Glob':
      case 'Grep':
        return pickString(input, ['pattern', 'query']);
      case 'WebFetch':
        return pickString(input, ['url']);
      case 'WebSearch':
        return pickString(input, ['query']);
      case 'Task':
      case 'Agent':
        return pickString(input, ['description', 'prompt']);
      default:
        // MCP 工具（mcp__server__tool）与未知工具：直接展开 JSON
        return '';
    }
  })();
  if (primary) return clip(primary, 120);
  try {
    return clip(JSON.stringify(input), 100);
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// 轨迹文本构建
// ---------------------------------------------------------------------------

/** toolUseId → 是否出错（用于在工具行尾标 ok/err，让模型看见失败重试模式） */
const buildToolErrorMap = (messages: CoworkMessage[]): Map<string, boolean> => {
  const map = new Map<string, boolean>();
  for (const message of messages) {
    if (message.type !== 'tool_result') continue;
    const toolUseId = message.metadata?.toolUseId;
    if (!toolUseId) continue;
    map.set(toolUseId, Boolean(message.metadata?.isError));
  }
  return map;
};

const formatToolLines = (messages: CoworkMessage[], maxLines: number): string[] => {
  const errorMap = buildToolErrorMap(messages);
  const lines: string[] = [];
  for (const message of messages) {
    if (message.type !== 'tool_use') continue;
    const toolName = message.metadata?.toolName || 'unknown';
    const summary = summarizeToolUse(toolName, message.metadata?.toolInput);
    const isError = message.metadata?.toolUseId
      ? errorMap.get(message.metadata.toolUseId) === true
      : false;
    lines.push(summary ? `- ${toolName} | ${summary} | ${isError ? 'err' : 'ok'}` : `- ${toolName} | ${isError ? 'err' : 'ok'}`);
    if (lines.length >= maxLines) {
      lines.push(`- ...(${lines.length}+ tool calls)`);
      break;
    }
  }
  return lines;
};

const countToolUses = (messages: CoworkMessage[]): number =>
  messages.reduce((count, message) => (message.type === 'tool_use' ? count + 1 : count), 0);

/**
 * 单轮轨迹文本（每轮提取的 LLM 输入）：用户指令 + 工具序列 + 回复尾部。
 * @param messages  整个会话消息（内部自行切轮）
 * @param lastUserIdx 本轮起始 user 消息下标
 */
export function buildTurnTrajectory(messages: CoworkMessage[], lastUserIdx: number): string {
  const turnMessages = messages.slice(lastUserIdx);
  const userText = turnMessages.find((message) => message.type === 'user')?.content ?? '';
  const lastAssistant = [...turnMessages].reverse().find(
    (message) => message.type === 'assistant' && message.content?.trim() && !message.metadata?.isThinking
  );
  const sections = [
    `用户指令: ${clip(userText, 200)}`,
    '工具调用序列:',
    ...formatToolLines(turnMessages, 40),
  ];
  if (lastAssistant?.content) {
    sections.push(`回复尾部: ${clip(lastAssistant.content, 300)}`);
  }
  return clip(sections.join('\n'), TURN_TRAJECTORY_MAX_CHARS);
}

/** 会话轨迹文本（批量提取的 LLM 输入）：标题 + 近 N 轮压缩摘要 */
export function buildSessionTrajectory(session: {
  title: string;
  messages: CoworkMessage[];
}): string {
  const turnStarts: number[] = [];
  session.messages.forEach((message, index) => {
    if (message.type === 'user' && message.content?.trim()) turnStarts.push(index);
  });
  if (turnStarts.length === 0) return '';

  // 只保留「有工具调用」的轮（纯聊天轮对轨迹记忆无信号）
  const toolTurns = turnStarts
    .map((start, i) => {
      const end = i + 1 < turnStarts.length ? turnStarts[i + 1] : session.messages.length;
      return { start, end };
    })
    .filter(({ start, end }) => countToolUses(session.messages.slice(start, end)) > 0);
  if (toolTurns.length === 0) return '';

  const recentTurns = toolTurns.slice(-8);
  const blocks = recentTurns.map(({ start, end }) => {
    const turnMessages = session.messages.slice(start, end);
    const userText = turnMessages.find((message) => message.type === 'user')?.content ?? '';
    return [
      `【轮】用户: ${clip(userText, 100)}`,
      ...formatToolLines(turnMessages, 12),
    ].join('\n');
  });
  return clip(`会话主题: ${clip(session.title, 60)}\n\n${blocks.join('\n\n')}`, SESSION_TRAJECTORY_MAX_CHARS);
}

// ---------------------------------------------------------------------------
// 候选文本校验（轨迹版——与 validateMemoryToolText 的关键差异：
// 工具名（npm/git/技能名…）出现在偏好句里是合法的，拒的是「原始命令行」与凭据）
// ---------------------------------------------------------------------------

/** 原始命令行特征：shell 串联/管道/重定向、环境变量引用、命令行 flag、脚本路径 */
const TRAJECTORY_RAW_COMMAND_RE = /(执行以下命令|run\s+(?:the\s+)?following\s+command|&&|\|\||\$[A-Z_][A-Z0-9_]*|(?<![\w./\\-])--[a-z0-9-]{2,}|\/tmp\/|\.sh\b|\.bat\b|\.ps1\b)/i;
/** 凭据特征：任何疑似密钥/密码/token 的内容一律拒收（不落库不落日志） */
const TRAJECTORY_CREDENTIAL_RE = /(密码|口令|授权码|api[_-]?key|apikey|secret|token|bearer\s|credential|sk-[a-z0-9]{8,}|passw(?:ord)?\s*[:=])/i;
const TRAJECTORY_MIN_CHARS = 6;

export function validateTrajectoryMemoryText(rawText: string): { ok: boolean; text: string; reason?: string } {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (text.length < TRAJECTORY_MIN_CHARS) {
    return { ok: false, text: '', reason: 'too short' };
  }
  if (isQuestionLikeMemoryText(text)) {
    return { ok: false, text: '', reason: 'question-like' };
  }
  if (TRAJECTORY_CREDENTIAL_RE.test(text)) {
    return { ok: false, text: '', reason: 'credential-like' };
  }
  if (TRAJECTORY_RAW_COMMAND_RE.test(text)) {
    return { ok: false, text: '', reason: 'raw-command-like' };
  }
  return { ok: true, text };
}

// ---------------------------------------------------------------------------
// LLM 提取（主进程直连，模式抄 coworkMemoryJudge.judgeWithLlm）
// ---------------------------------------------------------------------------

const RUNTIME_LABELS: Record<AgentRuntime, string> = {
  'agent-sdk': 'agent-sdk (configured model runtime with MCP tools)',
  claude: 'claude (local Claude CLI runtime with native toolset)',
  codex: 'codex (local Codex CLI runtime)',
};

function buildTrajectorySystemPrompt(runtime: AgentRuntime): string {
  return [
    'You extract durable user-preference memories from an AI assistant task trajectory.',
    `Current runtime: ${RUNTIME_LABELS[runtime]}.`,
    'Look for stable preferences and habits observable from what the assistant did: preferred tools/skills for certain task types, package managers, coding conventions, workflow habits (commit style, verification steps before finishing), environment facts (OS, shell, project layout), communication preferences, and failure workarounds.',
    'Reject: one-off task details, temporary context, questions, raw command lines, file contents, and ANY credentials, secrets, API keys, passwords or tokens.',
    'Each memory must be a concise standalone fact (prefer <= 60 chars), written in the user\'s language (usually Chinese), starting directly with the fact.',
    'Set scope to "all" if the preference applies to any runtime; set scope to the current runtime value only if it is specific to this runtime\'s toolset.',
    `Valid scope values: "all", "${runtime}" (choose "all" unless clearly runtime-specific).`,
    `Return JSON only: {"memories":[{"text":"...","confidence":0.0,"scope":"all"}]} with at most ${MAX_CANDIDATES} memories, or {"memories":[]} when nothing durable is found.`,
  ].join(' ');
}

/** null=响应不可解析（格式坏），[]=模型明确判定无候选——两者日志语义不同 */
function parseTrajectoryMemoriesPayload(text: string, runtime: AgentRuntime): TrajectoryMemoryCandidate[] | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() || trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;

  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
    const memoriesRaw = parsed.memories;
    if (!Array.isArray(memoriesRaw)) return null;
    const candidates: TrajectoryMemoryCandidate[] = [];
    for (const item of memoriesRaw.slice(0, MAX_CANDIDATES)) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      if (typeof record.text !== 'string') continue;
      const confidenceRaw = typeof record.confidence === 'number' ? record.confidence : 0.7;
      const scopeRaw = typeof record.scope === 'string' ? record.scope : 'all';
      const scope: CoworkUserMemoryScope = scopeRaw === runtime ? runtime : 'all';
      candidates.push({
        text: record.text,
        confidence: Math.max(0, Math.min(1, confidenceRaw)),
        scope,
      });
    }
    return candidates;
  } catch {
    return null;
  }
}

/** 调配置端点从轨迹文本提炼偏好候选；任何失败返回 []（静默，调用方 WARN 即可） */
export async function extractTrajectoryMemoriesWithLlm(
  trajectoryText: string,
  runtime: AgentRuntime
): Promise<TrajectoryMemoryCandidate[]> {
  const { config } = resolveCurrentApiConfig();
  if (!config) return [];

  const url = buildAnthropicMessagesUrl(config.baseURL);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: LLM_MAX_TOKENS,
        temperature: 0,
        system: buildTrajectorySystemPrompt(runtime),
        messages: [{ role: 'user', content: trajectoryText }],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      coworkLog('WARN', 'memory:trajectory', 'LLM extraction request failed', {
        status: response.status,
      });
      return [];
    }
    const payload = await response.json();
    const text = extractTextFromAnthropicResponse(payload);
    const parsed = parseTrajectoryMemoriesPayload(text, runtime);
    if (parsed === null) {
      // 解析失败与「模型判定无候选」（[]）分开记：前者是格式问题（模型/端点异响），值得排查
      coworkLog('WARN', 'memory:trajectory', 'LLM extraction response unparseable', {
        textLength: text.length,
      });
      return [];
    }
    return parsed;
  } catch (error) {
    coworkLog('WARN', 'memory:trajectory', 'LLM extraction error', {
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** 校验 + 去重入库（两路共用尾部）。返回 {created, updated} 计数 */
async function persistCandidates(
  store: CoworkStore,
  candidates: TrajectoryMemoryCandidate[],
  source: { sessionId?: string; messageId?: string }
): Promise<{ created: number; updated: number; rejected: number }> {
  const valid: TrajectoryMemoryCandidate[] = [];
  let rejected = 0;
  for (const candidate of candidates) {
    const validation = validateTrajectoryMemoryText(candidate.text);
    if (!validation.ok) {
      rejected += 1;
      continue;
    }
    valid.push({ ...candidate, text: validation.text });
  }
  if (valid.length === 0) {
    return { created: 0, updated: 0, rejected };
  }
  const results = store.addTrajectoryMemories(valid.map((candidate) => ({
    text: candidate.text,
    confidence: candidate.confidence,
    scope: candidate.scope,
    sessionId: source.sessionId,
    messageId: source.messageId,
  })));
  return {
    created: results.filter((result) => result.created).length,
    updated: results.filter((result) => result.updated).length,
    rejected,
  };
}

// ---------------------------------------------------------------------------
// ① 每轮收口提取（runner fire-and-forget 挂钩）
// ---------------------------------------------------------------------------

/** 全局互斥：同一时刻只允许一路轨迹 LLM 提取在跑（防多会话并发超频） */
let turnExtractionInFlight = false;

export async function runTurnTrajectoryExtraction(input: {
  store: CoworkStore;
  sessionId: string;
  runtime: AgentRuntime;
  messages: CoworkMessage[];
  userMessageId: string;
}): Promise<void> {
  if (turnExtractionInFlight) {
    // 跳过路径留痕：否则「零日志」分不清「没触发条件」和「没跑到」
    coworkLog('INFO', 'memory:trajectory', 'Turn trajectory memory extraction skipped: another extraction in flight', {
      sessionId: input.sessionId,
    });
    return;
  }
  // 定位本轮起始 user 消息下标
  let lastUserIdx = -1;
  for (let i = input.messages.length - 1; i >= 0; i -= 1) {
    if (input.messages[i].type === 'user' && input.messages[i].content?.trim()) {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return;
  const turnMessages = input.messages.slice(lastUserIdx);
  const turnToolUses = countToolUses(turnMessages);
  if (turnToolUses < TURN_MIN_TOOL_USES) {
    // 纯聊天轮（0 工具）无轨迹可提炼，不值得留日志刷屏；1-2 次工具的轮是
    // 「看起来该触发却没触发」的歧义场景，留一条说明
    if (turnToolUses > 0) {
      coworkLog('INFO', 'memory:trajectory', `Turn trajectory memory extraction skipped: toolUses < ${TURN_MIN_TOOL_USES}`, {
        sessionId: input.sessionId,
        toolUses: turnToolUses,
      });
    }
    return;
  }

  turnExtractionInFlight = true;
  const startedAt = Date.now();
  try {
    const trajectory = buildTurnTrajectory(input.messages, lastUserIdx);
    const candidates = await extractTrajectoryMemoriesWithLlm(trajectory, input.runtime);
    const counts = await persistCandidates(input.store, candidates, {
      sessionId: input.sessionId,
      messageId: input.userMessageId,
    });
    coworkLog('INFO', 'memory:trajectory', 'Turn trajectory memory extraction done', {
      sessionId: input.sessionId,
      runtime: input.runtime,
      toolUses: turnToolUses,
      candidates: candidates.length,
      ...counts,
      latencyMs: Date.now() - startedAt,
    });
  } catch (error) {
    coworkLog('WARN', 'memory:trajectory', 'Turn trajectory memory extraction failed', {
      sessionId: input.sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    turnExtractionInFlight = false;
  }
}

// ---------------------------------------------------------------------------
// ② 定时批量提取（跨会话聚合）
// ---------------------------------------------------------------------------

export async function runTrajectoryMemoryBatch(input: {
  store: CoworkStore;
  agentStore: AgentStore;
}): Promise<{ sessions: number; created: number; updated: number }> {
  const lastRunAt = Number(input.store.getInternalConfigValue(BATCH_LAST_RUN_KEY)) || 0;
  const targets = input.store
    .listSessions()
    .filter((summary) => summary.updatedAt > lastRunAt)
    .slice(0, BATCH_MAX_SESSIONS);

  let created = 0;
  let updated = 0;
  let sessions = 0;
  for (const summary of targets) {
    const session = input.store.getSession(summary.id);
    if (!session) continue;
    const trajectory = buildSessionTrajectory(session);
    if (!trajectory) continue;
    const runtime = input.agentStore.getAgent(session.agentId)?.runtime ?? 'agent-sdk';
    const candidates = await extractTrajectoryMemoriesWithLlm(trajectory, runtime);
    const counts = await persistCandidates(input.store, candidates, { sessionId: session.id });
    created += counts.created;
    updated += counts.updated;
    sessions += 1;
  }
  input.store.setInternalConfigValue(BATCH_LAST_RUN_KEY, String(Date.now()));
  coworkLog('INFO', 'memory:trajectory', 'Batch trajectory memory extraction done', {
    sessions,
    created,
    updated,
    lastRunAt,
  });
  return { sessions, created, updated };
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let batchInFlight = false;

/**
 * 定时批量调度器（main.ts 挂载）：60s tick，到点（hours >= 配置时刻）且当日未跑过时跑批。
 * 配置每次 tick 现读（设置页可随时改开关/时刻，无需重启调度器）。
 */
export function startTrajectoryMemoryScheduler(input: {
  getCoworkStore: () => CoworkStore;
  getAgentStore: () => AgentStore;
}): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    try {
      const store = input.getCoworkStore();
      const config = store.getConfig();
      if (!config.memoryEnabled || !config.memoryTrajectoryEnabled || !config.memoryTrajectoryBatchEnabled) {
        return;
      }
      const now = new Date();
      if (now.getHours() < config.memoryTrajectoryBatchHour) return;
      const lastRunAt = Number(store.getInternalConfigValue(BATCH_LAST_RUN_KEY)) || 0;
      if (lastRunAt >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) {
        return; // 今日已跑过（lastRun 防重，也覆盖晚启动补跑场景）
      }
      if (batchInFlight) return;
      batchInFlight = true;
      void runTrajectoryMemoryBatch({ store, agentStore: input.getAgentStore() })
        .catch((error) => {
          coworkLog('WARN', 'memory:trajectory', 'Batch trajectory memory extraction failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => {
          batchInFlight = false;
        });
    } catch {
      // 调度 tick 自身异常静默（下一 tick 重来），不打断应用
    }
  }, SCHEDULER_TICK_MS);
}
