// 事项服务：语音输入结束后由大模型加工——按主题切分并归类到事项
// （已有/新建/跳过；一通通话含多个主题时拆成多条子记录各归各事项，
// 时间线仍只显示整条一行），并对每个事项聚合其全部语音文本生成总结
// （议题/讨论要点/决议/未决问题）。
// 所有加工通过串行队列执行，避免同一记录重复处理、同一事项并发总结。
import { apiService } from './api';
import { store } from '../store';
import type { Model } from '../store/slices/modelSlice';
import type { MatterListItem, VoiceHistoryRecord } from '../types/electron';

export interface MatterAnalysis {
  summary: string;
  issues: string[];
  points: string[];
  decisions: string[];
  openQuestions: string[];
}

/** 单次 LLM 调用超时（归类较快、总结较慢，统一 60s 兜底取消） */
const LLM_TIMEOUT_MS = 60_000;
/** 总结输入保护：最多带入的语音文本总字数 */
const ANALYSIS_MAX_CHARS = 6_000;

// 串行队列
let queue: Promise<unknown> = Promise.resolve();

/** 从 LLM 回复中解析 JSON（容忍代码围栏、前后杂文） */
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

const chat = async (prompt: string, model?: Model): Promise<string> => {
  const result = await new Promise<{ content: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { apiService.cancelOngoingRequest(); } catch { /* ignore */ }
      reject(new Error('Matter LLM timeout'));
    }, LLM_TIMEOUT_MS);
    apiService.chat(prompt, undefined, [], { disableThinking: true, model }).then(
      (r) => { clearTimeout(timer); resolve(r); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
  return result.content || '';
};

/** 同一 LLM 调用通道对外（事项域外管线复用，禁思考 + 60s 兜底） */
export const llmChat = chat;

/** 邮件域 LLM 调用：优先取标记为「小模型」的模型（轻量快速，后台加工非交互场景），
 *  无标记则当前选中模型；小模型失败回退当前选中（与智能改写同模式）。 */
export const llmChatMail = async (prompt: string): Promise<string> => {
  const state = store.getState();
  const small = (state.model.availableModels || []).find((m) => m.isSmallModel);
  const selected = state.model.selectedModel;
  if (!small || !selected || (small.id === selected.id && small.providerKey === selected.providerKey)) {
    return chat(prompt);
  }
  try {
    return await chat(prompt, small);
  } catch {
    return chat(prompt);
  }
};

// ==================== 归类 ====================

/** 单个主题片段的归类结果：text 为该主题对应的原文逐字摘录 */
interface ClassifyFragment {
  matterId: string; // 已有事项 id / NEW / NONE
  matterName?: string;
  matterSummary?: string;
  text: string;
}

interface ClassifyResult {
  fragments: ClassifyFragment[];
}

const classifySegment = async (record: VoiceHistoryRecord, matters: MatterListItem[]): Promise<ClassifyResult | null> => {
  const matterList = matters.map((m) => ({ id: m.id, name: m.name, summary: m.summary }));
  const prompt = [
    '你是语音记录归类助手，负责把一条语音转写文本归入事项。一段转写可能包含多个不同主题，需先按主题切分再逐段归类。',
    '',
    '已有事项列表（JSON 数组）：',
    JSON.stringify(matterList),
    '',
    '待归类文本：',
    `"""${record.text}"""`,
    '',
    '规则：',
    '1. 先判断文本包含几个主题：单一主题整段作为一个片段；多个主题则按主题切成多个片段（最多4个），每个片段的 text 是原文逐字摘录，片段按出现顺序拼接应覆盖全部内容',
    '2. 每个片段独立归类：与某个已有事项主题相关 → matterId 填该事项的 id；全新主题 → matterId 填 "NEW"，并给出简短的事项名称（不超过12字）和一句话摘要（不超过30字）；琐碎内容（口头命令、聊天寒暄、无实际主题）→ matterId 填 "NONE"',
    '3. 整段都是琐碎内容时，只返回一个 matterId 为 "NONE" 的片段',
    '',
    '只输出 JSON，格式：',
    '{"fragments":[{"matterId":"id或NEW或NONE","matterName":"新事项名称","matterSummary":"一句话摘要","text":"原文片段"}]}',
  ].join('\n');
  return parseJson<ClassifyResult>(await chat(prompt));
};

// ==================== 事项总结 ====================

/** 解析事项总结 JSON（UI 用，坏数据安全降级） */
export const parseAnalysis = (analysis: string | null): MatterAnalysis | null => {
  if (!analysis) return null;
  const parsed = parseJson<Partial<MatterAnalysis>>(analysis);
  if (!parsed) return null;
  const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) as string[] : []);
  return {
    summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    issues: arr(parsed.issues),
    points: arr(parsed.points),
    decisions: arr(parsed.decisions),
    openQuestions: arr(parsed.openQuestions),
  };
};

