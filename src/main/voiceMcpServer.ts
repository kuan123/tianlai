// 本地语音 MCP (Model Context Protocol) 服务：将语音输入历史与事项总结以只读工具形式
// 暴露给本机 AI 工具（Claude Code / Claude Desktop / Codex / Cursor 等）。
// 传输采用 Streamable HTTP：POST http://127.0.0.1:{port}/mcp 携带 JSON-RPC 2.0 消息，
// 每次请求独立响应（无会话状态）；仅监听回环地址 + Bearer Token 鉴权。
// 注意：IPC 通道用 voiceMcp:* 前缀，与 agent 的 MCP 配置 CRUD（mcp:*）区分。
import { app, ipcMain } from 'electron';
import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { SqlValue } from 'sql.js';
import type { SqliteStore } from './sqliteStore';
import {
  getVoiceMcpToolMetas,
  isVoiceMcpToolKey,
  reconcileVoiceMcpTool,
  VOICE_MCP_TOOL_KEYS,
  type VoiceMcpToolDeps,
  type VoiceMcpToolMeta,
} from './libs/voiceMcpToolConfigs';

/** 默认监听端口（仅 127.0.0.1） */
const DEFAULT_PORT = 27520;
/** 服务端支持的最新协议版本（initialize 时回显客户端版本，无法识别则回该值） */
const LATEST_PROTOCOL_VERSION = '2025-06-18';
const MAX_BODY_BYTES = 1024 * 1024;

export interface VoiceMcpState {
  enabled: boolean;
  port: number;
  token: string;
  running: boolean;
  error: string | null;
  /** 随应用生成的 stdio→HTTP 桥接脚本路径（供 Codex / Claude Desktop 等使用） */
  bridgePath: string;
  /** 各 AI 工具接入状态（开关 + 目标文件与将写入的配置片段） */
  tools: Array<VoiceMcpToolMeta & { enabled: boolean }>;
}

interface McpConfigPatch {
  mcpEnabled?: boolean;
  mcpPort?: number;
  mcpToken?: string;
  /** 各 AI 工具接入开关（key → enabled），仅含我们管理的工具 */
  mcpTools?: Record<string, boolean>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => unknown;
}

let storeRef: SqliteStore | null = null;
let server: http.Server | null = null;
let listeningPort = 0;
let lastError: string | null = null;

// ==================== 配置读写（app_config kv 单键 JSON，统一走 appConfig 层） ====================

const readMcpConfig = (): McpConfigPatch => {
  try {
    return storeRef?.get<McpConfigPatch>('app_config') ?? {};
  } catch {
    return {};
  }
};

const writeMcpConfig = (patch: McpConfigPatch): void => {
  const cfg = { ...(storeRef?.get<Record<string, unknown>>('app_config') ?? {}), ...patch };
  storeRef?.set('app_config', cfg);
  storeRef?.save();
};

/** 读取（缺省则生成）访问令牌：本机调用方必须携带 */
const ensureToken = (): string => {
  let token = readMcpConfig().mcpToken;
  if (!token) {
    token = crypto.randomBytes(24).toString('hex');
    writeMcpConfig({ mcpToken: token });
  }
  return token;
};

const getPort = (): number => {
  const p = readMcpConfig().mcpPort;
  return typeof p === 'number' && p >= 1024 && p <= 65535 ? Math.floor(p) : DEFAULT_PORT;
};

// ==================== 数据查询（只读） ====================

const queryAll = (sql: string, params: SqlValue[]): unknown[][] => {
  if (!storeRef) return [];
  const result = storeRef.getDatabase().exec(sql, params);
  return result[0]?.values ?? [];
};

/** 'YYYY-MM-DD'（本地时区）→ 该日 0 点时间戳；非法输入返回 null */
const parseDateKey = (value: unknown): number | null => {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const ts = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isFinite(ts) ? ts : null;
};

