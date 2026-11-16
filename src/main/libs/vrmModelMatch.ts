// VRM 模型路径匹配自愈：旧版扁平路径（models/vrm/小赖.vrm）→ 新目录化路径
// （models/vrm/xiaolai/小赖.vrm）的升级兼容口径。主进程（personaService）与
// 渲染层（AvatarApp）共用：staticPath 精确命中 → fileName basename 重匹配 → null。

export interface VrmModelLike {
  id: string;
  fileName: string;
  staticPath: string;
}

/** 按持久化路径找模型：staticPath 精确命中 → 文件名 basename 重匹配（旧扁平路径迁移）→ null */
export function matchVrmModel<T extends VrmModelLike>(models: T[], path: string | null | undefined): T | null {
  if (!path) return null;
  const exact = models.find((m) => m.staticPath === path);
  if (exact) return exact;
  const base = path.replace(/\\/g, '/').split('/').pop() ?? '';
  if (!base) return null;
  return models.find((m) => m.fileName === base) ?? null;
}
