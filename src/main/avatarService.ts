// Avatar 状态辅助：读取 avatar/voice 配置、VRM 模型列表、avatar 窗口初始化与状态通知。
// 供 cowork 转发器、cc 播报、webhook、avatar IPC、main 组合根共用。
import path from 'path';
import fs from 'fs';
import { app } from 'electron';
import { getStore, getMainWindow } from './appContext';
import {
  DEFAULT_PIPER_VOICE,
  TtsEngineKind,
} from './libs/voiceRegistry';
import {
  createAvatarWindow,
  showAvatar,
  isAvatarVisible,
  sendToAvatar,
  correctSavedPositionForPanel,
} from './avatarWindow';

const isDev = process.env.NODE_ENV === 'development';

// 头顶任务区高度收窄量（avatarWindow AVATAR_HEADER_HEIGHT）：旧布局保存的
// position.y 一次性补偿保脚底不动。再调高度须同步新增迁移标记。
const HEADER_COMPACT_DELTA = 24;   // v1: 92→68（headerCompactV1）
const HEADER_COMPACT_DELTA_V2 = 20; // v2: 68→48（headerCompactV2，任务卡贴近模型头顶）

export function getAvatarVoiceId(): string {
  const config = getStore().get<any>('app_config');
  const voiceConfig = config?.voice as { selectedVoice?: string } | undefined;
  // 默认离线小雅
  return voiceConfig?.selectedVoice || DEFAULT_PIPER_VOICE;
}

/** 当前生效 TTS 引擎（app_config.voice.selectedVoiceEngine 镜像位，角色管理写入） */
export function getAvatarTtsEngine(): TtsEngineKind {
  const config = getStore().get<any>('app_config');
  return config?.voice?.selectedVoiceEngine === 'doubao' ? 'doubao' : 'piper';
}

export function getAvatarSpeechRate(): number {
  return 1.0;
}

// --- VRM 模型目录化（一模型一目录：vrm.json 元数据 + .vrm 模型 + thumb.png 可选） ---

export interface VrmModelInfo {
  id: string;
  fileName: string;
  displayName: string;
  description?: string;
  gender?: 'female' | 'male' | 'child' | 'unset';
  source: 'builtin' | 'user';
  /** builtin：相对静态路径（渲染层 BASE_URL 直载）；user：user-vrm://<目录名> 标记（IPC 读二进制） */
  staticPath: string;
  /** builtin：目录内 thumb.png 相对静态路径（存在才下发） */
  thumbPath?: string;
  /** user：目录内 thumb.png 读为 dataURL 下发 */
  thumbDataUrl?: string;
}

// 用户 VRM 内容路径标记（渲染层按前缀分流：静态 URL / IPC 二进制）
const USER_VRM_PREFIX = 'user-vrm://';

// 用户 VRM 目录：userData/vrm/<id>/（结构同 pets，自由扩展自动扫描）
export function getUserVrmRoot(): string {
  return path.join(app.getPath('userData'), 'vrm');
}

