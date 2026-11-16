// 技能路径解析域：/skills/ 标记定位、路径包含判断、宿主技能根目录回解，
// 及路径变体转义工具。自 coworkRunner.ts 原样外提。
import fs from 'fs';
import path from 'path';

export const SKILLS_MARKER = '/skills/';

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findSkillsMarkerIndex(value: string): number {
  return value.toLowerCase().lastIndexOf(SKILLS_MARKER);
}

export function isPathWithin(basePath: string, targetPath: string): boolean {
  if (process.platform === 'win32') {
    const normalizedBase = basePath.toLowerCase();
    const normalizedTarget = targetPath.toLowerCase();
    return normalizedTarget === normalizedBase || normalizedTarget.startsWith(`${normalizedBase}${path.sep}`);
  }
  return targetPath === basePath || targetPath.startsWith(`${basePath}${path.sep}`);
}

export function resolveSkillPathFromRoots(
  rawPath: string,
  hostSkillsRoots: string[]
): string | null {
  if (!rawPath) return null;

  const trimmed = rawPath.trim();
  if (!trimmed) return null;

  if (fs.existsSync(trimmed)) {
    return trimmed;
  }

  const normalized = trimmed.replace(/\\/g, '/');
  const markerIndex = findSkillsMarkerIndex(normalized);
  if (markerIndex >= 0) {
    const relative = normalized.slice(markerIndex + SKILLS_MARKER.length).replace(/^\/+/, '');
    if (relative) {
      const relativeParts = relative.split('/').filter(Boolean);
      for (const root of hostSkillsRoots) {
        if (!root) continue;
        const candidate = path.join(root, ...relativeParts);
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  const skillId = path.basename(path.dirname(trimmed));
  if (skillId) {
    for (const root of hostSkillsRoots) {
      if (!root) continue;
      const candidate = path.join(root, skillId, 'SKILL.md');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}
