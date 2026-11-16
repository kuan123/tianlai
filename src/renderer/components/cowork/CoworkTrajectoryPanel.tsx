// 任务轨迹抽屉（P0 纯渲染层）：对 session.messages 做「纯投影」——复用 coworkTurns 的
// turn 构建/工具配对逻辑（与对话视图同一份，防两视图分叉），组装成
// ① 顶部时间概览条（turn 按真实时间投影、宽度∝耗时、点击定位）
// ② 正序 turn 记录表（默认全部展开、turn 头可折叠、行内检查器单开）
// ③ 底部合计行。打开默认滚到底、跟随尾部（用户上滚 >40px 即停）。
// 双形态：传 width=浮动抽屉（小赖会话页）；缺省=嵌入形态占满父容器，
// 可加 compact 隐藏时间概览条（单轮会话精简，轮次标签照常显示）。
// 耗时口径：tool 行=配对 result 时间差（实测）；思考/回复/系统行=与下一行时间差（推导，标≈）；
// 进行中（未配对 tool_use / isStreaming）不虚构耗时，只显示脉冲「执行中」。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChartBarIcon,
  ChatBubbleLeftRightIcon,
  CheckCircleIcon,
  ChevronRightIcon,
  InformationCircleIcon,
  SparklesIcon,
  UserIcon,
  WrenchIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import {
  buildConversationTurns,
  buildDisplayItems,
  formatToolInput,
  getToolInputSummary,
  getToolResultDisplay,
  getVisibleAssistantItems,
  type ConversationTurn,
  type ToolGroupItem,
} from '../../services/coworkTurns';
import type { CoworkMessage, CoworkTurnSummary } from '../../types/cowork';
import MarkdownContent from '../MarkdownContent';

/** 抽屉宽度边界与默认值（父组件持有宽度状态，localStorage 持久化） */
export const TRAJECTORY_DEFAULT_WIDTH = 380;
export const TRAJECTORY_MIN_WIDTH = 280;
export const TRAJECTORY_MAX_WIDTH = 640;

interface CoworkTrajectoryPanelProps {
  messages: CoworkMessage[];
  isStreaming: boolean;
  onClose: () => void;
  /** 与对话视图同源的文本清洗（剥语音播报标签等），保证两视图显示一致 */
  mapDisplayText?: (value: string) => string;
  /** 抽屉宽度（左缘拖柄调整，双击复位）；缺省 = 非抽屉嵌入形态（占满父容器，无拖柄/边线） */
  width?: number;
  onWidthChange?: (width: number) => void;
  /** 精简形态（四十轮；四十一轮收窄）：只隐藏时间概览条（单轮会话无概览意义），
   *  「第 N 轮」标签照常显示；工具调用/耗时/token 汇总照常展示 */
  compact?: boolean;
}

type TrajRowKind = 'user' | 'thinking' | 'reply' | 'system' | 'tool' | 'result';

interface TrajRow {
  key: string;
  kind: TrajRowKind;
  message: CoworkMessage;
  /** 仅 tool 行：配对好的 use/result 组 */
  group?: ToolGroupItem;
  timestamp: number;
  /** null = 不显示耗时（进行中 / 无法推导） */
  durationMs: number | null;
  /** 推导耗时（相邻 timestamp 差）显示时标 ≈ */
  approx: boolean;
  running: boolean;
  /** 轮已结束但工具始终没等到配对结果（runtime 偶发丢 result 事件）——诚实标记，不冒充执行中 */
  missing: boolean;
  isError: boolean;
}

interface TrajTurn {
  id: string;
  /** 1-based 轮次号 */
  index: number;
  rows: TrajRow[];
  startedAt: number;
  endedAt: number;
  durationMs: number;
  /** 主进程实测的精确耗时（有 turnSummary 才 true，显示时不标 ≈） */
  durationExact: boolean;
  running: boolean;
  hasError: boolean;
  /** P1 turn 级统计（token/TTFT/精确起止）；老会话无则 undefined，全部降级推导 */
  summary?: CoworkTurnSummary;
}

const FOLLOW_TAIL_THRESHOLD = 40;

const pad = (n: number) => String(n).padStart(2, '0');
const clockOf = (ts: number): string => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const clockSecOf = (ts: number): string => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const fmtDuration = (ms: number): string => {
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m < 60) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
};

const fmtTokens = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
};

const firstLine = (text: string, max = 96): string => text.replace(/\s+/g, ' ').trim().slice(0, max);