// 读单个 VRM 模型目录（vrm.json 可缺省=宽松收编；无 .vrm 模型文件才跳过）
function readVrmDir(dir: string, source: 'builtin' | 'user', fallbackId: string): VrmModelInfo | null {
  try {
    let meta: any = null;
    const metaPath = path.join(dir, 'vrm.json');
    if (fs.existsSync(metaPath)) {
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      } catch {
        meta = null; // JSON 解析失败按无元数据收编
      }
    }
    // 模型文件：vrm.json file 字段（须存在且为 .vrm）→ 目录内第一个 .vrm
    let fileName: string | null = null;
    const fileFromMeta = typeof meta?.file === 'string' && meta.file ? meta.file : null;
    if (fileFromMeta && fileFromMeta.toLowerCase().endsWith('.vrm') && fs.existsSync(path.join(dir, fileFromMeta))) {
      fileName = fileFromMeta;
    } else {
      const vrms = fs.readdirSync(dir).filter((f: string) => f.toLowerCase().endsWith('.vrm'));
      if (vrms.length) fileName = vrms[0];
    }
    if (!fileName) return null;
    const id = typeof meta?.id === 'string' && meta.id ? meta.id : fallbackId;
    const displayName =
      typeof meta?.displayName === 'string' && meta.displayName ? meta.displayName : fileName.replace(/\.vrm$/i, '');
    const gender = ['female', 'male', 'child', 'unset'].includes(meta?.gender) ? meta.gender : undefined;
    const description = typeof meta?.description === 'string' && meta.description ? meta.description : undefined;
    const hasThumb = fs.existsSync(path.join(dir, 'thumb.png'));
    if (source === 'builtin') {
      return {
        id,
        fileName,
        displayName,
        description,
        gender,
        source,
        staticPath: `models/vrm/${fallbackId}/${fileName}`,
        thumbPath: hasThumb ? `models/vrm/${fallbackId}/thumb.png` : undefined,
      };
    }
    return {
      id,
      fileName,
      displayName,
      description,
      gender,
      source,
      staticPath: USER_VRM_PREFIX + fallbackId,
      thumbDataUrl: hasThumb
        ? `data:image/png;base64,${fs.readFileSync(path.join(dir, 'thumb.png')).toString('base64')}`
        : undefined,
    };
  } catch {
    return null;
  }
}

// 列出全部 VRM 模型：内置目录化 + 扁平 .vrm 兼容（老布局）+ 用户 userData/vrm；同 id 用户覆盖内置
export function listVrmModels(): VrmModelInfo[] {
  const byId = new Map<string, VrmModelInfo>();
  try {
    // 打包版：VRM 随渲染层产物在 app.asar 内的 dist/models/vrm（vite 从 public/ 拷贝）。
    // Electron 的 fs API 透明读 asar，无需解包。
    const builtinDir = isDev
      ? path.join(process.cwd(), 'public', 'models', 'vrm')
      : path.join(app.getAppPath(), 'dist', 'models', 'vrm');
    if (fs.existsSync(builtinDir)) {
      for (const entry of fs.readdirSync(builtinDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const m = readVrmDir(path.join(builtinDir, entry.name), 'builtin', entry.name);
          if (m) byId.set(m.id, m);
        } else if (entry.name.toLowerCase().endsWith('.vrm')) {
          // 扁平 .vrm 老布局兼容收编（id/显示名=文件名去后缀）
          const f = entry.name;
          byId.set(f, { id: f, fileName: f, displayName: f.replace(/\.vrm$/i, ''), source: 'builtin', staticPath: 'models/vrm/' + f });
        }
      }
    }
  } catch (err) {
    console.error('[Avatar] listVrmModels builtin error:', err);
  }
  try {
    const userRoot = getUserVrmRoot();
    if (fs.existsSync(userRoot)) {
      for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const m = readVrmDir(path.join(userRoot, entry.name), 'user', entry.name);
        if (m) byId.set(m.id, m);
      }
    }
  } catch (err) {
    console.error('[Avatar] listVrmModels user error:', err);
  }
  return [...byId.values()];
}

/** 读取用户 VRM 模型二进制（渲染层 GLTFLoader.parse 消费）。
 *  仅接受 user-vrm://<目录名> 标记；目录名做防穿越校验（禁分隔符与 ..）。 */
export function readVrmModel(pathMarker: string): Uint8Array | false {
  if (!pathMarker.startsWith(USER_VRM_PREFIX)) return false;
  const dirName = pathMarker.slice(USER_VRM_PREFIX.length);
  if (!dirName || dirName.includes('/') || dirName.includes('\\') || dirName.includes('..')) return false;
  const dir = path.join(getUserVrmRoot(), dirName);
  try {
    // 模型文件定位口径同 readVrmDir：vrm.json file 字段 → 目录内第一个 .vrm
    let fileName: string | null = null;
    const metaPath = path.join(dir, 'vrm.json');
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        if (
          typeof meta?.file === 'string' &&
          meta.file.toLowerCase().endsWith('.vrm') &&
          fs.existsSync(path.join(dir, meta.file))
        ) {
          fileName = meta.file;
        }
      } catch { /* ignore */ }
    }
    if (!fileName) {
      const vrms = fs.readdirSync(dir).filter((f: string) => f.toLowerCase().endsWith('.vrm'));
      if (!vrms.length) return false;
      fileName = vrms[0];
    }
    return new Uint8Array(fs.readFileSync(path.join(dir, fileName)));
  } catch {
    return false;
  }
}

