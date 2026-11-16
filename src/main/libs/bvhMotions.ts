// Shared BVH motion types + pure helpers. 运行时注册表（目录扫描/缓存/watcher）
// 在 bvhMotionService.ts（主进程，electron-tsconfig rootDir=src/main 内）；本文件
// 只留类型与纯函数，渲染层跨目录引用（纯数据，无 electron 依赖）。
// 资产布局：public/models/bvh/<id>/{motion.bvh, motion.json}（见该目录 README.md）。

export type BvhMotionGroup = 'dance' | 'martial' | 'locomotion' | 'idle';

export interface BvhMotionDef {
  id: string;   // stable id referenced by the LLM in actions.motion
  file: string; // file name inside the motion directory
  zh: string;
  en: string;
  group: BvhMotionGroup;
}

// Compact "id (中文名)" list for the LLM prompt. idle 组排除：小动作语义
// 重复且不适合作为对话中的表演动作，保持提示词紧凑。
export function buildBvhPromptList<T extends BvhMotionDef>(motions: T[]): string {
  return motions.filter((m) => m.group !== 'idle').map((m) => m.id + ' (' + m.zh + ')').join(' / ');
}

export function filterBvhMotionsByGroup<T extends BvhMotionDef>(motions: T[], group: BvhMotionGroup): T[] {
  return motions.filter((m) => m.group === group);
}
