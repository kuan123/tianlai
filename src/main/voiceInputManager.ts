import { globalShortcut, clipboard, BrowserWindow, ipcMain, screen } from 'electron';
import path from 'path';
import { sherpaAsrService } from './sherpaAsrService';
import { showTrayBalloon } from './trayManager';
import { APP_NAME, displayAccel } from './appConstants';
import { resolveThemeFromConfig } from './appConfig';
import { isAvatarVisible, sendToAvatar, updateAvatarVoiceState, getAvatarVoiceState } from './avatarWindow';
import { getMainWindow } from './appContext';
const FIXED_SHORTCUT = 'Super+Alt+Space';
// 会议模式快捷键候选（按优先级）：Win+Alt+M 在部分机器被系统/其他软件占用，
// Windows 下 globalShortcut.register 被占用时不抛异常而是静默失败，必须用 isRegistered 复核后降级
const MEETING_SHORTCUT_CANDIDATES = ['Super+Alt+M', 'Super+Alt+N', 'Control+Alt+M'];
// 语音模式（虚拟人语音通话）快捷键候选（按优先级）：Win+Alt+C（Call）；
// 与语音 Space、会议 M/N、便签 B/J、剪贴板 V/K、搜索 P/F、Hub H/G 均不冲突
const VOICE_MODE_SHORTCUT_CANDIDATES = ['Super+Alt+C', 'Super+Alt+T', 'Control+Alt+C'];


export class VoiceInputManager {
  private overlayWindow: BrowserWindow | null = null;
  private registeredAccelerators: string[] = [];
  private _getStore: (() => any) | null = null;
  private _mainWindow: BrowserWindow | null = null;
  // 语音输入会话状态机：idle（空闲）→ recording（录音中）→ finalizing（识别收尾/智能改写中）→ idle
  // finalizing 期间忽略快捷键，由渲染进程上报 voiceInput:finished 或兜底定时器回到 idle
  private viState: 'idle' | 'recording' | 'finalizing' = 'idle';
  private finalizeTimer: ReturnType<typeof setTimeout> | null = null;
  // 会议模式状态：idle / recording（双通道采集中）。停止即回 idle——
  // 转写在渲染层后台串行进行，不占用快捷键（期间可正常语音输入）
  private meetingState: 'idle' | 'recording' = 'idle';
  /** 主快捷键是否注册成功（命令面板/功能列表据此展示实际生效快捷键，空串=不可用） */
  private mainShortcutActive = false;
  // 实际注册成功的会议快捷键（候选被占用时与用户认知不一致，需透出给设置界面/浮层）
  private meetingAccelerator = '';
  // 实际注册成功的语音模式快捷键（候选被占用时降级，透出给设置界面/功能列表）
  private voiceModeAccelerator = '';
  // 收尾阶段兜底超时：ASR 结束片/LLM 改写挂起时强制回到 idle，保证快捷键始终可恢复
  private static FINALIZE_TIMEOUT_MS = 30_000;

  init(getStore?: () => any, mainWindow?: BrowserWindow): void {
    this._getStore = getStore || null;
    this._mainWindow = mainWindow || null;
    this.registerIpcHandlers();
    this.registerFromConfig();
  }

  destroy(): void {
    this.unregisterAll();
    this.clearFinalizeTimer();
    this.closeOverlay();
  }

