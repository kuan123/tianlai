import { contextBridge, ipcRenderer } from 'electron';

// 本地 sherpa-onnx 离线 TTS（主进程 worker 合成，Piper 音色）。
// 主窗口与头像窗口共用同一组 IPC，两个桥都暴露。
const sherpaTtsApi = {
  synthesize: (opts: { text: string; voiceId: string; speed?: number }) =>
    ipcRenderer.invoke('sherpaTts:synthesize', opts) as Promise<{ samples: Float32Array; sampleRate: number }>,
  preload: (voiceId: string) =>
    ipcRenderer.invoke('sherpaTts:preload', voiceId) as Promise<{ success: boolean; error?: string }>,
  // 流式合成：invoke 立即回 reqId（null=发起失败）；worker 逐句出的 chunk / 最终
  // 全量 result / error 经事件推回，reqId 匹配后消费；取消让 worker 提前停止合成
  synthesizeStream: (opts: { text: string; voiceId: string; speed?: number }) =>
    ipcRenderer.invoke('sherpaTts:synthesizeStream', opts) as Promise<{ reqId: number | null; error?: string }>,
  cancelStream: (reqId: number) => ipcRenderer.send('sherpaTts:streamCancel', reqId),
  onStreamChunk: (callback: (data: { reqId: number; samples: Float32Array; sampleRate: number }) => void) => {
    const handler = (_event: unknown, data: any) => callback(data);
    ipcRenderer.on('sherpaTts:streamChunk', handler);
    return () => ipcRenderer.removeListener('sherpaTts:streamChunk', handler);
  },
  onStreamResult: (callback: (data: { reqId: number; samples: Float32Array; sampleRate: number }) => void) => {
    const handler = (_event: unknown, data: any) => callback(data);
    ipcRenderer.on('sherpaTts:streamResult', handler);
    return () => ipcRenderer.removeListener('sherpaTts:streamResult', handler);
  },
  onStreamError: (callback: (data: { reqId: number; error: string }) => void) => {
    const handler = (_event: unknown, data: any) => callback(data);
    ipcRenderer.on('sherpaTts:streamError', handler);
    return () => ipcRenderer.removeListener('sherpaTts:streamError', handler);
  },
};

