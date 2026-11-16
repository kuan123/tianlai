// ASR 模型动态注册表（主进程）：内置 public/models/asr + 用户 userData/asr 目录化
// 扫描——一模型一目录（onnx 权重 + tokens.txt + 可选 asr.json 元数据，参照 VRM/BVH
// 布局）。fs.watch 热刷新广播 + 选中模型自愈（被删模型的配置回落默认，防启动后 ASR 失效）。
//
// asr.json（可选，宽松收编：缺省字段回落推断值）：
//   { "name": "全中文", "nameEn": "Chinese Full",
//     "description": "…", "descriptionEn": "…", "hotwords": true }
//   hotwords 仅用于设置页 UI 展示；实际能否热词由目录布局（transducer/ctc）决定。
import path from 'path';
import fs from 'fs';
import { app, ipcMain } from 'electron';
import { getStore, getMainWindow } from '../appContext';

const isDev = process.env.NODE_ENV === 'development';

export interface AsrModelInfo {
  id: string;
  /** 展示名（跟随清单 zh/en；缺省回落目录名） */
  name: string;
  nameEn: string;
  description?: string;
  descriptionEn?: string;
  /** transducer（支持热词）/ ctc */
  layout: 'transducer' | 'ctc';
  source: 'builtin' | 'user';
  /** 设置页热词区块是否展示（transducer 布局） */
  hotwords: boolean;
}

interface AsrModelEntry extends AsrModelInfo {
  /** 模型目录绝对路径（主进程加载用，不随 IPC 下发） */
  dir: string;
}

// 内置模型根目录：dev 从源码 public/；prod extraResources 打包到 resources/models/asr
export function getBuiltinAsrRoot(): string {
  return isDev
    ? path.join(process.cwd(), 'public', 'models', 'asr')
    : path.join(process.resourcesPath, 'models', 'asr');
}

// 用户 ASR 模型目录：userData/asr/<id>/（结构同内置，自由增减自动扫描）
export function getUserAsrRoot(): string {
  return path.join(app.getPath('userData'), 'asr');
}

/** 归一化 asrModel 配置值（非字符串/缺省归空串） */
export function normalizeAsrModel(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/**
 * 目录内自动识别模型布局并挑文件（自 sherpaAsrService 迁入，注册表扫描与识别器
 * 加载共用一套口径）：
 * transducer（encoder/decoder/joiner 三件套；encoder/joiner 优先 int8、decoder 优先 fp32）
 * CTC（单 model*.onnx，优先 int8）
 */
export interface CtcFiles { layout: 'ctc'; model: string; tokens: string }
export interface TransducerFiles { layout: 'transducer'; encoder: string; decoder: string; joiner: string; tokens: string }
export type AsrModelFiles = CtcFiles | TransducerFiles;

export function findAsrModelFiles(dir: string): AsrModelFiles | null {
  let entries: string[];
  try { entries = fs.readdirSync(dir); } catch { return null; }
  const tokens = entries.find(f => /^tokens\.txt$/i.test(f));
  if (!tokens) return null;
  const pick = (prefix: string, preferInt8: boolean): string | null => {
    const rx = new RegExp('^' + prefix + '[^\\\\/]*\\.onnx$', 'i');
    const matches = entries.filter(f => rx.test(f));
    if (matches.length === 0) return null;
    const int8 = matches.find(f => /\.int8\.onnx$/i.test(f));
    const plain = matches.find(f => !/\.int8\.onnx$/i.test(f));
    return (preferInt8 ? int8 : plain) || int8 || plain;
  };
  const encoder = pick('encoder', true);
  const decoder = pick('decoder', false);
  const joiner = pick('joiner', true);
  if (encoder && decoder && joiner) {
    return {
      layout: 'transducer',
      encoder: path.join(dir, encoder), decoder: path.join(dir, decoder),
      joiner: path.join(dir, joiner), tokens: path.join(dir, tokens),
    };
  }
  const model = pick('model', true);
  if (model) return { layout: 'ctc', model: path.join(dir, model), tokens: path.join(dir, tokens) };
  return null;
}

// 读单个模型目录（asr.json 可缺省=宽松收编；无有效模型文件才跳过）
function readAsrDir(dir: string, source: 'builtin' | 'user', fallbackId: string): AsrModelEntry | null {
  try {
    const files = findAsrModelFiles(dir);
    if (!files) return null; // 缺 onnx/tokens.txt：目录未就绪，跳过
    let meta: any = null;
    const metaPath = path.join(dir, 'asr.json');
    if (fs.existsSync(metaPath)) {
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      } catch {
        meta = null; // JSON 解析失败按无元数据收编
      }
    }
    return {
      id: fallbackId,
      name: typeof meta?.name === 'string' && meta.name ? meta.name : fallbackId,
      nameEn: typeof meta?.nameEn === 'string' && meta.nameEn ? meta.nameEn : fallbackId,
      description: typeof meta?.description === 'string' && meta.description ? meta.description : undefined,
      descriptionEn: typeof meta?.descriptionEn === 'string' && meta.descriptionEn ? meta.descriptionEn : undefined,
      layout: files.layout,
      source,
      // 展示口径：清单可覆盖（如 ctc 标 false、transducer 标 false 禁用），缺省按布局
      hotwords: typeof meta?.hotwords === 'boolean' ? meta.hotwords : files.layout === 'transducer',
      dir,
    };
  } catch {
    return null;
  }
}