  registerFromConfig(): void {
    this.unregisterAll();
    const s = this.getStore();
    if (!s) return;
    const cfg = s.get('app_config') || {};
    // 首跑写入默认配置；此后字段缺省由各消费方自行兜底（应用未发布，无老配置升级逻辑）
    if (!cfg.voiceInput) {
      cfg.voiceInput = {
        enabled: true,
        asrModel: 'zipformer-wenetspeech',
        meetingAsrModel: 'zipformer-small-ctc-zh',
        hotwords: '',
        smartRewrite: false,
        overlayPosition: null,
        overlayStyle: 'stack',
        overlayShowText: true,
      };
      s.set('app_config', cfg);
    }
    // 语音输入为默认启用的核心能力（设置页已无开关），快捷键固定不可配置：统一注册 FIXED_SHORTCUT
    this.registerShortcut(FIXED_SHORTCUT, 'push');
    // 会议模式快捷键（Win+Alt+M）：开始/停止双通道录音
    this.registerMeetingShortcut();
    // 语音模式快捷键（Win+Alt+C）：开启/停止虚拟人语音通话
    this.registerVoiceModeShortcut();
  }

  private registerShortcut(shortcut: string, mode: string): void {
    const accel = this.parseAccelerator(shortcut);
    if (!accel) return;
    try {
      globalShortcut.register(accel, () => this.onMainShortcut(mode));
      // Windows 下 register 被占用时不抛异常而是静默失败，必须 isRegistered 复核：
      // 主快捷键被占用即核心功能失效，需托盘气泡明确告知（不能静默）
      if (!globalShortcut.isRegistered(accel)) {
        try { globalShortcut.unregister(accel); } catch { /* ignore */ }
        console.error(`[VoiceInput] Main shortcut ${accel} occupied by another app, voice input unavailable`);
        showTrayBalloon(APP_NAME, '语音输入暂不可用：快捷键 Win+Alt+Space 被其他软件占用，请关闭占用软件后重启本应用');
        return;
      }
      this.registeredAccelerators.push(accel);
      this.mainShortcutActive = true;
    } catch (e) {
      console.error('[VoiceInput] Register failed:', e);
      this.mainShortcutActive = false;
      showTrayBalloon(APP_NAME, '语音输入暂不可用：快捷键 Win+Alt+Space 注册失败，请重启本应用');
    }
  }

  /** 主快捷键回调：再按一次结束。抽出供 toggleVoiceInput 复用，与快捷键共用同一状态机 */
  private onMainShortcut(mode: string): void {
    // 会议录音进行中：语音输入快捷键让位（互斥，防止双链路同时抢麦克风/浮层）
    if (this.meetingState !== 'idle') return;
    switch (this.viState) {
      case 'idle':
        this.viState = 'recording';
        this.pushVoiceActivityState();
        this.showOverlay();
        this.notifyMainWindow('voiceInput:start', { mode });
        break;
      case 'recording':
        this.viState = 'finalizing';
        this.pushVoiceActivityState();
        this.startFinalizeTimer();
        this.sendToOverlay('overlay:timerStop');
        this.notifyMainWindow('voiceInput:stop', {});
        break;
      case 'finalizing':
        // 识别收尾/智能改写中：忽略快捷键，避免新旧会话交叉导致状态错乱
        break;
    }
  }

  /** 录音/会议状态变化推 avatar 窗口（合并进 avatar:voiceState 单通道，语音条按钮样式跟随） */
  private pushVoiceActivityState(): void {
    updateAvatarVoiceState({
      isRecording: this.viState !== 'idle',
      isMeetingActive: this.meetingState === 'recording',
    });
  }

  /** 主快捷键实际生效值（被占用/未启用返回空串；展示统一 Win 风格，命令面板/功能列表用） */
  getMainShortcut(): string {
    return this.mainShortcutActive ? displayAccel(FIXED_SHORTCUT) : '';
  }

  /** 会议快捷键实际注册值（候选降级后可能非首选，透出保持与用户认知一致） */
  getMeetingShortcut(): string {
    return displayAccel(this.meetingAccelerator);
  }

  /** 语音模式快捷键实际注册值（候选降级后可能非首选，透出保持与用户认知一致） */
  getVoiceModeShortcut(): string {
    return displayAccel(this.voiceModeAccelerator);
  }

  /** 会议录音是否进行中（命令面板据此切换「开始/结束会议」文案） */
  isMeetingRecording(): boolean {
    return this.meetingState === 'recording';
  }