// 用户 VRM 目录动态加载（同 pets watcher）：fs.watch + 防抖 → 主窗口广播
// avatar:vrmListChanged 刷新列表；当前 vrmModelPath 指向被删用户模型时回退第一个可用并热切换。
let vrmWatchers: fs.FSWatcher[] = [];
let vrmNotifyTimer: NodeJS.Timeout | null = null;
const VRM_WATCH_DEBOUNCE_MS = 800;

export function stopVrmWatching(): void {
  vrmWatchers.forEach((w) => w.close());
  vrmWatchers = [];
  if (vrmNotifyTimer) {
    clearTimeout(vrmNotifyTimer);
    vrmNotifyTimer = null;
  }
}

export function startVrmWatching(): void {
  stopVrmWatching();
  const userRoot = getUserVrmRoot();
  try {
    fs.mkdirSync(userRoot, { recursive: true });
  } catch { /* ignore */ }
  const handler = () => {
    if (vrmNotifyTimer) clearTimeout(vrmNotifyTimer);
    vrmNotifyTimer = setTimeout(() => {
      vrmNotifyTimer = null;
      startVrmWatching(); // 覆盖新建/删除的用户模型子目录
      const mainWindow = getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('avatar:vrmListChanged');
      }
      // 当前用户模型被删除：回退第一个可用模型并推送头像窗口热切换
      const avatarConfig = getStore().get<any>('avatar_config') || {};
      const cur = typeof avatarConfig.vrmModelPath === 'string' ? avatarConfig.vrmModelPath : null;
      if (cur && cur.startsWith(USER_VRM_PREFIX)) {
        const models = listVrmModels();
        if (!models.some((m) => m.staticPath === cur)) {
          const fallback = models[0];
          if (fallback) {
            avatarConfig.vrmModelPath = fallback.staticPath;
            getStore().set('avatar_config', avatarConfig);
            sendToAvatar('avatar:switchModel', { modelPath: fallback.staticPath });
            // 单向同步进当前角色实体（不回镜像位防互踢）；动态 import 避循环依赖
            void import('./personaService').then((m) => m.syncActivePersonaModel(fallback.staticPath));
          }
        }
      }
    }, VRM_WATCH_DEBOUNCE_MS);
  };
  try {
    // 根目录（新建/删除模型目录）+ 各模型子目录（文件替换）
    vrmWatchers.push(fs.watch(userRoot, handler));
    for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        vrmWatchers.push(fs.watch(path.join(userRoot, entry.name), handler));
      } catch { /* ignore */ }
    }
  } catch (err) {
    console.warn('[Avatar] vrm watch failed:', err);
  }
}

export function isAvatarEnabled(): boolean {
  const avatarConfig = getStore().get<any>('avatar_config');
  return !!avatarConfig?.enabled;
}

// --- 卡通宠物（Codex v2 Sprite 图集：pet.json + spritesheet 同目录） ---

export interface PetInfo {
  id: string;
  displayName: string;
  description: string;
  source: 'builtin' | 'user';
  /** builtin：相对静态路径（models/pets/<id>/spritesheet.webp，同 VRM 加载口径） */
  staticPath?: string;
  /** user：主进程读文件转 dataURL 下发（避免新增自定义协议） */
  sheetDataUrl?: string;
}

// 用户宠物目录（pet-creator skill 产物，动态加载）：userData/pets/<id>/
export function getUserPetsRoot(): string {
  return path.join(app.getPath('userData'), 'pets');
}

function sheetMime(sheet: string): string {
  return sheet.toLowerCase().endsWith('.png') ? 'image/png' : 'image/webp';
}

