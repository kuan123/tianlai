// 语音 MCP 各 AI 工具接入配置的落盘管理（switch-driven，参照 ccHookInstaller 模式）：
//   开关 ON  + 配置缺失/漂移（端口、令牌变化）→ 写入/更新我们拥有的那一段
//   开关 OFF + 配置存在     → 只删我们那一段
//   开关 OFF + 配置缺失     → 不动文件
// 绝不覆盖无法解析的用户文件（JSON 解析失败即报错返回，不写）。
//
// 各工具目标文件与归属段（只增删自己的键，其余内容原样保留）：
//   claude-code    ~/.claude.json                                → mcpServers.tianlai（HTTP 直连）
//   claude-desktop %APPDATA%\Claude\claude_desktop_config.json  → mcpServers.tianlai（node 桥接）
//   codex          ~/.codex/config.toml                          → [mcp_servers.tianlai] 托管块（node 桥接）
//   cursor         ~/.cursor/mcp.json                            → mcpServers.tianlai（HTTP 直连）
import fs from 'fs';
import os from 'os';
import path from 'path';

export type VoiceMcpToolKey = 'claude-code' | 'claude-desktop' | 'codex' | 'cursor';

export const VOICE_MCP_TOOL_KEYS: readonly VoiceMcpToolKey[] = ['claude-code', 'claude-desktop', 'codex', 'cursor'] as const;

export interface VoiceMcpToolDeps {
  port: number;
  token: string;
  bridgePath: string;
}

export interface VoiceMcpToolMeta {
  key: VoiceMcpToolKey;
  name: string;
  /** 实际写入的配置文件路径（homedir 缩写为 ~，供 UI 展示） */
  targetPath: string;
  /** stdio 桥接（需本机 Node.js） */
  needNode: boolean;
  /** 我们写入的配置片段（UI 展示用，与落盘内容一致） */
  snippet: string;
}

export interface VoiceMcpToolReconcileResult {
  success: boolean;
  action: 'none' | 'written' | 'removed';
  error?: string;
}

const SERVER_KEY = 'tianlai';
const BACKUP_SUFFIX = '.tianlai-bak';
/** Codex 托管块标记注释（与段落名共同构成归属标记） */
const CODEX_MARKER = '# tianlai voice mcp (managed by tianlai app)';
const CODEX_HEADER_RE = /^\s*\[\s*mcp_servers\s*\.\s*tianlai\s*\]\s*$/;

// ==================== 目标文件路径 ====================

export function claudeCodeConfigPath(): string {
  return path.join(os.homedir(), '.claude.json');
}

export function claudeDesktopConfigPath(): string {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  return path.join(os.homedir(), '.config', 'Claude', 'claude_desktop_config.json');
}

export function codexConfigPath(): string {
  return path.join(os.homedir(), '.codex', 'config.toml');
}

export function cursorConfigPath(): string {
  return path.join(os.homedir(), '.cursor', 'mcp.json');
}

