// Claude Agent SDK runtime backend.
//
// 从 coworkRunner.runClaudeCodeLocal 迁出：负责驱动 @anthropic-ai/claude-agent-sdk
// （loadClaudeSdk -> query -> 流式事件），把 SDK 事件原样作为 NormalizedEvent yield 出去，
// 由 coworkRunner.handleClaudeEvent 消费。
//
// 迁出的职责：SDK 路径解析、env 增强、Windows git-bash 前置检查、stderr 致命错误检测、
// options 构造、spawnClaudeCodeProcess 打包态重写、memory MCP 注入、用户 MCP 注入（含
// Windows/macOS 命令改写）、启动超时、图片附件 prompt 构造。
//
// 留在 coworkRunner 的职责：会话状态、apiConfig 解析、用户 MCP 列表解析+过滤、
// claudeSessionId 重置、事件消费（handleClaudeEvent）、流式收尾、status/memory/complete、
// catch/finally 清理。

import { app } from 'electron';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk';
import { getClaudeCodePath } from '../claudeSettings';
import { loadClaudeSdk } from '../claudeSdk';
import { getElectronNodeRuntimePath, getEnhancedEnvWithTmpdir } from '../coworkUtil';
import { probeCommandAsync } from '../asyncProbe';
import { coworkLog, getCoworkLogPath } from '../coworkLogger';
import type { NormalizedEvent, RuntimeBackend, RuntimeExecOptions } from './types';

const STDERR_TAIL_MAX_CHARS = 24_000;
// 首事件（CLI init 握手）等待上限：第三方 Anthropic 兼容端点常态 8~15s、
// 高峰排队 30s+（实测 2026-09-28 两次 30s 误杀），30s 会掐死正常等待。
// 真挂的场景（认证错/连不上）由 STDERR_FATAL_PATTERNS 提前 abort，不会白等。
const SDK_STARTUP_TIMEOUT_MS = 90_000;
const SDK_STARTUP_TIMEOUT_WITH_USER_MCP_MS = 120_000;

const STDERR_FATAL_PATTERNS = [
  /authentication[_ ]error/i,
  /invalid[_ ]api[_ ]key/i,
  /unauthorized/i,
  /model[_ ]not[_ ]found/i,
  /connection[_ ]refused/i,
  /ECONNREFUSED/,
  /could not connect/i,
  /api[_ ]key[_ ]not[_ ]valid/i,
  /permission[_ ]denied/i,
  /access[_ ]denied/i,
  /rate[_ ]limit/i,
  /quota[_ ]exceeded/i,
  /billing/i,
  /overloaded/i,
];

const WINDOWS_HIDE_INIT_SCRIPT_NAME = 'windows_hide_init.cjs';
const WINDOWS_HIDE_INIT_SCRIPT_CONTENT = [
  '\'use strict\';',
  '',
  'if (process.platform === \'win32\') {',
  '  const childProcess = require(\'child_process\');',
  '',
  '  const addWindowsHide = (options) => {',
  '    if (options == null) return { windowsHide: true };',
  '    if (typeof options !== \'object\') return options;',
  '    if (Object.prototype.hasOwnProperty.call(options, \'windowsHide\')) return options;',
  '    return { ...options, windowsHide: true };',
  '  };',
  '',
  '  const patch = (name, buildWrapper) => {',
  '    const original = childProcess[name];',
  '    if (typeof original !== \'function\') return;',
  '    childProcess[name] = buildWrapper(original);',
  '  };',
  '',
  '  patch(\'spawn\', (original) => function patchedSpawn(command, args, options) {',
  '    if (Array.isArray(args) || args === undefined) {',
  '      return original.call(this, command, args, addWindowsHide(options));',
  '    }',
  '    return original.call(this, command, addWindowsHide(args));',
  '  });',
  '',
  '  patch(\'spawnSync\', (original) => function patchedSpawnSync(command, args, options) {',
  '    if (Array.isArray(args) || args === undefined) {',
  '      return original.call(this, command, args, addWindowsHide(options));',
  '    }',
  '    return original.call(this, command, addWindowsHide(args));',
  '  });',
  '',
  '  patch(\'fork\', (original) => function patchedFork(modulePath, args, options) {',
  '    if (Array.isArray(args) || args === undefined) {',
  '      return original.call(this, modulePath, args, addWindowsHide(options));',
  '    }',
  '    return original.call(this, modulePath, addWindowsHide(args));',
  '  });',
  '',
  '  patch(\'exec\', (original) => function patchedExec(command, options, callback) {',
  '    if (typeof options === \'function\' || options === undefined) {',
  '      return original.call(this, command, addWindowsHide(undefined), options);',
  '    }',
  '    return original.call(this, command, addWindowsHide(options), callback);',
  '  });',
  '',
  '  patch(\'execFile\', (original) => function patchedExecFile(file, args, options, callback) {',
  '    if (Array.isArray(args) || args === undefined) {',
  '      if (typeof options === \'function\' || options === undefined) {',
  '        return original.call(this, file, args, addWindowsHide(undefined), options);',
  '      }',
  '      return original.call(this, file, args, addWindowsHide(options), callback);',
  '    }',
  '    if (typeof args === \'function\' || args === undefined) {',
  '      return original.call(this, file, addWindowsHide(undefined), args);',
  '    }',
  '    return original.call(this, file, addWindowsHide(args), options, callback);',
  '  });',
  '}',
  '',
].join('\n');

