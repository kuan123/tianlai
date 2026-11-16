// 多工具外部监控域 IPC（design doc 2026-08-24）：Claude Code hooks + Codex 会话文件监听、
// 共享播报器、智能话术生成，及 toolMonitor:getConfig/updateConfig/checkTools/removeHooks。
// 域内自持 providers/announcer/smartScriptService 状态；store 经 appContext 取用。
import { ipcMain } from 'electron';
import os from 'os';
import path from 'path';
import { WebhookServer, createDefaultWebhookConfig, type ParsedCcHookEvent } from '../webhookServer';
import { CcHookInstaller, generateCcHookToken, isCurlAvailable } from '../libs/ccHookInstaller';
import { CcExternalAnnouncer, type CcAnnouncementEventsConfig, type CcAnnouncementPerformance, type CcAnnouncementTemplates, type CcAnnounceEffectKey } from '../libs/ccExternalAnnouncer';
import { ClaudeCodeProvider } from '../libs/claudeCodeProvider';
import { CodexFileProvider, extractCompletionNote } from '../libs/codexFileWatcher';
import { SmartScriptService } from '../libs/smartScriptService';
import { type ToolMonitorStoreConfig, type SmartScriptConfig, TOOL_MONITOR_DEFAULT_PORT } from '../libs/toolMonitorTypes';
import { getStore } from '../appContext';
import { getCoworkStore, scheduleAvatarTaskStatusPush } from './coworkIpc';
import { upsertCliTask, removeCliTask, clearCliTasks, cliSourceDisplayName } from '../libs/cliTaskRegistry';
import { markAppClaudeSession, isAppClaudeSession } from '../libs/appClaudeSessions';
import { taskTitleExcerpt } from '../libs/taskSubjectService';
import { isAvatarEnabled, getAvatarVoiceId, getAvatarSpeechRate, getAvatarTtsEngine } from '../avatarService';
import { showAvatar, isAvatarVisible, sendToAvatar } from '../avatarWindow';

// --- Multi-tool external monitor (design doc 2026-08-24) ---
let ccAnnouncer: CcExternalAnnouncer | null = null;

// Smart script generation (Task 6): LLM-polished announcement lines with the
// template text as fallback. The service self-guards timeout/cooldown/concurrency
// (returns null fast); the 2600ms race below is a second safety net so playback
// is never delayed beyond a hard bound.
const smartScriptService = new SmartScriptService();
/** Ring of the last 3 played lines — fed to the generator to avoid repetition. */
const recentScripts: string[] = [];

// 会话纪元（bug 修复：上一轮的「任务结束」播报迟到，压过新一轮的「开始跑」）：
// complete 类播报要等智能话术生成（最长 6.5s），期间用户若提交了新指令，这条
// 「任务已结束」就已过时（新任务的 accepted 都播过了）。UserPromptSubmit 时
// `${source}:${sessionId}` 纪元 +1，complete 播报生成完发现纪元已变即丢弃。
const sessionEpochs = new Map<string, number>();
const SESSION_EPOCH_MAX = 128;

function bumpSessionEpoch(taskKey: string): number {
  const next = (sessionEpochs.get(taskKey) ?? 0) + 1;
  sessionEpochs.set(taskKey, next);
  if (sessionEpochs.size > SESSION_EPOCH_MAX) {
    const oldest = sessionEpochs.keys().next().value;
    if (oldest !== undefined && oldest !== taskKey) sessionEpochs.delete(oldest);
  }
  return next;
}

// Provider owns the Claude Code webhook server + hook installer lifecycle
// (ex-module-level ccWebhookServer / ccHookInstaller). Dependencies are
// injected via getters so config changes apply without recreation.
const claudeCodeProvider = new ClaudeCodeProvider({
  createInstaller: () => new CcHookInstaller({ port: getToolMonitorConfig().port, token: getToolMonitorConfig().token }),
  createWebhookServer: () => new WebhookServer(
    { ...createDefaultWebhookConfig(), port: getToolMonitorConfig().port, enabled: true },
    () => {} // cubic handler unused on this instance
  ),
  onCcEvent: handleCcHookEvent,
  getToken: () => getToolMonitorConfig().token,
  getPrivacy: () => getToolMonitorConfig().privacyMode,
});

