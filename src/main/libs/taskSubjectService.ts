// cowork 任务摘要服务：智能话术开启时用 SmartScriptService（小模型直连）把任务
// prompt 提炼为 ≤12 字动宾短语，供虚拟人头顶任务卡标题「角色名·摘要」使用；
// 智能话术关闭（或生成失败）时调用方回退 taskTitleExcerpt 本地截取「前几个字」。
// 标题拼装统一在主进程完成（avatarTaskStatus 聚合 / toolMonitorIpc CLI 喂入）。

import { SmartScriptService } from './smartScriptService';
import type { SmartScriptConfig } from './toolMonitorTypes';
import { getStore } from '../appContext';
import { isAvatarEnabled } from '../avatarService';

const SUBJECT_CACHE_MAX = 32;

const smartScriptService = new SmartScriptService();

// cowork 会话摘要缓存：sessionId -> subject（会话启动/续跑时覆盖写，LRU 式淘汰）
const coworkSubjects = new Map<string, string>();
// cowork 任务回退文本缓存：sessionId -> 任务 prompt 前 12 字。智能话术关闭/生成
// 失败时头顶任务卡的「任务前几个字」取这里——不能依赖 session.title：小赖单任务
// 会话的 title 恒为角色名（拼不出「角色名·任务前几个字」，只会退化成裸角色名）
const coworkExcerpts = new Map<string, string>();

function cacheBounded(map: Map<string, string>, sessionId: string, value: string): void {
  map.set(sessionId, value);
  if (map.size > SUBJECT_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
}

function readSmartScriptConfig(): Required<SmartScriptConfig> {
  const avatarConfig = getStore().get<any>('avatar_config') || {};
  const stored = (avatarConfig?.toolMonitor?.smartScript || {}) as SmartScriptConfig;
  return {
    enabled: stored.enabled !== false,
    style: stored.style === 'professional' || stored.style === 'concise' ? stored.style : 'lively',
  };
}

/** 标题「前几个字」截取：首行去空白后取前 n 字（空输入返回空串） */
export function taskTitleExcerpt(text: string, n = 12): string {
  const firstLine = String(text || '').split('\n')[0].trim();
  return firstLine.slice(0, n);
}

/**
 * 生成并缓存 cowork 任务摘要（智能话术关闭或生成失败返回 null → 调用方回退前几个字）。
 * 内部自带超时/并发/冷却守卫（SmartScriptService）；同 sessionId 覆盖写（续跑新轮次刷新）。
 */
export async function generateCoworkTaskSubject(
  sessionId: string,
  taskText: string,
  language: 'zh' | 'en'
): Promise<string | null> {
  // 回退文本先行缓存（在智能话术开关/生成成败之前）：关闭或失败时聚合侧都能
  // 拿到 prompt 前 12 字，任务卡标题不退化为裸角色名
  const excerpt = taskTitleExcerpt(taskText, 12);
  if (excerpt) cacheBounded(coworkExcerpts, sessionId, excerpt);
  const config = readSmartScriptConfig();
  const summary = taskTitleExcerpt(taskText, 50); // 喂给模型的任务原文（首行截 50）
  // 虚拟人关闭时标题无处展示（任务卡仅在虚拟人可见时推送）——直接跳过 LLM 提炼省资源
  if (!config.enabled || !isAvatarEnabled() || !summary) return null;
  const generated = await Promise.race([
    smartScriptService.generate({
      source: 'cowork',
      effect: 'accepted',
      taskSummary: summary,
      privacyMode: false, // 智能话术语义=允许任务文本喂给 LLM 提炼（用户开启即授权）
      style: config.style,
      recentScripts: [],
      language,
    }),
    // 外层安全网（略高于服务内部 6s 超时），防挂起的 fetchFn 卡住调用方
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 6500)),
  ]);
  const subject = generated?.subject?.trim() || null;
  if (subject) {
    cacheBounded(coworkSubjects, sessionId, subject);
  }
  return subject;
}

/** 聚合侧读取（智能话术关闭 / 尚未生成时 null） */
export function getCoworkTaskSubject(sessionId: string): string | null {
  return coworkSubjects.get(sessionId) ?? null;
}

/** 聚合侧读取回退文本（任务 prompt 前 12 字；未缓存时 null → 调用方退 session.title） */
export function getCoworkTaskExcerpt(sessionId: string): string | null {
  return coworkExcerpts.get(sessionId) ?? null;
}
