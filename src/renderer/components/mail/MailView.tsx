import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  BookmarkIcon,
  Cog6ToothIcon,
  EnvelopeOpenIcon,
  StarIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import MailArchiveDialog from './MailArchiveDialog';
import WindowTitleBar from '../window/WindowTitleBar';
import type {
  MailFolder,
  MailMessageDetail,
  MailMessageSummary,
  MailState,
  MatterListItem,
} from '../../types/electron';

interface MailViewProps {
  isSidebarCollapsed?: boolean;
  /** 跨视图定位（matters 时间线邮件条目跳入）：切目录并打开该封 */
  locate?: { folder: string; uid: number } | null;
  /** 定位完成后回清（防止列表刷新重复打开） */
  onLocated?: () => void;
  /** 未配置引导跳账号及登录（邮箱账号/密码配置三十一轮归账号页统一管理） */
  onShowAccounts?: () => void;
}

/** 左栏「关注聚合」伪目录键：合并全部关注目录邮件（跨目录时间倒序，Message-ID 去重） */
const WATCHED_AGGREGATE = '__watched__';

const formatMailDate = (iso: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** 聚合视图合并：Message-ID 全局去重（Gmail 标签目录同封多见），时间倒序 */
const dedupeAndSort = (list: MailMessageSummary[]): MailMessageSummary[] => {
  const byKey = new Map<string, MailMessageSummary>();
  for (const m of list) {
    const key = m.messageId || `${m.folder}:${m.uid}`;
    if (!byKey.has(key)) byKey.set(key, m);
  }
  return [...byKey.values()].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
};

/** 目录显示名：IMAP 协议保留名 INBOX 本地化显示（其余目录名服务端原样下发；
 *  仅展示层映射，内部键（关注目录/缓存/归档 folder:uid）一律用原始名） */
const folderDisplayName = (name: string): string => (name === 'INBOX' ? i18nService.t('mailFolderInbox') : name);

/** HTML 消毒 + 链接新窗 + 远程图片默认拦（tracking pixel；按封放行走 data-mail-blocked-src） */
const sanitizeMailHtml = (html: string, allowRemoteImages: boolean): string => {
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  const container = document.createElement('div');
  container.innerHTML = clean;
  container.querySelectorAll('a[href]').forEach((a) => {
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });
  container.querySelectorAll('img[src]').forEach((img) => {
    const src = img.getAttribute('src') || '';
    if (src.startsWith('data:')) return;
    if (allowRemoteImages) return;
    img.removeAttribute('src');
    img.setAttribute('data-mail-blocked-src', src);
    img.setAttribute('style', `${img.getAttribute('style') || ''};min-height:1.25rem;display:inline-block;`);
  });
  return container.innerHTML;
};

/** 邮箱主视图（一期）：三栏客户端——左（关注聚合+目录树）/ 中（列表）/ 右（详情），
 *  设置收纳右上角 ⚙ 滑出抽屉（关注目录多选 + 定时提炼；账号/密码配置归账号及登录页）。 */
const MailView: React.FC<MailViewProps> = ({ isSidebarCollapsed, locate, onLocated, onShowAccounts }) => {
  const isMac = window.electron.platform === 'darwin';
  const [state, setState] = useState<MailState | null>(null);
  const [folders, setFolders] = useState<MailFolder[]>([]);
  const [selectedFolder, setSelectedFolder] = useState<string>(WATCHED_AGGREGATE);
  const [messages, setMessages] = useState<MailMessageSummary[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<MailMessageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showRemoteImages, setShowRemoteImages] = useState(false);
  const [attachmentToast, setAttachmentToast] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  /** 归档索引：`${folder}:${uid}` → matterId（徽标 / 同线程未归档清单 / 改挂回显） */
  const [archiveIndex, setArchiveIndex] = useState<Map<string, string>>(new Map());
  /** matterId → 事项名（徽标显示） */
  const [matterNames, setMatterNames] = useState<Map<string, string>>(new Map());
  const detailPanelRef = useRef<HTMLDivElement | null>(null);
  /** 已定位过的 key（防 markSeen/列表刷新触发重复打开） */
  const locatedRef = useRef<string | null>(null);

  const watchedFolders = state?.watchedFolders ?? ['INBOX'];
  const watchedKey = watchedFolders.join('|');

  const refreshState = useCallback(async () => {
    const result = await window.electron.mail.getState();
    if (result.success && result.state) setState(result.state);
  }, []);

  /** 刷新归档索引 + 事项名映射（挂载 / 归档操作后 / 列表拉取后（自动继承可能新增行）） */
  const refreshArchiveIndex = useCallback(async () => {
    const [idx, matters] = await Promise.all([
      window.electron.mail.getArchiveIndex(),
      window.electron.matter.list(),
    ]);
    if (idx.success && idx.entries) {
      const map = new Map<string, string>();
      for (const e of idx.entries) if (e.matterId) map.set(e.id, e.matterId);
      setArchiveIndex(map);
    }
    if (Array.isArray(matters)) {
      setMatterNames(new Map((matters as MatterListItem[]).map((m) => [m.id, m.name])));
    }
  }, []);

  // 初始：缓存目录先上屏，再拉远端目录列表
  useEffect(() => {
    void (async () => {
      await refreshState();
      void refreshArchiveIndex();
      const cached = await window.electron.mail.getCachedFolders();
      if (cached.success && cached.folders && cached.folders.length > 0) {
        setFolders(cached.folders);
      }
      const fresh = await window.electron.mail.listFolders();
      if (fresh.success && fresh.folders) {
        setFolders(fresh.folders);
      }
    })();
  }, [refreshState, refreshArchiveIndex]);

  // 选中目录变化：缓存秒显 → 网络增量刷新（聚合视图合并全部关注目录并去重）
  const loadMessages = useCallback(async (folder: string, watched: string[]) => {
    const paintCached = async () => {
      if (folder === WATCHED_AGGREGATE) {
        const merged: MailMessageSummary[] = [];
        for (const f of watched) {
          const r = await window.electron.mail.getCachedMessages(f);
          merged.push(...(r.messages ?? []));
        }
        setMessages(dedupeAndSort(merged));
      } else {
        const r = await window.electron.mail.getCachedMessages(folder);
        setMessages(r.messages ?? []);
      }
    };
    void paintCached();
    setListLoading(true);
    setListError(null);
    try {
      if (folder === WATCHED_AGGREGATE) {
        const merged: MailMessageSummary[] = [];
        for (const f of watched) {
          const r = await window.electron.mail.listMessages(f);
          merged.push(...(r.result?.messages ?? []));
        }
        setMessages(dedupeAndSort(merged));
      } else {
        const r = await window.electron.mail.listMessages(folder);
        setMessages(r.result?.messages ?? []);
      }
      // 主进程列表拉取中可能有线程自动继承落库，刷新徽标
      void refreshArchiveIndex();
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    } finally {
      setListLoading(false);
    }
  }, [refreshArchiveIndex]);

  useEffect(() => {
    if (!state?.configured) return;
    setDetail(null);
    setSelectedKey(null);
    setShowRemoteImages(false);
    // watchedKey 序列化依赖，避免 watchedFolders 数组引用变化触发重拉
    void loadMessages(selectedFolder, watchedFolders);
  }, [selectedFolder, watchedKey, state?.configured, loadMessages]);

  const openMessage = useCallback(async (m: MailMessageSummary) => {
    const key = `${m.folder}:${m.uid}`;
    setSelectedKey(key);
    setDetail(null);
    setDetailLoading(true);
    setShowRemoteImages(false);
    if (detailPanelRef.current) detailPanelRef.current.scrollTop = 0;
    const r = await window.electron.mail.getMessage(m.folder, m.uid);
    if (r.success && r.message) {
      setDetail(r.message);
      // 打开即标已读（IMAP \Seen）：无条件打标——列表快照的 seen 可能滞后于服务器
      // （用户在 Coremail 侧标回未读后缓存仍为已读会跳过打标）；UID STORE 幂等，重打
      // 无害。失败不更新本地未读样式（下次打开自然重试），不打断查看。
      window.electron.mail.markSeen(m.folder, [m.uid])
        .then(() => {
          setMessages((prev) => prev.map((x) => (
            x.folder === m.folder && x.uid === m.uid ? { ...x, seen: true } : x
          )));
        })
        .catch((error) => {
          console.warn('[MailView] markSeen failed:', error);
        });
    } else {
      setListError(r.error || i18nService.t('mailLoadFailed'));
    }
    setDetailLoading(false);
  }, []);

  // 跨视图定位（matters 时间线跳入）：先切目录（触发列表拉取），列表到位后打开该封
  useEffect(() => {
    if (!locate || !state?.configured) return;
    if (selectedFolder !== locate.folder) {
      setSelectedFolder(locate.folder);
      return;
    }
    const key = `${locate.folder}:${locate.uid}`;
    if (locatedRef.current === key) return;
    const m = messages.find((x) => x.folder === locate.folder && x.uid === locate.uid);
    if (m) {
      locatedRef.current = key;
      void openMessage(m);
      onLocated?.();
    }
  }, [locate, selectedFolder, messages, state?.configured, openMessage, onLocated]);

  // 新邮件到达（主进程 IDLE 推送 mail:newMail）：当前视图受影响 → 增量刷新列表
  useEffect(() => {
    const w = window as any;
    const unsub = w.electron?.ipcRenderer?.on('mail:newMail', (payload: { folder?: string }) => {
      const folder = typeof payload?.folder === 'string' ? payload.folder : '';
      if (!state?.configured || !folder) return;
      const affects = selectedFolder === folder
        || (selectedFolder === WATCHED_AGGREGATE && watchedFolders.includes(folder));
      if (affects) void loadMessages(selectedFolder, watchedFolders);
    });
    return () => { unsub?.(); };
    // watchedKey 序列化依赖（同 loadMessages effect），避免数组引用变化反复重订
  }, [selectedFolder, watchedKey, state?.configured, loadMessages, watchedFolders]);

  const handleSync = useCallback(async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = await window.electron.mail.sync();
      if (r.success) {
        if (r.folders) setFolders(r.folders);
        await refreshState();
        await loadMessages(selectedFolder, watchedFolders);
      } else {
        setListError(r.error || i18nService.t('mailLoadFailed'));
      }
    } finally {
      setSyncing(false);
    }
  }, [syncing, selectedFolder, watchedFolders, loadMessages, refreshState]);

  const closeDrawer = useCallback(async () => {
    setDrawerOpen(false);
    // 配置面板落盘后刷新状态（configured/账号可能变化；mailService 检测签名变更会自动重启桥）
    await refreshState();
  }, [refreshState]);

  const toggleWatched = useCallback(async (folderName: string) => {
    const current = state?.watchedFolders ?? ['INBOX'];
    const next = current.includes(folderName)
      ? current.filter((f) => f !== folderName)
      : [...current, folderName];
    const r = await window.electron.mail.setWatchedFolders(next);
    if (r.success && r.watchedFolders) {
      setState((prev) => (prev ? { ...prev, watchedFolders: r.watchedFolders ?? prev.watchedFolders } : prev));
    }
  }, [state?.watchedFolders]);

  /** 定时提炼设置（§4.3：开关 + 时刻，默认 21:00 关） */
  const changeAutoExtract = useCallback(async (enabled: boolean, hour: number) => {
    const r = await window.electron.mail.setAutoExtract(enabled, hour);
    if (r.success) {
      setState((prev) => (prev ? {
        ...prev,
        autoExtract: r.autoExtract ?? prev.autoExtract,
        extractHour: r.extractHour ?? prev.extractHour,
      } : prev));
    }
  }, []);

  const handleSaveAttachment = useCallback(async (filename: string) => {
    if (!detail) return;
    const r = await window.electron.mail.getAttachment(detail.folder, detail.uid, filename);
    if (!r.success || !r.attachment) {
      setAttachmentToast(r.error || i18nService.t('mailLoadFailed'));
    } else {
      const save = await window.electron.dialog.saveInlineFile({
        dataBase64: r.attachment.base64,
        fileName: filename,
      });
      setAttachmentToast(save.success
        ? i18nService.t('mailSaveSuccess')
        : save.error || i18nService.t('mailLoadFailed'));
    }
    window.setTimeout(() => setAttachmentToast(null), 3000);
  }, [detail]);

  /** 归档完成：关对话框 + 刷索引 + 轻提示 */
  const handleArchived = useCallback((count: number) => {
    setArchiveOpen(false);
    void refreshArchiveIndex();
    setAttachmentToast(`${i18nService.t('mailArchiveDone')} (${count})`);
    window.setTimeout(() => setAttachmentToast(null), 3000);
  }, [refreshArchiveIndex]);

  /** 摘除归档（保留行防线程继承回挂） */
  const handleDetach = useCallback(async () => {
    if (!detail) return;
    const r = await window.electron.mail.detach(detail.folder, detail.uid);
    if (r.success) {
      void refreshArchiveIndex();
      setAttachmentToast(i18nService.t('mailDetached'));
      window.setTimeout(() => setAttachmentToast(null), 3000);
    }
  }, [detail, refreshArchiveIndex]);

  const unreadCount = useMemo(() => messages.filter((m) => !m.seen).length, [messages]);
  const sanitizedHtml = useMemo(
    () => (detail?.html ? sanitizeMailHtml(detail.html, showRemoteImages) : null),
    [detail?.html, showRemoteImages],
  );
  const hasBlockedImages = Boolean(
    detail?.html && !showRemoteImages && sanitizedHtml?.includes('data-mail-blocked-src'),
  );

  // 归档态（二期）：本封归属事项 / 同线程未归档候选（「一并归档这串」）
  const detailArchivedMatterId = detail ? archiveIndex.get(`${detail.folder}:${detail.uid}`) ?? null : null;
  const threadCandidates = useMemo(() => {
    if (!detail?.threadKey) return [];
    const cur = `${detail.folder}:${detail.uid}`;
    return messages.filter((m) => (
      m.threadKey === detail.threadKey
      && `${m.folder}:${m.uid}` !== cur
      && !archiveIndex.has(`${m.folder}:${m.uid}`)
    ));
  }, [messages, detail?.threadKey, detail?.folder, detail?.uid, archiveIndex]);

  const folderDepth = (folder: MailFolder): number => {
    const delimiter = folder.delimiter || '/';
    return folder.name.split(delimiter).length - 1;
  };

  const folderButtonClass = (active: boolean): string =>
    `w-full flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition-colors ${
      active
        ? 'bg-claude-accent/10 text-claude-accent'
        : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover hover:text-claude-text dark:hover:text-claude-darkText'
    }`;

  return (
    <div className="relative flex-1 flex flex-col dark:bg-claude-darkBg bg-claude-bg h-full min-h-0">
      {/* 邮件 HTML 正文约束（第三方邮件常带定宽表格/大图，压进右栏防横向溢出） */}
      <style dangerouslySetInnerHTML={{ __html: '.mail-html-body img{max-width:100%;height:auto}.mail-html-body table{max-width:100%}.mail-html-body{overflow-wrap:anywhere}' }} />
      {/* 顶栏：标题 + 同步 + 设置（设置收纳右上角，点击滑出抽屉） */}
      <div className="draggable flex h-12 items-center justify-between px-4 border-b dark:border-claude-darkBorder border-claude-border shrink-0">
        <div className="flex items-center space-x-3 h-8 min-w-0">
          {isSidebarCollapsed && (
            <div className={`non-draggable flex items-center gap-1 ${isMac ? 'pl-[68px]' : ''}`}>
            </div>
          )}
          <h1 className="text-lg font-semibold dark:text-claude-darkText text-claude-text truncate">
            {i18nService.t('mailNavLabel')}
          </h1>
          {state?.account && (
            <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary truncate hidden md:inline">
              {state.account}
            </span>
          )}
        </div>
        <div className="non-draggable flex items-center gap-1">
          {state?.configured && (
            <button
              type="button"
              onClick={() => { void handleSync(); }}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover disabled:opacity-50 transition-colors"
            >
              <ArrowPathIcon className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? i18nService.t('mailSyncing') : i18nService.t('mailSync')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
            title={i18nService.t('mailSettings')}
          >
            <Cog6ToothIcon className="h-4 w-4" />
          </button>
          <WindowTitleBar inline />
        </div>
      </div>

      {/* 未配置引导态 */}
      {state && !state.configured ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center space-y-3 max-w-sm px-4">
            <EnvelopeOpenIcon className="h-10 w-10 mx-auto dark:text-claude-darkTextSecondary text-claude-textSecondary opacity-50" />
            <div className="text-sm font-medium dark:text-claude-darkText text-claude-text">
              {i18nService.t('mailNotConfigured')}
            </div>
            <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('mailNotConfiguredHint')}
            </div>
            {/* 三十一轮：未配置主按钮改跳账号及登录（邮箱账号/密码统一在账号页配置），
                未下发回调时回退开设置抽屉 */}
            <button
              type="button"
              onClick={() => { if (onShowAccounts) onShowAccounts(); else setDrawerOpen(true); }}
              className="px-3 py-1.5 text-xs font-medium rounded-xl bg-claude-accent text-white hover:opacity-90 transition-opacity"
            >
              {i18nService.t('mailGoAccounts')}
            </button>
          </div>
        </div>
      ) : !state ? (
        <div className="flex-1 flex items-center justify-center text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {i18nService.t('loading')}...
        </div>
      ) : (
        <div className="flex flex-1 min-h-0">
          {/* 左栏：关注聚合 + 全部目录 */}
          <aside className="w-56 shrink-0 border-r dark:border-claude-darkBorder border-claude-border overflow-y-auto p-2 space-y-0.5">
            <button
              type="button"
              onClick={() => setSelectedFolder(WATCHED_AGGREGATE)}
              className={folderButtonClass(selectedFolder === WATCHED_AGGREGATE)}
            >
              <StarIcon className="h-3.5 w-3.5 shrink-0" />
              <span className="flex-1 text-left truncate">{i18nService.t('mailWatchedAggregated')}</span>
              {unreadCount > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-claude-accent text-white shrink-0">
                  {unreadCount}
                </span>
              )}
            </button>
            <div className="pt-2 px-2 pb-1 text-[11px] font-medium dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
              {i18nService.t('mailAllFolders')}
            </div>
            {folders.map((folder) => {
              const isWatched = watchedFolders.includes(folder.name);
              return (
                <button
                  key={folder.name}
                  type="button"
                  onClick={() => setSelectedFolder(folder.name)}
                  style={{ paddingLeft: `${8 + folderDepth(folder) * 12}px` }}
                  className={`group ${folderButtonClass(selectedFolder === folder.name)}`}
                  title={folderDisplayName(folder.name)}
                >
                  <span
                    className={`h-3.5 w-3.5 shrink-0 inline-flex items-center justify-center ${
                      isWatched ? 'text-claude-accent' : 'opacity-0 group-hover:opacity-40'
                    }`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleWatched(folder.name);
                    }}
                  >
                    <StarIcon className="h-3 w-3" />
                  </span>
                  <span className="flex-1 text-left truncate">{folderDisplayName(folder.name)}</span>
                  {isWatched && (
                    <span className="h-1.5 w-1.5 rounded-full bg-claude-accent/60 shrink-0" />
                  )}
                </button>
              );
            })}
          </aside>

          {/* 中栏：邮件列表 */}
          <div className="w-[320px] shrink-0 border-r dark:border-claude-darkBorder border-claude-border flex flex-col min-h-0">
            <div className="px-3 py-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary flex items-center justify-between shrink-0">
              <span className="truncate">
                {selectedFolder === WATCHED_AGGREGATE
                  ? i18nService.t('mailWatchedAggregated')
                  : folderDisplayName(selectedFolder)}
              </span>
              {listLoading && <ArrowPathIcon className="h-3 w-3 animate-spin shrink-0" />}
            </div>
            {listError && (
              <div className="mx-2 mb-1 px-2 py-1.5 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 text-[11px] flex items-center justify-between gap-2">
                <span className="truncate" title={listError}>{listError}</span>
                <button
                  type="button"
                  onClick={() => { setListError(null); void loadMessages(selectedFolder, watchedFolders); }}
                  className="shrink-0 underline underline-offset-2"
                >
                  {i18nService.t('mailRetry')}
                </button>
              </div>
            )}
            <div className="flex-1 overflow-y-auto px-1.5 pb-2 space-y-0.5">
              {messages.length === 0 && !listLoading && (
                <div className="px-3 py-6 text-center text-xs dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
                  {i18nService.t('mailEmpty')}
                </div>
              )}
              {messages.map((m) => {
                const key = `${m.folder}:${m.uid}`;
                const isSelected = key === selectedKey;
                const isArchived = archiveIndex.has(key);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => { void openMessage(m); }}
                    className={`w-full text-left rounded-lg px-2.5 py-2 transition-colors ${
                      isSelected
                        ? 'bg-claude-accent/10'
                        : 'hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`text-xs truncate ${
                          m.seen
                            ? 'dark:text-claude-darkTextSecondary text-claude-textSecondary'
                            : 'font-semibold dark:text-claude-darkText text-claude-text'
                        }`}
                      >
                        {isArchived && <BookmarkIcon className="h-3 w-3 inline-block mr-1 -mt-0.5 text-claude-accent" />}
                        {m.subject || i18nService.t('mailNoSubject')}
                      </span>
                      <span className="text-[10px] dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70 shrink-0">
                        {formatMailDate(m.date)}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary truncate">
                      {m.from}
                    </div>
                    {selectedFolder === WATCHED_AGGREGATE && (
                      <div className="mt-0.5 text-[10px] dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60 truncate">
                        {folderDisplayName(m.folder)}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 右栏：详情（消毒 HTML / 纯文本，远程图片默认拦，附件另存） */}
          <section className="flex-1 min-w-0 flex flex-col min-h-0">
            {attachmentToast && (
              <div className="absolute top-14 right-4 z-20 px-3 py-1.5 rounded-lg bg-claude-surface dark:bg-claude-darkSurface border dark:border-claude-darkBorder border-claude-border shadow-lg text-xs dark:text-claude-darkText text-claude-text">
                {attachmentToast}
              </div>
            )}
            {detailLoading && (
              <div className="flex-1 flex items-center justify-center text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                {i18nService.t('loading')}...
              </div>
            )}
            {!detailLoading && !detail && (
              <div className="flex-1 flex items-center justify-center text-xs dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
                <EnvelopeOpenIcon className="h-8 w-8 opacity-40" />
              </div>
            )}
            {!detailLoading && detail && (
              <>
                <div className="px-5 pt-4 pb-3 border-b dark:border-claude-darkBorder/60 border-claude-border/60 shrink-0">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-sm font-semibold dark:text-claude-darkText text-claude-text break-words">
                      {detail.subject || i18nService.t('mailNoSubject')}
                    </h2>
                    {/* 归档徽标（已归档：点击改挂 / ✕ 摘除）或 [归入事项] 入口 */}
                    {detailArchivedMatterId ? (
                      <span
                        className="shrink-0 inline-flex items-center gap-1 max-w-[45%] px-2 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent"
                        title={i18nService.t('mailArchiveChipHint')}
                      >
                        <BookmarkIcon className="h-3 w-3 shrink-0" />
                        <button
                          type="button"
                          onClick={() => setArchiveOpen(true)}
                          className="text-[11px] truncate hover:underline underline-offset-2"
                        >
                          {matterNames.get(detailArchivedMatterId) || '...'}
                        </button>
                        <button
                          type="button"
                          onClick={() => { void handleDetach(); }}
                          className="shrink-0 opacity-60 hover:opacity-100"
                          title={i18nService.t('mailDetached')}
                        >
                          <XMarkIcon className="h-3 w-3" />
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setArchiveOpen(true)}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 text-[11px] rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                      >
                        <BookmarkIcon className="h-3 w-3" />
                        {i18nService.t('mailArchiveToMatter')}
                      </button>
                    )}
                  </div>
                  <div className="mt-2 space-y-0.5 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    <div className="truncate"><span className="opacity-60">{i18nService.t('emailAddress')}:</span> {detail.from}</div>
                    <div className="truncate"><span className="opacity-60">To:</span> {detail.to}</div>
                    {detail.cc && <div className="truncate"><span className="opacity-60">Cc:</span> {detail.cc}</div>}
                    <div>{detail.date ? new Date(detail.date).toLocaleString() : ''}</div>
                  </div>
                  {hasBlockedImages && (
                    <button
                      type="button"
                      onClick={() => setShowRemoteImages(true)}
                      className="mt-2 px-2.5 py-1 text-[11px] rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                    >
                      {i18nService.t('mailShowRemoteImages')}
                    </button>
                  )}
                </div>
                <div ref={detailPanelRef} className="flex-1 overflow-y-auto p-4 min-h-0">
                  {sanitizedHtml ? (
                    <div
                      className="mail-html-body rounded-lg bg-white text-black p-4 text-sm leading-relaxed shadow-sm"
                      dangerouslySetInnerHTML={{ __html: sanitizedHtml }}
                    />
                  ) : detail.text ? (
                    <pre className="whitespace-pre-wrap break-words text-xs dark:text-claude-darkText text-claude-text font-sans">
                      {detail.text}
                    </pre>
                  ) : (
                    <div className="text-xs dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
                      {i18nService.t('mailNoHtmlBody')}
                    </div>
                  )}
                </div>
                {detail.attachments.length > 0 && (
                  <div className="px-5 py-3 border-t dark:border-claude-darkBorder/60 border-claude-border/60 shrink-0 space-y-1.5">
                    <div className="text-[11px] font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary">
                      {i18nService.t('mailAttachments')} ({detail.attachments.length})
                    </div>
                    {detail.attachments.map((a) => (
                      <button
                        key={`${a.filename}-${a.size}`}
                        type="button"
                        onClick={() => { void handleSaveAttachment(a.filename); }}
                        className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                      >
                        <ArrowDownTrayIcon className="h-3.5 w-3.5 shrink-0 opacity-60" />
                        <span className="flex-1 truncate text-xs dark:text-claude-darkText text-claude-text">{a.filename}</span>
                        <span className="text-[10px] dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70 shrink-0">
                          {a.size > 1024 * 1024 ? `${(a.size / 1024 / 1024).toFixed(1)}M` : `${Math.max(1, Math.round(a.size / 1024))}K`}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {/* 归入事项对话框（手工归档/改挂，§4.2） */}
      {archiveOpen && detail && (
        <MailArchiveDialog
          detail={detail}
          threadCandidates={threadCandidates}
          onClose={() => setArchiveOpen(false)}
          onArchived={handleArchived}
        />
      )}

      {/* 设置抽屉：关注目录多选 + 定时提炼（邮箱账号/密码配置移账号及登录页，三十一轮） */}
      {drawerOpen && (
        <div className="absolute inset-0 z-30 flex justify-end">
          <div className="absolute inset-0 bg-black/30" onClick={() => { void closeDrawer(); }} />
          <div className="relative w-[440px] max-w-full h-full dark:bg-claude-darkBg bg-claude-bg border-l dark:border-claude-darkBorder border-claude-border shadow-2xl flex flex-col">
            <div className="flex items-center justify-between px-4 h-12 border-b dark:border-claude-darkBorder border-claude-border shrink-0">
              <h3 className="text-sm font-medium dark:text-claude-darkText text-claude-text">
                {i18nService.t('mailSettings')}
              </h3>
              <button
                type="button"
                onClick={() => { void closeDrawer(); }}
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              <div className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface/30 bg-claude-surface/30 p-4">
                <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
                  {i18nService.t('mailWatchedFolders')}
                </h4>
                <p className="text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                  {i18nService.t('mailWatchedHint')}
                </p>
                <div className="space-y-0.5 max-h-56 overflow-y-auto">
                  {folders.map((folder) => {
                    const checked = watchedFolders.includes(folder.name);
                    return (
                      <label
                        key={folder.name}
                        className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover cursor-pointer"
                        title={folder.name}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => { void toggleWatched(folder.name); }}
                          className="h-3.5 w-3.5 text-claude-accent rounded"
                        />
                        <span className="truncate text-xs dark:text-claude-darkText text-claude-text">{folderDisplayName(folder.name)}</span>
                      </label>
                    );
                  })}
                  {folders.length === 0 && (
                    <div className="px-2 py-2 text-[11px] dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
                      {i18nService.t('mailEmpty')}
                    </div>
                  )}
                </div>
                {/* 合规知情（§4.6）：邮件正文出本机的边界 = 所配 LLM 端点 */}
                <p className="text-[10px] leading-relaxed dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                  {i18nService.t('mailLlmPrivacyHint')}
                </p>
              </div>
              {/* 定时批量提炼（§4.3）：开关 + 时刻，默认关 */}
              <div className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface/30 bg-claude-surface/30 p-4">
                <h4 className="text-sm font-medium dark:text-claude-darkText text-claude-text mb-1">
                  {i18nService.t('mailAutoExtract')}
                </h4>
                <p className="text-[11px] leading-relaxed dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
                  {i18nService.t('mailAutoExtractHint')}
                </p>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={state?.autoExtract ?? false}
                      onChange={(e) => { void changeAutoExtract(e.target.checked, state?.extractHour ?? 21); }}
                      className="h-3.5 w-3.5 text-claude-accent rounded"
                    />
                    <span className="text-xs dark:text-claude-darkText text-claude-text">{i18nService.t('mailAutoExtractToggle')}</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">{i18nService.t('mailExtractAt')}</span>
                    <select
                      value={state?.extractHour ?? 21}
                      disabled={!state?.autoExtract}
                      onChange={(e) => { void changeAutoExtract(state?.autoExtract ?? false, Number(e.target.value)); }}
                      className="px-1.5 py-1 text-xs rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkBg bg-claude-bg dark:text-claude-darkText text-claude-text disabled:opacity-50"
                    >
                      {Array.from({ length: 24 }, (_, h) => (
                        <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MailView;
