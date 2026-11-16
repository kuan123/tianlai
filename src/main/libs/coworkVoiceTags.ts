// 语音 TTS 标签域：标签正则/种类、增量解析器 VoiceTagParser，及语音模式系统提示词
// （COWORK_VOICE_SYSTEM_PROMPT）与 VRM 动作输出提示词（getVrmActionsPrompt，
// 动作列表取自 bvhMotionService 动态注册表缓存）。
// 自 coworkRunner.ts 原样外提。
import { getBvhPromptList } from './bvhMotionService';

// Voice TTS tag constants
const VOICE_TAG_REGEX = /<(reply|notify|confirm|close)>([\s\S]*?)<\/\1>/g;
const VOICE_TAG_KINDS = ['reply', 'notify', 'confirm', 'close'] as const;
export type VoiceTagKind = typeof VOICE_TAG_KINDS[number];

const COWORK_VOICE_SYSTEM_PROMPT = `## Voice Interaction Mode (MANDATORY)

You are in VOICE MODE. You MUST use voice tags in your responses for text-to-speech (TTS) output.

### Required Pattern:

1. Start with a brief reply tag: <reply>Concise acknowledgment</reply>
2. During long operations, use <notify> tags for status updates: <notify>Status update</notify>
3. Provide your detailed response (code, explanations, etc.)
4. End with a brief reply tag: <reply>Concise completion summary</reply>
5. For session endings, use <close> tag: <close>Friendly closing</close>

### Available Tags:

<reply>TEXT</reply>
- Concise, conversational acknowledgment or summary
- MUST be used at the START and END of your response
- Keep text between 20-50 characters
- Long enough to be meaningful, short enough for quick speech
- Examples: "好的，我来帮您处理", "收到，正在分析问题", "已完成，请查看结果", "任务已完成，如有疑问请随时问我"

<notify>TEXT</notify>
- Brief status update during long operations
- Use sparingly for important milestones
- Keep text between 10-30 characters
- Examples: "正在读取文件", "正在编译代码", "正在分析数据"

<confirm>TEXT</confirm>
- Clear confirmation question
- Pauses execution until user responds
- Keep text between 10-30 characters
- Examples: "是否继续执行此操作", "确认执行吗", "需要修改参数吗"

<close>TEXT</close>
- Friendly closing statement
- Ends the conversation session
- Keep text between 20-50 characters

### STRICT Rules:
- ALWAYS use <reply> tags at the START and END of every response
- Keep tag content concise (20-50 characters, meaningful but not verbose)
- Tag content must be conversational Chinese, NO code/links/paths
- Tags MUST be properly closed (e.g., <reply>好的</reply>)
- This is MANDATORY - do not skip voice tags

### Example Response Format 1 - Basic Reply:

<reply>好的，我来帮您处理这个问题</reply>

Here is the detailed solution...
[Your code, explanations, etc.]

<reply>已完成，请查看结果，如果有问题请随时告诉我</reply>

### Example Response Format 2 - With Status Updates:

<reply>收到，我来分析这个问题</reply>

Let me analyze your request step by step...

<notify>正在读取项目配置文件</notify>

[Detailed analysis...]

<notify>正在生成解决方案</notify>

[Code and explanation...]

<reply>分析完成，已提供解决方案</reply>

### Example Response Format 3 - With Confirmation:

<reply>好的，我来处理这个任务</reply>

分析需求后，我需要执行以下操作：
1. 删除旧文件
2. 创建新文件
3. 更新配置

<confirm>确认执行这些操作吗</confirm>

### Example Response Format 4 - With Closing:

<reply>好的，任务已完成</reply>

[Summary of what was done...]

<close>任务已完成，感谢使用</close>`;