  /** 会议开始/结束开关（命令面板等入口复用，行为同按下会议快捷键） */
  toggleMeeting(): void {
    this.onMeetingShortcut();
  }

  /** 语音输入开始/结束开关（功能列表/右键菜单等入口复用，行为同按下语音快捷键） */
  toggleVoiceInput(): void {
    this.onMainShortcut('push');
  }

  /** 语音模式开/停开关（功能列表/命令面板等入口复用，行为同按下语音模式快捷键） */
  toggleVoiceMode(): void {
    this.onVoiceModeShortcut();
  }

  /** 会议模式快捷键：按候选优先级注册，全部被占用时记错误日志（会议模式不可用） */
  private registerMeetingShortcut(): void {
    this.meetingAccelerator = '';
    for (const candidate of MEETING_SHORTCUT_CANDIDATES) {
      const accel = this.parseAccelerator(candidate);
      if (!accel) continue;
      try {
        globalShortcut.register(accel, () => this.onMeetingShortcut());
        if (!globalShortcut.isRegistered(accel)) {
          try { globalShortcut.unregister(accel); } catch { /* ignore */ }
          console.warn(`[VoiceInput] Meeting shortcut ${candidate} occupied by another app, trying fallback...`);
          continue;
        }
        this.meetingAccelerator = accel;
        this.registeredAccelerators.push(accel);
        if (accel !== MEETING_SHORTCUT_CANDIDATES[0]) {
          console.warn(`[VoiceInput] Meeting shortcut fallback to ${accel}`);
        }
        return;
      } catch (e) {
        console.error(`[VoiceInput] Register meeting shortcut ${candidate} failed:`, e);
      }
    }
    console.error('[VoiceInput] All meeting shortcut candidates occupied, meeting mode unavailable');
  }

  /** 会议模式快捷键回调：再按一次结束。停止后立即回 idle，转写由渲染层后台完成 */
  private onMeetingShortcut(): void {
    if (this.meetingState === 'recording') {
      this.meetingState = 'idle';
      this.pushVoiceActivityState();
      // avatar 路径：录音已停即收起虚拟人下语音条（浮层路径由渲染层 hideOverlay 收尾）
      if (isAvatarVisible()) sendToAvatar('avatar:voiceInput', { visible: false });
      this.sendToOverlay('overlay:timerStop');
      this.sendToOverlay('overlay:meeting', null);
      this.notifyMainWindow('voiceInput:stop', {});
      return;
    }
    // 语音输入进行中：忽略，避免双链路同时抢麦克风/浮层
    if (this.viState !== 'idle') return;
    this.meetingState = 'recording';
    this.pushVoiceActivityState();
    this.showOverlay();
    this.sendToOverlay('overlay:meeting', 'recording');
    this.notifyMainWindow('voiceInput:start', { mode: 'meeting' });
  }

  /** 语音模式快捷键：按候选优先级注册，全部被占用时记错误日志（语音模式仍可从界面开启） */
  private registerVoiceModeShortcut(): void {
    this.voiceModeAccelerator = '';
    for (const candidate of VOICE_MODE_SHORTCUT_CANDIDATES) {
      const accel = this.parseAccelerator(candidate);
      if (!accel) continue;
      try {
        globalShortcut.register(accel, () => this.onVoiceModeShortcut());
        if (!globalShortcut.isRegistered(accel)) {
          try { globalShortcut.unregister(accel); } catch { /* ignore */ }
          console.warn(`[VoiceInput] Voice mode shortcut ${candidate} occupied by another app, trying fallback...`);
          continue;
        }
        this.voiceModeAccelerator = accel;
        this.registeredAccelerators.push(accel);
        if (accel !== VOICE_MODE_SHORTCUT_CANDIDATES[0]) {
          console.warn(`[VoiceInput] Voice mode shortcut fallback to ${accel}`);
        }
        return;
      } catch (e) {
        console.error(`[VoiceInput] Register voice mode shortcut ${candidate} failed:`, e);
      }
    }
    console.error('[VoiceInput] All voice mode shortcut candidates occupied, voice mode hotkey unavailable');
  }

