// 配置类型定义
export interface AppConfig {
  // API 配置
  api: {
    key: string;
    baseUrl: string;
  };
  // 模型配置
  model: {
    defaultModel: string;
    defaultModelProvider?: string;
  };
  // 多模型提供商配置
  providers?: {
    openai: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      // API 协议格式：anthropic 为 Anthropic 兼容，openai 为 OpenAI 兼容
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    deepseek: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    moonshot: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      /** 是否启用 Moonshot Coding Plan 模式（使用专属 Coding API 端点） */
      codingPlanEnabled?: boolean;
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    zhipu: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      /** 是否启用 GLM Coding Plan 模式（使用专属 Coding API 端点） */
      codingPlanEnabled?: boolean;
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    minimax: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    youdaozhiyun: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    qwen: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      /** 是否启用 Qwen Coding Plan 模式（使用专属 Coding API 端点） */
      codingPlanEnabled?: boolean;
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    openrouter: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    gemini: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    anthropic: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    volcengine: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      /** 是否启用 Volcengine Coding Plan 模式（使用专属 Coding API 端点） */
      codingPlanEnabled?: boolean;
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    xiaomi: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    stepfun: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    ollama: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    custom: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
    [key: string]: {
      enabled: boolean;
      apiKey: string;
      baseUrl: string;
      apiFormat?: 'anthropic' | 'openai';
      codingPlanEnabled?: boolean;
      models?: Array<{
        id: string;
        name: string;
        supportsImage?: boolean;
        isSmallModel?: boolean;  // 是否为小模型（轻量快速，用于快速回答等轻量场景）
      }>;
    };
  };
  // 主题配置
  theme: 'light' | 'dark' | 'system';
  // 语言配置
  language: 'zh' | 'en';
  // 是否使用系统代理
  useSystemProxy: boolean;
  // 语言初始化标记 (用于判断是否是首次启动)
  language_initialized?: boolean;
  // 应用配置
  app: {
    port: number;
    isDevelopment: boolean;
    testMode?: boolean;
  };
  // 快捷键配置
  shortcuts?: {
    newChat: string;
    search: string;
    settings: string;
    [key: string]: string | undefined;
  };
  // 快速回答配置
  quickReply?: {
    enabled: boolean;
    useModelRefinement?: boolean;  // 是否使用模型二次加工
    refinementTimeout?: number;    // 二次加工超时时间（毫秒），默认5000
    rules?: Array<{
      keywords: string[];  // 触发关键词列表
      reply: string;       // 对应的回复话术
      isChatOnly?: boolean; // 是否是社交/闲聊类（跳过模型二次加工）
      category?: string;   // 展示分组提示（confirm/meeting/todo/file/qa/cancel/social，缺省视为自定义）
    }>;
  };
  // 任务调度话术配置
  taskScheduler?: {
    busyChatResponse: string;           // 我正在处理任务，稍后再回答
    addToQueueResponse: string;         // 我正在处理任务，我先记下，稍后给你处理
    queueFullResponse: string;          // 我已经有好几个任务在处理了，等处理完了再给我安排吧
    pauseAwaitSupplementResponse: string;// 任务已暂停，请说出补充要求，我会继续执行
    noRunningTaskResponse: string;      // 当前没有正在执行的任务
    noPausedTaskResponse: string;       // 当前没有暂停的任务
    resumeResponse: string;             // 我继续处理暂停的任务
    deleteResponse: string;             // 我删除了任务
    deleteAllResponse: string;          // 我删除了所有任务
    clearResponse: string;              // 我清空了所有任务
    askEndTaskResponse: string;         // 你已长时间没有反馈，是否结束当前任务？
    askStartNextTaskResponse: string;   // 当前任务已完成，是否开始处理下一个任务？
    startingNextTaskResponse: string;   // 好的，开始处理下一个任务
    nextTaskCancelledResponse: string;  // 已取消执行下一个任务
    taskEndedResponse: string;          // 任务已结束
    confirmNextResponse: string;        // 用户确认执行下一个任务时的回复
    rejectNextResponse: string;         // 用户拒绝执行下一个任务时的回复
    enterChatModeResponse: string;      // 切换到聊天模式的播报
    enterAgentModeResponse: string;     // 切换到任务模式的播报
    enterListenModeResponse: string;    // 进入聆听模式的播报
    exitListenModeResponse: string;     // 退出聆听模式（有内容）的播报
    exitListenModeEmptyResponse: string;// 退出聆听模式（无内容）的播报
    listenModeBufferingResponse: string;// 聆听模式下收到新内容的播报
    enterSilentModeResponse: string;    // 进入静默模式的播报
    exitSilentModeResponse: string;     // 退出静默模式的播报
  };
  // 音色配置
  voice?: {
    // 当前生效音色（角色管理镜像写入）
    selectedVoice: string;
    // 生效音色归属 TTS 引擎（角色管理镜像随 selectedVoice 成对写入；当前离线 piper）
    selectedVoiceEngine?: 'piper' | 'doubao';
    // 豆包（火山引擎）在线 TTS 凭据（用户自配，仅存本地；未配置时豆包音色合成报错引导）
    doubao?: {
      appid: string;
      accessToken: string;
      /** 接口 cluster：精品音色 volcano_tts（默认）/ 大模型音色按开通版面填写 */
      cluster: string;
    };
    customVoices: Array<{
      voiceId: string;
      name: string;
      description: string;
      gender?: 'male' | 'female' | 'child';
      // 归属引擎（custom_voices.engine 列同构，存引擎 id 字符串）
      engine?: string;
    }>;
    chatModeSystemPrompt?: string;  // Chat模式的角色提示词（系统提示词）
    noiseReductionMode?: 'rnnoise' | 'browser' | 'off';  // 降噪模式
    // 语音通话进入时的默认交互模式：chat=聊天（仅对话）/ agent=任务（可执行任务，
    // 默认——用户更多用语音交代事情）；通话中仍可话术切换（「进入聊天/任务模式」）
    defaultInteractionMode?: 'chat' | 'agent';
    // 睡眠模式：机器人说完话或任务完成后无输入进入睡眠的时长（毫秒）
    sleepTimeoutMs?: number;
    // 超时自动静默开关（默认开=无输入到点入睡；关=持续保持语音模式不自动入睡）
    sleepTimeoutEnabled?: boolean;
    // 进入睡眠前的告别播报
    sleepFarewellResponse?: string;
    // 唤醒别名追加（唤醒名主体 = 当前角色名称，动态取）
    extraWakeNames?: string[];
    // 唤醒后无意义任务的引导播报
    wakeGuideResponse?: string;
    // 唤醒成功确认播报
    sleepWakeupResponse?: string;
  };
  // 声纹识别配置
  voiceprint?: {
    enabled: boolean;              // 是否开启声纹识别
    modelType: 'ge2e' | string;  // 当前使用模型
    thresholdMode: 'strict' | 'standard' | 'relaxed';  // 识别阈值模式
    recognitionInterval: number;   // 声纹识别间隔(ms)，默认200ms
    template: {
      id: string;                  // 模板ID
      name: string;                // 用户自定义名称
      ge2eEmbeddings?: number[][];   // GE2E 模型特征向量集合
      mfccEmbeddings?: number[][];   // MFCC 特征向量集合（用于降级备份）
      createdAt: number;           // 创建时间
      updatedAt: number;           // 更新时间
    } | null;
    allowAsrOnFailure: boolean;    // 声纹识别失败时是否允许ASR识别
  };
  // 语音输入配置
  voiceInput?: {
    enabled: boolean;
    asrModel: string;
    smartRewrite: boolean;
    overlayPosition?: { x: number; y: number } | null;
    /** 本地 transducer 引擎热词（每行一个，由主进程识别器加载生效） */
    hotwords?: string;
    /** 浮层样式：classic（经典胶囊）/ stack（上下分栏）/ inline（行内文本） */
    overlayStyle?: 'classic' | 'stack' | 'inline';
    /** 浮层是否显示说话文本 */
    overlayShowText?: boolean;
  };
  // 虚拟形象配置
  avatar?: {
    enabled: boolean;
    autoShowOnSpeak: boolean;
    scale: number;
    position?: { x: number; y: number } | null;
  };
}

