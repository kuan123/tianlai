// 模型/动作加载源解析：builtin 走静态 URL 直载；user 走 user-vrm://<目录名> /
// user-bvh://<目录名> 标记经 IPC 读取（GLTFLoader.parse 二进制 / BVHLoader.parse 文本）。
// 双桥兼容：头像窗口用 electronAvatar，主窗口（「形象」展示舞台）用 window.electron.avatar，
// 两者 readVrmModel/readBvhMotion 同签名。

const USER_VRM_PREFIX = 'user-vrm://';

export function isUserVrmPath(p: string): boolean {
  return p.startsWith(USER_VRM_PREFIX);
}

async function readVrmModel(pathMarker: string): Promise<Uint8Array | false> {
  const avatarBridge = (window as any).electronAvatar;
  if (avatarBridge?.readVrmModel) return avatarBridge.readVrmModel(pathMarker);
  const mainBridge = (window as any).electron?.avatar;
  if (mainBridge?.readVrmModel) return mainBridge.readVrmModel(pathMarker);
  return false;
}

export interface VrmLoadSource {
  modelPath: string;
  /** 用户模型二进制（builtin 为空 = 走静态 URL） */
  data?: Uint8Array;
}

/** 解析 VRM 加载源：user-vrm:// 标记 → IPC 二进制；其余原样返回（静态 URL）。
 *  用户模型读取失败返回 null（调用方回落列表第一项，UI 不卡死）。 */
export async function resolveVrmLoad(modelPath: string): Promise<VrmLoadSource | null> {
  if (!isUserVrmPath(modelPath)) return { modelPath };
  try {
    const data = await readVrmModel(modelPath);
    if (!data || !data.byteLength) return null;
    return { modelPath, data };
  } catch (err) {
    console.error('[modelSource] readVrmModel failed:', err);
    return null;
  }
}

// --- BVH 动作加载源（同口径：builtin 静态 URL / user-bvh:// 标记 IPC 文本） ---

const USER_BVH_PREFIX = 'user-bvh://';

export function isUserBvhPath(p: string): boolean {
  return p.startsWith(USER_BVH_PREFIX);
}

async function readBvhMotion(pathMarker: string): Promise<string | false> {
  const avatarBridge = (window as any).electronAvatar;
  if (avatarBridge?.readBvhMotion) return avatarBridge.readBvhMotion(pathMarker);
  const mainBridge = (window as any).electron?.avatar;
  if (mainBridge?.readBvhMotion) return mainBridge.readBvhMotion(pathMarker);
  return false;
}

export interface BvhLoadSource {
  path: string;
  /** 用户动作文本（builtin 为空 = 走静态 URL） */
  text?: string;
}

/** 解析 BVH 播放源：user-bvh:// 标记 → IPC 文本；其余原样返回（静态 URL）。
 *  用户动作读取失败返回 null（调用方跳过播放，UI 不卡死）。 */
export async function resolveBvhSource(bvhPath: string): Promise<BvhLoadSource | null> {
  if (!isUserBvhPath(bvhPath)) return { path: bvhPath };
  try {
    const text = await readBvhMotion(bvhPath);
    if (!text) return null;
    return { path: bvhPath, text };
  } catch (err) {
    console.error('[modelSource] readBvhMotion failed:', err);
    return null;
  }
}
