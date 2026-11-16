// Avatar 域 IPC：虚拟形象显示/配置/拖拽/菜单/模型/动作/宠物/BVH注册表 20 handle + 14 on。
// mainWindow 经 appContext 取引用（createWindow 时 setMainWindow 注入）。
import { ipcMain, screen } from 'electron';
import { getStore, getMainWindow } from '../appContext';
import { resolveThemeFromConfig } from '../appConfig';
import { getTaskRunStoreOrNull } from '../taskRunStore';
import { getCoworkRunner } from './coworkIpc';
import {
  showAvatar,
  hideAvatar,
  sendToAvatar,
  getAvatarWindow,
  startAvatarDrag,
  moveAvatarDrag,
  endAvatarDrag,
  resetAvatarPosition,
  getAvatarBounds,
  getAvatarVoiceState,
  popUpAvatarContextMenu,
  setAvatarScale,
  setAvatarMousePassthrough,
  setAvatarInputFocus,
  updateAvatarVoiceState,
  destroyAvatarWindow,
  setAvatarRecreateHandler,
  noteAvatarButtonAck,
  noteAvatarRendererLife,
  graduateAvatarInputHeal,
} from '../avatarWindow';
import {
  getAvatarVoiceId,
  getAvatarTtsEngine,
  getAvatarSpeechRate,
  listVrmModels,
  listPets,
  startPetsWatching,
  startVrmWatching,
  readVrmModel,
  isAvatarEnabled,
  initAvatarWindow,
} from '../avatarService';
import type { TtsEngineKind } from '../libs/voiceRegistry';
import { getBvhMotions, getBvhPromptList, readBvhMotion, startBvhWatching } from '../libs/bvhMotionService';
import { syncActivePersonaModel } from '../personaService';
import { showAvatarPullout, hideAvatarPullout, destroyAvatarPullout, startPulloutDrag, movePulloutDrag, endPulloutDrag } from '../avatarPulloutManager';
// 全屏舞台入口（桌宠右键菜单）：编排层模块，反向依赖 avatarWindow/avatarService 无环
import { openStage, appendStageAiReply, resetStageConversation } from './stageIpc';
import { voiceInputManager } from '../voiceInputManager';
import { quickNoteManager } from '../quickNoteManager';
import { clipboardHistoryManager } from '../clipboardHistoryManager';
import { featureHubManager } from '../featureHubManager';

