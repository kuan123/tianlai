// 会话历史块域：消息截断/格式化与历史块构建（沙箱重启与本地中断两种上限配置）。
// 自 coworkRunner.ts 原样外提（private 方法改模块函数，this.xxx 同域调用改直调；
// 依赖 store 的 inject*HistoryPrompt 留在 CoworkRunner 类内）。
import type { CoworkMessage } from '../coworkStore';

const SANDBOX_HISTORY_MAX_MESSAGES = 18;
const SANDBOX_HISTORY_MAX_TOTAL_CHARS = 24000;
const SANDBOX_HISTORY_MAX_MESSAGE_CHARS = 3000;
const LOCAL_HISTORY_MAX_MESSAGES = 24;
const LOCAL_HISTORY_MAX_TOTAL_CHARS = 32000;
const LOCAL_HISTORY_MAX_MESSAGE_CHARS = 4000;

export {
  SANDBOX_HISTORY_MAX_MESSAGES,
  SANDBOX_HISTORY_MAX_TOTAL_CHARS,
  SANDBOX_HISTORY_MAX_MESSAGE_CHARS,
  LOCAL_HISTORY_MAX_MESSAGES,
  LOCAL_HISTORY_MAX_TOTAL_CHARS,
  LOCAL_HISTORY_MAX_MESSAGE_CHARS,
};

export function truncateSandboxHistoryContent(content: string, maxChars: number): string {
  const normalized = content.replace(/\u0000/g, '').trim();
  if (!normalized) {
    return '';
  }
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, maxChars)}\n...[truncated ${normalized.length - maxChars} chars]`;
}

export function formatSandboxHistoryMessage(message: CoworkMessage): string | null {
  const content = truncateSandboxHistoryContent(message.content || '', SANDBOX_HISTORY_MAX_MESSAGE_CHARS);
  if (!content) {
    return null;
  }

  let role: string = message.type;
  if (message.type === 'assistant' && message.metadata?.isThinking) {
    role = 'assistant_thinking';
  }

  return `<message role="${role}">\n${content}\n</message>`;
}

export function buildHistoryBlocks(
  messages: CoworkMessage[],
  currentPrompt: string,
  limits: { maxMessages: number; maxTotalChars: number; maxMessageChars: number }
): string[] {
  if (messages.length === 0) {
    return [];
  }

  const history = [...messages];
  const trimmedCurrentPrompt = currentPrompt.trim();
  const last = history[history.length - 1];
  if (
    trimmedCurrentPrompt
    && last?.type === 'user'
    && last.content.trim() === trimmedCurrentPrompt
  ) {
    history.pop();
  }

  const selectedFromNewest: string[] = [];
  let totalChars = 0;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (selectedFromNewest.length >= limits.maxMessages) {
      break;
    }
    const block = formatSandboxHistoryMessage(history[i]);
    if (!block) {
      continue;
    }

    const nextTotal = totalChars + block.length;
    if (nextTotal > limits.maxTotalChars) {
      if (selectedFromNewest.length === 0) {
        const truncated = truncateSandboxHistoryContent(block, limits.maxTotalChars);
        if (truncated) {
          selectedFromNewest.push(truncated);
        }
      }
      break;
    }

    selectedFromNewest.push(block);
    totalChars = nextTotal;
  }

  return selectedFromNewest.reverse();
}

export function buildSandboxHistoryBlocks(messages: CoworkMessage[], currentPrompt: string): string[] {
  return buildHistoryBlocks(messages, currentPrompt, {
    maxMessages: SANDBOX_HISTORY_MAX_MESSAGES,
    maxTotalChars: SANDBOX_HISTORY_MAX_TOTAL_CHARS,
    maxMessageChars: SANDBOX_HISTORY_MAX_MESSAGE_CHARS,
  });
}
