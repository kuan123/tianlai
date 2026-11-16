// BVH 动作动态注册表（主进程）：内置 public/models/bvh + 用户 userData/bvh 目录化
// 扫描——一动作一目录（motion.bvh + motion.json 元数据，参照 VRM/pets 布局），
// fs.watch 热刷新广播。动作列表进 LLM 提示词（coworkVoiceTags getVrmActionsPrompt /
// 渲染层 vrmPrompt buildVrmActionsPrompt），因此持缓存：注册表数组 + 预计算
// promptList 字符串，组合提示词与随机选段时零文件系统 IO，仅 watch 事件重建。
import path from 'path';
import fs from 'fs';
import { app } from 'electron';
import { getMainWindow } from '../appContext';
import { sendToAvatar } from '../avatarWindow';
import type { BvhMotionDef } from './bvhMotions';
import { buildBvhPromptList } from './bvhMotions';

const isDev = process.env.NODE_ENV === 'development';

export interface BvhMotionEntry extends BvhMotionDef {
  source: 'builtin' | 'user';
  /** builtin：静态相对路径（渲染层 URL 直载）；user：user-bvh://<目录名> 标记（IPC 读文本） */
  path: string;
}

// 用户 BVH 动作路径标记（渲染层按前缀分流：静态 URL / IPC 文本）
const USER_BVH_PREFIX = 'user-bvh://';

// 用户 BVH 目录：userData/bvh/<id>/（结构同内置，自由增减自动扫描）
export function getUserBvhRoot(): string {
  return path.join(app.getPath('userData'), 'bvh');
}

// 读单个动作目录（motion.json 可缺省=宽松收编；无 .bvh 文件才跳过）
function readBvhDir(dir: string, source: 'builtin' | 'user', fallbackId: string): BvhMotionEntry | null {
  try {
    let meta: any = null;
    const metaPath = path.join(dir, 'motion.json');
    if (fs.existsSync(metaPath)) {
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      } catch {
        meta = null; // JSON 解析失败按无元数据收编
      }
    }
    // 动作文件：motion.json file 字段（须存在且为 .bvh）→ 目录内第一个 .bvh
    let fileName: string | null = null;
    const fileFromMeta = typeof meta?.file === 'string' && meta.file ? meta.file : null;
    if (fileFromMeta && fileFromMeta.toLowerCase().endsWith('.bvh') && fs.existsSync(path.join(dir, fileFromMeta))) {
      fileName = fileFromMeta;
    } else {
      const bvhs = fs.readdirSync(dir).filter((f: string) => f.toLowerCase().endsWith('.bvh'));
      if (bvhs.length) fileName = bvhs[0];
    }
    if (!fileName) return null;
    const id = typeof meta?.id === 'string' && meta.id ? meta.id : fallbackId;
    const zh = typeof meta?.zh === 'string' && meta.zh ? meta.zh : fileName.replace(/\.bvh$/i, '');
    const en = typeof meta?.en === 'string' && meta.en ? meta.en : zh;
    const group = ['dance', 'martial', 'locomotion', 'idle'].includes(meta?.group) ? meta.group : 'locomotion';
    return {
      id,
      file: fileName,
      zh,
      en,
      group,
      source,
      path: source === 'builtin' ? `/models/bvh/${fallbackId}/${fileName}` : USER_BVH_PREFIX + fallbackId,
    };
  } catch {
    return null;
  }
}

// 注册表缓存（含 promptList 预计算）：watch 事件失效重建，平时读取零 IO
let motionsCache: BvhMotionEntry[] | null = null;
let promptListCache: string | null = null;

function ensureRegistry(): BvhMotionEntry[] {
  if (motionsCache) return motionsCache;
  const byId = new Map<string, BvhMotionEntry>();
  try {
    // 打包版：BVH 随渲染层产物在 app.asar 内的 dist/models/bvh（vite 从 public/ 拷贝）。
    // Electron 的 fs API 透明读 asar，无需解包。
    const builtinDir = isDev
      ? path.join(process.cwd(), 'public', 'models', 'bvh')
      : path.join(app.getAppPath(), 'dist', 'models', 'bvh');
    if (fs.existsSync(builtinDir)) {
      for (const entry of fs.readdirSync(builtinDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const m = readBvhDir(path.join(builtinDir, entry.name), 'builtin', entry.name);
        if (m) byId.set(m.id, m);
      }
    }
  } catch (err) {
    console.error('[BvhMotion] builtin scan error:', err);
  }
  try {
    const userRoot = getUserBvhRoot();
    if (fs.existsSync(userRoot)) {
      for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const m = readBvhDir(path.join(userRoot, entry.name), 'user', entry.name);
        if (m) byId.set(m.id, m);
      }
    }
  } catch (err) {
    console.error('[BvhMotion] user scan error:', err);
  }
  motionsCache = [...byId.values()];
  promptListCache = null;
  return motionsCache;
}