export const registerAvatarIpc = (): void => {
  // 用户宠物目录动态加载（pet-creator skill 产物热生效，同 Codex .codex/pets）
  startPetsWatching();
  // 用户 VRM 模型目录动态加载（userData/vrm 热生效，同 pets watcher 模式）
  startVrmWatching();
  // 用户 BVH 动作目录动态加载（userData/bvh 热生效；注册表缓存随 watch 事件重建）
  startBvhWatching();

  ipcMain.handle('avatar:getConfig', () => {
    // idleRandomBvh 默认 false：空闲时站立不动；开启后全库动作随机轮播（自然时长播完）。
    // autoHide 默认开/3min：空闲超时挥手后隐藏，可在设置页调整或关闭。
    const stored = getStore().get<any>('avatar_config') || {};
    return {
      enabled: false,
      autoShowOnSpeak: true,
      scale: 0.7,
      vrmModelPath: null,
      idleRandomBvh: false,
      // 播报肢体动作档位：off/subtle（默认，小幅低频）/expressive（全量较高频）
      speechGesture: 'subtle',
      autoHideEnabled: true,
      autoHideTimeoutMs: 180000,
      // 工具条文案语言随主窗
      language: getStore().get<{ language?: string }>('app_config')?.language === 'en' ? 'en' : 'zh',
      ...stored,
      // 形象类型：仿真 VRM（默认）/ 卡通宠物；旧 canvas2d 等非法值读取时归一为 vrm
      rendererId: stored.rendererId === 'pet' ? 'pet' : 'vrm',
      // UI 主题随主窗（卡片/语音条/输入条配色初始值；运行期切换走 app:theme 广播）
      theme: resolveThemeFromConfig(getStore().get<{ theme?: string }>('app_config')),
    };
  });

  // Avatar 配置 patch 更新（idleRandomBvh / autoHideEnabled / autoHideTimeoutMs）。
  // 写 store 后推送 avatar:configChanged 到 avatar 窗口即时生效，无需重开。
  ipcMain.handle('avatar:updateConfig', (_event, patch: any) => {
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    let dirty = false;
    if ('idleRandomBvh' in patch) { avatarConfig.idleRandomBvh = Boolean(patch.idleRandomBvh); dirty = true; }
    if ('autoHideEnabled' in patch) { avatarConfig.autoHideEnabled = Boolean(patch.autoHideEnabled); dirty = true; }
    if ('autoHideTimeoutMs' in patch) {
      const n = Number(patch.autoHideTimeoutMs);
      // 10s ~ 60min 合法区间
      if (Number.isFinite(n) && n >= 10000 && n <= 3600000) { avatarConfig.autoHideTimeoutMs = Math.round(n); dirty = true; }
    }
    if ('speechGesture' in patch) {
      // 播报肢体动作档位归一：非法值回落 subtle
      const level = patch.speechGesture === 'off' || patch.speechGesture === 'expressive' ? patch.speechGesture : 'subtle';
      avatarConfig.speechGesture = level;
      dirty = true;
    }
    if (dirty) {
      getStore().set('avatar_config', avatarConfig);
      const speechGesture = avatarConfig.speechGesture === 'off' || avatarConfig.speechGesture === 'expressive'
        ? avatarConfig.speechGesture : 'subtle';
      sendToAvatar('avatar:configChanged', {
        idleRandomBvh: Boolean(avatarConfig.idleRandomBvh),
        autoHideEnabled: avatarConfig.autoHideEnabled !== false,
        autoHideTimeoutMs: Number(avatarConfig.autoHideTimeoutMs) > 0 ? Number(avatarConfig.autoHideTimeoutMs) : 180000,
        speechGesture,
      });
    }
    return { success: true };
  });

  ipcMain.on('avatar:speakingChanged', (_event, speaking: boolean) => {
    const mainWindow = getMainWindow();
    // Forward speaking state to main window so it can update voice indicators
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('avatar:speakingChanged', { speaking });
    }
  });

  ipcMain.on('avatar:positionChanged', (_event, pos: { x: number; y: number }) => {
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    avatarConfig.position = pos;
    getStore().set('avatar_config', avatarConfig);
  });

  ipcMain.on('avatar:requestHide', () => {
    // Idle auto-hide: hide the window only. The avatar feature stays enabled so
    // later announcements (playCcAnnouncement) can re-show it. Writing
    // enabled=false here silently disabled the feature after 3 idle minutes.
    hideAvatar();
    // 暂时收起（功能仍启用）：右下角亮出拉手，点击可召回
    showAvatarPullout();
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('avatar:visibilityChanged', { visible: false });
    }
  });

  // 拉出拉手点击：召回虚拟形象（enabled 保持/恢复 true；窗口缺失时重建）
  ipcMain.on('avatarPullout:click', () => {
    hideAvatarPullout();
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    avatarConfig.enabled = true;
    getStore().set('avatar_config', avatarConfig);
    if (!getAvatarWindow()) {
      // initAvatarWindow 内部 1s 延迟后 showAvatar（其钩子兜底再藏一次拉手）
      initAvatarWindow();
    } else {
      showAvatar();
      sendToAvatar('avatar:show');
    }
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('avatar:visibilityChanged', { visible: true });
    }
  });

  // 拉手上下拖动（仅 Y 轴；拖动结束持久化距底间距，重启保持用户摆放位置）
  ipcMain.on('avatarPullout:dragStart', (_event, screenY: number) => {
    startPulloutDrag(screenY);
  });
  ipcMain.on('avatarPullout:dragMove', (_event, dy: number) => {
    movePulloutDrag(dy);
  });
  ipcMain.on('avatarPullout:dragEnd', () => {
    endPulloutDrag();
  });

  // 头顶快捷动作：avatar 窗口 → 主窗口执行（语音通话管线与任务状态都在主窗口渲染层）。
  // 载荷 = (action, payload?)：submitTask 带任务文本；stopTask 可带 sessionId 定点终止；
  // focusMain 在主进程直接处理；toggleVoiceInput/toggleMeeting 由主进程 voiceInputManager
  // 直接处理（不转发主窗）；openNote/openClipboard/openHub 由主进程直调对应面板窗口
  // （不转发主窗）。
  ipcMain.on('avatar:quickAction', (_event, action: string, payload?: { text?: string; sessionId?: string }) => {
    if (action === 'focusMain') {
      const mainWindow = getMainWindow();
      if (!mainWindow || mainWindow.isDestroyed()) return;
      // 纸飞机兜底入口：唤起并聚焦主窗口去发起新任务
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    if (action === 'submitTask') {
      const text = String(payload?.text || '').trim().slice(0, 2000);
      if (!text) return;
      const mainWindow = getMainWindow();
      if (!mainWindow || mainWindow.isDestroyed()) return;
      // 主窗最小化时恢复可见但不抢键盘焦点（任务由 CoworkView 代为发起）
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.webContents.send('avatar:quickAction', { action: 'submitTask', text });
      return;
    }
    if (action === 'toggleVoiceInput') {
      // 语音输入开/停：与全局快捷键同语义（voiceInputManager 状态机复用）
      voiceInputManager.toggleVoiceInput();
      return;
    }
    if (action === 'toggleMeeting') {
      // 会议模式开/停：与会议快捷键同语义
      voiceInputManager.toggleMeeting();
      return;
    }
    // 底部语音条效率面板三键（与各自全局快捷键面板同源，open 语义=显示并聚焦）
    if (action === 'openNote') {
      quickNoteManager.show();
      return;
    }
    if (action === 'openClipboard') {
      clipboardHistoryManager.show();
      return;
    }
    if (action === 'openHub') {
      featureHubManager.show();
      return;
    }
    // stopTask 定点内部任务会话（定时任务/IM机器人——虚拟人任务卡的
    // kind:'internal' 终止键）：主进程直接停会话+收口 run（error「手动终止」，终态
    // 不可变挡各域迟到回调），不绕行主窗；非内部任务（小赖主窗会话）维持转发主窗
    if (action === 'stopTask' && payload?.sessionId) {
      const store = getTaskRunStoreOrNull();
      const run = store?.locateBySession(String(payload.sessionId));
      if (run && run.sessionId && run.status === 'running') {
        getCoworkRunner().stopSession(run.sessionId);
        store.completeRun(run.id, 'error', '手动终止');
        return;
      }
    }
    // startCall/endCall/stopTask：转发主窗口 CoworkView 执行（对象载荷，sessionId 可选）
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('avatar:quickAction', { action, sessionId: payload?.sessionId });
  });

  // 渲染层穿透命中检测：鼠标进入模型/任务框/输入条等可交互区域时切回接收
  ipcMain.on('avatar:setMousePassthrough', (_event, ignore: boolean) => {
    setAvatarMousePassthrough(Boolean(ignore));
  });

  // 输入链路自愈数据面（avatar 窗口）：按键事件送达确认（capture 阶段，与主进程
  // WndProc 钩子对照检测模式2「Chromium 内部丢按键」）/ 渲染层 foreign-hold 卡死
  // 上报（OS 按键位已按下但本页从未收到 mousedown）/ 存活心跳（断流=JS 冻结）
  ipcMain.on('avatar:buttonAck', () => {
    noteAvatarButtonAck();
  });
  ipcMain.on('avatar:inputStuck', () => {
    graduateAvatarInputHeal('renderer-foreign-hold (buttons set but no mousedown seen)');
  });
  ipcMain.on('avatar:heartbeat', () => {
    noteAvatarRendererLife();
  });

  // 终极救治（窗口重建）回调：avatarWindow 不能反向 import avatarService（循环依赖），
  // 在此接线 destroy→init（initAvatarWindow 内部 1s 延迟 showAvatar）
  setAvatarRecreateHandler(() => {
    destroyAvatarWindow();
    initAvatarWindow();
  });

  // 任务输入条临时键盘焦点（avatar 窗口默认 focusable:false 收不到键盘）
  ipcMain.on('avatar:inputFocus', (_event, open: boolean) => {
    setAvatarInputFocus(Boolean(open));
  });

  // 主窗口语音/任务状态回传：合并进 avatar:voiceState 单通道缓存（录音/会议字段由
  // voiceInputManager 经 updateAvatarVoiceState patch，两源互不覆盖）。
  // voiceInteractionMode/agentName 供 avatar 常驻播报卡标题「角色名·会话模式」
  ipcMain.on('avatar:voiceStateChanged', (_event, payload: { voiceModeEnabled: boolean; isInCall: boolean; isStreaming: boolean; voiceInteractionMode?: 'chat' | 'agent'; agentName?: string }) => {
    const agentName = typeof payload?.agentName === 'string' ? payload.agentName.trim() : '';
    // 语音模式开启沿（false→true）：舞台通话记录清空重开新篇（面板只显示本次通话）
    if (payload?.voiceModeEnabled && !getAvatarVoiceState().voiceModeEnabled) {
      resetStageConversation();
    }
    updateAvatarVoiceState({
      voiceModeEnabled: Boolean(payload?.voiceModeEnabled),
      isInCall: Boolean(payload?.isInCall),
      isStreaming: Boolean(payload?.isStreaming),
      voiceInteractionMode: payload?.voiceInteractionMode === 'agent' ? 'agent' : 'chat',
      // 空名不 patch：保留上次角色名（主窗 persona 未就绪的启动窗口期兜底）
      ...(agentName ? { agentName } : {}),
    });
  });

  ipcMain.on('avatar:contextMenu', () => {
    const mainWindow = getMainWindow();
    popUpAvatarContextMenu(() => {
      const lang = getStore().get<{ language?: string }>('app_config')?.language;
      const isEn = lang === 'en';
      return [
        {
          // 打开主页：唤起并聚焦主窗口（同工具条纸飞机 focusMain 语义）
          label: isEn ? 'Open Home' : '打开主页',
          click: () => {
            const win = getMainWindow();
            if (!win || win.isDestroyed()) return;
            if (win.isMinimized()) win.restore();
            win.show();
            win.focus();
          },
        },
        { type: 'separator' },
        {
          // 一级「随机动作」：从非 idle 组的 BVH 动作库随机挑一个播放
          //（idle 组是站立小动作，语义重复不适合作为表演，与 LLM 提示词列表口径一致）
          label: isEn ? 'Random Motion' : '随机动作',
          click: () => {
            // 注册表缓存取池（含用户动作目录）；path 可能是 user-bvh:// 标记，
            // 渲染层 playBvhDance 消费时经 resolveBvhSource 分流取文本
            const pool = getBvhMotions().filter((m) => m.group !== 'idle');
            const pick = pool[Math.floor(Math.random() * pool.length)];
            if (pick) sendToAvatar('avatar:playBvhDance', { bvhPath: pick.path, stopAfterMs: 15000 });
          },
        },
        {
          // 全屏舞台（虚拟主持人）：主屏全屏展示当前 VRM + 背景图 + 字幕条；
          // 打开后桌宠自动隐藏，播报由舞台接管（仅语音交互来源）
          label: isEn ? 'Fullscreen Stage' : '全屏舞台',
          click: () => {
            openStage();
          },
        },
        { type: 'separator' },
        {
          label: isEn ? 'Reset Position' : '重置位置',
          click: () => {
            resetAvatarPosition();
            const bounds = getAvatarBounds();
            if (bounds) {
              const avatarConfig = getStore().get<any>('avatar_config') || {};
              avatarConfig.position = bounds;
              getStore().set('avatar_config', avatarConfig);
            }
          },
        },
        {
          label: isEn ? 'Hide Avatar' : '隐藏虚拟形象',
          click: () => {
            // Hide only (same as idle auto-hide): the feature stays enabled and
            // the avatar re-appears on the next announcement/speak.
            hideAvatar();
            // 暂时收起（同空闲自动隐藏）：右下角亮出拉手，点击可召回
            showAvatarPullout();
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('avatar:visibilityChanged', { visible: false });
            }
          },
        },
        { type: 'separator' },
        {
          label: isEn ? 'Close Menu' : '关闭菜单',
          role: 'close',
        },
      ];
    });
  });

  ipcMain.on('avatar:dragStart', (_event) => {
    // Get cursor position from screen
    const cursorPos = screen.getCursorScreenPoint();
    startAvatarDrag(cursorPos.x, cursorPos.y);
  });

  ipcMain.on('avatar:dragMove', (_event, data: { dx: number; dy: number }) => {
    moveAvatarDrag(data.dx, data.dy);
  });

  ipcMain.on('avatar:dragEnd', () => {
    endAvatarDrag();
    const bounds = getAvatarBounds();
    if (bounds) {
      const avatarConfig = getStore().get<any>('avatar_config') || {};
      avatarConfig.position = bounds;
      getStore().set('avatar_config', avatarConfig);
    }
  });
  // Renderer notifies avatar window of voice activity (ASR recording started).
  ipcMain.on('avatar:notifyVoiceActivity', () => {
    sendToAvatar('avatar:voiceActivity');
  });


  // Main window -> avatar: show/hide/setState
  ipcMain.handle('avatar:show', () => {
    showAvatar();
    sendToAvatar('avatar:show');
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    avatarConfig.enabled = true;
    getStore().set('avatar_config', avatarConfig);
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('avatar:visibilityChanged', { visible: true });
    }
    return { success: true };
  });

  ipcMain.handle('avatar:hide', () => {
    hideAvatar();
    sendToAvatar('avatar:hide');
    // 功能整体关闭（设置页开关）：拉手一并销毁，不留召回入口
    destroyAvatarPullout();
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    avatarConfig.enabled = false;
    getStore().set('avatar_config', avatarConfig);
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('avatar:visibilityChanged', { visible: false });
    }
    return { success: true };
  });

  ipcMain.handle('avatar:setEnabled', (_event, enabled: boolean) => {
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    avatarConfig.enabled = enabled;
    getStore().set('avatar_config', avatarConfig);
    if (enabled) {
      if (!getAvatarWindow()) {
        initAvatarWindow();
      } else {
        showAvatar();
        sendToAvatar('avatar:show');
      }
      const mainWindow = getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('avatar:visibilityChanged', { visible: true });
      }
    } else {
      hideAvatar();
      sendToAvatar('avatar:hide');
      // 功能整体关闭：拉手一并销毁
      destroyAvatarPullout();
      const mainWindow = getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('avatar:visibilityChanged', { visible: false });
      }
    }
    return { success: true };
  });

  ipcMain.handle('avatar:setState', (_event, state: string) => {
    sendToAvatar('avatar:setState', { state });
    return { success: true };
  });

  ipcMain.handle('avatar:testSpeak', (_event, text: string) => {
    const effectiveVoiceId = getAvatarVoiceId();
    sendToAvatar('avatar:speak', {
      text: text || '你好，这是虚拟形象测试。',
      kind: 'notify',
      actions: null,
      // 设置页手动测试也算用户交互（舞台期可验证字幕/口型链路）
      voiceInteraction: true,
      voiceId: effectiveVoiceId,
      speechRate: getAvatarSpeechRate(),
      ttsEngine: getAvatarTtsEngine(),
    });
    return { success: true };
  });

  // Test a specific blendShape expression (for settings UI test buttons).
  ipcMain.handle('avatar:testExpression', (_event, expression: string) => {
    const bs: Record<string, number> = {};
    const exprMap: Record<string, string> = {
      happy: 'happy', angry: 'angry', sad: 'sad',
      relaxed: 'relaxed', surprised: 'surprised', neutral: 'neutral',
    };
    const key = exprMap[expression] || 'neutral';
    if (key !== 'neutral') bs[key] = 0.7; else bs.relaxed = 0.3;
    const effectiveVoiceId = getAvatarVoiceId();
    sendToAvatar('avatar:speak', {
      text: expression + ' expression test',
      kind: 'notify',
      actions: { blendShapes: bs, head: { nod: false, shake: false, tilt: 0 }, gaze: { target: 'user', intensity: 0.8 }, gesture: 'none', duration: 3000 },
      voiceInteraction: true,
      voiceId: effectiveVoiceId,
      speechRate: getAvatarSpeechRate(),
      ttsEngine: getAvatarTtsEngine(),
    });
    return { success: true };
  });

  ipcMain.handle('avatar:stopSpeak', () => {
    sendToAvatar('avatar:stopSpeak');
  });

  ipcMain.handle('avatar:getEnabled', () => {
    return isAvatarEnabled();
  });

  // --- Avatar renderer/model/expression handlers ---

  // Speak with full options (kind + actions + voice) - used when avatar routes TTS.
  // voiceInteraction：语音模式用户交互播报标记（voiceFlowService/intentService 打上），
  // 全屏舞台期仅此类播报上舞台，其余来源静默丢弃。
  ipcMain.handle('avatar:speakWithOptions', (_event, opts: { text: string; kind?: string; actions?: any; voiceId?: string; ttsEngine?: TtsEngineKind; speechRate?: number; sessionId?: string; voiceInteraction?: boolean }) => {
    // 语音模式交互播报同步记入舞台通话记录（chat 模式流式已记档的此处 final 同文
    // 去重收口；非语音模式的 voiceInteraction 播报不存在——两层门防 testSpeak/P2P
    // 等来源混入）
    if (opts.voiceInteraction === true && getAvatarVoiceState().voiceModeEnabled) {
      appendStageAiReply('final', opts.text || '');
    }
    // 角色音色可越过全局配置（agent 音色随播报成对携带）：引擎结构化字段优先，
    //  缺省取当前角色镜像位（getAvatarTtsEngine）
    const effectiveVoiceId = opts.voiceId || getAvatarVoiceId();
    sendToAvatar('avatar:speak', {
      text: opts.text || '',
      kind: opts.kind || 'notify',
      actions: opts.actions ?? null,
      voiceId: effectiveVoiceId,
      speechRate: opts.speechRate || getAvatarSpeechRate(),
      sessionId: opts.sessionId,
      voiceInteraction: opts.voiceInteraction === true,
      ttsEngine: opts.ttsEngine || getAvatarTtsEngine(),
    });
    return { success: true };
  });

  // List available VRM models from public/models/vrm.
  ipcMain.handle('avatar:listVrmModels', () => {
    return listVrmModels();
  });

  // 读取用户 VRM 模型二进制（user-vrm://<目录名> 标记 → Uint8Array；渲染层 GLTFLoader.parse 消费）
  ipcMain.handle('avatar:readVrmModel', (_event, pathMarker: string) => {
    return readVrmModel(String(pathMarker || ''));
  });

  // --- BVH 动作动态注册表（目录化：内置 + 用户 userData/bvh） ---

  // 动作列表（设置页按钮 / 头像窗口随机队列 / LLM 动作消费共用；读注册表缓存）
  ipcMain.handle('avatar:listBvhMotions', () => {
    return getBvhMotions();
  });

  // 读取用户 BVH 动作文本（user-bvh://<目录名> 标记 → string；渲染层 BVHLoader.parse 消费）
  ipcMain.handle('avatar:readBvhMotion', (_event, pathMarker: string) => {
    return readBvhMotion(String(pathMarker || ''));
  });

  // LLM 提示词动作列表（预计算字符串缓存，主窗口渲染层拼 chat 模式 prompt 用）
  ipcMain.handle('avatar:getBvhPromptList', () => {
    return getBvhPromptList();
  });

  // --- 卡通宠物（Codex v2 Sprite 图集）---

  // 列出内置 + 用户宠物（设置页选择列表 / 头像窗口加载图集共用）
  ipcMain.handle('avatar:listPets', () => {
    return listPets();
  });

  // 注：形象类型/宠物归属角色（persona）后，avatar:setPet/avatar:setRenderer 已删除；
  // 切换走 persona IPC → applyPersonaSideEffects 单推 avatar:switchRenderer（v2）。

  // Set VRM model path. Persist + forward to avatar window.
  ipcMain.handle('avatar:setModel', (_event, modelPath: string) => {
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    avatarConfig.vrmModelPath = modelPath;
    getStore().set('avatar_config', avatarConfig);
    sendToAvatar('avatar:switchModel', { modelPath });
    // 反向同步：AvatarTab 换模型 / AvatarApp 自愈回写 → 单向同步进当前角色实体（防互踢死循环）
    syncActivePersonaModel(modelPath);
    return { success: true };
  });

  // 设置虚拟形象大小（0.5~4.0 倍）。持久化 + 窗口在显示时以底部中心为锚点立即缩放。
  ipcMain.handle('avatar:setScale', (_event, scale: number) => {
    const applied = setAvatarScale(Number(scale));
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    avatarConfig.scale = applied;
    getStore().set('avatar_config', avatarConfig);
    return { success: true, scale: applied };
  });

  ipcMain.handle('avatar:playGesture', (_event, gesture: string) => {
    sendToAvatar('avatar:playGesture', { gesture });
    return { success: true };
  });

  // 播报中迟到的 actions 补投（chat 模式流式：reply 标签闭合即起播 TTS，actions
  // 段后到）。路由同 speak（sendToAvatar 舞台/桌宠双集合），窗口侧与 speak 载荷
  // actions 同构消费（表情/头/注视/手势 + 可选全身动作）
  ipcMain.handle('avatar:applyActions', (_event, actions: any) => {
    sendToAvatar('avatar:applyActions', { actions: actions ?? null });
    return { success: true };
  });

  // 渲染降载调参（测试VRM弹窗调试）：fps 上限（默认30）/pixelRatio（默认1）/
  // antialias（默认关）。合并 patch 写 avatar_config.renderTuning 持久化，
  // 并推送 avatar:renderTuning 到 avatar 窗口即时生效（无需重开窗口）。
  ipcMain.handle('avatar:setRenderTuning', (_event, tuning: { fps?: number; pixelRatio?: number; antialias?: boolean }) => {
    const avatarConfig = getStore().get<any>('avatar_config') || {};
    const cur = avatarConfig.renderTuning || {};
    const next: { fps: number; pixelRatio: number; antialias: boolean } = {
      fps: Number.isFinite(Number(cur.fps)) && Number(cur.fps) > 0 ? Number(cur.fps) : 30,
      pixelRatio: Number.isFinite(Number(cur.pixelRatio)) && Number(cur.pixelRatio) > 0 ? Number(cur.pixelRatio) : 1,
      antialias: cur.antialias === true,
    };
    if (tuning) {
      if (Number.isFinite(Number(tuning.fps)) && Number(tuning.fps) > 0) {
        next.fps = Math.max(5, Math.min(120, Math.round(Number(tuning.fps))));
      }
      if (Number.isFinite(Number(tuning.pixelRatio)) && Number(tuning.pixelRatio) > 0) {
        next.pixelRatio = Math.max(0.25, Math.min(3, Number(tuning.pixelRatio)));
      }
      if (typeof tuning.antialias === 'boolean') next.antialias = tuning.antialias;
    }
    avatarConfig.renderTuning = next;
    getStore().set('avatar_config', avatarConfig);
    sendToAvatar('avatar:renderTuning', next);
    return { success: true, renderTuning: next };
  });


  ipcMain.handle('avatar:playBvhDance', (_event, bvhPath: string, stopAfterMs?: number) => {
    sendToAvatar('avatar:playBvhDance', stopAfterMs != null ? { bvhPath, stopAfterMs } : { bvhPath });
    return { success: true };
  });

  ipcMain.handle('avatar:stopBvhDance', () => {
    sendToAvatar('avatar:stopBvhDance');
    return { success: true };
  });
};
