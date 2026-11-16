// 周报服务：把时间范围内的碎片（语音/会议转写 + 文本便签）与事项总结交给 LLM，
// 生成可提交的周报草稿（Markdown）。
// 适配 tianlai：无 ChatCancelToken，超时走 cancelOngoingRequest（同 voiceInputService 改写超时模式）。
import { apiService } from './api';
import { parseAnalysis } from './matterService';
import { i18nService } from './i18n';
import type { MatterListItem, VoiceHistoryRecord } from '../types/electron';

/** 素材总字符上限（超出保留最近部分——尾部是最新记录） */
const CORPUS_MAX_CHARS = 24_000;
/** 周报 LLM 超时（素材比单事项总结大，放宽到 120s） */
const REPORT_TIMEOUT_MS = 120_000;

export type ReportRangeKey = 'thisWeek' | 'lastWeek' | 'custom';

/** 自定义范围：'YYYY-MM-DD' 起止（含止日当天，end 为止日次日 00:00） */
export interface CustomRange {
  from: string;
  to: string;
}

export interface ReportRange {
  key: ReportRangeKey;
  start: number;
  end: number;
  /** 展示用：'MM-DD ~ MM-DD' */
  label: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const mdOf = (ts: number) => {
  const d = new Date(ts);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const hmOf = (ts: number) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** 本周一 00:00（本地时区） */
const mondayOf = (d: Date): number => {
  const day = (d.getDay() + 6) % 7; // 周一=0
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
  return monday.getTime();
};

/** 'YYYY-MM-DD'（本地时区）→ 该日 0 点时间戳 */
const parseDateKey = (dateKey: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return null;
  const ts = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isFinite(ts) ? ts : null;
};

export const getReportRange = (key: ReportRangeKey, custom?: CustomRange): ReportRange => {
  const now = new Date();
  const thisMonday = mondayOf(now);
  if (key === 'thisWeek') {
    return { key, start: thisMonday, end: now.getTime(), label: `${mdOf(thisMonday)} ~ ${mdOf(now.getTime())}` };
  }
  if (key === 'custom') {
    const from = custom ? parseDateKey(custom.from) : null;
    const to = custom ? parseDateKey(custom.to) : null;
    // 非法自定义日期兜底为本周（Modal 层已做起<=止校验，此处防御）
    if (from !== null && to !== null && to >= from) {
      return { key, start: from, end: to + 86_400_000, label: `${custom!.from} ~ ${custom!.to}` };
    }
    return { key, start: thisMonday, end: now.getTime(), label: `${mdOf(thisMonday)} ~ ${mdOf(now.getTime())}` };
  }
  const lastMonday = thisMonday - 7 * 86_400_000;
  return { key, start: lastMonday, end: thisMonday, label: `${mdOf(lastMonday)} ~ ${mdOf(thisMonday)}` };
};

/** 记录类型标记：便签 / 会议 / 语音（会议转写文本带 meeting: 前缀，meetingService 约定） */
const recordKind = (r: VoiceHistoryRecord, zh: boolean): string => {
  if (r.asrModel === 'text-note') return zh ? '便签' : 'note';
  if (r.text.startsWith('meeting:')) return zh ? '会议' : 'meeting';
  return zh ? '语音' : 'voice';
};

/** 单条素材行：MM-DD HH:mm [类型] 文本 */
const fmtRecord = (r: VoiceHistoryRecord, zh: boolean): string =>
  `${mdOf(r.startedAt)} ${hmOf(r.startedAt)} [${recordKind(r, zh)}] ${r.text.replace(/\s+/g, ' ').trim()}`;

/** 事项素材块：名称 + 摘要 + 四区块要点（仅范围内活跃的事项） */
const fmtMatter = (m: MatterListItem, zh: boolean): string => {
  const parts = [zh ? `「${m.name}」${m.summary}` : `"${m.name}" ${m.summary}`];
  const analysis = parseAnalysis(m.analysis);
  if (analysis) {
    const sections: [string, string[]][] = [
      [zh ? '议题' : 'topics', analysis.issues],
      [zh ? '要点' : 'points', analysis.points],
      [zh ? '决议' : 'decisions', analysis.decisions],
      [zh ? '未决' : 'open', analysis.openQuestions],
    ];
    for (const [label, items] of sections) {
      if (items.length > 0) parts.push(`${label}: ${items.join('；')}`);
    }
  }
  return `- ${parts.join(' | ')}`;
};

export interface WeeklyReportSource {
  records: VoiceHistoryRecord[];
  matters: MatterListItem[];
  /** 范围内出现过的记录所属事项 id（活跃事项判定） */
  activeMatterIds: Set<string>;
}

export const collectSource = async (range: ReportRange): Promise<WeeklyReportSource> => {
  const [records, matters] = await Promise.all([
    window.electron.history.getRange(range.start, range.end),
    window.electron.matter.list(),
  ]);
  const activeMatterIds = new Set<string>();
  for (const r of records) if (r.matterId) activeMatterIds.add(r.matterId);
  return { records, matters, activeMatterIds };
};

const buildPrompt = (range: ReportRange, source: WeeklyReportSource, zh: boolean, template?: string): string => {
  const activeMatters = source.matters.filter((m) => source.activeMatterIds.has(m.id));
  let corpus = source.records.map((r) => fmtRecord(r, zh)).join('\n');
  if (corpus.length > CORPUS_MAX_CHARS) corpus = corpus.slice(corpus.length - CORPUS_MAX_CHARS);

  // 输出结构：非空自定义模板优先（严格按模板章节标题与顺序），否则内置四段结构
  const tpl = (template ?? '').trim();
  const zhStructure = tpl
    ? [
      '请严格按以下输出模板的章节标题与顺序整理周报（只输出 Markdown 正文，模板行原样保留为标题；无对应素材的章节写「（无）」）：',
      tpl,
    ]
    : [
      '请把素材整理成一份可直接提交的周报，只输出 Markdown 正文：',
      '## 本周工作 —— 按事项分组（### 事项名），合并同类碎片、每事项 1-3 条',
      '## 关键进展与决议',
      '## 待跟进事项 —— 含素材中的未决问题与待办线索',
      '## 下周计划建议 —— 最多3条，仅基于素材推断；无素材依据则写「（无，待补充）」',
    ];
  const enStructure = tpl
    ? [
      'Write a submittable weekly report in Markdown (body only), strictly following the section headings and order of the output template below; keep template lines as headings and write "(none)" for sections with no supporting fragments:',
      tpl,
    ]
    : [
      'Write a submittable weekly report in Markdown (output body only):',
      '## Work This Week — grouped by matter (### matter name), merge similar fragments, 1-3 bullets each',
      '## Key Progress & Decisions',
      '## Follow-ups — include open questions / to-do leads found in the fragments',
      '## Plan for Next Week — at most 3 items, inferred only from the fragments; write "(none, to add)" if no evidence',
    ];

  if (!zh) {
    return [
      'You are a weekly report writing assistant. Below are all fragments the user captured this period via voice input, meeting transcripts and quick notes, plus matters auto-classified by the system.',
      '',
      `Period: ${range.label}`,
      '',
      '[Matters]',
      activeMatters.map((m) => fmtMatter(m, zh)).join('\n') || '(none)',
      '',
      '[Fragments] (time ascending)',
      corpus || '(none)',
      '',
      ...enStructure,
      '',
      'Rules: content must come from the fragments, never invent; ignore trivial chatter; concise written-style bullets.',
    ].join('\n');
  }

  return [
    '你是周报撰写助手。以下是用户本周期内通过语音输入、会议转写和文本便签随手记录的全部碎片素材，以及系统自动归类的事项。',
    '',
    `周期：${range.label}`,
    '',
    '【事项列表】',
    activeMatters.map((m) => fmtMatter(m, zh)).join('\n') || '（无）',
    '',
    '【碎片素材】（按时间升序）',
    corpus || '（无）',
    '',
    ...zhStructure,
    '',
    '规则：内容必须来源于素材，不得编造；忽略寒暄等琐碎内容；用书面语，每条 bullet 简洁。',
  ].join('\n');
};

/** 生成周报（Markdown）。LLM 未配置时抛 ApiError 由调用方提示；template 非空时按模板章节结构输出。 */
export const generateWeeklyReport = async (range: ReportRange, zh: boolean, template?: string): Promise<string> => {
  const source = await collectSource(range);
  if (source.records.length === 0) {
    throw new Error(i18nService.t('weeklyReportErrEmpty'));
  }
  const prompt = buildPrompt(range, source, zh, template);
  const result = await new Promise<{ content: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      // LLM 流本身无超时机制，超时取消底层请求并回落（同 voiceInputService 改写超时模式）
      try { apiService.cancelOngoingRequest(); } catch { /* ignore */ }
      reject(new Error(i18nService.t('weeklyReportErrTimeout')));
    }, REPORT_TIMEOUT_MS);
    apiService.chat(prompt, undefined, [], { disableThinking: true }).then(
      (r) => { clearTimeout(timer); resolve(r); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
  return result.content || '';
};
