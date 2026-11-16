import React from 'react';
import { scheduledTaskService } from '../../services/scheduledTask';
import { i18nService } from '../../services/i18n';
import type { ScheduledTaskRun } from '../../types/scheduledTask';

interface TaskRunHistoryProps {
  taskId: string;
  runs: ScheduledTaskRun[];
}

function formatDuration(ms: number | null): string {
  if (!ms) return '-';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 60000)}m`;
}

const statusIcons: Record<string, { icon: string; color: string }> = {
  success: { icon: '✓', color: 'text-green-500' },
  error: { icon: '✗', color: 'text-red-500' },
  running: { icon: '●', color: 'text-blue-500' },
};

const TaskRunHistory: React.FC<TaskRunHistoryProps> = ({ taskId, runs }) => {
  const handleLoadMore = async () => {
    await scheduledTaskService.loadRuns(taskId, 50, runs.length);
  };

  if (runs.length === 0) {
    return (
      <div className="text-center py-6 text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
        {i18nService.t('scheduledTasksNoRuns')}
      </div>
    );
  }

  return (
    <div>
      <div className="divide-y dark:divide-claude-darkBorder/50 divide-claude-border/50">
        {runs.map((run) => {
          const statusInfo = statusIcons[run.status] || { icon: '?', color: '' };
          // 整行可点=跳内部任务中心定位该运行（原「查看会话」按钮与整行行为重复，收口为整行）
          const openInTaskCenter = (): void => {
            if (!run.sessionId) return;
            window.dispatchEvent(new CustomEvent('internalTask:viewSession', {
              detail: { sessionId: run.sessionId },
            }));
          };
          return (
            <div
              key={run.id}
              onClick={openInTaskCenter}
              title={run.sessionId ? i18nService.t('internalTaskViewRecords') : undefined}
              className={`flex items-center justify-between py-2.5 px-1 rounded-lg ${
                run.sessionId ? 'cursor-pointer hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors' : ''
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className={`text-sm font-bold ${statusInfo.color}`}>{statusInfo.icon}</span>
                <div className="min-w-0">
                  <span className="text-sm dark:text-claude-darkText text-claude-text">
                    {new Date(run.startedAt).toLocaleString()}
                  </span>
                  <span className="ml-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {run.trigger === 'manual'
                      ? i18nService.t('scheduledTasksManual')
                      : i18nService.t('scheduledTasksScheduled')}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0 ml-2">
                {run.durationMs !== null && (
                  <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {formatDuration(run.durationMs)}
                  </span>
                )}
                {run.status === 'error' && run.error && (
                  <span
                    className="text-xs text-red-500 max-w-[150px] truncate"
                    title={run.error}
                  >
                    {run.error}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {runs.length >= 20 && (
        <button
          type="button"
          onClick={handleLoadMore}
          className="w-full py-2 mt-2 text-sm text-claude-accent hover:text-claude-accentHover transition-colors"
        >
          {i18nService.t('scheduledTasksLoadMore')}
        </button>
      )}
    </div>
  );
};

export default TaskRunHistory;
