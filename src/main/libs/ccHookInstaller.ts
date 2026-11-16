import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * HookInstaller — switch-driven management of Claude Code hooks in the user's
 * ~/.claude/settings.json (design doc v3.0 §5).
 *
 * The settings-page switch is the single source of truth:
 *   switch ON  + hooks missing  -> re-inject
 *   switch ON  + hooks present  -> nothing
 *   switch OFF + hooks present  -> remove ours only
 *   switch OFF + hooks missing  -> nothing (user removed them; do not touch)
 */
// 安装的 hook 事件全集（官方 command 型均可）：
// - 前 4 个为原始集合（播报主链路）
// - PreToolUse/PostToolUse/PostToolUseFailure：toolProgress 开关对 claude 生效 + 任务卡工具进度
// - SubagentStop：备用（消费侧暂 no-op，装上不丢数据）
// - SessionEnd：/clear、退出等会话终止 → removeCliTask 清僵尸任务卡
// - StopFailure：API 错误中断代替 Stop 触发 → 失败模板播报 + 删卡。版本依赖：CC
//   2.1.38 二进制无此键，settings 校验报「Invalid key in record」且整文件跳过（所有
//   hooks 连同其余配置失效）；2.1.280 已支持（键枚举/payload schema/文档三处取证）。
//   如需防护旧版 CC 可加二进制探测门控（产品决策，暂未做）。
// - SessionStart：不装（产品决策 2026-09-26）。消费链路是现成的（announcer X1
//   模板/设置开关/codex file watcher 同名事件），但应用自拉起 claude 冷启动首轮
//   该 hook 与 system/init 登记 appClaudeSessions 存在毫秒级竞态、载荷无 prompt
//   用不了前缀闸门兜底 → 会漏幽灵「会话开始」播报；要装需先解决该竞态。
// 未发布、无存量安装：不做旧条目迁移、退出全集残留键清理等兼容逻辑。
export const CC_HOOK_EVENTS = [
  'UserPromptSubmit',
  'PermissionRequest',
  'Notification',
  'Stop',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStop',
  'StopFailure',
  'SessionEnd',
] as const;

// 我们的 hook 命令形态：curl 打到 127.0.0.1:<port>/webhook/cc（端口可配置）。
// 识别判据端口无关——旧实现硬编码默认端口 17895，自定义端口后 remove/status
// 全部失明，端口迁移时新旧条目还会并存重复。
const CC_WEBHOOK_URL_RE = /127\.0\.0\.1:\d+\/webhook\/cc/;
const BACKUP_SUFFIX = '.tianlai-bak';
// CC 侧 kill 兜底必须覆盖「进程孵化 + curl 自身运行」全程：curl 的 --max-time
// 计时从进程跑起来才开始，高负载机器上孵化本身可超 5s（实测被 CC 以「timed
// out after 5s — output discarded」强杀报错、事件却已送达）。15s 给足孵化余量，
// 正常路径 curl 毫秒级返回不受影响。
const HOOK_TIMEOUT_SECONDS = 15;
const CURL_MAX_TIME = 2;
const WATCH_DEBOUNCE_MS = 2000;
const POLL_FALLBACK_MS = 5 * 60 * 1000;

export interface HookInstallResult {
  success: boolean;
  action: 'none' | 'injected' | 'removed' | 'repaired';
  error?: string;
}

export interface HookStatus {
  settingsPath: string;
  fileExists: boolean;
  injected: boolean;
  parseError?: string;
}

export interface HookInstallerDeps {
  /** Absolute port the CC webhook listens on (static — hook commands embed it). */
  port: number;
  /** Shared token embedded in hook commands. */
  token: string;
  /** Append ?privacy=1 to hook commands (server strips prompt fields). */
  privacyMode?: boolean;
}

export function getCcSettingsPath(): string {
  return path.join(os.homedir(), '.claude', 'settings.json');
}

export function generateCcHookToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

/** Best-effort curl availability probe (design doc §10). */
export function isCurlAvailable(): boolean {
  try {
    const result = spawnSync('curl', ['--version'], {
      encoding: 'utf-8',
      timeout: 5000,
      windowsHide: true,
    });
    return result.status === 0 && Boolean(result.stdout);
  } catch {
    return false;
  }
}