/** 单轮记录行：user 行 + 可见 assistant 项（tool 组 / 思考 / 回复 / 系统 / 孤儿 result）。
 *  turnActive=该轮是否正在进行（会话流式中且是最后一轮）——只有活动轮的行才可能
 *  「执行中」；已结束的轮里未配对 result 一律标「结果缺失」，防历史误报。 */
const buildTurnRows = (turn: ConversationTurn, turnActive: boolean): TrajRow[] => {
  const rows: TrajRow[] = [];

  if (turn.userMessage) {
    rows.push({
      key: `user-${turn.userMessage.id}`,
      kind: 'user',
      message: turn.userMessage,
      timestamp: turn.userMessage.timestamp,
      durationMs: null,
      approx: false,
      running: false,
      missing: false,
      isError: false,
    });
  }

  for (const item of getVisibleAssistantItems(turn.assistantItems)) {
    if (item.type === 'tool_group') {
      const { toolUse, toolResult } = item.group;
      rows.push({
        key: `tool-${toolUse.id}`,
        kind: 'tool',
        message: toolUse,
        group: item.group,
        timestamp: toolUse.timestamp,
        durationMs: toolResult ? Math.max(0, toolResult.timestamp - toolUse.timestamp) : null,
        approx: false,
        running: turnActive && !toolResult,
        missing: !turnActive && !toolResult,
        isError: Boolean(toolResult?.metadata?.isError || toolResult?.metadata?.error),
      });
      continue;
    }

    const message = item.message;
    const kind: TrajRowKind = item.type === 'system'
      ? 'system'
      : item.type === 'tool_result'
        ? 'result'
        : message.metadata?.isThinking
          ? 'thinking'
          : 'reply';

    rows.push({
      key: `${kind}-${message.id}`,
      kind,
      message,
      timestamp: message.timestamp,
      durationMs: null,
      approx: true,
      running: turnActive && Boolean(message.metadata?.isStreaming),
      missing: false,
      isError: Boolean(message.metadata?.isError || message.metadata?.error),
    });
  }

  // 思考/回复/系统行耗时 = 与下一行开始的时间差（推导）；user 行与工具行不参与
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.kind === 'user' || row.kind === 'tool' || row.running) continue;
    const next = rows[i + 1];
    if (next) row.durationMs = Math.max(0, next.timestamp - row.timestamp);
  }

  return rows;
};

const buildTrajTurns = (turns: ConversationTurn[], streaming: boolean): TrajTurn[] =>
  turns.map((turn, index) => {
    const turnActive = streaming && index === turns.length - 1;
    const rows = buildTurnRows(turn, turnActive);
    // P1：turn 级实测统计。主进程在 result 事件落一条 content 为空的 system 消息，
    // 对话/轨迹的可见性过滤都会隐藏它——这里从原始 assistantItems（未过滤）中取出。
    const summaryItem = turn.assistantItems.find(
      (item) => item.type === 'system' && item.message.metadata?.turnSummary
    );
    const summary = summaryItem?.type === 'system'
      ? summaryItem.message.metadata?.turnSummary as CoworkTurnSummary | undefined
      : undefined;
    const startedAt = summary?.startedAt ?? turn.userMessage?.timestamp ?? rows[0]?.timestamp ?? Date.now();
    let endedAt = startedAt;
    for (const row of rows) {
      let ts = row.timestamp;
      if (row.kind === 'tool' && row.group?.toolResult) ts = row.group.toolResult.timestamp;
      endedAt = Math.max(endedAt, ts);
    }
    if (summary?.endedAt !== undefined) endedAt = Math.max(endedAt, summary.endedAt);
    return {
      id: turn.id,
      index: index + 1,
      rows,
      startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      durationExact: summary?.startedAt !== undefined && summary?.endedAt !== undefined,
      running: turnActive,
      hasError: rows.some((r) => r.isError),
      summary,
    };
  });