// Codex side: tail-follow ~/.codex/sessions rollout files into the same unified
// event stream (no hooks involved — pure file watching).
const codexFileProvider = new CodexFileProvider({
  resolveSessionsDir: () => path.join(os.homedir(), '.codex', 'sessions'),
  onEvent: handleCcHookEvent,
});
codexFileProvider.setPrivacyGetter(() => getToolMonitorConfig().privacyMode);

function startCodexMonitor(): void {
  const config = getToolMonitorConfig();
  // Announcer serves BOTH tools — codex-only users need it built here too
  // (final-review C1: creation must not live only in the claude path).
  ensureCcAnnouncer();
  if (config.tools.codex) {
    codexFileProvider.start(() => getToolMonitorConfig().tools.codex);
    console.log('[CodexMonitor] watching', codexFileProvider.getStatus().detail);
  } else {
    codexFileProvider.stop();
  }
}

function getToolMonitorConfig(): Required<Omit<ToolMonitorStoreConfig, 'templates' | 'token' | 'events' | 'tools' | 'smartScript' | 'soundEnabled' | 'eventOverrides'>> & {
  token: string;
  templates?: CcAnnouncementTemplates;
  events: CcAnnouncementEventsConfig;
  tools: { claude: boolean; codex: boolean };
  smartScript: Required<SmartScriptConfig>;
  soundEnabled: boolean;
} {
  const avatarConfig = getStore().get<any>('avatar_config') || {};
  const stored = (avatarConfig.toolMonitor || {}) as ToolMonitorStoreConfig;
  return {
    port: stored.port || TOOL_MONITOR_DEFAULT_PORT,
    token: stored.token || '',
    privacyMode: false, // CLI 信息获取常开（无需用户确认、不提供开关）：prompt 等直接可用——
    // 原「隐私剥离」语义取消（曾把 prompt/message 在源头剥成 undefined，致智能话术凭空生成）。
    // 旧 hook 命令残留的 ?privacy=1 由 reconcile 漂移检测（hooksCurrent）自动替换。
    throttleMs: stored.throttleMs || 30000,
    // 事件开关已从设置页移除（只留工具总开关）：所有事件默认上报播报。旧存储的
    // events 偏好不再读取——UI 已无改回入口，读它只会让老用户的事件被永久静音。
    events: {
      accepted: true,
      permission: true,
      complete: true,
      sessionStart: true,
      toolProgress: true,
    },
    templates: stored.templates,
    tools: {
      claude: !!stored.tools?.claude,   // default off — 与迁移前 enabled 行为一致（fresh install 不自动注入 hooks）
      codex: !!stored.tools?.codex,
    },
    smartScript: {
      enabled: stored.smartScript?.enabled !== false,
      style: stored.smartScript?.style || 'lively',
    },
    // 提醒声音（默认开）：关=播报照常下发但带 muted 标记（虚拟人只显示不出声）
    soundEnabled: stored.soundEnabled !== false,
  };
}

function saveToolMonitorConfig(patch: Partial<ToolMonitorStoreConfig>): void {
  const avatarConfig = getStore().get<any>('avatar_config') || {};
  const current = (avatarConfig.toolMonitor || {}) as ToolMonitorStoreConfig;
  // Deep-merge `tools`: a partial {tools:{claude}} patch must not wipe tools.codex.
  avatarConfig.toolMonitor = {
    ...current,
    ...patch,
    tools: { ...current.tools, ...patch.tools },
  };
  getStore().set('avatar_config', avatarConfig);
}