function buildHookCommand(deps: HookInstallerDeps): string {
  const query = new URLSearchParams({ token: deps.token });
  if (deps.privacyMode) {
    query.set('privacy', '1');
  }
  const url = `http://127.0.0.1:${deps.port}/webhook/cc?${query.toString()}`;
  // cmd.exe / sh compatible: double quotes only, no $ expansion, stdin passthrough.
  // 末尾 `|| exit 0`：上报是 best-effort（服务端收到即 200、处理 fire-and-forget），
  // curl 任何失败（应用未启动 exit 7 拒连 / exit 28 超时）都不该在 CC 侧显示
  // "hook failed" 警告或产生 exit 2 阻断语义——吞掉非零退出码，让 CC 永远看到 0。
  return `curl -s --max-time ${CURL_MAX_TIME} -X POST "${url}" -H "Content-Type: application/json" --data-binary @- || exit 0`;
}

function isOurHookEntry(hook: unknown): boolean {
  if (!hook || typeof hook !== 'object') return false;
  const command = (hook as Record<string, unknown>).command;
  // curl 前缀 + 端口无关 URL 双重判定，避免恰好引用了该路径子串的用户命令被误删
  if (typeof command !== 'string') return false;
  return command.trimStart().startsWith('curl') && CC_WEBHOOK_URL_RE.test(command);
}

/** matchers 数组里是否含我们的 hook 条目（开关关闭判定用）。 */
function hasOurEntryUnder(matchers: unknown): boolean {
  return Array.isArray(matchers)
    && matchers.some(
      (matcher) =>
        matcher
        && typeof matcher === 'object'
        && Array.isArray((matcher as Record<string, unknown>).hooks)
        && ((matcher as Record<string, unknown>).hooks as unknown[]).some(isOurHookEntry)
    );
}

