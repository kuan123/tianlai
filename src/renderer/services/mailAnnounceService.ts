// 新邮件播报（三期前移，批量防轰炸版）：主进程 IDLE 差分出新信先入累积窗
// （20s 收集 + 60s 硬上限 + 60s 轮间隔），收口后整批下发（mail:newMailAnnounce 事件
// {batches:[{folder,uids}]}，总量 ≤10）→ 本服务拉正文 → 一次 LLM 批量判定
// （只挑值得播的 ≤3 封各出一句摘要；通知/验证码/营销等噪音静默丢弃）→ 组播报文本
// 回传主进程经虚拟人播报（无卡归属 → 全局气泡，播完 2s 自动清屏）。
// LLM 走邮件域通道 llmChatMail（优先「小模型」）；未配 LLM/失败回退播前 3 封主题。
// 邮件正文出本机边界 = 所配 LLM 端点，与定时提炼同口径（§4.6）。
import { i18nService } from './i18n';
import { apiService } from './api';
import { llmChatMail } from './matterService';
import type { MailMessageDetail } from '../types/electron';

/** 判定输入的正文截断（字符） */
const BODY_LIMIT = 300;
/** 防御性上限（主进程已截 10） */
const MAX_MAILS = 10;
/** 单轮最多播报的条数（模型择要后的上限，防轰炸核心护栏） */
const MAX_SPEAK = 3;

let running = false;

/** 发件人显示名：`张三 <a@b.c>` / `"张三" <a@b.c>` → 张三；裸地址原样 */
const senderName = (from: string): string => {
  const quoted = from.match(/^"(.+?)"/);
  if (quoted) return quoted[1];
  const bare = from.split('<')[0].trim();
  return bare || from;
};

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

interface AnnounceItem {
  mail: MailMessageDetail;
  digest: string;
}

/** 批量择要：一次 LLM 调用从整批邮件里挑出值得播的 ≤3 封并各出一句摘要。
 *  全批皆噪音 → items 空（静默不播）；LLM 不可用/失败 → 回退前 3 封按主题播。 */
const pickUseful = async (mails: MailMessageDetail[]): Promise<AnnounceItem[]> => {
  if (!apiService.isLlmConfigured()) {
    return mails.slice(0, MAX_SPEAK).map((m) => ({ mail: m, digest: m.subject || i18nService.t('mailNoSubject') }));
  }
  try {
    const langName = i18nService.getLanguage() === 'en' ? 'English' : '中文';
    const listed = mails.map((m, i) => {
      const body = (m.text || '').replace(/\s+/g, ' ').trim().slice(0, BODY_LIMIT);
      return [
        `#${i + 1}`,
        `主题：${m.subject || '（无主题）'}`,
        `发件人：${m.from || '（未知）'}`,
        body ? `正文：${body}` : '正文：（空）',
      ].join('\n');
    }).join('\n\n');
    const prompt = [
      `你是新邮件播报助手。以下是同一时间窗口内到达的多封邮件，请挑出值得口头播报给用户的邮件（最多 ${MAX_SPEAK} 封）：`,
      '',
      listed,
      '',
      '规则：',
      '1. 跳过不值得打扰用户的邮件：系统通知、验证码、营销/群发、自动回执、订阅推送等',
      '2. 值得播报的：真人发来的、与用户工作相关或需要用户处理的邮件',
      '3. 全部都不值得播报时返回空数组',
      `4. 每封被选中的邮件给一句不超过40字的${langName}摘要（含需要收件人做什么）`,
      '',
      '只输出 JSON：{"items":[{"i":1,"digest":"一句话摘要"}]}（i 为邮件编号，按重要性排序）',
    ].join('\n');
    const parsed = parseJson<{ items?: { i?: unknown; digest?: unknown }[] }>(await llmChatMail(prompt));
    if (!parsed || !Array.isArray(parsed.items)) {
      // LLM 输出不可解析（非 JSON/空回复/断流）：无法确认择要 → 回退按主题播前 3 封，不静默丢整轮
      console.warn('[mailAnnounce] LLM output unparseable, fallback to subjects');
      return mails.slice(0, MAX_SPEAK).map((m) => ({ mail: m, digest: m.subject || i18nService.t('mailNoSubject') }));
    }
    // parsed.items === [] → 模型明确判定整批皆噪音 → 静默不播（防轰炸设计）
    const items: AnnounceItem[] = [];
    const seen = new Set<number>();
    for (const it of parsed?.items ?? []) {
      const idx = Number(it?.i) - 1;
      const digest = typeof it?.digest === 'string' ? it.digest.trim().replace(/^["'“]+|["'”]+$/g, '') : '';
      if (!Number.isInteger(idx) || idx < 0 || idx >= mails.length || seen.has(idx) || !digest) continue;
      seen.add(idx);
      items.push({ mail: mails[idx], digest: digest.slice(0, 60) });
      if (items.length >= MAX_SPEAK) break;
    }
    return items;
  } catch {
    return mails.slice(0, MAX_SPEAK).map((m) => ({ mail: m, digest: m.subject || i18nService.t('mailNoSubject') }));
  }
};

/** 播报一轮新邮件（batches：跨目录合并后的整批，主进程累积窗收口下发） */
export const runMailAnnounce = async (batches: { folder: string; uids: number[] }[]): Promise<void> => {
  if (running) {
    console.warn('[mailAnnounce] previous round still running, drop:', JSON.stringify(batches));
    return;
  }
  running = true;
  try {
    const mails: MailMessageDetail[] = [];
    for (const { folder, uids } of batches) {
      if (!folder) continue;
      for (const uid of uids) {
        if (mails.length >= MAX_MAILS) break;
        try {
          const r = await window.electron.mail.getMessage(folder, uid);
          if (r.success && r.message) mails.push(r.message);
        } catch {
          // 单封拉取失败跳过
        }
      }
      if (mails.length >= MAX_MAILS) break;
    }
    if (mails.length === 0) {
      console.warn('[mailAnnounce] fetched 0 mails, drop round:', JSON.stringify(batches));
      return;
    }
    const items = await pickUseful(mails);
    console.info(`[mailAnnounce] fetched=${mails.length} picked=${items.length}`);
    if (items.length === 0) return; // 整批皆噪音：静默不播
    const text = items.length === 1
      ? i18nService.t('mailAnnounceOne')
        .replace('{from}', senderName(items[0].mail.from))
        .replace('{digest}', items[0].digest)
      : i18nService.t('mailAnnounceBatch')
        .replace('{n}', String(mails.length))
        .replace('{items}', items.map((it, i) => `${i + 1}、${senderName(it.mail.from)}：${it.digest}`).join('；'));
    console.info('[mailAnnounce] text:', text.slice(0, 100));
    void window.electron.mail.announce(text);
  } catch (e) {
    console.error('[mailAnnounce] round failed:', e);
  } finally {
    running = false;
  }
};
