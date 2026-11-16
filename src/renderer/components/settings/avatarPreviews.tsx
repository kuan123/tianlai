// 形象预览共享组件：PetItem / petSheetUrl / PetSpriteIcon / VrmThumb。
// PersonaTab（角色编辑绑定形象）与 AvatarTab（「形象」展示页缩略图列表）共用。
import React, { useEffect, useState } from 'react';
import { PET_ANIMATIONS } from '../../avatar/renderers/petAtlas';
import { getVrmThumbnailUrl } from '../../services/vrmThumbnail';

/** 宠物条目（avatar:listPets 下发结构与主进程同构） */
export interface PetItem {
  id: string;
  displayName: string;
  description: string;
  source: 'builtin' | 'user';
  staticPath?: string;
  sheetDataUrl?: string;
}

// 宠物图集 URL：内置走相对静态路径（拼 BASE_URL），用户宠物用主进程转好的 dataURL
const PET_BASE_URL = import.meta.env.BASE_URL || '/';
export const petSheetUrl = (pet: PetItem): string | undefined =>
  pet.sheetDataUrl || (pet.staticPath ? `${PET_BASE_URL}${pet.staticPath.replace(/^\/+/, '')}` : undefined);

// 宠物卡片图标：精灵图 idle 行（row 0）帧 0 静态预览，hover 按 idle 逐帧时长步进成动画。
// background-size 800% auto + background-position col/7*100%（分母 cols-1，与 PetRenderer 同公式）。
export const PetSpriteIcon: React.FC<{ sheetUrl: string | undefined; size?: number; animate: boolean }> = ({ sheetUrl, size = 56, animate }) => {
  const [col, setCol] = useState(0);
  useEffect(() => {
    if (!animate) {
      setCol(0);
      return;
    }
    let idx = 0;
    let timer = 0;
    const step = () => {
      idx = (idx + 1) % PET_ANIMATIONS.idle.durations.length;
      setCol(idx);
      timer = window.setTimeout(step, PET_ANIMATIONS.idle.durations[idx]);
    };
    timer = window.setTimeout(step, PET_ANIMATIONS.idle.durations[0]);
    return () => window.clearTimeout(timer);
  }, [animate]);
  const height = Math.round((size * 208) / 192);
  if (!sheetUrl) {
    return <div style={{ width: size, height }} className="rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset" />;
  }
  return (
    <div
      style={{
        width: size,
        height,
        backgroundImage: `url(${sheetUrl})`,
        backgroundSize: '800% auto',
        backgroundPosition: `${(col / 7) * 100}% 0%`,
        backgroundRepeat: 'no-repeat',
        imageRendering: 'pixelated',
      }}
    />
  );
};

// VRM 模型卡片缩略图。优先显示目录内预生成截图（内置=<id>/thumb.png 静态 URL、
// 用户=主进程转好的 dataURL；Image 探测判存在，404/缺失静默回退）；
// 缺文件回退 GLB meta 内嵌图 → 首字母色块。
export interface VrmThumbModel {
  id: string;
  displayName: string;
  staticPath: string;
  source?: 'builtin' | 'user';
  thumbPath?: string;
  thumbDataUrl?: string;
}

// VRM 模型卡片缩略图（目录缩略图 → GLB meta 内嵌图 → 首字母色块）
export const VrmThumb: React.FC<{ model: VrmThumbModel }> = ({ model }) => {
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setThumb(null);
    // 2) GLB meta 内嵌缩略图（user-vrm:// 无静态 URL，服务内部直接返回 null → 首字母色块）
    const fallbackMeta = () => {
      getVrmThumbnailUrl(model.staticPath).then((url) => {
        if (alive) setThumb(url);
      });
    };
    // 1) 目录内预生成截图（loadable 图片探测；用户模型为 dataURL 恒可载）
    const direct = model.thumbDataUrl
      ?? (model.thumbPath
        ? `${import.meta.env.BASE_URL || '/'}${model.thumbPath.replace(/^\/+/, '')}`
        : null);
    if (direct) {
      const probe = new Image();
      probe.onload = () => {
        if (alive && probe.naturalWidth > 0) setThumb(direct);
      };
      probe.onerror = fallbackMeta;
      probe.src = direct;
    } else {
      fallbackMeta();
    }
    return () => {
      alive = false;
    };
  }, [model.staticPath, model.thumbPath, model.thumbDataUrl]);
  if (thumb) {
    return <img src={thumb} alt={model.displayName} className="w-[72px] h-[72px] rounded-lg object-cover" />;
  }
  return (
    <div className="w-[72px] h-[72px] rounded-lg flex items-center justify-center bg-claude-accent/15 text-claude-accent text-xl font-semibold">
      {model.displayName.slice(0, 1)}
    </div>
  );
};
