import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { ChevronLeftIcon, ChevronRightIcon, ArrowLeftIcon, SpeakerWaveIcon, ClipboardDocumentIcon, ClipboardDocumentCheckIcon, TrashIcon } from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import type { VoiceHistoryRecord } from '../../types/electron';

// 卡片预览文本截取长度
const PREVIEW_LIMIT = 60;

/** 复制文本到剪贴板（navigator.clipboard 优先，execCommand 兜底） */
const copyText = async (text: string): Promise<boolean> => {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* ignore */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
};

interface ListAudioState {
  loading: boolean;
  url: string | null;
}

/** 两击确认删除按钮：第一次点击进入确认态（红色「确认删除」），再点执行；2.5 秒未确认自动还原 */
const DeleteButton: React.FC<{ confirming: boolean; onClick: () => void }> = ({ confirming, onClick }) => (
  <button
    onClick={(e) => { e.stopPropagation(); onClick(); }}
    title={i18nService.t('tlDeleteRecordAudio')}
    className={confirming
      ? 'flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-red-500/10 text-red-500 hover:bg-red-500/20 transition-colors shrink-0'
      : 'p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-red-500 dark:hover:text-red-500 dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors shrink-0'}
  >
    <TrashIcon className={confirming ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
    {confirming && <span>{i18nService.t('tlConfirmDelete')}</span>}
  </button>
);

/** ASR 引擎显示名（i18n 键映射兜底；运行时再叠加主进程注册表清单名称，覆盖用户自定义模型。
 *  meeting: 前缀转写单独处理） */
const ASR_MODEL_LABEL_KEYS: Record<string, string> = {
  'zipformer-small-ctc-zh': 'asrModelLite',
  'zipformer-multi-zh-hans': 'asrModelPro',
  'zipformer-wenetspeech': 'asrModelFull',
  'zipformer-small-bilingual-zh-en': 'asrModelBilingual',
};

const pad = (n: number) => String(n).padStart(2, '0');
const dateKeyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeOf = (ts: number) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const durationText = (ms: number) => {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m === 0) return `${s}${i18nService.t('tlDurSec')}`;
  return `${m}${i18nService.t('tlDurMin')}${s}${i18nService.t('tlDurSec')}`;
};