/** turn 头 tooltip：TTFT + token/缓存明细（有数据才拼） */
const turnStatsTooltip = (turn: TrajTurn): string => {
  const t = (k: string) => i18nService.t(k);
  const parts: string[] = [`${t('trajTurnN').replace('{n}', String(turn.index))} · ${clockOf(turn.startedAt)}`];
  const usage = turn.summary?.usage;
  if (turn.summary?.ttftMs != null) parts.push(`${t('trajTtft')} ${fmtDuration(turn.summary.ttftMs)}`);
  if (usage) {
    const bits: string[] = [];
    if (usage.inputTokens !== undefined) bits.push(`↑${fmtTokens(usage.inputTokens)}`);
    if (usage.outputTokens !== undefined) bits.push(`↓${fmtTokens(usage.outputTokens)}`);
    if (usage.cacheReadTokens) bits.push(`${t('trajCacheRead')} ${fmtTokens(usage.cacheReadTokens)}`);
    if (usage.cacheCreationTokens) bits.push(`${t('trajCacheWrite')} ${fmtTokens(usage.cacheCreationTokens)}`);
    if (bits.length > 0) parts.push(bits.join(' · '));
  }
  return parts.join('\n');
};

/** 行类型 → 图标与颜色（时间概览条同色系：用户蓝/回复 accent/思考灰/工具紫/结果绿/错误红） */
const ROW_META: Record<TrajRowKind, { icon: React.ComponentType<{ className?: string }>; labelKey: string | null; iconClass: string }> = {
  user: { icon: UserIcon, labelKey: 'user', iconClass: 'text-blue-500' },
  thinking: { icon: SparklesIcon, labelKey: 'trajThinking', iconClass: 'dark:text-claude-darkTextSecondary text-claude-textSecondary' },
  reply: { icon: ChatBubbleLeftRightIcon, labelKey: 'trajReply', iconClass: 'text-claude-accent' },
  tool: { icon: WrenchIcon, labelKey: null, iconClass: 'text-purple-500' },
  result: { icon: CheckCircleIcon, labelKey: 'coworkToolResult', iconClass: 'text-emerald-500' },
  system: { icon: InformationCircleIcon, labelKey: 'trajSystem', iconClass: 'dark:text-claude-darkTextSecondary text-claude-textSecondary' },
};

const MiniLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="text-[10px] font-semibold uppercase tracking-wider dark:text-claude-darkTextSecondary/80 text-claude-textSecondary/80">
    {children}
  </div>
);

const PreBlock: React.FC<{ text: string; error?: boolean; maxHeightClass?: string }> = ({
  text,
  error,
  maxHeightClass = 'max-h-64',
}) => (
  <pre
    className={`text-xs font-mono whitespace-pre-wrap break-all ${maxHeightClass} overflow-y-auto rounded-lg p-2.5 border dark:border-claude-darkBorder/60 border-claude-border/60 dark:bg-claude-darkSurfaceMuted/60 bg-claude-surfaceMuted/60 ${
      error ? 'text-red-500' : 'dark:text-claude-darkTextSecondary text-claude-textSecondary'
    }`}
  >
    {text}
  </pre>
);

