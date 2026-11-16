// 流式内容与工具载荷净化域：大内容截断、递归载荷脱敏（深度/键数/条目上限）、
// 流式增量追加上限。自 coworkRunner.ts 原样外提（private 方法改模块函数）。

const CONTENT_TRUNCATED_HINT = '\n...[truncated to prevent memory pressure]';
export const TOOL_RESULT_MAX_CHARS = 120_000;
const TOOL_INPUT_PREVIEW_MAX_CHARS = 4000;
const TOOL_INPUT_PREVIEW_MAX_DEPTH = 5;
const TOOL_INPUT_PREVIEW_MAX_KEYS = 60;
const TOOL_INPUT_PREVIEW_MAX_ITEMS = 30;

export function truncateLargeContent(content: string, maxChars: number): string {
  if (content.length <= maxChars) {
    return content;
  }
  return `${content.slice(0, maxChars)}${CONTENT_TRUNCATED_HINT}`;
}

export function sanitizeToolPayload(
  value: unknown,
  options: {
    maxDepth?: number;
    maxStringChars?: number;
    maxKeys?: number;
    maxItems?: number;
  } = {}
): unknown {
  const maxDepth = options.maxDepth ?? TOOL_INPUT_PREVIEW_MAX_DEPTH;
  const maxStringChars = options.maxStringChars ?? TOOL_INPUT_PREVIEW_MAX_CHARS;
  const maxKeys = options.maxKeys ?? TOOL_INPUT_PREVIEW_MAX_KEYS;
  const maxItems = options.maxItems ?? TOOL_INPUT_PREVIEW_MAX_ITEMS;
  const seen = new WeakSet<object>();

  const visit = (current: unknown, depth: number): unknown => {
    if (
      current === null
      || typeof current === 'number'
      || typeof current === 'boolean'
      || typeof current === 'undefined'
    ) {
      return current;
    }
    if (typeof current === 'string') {
      return truncateLargeContent(current, maxStringChars);
    }
    if (typeof current === 'bigint') {
      return current.toString();
    }
    if (typeof current === 'function') {
      return '[function]';
    }
    if (depth >= maxDepth) {
      return '[truncated-depth]';
    }
    if (Array.isArray(current)) {
      const sanitized = current.slice(0, maxItems).map((item) => visit(item, depth + 1));
      if (current.length > maxItems) {
        sanitized.push(`[truncated-items:${current.length - maxItems}]`);
      }
      return sanitized;
    }
    if (typeof current === 'object') {
      if (seen.has(current as object)) {
        return '[circular]';
      }
      seen.add(current as object);
      const source = current as Record<string, unknown>;
      const entries = Object.entries(source);
      const sanitized: Record<string, unknown> = {};
      for (const [key, entryValue] of entries.slice(0, maxKeys)) {
        sanitized[key] = visit(entryValue, depth + 1);
      }
      if (entries.length > maxKeys) {
        sanitized.__truncated_keys__ = entries.length - maxKeys;
      }
      return sanitized;
    }
    return String(current);
  };

  return visit(value, 0);
}

export function appendStreamingDelta(
  current: string,
  delta: string,
  maxChars: number,
  isTruncated: boolean
): { content: string; truncated: boolean; changed: boolean } {
  if (!delta || isTruncated) {
    return { content: current, truncated: isTruncated, changed: false };
  }

  const nextLength = current.length + delta.length;
  if (nextLength <= maxChars) {
    return { content: current + delta, truncated: false, changed: true };
  }

  const remaining = Math.max(0, maxChars - current.length);
  const head = remaining > 0 ? `${current}${delta.slice(0, remaining)}` : current;
  return {
    content: `${head}${CONTENT_TRUNCATED_HINT}`,
    truncated: true,
    changed: true,
  };
}

const STREAM_UPDATE_THROTTLE_MS = 90;

export function shouldEmitStreamingUpdate(
  lastEmitAt: number,
  force = false
): { emit: boolean; now: number } {
  const now = Date.now();
  if (force || now - lastEmitAt >= STREAM_UPDATE_THROTTLE_MS) {
    return { emit: true, now };
  }
  return { emit: false, now };
}
