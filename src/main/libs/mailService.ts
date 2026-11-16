// 邮箱数据层（一期）：拉起 SKILLs/imap-smtp-email/scripts/mail-bridge.js 常驻子进程，
// stdin/stdout JSON 行协议（folders/list/get/seen/attachment/ping），单 IMAP 连接串行复用。
// 配置来自技能 .env（getSkillConfig，userData 优先）经环境变量注入，桥进程不读盘；
// 配置变更（签名比对）自动重启桥。本地缓存 userData/mail/cache.json：目录列表 + 各目录
// 邮件头（UIDVALIDITY 失效整目录重拉，按 uid 合并去重，每目录上限 300 封）。
// 守望服务（三期）将复用同一桥进程消费 IDLE 事件，不另起 IMAP 栈。
import { app } from 'electron';
import { ChildProcess, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { getStore, getMainWindow } from '../appContext';
import { isAvatarEnabled } from '../avatarService';
import { autoInherit } from './mailArchive';
import { getSkillManager } from '../ipc/skillsIpc';
import { getElectronNodeRuntimePath } from './coworkUtil';

const SKILL_ID = 'imap-smtp-email';
const MAIL_CONFIG_KEY = 'mail_config';
const CACHE_DIR_NAME = 'mail';
const CACHE_FILE_NAME = 'cache.json';
const MAX_CACHED_PER_FOLDER = 300;
const LIST_LIMIT_DEFAULT = 50;
/** 提炼失败/超时后的重试冷却（防每分钟重发） */
const EXTRACT_RETRY_COOLDOWN_MS = 30 * 60_000;
// 新邮件播报批量窗口（防轰炸）：新信先累积，窗口收口后一次性整批下发渲染层
// （LLM 单次批量判定，只播有用的几条），而非逐封连环播。
/** 收集窗：最后一封到达后再等这么久才收口（突发期间顺延） */
const ANNOUNCE_BATCH_WINDOW_MS = 20_000;
/** 收集窗硬上限：自首封起最长等这么久必收口（防细水长流无限顺延） */
const ANNOUNCE_BATCH_MAX_WAIT_MS = 60_000;
/** 两轮播报之间的最小间隔（收口即进入冷却，窗内后续新信累积到下一轮） */
const ANNOUNCE_COOLDOWN_MS = 60_000;
/** 单轮批量携带的新邮件上限（主进程侧截断，控 prompt 体积） */
const ANNOUNCE_MAX_MAILS = 10;

/** 本地时区 YYYY-MM-DD（提炼目标日） */
const localDay = (d: Date): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const addDays = (day: string, delta: number): string => {
  const d = new Date(`${day}T00:00:00`);
  d.setDate(d.getDate() + delta);
  return localDay(d);
};

export type MailFolder = { name: string; delimiter?: string; special?: boolean };

export type MailMessageSummary = {
  uid: number;
  /** 归属目录（聚合视图跨目录合并后定位用） */
  folder: string;
  messageId: string | null;
  inReplyTo: string | null;
  threadKey: string | null;
  from: string;
  to: string;
  subject: string;
  date: string | null;
  seen: boolean;
};

export type MailListResult = {
  folder: string;
  uidvalidity: number;
  uidnext: number;
  messages: MailMessageSummary[];
};

export type MailAttachmentMeta = { filename: string; contentType: string; size: number; cid: string | null };

export type MailMessageDetail = MailMessageSummary & {
  folder: string;
  cc: string;
  html: string | null;
  text: string | null;
  attachments: MailAttachmentMeta[];
};

export type MailAttachmentContent = { filename: string; contentType: string; base64: string };

type MailConfig = {
  watchedFolders?: string[];
  /** 定时批量提炼（§4.3，默认关）：开关 + 时刻（0-23，默认 21）+ 上次成功提炼的目标日 */
  autoExtract?: boolean;
  extractHour?: number;
  lastExtractRun?: string;
};

type MailBoxCache = {
  uidvalidity: number;
  uidnext: number;
  messages: MailMessageSummary[];
  fetchedAt: number;
};

type MailCache = {
  folders?: { list: MailFolder[]; at: number };
  boxes: Record<string, MailBoxCache>;
  lastSyncAt?: number;
};

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
};