/** homedir 前缀缩写为 ~（仅展示用） */
export function displayPath(p: string): string {
  const home = os.homedir();
  return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

function toolConfigPath(key: VoiceMcpToolKey): string {
  switch (key) {
    case 'claude-code': return claudeCodeConfigPath();
    case 'claude-desktop': return claudeDesktopConfigPath();
    case 'codex': return codexConfigPath();
    case 'cursor': return cursorConfigPath();
  }
}

// ==================== 通用原子写 / 一次性备份 ====================

function writeAtomicText(configPath: string, text: string): void {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = configPath + '.tianlai-tmp';
  fs.writeFileSync(tmpPath, text, 'utf8');
  fs.renameSync(tmpPath, configPath);
}

function backupOnce(configPath: string): void {
  try {
    const backupPath = configPath + BACKUP_SUFFIX;
    if (fs.existsSync(configPath) && !fs.existsSync(backupPath)) {
      fs.copyFileSync(configPath, backupPath);
    }
  } catch (error) {
    console.warn('[VoiceMcpToolConfigs] backup failed (continuing):', error instanceof Error ? error.message : String(error));
  }
}

// ==================== JSON 类工具（mcpServers.tianlai 键级归属） ====================

interface JsonServerEntry {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
}

function baseUrlOf(deps: VoiceMcpToolDeps): string {
  return `http://127.0.0.1:${deps.port}/mcp`;
}

function buildJsonServerEntry(key: VoiceMcpToolKey, deps: VoiceMcpToolDeps): JsonServerEntry {
  const baseUrl = baseUrlOf(deps);
  switch (key) {
    case 'claude-code':
      return { type: 'http', url: baseUrl, headers: { Authorization: `Bearer ${deps.token}` } };
    case 'claude-desktop':
      return { command: 'node', args: [deps.bridgePath, baseUrl, deps.token] };
    case 'cursor':
      return { url: baseUrl, headers: { Authorization: `Bearer ${deps.token}` } };
    default:
      // codex 走 TOML，不会到这
      return { url: baseUrl, headers: { Authorization: `Bearer ${deps.token}` } };
  }
}

/** 读取 JSON 配置：文件缺失视为空对象；存在但不可解析 → 抛错（绝不覆盖） */
function readJsonConfig(configPath: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    return {}; // 文件不存在 → 空配置
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${displayPath(configPath)} 根节点不是 JSON 对象`);
  }
  return parsed as Record<string, unknown>;
}

function upsertJsonMcpServer(key: VoiceMcpToolKey, deps: VoiceMcpToolDeps): VoiceMcpToolReconcileResult {
  const configPath = toolConfigPath(key);
  const parsed = readJsonConfig(configPath);
  const existing = (parsed.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers))
    ? { ...(parsed.mcpServers as Record<string, unknown>) }
    : {};
  const entry = buildJsonServerEntry(key, deps);
  if (JSON.stringify(existing[SERVER_KEY]) === JSON.stringify(entry)) {
    return { success: true, action: 'none' };
  }
  existing[SERVER_KEY] = entry;
  parsed.mcpServers = existing;
  backupOnce(configPath);
  writeAtomicText(configPath, `${JSON.stringify(parsed, null, 2)}\n`);
  return { success: true, action: 'written' };
}

function removeJsonMcpServer(key: VoiceMcpToolKey): VoiceMcpToolReconcileResult {
  const configPath = toolConfigPath(key);
  if (!fs.existsSync(configPath)) {
    return { success: true, action: 'none' };
  }
  const parsed = readJsonConfig(configPath);
  const servers = parsed.mcpServers;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers) || !(SERVER_KEY in (servers as Record<string, unknown>))) {
    return { success: true, action: 'none' };
  }
  const next = { ...(servers as Record<string, unknown>) };
  delete next[SERVER_KEY];
  if (Object.keys(next).length === 0) {
    delete parsed.mcpServers;
  } else {
    parsed.mcpServers = next;
  }
  backupOnce(configPath);
  writeAtomicText(configPath, `${JSON.stringify(parsed, null, 2)}\n`);
  return { success: true, action: 'removed' };
}

// ==================== Codex（TOML 托管块归属） ====================

/** 我们写入的托管块文本（含标记注释，结尾无换行） */
function codexManagedBlock(deps: VoiceMcpToolDeps): string {
  // TOML 单引号字面串：Windows 路径反斜杠无需转义
  return [
    CODEX_MARKER,
    '[mcp_servers.tianlai]',
    'command = "node"',
    `args = ['${deps.bridgePath}', '${baseUrlOf(deps)}', '${deps.token}']`,
  ].join('\n');
}

/** 从 TOML 文本中剥离我们的托管块（标记注释 + 段落直到下一个 [section] 或 EOF），其余内容原样保留 */
function stripCodexManagedBlock(raw: string): string {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];
  let inOurs = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (inOurs) {
      if (/^\[/.test(trimmed)) {
        inOurs = false; // 下一个 section 开始：此行保留
      } else {
        continue; // 仍在我们的块内：丢弃
      }
    }
    if (trimmed === CODEX_MARKER || CODEX_HEADER_RE.test(line)) {
      inOurs = true;
      // 去掉我们块前刚压入的空行，避免移除后留下双空行
      if (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
      continue;
    }
    out.push(line);
  }
  return out.join(eol);
}

function upsertCodexTool(deps: VoiceMcpToolDeps): VoiceMcpToolReconcileResult {
  const configPath = codexConfigPath();
  let raw = '';
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch { /* 文件不存在 → 视为空 */ }
  const stripped = stripCodexManagedBlock(raw);
  const base = stripped.replace(/\s+$/, '');
  const next = (base ? `${base}\n\n` : '') + codexManagedBlock(deps) + '\n';
  if (next === raw) {
    return { success: true, action: 'none' };
  }
  backupOnce(configPath);
  writeAtomicText(configPath, next);
  return { success: true, action: 'written' };
}

function removeCodexTool(): VoiceMcpToolReconcileResult {
  const configPath = codexConfigPath();
  if (!fs.existsSync(configPath)) {
    return { success: true, action: 'none' };
  }
  const raw = fs.readFileSync(configPath, 'utf8');
  const stripped = stripCodexManagedBlock(raw);
  if (stripped === raw) {
    return { success: true, action: 'none' };
  }
  backupOnce(configPath);
  writeAtomicText(configPath, stripped.replace(/\s+$/, '') + (stripped.trim() ? '\n' : ''));
  return { success: true, action: 'removed' };
}

// ==================== 对外 API ====================

export function isVoiceMcpToolKey(key: unknown): key is VoiceMcpToolKey {
  return typeof key === 'string' && (VOICE_MCP_TOOL_KEYS as readonly string[]).includes(key);
}

/** 各工具元信息（含将写入的配置片段），供设置页展示 */
export function getVoiceMcpToolMetas(deps: VoiceMcpToolDeps): VoiceMcpToolMeta[] {
  // snippet 在下方 map 中按 deps 生成，此处条目只需 key/名称/路径/是否需 Node
  const metas: Array<Omit<VoiceMcpToolMeta, 'targetPath' | 'snippet'> & { configPath: string }> = [
    { key: 'claude-code', name: 'Claude Code', configPath: claudeCodeConfigPath(), needNode: false },
    { key: 'claude-desktop', name: 'Claude Desktop', configPath: claudeDesktopConfigPath(), needNode: true },
    { key: 'codex', name: 'Codex', configPath: codexConfigPath(), needNode: true },
    { key: 'cursor', name: 'Cursor', configPath: cursorConfigPath(), needNode: false },
  ];
  return metas.map(({ configPath, ...meta }) => {
    const snippet = meta.key === 'codex'
      ? codexManagedBlock(deps)
      : JSON.stringify({ mcpServers: { tianlai: buildJsonServerEntry(meta.key, deps) } }, null, 2);
    return { ...meta, targetPath: displayPath(configPath), snippet };
  });
}

/** 按开关状态对齐某个工具的配置文件（ON→写入/更新，OFF→移除我们那一段） */
export function reconcileVoiceMcpTool(key: VoiceMcpToolKey, enabled: boolean, deps: VoiceMcpToolDeps): VoiceMcpToolReconcileResult {
  try {
    if (key === 'codex') {
      return enabled ? upsertCodexTool(deps) : removeCodexTool();
    }
    return enabled ? upsertJsonMcpServer(key, deps) : removeJsonMcpServer(key);
  } catch (error) {
    const message = `failed to update ${toolConfigPath(key)}: ${error instanceof Error ? error.message : String(error)}`;
    console.error('[VoiceMcpToolConfigs]', message);
    return { success: false, action: 'none', error: message };
  }
}