function playCcAnnouncement(performance: CcAnnouncementPerformance, taskKey?: string): void {
  // Primary path: three-channel avatar playback (design doc §7).
  // 虚拟人关闭时彻底静音（不 fallback 到主窗 TTS）：CLI 状态播报只在虚拟人开启时存在。
  // taskKey（CLI 注册表键 `${source}:${sessionId}`）随话术下发：avatar 多任务卡
  // 按归属路由——「谁的消息显示到谁的任务卡」。
  if (isAvatarEnabled()) {
    if (!isAvatarVisible()) {
      showAvatar();
      sendToAvatar('avatar:show');
    }
    sendToAvatar('avatar:setState', { state: performance.state });
    sendToAvatar('avatar:playGesture', { gesture: performance.actions.gesture });
    const effectiveVoiceId = getAvatarVoiceId();
    sendToAvatar('avatar:speak', {
      text: performance.text,
      kind: 'notify',
      actions: performance.actions,
      voiceId: effectiveVoiceId,
      speechRate: getAvatarSpeechRate(),
      sessionId: taskKey,
      ttsEngine: getAvatarTtsEngine(),
      // 「提醒声音」关：播报框/任务卡文本照常显示，仅跳过 TTS 出声
      muted: !getToolMonitorConfig().soundEnabled,
    });
    return;
  }
  console.info('[CcMonitor] avatar disabled, skip announcement:', performance.text.slice(0, 60));
}

/** Map a hook event to the announcement effect key used for support filtering. */
const CC_EVENT_TO_EFFECT: Record<string, CcAnnounceEffectKey> = {
  UserPromptSubmit: 'accepted',
  PermissionRequest: 'permission',
  Notification: 'permission',
  Stop: 'complete',
  StopFailure: 'complete',        // API 错误中断代替 Stop：播报侧走失败模板区分「跑完」vs「出错中断」
  SessionStart: 'sessionStart',
  // PreToolUse/PostToolUse/PostToolUseFailure 已撤销播报（高频出声扰人）：改为任务
  // 卡行2 + 播报框第二行的「工具名+状态」纯视觉更新（上方注册表分支），不在此映射
  // SubagentStop / SessionEnd 无播报效果（只做任务卡清理），不在此映射
};