const hasCommand = (command: string): boolean => {
  const isWin = process.platform === 'win32';
  const checker = isWin ? 'where' : 'which';
  try {
    const result = spawnSync(checker, [command], {
      stdio: 'pipe',
      env: process.env,
      shell: isWin,
      timeout: 5000,
    });
    return result.status === 0;
  } catch {
    return false;
  }
};

class MailService {
  private child: ChildProcess | null = null;
  private pending = new Map<number, PendingRequest>();
  private seq = 0;
  private cache: MailCache | null = null;
  private cacheSaveTimer: NodeJS.Timeout | null = null;
  private spawnedConfigSig = '';
  private nodeCommand: string | null | undefined;
  // 定时提炼调度（§4.3）：分钟级到点检查，事件下发渲染层执行（LLM 走渲染层已配模型）
  private extractTimer: NodeJS.Timeout | null = null;
  private extractInFlight = false;
  private extractCooldownUntil = 0;
  // IDLE 新邮件监听（三期前移）：布防标记 + 同目录刷新去重 + 批量播报累积窗
  private idleArmed = false;
  private newMailBusy = new Set<string>();
  private pendingAnnounce = new Map<string, number[]>();
  private announceTimer: NodeJS.Timeout | null = null;
  private firstPendingAt = 0;
  private announceCooldownUntil = 0;

  constructor() {
    // 主进程退出（含 dev 模式重启）时同步杀掉桥子进程，防孤儿进程占着 IMAP 连接
    process.on('exit', () => {
      this.killChild();
    });
    this.startExtractScheduler();
  }

  // ---------- 配置 ----------

  private readConfig(): Record<string, string> {
    return getSkillManager().getSkillConfig(SKILL_ID).config ?? {};
  }

  private configSignature(config: Record<string, string>): string {
    const keys = ['IMAP_HOST', 'IMAP_PORT', 'IMAP_USER', 'IMAP_PASS', 'IMAP_TLS', 'IMAP_REJECT_UNAUTHORIZED'];
    return keys.map((key) => config[key] ?? '').join('\u0000');
  }

  getState(): {
    configured: boolean;
    account: string;
    watchedFolders: string[];
    lastSyncAt: number | null;
    autoExtract: boolean;
    extractHour: number;
  } {
    const config = this.readConfig();
    const stored = getStore().get(MAIL_CONFIG_KEY) as MailConfig | undefined;
    return {
      configured: Boolean(config.IMAP_HOST && config.IMAP_USER && config.IMAP_PASS),
      account: config.IMAP_USER || '',
      watchedFolders: this.getWatchedFolders(),
      lastSyncAt: this.loadCache().lastSyncAt ?? null,
      autoExtract: Boolean(stored?.autoExtract),
      extractHour: typeof stored?.extractHour === 'number' ? stored.extractHour : 21,
    };
  }

  private updateConfig(patch: Partial<MailConfig>): MailConfig {
    const store = getStore();
    const current = (store.get(MAIL_CONFIG_KEY) as MailConfig | undefined) ?? {};
    const next = { ...current, ...patch };
    store.set(MAIL_CONFIG_KEY, next);
    return next;
  }

  getWatchedFolders(): string[] {
    const config = getStore().get(MAIL_CONFIG_KEY) as MailConfig | undefined;
    const folders = config?.watchedFolders?.filter(Boolean) ?? [];
    return folders.length > 0 ? folders : ['INBOX'];
  }

  setWatchedFolders(folders: string[]): string[] {
    const normalized = [...new Set(folders.filter(Boolean))];
    const watched = normalized.length > 0 ? normalized : ['INBOX'];
    this.updateConfig({ watchedFolders: watched });
    // 关注目录变化 → 重挂 IDLE 监听（桥 startIdle 幂等：先停旧再挂新）
    if (this.idleArmed && this.child) this.sendStartIdle(this.child);
    return watched;
  }

  /** 定时提炼设置（§4.3）：开关 + 时刻（0-23 整点，默认 21:00） */
  setAutoExtract(enabled: boolean, hour: number): { autoExtract: boolean; extractHour: number } {
    const extractHour = Math.min(23, Math.max(0, Math.round(Number(hour) || 0)));
    this.updateConfig({ autoExtract: Boolean(enabled), extractHour });
    return { autoExtract: Boolean(enabled), extractHour };
  }

  // ---------- 定时批量提炼调度（§4.3：默认关；到点事件下发渲染层执行 LLM 判定） ----------

  private startExtractScheduler(): void {
    if (this.extractTimer) return;
    this.extractTimer = setInterval(() => { this.checkExtractDue(); }, 60_000);
  }