  /** 语音模式快捷键回调：再按一次停止。转发主窗 CoworkView 的 quickAction 管线
   *  （与舞台右键菜单/虚拟人头顶电话键同路，startCall/endCall 在渲染层幂等保护），
   *  状态镜像判向；录音管线在隐藏的主窗照常跑，与全屏舞台/桌宠显隐无关。 */
  private onVoiceModeShortcut(): void {
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const inVoiceCall = getAvatarVoiceState().voiceModeEnabled;
    mainWindow.webContents.send('avatar:quickAction', { action: inVoiceCall ? 'endCall' : 'startCall' });
  }

  private startFinalizeTimer(): void {
    this.clearFinalizeTimer();
    this.finalizeTimer = setTimeout(() => {
      this.finalizeTimer = null;
      console.warn('[VoiceInput] Finalize timeout, force reset to idle');
      this.viState = 'idle';
      this.pushVoiceActivityState();
      this.sendToOverlay('overlay:timerStop');
      this.hideOverlay();
      this.notifyMainWindow('voiceInput:abort', {});
    }, VoiceInputManager.FINALIZE_TIMEOUT_MS);
  }

  private clearFinalizeTimer(): void {
    if (this.finalizeTimer) { clearTimeout(this.finalizeTimer); this.finalizeTimer = null; }
  }

  /** 渲染进程上报一次输入会话完全结束（文本已插入、浮层已隐藏），快捷键恢复可用 */
  private finishSession(): void {
    this.clearFinalizeTimer();
    this.viState = 'idle';
    this.pushVoiceActivityState();
  }

  unregisterAll(): void {
    for (const accel of this.registeredAccelerators) {
      try { globalShortcut.unregister(accel); } catch { /* ignore */ }
    }
    this.registeredAccelerators.length = 0;
    this.mainShortcutActive = false;
  }

  private parseAccelerator(shortcut: string): string {
    let s = shortcut.trim();
    s = s.replace(/CommandOrControl/gi, "CommandOrControl");
    s = s.replace(/Ctrl/gi, "Control");
    s = s.replace(/Win/gi, "Super");
    s = s.replace(/Cmd/gi, "Super");
    const parts = s.split("+").map(p => p.trim());
    const mods = ["Control","Alt","Shift","Super","CommandOrControl","CmdOrCtrl","Command","Meta"];
    const lastPart = parts[parts.length - 1];
    if (mods.some(m => m.toLowerCase() === lastPart.toLowerCase())) {
      console.warn("[VoiceInput]" + " invalid shortcut (no main key): " + s);
      return '';
    }
    return s;
  }