/** 对单个事项执行 LLM 总结并回写（状态：processing → done/failed） */
export const analyzeMatter = async (matterId: string): Promise<boolean> => {
  const data = await window.electron.matter.get(matterId);
  if (!data || data.segments.length === 0) return false;
  await window.electron.matter.update(matterId, { analysisStatus: 'processing' });

  try {
    const fmt = (r: VoiceHistoryRecord) => {
      const d = new Date(r.startedAt);
      const p = (n: number) => String(n).padStart(2, '0');
      return `[${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}] ${r.text}`;
    };
    let corpus = data.segments.map(fmt).join('\n');
    if (corpus.length > ANALYSIS_MAX_CHARS) corpus = corpus.slice(corpus.length - ANALYSIS_MAX_CHARS);

    const prompt = [
      `你是会议纪要助手。事项「${data.matter.name}」下有以下多段语音转写（按时间顺序）：`,
      corpus,
      '',
      '请基于全部内容生成总结，只输出 JSON：',
      '{"summary":"事项一句话摘要(不超过50字)","issues":["议题"],"points":["讨论要点"],"decisions":["决议"],"openQuestions":["未决问题"]}',
      '要求：每条用简洁的短语或句子表述，内容必须来源于上述转写；某类没有对应内容时用空数组。',
    ].join('\n');

    const parsed = parseJson<MatterAnalysis>(await chat(prompt));
    if (!parsed) throw new Error('Matter analysis JSON parse failed');

    const openQuestions = (Array.isArray(parsed.openQuestions) ? parsed.openQuestions : [])
      .filter((q) => typeof q === 'string' && q.trim());

    await window.electron.matter.update(matterId, {
      summary: typeof parsed.summary === 'string' ? parsed.summary : data.matter.summary,
      analysis: JSON.stringify({
        issues: Array.isArray(parsed.issues) ? parsed.issues : [],
        points: Array.isArray(parsed.points) ? parsed.points : [],
        decisions: Array.isArray(parsed.decisions) ? parsed.decisions : [],
        openQuestions,
      }),
      analysisStatus: 'done',
    });
    return true;
  } catch (e) {
    console.error('[Matter] analyze failed:', e);
    await window.electron.matter.update(matterId, { analysisStatus: 'failed' }).catch(() => { /* ignore */ });
    return false;
  }
};

// ==================== 邮件 → 事项草稿（二期手工归档） ====================

/** 从一封邮件生成事项名+摘要草稿（所配 LLM，禁思考；就地可编辑确认，不盲建）。
 *  未配置 LLM 或解析失败返回 null，调用方回退为手填空表单。 */
export const draftFromMail = async (input: {
  subject: string;
  from: string;
  text: string;
}): Promise<{ name: string; summary: string } | null> => {
  const body = (input.text || '').replace(/\s+/g, ' ').trim().slice(0, 4_000);
  const prompt = [
    '你是个人助手「天籁」的事项整理助手。事项 = 用户工作/生活中一个持续的主题容器（语音、便签、邮件都归入事项）。',
    '请从下面这封邮件提炼一个「事项」草稿，供用户归档这封邮件时确认或修改。',
    `主题：${input.subject || '（无主题）'}`,
    `发件人：${input.from || '（未知）'}`,
    `正文：${body || '（无正文，仅凭主题判断）'}`,
    '',
    '只输出 JSON：{"name":"事项名","summary":"一句话摘要"}',
    '要求：name 不超过 16 字，概括持续主题而非复述这封邮件；summary 不超过 60 字，说明这封邮件在该主题中的作用；内容来源于邮件。',
  ].join('\n');
  const parsed = parseJson<{ name: string; summary: string }>(await llmChatMail(prompt));
  if (!parsed || typeof parsed.name !== 'string' || !parsed.name.trim()) return null;
  return {
    name: parsed.name.trim().slice(0, 32),
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 120) : '',
  };
};

