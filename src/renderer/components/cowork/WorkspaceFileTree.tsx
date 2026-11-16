// 项目文件树抽屉（会话页右侧，与轨迹抽屉同位同模式：左缘拖宽、头部标题+关闭）。
// 懒加载：初始只读项目根一层，展开目录才 IPC 读子层（每次展开都重取——目录内容在
// 流式任务中会被小赖改动，重展开即刷新）。忽略清单在主进程过滤（node_modules 等）。
// 入口②（会话消息文件链接）：revealPath 逐级展开祖先并滚动定位高亮目标文件。
// 只读浏览：行内提供「系统打开 / 所在文件夹 / 复制路径」三个操作（复用 shell IPC）。
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowTopRightOnSquareIcon,
  CheckIcon,
  ChevronRightIcon,
  ClipboardDocumentIcon,
  DocumentIcon,
  FolderIcon,
  FolderOpenIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import { workspaceService } from '../../services/workspace';
import { joinPath } from '../../utils/path';
import type { WorkspaceDirEntry, WorkspacePreviewFile } from '../../types/workspace';

/** 抽屉宽度边界与默认值（父组件持有宽度状态，localStorage 持久化） */
export const WORKSPACE_TREE_DEFAULT_WIDTH = 280;
export const WORKSPACE_TREE_MIN_WIDTH = 200;
export const WORKSPACE_TREE_MAX_WIDTH = 420;

interface TreeNode extends WorkspaceDirEntry {
  /** 正斜杠绝对路径（joinPath 组装；主进程 path.resolve 兼容） */
  absPath: string;
}

interface WorkspaceFileTreeProps {
  /** 围栏根（会话 cwd） */
  root: string;
  width: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
  /** 当前预览文件（树中高亮） */
  activeFilePath: string | null;
  onSelectFile: (file: WorkspacePreviewFile) => void;
  /** 需要自动展开定位的文件路径（入口②），消费后由父组件清空 */
  revealPath: string | null;
  onRevealDone: () => void;
}

/** 文件图标着色（按扩展名分组） */
const fileIconClass = (name: string): string => {
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  if (ext === '.ts' || ext === '.tsx') return 'text-blue-500';
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.json') return 'text-yellow-500';
  if (ext === '.md' || ext === '.markdown') return 'text-sky-500';
  if (ext === '.html' || ext === '.htm' || ext === '.css') return 'text-orange-500';
  if (ext === '.py') return 'text-emerald-500';
  if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') return 'text-green-600';
  if (ext === '.docx' || ext === '.doc') return 'text-blue-600';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico'].includes(ext)) return 'text-purple-500';
  return 'dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70';
};

const normalizeSlash = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '');