// Avatar window bridge - only used by avatar.html, ignored by main window
contextBridge.exposeInMainWorld('electronAvatar', {
  sherpaTts: sherpaTtsApi,
  // 豆包在线 TTS：主进程 HTTP 合成（渲染层 CORS 不可直连），返回整段 wav 字节
  doubaoTts: {
    synthesize: (opts: { text: string; voiceId: string; speed?: number }) =>
      ipcRenderer.invoke('doubaoTts:synthesize', opts) as Promise<{ audio: Uint8Array }>,
  },
  onSpeak: (callback: (payload: any) => void) => {
    const handler = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('avatar:speak', handler);
    return () => ipcRenderer.removeListener('avatar:speak', handler);
  },
  onStopSpeak: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('avatar:stopSpeak', handler);
    return () => ipcRenderer.removeListener('avatar:stopSpeak', handler);
  },
  onSetState: (callback: (payload: any) => void) => {
    const handler = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('avatar:setState', handler);
    return () => ipcRenderer.removeListener('avatar:setState', handler);
  },
  onShow: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('avatar:show', handler);
    return () => ipcRenderer.removeListener('avatar:show', handler);
  },
  onHide: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('avatar:hide', handler);
    return () => ipcRenderer.removeListener('avatar:hide', handler);
  },
  notifySpeakingChanged: (speaking: boolean) =>
    ipcRenderer.send('avatar:speakingChanged', speaking),
  notifyPositionChanged: (x: number, y: number) =>
    ipcRenderer.send('avatar:positionChanged', { x, y }),
  requestHide: () => ipcRenderer.send('avatar:requestHide'),
  requestContextMenu: (x: number, y: number) =>
    ipcRenderer.send('avatar:contextMenu', { x, y }),
  startDrag: () => ipcRenderer.send('avatar:dragStart'),
  dragMove: (dx: number, dy: number) =>
    ipcRenderer.send('avatar:dragMove', { dx, dy }),
  endDrag: () => ipcRenderer.send('avatar:dragEnd'),
  getConfig: () => ipcRenderer.invoke('avatar:getConfig'),
  listVrmModels: () => ipcRenderer.invoke('avatar:listVrmModels'),
  // 用户 VRM 模型二进制（user-vrm://<目录名> 标记 → Uint8Array，GLTFLoader.parse 消费）
  readVrmModel: (pathMarker: string) => ipcRenderer.invoke('avatar:readVrmModel', pathMarker),
  // BVH 动作注册表（目录化动态列表/用户动作文本/LLM 提示词缓存）
  listBvhMotions: () => ipcRenderer.invoke('avatar:listBvhMotions'),
  readBvhMotion: (pathMarker: string) => ipcRenderer.invoke('avatar:readBvhMotion', pathMarker),
  getBvhPromptList: () => ipcRenderer.invoke('avatar:getBvhPromptList'),
  // 用户 BVH 目录增删热刷新（userData/bvh watcher 广播）
  onBvhListChanged: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('avatar:bvhListChanged', handler);
    return () => ipcRenderer.removeListener('avatar:bvhListChanged', handler);
  },
  setModel: (modelPath: string) => ipcRenderer.invoke('avatar:setModel', modelPath),
  // Model switching (avatar window side)
  onSwitchModel: (callback: (data: { modelPath: string }) => void) => {
    const handler = (_e: any, data: { modelPath: string }) => callback(data);
    ipcRenderer.on('avatar:switchModel', handler);
    return () => ipcRenderer.removeListener('avatar:switchModel', handler);
  },
  // 形象类型切换（仿真 VRM / 卡通宠物）与宠物图集热切换（avatar window side）
  onSwitchRenderer: (callback: (data: { rendererId: string; petId?: string | null }) => void) => {
    const handler = (_e: any, data: { rendererId: string; petId?: string | null }) => callback(data);
    ipcRenderer.on('avatar:switchRenderer', handler);
    return () => ipcRenderer.removeListener('avatar:switchRenderer', handler);
  },
  onSwitchPet: (callback: (data: { petId: string }) => void) => {
    const handler = (_e: any, data: { petId: string }) => callback(data);
    ipcRenderer.on('avatar:switchPet', handler);
    return () => ipcRenderer.removeListener('avatar:switchPet', handler);
  },
  listPets: () => ipcRenderer.invoke('avatar:listPets'),
  onPlayGesture: (callback: (data: { gesture: string }) => void) => {
    const handler = (_e: any, data: { gesture: string }) => callback(data);
    ipcRenderer.on('avatar:playGesture', handler);
    return () => ipcRenderer.removeListener('avatar:playGesture', handler);
  },
  onApplyActions: (callback: (data: { actions: any }) => void) => {
    const handler = (_e: any, data: { actions: any }) => callback(data);
    ipcRenderer.on('avatar:applyActions', handler);
    return () => ipcRenderer.removeListener('avatar:applyActions', handler);
  },

  onPlayBvhDance: (callback: (data: { bvhPath: string; stopAfterMs?: number }) => void) => {
    const handler = (_e: any, data: { bvhPath: string; stopAfterMs?: number }) => callback(data);
    ipcRenderer.on('avatar:playBvhDance', handler);
    return () => ipcRenderer.removeListener('avatar:playBvhDance', handler);
  },
  onVoiceActivity: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('avatar:voiceActivity', handler);
    return () => ipcRenderer.removeListener('avatar:voiceActivity', handler);
  },
  onStopBvhDance: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('avatar:stopBvhDance', handler);
    return () => ipcRenderer.removeListener('avatar:stopBvhDance', handler);
  },
  // 设置页更新 avatar 配置（空闲动作开关/自动隐藏开关与时长/播报肢体动作档位）后的热生效推送
  onConfigChanged: (callback: (data: { idleRandomBvh: boolean; autoHideEnabled: boolean; autoHideTimeoutMs: number; speechGesture?: string }) => void) => {
    const handler = (_e: any, data: { idleRandomBvh: boolean; autoHideEnabled: boolean; autoHideTimeoutMs: number; speechGesture?: string }) => callback(data);
    ipcRenderer.on('avatar:configChanged', handler);
    return () => ipcRenderer.removeListener('avatar:configChanged', handler);
  },
  // 渲染降载调参（测试VRM弹窗 → 主进程 → avatar 窗口）：fps 上限/像素比/抗锯齿即时生效
  onRenderTuning: (callback: (data: { fps: number; pixelRatio: number; antialias: boolean }) => void) => {
    const handler = (_e: any, data: { fps: number; pixelRatio: number; antialias: boolean }) => callback(data);
    ipcRenderer.on('avatar:renderTuning', handler);
    return () => ipcRenderer.removeListener('avatar:renderTuning', handler);
  },
  // 主题随主窗（app:theme 全窗广播）：avatar 窗卡片/语音条/输入条换肤
  onTheme: (callback: (theme: string) => void) => {
    const handler = (_e: any, theme: string) => callback(theme);
    ipcRenderer.on('app:theme', handler);
    return () => ipcRenderer.removeListener('app:theme', handler);
  },
  notifyModelChanged: (modelPath: string) =>
    ipcRenderer.send('avatar:modelChanged', { modelPath }),
  // 头顶快捷动作：语音模式开停/终止任务（转发主窗口）、提交任务（submitTask 带 text）、
  // 唤起主窗（focusMain 主进程直处理）
  quickAction: (action: string, payload?: { text?: string; sessionId?: string }) =>
    ipcRenderer.send('avatar:quickAction', action, payload),
  // 穿透命中检测（渲染层）：进入可交互区域切回接收，离开恢复穿透
  setMousePassthrough: (ignore: boolean) =>
    ipcRenderer.send('avatar:setMousePassthrough', ignore),
  // 输入链路自愈数据面：按键送达确认（capture 阶段）/卡死上报/存活心跳（主进程对照检测）
  buttonAck: () => ipcRenderer.send('avatar:buttonAck'),
  notifyInputStuck: () => ipcRenderer.send('avatar:inputStuck'),
  heartbeat: () => ipcRenderer.send('avatar:heartbeat'),
  // 任务输入条临时键盘焦点（窗口默认 focusable:false）
  requestInputFocus: (open: boolean) =>
    ipcRenderer.send('avatar:inputFocus', open),
  // 头顶任务框数据：主进程聚合推送 + 拉取补帧（启动晚于推送时）
  getTaskStatus: () => ipcRenderer.invoke('avatar:getTaskStatus'),
  onTaskStatus: (callback: (data: { tasks: Array<{ sessionId: string; title: string; toolName: string | null; kind?: 'cowork' | 'cli' | 'scheduled' }> }) => void) => {
    const handler = (_e: any, data: { tasks: Array<{ sessionId: string; title: string; toolName: string | null; kind?: 'cowork' | 'cli' | 'scheduled' }> }) => callback(data);
    ipcRenderer.on('avatar:taskStatus', handler);
    return () => ipcRenderer.removeListener('avatar:taskStatus', handler);
  },
  // 模型渲染区缩放（窗口与模型渲染解耦后，主进程 setScale 下发保持同步）
  onContentScale: (callback: (scale: number) => void) => {
    const handler = (_e: any, scale: number) => callback(scale);
    ipcRenderer.on('avatar:contentScale', handler);
    return () => ipcRenderer.removeListener('avatar:contentScale', handler);
  },
  // 输入条打开期间窗口失焦（主进程 blur 兜底收尾）：渲染层关闭输入条
  onInputClosed: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('avatar:inputClosed', handler);
    return () => ipcRenderer.removeListener('avatar:inputClosed', handler);
  },
  // 光标离窗兜底（主进程接收态轮询发现光标出窗，穿透 forward 模式无 mouseleave）：
  // 渲染层收起随悬停 UI 并恢复穿透期望态
  onMouseExited: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('avatar:mouseExited', handler);
    return () => ipcRenderer.removeListener('avatar:mouseExited', handler);
  },
  // 语音/任务状态回传（主窗口 → 主进程 → avatar 窗口）：按钮样式跟随 + 播报卡标题
  onVoiceState: (callback: (data: { voiceModeEnabled: boolean; isInCall: boolean; isStreaming: boolean; isRecording: boolean; isMeetingActive: boolean; voiceInteractionMode?: 'chat' | 'agent'; agentName?: string }) => void) => {
    const handler = (_e: any, data: { voiceModeEnabled: boolean; isInCall: boolean; isStreaming: boolean; isRecording: boolean; isMeetingActive: boolean; voiceInteractionMode?: 'chat' | 'agent'; agentName?: string }) => callback(data);
    ipcRenderer.on('avatar:voiceState', handler);
    return () => ipcRenderer.removeListener('avatar:voiceState', handler);
  },
  // 语音输入会话事件（voiceInputManager → avatar 窗口）：可见性/模式/partial 文本/改写阶段
  onVoiceInput: (callback: (data: { visible?: boolean; kind?: 'voice' | 'meeting'; text?: string; phase?: 'recording' | 'rewriting' }) => void) => {
    const handler = (_e: any, data: { visible?: boolean; kind?: 'voice' | 'meeting'; text?: string; phase?: 'recording' | 'rewriting' }) => callback(data);
    ipcRenderer.on('avatar:voiceInput', handler);
    return () => ipcRenderer.removeListener('avatar:voiceInput', handler);
  },
});