function ensureWindowsChildProcessHideInitScript(): string | null {
  if (process.platform !== 'win32') {
    return null;
  }

  try {
    const initDir = path.join(app.getPath('userData'), 'cowork', 'bin');
    fs.mkdirSync(initDir, { recursive: true });
    const initScriptPath = path.join(initDir, WINDOWS_HIDE_INIT_SCRIPT_NAME);

    const existing = fs.existsSync(initScriptPath)
      ? fs.readFileSync(initScriptPath, 'utf8')
      : '';
    if (existing !== WINDOWS_HIDE_INIT_SCRIPT_CONTENT) {
      fs.writeFileSync(initScriptPath, WINDOWS_HIDE_INIT_SCRIPT_CONTENT, 'utf8');
    }
    return initScriptPath;
  } catch (error) {
    coworkLog(
      'WARN',
      'runClaudeCodeLocal',
      `Failed to prepare Windows child-process hide init script: ${error instanceof Error ? error.message : String(error)}`
    );
    return null;
  }
}

function prependNodeRequireArg(args: string[], scriptPath: string): string[] {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '--require' && args[i + 1] === scriptPath) {
      return args;
    }
  }
  return ['--require', scriptPath, ...args];
}

// Claude-specific 依赖：用加载到的 SDK 的 tool() 构造 in-process memory MCP 工具。
// coworkRunner 提供，因为它持有 runConversationSearchTool/runRecentChatsTool/runMemoryUserEditsTool
// 与 config.memoryEnabled。
export interface AgentSdkBackendDeps {
  buildMemoryTools: (tool: any) => any[];
}

export class AgentSdkBackend implements RuntimeBackend {
  readonly kind = 'agent-sdk' as const;

  constructor(private readonly deps: AgentSdkBackendDeps) {}

