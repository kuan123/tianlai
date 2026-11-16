// 本机其他 AI 工具配置文件里的 MCP server 只读扫描（MCP 页「外部工具」tab 数据源）。
// 与 voiceMcpToolConfigs 共用目标文件路径（那边负责写入我们自己的 tianlai 段，这边只读展示）：
//   claude-code    ~/.claude.json                                → 顶层 mcpServers + projects[*].mcpServers
//   claude-desktop claude_desktop_config.json                    → mcpServers
//   codex          ~/.codex/config.toml                          → [mcp_servers.<name>]（TOML 行式解析）
//   cursor         ~/.cursor/mcp.json                            → mcpServers
// 约束：任何来源文件缺失/不可解析都静默跳过（扫描永不抛错）；过滤我们注入的 tianlai 键。
import fs from 'fs';
import {
  claudeCodeConfigPath,
  claudeDesktopConfigPath,
  codexConfigPath,
  cursorConfigPath,
  displayPath,
} from './voiceMcpToolConfigs';

export type ExternalMcpSource = 'claude-code' | 'claude-desktop' | 'codex' | 'cursor';

export interface ExternalMcpServer {
  source: ExternalMcpSource;
  name: string;
  transportType: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** 来源配置文件路径（homedir 缩写为 ~，供 UI 展示） */
  configPath: string;
}

interface JsonServerEntry {
  type?: unknown;
  url?: unknown;
  headers?: unknown;
  command?: unknown;
  args?: unknown;
  env?: unknown;
}

// 我们经 voiceMcpToolConfigs 注入的键：对用户而言不是「外部配置」，不展示
const OWN_SERVER_KEY = 'tianlai';

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

function asStringArray(v: unknown): string[] | undefined {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : undefined;
}

function asStringRecord(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[k] = String(val);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function transportOf(entry: JsonServerEntry): 'stdio' | 'sse' | 'http' {
  if (entry.type === 'sse' || entry.type === 'http') return entry.type;
  if (asString(entry.url) && !asString(entry.command)) return 'http';
  return 'stdio';
}

function fromJsonEntry(source: ExternalMcpSource, name: string, entry: JsonServerEntry, configPath: string): ExternalMcpServer | null {
  if (!entry || typeof entry !== 'object') return null;
  const transportType = transportOf(entry);
  const server: ExternalMcpServer = {
    source,
    name,
    transportType,
    configPath: displayPath(configPath),
    command: asString(entry.command),
    args: asStringArray(entry.args),
    env: asStringRecord(entry.env),
    url: asString(entry.url),
    headers: asStringRecord(entry.headers),
  };
  return server;
}

/** 读取并解析 JSON 配置（文件缺失/解析失败返回 null，调用方跳过该来源） */
function readJsonFile(configPath: string): Record<string, unknown> | null {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    return null; // 文件不存在
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch (error) {
    console.warn('[ExternalMcpScanner] JSON parse failed:', displayPath(configPath), error instanceof Error ? error.message : String(error));
    return null;
  }
}

function collectMcpServersObject(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  const servers = (node as Record<string, unknown>).mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return null;
  return servers as Record<string, unknown>;
}

function scanJsonSource(source: ExternalMcpSource, configPath: string): ExternalMcpServer[] {
  const parsed = readJsonFile(configPath);
  if (!parsed) return [];
  const results = new Map<string, ExternalMcpServer>();
  // 顶层 mcpServers（user scope）优先
  const top = collectMcpServersObject(parsed);
  if (top) {
    for (const [name, entry] of Object.entries(top)) {
      if (name === OWN_SERVER_KEY) continue;
      const server = fromJsonEntry(source, name, entry as JsonServerEntry, configPath);
      if (server) results.set(name, server);
    }
  }
  // claude-code 的项目级 mcpServers（local scope）：同名已被顶层占用则跳过
  if (source === 'claude-code' && parsed.projects && typeof parsed.projects === 'object' && !Array.isArray(parsed.projects)) {
    for (const project of Object.values(parsed.projects as Record<string, unknown>)) {
      const projectServers = collectMcpServersObject(project);
      if (!projectServers) continue;
      for (const [name, entry] of Object.entries(projectServers)) {
        if (name === OWN_SERVER_KEY || results.has(name)) continue;
        const server = fromJsonEntry(source, name, entry as JsonServerEntry, configPath);
        if (server) results.set(name, server);
      }
    }
  }
  return [...results.values()];
}

// ==================== Codex TOML（[mcp_servers.<name>] 行式解析） ====================

/** 解析 TOML 标量/数组为 string | string[]（展示用途，宽松处理） */
function parseTomlValue(raw: string): string | string[] | undefined {
  let t = raw.trim();
  if (!t) return undefined;
  if (t.startsWith('[')) {
    const end = t.lastIndexOf(']');
    const inner = t.slice(1, end > 0 ? end : t.length);
    const items: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(inner)) !== null) {
      items.push(m[1] !== undefined ? m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : (m[2] as string));
    }
    return items;
  }
  if (t.startsWith('"')) {
    const m = /^"((?:[^"\\]|\\.)*)"/.exec(t);
    return m ? m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\') : t;
  }
  if (t.startsWith("'")) {
    const m = /^'([^']*)'/.exec(t);
    return m ? m[1] : t;
  }
  // 裸值（数字/布尔）：截掉行内注释
  const hash = t.indexOf(' #');
  if (hash >= 0) t = t.slice(0, hash).trim();
  return t || undefined;
}

