// 工作区文件浏览域（会话页文件树 + 内建预览器数据面）：
// ① 三个只读 IPC——workspace:readDir（懒加载目录）/ readText（文本+GBK 回退）/
//    readFileBase64（图片/Excel/Word 等二进制），统一经「根目录围栏」校验防路径逃逸。
// ② workspace:setActiveRoot——渲染层声明当前预览根（会话 cwd），供 tianlai-file:// 协议围栏用。
// ③ tianlai-file:// 自定义协议——内建浏览器预览项目 HTML：iframe 直接 src 该协议，
//    相对资源（css/js/图片）自动按同协议解析，无需 srcDoc 注入或常驻本地静态服务。
// 协议 handler 仅放行活动围栏根内的文件、仅白名单 MIME、≤20MB——与 IPC 同一道围栏。
import { app, ipcMain, protocol } from 'electron';
import path from 'path';
import fs from 'fs';

const MAX_DIR_ENTRIES = 5000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_BINARY_BYTES = 20 * 1024 * 1024;

/** 目录浏览忽略清单（目录与文件名均匹配；.cowork-temp 特意保留——小赖会话附件落在此处） */
const IGNORED_NAMES = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'build',
  'out',
  '.next',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.DS_Store',
  'Thumbs.db',
]);

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.map': 'application/json',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.xml': 'application/xml',
  '.csv': 'text/csv',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** base64 读取的扩展名白名单（图片/Excel·CSV/Word/PPT + 少量兜底），其余一律拒绝 */
const BASE64_ALLOWED_EXTS = new Set([
  ...Object.keys(MIME_BY_EXT).filter((ext) => MIME_BY_EXT[ext].startsWith('image/')),
  '.csv',
  '.xls',
  '.xlsx',
  '.docx',
  '.pptx',
]);

/** 渲染层声明的当前预览根（tianlai-file:// 协议围栏；null = 一律 403） */
let activeWorkspaceRoot: string | null = null;

/** 围栏校验：target 解析后必须等于 root 或位于 root 之内（防 ../ 穿越、绝对路径逃逸） */
const resolveInsideRoot = (root: string, target: string): string | null => {
  try {
    if (typeof root !== 'string' || !root.trim() || typeof target !== 'string' || !target.trim()) {
      return null;
    }
    const resolvedRoot = path.resolve(root.trim());
    const resolvedTarget = path.resolve(target.trim());
    if (resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep)) {
      return resolvedTarget;
    }
    return null;
  } catch {
    return null;
  }
};

/** root 本身合法性：绝对路径且存在的目录 */
const isValidRoot = (root: string): boolean => {
  try {
    const resolved = path.resolve(root.trim());
    return path.isAbsolute(resolved) && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
  } catch {
    return false;
  }
};

/** 文本解码：UTF-8 严格优先，失败回退 GBK（Windows 中文项目常见），再失败视为二进制 */
const decodeTextBuffer = (buffer: Buffer): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch { /* 非合法 UTF-8，试 GBK */ }
  try {
    return new TextDecoder('gbk', { fatal: true }).decode(buffer);
  } catch { /* 非法 GBK 也排除 */ }
  return null;
};

interface DirEntry {
  name: string;
  isDir: boolean;
  size: number;
  mTime: number;
}

