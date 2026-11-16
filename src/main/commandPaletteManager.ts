// 全局搜索 / 命令面板（Command Palette）：全局快捷键唤出的浮层面板，
// 统一检索六类数据（语音/会议/便签文本、桌面便签、剪贴板历史、事项、周报）并聚合常用命令。
// 设计与交互规格见 temp-code/global-search-design.md：
// - 检索：SQL LIKE（%/_ 转义同剪贴板面板）六路查询按类型分组，FTS5+中文分词留作演进
// - 分组：voice_history 按 asr_model 拆三组（'meeting:%'=会议、'text-note'=便签、其余=语音）
// - 动作：记录类 Enter=复制全文（剪贴板轮询随后自然置顶入库，无特殊处理）；事项 Enter=打开主页
// - 命令：新建便签 / 开始或结束会议 / 剪贴板历史 / 打开主页（空搜索时展示，有关键词时前缀混入）
// - 窗口：clipboardHistory 同款 frameless 置顶小窗（nodeIntegration 内联脚本），
//   位置记忆 app_config.palettePosition，失焦自动隐藏
// - 登录门：与其他快捷键入口一致（interceptForLogin）
import { globalShortcut, BrowserWindow, ipcMain, screen, clipboard } from 'electron';
import path from 'path';
import type { SqlValue } from 'sql.js';
import { readAppConfig, patchAppConfig, resolveThemeFromConfig } from './appConfig';
import type { SqliteStore } from './sqliteStore';
import { showTrayBalloon } from './trayManager';
import { APP_NAME, displayAccel } from './appConstants';
import { voiceInputManager } from './voiceInputManager';
import { getAvatarVoiceState } from './avatarWindow';
import { quickNoteManager } from './quickNoteManager';
import { clipboardHistoryManager } from './clipboardHistoryManager';
import { getLoginConsent } from './libs/clientIdentity';

/** 快捷键候选（按优先级）：Win+Alt+P（Palette）；与语音 Space、会议 M/N、便签 B/J、剪贴板 V/K 均不冲突 */
const PALETTE_SHORTCUT_CANDIDATES = ['Super+Alt+P', 'Super+Alt+F', 'Control+Alt+P'];
/** 面板尺寸（比剪贴板面板大一档，承载分组结果与展开全文） */
const WIN_W = 660;
const WIN_H = 640;
/** 每个分组返回条数上限 */
const GROUP_LIMIT = 8;
/** voice_history 单查询上限（取回后拆语音/会议/便签三组，再各裁 GROUP_LIMIT） */
const RECORD_LIMIT = 200;
/** 单条全文上限（复制/展开预览用，防超长会议转写撑爆面板响应） */
const FULL_TEXT_LIMIT = 5_000;

export type PaletteItemType = 'command' | 'matter' | 'voice' | 'meeting' | 'note' | 'sticky' | 'clipboard' | 'report';

export interface PaletteItem {
  id: string;
  type: PaletteItemType;
  /** 事项名 / 周报标题 / 命令名 */
  title: string;
  /** 单行预览（≤200 字符，前端做 <mark> 高亮） */
  preview: string;
  /** 复制用全文（记录类，截断保护） */
  fullText: string;
  /** 时间戳：记录用 started_at，其余用 updated_at / created_at */
  at: number;
  /** 附加信息：命令的快捷键提示 / 记录的字数等 */
  extra?: string;
}

export interface PaletteGroup {
  type: PaletteItemType;
  total: number;
  items: PaletteItem[];
}

export interface PaletteSearchResult {
  groups: PaletteGroup[];
  /** 全部分组命中总数（底栏计数） */
  total: number;
  /** 仅空搜索时附带：库内是否已有任何记录（面板据此显示引导卡） */
  hasRecords?: boolean;
  /** 仅空搜索时附带：各入口实际生效快捷键（引导卡展示） */
  shortcuts?: { voice: string; meeting: string; note: string; clipboard: string };
}

export class CommandPaletteManager {
  private panelWindow: BrowserWindow | null = null;
  private registeredAccelerators: string[] = [];
  /** 实际注册成功的快捷键（候选被占用时降级，透出给设置界面） */
  private paletteAccelerator = '';
  private _getStore: (() => SqliteStore | null) | null = null;
  private _getWindow: (() => BrowserWindow | null) | null = null;

