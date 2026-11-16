import type { ParsedCcHookEvent } from '../webhookServer';

/**
 * CcExternalAnnouncer — renders hook events into a full avatar performance
 * (text + expression + gesture) per design doc v3.0 §4.
 *
 * Pure decision logic: it produces the performance; the caller (main.ts)
 * drives the avatar three-channel playback (§7).
 */

export type CcAnnounceEffectKey =
  | 'accepted'        // E1 UserPromptSubmit
  | 'permission'      // E2a PermissionRequest
  | 'permissionWait'  // E2b Notification (waiting for input)
  | 'complete'        // E3 Stop
  | 'sessionStart'    // X1 SessionStart (default off)
  | 'toolProgress';   // 已撤销播报（改播报框第二行状态显示）：键保留为配置/模板休眠结构，未来可复活

export interface CcAnnouncementTemplates {
  accepted?: string;
  acceptedFallback?: string;
  permission?: string;
  permissionWait?: string;
  complete?: string;
  sessionStart?: string;
  toolProgress?: string;
  completeSummary?: string;
  permissionSummary?: string;
  permissionWaitSummary?: string;
  /** StopFailure（API 错误中断）专用：不说「跑完了」而说「中断/出错」 */
  completeFailed?: string;
  completeFailedSummary?: string;
}

export interface CcAnnouncementEventsConfig {
  accepted: boolean;
  permission: boolean;
  complete: boolean;
  sessionStart: boolean;
  toolProgress: boolean;
}

export interface CcAnnouncerConfig {
  events: CcAnnouncementEventsConfig;
  templates?: CcAnnouncementTemplates;
  privacyMode: boolean;
  throttleMs: number;
}

/** VRM actions JSON per existing avatar contract (coworkRunner VRM_ACTIONS_PROMPT). */
export interface CcAnnouncementPerformance {
  effect: CcAnnounceEffectKey;
  sessionId: string;
  text: string;
  actions: {
    blendShapes: Record<string, number>;
    head: { nod: boolean; shake: boolean; tilt: number };
    gaze: { target: string; intensity: number };
    gesture: string;
    duration: number;
  };
  /** Avatar state-machine expression state (avatar:setState). */
  state: string;
}

const SUMMARY_WHOLE_MAX_CHARS = 24;  // ≤ 此长度整句直用
const SUMMARY_MIN_CHARS = 6;         // 剥离/截断后低于此长度视为无摘要
const SUMMARY_HARD_MAX_CHARS = 30;   // 词边界兜底截断上限

// 话术均为口语化中文，不含工具品牌名（TTS 不支持英文），统一以「终端」指代 AI 编程工具。
// 占位符（自定义模板可用）：{摘要}/{summary} = 任务摘要；{工具名}/{tool} = 事件工具名。
const DEFAULT_TEMPLATES_ZH: Required<CcAnnouncementTemplates> = {
  accepted: '「{摘要}」开始跑起来了，我帮你盯着',
  acceptedFallback: '终端来了个新任务，已经开始跑了',
  permission: '终端那边的任务需要你授权，去确认一下吧',
  permissionWait: '终端在等你回应，看一眼吧',
  complete: '终端的任务跑完了，去验收一下吧',
  sessionStart: '新的终端会话开始了',
  toolProgress: '终端里的任务正在推进',
  completeSummary: '「{摘要}」跑完了，去验收一下吧',
  permissionSummary: '「{摘要}」跑到一半需要授权，去终端确认一下',
  permissionWaitSummary: '「{摘要}」还在等你回应，去终端看看吧',
  completeFailed: '终端的任务中断了，服务出了点问题，稍后再试吧',
  completeFailedSummary: '「{摘要}」中断了，服务出了点问题，稍后再试吧',
};

const DEFAULT_TEMPLATES_EN: Required<CcAnnouncementTemplates> = {
  accepted: 'Started working on "{summary}", I\'ll keep an eye on it',
  acceptedFallback: 'Got a new task in the terminal, it\'s already running',
  permission: 'The task in your terminal needs permission, go confirm it',
  permissionWait: 'The terminal is waiting for your response, take a look',
  complete: 'The task in the terminal finished, go review it',
  sessionStart: 'A new terminal session started',
  toolProgress: 'The task in the terminal is making progress',
  completeSummary: '"{summary}" finished, go review it',
  permissionSummary: '"{summary}" needs permission to continue, confirm it in the terminal',
  permissionWaitSummary: '"{summary}" is still waiting for you, check the terminal',
  completeFailed: 'The task in the terminal was interrupted by a service error, try again later',
  completeFailedSummary: '"{summary}" was interrupted by a service error, try again later',
};

