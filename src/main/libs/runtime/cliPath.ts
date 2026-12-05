// CLI 二进制路径解析（claude / codex 共用）。
//
// PATH 探测 + 登录 shell 回退：GUI 启动的 Electron 不继承用户 PATH，fnm/nvm/volta
// 装的 claude/codex 探测不到时，fork `$SHELL -ilc 'which <bin>'` 从 rc 文件解析。
// Windows 额外使用 cowork 环境中补全的注册表 PATH。成功结果缓存 30 分钟，
// 未找到的结果短暂缓存，以便运行中的应用识别新安装的 CLI。
// 支持环境变量覆盖（TIANLAI_CLAUDE_PATH / TIANLAI_CODEX_PATH）。
//
// 全部探测走 probeCommandAsync（execFile）：不阻塞 Electron 主进程事件循环
//（见 requirements/20260825-首条消息阻塞优化 P2），缓存以 Promise 形式保存，
// 并发调用共享同一次探测。

import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { homedir } from 'os';
import * as nodePath from 'path';

import { probeCommandAsync } from '../asyncProbe';
import { coworkLog } from '../coworkLogger';
import { getEnhancedEnv } from '../coworkUtil';

const CACHE_TTL_MS = 30 * 60 * 1000;
const MISS_CACHE_TTL_MS = 10 * 1000;

// CLI 状态（path + version）缓存：探测 + --version 都有子进程成本，缓存 5min。
const STATUS_CACHE_TTL_MS = 5 * 60 * 1000;
const VERSION_PROBE_TIMEOUT_MS = 3000;

const cache = new Map<string, { promise: Promise<string | null>; at: number; found?: boolean }>();
const statusCache = new Map<string, { promise: Promise<string | null>; at: number }>();

async function probeVersion(binPath: string): Promise<string | null> {
  // 仅 .cmd/.bat 用 shell；.exe 直接探测，
  // 否则 shell:true 会破坏反斜杠路径导致探测失败。
  const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binPath);
  const result = await probeCommandAsync(binPath, ['--version'], {
    timeout: VERSION_PROBE_TIMEOUT_MS,
    shell: needsShell,
  });
  if (result.status === 0) {
    const out = `${result.stdout}${result.stderr}`.trim();
    return out.split(/\r?\n/)[0] || null;
  }
  return null;
}

async function probeStatus(binName: string, envOverride: string): Promise<CliBinaryStatus> {
  const path = await resolveCliPath(binName, envOverride);
  if (!path) return { path: null, version: null };

  const cached = statusCache.get(path);
  if (cached && Date.now() - cached.at < STATUS_CACHE_TTL_MS) {
    return { path, version: await cached.promise };
  }
  const versionPromise = probeVersion(path);
  statusCache.set(path, { promise: versionPromise, at: Date.now() });
  return { path, version: await versionPromise };
}

export interface CliBinaryStatus {
  path: string | null;
  version: string | null;
}

export async function getCliStatus(): Promise<{ claude: CliBinaryStatus; codex: CliBinaryStatus }> {
  const [claude, codex] = await Promise.all([
    probeStatus('claude', 'TIANLAI_CLAUDE_PATH'),
    probeStatus('codex', 'TIANLAI_CODEX_PATH'),
  ]);
  return { claude, codex };
}

// CLI 详情（供「本地 CLI」子页展开卡片）：path/version 复用探测缓存，model 读取 CLI 自身配置文件
export interface CliBinaryDetail extends CliBinaryStatus {
  /** CLI 配置的默认模型（未配置为 null） */
  model: string | null;
  /** model 字段的读取来源配置文件路径（文件可能不存在） */
  configPath: string | null;
}

// Claude Code 默认模型：~/.claude/settings.json 或 ~/.claude.json 顶层 model 字段（JSON），
// 其次取 env.ANTHROPIC_MODEL（Claude Code 官方支持的模型环境变量写法，settings.json env 段）
async function readClaudeModel(): Promise<{ model: string | null; configPath: string | null }> {
  const candidates = [
    nodePath.join(homedir(), '.claude', 'settings.json'),
    nodePath.join(homedir(), '.claude.json'),
  ];
  for (const configPath of candidates) {
    try {
      const parsed = JSON.parse(await readFile(configPath, 'utf8'));
      const topLevelModel = typeof parsed?.model === 'string' ? parsed.model.trim() : '';
      if (topLevelModel) return { model: topLevelModel, configPath };
      const envModel = typeof parsed?.env?.ANTHROPIC_MODEL === 'string' ? parsed.env.ANTHROPIC_MODEL.trim() : '';
      if (envModel) return { model: envModel, configPath };
    } catch {
      // 文件不存在或解析失败，尝试下一个候选
    }
  }
  return { model: null, configPath: candidates[0] };
}