  init(getStore: () => SqliteStore | null, getWindow: () => BrowserWindow | null): void {
    this._getStore = getStore;
    this._getWindow = getWindow;
    this.registerShortcut();
    this.registerIpcHandlers();
  }

  destroy(): void {
    for (const accel of this.registeredAccelerators) {
      try { globalShortcut.unregister(accel); } catch { /* ignore */ }
    }
    this.registeredAccelerators.length = 0;
    if (this.panelWindow && !this.panelWindow.isDestroyed()) this.panelWindow.destroy();
    this.panelWindow = null;
  }

  private getStore(): SqliteStore | null {
    return this._getStore ? this._getStore() : null;
  }

  // ==================== 检索 ====================

  /** LIKE 通配符转义（同 clipboardHistoryManager：查询词本身含 %/_ 时避免全量命中） */
  private likePattern(q: string): string {
    return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  }

  private collapse(s: string): string {
    return String(s ?? '').replace(/\s+/g, ' ').trim();
  }

  private toItem(id: string, type: PaletteItemType, text: string, at: number, extra?: string): PaletteItem {
    return {
      id, type,
      title: '',
      preview: this.collapse(text).slice(0, 200),
      fullText: String(text ?? '').slice(0, FULL_TEXT_LIMIT),
      at,
      extra,
    };
  }

  search(query: string): PaletteSearchResult {
    const store = this.getStore();
    if (!store) return { groups: [], total: 0 };
    const q = query.trim();
    const db = store.getDatabase();

    // 命令组：空搜索全量展示；有关键词时按名称包含混入置顶
    const commands = this.commands().filter((c) => !q || c.title.includes(q));
    const groups: PaletteGroup[] = [];
    if (commands.length) {
      groups.push({
        type: 'command',
        total: commands.length,
        items: commands.map((c) => ({ id: c.id, type: 'command' as const, title: c.title, preview: '', fullText: '', at: 0, extra: c.hint })),
      });
    }

    if (!q) {
      // 空搜索：仅命令组（+引导卡信息），不查库
      return { groups, total: 0, hasRecords: this.hasAnyRecords(), shortcuts: this.entryShortcuts() };
    }

    const like = this.likePattern(q);
    const groupLimit = GROUP_LIMIT;

    // voice_history 一路查询拆三组（asr_model 约定：'meeting:%'=会议、'text-note'=便签、其余=语音）
    const voice: PaletteItem[] = [];
    const meeting: PaletteItem[] = [];
    const note: PaletteItem[] = [];
    try {
      const result = db.exec(
        "SELECT id, text, asr_model, started_at FROM voice_history WHERE text LIKE ? ESCAPE '\\' ORDER BY started_at DESC LIMIT ?",
        [like, RECORD_LIMIT] as SqlValue[]
      );
      for (const row of result[0]?.values ?? []) {
        const id = row[0] as string;
        const text = String(row[1] ?? '');
        const model = String(row[2] ?? '');
        const at = (row[3] as number) ?? 0;
        const item = this.toItem(id, 'voice', text, at, this.collapse(text).length + ' 字');
        if (model.startsWith('meeting:')) { item.type = 'meeting'; meeting.push(item); }
        else if (model === 'text-note') { item.type = 'note'; note.push(item); }
        else voice.push(item);
      }
    } catch (error) { console.error('[Palette] voice_history search failed:', error); }

    // 事项：名称 / 摘要 / 四区块分析 JSON 全文命中
    try {
      const result = db.exec(
        "SELECT id, name, summary, updated_at FROM matters WHERE name LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR analysis LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT ?",
        [like, like, like, groupLimit] as SqlValue[]
      );
      const items = (result[0]?.values ?? []).map((row) => {
        const item = this.toItem(row[0] as string, 'matter', String(row[2] ?? ''), (row[3] as number) ?? 0);
        item.title = this.collapse(String(row[1] ?? '')).slice(0, 120);
        return item;
      });
      if (items.length) groups.push({ type: 'matter', total: items.length, items });
    } catch (error) { console.error('[Palette] matters search failed:', error); }

    // 固定分组顺序：事项 → 语音 → 会议 → 便签 → 桌面便签 → 剪贴板 → 周报
    if (voice.length) groups.push({ type: 'voice', total: voice.length, items: voice.slice(0, groupLimit) });
    if (meeting.length) groups.push({ type: 'meeting', total: meeting.length, items: meeting.slice(0, groupLimit) });
    if (note.length) groups.push({ type: 'note', total: note.length, items: note.slice(0, groupLimit) });

    // 桌面便签（sticky_notes 由 stickyNoteManager 建表，理论已就绪；查失败按空组处理）
    try {
      const result = db.exec(
        "SELECT id, content, updated_at FROM sticky_notes WHERE content LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT ?",
        [like, groupLimit] as SqlValue[]
      );
      const items = (result[0]?.values ?? []).map((row) => this.toItem(row[0] as string, 'sticky', String(row[1] ?? ''), (row[2] as number) ?? 0));
      if (items.length) groups.push({ type: 'sticky', total: items.length, items });
    } catch { /* 表未建则跳过 */ }

    // 剪贴板历史（置顶优先，同面板排序）
    try {
      const result = db.exec(
        "SELECT id, content, updated_at FROM clipboard_history WHERE content LIKE ? ESCAPE '\\' ORDER BY pinned DESC, updated_at DESC LIMIT ?",
        [like, groupLimit] as SqlValue[]
      );
      const items = (result[0]?.values ?? []).map((row) => this.toItem(row[0] as string, 'clipboard', String(row[1] ?? ''), (row[2] as number) ?? 0));
      if (items.length) groups.push({ type: 'clipboard', total: items.length, items });
    } catch { /* 表未建则跳过 */ }

    // 周报归档（标题 / 正文命中）
    try {
      const result = db.exec(
        "SELECT id, title, content, created_at FROM weekly_reports WHERE title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?",
        [like, like, groupLimit] as SqlValue[]
      );
      const items = (result[0]?.values ?? []).map((row) => {
        const item = this.toItem(row[0] as string, 'report', String(row[2] ?? ''), (row[3] as number) ?? 0);
        item.title = this.collapse(String(row[1] ?? '')).slice(0, 120);
        return item;
      });
      if (items.length) groups.push({ type: 'report', total: items.length, items });
    } catch { /* 表未建则跳过 */ }

    // voice/meeting/note 的 total 用截断后的长度（与展示一致；RECORD_LIMIT 内的命中可能被裁剪，MVP 接受）
    return { groups, total: groups.reduce((sum, g) => sum + g.total, 0) };
  }

