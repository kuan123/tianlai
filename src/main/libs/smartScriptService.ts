import { resolveDirectSmallModelConfig } from './claudeSettings';
import { buildOpenAIChatCompletionsURL } from './coworkFormatTransform';
import type { CcAnnounceEffectKey } from './ccExternalAnnouncer';
import type { ToolMonitorSource } from './toolMonitorTypes';

const TIMEOUT_MS = 6000;  // proxied LLM (e.g. CC Switch) p50 latency is 2.3-2.5s; 2.5s cap raced the median and dropped half the generations
const MAX_CONCURRENT = 2;
const COOLDOWN_MS = 5 * 60 * 1000;
const FAILURE_THRESHOLD = 3;
// 中文 JSON（15–40 字话术 + 主题短语 + 键名标点）在 80 tokens 内易被截断，
// 截断的 JSON parse 必失败（曾表现为 unparseable script payload 连败进冷却）。
const MAX_TOKENS = 256;

export interface SmartScriptRequest {
  source: ToolMonitorSource;
  effect: CcAnnounceEffectKey;
  toolName?: string;
  taskSummary?: string | null;
  completionNote?: string | null;
  privacyMode: boolean;
  style: 'lively' | 'professional' | 'concise';
  recentScripts: string[];
  language: 'zh' | 'en';
  /** StopFailure：回合因 API/服务错误中断（非正常完成）——话术不得说「跑完了」 */
  failed?: boolean;
}

/** generate() 的完整产物：话术 + 提炼后的任务主题（用于回写会话摘要缓存）。 */
export interface SmartScriptResult {
  text: string;
  /** ≤12 字动宾短语（如「优化播报话术」）；null = 模型未给出或非法 */
  subject: string | null;
}

const STYLE_ZH: Record<SmartScriptRequest['style'], string> = {
  lively: '活泼自然，像同事随口一说',
  professional: '专业稳重，信息密度高',
  concise: '极简克制，一句话说完',
};
const STYLE_EN: Record<SmartScriptRequest['style'], string> = {
  lively: 'lively and natural, like a friendly coworker',
  professional: 'professional and informative',
  concise: 'minimal and terse',
};

// 事件阶段语义（话术口径的铁律）：effect 是英文 token，小模型不解释就会从任务
// 原文自行脑补进度（实测 UserPromptSubmit 生成过「已经搞定啦」——开始事件说了
// 完成话）。逐事件给出明确口吻，且进度只由事件决定、禁止从原文推断。
const EFFECT_HINT_ZH: Record<CcAnnounceEffectKey, string> = {
  accepted: '任务刚刚收到、马上开始执行，话术用「接单/开工/我盯着」口吻，严禁出现已完成、搞定、做好了这类意思',
  permission: '任务进行中被权限卡住了，需要用户去终端确认授权，任务尚未完成',
  permissionWait: '终端在等用户回应或输入，口吻是提醒去看一眼',
  complete: '任务已经执行完成，口吻是报喜并请用户去验收',
  sessionStart: '新的终端会话刚刚开启，简单知会一声即可',
  toolProgress: '任务执行中途的一个工具步骤，口吻是进展播报，任务还没结束',
};
const EFFECT_HINT_EN: Record<CcAnnounceEffectKey, string> = {
  accepted: 'the task was just received and is about to start — "on it / keeping an eye" tone; NEVER imply it is finished',
  permission: 'the task is blocked on a permission the user must confirm in the terminal; it is NOT done',
  permissionWait: 'the terminal is waiting for the user\'s response',
  complete: 'the task finished successfully — invite the user to review',
  sessionStart: 'a new terminal session just started — a brief heads-up',
  toolProgress: 'a mid-task tool step — progress tone, the task is still running',
};

function buildAnthropicMessagesUrl(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/, '');
  if (!normalized) return '/v1/messages';
  if (normalized.endsWith('/v1/messages')) return normalized;
  if (normalized.endsWith('/v1')) return `${normalized}/messages`;
  return `${normalized}/v1/messages`;
}

function extractText(payload: unknown): string {
  const record = payload as Record<string, unknown>;
  if (Array.isArray(record?.content)) {
    return (record.content as Array<Record<string, unknown>>)
      .map((b) => (typeof b.text === 'string' ? b.text : '')).join('');
  }
  const choices = record?.choices;
  if (Array.isArray(choices)) {
    const c = choices[0] as Record<string, unknown>;
    const msg = c?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === 'string') return msg.content;
  }
  return '';
}