const iso = (ts: unknown): string => new Date(ts as number).toISOString();

const trimText = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);

const limitOf = (value: unknown, fallback: number, max: number): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(Math.floor(n), max));
};

/** 列表简要信息（列序：id, started_at, raw_text, text, asr_model, duration_ms） */
const toBrief = (row: unknown[]) => ({
  id: row[0] as string,
  startedAt: iso(row[1]),
  durationSec: Math.round((row[5] as number) / 1000),
  asrModel: row[4] as string,
  text: trimText((row[3] as string) || (row[2] as string) || '', 200),
});

/** 完整信息（同上列序） */
const toFull = (row: unknown[]) => ({
  id: row[0] as string,
  startedAt: iso(row[1]),
  durationSec: Math.round((row[5] as number) / 1000),
  asrModel: row[4] as string,
  rawText: row[2] as string,
  text: row[3] as string,
});

/** matters.analysis 存的是 JSON 字符串，能解析则还原为对象便于 AI 阅读 */
const parseJsonField = (value: unknown): unknown => {
  if (typeof value !== 'string' || !value) return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

// ==================== MCP 工具定义（全部只读） ====================

const TOOLS: ToolDef[] = [
  {
    name: 'search_voice_history',
    description: '按关键词和/或日期范围检索语音输入历史，按时间倒序返回简要列表（文本截断 200 字）。日期格式 YYYY-MM-DD（本地时区，闭区间）。',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '关键词，对转写文本做包含匹配（英文不区分大小写）' },
        startDate: { type: 'string', description: '起始日期 YYYY-MM-DD（含）' },
        endDate: { type: 'string', description: '结束日期 YYYY-MM-DD（含）' },
        limit: { type: 'number', description: '返回条数上限，默认 50，最大 200' },
      },
    },
    handler: (args) => {
      const conditions: string[] = [];
      const params: SqlValue[] = [];
      const keyword = typeof args.keyword === 'string' ? args.keyword.trim() : '';
      if (keyword) {
        conditions.push('(LOWER(text) LIKE ? OR LOWER(raw_text) LIKE ?)');
        const pattern = `%${keyword.toLowerCase()}%`;
        params.push(pattern, pattern);
      }
      const startTs = parseDateKey(args.startDate);
      if (startTs !== null) {
        conditions.push('started_at >= ?');
        params.push(startTs);
      }
      const endTs = parseDateKey(args.endDate);
      if (endTs !== null) {
        conditions.push('started_at < ?');
        params.push(endTs + 86_400_000);
      }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const limit = limitOf(args.limit, 50, 200);
      const rows = queryAll(
        `SELECT id, started_at, raw_text, text, asr_model, duration_ms FROM voice_history ${where} ORDER BY started_at DESC LIMIT ?`,
        [...params, limit]
      );
      return { count: rows.length, records: rows.map(toBrief) };
    },
  },
  {
    name: 'get_day_records',
    description: '获取某天（本地时区）的全部语音输入记录，含完整文本（原始转写 + 智能改写），按时间正序。',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: '日期 YYYY-MM-DD' },
      },
      required: ['date'],
    },
    handler: (args) => {
      const dayStart = parseDateKey(args.date);
      if (dayStart === null) throw new Error('Invalid date, expect YYYY-MM-DD');
      const rows = queryAll(
        'SELECT id, started_at, raw_text, text, asr_model, duration_ms FROM voice_history WHERE started_at >= ? AND started_at < ? ORDER BY started_at ASC',
        [dayStart, dayStart + 86_400_000]
      );
      return { date: args.date, count: rows.length, records: rows.map(toFull) };
    },
  },
  {
    name: 'get_record',
    description: '按 id 获取单条语音输入记录的完整信息（起止时间、时长、原始转写、改写文本、归属事项等）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '记录 id（来自 search_voice_history / get_day_records 结果）' },
      },
      required: ['id'],
    },
    handler: (args) => {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      if (!id) throw new Error('id is required');
      const rows = queryAll(
        'SELECT id, started_at, ended_at, raw_text, text, asr_model, duration_ms, audio_path, matter_id, matter_status FROM voice_history WHERE id = ?',
        [id]
      );
      const row = rows[0];
      if (!row) return { found: false };
      return {
        found: true,
        record: {
          id: row[0] as string,
          startedAt: iso(row[1]),
          endedAt: iso(row[2]),
          durationSec: Math.round((row[6] as number) / 1000),
          asrModel: row[5] as string,
          rawText: row[3] as string,
          text: row[4] as string,
          hasAudio: Boolean(row[7]),
          matterId: (row[8] as string | null) ?? null,
          matterStatus: row[9] as string,
        },
      };
    },
  },
  {
    name: 'list_matters',
    description: '列出全部「事项」（语音/便签/邮件归档聚合后的主题），含摘要与语音段、邮件数量，按更新时间倒序。',
    inputSchema: { type: 'object', properties: {} },
    handler: () => {
      const rows = queryAll(
        `SELECT m.id, m.name, m.summary, m.analysis, m.analysis_status, m.updated_at, m.completed_at,
                (SELECT COUNT(*) FROM voice_history v WHERE v.matter_id = m.id) AS segment_count,
                (SELECT COUNT(*) FROM mail_messages mm WHERE mm.matter_id = m.id) AS mail_count
         FROM matters m ORDER BY m.updated_at DESC`,
        []
      );
      return {
        count: rows.length,
        matters: rows.map((row) => ({
          id: row[0] as string,
          name: row[1] as string,
          summary: row[2] as string,
          analysis: parseJsonField(row[3]),
          analysisStatus: row[4] as string,
          updatedAt: iso(row[5]),
          completedAt: row[6] ? iso(row[6]) : null,
          segmentCount: row[7] as number,
          mailCount: row[8] as number,
        })),
      };
    },
  },
  {
    name: 'get_matter',
    description: '按 id 获取单个「事项」详情（名称、摘要、LLM 总结）及其归属的全部语音段与归档邮件（三源，按时间正序，含完整文本）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '事项 id（来自 list_matters 结果）' },
      },
      required: ['id'],
    },
    handler: (args) => {
      const id = typeof args.id === 'string' ? args.id.trim() : '';
      if (!id) throw new Error('id is required');
      const rows = queryAll(
        'SELECT id, name, summary, analysis, analysis_status, updated_at, completed_at FROM matters WHERE id = ?',
        [id]
      );
      const row = rows[0];
      if (!row) return { found: false };
      const segments = queryAll(
        'SELECT id, started_at, raw_text, text, asr_model, duration_ms FROM voice_history WHERE matter_id = ? ORDER BY started_at ASC',
        [id]
      ).map(toFull);
      const mailMessages = queryAll(
        `SELECT folder, uid, subject, from_addr, date, snippet, thread_key FROM mail_messages
         WHERE matter_id = ? AND date IS NOT NULL ORDER BY date ASC`,
        [id]
      ).map((m) => ({
        folder: m[0] as string,
        uid: m[1] as number,
        subject: m[2] as string,
        from: m[3] as string,
        date: m[4] as string,
        snippet: m[5] as string,
        threadKey: (m[6] as string | null) ?? null,
      }));
      return {
        found: true,
        matter: {
          id: row[0] as string,
          name: row[1] as string,
          summary: row[2] as string,
          analysis: parseJsonField(row[3]),
          analysisStatus: row[4] as string,
          updatedAt: iso(row[5]),
          completedAt: row[6] ? iso(row[6]) : null,
        },
        segments,
        mailMessages,
      };
    },
  },
];

