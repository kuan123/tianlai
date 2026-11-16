#!/usr/bin/env node

/**
 * 常驻邮箱桥子进程（mailService 拉起，JSON 行协议 over stdin/stdout）：
 *   请求: {"id":1,"op":"ping"|"folders"|"list"|"get"|"seen"|"attachment"|"startIdle"|"stopIdle", ...}\n
 *   响应: {"id":1,"ok":true,"data":...} | {"id":1,"ok":false,"error":"..."}\n
 *   事件: {"event":"newMail","data":{"folder":"INBOX","count":1}}\n（无 id，服务端推送）
 * 配置全部来自注入的 IMAP_* 环境变量（主进程读技能 .env 后注入，本脚本不读盘），
 * 与 imap.js 同源约定。连接模式与 imap.js 保持一致（含 163/NetEase 系 IMAP ID 兼容）。
 * 单条 IMAP 连接串行复用（openBox 切目录，ro/rw 模式切换经 closeBox），失败置空下次自愈重连。
 * 新邮件监听走独立 IDLE 连接池（每关注目录一条只读连接，与主连接互不干扰）。
 * 诊断日志一律走 stderr（stdout 只出协议行）。
 */

const Imap = require('imap');
const { simpleParser } = require('mailparser');
const readline = require('readline');

const IMAP_ID = {
  name: 'tianlai-mail-bridge',
  version: '1.0.0',
  vendor: 'tianlai',
  'support-email': 'tianlai@tianlai.com'
};

function createImapConfig() {
  return {
    user: process.env.IMAP_USER,
    password: process.env.IMAP_PASS,
    host: process.env.IMAP_HOST || '127.0.0.1',
    port: parseInt(process.env.IMAP_PORT) || 993,
    tls: process.env.IMAP_TLS !== 'false',
    tlsOptions: { rejectUnauthorized: process.env.IMAP_REJECT_UNAUTHORIZED !== 'false' },
    connTimeout: 15000,
    authTimeout: 15000,
    keepalive: { interval: 30000, idleInterval: 60000, forceNoop: true },
  };
}

// --- 连接管理：懒连接 + 断线置空自愈 ---
let conn = null;
let connecting = null;
let openFolder = null;   // 当前已打开目录
let openReadOnly = true; // 当前目录打开模式
let openBoxInfo = null;  // 当前目录元数据（uidvalidity/uidnext）

function connect() {
  if (conn) return Promise.resolve(conn);
  if (connecting) return connecting;
  const config = createImapConfig();
  if (!config.user || !config.password) {
    return Promise.reject(new Error('Missing IMAP_USER or IMAP_PASS environment variables'));
  }
  connecting = new Promise((resolve, reject) => {
    const imap = new Imap(config);
    const failOnce = (err) => {
      connecting = null;
      reject(new Error(`IMAP connection failed: ${err.message}`));
    };
    imap.once('ready', () => {
      conn = imap;
      // IMAP ID（NetEase 系兼容，同 imap.js）
      if (typeof imap.id === 'function') {
        imap.id(IMAP_ID, () => { connecting = null; resolve(imap); });
      } else {
        connecting = null; resolve(imap);
      }
    });
    imap.once('error', (err) => {
      console.error(`[mail-bridge] connection error: ${err.message}`);
      if (connecting) { failOnce(err); return; }
      teardown();
    });
    imap.once('end', () => { if (!connecting) teardown(); });
    imap.once('close', () => { if (!connecting) teardown(); });
    imap.connect();
  });
  return connecting;
}

function teardown() {
  conn = null; connecting = null; openFolder = null; openBoxInfo = null;
}

function endConn() {
  if (conn) { try { conn.end(); } catch { /* already dead */ } }
  teardown();
}

// --- IDLE 监听连接池（新邮件提醒）：每关注目录一条只读连接 ---
// node-imap 在目录打开后由 keepalive 自动走 IDLE（服务端支持且未 forceNoop），
// EXISTS 增长触发 'mail' 事件（服务器推送，非轮询）。单连接同时只能 IDLE 一个目录，
// 故每目录一条连接；与上方主连接完全独立（互不抢 openBox 状态）。
const MAX_WATCH = 3; // 连接数护栏（服务端多连接限额友好，超出部分不监听）
const WATCH_RETRY_BASE_MS = 5000;
const WATCH_RETRY_MAX_MS = 60000;

const watchers = new Map(); // folder -> { conn, retryTimer, stopped, retryDelay }
let watchEpoch = 0; // 换防代际：startIdle/stopIdle 重建时递增，未决的重连定时器据此作废

function emitEvent(event, data) {
  process.stdout.write(`${JSON.stringify({ event, data })}\n`);
}