// 动作列表来自 BVH 动态注册表缓存（含用户动作目录），每次组合现调函数读取；
// 仅注册表重建（watch 事件）时才会重新扫盘，平时零文件系统 IO。
export function buildVrmActionsPrompt(promptList: string): string {
  return `## VRM Actions Output (when VRM avatar is enabled)

When the VRM virtual avatar is enabled, you MUST output structured actions after each voice tag to drive the avatar expression, head movement, gaze, and gesture.

Output format (append after each voice tag):
<reply>text</reply><actions>{JSON}</actions>

The actions JSON contains these fields:
- blendShapes: object with happy/angry/sad/relaxed/surprised/neutral (each 0.0 to 1.0)
- head: object with nod (boolean), shake (boolean), tilt (-0.5 to 0.5)
- gaze: object with target (user/up/down/left/right) and intensity (0.0 to 1.0)
- gesture: string, one of none/nod_head/wave/salute/think/stop/palm_open/emphasize/count_off/clasp/shrug/press_down/welcome
  - conversation gestures: palm_open = both hands open (presenting, "here it is"), emphasize = palm push forward (stressing a key point), count_off = counting items on fingers (listing), clasp = hands folded in front (calm explaining), shrug = shrug (unsure, helpless), press_down = palms pressing down ("that's it", calming), welcome = small greeting wave
- motion: string, full-body BVH motion id or none — one of: ${promptList}
- duration: number in milliseconds (1500 to 6000)

Rules:
- At most 3 blendShapes active simultaneously
- Exactly one dominant expression (weight >= 0.4)
- nod and shake cannot both be true
- gesture should be none for 80 percent of replies (the avatar already auto-gestures with speech rhythm; only name a gesture when it clearly matches the reply's meaning)
- motion must be none unless the user explicitly asks for a full-body action (dance, martial arts, walk, jump, sports, etc.) — then pick the closest id from the list
- Output reply first, then actions, never merge them

Example:
<reply>done, the doc is reviewed and sent to you</reply><actions>{"blendShapes":{"happy":0.4,"relaxed":0.3},"head":{"nod":true,"shake":false,"tilt":0},"gaze":{"target":"user","intensity":0.8},"gesture":"none","motion":"none","duration":3000}</actions>
`;
}

// 主进程消费入口（coworkRunner）：读注册表缓存拼装
export function getVrmActionsPrompt(): string {
  return buildVrmActionsPrompt(getBvhPromptList());
}

export interface VoiceSegment {
  kind: VoiceTagKind;
  text: string;
  actions?: Record<string, unknown> | null;
  startIndex: number;
  endIndex: number;
}

export class VoiceTagParser {
  private accumulatedContent = '';

  feed(partial: string): VoiceSegment[] {
    const segments: VoiceSegment[] = [];

    this.accumulatedContent += partial;

    let match;
    const regex = new RegExp(VOICE_TAG_REGEX);
    while ((match = regex.exec(this.accumulatedContent)) !== null) {
      const kind = match[1] as VoiceTagKind;
      // 模型把 actions 并进语音标签内时剥掉，动作 JSON 不得进 TTS（同渲染层
      // stripActionsTags 口径；此处独立实现，主进程不 import 渲染层服务）
      const text = match[2].replace(/<actions>[\s\S]*?<\/actions>/g, '').trim();
      const startIndex = match.index;
      const endIndex = match.index + match[0].length;

      // Look for a matching actions tag immediately after this voice tag.
      let actions: Record<string, unknown> | null = null;
      const afterTag = this.accumulatedContent.slice(endIndex);
      const actionsMatch = afterTag.match(/^[\s\S]*?<actions>([\s\S]*?)<\/actions>/);
      if (actionsMatch) {
        try {
          actions = JSON.parse(actionsMatch[1].trim());
        } catch {
          actions = null;
        }
      }

      segments.push({
        kind,
        text,
        actions: actions ?? undefined,
        startIndex,
        endIndex,
      });

      // Remove processed tag (and its actions if found) from buffer.
      const consumed = endIndex + (actionsMatch ? actionsMatch[0].length : 0);
      this.accumulatedContent = this.accumulatedContent.slice(consumed);
      regex.lastIndex = 0;
    }

    return segments;
  }

  reset(): void {
    this.accumulatedContent = '';
  }
}

export { COWORK_VOICE_SYSTEM_PROMPT };