function readSettings(settingsPath: string): { parsed: Record<string, unknown> | null; error?: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(settingsPath, 'utf-8');
  } catch {
    return { parsed: {} }; // missing file is fine — treated as empty config
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { parsed: null, error: 'settings.json root is not a JSON object' };
    }
    return { parsed: parsed as Record<string, unknown> };
  } catch (error) {
    // Never overwrite an unparseable user file (design doc §5.4 / §13.1).
    return { parsed: null, error: `settings.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function writeSettingsAtomic(settingsPath: string, data: Record<string, unknown>): void {
  const dir = path.dirname(settingsPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = settingsPath + '.tianlai-tmp';
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
  fs.renameSync(tmpPath, settingsPath);
}

function backupOnce(settingsPath: string): void {
  try {
    const backupPath = settingsPath + BACKUP_SUFFIX;
    if (fs.existsSync(settingsPath) && !fs.existsSync(backupPath)) {
      fs.copyFileSync(settingsPath, backupPath);
    }
  } catch (error) {
    console.warn('[CcHookInstaller] backup failed (continuing):', error instanceof Error ? error.message : String(error));
  }
}

function hooksPresent(settings: Record<string, unknown>): boolean {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object') return false;
  const hooksRecord = hooks as Record<string, unknown>;
  return CC_HOOK_EVENTS.every((eventName) => {
    const matchers = hooksRecord[eventName];
    if (!Array.isArray(matchers)) return false;
    return matchers.some(
      (matcher) =>
        matcher
        && typeof matcher === 'object'
        && Array.isArray((matcher as Record<string, unknown>).hooks)
        && ((matcher as Record<string, unknown>).hooks as unknown[]).some(isOurHookEntry)
    );
  });
}

/**
 * True when every event carries our hook entry with exactly the command we
 * would inject for the current deps (token / port / privacy drift detection).
 * Design doc §5.4: changed token/port -> replace the command in place.
 */
function hooksCurrent(settings: Record<string, unknown>, expectedCommand: string): boolean {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object') return false;
  const hooksRecord = hooks as Record<string, unknown>;
  const setComplete = CC_HOOK_EVENTS.every((eventName) => {
    const matchers = hooksRecord[eventName];
    if (!Array.isArray(matchers)) return false;
    return matchers.some(
      (matcher) =>
        matcher
        && typeof matcher === 'object'
        && Array.isArray((matcher as Record<string, unknown>).hooks)
        && ((matcher as Record<string, unknown>).hooks as unknown[]).some(
          (h) => isOurHookEntry(h) && (h as Record<string, unknown>).command === expectedCommand
        )
    );
  });
  return setComplete;
}

function injectHooks(settings: Record<string, unknown>, deps: HookInstallerDeps): { changed: boolean; error?: string } {
  const hooks = (settings.hooks && typeof settings.hooks === 'object'
    ? (settings.hooks as Record<string, unknown>)
    : {}) as Record<string, unknown>;
  const command = buildHookCommand({ ...deps, port: deps.port || 17895 });
  const ourEntry = { type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS };

  for (const eventName of CC_HOOK_EVENTS) {
    const matchers = Array.isArray(hooks[eventName]) ? [...(hooks[eventName] as unknown[])] : [];
    let oursInPlace = false;
    for (let i = 0; i < matchers.length; i += 1) {
      const matcher = matchers[i];
      if (!matcher || typeof matcher !== 'object') continue;
      const matcherHooks = (matcher as Record<string, unknown>).hooks;
      if (!Array.isArray(matcherHooks)) continue;
      const kept = (matcherHooks as unknown[]).filter((h) => !isOurHookEntry(h));
      if (kept.length === matcherHooks.length) continue;
      if (kept.length === 0) {
        // 整条 matcher 都是我们的（命令可能已过期，如 token/端口变更）：第一条
        // 原地重建（保留用户在条目上自行添加的 matcher 等字段），其余重复条目剔除
        if (oursInPlace) {
          matchers.splice(i, 1);
          i -= 1;
        } else {
          matchers[i] = { ...(matcher as Record<string, unknown>), hooks: [ourEntry] };
          oursInPlace = true;
        }
      } else {
        // user's matcher containing our hook — strip ours out
        (matcher as Record<string, unknown>).hooks = kept;
      }
    }
    // Append our bare matcher (no matcher field = match all) if none exists yet.
    if (!oursInPlace) {
      const hasOurs = matchers.some(
        (m) =>
          m && typeof m === 'object'
          && Array.isArray((m as Record<string, unknown>).hooks)
          && ((m as Record<string, unknown>).hooks as unknown[]).some(isOurHookEntry)
      );
      if (!hasOurs) {
        matchers.push({ hooks: [ourEntry] });
      }
    }
    hooks[eventName] = matchers;
  }
  settings.hooks = hooks;
  return { changed: true };
}

function removeHooks(settings: Record<string, unknown>): boolean {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object') return false;
  const hooksRecord = hooks as Record<string, unknown>;
  let touched = false;

  for (const eventName of Object.keys(hooksRecord)) {
    const matchers = hooksRecord[eventName];
    if (!Array.isArray(matchers)) continue;
    const nextMatchers = matchers
      .map((matcher) => {
        if (!matcher || typeof matcher !== 'object') return matcher;
        const matcherHooks = (matcher as Record<string, unknown>).hooks;
        if (!Array.isArray(matcherHooks)) return matcher;
        const kept = (matcherHooks as unknown[]).filter((h) => !isOurHookEntry(h));
        if (kept.length === matcherHooks.length) return matcher;
        touched = true;
        return kept.length === 0 ? null : { ...(matcher as Record<string, unknown>), hooks: kept };
      })
      .filter((entry) => entry !== null);
    if (nextMatchers.length === 0) {
      delete hooksRecord[eventName];
      touched = true;
    } else if (nextMatchers.length !== matchers.length) {
      hooksRecord[eventName] = nextMatchers;
    }
  }
  if (Object.keys(hooksRecord).length === 0) {
    delete settings.hooks;
    touched = true;
  }
  return touched;
}

export class CcHookInstaller {
  private deps: HookInstallerDeps;
  private fsWatcher: fs.FSWatcher | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  /** True while we are writing the file ourselves — skip self-triggered watch events. */
  private selfWriteUntil = 0;
  private disposed = false;
  private lastReconcileAction: HookInstallResult = { success: true, action: 'none' };

  constructor(deps: HookInstallerDeps) {
    this.deps = deps;
  }

  updateDeps(deps: Partial<HookInstallerDeps>): void {
    this.deps = { ...this.deps, ...deps };
  }

  /**
   * Reconcile settings.json against the switch state (design doc §5.1).
   * Returns what (if anything) was done.
   */
  reconcile(enabled: boolean): HookInstallResult {
    if (this.disposed) return { success: false, action: 'none', error: 'installer disposed' };
    const settingsPath = getCcSettingsPath();

    if (!enabled) {
      const { parsed, error } = readSettings(settingsPath);
      if (!parsed) {
        // Unparseable file: refuse to touch it.
        this.lastReconcileAction = { success: false, action: 'none', error };
        return this.lastReconcileAction;
      }
      // 扫全部事件键（不限于当前全集）：开关关闭时清掉任意位置的我们条目，
      // removeHooks 本身就遍历全部键。
      const hooksRecord = parsed.hooks && typeof parsed.hooks === 'object'
        ? parsed.hooks as Record<string, unknown>
        : null;
      const hasAnyOurs = !!hooksRecord
        && Object.keys(hooksRecord).some((key) => hasOurEntryUnder(hooksRecord[key]));
      if (!hasAnyOurs) {
        this.lastReconcileAction = { success: true, action: 'none' };
        return this.lastReconcileAction;
      }
      const removed = removeHooks(parsed);
      if (!removed) {
        this.lastReconcileAction = { success: true, action: 'none' };
        return this.lastReconcileAction;
      }
      this.writeSelf(settingsPath, parsed);
      this.lastReconcileAction = { success: true, action: 'removed' };
      return this.lastReconcileAction;
    }

    // enabled === true
    const { parsed, error } = readSettings(settingsPath);
    if (!parsed) {
      this.lastReconcileAction = { success: false, action: 'none', error };
      return this.lastReconcileAction;
    }
    const expectedCommand = buildHookCommand(this.deps);
    if (hooksCurrent(parsed, expectedCommand)) {
      this.lastReconcileAction = { success: true, action: 'none' };
      return this.lastReconcileAction;
    }
    const hadAnyOurs = CC_HOOK_EVENTS.some((eventName) => {
      const hooks = parsed.hooks as Record<string, unknown> | undefined;
      const matchers = hooks?.[eventName];
      return Array.isArray(matchers) && matchers.some(
        (m) => m && typeof m === 'object'
          && Array.isArray((m as Record<string, unknown>).hooks)
          && ((m as Record<string, unknown>).hooks as unknown[]).some(isOurHookEntry)
      );
    });
    backupOnce(settingsPath);
    injectHooks(parsed, this.deps);
    this.writeSelf(settingsPath, parsed);
    this.lastReconcileAction = { success: true, action: hadAnyOurs ? 'repaired' : 'injected' };
    return this.lastReconcileAction;
  }

  private writeSelf(settingsPath: string, data: Record<string, unknown>): void {
    this.selfWriteUntil = Date.now() + 5000;
    try {
      writeSettingsAtomic(settingsPath, data);
    } catch (error) {
      this.selfWriteUntil = 0;
      this.lastReconcileAction = {
        success: false,
        action: this.lastReconcileAction.action,
        error: `failed to write settings.json: ${error instanceof Error ? error.message : String(error)}`,
      };
      console.error('[CcHookInstaller]', this.lastReconcileAction.error);
    }
  }

  /** Report-only status check (settings UI "立即检查" uses reconcile for repair). */
  getStatus(): HookStatus {
    const settingsPath = getCcSettingsPath();
    const fileExists = fs.existsSync(settingsPath);
    if (!fileExists) {
      return { settingsPath, fileExists: false, injected: false };
    }
    const { parsed, error } = readSettings(settingsPath);
    if (!parsed) {
      return { settingsPath, fileExists: true, injected: false, parseError: error };
    }
    return { settingsPath, fileExists: true, injected: hooksPresent(parsed) };
  }

  getLastReconcileAction(): HookInstallResult {
    return this.lastReconcileAction;
  }

  /**
   * Watch ~/.claude for external edits to settings.json and reconcile against
   * the given switch getter (design doc §5.2). Falls back to 5-min polling
   * when fs.watch is unavailable.
   */
  startWatching(getEnabled: () => boolean): void {
    if (this.disposed || this.fsWatcher || this.pollTimer) return;
    const settingsPath = getCcSettingsPath();
    const watchDir = path.dirname(settingsPath);

    const onFileChanged = (): void => {
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        if (Date.now() < this.selfWriteUntil) return; // ignore our own write
        // Switch OFF -> never write (design doc §5.1); OFF+missing = do nothing.
        const result = this.reconcile(getEnabled());
        if (result.action !== 'none') {
          console.log('[CcHookInstaller] external settings change reconciled:', result.action, result.error || '');
        }
      }, WATCH_DEBOUNCE_MS);
    };

    try {
      // Watch the directory (not the file): Windows editors replace-save and
      // only surface directory events (design doc §13.4).
      this.fsWatcher = fs.watch(watchDir, (event, filename) => {
        if (filename && !filename.toString().startsWith('settings.json')) return;
        if (filename && filename.toString().endsWith(BACKUP_SUFFIX)) return;
        onFileChanged();
      });
      this.fsWatcher.on('error', (error) => {
        console.warn('[CcHookInstaller] fs.watch error, falling back to polling:', error);
        this.stopWatching();
        this.startPolling(onFileChanged);
      });
    } catch (error) {
      console.warn('[CcHookInstaller] fs.watch unavailable, falling back to polling:', error);
      this.startPolling(onFileChanged);
    }
  }

  private startPolling(onFileChanged: () => void): void {
    if (this.disposed || this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      if (Date.now() < this.selfWriteUntil) return;
      onFileChanged();
    }, POLL_FALLBACK_MS);
  }

  stopWatching(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.fsWatcher) {
      try { this.fsWatcher.close(); } catch { /* already closed */ }
      this.fsWatcher = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopWatching();
  }
}