// 注册表缓存：watch 事件失效重建，平时读取零 IO
let modelsCache: AsrModelEntry[] | null = null;

function ensureRegistry(): AsrModelEntry[] {
  if (modelsCache) return modelsCache;
  const byId = new Map<string, AsrModelEntry>();
  try {
    const builtinRoot = getBuiltinAsrRoot();
    if (fs.existsSync(builtinRoot)) {
      for (const entry of fs.readdirSync(builtinRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const m = readAsrDir(path.join(builtinRoot, entry.name), 'builtin', entry.name);
        if (m) byId.set(m.id, m);
      }
    }
  } catch (err) {
    console.error('[AsrModel] builtin scan error:', err);
  }
  try {
    const userRoot = getUserAsrRoot();
    if (fs.existsSync(userRoot)) {
      for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const m = readAsrDir(path.join(userRoot, entry.name), 'user', entry.name);
        if (m) byId.set(m.id, m); // 同 id 用户模型覆盖内置（自定义同名优先生效）
      }
    }
  } catch (err) {
    console.error('[AsrModel] user scan error:', err);
  }
  modelsCache = [...byId.values()];
  return modelsCache;
}

/** 模型列表（设置页下拉/会议转写选择共用；剔除主进程内部字段） */
export function getAsrModels(): AsrModelInfo[] {
  return ensureRegistry().map(({ dir: _dir, ...info }) => info);
}

/** id → 注册表条目（含 dir，主进程加载用）；未登记返回 null */
export function findAsrModel(id: string): AsrModelEntry | null {
  return ensureRegistry().find((m) => m.id === id) ?? null;
}

/** id → 模型目录绝对路径；未登记返回 null */
export function resolveAsrDir(id: string): string | null {
  return findAsrModel(id)?.dir || null;
}

/** 选中模型自愈：asrModel / meetingAsrModel 指向未注册的模型 id（用户目录被删、
 *  配置损坏）时回落默认；空值不动。 */
function healSelectedModels(): void {
  const store = getStore();
  if (!store) return;
  try {
    const cfg = store.get<any>('app_config') || {};
    const vi = cfg.voiceInput || {};
    let dirty = false;
    if (vi.asrModel && !findAsrModel(vi.asrModel)) {
      vi.asrModel = 'zipformer-wenetspeech';
      dirty = true;
    }
    if (vi.meetingAsrModel && !findAsrModel(vi.meetingAsrModel)) {
      vi.meetingAsrModel = 'zipformer-small-ctc-zh';
      dirty = true;
    }
    if (dirty) {
      cfg.voiceInput = vi;
      store.set('app_config', cfg);
      console.log('[AsrModel] healed stale asr selection ->', vi.asrModel, '/', vi.meetingAsrModel);
    }
  } catch (err) {
    console.warn('[AsrModel] heal failed:', err);
  }
}

// 用户 ASR 目录动态加载（同 pets/vrm/bvh watcher）：fs.watch + 防抖 → 失效注册表
// 缓存 → 自愈选中配置 → 主窗口广播 asr:listChanged（设置页重拉下拉列表）。
let asrWatchers: fs.FSWatcher[] = [];
let asrNotifyTimer: NodeJS.Timeout | null = null;
const ASR_WATCH_DEBOUNCE_MS = 800;

export function stopAsrWatching(): void {
  asrWatchers.forEach((w) => w.close());
  asrWatchers = [];
  if (asrNotifyTimer) {
    clearTimeout(asrNotifyTimer);
    asrNotifyTimer = null;
  }
}

function rebuildRegistryAndNotify(): void {
  modelsCache = null; // 失效缓存（下次读取重扫）
  healSelectedModels();
  startAsrWatching(); // 覆盖新建/删除的模型子目录
  const mainWindow = getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('asr:listChanged');
  }
}

function startAsrWatching(): void {
  const userRoot = getUserAsrRoot();
  try {
    fs.mkdirSync(userRoot, { recursive: true });
  } catch { /* ignore */ }
  const handler = () => {
    if (asrNotifyTimer) clearTimeout(asrNotifyTimer);
    asrNotifyTimer = setTimeout(() => {
      asrNotifyTimer = null;
      rebuildRegistryAndNotify();
    }, ASR_WATCH_DEBOUNCE_MS);
  };
  asrWatchers.forEach((w) => w.close());
  asrWatchers = [];
  try {
    // 根目录（新建/删除模型目录）+ 各模型子目录（文件替换）
    asrWatchers.push(fs.watch(userRoot, handler));
    for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        asrWatchers.push(fs.watch(path.join(userRoot, entry.name), handler));
      } catch { /* ignore */ }
    }
  } catch (err) {
    console.warn('[AsrModel] watch failed:', err);
  }
}

/** 注册 IPC + 启动 watcher（main.ts register 清单处调用一次，早于 store 初始化） */
export function startAsrModelRegistry(): void {
  // 列表拉取时补一次自愈：注册在 initStore 之前无法读配置，渲染层拉列表时 store 必已就绪
  ipcMain.handle('asr:listModels', () => {
    healSelectedModels();
    return getAsrModels();
  });
  startAsrWatching();
}