// Stage window bridge（全屏舞台=虚拟主持人）- only used by stage.html
contextBridge.exposeInMainWorld('electronStage', {
  // 就绪握手：渲染层首个模型加载完成 → 主进程藏桌宠并切播报路由
  ready: () => ipcRenderer.send('stage:ready'),
  // 主动退出（Esc/右上角按钮）
  requestClose: () => ipcRenderer.send('stage:requestClose'),
  // 右键菜单（主进程弹出：打开设置/退出舞台）
  requestContextMenu: () => ipcRenderer.send('stage:contextMenu'),
  // 背景配置热切换（设置页 setBackground → 舞台窗即时换肤，连同该背景记忆的布局）
  onBackgroundChanged: (callback: (payload: any) => void) => {
    const handler = (_e: any, payload: any) => callback(payload);
    ipcRenderer.on('stage:backgroundChanged', handler);
    return () => ipcRenderer.removeListener('stage:backgroundChanged', handler);
  },
  // 模型布局热切换（设置页滑杆 → 舞台窗即时生效）
  onLayoutChanged: (callback: (layout: any) => void) => {
    const handler = (_e: any, layout: any) => callback(layout);
    ipcRenderer.on('stage:layoutChanged', handler);
    return () => ipcRenderer.removeListener('stage:layoutChanged', handler);
  },
  // 模型布局持久化（拖拽松手/滚轮停轮/设置页滑杆）
  setLayout: (layout: any) => ipcRenderer.invoke('stage:setLayout', layout),
  // 启动拉取背景+布局（含通话面板开关）
  getConfig: () => ipcRenderer.invoke('stage:getConfig'),
  // 通话记录整表推送（用户流式/落定 + AI 应答；语音模式开启沿清空；就绪时首发）
  onConversation: (callback: (entries: any) => void) => {
    const handler = (_e: any, entries: any) => callback(entries);
    ipcRenderer.on('stage:conversation', handler);
    return () => ipcRenderer.removeListener('stage:conversation', handler);
  },
  // 通话面板开关热切换（舞台右键菜单勾选项 → 持久化 + 即时显隐）
  onConversationPanelChanged: (callback: (payload: any) => void) => {
    const handler = (_e: any, payload: any) => callback(payload);
    ipcRenderer.on('stage:conversationPanelChanged', handler);
    return () => ipcRenderer.removeListener('stage:conversationPanelChanged', handler);
  },
});