/** 解析内联表 { "K" = "v", N = 1, ... }（codex 旧版 env_vars 形态；键支持引号/裸字） */
function parseInlineTable(raw: string): Record<string, string> | undefined {
  const t = raw.trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return undefined;
  const inner = t.slice(1, -1);
  const out: Record<string, string> = {};
  const re = /(?:"([^"]+)"|([A-Za-z0-9_.-]+))\s*=\s*("[^"]*"|'[^']*'|[^,}]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    const key = m[1] ?? m[2];
    const value = parseTomlValue(m[3]);
    if (key && value !== undefined && !Array.isArray(value)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function stripQuotes(name: string): string {
  const t = name.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

interface CodexSection {
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
}

function scanCodexSource(configPath: string): ExternalMcpServer[] {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    return []; // 文件不存在
  }
  const sections = new Map<string, CodexSection>();
  const envSubs = new Map<string, Record<string, string>>();
  let current: { name: string; env: boolean } | null = null;
  const headerRe = /^\s*\[\s*mcp_servers\s*\.\s*([^\]]+?)\s*\]\s*$/;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const header = headerRe.exec(line);
    if (header) {
      const rest = stripQuotes(header[1]);
      // mcp_servers.<name> 或 mcp_servers.<name>.env（更深层嵌套忽略）
      if (rest.endsWith('.env')) {
        const name = rest.slice(0, -'.env'.length).trim();
        current = name ? { name, env: true } : null;
      } else {
        current = { name: rest, env: false };
      }
      continue;
    }
    if (/^\s*\[/.test(line)) { // 其他 section：结束当前块
      current = null;
      continue;
    }
    if (!current) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const valueRaw = trimmed.slice(eq + 1);
    if (current.env) {
      const value = parseTomlValue(valueRaw);
      if (value !== undefined && !Array.isArray(value)) {
        const bucket = envSubs.get(current.name) || {};
        bucket[key] = value;
        envSubs.set(current.name, bucket);
      }
      continue;
    }
    const section = sections.get(current.name) || {};
    const value = parseTomlValue(valueRaw);
    if (key === 'command' && typeof value === 'string') section.command = value;
    else if (key === 'args' && Array.isArray(value)) section.args = value;
    else if (key === 'url' && typeof value === 'string') section.url = value;
    else if (key === 'env_vars') {
      const env = parseInlineTable(valueRaw);
      if (env) section.env = { ...(section.env || {}), ...env };
    }
    sections.set(current.name, section);
  }
  const results: ExternalMcpServer[] = [];
  for (const [name, section] of sections.entries()) {
    if (name === OWN_SERVER_KEY || !name) continue;
    const env = { ...(section.env || {}), ...(envSubs.get(name) || {}) };
    results.push({
      source: 'codex',
      name,
      transportType: section.url && !section.command ? 'http' : 'stdio',
      command: section.command,
      args: section.args,
      env: Object.keys(env).length > 0 ? env : undefined,
      url: section.url,
      configPath: displayPath(configPath),
    });
  }
  return results;
}

// ==================== 对外 API ====================

/** 扫描本机其他工具配置的 MCP server（只读；按 source+name 排序） */
export function scanExternalMcpServers(): ExternalMcpServer[] {
  const results: ExternalMcpServer[] = [
    ...scanJsonSource('claude-code', claudeCodeConfigPath()),
    ...scanJsonSource('claude-desktop', claudeDesktopConfigPath()),
    ...scanCodexSource(codexConfigPath()),
    ...scanJsonSource('cursor', cursorConfigPath()),
  ];
  results.sort((a, b) => (a.source === b.source ? a.name.localeCompare(b.name) : a.source.localeCompare(b.source)));
  return results;
}
