import { createServer, type IncomingMessage, type ServerResponse } from 'http';
import crypto, { createHmac, timingSafeEqual } from 'crypto';
import os from 'os';

export interface WebhookConfig {
  port: number;
  enabled: boolean;
  secret: string;
  path: string;
  notifySources: { task: boolean; issue: boolean; project: boolean };
}

export interface ParsedWebhookEvent {
  eventType: 'task' | 'issue' | 'project';
  previousStatus: string;
  newStatus: string;
  identifier?: string;
  title?: string;
  agentName?: string;
  durationMs?: number;
  workspaceName?: string;
  url?: string;
  deliveryId: string;
  rawBody: any;
}

// --- Claude Code hook events (see design doc §4 / Appendix A) ---
export type CcHookEventName =
  | 'UserPromptSubmit'
  | 'PermissionRequest'
  | 'Notification'
  | 'Stop'
  | 'SessionStart'
  | 'PreToolUse'
  | 'PostToolUse'
  | (string & {});

export interface ParsedCcHookEvent {
  hookEventName: CcHookEventName;
  sessionId: string;
  cwd: string;
  transcriptPath?: string;
  prompt?: string;
  message?: string;
  notificationType?: string;
  toolName?: string;
  /** 工具调用唯一 id（Pre/PostToolUse/PostToolUseFailure）：去重指纹成分，防同名工具 60s 内两次调用被误吞。 */
  toolUseId?: string;
  /** Stop/SubagentStop 的完成内容（官方建议播报类 hook 读此字段而非 transcript）。 */
  lastAssistantMessage?: string;
  /** 工具入参（PreToolUse/PostToolUse/PermissionRequest/PostToolUseFailure）。 */
  toolInput?: Record<string, unknown>;
  /** 工具返回（PostToolUse）。 */
  toolResponse?: Record<string, unknown>;
  /** 失败原因（PostToolUseFailure/StopFailure）。 */
  error?: string;
  /** 会话终止原因（SessionEnd：clear/resume/logout/prompt_input_exit/other）。 */
  reason?: string;
  source?: string;
  rawBody: any;
}

export interface CcWebhookRouteOptions {
  /** Shared secret embedded in hook commands; verified via ?token= query param. */
  token: string | (() => string);
  /** Strip prompt/message fields before dispatch (privacy mode). Static boolean or a getter for live updates. */
  privacyMode?: boolean | (() => boolean);
  onCcEvent: (event: ParsedCcHookEvent) => void;
}

export interface WebhookRoute {
  /** Request path this route handles, e.g. '/webhook/cubic' */
  path: string;
  /** Max body size in bytes (default 1MB; CC route uses 256KB). */
  maxBodyBytes?: number;
  /** Legacy HMAC verification (Cubic). */
  verifySignature?: boolean;
  /** Query-token verification (Claude Code hooks). */
  token?: string;
  handler: (body: any, ctx: { req: IncomingMessage; url: URL; dedupe: (key: string) => boolean }) => void;
}

const DEFAULT_PORT = 17890;
const MAX_PORT_RETRIES = 5;
const DEDUP_TTL_MS = 5 * 60 * 1000;
const SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000;
// Write/Edit 等工具事件的 tool_input 携带整文件内容，64KB 会 413 丢事件；
// 256KB 覆盖绝大多数源文件（超大文件事件被拒属可接受降级）。
const CC_BODY_MAX_BYTES = 256 * 1024;
const CC_DEDUP_WINDOW_MS = 60 * 1000;

/** Thrown by route handlers to reject a request with 401. */
export class WebhookAuthError extends Error {}

export class WebhookServer {
  private server: import('http').Server | null = null;
  private config: WebhookConfig;
  private actualPort: number = 0;
  private onEvent: (event: ParsedWebhookEvent) => void;
  private dedupCache: Map<string, number> = new Map();
  private routes: WebhookRoute[] = [];

  constructor(config: WebhookConfig, onEvent: (event: ParsedWebhookEvent) => void) {
    this.config = config;
    this.onEvent = onEvent;
    // Default route preserves the legacy single-path behavior.
    this.routes.push({
      path: config.path,
      verifySignature: true,
      handler: (body, ctx) => this.handleCubicBody(body, ctx.url),
    });
  }

  /** Register an additional route (e.g. /webhook/cc). Returns false if path taken. */
  addRoute(route: WebhookRoute): boolean {
    if (this.routes.some((r) => r.path === route.path)) {
      return false;
    }
    this.routes.push(route);
    return true;
  }

  private handleCubicBody(body: any, url: URL): void {
    const deliveryId = body.delivery_id || url.searchParams.get('delivery_id') || '';
    const parsed = this.parseEvent(body, deliveryId);
    if (!parsed) return;
    const sourceEnabled = this.config.notifySources[parsed.eventType];
    if (sourceEnabled) {
      console.log('[WebhookServer] Event:', parsed.eventType, parsed.previousStatus, '->', parsed.newStatus);
      this.onEvent(parsed);
    }
  }

