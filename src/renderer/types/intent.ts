// 动作类型定义
export type IntentActionType = 
  | 'pauseTask' 
  | 'resumeTask' 
  | 'endTask' 
  | 'deleteAllTasks' 
  | 'clearQueue'
  | 'chatOnly'
  | 'confirmNextTask'
  | 'rejectNextTask'
  | 'enterListenMode'      // 新增
  | 'exitListenMode'       // 新增
  | 'enterSilentMode'      // 新增
  | 'exitSilentMode'       // 新增
  | 'enterChatMode'        // 新增：进入聊天模式
  | 'enterAgentMode'       // 新增：进入任务模式
  | 'quickReply';          // 快速回答：命中语料直接播报意图话术，不调用大模型

// 动作定义
export interface IntentAction {
  id: string;
  name: string;
  type: IntentActionType;
  description: string;
}

// 语料定义
export interface IntentCorpus {
  id: string;
  text: string;
  createdAt: number;
}

// 意图定义
export interface Intent {
  id: string;
  name: string;
  description: string;
  actionId: string;
  /** 意图专属播报话术（所有动作可选）：快速回答命中即播报；其他动作优先于此话术，未配置回退动作默认话术 */
  response?: string;
  corpusList: IntentCorpus[];
  isPreset: boolean;
  createdAt: number;
  updatedAt: number;
}

// 预置动作列表
export const PRESET_ACTIONS: IntentAction[] = [
  { id: 'action_pause', name: '暂停任务', type: 'pauseTask', description: '暂停当前正在执行的任务' },
  { id: 'action_resume', name: '继续任务', type: 'resumeTask', description: '继续执行被暂停的任务' },
  { id: 'action_end', name: '结束任务', type: 'endTask', description: '结束当前任务并询问是否执行下一个' },
  { id: 'action_delete_all', name: '删除所有任务', type: 'deleteAllTasks', description: '删除队列中所有待执行的任务' },
  { id: 'action_clear', name: '清空队列', type: 'clearQueue', description: '清空任务队列' },
  { id: 'action_chat_only', name: '纯聊天', type: 'chatOnly', description: '仅进行聊天对话，不触发任务操作' },
  { id: 'action_quick_reply', name: '快速回答', type: 'quickReply', description: '命中语料直接播报配置的回复话术，不调用大模型' },
  { id: 'action_confirm_next', name: '确认执行下一个任务', type: 'confirmNextTask', description: '确认开始执行下一个任务' },
  { id: 'action_reject_next', name: '拒绝执行下一个任务', type: 'rejectNextTask', description: '拒绝执行下一个任务' },
  // 新增：聆听/静默模式相关动作
  { id: 'action_enter_listen', name: '进入聆听模式', type: 'enterListenMode', description: '进入聆听模式' },
  { id: 'action_exit_listen', name: '退出聆听模式', type: 'exitListenMode', description: '退出聆听模式' },
  { id: 'action_enter_silent', name: '进入静默模式', type: 'enterSilentMode', description: '进入静默模式' },
  { id: 'action_exit_silent', name: '退出静默模式', type: 'exitSilentMode', description: '退出静默模式' },
  // 新增：chat模式/agent模式相关动作
  { id: 'action_enter_chat', name: '进入聊天模式', type: 'enterChatMode', description: '切换到聊天模式，仅进行对话交互' },
  { id: 'action_enter_agent', name: '进入任务模式', type: 'enterAgentMode', description: '切换到任务模式，可以执行任务操作' },
];