function pickTemplate(
  key: keyof CcAnnouncementTemplates,
  custom: CcAnnouncementTemplates | undefined,
  language: 'zh' | 'en'
): string {
  const customValue = custom?.[key]?.trim();
  if (customValue) return customValue;
  return language === 'en' ? DEFAULT_TEMPLATES_EN[key] : DEFAULT_TEMPLATES_ZH[key];
}

/** Extract a TTS-friendly, semantically complete summary (design doc §3). */
export function extractPromptSummary(prompt: string): string | null {
  let firstLine = (prompt || '').split(/\r?\n/)[0] || '';
  // strip markdown decorations, URLs, file paths and code fences
  // (URL first: the unix-path rule would otherwise mangle it into 'https:/')
  firstLine = firstLine
    .replace(/```[\s\S]*$/g, '')
    .replace(/[`*_[\]{}#>|]/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[A-Za-z]:\\[^\s]+/g, '')
    .replace(/(?:\/[\w.-]+){2,}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!firstLine) return null;

  // 1. 整句够短直接用
  if (firstLine.length <= SUMMARY_WHOLE_MAX_CHARS) {
    return firstLine.length >= SUMMARY_MIN_CHARS ? firstLine : null;
  }

  // 2. 语义边界优先截断：句末 → 分句 → 冒号前
  const cutAtLast = (chars: string[]): number => {
    let best = -1;
    for (const ch of chars) {
      const i = firstLine.lastIndexOf(ch);
      if (i > best) best = i;
    }
    return best;
  };

  const sentenceEnd = cutAtLast(['。', '！', '？', ';', '；', '!', '?']);
  if (sentenceEnd >= SUMMARY_MIN_CHARS) {
    return firstLine.slice(0, sentenceEnd); // 不含句末标点本身更口语化
  }
  const clauseEnd = cutAtLast(['，', '、', ',']);
  if (clauseEnd >= SUMMARY_MIN_CHARS) {
    return firstLine.slice(0, clauseEnd);
  }
  // 冒号前缀往往是「任务名：细节」结构，任务名本身即语义完整（如「重构」「修复」），
  // 不受 MIN 约束——词边界兜底会丢弃标点导致语义突变（冒号消失），宁取短前缀。
  const colon = Math.max(firstLine.lastIndexOf('：'), firstLine.lastIndexOf(':'));
  if (colon >= 2) {
    return firstLine.slice(0, colon);
  }

  // 3. 无任何边界：按词边界截断但【保留所有字符类】（含标点），英文不切半词
  const isCjkOrPunct = (ch: string) => /[一-龥，。、！？：；（）“”‘’]/.test(ch);
  let out = '';
  let i = 0;
  while (i < firstLine.length) {
    // 英文/数字整词
    const wordMatch = firstLine.slice(i).match(/^[A-Za-z0-9]+/);
    const piece = wordMatch ? wordMatch[0] : firstLine[i];
    if ((out + piece).trim().length > SUMMARY_HARD_MAX_CHARS) break;
    void isCjkOrPunct;
    out += piece;
    i += piece.length;
  }
  out = out.trim();
  return out.length >= SUMMARY_MIN_CHARS ? out : null;
}

function sanitizeForSpeech(value: string): string {
  // TTS-friendly: no code, no paths, no English punctuation (design doc §4).
  return value.replace(/[`*_[\]{}#>|]/g, '').replace(/\s+/g, ' ').trim();
}

function buildPerformance(
  effect: CcAnnounceEffectKey,
  event: ParsedCcHookEvent,
  text: string,
  performance: {
    blendShapes: Record<string, number>;
    state: string;
    gesture: string;
    duration: number;
    headNod?: boolean;
  }
): CcAnnouncementPerformance {
  return {
    effect,
    sessionId: event.sessionId,
    text,
    actions: {
      blendShapes: performance.blendShapes,
      head: { nod: !!performance.headNod, shake: false, tilt: 0 },
      gaze: { target: 'user', intensity: 0.8 },
      gesture: performance.gesture,
      duration: performance.duration,
    },
    state: performance.state,
  };
}

/** Notification types that mean "waiting for the user" (E2b, design doc §4). */
const WAITING_NOTIFICATION_TYPES = new Set([
  // 旧枚举（历史版本 / codex 侧沿用）
  'permission',
  'permission_request',
  'waiting-for-input',
  'waiting_for_input',
  'idle',
  // 官方现行枚举（2026-09 hooks reference）：新版 Claude Code 权限提醒走
  // permission_prompt，缺失会使 Notification 提醒整条被静默忽略（缺陷 B1）
  'permission_prompt',
  'agent_needs_input',
]);

export class CcExternalAnnouncer {
  private config: CcAnnouncerConfig;
  private language: 'zh' | 'en';
  /** Last announce time per (sessionId + effect) for throttling E2. */
  private lastPermissionAnnounceAt = new Map<string, number>();
  /** sessionId -> latest prompt summary (E1 writes, E2/E3 read; design §2). */
  private sessionSummaries = new Map<string, string>();
  private static readonly SUMMARY_CACHE_MAX = 32;

  /** Store the session's prompt summary (latest wins). Returns the effective summary. */
  private rememberSummary(sessionId: string, prompt: string | undefined): string | null {
    if (!prompt) return this.sessionSummaries.get(sessionId) ?? null;
    const summary = extractPromptSummary(prompt);
    if (!summary) return this.sessionSummaries.get(sessionId) ?? null;
    this.sessionSummaries.set(sessionId, summary);
    if (this.sessionSummaries.size > CcExternalAnnouncer.SUMMARY_CACHE_MAX) {
      const oldest = this.sessionSummaries.keys().next().value;
      if (oldest !== undefined) this.sessionSummaries.delete(oldest);
    }
    return summary;
  }

  constructor(config: CcAnnouncerConfig, language: 'zh' | 'en' = 'zh') {
    this.config = config;
    this.language = language;
  }

  updateConfig(config: Partial<CcAnnouncerConfig>): void {
    this.config = { ...this.config, ...config };
  }

  updateLanguage(language: 'zh' | 'en'): void {
    this.language = language;
  }

  /** Read the cached prompt summary for a session (null when none). */
  getSessionSummary(sessionId: string): string | null {
    return this.sessionSummaries.get(sessionId) ?? null;
  }

  /**
   * Overwrite the cached summary with a model-refined subject phrase
   * (e.g. 「优化播报话术」). Later events (E2/E3) then reference the natural
   * phrase instead of the rule-truncated raw prompt — for BOTH the template
   * fallback path and the smart path. No-op when subject is empty.
   */
  overrideSessionSummary(sessionId: string, subject: string | null): void {
    if (!subject || !subject.trim()) return;
    this.sessionSummaries.set(sessionId, subject.trim());
    if (this.sessionSummaries.size > CcExternalAnnouncer.SUMMARY_CACHE_MAX) {
      const oldest = this.sessionSummaries.keys().next().value;
      if (oldest !== undefined) this.sessionSummaries.delete(oldest);
    }
  }

  /**
   * Render a hook event into a performance, or null when it should be
   * suppressed (disabled event, throttled, or unrecognized).
   */
  render(event: ParsedCcHookEvent): CcAnnouncementPerformance | null {
    switch (event.hookEventName) {
      case 'UserPromptSubmit':
        return this.renderAccepted(event);
      case 'PermissionRequest':
        return this.renderPermission(event);
      case 'Notification':
        return this.renderNotification(event);
      case 'Stop':
        return this.renderComplete(event);
      case 'StopFailure':
        return this.renderComplete(event, true);
      case 'SessionStart':
        return this.renderSessionStart(event);
      default:
        // PreToolUse/PostToolUse/PostToolUseFailure 不再播报（高频出声扰人）：
        // 改为任务卡行2 + 播报框第二行的「工具名+状态」纯视觉更新（toolMonitorIpc
        // 注册表分支直接消费，不经 announcer）
        return null;
    }
  }

  private renderAccepted(event: ParsedCcHookEvent): CcAnnouncementPerformance | null {
    if (!this.config.events.accepted) return null;
    let text: string;
    if (this.config.privacyMode || !event.prompt) {
      text = pickTemplate('acceptedFallback', this.config.templates, this.language);
    } else {
      // Cache the summary so E2/E3 announcements can reference the task.
      const summary = this.rememberSummary(event.sessionId, event.prompt);
      const template = pickTemplate('accepted', this.config.templates, this.language);
      const fallback = pickTemplate('acceptedFallback', this.config.templates, this.language);
      text = summary
        ? template.replace('{摘要}', summary).replace('{summary}', summary)
        : fallback;
    }
    return buildPerformance('accepted', event, text, {
      blendShapes: { relaxed: 0.4, neutral: 0.2 },
      state: 'thinking',
      gesture: 'think',
      duration: 3000,
    });
  }

  private isThrottled(key: string): boolean {
    const now = Date.now();
    const last = this.lastPermissionAnnounceAt.get(key);
    if (last !== undefined && now - last < this.config.throttleMs) {
      return true;
    }
    this.lastPermissionAnnounceAt.set(key, now);
    // opportunistic cleanup
    if (this.lastPermissionAnnounceAt.size > 64) {
      for (const [k, ts] of this.lastPermissionAnnounceAt) {
        if (now - ts > this.config.throttleMs * 2) this.lastPermissionAnnounceAt.delete(k);
      }
    }
    return false;
  }

  private renderPermission(event: ParsedCcHookEvent): CcAnnouncementPerformance | null {
    if (!this.config.events.permission) return null;
    // E2 throttle: Notification and PermissionRequest share one timer per session.
    if (this.isThrottled(`permission:${event.sessionId}`)) return null;
    const toolName = sanitizeForSpeech(event.toolName || '');
    const summary = this.sessionSummaries.get(event.sessionId);
    const summaryTemplate = summary
      ? pickTemplate('permissionSummary', this.config.templates, this.language)
          .replace('{摘要}', summary).replace('{summary}', summary)
          .replace('{工具名}', toolName).replace('{tool}', toolName)
      : null;
    const text = summaryTemplate || pickTemplate('permission', this.config.templates, this.language)
      .replace('{工具名}', toolName).replace('{tool}', toolName);
    return buildPerformance('permission', event, text, {
      blendShapes: { surprised: 0.6 },
      state: 'confirm',
      gesture: 'stop',
      duration: 3000,
    });
  }

  private renderNotification(event: ParsedCcHookEvent): CcAnnouncementPerformance | null {
    const notificationType = (event.notificationType || '').toLowerCase();
    if (!WAITING_NOTIFICATION_TYPES.has(notificationType)) return null;
    if (!this.config.events.permission) return null;
    if (this.isThrottled(`permission:${event.sessionId}`)) return null;
    const summary = this.sessionSummaries.get(event.sessionId);
    const text = summary
      ? pickTemplate('permissionWaitSummary', this.config.templates, this.language)
          .replace('{摘要}', summary).replace('{summary}', summary)
      : pickTemplate('permissionWait', this.config.templates, this.language);
    return buildPerformance('permissionWait', event, text, {
      blendShapes: { surprised: 0.5, relaxed: 0.3 },
      state: 'confirm',
      gesture: 'salute',
      duration: 3000,
    });
  }

  private renderComplete(event: ParsedCcHookEvent, failed = false): CcAnnouncementPerformance | null {
    if (!this.config.events.complete) return null;
    const summary = this.sessionSummaries.get(event.sessionId);
    // StopFailure：API 错误中断——用失败模板（不说「跑完了」），表情收敛不欢呼
    const text = failed
      ? (summary
        ? pickTemplate('completeFailedSummary', this.config.templates, this.language)
            .replace('{摘要}', summary).replace('{summary}', summary)
        : pickTemplate('completeFailed', this.config.templates, this.language))
      : (summary
        ? pickTemplate('completeSummary', this.config.templates, this.language)
            .replace('{摘要}', summary).replace('{summary}', summary)
        : pickTemplate('complete', this.config.templates, this.language));
    return buildPerformance('complete', event, text, failed
      ? {
          blendShapes: { surprised: 0.5, relaxed: 0.2 },
          state: 'idle',
          gesture: 'stop',
          duration: 3000,
        }
      : {
          blendShapes: { happy: 0.6 },
          state: 'happy',
          gesture: 'cheer',
          duration: 3500,
          headNod: true,
        });
  }

  private renderSessionStart(event: ParsedCcHookEvent): CcAnnouncementPerformance | null {
    if (!this.config.events.sessionStart) return null;
    const text = pickTemplate('sessionStart', this.config.templates, this.language);
    return buildPerformance('sessionStart', event, text, {
      blendShapes: { neutral: 0.4 },
      state: 'idle',
      gesture: 'bow',
      duration: 2500,
    });
  }
}