// ==================== JSON-RPC 2.0 处理 ====================

const rpcResult = (id: unknown, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });

const rpcError = (id: unknown, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

const initializeResult = (params?: Record<string, unknown>): Record<string, unknown> => {
  const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
  const protocolVersion = /^2025-\d{2}-\d{2}$/.test(requested) ? requested : LATEST_PROTOCOL_VERSION;
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: 'tianlai', title: '天籁语音输入', version: app.getVersion() || '0.0.0' },
    instructions:
      '天籁本地语音数据服务：可检索用户的语音输入历史（原始转写文本与智能改写文本）及按事项聚合的摘要。数据仅来自本机，全部工具只读。',
  };
};

const callTool = (id: unknown, params?: Record<string, unknown>): JsonRpcResponse => {
  const name = params?.name;
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(name)}`);
  try {
    const args = (params?.arguments as Record<string, unknown>) ?? {};
    const result = tool.handler(args);
    return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
  } catch (error) {
    return rpcResult(id, {
      content: [
        { type: 'text', text: `Tool execution failed: ${error instanceof Error ? error.message : String(error)}` },
      ],
      isError: true,
    });
  }
};

const handleSingleMessage = (message: unknown): JsonRpcResponse | null => {
  if (!message || typeof message !== 'object') return rpcError(null, -32600, 'Invalid Request');
  const msg = message as { id?: unknown; method?: string; params?: Record<string, unknown> };
  const { id, method } = msg;
  const isNotification = id === undefined || id === null;
  if (typeof method !== 'string') return isNotification ? null : rpcError(id, -32600, 'Invalid Request');
  // 通知（含 notifications/initialized、notifications/cancelled）：不回复
  if (method.startsWith('notifications/')) return null;

  switch (method) {
    case 'initialize':
      return rpcResult(id, initializeResult(msg.params));
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, {
        tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      });
    case 'tools/call':
      return callTool(id, msg.params);
    default:
      return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
  }
};

const handleMessage = (message: unknown): JsonRpcResponse | JsonRpcResponse[] | null => {
  if (Array.isArray(message)) {
    return message
      .map(handleSingleMessage)
      .filter((r): r is JsonRpcResponse => r !== null);
  }
  return handleSingleMessage(message);
};

// ==================== HTTP 服务（Streamable HTTP 传输） ====================

/** Host 头校验：仅接受本机回环域名（防 DNS rebinding 跨域攻击） */
const isLocalHostHeader = (req: http.IncomingMessage): boolean => {
  const host = String(req.headers.host ?? '').toLowerCase();
  const port = getPort();
  return (
    host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`
  );
};

