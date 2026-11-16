import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
// 瀑布流排布参数：卡片间距与高度剖面采样步长
const GAP = 16;
const STEP = 8;
import { ArrowLeftIcon, ArrowPathIcon, SpeakerWaveIcon, DocumentTextIcon, PencilIcon, EnvelopeIcon, CheckCircleIcon, ArrowUturnLeftIcon, QuestionMarkCircleIcon } from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import { processPendingRecords, regenerateAnalysis, parseAnalysis } from '../../services/matterService';
import type { MailArchiveEntry, MatterListItem, MatterRecord, VoiceHistoryRecord } from '../../types/electron';
import WeeklyReportModal from '../WeeklyReportModal';

interface MattersTabProps {
  /** 邮件条目跨视图跳转：切到 MailView 并定位该封（二期三源时间线） */
  onShowMailAt?: (folder: string, uid: number) => void;
}

/** 三源时间线条目：语音/便签（voice_history 记录）+ 邮件（mail_messages 归档行） */
type TimelineItem =
  | { kind: 'voice' | 'note'; at: number; record: VoiceHistoryRecord }
  | { kind: 'mail'; at: number; entry: MailArchiveEntry };

const pad = (n: number) => String(n).padStart(2, '0');
const timeOf = (ts: number) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dateTimeOf = (ts: number) => {
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const durationText = (ms: number) => {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m === 0) return `${s}${i18nService.t('tlDurSec')}`;
  return `${m}${i18nService.t('tlDurMin')}${s}${i18nService.t('tlDurSec')}`;
};

/** 卡片排布（进行中/已完结统一）：等宽变高瀑布流——宽度固定，高度随内容自然伸缩
 *  （名称 2 行 + 摘要 2 行截断、未决问题逐条全显），高度剖面贪心引擎按实测
 *  offsetHeight 错落排布；CARD_HEIGHT 仅作首帧测量不可用时的 fallback */
const CARD_WIDTH = 280;
const CARD_HEIGHT = 170;

/** 总结区块：标签 i18n 键 + 主题色圆点（未决问题单独渲染） */
const ANALYSIS_SECTIONS: { key: 'issues' | 'points' | 'decisions'; labelKey: string; dot: string }[] = [
  { key: 'issues', labelKey: 'mtSectionTopics', dot: 'bg-blue-500' },
  { key: 'points', labelKey: 'mtSectionPoints', dot: 'bg-emerald-500' },
  { key: 'decisions', labelKey: 'mtSectionDecisions', dot: 'bg-amber-500' },
];