async function handleCcHookEvent(event: ParsedCcHookEvent): Promise<void> {
  // 应用自拉起的 claude 会话（cowork runtime：agent-sdk / 本地 claude CLI 后端派生）
  // 整链路忽略：它与终端 claude 共用 ~/.claude/settings.json hooks，事件会流进本
  // 管线，但这些会话已有 cowork 任务卡、应用内播报与权限弹窗，外部 CLI 视角的
  // 展示全是双份（任务卡标题还会被注入的 Local Time Context 前导污染）。
  if (event.sessionId && isAppClaudeSession(event.sessionId)) {
    console.info('[CcMonitor] app-driven session ignored:', event.sessionId.slice(0, 8), event.hookEventName);
    return;
  }
  // 冷启动首轮竞态兜底：webhook 的 UserPromptSubmit 可能先于应用侧 system/init
  // 登记（毫秒级窗口）。应用构建的任务提示词固定以 Local Time Context 前导开头
  // （buildPromptPrefix 每轮前置），据此识别并补登记——同会话后续事件由上面的
  // 注册表过滤；codex runtime 的会话文件事件同判据一并覆盖（每轮提示词均带前导）
  if (event.hookEventName === 'UserPromptSubmit' && (event.prompt || '').startsWith('## Local Time Context')) {
    markAppClaudeSession(event.sessionId);
    console.info('[CcMonitor] app-built prompt detected, ignore session:', event.sessionId.slice(0, 8));
    return;
  }
  // CLI 活跃任务注册表（虚拟人头顶任务框数据源）：必须在播报过滤（announcer 未建/
  // 事件开关/节流）之前拿全量事件。映射：UserPromptSubmit=开始 / Pre+Post+PostFailure=
  // 工具名+状态（行2/播报框第二行数据源）/ Stop|StopFailure=回合终态删条 / SessionEnd=会话终止删条
  // （/clear、退出兜底，防僵尸卡拖到 30min stale）。来源开放字符串（provider 各自
  // 上报，未来 cursor/gemini 免改），显示名查 cliSourceDisplayName；CC webhook 旧
  // 载荷不带 source 时兜底 'claude'。隐私模式常开（prompt/message 已在 provider
  // 层剥离）→ 标题兜底「工具显示名 · 目录名」。
  {
    const src = event.source || 'claude';
    // Codex 的 sessionId 是 turn_id（逐轮换新且旧轮 Stop 可能对不上 key）：按
    // sequential 语义新 turn 收旧 turn；CC 会话 id 稳定且多开是常态，并行共存
    const seq = { sequentialSessions: src === 'codex' };
    if (event.hookEventName === 'UserPromptSubmit') {
      bumpSessionEpoch(`${src}:${event.sessionId}`);
      // 标题=「工具显示名·任务前 12 字」（智能话术开启后由 subject 回写升级为摘要版）
      const display = cliSourceDisplayName(src);
      const excerpt = taskTitleExcerpt(event.prompt || '', 12);
      const title = excerpt
        ? `${display}·${excerpt}`
        : display + (event.cwd ? ` · ${path.basename(event.cwd)}` : ''); // Codex 此事件 cwd 为空
      upsertCliTask(src, event.sessionId, { title: title.slice(0, 50) }, seq);
      scheduleAvatarTaskStatusPush();
    } else if ((event.hookEventName === 'PreToolUse' || event.hookEventName === 'PostToolUse' || event.hookEventName === 'PostToolUseFailure') && event.toolName) {
      // 工具三件套不再 TTS 播报（原 toolProgress 效果撤销）：只更新任务卡行2 与
      // 播报框第二行的「工具名+状态」——Pre=执行中 / Post=完成 / Failure=失败
      const toolStatus = event.hookEventName === 'PreToolUse'
        ? 'running'
        : event.hookEventName === 'PostToolUse' ? 'done' : 'failed';
      upsertCliTask(src, event.sessionId, { toolName: event.toolName, toolStatus }, seq);
      scheduleAvatarTaskStatusPush();
    } else if (event.hookEventName === 'Stop' || event.hookEventName === 'StopFailure' || event.hookEventName === 'SessionEnd') {
      removeCliTask(src, event.sessionId);
      scheduleAvatarTaskStatusPush();
    }
  }
  if (!ccAnnouncer) return;
  // Per-source event support: e.g. Codex has no permission/sessionStart events —
  // drop them here so the shared event switches stay honest per provider.
  if (event.source === 'codex') {
    const effect = CC_EVENT_TO_EFFECT[event.hookEventName];
    if (!effect || !codexFileProvider.supportedEvents.includes(effect)) return;
  }
  const performance = ccAnnouncer.render(event);
  if (!performance) return;
  console.log('[CcMonitor] event:', event.hookEventName, 'effect:', performance.effect,
    'session:', event.sessionId.slice(0, 8), 'source:', event.source || 'claude');

  // 纪元快照：complete 类播报生成期间若新指令到达（UserPromptSubmit 纪元 +1），
  // 生成完成后对照发现不一致即丢弃（见 bumpSessionEpoch 注释）。
  const taskKey = `${event.source || 'claude'}:${event.sessionId}`;
  const epochAtRender = performance.effect === 'complete' ? (sessionEpochs.get(taskKey) ?? 0) : 0;

  const config = getToolMonitorConfig();
  let finalText = performance.text;
  // 虚拟人关闭时播报最终会被丢弃（playCcAnnouncement 内守卫）——前置拦截，省一次小模型调用
  if (config.smartScript.enabled && isAvatarEnabled()) {
    // Codex task summaries are already cached inside the announcer via E1;
    // fetch from there for both sources (no per-source branching needed).
    const cachedSummary = ccAnnouncer.getSessionSummary(event.sessionId);
    // 完成素材（B3）：claude Stop/StopFailure 读官方 last_assistant_message
    //（官方建议播报类 hook 直接读此字段），codex Stop 的 message 即合成时的
    // last_agent_message，两源统一经 extractCompletionNote ≤80 字规则截取。
    const completionRaw = (event.hookEventName === 'Stop' || event.hookEventName === 'StopFailure')
      ? (event.lastAssistantMessage ?? event.message)
      : null;
    const completionNote = completionRaw ? extractCompletionNote(completionRaw) : null;
    const generated = await Promise.race([
      smartScriptService.generate({
        source: event.source || 'claude',
        effect: performance.effect,
        toolName: event.toolName,
        taskSummary: cachedSummary,
        completionNote,
        privacyMode: config.privacyMode,
        style: config.smartScript.style,
        recentScripts: [...recentScripts],
        language: getCcAnnouncerLanguage(),
        failed: event.hookEventName === 'StopFailure',
      }),
      // Outer safety net slightly above the service's internal 6s timeout.
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6500)),
    ]);
    if (generated) {
      finalText = generated.text;
      console.log('[SmartScript] applied generated line:', finalText);
      // 回写模型提炼的任务主题：后续 E2/E3（模板与智能路径）引用自然短语
      // 而非规则截取的原始指令（话术优化点 2）。
      ccAnnouncer.overrideSessionSummary(event.sessionId, generated.subject);
      // 任务卡标题升级为「工具显示名·LLM 摘要」（≤12字动宾短语，替代前 12 字截取）。
      // Stop/StopFailure 事件已在上方删条，不回写防任务复活（失败文本也不适合做标题）。
      if (generated.subject && event.hookEventName !== 'Stop' && event.hookEventName !== 'StopFailure') {
        const subjectSrc = event.source || 'claude';
        upsertCliTask(subjectSrc, event.sessionId, {
          title: `${cliSourceDisplayName(subjectSrc)}·${generated.subject}`.slice(0, 50),
        }, { sequentialSessions: subjectSrc === 'codex' });
        scheduleAvatarTaskStatusPush();
      }
    } else {
      console.log('[SmartScript] not generated, template line played:', finalText);
    }
  }
  // 陈旧 complete 丢弃：生成等待期间同会话已提交新指令——新任务的「开始跑」
  // 已经播过，这条迟到的「任务结束」会误导用户以为新任务结束了。
  if (performance.effect === 'complete' && (sessionEpochs.get(taskKey) ?? 0) !== epochAtRender) {
    console.info('[CcMonitor] stale complete dropped (new prompt already submitted):', event.sessionId.slice(0, 8));
    return;
  }
  recentScripts.push(finalText);
  if (recentScripts.length > 3) recentScripts.shift();
  playCcAnnouncement({ ...performance, text: finalText }, taskKey);
}

