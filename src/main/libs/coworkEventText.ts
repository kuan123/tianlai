// SDK 事件文本解析域：内容块文本抽取、工具结果格式化、错误文本规范化
// 与 assistant 事件错误推断。自 coworkRunner.ts 原样外提（private 方法改模块函数，
// this.xxx 同域调用改直调）。
import { TOOL_RESULT_MAX_CHARS, truncateLargeContent } from './coworkStreamSanitize';

export function extractText(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value)) {
    const parts = value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') {
          const record = item as Record<string, unknown>;
          if (typeof record.text === 'string') return record.text;
        }
        return '';
      })
      .filter(Boolean);
    return parts.length ? parts.join('') : null;
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.text === 'string') {
      return record.text;
    }
    if (record.content !== undefined) {
      return extractText(record.content);
    }
  }

  return null;
}

export function formatToolResultContent(record: Record<string, unknown>): string {
  const raw = record.content ?? record;
  const text = extractText(raw);
  if (text !== null) {
    return truncateLargeContent(text, TOOL_RESULT_MAX_CHARS);
  }
  try {
    return truncateLargeContent(JSON.stringify(raw, null, 2), TOOL_RESULT_MAX_CHARS);
  } catch {
    return truncateLargeContent(String(raw), TOOL_RESULT_MAX_CHARS);
  }
}

export function normalizeSdkError(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.toLowerCase() === 'unknown') {
    return null;
  }
  return trimmed;
}

export function resolveAssistantEventError(payload: Record<string, unknown>): string | null {
  const directError = normalizeSdkError(payload.error);
  if (directError) {
    return directError;
  }
  if (typeof payload.error !== 'string' || payload.error.trim().toLowerCase() !== 'unknown') {
    return null;
  }

  const messagePayload = payload.message;
  if (!messagePayload || typeof messagePayload !== 'object') {
    return null;
  }
  const content = (messagePayload as Record<string, unknown>).content;
  const inferredError = extractText(content)?.trim();
  if (!inferredError) {
    return null;
  }
  return inferredError;
}
