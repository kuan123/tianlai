// Parses LLM output in voice mode: extracts reply text for TTS and actions JSON for VRM.
// Used by chat mode. Agent mode uses VoiceTagParser in coworkRunner instead.

export interface ParsedVoiceReply {
  replyText: string;
  actions: Record<string, unknown> | null;
  displayText: string;
}

/** 剥离 actions 标签（闭合整段 + 流式未闭合残片）：模型漏写 reply 标签（裸文本
 *  + actions）或把 actions 并进 reply 内时，动作 JSON 不得进 TTS/上屏 */
export function stripActionsTags(text: string): string {
  return text
    .replace(/<actions>[\s\S]*?<\/actions>/g, '')
    .replace(/<actions>[^<]*$/g, '')
    .trim();
}

export function parseVoiceReply(raw: string): ParsedVoiceReply {
  const trimmed = raw.trim();

  const replyMatch = trimmed.match(/<reply>([\s\S]*?)<\/reply>/);
  const actionsMatch = trimmed.match(/<actions>([\s\S]*?)<\/actions>/);

  const replyText = stripActionsTags(replyMatch ? replyMatch[1].trim() : trimmed);

  let actions: Record<string, unknown> | null = null;
  if (actionsMatch) {
    try {
      actions = JSON.parse(actionsMatch[1].trim());
    } catch {
      actions = null;
    }
  }

  const displayText = trimmed
    .replace(/<reply>[\s\S]*?<\/reply>/g, '')
    .replace(/<actions>[\s\S]*?<\/actions>/g, '')
    .trim() || replyText;

  return { replyText, actions, displayText };
}

/**
 * 剥离语音 TTS 标签（reply/notify/confirm/close/actions）用于前端展示：
 * 标签只供播报解析（chat 模式 parseVoiceReply / agent 模式主进程 VoiceTagParser），
 * 不上屏。流式进行中的未闭合标签残片一并隐藏防闪现；全部剥完（纯标签消息）
 * 回退最后一段 reply 文本作可见摘要。
 */
/**
 * 流式过程中的可见回复文本（chat 模式边生成边上屏/上舞台通话面板/喂 TTS 流式
 * 会话用）：reply 标签已开（闭合与否）取标签内文本（闭合后不再随后续 actions 段
 * 变化）；未开标签时剥掉其他未闭合标签残片原样展示（标签外杂散文本，通常为空）。
 * 尾部未闭合标签残片（"</re"、"<actions" 等标签名尚未逐字到齐的中间帧）必须先
 * 剥：可见文本是 TTS 差分发送的唯一事实源，残片一旦当作前缀扩展增量发出就无法
 * 撤回（播报尾部念出 "reply"），finish 尾差补发也会因 startsWith 失配被放弃。
 * 收口与 parseVoiceReply().displayText 对齐（调用方末尾统一覆写）。
 */
export function streamingReplyDisplay(raw: string): string {
  if (!raw) return '';
  const m = raw.match(/<reply>([\s\S]*?)(?:<\/reply>|$)/);
  if (m) {
    // 先剥尾部残片再剥 actions：未闭合 actions 的收尾 "</act" 残片剥掉后，
    // 剩下的 "<actions>…" 才能被 stripActionsTags 的未闭合分支覆盖
    return stripActionsTags(m[1].replace(/<\/?[a-zA-Z]*$/, ''));
  }
  return stripActionsTags(
    raw
      .replace(/<(notify|confirm|close|actions|reply)>[^<]*$/g, '')
      // 标签开头残片（"<rep" 等标签名未到齐）：上屏闪现防御，同剥
      .replace(/<\/?[a-zA-Z]*$/, '')
  );
}

export function stripVoiceTags(raw: string): string {
  if (!raw) return raw;
  const replyTexts: string[] = [];
  const otherTexts: string[] = [];
  let stripped = raw.replace(/<(reply|notify|confirm|close)>([\s\S]*?)<\/\1>/g, (_m, kind: string, text: string) => {
    const trimmed = text.trim();
    if (kind === 'reply') {
      if (trimmed) replyTexts.push(trimmed);
    } else if (trimmed) {
      otherTexts.push(trimmed);
    }
    return '';
  });
  stripped = stripped
    .replace(/<actions>[\s\S]*?<\/actions>/g, '')
    // 未闭合的标签残片（流式中途）
    .replace(/<(reply|notify|confirm|close|actions)>[^<]*$/g, '')
    .trim();
  // 纯标签消息：回退最后一段 reply 文本作可见摘要；无 reply 再退 notify 等文本，保证标签永不上屏
  return stripped
    || (replyTexts.length > 0 ? replyTexts[replyTexts.length - 1] : undefined)
    || (otherTexts.length > 0 ? otherTexts[otherTexts.length - 1] : undefined)
    || raw;
}
