// 内部任务中心（统一任务执行查看）：定时任务 / 需求跟踪 AI 填充 / IM 机器人拉起的
// 会话——「另起的任务」的执行情况在此合并查看。布局：左=最近运行（会话）列表（来源
// 筛选）、中=选中会话的交互过程（类小赖主会话界面的只读对话流）、右=轨迹抽屉（默认
// 收起，头栏右上角按钮展开——与小赖主页面同款形态）。视图打开期间 5s 轮询（同步日志
// 面板同款），running 态实时跟进；无推送通道。
//
// 跳转协议（双监听器模式）：App 监听 internalTask:open / internalTask:viewSession 只做
// switchMainView('internalTasks')；本视图监听同一事件处理选中，避免 prop 钻透。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChartBarIcon } from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import { takeJump } from '../../services/internalTaskJump';
import WindowTitleBar from '../window/WindowTitleBar';
import {
  TRAJECTORY_DEFAULT_WIDTH,
  TRAJECTORY_MAX_WIDTH,
  TRAJECTORY_MIN_WIDTH,
} from '../cowork/CoworkTrajectoryPanel';
import SessionRunList from './SessionRunList';
import SessionChatView from './SessionChatView';
import RunTrajectory from './RunTrajectory';
import type { InternalTaskRun, InternalTaskSource } from '../../types/internalTask';

const POLL_INTERVAL_MS = 5000;

interface InternalTasksViewProps {
  isSidebarCollapsed?: boolean;
}