// 默认配置
export const defaultConfig: AppConfig = {
  api: {
    key: '',
    baseUrl: 'https://api.deepseek.com/anthropic',
  },
  model: {
    // 模型列表来源各 provider 的 models 配置；未配置 provider 时模型列表为空（显示"未配置模型"）
    defaultModel: '',
  },
  providers: {
    openai: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.openai.com',
      apiFormat: 'openai',
      models: [
        { id: 'gpt-5.2-2025-12-11', name: 'GPT-5.2', supportsImage: true },
        { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex', supportsImage: true }
      ]
    },
    gemini: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiFormat: 'openai',
      models: [
        { id: 'gemini-3-pro-preview', name: 'Gemini 3 Pro', supportsImage: true },
        { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro', supportsImage: true },
        { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash', supportsImage: true }
      ]
    },
    anthropic: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.anthropic.com',
      apiFormat: 'anthropic',
      models: [
        { id: 'claude-sonnet-4-5-20250929', name: 'Claude Sonnet 4.5', supportsImage: true },
        { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', supportsImage: true },
        { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', supportsImage: true }
      ]
    },
    deepseek: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.deepseek.com/anthropic',
      apiFormat: 'anthropic',
      models: [
        { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', supportsImage: false },
        { id: 'deepseek-chat', name: 'DeepSeek Chat', supportsImage: false }
      ]
    },
    moonshot: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.moonshot.cn/anthropic',
      apiFormat: 'anthropic',
      codingPlanEnabled: false,
      models: [
        { id: 'kimi-k2.5', name: 'Kimi K2.5', supportsImage: true }
      ]
    },
    zhipu: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      apiFormat: 'anthropic',
      codingPlanEnabled: false,
      models: [
        { id: 'glm-5', name: 'GLM 5', supportsImage: false },
        { id: 'glm-4.7', name: 'GLM 4.7', supportsImage: false }
      ]
    },
    minimax: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.minimaxi.com/anthropic',
      apiFormat: 'anthropic',
      models: [
        { id: 'MiniMax-M2.5', name: 'MiniMax M2.5', supportsImage: false },
        { id: 'MiniMax-M2.1', name: 'MiniMax M2.1', supportsImage: false }
      ]
    },
    youdaozhiyun: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://openapi.youdao.com/llmgateway/api/v1/chat/completions',
      apiFormat: 'openai',
      models: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat', supportsImage: false },
        { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', supportsImage: false },
        { id: 'deepseek-inhouse-chat', name: 'DeepSeek Chat (安全)', supportsImage: false },
        { id: 'deepseek-inhouse-reasoner', name: 'DeepSeek Reasoner (安全)', supportsImage: false }
      ]
    },
    qwen: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic',
      apiFormat: 'anthropic',
      codingPlanEnabled: false,
      models: [
        { id: 'qwen3.5-plus', name: 'Qwen3.5 Plus', supportsImage: true },
        { id: 'qwen3-coder-plus', name: 'Qwen3 Coder Plus', supportsImage: false }
      ]
    },
    xiaomi: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.xiaomimimo.com/anthropic',
      apiFormat: 'anthropic',
      models: [
        { id: 'mimo-v2-flash', name: 'MiMo V2 Flash', supportsImage: false }
      ]
    },
    stepfun: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://api.stepfun.com/v1',
      apiFormat: 'openai',
      models: [
        { id: 'step-3.5-flash', name: 'Step 3.5 Flash', supportsImage: false }
      ]
    },
    volcengine: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/compatible',
      apiFormat: 'anthropic',
      codingPlanEnabled: false,
      models: [
        { id: 'ark-code-latest', name: 'Auto', supportsImage: false },
        { id: 'doubao-seed-2-0-pro-260215', name: 'Doubao-Seed-2.0-pro', supportsImage: false },
        { id: 'doubao-seed-2-0-lite-260215', name: 'Doubao-Seed-2.0-lite', supportsImage: false },
        { id: 'doubao-seed-2-0-mini-260215', name: 'Doubao-Seed-2.0-mini', supportsImage: false }
      ]
    },
    openrouter: {
      enabled: false,
      apiKey: '',
      baseUrl: 'https://openrouter.ai/api',
      apiFormat: 'anthropic',
      models: [
        { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5', supportsImage: true },
        { id: 'anthropic/claude-opus-4.6', name: 'Claude Opus 4.6', supportsImage: true },
        { id: 'openai/gpt-5.2-codex', name: 'GPT 5.2 Codex', supportsImage: true },
        { id: 'google/gemini-3-pro-preview', name: 'Gemini 3 Pro', supportsImage: true },
      ]
    },
    ollama: {
      enabled: false,
      apiKey: '',
      baseUrl: 'http://localhost:11434/v1',
      apiFormat: 'openai',
      models: [
        { id: 'qwen3-coder-next', name: 'Qwen3-Coder-Next', supportsImage: false },
        { id: 'glm-4.7-flash', name: 'GLM 4.7 Flash', supportsImage: false }
      ]
    },
    custom: {
      enabled: false,
      apiKey: '',
      baseUrl: '',
      apiFormat: 'openai',
      models: []
    }
  },
  theme: 'system',
  language: 'zh',
  useSystemProxy: false,
  app: {
    port: 3000,
    isDevelopment: process.env.NODE_ENV === 'development',
    testMode: process.env.NODE_ENV === 'development',
  },
  shortcuts: {
    newChat: 'Ctrl+N',
    search: 'Ctrl+F',
    settings: 'Ctrl+,',
  },
  quickReply: {
    enabled: true,
  },
  taskScheduler: {
    busyChatResponse: '我正在处理任务，稍后再回答',
    addToQueueResponse: '我正在处理任务，我先记下，稍后给你处理',
    queueFullResponse: '我已经有好几个任务在处理了，等处理完了再给我安排吧',
    pauseAwaitSupplementResponse: '任务已暂停，请说出补充要求，我会继续执行',
    noRunningTaskResponse: '当前没有正在执行的任务',
    noPausedTaskResponse: '当前没有暂停的任务',
    resumeResponse: '我继续处理暂停的任务',
    deleteResponse: '我删除了任务',
    deleteAllResponse: '我删除了所有任务',
    clearResponse: '我清空了所有任务',
    askEndTaskResponse: '你已长时间没有反馈，是否结束当前任务？',
    askStartNextTaskResponse: '当前任务已完成，是否开始处理下一个任务？',
    startingNextTaskResponse: '好的，开始处理下一个任务',
    nextTaskCancelledResponse: '已取消执行下一个任务',
    taskEndedResponse: '任务已结束',
    confirmNextResponse: '好的，开始执行下一个任务',
    rejectNextResponse: '好的，已取消下一个任务',
    enterChatModeResponse: '已切换到聊天模式',
    enterAgentModeResponse: '已切换到任务模式',
    enterListenModeResponse: '已进入聆听模式，请说',
    exitListenModeResponse: '好的，已收到您的需求',
    exitListenModeEmptyResponse: '没有收到内容，已退出聆听模式',
    listenModeBufferingResponse: '好的，继续说',
    enterSilentModeResponse: '已进入静默模式',
    exitSilentModeResponse: '好的，我在听',
  },
  voice: {
    // 默认音色：离线小雅（piper）
    selectedVoice: 'piper_xiaoya',
    selectedVoiceEngine: 'piper',
    doubao: { appid: '', accessToken: '', cluster: 'volcano_tts' },
    customVoices: [],
    chatModeSystemPrompt: '你叫小赖，是一个活泼可爱的AI助手。请用自然、亲切的语气与用户交流，就像朋友之间的对话一样。输出文本要求：\n1. 不要包含表情符号\n2. 回复要简洁自然，不要太长\n3. 不要罗列很多内容，正常人与人的交互不会这样说话\n4. 保持活泼可爱的语气，但不要过度卖萌',
    noiseReductionMode: 'rnnoise',  // 默认使用RNNoise降噪
    defaultInteractionMode: 'agent',  // 语音通话默认任务模式（设置页「语音管理」可改）
    sleepTimeoutMs: 60000,          // 60s 无输入进入睡眠
    sleepTimeoutEnabled: true,      // 超时自动静默（关=持续保持语音模式）
    sleepFarewellResponse: '那你先忙，有什么需要就呼唤我的名字',
    extraWakeNames: [],
    wakeGuideResponse: '请问您有什么需要我做的',
    sleepWakeupResponse: '我在，请讲',
  },
  voiceprint: {
    enabled: false,
    modelType: 'ge2e',
    thresholdMode: 'standard',
    recognitionInterval: 200,
    template: null,
    allowAsrOnFailure: true,
  },
  voiceInput: {
    enabled: false,
    asrModel: 'zipformer-wenetspeech',
    smartRewrite: false,
    overlayPosition: null as { x: number; y: number } | null,
    hotwords: '',
    overlayStyle: 'stack',
    overlayShowText: true,
  },
  avatar: {
    enabled: false,
    autoShowOnSpeak: true,
    scale: 1.0,
    position: null,
  }
};