// Main window API
contextBridge.exposeInMainWorld('electron', {
  platform: process.platform,
  arch: process.arch,
  store: {
    get: (key: string) => ipcRenderer.invoke('store:get', key),
    set: (key: string, value: any) => ipcRenderer.invoke('store:set', key, value),
    remove: (key: string) => ipcRenderer.invoke('store:remove', key),
    patch: (key: string, patch: Record<string, unknown>) => ipcRenderer.invoke('store:patch', key, patch),
  },
  skills: {
    list: () => ipcRenderer.invoke('skills:list'),
    setEnabled: (options: { id: string; enabled: boolean }) => ipcRenderer.invoke('skills:setEnabled', options),
    delete: (id: string) => ipcRenderer.invoke('skills:delete', id),
    download: (source: string) => ipcRenderer.invoke('skills:download', source),
    // 同步本软件安装的技能到本地 CLI 技能目录（claude → ~/.claude/skills，codex → ~/.codex/skills）
    syncToCli: (options: { id: string; target: 'claude' | 'codex' }) => ipcRenderer.invoke('skills:syncToCli', options),
    getRoot: () => ipcRenderer.invoke('skills:getRoot'),
    autoRoutingPrompt: () => ipcRenderer.invoke('skills:autoRoutingPrompt'),
    getConfig: (skillId: string) => ipcRenderer.invoke('skills:getConfig', skillId),
    setConfig: (skillId: string, config: Record<string, string>) => ipcRenderer.invoke('skills:setConfig', skillId, config),
    testEmailConnectivity: (skillId: string, config: Record<string, string>) =>
      ipcRenderer.invoke('skills:testEmailConnectivity', skillId, config),
    onChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('skills:changed', handler);
      return () => ipcRenderer.removeListener('skills:changed', handler);
    },
  },
  // 工作区文件浏览（会话页文件树 + 内建预览器；root 为围栏根=会话 cwd，主进程校验路径不得越出）
  workspace: {
    readDir: (root: string, dirPath?: string) => ipcRenderer.invoke('workspace:readDir', root, dirPath),
    readText: (root: string, filePath: string) => ipcRenderer.invoke('workspace:readText', root, filePath),
    readFileBase64: (root: string, filePath: string) => ipcRenderer.invoke('workspace:readFileBase64', root, filePath),
    // tianlai-file:// 协议围栏根声明（null 清除：无活动预览时协议一律 403）
    setActiveRoot: (root: string | null) => ipcRenderer.invoke('workspace:setActiveRoot', root),
  },
  mail: {
    getState: () => ipcRenderer.invoke('mail:getState'),
    getCachedFolders: () => ipcRenderer.invoke('mail:getCachedFolders'),
    listFolders: () => ipcRenderer.invoke('mail:listFolders'),
    getCachedMessages: (folder: string) => ipcRenderer.invoke('mail:getCachedMessages', folder),
    listMessages: (folder: string, limit?: number) => ipcRenderer.invoke('mail:listMessages', folder, limit),
    getMessage: (folder: string, uid: number) => ipcRenderer.invoke('mail:getMessage', folder, uid),
    markSeen: (folder: string, uids: number[]) => ipcRenderer.invoke('mail:markSeen', folder, uids),
    getAttachment: (folder: string, uid: number, filename: string) =>
      ipcRenderer.invoke('mail:getAttachment', folder, uid, filename),
    setWatchedFolders: (folders: string[]) => ipcRenderer.invoke('mail:setWatchedFolders', folders),
    sync: () => ipcRenderer.invoke('mail:sync'),
    // 归档（二期）：归档/改挂、摘除、索引
    archive: (messages: Array<Record<string, unknown>>, matterId: string) =>
      ipcRenderer.invoke('mail:archive', messages, matterId),
    detach: (folder: string, uid: number) => ipcRenderer.invoke('mail:detach', folder, uid),
    getArchiveIndex: () => ipcRenderer.invoke('mail:getArchiveIndex'),
    // 定时批量提炼（二期 §4.3）：设置 + 结果回报（到点事件 mail:extractDue 走 ipcRenderer.on）
    setAutoExtract: (enabled: boolean, hour: number) => ipcRenderer.invoke('mail:setAutoExtract', enabled, hour),
    reportExtract: (days: string[], ok: boolean) => ipcRenderer.invoke('mail:reportExtract', days, ok),
    // 新邮件播报（三期前移）：摘要文本回传 → 虚拟人（来信事件 mail:newMailAnnounce 走 ipcRenderer.on）
    announce: (text: string) => ipcRenderer.invoke('mail:announce', text),
  },
  // IM 机器人域（五十九轮找回恢复：8 平台网关；与上方 im 消息同步域无关）
  imBot: {
    getConfig: () => ipcRenderer.invoke('imBot:config:get'),
    setConfig: (config: unknown) => ipcRenderer.invoke('imBot:config:set', config),
    startGateway: (platform: 'dingtalk' | 'feishu' | 'qq' | 'telegram' | 'discord' | 'nim' | 'xiaomifeng' | 'wecom') =>
      ipcRenderer.invoke('imBot:gateway:start', platform),
    stopGateway: (platform: 'dingtalk' | 'feishu' | 'qq' | 'telegram' | 'discord' | 'nim' | 'xiaomifeng' | 'wecom') =>
      ipcRenderer.invoke('imBot:gateway:stop', platform),
    testGateway: (
      platform: 'dingtalk' | 'feishu' | 'qq' | 'telegram' | 'discord' | 'nim' | 'xiaomifeng' | 'wecom',
      configOverride?: unknown
    ) => ipcRenderer.invoke('imBot:gateway:test', platform, configOverride),
    getStatus: () => ipcRenderer.invoke('imBot:status:get'),
    onStatusChange: (callback: (status: unknown) => void) => {
      const handler = (_event: unknown, status: unknown) => callback(status);
      ipcRenderer.on('imBot:status:change', handler);
      return () => ipcRenderer.removeListener('imBot:status:change', handler);
    },
    onMessageReceived: (callback: (message: unknown) => void) => {
      const handler = (_event: unknown, message: unknown) => callback(message);
      ipcRenderer.on('imBot:message:received', handler);
      return () => ipcRenderer.removeListener('imBot:message:received', handler);
    },
  },
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list'),
    create: (data: any) => ipcRenderer.invoke('mcp:create', data),
    update: (id: string, data: any) => ipcRenderer.invoke('mcp:update', id, data),
    delete: (id: string) => ipcRenderer.invoke('mcp:delete', id),
    setEnabled: (options: { id: string; enabled: boolean }) => ipcRenderer.invoke('mcp:setEnabled', options),
    // 本机其他工具配置文件里的 MCP server 只读扫描（Claude Code / Claude Desktop / Codex / Cursor）
    listExternal: () => ipcRenderer.invoke('mcp:listExternal'),
  },
  permissions: {
    checkCalendar: () => ipcRenderer.invoke('permissions:checkCalendar'),
    requestCalendar: () => ipcRenderer.invoke('permissions:requestCalendar'),
  },
  api: {
    // 普通 API 请求（非流式）；body 支持二进制透传
    fetch: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string | ArrayBuffer;
    }) => ipcRenderer.invoke('api:fetch', options),

    // 流式 API 请求
    stream: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
      requestId: string;
    }) => ipcRenderer.invoke('api:stream', options),

    // 取消流式请求
    cancelStream: (requestId: string) => ipcRenderer.invoke('api:stream:cancel', requestId),

    // 监听流式数据
    onStreamData: (requestId: string, callback: (chunk: string) => void) => {
      const handler = (_event: any, chunk: string) => callback(chunk);
      ipcRenderer.on(`api:stream:${requestId}:data`, handler);
      return () => ipcRenderer.removeListener(`api:stream:${requestId}:data`, handler);
    },

    // 监听流式完成
    onStreamDone: (requestId: string, callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(`api:stream:${requestId}:done`, handler);
      return () => ipcRenderer.removeListener(`api:stream:${requestId}:done`, handler);
    },

    // 监听流式错误
    onStreamError: (requestId: string, callback: (error: string) => void) => {
      const handler = (_event: any, error: string) => callback(error);
      ipcRenderer.on(`api:stream:${requestId}:error`, handler);
      return () => ipcRenderer.removeListener(`api:stream:${requestId}:error`, handler);
    },

    // 监听流式取消
    onStreamAbort: (requestId: string, callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on(`api:stream:${requestId}:abort`, handler);
      return () => ipcRenderer.removeListener(`api:stream:${requestId}:abort`, handler);
    },
  },
  ipcRenderer: {
    send: (channel: string, ...args: any[]) => {
      ipcRenderer.send(channel, ...args);
    },
    on: (channel: string, func: (...args: any[]) => void) => {
      const handler = (_event: any, ...args: any[]) => func(...args);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
  },
  window: {
    minimize: () => ipcRenderer.send('window-minimize'),
    toggleMaximize: () => ipcRenderer.send('window-maximize'),
    close: () => ipcRenderer.send('window-close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
    showSystemMenu: (position: { x: number; y: number }) => ipcRenderer.send('window:showSystemMenu', position),
    onStateChanged: (callback: (state: { isMaximized: boolean; isFullscreen: boolean; isFocused: boolean }) => void) => {
      const handler = (_event: any, state: { isMaximized: boolean; isFullscreen: boolean; isFocused: boolean }) => callback(state);
      ipcRenderer.on('window:state-changed', handler);
      return () => ipcRenderer.removeListener('window:state-changed', handler);
    },
  },
  getApiConfig: () => ipcRenderer.invoke('get-api-config'),
  checkApiConfig: (options?: { probeModel?: boolean }) => ipcRenderer.invoke('check-api-config', options),
  saveApiConfig: (config: { apiKey: string; baseURL: string; model: string; apiType?: 'anthropic' | 'openai' }) =>
    ipcRenderer.invoke('save-api-config', config),
  generateSessionTitle: (userInput: string | null) =>
    ipcRenderer.invoke('generate-session-title', userInput),
  getRecentCwds: (limit?: number) =>
    ipcRenderer.invoke('get-recent-cwds', limit),
  cowork: {
    // Session management
    startSession: (options: { prompt: string; cwd?: string; systemPrompt?: string; activeSkillIds?: string[]; imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }>; sessionId?: string }) =>
      ipcRenderer.invoke('cowork:session:start', options),
    continueSession: (options: { sessionId: string; prompt: string; systemPrompt?: string; activeSkillIds?: string[]; imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string }> }) =>
      ipcRenderer.invoke('cowork:session:continue', options),
    stopSession: (sessionId: string) =>
      ipcRenderer.invoke('cowork:session:stop', sessionId),
    addMessage: (sessionId: string, message: { type: 'user' | 'assistant'; content: string; metadata?: any }) =>
      ipcRenderer.invoke('cowork:session:addMessage', sessionId, message),
    updateSessionStatus: (sessionId: string, status: string) =>
      ipcRenderer.invoke('cowork:session:updateStatus', sessionId, status),
    createSession: (title: string, systemPrompt?: string) =>
      ipcRenderer.invoke('cowork:session:create', title, systemPrompt),
    renameSession: (options: { sessionId: string; title: string }) =>
      ipcRenderer.invoke('cowork:session:rename', options),
    setSessionCwd: (options: { sessionId: string; cwd: string }) =>
      ipcRenderer.invoke('cowork:session:setCwd', options),
    getSession: (sessionId: string) =>
      ipcRenderer.invoke('cowork:session:get', sessionId),
    listSessions: () =>
      ipcRenderer.invoke('cowork:session:list'),
    // 账号及登录视图用量统计（全表扫推导：token 累计/单日峰值/最长任务/连续天数）
    usageStats: (): Promise<{ success: boolean; stats?: { totalTokens: number; peakDayTokens: number; longestTaskMs: number; longestStreakDays: number; currentStreakDays: number; sinceDate: string }; error?: string }> =>
      ipcRenderer.invoke('cowork:usageStats'),

    // Permission handling
    respondToPermission: (options: { requestId: string; result: any }) =>
      ipcRenderer.invoke('cowork:permission:respond', options),

    // Voice handling
    respondVoiceConfirm: (options: { requestId: string; answer: string }) =>
      ipcRenderer.invoke('cowork:voice:confirm', options),

    // Configuration
    getConfig: () =>
      ipcRenderer.invoke('cowork:config:get'),
    setConfig: (config: {
      workingDirectory?: string;
      executionMode?: 'auto' | 'local' | 'sandbox';
      memoryEnabled?: boolean;
      memoryImplicitUpdateEnabled?: boolean;
      memoryLlmJudgeEnabled?: boolean;
      memoryGuardLevel?: 'strict' | 'standard' | 'relaxed';
      memoryUserMemoriesMaxItems?: number;
    }) =>
      ipcRenderer.invoke('cowork:config:set', config),
    // Memory management
    listMemoryEntries: (input: {
      query?: string;
      status?: 'created' | 'stale' | 'deleted' | 'all';
      includeDeleted?: boolean;
      limit?: number;
      offset?: number;
    }) =>
      ipcRenderer.invoke('cowork:memory:listEntries', input),
    createMemoryEntry: (input: {
      text: string;
      confidence?: number;
      isExplicit?: boolean;
    }) =>
      ipcRenderer.invoke('cowork:memory:createEntry', input),
    updateMemoryEntry: (input: {
      id: string;
      text?: string;
      confidence?: number;
      status?: 'created' | 'stale' | 'deleted';
      isExplicit?: boolean;
    }) =>
      ipcRenderer.invoke('cowork:memory:updateEntry', input),
    deleteMemoryEntry: (input: { id: string }) =>
      ipcRenderer.invoke('cowork:memory:deleteEntry', input),
    getMemoryStats: () =>
      ipcRenderer.invoke('cowork:memory:getStats'),
    // Stream event listeners
    onStreamMessage: (callback: (data: { sessionId: string; message: any }) => void) => {
      const handler = (_event: any, data: { sessionId: string; message: any }) => callback(data);
      ipcRenderer.on('cowork:stream:message', handler);
      return () => ipcRenderer.removeListener('cowork:stream:message', handler);
    },
    onStreamMessageUpdate: (callback: (data: { sessionId: string; messageId: string; content: string }) => void) => {
      const handler = (_event: any, data: { sessionId: string; messageId: string; content: string }) => callback(data);
      ipcRenderer.on('cowork:stream:messageUpdate', handler);
      return () => ipcRenderer.removeListener('cowork:stream:messageUpdate', handler);
    },
    onStreamPermission: (callback: (data: { sessionId: string; request: any }) => void) => {
      const handler = (_event: any, data: { sessionId: string; request: any }) => callback(data);
      ipcRenderer.on('cowork:stream:permission', handler);
      return () => ipcRenderer.removeListener('cowork:stream:permission', handler);
    },
    onStreamComplete: (callback: (data: { sessionId: string; claudeSessionId: string | null }) => void) => {
      const handler = (_event: any, data: { sessionId: string; claudeSessionId: string | null }) => callback(data);
      ipcRenderer.on('cowork:stream:complete', handler);
      return () => ipcRenderer.removeListener('cowork:stream:complete', handler);
    },
    onStreamError: (callback: (data: { sessionId: string; error: string }) => void) => {
      const handler = (_event: any, data: { sessionId: string; error: string }) => callback(data);
      ipcRenderer.on('cowork:stream:error', handler);
      return () => ipcRenderer.removeListener('cowork:stream:error', handler);
    },
    onStreamTtsSegment: (callback: (data: { sessionId: string; segment: { messageId: string | null; kind: string; text: string } }) => void) => {
      const handler = (_event: any, data: { sessionId: string; segment: { messageId: string | null; kind: string; text: string } }) => callback(data);
      ipcRenderer.on('cowork:stream:ttsSegment', handler);
      return () => ipcRenderer.removeListener('cowork:stream:ttsSegment', handler);
    },
    onStreamVoiceConfirmRequest: (callback: (data: { sessionId: string; request: { requestId: string; messageId: string | null; text: string } }) => void) => {
      const handler = (_event: any, data: { sessionId: string; request: { requestId: string; messageId: string | null; text: string } }) => callback(data);
      ipcRenderer.on('cowork:stream:voiceConfirmRequest', handler);
      return () => ipcRenderer.removeListener('cowork:stream:voiceConfirmRequest', handler);
    },
    onStreamVoiceCloseRequest: (callback: (data: { sessionId: string; data: { text: string } }) => void) => {
      const handler = (_event: any, data: { sessionId: string; data: { text: string } }) => callback(data);
      ipcRenderer.on('cowork:stream:voiceCloseRequest', handler);
      return () => ipcRenderer.removeListener('cowork:stream:voiceCloseRequest', handler);
    },
  },
  scheduledTasks: {
    // Task CRUD
    list: () => ipcRenderer.invoke('scheduledTask:list'),
    get: (id: string) => ipcRenderer.invoke('scheduledTask:get', id),
    create: (input: any) => ipcRenderer.invoke('scheduledTask:create', input),
    update: (id: string, input: any) => ipcRenderer.invoke('scheduledTask:update', id, input),
    delete: (id: string) => ipcRenderer.invoke('scheduledTask:delete', id),
    toggle: (id: string, enabled: boolean) => ipcRenderer.invoke('scheduledTask:toggle', id, enabled),

    // Execution
    runManually: (id: string) => ipcRenderer.invoke('scheduledTask:runManually', id),
    stop: (id: string) => ipcRenderer.invoke('scheduledTask:stop', id),

    // Run history（统一 task_runs 表，主进程出口已转 ScheduledTaskRun 契约；
    // countRuns/listAllRuns 已随 AllRunsHistory「历史」tab 移除而删除）
    listRuns: (taskId: string, limit?: number, offset?: number) =>
      ipcRenderer.invoke('scheduledTask:listRuns', taskId, limit, offset),

    // Stream event listeners
    onStatusUpdate: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('scheduledTask:statusUpdate', handler);
      return () => ipcRenderer.removeListener('scheduledTask:statusUpdate', handler);
    },
    onRunUpdate: (callback: (data: any) => void) => {
      const handler = (_event: any, data: any) => callback(data);
      ipcRenderer.on('scheduledTask:runUpdate', handler);
      return () => ipcRenderer.removeListener('scheduledTask:runUpdate', handler);
    },
  },
  internalTasks: {
    // 内部任务中心：最近运行列表（跨任务倒序）/会话反查/手动终止
    listRecentRuns: (source?: string, limit?: number) =>
      ipcRenderer.invoke('internalTask:listRecentRuns', source, limit),
    locateBySession: (sessionId: string) => ipcRenderer.invoke('internalTask:locateBySession', sessionId),
    stopSession: (sessionId: string) => ipcRenderer.invoke('internalTask:stopSession', sessionId),
  },
  dialog: {
    selectDirectory: () => ipcRenderer.invoke('dialog:selectDirectory'),
    selectFile: (options?: { title?: string; filters?: { name: string; extensions: string[] }[] }) =>
      ipcRenderer.invoke('dialog:selectFile', options),
    selectFiles: (options?: { title?: string; filters?: { name: string; extensions: string[] }[] }) =>
      ipcRenderer.invoke('dialog:selectFiles', options),
    saveInlineFile: (options: { dataBase64: string; fileName?: string; mimeType?: string; cwd?: string }) =>
      ipcRenderer.invoke('dialog:saveInlineFile', options),
    readFileAsDataUrl: (filePath: string) =>
      ipcRenderer.invoke('dialog:readFileAsDataUrl', filePath),
  },
  // 全屏舞台（虚拟主持人）：设置页入口——开/关/切窗 + 状态回显 + 背景/布局配置
  stage: {
    open: () => ipcRenderer.invoke('stage:open'),
    close: () => ipcRenderer.invoke('stage:close'),
    toggle: () => ipcRenderer.invoke('stage:toggle'),
    getState: () => ipcRenderer.invoke('stage:getState') as Promise<{ live: boolean; open: boolean; background: { type: 'none' | 'preset' | 'custom'; presetId?: string; customPath?: string }; layout: { x: number; y: number; h: number } }>,
    setBackground: (background: { type: 'none' | 'preset' | 'custom'; presetId?: string; customPath?: string }) =>
      ipcRenderer.invoke('stage:setBackground', background) as Promise<{ success: boolean; background: { type: 'none' | 'preset' | 'custom'; presetId?: string; customPath?: string }; layout: { x: number; y: number; h: number } }>,
    setLayout: (layout: { x: number; y: number; h: number }) =>
      ipcRenderer.invoke('stage:setLayout', layout) as Promise<{ success: boolean; layout: { x: number; y: number; h: number } }>,
    // 舞台存活沿（ready 握手完成/关闭）：主窗 ttsService 据此切播报路由（形象关闭时舞台即展示面）
    onStateChanged: (callback: (state: { open: boolean; live: boolean }) => void) => {
      const handler = (_e: unknown, state: { open: boolean; live: boolean }) => callback(state);
      ipcRenderer.on('stage:stateChanged', handler);
      return () => ipcRenderer.removeListener('stage:stateChanged', handler);
    },
  },
  shell: {
    openPath: (filePath: string) => ipcRenderer.invoke('shell:openPath', filePath),
    showItemInFolder: (filePath: string) => ipcRenderer.invoke('shell:showItemInFolder', filePath),
    openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  },
  autoLaunch: {
    get: () => ipcRenderer.invoke('app:getAutoLaunch'),
    set: (enabled: boolean) => ipcRenderer.invoke('app:setAutoLaunch', enabled),
  },
  appInfo: {
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
    getSystemLocale: () => ipcRenderer.invoke('app:getSystemLocale'),
  },
  identity: {
    get: () => ipcRenderer.invoke('identity:get'),
    setUsername: (username: string) => ipcRenderer.invoke('identity:setUsername', username),
  },
  login: {
    getStatus: () => ipcRenderer.invoke('login:getStatus'),
    agree: (username: string) => ipcRenderer.invoke('login:agree', username),
    decline: () => ipcRenderer.invoke('login:decline'),
    logout: () => ipcRenderer.invoke('login:logout'),
  },
  devtools: {
    toggle: () => ipcRenderer.invoke('devtools:toggle'),
  },
  log: {
    getPath: () => ipcRenderer.invoke('log:getPath'),
    openFolder: () => ipcRenderer.invoke('log:openFolder'),
    exportZip: () => ipcRenderer.invoke('log:exportZip'),
  },
  customVoice: {
    list: () => ipcRenderer.invoke('customVoice:list'),
    save: (options: { voiceId: string; name: string; description: string; gender?: 'male' | 'female' | 'child'; engine?: string }) =>
      ipcRenderer.invoke('customVoice:save', options),
    delete: (voiceId: string, engine: string) => ipcRenderer.invoke('customVoice:delete', voiceId, engine),
  },
  persona: {
    getAll: () => ipcRenderer.invoke('persona:getAll'),
    getActive: () => ipcRenderer.invoke('persona:getActive'),
    create: (options: { name: string; vrmModelPath?: string | null; rendererId?: 'vrm' | 'pet'; petId?: string | null; voiceId?: string; ttsEngine?: 'piper' | 'doubao'; systemPrompt?: string }) =>
      ipcRenderer.invoke('persona:create', options),
    update: (id: string, patch: { name?: string; vrmModelPath?: string | null; rendererId?: 'vrm' | 'pet'; petId?: string | null; voiceId?: string; ttsEngine?: 'piper' | 'doubao'; systemPrompt?: string }) =>
      ipcRenderer.invoke('persona:update', id, patch),
    delete: (id: string) => ipcRenderer.invoke('persona:delete', id),
    setActive: (id: string) => ipcRenderer.invoke('persona:setActive', id),
    onChanged: (callback: (data: { personas: unknown[]; activePersonaId: string | null; appliedVoiceId?: string; appliedVoiceEngine?: 'piper' | 'doubao' }) => void) => {
      const handler = (_event: unknown, data: { personas: unknown[]; activePersonaId: string | null; appliedVoiceId?: string; appliedVoiceEngine?: 'piper' | 'doubao' }) => callback(data);
      ipcRenderer.on('persona:changed', handler);
      return () => ipcRenderer.removeListener('persona:changed', handler);
    },
  },
  intent: {
    list: () => ipcRenderer.invoke('intent:list'),
    get: (id: string) => ipcRenderer.invoke('intent:get', id),
    save: (options: { id: string; name: string; description: string; actionId: string; isPreset: boolean }) =>
      ipcRenderer.invoke('intent:save', options),
    delete: (id: string) => ipcRenderer.invoke('intent:delete', id),
    listCorpus: (intentId: string) => ipcRenderer.invoke('intent:listCorpus', intentId),
    addCorpus: (options: { intentId: string; corpusId: string; text: string }) =>
      ipcRenderer.invoke('intent:addCorpus', options),
    removeCorpus: (options: { intentId: string; corpusId: string }) =>
      ipcRenderer.invoke('intent:removeCorpus', options),
  },
  networkStatus: {
    send: (status: 'online' | 'offline') => ipcRenderer.send('network:status-change', status),
  },
  avatar: {
    getConfig: () => ipcRenderer.invoke('avatar:getConfig'),
    getEnabled: () => ipcRenderer.invoke('avatar:getEnabled'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('avatar:setEnabled', enabled),
    show: () => ipcRenderer.invoke('avatar:show'),
    hide: () => ipcRenderer.invoke('avatar:hide'),
    setState: (state: string) => ipcRenderer.invoke('avatar:setState', state),
    testSpeak: (text: string) => ipcRenderer.invoke('avatar:testSpeak', text),
    stopSpeak: () => ipcRenderer.invoke('avatar:stopSpeak'),
    speakWithOptions: (opts: any) => ipcRenderer.invoke('avatar:speakWithOptions', opts),
    onVisibilityChanged: (callback: (data: { visible: boolean }) => void) => {
      const handler = (_event: any, data: { visible: boolean }) => callback(data);
      ipcRenderer.on('avatar:visibilityChanged', handler);
      return () => ipcRenderer.removeListener('avatar:visibilityChanged', handler);
    },
    onSpeakingChanged: (callback: (data: { speaking: boolean }) => void) => {
      const handler = (_event: any, data: { speaking: boolean }) => callback(data);
      ipcRenderer.on('avatar:speakingChanged', handler);
      return () => ipcRenderer.removeListener('avatar:speakingChanged', handler);
    },
    listVrmModels: () => ipcRenderer.invoke('avatar:listVrmModels'),
    // 用户 VRM 模型二进制（user-vrm://<目录名> 标记 → Uint8Array，GLTFLoader.parse 消费）
    readVrmModel: (pathMarker: string) => ipcRenderer.invoke('avatar:readVrmModel', pathMarker),
    // 用户 VRM 目录增删热刷新（userData/vrm watcher 广播）
    onVrmListChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('avatar:vrmListChanged', handler);
      return () => ipcRenderer.removeListener('avatar:vrmListChanged', handler);
    },
    // BVH 动作注册表（目录化动态列表/用户动作文本/LLM 提示词缓存）
    listBvhMotions: () => ipcRenderer.invoke('avatar:listBvhMotions'),
    readBvhMotion: (pathMarker: string) => ipcRenderer.invoke('avatar:readBvhMotion', pathMarker),
    getBvhPromptList: () => ipcRenderer.invoke('avatar:getBvhPromptList'),
    // 用户 BVH 目录增删热刷新（userData/bvh watcher 广播）
    onBvhListChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('avatar:bvhListChanged', handler);
      return () => ipcRenderer.removeListener('avatar:bvhListChanged', handler);
    },
    setModel: (modelPath: string) => ipcRenderer.invoke('avatar:setModel', modelPath),
    // 卡通宠物（Codex v2 Sprite 图集）：列表 / 动态加载变更（形象类型与宠物绑定在 persona IPC）
    listPets: () => ipcRenderer.invoke('avatar:listPets'),
    onPetListChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('avatar:petListChanged', handler);
      return () => ipcRenderer.removeListener('avatar:petListChanged', handler);
    },
    setScale: (scale: number) => ipcRenderer.invoke('avatar:setScale', scale),
    playGesture: (gesture: string) => ipcRenderer.invoke('avatar:playGesture', gesture),
    applyActions: (actions: any) => ipcRenderer.invoke('avatar:applyActions', actions),
    testExpression: (name: string) => ipcRenderer.invoke('avatar:testExpression', name),
    playBvhDance: (bvhPath: string, stopAfterMs?: number) => ipcRenderer.invoke('avatar:playBvhDance', bvhPath, stopAfterMs),
    stopBvhDance: () => ipcRenderer.invoke('avatar:stopBvhDance'),
    updateConfig: (patch: any) => ipcRenderer.invoke('avatar:updateConfig', patch),
    setRenderTuning: (tuning: { fps?: number; pixelRatio?: number; antialias?: boolean }) =>
      ipcRenderer.invoke('avatar:setRenderTuning', tuning) as Promise<{ success: boolean; renderTuning: { fps: number; pixelRatio: number; antialias: boolean } }>,
    notifyVoiceActivity: () => ipcRenderer.send('avatar:notifyVoiceActivity'),
  },
  // Canonical multi-tool API.
  toolMonitor: {
    getConfig: () => ipcRenderer.invoke('toolMonitor:getConfig'),
    updateConfig: (patch: any) => ipcRenderer.invoke('toolMonitor:updateConfig', patch),
    checkTools: () => ipcRenderer.invoke('toolMonitor:checkTools'),
    removeHooks: () => ipcRenderer.invoke('toolMonitor:removeHooks'),
  },
  voiceInput: {
    getConfig: () => ipcRenderer.invoke('voiceInput:getConfig'),
    updateConfig: (patch: any) => ipcRenderer.invoke('voiceInput:updateConfig', patch),
    onStart: (callback: (data: any) => void) => {
      const handler = (_e: any, data: any) => callback(data);
      ipcRenderer.on('voiceInput:start', handler);
      return () => ipcRenderer.removeListener('voiceInput:start', handler);
    },
    onStop: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('voiceInput:stop', handler);
      return () => ipcRenderer.removeListener('voiceInput:stop', handler);
    },
    onAbort: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('voiceInput:abort', handler);
      return () => ipcRenderer.removeListener('voiceInput:abort', handler);
    },
    notifyFinished: () => ipcRenderer.invoke('voiceInput:finished'),
    overlayText: (text: string) => ipcRenderer.invoke("voiceInput:overlayText", text),
    overlayStatus: (status: { phase: 'recording' | 'rewriting' }) => ipcRenderer.invoke('voiceInput:overlayStatus', status),
    hideOverlay: () => ipcRenderer.invoke("voiceInput:hideOverlay"),
    insertText: (text: string) => ipcRenderer.invoke('voiceInput:insertText', text),
  },
  // 本地 sherpa-onnx 流式 ASR（远程 ASR 不可用时的本地兜底）
  sherpaAsr: {
    start: (model?: string) => ipcRenderer.invoke('sherpaAsr:start', model),
    feed: (pcm: ArrayBuffer) => ipcRenderer.invoke('sherpaAsr:feed', pcm),
    end: () => ipcRenderer.invoke('sherpaAsr:end'),
    stop: () => ipcRenderer.invoke('sherpaAsr:stop'),
    preload: () => ipcRenderer.invoke('sherpaAsr:preload'),
  },
  // ASR 模型动态注册表（内置 + 用户 userData/asr 目录；设置页下拉/时间线标签/会议转写选择共用）
  asr: {
    listModels: () => ipcRenderer.invoke('asr:listModels'),
    onListChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('asr:listChanged', handler);
      return () => ipcRenderer.removeListener('asr:listChanged', handler);
    },
  },
  // Piper 离线音色动态注册表（内置 + 用户 userData/tts 目录；设置页音色网格/角色音色下拉共用）
  tts: {
    listPiperVoices: () => ipcRenderer.invoke('tts:listPiperVoices'),
    onVoiceListChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('tts:voiceListChanged', handler);
      return () => ipcRenderer.removeListener('tts:voiceListChanged', handler);
    },
  },
  // 本地 sherpa-onnx 离线 TTS（Piper 音色）
  sherpaTts: sherpaTtsApi,
  // 豆包（火山引擎）在线 TTS：主进程 HTTP 合成，返回整段 wav 字节
  doubaoTts: {
    synthesize: (opts: { text: string; voiceId: string; speed?: number }) =>
      ipcRenderer.invoke('doubaoTts:synthesize', opts) as Promise<{ audio: Uint8Array }>,
  },
  // 语音输入历史（时间线）：记录读写 + 录音回放
  history: {
    addRecord: (record: any, audioWav?: ArrayBuffer) => ipcRenderer.invoke('history:addRecord', record, audioWav),
    getMonthCounts: (year: number, month: number) => ipcRenderer.invoke('history:getMonthCounts', year, month),
    getDay: (dateKey: string) => ipcRenderer.invoke('history:getDay', dateKey),
    getRecord: (id: string) => ipcRenderer.invoke('history:getRecord', id),
    getRange: (start: number, end: number) => ipcRenderer.invoke('history:getRange', start, end),
    readAudio: (id: string) => ipcRenderer.invoke('history:readAudio', id),
    deleteRecord: (id: string) => ipcRenderer.invoke('history:deleteRecord', id),
    assignMatter: (recordId: string, matterId: string | null, status: 'assigned' | 'skipped') =>
      ipcRenderer.invoke('history:assignMatter', recordId, matterId, status),
    splitRecord: (recordId: string, fragments: { text: string; matterId: string }[]) =>
      ipcRenderer.invoke('history:splitRecord', recordId, fragments),
    getPending: (limit?: number) => ipcRenderer.invoke('history:getPending', limit),
    claimRecord: (recordId: string) => ipcRenderer.invoke('history:claimRecord', recordId),
    releaseRecord: (recordId: string) => ipcRenderer.invoke('history:releaseRecord', recordId),
  },
  // 事项：语音记录经大模型归类后聚合，事项持有大模型生成的总结
  matter: {
    list: () => ipcRenderer.invoke('matter:list'),
    get: (id: string) => ipcRenderer.invoke('matter:get', id),
    create: (name: string, summary: string) => ipcRenderer.invoke('matter:create', name, summary),
    update: (id: string, patch: { name?: string; summary?: string; analysis?: string; analysisStatus?: string; completedAt?: number }) =>
      ipcRenderer.invoke('matter:update', id, patch),
  },
  // 本地语音 MCP 服务：语音历史/事项只读暴露给本机 AI 工具（与 agent 的 mcp 命名空间区分）
  voiceMcp: {
    getState: () => ipcRenderer.invoke('voiceMcp:getState'),
    setConfig: (patch: { enabled?: boolean; port?: number }) => ipcRenderer.invoke('voiceMcp:setConfig', patch),
    regenerateToken: () => ipcRenderer.invoke('voiceMcp:regenerateToken'),
    setToolEnabled: (tool: string, enabled: boolean) => ipcRenderer.invoke('voiceMcp:setToolEnabled', tool, enabled),
  },
  agent: {
    listAgents: () => ipcRenderer.invoke('agent:listAgents'),
    getAgent: (id: string) => ipcRenderer.invoke('agent:getAgent', id),
    createAgent: (config: any) => ipcRenderer.invoke('agent:createAgent', config),
    updateAgent: (id: string, update: any) => ipcRenderer.invoke('agent:updateAgent', id, update),
    deleteAgent: (id: string) => ipcRenderer.invoke('agent:deleteAgent', id),
    setDefaultAgent: (id: string) => ipcRenderer.invoke('agent:setDefaultAgent', id),
    getDefaultAgent: () => ipcRenderer.invoke('agent:getDefaultAgent'),
    duplicateAgent: (id: string) => ipcRenderer.invoke('agent:duplicateAgent', id),
    getCliStatus: () => ipcRenderer.invoke('agent:getCliStatus'),
    getCliDetail: () => ipcRenderer.invoke('agent:getCliDetail'),
  },
  // 文本便签：设置界面读取实际生效快捷键（便签窗走 nodeIntegration 直连，不经此白名单）
  quickNote: {
    getState: () => ipcRenderer.invoke('quickNote:getState'),
    /** 主窗口 voiceInputService 回调 → 主进程 → 便签窗（note:voice） */
    voiceEvent: (payload: { kind: 'partial' | 'final' | 'error'; text: string }) =>
      ipcRenderer.invoke('quickNote:voiceEvent', payload),
  },
  // 剪贴板历史：设置界面读取实际生效快捷键/清空历史（面板窗走 nodeIntegration 直连，不经此白名单）
  clipboardHistory: {
    getState: () => ipcRenderer.invoke('clipboardHistory:getState'),
    clearAll: () => ipcRenderer.invoke('clipboardHistory:clearAll'),
  },
  // 全局搜索/命令面板：设置界面读取实际生效快捷键与各数据源条目数（面板窗走 nodeIntegration 直连）
  palette: {
    getState: () => ipcRenderer.invoke('palette:getState'),
  },
  // 功能列表 Hub：设置界面读取实际生效快捷键（面板窗走 nodeIntegration 直连）
  hub: {
    getState: () => ipcRenderer.invoke('featureHub:getState'),
  },
  // 周报历史存档：生成成功自动存档，Modal 可载入/删除
  report: {
    save: (payload: { title: string; rangeStart: number; rangeEnd: number; content: string }) =>
      ipcRenderer.invoke('report:save', payload),
    list: () => ipcRenderer.invoke('report:list'),
    get: (id: string) => ipcRenderer.invoke('report:get', id),
    delete: (id: string) => ipcRenderer.invoke('report:delete', id),
  },
});