  async *execute(opts: RuntimeExecOptions): AsyncIterable<NormalizedEvent> {
    // apiConfig 不在此处直接使用——ANTHROPIC_* env 由 getEnhancedEnvWithTmpdir 内部解析。
    // claude/codex CLI runtime 复用各自 CLI 的 ~/.claude / ~/.codex 登录，也不用 apiConfig。
    const { cwd, systemPrompt, prompt, imageAttachments, abortController } = opts;
    const canUseTool = opts.canUseTool;
    const isStopRequested = opts.isStopRequested ?? (() => abortController.signal.aborted);
    const stopRequested = () => isStopRequested() || abortController.signal.aborted;

    if (stopRequested()) return;

    const claudeCodePath = getClaudeCodePath();
    const envVars = await getEnhancedEnvWithTmpdir(cwd, 'local');
    const electronNodeRuntimePath = getElectronNodeRuntimePath();
    const windowsHideInitScript = ensureWindowsChildProcessHideInitScript();
    let stderrTail = '';

    // Log MCP-relevant environment for debugging
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: isPackaged=${app.isPackaged}, platform=${process.platform}, arch=${process.arch}`);
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: LOBSTERAI_ELECTRON_PATH=${envVars.LOBSTERAI_ELECTRON_PATH || '(not set)'}`);
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: ELECTRON_RUN_AS_NODE=${envVars.ELECTRON_RUN_AS_NODE || '(not set)'}`);
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: NODE_PATH=${envVars.NODE_PATH || '(not set)'}`);
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: HOME=${envVars.HOME || '(not set)'}`);
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: TMPDIR=${envVars.TMPDIR || '(not set)'}`);
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: LOBSTERAI_NPM_BIN_DIR=${envVars.LOBSTERAI_NPM_BIN_DIR || '(not set)'}`);
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: claudeCodePath=${claudeCodePath}`);
    // Log full PATH split by delimiter. 合并为单条写入：coworkLog 每次
    // appendFileSync 同步 IO，逐条打印 ~40 个 PATH 项会放大首条消息阻塞。
    const pathEntries = (envVars.PATH || '').split(path.delimiter);
    coworkLog('INFO', 'runClaudeCodeLocal', `MCP env: PATH has ${pathEntries.length} entries:`, {
      PATH: pathEntries.map((entry, index) => `[${index}] ${entry}`).join('\n'),
    });

    // When packaged, process.execPath is the Electron binary.
    // child_process.fork() uses process.execPath by default, so without
    // ELECTRON_RUN_AS_NODE the SDK would launch another Electron app instance
    // instead of running cli.js as a Node script, causing exit code 1.
    if (app.isPackaged) {
      envVars.ELECTRON_RUN_AS_NODE = '1';
    }

    // On Windows, check that git-bash is available before attempting to start.
    // Claude Code CLI requires git-bash for shell tool execution.
    if (process.platform === 'win32' && !envVars.CLAUDE_CODE_GIT_BASH_PATH) {
      const bashResolutionDiagnostic = typeof envVars.LOBSTERAI_GIT_BASH_RESOLUTION_ERROR === 'string'
        ? envVars.LOBSTERAI_GIT_BASH_RESOLUTION_ERROR.trim()
        : '';
      const errorMsg = 'Windows local execution requires a healthy Git Bash runtime, but no valid bash was resolved. '
        + 'This may be caused by missing bundled PortableGit or a conflicting system bash that cannot run cygpath. '
        + 'Please reinstall or upgrade to a correctly built version that includes resources/mingit. '
        + 'Advanced fallback: set CLAUDE_CODE_GIT_BASH_PATH to your bash.exe path '
        + '(e.g. C:\\Program Files\\Git\\bin\\bash.exe).'
        + (bashResolutionDiagnostic ? ` Resolver diagnostic: ${bashResolutionDiagnostic}` : '');
      coworkLog('ERROR', 'runClaudeCodeLocal', errorMsg);
      throw new Error(errorMsg);
    }

    if (process.platform === 'win32') {
      coworkLog('INFO', 'runClaudeCodeLocal', 'Resolved Windows git-bash path', {
        gitBashPath: envVars.CLAUDE_CODE_GIT_BASH_PATH,
      });
    }

    const handleSdkStderr = (message: string): void => {
      stderrTail += message;
      if (stderrTail.length > STDERR_TAIL_MAX_CHARS) {
        stderrTail = stderrTail.slice(-STDERR_TAIL_MAX_CHARS);
      }
      coworkLog('WARN', 'ClaudeCodeProcess', 'stderr output', { stderr: message });

      // Detect fatal errors early and abort the session
      for (const pattern of STDERR_FATAL_PATTERNS) {
        if (pattern.test(message)) {
          coworkLog('ERROR', 'ClaudeCodeProcess', 'Fatal error detected in stderr, aborting', {
            pattern: pattern.toString(),
            stderr: message,
          });
          if (!abortController.signal.aborted) {
            abortController.abort();
          }
          break;
        }
      }
    };

    const options: Record<string, unknown> = {
      cwd,
      abortController,
      env: envVars,
      pathToClaudeCodeExecutable: claudeCodePath,
      permissionMode: 'default',
      // 只加载应用自身 MCP 库注入的 servers：CLI 默认还会读用户级 ~/.claude.json 的
      // mcpServers（开发机上即 codegraph），每个会话都会 spawn 一条
      // codegraph.cmd → npm-shim → spawnSync(node.exe) 链，npm-shim 不带 windowsHide
      // 会弹 node.exe 控制台窗口；且用户个人 Claude Code 配置不应泄进产品会话。
      strictMcpConfig: true,
      includePartialMessages: true,
      stderr: handleSdkStderr,
      canUseTool: async (
        toolName: string,
        toolInput: unknown,
        { signal }: { signal: AbortSignal },
      ): Promise<PermissionResult> => {
        if (!canUseTool) {
          return { behavior: 'allow' };
        }
        return canUseTool(toolName, toolInput, signal);
      },
    };

    if (app.isPackaged) {
      // The SDK's default ProcessTransport uses child_process.fork() and may
      // relaunch the Electron app binary on some macOS installs. Override the
      // process spawner to force Node-mode execution via Electron directly.
      options.spawnClaudeCodeProcess = (spawnOptions: {
        command: string;
        args: string[];
        cwd?: string;
        env?: NodeJS.ProcessEnv;
        signal?: AbortSignal;
      }) => {
        const isPackagedDarwin = app.isPackaged && process.platform === 'darwin';
        const useElectronShim =
          process.platform === 'win32'
          || isPackagedDarwin
          || spawnOptions.env?.LOBSTERAI_NODE_SHIM_ACTIVE === '1';
        const spawnEnv: NodeJS.ProcessEnv = {
          ...(spawnOptions.env ?? {}),
          ELECTRON_RUN_AS_NODE: '1',
        };
        if (useElectronShim) {
          spawnEnv.LOBSTERAI_ELECTRON_PATH = spawnOptions.env?.LOBSTERAI_ELECTRON_PATH || electronNodeRuntimePath;
        } else {
          delete spawnEnv.LOBSTERAI_ELECTRON_PATH;
        }

        let command = spawnOptions.command || 'node';
        const normalizedCommand = command.trim().toLowerCase();
        const commandBaseName = path.basename(command).toLowerCase();
        const isNodeLikeCommand = normalizedCommand === 'node'
          || normalizedCommand === 'node.exe'
          || commandBaseName === 'node'
          || commandBaseName === 'node.exe'
          || commandBaseName === 'node.cmd'
          || normalizedCommand.endsWith('\\node.cmd')
          || normalizedCommand.endsWith('/node.cmd');
        if (process.platform === 'win32' && isNodeLikeCommand) {
          command = electronNodeRuntimePath;
          spawnEnv.LOBSTERAI_ELECTRON_PATH = electronNodeRuntimePath;
          coworkLog('INFO', 'runClaudeCodeLocal', `Rewrote Windows SDK command "${spawnOptions.command || 'node'}" to Electron runtime: ${electronNodeRuntimePath}`);
        } else if (isPackagedDarwin && isNodeLikeCommand) {
          command = electronNodeRuntimePath;
          spawnEnv.LOBSTERAI_ELECTRON_PATH = electronNodeRuntimePath;
          coworkLog('INFO', 'runClaudeCodeLocal', `Rewrote packaged macOS SDK command "${spawnOptions.command || 'node'}" to Electron helper runtime: ${electronNodeRuntimePath}`);
        }

        if (isPackagedDarwin && command && path.isAbsolute(command)) {
          const commandCandidates = new Set<string>([command, path.resolve(command)]);
          const appExecCandidates = new Set<string>([process.execPath, path.resolve(process.execPath)]);
          try {
            commandCandidates.add(fs.realpathSync.native(command));
          } catch {
            // Ignore realpath resolution errors.
          }
          try {
            appExecCandidates.add(fs.realpathSync.native(process.execPath));
          } catch {
            // Ignore realpath resolution errors.
          }
          const pointsToAppExecutable = Array.from(commandCandidates).some((candidate) => appExecCandidates.has(candidate));
          if (pointsToAppExecutable) {
            command = electronNodeRuntimePath;
            spawnEnv.LOBSTERAI_ELECTRON_PATH = electronNodeRuntimePath;
            coworkLog('WARN', 'runClaudeCodeLocal', 'SDK spawner command points to app executable; rewriting to Electron helper runtime');
          }
        }
        coworkLog('INFO', 'runClaudeCodeLocal', 'Using packaged custom SDK spawner', {
          command,
          args: spawnOptions.args,
        });

        const shouldInjectWindowsHideRequire =
          process.platform === 'win32'
          && Boolean(windowsHideInitScript)
          && spawnOptions.args.length > 0
          && /\.m?js$/i.test(path.basename(spawnOptions.args[0]));
        const effectiveSpawnArgs = shouldInjectWindowsHideRequire
          ? prependNodeRequireArg(spawnOptions.args, windowsHideInitScript as string)
          : spawnOptions.args;
        if (shouldInjectWindowsHideRequire) {
          coworkLog('INFO', 'runClaudeCodeLocal', `Injected Windows hidden-subprocess preload: ${windowsHideInitScript}`);
        }

        const child = spawn(command, effectiveSpawnArgs, {
          cwd: spawnOptions.cwd,
          env: spawnEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: process.platform === 'win32',
          signal: spawnOptions.signal,
        });

        child.stderr?.on('data', (chunk: Buffer | string) => {
          handleSdkStderr(chunk.toString());
        });

        return child;
      };
    }

    if (systemPrompt) {
      options.systemPrompt = systemPrompt;
    }

    // 原生会话延续：上一轮 claudeSessionId 传给 SDK 的 resume，CLI 从本地会话
    // 文件恢复上下文（历史重发给模型，与 API 端点无关，第三方端点无兼容问题）。
    if (opts.resumeSessionId) {
      options.resume = opts.resumeSessionId;
    }

    let startupTimer: ReturnType<typeof setTimeout> | null = null;

    try {
      coworkLog('INFO', 'runClaudeCodeLocal', 'Starting local Claude Code session', {
        sessionId: opts.sessionId,
        cwd,
        claudeCodePath,
        claudeCodePathExists: fs.existsSync(claudeCodePath),
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        processExecPath: process.execPath,
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        ANTHROPIC_BASE_URL: envVars.ANTHROPIC_BASE_URL,
        ANTHROPIC_MODEL: envVars.ANTHROPIC_MODEL,
        NODE_PATH: envVars.NODE_PATH,
        logFile: getCoworkLogPath(),
      });

      const { query, createSdkMcpServer, tool } = await loadClaudeSdk();
      coworkLog('INFO', 'runClaudeCodeLocal', 'Claude SDK loaded successfully');

      const memoryServerName = `user-memory-${opts.sessionId.slice(0, 8)}`;
      const memoryTools = this.deps.buildMemoryTools(tool);
      options.mcpServers = {
        ...(options.mcpServers as Record<string, unknown> | undefined),
        [memoryServerName]: createSdkMcpServer({
          name: memoryServerName,
          tools: memoryTools,
        }),
      };
      let userMcpServerCount = 0;

      // Inject user-configured MCP servers (local mode only)
      const userMcpServers = opts.mcpServers ?? [];
      if (userMcpServers.length > 0) {
        try {
          coworkLog('INFO', 'runClaudeCodeLocal', `MCP: ${userMcpServers.length} user-configured servers found`);
          for (const server of userMcpServers) {
            const serverKey = server.name;
            // Skip if name conflicts with existing MCP servers (e.g., memory server)
            if (options.mcpServers && serverKey in (options.mcpServers as Record<string, unknown>)) {
              coworkLog('WARN', 'runClaudeCodeLocal', `MCP server name conflict: "${serverKey}", skipping user config`);
              continue;
            }
            let serverConfig: Record<string, unknown>;
            switch (server.transportType) {
              case 'stdio':
                {
                  const stdioCommand = server.command || '';
                  let effectiveStdioCommand = stdioCommand;
                  const stdioArgs = server.args || [];
                  let effectiveStdioArgs = [...stdioArgs];
                  let shouldInjectWindowsHideRequire = false;
                  let stdioEnv = server.env && Object.keys(server.env).length > 0
                    ? { ...server.env }
                    : undefined;

                  if (process.platform === 'win32' && app.isPackaged && effectiveStdioCommand) {
                    const normalizedCommand = effectiveStdioCommand.trim().toLowerCase();
                    const npmBinDir = envVars.LOBSTERAI_NPM_BIN_DIR;
                    const npxCliJs = npmBinDir ? path.join(npmBinDir, 'npx-cli.js') : '';
                    const npmCliJs = npmBinDir ? path.join(npmBinDir, 'npm-cli.js') : '';

                    const withElectronNodeEnv = (base: Record<string, string> | undefined): Record<string, string> => ({
                      ...(base || {}),
                      ELECTRON_RUN_AS_NODE: '1',
                      LOBSTERAI_ELECTRON_PATH: electronNodeRuntimePath,
                    });

                    if (
                      normalizedCommand === 'node'
                      || normalizedCommand === 'node.exe'
                      || normalizedCommand.endsWith('\\node.cmd')
                      || normalizedCommand.endsWith('/node.cmd')
                    ) {
                      effectiveStdioCommand = electronNodeRuntimePath;
                      stdioEnv = withElectronNodeEnv(stdioEnv);
                      shouldInjectWindowsHideRequire = true;
                      coworkLog('INFO', 'runClaudeCodeLocal', `MCP "${serverKey}": rewrote stdio command "${stdioCommand}" to Electron runtime`);
                    } else if (
                      (normalizedCommand === 'npx' || normalizedCommand === 'npx.cmd' || normalizedCommand.endsWith('\\npx.cmd') || normalizedCommand.endsWith('/npx.cmd'))
                      && npxCliJs
                      && fs.existsSync(npxCliJs)
                    ) {
                      effectiveStdioCommand = electronNodeRuntimePath;
                      effectiveStdioArgs = [npxCliJs, ...stdioArgs];
                      stdioEnv = withElectronNodeEnv(stdioEnv);
                      shouldInjectWindowsHideRequire = true;
                      coworkLog('INFO', 'runClaudeCodeLocal', `MCP "${serverKey}": rewrote stdio command "${stdioCommand}" to Electron runtime + npx-cli.js`);
                    } else if (
                      (normalizedCommand === 'npm' || normalizedCommand === 'npm.cmd' || normalizedCommand.endsWith('\\npm.cmd') || normalizedCommand.endsWith('/npm.cmd'))
                      && npmCliJs
                      && fs.existsSync(npmCliJs)
                    ) {
                      effectiveStdioCommand = electronNodeRuntimePath;
                      effectiveStdioArgs = [npmCliJs, ...stdioArgs];
                      stdioEnv = withElectronNodeEnv(stdioEnv);
                      shouldInjectWindowsHideRequire = true;
                      coworkLog('INFO', 'runClaudeCodeLocal', `MCP "${serverKey}": rewrote stdio command "${stdioCommand}" to Electron runtime + npm-cli.js`);
                    }
                  }

                  if (process.platform === 'win32' && shouldInjectWindowsHideRequire && windowsHideInitScript) {
                    effectiveStdioArgs = prependNodeRequireArg(effectiveStdioArgs, windowsHideInitScript);
                    coworkLog('INFO', 'runClaudeCodeLocal', `MCP "${serverKey}": injected Windows hidden-subprocess preload`);
                  }

                  if (app.isPackaged && process.platform === 'darwin' && stdioCommand && path.isAbsolute(stdioCommand)) {
                    const commandCandidates = new Set<string>([stdioCommand, path.resolve(stdioCommand)]);
                    const appExecCandidates = new Set<string>([
                      process.execPath,
                      path.resolve(process.execPath),
                      electronNodeRuntimePath,
                      path.resolve(electronNodeRuntimePath),
                    ]);

                    try {
                      commandCandidates.add(fs.realpathSync.native(stdioCommand));
                    } catch {
                      // Ignore realpath resolution errors.
                    }

                    try {
                      appExecCandidates.add(fs.realpathSync.native(process.execPath));
                    } catch {
                      // Ignore realpath resolution errors.
                    }
                    try {
                      appExecCandidates.add(fs.realpathSync.native(electronNodeRuntimePath));
                    } catch {
                      // Ignore realpath resolution errors.
                    }

                    const pointsToAppExecutable = Array.from(commandCandidates).some((candidate) => appExecCandidates.has(candidate));
                    if (pointsToAppExecutable) {
                      effectiveStdioCommand = electronNodeRuntimePath;
                      stdioEnv = {
                        ...(stdioEnv || {}),
                        ELECTRON_RUN_AS_NODE: '1',
                        LOBSTERAI_ELECTRON_PATH: electronNodeRuntimePath,
                      };
                      coworkLog('WARN', 'runClaudeCodeLocal', `MCP "${serverKey}": command points to app executable; rewriting command to Electron helper runtime`);
                    }
                  }

                serverConfig = {
                  type: 'stdio',
                  command: effectiveStdioCommand,
                  args: effectiveStdioArgs,
                  env: stdioEnv && Object.keys(stdioEnv).length > 0 ? stdioEnv : undefined,
                };
                coworkLog('INFO', 'runClaudeCodeLocal', `MCP "${serverKey}": stdio command="${effectiveStdioCommand}", args=${JSON.stringify(effectiveStdioArgs)}`);
                if (stdioEnv && Object.keys(stdioEnv).length > 0) {
                  coworkLog('INFO', 'runClaudeCodeLocal', `MCP "${serverKey}": custom env vars: ${JSON.stringify(stdioEnv)}`);
                }
                // Resolve command path to verify it's findable
                if (effectiveStdioCommand) {
                  if (path.isAbsolute(effectiveStdioCommand)) {
                    coworkLog(
                      fs.existsSync(effectiveStdioCommand) ? 'INFO' : 'WARN',
                      'runClaudeCodeLocal',
                      `MCP "${serverKey}": absolute command "${effectiveStdioCommand}" exists=${fs.existsSync(effectiveStdioCommand)}`
                    );
                  } else {
                    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
                    try {
                      const resolveResult = await probeCommandAsync(whichCmd, [effectiveStdioCommand], {
                        timeout: 5000,
                        env: { ...envVars, ...(stdioEnv || {}) },
                      });
                      if (resolveResult.status === 0 && resolveResult.stdout) {
                        coworkLog('INFO', 'runClaudeCodeLocal', `MCP "${serverKey}": command "${effectiveStdioCommand}" resolves to: ${resolveResult.stdout.trim()}`);
                      } else {
                        coworkLog('WARN', 'runClaudeCodeLocal', `MCP "${serverKey}": command "${effectiveStdioCommand}" NOT FOUND in PATH (exit: ${resolveResult.status}, stderr: ${resolveResult.stderr.trim()})`);
                      }
                    } catch (e) {
                      coworkLog('WARN', 'runClaudeCodeLocal', `MCP "${serverKey}": failed to resolve command "${effectiveStdioCommand}": ${e instanceof Error ? e.message : String(e)}`);
                    }
                  }
                }
                break;
                }
              case 'sse':
                serverConfig = {
                  type: 'sse',
                  url: server.url || '',
                  headers: server.headers && Object.keys(server.headers).length > 0 ? server.headers : undefined,
                };
                break;
              case 'http':
                serverConfig = {
                  type: 'http',
                  url: server.url || '',
                  headers: server.headers && Object.keys(server.headers).length > 0 ? server.headers : undefined,
                };
                break;
              default:
                coworkLog('WARN', 'runClaudeCodeLocal', `Unknown MCP transport type: "${server.transportType}", skipping`);
                continue;
            }
            options.mcpServers = {
              ...(options.mcpServers as Record<string, unknown>),
              [serverKey]: serverConfig,
            };
            userMcpServerCount += 1;
            coworkLog('INFO', 'runClaudeCodeLocal', `Injected user MCP server: "${serverKey}" (${server.transportType})`);
          }
        } catch (error) {
          coworkLog('WARN', 'runClaudeCodeLocal', `Failed to load user MCP servers: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      // Log final MCP server config summary
      if (options.mcpServers) {
        const mcpKeys = Object.keys(options.mcpServers as Record<string, unknown>);
        coworkLog('INFO', 'runClaudeCodeLocal', `MCP final config: ${mcpKeys.length} servers: [${mcpKeys.join(', ')}]`);
        for (const key of mcpKeys) {
          const cfg = (options.mcpServers as Record<string, Record<string, unknown>>)[key];
          if (cfg && typeof cfg === 'object' && 'type' in cfg) {
            coworkLog('INFO', 'runClaudeCodeLocal', `MCP server "${key}": type=${cfg.type}, command=${cfg.command || 'N/A'}, args=${JSON.stringify(cfg.args || [])}`);
          }
        }
        // Dump full MCP config as JSON for complete debugging
        try {
          const serializable: Record<string, unknown> = {};
          for (const key of mcpKeys) {
            const cfg = (options.mcpServers as Record<string, Record<string, unknown>>)[key];
            if (cfg && typeof cfg === 'object') {
              // Only serialize plain config objects; skip SDK server instances
              if ('type' in cfg && typeof cfg.type === 'string') {
                serializable[key] = cfg;
              } else {
                serializable[key] = { type: '(SDK server instance)' };
              }
            }
          }
          coworkLog('INFO', 'runClaudeCodeLocal', `MCP full config dump: ${JSON.stringify(serializable, null, 2)}`);
        } catch (e) {
          coworkLog('WARN', 'runClaudeCodeLocal', `MCP config dump failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      // Build prompt: if we have image attachments, use SDKUserMessage with content blocks
      // instead of a plain string prompt, so the model can see the images.
      let queryPrompt: string | AsyncIterable<unknown>;
      if (imageAttachments && imageAttachments.length > 0) {
        const contentBlocks: Array<Record<string, unknown>> = [];
        // Add text block
        if (prompt.trim()) {
          contentBlocks.push({ type: 'text', text: prompt });
        }
        // Add image blocks
        for (const img of imageAttachments) {
          contentBlocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mimeType,
              data: img.base64Data,
            },
          });
        }
        const userMessage: {
          type: 'user';
          message: { role: 'user'; content: Array<Record<string, unknown>> };
          parent_tool_use_id: string | null;
          session_id: string;
        } = {
          type: 'user' as const,
          message: {
            role: 'user' as const,
            content: contentBlocks,
          },
          parent_tool_use_id: null,
          session_id: '',
        };
        // Create a one-shot async iterable that yields the single message
        queryPrompt = (async function* () {
          yield userMessage;
        })();
      } else {
        queryPrompt = prompt;
      }

      // Set up a startup timeout BEFORE calling query(): if no events arrive
      // within the timeout, abort. This covers both the query() call itself
      // (which spawns the subprocess) and the initial event wait.
      const startupTimeoutMs = userMcpServerCount > 0
        ? SDK_STARTUP_TIMEOUT_WITH_USER_MCP_MS
        : SDK_STARTUP_TIMEOUT_MS;
      coworkLog('INFO', 'runClaudeCodeLocal', `Using SDK startup timeout: ${startupTimeoutMs}ms (userMcpServers=${userMcpServerCount})`);
      startupTimer = setTimeout(() => {
        coworkLog('ERROR', 'runClaudeCodeLocal', 'SDK startup timeout: no events received within timeout', {
          timeoutMs: startupTimeoutMs,
          userMcpServers: userMcpServerCount,
        });
        if (!abortController.signal.aborted) {
          abortController.abort();
        }
      }, startupTimeoutMs);

      const result = await query({ prompt: queryPrompt, options } as any);
      coworkLog('INFO', 'runClaudeCodeLocal', 'Claude Code process started, iterating events');
      let eventCount = 0;

      for await (const event of result as AsyncIterable<unknown>) {
        // Clear startup timeout on first event
        if (startupTimer) {
          clearTimeout(startupTimer);
          startupTimer = null;
        }
        if (stopRequested()) {
          break;
        }
        eventCount++;
        // 每事件一条的 trace 已撤：stream_event 增量帧下峰值 283 行/秒（占
        // cowork.log 八成），轮末的 total 汇总（下方）已够观测事件量
        yield event as NormalizedEvent;
      }
      // Clean up timer if loop ended before first event (e.g. empty iterator)
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      coworkLog('INFO', 'runClaudeCodeLocal', `Event iteration completed, total events: ${eventCount}`);
    } catch (error) {
      // Clean up startup timer if still pending
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }

      if (stopRequested()) {
        // Silent on stop: session is being torn down by the runner.
        return;
      }

      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      const detailedError = stderrTail
        ? `${errorMessage}\n\nProcess stderr:\n${stderrTail.slice(-2000)}\n\nLog file: ${getCoworkLogPath()}`
        : `${errorMessage}\n\nLog file: ${getCoworkLogPath()}`;
      coworkLog('ERROR', 'runClaudeCodeLocal', 'Claude Code process failed', {
        errorMessage,
        errorStack: error instanceof Error ? error.stack : undefined,
        stderr: stderrTail || '(no stderr captured)',
        claudeCodePath,
        claudeCodePathExists: fs.existsSync(claudeCodePath),
      });
      throw new Error(detailedError);
    }
  }
}