export function getBvhMotions(): BvhMotionEntry[] {
  return ensureRegistry();
}

/** 动作列表（排除 idle）紧凑字符串缓存——LLM 提示词拼接专用，重建时才扫盘 */
export function getBvhPromptList(): string {
  if (promptListCache === null) {
    promptListCache = buildBvhPromptList(ensureRegistry());
  }
  return promptListCache;
}

/** id（或裸文件名）→ 注册表条目；未登记返回 null */
export function findBvhMotion(idOrFile: string): BvhMotionEntry | null {
  return ensureRegistry().find((m) => m.id === idOrFile || m.file === idOrFile) ?? null;
}

/** 读取用户 BVH 动作文本（渲染层 BVHLoader.parse 消费）。
 *  仅接受 user-bvh://<目录名> 标记；目录名做防穿越校验（禁分隔符与 ..）。 */
export function readBvhMotion(pathMarker: string): string | false {
  if (!pathMarker.startsWith(USER_BVH_PREFIX)) return false;
  const dirName = pathMarker.slice(USER_BVH_PREFIX.length);
  if (!dirName || dirName.includes('/') || dirName.includes('\\') || dirName.includes('..')) return false;
  const dir = path.join(getUserBvhRoot(), dirName);
  try {
    // 动作文件定位口径同 readBvhDir：motion.json file 字段 → 目录内第一个 .bvh
    let fileName: string | null = null;
    const metaPath = path.join(dir, 'motion.json');
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        if (
          typeof meta?.file === 'string' &&
          meta.file.toLowerCase().endsWith('.bvh') &&
          fs.existsSync(path.join(dir, meta.file))
        ) {
          fileName = meta.file;
        }
      } catch { /* ignore */ }
    }
    if (!fileName) {
      const bvhs = fs.readdirSync(dir).filter((f: string) => f.toLowerCase().endsWith('.bvh'));
      if (!bvhs.length) return false;
      fileName = bvhs[0];
    }
    return fs.readFileSync(path.join(dir, fileName), 'utf-8');
  } catch {
    return false;
  }
}

// 用户 BVH 目录动态加载（同 pets/vrm watcher）：fs.watch + 防抖 → 失效注册表缓存 →
// 主窗口与头像窗口广播 avatar:bvhListChanged（渲染层各自重拉列表/清空随机队列）。
// BVH 路径不持久化（播放瞬时态），无需当前选中自愈。
let bvhWatchers: fs.FSWatcher[] = [];
let bvhNotifyTimer: NodeJS.Timeout | null = null;
const BVH_WATCH_DEBOUNCE_MS = 800;

export function stopBvhWatching(): void {
  bvhWatchers.forEach((w) => w.close());
  bvhWatchers = [];
  if (bvhNotifyTimer) {
    clearTimeout(bvhNotifyTimer);
    bvhNotifyTimer = null;
  }
}

export function startBvhWatching(): void {
  stopBvhWatching();
  const userRoot = getUserBvhRoot();
  try {
    fs.mkdirSync(userRoot, { recursive: true });
  } catch { /* ignore */ }
  const handler = () => {
    if (bvhNotifyTimer) clearTimeout(bvhNotifyTimer);
    bvhNotifyTimer = setTimeout(() => {
      bvhNotifyTimer = null;
      motionsCache = null; // 失效缓存（promptList 随 ensureRegistry 重建）
      promptListCache = null;
      startBvhWatching(); // 覆盖新建/删除的动作子目录
      const mainWindow = getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('avatar:bvhListChanged');
      }
      sendToAvatar('avatar:bvhListChanged');
    }, BVH_WATCH_DEBOUNCE_MS);
  };
  try {
    // 根目录（新建/删除动作目录）+ 各动作子目录（文件替换）
    bvhWatchers.push(fs.watch(userRoot, handler));
    for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        bvhWatchers.push(fs.watch(path.join(userRoot, entry.name), handler));
      } catch { /* ignore */ }
    }
  } catch (err) {
    console.warn('[BvhMotion] watch failed:', err);
  }
}
