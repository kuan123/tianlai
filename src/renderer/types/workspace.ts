// 工作区文件浏览（会话页文件树 + 内建预览器）渲染层类型，
// 与 src/main/ipc/workspaceIpc.ts 的 IPC 出参保持镜像。

/** 目录条目（readDir 返回；排序主进程已做：目录在前、字母序；absPath 由渲染层拼装） */
export interface WorkspaceDirEntry {
  name: string;
  isDir: boolean;
  /** 字节数（目录为 0） */
  size: number;
  /** 修改时间 ms（目录为 0） */
  mTime: number;
}

/** 预览文件句柄（文件树点击 / 会话消息链接打开） */
export interface WorkspacePreviewFile {
  path: string;
  name: string;
  /** 链接打开时未知则 0（顶栏相应字段隐藏） */
  size: number;
  mTime: number;
}