const InternalTasksView: React.FC<InternalTasksViewProps> = ({
  isSidebarCollapsed,
}) => {
  const isMac = window.electron.platform === 'darwin';
  const [sourceFilter, setSourceFilter] = useState<'all' | InternalTaskSource>('all');
  const [runs, setRuns] = useState<InternalTaskRun[]>([]);
  const [selectedRun, setSelectedRun] = useState<InternalTaskRun | null>(null);
  /** runs 的 ref 镜像（跳转定位回调里读最新列表，不吃闭包过期） */
  const runsRef = useRef<InternalTaskRun[]>([]);
  /** internalTaskJump 单例的消费序号（挂载消费与监听器消费共用，防重挂重复定位） */
  const consumedSeqRef = useRef(0);
  // internalTask:open 跳转定位：列表加载后匹配该任务最新一次运行并选中（一次性消费）
  const [pendingFocus, setPendingFocus] = useState<{ source: InternalTaskSource; taskKey: string } | null>(null);
  // 轨迹抽屉：默认收起（头栏右上角按钮展开）；宽度持久化（与小赖主页面共用一个键）
  const [trajOpen, setTrajOpen] = useState(false);
  const [trajWidth, setTrajWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('tianlai.trajDrawerWidth'));
      return Number.isFinite(saved) && saved >= TRAJECTORY_MIN_WIDTH && saved <= TRAJECTORY_MAX_WIDTH
        ? saved
        : TRAJECTORY_DEFAULT_WIDTH;
    } catch {
      return TRAJECTORY_DEFAULT_WIDTH;
    }
  });

  const handleTrajResize = useCallback((width: number) => {
    setTrajWidth(width);
    try {
      localStorage.setItem('tianlai.trajDrawerWidth', String(width));
    } catch {
      // localStorage 不可用时仅内存态生效
    }
  }, []);

  const refresh = useCallback(async () => {
    const res = await window.electron.internalTasks.listRecentRuns(
      sourceFilter === 'all' ? undefined : sourceFilter,
    );
    const list = res.success ? res.runs : undefined;
    if (list) {
      runsRef.current = list;
      setRuns(list);
      // 轮询顺带刷新选中行（运行完成时状态/耗时即时跟进）
      setSelectedRun((prev) => (prev ? list.find((r) => r.id === prev.id) ?? prev : null));
    }
  }, [sourceFilter]);

  // 打开期间 5s 轮询最近运行列表（running 态实时跟进）
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  // 跳转协议①：各域执行记录列表 → internalTask:open {source, taskKey}——挂起待定位，
  // 列表数据到位后由下方 effect 消费（选中该任务最近一次运行）。手动拉一次列表：筛选值
  // 未变时（'all'→'all'）effect 不会重挂，等 5s 轮询才命中会有可感延迟
  const applyOpenJump = useCallback((source: InternalTaskSource, taskKey: string) => {
    setPendingFocus({ source, taskKey });
    // 目标任务可能不在当前来源筛选内：清筛选保证列表刷新后必能命中
    setSourceFilter('all');
    setSelectedRun(null);
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as { source?: InternalTaskSource; taskKey?: string } | undefined;
      if (!detail?.source || !detail.taskKey) return;
      // App 已同步转存单例——标记已消费，防视图重挂时重复定位
      const jump = takeJump(consumedSeqRef.current);
      if (jump) consumedSeqRef.current = jump.seq;
      applyOpenJump(detail.source, detail.taskKey);
    };
    window.addEventListener('internalTask:open', handler);
    return () => window.removeEventListener('internalTask:open', handler);
  }, [applyOpenJump]);

  // 消费 pendingFocus：列表里找同任务最新一次运行并选中（筛选不含该来源时清筛选）
  useEffect(() => {
    if (!pendingFocus || runs.length === 0) return;
    const match = runs.find((r) => r.source === pendingFocus.source && r.taskKey === pendingFocus.taskKey);
    if (match) {
      setSelectedRun(match);
      setPendingFocus(null);
    }
  }, [pendingFocus, runs]);

  // 跳转协议②：会话反查定位 → internalTask:viewSession {sessionId}（定时任务运行历史
  // 整行点击等入口）——反查到运行行直接选中（中栏立即出对话），左栏列表聚焦该来源（必含
  // 定位行——此前不清筛选，筛选不含目标来源时中栏有内容左栏却看不到定位行）
  const applyViewSessionJump = useCallback(async (sessionId: string) => {
    const res = await window.electron.internalTasks.locateBySession(sessionId);
    const run = res.success ? res.run : null;
    if (!run) return;
    setSelectedRun(run);
    setSourceFilter(run.source);
    if (!runsRef.current.some((r) => r.id === run.id)) void refresh();
  }, [refresh]);

  useEffect(() => {
    const handler = (event: Event) => {
      const { sessionId } = (event as CustomEvent).detail as { sessionId?: string };
      if (!sessionId) return;
      const jump = takeJump(consumedSeqRef.current);
      if (jump) consumedSeqRef.current = jump.seq;
      void applyViewSessionJump(sessionId);
    };
    window.addEventListener('internalTask:viewSession', handler);
    return () => window.removeEventListener('internalTask:viewSession', handler);
  }, [applyViewSessionJump]);

  // 挂载消费：跳转事件 dispatch 时本视图往往尚未挂载（收不到事件）——App 已把请求转存
  // internalTaskJump 单例，挂载时取走按 kind 走同一套定位逻辑
  useEffect(() => {
    const jump = takeJump(consumedSeqRef.current);
    if (!jump) return;
    consumedSeqRef.current = jump.seq;
    if (jump.kind === 'open') applyOpenJump(jump.source, jump.taskKey);
    else void applyViewSessionJump(jump.sessionId);
  }, [applyOpenJump, applyViewSessionJump]);

  const handleSelectRun = useCallback((run: InternalTaskRun) => {
    setSelectedRun(run);
  }, []);

  return (
    <div className="flex flex-col h-full">
      {/* Header：标题 + 轨迹开关（默认收起，点击展开右栏抽屉）+ 窗口控制 */}
      <div className="draggable flex h-12 items-center justify-between px-4 border-b dark:border-claude-darkBorder border-claude-border shrink-0">
        <div className="flex items-center space-x-3 h-8">
          {isSidebarCollapsed && (
            <div className={`non-draggable flex items-center gap-1 ${isMac ? 'pl-[68px]' : ''}`}>
            </div>
          )}
          <h1 className="text-lg font-semibold dark:text-claude-darkText text-claude-text">
            {i18nService.t('internalTasksTitle')}
          </h1>
        </div>
        <div className="non-draggable flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTrajOpen((prev) => !prev)}
            disabled={!selectedRun?.sessionId}
            aria-label={i18nService.t('trajOpen')}
            title={selectedRun?.sessionId ? i18nService.t('trajOpen') : i18nService.t('internalTaskNoSession')}
            className={`h-8 w-8 inline-flex items-center justify-center rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              trajOpen
                ? 'text-claude-accent dark:bg-claude-darkSurfaceHover bg-claude-surfaceHover'
                : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover dark:hover:text-claude-darkText hover:text-claude-text'
            }`}
          >
            <ChartBarIcon className="h-4 w-4" />
          </button>
          <WindowTitleBar inline className="ml-1" />
        </div>
      </div>

      {/* 三栏：最近运行（会话）列表 | 交互过程 | 轨迹抽屉（默认收起） */}
      <div className="flex-1 min-h-0 flex">
        <SessionRunList
          runs={runs}
          sourceFilter={sourceFilter}
          onFilterChange={setSourceFilter}
          selectedRunId={selectedRun?.id ?? null}
          onSelect={handleSelectRun}
        />
        <SessionChatView run={selectedRun} onStopped={() => { void refresh(); }} />
        {trajOpen && (
          <RunTrajectory
            run={selectedRun}
            width={trajWidth}
            onWidthChange={handleTrajResize}
            onClose={() => setTrajOpen(false)}
          />
        )}
      </div>
    </div>
  );
};

export default InternalTasksView;