/** 鉴权：Authorization: Bearer <token> 或 URL ?token=（后者便于不支持自定义头的客户端） */
const isAuthorized = (req: http.IncomingMessage, url: URL): boolean => {
  const token = readMcpConfig().mcpToken;
  if (!token) return false;
  if (req.headers.authorization === `Bearer ${token}`) return true;
  return url.searchParams.get('token') === token;
};

const readBody = (req: http.IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const handleRequest = (req: http.IncomingMessage, res: http.ServerResponse): void => {
  void (async () => {
    if (!isLocalHostHeader(req)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    // 无服务端推送（SSE）也无会话终止语义：Streamable HTTP 允许对 GET/DELETE 返回 405
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    if (!isAuthorized(req, url)) {
      res
        .writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' })
        .end(JSON.stringify(rpcError(null, -32001, 'Unauthorized: invalid or missing token')));
      return;
    }
    const contentType = String(req.headers['content-type'] ?? '');
    if (!contentType.includes('application/json')) {
      res.writeHead(415).end();
      return;
    }

    let message: unknown;
    try {
      const body = await readBody(req);
      message = JSON.parse(body.toString('utf-8'));
    } catch {
      res
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(rpcError(null, -32700, 'Parse error')));
      return;
    }

    const response = handleMessage(message);
    if (response === null) {
      // 纯通知：按协议返回 202 无 body
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(response));
  })().catch(() => {
    try {
      res.writeHead(500).end();
    } catch { /* ignore */ }
  });
};

// ==================== stdio 桥接脚本（供仅支持 stdio 的 MCP 客户端） ====================
// Codex / Claude Desktop 只支持 stdio 传输；官方推荐用 npx mcp-remote 桥接，
// 但内网环境无法联网下载。这里随应用生成一个零依赖 Node 桥接脚本（Node >= 18，
// 使用全局 fetch），客户端配置 command=node 即可离线接入。

const MCP_BRIDGE_FILENAME = 'tianlai-mcp-bridge.mjs';

const MCP_BRIDGE_SCRIPT = String.raw`#!/usr/bin/env node
/**
 * 天籁语音 MCP 本地桥接（零依赖，Node >= 18）
 * 作用：读取 stdin 上换行分隔的 JSON-RPC 消息，转发到天籁的语音 MCP HTTP 端点，
 *       再把响应写回 stdout —— 供仅支持 stdio MCP 的工具（Codex / Claude Desktop 等）接入，
 *       替代需要外网下载的 npx mcp-remote。
 * 用法：node tianlai-mcp-bridge.mjs <mcpUrl> <token>
 */
import process from 'node:process';

const [mcpUrl, token] = process.argv.slice(2);
if (!mcpUrl || !token) {
  console.error('Usage: node tianlai-mcp-bridge.mjs <mcpUrl> <token>');
  process.exit(1);
}

const REQUEST_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
  Authorization: 'Bearer ' + token,
};
const REQUEST_TIMEOUT_MS = 60000;

let stdinBuffer = '';
let inFlight = 0;
let stdinEnded = false;

function writeMessage(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

/** stdin 关闭且在途请求全部结束后退出：优先让事件循环自然退出；
 *  若仍有 keep-alive 连接挂着，由兜底定时器强制退出（延迟以避开 Windows 上
 *  stdin 句柄关闭期间的 process.exit 断言） */
function maybeExit() {
  if (stdinEnded && inFlight === 0) {
    setTimeout(() => process.exit(0), 200).unref();
  }
}

async function postLine(line) {
  const response = await fetch(mcpUrl, {
    method: 'POST',
    headers: REQUEST_HEADERS,
    body: line,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  // 202/204：通知被受理，无响应体，不向 stdout 写任何内容
  if (response.status === 202 || response.status === 204) {
    return null;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) {
    // 兜底：若服务端以 SSE 返回，逐行取 data 字段
    const body = await response.text();
    for (const rawLine of body.split('\n')) {
      if (!rawLine.startsWith('data:')) continue;
      const data = rawLine.slice(5).trim();
      if (!data) continue;
      try {
        writeMessage(JSON.parse(data));
      } catch { /* 忽略坏帧 */ }
    }
    return null;
  }

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error('HTTP ' + response.status + ': ' + detail);
  }

  return response.json();
}

async function handleLine(line) {
  const text = line.trim();
  if (!text) return;

  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return; // 无法解析的行直接忽略
  }
  const isNotification = message.id === undefined || message.id === null;

  try {
    const reply = await postLine(text);
    if (reply) writeMessage(reply);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error('[tianlai-mcp-bridge] ' + detail);
    if (!isNotification) {
      writeMessage({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32603, message: 'tianlai-mcp-bridge: ' + detail },
      });
    }
  }
}

function dispatch(line) {
  inFlight++;
  handleLine(line)
    .catch(() => { /* handleLine 自行处理错误 */ })
    .finally(() => {
      inFlight--;
      maybeExit();
    });
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  stdinBuffer += chunk;
  let newlineIndex;
  while ((newlineIndex = stdinBuffer.indexOf('\n')) >= 0) {
    const line = stdinBuffer.slice(0, newlineIndex);
    stdinBuffer = stdinBuffer.slice(newlineIndex + 1);
    dispatch(line);
  }
});
process.stdin.on('end', () => {
  stdinEnded = true;
  maybeExit();
});
process.stdin.on('error', () => process.exit(0));
`;

const getMcpBridgePath = (): string => path.join(app.getPath('userData'), MCP_BRIDGE_FILENAME);

/** 每次启动覆盖写入，保证脚本随应用版本更新 */
const ensureMcpBridgeFile = (): void => {
  try {
    fs.writeFileSync(getMcpBridgePath(), MCP_BRIDGE_SCRIPT, 'utf8');
  } catch (error) {
    console.error('[VoiceMCP] Failed to write mcp bridge script:', error);
  }
};

// ==================== AI 工具接入配置落盘（switch-driven，与 mcpEnabled 总开关无关） ====================

/** 各工具开关持久化状态（app_config.mcpTools，缺省视为关） */
const getToolEnabledMap = (): Record<string, boolean> => {
  const tools = readMcpConfig().mcpTools;
  if (!tools || typeof tools !== 'object' || Array.isArray(tools)) return {};
  return tools as Record<string, boolean>;
};

/** 工具落盘所需依赖（端口 / 令牌 / 桥接脚本路径） */
const currentToolDeps = (): VoiceMcpToolDeps => ({
  port: getPort(),
  token: ensureToken(),
  bridgePath: getMcpBridgePath(),
});

/** 端口或令牌变化后：只对已开启的工具重写配置段（未开启的不动其文件） */
const reconcileEnabledTools = (): void => {
  const deps = currentToolDeps();
  const enabledMap = getToolEnabledMap();
  for (const key of VOICE_MCP_TOOL_KEYS) {
    if (enabledMap[key] === true) {
      const result = reconcileVoiceMcpTool(key, true, deps);
      if (!result.success) {
        console.warn(`[VoiceMCP] reconcile ${key} after port/token change failed:`, result.error);
      }
    }
  }
};

// ==================== 生命周期与 IPC ====================

export const startVoiceMcpServer = (): void => {
  if (server) return;
  lastError = null;
  const port = getPort();
  ensureToken();
  server = http.createServer(handleRequest);
  server.on('error', (error) => {
    console.error('[VoiceMCP] server error:', error);
    lastError = error instanceof Error ? error.message : String(error);
    // 端口占用等监听失败：置空句柄让状态正确显示为未运行
    const s = server;
    server = null;
    listeningPort = 0;
    try {
      s?.close();
    } catch { /* ignore */ }
  });
  server.listen(port, '127.0.0.1', () => {
    listeningPort = port;
    console.log(`[VoiceMCP] server listening on http://127.0.0.1:${port}/mcp`);
  });
};

export const stopVoiceMcpServer = (): void => {
  if (!server) return;
  const s = server;
  server = null;
  listeningPort = 0;
  try {
    s.close();
  } catch { /* ignore */ }
};

export const getVoiceMcpState = (): VoiceMcpState => {
  const cfg = readMcpConfig();
  const enabledMap = getToolEnabledMap();
  // getter 无副作用：令牌缺失时片段里以空串占位（UI 挂载时会先补令牌再展示）
  const deps = { port: getPort(), token: cfg.mcpToken ?? '', bridgePath: getMcpBridgePath() };
  return {
    enabled: cfg.mcpEnabled === true,
    port: getPort(),
    token: cfg.mcpToken ?? '',
    running: server !== null && server.listening,
    error: lastError,
    bridgePath: getMcpBridgePath(),
    tools: getVoiceMcpToolMetas(deps).map((meta) => ({ ...meta, enabled: enabledMap[meta.key] === true })),
  };
};

/** 按当前配置对齐运行状态（配置变更后调用）：需开则开、需关则关、端口变了则重启 */
const syncServerWithConfig = (): void => {
  const enabled = readMcpConfig().mcpEnabled === true;
  if (!enabled) {
    stopVoiceMcpServer();
    return;
  }
  const port = getPort();
  if (server && server.listening && listeningPort === port) return;
  stopVoiceMcpServer();
  startVoiceMcpServer();
};

export const initVoiceMcpServer = (store: SqliteStore): void => {
  storeRef = store;

  // 生成 stdio 桥接脚本（供 Codex / Claude Desktop 等仅支持 stdio 的客户端离线接入）
  ensureMcpBridgeFile();

  // 启动时按开关状态对齐全部工具配置文件（ON→写入/更新，OFF→只删我们那一段）。
  // 各工具独立于 mcpEnabled 总开关：总开关只控制 HTTP 服务本身。
  try {
    const deps = currentToolDeps();
    const enabledMap = getToolEnabledMap();
    for (const key of VOICE_MCP_TOOL_KEYS) {
      const result = reconcileVoiceMcpTool(key, enabledMap[key] === true, deps);
      if (!result.success) {
        console.warn(`[VoiceMCP] startup reconcile ${key} failed:`, result.error);
      }
    }
  } catch (error) {
    console.warn('[VoiceMCP] startup tool reconcile failed:', error);
  }

  ipcMain.handle('voiceMcp:getState', () => getVoiceMcpState());

  // 应用配置（enabled / port），即时生效
  ipcMain.handle('voiceMcp:setConfig', (_e, patch: { enabled?: boolean; port?: number }) => {
    try {
      if (patch && typeof patch.enabled === 'boolean') {
        writeMcpConfig({ mcpEnabled: patch.enabled });
      }
      const oldPort = getPort();
      if (patch && typeof patch.port === 'number' && patch.port >= 1024 && patch.port <= 65535) {
        writeMcpConfig({ mcpPort: Math.floor(patch.port) });
      }
      syncServerWithConfig();
      // 端口变化：已开启工具的配置段里的 URL 需要重写
      if (getPort() !== oldPort) {
        reconcileEnabledTools();
      }
      return { success: true };
    } catch (error) {
      console.error('[VoiceMCP] setConfig failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to set MCP config' };
    }
  });

  ipcMain.handle('voiceMcp:regenerateToken', () => {
    try {
      const token = crypto.randomBytes(24).toString('hex');
      writeMcpConfig({ mcpToken: token });
      // 令牌轮换：已开启工具的配置段里的旧令牌需要重写
      reconcileEnabledTools();
      return { success: true, token };
    } catch (error) {
      console.error('[VoiceMCP] regenerateToken failed:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Failed to regenerate token' };
    }
  });

  // 单个 AI 工具接入开关：ON → 写入/更新我们拥有的配置段；OFF → 只删我们那一段。
  // 落盘失败（如用户配置文件不可解析）时回滚开关，保持 UI 与文件一致。
  ipcMain.handle('voiceMcp:setToolEnabled', (_e, tool: unknown, enabled: unknown) => {
    try {
      if (!isVoiceMcpToolKey(tool)) {
        return { success: false, action: 'none', error: `unknown tool: ${String(tool)}` };
      }
      if (typeof enabled !== 'boolean') {
        return { success: false, action: 'none', error: 'enabled must be a boolean' };
      }
      const enabledMap = getToolEnabledMap();
      enabledMap[tool] = enabled;
      writeMcpConfig({ mcpTools: { ...enabledMap } });
      const result = reconcileVoiceMcpTool(tool, enabled, currentToolDeps());
      if (!result.success) {
        const rollback = { ...getToolEnabledMap() };
        delete rollback[tool];
        writeMcpConfig({ mcpTools: rollback });
      }
      return result;
    } catch (error) {
      console.error('[VoiceMCP] setToolEnabled failed:', error);
      return { success: false, action: 'none', error: error instanceof Error ? error.message : 'Failed to set tool config' };
    }
  });

  // 首次启用时确保已有令牌（ getState 前台展示用 ）
  if (readMcpConfig().mcpEnabled === true) {
    ensureToken();
    startVoiceMcpServer();
  }
};