// 读单个宠物目录（pet.json 必需 + 图集存在）；解析失败返回 null
function readPetDir(dir: string, source: 'builtin' | 'user', fallbackId: string): PetInfo | null {
  try {
    const petJsonPath = path.join(dir, 'pet.json');
    if (!fs.existsSync(petJsonPath)) return null;
    const meta = JSON.parse(fs.readFileSync(petJsonPath, 'utf-8'));
    const id = typeof meta.id === 'string' && meta.id ? meta.id : fallbackId;
    const sheet = typeof meta.spritesheetPath === 'string' && meta.spritesheetPath
      ? meta.spritesheetPath
      : 'spritesheet.webp';
    const sheetAbs = path.join(dir, sheet);
    if (!fs.existsSync(sheetAbs)) return null;
    const displayName = typeof meta.displayName === 'string' && meta.displayName ? meta.displayName : id;
    const description = typeof meta.description === 'string' ? meta.description : '';
    if (source === 'builtin') {
      return { id, displayName, description, source, staticPath: `models/pets/${fallbackId}/${sheet}` };
    }
    const buf = fs.readFileSync(sheetAbs);
    return {
      id,
      displayName,
      description,
      source,
      sheetDataUrl: `data:${sheetMime(sheet)};base64,${buf.toString('base64')}`,
    };
  } catch {
    return null;
  }
}

// 列出全部宠物：内置（public/models/pets，dev / dist/models/pets，打包）+ 用户（userData/pets）
export function listPets(): PetInfo[] {
  const pets: PetInfo[] = [];
  try {
    const builtinDir = isDev
      ? path.join(process.cwd(), 'public', 'models', 'pets')
      : path.join(app.getAppPath(), 'dist', 'models', 'pets');
    if (fs.existsSync(builtinDir)) {
      for (const entry of fs.readdirSync(builtinDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pet = readPetDir(path.join(builtinDir, entry.name), 'builtin', entry.name);
        if (pet) pets.push(pet);
      }
    }
  } catch (err) {
    console.error('[Avatar] listPets builtin error:', err);
  }
  try {
    const userRoot = getUserPetsRoot();
    if (fs.existsSync(userRoot)) {
      for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const pet = readPetDir(path.join(userRoot, entry.name), 'user', entry.name);
        if (pet) pets.push(pet);
      }
    }
  } catch (err) {
    console.error('[Avatar] listPets user error:', err);
  }
  return pets;
}

/** 默认宠物：小赖全新安装的默认卡通形象（翟小美）；列表无此 id 时回退第一只 */
export const DEFAULT_PET_ID = 'zhai-xiaomei';
export const resolveDefaultPetId = (pets: PetInfo[]): string | null =>
  pets.find((p) => p.id === DEFAULT_PET_ID)?.id ?? pets[0]?.id ?? null;

// 用户宠物目录动态加载（同 Codex .codex/pets）：fs.watch + 防抖 →
// 主窗口广播 avatar:petListChanged 刷新列表；当前 petId 失效时回退第一只并热切换。
let petsWatchers: fs.FSWatcher[] = [];
let petsNotifyTimer: NodeJS.Timeout | null = null;
const PETS_WATCH_DEBOUNCE_MS = 800;

export function stopPetsWatching(): void {
  petsWatchers.forEach((w) => w.close());
  petsWatchers = [];
  if (petsNotifyTimer) {
    clearTimeout(petsNotifyTimer);
    petsNotifyTimer = null;
  }
}

