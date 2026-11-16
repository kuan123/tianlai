// 记忆文本处理域：XML 转义、聊天检索输出格式化、记忆增删改结果格式化、
// 记忆文本清洗与校验。自 coworkRunner.ts 原样外提（依赖 store 的
// buildUserMemoriesXml/run*Tool/buildClaudeMemoryTools 留在 CoworkRunner 类内）。
import { isQuestionLikeMemoryText } from './coworkMemoryExtractor';

const MEMORY_REQUEST_TAIL_SPLIT_RE = /[,，。]\s*(?:请|麻烦)?你(?:帮我|帮忙|给我|为我|看下|看一下|查下|查一下)|[,，。]\s*帮我|[,，。]\s*请帮我|[,，。]\s*(?:能|可以)不能?\s*帮我|[,，。]\s*你看|[,，。]\s*请你/i;
const MEMORY_PROCEDURAL_TEXT_RE = /(执行以下命令|run\s+(?:the\s+)?following\s+command|\b(?:cd|npm|pnpm|yarn|node|python|bash|sh|git|curl|wget)\b|\$[A-Z_][A-Z0-9_]*|&&|--[a-z0-9-]+|\/tmp\/|\.sh\b|\.bat\b|\.ps1\b)/i;
const MEMORY_ASSISTANT_STYLE_TEXT_RE = /^(?:使用|use)\s+[A-Za-z0-9._-]+\s*(?:技能|skill)/i;

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatChatSearchOutput(records: Array<{
  url: string;
  updatedAt: number;
  title: string;
  human: string;
  assistant: string;
}>): string {
  if (records.length === 0) {
    return 'No matching chats found.';
  }

  return records.map((record) => {
    const updatedAtIso = new Date(record.updatedAt || Date.now()).toISOString();
    return [
      `<chat url="${escapeXml(record.url)}" updated_at="${updatedAtIso}">`,
      `Title: ${record.title || 'Untitled'}`,
      `Human: ${(record.human || '').trim() || '(empty)'}`,
      `Assistant: ${(record.assistant || '').trim() || '(empty)'}`,
      '</chat>',
    ].join('\n');
  }).join('\n\n');
}

export function formatMemoryUserEditsResult(input: {
  action: 'list' | 'add' | 'update' | 'delete';
  successCount: number;
  failedCount: number;
  changedIds: string[];
  reason?: string;
  payload?: string;
}): string {
  const parts = [
    `action=${input.action}`,
    `success=${input.successCount}`,
    `failed=${input.failedCount}`,
    `changed_ids=${input.changedIds.join(',') || '-'}`,
  ];
  if (input.reason) {
    parts.push(`reason=${input.reason}`);
  }
  if (input.payload) {
    parts.push(input.payload);
  }
  return parts.join('\n');
}

export function sanitizeMemoryToolText(raw: string): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return '';
  }
  const tailMatch = normalized.match(MEMORY_REQUEST_TAIL_SPLIT_RE);
  const clipped = tailMatch?.index && tailMatch.index > 0
    ? normalized.slice(0, tailMatch.index)
    : normalized;
  return clipped.replace(/[，,；;:\-]+$/, '').trim();
}

export function validateMemoryToolText(rawText: string): { ok: boolean; text: string; reason?: string } {
  const text = sanitizeMemoryToolText(rawText);
  if (!text) {
    return { ok: false, text: '', reason: 'text is required' };
  }
  if (isQuestionLikeMemoryText(text)) {
    return { ok: false, text: '', reason: 'memory text looks like a question, not a durable fact' };
  }
  if (MEMORY_ASSISTANT_STYLE_TEXT_RE.test(text)) {
    return { ok: false, text: '', reason: 'memory text looks like assistant workflow instruction' };
  }
  if (MEMORY_PROCEDURAL_TEXT_RE.test(text)) {
    return { ok: false, text: '', reason: 'memory text looks like command/procedural content' };
  }
  return { ok: true, text };
}