function parseScriptPayload(text: string): { text: string; subject: string | null } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced?.[1]?.trim() || trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
      // 键名容忍：模型偶发按提示词字面用中文名键（"话术"）
      const v = typeof parsed.text === 'string' ? parsed.text : parsed['话术'];
      if (typeof v === 'string' && v.trim()) {
        const clean = v.trim();
        if (clean.length > 120) return null; // 防模型超长
        const subjectRaw = parsed.subject;
        const subject = typeof subjectRaw === 'string' ? subjectRaw.trim() : '';
        return { text: clean, subject: subject && subject.length <= 16 ? subject : null };
      }
    } catch {
      // JSON 损坏（典型如截断）：带残缺花括号，不走纯文本兜底
    }
    return null;
  }
  // 纯文本兜底：模型无视 JSON 指令直接给了一句话时照单全收（剥包裹引号），
  // 好过丢弃后永远回退模板。仅接受无花括号、无换行、长度合理的单行。
  const plain = candidate.replace(/^[「'"“]+|[」'"”]+$/g, '').trim();
  if (plain && !plain.includes('\n') && !/[{}]/.test(plain) && plain.length >= 4 && plain.length <= 120) {
    return { text: plain, subject: null };
  }
  return null;
}

export class SmartScriptService {
  private fetchFn: typeof fetch = fetch;
  private depsResolver: () => { apiKey: string; baseURL: string; model: string; apiFormat: 'anthropic' | 'openai' } | null =
    () => {
      // 直连 provider（不经本地兼容代理）：代理会把 custom 类 provider 的模型强制
      // 重映射为默认大模型，小模型永远到不了上游；且秒级改写优先小模型（默认大模型
      // 多为思考型：慢 + content 空）。同渲染层 quickReplyService 直连做法。
      return resolveDirectSmallModelConfig();
    };
  private inFlight = 0;
  private consecutiveFailures = 0;
  private cooldownUntil = 0;

  setFetchFn(fn: typeof fetch): void { this.fetchFn = fn; }
  setDepsResolver(fn: () => { apiKey: string; baseURL: string; model: string; apiFormat: 'anthropic' | 'openai' } | null): void {
    this.depsResolver = fn;
  }
  clearCooldownForTest(): void { this.cooldownUntil = 0; this.consecutiveFailures = 0; }
  getCooldownRemainingMs(): number { return Math.max(0, this.cooldownUntil - Date.now()); }

  async generate(req: SmartScriptRequest): Promise<SmartScriptResult | null> {
    // 静默跳过路径逐条打原因：否则"开关开了却没二次加工"从日志上无从分辨
    // 是无 API 配置、冷却还是并发满（失败路径在下方 catch 里已有 warn）。
    if (Date.now() < this.cooldownUntil) {
      console.warn(`[SmartScript] skipped: cooldown ${Math.ceil((this.cooldownUntil - Date.now()) / 1000)}s remaining (recent consecutive failures)`);
      return null;
    }
    if (this.inFlight >= MAX_CONCURRENT) {
      console.warn('[SmartScript] skipped: max concurrent generations reached');
      return null;
    }
    const config = this.depsResolver();
    if (!config) {
      console.warn('[SmartScript] skipped: no LLM API config resolved (check model provider / API key in settings)');
      return null;
    }

    const zh = req.language === 'zh';
    console.log('[SmartScript] generating, model:', config.model);
    const toolLabel = String(req.source);
    const lines: string[] = [
      zh
        ? `为数字人语音播报生成一条话术：事件=${req.effect}——${EFFECT_HINT_ZH[req.effect]}（发生在本地终端的 AI 编程任务，不要提及工具品牌名）。任务进度只由事件决定，禁止从任务原文推断完成与否。`
        : `Write one voice announcement line: tool=${toolLabel}, event=${req.effect} — ${EFFECT_HINT_EN[req.effect]}. The event alone decides the task's progress; never infer completion from the task text.`,
      zh ? '长度 15–40 字。' : 'Length: 10–25 words.',
    ];
    if (req.failed) {
      lines.push(zh
        ? '注意：任务并未完成，是因服务错误（限流/超载/网络等）中断的，要提醒用户稍后重试，禁止说「跑完了」「做完了」。'
        : 'Note: the task did NOT finish — it was interrupted by a service error; remind the user to retry later.');
    }
    if (req.taskSummary && !req.privacyMode) {
      lines.push(zh
        ? `任务原文（仅供理解，禁止照读）：${req.taskSummary}`
        : `Task source text (understand it; do NOT quote verbatim): ${req.taskSummary}`);
    }
    if (req.completionNote && !req.privacyMode) {
      lines.push(zh
        ? `完成内容参考（可提炼不可照抄）：${req.completionNote}`
        : `Completion reference (paraphrase): ${req.completionNote}`);
    }
    // zh 话术禁英文（TTS 不支持），工具名多为英文单词故只喂给 en 分支
    if (req.toolName && !zh) {
      lines.push(`Tool involved: ${req.toolName}.`);
    }
    if (req.privacyMode) {
      lines.push(zh ? '不得包含任何用户指令内容。' : 'Must NOT contain any user prompt content.');
    }
    if (req.recentScripts.length) {
      lines.push(zh
        ? `避免与最近话术句式雷同：${req.recentScripts.map((s) => `「${s}」`).join('')}`
        : `Avoid resembling these recent lines: ${req.recentScripts.join(' | ')}`);
    }
    lines.push(zh ? `风格：${STYLE_ZH[req.style]}。` : `Style: ${STYLE_EN[req.style]}.`);
    if (req.taskSummary && !req.privacyMode) {
      lines.push(zh
        ? '话术需点出任务主题：把任务改写为不超过 12 字的动宾短语（如「优化播报话术」「修复登录问题」），忠实原意、不得虚构、不要照抄原文长句。'
        : 'Reference the task as a verb-object phrase of at most 4 words (e.g. "optimize announcements"), faithful to the source, never a verbatim quote.');
    }
    lines.push(zh
      ? '只输出 JSON：{"text":"话术","subject":"任务主题短语"}'
      : 'Output JSON only: {"text":"...","subject":"task phrase"}');
    const userPrompt = lines.join('\n');
    const systemPrompt = zh
      ? '你是数字人播报话术生成器。输出必须是一段可直接朗读的纯中文：不得出现英文单词、品牌名、代码或文件路径（TTS 不支持英文），无 markdown、无引号包裹、无表情符号。'
      : 'You generate voice-announcement lines. Output must be speakable plain text: no markdown, no quotes, no emoji.';

    this.inFlight += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    // AbortController alone cannot settle a fetchFn that ignores the signal
    // (e.g. a hanging or mocked fetch), so race against a hard timeout too.
    let raceTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      raceTimer = setTimeout(() => reject(new Error('smart-script-timeout')), TIMEOUT_MS);
    });
    try {
      // 直连 provider（不经本地兼容代理）：anthropic 格式走 /v1/messages，openai 格式
      // 走 /chat/completions（复用 coworkFormatTransform 的 URL 规范化，兼容 /v1、
      // gemini 等既有约定）。GLM 系模型显式关思考（4.5+/5.x 思考默认开，不关则
      // reasoning 吃光 max_tokens、content 为空）；对非 GLM 的 openai 严格端点不下发
      // 该参数（OpenAI 官方会 400 拒绝未知字段）。
      const isGlmLike = /glm|bigmodel|zhipu/i.test(`${config.baseURL} ${config.model}`);
      const isAnthropic = config.apiFormat === 'anthropic';
      const url = isAnthropic
        ? buildAnthropicMessagesUrl(config.baseURL)
        : buildOpenAIChatCompletionsURL(config.baseURL);
      const body = isAnthropic
        ? JSON.stringify({
            model: config.model, max_tokens: MAX_TOKENS, temperature: 0.8,
            system: systemPrompt, messages: [{ role: 'user', content: userPrompt }],
            thinking: { type: 'disabled' },
          })
        : JSON.stringify({
            model: config.model, max_tokens: MAX_TOKENS, temperature: 0.8,
            messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
            ...(isGlmLike ? { thinking: { type: 'disabled' } } : {}),
          });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (isAnthropic) {
        headers['x-api-key'] = config.apiKey;
        headers['anthropic-version'] = '2023-06-01';
      } else if (config.apiKey) {
        headers['Authorization'] = `Bearer ${config.apiKey}`;
      }
      const response = await Promise.race([
        this.fetchFn(url, { method: 'POST', headers, body, signal: controller.signal }),
        timeoutPromise,
      ]);
      if (!response.ok) throw new Error(`http ${response.status}`);
      const payload = await response.json();
      const rawText = extractText(payload);
      const result = parseScriptPayload(rawText);
      // 带上模型原始返回片段：unparseable 时从日志可直接看出模型实际输出形态
      if (!result) throw new Error(`unparseable script payload: ${JSON.stringify(rawText.slice(0, 160))}`);
      this.consecutiveFailures = 0;
      return result;
    } catch (error) {
      // Diagnosability: silent null made timeout-vs-cooldown-vs-http failures
      // indistinguishable from logs (root cause of the "codex scripts never vary" report).
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[SmartScript] generation failed (${reason}), falling back to template; consecutive=${this.consecutiveFailures + 1}`);
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= FAILURE_THRESHOLD) {
        this.cooldownUntil = Date.now() + COOLDOWN_MS;
        this.consecutiveFailures = 0;
      }
      return null;
    } finally {
      clearTimeout(timer);
      if (raceTimer !== undefined) clearTimeout(raceTimer);
      this.inFlight -= 1;
    }
  }
}