// 预置意图数据
export const PRESET_INTENTS: Intent[] = [
  {
    id: 'intent_pause',
    name: '暂停任务',
    description: '暂停当前正在执行的任务',
    actionId: 'action_pause',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_pause_1', text: '暂停', createdAt: Date.now() },
      { id: 'corpus_pause_2', text: '暂停任务', createdAt: Date.now() },
      { id: 'corpus_pause_3', text: '暂停当前任务', createdAt: Date.now() },
      { id: 'corpus_pause_4', text: '停止任务', createdAt: Date.now() },
      { id: 'corpus_pause_5', text: '停止当前任务', createdAt: Date.now() },
      // 口语化补充（任务控制语音指令全量生效）；"停一下"类与退出静默语料冲突，不加
      { id: 'corpus_pause_6', text: '任务先暂停', createdAt: Date.now() },
      { id: 'corpus_pause_7', text: '先暂停一下', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_resume',
    name: '继续任务',
    description: '继续执行被暂停的任务',
    actionId: 'action_resume',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_resume_1', text: '继续', createdAt: Date.now() },
      { id: 'corpus_resume_2', text: '继续任务', createdAt: Date.now() },
      { id: 'corpus_resume_3', text: '继续处理', createdAt: Date.now() },
      { id: 'corpus_resume_4', text: '恢复任务', createdAt: Date.now() },
      { id: 'corpus_resume_5', text: '恢复当前任务', createdAt: Date.now() },
      // 口语化补充（任务控制语音指令全量生效）
      { id: 'corpus_resume_6', text: '继续执行', createdAt: Date.now() },
      { id: 'corpus_resume_7', text: '接着执行', createdAt: Date.now() },
      { id: 'corpus_resume_8', text: '接着做', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_end',
    name: '结束任务',
    description: '结束当前任务',
    actionId: 'action_end',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_end_1', text: '删除任务', createdAt: Date.now() },
      { id: 'corpus_end_2', text: '移除任务', createdAt: Date.now() },
      { id: 'corpus_end_3', text: '结束任务', createdAt: Date.now() },
      { id: 'corpus_end_4', text: '结束当前任务', createdAt: Date.now() },
      { id: 'corpus_end_5', text: '结束', createdAt: Date.now() },
      // 口语化补充（任务控制语音指令全量生效）
      { id: 'corpus_end_6', text: '别做了', createdAt: Date.now() },
      { id: 'corpus_end_7', text: '不做了', createdAt: Date.now() },
      { id: 'corpus_end_8', text: '取消当前任务', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_delete_all',
    name: '删除所有任务',
    description: '删除队列中所有任务',
    actionId: 'action_delete_all',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_delete_all_1', text: '删除所有任务', createdAt: Date.now() },
      { id: 'corpus_delete_all_2', text: '移除所有任务', createdAt: Date.now() },
      { id: 'corpus_delete_all_3', text: '删除全部任务', createdAt: Date.now() },
      // 口语化补充（任务控制语音指令全量生效）
      { id: 'corpus_delete_all_4', text: '把任务都删了', createdAt: Date.now() },
      { id: 'corpus_delete_all_5', text: '任务都不要了', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_clear',
    name: '清空队列',
    description: '清空任务队列',
    actionId: 'action_clear',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_clear_1', text: '清空', createdAt: Date.now() },
      { id: 'corpus_clear_2', text: '清空任务', createdAt: Date.now() },
      { id: 'corpus_clear_3', text: '清空所有任务', createdAt: Date.now() },
      { id: 'corpus_clear_4', text: '清除任务', createdAt: Date.now() },
      { id: 'corpus_clear_5', text: '清除所有任务', createdAt: Date.now() },
      // 口语化补充（任务控制语音指令全量生效）；"清空队列"对原语料 Jaccard 仅 0.33 必漏
      { id: 'corpus_clear_6', text: '清空队列', createdAt: Date.now() },
      { id: 'corpus_clear_7', text: '队列清空', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_chat_only',
    name: '纯聊天',
    description: '仅进行聊天对话，不触发任务操作',
    actionId: 'action_chat_only',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_chat_1', text: '你好', createdAt: Date.now() },
      { id: 'corpus_chat_2', text: '嗨', createdAt: Date.now() },
      { id: 'corpus_chat_3', text: '在吗', createdAt: Date.now() },
      { id: 'corpus_chat_4', text: '你好吗', createdAt: Date.now() },
      { id: 'corpus_chat_5', text: '最近怎么样', createdAt: Date.now() },
      { id: 'corpus_chat_6', text: '天气怎么样', createdAt: Date.now() },
      { id: 'corpus_chat_7', text: '讲个笑话', createdAt: Date.now() },
      { id: 'corpus_chat_8', text: '给我讲个故事', createdAt: Date.now() },
      { id: 'corpus_chat_9', text: '帮我写首诗', createdAt: Date.now() },
      { id: 'corpus_chat_10', text: '谢谢', createdAt: Date.now() },
      { id: 'corpus_chat_11', text: '知道了', createdAt: Date.now() },
      { id: 'corpus_chat_12', text: '明白了', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_confirm_next',
    name: '确认执行下一个任务',
    description: '确认开始执行队列中的下一个任务',
    actionId: 'action_confirm_next',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_confirm_1', text: '开始下一个任务', createdAt: Date.now() },
      { id: 'corpus_confirm_2', text: '执行下一个任务', createdAt: Date.now() },
      { id: 'corpus_confirm_3', text: '继续下一个', createdAt: Date.now() },
      { id: 'corpus_confirm_4', text: '好的开始', createdAt: Date.now() },
      { id: 'corpus_confirm_5', text: '确认执行', createdAt: Date.now() },
      { id: 'corpus_confirm_6', text: '是的开始', createdAt: Date.now() },
      { id: 'corpus_confirm_7', text: '好的', createdAt: Date.now() },
      { id: 'corpus_confirm_8', text: '是的', createdAt: Date.now() },
      { id: 'corpus_confirm_9', text: '确认', createdAt: Date.now() },
      { id: 'corpus_confirm_10', text: '确定', createdAt: Date.now() },
      { id: 'corpus_confirm_11', text: '开始', createdAt: Date.now() },
      { id: 'corpus_confirm_12', text: '执行', createdAt: Date.now() },
      { id: 'corpus_confirm_13', text: '继续', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_reject_next',
    name: '拒绝执行下一个任务',
    description: '拒绝执行队列中的下一个任务',
    actionId: 'action_reject_next',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_reject_1', text: '取消下一个', createdAt: Date.now() },
      { id: 'corpus_reject_2', text: '不执行下一个', createdAt: Date.now() },
      { id: 'corpus_reject_3', text: '跳过下一个', createdAt: Date.now() },
      { id: 'corpus_reject_4', text: '暂时不要', createdAt: Date.now() },
      { id: 'corpus_reject_5', text: '以后再说', createdAt: Date.now() },
    ],
  },
  // 新增：聆听模式相关意图
  {
    id: 'intent_enter_listen',
    name: '进入聆听模式',
    description: '进入聆听模式',
    actionId: 'action_enter_listen',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_enter_listen_1', text: '接下来听我说完', createdAt: Date.now() },
      { id: 'corpus_enter_listen_2', text: '开始聆听模式', createdAt: Date.now() },
      { id: 'corpus_enter_listen_3', text: '聆听模式', createdAt: Date.now() },
      { id: 'corpus_enter_listen_4', text: '先听我说', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_exit_listen',
    name: '退出聆听模式',
    description: '退出聆听模式',
    actionId: 'action_exit_listen',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_exit_listen_1', text: '我说完了', createdAt: Date.now() },
      { id: 'corpus_exit_listen_2', text: '结束聆听模式', createdAt: Date.now() },
      { id: 'corpus_exit_listen_3', text: '退出聆听模式', createdAt: Date.now() },
      { id: 'corpus_exit_listen_4', text: '好了听你的', createdAt: Date.now() },
    ],
  },
  // 新增：静默模式相关意图
  {
    id: 'intent_enter_silent',
    name: '进入静默模式',
    description: '进入静默模式',
    actionId: 'action_enter_silent',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_enter_silent_1', text: '开始静默', createdAt: Date.now() },
      { id: 'corpus_enter_silent_2', text: '你做你的不用管我', createdAt: Date.now() },
      { id: 'corpus_enter_silent_3', text: '静默模式', createdAt: Date.now() },
      { id: 'corpus_enter_silent_4', text: '你先忙', createdAt: Date.now() },
      // 口语化补充（任务控制语音指令全量生效）
      { id: 'corpus_enter_silent_5', text: '安静一点', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_exit_silent',
    name: '退出静默模式',
    description: '退出静默模式',
    actionId: 'action_exit_silent',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_exit_silent_1', text: '你听我说', createdAt: Date.now() },
      { id: 'corpus_exit_silent_2', text: '结束静默模式', createdAt: Date.now() },
      { id: 'corpus_exit_silent_3', text: '退出静默模式', createdAt: Date.now() },
      { id: 'corpus_exit_silent_4', text: '停一下', createdAt: Date.now() },
      // 口语化补充（任务控制语音指令全量生效）
      { id: 'corpus_exit_silent_5', text: '你可以说话了', createdAt: Date.now() },
    ],
  },
  // 新增：chat模式相关意图
  {
    id: 'intent_enter_chat',
    name: '进入聊天模式',
    description: '切换到聊天模式，仅进行对话交互，不执行任务操作',
    actionId: 'action_enter_chat',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_enter_chat_1', text: '切换到聊天模式', createdAt: Date.now() },
      { id: 'corpus_enter_chat_2', text: '进入聊天模式', createdAt: Date.now() },
      { id: 'corpus_enter_chat_3', text: '聊天模式', createdAt: Date.now() },
      { id: 'corpus_enter_chat_4', text: '开始聊天', createdAt: Date.now() },
      { id: 'corpus_enter_chat_5', text: '闲聊模式', createdAt: Date.now() },
      { id: 'corpus_enter_chat_6', text: '切换聊天模式', createdAt: Date.now() },
      // 口语化语料补充（语音会话流程重构）：提高"等于"匹配下的命中率
      { id: 'corpus_enter_chat_7', text: '别做任务了聊会天', createdAt: Date.now() },
      { id: 'corpus_enter_chat_8', text: '不执行了聊会天', createdAt: Date.now() },
      { id: 'corpus_enter_chat_9', text: '聊会天吧', createdAt: Date.now() },
      { id: 'corpus_enter_chat_10', text: '陪我聊会天', createdAt: Date.now() },
      { id: 'corpus_enter_chat_11', text: '不想做任务了', createdAt: Date.now() },
    ],
  },
  // 新增：agent模式相关意图
  {
    id: 'intent_enter_agent',
    name: '进入任务模式',
    description: '切换到任务模式，可以执行任务操作',
    actionId: 'action_enter_agent',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_enter_agent_1', text: '切换到任务模式', createdAt: Date.now() },
      { id: 'corpus_enter_agent_2', text: '进入任务模式', createdAt: Date.now() },
      { id: 'corpus_enter_agent_3', text: '任务模式', createdAt: Date.now() },
      { id: 'corpus_enter_agent_4', text: '开始任务', createdAt: Date.now() },
      { id: 'corpus_enter_agent_5', text: '工作模式', createdAt: Date.now() },
      { id: 'corpus_enter_agent_6', text: '切换任务模式', createdAt: Date.now() },
      // 口语化语料补充（语音会话流程重构）：提高"等于"匹配下的命中率
      { id: 'corpus_enter_agent_7', text: '别聊了做任务', createdAt: Date.now() },
      { id: 'corpus_enter_agent_8', text: '不聊了开始干活', createdAt: Date.now() },
      { id: 'corpus_enter_agent_9', text: '开始干活', createdAt: Date.now() },
      { id: 'corpus_enter_agent_10', text: '干活模式', createdAt: Date.now() },
      { id: 'corpus_enter_agent_11', text: '做任务', createdAt: Date.now() },
    ],
  },
  // 快速回答预置意图（原独立规则引擎的默认规则全量迁入；命中语料直接播报 response 话术）。
  // name 与旧迁移种子保持一致（打招呼/道谢/自我介绍），syncPresetIntents 按 id+name 去重防重复。
  {
    id: 'intent_qr_check',
    name: '帮我查一下',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来查一下',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_check_1', text: '帮我查一下', createdAt: Date.now() },
      { id: 'corpus_qr_check_2', text: '查一下', createdAt: Date.now() },
      { id: 'corpus_qr_check_3', text: '查下', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_find',
    name: '帮我找',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来找一下',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_find_1', text: '帮我找', createdAt: Date.now() },
      { id: 'corpus_qr_find_2', text: '找一下', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_write',
    name: '帮我写',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来写',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_write_1', text: '帮我写', createdAt: Date.now() },
      { id: 'corpus_qr_write_2', text: '写一下', createdAt: Date.now() },
      { id: 'corpus_qr_write_3', text: '写个', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_edit',
    name: '帮我改',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来改',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_edit_1', text: '帮我改', createdAt: Date.now() },
      { id: 'corpus_qr_edit_2', text: '改一下', createdAt: Date.now() },
      { id: 'corpus_qr_edit_3', text: '修改', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_create',
    name: '帮我建',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来创建',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_create_1', text: '帮我建', createdAt: Date.now() },
      { id: 'corpus_qr_create_2', text: '新建', createdAt: Date.now() },
      { id: 'corpus_qr_create_3', text: '创建', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_delete',
    name: '帮我删',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来处理',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_delete_1', text: '帮我删', createdAt: Date.now() },
      { id: 'corpus_qr_delete_2', text: '删除', createdAt: Date.now() },
      { id: 'corpus_qr_delete_3', text: '去掉', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_send',
    name: '帮我发',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来发',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_send_1', text: '帮我发', createdAt: Date.now() },
      { id: 'corpus_qr_send_2', text: '发送', createdAt: Date.now() },
      { id: 'corpus_qr_send_3', text: '发一下', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_read',
    name: '帮我读',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来看看',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_read_1', text: '帮我读', createdAt: Date.now() },
      { id: 'corpus_qr_read_2', text: '读一下', createdAt: Date.now() },
      { id: 'corpus_qr_read_3', text: '看看', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_summarize',
    name: '帮我总结',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来总结',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_summarize_1', text: '帮我总结', createdAt: Date.now() },
      { id: 'corpus_qr_summarize_2', text: '总结一下', createdAt: Date.now() },
      { id: 'corpus_qr_summarize_3', text: '归纳', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_meeting_book',
    name: '约个会',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来约会议',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_meeting_book_1', text: '约个会', createdAt: Date.now() },
      { id: 'corpus_qr_meeting_book_2', text: '帮我约', createdAt: Date.now() },
      { id: 'corpus_qr_meeting_book_3', text: '预订会议', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_meeting_cancel',
    name: '取消会议',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来取消',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_meeting_cancel_1', text: '取消会议', createdAt: Date.now() },
      { id: 'corpus_qr_meeting_cancel_2', text: '取消那个会', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_meeting_update',
    name: '改一下会议',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来改会议',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_meeting_update_1', text: '改一下会议', createdAt: Date.now() },
      { id: 'corpus_qr_meeting_update_2', text: '会议改到', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_minutes',
    name: '生成纪要',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来生成纪要',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_minutes_1', text: '生成纪要', createdAt: Date.now() },
      { id: 'corpus_qr_minutes_2', text: '做纪要', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_minutes_send',
    name: '发纪要',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来发送',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_minutes_send_1', text: '发纪要', createdAt: Date.now() },
      { id: 'corpus_qr_minutes_send_2', text: '发简报', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_doc_download',
    name: '下载这个文档',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来下载',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_doc_download_1', text: '下载这个文档', createdAt: Date.now() },
      { id: 'corpus_qr_doc_download_2', text: '导入文档', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_file_move',
    name: '把这个文件移到',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来移动',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_file_move_1', text: '把这个文件移到', createdAt: Date.now() },
      { id: 'corpus_qr_file_move_2', text: '搬到', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_decrypt',
    name: '解密',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，我来解密',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_decrypt_1', text: '解密', createdAt: Date.now() },
      { id: 'corpus_qr_decrypt_2', text: '解密一下', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_ask_time',
    name: '什么时候',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '我来查一下时间',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_ask_time_1', text: '什么时候', createdAt: Date.now() },
      { id: 'corpus_qr_ask_time_2', text: '几点', createdAt: Date.now() },
      { id: 'corpus_qr_ask_time_3', text: '时间是', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_ask_place',
    name: '在哪',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '我来查一下',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_ask_place_1', text: '在哪', createdAt: Date.now() },
      { id: 'corpus_qr_ask_place_2', text: '哪个', createdAt: Date.now() },
      { id: 'corpus_qr_ask_place_3', text: '位置是', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_ask_count',
    name: '有多少',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '我来数一下',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_ask_count_1', text: '有多少', createdAt: Date.now() },
      { id: 'corpus_qr_ask_count_2', text: '多少个', createdAt: Date.now() },
      { id: 'corpus_qr_ask_count_3', text: '几个', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_ask_meaning',
    name: '是什么',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '我来查看一下',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_ask_meaning_1', text: '是什么', createdAt: Date.now() },
      { id: 'corpus_qr_ask_meaning_2', text: '什么叫', createdAt: Date.now() },
      { id: 'corpus_qr_ask_meaning_3', text: '解释一下', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_cancel',
    name: '算了',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_cancel_1', text: '算了', createdAt: Date.now() },
      { id: 'corpus_qr_cancel_2', text: '不用了', createdAt: Date.now() },
      { id: 'corpus_qr_cancel_3', text: '取消', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_wait',
    name: '等一下',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '好的，等你',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_wait_1', text: '等一下', createdAt: Date.now() },
      { id: 'corpus_qr_wait_2', text: '稍等', createdAt: Date.now() },
      { id: 'corpus_qr_wait_3', text: '等等', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_greet',
    name: '打招呼',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '在的，有什么需要帮忙的？',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_greet_1', text: '你好', createdAt: Date.now() },
      { id: 'corpus_qr_greet_2', text: '嗨', createdAt: Date.now() },
      { id: 'corpus_qr_greet_3', text: '在吗', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_thanks',
    name: '道谢',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '不客气',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_thanks_1', text: '谢谢', createdAt: Date.now() },
      { id: 'corpus_qr_thanks_2', text: '多谢', createdAt: Date.now() },
    ],
  },
  {
    id: 'intent_qr_intro',
    name: '自我介绍',
    description: '快速回答：命中语料直接播报话术',
    actionId: 'action_quick_reply',
    response: '我是小赖，你的项目助手',
    isPreset: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    corpusList: [
      { id: 'corpus_qr_intro_1', text: '你是谁', createdAt: Date.now() },
      { id: 'corpus_qr_intro_2', text: '你是什么', createdAt: Date.now() },
    ],
  },
];