  /** 各数据源条目数（设置页展示） */
  counts(): { voice: number; meeting: number; note: number; sticky: number; clipboard: number; matter: number; report: number } {
    const store = this.getStore();
    const zero = { voice: 0, meeting: 0, note: 0, sticky: 0, clipboard: 0, matter: 0, report: 0 };
    if (!store) return zero;
    try {
      const result = store.getDatabase().exec(`
        SELECT
          (SELECT COUNT(*) FROM voice_history WHERE asr_model NOT LIKE 'meeting:%' AND asr_model <> 'text-note'),
          (SELECT COUNT(*) FROM voice_history WHERE asr_model LIKE 'meeting:%'),
          (SELECT COUNT(*) FROM voice_history WHERE asr_model = 'text-note'),
          (SELECT COUNT(*) FROM sticky_notes),
          (SELECT COUNT(*) FROM clipboard_history),
          (SELECT COUNT(*) FROM matters),
          (SELECT COUNT(*) FROM weekly_reports)
      `);
      const row = result[0]?.values[0];
      if (!row) return zero;
      return {
        voice: Number(row[0] ?? 0), meeting: Number(row[1] ?? 0), note: Number(row[2] ?? 0),
        sticky: Number(row[3] ?? 0), clipboard: Number(row[4] ?? 0), matter: Number(row[5] ?? 0), report: Number(row[6] ?? 0),
      };
    } catch {
      return zero;
    }
  }

  private hasAnyRecords(): boolean {
    const c = this.counts();
    return !!(c.voice || c.meeting || c.note || c.sticky || c.clipboard || c.matter || c.report);
  }

  /** 实际生效快捷键（候选降级后可能非首选；展示统一 Win 风格，功能列表卡片/设置页用） */
  getShortcut(): string {
    return displayAccel(this.paletteAccelerator);
  }

  /** 各入口实际生效快捷键（引导卡展示，降级注册后与用户认知保持一致） */
  private entryShortcuts(): { voice: string; meeting: string; note: string; clipboard: string } {
    return {
      voice: voiceInputManager.getMainShortcut(),
      meeting: voiceInputManager.getMeetingShortcut(),
      note: quickNoteManager.getShortcut(),
      clipboard: clipboardHistoryManager.getShortcut(),
    };
  }