export function startPetsWatching(): void {
  stopPetsWatching();
  const userRoot = getUserPetsRoot();
  try {
    fs.mkdirSync(userRoot, { recursive: true });
  } catch { /* ignore */ }
  const handler = () => {
    if (petsNotifyTimer) clearTimeout(petsNotifyTimer);
    petsNotifyTimer = setTimeout(() => {
      petsNotifyTimer = null;
      startPetsWatching(); // 覆盖新建/删除的宠物子目录
      const mainWindow = getMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('avatar:petListChanged');
      }
      // 当前宠物被删除：回退默认宠物（无则第一只）并推送头像窗口热切换
      const avatarConfig = getStore().get<any>('avatar_config') || {};
      if (avatarConfig.petId) {
        const pets = listPets();
        if (!pets.some((p) => p.id === avatarConfig.petId)) {
          const fallbackId = resolveDefaultPetId(pets);
          if (fallbackId) {
            avatarConfig.petId = fallbackId;
            getStore().set('avatar_config', avatarConfig);
            sendToAvatar('avatar:switchPet', { petId: fallbackId });
            // 反向同步进当前 'pet' 角色（单向，不回镜像位防互踢）；
            // 动态 import 避开 personaService → avatarService 静态循环依赖
            void import('./personaService').then((m) => m.syncActivePersonaPet(fallbackId));
          }
        }
      }
    }, PETS_WATCH_DEBOUNCE_MS);
  };
  try {
    // 根目录（新建/删除宠物目录）+ 各宠物子目录（图集替换）
    petsWatchers.push(fs.watch(userRoot, handler));
    for (const entry of fs.readdirSync(userRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        petsWatchers.push(fs.watch(path.join(userRoot, entry.name), handler));
      } catch { /* ignore */ }
    }
  } catch (err) {
    console.warn('[Avatar] pets watch failed:', err);
  }
}

export function isAvatarAudioEnabled(): boolean {
  const avatarConfig = getStore().get<any>('avatar_config');
  return avatarConfig?.enabled && isAvatarVisible();
}

function getSavedAvatarPosition(): { x: number; y: number } | null {
  const avatarConfig = getStore().get<any>('avatar_config');
  const pos = avatarConfig?.position;
  if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
    return pos;
  }
  return null;
}

export function initAvatarWindow(): void {
  if (!isAvatarEnabled()) return;
  const avatarConfig = getStore().get<any>('avatar_config');
  let savedPos = getSavedAvatarPosition();
  const savedScale = Number(avatarConfig?.scale);
  // 旧布局（窗口=模型满幅宽）保存的 position 一次性迁移到面板布局：按「模型水平
  // 中心不动」校正 x。panelLayoutV2 标记幂等（新布局保存的坐标不再校正，防逐次左漂）。
  if (savedPos && avatarConfig?.panelLayoutV2 !== true) {
    savedPos = correctSavedPositionForPanel(savedPos, savedScale);
    avatarConfig.position = savedPos;
    avatarConfig.panelLayoutV2 = true;
    getStore().set('avatar_config', avatarConfig);
  }
  // 头顶任务区高度收窄迁移（92→68）：旧布局保存的左上角 y 在新高度下脚底会上跳
  // 24px，按「窗口底部不动」补偿一次 y。标记无条件写入（含无 savedPosition 的
  // 首启），避免「首启不写标记、拖动保存后被误迁」。与 panelLayoutV2 正交
  //（v2 校正 x / compact 补偿 y，升级用户两个迁移都会跑）。
  if (avatarConfig?.headerCompactV1 !== true) {
    if (savedPos) {
      savedPos = { ...savedPos, y: savedPos.y + HEADER_COMPACT_DELTA };
      avatarConfig.position = savedPos;
    }
    avatarConfig.headerCompactV1 = true;
    getStore().set('avatar_config', avatarConfig);
  }
  // 头顶任务区高度再收窄（68→48）：同上按「窗口底部不动」补偿一次 y，标记
  // 无条件写入。与 v1/panelLayoutV2 正交（v2 校正 x，compact 系列补偿 y）。
  if (avatarConfig?.headerCompactV2 !== true) {
    if (savedPos) {
      savedPos = { ...savedPos, y: savedPos.y + HEADER_COMPACT_DELTA_V2 };
      avatarConfig.position = savedPos;
    }
    avatarConfig.headerCompactV2 = true;
    getStore().set('avatar_config', avatarConfig);
  }
  createAvatarWindow({ isDev, savedPosition: savedPos, scale: savedScale });
  // Show after a short delay to let content load
  setTimeout(() => {
    if (isAvatarEnabled()) {
      showAvatar();
      sendToAvatar('avatar:show');
    }
  }, 1000);
}

// Notify avatar of state changes from voice/cowork system
export function notifyAvatarState(state: string): void {
  sendToAvatar('avatar:setState', { state });
}