const TimelineTab: React.FC = () => {
  // zh 仅用于日期本地化格式（toLocaleDateString 的 locale 参数）
  const zh = i18nService.getLanguage() === 'zh';
  const t = (k: string) => i18nService.t(k);
  // 语言变化时刷新界面
  const [, forceUpdate] = useState(0);
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => forceUpdate(n => n + 1));
    return unsubscribe;
  }, []);
  const todayKey = dateKeyOf(new Date());

  const [selectedDate, setSelectedDate] = useState(todayKey);
  const [records, setRecords] = useState<VoiceHistoryRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<VoiceHistoryRecord | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  // ASR 注册表清单（模型显示名叠加：覆盖用户自定义模型，热刷新跟随）
  const [asrNameMap, setAsrNameMap] = useState<Record<string, string>>({});
  useEffect(() => {
    const loadNames = () => {
      void window.electron.asr.listModels().then((list) => {
        if (!Array.isArray(list)) return;
        const map: Record<string, string> = {};
        for (const m of list) map[m.id] = i18nService.getLanguage() === 'en' ? m.nameEn : m.name;
        setAsrNameMap(map);
      }).catch(() => { /* 静态键映射兜底 */ });
    };
    loadNames();
    return window.electron.asr.onListChanged(loadNames);
  }, []);
  const firstRecordHourRef = useRef<HTMLDivElement | null>(null);

  // 列表卡片：懒加载录音（缓存 Blob URL）+ 复制反馈
  const [listAudioMap, setListAudioMap] = useState<Record<string, ListAudioState>>({});
  const [expandedAudioId, setExpandedAudioId] = useState<string | null>(null);
  const listAudioUrlsRef = useRef<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  // 两击确认删除：确认态记录 id + 自动还原定时器
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const deleteTimerRef = useRef<number | null>(null);

  // 选中日期的记录列表
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void window.electron.history.getDay(selectedDate).then((rows) => {
      if (cancelled) return;
      setRecords(rows);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [selectedDate]);

  // 记录加载完成后滚动到当天第一条记录所在的小时段
  useEffect(() => {
    if (!loading && records.length > 0) {
      firstRecordHourRef.current?.scrollIntoView({ block: 'center' });
    }
  }, [loading, selectedDate]);

  // 详情录音：懒加载 WAV → Blob URL（CSP media-src 允许 blob:）
  useEffect(() => {
    if (!detail || !detail.audioPath) { setAudioUrl(null); setAudioLoading(false); return; }
    let cancelled = false;
    let createdUrl: string | null = null;
    setAudioLoading(true);
    void window.electron.history.readAudio(detail.id).then((ab) => {
      if (cancelled) return;
      if (ab) {
        createdUrl = URL.createObjectURL(new Blob([ab], { type: 'audio/wav' }));
        setAudioUrl(createdUrl);
      } else {
        setAudioUrl(null);
      }
      setAudioLoading(false);
    });
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [detail]);

  const shiftDate = (delta: number) => {
    const d = new Date(`${selectedDate}T00:00:00`);
    d.setDate(d.getDate() + delta);
    setSelectedDate(dateKeyOf(d));
  };

  // 切换日期/卸载时释放列表卡片已创建的录音 Blob URL
  useEffect(() => {
    return () => {
      for (const url of listAudioUrlsRef.current) URL.revokeObjectURL(url);
      listAudioUrlsRef.current.clear();
      setListAudioMap({});
      setExpandedAudioId(null);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (deleteTimerRef.current !== null) window.clearTimeout(deleteTimerRef.current);
      setConfirmDeleteId(null);
    };
  }, [selectedDate]);

  /** 列表卡片懒加载并展开/收起录音 */
  const toggleListAudio = useCallback(async (id: string, hasAudio: boolean) => {
    if (!hasAudio) return;
    if (expandedAudioId === id) {
      setExpandedAudioId(null);
      return;
    }
    setExpandedAudioId(id);
    if (!listAudioMap[id]?.url) {
      setListAudioMap((m) => ({ ...m, [id]: { loading: true, url: null } }));
      const ab = await window.electron.history.readAudio(id);
      const url = ab ? URL.createObjectURL(new Blob([ab], { type: 'audio/wav' })) : null;
      if (url) listAudioUrlsRef.current.add(url);
      setListAudioMap((m) => ({ ...m, [id]: { loading: false, url } }));
    }
  }, [expandedAudioId, listAudioMap]);

  /** 列表卡片一键复制文本（成功后图标短暂变勾） */
  const handleCopyText = useCallback(async (r: VoiceHistoryRecord) => {
    const ok = await copyText(r.text);
    if (ok) {
      setCopiedId(r.id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1500);
    }
  }, []);

  /** 删除记录（文本 + 录音）：两击确认；成功后同步列表、详情与已加载的音频缓存 */
  const handleDelete = useCallback(async (id: string) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      if (deleteTimerRef.current !== null) window.clearTimeout(deleteTimerRef.current);
      deleteTimerRef.current = window.setTimeout(() => setConfirmDeleteId(null), 2500);
      return;
    }
    if (deleteTimerRef.current !== null) { window.clearTimeout(deleteTimerRef.current); deleteTimerRef.current = null; }
    setConfirmDeleteId(null);
    const r = await window.electron.history.deleteRecord(id);
    if (!r?.success) {
      try { window.dispatchEvent(new CustomEvent('app:showToast', { detail: t('tlDeleteFailed') })); } catch { /* ignore */ }
      return;
    }
    setRecords((rs) => rs.filter((x) => x.id !== id));
    if (detail?.id === id) setDetail(null);
    const st = listAudioMap[id];
    if (st?.url) { URL.revokeObjectURL(st.url); listAudioUrlsRef.current.delete(st.url); }
    setListAudioMap((m) => { const n = { ...m }; delete n[id]; return n; });
    if (expandedAudioId === id) setExpandedAudioId(null);
  }, [confirmDeleteId, detail?.id, expandedAudioId, listAudioMap]);

  const dayTitle = useMemo(
    () => new Date(`${selectedDate}T00:00:00`).toLocaleDateString(zh ? 'zh-CN' : 'en-US', {
      year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
    }),
    [selectedDate, zh]
  );

  // 按开始时刻的小时分桶（日视图时间轴落点）
  const recordsByHour = useMemo(() => {
    const map = new Map<number, VoiceHistoryRecord[]>();
    for (const r of records) {
      const h = new Date(r.startedAt).getHours();
      const list = map.get(h);
      if (list) list.push(r);
      else map.set(h, [r]);
    }
    return map;
  }, [records]);

  // 当天最早记录所在的小时（用于滚动定位）
  const firstRecordHour = useMemo(() => {
    if (records.length === 0) return -1;
    return new Date(records[0].startedAt).getHours();
  }, [records]);

  // 会议转写记录（asrModel 形如 "meeting:xxx"）：显示「会议」而非底层引擎名；
  // 其余模型显示名优先注册表清单（含用户自定义），静态 i18n 键映射兜底
  const asrLabel = (model: string) =>
    model.startsWith('meeting:')
      ? t('tlMeeting')
      : (asrNameMap[model] || (ASR_MODEL_LABEL_KEYS[model] ? t(ASR_MODEL_LABEL_KEYS[model]) : model));

  // ==================== 详情视图 ====================
  if (detail) {
    return (
      <div className="max-w-2xl">
        <button
          onClick={() => setDetail(null)}
          className="flex items-center gap-1.5 text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text transition-colors mb-4"
        >
          <ArrowLeftIcon className="h-4 w-4" />
          <span>{t('back')}</span>
        </button>

        <div className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface p-5">
          <div className="flex items-center justify-between gap-3 mb-1">
            <h4 className="text-base font-semibold dark:text-claude-darkText text-claude-text">
              {timeOf(detail.startedAt)} – {timeOf(detail.endedAt)}
            </h4>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs px-2 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent">
                {durationText(detail.durationMs)}
              </span>
              <DeleteButton confirming={confirmDeleteId === detail.id} onClick={() => void handleDelete(detail.id)} />
            </div>
          </div>
          <div className="flex items-center gap-2 mb-5">
            <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{dayTitle}</span>
            <span className="text-xs px-2 py-0.5 rounded-full dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {asrLabel(detail.asrModel)}
            </span>
          </div>

          {/* 录音回放 */}
          <div className="mb-5">
            <div className="flex items-center gap-1.5 text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
              <SpeakerWaveIcon className="h-4 w-4" />
              <span>{t('tlRecordingPlayback')}</span>
            </div>
            {audioLoading ? (
              <div className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('loading')}</div>
            ) : audioUrl ? (
              <audio controls src={audioUrl} className="w-full" />
            ) : (
              <div className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('tlNoRecording')}</div>
            )}
          </div>

          {/* 完整说话内容 */}
          <div>
            <div className="text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-2">
              {t('tlTranscript')}
            </div>
            <div className="rounded-lg dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted p-4 text-sm leading-relaxed dark:text-claude-darkText text-claude-text whitespace-pre-wrap break-words">
              {detail.text || t('tlEmptyContent')}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== 日视图（24 小时时间轴） ====================
  const isToday = selectedDate === todayKey;
  const currentHour = new Date().getHours();

  return (
    <div className="max-w-3xl">
      {/* 日期导航 */}
      <div className="flex items-center gap-2 mb-5 flex-wrap">
        <button
          onClick={() => shiftDate(-1)}
          className="p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
        >
          <ChevronLeftIcon className="h-4 w-4" />
        </button>
        <span className="text-base font-semibold dark:text-claude-darkText text-claude-text min-w-[180px] text-center">{dayTitle}</span>
        <button
          onClick={() => shiftDate(1)}
          className="p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
        >
          <ChevronRightIcon className="h-4 w-4" />
        </button>
        {!isToday && (
          <button
            onClick={() => setSelectedDate(todayKey)}
            className="px-2.5 py-1 rounded-full text-xs bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20 transition-colors"
          >
            {t('today')}
          </button>
        )}
        <div className="ml-auto flex items-center gap-3">
          {records.length > 0 && (
            <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {records.length}{t(records.length > 1 ? 'tlSessionsPlural' : 'tlSessions')}
            </span>
          )}
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => { if (e.target.value) setSelectedDate(e.target.value); }}
            className="px-2.5 py-1.5 text-sm rounded-lg border dark:border-claude-darkBorder border-claude-border bg-white dark:bg-claude-darkInput text-claude-text dark:text-claude-darkText [color-scheme:light] dark:[color-scheme:dark]"
          />
        </div>
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {t('loading')}
        </div>
      ) : records.length === 0 ? (
        <div className="py-12 text-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
          {t('tlNoRecordsToday')}
        </div>
      ) : (
        <div>
          {Array.from({ length: 24 }, (_, h) => {
            const hourRecords = recordsByHour.get(h) ?? [];
            const isCurrentHour = isToday && h === currentHour;
            return (
              <div
                key={h}
                ref={h === firstRecordHour ? firstRecordHourRef : undefined}
                className="flex gap-4 pt-1.5"
              >
                <div className="w-12 shrink-0 text-right">
                  <span className={`text-xs tabular-nums ${isCurrentHour ? 'text-claude-accent font-semibold' : 'dark:text-claude-darkTextSecondary text-claude-textSecondary'}`}>
                    {pad(h)}:00
                  </span>
                </div>
                <div className="flex-1 min-h-6 border-t border-l pl-4 pb-3 space-y-3 border-claude-border/60 dark:border-claude-darkBorder/40">
                  {hourRecords.map((r) => {
                    const audio = listAudioMap[r.id];
                    const audioOpen = expandedAudioId === r.id;
                    return (
                      <div
                        key={r.id}
                        onClick={() => setDetail(r)}
                        className="cursor-pointer w-full text-left rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface p-4 hover:border-claude-accent/60 transition-colors"
                      >
                        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                          <span className="text-sm font-medium dark:text-claude-darkText text-claude-text tabular-nums">
                            {timeOf(r.startedAt)} – {timeOf(r.endedAt)}
                          </span>
                          <span className="text-xs px-1.5 py-0.5 rounded-full bg-claude-accent/10 text-claude-accent shrink-0">
                            {durationText(r.durationMs)}
                          </span>
                          {r.asrModel.startsWith('meeting:') && (
                            <span className="text-xs px-1.5 py-0.5 rounded-full dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted dark:text-claude-darkTextSecondary text-claude-textSecondary shrink-0">
                              {t('tlMeeting')}
                            </span>
                          )}
                          <div className="ml-auto flex items-center gap-1">
                            <button
                              onClick={(e) => { e.stopPropagation(); void handleCopyText(r); }}
                              title={t('tlCopyText')}
                              className="p-1.5 rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-claude-darkText hover:text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
                            >
                              {copiedId === r.id ? (
                                <ClipboardDocumentCheckIcon className="h-4 w-4 text-claude-accent" />
                              ) : (
                                <ClipboardDocumentIcon className="h-4 w-4" />
                              )}
                            </button>
                            <DeleteButton confirming={confirmDeleteId === r.id} onClick={() => void handleDelete(r.id)} />
                            {r.audioPath && (
                              <button
                                onClick={(e) => { e.stopPropagation(); void toggleListAudio(r.id, !!r.audioPath); }}
                                className="flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-claude-accent/10 text-claude-accent hover:bg-claude-accent/20 transition-colors shrink-0"
                              >
                                <SpeakerWaveIcon className="h-3.5 w-3.5" />
                                <span>{audioOpen ? t('collapse') : t('tlPlayAudio')}</span>
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-sm leading-relaxed dark:text-claude-darkTextSecondary text-claude-textSecondary line-clamp-2 break-words">
                          {r.text.length > PREVIEW_LIMIT ? r.text.slice(0, PREVIEW_LIMIT) + '…' : r.text}
                        </p>
                        {audioOpen && (
                          <div onClick={(e) => e.stopPropagation()}>
                            {audio?.loading ? (
                              <div className="mt-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('tlLoadingAudio')}</div>
                            ) : audio?.url ? (
                              <audio controls src={audio.url} className="mt-2 w-full" />
                            ) : (
                              <div className="mt-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('tlNoRecording')}</div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default TimelineTab;