// 配置存储键
export const CONFIG_KEYS = {
  APP_CONFIG: 'app_config',
  AUTH: 'auth_state',
  CONVERSATIONS: 'conversations',
  PROVIDERS_EXPORT_KEY: 'providers_export_key',
  SKILLS: 'skills',
};

// 模型提供商分类
export const CHINA_PROVIDERS = ['deepseek', 'moonshot', 'qwen', 'zhipu', 'minimax', 'volcengine', 'youdaozhiyun', 'stepfun', 'xiaomi', 'ollama', 'custom'] as const;
export const GLOBAL_PROVIDERS = ['openai', 'gemini', 'anthropic', 'openrouter'] as const;
export const EN_PRIORITY_PROVIDERS = ['openai', 'anthropic', 'gemini'] as const;

/**
 * 根据语言获取可见的模型提供商
 */
export const getVisibleProviders = (language: 'zh' | 'en'): readonly string[] => {
  // 开发环境下显示所有提供商
  // if (import.meta.env.DEV) {
  //   return [...CHINA_PROVIDERS, ...GLOBAL_PROVIDERS];
  // }

  // 中文 → 中国版，英文 → 国际版
  if (language === 'zh') {
    return CHINA_PROVIDERS;
  }

  const orderedProviders = [
    ...EN_PRIORITY_PROVIDERS,
    ...CHINA_PROVIDERS,
    ...GLOBAL_PROVIDERS,
  ];
  const uniqueProviders = [...new Set(orderedProviders)];
  // Move ollama and custom to the end, with custom last
  for (const key of ['ollama', 'custom'] as const) {
    const idx = uniqueProviders.indexOf(key);
    if (idx !== -1) {
      uniqueProviders.splice(idx, 1);
      uniqueProviders.push(key);
    }
  }
  return uniqueProviders;
};