/** 月-日短显示（卡片/详情「已完结」角标） */
const dateOf = (ts: number): string => {
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${pad(d.getDate())}`;
};

interface SegmentAudioState {
  loading: boolean;
  url: string | null;
}

const MattersTab: React.FC<MattersTabProps> = ({ onShowMailAt }) => {
  const t = (k: string) => i18nService.t(k);
  // 语言变化时刷新界面
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => forceUpdate(n => n + 1));
    return unsubscribe;
  }, []);

  const [matters, setMatters] = useState<MatterListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(true);
  const [reportOpen, setReportOpen] = useState(false);
  // 列表双 tab：进行中优先展示，已完结收纳（完结事项不再参与归类/提炼）
  const [tab, setTab] = useState<'active' | 'done'>('active');
  const [detailData, setDetailData] = useState<{
    matter: MatterRecord;
    segments: VoiceHistoryRecord[];
    mailMessages?: MailArchiveEntry[];
  } | null>(null);
  const [detailTab, setDetailTab] = useState<'summary' | 'segments'>('summary');
  const [detailLoading, setDetailLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [audioMap, setAudioMap] = useState<Record<string, SegmentAudioState>>({});
  const audioUrlsRef = useRef<Set<string>>(new Set());

  // 瀑布流排布：宽度由内容决定，位置由高度剖面贪心计算（同排卡片顶部也高低不齐）
  const listRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [containerWidth, setContainerWidth] = useState(0);
  const [positions, setPositions] = useState<{ x: number; y: number }[] | null>(null);
  const [contentHeight, setContentHeight] = useState(0);

  // 列表容器仅在「非加载中、有数据、不在详情页」时挂载；observer 必须跟随其挂载时机重新挂，
  // 否则首次挂载组件时容器不存在，containerWidth 永远为 0，卡片全部隐藏
  const activeMatters = useMemo(() => matters.filter((m) => !m.completedAt), [matters]);
  const doneMatters = useMemo(() => matters.filter((m) => m.completedAt), [matters]);
  const visibleMatters = tab === 'active' ? activeMatters : doneMatters;
  const listVisible = !detailLoading && !detailData && !loading && visibleMatters.length > 0;

  useEffect(() => {
    const el = listRef.current;
    if (!listVisible || !el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setContainerWidth(e.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [listVisible]);

  useEffect(() => {
    if (containerWidth <= 0 || visibleMatters.length === 0) return;
    const n = Math.max(1, Math.ceil(containerWidth / STEP));
    const profile = new Array<number>(n).fill(0);
    const pos: { x: number; y: number }[] = [];
    visibleMatters.forEach((_m, i) => {
      const el = cardRefs.current[i];
      const w = Math.min(el?.offsetWidth ?? CARD_WIDTH, containerWidth);
      const h = el?.offsetHeight ?? CARD_HEIGHT;
      const effW = Math.min(w + GAP, containerWidth); // 占位含右侧间距
      const maxStart = Math.max(0, containerWidth - effW);
      let bestX = 0;
      let bestY = Infinity;
      for (let x = 0; x <= maxStart; x += STEP) {
        const i0 = Math.floor(x / STEP);
        const i1 = Math.min(n, Math.ceil((x + effW) / STEP));
        let y = 0;
        for (let k = i0; k < i1; k++) y = Math.max(y, profile[k]);
        if (y < bestY - 0.5) { bestY = y; bestX = x; }
        if (bestY === 0) break; // 顶部已无更优位置
      }
      const i0 = Math.floor(bestX / STEP);
      const i1 = Math.min(n, Math.ceil((bestX + effW) / STEP));
      for (let k = i0; k < i1; k++) profile[k] = bestY + h + GAP;
      pos.push({ x: bestX, y: bestY });
    });
    setPositions(pos);
    setContentHeight(Math.max(0, Math.max(...profile) - GAP));
  }, [visibleMatters, containerWidth]);

  const refreshList = useCallback(async () => {
    setLoading(true);
    setPositions(null); // 数据变化后重排，避免旧坐标闪烁
    setMatters(await window.electron.matter.list());
    setLoading(false);
  }, []);

  // 进入页面：加载列表 + 补处理全部待归类记录后刷新
  useEffect(() => {
    void refreshList();
    let cancelled = false;
    setProcessing(true);
    processPendingRecords().then(() => {
      if (cancelled) return;
      setProcessing(false);
      void refreshList();
    });
    return () => { cancelled = true; };
  }, [refreshList]);

  // 离开详情/卸载时释放已创建的录音 Blob URL
  useEffect(() => {
    return () => {
      for (const url of audioUrlsRef.current) URL.revokeObjectURL(url);
      audioUrlsRef.current.clear();
      setAudioMap({});
    };
  }, [detailData]);

  const openDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setDetailTab('summary'); // 每次进入详情默认停在「事项总结」tab
    const data = await window.electron.matter.get(id);
    setDetailData(data);
    setDetailLoading(false);
  }, []);

  const handleRegenerate = useCallback(async () => {
    if (!detailData || regenerating) return;
    setRegenerating(true);
    await regenerateAnalysis(detailData.matter.id);
    setRegenerating(false);
    await openDetail(detailData.matter.id);
  }, [detailData, regenerating, openDetail]);

  /** 手动完结 / 重新打开；接受 id——详情页与卡片两处触发 */
  const doComplete = useCallback(async (id: string) => {
    await window.electron.matter.update(id, { completedAt: Date.now() });
    if (detailData?.matter.id === id) await openDetail(id); // 从详情页触发时同步刷新详情
    void refreshList();
  }, [detailData, openDetail, refreshList]);

  const doReopen = useCallback(async (id: string) => {
    await window.electron.matter.update(id, { completedAt: 0 });
    if (detailData?.matter.id === id) await openDetail(id);
    void refreshList();
  }, [detailData, openDetail, refreshList]);

  /** 卡片上直接完结/重开 */
  const handleCardToggle = useCallback((m: MatterListItem) => {
    if (m.completedAt > 0) {
      void doReopen(m.id);
      return;
    }
    void doComplete(m.id);
  }, [doComplete, doReopen]);

  /** 懒加载某段录音 → 显示 <audio> */
  const toggleAudio = useCallback(async (segmentId: string, hasAudio: boolean) => {
    if (!hasAudio || audioMap[segmentId]?.url) return;
    setAudioMap((m) => ({ ...m, [segmentId]: { loading: true, url: null } }));
    const ab = await window.electron.history.readAudio(segmentId);
    const url = ab ? URL.createObjectURL(new Blob([ab], { type: 'audio/wav' })) : null;
    if (url) audioUrlsRef.current.add(url);
    setAudioMap((m) => ({ ...m, [segmentId]: { loading: false, url } }));
  }, [audioMap]);

  const analysis = detailData ? parseAnalysis(detailData.matter.analysis) : null;

  /** 三源时间线：语音/便签/邮件按时间正序混排（图标+角标区分源） */
  const timeline = useMemo<TimelineItem[]>(() => {
    if (!detailData) return [];
    const items: TimelineItem[] = detailData.segments.map((r) => ({
      kind: r.asrModel === 'text-note' ? ('note' as const) : ('voice' as const),
      at: r.startedAt,
      record: r,
    }));
    for (const m of detailData.mailMessages ?? []) {
      items.push({ kind: 'mail', at: m.date ? new Date(m.date).getTime() || 0 : 0, entry: m });
    }
    return items.sort((a, b) => a.at - b.at);
  }, [detailData]);

  // ==================== 事项详情 ====================
  if (detailData) {
    const { matter, segments } = detailData;
    const busy = regenerating || matter.analysisStatus === 'processing';
    return (
      <div className="w-full">
        <button
          onClick={() => setDetailData(null)}
          className="flex items-center gap-1.5 text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text transition-colors mb-4"
        >
          <ArrowLeftIcon className="h-4 w-4" />
          <span>{t('back')}</span>
        </button>

        {/* 头部：事项名 + 元信息（两个 tab 共用常驻） */}
        <div className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface p-5 mb-4">
          <div className="flex items-start justify-between gap-3">
            <h4 className="text-lg font-semibold dark:text-claude-darkText text-claude-text break-words">{matter.name}</h4>
            <div className="shrink-0 flex items-center gap-1">
              {/* 手动完结 / 重新打开（完结=封版：不再参与归类提炼，同主题新内容另建新事项） */}
              {matter.completedAt ? (
                <button
                  onClick={() => { void doReopen(matter.id); }}
                  title={t('mtReopen')}
                  className="p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
                >
                  <ArrowUturnLeftIcon className="h-4 w-4" />
                </button>
              ) : (
                <button
                  onClick={() => { void doComplete(matter.id); }}
                  title={t('mtComplete')}
                  className="p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-accent hover:text-claude-accent dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
                >
                  <CheckCircleIcon className="h-4 w-4" />
                </button>
              )}
              <button
                onClick={() => { void handleRegenerate(); }}
                disabled={busy}
                title={t('mtRegenerateSummary')}
                className="shrink-0 p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ArrowPathIcon className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary flex-wrap">
            <span>{segments.length}{t(segments.length > 1 ? 'mtSegmentsPlural' : 'mtSegments')}</span>
            {(detailData.mailMessages?.length ?? 0) > 0 && (
              <>
                <span>·</span>
                <span>{detailData.mailMessages?.length}{t('mtMailsUnit')}</span>
              </>
            )}
            <span>·</span>
            <span>{t('mtUpdatedAt')} {dateTimeOf(matter.updatedAt)}</span>
            {matter.completedAt > 0 && (
              <span className="px-2 py-0.5 rounded-full dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted">
                {t('mtTabDone')} {dateOf(matter.completedAt)}
              </span>
            )}
            {matter.analysisStatus === 'failed' && (
              <span className="px-2 py-0.5 rounded-full bg-red-500/10 text-red-500">{t('mtSummaryFailedRetry')}</span>
            )}
          </div>
        </div>

        {/* tab 栏：事项总结 / 相关通话 */}
        <div className="mb-4 flex gap-1 p-1 w-fit rounded-xl dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted">
          {([['summary', t('mtSummaryTab')], ['segments', t('mtSegmentsTab')]] as const).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setDetailTab(key)}
              className={`px-3.5 py-1.5 text-sm rounded-lg transition-colors ${
                detailTab === key
                  ? 'dark:bg-claude-darkSurface bg-claude-surface dark:text-claude-darkText text-claude-text font-medium shadow-sm'
                  : 'dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {detailTab === 'summary' ? (
          /* 事项总结 tab：摘要 + 议题 / 讨论要点 / 决议 / 未决问题 */
          <div className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface p-5">
            {matter.summary && (
              <p className="text-sm leading-relaxed dark:text-claude-darkTextSecondary text-claude-textSecondary">{matter.summary}</p>
            )}
            <div className={matter.summary ? 'mt-4 space-y-4' : 'space-y-4'}>
              {analysis ? (
                <>
                  {ANALYSIS_SECTIONS.map(({ key, labelKey, dot }) => {
                    const items = analysis[key];
                    if (!items || items.length === 0) return null;
                    return (
                      <div key={key}>
                        <div className="flex items-center gap-1.5 mb-1.5">
                          <span className={`w-2 h-2 rounded-full ${dot}`} />
                          <span className="text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary">{t(labelKey)}</span>
                        </div>
                        <ul className="space-y-1">
                          {items.map((item, i) => (
                            <li key={i} className="flex gap-2 text-sm leading-relaxed dark:text-claude-darkText text-claude-text">
                              <span className="dark:text-claude-darkTextSecondary text-claude-textSecondary shrink-0">•</span>
                              <span className="break-words">{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                  {/* 未决问题：纯展示（随总结再生成刷新） */}
                  {analysis.openQuestions.length > 0 && (
                    <div>
                      <div className="flex items-center gap-1.5 mb-1.5">
                        <span className="w-2 h-2 rounded-full bg-rose-500" />
                        <span className="text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('mtSectionOpenQuestions')}</span>
                      </div>
                      <ul className="space-y-1.5">
                        {analysis.openQuestions.map((q, i) => (
                          <li key={i}>
                            <div className="flex items-start gap-2 text-sm leading-relaxed dark:text-claude-darkText text-claude-text">
                              <span className="dark:text-claude-darkTextSecondary text-claude-textSecondary shrink-0">•</span>
                              <span className="break-words flex-1">{q}</span>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {busy ? t('mtGeneratingSummary') : t('mtNoSummary')}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* 相关片段 tab：三源时间线（语音/便签/邮件按时间混排，图标区分源） */
          <div className="space-y-3">
          {timeline.map((item) => {
            if (item.kind === 'mail') {
              const m = item.entry;
              return (
                <div key={`mail-${m.id}`} className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface p-4">
                  <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                    <span className="text-xs px-2 py-0.5 rounded-full dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted dark:text-claude-darkTextSecondary text-claude-textSecondary shrink-0">
                      {dateTimeOf(item.at)}
                    </span>
                    <span className="flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent shrink-0">
                      <EnvelopeIcon className="h-3.5 w-3.5" />
                      <span>{t('mtSourceMail')}</span>
                    </span>
                    {onShowMailAt && (
                      <button
                        onClick={() => onShowMailAt(m.folder, m.uid)}
                        className="text-xs px-2 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20 transition-colors shrink-0"
                      >
                        {t('mtMailOpen')}
                      </button>
                    )}
                  </div>
                  <div className="text-sm font-medium dark:text-claude-darkText text-claude-text break-words">
                    {m.subject || t('mtSourceMail')}
                  </div>
                  <div className="mt-0.5 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary truncate">
                    {m.from} · {m.folder === 'INBOX' ? t('mailFolderInbox') : m.folder}
                  </div>
                  {m.snippet && (
                    <p className="mt-1.5 text-sm leading-relaxed dark:text-claude-darkTextSecondary text-claude-textSecondary break-words">{m.snippet}</p>
                  )}
                </div>
              );
            }
            const r = item.record;
            const isNote = item.kind === 'note';
            const audio = audioMap[r.id];
            return (
              <div key={r.id} className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface p-4">
                <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                  <span className="text-xs px-2 py-0.5 rounded-full dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted dark:text-claude-darkTextSecondary text-claude-textSecondary shrink-0">
                    {dateTimeOf(r.startedAt)}
                  </span>
                  {isNote ? (
                    <span className="flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent shrink-0">
                      <PencilIcon className="h-3.5 w-3.5" />
                      <span>{t('mtSourceNote')}</span>
                    </span>
                  ) : (
                    <>
                      <span className="text-sm font-medium dark:text-claude-darkText text-claude-text tabular-nums">
                        {timeOf(r.startedAt)} – {timeOf(r.endedAt)}
                      </span>
                      <span className="text-xs px-1.5 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent shrink-0">
                        {durationText(r.durationMs)}
                      </span>
                      {r.audioPath && (
                        <button
                          onClick={() => { void toggleAudio(r.id, !!r.audioPath); }}
                          className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20 transition-colors shrink-0"
                        >
                          <SpeakerWaveIcon className="h-3.5 w-3.5" />
                          <span>{audio?.url ? t('collapse') : t('tlPlayAudio')}</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
                {/* 录音播放器紧跟头部行（听录音按钮正下方），避免长文本把它挤到卡片底部 */}
                {audio?.loading && (
                  <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('tlLoadingAudio')}</div>
                )}
                {audio?.url && (
                  <audio controls src={audio.url} className="mb-2 w-full" />
                )}
                <p className="text-sm leading-relaxed dark:text-claude-darkTextSecondary text-claude-textSecondary whitespace-pre-wrap break-words">{r.text}</p>
              </div>
            );
          })}
          </div>
        )}

      </div>
    );
  }

  // ==================== 事项瀑布流 ====================
  if (detailLoading) {
    return <div className="py-12 text-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('loading')}</div>;
  }

  return (
    <div>
      {/* 工具行：进行中/已完结双 tab（进行中优先展示）+ 周报生成入口 */}
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex gap-1 p-1 rounded-xl dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted">
          {([['active', t('mtTabActive'), activeMatters.length], ['done', t('mtTabDone'), doneMatters.length]] as const).map(
            ([key, label, count]) => (
              <button
                key={key}
                onClick={() => setTab(key)}
                className={`px-3.5 py-1.5 text-sm rounded-lg transition-colors ${
                  tab === key
                    ? 'dark:bg-claude-darkSurface bg-claude-surface dark:text-claude-darkText text-claude-text font-medium shadow-sm'
                    : 'dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text'
                }`}
              >
                {label} {count}
              </button>
            )
          )}
        </div>
        <button
          onClick={() => setReportOpen(true)}
          className="flex shrink-0 items-center gap-1.5 rounded-lg bg-claude-accent px-3.5 py-1.5 text-sm font-medium text-white transition-colors hover:bg-claude-accent/90"
        >
          <DocumentTextIcon className="h-4 w-4" />
          <span>{t('mtWeeklyReportBtn')}</span>
        </button>
      </div>

      {processing && (
        <div className="mb-4 flex items-center gap-2 text-sm text-claude-accent">
          <ArrowPathIcon className="h-4 w-4 animate-spin" />
          <span>{t('mtProcessing')}</span>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('loading')}</div>
      ) : visibleMatters.length === 0 ? (
        <div className="py-12 text-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {t(tab === 'active' ? 'mtEmpty' : 'mtEmptyDone')}
        </div>
      ) : (
        <div
          ref={listRef}
          className="relative"
          style={{ height: positions && positions.length === visibleMatters.length ? contentHeight : undefined }}
        >
          {visibleMatters.map((m, i) => {
            const pos = positions?.[i];
            const isDone = m.completedAt > 0;
            const cardAnalysis = parseAnalysis(m.analysis);
            const openQuestions = cardAnalysis?.openQuestions ?? [];
            return (
              <button
                key={m.id}
                ref={(el) => { cardRefs.current[i] = el; }}
                onClick={() => { void openDetail(m.id); }}
                style={{
                  width: CARD_WIDTH,
                  left: pos?.x ?? 0,
                  top: pos?.y ?? 0,
                  visibility: pos ? 'visible' : 'hidden',
                }}
                className={`group absolute max-w-full flex flex-col overflow-hidden text-left rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface p-4 hover:border-claude-accent/60 transition-colors ${
                  isDone ? 'opacity-75 hover:opacity-100' : ''
                }`}
              >
                <h4 className="text-sm font-semibold dark:text-claude-darkText text-claude-text break-words line-clamp-2">{m.name}</h4>
                {m.summary && (
                  <p className="mt-1.5 text-sm leading-relaxed dark:text-claude-darkTextSecondary text-claude-textSecondary line-clamp-2 break-words">{m.summary}</p>
                )}
                {/* 未决问题逐条上卡片（灰·问号，与详情页未决问题区语义一致） */}
                {openQuestions.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {openQuestions.map((q, qi) => (
                      <div
                        key={qi}
                        title={q}
                        className="flex items-start gap-1.5 rounded-md px-1.5 py-1 text-xs leading-snug dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted dark:text-claude-darkTextSecondary text-claude-textSecondary"
                      >
                        <QuestionMarkCircleIcon className="mt-0.5 h-3 w-3 shrink-0 opacity-60" />
                        <span className="min-w-0 break-words line-clamp-2">
                          {q}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-auto pt-2 flex items-center gap-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary flex-wrap">
                  {/* 直接完结/重开（免进详情）：卡片 button 内嵌交互元素用 span+stopPropagation
                      （同 MailView 目录星标惯例，HTML 不允许 button 嵌 button） */}
                  <span
                    onClick={(e) => { e.stopPropagation(); handleCardToggle(m); }}
                    title={isDone ? t('mtReopen') : t('mtComplete')}
                    className={`shrink-0 inline-flex items-center justify-center rounded-md cursor-pointer dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-accent dark:hover:text-claude-accent transition-opacity ${
                      isDone ? 'opacity-60 hover:opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    {isDone
                      ? <ArrowUturnLeftIcon className="h-3.5 w-3.5" />
                      : <CheckCircleIcon className="h-3.5 w-3.5" />}
                  </span>
                  <span>{m.segmentCount}{t(m.segmentCount > 1 ? 'mtSegmentsPlural' : 'mtSegments')}</span>
                  {(m.mailCount ?? 0) > 0 && (
                    <>
                      <span>·</span>
                      <span>{m.mailCount}{t('mtMailsUnit')}</span>
                    </>
                  )}
                  <span>·</span>
                  <span>{dateTimeOf(m.updatedAt)}</span>
                  {isDone && (
                    <span className="px-1.5 py-0.5 rounded-full dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted">
                      {t('mtTabDone')} {dateOf(m.completedAt)}
                    </span>
                  )}
                  {m.analysisStatus === 'processing' && (
                    <span className="flex items-center gap-1 text-claude-accent">
                      <ArrowPathIcon className="h-3 w-3 animate-spin" />
                      <span>{t('mtGenerating')}</span>
                    </span>
                  )}
                  {m.analysisStatus === 'failed' && (
                    <span className="px-1.5 py-0.5 rounded-full bg-red-500/10 text-red-500">{t('mtFailed')}</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {reportOpen && <WeeklyReportModal onClose={() => setReportOpen(false)} />}
    </div>
  );
};

export default MattersTab;