  // ==================== 命令 ====================

  private commands(): Array<{ id: string; title: string; hint?: string }> {
    return [
      { id: 'new-note', title: '新建便签', hint: quickNoteManager.getShortcut() },
      { id: 'toggle-meeting', title: voiceInputManager.isMeetingRecording() ? '结束会议录音' : '开始会议录音', hint: voiceInputManager.getMeetingShortcut() },
      { id: 'toggle-voice-mode', title: getAvatarVoiceState().voiceModeEnabled ? '停止语音模式' : '开启语音模式', hint: voiceInputManager.getVoiceModeShortcut() },
      { id: 'clipboard-panel', title: '剪贴板历史', hint: clipboardHistoryManager.getShortcut() },
      { id: 'open-home', title: '打开主页' },
    ];
  }

  private runCommand(id: string): boolean {
    switch (id) {
      case 'new-note':
        quickNoteManager.show();
        return true;
      case 'toggle-meeting':
        voiceInputManager.toggleMeeting();
        return true;
      case 'toggle-voice-mode':
        voiceInputManager.toggleVoiceMode();
        return true;
      case 'clipboard-panel':
        clipboardHistoryManager.show();
        return true;
      case 'open-home': {
        const win = this._getWindow ? this._getWindow() : null;
        if (win && !win.isDestroyed()) {
          if (!win.isVisible()) win.show();
          win.focus();
        }
        return true;
      }
      default:
        return false;
    }
  }

  // ==================== 快捷键与面板窗口 ====================

  /** 候选优先级注册快捷键（Windows 下被占用是静默失败，必须 isRegistered 复核后降级） */
  private registerShortcut(): void {
    this.paletteAccelerator = '';
    for (const candidate of PALETTE_SHORTCUT_CANDIDATES) {
      try {
        globalShortcut.register(candidate, () => this.onShortcut());
        if (!globalShortcut.isRegistered(candidate)) {
          try { globalShortcut.unregister(candidate); } catch { /* ignore */ }
          console.warn(`[Palette] Shortcut ${candidate} occupied by another app, trying fallback...`);
          continue;
        }
        this.paletteAccelerator = candidate;
        this.registeredAccelerators.push(candidate);
        if (candidate !== PALETTE_SHORTCUT_CANDIDATES[0]) {
          console.warn(`[Palette] Shortcut fallback to ${candidate}`);
        }
        return;
      } catch (e) {
        console.error(`[Palette] Register shortcut ${candidate} failed:`, e);
      }
    }
    console.error('[Palette] All shortcut candidates occupied, global search unavailable');
  }

  /** 快捷键回调：可见则隐藏，否则唤起（未登录拦截，同语音输入/便签/剪贴板） */
  private onShortcut(): void {
    if (this.panelWindow && !this.panelWindow.isDestroyed() && this.panelWindow.isVisible()) {
      this.hide();
      return;
    }
    if (!this.isLoggedIn()) {
      this.interceptForLogin();
      return;
    }
    this.show();
  }