  private createOverlay(): BrowserWindow | null {
    const cfg = this.getStore()?.get('app_config')?.voiceInput || {};
    const savedPos = cfg.overlayPosition;
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const winW = 380, winH = 175;
    const defX = Math.floor((width - winW) / 2);
    const defY = height - winH - 60;
    let x = savedPos?.x ?? defX;
    let y = savedPos?.y ?? defY;
    // 保存的位置可能因分辨率/显示器布局变化而落在所有屏幕之外，此时回退到默认位置
    const onScreen = screen.getAllDisplays().some(d => {
      const b = d.bounds;
      return x + winW > b.x + 20 && x < b.x + b.width - 20 && y + winH > b.y + 20 && y < b.y + b.height - 20;
    });
    if (!onScreen) { x = defX; y = defY; }
    // 主题随主窗：URL search 携带初始主题（透明窗无背景色，仅页内换肤），运行期切换走 app:theme 广播
    const theme = resolveThemeFromConfig(this.getStore()?.get('app_config'));
    const w = new BrowserWindow({
      width: winW, height: winH,
      x, y,
      frame: false, transparent: true, resizable: false,
      alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
      focusable: true, show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    const isDev = process.env.NODE_ENV === 'development';
    // tianlai 的 vite 将 voiceInputOverlay.html 输出到 dist 根目录
    const htmlPath = isDev ? path.join(__dirname, '../src/renderer/voiceInputOverlay.html') : path.join(__dirname, '../dist/voiceInputOverlay.html');
    w.loadFile(htmlPath, { search: `theme=${theme}` });
    w.on('move', () => {
      const [nx, ny] = w.getPosition();
      const s = this.getStore();
      if (s) {
        const ac = s.get('app_config') || {};
        const vi = ac.voiceInput || {};
        vi.overlayPosition = { x: nx, y: ny };
        ac.voiceInput = vi;
        s.set('app_config', ac);
      }
    });
    return w;
  }

  private closeOverlay(): void {
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) this.overlayWindow.destroy();
    this.overlayWindow = null;
  }

  /** 语音 UI 咽喉点：avatar 可见时不弹浮层，语音条渲染进虚拟人窗口底部。
   *  kind 由调用时状态推导（onMainShortcut 先置 recording 再调；onMeetingShortcut
   *  先置 meetingState 再调），avatar:voiceInput {visible:true} 单事件承载。 */
  showOverlay(): void {
    if (isAvatarVisible()) {
      // 半途开 avatar（浮层已在显示）：收掉浮层防双 UI
      if (this.overlayWindow && !this.overlayWindow.isDestroyed() && this.overlayWindow.isVisible()) {
        this.overlayWindow.hide();
      }
      sendToAvatar('avatar:voiceInput', { visible: true, kind: this.meetingState === 'recording' ? 'meeting' : 'voice' });
      return;
    }
    if (!this.overlayWindow || this.overlayWindow.isDestroyed()) this.overlayWindow = this.createOverlay();
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.overlayWindow.show();
      this.sendToOverlay('overlay:clear');
    }
  }