  /** Parse a Claude Code hook payload into a normalized event. */
  static parseCcHookEvent(body: any): ParsedCcHookEvent | null {
    if (!body || typeof body !== 'object' || typeof body.hook_event_name !== 'string') {
      return null;
    }
    const asRecord = (v: unknown): Record<string, unknown> | undefined =>
      v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
    return {
      hookEventName: body.hook_event_name,
      sessionId: typeof body.session_id === 'string' ? body.session_id : '',
      cwd: typeof body.cwd === 'string' ? body.cwd : '',
      transcriptPath: typeof body.transcript_path === 'string' ? body.transcript_path : undefined,
      prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
      notificationType: typeof body.notification_type === 'string' ? body.notification_type : undefined,
      toolName: typeof body.tool_name === 'string' ? body.tool_name : undefined,
      toolUseId: typeof body.tool_use_id === 'string' ? body.tool_use_id : undefined,
      lastAssistantMessage: typeof body.last_assistant_message === 'string' ? body.last_assistant_message : undefined,
      toolInput: asRecord(body.tool_input),
      toolResponse: asRecord(body.tool_response),
      error: typeof body.error === 'string' ? body.error : undefined,
      reason: typeof body.reason === 'string' ? body.reason : undefined,
      source: typeof body.source === 'string' ? body.source : undefined,
      rawBody: body,
    };
  }

  /** Build a CC route bound to this server's dedup cache. */
  createCcRoute(options: CcWebhookRouteOptions): WebhookRoute {
    const resolveToken = (): string => (typeof options.token === 'function' ? options.token() : options.token);
    const resolvePrivacy = (): boolean => (typeof options.privacyMode === 'function' ? options.privacyMode() : !!options.privacyMode);
    return {
      path: '/webhook/cc',
      maxBodyBytes: CC_BODY_MAX_BYTES,
      handler: (body, ctx) => {
        const token = resolveToken();
        if (!token) return;
        const presented = ctx.url.searchParams.get('token') || '';
        if (!this.safeEqualString(presented, token)) {
          throw new WebhookAuthError('invalid_token');
        }
        const parsed = WebhookServer.parseCcHookEvent(body);
        if (!parsed) return;
        if (ctx.url.searchParams.get('privacy') === '1' || resolvePrivacy()) {
          parsed.prompt = undefined;
          parsed.message = undefined;
          parsed.lastAssistantMessage = undefined;
          parsed.toolInput = undefined;
        }
        // Stop/StopFailure 豁免去重：两者载荷无可区分内容（prompt/message/toolName
        // 皆空），指纹退化为 sessionId|Stop| ——同会话相邻两轮的 Stop 落在同一 60s 桶
        // 时第二个被误判重复投递而丢弃，removeCliTask 不执行 → 头顶任务卡卡在
        // 「进行中」直到 30min stale。删条幂等 + 播报侧 announcer 自带 30s 节流，
        // 真重复投递无副作用。
        if (parsed.hookEventName !== 'Stop' && parsed.hookEventName !== 'StopFailure') {
          const dedupeKey = this.buildCcDedupeKey(parsed);
          if (!this.markSeen(dedupeKey, CC_DEDUP_WINDOW_MS)) {
            return; // duplicate delivery within window
          }
        }
        options.onCcEvent(parsed);
      },
    };
  }

  private buildCcDedupeKey(event: ParsedCcHookEvent): string {
    // tool_use_id 入指纹：60s 内同名工具（如连续两次 Read）第二次调用不再被
    // 误判重复投递（B5）；无 tool_use_id 的事件退化为旧指纹口径。
    const fingerprint = `${event.sessionId}|${event.hookEventName}|${event.toolUseId || ''}|${event.prompt || event.message || event.toolName || ''}`;
    const windowBucket = Math.floor(Date.now() / CC_DEDUP_WINDOW_MS);
    return `cc:${windowBucket}:${crypto.createHash('sha256').update(fingerprint).digest('hex')}`;
  }

  /** Mark a dedupe key as seen. Returns false when already seen within its window. */
  private markSeen(key: string, windowMs: number): boolean {
    const now = Date.now();
    this.cleanDedupCache();
    const seenAt = this.dedupCache.get(key);
    if (seenAt !== undefined && now - seenAt < windowMs) {
      return false;
    }
    this.dedupCache.set(key, now);
    return true;
  }

  private safeEqualString(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }

  getActualPort(): number { return this.actualPort; }
  isRunning(): boolean { return this.server !== null; }