function stopWatcher(folder) {
  const w = watchers.get(folder);
  if (!w) return;
  w.stopped = true;
  if (w.retryTimer) { clearTimeout(w.retryTimer); w.retryTimer = null; }
  watchers.delete(folder);
  try { w.conn.end(); } catch { /* already dead */ }
}

function connectWatcher(folder) {
  if (watchers.has(folder)) return;
  const epoch = watchEpoch;
  const w = { conn: null, retryTimer: null, stopped: false, armed: false, retryDelay: WATCH_RETRY_BASE_MS };
  watchers.set(folder, w);
  const config = createImapConfig();
  config.keepalive = { interval: 30000, idleInterval: 600000, forceNoop: false }; // IDLE 每 10min 重挂
  const imap = new Imap(config);
  w.conn = imap;
  const reconnect = (reason) => {
    if (w.stopped || w.retryTimer) return;
    w.stopped = true; // 旧连接对象作废（end/close 双事件只处理第一个）
    if (watchers.get(folder) === w) watchers.delete(folder);
    w.retryTimer = setTimeout(() => {
      w.retryTimer = null;
      if (epoch !== watchEpoch) return; // 已整体换防/停止：不复活
      connectWatcher(folder);
    }, w.retryDelay);
    w.retryDelay = Math.min(WATCH_RETRY_MAX_MS, w.retryDelay * 2);
    console.error(`[mail-bridge] idle watcher ${folder} down (${reason}), retry in ${w.retryDelay / 1000}s`);
  };
  imap.once('ready', () => {
    if (w.stopped) { imap.end(); return; }
    w.retryDelay = WATCH_RETRY_BASE_MS; // 连上即重置退避
    imap.openBox(folder, true, (err) => { // 只读打开：不改标记，seen 操作仍走主连接
      if (w.stopped) { imap.end(); return; }
      if (err) {
        console.error(`[mail-bridge] idle watcher openBox ${folder} failed: ${err.message}`);
        imap.end(); // 触发 close → 退避重连（目录被改名等永久失败则按上限周期空转重试）
        return;
      }
      w.armed = true; // 初始 EXISTS（目录全量 total）在回调前已消化，此后才是真推送
      console.error(`[mail-bridge] idle watching ${folder}`);
    });
  });
  imap.on('mail', (n) => { // EXISTS 增长（IDLE 期间服务器推送；count 为本次新增数）
    if (w.stopped || !w.armed) return; // openBox 回调前的是初始同步噪音
    emitEvent('newMail', { folder, count: typeof n === 'number' && n > 0 ? n : 1 });
  });
  imap.once('error', (err) => {
    if (!w.stopped) console.error(`[mail-bridge] idle watcher ${folder} error: ${err.message}`);
  });
  imap.once('end', () => reconnect('end'));
  imap.once('close', () => reconnect('close'));
  imap.connect();
}

// 切目录（模式不同先 closeBox 重开；readOnly 打开不可改标记，seen 操作走 rw），
// 返回 {imap, box}——box 为 openBox 回调给的目录元数据（uidvalidity/uidnext），不摸私有字段
function ensureBox(folder, readOnly) {
  return connect().then((imap) => {
    if (openFolder === folder && openReadOnly === readOnly && openBoxInfo) {
      return { imap, box: openBoxInfo };
    }
    const doOpen = () => new Promise((resolve, reject) => {
      imap.openBox(folder, readOnly, (err, box) => (err ? reject(err) : resolve(box)));
    }).then((box) => {
      openFolder = folder; openReadOnly = readOnly; openBoxInfo = box;
      return { imap, box };
    });
    if (openFolder == null) return doOpen();
    return new Promise((resolve, reject) => {
      imap.closeBox(false, (err) => (err ? reject(err) : resolve()));
    }).then(() => doOpen());
  });
}

// 取信（同 imap.js searchMessages 的单 part 收集简化版：body 流拼接为一个字符串）
function fetchMessages(imap, criteria, fetchOptions) {
  return new Promise((resolve, reject) => {
    imap.search(criteria, (err, results) => {
      if (err) { reject(err); return; }
      if (!results || results.length === 0) { resolve([]); return; }
      const fetcher = imap.fetch(results, fetchOptions);
      const messages = [];
      fetcher.on('message', (msg) => {
        const parts = [];
        let attributes = null;
        msg.on('body', (stream) => {
          let buffer = '';
          stream.on('data', (chunk) => { buffer += chunk.toString('utf8'); });
          stream.once('end', () => { parts.push(buffer); });
        });
        msg.once('attributes', (attrs) => { attributes = attrs; });
        msg.once('end', () => {
          if (attributes) messages.push({ raw: parts.join(''), attributes });
        });
      });
      fetcher.once('error', reject);
      fetcher.once('end', () => { resolve(messages); });
    });
  });
}