// Codex 默认模型：~/.codex/config.toml 顶层 `model = "..."`（仅首个 [section] 之前生效；
// 正则锚定行首 model=，不会误配 model_provider / review_model / model_context_window）
async function readCodexModel(): Promise<{ model: string | null; configPath: string | null }> {
  const configPath = nodePath.join(homedir(), '.codex', 'config.toml');
  try {
    const raw = await readFile(configPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break; // 进入 [section]，顶层作用域结束
      const match = line.match(/^\s*model\s*=\s*"?([^"\r\n#]+)"?/);
      if (match) return { model: match[1].trim(), configPath };
    }
  } catch {
    // 文件不存在
  }
  return { model: null, configPath };
}

export async function getCliDetail(): Promise<{ claude: CliBinaryDetail; codex: CliBinaryDetail }> {
  const [claude, codex, claudeModel, codexModel] = await Promise.all([
    probeStatus('claude', 'TIANLAI_CLAUDE_PATH'),
    probeStatus('codex', 'TIANLAI_CODEX_PATH'),
    readClaudeModel(),
    readCodexModel(),
  ]);
  return {
    claude: { ...claude, model: claudeModel.model, configPath: claudeModel.configPath },
    codex: { ...codex, model: codexModel.model, configPath: codexModel.configPath },
  };
}

function pickFirst(stdout: string | undefined): string | null {
  if (!stdout) return null;
  const first = stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 0);
  return first || null;
}

// Windows `where` 会把 npm 全局装的启动器全列出来：无扩展名 sh 包装脚本排在
// .cmd/.ps1 之前（同目录内按名序），而它只是文本启动器、直接 spawn 必然 ENOENT。
// 按可 spawn 度选行：真实 .exe（原生安装器 / 包内 bin）＞ 从 shim 位置推导同安装
// 内的包内 .exe（仍是用户本地安装，非本项目 node_modules）＞ .cmd/.bat（消费方
// 以 shell 启动）＞ 原样返回首行（保底，行为同旧版）。
const NPM_PACKAGE_BIN: Record<string, string> = {
  claude: '@anthropic-ai/claude-code',
  codex: '@openai/codex',
};

function pickWindowsLine(lines: string[], binName: string): string | null {
  const exe = lines.find((l) => /\.exe$/i.test(l));
  if (exe) return exe;
  const pkgName = NPM_PACKAGE_BIN[binName];
  if (pkgName) {
    for (const line of lines) {
      const derived = nodePath.join(
        nodePath.dirname(line),
        'node_modules',
        pkgName,
        'bin',
        `${binName}.exe`,
      );
      try {
        if (existsSync(derived)) return derived;
      } catch {
        // existsSync 按契约不抛，防御性吞掉（如网络盘权限）
      }
    }
  }
  const cmd = lines.find((l) => /\.(cmd|bat)$/i.test(l));
  if (cmd) return cmd;
  return lines[0] ?? null;
}

export function resolveCliPath(binName: string, envOverride?: string): Promise<string | null> {
  const cacheKey = `${binName}:${envOverride ?? ''}:${envOverride ? process.env[envOverride] ?? '' : ''}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < (cached.found === false ? MISS_CACHE_TTL_MS : CACHE_TTL_MS)) {
    return cached.promise;
  }

  const promise = doResolveCliPath(binName, envOverride).catch((error): string | null => {
    coworkLog('WARN', 'cliPath', `probe for ${binName} failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  });
  const entry = { promise, at: Date.now(), found: undefined as boolean | undefined };
  cache.set(cacheKey, entry);
  void promise.then((path) => { entry.found = Boolean(path); });
  return promise;
}

async function doResolveCliPath(binName: string, envOverride?: string): Promise<string | null> {
  // 1. env override
  if (envOverride) {
    const envVal = process.env[envOverride]?.trim();
    if (envVal) {
      return envVal;
    }
  }

  let resolved: string | null = null;

  // 2. PATH probe via which / where
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const result = await probeCommandAsync(whichCmd, [binName], { timeout: 5000 });
  if (result.status === 0 && result.stdout) {
    const lines = result.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    resolved = process.platform === 'win32' ? pickWindowsLine(lines, binName) : lines[0] ?? null;
  }

  // 3. Windows GUI 进程可能继承了过期的 PATH。cowork 环境会补入注册表中的
  // 当前 PATH（包括 nvm 的 .nodejs 目录），用同一环境重试一次。
  if (!resolved && process.platform === 'win32') {
    const env = await getEnhancedEnv('local');
    const retry = await probeCommandAsync(whichCmd, [binName], { timeout: 5000, env });
    if (retry.status === 0 && retry.stdout) {
      const lines = retry.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      resolved = pickWindowsLine(lines, binName);
    }
  }

  // 4. 登录 shell 回退（Windows 无 $SHELL，跳过）
  if (!resolved) {
    const shell = process.env.SHELL || '';
    if (shell && process.platform !== 'win32') {
      const loginResult = await probeCommandAsync(shell, ['-ilc', `which ${binName}`], { timeout: 15000 });
      if (loginResult.status === 0) {
        resolved = pickFirst(loginResult.stdout);
      }
    }
  }

  if (!resolved) {
    coworkLog(
      'WARN',
      'cliPath',
      `${binName} 未在 PATH 找到${envOverride ? `（也未设 ${envOverride}）` : ''}。请安装 ${binName} 或设置 ${envOverride ?? 'TIANLAI_*_PATH'} 指向其可执行文件。`,
    );
  }
  return resolved;
}

export function getClaudeCliPath(): Promise<string | null> {
  return resolveCliPath('claude', 'TIANLAI_CLAUDE_PATH');
}

export function getCodexCliPath(): Promise<string | null> {
  return resolveCliPath('codex', 'TIANLAI_CODEX_PATH');
}