function getCcAnnouncerLanguage(): 'zh' | 'en' {
  try {
    return getCoworkStore().getAppLanguage() === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

/** Ensure the shared announcer exists and reflects current config (any tool on). */
function ensureCcAnnouncer(): void {
  const config = getToolMonitorConfig();
  if (!ccAnnouncer) {
    ccAnnouncer = new CcExternalAnnouncer(
      {
        events: config.events,
        templates: config.templates,
        privacyMode: config.privacyMode,
        throttleMs: config.throttleMs,
      },
      getCcAnnouncerLanguage()
    );
  } else {
    ccAnnouncer.updateConfig({
      events: config.events,
      templates: config.templates,
      privacyMode: config.privacyMode,
      throttleMs: config.throttleMs,
    });
    ccAnnouncer.updateLanguage(getCcAnnouncerLanguage());
  }
}

function startCcMonitor(): void {
  const config = getToolMonitorConfig();
  // Announcer serves BOTH tools (codex-only users need it too) — build it
  // before the claude-specific gate (final-review C1).
  ensureCcAnnouncer();
  if (!config.tools.claude) {
    // Still reconcile in cleanup mode: remove leftover hooks when switch is off.
    claudeCodeProvider.reconcile(false);
    return;
  }
  if (!isCurlAvailable()) {
    console.error('[CcMonitor] curl not found — refusing to enable CC hook monitor');
    saveToolMonitorConfig({ tools: { claude: false } });
    return;
  }

  if (!config.token) {
    saveToolMonitorConfig({ token: generateCcHookToken() });
  }
  const effectiveConfig = getToolMonitorConfig();

  // Installer deps refresh every start (port/token/privacy may have changed).
  claudeCodeProvider.updateInstallerDeps({
    port: effectiveConfig.port,
    token: effectiveConfig.token,
    privacyMode: effectiveConfig.privacyMode,
  });
  const result = claudeCodeProvider.reconcile(true);
  if (!result.success) {
    console.warn('[CcMonitor] hook reconcile failed:', result.error);
  } else if (result.action !== 'none') {
    console.log('[CcMonitor] hooks', result.action);
  }
  // Server startup + reconcile-against-external-edits watcher live in the provider.
  claudeCodeProvider.start(() => getToolMonitorConfig().tools.claude);
}

function stopCcMonitor(): void {
  claudeCodeProvider.stop();
}

export const registerToolMonitorIpc = (): void => {
  // --- Tool monitor IPC handlers (canonical multi-tool API) ---
  ipcMain.handle('toolMonitor:getConfig', () => {
    const config = getToolMonitorConfig();
    return {
      tools: {
        claude: config.tools.claude,
        codex: config.tools.codex,
      },
      port: config.port,
      privacyMode: config.privacyMode,
      throttleMs: config.throttleMs,
      events: config.events,
      templates: config.templates || {},
      smartScript: config.smartScript,
      soundEnabled: config.soundEnabled,
      providers: {
        claude: claudeCodeProvider.getStatus(),
        codex: codexFileProvider.getStatus(),
      },
      smartScriptCooldown: smartScriptService.getCooldownRemainingMs(),
    };
  });

  ipcMain.handle('toolMonitor:updateConfig', (_event, patch: ToolMonitorStoreConfig) => {
    try {
      if (patch.tools?.claude === true) {
        if (!isCurlAvailable()) return { success: false, error: 'curl-not-available' };
        if (!getToolMonitorConfig().token && !patch.token) {
          patch = { ...patch, token: generateCcHookToken() };
        }
      }
      saveToolMonitorConfig(patch);
      startCcMonitor();    // reconciles hooks + starts/stops server per switch
      startCodexMonitor(); // starts/stops codex file watching per switch
      // startCcMonitor() with the switch off only reconciles hooks off; a full
      // stop (watcher + webhook server) matches the legacy disable behavior.
      if (patch.tools?.claude === false) stopCcMonitor();
      // Idempotent second call: startCodexMonitor() already stopped when off.
      if (patch.tools?.codex === false) codexFileProvider.stop();
      // 监控关闭即清空对应 CLI 活跃任务（虚拟人头顶任务框即时收起）
      if (patch.tools?.claude === false || patch.tools?.codex === false) {
        clearCliTasks();
        scheduleAvatarTaskStatusPush();
      }
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('toolMonitor:checkTools', async () => {
    const claudeEnabled = getToolMonitorConfig().tools.claude;
    // CC 的 check 语义 = reconcile（保留设置页"立即检查"修复能力，端口自
    // ccMonitor:checkHooks）。先 reconcile 再取状态，返回修复后的最新状态。
    const claudeReconcile = claudeCodeProvider.reconcile(claudeEnabled);
    const [claude, codex] = await Promise.all([claudeCodeProvider.check(), codexFileProvider.check()]);
    return {
      success: claudeReconcile.success,
      providers: { claude, codex },
      claudeAction: claudeReconcile.action,
      error: claudeReconcile.error,
    };
  });

  ipcMain.handle('toolMonitor:removeHooks', () => {
    try {
      claudeCodeProvider.stop(); // reconcile(false) + stopWatching + server stop
      saveToolMonitorConfig({ tools: { claude: false } });
      clearCliTasks(); // 移除 hooks 后不再有 CC 事件，任务框即时收起
      scheduleAvatarTaskStatusPush();
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
};

export { startCcMonitor, stopCcMonitor, startCodexMonitor };

/** 退出清理：dispose 两个 provider（reconcile off + 停监听 + 停 webhook server）。 */
export const disposeToolMonitors = (): void => {
  claudeCodeProvider.dispose();
  codexFileProvider.dispose();
};