  private checkExtractDue(): void {
    try {
      this.checkExtractDueInternal();
    } catch {
      // store 未就绪等瞬态：吞掉等下个周期（分钟级 tick 不应抛未处理异常）
    }
  }

  private checkExtractDueInternal(): void {
    if (this.extractInFlight || Date.now() < this.extractCooldownUntil) return;
    const stored = getStore().get(MAIL_CONFIG_KEY) as MailConfig | undefined;
    if (!stored?.autoExtract) return;
    const config = this.readConfig();
    if (!(config.IMAP_HOST && config.IMAP_USER && config.IMAP_PASS)) return;
    const hour = typeof stored.extractHour === 'number' ? stored.extractHour : 21;
    const now = new Date();
    if (now.getHours() < hour) return; // 未到点
    const today = localDay(now);
    const yesterday = addDays(today, -1);
    // 目标日：今天未跑必跑；此前有跑批记录但昨天缺席 → 补跑前一天（错过到点场景）
    const days: string[] = [];
    if (stored.lastExtractRun !== today) days.push(today);
    if (stored.lastExtractRun && stored.lastExtractRun < yesterday) days.push(yesterday);
    if (days.length === 0) return;
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    this.extractInFlight = true;
    // 兜底超时：渲染层无响应/中途挂掉，释放并冷却，下个周期重试
    const fallback = setTimeout(() => {
      if (this.extractInFlight) {
        this.extractInFlight = false;
        this.extractCooldownUntil = Date.now() + EXTRACT_RETRY_COOLDOWN_MS;
      }
    }, 10 * 60_000);
    fallback.unref?.();
    win.webContents.send('mail:extractDue', { days });
  }

  /** 渲染层提炼结果回报：days=成功处理完的目标日（标记防重复跑），ok=false 时冷却重试 */
  reportExtract(days: string[], ok: boolean): void {
    this.extractInFlight = false;
    const valid = (Array.isArray(days) ? days : [])
      .filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();
    if (valid.length > 0) {
      const latest = valid[valid.length - 1];
      const stored = (getStore().get(MAIL_CONFIG_KEY) as MailConfig | undefined) ?? {};
      if (!stored.lastExtractRun || stored.lastExtractRun < latest) {
        this.updateConfig({ lastExtractRun: latest });
      }
    }
    if (!ok) this.extractCooldownUntil = Date.now() + EXTRACT_RETRY_COOLDOWN_MS;
  }

  // ---------- 技能目录与运行时解析 ----------

  private getBundledSkillDir(): string {
    const skillsRoot = app.isPackaged
      ? (fs.existsSync(path.resolve(process.resourcesPath, 'SKILLs'))
        ? path.resolve(process.resourcesPath, 'SKILLs')
        : path.resolve(app.getAppPath(), 'SKILLs'))
      // dev：app.getAppPath() = 仓库根（package.json 所在）。
      // 不用 __dirname 相对回溯——本文件编译在 dist-electron/libs/，层级与 skillManager 不同
      : path.join(app.getAppPath(), 'SKILLs');
    return path.join(skillsRoot, SKILL_ID);
  }

  /** 桥脚本候选目录：userData 技能目录 → ~/.claude/skills → 打包/仓库目录 */
  private skillDirCandidates(): string[] {
    return [
      path.join(getSkillManager().getSkillsRoot(), SKILL_ID),
      path.join(app.getPath('home'), '.claude', 'skills', SKILL_ID),
      this.getBundledSkillDir(),
    ];
  }

  /** 桥脚本目录：候选中首个 scripts/mail-bridge.js 与 node_modules/imap 齐备者 */
  private resolveSkillDir(): string | null {
    const ready = (dir: string): boolean =>
      fs.existsSync(path.join(dir, 'scripts', 'mail-bridge.js')) &&
      fs.existsSync(path.join(dir, 'node_modules', 'imap'));
    return this.skillDirCandidates().find(ready) ?? null;
  }

  private resolveRuntime(): { command: string; extraEnv?: Record<string, string> } {
    if (this.nodeCommand === undefined) {
      this.nodeCommand = hasCommand('node') ? 'node' : null;
    }
    if (this.nodeCommand) return { command: this.nodeCommand };
    return { command: getElectronNodeRuntimePath(), extraEnv: { ELECTRON_RUN_AS_NODE: '1' } };
  }

