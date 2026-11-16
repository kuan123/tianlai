// 全屏舞台内置背景预设：public/backgrounds/stage/ 下静态 JPG（1920×1080 实拍级
// 预设，用户提供），vite 拷入 dist，渲染层以 BASE_URL 相对路径直载（与 VRMRenderer
// 内置模型加载同口径）。设置页缩略图与舞台共用此清单；主进程只做 presetId 白名单
// 校验（stageIpc）。

export interface StageBgPreset {
  id: string;
  zh: string;
  en: string;
  file: string;
}

export const STAGE_BG_PRESETS: StageBgPreset[] = [
  { id: 'bright-studio', zh: '明亮演播厅', en: 'Bright Studio', file: 'stage-bright-studio.jpg' },
  { id: 'dark-tech', zh: '深色科技', en: 'Dark Tech', file: 'stage-dark-tech.jpg' },
  { id: 'bright-office', zh: '明亮办公', en: 'Bright Office', file: 'stage-bright-office.jpg' },
];

/** 预设静态资源 URL（dev 由 vite public 伺服，prod 为 dist 内相对路径） */
export function presetBgUrl(file: string): string {
  return `${import.meta.env.BASE_URL}backgrounds/stage/${file}`;
}

/** stage_config.background 形状（与主进程 stageIpc 持久化结构一致） */
export interface StageBackgroundConfig {
  type: 'none' | 'preset' | 'custom';
  presetId?: string;
  customPath?: string;
}

/** 舞台模型布局（与主进程 StageLayout 同构）：x=中心X / y=脚底Y / h=模型高度，
 *  均为舞台窗宽高比例（0~1）。按背景分别记忆，舞台内拖拽/滚轮、设置页滑杆改写。 */
export interface StageLayout {
  x: number;
  y: number;
  h: number;
}

/** 默认布局：水平居中、脚底贴底、近全高 */
export const STAGE_LAYOUT_DEFAULT: StageLayout = { x: 0.5, y: 0.98, h: 0.92 };