// ==================== 队列入口 ====================

/** 处理单条语音记录：原子认领 → 按主题切分归类（已有/新建/跳过）→ 归属/拆分 → 触发事项总结 */
const processRecordInternal = async (recordId: string): Promise<void> => {
  const record = await window.electron.history.getRecord(recordId);
  if (!record || record.matterStatus !== 'pending') return;

  // LLM 配置为可选项：未配置 API key 时静默跳过归类（记录保持 pending，配置后自动补处理）
  if (!apiService.isLlmConfigured()) return;

  // 原子认领，防止并发链路（输入结束触发 vs 打开事项页补处理）双重归类
  const claim = await window.electron.history.claimRecord(recordId);
  if (!claim.claimed) return;
  const release = (): void => {
    void window.electron.history.releaseRecord(recordId).catch(() => { /* ignore */ });
  };

  try {
    // 已完结事项不参与归类（完结=封版不再接收新内容；同主题再来 → LLM 视为全新主题新建）
    const matters = (await window.electron.matter.list()).filter((m) => !m.completedAt);
    const cls = await classifySegment(record, matters);
    if (!cls || !Array.isArray(cls.fragments) || cls.fragments.length === 0) {
      release(); // LLM 输出不可解析：归还，下次重试
      return;
    }

    // 片段归类解析：NEW → 建事项；已有 id 校验存在；NONE 丢弃
    const resolved: { text: string; matterId: string }[] = [];
    for (const f of cls.fragments) {
      if (!f || typeof f.text !== 'string' || !f.text.trim()) continue;
      if (f.matterId === 'NEW') {
        const created = await window.electron.matter.create(
          (f.matterName || '未命名事项').slice(0, 50),
          (f.matterSummary || '').slice(0, 120)
        );
        if (!created) {
          release();
          return;
        }
        resolved.push({ text: f.text, matterId: created.id });
      } else if (f.matterId && f.matterId !== 'NONE' && matters.some((m) => m.id === f.matterId)) {
        resolved.push({ text: f.text, matterId: f.matterId });
      }
    }

    if (resolved.length === 0) {
      // 全部琐碎：整条标记不归属
      await window.electron.history.assignMatter(recordId, null, 'skipped');
      return;
    }
    if (resolved.length === 1) {
      // 单一主题：整条直接归属（与旧语义一致，不产生子片段）
      await window.electron.history.assignMatter(recordId, resolved[0].matterId, 'assigned');
      await analyzeMatter(resolved[0].matterId);
      return;
    }
    // 多主题：拆分子记录各归各事项（时间线仍只显示整条一行）；涉及事项分别重新总结
    const split = await window.electron.history.splitRecord(recordId, resolved);
    if (!split?.success) {
      release();
      return;
    }
    for (const id of [...new Set(resolved.map((r) => r.matterId))]) {
      await analyzeMatter(id);
    }
  } catch (e) {
    console.error('[Matter] classify failed:', e);
    release();
    return;
  }
};

/** 入队处理一条记录（语音输入结束后调用），fire-and-forget */
export const processRecord = (recordId: string): void => {
  queue = queue.then(() => processRecordInternal(recordId)).catch((e) => {
    console.error('[Matter] processRecord error:', e);
  });
};

/** 补处理全部待归类记录（打开事项页时调用），返回 Promise 便于刷新 UI */
export const processPendingRecords = async (): Promise<void> => {
  const pending = await window.electron.history.getPending(100);
  for (const r of pending) {
    queue = queue.then(() => processRecordInternal(r.id)).catch((e) => {
      console.error('[Matter] processPending error:', e);
    });
  }
  await queue;
};

/** 重新生成某个事项的总结（详情页"重新生成"按钮） */
export const regenerateAnalysis = (matterId: string): Promise<boolean> => {
  const task = queue.then(() => analyzeMatter(matterId));
  queue = task.catch((e) => {
    console.error('[Matter] regenerate error:', e);
    return false;
  });
  return task;
};
