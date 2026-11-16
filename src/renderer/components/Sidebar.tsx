import React, { useEffect, useRef, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { RootState } from '../store';
import { removeFromQueue, clearQueuedTasks } from '../store/slices/coworkSlice';
import { i18nService } from '../services/i18n';
import ConnectorIcon from './icons/ConnectorIcon';
import PuzzleIcon from './icons/PuzzleIcon';
import SidebarToggleIcon from './icons/SidebarToggleIcon';
import {
  ArrowDownTrayIcon,
  ArrowRightStartOnRectangleIcon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  Cog6ToothIcon,
  EllipsisHorizontalIcon,
  EnvelopeIcon,
  MicrophoneIcon,
  QuestionMarkCircleIcon,
  QueueListIcon,
  Squares2X2Icon,
  TrashIcon,
  UserCircleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { exportLogsAndReveal } from '../services/logs';

/**
 * 侧边栏（单任务"小赖"模式精简版）：
 * 导航保留 小赖 / 时间线 / 事项 / 内部任务（统一任务执行查看，定时任务上方）/ 定时任务 / 更多（技能、MCP 折叠在"更多"内，默认收起），
 * 底部为独立背景的账号区：头像+登录名（点击弹账号菜单）/ 设置。
 * 折叠态为图标栏（w-14，非整体隐藏）：主导航大图标直达 + 底部设置在上、头像在下。
 * 账号菜单（三十一轮）在头像上方弹出：登录名 / 横线 / 账号及登录、设置 / 横线 /
 * 帮助（hover 右侧展开子菜单：帮助中心、导出日志）/ 横线 / 退出登录。
 */

interface SidebarProps {
  onShowSettings: () => void;
  activeView: 'cowork' | 'skills' | 'mcp' | 'timeline' | 'matters' | 'scheduledTasks' | 'internalTasks' | 'mail' | 'settings' | 'accounts' | 'help';
  onShowXiaolai: () => void;
  onShowSkills: () => void;
  onShowMcp: () => void;
  onShowTimeline: () => void;
  onShowMatters: () => void;
  onShowScheduledTasks: () => void;
  /** 内部任务中心（统一任务执行查看，定时任务上方） */
  onShowInternalTasks: () => void;
  onShowMail: () => void;
  /** 头像菜单 → 账号及登录（统一登录管理主视图） */
  onShowAccounts: () => void;
  /** 头像菜单 → 帮助 → 帮助中心（整页帮助手册视图） */
  onShowHelp: () => void;
  /** 当前登录展示名（全名优先，如 "zhangsan(张三)"；未登录为 null） */
  loginUser: string | null;
  /** 退出登录 */
  onLogout: () => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
}

/** 导出日志并 toast 结果（App 监听 app:showToast；取消保存静默） */
const exportLogsToast = (): void => {
  void exportLogsAndReveal().then((outcome) => {
    if (!outcome.canceled && outcome.message) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: outcome.message }));
    }
  });
};

// 头像字符：优先取中文名首字（如 "zhangsan(张三)" → 张），无中文则取首字母大写
const avatarChar = (name: string): string => {
  const cn = name.match(/[\u4e00-\u9fa5]/);
  if (cn) return cn[0];
  const c = name.trim().charAt(0);
  return /[a-zA-Z]/.test(c) ? c.toUpperCase() : c;
};