const listDirEntries = async (absDir: string): Promise<{ entries: DirEntry[]; truncated: boolean }> => {
  const dirents = await fs.promises.readdir(absDir, { withFileTypes: true });
  const dirs: DirEntry[] = [];
  const files: fs.Dirent[] = [];
  let truncated = false;

  for (const dirent of dirents) {
    if (IGNORED_NAMES.has(dirent.name)) continue;
    // 符号链接按其指向归类（isDirectory 对 symlink 恒 false，需 stat 判定）
    if (dirent.isDirectory() || (dirent.isSymbolicLink() && fs.existsSync(path.join(absDir, dirent.name)) && fs.statSync(path.join(absDir, dirent.name)).isDirectory())) {
      dirs.push({ name: dirent.name, isDir: true, size: 0, mTime: 0 });
    } else {
      files.push(dirent);
    }
  }

  // 目录在前、字母序不区分大小写；总量截断
  const byName = (a: { name: string }, b: { name: string }) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  dirs.sort(byName);
  files.sort((a, b) => byName(a, b));

  const total = dirs.length + files.length;
  if (total > MAX_DIR_ENTRIES) truncated = true;
  const fileBudget = Math.max(0, MAX_DIR_ENTRIES - dirs.length);

  const fileEntries = await Promise.all(
    files.slice(0, fileBudget).map(async (dirent) => {
      const entry: DirEntry = { name: dirent.name, isDir: false, size: 0, mTime: 0 };
      try {
        const stat = await fs.promises.stat(path.join(absDir, dirent.name));
        entry.size = stat.size;
        entry.mTime = stat.mtimeMs;
      } catch { /* 删除竞态等：置 0 展示 */ }
      return entry;
    })
  );

  return { entries: [...dirs, ...fileEntries], truncated };
};

/** app ready 前调用：注册自定义协议特权（standard 使相对路径按标准 URL 解析） */
export const registerWorkspaceScheme = (): void => {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'tianlai-file', privileges: { standard: true, supportFetchAPI: true } },
  ]);
};

/** tianlai-file:///D:/proj/index.html → 绝对路径（standard 协议 pathname 带 Unix 前导斜杠）。
 * 注意 Chromium 会把三斜杠盘符 URL 规范化成 tianlai-file://d/proj/index.html——盘符进 host、
 * pathname 丢盘符；此时按无盘符路径 path.resolve 会落到进程 cwd 所在盘（打包版 cwd 在 C:
 * 而 dev 在 D:），项目在其他盘即解析错盘 → 围栏 403 → 预览空白。故优先从 host 恢复盘符。 */
const filePathFromProtocolUrl = (urlText: string): string | null => {
  try {
    const url = new URL(urlText);
    if (process.platform === 'win32' && /^[a-zA-Z]$/.test(url.hostname)) {
      return `${url.hostname.toUpperCase()}:${decodeURIComponent(url.pathname)}`;
    }
    let filePath = decodeURIComponent(url.pathname);
    if (process.platform === 'win32' && /^\/[A-Za-z]:[\\/]/.test(filePath)) {
      filePath = filePath.slice(1);
    }
    return filePath || null;
  } catch {
    return null;
  }
};

