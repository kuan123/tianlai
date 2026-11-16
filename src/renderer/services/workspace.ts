// 工作区文件浏览服务：包装 workspace:* IPC（会话页文件树 + 内建预览器数据面）。
// 失败软返回（null/[]），调用方按空态/错误态渲染，不抛异常打断 UI。
import type { WorkspaceDirEntry } from '../types/workspace';

const workspaceService = {
  /** 目录懒加载（dirPath 缺省=根；entries 已按「目录在前、字母序」排好） */
  readDir: async (root: string, dirPath?: string): Promise<{ entries: WorkspaceDirEntry[]; truncated: boolean } | null> => {
    try {
      const result = await window.electron.workspace.readDir(root, dirPath);
      if (!result?.success) {
        // 失败原因落 console（经主进程 console-message 转发进 main.log），排查不再靠猜
        console.warn('[workspaceService] readDir failed:', result?.error);
        return null;
      }
      return { entries: result.entries ?? [], truncated: result.truncated === true };
    } catch (error) {
      console.warn('[workspaceService] readDir error:', error);
      return null;
    }
  },

  /** 文本读取（主进程 UTF-8→GBK 回退，二进制拒绝） */
  readText: async (root: string, filePath: string): Promise<string | null> => {
    try {
      const result = await window.electron.workspace.readText(root, filePath);
      if (!result?.success) {
        console.warn('[workspaceService] readText failed:', result?.error);
        return null;
      }
      return result.text ?? '';
    } catch (error) {
      console.warn('[workspaceService] readText error:', error);
      return null;
    }
  },

  /** 二进制 base64 读取（图片/Excel/Word/PPT；扩展名白名单在主进程） */
  readFileBase64: async (root: string, filePath: string): Promise<{ base64: string; mime: string } | null> => {
    try {
      const result = await window.electron.workspace.readFileBase64(root, filePath);
      if (!(result?.success && result.base64)) {
        console.warn('[workspaceService] readFileBase64 failed:', result?.error);
        return null;
      }
      return { base64: result.base64, mime: result.mime ?? 'application/octet-stream' };
    } catch (error) {
      console.warn('[workspaceService] readFileBase64 error:', error);
      return null;
    }
  },

  /** tianlai-file:// 协议围栏根声明（打开预览时设会话 cwd，关闭时清 null） */
  setActiveRoot: async (root: string | null): Promise<void> => {
    try {
      await window.electron.workspace.setActiveRoot(root);
    } catch { /* 主进程不可达忽略 */ }
  },
};

export { workspaceService };