const WorkspaceFileTree: React.FC<WorkspaceFileTreeProps> = ({
  root,
  width,
  onWidthChange,
  onClose,
  activeFilePath,
  onSelectFile,
  revealPath,
  onRevealDone,
}) => {
  const t = (k: string) => i18nService.t(k);
  const rootNorm = useMemo(() => normalizeSlash(root), [root]);

  // 语言变化时刷新
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => forceUpdate((n) => n + 1));
    return unsubscribe;
  }, []);

  // 目录内容缓存：dirPath → 子节点（null=加载中/失败重试前）；expanded 集合驱动展开态
  const [childrenByDir, setChildrenByDir] = useState<Record<string, TreeNode[] | null>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [truncatedDirs, setTruncatedDirs] = useState<Set<string>>(new Set());
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadDir = useCallback(async (absDir: string): Promise<TreeNode[] | null> => {
    setChildrenByDir((prev) => ({ ...prev, [absDir]: null }));
    const result = await workspaceService.readDir(absDir, absDir);
    const nodes = result
      ? result.entries.map((entry) => ({ ...entry, absPath: joinPath(absDir, entry.name) }))
      : null;
    setChildrenByDir((prev) => ({ ...prev, [absDir]: nodes }));
    if (result?.truncated) {
      setTruncatedDirs((prev) => new Set(prev).add(absDir));
    }
    return nodes;
  }, []);

  // 初始加载根层（root 变化=会话切换，树整体重建）
  useEffect(() => {
    setChildrenByDir({});
    setExpanded(new Set());
    void loadDir(rootNorm);
  }, [rootNorm]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  // 展开目录（每次展开都重取最新内容；收起仅隐藏）
  const toggleDir = useCallback((absDir: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(absDir)) {
        next.delete(absDir);
      } else {
        next.add(absDir);
        void loadDir(absDir);
      }
      return next;
    });
  }, [loadDir]);

  // 入口②定位：沿 revealPath 逐级展开祖先 → 滚动定位高亮
  useEffect(() => {
    if (!revealPath) return;
    const target = normalizeSlash(revealPath);
    const lowerRoot = rootNorm.toLowerCase();
    const lowerTarget = target.toLowerCase();
    if (lowerTarget !== lowerRoot && !lowerTarget.startsWith(`${lowerRoot}/`)) {
      onRevealDone();
      return;
    }
    let cancelled = false;
    void (async () => {
      const segments = target.slice(rootNorm.length).split('/').filter(Boolean);
      const ensureExpanded = async (dir: string) => {
        setExpanded((prev) => new Set(prev).add(dir));
        await loadDir(dir);
      };
      await ensureExpanded(rootNorm);
      let dir = rootNorm;
      for (let i = 0; i < segments.length - 1; i++) {
        if (cancelled) return;
        dir = joinPath(dir, segments[i]);
        await ensureExpanded(dir);
      }
      requestAnimationFrame(() => {
        const el = listRef.current?.querySelector(`[data-tree-path="${target.replace(/"/g, '\\"')}"]`);
        el?.scrollIntoView({ block: 'center' });
      });
      if (!cancelled) onRevealDone();
    })();
    return () => {
      cancelled = true;
    };
  }, [revealPath, rootNorm]);

  const handleCopyPath = useCallback((absPath: string) => {
    void navigator.clipboard.writeText(absPath).catch(() => { /* 剪贴板不可用忽略 */ });
    setCopiedPath(absPath);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedPath(null), 1200);
  }, []);

  // 左缘拖宽：pointer capture 保证拖动连续；宽度=面板右缘-指针 x（轨迹抽屉同款）
  const rootRef = useRef<HTMLDivElement>(null);
  const resizingRef = useRef(false);
  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const handleResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizingRef.current || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    onWidthChange(Math.min(WORKSPACE_TREE_MAX_WIDTH, Math.max(WORKSPACE_TREE_MIN_WIDTH, Math.round(rect.right - e.clientX))));
  };
  const handleResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    resizingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch { /* 指针已释放 */ }
  };

  const activeNorm = activeFilePath ? normalizeSlash(activeFilePath).toLowerCase() : null;

  const renderNodes = (nodes: TreeNode[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      const isActive = activeNorm !== null && node.absPath.toLowerCase() === activeNorm;
      const isOpen = expanded.has(node.absPath);

      if (node.isDir) {
        return (
          <div key={node.absPath}>
            <button
              type="button"
              data-tree-path={node.absPath}
              onClick={() => toggleDir(node.absPath)}
              className={`flex h-7 w-full items-center gap-1 rounded-md pr-1.5 text-left transition-colors ${
                isActive
                  ? 'bg-claude-accent/10'
                  : 'hover:bg-claude-surfaceHover/60 dark:hover:bg-claude-darkSurfaceHover/60'
              }`}
              style={{ paddingLeft: 6 + depth * 14 }}
              title={node.absPath}
            >
              <ChevronRightIcon className={`h-3 w-3 shrink-0 transition-transform dark:text-claude-darkTextSecondary text-claude-textSecondary ${isOpen ? 'rotate-90' : ''}`} />
              {isOpen ? (
                <FolderOpenIcon className="h-3.5 w-3.5 shrink-0 text-claude-accent" />
              ) : (
                <FolderIcon className="h-3.5 w-3.5 shrink-0 text-claude-accent/80" />
              )}
              <span className="truncate text-xs dark:text-claude-darkText text-claude-text">{node.name}</span>
            </button>
            {isOpen && (
              <div>
                {childrenByDir[node.absPath] === null || childrenByDir[node.absPath] === undefined ? (
                  <div className="px-3 py-1.5 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {t('workspaceLoading')}
                  </div>
                ) : (
                  <>
                    {truncatedDirs.has(node.absPath) && (
                      <div className="px-3 py-0.5 text-[10px] dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                        {t('workspaceTruncated').replace('{n}', '5000')}
                      </div>
                    )}
                    {renderNodes(childrenByDir[node.absPath] as TreeNode[], depth + 1)}
                  </>
                )}
              </div>
            )}
          </div>
        );
      }

      return (
        <div
          key={node.absPath}
          data-tree-path={node.absPath}
          role="button"
          tabIndex={0}
          onClick={() => onSelectFile({ path: node.absPath, name: node.name, size: node.size, mTime: node.mTime })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSelectFile({ path: node.absPath, name: node.name, size: node.size, mTime: node.mTime });
          }}
          className={`group flex h-7 cursor-pointer items-center gap-1 rounded-md pr-1.5 transition-colors ${
            isActive
              ? 'bg-claude-accent/10'
              : 'hover:bg-claude-surfaceHover/60 dark:hover:bg-claude-darkSurfaceHover/60'
          }`}
          style={{ paddingLeft: 6 + depth * 14 + 14 }}
          title={node.absPath}
        >
          <DocumentIcon className={`h-3.5 w-3.5 shrink-0 ${fileIconClass(node.name)}`} />
          <span className={`min-w-0 flex-1 truncate text-xs ${isActive ? 'text-claude-accent' : 'dark:text-claude-darkText/90 text-claude-text/90'}`}>
            {node.name}
          </span>
          {/* 行内操作（hover 显露；点击不触发选中） */}
          <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); void window.electron.shell.openPath(node.absPath); }}
              aria-label={t('workspaceOpenExternally')}
              title={t('workspaceOpenExternally')}
              className="inline-flex h-5 w-5 items-center justify-center rounded dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover dark:hover:text-claude-darkText hover:text-claude-text"
            >
              <ArrowTopRightOnSquareIcon className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); void window.electron.shell.showItemInFolder(node.absPath); }}
              aria-label={t('workspaceShowInFolder')}
              title={t('workspaceShowInFolder')}
              className="inline-flex h-5 w-5 items-center justify-center rounded dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover dark:hover:text-claude-darkText hover:text-claude-text"
            >
              <FolderIcon className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); handleCopyPath(node.absPath); }}
              aria-label={t('workspaceCopyPath')}
              title={t('workspaceCopyPath')}
              className="inline-flex h-5 w-5 items-center justify-center rounded dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover dark:hover:text-claude-darkText hover:text-claude-text"
            >
              {copiedPath === node.absPath ? (
                <CheckIcon className="h-3 w-3 text-green-500" />
              ) : (
                <ClipboardDocumentIcon className="h-3 w-3" />
              )}
            </button>
          </span>
        </div>
      );
    });

  const rootChildren = childrenByDir[rootNorm];

  return (
    <div
      ref={rootRef}
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-l dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface"
    >
      {/* 左缘拖宽柄（双击复位） */}
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={handleResizeStart}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
        onPointerCancel={handleResizeEnd}
        onDoubleClick={() => onWidthChange(WORKSPACE_TREE_DEFAULT_WIDTH)}
        className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize transition-colors hover:bg-claude-accent/40 active:bg-claude-accent/60"
      />
      {/* 头部 */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b dark:border-claude-darkBorder border-claude-border px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <FolderOpenIcon className="h-4 w-4 shrink-0 text-claude-accent" />
          <span className="truncate text-sm font-medium dark:text-claude-darkText text-claude-text" title={root}>
            {t('workspaceFiles')}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('close')}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover dark:hover:text-claude-darkText hover:text-claude-text"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>

      {/* 树体 */}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1.5">
        {rootChildren === undefined || rootChildren === null ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10">
            <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {rootChildren === undefined ? t('workspaceLoading') : t('workspaceOpenFailed')}
            </span>
            {rootChildren === null && (
              <button
                type="button"
                onClick={() => void loadDir(rootNorm)}
                className="rounded-lg border dark:border-claude-darkBorder border-claude-border px-3 py-1 text-xs dark:text-claude-darkText text-claude-text transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover"
              >
                {t('workspaceRetry')}
              </button>
            )}
          </div>
        ) : rootChildren.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {t('workspaceEmptyDir')}
          </div>
        ) : (
          <>
            {truncatedDirs.has(rootNorm) && (
              <div className="px-3 py-0.5 text-[10px] dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                {t('workspaceTruncated').replace('{n}', '5000')}
              </div>
            )}
            {renderNodes(rootChildren, 0)}
          </>
        )}
      </div>
    </div>
  );
};

export default WorkspaceFileTree;