  // ---------- 桥进程管理 ----------

  private ensureBridge(): void {
    const alive = this.child != null && this.child.exitCode == null && !this.child.killed;
    const sig = this.configSignature(this.readConfig());
    if (alive) {
      // 设置面板保存新配置后签名变化 → 重启桥让新凭据生效
      if (!sig || sig === this.spawnedConfigSig) return;
      console.log('[mailService] config changed, restarting mail-bridge');
      this.stopBridge();
    }

    const skillDir = this.resolveSkillDir();
    if (!skillDir) {
      throw new Error(`mail-bridge.js 或技能依赖缺失，已尝试：${this.skillDirCandidates().join('；')}`);
    }
    const runtime = this.resolveRuntime();
    const config = this.readConfig();
    const child = spawn(runtime.command, [path.join(skillDir, 'scripts', 'mail-bridge.js')], {
      cwd: skillDir,
      env: { ...process.env, ...runtime.extraEnv, ...config },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.spawnedConfigSig = sig;
    // 桥重启（配置变更/崩溃拉新进程）后重挂 IDLE 监听（新 env 随 spawn 生效）
    if (this.idleArmed) this.sendStartIdle(child);

    child.once('error', (error) => {
      console.error('[mailService] mail-bridge spawn failed:', error.message);
      this.rejectAllPending(new Error(`mail-bridge 启动失败: ${error.message}`));
      if (this.child === child) this.child = null;
    });
    child.once('exit', (code) => {
      console.log(`[mailService] mail-bridge exited (code=${code})`);
      this.rejectAllPending(new Error('mail-bridge 已退出'));
      if (this.child === child) this.child = null;
    });

    if (child.stdout && child.stderr) {
      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => this.handleBridgeLine(line));
      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString().trim();
        if (text) console.log(`[mail-bridge] ${text}`);
      });
    }
  }

  private handleBridgeLine(line: string): void {
    let msg: { id?: number; ok?: boolean; data?: unknown; error?: string; event?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    // 桥上行事件（无 id 行）：目前仅 IDLE newMail
    if (typeof msg.event === 'string') {
      this.handleBridgeEvent(msg.event, msg.data);
      return;
    }
    if (typeof msg.id !== 'number') return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) {
      entry.resolve(msg.data);
    } else {
      entry.reject(new Error(msg.error || 'mail-bridge 操作失败'));
    }
  }

  /** 桥上行事件分发（无 id 的推送行） */
  private handleBridgeEvent(event: string, data: unknown): void {
    if (event !== 'newMail') return;
    const payload = data as { folder?: unknown; count?: unknown } | null;
    const folder = typeof payload?.folder === 'string' ? payload.folder : '';
    if (!folder) return;
    console.info(`[mailService] IDLE newMail event: folder=${folder} count=${payload?.count ?? '?'}`);
    void this.handleNewMail(folder);
  }

  /** IDLE 新邮件：刷新目录缓存（顺带线程自动继承）→ 差分新 uid → 通知渲染层
   *  （列表即时刷新；播报走批量累积窗，收口后一次性整批下发） */
  private async handleNewMail(folder: string): Promise<void> {
    if (this.newMailBusy.has(folder)) return; // 同目录刷新中：本轮跳过（下波 EXISTS 事件会再来）
    this.newMailBusy.add(folder);
    try {
      const before = new Set(this.loadCache().boxes[folder]?.messages.map((m) => m.uid) ?? []);
      await this.listMessages(folder);
      const newUids = this.getCachedMessages(folder)
        .filter((m) => !before.has(m.uid))
        .map((m) => m.uid)
        .sort((a, b) => b - a);
      getMainWindow()?.webContents.send('mail:newMail', { folder });
      console.info(`[mailService] newMail diff: folder=${folder} new=${newUids.length}${newUids.length ? ` uids=${newUids.join(',')}` : ''}`);
      if (newUids.length > 0) this.pushAnnounce(folder, newUids);
    } catch (error) {
      console.warn(`[mailService] newMail refresh ${folder} failed:`, error);
    } finally {
      this.newMailBusy.delete(folder);
    }
  }

  /** 播报累积：入列（按目录去重截断）并（重）排收口定时——收口点 = max(收集窗, 冷却截止)，
   *  且不晚于首封起 硬上限；每封新到达都会顺延收集窗（防突发半路收口漏信）。 */
  private pushAnnounce(folder: string, uids: number[]): void {
    const arr = this.pendingAnnounce.get(folder) ?? [];
    const merged = [...new Set([...arr, ...uids])].sort((a, b) => b - a).slice(0, ANNOUNCE_MAX_MAILS);
    this.pendingAnnounce.set(folder, merged);
    if (!this.firstPendingAt) this.firstPendingAt = Date.now();
    const at = Math.min(
      Math.max(Date.now() + ANNOUNCE_BATCH_WINDOW_MS, this.announceCooldownUntil),
      this.firstPendingAt + ANNOUNCE_BATCH_MAX_WAIT_MS,
    );
    if (this.announceTimer) clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => { this.announceTimer = null; this.flushAnnounce(); }, Math.max(0, at - Date.now()));
    this.announceTimer.unref?.();
  }

  /** 播报收口：整批（跨目录合并、总量截断）一次性下发渲染层做单次 LLM 批量摘要 */
  private flushAnnounce(): void {
    const batches: { folder: string; uids: number[] }[] = [];
    let total = 0;
    for (const [folder, uids] of this.pendingAnnounce) {
      const take = uids.slice(0, Math.max(0, ANNOUNCE_MAX_MAILS - total));
      if (take.length === 0) break;
      batches.push({ folder, uids: take });
      total += take.length;
    }
    this.pendingAnnounce.clear();
    this.firstPendingAt = 0;
    this.announceCooldownUntil = Date.now() + ANNOUNCE_COOLDOWN_MS;
    if (batches.length === 0) return;
    // 虚拟人未开：整批在源头丢弃，不下发渲染层——否则渲染层会先拉正文 + LLM 批量
    // 择要，最后播报时才被 mailAnnouncer 的同款守卫拦截，模型调用全浪费。
    if (!isAvatarEnabled()) {
      console.info(`[mailService] avatar disabled, drop announce batches: ${total} mails`);
      return;
    }
    console.info(`[mailService] announce flush → renderer: ${JSON.stringify(batches)}`);
    getMainWindow()?.webContents.send('mail:newMailAnnounce', { batches });
  }

  /** IDLE 监听布防（幂等）：已配置即拉桥并下发关注目录清单；启动时与 getState 各调一次，
   *  覆盖「开机已配置」与「运行中才配置」两条路径。 */
  maybeStartIdleWatch(): void {
    if (this.idleArmed) return;
    try {
      const config = this.readConfig();
      if (!(config.IMAP_HOST && config.IMAP_USER && config.IMAP_PASS)) return;
      this.ensureBridge();
      if (!this.child) return;
      this.idleArmed = true;
      this.sendStartIdle(this.child);
    } catch (error) {
      console.warn('[mailService] start idle watch failed:', error);
    }
  }

  /** 直发 startIdle（不经 request/超时；桥响应行无 id，handleBridgeLine 自然忽略） */
  private sendStartIdle(child: ChildProcess): void {
    try {
      child.stdin?.write(`${JSON.stringify({ op: 'startIdle', folders: this.getWatchedFolders() })}\n`);
    } catch (error) {
      console.warn('[mailService] send startIdle failed:', error);
    }
  }

  private rejectAllPending(reason: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    this.pending.clear();
  }

  private request<T>(op: string, payload: Record<string, unknown> = {}, timeoutMs = 30000): Promise<T> {
    try {
      this.ensureBridge();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const child = this.child;
    if (!child || !child.stdin || child.exitCode != null) {
      return Promise.reject(new Error('mail-bridge 不可用'));
    }
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mail-bridge ${op} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      child.stdin?.write(`${JSON.stringify({ id, op, ...payload })}\n`);
    });
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.stdin?.end();
    } catch {
      // stdin 已关闭
    }
    child.kill();
  }

  private stopBridge(): void {
    this.rejectAllPending(new Error('mail-bridge 已重启'));
    this.killChild();
  }

  stop(): void {
    if (this.extractTimer) {
      clearInterval(this.extractTimer);
      this.extractTimer = null;
    }
    if (this.announceTimer) {
      clearTimeout(this.announceTimer);
      this.announceTimer = null;
    }
    this.stopBridge();
    this.flushCache();
  }

  // ---------- 缓存 ----------

  private get cacheDir(): string {
    return path.join(app.getPath('userData'), CACHE_DIR_NAME);
  }

  private get cacheFilePath(): string {
    return path.join(this.cacheDir, CACHE_FILE_NAME);
  }

  private loadCache(): MailCache {
    if (this.cache) return this.cache;
    try {
      const raw = fs.readFileSync(this.cacheFilePath, 'utf8');
      const parsed = JSON.parse(raw) as MailCache;
      this.cache = parsed && typeof parsed.boxes === 'object' ? parsed : { boxes: {} };
    } catch {
      this.cache = { boxes: {} };
    }
    return this.cache;
  }

  private scheduleCacheSave(): void {
    if (this.cacheSaveTimer) clearTimeout(this.cacheSaveTimer);
    this.cacheSaveTimer = setTimeout(() => {
      this.cacheSaveTimer = null;
      this.flushCache();
    }, 500);
  }

  private flushCache(): void {
    if (!this.cache) return;
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      const tmpPath = `${this.cacheFilePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.cache), 'utf8');
      fs.renameSync(tmpPath, this.cacheFilePath);
    } catch (error) {
      console.warn('[mailService] failed to save mail cache:', error);
    }
  }

  // ---------- 业务操作 ----------

  getCachedFolders(): MailFolder[] {
    return this.loadCache().folders?.list ?? [];
  }

  async listFolders(): Promise<MailFolder[]> {
    const data = await this.request<{ folders: MailFolder[] }>('folders', {}, 20000);
    this.loadCache().folders = { list: data.folders, at: Date.now() };
    this.scheduleCacheSave();
    return data.folders;
  }

  getCachedMessages(folder: string): MailMessageSummary[] {
    return this.loadCache().boxes[folder]?.messages ?? [];
  }

  async listMessages(folder: string, limit = LIST_LIMIT_DEFAULT): Promise<MailListResult> {
    const fresh = await this.request<MailListResult>('list', { folder, limit }, 45000);
    const cache = this.loadCache();
    const cached = cache.boxes[folder];
    let messages: MailMessageSummary[];
    if (cached && cached.uidvalidity === fresh.uidvalidity) {
      // UIDVALIDITY 未变 → 按 uid 合并（保留缓存里更多历史头），新封覆盖旧值（seen 态等）
      const byUid = new Map<number, MailMessageSummary>(cached.messages.map((m) => [m.uid, m]));
      for (const m of fresh.messages) byUid.set(m.uid, m);
      messages = [...byUid.values()].sort((a, b) => b.uid - a.uid).slice(0, MAX_CACHED_PER_FOLDER);
    } else {
      // 目录重建（UIDVALIDITY 变更）→ 旧 uid 全部失效，整目录重拉
      messages = fresh.messages;
    }
    cache.boxes[folder] = {
      uidvalidity: fresh.uidvalidity,
      uidnext: fresh.uidnext,
      messages,
      fetchedAt: Date.now(),
    };
    cache.lastSyncAt = Date.now();
    this.scheduleCacheSave();
    // 线程自动继承：已归档线程的后续回信静默挂同一事项（失败不阻断取信）
    try { autoInherit(folder, messages); } catch (e) {
      console.warn('[Mail] autoInherit failed:', e);
    }
    return { ...fresh, messages };
  }

  async getMessage(folder: string, uid: number): Promise<MailMessageDetail> {
    return this.request<MailMessageDetail>('get', { folder, uid }, 45000);
  }

  async markSeen(folder: string, uids: number[]): Promise<void> {
    await this.request<{ folder: string; uids: number[] }>('seen', { folder, uids }, 20000);
    const box = this.loadCache().boxes[folder];
    if (box) {
      const uidSet = new Set(uids);
      for (const m of box.messages) {
        if (uidSet.has(m.uid)) m.seen = true;
      }
      this.scheduleCacheSave();
    }
  }

  async getAttachment(folder: string, uid: number, filename: string): Promise<MailAttachmentContent> {
    return this.request<MailAttachmentContent>('attachment', { folder, uid, filename }, 60000);
  }

  /** 手动 ⟳：刷新目录列表 + 全部关注目录的邮件列表 */
  async sync(): Promise<{ folders: MailFolder[]; watched: MailListResult[] }> {
    const folders = await this.listFolders();
    const watched = this.getWatchedFolders();
    const results: MailListResult[] = [];
    for (const folder of watched) {
      try {
        results.push(await this.listMessages(folder));
      } catch (error) {
        console.warn(`[mailService] sync folder ${folder} failed:`, error);
      }
    }
    return { folders, watched: results };
  }
}

export const mailService = new MailService();