  private createWindow(): BrowserWindow {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    const savedPos = (readAppConfig(this.getStore()).palettePosition ?? null) as { x: number; y: number } | null;
    // 主题随主窗：URL search 携带初始主题（页内同步应用防闪白），运行期切换走 app:theme 广播
    const theme = resolveThemeFromConfig(readAppConfig(this.getStore()));
    // 首次弹出：屏幕中上部居中（搜索面板的对齐 Raycast 心智）
    const cursor = screen.getCursorScreenPoint();
    let x = savedPos?.x ?? Math.min(Math.max(cursor.x - WIN_W / 2, 8), width - WIN_W);
    let y = savedPos?.y ?? Math.min(Math.max(cursor.y - 120, 8), height - WIN_H);
    // 保存的位置可能因分辨率/显示器布局变化落在所有屏幕之外，回退到主屏中上部
    const onScreen = screen.getAllDisplays().some(d => {
      const b = d.bounds;
      return x + WIN_W > b.x + 20 && x < b.x + b.width - 20 && y + WIN_H > b.y + 20 && y < b.y + b.height - 20;
    });
    if (!onScreen) { x = Math.floor((width - WIN_W) / 2); y = Math.max(8, Math.floor(height * 0.18)); }
    const w = new BrowserWindow({
      width: WIN_W, height: WIN_H,
      x: Math.max(0, x), y: Math.max(0, y),
      // 不用 transparent：Windows 透明窗口与中文输入法候选框有兼容问题
      frame: false, transparent: false, resizable: false,
      alwaysOnTop: true, skipTaskbar: true,
      focusable: true, show: false,
      backgroundColor: theme === 'dark' ? '#1A1D27' : '#FFFFFF',
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    const isDev = process.env.NODE_ENV === 'development';
    const htmlPath = isDev ? path.join(__dirname, '../src/renderer/commandPalette.html') : path.join(__dirname, '../dist/src/renderer/commandPalette.html');
    w.loadFile(htmlPath, { search: `theme=${theme}` });
    // 拖动记忆位置（move 防抖后持久化，同便签/剪贴板面板模式）
    let moveSaveTimer: NodeJS.Timeout | null = null;
    w.on('move', () => {
      if (moveSaveTimer) clearTimeout(moveSaveTimer);
      moveSaveTimer = setTimeout(() => {
        moveSaveTimer = null;
        if (w.isDestroyed()) return;
        const [nx, ny] = w.getPosition();
        patchAppConfig(this.getStore(), { palettePosition: { x: nx, y: ny } });
      }, 300);
    });
    // 失焦自动隐藏（即查即走，无图钉态）
    w.on('blur', () => {
      if (!w.isDestroyed() && w.isVisible()) this.hide();
    });
    return w;
  }

  show(): void {
    if (!this.panelWindow || this.panelWindow.isDestroyed()) this.panelWindow = this.createWindow();
    const w = this.panelWindow;
    if (!w.isDestroyed()) {
      w.show();
      w.focus();
      this.sendToPanel('palette:shown');
    }
  }

  hide(): void {
    if (this.panelWindow && !this.panelWindow.isDestroyed()) this.panelWindow.hide();
  }

  private sendToPanel(channel: string, data?: any): void {
    if (this.panelWindow && !this.panelWindow.isDestroyed()) this.panelWindow.webContents.send(channel, data);
  }

  private isLoggedIn(): boolean {
    // tianlai 登录态在 login_consent kv（clientIdentity）
    const s = this.getStore();
    return !!s && getLoginConsent(s) !== null;
  }

  /** 未登录拦截：弹设置窗口登录门 + 托盘气泡说明（同语音输入/便签/剪贴板） */
  private interceptForLogin(): void {
    const win = this._getWindow ? this._getWindow() : null;
    if (win && !win.isDestroyed()) {
      if (!win.isVisible()) win.show();
      win.focus();
    }
    showTrayBalloon(APP_NAME, '全局搜索暂不可用：请先完成本地账号临时登录');
  }

  // ==================== IPC ====================

  private registerIpcHandlers(): void {
    // 设置页：实际生效快捷键 + 各数据源条目数
    ipcMain.handle('palette:getState', () => ({
      shortcut: displayAccel(this.paletteAccelerator),
      visible: !!(this.panelWindow && !this.panelWindow.isDestroyed() && this.panelWindow.isVisible()),
      counts: this.counts(),
    }));

    ipcMain.handle('palette:search', (_e, query: unknown) =>
      this.search(typeof query === 'string' ? query : ''));

    // 记录类条目复制：写剪贴板即可，剪贴板轮询随后自然入库置顶（预期行为）
    ipcMain.handle('palette:copy', (_e, text: unknown) => {
      if (typeof text === 'string' && text) clipboard.writeText(text);
      return { success: typeof text === 'string' && !!text };
    });

    // 事项条目：打开主页（MVP 不定位滚动，见设计文档 §7 演进）
    ipcMain.handle('palette:openMatter', () => {
      const win = this._getWindow ? this._getWindow() : null;
      if (win && !win.isDestroyed()) {
        if (!win.isVisible()) win.show();
        win.focus();
      }
      return { success: true };
    });

    ipcMain.handle('palette:runCommand', (_e, cmdId: unknown) =>
      ({ success: typeof cmdId === 'string' && this.runCommand(cmdId) }));

    ipcMain.on('palette:hide', () => this.hide());
  }
}

export const commandPaletteManager = new CommandPaletteManager();
