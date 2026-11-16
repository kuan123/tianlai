// 邮件定时批量提炼（二期 §4.3，默认关）：主进程调度到点（mail:extractDue 事件）
// → 本服务对目标日（今天 / 错过补跑的前一天）的全部关注目录邮件跑一次 LLM 批量判定：
// 归入现有活跃事项 / 新建 / 忽略。线程聚合先生效（同 threadKey 只判一次、整串归档）；
// 已归档（含自动继承）的线程跳过；当天已手工归档的邮件自然被跳过。
// LLM 走邮件域通道（llmChatMail：优先「小模型」，禁思考、60s 兜底）。
import { apiService } from './api';
import { llmChatMail } from './matterService';
import type { MailArchiveInput, MailMessageSummary, MatterListItem } from '../types/electron';

/** 单次提炼的线程组上限（成本护栏：超出部分留待手工） */
const MAX_GROUPS = 20;
/** 判定输入正文截断（字符） */
const BODY_SNIPPET = 600;
/** 活跃事项口径：14 天内更新过；提示词里最多带 30 个 */
const ACTIVE_MATTER_DAYS = 14;
const MAX_MATTERS_IN_PROMPT = 30;

interface ThreadGroup {
  key: string;
  messages: MailMessageSummary[]; // 目标日内、未归档
  representative: MailMessageSummary; // 最新一封（判定输入）
}

let running = false;