  hideOverlay(): void {
    // 与 showOverlay 对偶：avatar 可见时结束事件发虚拟人窗口收起语音条；
    // 浮层本身无条件隐藏（防"浮层显示后 avatar 才可见"的跨路径残留）
    if (isAvatarVisible()) sendToAvatar('avatar:voiceInput', { visible: false });
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.overlayWindow.hide();
    }
  }

  sendToOverlay(channel: string, data?: any): void {
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) this.overlayWindow.webContents.send(channel, data);
  }

  private registerIpcHandlers(): void {
    ipcMain.handle("voiceInput:getConfig", () => {
      const s = this._getStore ? this._getStore() : null;
      if (!s) return null;
      const cfg = s.get("app_config") || {};
      const vi = cfg.voiceInput || null;
      // 附带只读运行时信息：实际生效的会议/语音模式快捷键（被占用时自动降级）+ 会议状态（浮层首载补状态）
      return vi ? { ...vi, meetingShortcut: this.meetingAccelerator, voiceModeShortcut: this.voiceModeAccelerator, meetingState: this.meetingState } : null;
    });
    ipcMain.handle('voiceInput:updateConfig', (_e, patch) => {
      const s = this.getStore();
      if (!s) return null;
      const cfg = s.get('app_config') || {};
      cfg.voiceInput = { ...cfg.voiceInput, ...patch };
      s.set('app_config', cfg);
      this.registerFromConfig();
      // 浮层样式变更实时推送到浮层窗口（窗口常驻隐藏，下次显示即生效）
      if (patch && patch.overlayStyle) this.sendToOverlay('overlay:style', patch.overlayStyle);
      // 是否显示说话文本变更实时推送（未配置时默认显示）
      if (patch && 'overlayShowText' in patch && patch.overlayShowText !== undefined) {
        this.sendToOverlay('overlay:showTextEnabled', patch.overlayShowText);
      }
      // ASR 模型切换：选新模型时后台预热（加载耗时数秒），切换/清空时释放已加载识别器
      if (patch && 'asrModel' in patch && patch.asrModel !== undefined) {
        if (sherpaAsrService.selectModel(patch.asrModel)) sherpaAsrService.warmup();
      }
      // 热词变更：按新热词重建识别器（模型不变，decodingMethod 随热词有无自动切换）
      if (patch && 'hotwords' in patch && patch.hotwords !== undefined) sherpaAsrService.reload();
      return { success: true };
    });
    ipcMain.handle('voiceInput:insertText', async (_e, text) => {
      await this.insertTextAtCursor(text);
      return { success: true };
    });
    ipcMain.handle('voiceInput:overlayText', (_e, text) => {
      // avatar 可见：partial 文本发虚拟人下语音条（旧浮层隐藏时发送无害，双路径不互斥）
      if (isAvatarVisible()) sendToAvatar('avatar:voiceInput', { text: String(text ?? '') });
      else this.sendToOverlay('overlay:showText', text);
      return { success: true };
    });
    ipcMain.handle('voiceInput:overlayStatus', (_e, status) => {
      const phase = status && status.phase === 'rewriting' ? 'rewriting' : 'recording';
      if (isAvatarVisible()) sendToAvatar('avatar:voiceInput', { phase });
      else this.sendToOverlay('overlay:status', status);
      return { success: true };
    });

    ipcMain.handle('voiceInput:hideOverlay', () => { this.hideOverlay(); return { success: true }; });
    ipcMain.handle('voiceInput:finished', () => { this.finishSession(); return { success: true }; });

    // 浮层结束按钮（nodeIntegration 直发）：与快捷键同语义，但只在对应会话进行中生效
    //（防 finalizing/idle 态误触发新会话）。avatar 路径的同语义按钮走 avatar:quickAction。
    ipcMain.on('voiceInput:overlayStop', (_e, payload: { kind?: string }) => {
      if (payload?.kind === 'meeting') {
        if (this.meetingState === 'recording') this.onMeetingShortcut();
      } else {
        if (this.viState === 'recording') this.onMainShortcut('push');
      }
    });
  }

  private getStore(): any {
    return this._getStore ? this._getStore() : null;
  }

  private notifyMainWindow(channel: string, data?: any): void {
    if (this._mainWindow && !this._mainWindow.isDestroyed()) {
      this._mainWindow.webContents.send(channel, data);
    }
  }

  private async insertTextAtCursor(text: string): Promise<void> {
    if (!text) return;
    try {
      // 写入剪贴板后模拟 Ctrl+V，之后不恢复旧剪贴板内容：
      // 光标不在可输入位置导致自动粘贴失败时，识别文本仍留在剪贴板，
      // 用户切到输入框后可手动 Ctrl+V 补粘
      clipboard.writeText(text);
      await this.pasteWithVbs();
    } catch (e) {
      console.error('[VoiceInput] insertText error:', e);
      clipboard.writeText(text);
    }
  }

  private async pasteWithVbs(): Promise<void> {
    const { spawnSync } = require('child_process');
    const isDev = process.env.NODE_ENV === 'development';
    const vbsPath = isDev ? path.join(__dirname, '../scripts/paste.vbs') : path.join(process.resourcesPath, 'scripts/paste.vbs');
    // 直接 spawn wscript.exe（不经 cmd.exe）：超时 kill 命中实际进程而非 cmd 壳；
    // 失败不致命——文本已在剪贴板，用户可手动 Ctrl+V 补粘
    const r = spawnSync('wscript.exe', [vbsPath], { timeout: 5000, windowsHide: true });
    if (r.error) throw r.error;
  }
}

export const voiceInputManager = new VoiceInputManager();
