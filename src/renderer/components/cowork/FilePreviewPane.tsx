// 文件预览面板（会话页中间列）：以覆盖层盖在对话列上方（消息流保持挂载，关闭瞬时恢复）。
// 顶栏（文件名/大小/修改时间/刷新/系统打开/所在文件夹/✕ 关闭回对话）+ 按扩展名分发预览器：
// 图片(dataUrl <img>) / HTML(tianlai-file:// iframe) / Excel(SheetJS) / Word(docx-preview) /
// Markdown(MarkdownContent) / 代码文本(react-syntax-highlighter)；其余类型引导用系统打开。
// 同一会话内 LRU 缓存（容量 5），文件树来回切换不重复 IPC。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  DocumentIcon,
  FolderIcon,
  PhotoIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { i18nService } from '../../services/i18n';
import { workspaceService } from '../../services/workspace';
import MarkdownContent from '../MarkdownContent';
import ExcelPreview from './preview/ExcelPreview';
import DocxPreview from './preview/DocxPreview';
import HtmlPreview from './preview/HtmlPreview';
import PptxPreview from './preview/PptxPreview';
import type { WorkspacePreviewFile } from '../../types/workspace';

type PreviewKind =
  | 'image'
  | 'html'
  | 'excel'
  | 'docx'
  | 'pptx'
  | 'doc-legacy'
  | 'markdown'
  | 'text'
  | 'unsupported';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico']);
const TEXT_LANG_BY_EXT: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'tsx', '.js': 'javascript', '.jsx': 'jsx', '.mjs': 'javascript',
  '.json': 'json', '.css': 'css', '.scss': 'scss', '.less': 'less',
  '.py': 'python', '.go': 'go', '.java': 'java', '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cs': 'csharp',
  '.rs': 'rust', '.rb': 'ruby', '.php': 'php', '.sql': 'sql', '.sh': 'bash', '.bat': 'batch',
  '.ps1': 'powershell', '.psm1': 'powershell', '.cmd': 'batch',
  '.diff': 'diff', '.patch': 'diff',
  '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'ini', '.ini': 'ini', '.xml': 'markup',
  '.log': 'bash', '.txt': 'plain', '.env': 'ini', '.gitignore': 'plain', '.vue': 'markup',
};
const PLAIN_TEXT_EXTS = new Set(['.txt', '.log', '.env', '.gitignore', '.properties', '.conf', '.cfg']);

// 大文件防卡死：全文 Prism 高亮/Markdown 解析会阻塞渲染线程数十秒（✕ 都点不动），
// 分级设限——≤高亮上限走 Prism，≤渲染上限退纯 <pre>，再大截断显示并提示系统打开。
const TEXT_HIGHLIGHT_MAX_CHARS = 50_000;
const TEXT_RENDER_MAX_CHARS = 400_000;
const MARKDOWN_RENDER_MAX_CHARS = 200_000;

const extOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
};

const classify = (ext: string): PreviewKind => {
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') return 'excel';
  if (ext === '.docx') return 'docx';
  if (ext === '.pptx') return 'pptx';
  if (ext === '.doc') return 'doc-legacy';
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  if (TEXT_LANG_BY_EXT[ext] || PLAIN_TEXT_EXTS.has(ext)) return 'text';
  return 'unsupported';
};