// Message-ID 归一（去 <>、小写、去空白）
function normalizeMsgId(id) {
  return String(id || '').replace(/[<>]/g, '').trim().toLowerCase() || null;
}

// 线程根：References[0]（RFC 顺序最老）> In-Reply-To > 自身
function threadKeyOf(messageId, inReplyTo, references) {
  const refs = String(references || '').split(/\s+/).map((s) => normalizeMsgId(s)).filter(Boolean);
  return normalizeMsgId(inReplyTo) && !refs.length ? normalizeMsgId(inReplyTo)
    : (refs[0] || normalizeMsgId(inReplyTo) || normalizeMsgId(messageId));
}

const dateToLocalIso = (d) => {
  if (!d) return null;
  try {
    const pad = (n) => String(n).padStart(2, '0');
    const tz = -d.getTimezoneOffset();
    const sign = tz >= 0 ? '+' : '-';
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
      + `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      + `${sign}${pad(Math.floor(Math.abs(tz) / 60))}:${pad(Math.abs(tz) % 60)}`;
  } catch { return null; }
};

// --- 操作实现 ---

async function opPing() {
  return { pong: true, connected: !!conn };
}

async function opFolders() {
  const imap = await connect();
  return new Promise((resolve, reject) => {
    imap.getBoxes((err, boxes) => {
      if (err) { reject(err); return; }
      const out = [];
      const walk = (tree, prefix) => {
        for (const [name, info] of Object.entries(tree || {})) {
          if (name === '[Gmail]') continue; // Gmail 系统根目录只做容器
          const full = prefix ? `${prefix}${info.delimiter}${name}` : name;
          out.push({ name: full, delimiter: info.delimiter, special: !!(info.children && Object.keys(info.children).length) });
          if (info.children) walk(info.children, full);
        }
      };
      walk(boxes, '');
      resolve({ folders: out });
    });
  });
}

async function opList(payload) {
  const folder = String(payload.folder || 'INBOX');
  const limit = Math.min(100, Math.max(10, parseInt(payload.limit) || 50));
  const { imap, box } = await ensureBox(folder, true);
  // 箱顶定位：UID SEARCH *（RFC 语义=现存最大 uid，单命令轻量）。
  // 不用 box.uidnext——Coremail 的 EXAMINE 响应不带该值（实测恒 0），
  // 直接全量 `1:*` 拉会被服务端「Max line count」保护拒掉。
  const top = await new Promise((resolve, reject) => {
    imap.search([['UID', '*']], (err, results) => (err ? reject(err) : resolve(results || [])));
  });
  if (top.length === 0) {
    return { folder, uidvalidity: box.uidvalidity || 0, uidnext: 1, messages: [] };
  }
  const lastUid = top[top.length - 1];
  const startUid = Math.max(1, lastUid - limit - 20); // 宽取补删除空洞
  const rows = await fetchMessages(imap, [['UID', `${startUid}:${lastUid}`]], {
    bodies: ['HEADER'],
    markSeen: false,
  });
  const messages = [];
  for (const row of rows) {
    const uid = row.attributes.uid;
    if (!uid) continue;
    let head = {};
    try { head = await simpleParser(row.raw); } catch { /* 坏头容忍：留空字段 */ }
    messages.push({
      uid,
      folder,
      messageId: normalizeMsgId(head.messageId),
      inReplyTo: normalizeMsgId(head.inReplyTo),
      threadKey: threadKeyOf(head.messageId, head.inReplyTo, head.references),
      from: head.from?.text || '',
      to: head.to?.text || '',
      subject: head.subject || '',
      date: dateToLocalIso(head.date),
      seen: Array.isArray(row.attributes.flags) || row.attributes.flags
        ? !!(row.attributes.flags && row.attributes.flags.includes('\\Seen'))
        : false,
    });
  }
  messages.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return {
    folder,
    uidvalidity: box.uidvalidity || 0,
    uidnext: lastUid + 1, // 合成游标（box.uidnext 在 Coremail 上不可用）
    messages: messages.slice(0, limit),
  };
}

async function opGet(payload) {
  const folder = String(payload.folder || 'INBOX');
  const uid = parseInt(payload.uid);
  if (!uid) throw new Error('uid required');
  const { imap } = await ensureBox(folder, true);
  const rows = await fetchMessages(imap, [['UID', uid]], { bodies: [''], markSeen: false });
  if (!rows.length) throw new Error(`Message UID ${uid} not found in ${folder}`);
  const parsed = await simpleParser(rows[0].raw);
  return {
    uid,
    folder,
    messageId: normalizeMsgId(parsed.messageId),
    inReplyTo: normalizeMsgId(parsed.inReplyTo),
    threadKey: threadKeyOf(parsed.messageId, parsed.inReplyTo, parsed.references),
    from: parsed.from?.text || '',
    to: parsed.to?.text || '',
    cc: parsed.cc?.text || '',
    subject: parsed.subject || '',
    date: dateToLocalIso(parsed.date),
    html: parsed.html || null,
    text: parsed.text || null,
    seen: !!(rows[0].attributes.flags && rows[0].attributes.flags.includes('\\Seen')),
    attachments: (parsed.attachments || []).map((a) => ({
      filename: a.filename || 'attachment',
      contentType: a.contentType || 'application/octet-stream',
      size: a.size || 0,
      cid: a.cid || null,
    })),
  };
}

async function opSeen(payload) {
  const folder = String(payload.folder || 'INBOX');
  const uids = Array.isArray(payload.uids) ? payload.uids.map(Number).filter(Boolean) : [];
  if (!uids.length) throw new Error('uids required');
  const { imap } = await ensureBox(folder, false); // 标记须读写模式
  return new Promise((resolve, reject) => {
    imap.addFlags(uids, '\\Seen', (err) => {
      if (err) reject(err);
      else {
        // 成功也落日志：已读同步问题排查时，main.log 里能看到 seen 是否到达桥层
        console.error(`[mail-bridge] seen ok: folder=${folder} uids=${uids.join(',')}`);
        resolve({ folder, uids });
      }
    });
  });
}

// 取单个附件 base64（详情页「另存」用：按文件名匹配，重取整封后内存提取）
async function opAttachment(payload) {
  const folder = String(payload.folder || 'INBOX');
  const uid = parseInt(payload.uid);
  const filename = String(payload.filename || '');
  if (!uid || !filename) throw new Error('uid and filename required');
  const { imap } = await ensureBox(folder, true);
  const rows = await fetchMessages(imap, [['UID', uid]], { bodies: [''], markSeen: false });
  if (!rows.length) throw new Error(`Message UID ${uid} not found in ${folder}`);
  const parsed = await simpleParser(rows[0].raw);
  const found = (parsed.attachments || []).find((a) => (a.filename || '') === filename);
  if (!found || !found.content) throw new Error(`Attachment not found: ${filename}`);
  return {
    filename: found.filename || filename,
    contentType: found.contentType || 'application/octet-stream',
    base64: found.content.toString('base64'),
  };
}

const OPS = {
  ping: opPing,
  folders: opFolders,
  list: opList,
  get: opGet,
  seen: opSeen,
  attachment: opAttachment,
  startIdle: opStartIdle,
  stopIdle: opStopIdle,
};

// --- IDLE 监听操作 ---

// 挂/重挂关注目录监听（幂等：先停未在清单中的旧监听再补新的）
async function opStartIdle(payload) {
  const folders = [...new Set((Array.isArray(payload.folders) ? payload.folders : []).map(String).filter(Boolean))];
  watchEpoch += 1; // 作废所有未决重连定时器
  for (const f of [...watchers.keys()]) {
    if (!folders.includes(f)) stopWatcher(f);
  }
  const chosen = folders.slice(0, MAX_WATCH);
  if (folders.length > MAX_WATCH) {
    console.error(`[mail-bridge] startIdle: only watching first ${MAX_WATCH} of ${folders.length} folders`);
  }
  for (const f of chosen) connectWatcher(f);
  return { watching: chosen };
}

async function opStopIdle() {
  watchEpoch += 1;
  for (const f of [...watchers.keys()]) stopWatcher(f);
  return { watching: [] };
}

// --- 串行队列 + 行协议 ---
let queue = Promise.resolve();
function serialize(task) {
  const run = queue.then(task, task);
  queue = run.then(() => undefined, () => undefined);
  return run;
}

function respond(line) {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try { req = JSON.parse(trimmed); } catch {
    respond({ id: null, ok: false, error: `bad request line: ${trimmed.slice(0, 80)}` });
    return;
  }
  const handler = OPS[req.op];
  if (!handler) {
    respond({ id: req.id ?? null, ok: false, error: `unknown op: ${req.op}` });
    return;
  }
  serialize(() => handler(req)
    .then((data) => respond({ id: req.id, ok: true, data }))
    .catch((err) => {
      // 连接级失败置空，下次操作自动重连
      teardown();
      console.error(`[mail-bridge] op ${req.op} failed: ${err && err.stack ? err.stack : err}`);
      respond({ id: req.id, ok: false, error: err.message || String(err) });
    }));
});

// 父进程关闭 stdin（mailService 退出/重启）→ 干净收尾
rl.on('close', () => {
  try { endConn(); } catch { /* noop */ }
  for (const f of [...watchers.keys()]) stopWatcher(f);
  process.exit(0);
});

console.error('[mail-bridge] ready');
