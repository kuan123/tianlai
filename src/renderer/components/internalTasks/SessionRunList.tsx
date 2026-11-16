// 左栏：来源筛选 + 最近运行（会话）列表——条目即一次「另起任务」的执行（run），点击后
// 中栏看该会话的交互过程、右栏（按需展开）看轨迹。显示会话名/状态点/来源/相对时间。
import React, { useEffect, useRef } from 'react';
import { i18nService } from '../../services/i18n';
import type { InternalTaskRun, InternalTaskSource } from '../../types/internalTask';

interface SessionRunListProps {
  runs: InternalTaskRun[];
  sourceFilter: 'all' | InternalTaskSource;
  onFilterChange: (filter: 'all' | InternalTaskSource) => void;
  selectedRunId: string | null;
  onSelect: (run: InternalTaskRun) => void;
}

const SOURCE_FILTERS: Array<{ key: 'all' | InternalTaskSource; labelKey: string }> = [
  { key: 'all', labelKey: 'internalTaskFilterAll' },
  { key: 'scheduled', labelKey: 'internalTaskSourceScheduled' },
  { key: 'imbot', labelKey: 'internalTaskSourceImbot' },
];

const statusDot = (status: InternalTaskRun['status']): string =>
  status === 'success'
    ? 'h-2 w-2 rounded-full bg-green-500 shrink-0'
    : status === 'error'
      ? 'h-2 w-2 rounded-full bg-red-500 shrink-0'
      : 'h-2 w-2 rounded-full bg-blue-500 animate-pulse shrink-0';

const sourceLabel = (source: InternalTaskSource): string =>
  i18nService.t(source === 'scheduled' ? 'internalTaskSourceScheduled' : 'internalTaskSourceImbot');

const relativeTime = (ms: number): string => {
  const diff = Date.now() - ms;
  if (diff < 60_000) return i18nService.t('internalTaskJustNow');
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} ${i18nService.t('internalTaskMinutesAgo')}`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} ${i18nService.t('internalTaskHoursAgo')}`;
  return `${Math.floor(diff / 86_400_000)} ${i18nService.t('internalTaskDaysAgo')}`;
};

const SessionRunList: React.FC<SessionRunListProps> = ({
  runs,
  sourceFilter,
  onFilterChange,
  selectedRunId,
  onSelect,
}) => {
  const chipClass = (active: boolean): string =>
    `px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors ${
      active
        ? 'bg-claude-accent/15 text-claude-accent'
        : 'dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
    }`;

  const rowClass = (active: boolean): string =>
    `w-full text-left rounded-lg px-2.5 py-2 transition-colors ${
      active
        ? 'bg-claude-accent/10'
        : 'hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover'
    }`;

  // 选中行滚动到可视区（跳转定位命中的行可能在列表深处，不滚一眼看不到）
  const selectedRowRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    selectedRowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedRunId]);

  return (
    <div className="w-64 shrink-0 border-r dark:border-claude-darkBorder border-claude-border flex flex-col min-h-0">
      {/* 来源筛选 */}
      <div className="px-2.5 pt-2.5 pb-1.5 flex flex-wrap gap-1">
        {SOURCE_FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => onFilterChange(f.key)}
            className={chipClass(sourceFilter === f.key)}
          >
            {i18nService.t(f.labelKey)}
          </button>
        ))}
      </div>
      {/* 最近运行列表（run 即会话条目） */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2 space-y-0.5">
        {runs.length === 0 ? (
          <div className="px-1.5 py-3 text-xs dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
            {i18nService.t('internalTaskNoTasks')}
          </div>
        ) : (
          runs.map((run) => {
            const active = selectedRunId === run.id;
            const displayName = run.taskName || `${sourceLabel(run.source)} · ${run.taskKey}`;
            return (
              <button
                key={run.id}
                type="button"
                onClick={() => onSelect(run)}
                className={rowClass(active)}
                ref={active ? selectedRowRef : undefined}
              >
                <div className="flex items-center gap-2">
                  <span className={statusDot(run.status)} />
                  <span className="flex-1 min-w-0 truncate text-sm dark:text-claude-darkText text-claude-text" title={displayName}>
                    {displayName}
                  </span>
                </div>
                <div className="mt-0.5 pl-4 flex items-center gap-2 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  <span className="truncate">{sourceLabel(run.source)}</span>
                  <span className="shrink-0">{relativeTime(run.startedAt)}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};

export default SessionRunList;