const formatSize = (bytes: number): string => {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatTime = (ms: number): string => (ms ? new Date(ms).toLocaleString() : '');

/** LRU 缓存条目：kind 决定 data 语义（dataUrl / base64 / text） */
interface CacheEntry {
  kind: PreviewKind;
  data: string;
  error?: string;
}

const LRU_CAPACITY = 5;

interface FilePreviewPaneProps {
  /** 围栏根（会话 cwd；IPC 与 tianlai-file:// 协议共用） */
  root: string;
  file: WorkspacePreviewFile;
  onClose: () => void;
}

const FilePreviewPane: React.FC<FilePreviewPaneProps> = ({ root, file, onClose }) => {
  const t = (k: string) => i18nService.t(k);
  const kind = classify(extOf(file.name));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<string | null>(null);
  // tianlai-file:// 协议围栏根已申明完成的 root（html iframe 须等它就绪再挂载）
  const [protocolRootReady, setProtocolRootReady] = useState<string | null>(null);
  const [refreshSeq, setRefreshSeq] = useState(0);
  const cacheRef = useRef<Map<string, CacheEntry>>(new Map());

  // HTML 走 tianlai-file:// 协议 iframe 自取（不经 base64 IPC——白名单无 .html，
  // 早期误把 html 算进 needsContent 导致 readFileBase64 拒绝、界面报「打开失败」）
  const needsContent = kind === 'image' || kind === 'excel'
    || kind === 'docx' || kind === 'pptx' || kind === 'markdown' || kind === 'text';
  // html 无 IPC 内容但有「刷新」（重挂 iframe 强制重载）
  const canRefresh = needsContent || kind === 'html';

  const load = useCallback(async () => {
    if (!needsContent) return;
    setLoading(true);
    setError(null);
    try {
      // LRU 命中：重排并直接复用（刷新走下方 bypass）
      const cache = cacheRef.current;
      const hit = cache.get(file.path);
      if (hit && hit.kind === kind) {
        cache.delete(file.path);
        cache.set(file.path, hit);
        setData(hit.data);
        setError(hit.error ?? null);
        setLoading(false);
        return;
      }
      let next: CacheEntry;
      if (kind === 'text' || kind === 'markdown') {
        const text = await workspaceService.readText(root, file.path);
        next = text === null
          ? { kind, data: '', error: i18nService.t('workspaceOpenFailed') }
          : { kind, data: text };
      } else {
        const binary = await workspaceService.readFileBase64(root, file.path);
        if (!binary) {
          next = { kind, data: '', error: i18nService.t('workspaceOpenFailed') };
        } else if (kind === 'image') {
          // 图片直接缓存完整 dataURL（mime 来自主进程白名单）
          next = { kind, data: `data:${binary.mime};base64,${binary.base64}` };
        } else {
          next = { kind, data: binary.base64 };
        }
      }
      cache.set(file.path, next);
      while (cache.size > LRU_CAPACITY) {
        cache.delete(cache.keys().next().value as string);
      }
      setData(next.data);
      setError(next.error ?? null);
    } finally {
      setLoading(false);
    }
  }, [file.path, kind, root, needsContent]);

  useEffect(() => {
    let cancelled = false;
    // 每次打开/切换文件都重申协议围栏根（含按会话切换后 root 变化的场景）。
    // setActiveRoot 是异步 IPC：必须等主进程确认后再放行 iframe——此前 fire-and-forget，
    // 首次打开 html 时 iframe 抢在围栏设置前发起请求 → 403，第二次点击才成功
    workspaceService.setActiveRoot(root).then(() => {
      if (!cancelled) setProtocolRootReady(root);
    });
    if (!needsContent) {
      setData(null);
      setError(null);
      return () => { cancelled = true; };
    }
    void load();
    return () => { cancelled = true; };
  }, [load, needsContent, root, file.path, refreshSeq]);

  // 刷新：绕过缓存强拉最新盘上内容（流式任务中小赖可能正在改文件）
  const handleRefresh = useCallback(() => {
    cacheRef.current.delete(file.path);
    setRefreshSeq((n) => n + 1);
  }, [file.path]);

  const handleOpenExternally = useCallback(async () => {
    await window.electron.shell.openPath(file.path);
  }, [file.path]);

  const handleShowInFolder = useCallback(async () => {
    await window.electron.shell.showItemInFolder(file.path);
  }, [file.path]);

  const metaParts = [
    formatSize(file.size),
    formatTime(file.mTime),
  ].filter(Boolean);

  const topBarButtonClass = 'inline-flex h-7 w-7 items-center justify-center rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover dark:hover:text-claude-darkText hover:text-claude-text';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 顶栏：文件信息 + 操作 + 关闭 */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b dark:border-claude-darkBorder border-claude-border px-3">
        <DocumentIcon className="h-4 w-4 shrink-0 text-claude-accent" />
        <span className="max-w-[320px] truncate text-sm font-medium dark:text-claude-darkText text-claude-text" title={file.path}>
          {file.name}
        </span>
        {metaParts.length > 0 && (
          <span className="shrink-0 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {metaParts.join(' · ')}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {canRefresh && (
            <button type="button" onClick={handleRefresh} aria-label={t('workspaceRefresh')} title={t('workspaceRefresh')} className={topBarButtonClass}>
              <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
          <button type="button" onClick={handleOpenExternally} aria-label={t('workspaceOpenExternally')} title={t('workspaceOpenExternally')} className={topBarButtonClass}>
            <ArrowTopRightOnSquareIcon className="h-4 w-4" />
          </button>
          <button type="button" onClick={handleShowInFolder} aria-label={t('workspaceShowInFolder')} title={t('workspaceShowInFolder')} className={topBarButtonClass}>
            <FolderIcon className="h-4 w-4" />
          </button>
          <button type="button" onClick={onClose} aria-label={t('close')} title={t('close')} className={topBarButtonClass}>
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 内容区 */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {loading ? (
          <div className="flex h-full items-center justify-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {t('workspaceLoading')}
          </div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6">
            <span className="text-sm text-red-500">{error}</span>
            <button
              type="button"
              onClick={() => { cacheRef.current.delete(file.path); void load(); }}
              className="rounded-lg border dark:border-claude-darkBorder border-claude-border px-3 py-1.5 text-xs dark:text-claude-darkText text-claude-text transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover"
            >
              {t('workspaceRetry')}
            </button>
          </div>
        ) : kind === 'image' && data ? (
          <div className="flex h-full items-center justify-center overflow-auto p-4">
            <img src={data} alt={file.name} className="max-h-full max-w-full object-contain" />
          </div>
        ) : kind === 'html' ? (
          protocolRootReady === root ? (
            <HtmlPreview filePath={file.path} refreshSeq={refreshSeq} />
          ) : (
            <div className="flex h-full items-center justify-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {t('workspaceLoading')}
            </div>
          )
        ) : kind === 'excel' && data ? (
          <ExcelPreview base64={data} isCsv={extOf(file.name) === '.csv'} />
        ) : kind === 'docx' && data ? (
          <DocxPreview base64={data} />
        ) : kind === 'pptx' && data ? (
          <PptxPreview base64={data} />
        ) : kind === 'markdown' && data ? (
          <div className="flex h-full min-h-0 flex-col">
            {data.length > MARKDOWN_RENDER_MAX_CHARS && (
              <div className="shrink-0 border-b dark:border-claude-darkBorder border-claude-border px-3 py-1 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">
                {t('workspaceTextTruncated').replace('{n}', String(MARKDOWN_RENDER_MAX_CHARS))}
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
              <MarkdownContent content={data.slice(0, MARKDOWN_RENDER_MAX_CHARS)} className="prose dark:prose-invert max-w-none" />
            </div>
          </div>
        ) : kind === 'text' && data ? (
          <div className="flex h-full min-h-0 flex-col">
            {data.length > TEXT_RENDER_MAX_CHARS && (
              <div className="shrink-0 border-b dark:border-claude-darkBorder border-claude-border px-3 py-1 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">
                {t('workspaceTextTruncated').replace('{n}', String(TEXT_RENDER_MAX_CHARS))}
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-auto px-2 py-2">
              {data.length <= TEXT_HIGHLIGHT_MAX_CHARS ? (
                <SyntaxHighlighter
                  language={TEXT_LANG_BY_EXT[extOf(file.name)] ?? 'plain'}
                  style={oneDark}
                  showLineNumbers
                  customStyle={{ margin: 0, background: 'transparent', fontSize: '12px' }}
                  codeTagProps={{ style: { fontSize: '12px' } }}
                >
                  {data}
                </SyntaxHighlighter>
              ) : (
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 dark:text-claude-darkText text-claude-text">
                  {data.slice(0, TEXT_RENDER_MAX_CHARS)}
                </pre>
              )}
            </div>
          </div>
        ) : (
          /* unsupported / doc-legacy / 空内容兜底 */
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            <PhotoIcon className="h-10 w-10 dark:text-claude-darkTextSecondary/50 text-claude-textSecondary/50" />
            <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {kind === 'doc-legacy' ? t('workspaceDocLegacy') : t('workspacePreviewUnsupported')}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleOpenExternally}
                className="rounded-lg bg-claude-accent px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-claude-accentHover"
              >
                {t('workspaceOpenExternally')}
              </button>
              <button
                type="button"
                onClick={handleShowInFolder}
                className="rounded-lg border dark:border-claude-darkBorder border-claude-border px-3 py-1.5 text-xs dark:text-claude-darkText text-claude-text transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover"
              >
                {t('workspaceShowInFolder')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default FilePreviewPane;