/** 行内检查器（单开，同 ThinkingBlock 展开惯例） */
const TrajInspector: React.FC<{ row: TrajRow; displayText: (value: string) => string }> = ({ row, displayText }) => {
  const t = (k: string) => i18nService.t(k);
  const durationText = row.running
    ? null
    : row.durationMs !== null
      ? `${row.approx ? '≈' : ''}${fmtDuration(row.durationMs)}`
      : null;

  return (
    <div className="mx-2 mb-2 space-y-2 rounded-lg border dark:border-claude-darkBorder/60 border-claude-border/60 dark:bg-claude-darkBg/40 bg-claude-bg/40 p-3">
      <div className="text-[11px] tabular-nums dark:text-claude-darkTextSecondary text-claude-textSecondary">
        {clockSecOf(row.timestamp)}
        {durationText ? ` · ${durationText}` : ''}
        {row.running ? ` · ${t('coworkToolRunning')}` : ''}
        {row.missing ? ` · ${t('trajNoResult')}` : ''}
      </div>

      {(row.kind === 'user' || row.kind === 'system') && (
        <PreBlock text={displayText(row.message.content)} maxHeightClass="max-h-48" />
      )}

      {row.kind === 'thinking' && (
        <PreBlock text={displayText(row.message.content)} maxHeightClass="max-h-64" />
      )}

      {row.kind === 'reply' && (
        <div className="max-h-72 overflow-y-auto">
          <MarkdownContent
            content={displayText(row.message.content)}
            className="prose dark:prose-invert max-w-none text-sm"
          />
        </div>
      )}

      {row.kind === 'result' && (
        <PreBlock text={getToolResultDisplay(row.message)} error={row.isError} maxHeightClass="max-h-64" />
      )}

      {row.kind === 'tool' && (
        <>
          {formatToolInput(row.message.metadata?.toolName, row.message.metadata?.toolInput) !== null && (
            <div className="space-y-1">
              <MiniLabel>{t('coworkToolInput')}</MiniLabel>
              <PreBlock
                text={formatToolInput(row.message.metadata?.toolName, row.message.metadata?.toolInput) ?? ''}
                maxHeightClass="max-h-48"
              />
            </div>
          )}
          <div className="space-y-1">
            <MiniLabel>{t('coworkToolResult')}</MiniLabel>
            {row.group?.toolResult ? (
              <PreBlock
                text={getToolResultDisplay(row.group.toolResult)}
                error={row.isError}
                maxHeightClass="max-h-64"
              />
            ) : row.running ? (
              <div className="text-xs italic dark:text-claude-darkTextSecondary text-claude-textSecondary">
                {t('coworkToolRunning')}
              </div>
            ) : (
              <div className="text-xs italic dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                {t('trajNoResult')}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

const CoworkTrajectoryPanel: React.FC<CoworkTrajectoryPanelProps> = ({
  messages,
  isStreaming,
  onClose,
  mapDisplayText,
  width,
  onWidthChange,
  compact,
}) => {
  const t = (k: string) => i18nService.t(k);
  const display = mapDisplayText ?? ((value: string) => value);

  // 语言变化时刷新
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => forceUpdate((n) => n + 1));
    return unsubscribe;
  }, []);

  const displayItems = useMemo(() => buildDisplayItems(messages), [messages]);
  const trajTurns = useMemo(() => buildTrajTurns(buildConversationTurns(displayItems), isStreaming), [displayItems, isStreaming]);

  // 进行中 turn 的时间概览段随真实时间增长：流式期间低频刷新
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!isStreaming) return;
    const id = setInterval(() => setTick((v) => v + 1), 10_000);
    return () => clearInterval(id);
  }, [isStreaming]);

  // 跟随尾部：打开滚到底，消息流更新时跟随；用户上滚离开底部即停
  const listRef = useRef<HTMLDivElement>(null);
  const followTailRef = useRef(true);
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  useEffect(() => {
    if (!followTailRef.current) return;
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const handleListScroll = () => {
    const el = listRef.current;
    if (!el) return;
    followTailRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_TAIL_THRESHOLD;
  };

  // 时间概览 → 记录表定位
  const turnElsRef = useRef<(HTMLElement | null)[]>([]);
  const scrollToTurn = (index: number) => {
    followTailRef.current = false;
    turnElsRef.current[index]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // 左缘拖宽：pointer capture 保证拖动跨越子元素仍连续；宽度=面板右缘-指针 x
  //  （仅抽屉形态渲染拖柄；嵌入形态无 onWidthChange 直接短路）
  const rootRef = useRef<HTMLDivElement>(null);
  const resizingRef = useRef(false);
  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    resizingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const handleResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizingRef.current || !rootRef.current || !onWidthChange) return;
    const rect = rootRef.current.getBoundingClientRect();
    onWidthChange(Math.min(TRAJECTORY_MAX_WIDTH, Math.max(TRAJECTORY_MIN_WIDTH, Math.round(rect.right - e.clientX))));
  };
  const handleResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    resizingRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch { /* 指针已释放 */ }
  };

  // turn 折叠（默认全部展开）；检查器单开
  const [collapsedTurns, setCollapsedTurns] = useState<Set<string>>(new Set());
  const toggleTurn = (id: string) => {
    setCollapsedTurns((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const [openRowKey, setOpenRowKey] = useState<string | null>(null);

  // 时间概览几何：全部 turn 投影到 [t0, tEnd]，进行中尾段延伸到当前时刻
  const nowMs = Date.now();
  const firstTurn = trajTurns[0];
  const lastTurn = trajTurns[trajTurns.length - 1];
  const t0 = firstTurn?.startedAt ?? 0;
  const tEnd = lastTurn ? (lastTurn.running ? Math.max(nowMs, lastTurn.endedAt) : lastTurn.endedAt) : 0;
  const span = Math.max(1, tEnd - t0);
  const totalSpanMs = trajTurns.length > 0 ? Math.max(0, tEnd - t0) : 0;

  // P1 合计：对有 turnSummary 的轮求 token 和与缓存命中率（老轮无数据自动不计）
  const tokenTotals = useMemo(() => {
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let count = 0;
    for (const turn of trajTurns) {
      const usage = turn.summary?.usage;
      if (!usage) continue;
      count += 1;
      input += usage.inputTokens ?? 0;
      output += usage.outputTokens ?? 0;
      cacheRead += usage.cacheReadTokens ?? 0;
    }
    return {
      input,
      output,
      cacheRead,
      count,
      cacheHitPct: input + cacheRead > 0 ? Math.round((cacheRead / (input + cacheRead)) * 100) : null,
    };
  }, [trajTurns]);

  const renderRow = (row: TrajRow) => {
    const meta = ROW_META[row.kind];
    const Icon = meta.icon;
    const toolName = row.kind === 'tool' ? row.message.metadata?.toolName ?? '' : null;

    let summary = '';
    if (row.kind === 'user' || row.kind === 'thinking' || row.kind === 'reply') {
      summary = firstLine(display(row.message.content));
    } else if (row.kind === 'system') {
      summary = firstLine(row.message.content);
    } else if (row.kind === 'tool') {
      summary = getToolInputSummary(row.message.metadata?.toolName, row.message.metadata?.toolInput) ?? '';
    } else if (row.kind === 'result') {
      const resultText = getToolResultDisplay(row.message);
      const lineCount = resultText ? resultText.split('\n').length : 0;
      summary = lineCount > 1
        ? t('trajLines').replace('{n}', String(lineCount))
        : firstLine(resultText);
    }

    const durationText = row.running
      ? null
      : row.durationMs !== null
        ? `${row.approx ? '≈' : ''}${fmtDuration(row.durationMs)}`
        : null;
    const open = openRowKey === row.key;

    return (
      <div key={row.key}>
        <button
          type="button"
          onClick={() => setOpenRowKey(open ? null : row.key)}
          className={`flex w-full items-center gap-2 rounded-md px-2 h-7 text-left transition-colors ${
            open
              ? 'dark:bg-claude-darkSurfaceHover/70 bg-claude-surfaceHover/70'
              : 'hover:bg-claude-surfaceHover/60 dark:hover:bg-claude-darkSurfaceHover/60'
          }`}
        >
          <Icon className={`h-3.5 w-3.5 shrink-0 ${row.isError ? 'text-red-500' : meta.iconClass}`} />
          <span className="w-[72px] shrink-0 truncate text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {toolName ?? t(meta.labelKey ?? 'trajSystem')}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs dark:text-claude-darkText/80 text-claude-text/80">
            {summary}
          </span>
          <span className="shrink-0 text-[11px] tabular-nums dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {row.running ? (
              <span className="flex items-center gap-1 text-claude-accent">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
                {t('coworkToolRunning')}
              </span>
            ) : row.missing ? (
              <span className="dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
                {t('trajNoResult')}
              </span>
            ) : (
              durationText
            )}
          </span>
        </button>
        {open && <TrajInspector row={row} displayText={display} />}
      </div>
    );
  };

  // 抽屉形态（带 width）才有定宽/边线/拖柄；嵌入形态占满父容器
  const floating = width !== undefined;

  return (
    <div
      ref={rootRef}
      style={floating ? { width } : undefined}
      className={`relative flex h-full min-w-0 flex-col dark:bg-claude-darkSurface bg-claude-surface ${
        floating ? 'shrink-0 border-l dark:border-claude-darkBorder border-claude-border' : 'flex-1'
      }`}
    >
      {/* 左缘拖宽柄（双击复位；仅抽屉形态） */}
      {floating && (
        <div
          role="separator"
          aria-orientation="vertical"
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
          onDoubleClick={() => onWidthChange?.(TRAJECTORY_DEFAULT_WIDTH)}
          title={t('trajResizeHint')}
          className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize transition-colors hover:bg-claude-accent/40 active:bg-claude-accent/60"
        />
      )}
      {/* 头部 */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b dark:border-claude-darkBorder border-claude-border px-4">
        <div className="flex items-center gap-1.5">
          <ChartBarIcon className="h-4 w-4 text-claude-accent" />
          <span className="text-sm font-medium dark:text-claude-darkText text-claude-text">{t('trajTitle')}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('close')}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover dark:hover:text-claude-darkText hover:text-claude-text"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>

      {/* 时间概览条（compact 隐藏——单轮会话无概览意义） */}
      {!compact && trajTurns.length > 0 && (
        <div className="shrink-0 px-4 pb-1 pt-3">
          <div className="mb-1.5 text-[11px] font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {t('trajOverview')}
          </div>
          <div className="relative h-8 overflow-hidden rounded-lg dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted">
            {trajTurns.map((turn) => {
              const leftPct = ((turn.startedAt - t0) / span) * 100;
              const segEnd = turn.running ? Math.max(nowMs, turn.endedAt) : turn.endedAt;
              let widthPct = Math.max(0.6, ((segEnd - turn.startedAt) / span) * 100);
              widthPct = Math.min(widthPct, Math.max(0.2, 100 - leftPct));
              return (
                <button
                  key={turn.id}
                  type="button"
                  onClick={() => scrollToTurn(turn.index - 1)}
                  title={`${t('trajTurnN').replace('{n}', String(turn.index))} · ${clockOf(turn.startedAt)}–${clockOf(segEnd)} · ${
                    turn.running
                      ? t('coworkToolRunning')
                      : `${turn.durationExact ? '' : '≈'}${fmtDuration(turn.durationMs)}`
                  }`}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  className={`absolute top-1.5 h-5 rounded-sm transition-colors hover:opacity-80 ${
                    turn.hasError
                      ? 'bg-red-500/70'
                      : 'bg-claude-accent/70 hover:bg-claude-accent'
                  } ${turn.running ? 'animate-pulse' : ''}`}
                />
              );
            })}
          </div>
        </div>
      )}

      {/* 记录表（正序，打开默认滚到底） */}
      <div ref={listRef} onScroll={handleListScroll} className="min-h-0 flex-1 overflow-y-auto py-2">
        {trajTurns.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {t('trajEmpty')}
          </div>
        ) : (
          trajTurns.map((turn, i) => {
            const collapsed = collapsedTurns.has(turn.id);
            return (
              <div
                key={turn.id}
                ref={(el) => { turnElsRef.current[i] = el; }}
              >
                <button
                  type="button"
                  onClick={() => toggleTurn(turn.id)}
                  title={turnStatsTooltip(turn)}
                  className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-claude-surfaceHover/60 dark:hover:bg-claude-darkSurfaceHover/60"
                >
                  <ChevronRightIcon
                    className={`h-3 w-3 shrink-0 transition-transform dark:text-claude-darkTextSecondary text-claude-textSecondary ${
                      collapsed ? '' : 'rotate-90'
                    }`}
                  />
                  <span className="text-xs font-medium dark:text-claude-darkText text-claude-text">
                    {t('trajTurnN').replace('{n}', String(turn.index))}
                  </span>
                  <span className="text-[11px] tabular-nums dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {clockOf(turn.startedAt)}
                  </span>
                  <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] tabular-nums dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {turn.hasError && <span className="h-1.5 w-1.5 rounded-full bg-red-500" />}
                    {turn.running ? (
                      <>
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
                        <span className="text-claude-accent">{t('coworkToolRunning')}</span>
                      </>
                    ) : (
                      <>
                        {turn.durationExact ? fmtDuration(turn.durationMs) : `≈${fmtDuration(turn.durationMs)}`}
                        {turn.summary?.usage
                          && (turn.summary.usage.inputTokens !== undefined || turn.summary.usage.outputTokens !== undefined) && (
                          <span className="ml-0.5 dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                            ↑{fmtTokens(turn.summary.usage.inputTokens ?? 0)} ↓{fmtTokens(turn.summary.usage.outputTokens ?? 0)}
                          </span>
                        )}
                      </>
                    )}
                  </span>
                </button>
                {!collapsed && (
                  <div className="mb-1 ml-2 border-l dark:border-claude-darkBorder/60 border-claude-border/60 pl-1">
                    {turn.rows.map(renderRow)}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* 底部合计：轮数 · 总时长 ·（有实测数据时）token 合计与缓存命中 */}
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t dark:border-claude-darkBorder border-claude-border px-4 py-1.5 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">
        <span className="tabular-nums">
          {trajTurns.length} {t('trajTurnsUnit')}
        </span>
        <span className="tabular-nums">
          {t('trajTotal')} ≈{fmtDuration(totalSpanMs)}
          {tokenTotals.count > 0 && (
            <>
              {' · '}
              <span className="dark:text-claude-darkTextSecondary/80 text-claude-textSecondary/80">
                ↑{fmtTokens(tokenTotals.input)} ↓{fmtTokens(tokenTotals.output)}
              </span>
              {tokenTotals.cacheHitPct !== null && (
                <>
                  {' · '}
                  {t('trajCacheHit')} {tokenTotals.cacheHitPct}%
                </>
              )}
            </>
          )}
        </span>
      </div>
    </div>
  );
};

export default CoworkTrajectoryPanel;