const Sidebar: React.FC<SidebarProps> = ({
  onShowSettings,
  activeView,
  onShowXiaolai,
  onShowSkills,
  onShowMcp,
  onShowTimeline,
  onShowMatters,
  onShowScheduledTasks,
  onShowInternalTasks,
  onShowMail,
  onShowAccounts,
  onShowHelp,
  loginUser,
  onLogout,
  isCollapsed,
  onToggleCollapse,
}) => {
  const isMac = window.electron.platform === 'darwin';
  // "更多"分组默认收起；当前视图是分组内页面时自动展开，保证激活项可见
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const dispatch = useDispatch();
  // 任务队列（语音模式入队/执行的任务）：执行中置顶，过滤已完成
  const taskQueue = useSelector((state: RootState) => state.cowork.taskQueue);
  const visibleTasks = taskQueue
    .filter(task => task.status !== 'completed')
    .sort((a, b) => {
      const order: Record<string, number> = { processing: 0, pending: 1, paused: 2 };
      return (order[a.status] ?? 3) - (order[b.status] ?? 3) || a.createdAt - b.createdAt;
    });

  useEffect(() => {
    if (activeView === 'skills' || activeView === 'mcp') {
      setIsMoreOpen(true);
    }
  }, [activeView]);

  // 任务状态徽标：执行中绿点呼吸 / 排队灰点 / 暂停黄点
  const taskStatusDot = (status: string): string =>
    status === 'processing'
      ? 'mt-1 h-1.5 w-1.5 rounded-full bg-claude-intelligent animate-pulse shrink-0'
      : status === 'paused'
        ? 'mt-1 h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0'
        : 'mt-1 h-1.5 w-1.5 rounded-full bg-claude-textSecondary/40 dark:bg-claude-darkTextSecondary/40 shrink-0';
  const taskStatusLabel = (status: string): string =>
    status === 'processing'
      ? i18nService.t('taskStatusExecuting')
      : status === 'paused'
        ? i18nService.t('taskStatusPaused')
        : i18nService.t('taskStatusQueued');

  const navButtonClass = (active: boolean): string =>
    `w-full inline-flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
      active
        ? 'bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20'
        : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-text dark:hover:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
    }`;

  // 折叠态（图标栏）导航按钮：居中大图标，名称走 title 提示
  const railButtonClass = (active: boolean): string =>
    `w-full inline-flex items-center justify-center rounded-lg py-2.5 transition-colors ${
      active
        ? 'bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20'
        : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-text dark:hover:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
    }`;

  // 账号菜单行：当前视图对应项高亮（账号及登录/设置/帮助中心），其余悬停浮起
  const accountMenuRowClass = (active: boolean): string =>
    active
      ? 'bg-claude-accent/10 text-claude-accent'
      : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-text dark:hover:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover';

  // 账号菜单：点击底部头像在其**上方**弹出的小面板（登录名 / 账号及登录、设置 / 帮助 /
  // 退出登录）。面板用 fixed 定位（按头像包围盒实时计算），不受侧边栏 overflow-hidden 裁剪
  const avatarRef = useRef<HTMLButtonElement | null>(null);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [accountMenuPos, setAccountMenuPos] = useState({ left: 0, bottom: 0 });
  const openAccountMenu = () => {
    const rect = avatarRef.current?.getBoundingClientRect();
    if (rect) {
      setAccountMenuPos({ left: rect.left, bottom: window.innerHeight - rect.top + 8 });
    }
    setAccountMenuOpen(true);
  };

  // 账号菜单「帮助」行 hover 右侧子菜单（帮助中心 / 导出日志）：照折叠态「更多」flyout
  // 模式——弹层挂在行同一 wrapper 下，鼠标离开整组才收起，左边距 0 间隙防平移闪断
  const helpRowRef = useRef<HTMLDivElement | null>(null);
  const [helpFlyoutOpen, setHelpFlyoutOpen] = useState(false);
  const [helpFlyoutPos, setHelpFlyoutPos] = useState({ left: 0, top: 0 });
  const openHelpFlyout = () => {
    const rect = helpRowRef.current?.getBoundingClientRect();
    if (rect) {
      // 贴行右缘展开；top 钳制视口防两行子菜单溢出底部
      setHelpFlyoutPos({
        left: rect.right,
        top: Math.max(8, Math.min(rect.top, window.innerHeight - 96)),
      });
    }
    setHelpFlyoutOpen(true);
  };

  // 折叠态「更多」hover 弹层：鼠标移入三个点按钮，在其右侧展开技能 / MCP 选项；
  // 弹层挂在按钮同一 wrapper 下（fixed 仅脱流，事件仍属 wrapper），鼠标离开整组才收起，
  // 左边距 0 间隙保证从按钮平移到弹层不闪断
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const [moreFlyoutOpen, setMoreFlyoutOpen] = useState(false);
  const [moreFlyoutPos, setMoreFlyoutPos] = useState({ left: 0, top: 0 });
  const openMoreFlyout = () => {
    const rect = moreRef.current?.getBoundingClientRect();
    if (rect) {
      setMoreFlyoutPos({ left: rect.right, top: Math.max(rect.top - 6, 8) });
    }
    setMoreFlyoutOpen(true);
  };

  return (
    <>
    <aside
      className={`shrink-0 dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted flex flex-col sidebar-transition overflow-hidden ${
        isCollapsed ? 'w-14' : 'w-60'
      }`}
    >
      <div className="pt-3 pb-3 flex-1 flex flex-col min-h-0">
        {isCollapsed ? (
          <>
            {/* 折叠态（图标栏）：不再整体隐藏，顶部展开按钮 + 主导航大图标直达（含"更多"组内的技能/MCP），
                名称走 title 提示；Mac 下顶部下移避开红绿灯 */}
            <div className={`draggable sidebar-header-drag h-8 flex items-center justify-center ${isMac ? 'mt-6' : ''}`}>
              <button
                type="button"
                onClick={onToggleCollapse}
                title={`${i18nService.t('expand')} · 天籁`}
                className="non-draggable h-8 w-8 inline-flex items-center justify-center rounded-lg hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                aria-label={i18nService.t('expand')}
              >
                <img src="logo.png" alt="天籁" className="h-7 w-7 rounded-md select-none" />
              </button>
            </div>
            <div className="mt-2 space-y-1 px-2">
              <button
                type="button"
                onClick={onShowXiaolai}
                title="小赖"
                aria-label="小赖"
                className={railButtonClass(activeView === 'cowork')}
              >
                <img src="小赖-圆形-透明背景-48.png" alt="小赖" className="h-5 w-5 select-none" />
              </button>
              <button
                type="button"
                onClick={onShowMatters}
                title={i18nService.t('voiceMatters')}
                aria-label={i18nService.t('voiceMatters')}
                className={railButtonClass(activeView === 'matters')}
              >
                <Squares2X2Icon className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={onShowTimeline}
                title={i18nService.t('voiceTimeline')}
                aria-label={i18nService.t('voiceTimeline')}
                className={railButtonClass(activeView === 'timeline')}
              >
                <MicrophoneIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={onShowMail}
                title={i18nService.t('mailNavLabel')}
                aria-label={i18nService.t('mailNavLabel')}
                className={railButtonClass(activeView === 'mail')}
              >
                <EnvelopeIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={onShowInternalTasks}
                title={i18nService.t('internalTasksTitle')}
                aria-label={i18nService.t('internalTasksTitle')}
                className={railButtonClass(activeView === 'internalTasks')}
              >
                <QueueListIcon className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={onShowScheduledTasks}
                title={i18nService.t('scheduledTasks')}
                aria-label={i18nService.t('scheduledTasks')}
                className={railButtonClass(activeView === 'scheduledTasks')}
              >
                <ClockIcon className="h-5 w-5" />
              </button>
              {/* 更多（三个点）：hover 右侧弹层选技能 / CLI / MCP */}
              <div
                onMouseEnter={openMoreFlyout}
                onMouseLeave={() => setMoreFlyoutOpen(false)}
              >
                <button
                  type="button"
                  ref={moreRef}
                  title={i18nService.t('more')}
                  aria-label={i18nService.t('more')}
                  aria-expanded={moreFlyoutOpen}
                  className={railButtonClass(activeView === 'skills' || activeView === 'mcp')}
                >
                  <EllipsisHorizontalIcon className="h-5 w-5" />
                </button>
                {moreFlyoutOpen && (
                  <div
                    className="fixed z-50 w-36 rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface shadow-lg py-1.5"
                    style={{ left: moreFlyoutPos.left, top: moreFlyoutPos.top }}
                  >
                    <button
                      type="button"
                      onClick={() => { setMoreFlyoutOpen(false); onShowSkills(); }}
                      className={`mx-1 ${navButtonClass(activeView === 'skills')}`}
                    >
                      <PuzzleIcon className="h-4 w-4" />
                      {i18nService.t('skills')}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setMoreFlyoutOpen(false); onShowMcp(); }}
                      className={`mx-1 ${navButtonClass(activeView === 'mcp')}`}
                    >
                      <ConnectorIcon className="h-4 w-4" />
                      {i18nService.t('mcpServers')}
                    </button>
                  </div>
                )}
              </div>
            </div>
            {/* 占位：任务队列等仅在展开态展示，折叠态用空隙把底部账号区顶到底 */}
            <div className="flex-1" />
          </>
        ) : (
        <>
        <div className="draggable sidebar-header-drag h-8 flex items-center justify-between px-3">
          {/* 品牌区：logo + 天籁 + 更新徽标（三十五轮）；Mac 下整体右移避开红绿灯 */}
          <div className={`flex items-center gap-2 min-w-0 ${isMac ? 'pl-[68px]' : ''}`}>
            <img src="logo.png" alt="天籁" className="h-7 w-7 rounded-md select-none shrink-0" />
            <span className="text-sm font-semibold dark:text-claude-darkText text-claude-text shrink-0">
              天籁
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleCollapse}
            className="non-draggable h-8 w-8 inline-flex items-center justify-center rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
            aria-label={isCollapsed ? i18nService.t('expand') : i18nService.t('collapse')}
          >
            <SidebarToggleIcon className="h-4 w-4" isCollapsed={isCollapsed} />
          </button>
        </div>

        <div className="mt-2 space-y-1 px-3">
          <button
            type="button"
            onClick={onShowXiaolai}
            className={navButtonClass(activeView === 'cowork')}
          >
            <img src="小赖-圆形-透明背景-48.png" alt="小赖" className="h-5 w-5 select-none shrink-0" />
            小赖
          </button>
          <button
            type="button"
            onClick={onShowMatters}
            className={navButtonClass(activeView === 'matters')}
          >
            <Squares2X2Icon className="h-4 w-4" />
            {i18nService.t('voiceMatters')}
          </button>
          <button
            type="button"
            onClick={onShowTimeline}
            className={navButtonClass(activeView === 'timeline')}
          >
            <MicrophoneIcon className="h-4 w-4" />
            {i18nService.t('voiceTimeline')}
          </button>
          <button
            type="button"
            onClick={onShowMail}
            className={navButtonClass(activeView === 'mail')}
          >
            <EnvelopeIcon className="h-4 w-4" />
            {i18nService.t('mailNavLabel')}
          </button>
          <button
            type="button"
            onClick={onShowInternalTasks}
            className={navButtonClass(activeView === 'internalTasks')}
          >
            <QueueListIcon className="h-4 w-4" />
            {i18nService.t('internalTasksTitle')}
          </button>
          <button
            type="button"
            onClick={onShowScheduledTasks}
            className={navButtonClass(activeView === 'scheduledTasks')}
          >
            <ClockIcon className="h-4 w-4" />
            {i18nService.t('scheduledTasks')}
          </button>
          <button
            type="button"
            onClick={() => setIsMoreOpen((prev) => !prev)}
            aria-expanded={isMoreOpen}
            className={navButtonClass(false)}
          >
            <span className="flex-1 inline-flex items-center gap-2">
              <EllipsisHorizontalIcon className="h-4 w-4" />
              {i18nService.t('more')}
            </span>
            <ChevronDownIcon
              className={`h-3.5 w-3.5 shrink-0 transition-transform ${isMoreOpen ? 'rotate-180' : ''}`}
            />
          </button>
          {isMoreOpen && (
            <div className="ml-4 space-y-1">
              <button
                type="button"
                onClick={onShowSkills}
                className={navButtonClass(activeView === 'skills')}
              >
                <PuzzleIcon className="h-4 w-4" />
                {i18nService.t('skills')}
              </button>
              <button
                type="button"
                onClick={onShowMcp}
                className={navButtonClass(activeView === 'mcp')}
              >
                <ConnectorIcon className="h-4 w-4" />
                {i18nService.t('mcpServers')}
              </button>
            </div>
          )}
        </div>

        {/* 任务队列：横线与导航隔开，展示执行中 + 排队任务（单项删除 / 一键清空，执行中不可删） */}
        <div className="mx-3 mt-3 border-t dark:border-claude-darkBorder border-claude-border" />
        <section className="mt-2 px-3 flex-1 min-h-0 flex flex-col">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('taskQueueTitle')}
            </span>
            {visibleTasks.some(task => task.status !== 'processing') && (
              <button
                type="button"
                onClick={() => dispatch(clearQueuedTasks())}
                title={i18nService.t('taskQueueClear')}
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-red-500 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors"
              >
                <TrashIcon className="h-3 w-3" />
                {i18nService.t('taskQueueClear')}
              </button>
            )}
          </div>
          <div className="mt-1 flex-1 min-h-0 overflow-y-auto space-y-0.5">
            {visibleTasks.length === 0 ? (
              <div className="px-1 py-1.5 text-xs dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
                {i18nService.t('taskQueueEmpty')}
              </div>
            ) : (
              visibleTasks.map(task => (
                <div
                  key={task.id}
                  className="group flex items-start gap-1.5 rounded-lg px-1.5 py-1.5 hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                >
                  <span className={taskStatusDot(task.status)} />
                  <div className="flex-1 min-w-0">
                    <div
                      className="text-xs leading-4 line-clamp-2 break-words dark:text-claude-darkText text-claude-text"
                      title={task.content}
                    >
                      {task.content}
                    </div>
                    <div className="mt-0.5 text-[10px] dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                      {taskStatusLabel(task.status)}
                    </div>
                  </div>
                  {task.status !== 'processing' && (
                    <button
                      type="button"
                      onClick={() => dispatch(removeFromQueue(task.id))}
                      title={i18nService.t('taskQueueRemove')}
                      className="shrink-0 h-5 w-5 inline-flex items-center justify-center rounded opacity-0 group-hover:opacity-100 dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-red-500 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors"
                    >
                      <XMarkIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </section>
        </>
        )}
      </div>

      {/* 底部账号区：展开 = 头像+登录名（点击弹账号菜单）+ 设置，独立背景块；折叠 = 设置在上、
          头像在下，背景与栏体一致（surfaceMuted）；登出按钮移入账号菜单 */}
      <div
        className={`border-t dark:border-claude-darkBorder border-claude-border ${
          isCollapsed
            ? 'dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted flex flex-col items-center gap-1 px-2 py-2.5'
            : 'dark:bg-claude-darkSurface bg-claude-surface flex items-center gap-1 px-4 py-2.5'
        }`}
      >
        {isCollapsed ? (
          <>
            <button
              type="button"
              onClick={() => onShowSettings()}
              title={i18nService.t('settings')}
              aria-label={i18nService.t('settings')}
              className={`h-7 w-7 inline-flex items-center justify-center rounded-lg transition-colors ${
                activeView === 'settings'
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-text dark:hover:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
              }`}
            >
              <Cog6ToothIcon className="h-4 w-4" />
            </button>
            {loginUser && (
              <button
                type="button"
                ref={avatarRef}
                onClick={openAccountMenu}
                title={loginUser}
                aria-label={loginUser}
                className="rounded-full hover:ring-2 hover:ring-claude-accent/40 transition-all"
              >
                <div className="h-7 w-7 rounded-full bg-claude-accent text-white flex items-center justify-center text-xs font-semibold select-none">
                  {avatarChar(loginUser)}
                </div>
              </button>
            )}
          </>
        ) : (
          <>
            {loginUser ? (
              <button
                type="button"
                ref={avatarRef}
                onClick={openAccountMenu}
                title={loginUser}
                className="flex-1 min-w-0 flex items-center gap-2.5 rounded-lg px-1 py-1 -mx-1 text-left hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
              >
                <div className="h-7 w-7 rounded-full bg-claude-accent text-white flex items-center justify-center text-xs font-semibold shrink-0 select-none">
                  {avatarChar(loginUser)}
                </div>
                <span className="min-w-0 text-sm font-medium dark:text-claude-darkText text-claude-text truncate">
                  {loginUser}
                </span>
              </button>
            ) : (
              <div className="flex-1" />
            )}
            <button
              type="button"
              onClick={() => onShowSettings()}
              title={i18nService.t('settings')}
              aria-label={i18nService.t('settings')}
              className={`shrink-0 h-7 w-7 inline-flex items-center justify-center rounded-lg transition-colors ${
                activeView === 'settings'
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-text dark:hover:text-claude-darkText hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
              }`}
            >
              <Cog6ToothIcon className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
    </aside>

      {/* 账号菜单：头像上方弹出（fixed 定位按头像包围盒计算，挂在 aside 外不受 overflow-hidden 裁剪）。
          结构：头像+登录名 / 横线 / 账号及登录、设置 / 横线 / 帮助（hover 右侧子菜单）/ 横线 /
          退出登录；点遮罩或任一动作后关闭 */}
      {accountMenuOpen && loginUser && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => { setAccountMenuOpen(false); setHelpFlyoutOpen(false); }}
          />
          <div
            className="fixed z-50 w-60 rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface shadow-lg py-1.5"
            style={{ left: accountMenuPos.left, bottom: accountMenuPos.bottom }}
          >
            <div className="flex items-center gap-2.5 px-3.5 py-2.5">
              <div className="h-9 w-9 rounded-full bg-claude-accent text-white flex items-center justify-center text-sm font-semibold shrink-0 select-none">
                {avatarChar(loginUser)}
              </div>
              <span className="min-w-0 flex-1 text-sm font-medium dark:text-claude-darkText text-claude-text break-all leading-tight">
                {loginUser}
              </span>
            </div>
            <div className="my-1 border-t dark:border-claude-darkBorder border-claude-border" />
            <button
              type="button"
              onClick={() => { setAccountMenuOpen(false); onShowAccounts(); }}
              className={`w-full flex items-center gap-2 px-3.5 py-2 text-sm transition-colors ${accountMenuRowClass(activeView === 'accounts')}`}
            >
              <UserCircleIcon className="h-4 w-4" />
              {i18nService.t('menuAccounts')}
            </button>
            <button
              type="button"
              onClick={() => { setAccountMenuOpen(false); onShowSettings(); }}
              className={`w-full flex items-center gap-2 px-3.5 py-2 text-sm transition-colors ${accountMenuRowClass(activeView === 'settings')}`}
            >
              <Cog6ToothIcon className="h-4 w-4" />
              {i18nService.t('settings')}
            </button>
            <div className="my-1 border-t dark:border-claude-darkBorder border-claude-border" />
            {/* 帮助：hover 在行右侧展开子菜单（帮助中心 / 导出日志），离开整组收起 */}
            <div
              onMouseEnter={openHelpFlyout}
              onMouseLeave={() => setHelpFlyoutOpen(false)}
            >
              <div
                ref={helpRowRef}
                className={`flex items-center gap-2 px-3.5 py-2 text-sm transition-colors cursor-default ${accountMenuRowClass(false)}`}
              >
                <QuestionMarkCircleIcon className="h-4 w-4" />
                <span className="flex-1 text-left">{i18nService.t('menuHelp')}</span>
                <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 opacity-60" />
              </div>
              {helpFlyoutOpen && (
                <div
                  className="fixed z-50 w-36 rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface shadow-lg py-1.5"
                  style={{ left: helpFlyoutPos.left, top: helpFlyoutPos.top }}
                >
                  <button
                    type="button"
                    onClick={() => { setHelpFlyoutOpen(false); setAccountMenuOpen(false); onShowHelp(); }}
                    className={`mx-1 ${navButtonClass(activeView === 'help')}`}
                  >
                    <BookOpenIcon className="h-4 w-4" />
                    {i18nService.t('menuHelpCenter')}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setHelpFlyoutOpen(false); setAccountMenuOpen(false); exportLogsToast(); }}
                    className={`mx-1 ${navButtonClass(false)}`}
                  >
                    <ArrowDownTrayIcon className="h-4 w-4" />
                    {i18nService.t('aboutExportLogs')}
                  </button>
                </div>
              )}
            </div>
            <div className="my-1 border-t dark:border-claude-darkBorder border-claude-border" />
            <button
              type="button"
              onClick={() => { setAccountMenuOpen(false); onLogout(); }}
              className="w-full flex items-center gap-2 px-3.5 py-2 text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-red-500 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors"
            >
              <ArrowRightStartOnRectangleIcon className="h-4 w-4" />
              {i18nService.t('logout')}
            </button>
          </div>
        </>
      )}
    </>
  );
};

export default Sidebar;
