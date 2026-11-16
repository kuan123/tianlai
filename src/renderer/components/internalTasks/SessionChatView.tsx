// 中栏：选中运行的交互过程——类小赖主会话界面的只读对话流（用户气泡右对齐、助手回复
// 左对齐、思考折叠、工具调用单行摘要）。数据通路 cowork.getSession 拉全量消息，执行中
// 订阅流式事件实时跟随（RunTrajectory 同款）；复用 coworkTurns 纯函数分组，
// 与主界面/轨迹面板共享同一份轮次切分逻辑。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StopIcon } from '@heroicons/react/24/solid';
import { i18nService } from '../../services/i18n';
import MarkdownContent from '../MarkdownContent';
import {
  buildDisplayItems,
  buildConversationTurns,
  getVisibleAssistantItems,
  getToolInputSummary,
} from '../../services/coworkTurns';
import type { CoworkMessage } from '../../types/cowork';
import type { InternalTaskRun } from '../../types/internalTask';

interface SessionChatViewProps {
  run: InternalTaskRun | null;
  /** 手动终止成功后通知父组件（刷新列表与选中行状态） */
  onStopped?: () => void;
}

const formatDuration = (ms: number | null): string => {
  if (ms == null) return '';
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m${totalSeconds % 60}s`;
  return `${Math.floor(minutes / 60)}h${minutes % 60}m`;
};

const statusLabel = (status: InternalTaskRun['status']): string =>
  status === 'success'
    ? i18nService.t('scheduledTasksStatusSuccess')
    : status === 'error'
      ? i18nService.t('scheduledTasksStatusError')
      : i18nService.t('scheduledTasksStatusRunning');

const statusClass = (status: InternalTaskRun['status']): string =>
  status === 'success'
    ? 'text-green-500'
    : status === 'error'
      ? 'text-red-500'
      : 'text-blue-500';

/** 用户消息：右对齐气泡（主界面 UserMessageItem 的只读精简版） */
const UserBubble: React.FC<{ message: CoworkMessage }> = ({ message }) => (
  <div className="py-1.5 px-4">
    <div className="max-w-3xl mx-auto">
      <div className="pl-4 sm:pl-8 md:pl-12">
        <div className="flex justify-end">
          <div className="w-fit max-w-[42rem] rounded-2xl px-4 py-2.5 dark:bg-claude-darkSurface bg-claude-surface dark:text-claude-darkText text-claude-text shadow-subtle">
            <MarkdownContent
              content={message.content}
              className="max-w-none whitespace-pre-wrap break-words"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
);

const SessionChatView: React.FC<SessionChatViewProps> = ({ run, onStopped }) => {
  const [sessionMessages, setSessionMessages] = useState<CoworkMessage[] | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [stopping, setStopping] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const sessionId = run?.sessionId ?? null;
  useEffect(() => {
    if (!sessionId) {
      setSessionMessages(null);
      setStreaming(false);
      return;
    }
    let disposed = false;
    const load = (): void => {
      void window.electron.cowork.getSession(sessionId).then((r) => {
        if (disposed) return;
        if (r.success && r.session) {
          setSessionMessages(r.session.messages);
          // 只认 running=执行中（idle 为手动停止/重启清扫遗留，不显示执行中态）
          setStreaming(r.session.status === 'running');
        } else {
          setSessionMessages(null);
        }
      });
    };
    load();
    const unsubs = [
      window.electron.cowork.onStreamMessage((d) => { if (d.sessionId === sessionId) load(); }),
      window.electron.cowork.onStreamComplete((d) => { if (d.sessionId === sessionId) load(); }),
      window.electron.cowork.onStreamError((d) => { if (d.sessionId === sessionId) load(); }),
    ];
    return () => {
      disposed = true;
      unsubs.forEach((u) => u());
    };
  }, [sessionId]);

  const displayItems = useMemo(
    () => (sessionMessages ? buildDisplayItems(sessionMessages) : []),
    [sessionMessages],
  );
  const turns = useMemo(() => buildConversationTurns(displayItems), [displayItems]);

  // 新消息/流式更新时自动滚到底（贴底时才跟随，向上翻阅不打扰）
  const stickToBottomRef = useRef(true);
  useEffect(() => {
    const container = scrollRef.current;
    if (container && stickToBottomRef.current) {
      container.scrollTop = container.scrollHeight;
    }
  }, [turns.length, sessionMessages]);

  const handleScroll = (): void => {
    const container = scrollRef.current;
    if (!container) return;
    stickToBottomRef.current = container.scrollHeight - container.scrollTop - container.clientHeight < 40;
  };

  // 手动终止：停会话 + run 收口（主进程先收口，终态不可变挡住各域迟到的 success 覆盖）
  const handleStop = async (): Promise<void> => {
    if (!sessionId || stopping) return;
    setStopping(true);
    try {
      const res = await window.electron.internalTasks.stopSession(sessionId);
      if (res.success) {
        onStopped?.();
      } else {
        window.dispatchEvent(new CustomEvent('app:showToast', { detail: res.error ?? 'Stop failed' }));
      }
    } finally {
      setStopping(false);
    }
  };

  if (!run) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center text-sm dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
        {i18nService.t('internalTaskNoTaskSelected')}
      </div>
    );
  }

  return (
    <div className="flex-1 min-w-0 flex flex-col min-h-0">
      {/* 运行摘要条：会话名 + 状态 + 时间/耗时/错误 */}
      <div className="h-9 shrink-0 flex items-center gap-2 px-4 border-b dark:border-claude-darkBorder/50 border-claude-border/50">
        <span className={`h-2 w-2 rounded-full shrink-0 ${run.status === 'success' ? 'bg-green-500' : run.status === 'error' ? 'bg-red-500' : 'bg-blue-500 animate-pulse'}`} />
        <span className="text-sm font-medium truncate dark:text-claude-darkText text-claude-text" title={run.taskName}>
          {run.taskName || run.taskKey}
        </span>
        <span className={`shrink-0 text-xs font-medium ${statusClass(run.status)}`}>{statusLabel(run.status)}</span>
        <div className="ml-auto shrink-0 flex items-center gap-2">
          {run.status === 'running' && sessionId && (
            <button
              type="button"
              onClick={() => { void handleStop(); }}
              disabled={stopping}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs text-red-500 border border-red-500/40 hover:bg-red-500/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              title={i18nService.t('internalTaskStopRun')}
            >
              <StopIcon className="h-3 w-3" />
              {i18nService.t('internalTaskStopRun')}
            </button>
          )}
          <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {new Date(run.startedAt).toLocaleString()}
            {run.durationMs != null ? ` · ${formatDuration(run.durationMs)}` : ''}
          </span>
        </div>
      </div>

      {/* 对话流 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto pt-2"
      >
        {!sessionId ? (
          <div className="h-full flex items-center justify-center text-sm dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
            {i18nService.t('internalTaskNoSession')}
          </div>
        ) : sessionMessages == null ? (
          <div className="h-full flex items-center justify-center text-sm dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
            {i18nService.t('internalTaskTrajLoading')}
          </div>
        ) : (
          <>
            {turns.map((turn) => (
              <div key={turn.id}>
                {turn.userMessage && <UserBubble message={turn.userMessage} />}
                <div className="px-4 py-1.5">
                  <div className="max-w-3xl mx-auto space-y-2">
                    {getVisibleAssistantItems(turn.assistantItems).map((item, index) => {
                      if (item.type === 'assistant') {
                        // 思考段：折叠展示（轨迹面板有完整版）
                        if (item.message.metadata?.isThinking) {
                          return (
                            <details key={item.message.id || index} className="group">
                              <summary className="cursor-pointer select-none text-xs dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70 hover:text-claude-accent transition-colors">
                                {i18nService.t('trajThinking')}
                              </summary>
                              <div className="mt-1 pl-2 border-l-2 dark:border-claude-darkBorder/60 border-claude-border/60 text-xs whitespace-pre-wrap dark:text-claude-darkTextSecondary text-claude-textSecondary max-h-64 overflow-y-auto">
                                {item.message.content}
                              </div>
                            </details>
                          );
                        }
                        if (!item.message.content?.trim()) return null;
                        return (
                          <div key={item.message.id || index} className="text-sm dark:text-claude-darkText text-claude-text">
                            <MarkdownContent content={item.message.content} className="max-w-none" />
                          </div>
                        );
                      }
                      if (item.type === 'tool_group') {
                        const toolName = typeof item.group.toolUse.metadata?.toolName === 'string'
                          ? item.group.toolUse.metadata.toolName
                          : 'Tool';
                        const summary = getToolInputSummary(toolName, item.group.toolUse.metadata?.toolInput) ?? '';
                        const isToolError = Boolean(item.group.toolResult?.metadata?.isError || item.group.toolResult?.metadata?.error);
                        return (
                          <div
                            key={item.group.toolUse.id || `tool-${index}`}
                            className="flex items-center gap-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary"
                            title={summary}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${isToolError ? 'bg-red-500' : 'bg-claude-textSecondary/40'}`} />
                            <span className="font-medium shrink-0">{toolName}</span>
                            <span className="truncate">{summary}</span>
                          </div>
                        );
                      }
                      if (item.type === 'system') {
                        const content = item.message.content
                          || (typeof item.message.metadata?.error === 'string' ? item.message.metadata.error : '');
                        if (!content.trim()) return null;
                        return (
                          <div
                            key={item.message.id || index}
                            className="rounded-lg border dark:border-claude-darkBorder/70 border-claude-border/70 dark:bg-claude-darkBg/40 bg-claude-bg/60 px-3 py-2 text-xs whitespace-pre-wrap dark:text-claude-darkTextSecondary text-claude-textSecondary"
                          >
                            {content}
                          </div>
                        );
                      }
                      return null;
                    })}
                  </div>
                </div>
              </div>
            ))}
            {streaming && (
              <div className="px-4 py-2">
                <div className="max-w-3xl mx-auto text-xs dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70 animate-pulse">
                  {i18nService.t('thinking')}
                </div>
              </div>
            )}
            {run.error && (
              <div className="px-4 my-2">
                <div className="max-w-3xl mx-auto rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-xs text-red-500 whitespace-pre-wrap break-words max-h-40 overflow-y-auto" title={run.error}>
                  {run.error}
                </div>
              </div>
            )}
            <div className="h-10" />
          </>
        )}
      </div>
    </div>
  );
};

export default SessionChatView;
