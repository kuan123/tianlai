// 右栏：选中运行的会话轨迹——CoworkTrajectoryPanel 抽屉形态（传 width；宽度状态由父组件
// 持久持有，切运行/收起展开不丢）。默认收起，视图头栏右上角「任务轨迹」按钮展开（与小赖
// 主页面同款形态）。数据通路 cowork.getSession 拉全量消息，执行中订阅流式事件实时跟随。
import React, { useEffect, useState } from 'react';
import { i18nService } from '../../services/i18n';
import CoworkTrajectoryPanel from '../cowork/CoworkTrajectoryPanel';
import type { CoworkMessage } from '../../types/cowork';
import type { InternalTaskRun } from '../../types/internalTask';

interface RunTrajectoryProps {
  run: InternalTaskRun | null;
  /** 抽屉宽度（父组件持有 + localStorage 持久化） */
  width: number;
  onWidthChange: (width: number) => void;
  onClose: () => void;
}

interface TrajSession {
  messages: CoworkMessage[];
  streaming: boolean;
}

const RunTrajectory: React.FC<RunTrajectoryProps> = ({ run, width, onWidthChange, onClose }) => {
  const [trajSession, setTrajSession] = useState<TrajSession | null>(null);

  // 选中运行 → 拉会话消息；执行中订阅流式事件跟随；切走/清空即卸载
  const sessionId = run?.sessionId ?? null;
  useEffect(() => {
    if (!sessionId) {
      setTrajSession(null);
      return;
    }
    let disposed = false;
    const load = (): void => {
      void window.electron.cowork.getSession(sessionId).then((r) => {
        if (disposed) return;
        if (r.success && r.session) {
          setTrajSession({
            messages: r.session.messages,
            // 只认 running=执行中（idle 为手动停止/重启清扫遗留，不显示执行中态）
            streaming: r.session.status === 'running',
          });
        } else {
          setTrajSession(null);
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

  if (!sessionId) {
    return (
      <div
        className="shrink-0 border-l dark:border-claude-darkBorder border-claude-border flex items-center justify-center"
        style={{ width }}
      >
        <span className="px-6 text-center text-xs dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
          {run && run.sessionId == null
            ? i18nService.t('internalTaskNoSession')
            : i18nService.t('internalTaskTrajSelectHint')}
        </span>
      </div>
    );
  }

  if (!trajSession) {
    return (
      <div
        className="shrink-0 border-l dark:border-claude-darkBorder border-claude-border flex items-center justify-center"
        style={{ width }}
      >
        <span className="text-xs dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
          {i18nService.t('internalTaskTrajLoading')}
        </span>
      </div>
    );
  }

  return (
    <CoworkTrajectoryPanel
      messages={trajSession.messages}
      isStreaming={trajSession.streaming}
      width={width}
      onWidthChange={onWidthChange}
      onClose={onClose}
    />
  );
};

export default RunTrajectory;