  private verifySignature(rawBody: string, sigHeader: string): boolean {
    if (!this.config.secret) return true;
    if (!sigHeader) return false;
    const parts = sigHeader.split(',');
    let ts = ''; let v1 = '';
    for (const p of parts) {
      if (p.startsWith('t=')) ts = p.split('=')[1];
      if (p.startsWith('v1=')) v1 = p.split('=')[1];
    }

    if (!ts || !v1) return false;
    const tsNum = parseInt(ts, 10);
    if (Math.abs(Date.now() - tsNum * 1000) > SIGNATURE_TOLERANCE_MS) return false;
    const expected = createHmac('sha256', this.config.secret).update(ts + '.' + rawBody).digest('hex');
    try {
      const a = Buffer.from(v1, 'hex');
      const b = Buffer.from(expected, 'hex');
      if (a.length !== b.length) return false;
      return timingSafeEqual(a, b);
    } catch { return false; }
  }

  async start(): Promise<void> {
    if (this.server) return;
    const handler = (req: IncomingMessage, res: ServerResponse) => this.handleRequest(req, res);
    // Port drift is disabled when a static-port route (e.g. /webhook/cc whose
    // hook commands embed the port as literal text) is registered — drifting
    // would silently break those hooks. Only the legacy Cubic route tolerates it.
    const allowPortRetry = !this.routes.some((r) => r.path !== this.config.path);
    const maxAttempts = allowPortRetry ? MAX_PORT_RETRIES : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const port = this.config.port + attempt;
      try {
        await new Promise<void>((resolve, reject) => {
          const srv = createServer(handler);
          srv.on('error', reject);
          srv.listen(port, '127.0.0.1', () => {
            this.server = srv;
            this.actualPort = port;
            console.log('[WebhookServer] Listening on http://127.0.0.1:' + port + ' routes=' + this.routes.map((r) => r.path).join(','));
            resolve();
          });
        });
        return;
      } catch (err: any) {
        if (err?.code === 'EADDRINUSE' && attempt < maxAttempts - 1) {
          console.log('[WebhookServer] Port ' + port + ' in use, trying ' + (port + 1));
          continue;
        }
        throw err;
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    return new Promise((resolve) => {
      this.server!.close(() => { this.server = null; this.actualPort = 0; resolve(); });
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const urlPath = url.pathname;
    const route = this.routes.find((r) => r.path === urlPath);
    if (req.method !== 'POST' || !route) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let overflowed = false;
    const maxBodyBytes = route.maxBodyBytes ?? 1024 * 1024;
    for await (const chunk of req) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBodyBytes) {
        overflowed = true;
        continue; // drain the request to close it cleanly
      }
      chunks.push(buf);
    }
    if (overflowed) {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'payload_too_large' }));
      return;
    }
    const rawBody = Buffer.concat(chunks).toString('utf-8');

    if (route.verifySignature && this.config.secret) {
      const sigHeader = req.headers['x-multica-signature'] as string | undefined;
      if (sigHeader && !this.verifySignature(rawBody, sigHeader)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_signature' }));
        console.warn('[WebhookServer] Signature verification failed');
        return;
      }
    }

    let body: any;
    try { body = JSON.parse(rawBody); } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_body' }));
      return;
    }

    try {
      route.handler(body, { req, url, dedupe: (key: string) => this.markSeen(key, DEDUP_TTL_MS) });
    } catch (error) {
      if (error instanceof WebhookAuthError) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
        return;
      }
      console.warn('[WebhookServer] Route handler failed:', error instanceof Error ? error.message : String(error));
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  }


  private parseEvent(body: any, deliveryId: string): ParsedWebhookEvent | null {
    const event: string = body.event || '';
    if (event === 'task.status_changed' && body.task) {
      return { eventType: 'task', previousStatus: body.task.previous_status || '', newStatus: body.task.new_status || '', agentName: body.task.agent_name, durationMs: body.task.duration_ms, identifier: body.issue?.identifier, title: body.issue?.title, workspaceName: body.workspace?.name, url: body.issue?.url, deliveryId, rawBody: body };
    }
    if (event === 'issue.status_changed' && body.issue) {
      return { eventType: 'issue', previousStatus: body.issue.previous_status || '', newStatus: body.issue.new_status || body.issue.status || '', identifier: body.issue.identifier, title: body.issue.title, workspaceName: body.workspace?.name, url: body.issue.url, deliveryId, rawBody: body };
    }
    if (event === 'project.status_changed' && body.project) {
      return { eventType: 'project', previousStatus: body.project.previous_status || '', newStatus: body.project.new_status || body.project.status || '', identifier: body.project.identifier, title: body.project.name, workspaceName: body.workspace?.name, deliveryId, rawBody: body };
    }
    console.warn('[WebhookServer] Unknown event:', event);
    return null;
  }
  private cleanDedupCache(): void {
    const now = Date.now();
    for (const [id, ts] of this.dedupCache) {
      if (now - ts > DEDUP_TTL_MS) this.dedupCache.delete(id);
    }
  }
}

export function createDefaultWebhookConfig(): WebhookConfig {
  return {
    port: DEFAULT_PORT,
    enabled: false,
    secret: '',
    path: '/webhook/cubic',
    notifySources: { task: true, issue: true, project: true },
  };
}

export function generateSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function getLocalIp(): string {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}