const parseJson = <T>(content: string): T | null => {
  if (!content) return null;
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(content.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
};

const dayOfIso = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** 收集目标日的待判定线程组（关注目录合并、Message-ID 去重、threadKey 分组、跳过已归档） */
const collectGroups = async (day: string): Promise<ThreadGroup[]> => {
  const state = await window.electron.mail.getState();
  if (!state.success || !state.state?.configured) return [];
  const watched = state.state.watchedFolders;

  // 拉列表（顺带触发主进程线程自动继承 + 缓存更新）；失败即中止当日（防空跑标完成）
  const merged = new Map<string, MailMessageSummary>();
  for (const folder of watched) {
    const r = await window.electron.mail.listMessages(folder);
    if (!r.success) throw new Error(r.error || `list ${folder} failed`);
    for (const m of r.result?.messages ?? []) {
      merged.set(m.messageId || `${m.folder}:${m.uid}`, m);
    }
  }

  // 归档索引：已归档键 + 已归档线程（整串跳过）
  const idx = await window.electron.mail.getArchiveIndex();
  const archivedKeys = new Set<string>();
  const archivedThreads = new Set<string>();
  for (const e of idx.entries ?? []) {
    if (e.matterId) {
      archivedKeys.add(e.id);
      if (e.threadKey) archivedThreads.add(e.threadKey);
    }
  }

  const byThread = new Map<string, MailMessageSummary[]>();
  for (const m of merged.values()) {
    if (dayOfIso(m.date) !== day) continue;
    const key = `${m.folder}:${m.uid}`;
    if (archivedKeys.has(key)) continue; // 当天已手工归档 → 跳过
    const thread = m.threadKey || m.messageId || key;
    if (archivedThreads.has(thread)) continue; // 线程已有归属（含自动继承）→ 整串跳过
    const arr = byThread.get(thread) ?? [];
    arr.push(m);
    byThread.set(thread, arr);
  }

  return [...byThread.entries()].map(([key, msgs]) => ({
    key,
    messages: msgs,
    // 判定输入取最新一封（线程语义下最有代表性）
    representative: msgs.reduce((a, b) => ((b.date || '') > (a.date || '') ? b : a)),
  }));
};

/** LLM 批量判定：逐组给 existing/new/ignore（同主题多组给同名/同 id，代码侧按名合并） */
const judgeGroups = async (
  groups: ThreadGroup[],
  bodies: Map<string, string>, // group key → representative 正文截断
  matters: MatterListItem[],
): Promise<{ g: number; action: 'existing' | 'new' | 'ignore'; matterId?: string; name?: string; summary?: string }[] | null> => {
  const mailLines = groups.map((g, i) => {
    const m = g.representative;
    return [
      `# 第${i}封`,
      `主题：${m.subject || '（无主题）'}`,
      `发件人：${m.from || '（未知）'}`,
      `正文：${bodies.get(g.key) || '（无正文）'}`,
    ].join('\n');
  }).join('\n\n');
  const matterLines = matters.map((m) => `- ${m.id}｜${m.name}${m.summary ? `｜${m.summary}` : ''}`).join('\n');
  const prompt = [
    '你是个人助手「天籁」的事项整理助手。事项 = 用户工作/生活中持续的主题容器，下面是同一天的多封邮件。',
    '请逐封判定它属于：A 归入某个现有事项（给 matterId）/ B 新建事项（给事项名）/ C 忽略（通知、验证码、营销、垃圾等无持续主题）。',
    '判据：邮件主题是否与该事项持续相关；不确定时倾向忽略。',
    '重要——同主题必须合并：属于同一主题的多封邮件必须归到同一个事项：能对上现有事项就给同一个 matterId；都要新建时给完全相同的事项名（名字一样才会合并成一个事项），严禁同一主题拆成多个不同名字的新事项。',
    '事项名要概括持续主题（如「虚拟人播报测试」），不要复述单封邮件的内容。',
    '',
    '现有活跃事项清单（格式：id｜名称｜摘要）：',
    matterLines || '（无）',
    '',
    '待判定邮件：',
    mailLines,
    '',
    '只输出 JSON：{"results":[{"g":0,"action":"existing|new|ignore","matterId":"现有事项id","name":"新事项名","summary":"新事项一句话摘要"}]}',
    '要求：g 为邮件序号，每组一项；action=new 时给 name（不超过 16 字）和 summary（不超过 30 字）；action=existing 时 matterId 必须取自上述清单。',
  ].join('\n');
  const parsed = parseJson<{ results: { g?: number; action?: string; matterId?: string; name?: string; summary?: string }[] }>(await llmChatMail(prompt));
  if (!parsed || !Array.isArray(parsed.results)) return null;
  const matterIds = new Set(matters.map((m) => m.id));
  return parsed.results
    .filter((r) => typeof r.g === 'number' && r.g >= 0 && r.g < groups.length)
    .map((r) => ({
      g: r.g as number,
      action: r.action === 'existing' || r.action === 'new' ? r.action : 'ignore',
      matterId: r.action === 'existing' && typeof r.matterId === 'string' && matterIds.has(r.matterId) ? r.matterId : undefined,
      name: typeof r.name === 'string' ? r.name.trim().slice(0, 32) : undefined,
      summary: typeof r.summary === 'string' ? r.summary.trim().slice(0, 120) : undefined,
    }));
};

/** 跑一个目标日的提炼；返回是否完整跑完（忽略判定也算完成；LLM 失败算未完成） */
const runForDay = async (day: string): Promise<boolean> => {
  const groups = await collectGroups(day);
  if (groups.length === 0) return true; // 无待判定（全部已归档/空）也算完成
  // 成本护栏：按线程最新时间倒序取前 MAX_GROUPS 组
  groups.sort((a, b) => (b.representative.date || '').localeCompare(a.representative.date || ''));
  const selected = groups.slice(0, MAX_GROUPS);

  // 现有活跃事项（14 天内更新且未完结；最多 30 个）——已完结事项不进提炼候选与同名兜底
  //（完结=封版不再接收新邮件，同主题再来的邮件会另建新事项）
  const all = await window.electron.matter.list();
  const cut = Date.now() - ACTIVE_MATTER_DAYS * 86_400_000;
  const active = (Array.isArray(all) ? all : [])
    .filter((m) => m.updatedAt >= cut && !m.completedAt)
    .slice(0, MAX_MATTERS_IN_PROMPT);

  // 判定正文：仅取各组代表邮件（组内其余封免拉正文）
  const bodies = new Map<string, string>();
  await Promise.all(selected.map(async (g) => {
    const m = g.representative;
    try {
      const r = await window.electron.mail.getMessage(m.folder, m.uid);
      const text = (r.message?.text || '').replace(/\s+/g, ' ').trim();
      bodies.set(g.key, text.slice(0, BODY_SNIPPET));
    } catch {
      bodies.set(g.key, ''); // 正文拉取失败 → 凭主题判定
    }
  }));

  const verdicts = await judgeGroups(selected, bodies, active);
  if (!verdicts) return false; // LLM 解析失败 → 未完成，主进程冷却重试

  const snippetOf = (key: string): string => bodies.get(key) ?? '';
  const toInput = (m: MailMessageSummary, snippet: string): MailArchiveInput => ({
    folder: m.folder, uid: m.uid, messageId: m.messageId, threadKey: m.threadKey,
    subject: m.subject, from: m.from, date: m.date, snippet,
  });

  // 新建去重（代码侧确定性合并，不依赖模型命名完全一致）：
  // ① 与现有活跃事项同名 → 直接归入该事项；② 同批同名 → 只建一个事项、全部组归入。
  // 防止「同主题多封邮件裂成 N 个同名/近名事项」（实测 5 封测试信建了 5 个同名事项）。
  const createdByName = new Map<string, string>(); // 本批已建：name → matterId
  const existingByName = new Map(active.map((m) => [m.name.trim(), m.id]));

  for (const v of verdicts) {
    const group = selected[v.g];
    if (!group) continue;
    if (v.action === 'existing' && v.matterId) {
      await window.electron.mail.archive(group.messages.map((m) => toInput(m, '')), v.matterId);
    } else if (v.action === 'new' && v.name) {
      const nameKey = v.name;
      let matterId = createdByName.get(nameKey) ?? existingByName.get(nameKey);
      if (!matterId) {
        const created = await window.electron.matter.create(v.name, v.summary || '');
        if (!created?.id) continue; // 建失败跳过该组（下次提炼重判）
        matterId = created.id;
        createdByName.set(nameKey, matterId);
      }
      const rep = group.representative;
      await window.electron.mail.archive(
        group.messages.map((m) => toInput(
          m,
          m.folder === rep.folder && m.uid === rep.uid ? snippetOf(group.key) : '',
        )),
        matterId,
      );
    }
    // ignore → 静默丢弃（当天已跑标记防重复判定）
  }
  return true;
};

/**
 * 定时提炼入口（主进程 mail:extractDue 事件 → App 分发）。
 * 返回 [成功的目标日列表, 是否全部完成]；days 含义见 mail:reportExtract。
 */
export const runMailExtraction = async (days: string[]): Promise<{ done: string[]; allOk: boolean }> => {
  if (running) return { done: [], allOk: false }; // 防重入（同一渲染层重复事件）
  running = true;
  const done: string[] = [];
  let allOk = true;
  try {
    // LLM 未配置：整体未完成（保持待跑，配置后次日继续）——不标记任何目标日
    if (!apiService.isLlmConfigured()) return { done: [], allOk: false };
    for (const day of days) { // 旧日期在前（补跑昨天 → 今天）
      try {
        if (await runForDay(day)) done.push(day);
        else allOk = false;
      } catch (e) {
        console.error('[MailExtract] day failed:', day, e);
        allOk = false;
      }
    }
  } finally {
    running = false;
  }
  return { done, allOk };
};
