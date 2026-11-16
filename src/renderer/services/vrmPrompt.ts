// VRM actions prompt for chat mode. Mirrors getVrmActionsPrompt in coworkVoiceTags.ts.
// 动作列表动态化（BVH 注册表 IPC 缓存）：promptList 经 avatar:getBvhPromptList 取回，
// 列表变更（avatar:bvhListChanged）由调用方失效重取后重建。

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

export const CHAT_REPLY_PROMPT = `## Voice Reply Mode (MANDATORY)

You are in VOICE MODE. You MUST wrap your spoken reply text in reply tags for text-to-speech (TTS) output.

Output format:
<reply>Your reply text here</reply>

Rules:
- The text inside <reply> tags is what gets spoken via TTS
- Keep it concise and conversational
- Tag content must be conversational Chinese, NO code/links/paths
- Tags MUST be properly closed (e.g., <reply>good</reply>)
- This is MANDATORY - do not skip reply tags

Example:
<reply>ok, I will help you with this</reply>
`;
