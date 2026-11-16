// Piper 离线音色动态注册表（主进程）：内置 public/models/tts + 用户
// userData/tts 目录化扫描——一音色一目录（vits onnx + tokens.txt + lexicon/espeak
// 前端 + 可选 voice.json 元数据，参照 VRM/pets 布局）。fs.watch 热刷新广播 +
// 选中音色自愈（用户音色被删时全局默认音色回落）。sherpaTtsService 合成前按
// 注册表解析 voiceId → 目录绝对路径（worker 不再持静态目录映射）。
//
// voice.json（可选，宽松收编：缺省字段回落推断值）：
//   { "voiceId": "piper_xiaoya", "name": "小雅（离线）", "nameEn": "Xiaoya",
//     "description": "…", "descriptionEn": "…", "gender": "female" }
//   内置目录建议携带完整清单；用户目录 voiceId 缺省回落目录名。
import path from 'path';
import fs from 'fs';
import { app, ipcMain } from 'electron';
import { getStore, getMainWindow } from '../appContext';
import { DEFAULT_PIPER_VOICE } from './voiceRegistry';

const isDev = process.env.NODE_ENV === 'development';

export interface PiperVoiceEntry {
  voiceId: string;
  name: string;
  nameEn: string;
  description?: string;
  descriptionEn?: string;
  gender?: 'male' | 'female' | 'child';
  source: 'builtin' | 'user';
  /** 音色目录绝对路径（主进程加载用，不随 IPC 下发） */
  dir: string;
}

// 内置 piper 音色根目录：dev 从源码 public/；prod extraResources 打包到 resources/models/tts
export function getBuiltinPiperRoot(): string {
  return isDev
    ? path.join(process.cwd(), 'public', 'models', 'tts')
    : path.join(process.resourcesPath, 'models', 'tts');
}

// 用户 piper 音色目录：userData/tts/<id>/（结构同内置，自由增减自动扫描）
export function getUserTtsRoot(): string {
  return path.join(app.getPath('userData'), 'tts');
}

const GENDERS = new Set(['male', 'female', 'child']);

// 读单个音色目录（voice.json 可缺省=宽松收编；模型/前端文件不全才跳过——
// 口径与 worker buildConfig 一致：*.onnx + tokens.txt + lexicon.txt|espeak-ng-data）
function readVoiceDir(dir: string, source: 'builtin' | 'user', fallbackId: string): PiperVoiceEntry | null {
  try {
    let entries: string[];
    try { entries = fs.readdirSync(dir); } catch { return null; }
    if (!entries.some((f) => f.toLowerCase().endsWith('.onnx'))) return null;
    if (!fs.existsSync(path.join(dir, 'tokens.txt'))) return null;
    const hasFrontend =
      entries.includes('lexicon.txt') ||
      fs.existsSync(path.join(dir, 'espeak-ng-data'));
    if (!hasFrontend) return null;

    let meta: any = null;
    const metaPath = path.join(dir, 'voice.json');
    if (fs.existsSync(metaPath)) {
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      } catch {
        meta = null; // JSON 解析失败按无元数据收编
      }
    }
    const rawVoiceId = typeof meta?.voiceId === 'string' && meta.voiceId ? meta.voiceId : fallbackId;
    return {
      // voiceId 限字母数字下划横线（防奇怪 id 进配置/IPC）
      voiceId: /^[A-Za-z0-9_-]+$/.test(rawVoiceId) ? rawVoiceId : fallbackId,
      name: typeof meta?.name === 'string' && meta.name ? meta.name : fallbackId,
      nameEn: typeof meta?.nameEn === 'string' && meta.nameEn ? meta.nameEn : fallbackId,
      description: typeof meta?.description === 'string' && meta.description ? meta.description : undefined,
      descriptionEn: typeof meta?.descriptionEn === 'string' && meta.descriptionEn ? meta.descriptionEn : undefined,
      gender: GENDERS.has(meta?.gender) ? meta.gender : undefined,
      source,
      dir,
    };
  } catch {
    return null;
  }
}

// 注册表缓存：watch 事件失效重建，平时读取零 IO
let voicesCache: PiperVoiceEntry[] | null = null;