export const registerWorkspaceIpc = (): void => {
  // ---- IPC：目录懒加载 ----
  ipcMain.handle(
    'workspace:readDir',
    async (_event, root?: string, dirPath?: string): Promise<{ success: boolean; entries?: DirEntry[]; truncated?: boolean; error?: string }> => {
      try {
        if (typeof root !== 'string' || !isValidRoot(root)) {
          return { success: false, error: 'Invalid workspace root' };
        }
        const absDir = resolveInsideRoot(root, typeof dirPath === 'string' && dirPath.trim() ? dirPath : root);
        if (!absDir) return { success: false, error: 'Path is outside the workspace root' };
        const stat = await fs.promises.stat(absDir);
        if (!stat.isDirectory()) return { success: false, error: 'Not a directory' };
        const { entries, truncated } = await listDirEntries(absDir);
        return { success: true, entries, truncated };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Failed to read directory' };
      }
    }
  );

  // ---- IPC：文本读取（代码/Markdown/日志；UTF-8→GBK 回退） ----
  ipcMain.handle(
    'workspace:readText',
    async (_event, root?: string, filePath?: string): Promise<{ success: boolean; text?: string; error?: string }> => {
      try {
        if (typeof root !== 'string' || !isValidRoot(root)) {
          return { success: false, error: 'Invalid workspace root' };
        }
        if (typeof filePath !== 'string') return { success: false, error: 'Missing file path' };
        const absPath = resolveInsideRoot(root, filePath);
        if (!absPath) return { success: false, error: 'Path is outside the workspace root' };
        const stat = await fs.promises.stat(absPath);
        if (!stat.isFile()) return { success: false, error: 'Not a file' };
        if (stat.size > MAX_TEXT_BYTES) {
          return { success: false, error: `File too large (max ${Math.floor(MAX_TEXT_BYTES / (1024 * 1024))}MB)` };
        }
        const buffer = await fs.promises.readFile(absPath);
        const text = decodeTextBuffer(buffer);
        if (text === null) return { success: false, error: 'Binary file, use base64 channel instead' };
        return { success: true, text };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Failed to read file' };
      }
    }
  );

  // ---- IPC：二进制 base64 读取（图片/Excel/Word；扩展名白名单） ----
  ipcMain.handle(
    'workspace:readFileBase64',
    async (_event, root?: string, filePath?: string): Promise<{ success: boolean; base64?: string; mime?: string; error?: string }> => {
      try {
        if (typeof root !== 'string' || !isValidRoot(root)) {
          return { success: false, error: 'Invalid workspace root' };
        }
        if (typeof filePath !== 'string') return { success: false, error: 'Missing file path' };
        const ext = path.extname(filePath).toLowerCase();
        if (!BASE64_ALLOWED_EXTS.has(ext)) {
          return { success: false, error: `Unsupported preview type: ${ext || 'unknown'}` };
        }
        const absPath = resolveInsideRoot(root, filePath);
        if (!absPath) return { success: false, error: 'Path is outside the workspace root' };
        const stat = await fs.promises.stat(absPath);
        if (!stat.isFile()) return { success: false, error: 'Not a file' };
        if (stat.size > MAX_BINARY_BYTES) {
          return { success: false, error: `File too large (max ${Math.floor(MAX_BINARY_BYTES / (1024 * 1024))}MB)` };
        }
        const buffer = await fs.promises.readFile(absPath);
        const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
        return { success: true, base64: buffer.toString('base64'), mime };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Failed to read file' };
      }
    }
  );

  // ---- IPC：声明 tianlai-file:// 协议的活动围栏根（会话页打开预览时设置） ----
  ipcMain.handle('workspace:setActiveRoot', (_event, root?: string | null): { success: boolean } => {
    if (typeof root === 'string' && root.trim() && isValidRoot(root)) {
      activeWorkspaceRoot = path.resolve(root.trim());
    } else {
      activeWorkspaceRoot = null;
    }
    return { success: true };
  });

  // ---- tianlai-file:// 协议 handler（内建浏览器：iframe src 直取项目文件） ----
  // protocol.handle 内部取 session.defaultSession，app ready 前调用会抛
  // "Session can only be received when app is ready"——本函数在 main.ts 模块顶层
  // 被调（早于 ready），故挂 whenReady 后注册，与调用时机解耦。
  void app.whenReady().then(() => {
    protocol.handle('tianlai-file', async (request) => {
      const root = activeWorkspaceRoot;
      if (!root) return new Response(null, { status: 403 });
      const filePath = filePathFromProtocolUrl(request.url);
      if (!filePath) return new Response(null, { status: 400 });
      const absPath = resolveInsideRoot(root, filePath);
      if (!absPath) return new Response(null, { status: 403 });
      try {
        const stat = await fs.promises.stat(absPath);
        if (!stat.isFile()) return new Response(null, { status: 404 });
        if (stat.size > MAX_BINARY_BYTES) return new Response(null, { status: 413 });
        const ext = path.extname(absPath).toLowerCase();
        const mime = MIME_BY_EXT[ext];
        if (!mime) return new Response(null, { status: 415 });
        const data = await fs.promises.readFile(absPath);
        return new Response(new Uint8Array(data), { headers: { 'Content-Type': mime } });
      } catch {
        return new Response(null, { status: 404 });
      }
    });
  });
};
