export const getLastPathSegment = (rawPath: string): string => {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';

  const withoutTrailingSeparators = trimmed.replace(/[\\/]+$/, '');
  const normalized = withoutTrailingSeparators || trimmed;
  const parts = normalized.split(/[\\/]+/).filter(Boolean);

  if (parts.length === 0) {
    return normalized;
  }

  return parts[parts.length - 1];
};

export const getCompactFolderName = (rawPath: string, maxLength?: number): string => {
  const folderName = getLastPathSegment(rawPath);
  if (!folderName) return '';

  if (typeof maxLength === 'number' && maxLength > 0 && folderName.length > maxLength) {
    return folderName.slice(-maxLength);
  }

  return folderName;
};

/** POSIX 风格路径拼接（渲染层无 path 模块；文件树 absPath 组装用） */
export const joinPath = (base: string, ...segments: string[]): string => {
  const joined = [base.replace(/[\\/]+$/, ''), ...segments.map((s) => s.replace(/^[\\/]+|[\\/]+$/g, ''))]
    .filter(Boolean)
    .join('/');
  return joined || base;
};

/** 渲染层围栏判定：target 是否等于 root 或位于 root 内（Windows 不区分大小写比较） */
export const isPathInsideRoot = (root: string, target: string): boolean => {
  const normalize = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const nRoot = normalize(root);
  const nTarget = normalize(target);
  if (!nRoot || !nTarget) return false;
  return nTarget === nRoot || nTarget.startsWith(`${nRoot}/`);
};