function ensureRegistry(): PiperVoiceEntry[] {
  if (voicesCache) return voicesCache;
  const byId = new Map<string, PiperVoiceEntry>();
  try {
    const builtinRoot = getBuiltinPiperRoot();
    if (fs.existsSync(builtinRoot)) {
      for (const entry of fs.readdirSync(builtinRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const v = readVoiceDir(path.join(builtinRoot, entry.name), 'builtin', entry.name);
        if (v) byId.set(v.voiceId, v);
      }
    }
  } catch (err) {
    console.error('[PiperVoice] builtin scan error:', err);
  }
  try {
    const userRoot = getUserTtsRoot();
    if (fs.existsSync(userRoot)) {
      for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const v = readVoiceDir(path.join(userRoot, entry.name), 'user', entry.name);
        if (v) byId.set(v.voiceId, v); // 同 voiceId 用户音色覆盖内置
      }
    }
  } catch (err) {
    console.error('[PiperVoice] user scan error:', err);
  }
  voicesCache = [...byId.values()];
  return voicesCache;
}

/** 音色清单（设置页音色网格/角色音色下拉共用；剔除主进程内部字段） */
export function getPiperVoices(): Omit<PiperVoiceEntry, 'dir'>[] {
  return ensureRegistry().map(({ dir: _dir, ...info }) => info);
}

/** voiceId → 注册表条目（含 dir）；未登记返回 null */
export function findPiperVoice(voiceId: string): PiperVoiceEntry | null {
  return ensureRegistry().find((v) => v.voiceId === voiceId) ?? null;
}

/** 选中音色自愈：全局默认音色（app_config.voice.selectedVoice）指向刚被删除的
 *  用户音色时回落内置默认。仅处理精确消失场景（重建前后快照对比），不影响
 *  跨引擎自定义音色与角色级引用（播放侧 isAvailable/合成报错自然兜底）。 */
function healSelectedVoice(previous: PiperVoiceEntry[]): void {
  const store = getStore();
  if (!store) return;
  try {
    const cfg = store.get<any>('app_config') || {};
    const selected = cfg.voice?.selectedVoice;
    if (typeof selected !== 'string' || !selected) return;
    const wasUser = previous.find((v) => v.voiceId === selected && v.source === 'user');
    if (!wasUser) return;
    if (findPiperVoice(selected)) return; // 仍存在（改名/重建）：不动
    cfg.voice = { ...cfg.voice, selectedVoice: DEFAULT_PIPER_VOICE };
    store.set('app_config', cfg);
    console.log('[PiperVoice] healed stale selectedVoice ->', DEFAULT_PIPER_VOICE);
  } catch (err) {
    console.warn('[PiperVoice] heal failed:', err);
  }
}

// 用户 TTS 目录动态加载（同 pets/vrm/bvh watcher）：fs.watch + 防抖 → 失效注册表
// 缓存 → 自愈选中音色 → 主窗口广播 tts:voiceListChanged（设置页重拉音色网格）。
let ttsWatchers: fs.FSWatcher[] = [];
let ttsNotifyTimer: NodeJS.Timeout | null = null;
const TTS_WATCH_DEBOUNCE_MS = 800;

export function stopTtsWatching(): void {
  ttsWatchers.forEach((w) => w.close());
  ttsWatchers = [];
  if (ttsNotifyTimer) {
    clearTimeout(ttsNotifyTimer);
    ttsNotifyTimer = null;
  }
}

function startTtsWatching(): void {
  const userRoot = getUserTtsRoot();
  try {
    fs.mkdirSync(userRoot, { recursive: true });
  } catch { /* ignore */ }
  const handler = () => {
    if (ttsNotifyTimer) clearTimeout(ttsNotifyTimer);
    ttsNotifyTimer = setTimeout(() => {
      ttsNotifyTimer = null;
      const previous = ensureRegistry();
      voicesCache = null; // 失效缓存（下次读取重扫）
      healSelectedVoice(previous);
      startTtsWatching(); // 覆盖新建/删除的音色子目录
      const mainWindow = getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('tts:voiceListChanged');
      }
    }, TTS_WATCH_DEBOUNCE_MS);
  };
  ttsWatchers.forEach((w) => w.close());
  ttsWatchers = [];
  try {
    // 根目录（新建/删除音色目录）+ 各音色子目录（文件替换）
    ttsWatchers.push(fs.watch(userRoot, handler));
    for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        ttsWatchers.push(fs.watch(path.join(userRoot, entry.name), handler));
      } catch { /* ignore */ }
    }
  } catch (err) {
    console.warn('[PiperVoice] watch failed:', err);
  }
}

/** 注册 IPC + 启动 watcher（main.ts register 清单处调用一次，早于 store 初始化） */
export function startPiperVoiceRegistry(): void {
  ipcMain.handle('tts:listPiperVoices', () => getPiperVoices());
  startTtsWatching();
}
