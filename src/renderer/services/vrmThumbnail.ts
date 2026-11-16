// VRM 缩略图提取：解析 GLB（glTF binary）的 JSON chunk，取 VRM meta 引用的
// 缩略图 bufferView，从 BIN chunk 直接解出图片 blob URL。
// VRM0.x: extensions.VRM.meta.texture；VRM1.0: extensions.VRMC_vrmMeta.thumbnails[0]。
// 会话级内存缓存（含失败缓存）；无缩略图/解析失败返回 null，调用方回退首字母色块。

interface GltfLike {
  textures?: Array<{ source?: number }>;
  images?: Array<{ bufferView?: number; uri?: string; mimeType?: string }>;
  bufferViews?: Array<{ byteOffset?: number; byteLength: number }>;
  extensions?: Record<string, unknown>;
}

const GLB_MAGIC = 0x46546c67;      // 'glTF'
const CHUNK_JSON = 0x4e4f534a;     // 'JSON'
const CHUNK_BIN = 0x004e4942;      // 'BIN'

const cache = new Map<string, string | null>();

function extractThumbnail(buffer: ArrayBuffer): string | null {
  if (buffer.byteLength < 20) return null;
  const dv = new DataView(buffer);
  if (dv.getUint32(0, true) !== GLB_MAGIC) return null;

  // GLB 头 12B，随后为 [length u32, type u32, data] 的 chunk 序列
  let offset = 12;
  let json: GltfLike | null = null;
  let binStart = -1;
  let binEnd = -1;
  while (offset + 8 <= buffer.byteLength) {
    const len = dv.getUint32(offset, true);
    const type = dv.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + len > buffer.byteLength) break;
    if (type === CHUNK_JSON) {
      try {
        json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, len))) as GltfLike;
      } catch {
        return null;
      }
    } else if (type === CHUNK_BIN) {
      binStart = start;
      binEnd = start + len;
    }
    offset = start + len;
  }
  if (!json) return null;

  const ext = (json.extensions ?? {}) as Record<string, any>;
  const vrm0Tex = ext.VRM?.meta?.texture;
  const vrm1Tex = ext.VRMC_vrmMeta?.thumbnails?.[0];
  const texIdx = typeof vrm0Tex === 'number' ? vrm0Tex : (typeof vrm1Tex === 'number' ? vrm1Tex : null);
  if (texIdx == null) return null;

  const imgIdx = json.textures?.[texIdx]?.source;
  if (typeof imgIdx !== 'number') return null;
  const img = json.images?.[imgIdx];
  if (!img) return null;
  // 部分模型缩略图以 data URI 内嵌
  if (typeof img.uri === 'string' && img.uri.startsWith('data:')) return img.uri;
  if (typeof img.bufferView !== 'number' || binStart < 0) return null;
  const view = json.bufferViews?.[img.bufferView];
  if (!view) return null;

  const start = binStart + (view.byteOffset ?? 0);
  const len = Math.min(view.byteLength, binEnd - start);
  if (len <= 0) return null;
  const blob = new Blob([new Uint8Array(buffer, start, len)], { type: img.mimeType || 'image/png' });
  return URL.createObjectURL(blob);
}

// 用户模型走 IPC 二进制下发（user-vrm:// 标记），无静态 URL 可 fetch，直接回退
const USER_VRM_PREFIX = 'user-vrm://';

/**
 * 取 VRM 模型缩略图 URL（会话内缓存）。
 * @param modelPath 相对静态路径（同 listVrmModels 的 staticPath，如 models/vrm/xx.vrm）
 */
export async function getVrmThumbnailUrl(modelPath: string): Promise<string | null> {
  if (modelPath.startsWith(USER_VRM_PREFIX)) return null;
  if (cache.has(modelPath)) {
    return cache.get(modelPath) ?? null;
  }
  let url: string | null = null;
  try {
    const base = import.meta.env.BASE_URL || '/';
    const res = await fetch(`${base}${modelPath.replace(/^\/+/, '')}`);
    if (res.ok) {
      url = extractThumbnail(await res.arrayBuffer());
    }
  } catch {
    url = null;
  }
  cache.set(modelPath, url);
  return url;
}
