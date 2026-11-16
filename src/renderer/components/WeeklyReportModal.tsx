// 周报生成 Modal：时间范围选择（本周/上周/自定义）→ 素材概览 → LLM 生成 Markdown 草稿（可编辑/复制/重新生成）。
// 增强（temp-code/weekly-report-enhance-design.md）：自定义起止日期、输出模板（kv 持久化）、生成历史自动存档与载入。
import React, { useState, useEffect, useCallback } from 'react';
import { XMarkIcon, ArrowPathIcon, ClockIcon, ChevronDownIcon, TrashIcon } from '@heroicons/react/24/outline';
import { i18nService } from '../services/i18n';
import { apiService } from '../services/api';
import { localStore } from '../services/store';
import { getReportRange, collectSource, generateWeeklyReport } from '../services/reportService';
import type { ReportRangeKey } from '../services/reportService';

interface WeeklyReportModalProps {
  onClose: () => void;
}

/** 输出模板 kv 键（存对象 {text} 走 store:patch 局部更新） */
const TEMPLATE_KEY = 'weekly_report_template';

const toISODate = (ts: number): string => {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const fmtHistoryTime = (ts: number): string => {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const WeeklyReportModal: React.FC<WeeklyReportModalProps> = ({ onClose }) => {
  const zh = i18nService.getLanguage() === 'zh';
  const t = i18nService.t.bind(i18nService);

  const [rangeKey, setRangeKey] = useState<ReportRangeKey>('thisWeek');
  // 自定义起止默认：本周一 ~ 今天
  const [customFrom, setCustomFrom] = useState(() => toISODate(getReportRange('thisWeek').start));
  const [customTo, setCustomTo] = useState(() => toISODate(Date.now()));
  const [stats, setStats] = useState<{ records: number; matters: number } | null>( null);
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // 输出模板（可选，kv 持久化）
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateText, setTemplateText] = useState('');
  // 生成历史（自动存档，可载入/删除）
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyList, setHistoryList] = useState<Array<{ id: string; title: string; createdAt: number }>>([]);

  const llmOk = apiService.isLlmConfigured();
  const range = getReportRange(rangeKey, { from: customFrom, to: customTo });
  const rangeInvalid = rangeKey === 'custom' && !!customFrom && !!customTo && customTo < customFrom;

  // 模板初始载入（存档值 → 折叠区）
  useEffect(() => {
    void localStore.getItem<{ text?: string }>(TEMPLATE_KEY).then((v) => {
      if (v?.text) setTemplateText(v.text);
    }).catch(() => { /* ignore */ });
  }, []);

  // 范围切换即刷新素材概览（不触发生成）；自定义随日期实时刷新
  useEffect(() => {
    let cancelled = false;
    if (rangeInvalid) return;
    setStats(null);
    collectSource(range).then((s) => {
      if (cancelled) return;
      setStats({ records: s.records.length, matters: s.activeMatterIds.size });
    }).catch(() => {
      if (!cancelled) setStats({ records: 0, matters: 0 });
    });
    return () => { cancelled = true; };
  }, [range.start, range.end]);

  const refreshHistory = useCallback(() => {
    void window.electron.report.list().then((rows) => setHistoryList(rows ?? [])).catch(() => { /* ignore */ });
  }, []);

  useEffect(() => {
    if (historyOpen) refreshHistory();
  }, [historyOpen, refreshHistory]);

  // Esc 关闭（顶层独立弹窗，冒泡阶段监听）
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onClose]);

  const handleGenerate = useCallback(async () => {
    if (generating || rangeInvalid) return;
    setGenerating(true);
    setError(null);
    setResult('');
    setCopied(false);
    try {
      const md = await generateWeeklyReport(getReportRange(rangeKey, { from: customFrom, to: customTo }), zh, templateText);
      setResult(md);
      // 生成成功自动存档（静默失败不打扰）
      void window.electron.report.save({ title: range.label, rangeStart: range.start, rangeEnd: range.end, content: md })
        .then(() => { if (historyOpen) refreshHistory(); })
        .catch(() => { /* ignore */ });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('wrGenFailed'));
    } finally {
      setGenerating(false);
    }
    // range 为每次渲染新对象，取标量值进依赖
  }, [generating, rangeKey, customFrom, customTo, zh, templateText, rangeInvalid, range.label, range.start, range.end, historyOpen, refreshHistory]);

  const handleCopy = useCallback(async () => {
    if (!result.trim()) return;
    try {
      await navigator.clipboard.writeText(result);
    } catch {
      // 非安全上下文兜底：选中 textarea + execCommand
      const ta = document.querySelector<HTMLTextAreaElement>('#weekly-report-result');
      if (ta) { ta.select(); document.execCommand('copy'); }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }, [result]);

  /** 模板失焦保存（kv 局部更新 {text}） */
  const saveTemplate = useCallback(() => {
    void localStore.patchItem(TEMPLATE_KEY, { text: templateText }).catch(() => { /* ignore */ });
  }, [templateText]);

  const loadHistory = useCallback(async (id: string) => {
    try {
      const row = await window.electron.report.get(id);
      if (row?.content) {
        setResult(row.content);
        setCopied(false);
        setError(null);
      }
    } catch { /* ignore */ }
  }, []);

  const deleteHistory = useCallback(async (id: string) => {
    try {
      await window.electron.report.delete(id);
      refreshHistory();
    } catch { /* ignore */ }
  }, [refreshHistory]);

  const empty = stats !== null && stats.records === 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex max-h-[82vh] w-[720px] max-w-full flex-col rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface shadow-2xl">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b dark:border-claude-darkBorder border-claude-border px-5 py-3.5">
          <h3 className="text-base font-semibold dark:text-claude-darkText text-claude-text">{t('weeklyReportTitle')}</h3>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover dark:hover:text-claude-darkText hover:text-claude-text"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        {/* 控制行：范围选择 + 自定义日期 + 素材概览 + 历史/生成 */}
        <div className="flex flex-wrap items-center gap-3 px-5 py-3.5">
          <select
            value={rangeKey}
            onChange={(e) => setRangeKey(e.target.value as ReportRangeKey)}
            className="rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkInput bg-white px-3 py-1.5 text-sm dark:text-claude-darkText text-claude-text"
          >
            <option value="thisWeek">{t('weeklyReportThisWeek')}</option>
            <option value="lastWeek">{t('weeklyReportLastWeek')}</option>
            <option value="custom">{t('weeklyReportCustom')}</option>
          </select>
          {rangeKey === 'custom' && (
            <span className="flex items-center gap-1.5">
              <input
                type="date"
                value={customFrom}
                max={customTo || undefined}
                onChange={(e) => setCustomFrom(e.target.value)}
                aria-label={t('weeklyReportDateFrom')}
                className="rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkInput bg-white px-2.5 py-1.5 text-sm dark:text-claude-darkText text-claude-text"
              />
              <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">~</span>
              <input
                type="date"
                value={customTo}
                min={customFrom || undefined}
                onChange={(e) => setCustomTo(e.target.value)}
                aria-label={t('weeklyReportDateTo')}
                className="rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkInput bg-white px-2.5 py-1.5 text-sm dark:text-claude-darkText text-claude-text"
              />
            </span>
          )}
          <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {range.label} ·{' '}
            {stats
              ? `${stats.records}${t(stats.records > 1 ? 'wrRecordsPlural' : 'wrRecords')} · ${stats.matters}${t(stats.matters > 1 ? 'wrMattersPlural' : 'wrMatters')}`
              : t('wrStatsLoading')}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={() => { setHistoryOpen((v) => !v); setTemplateOpen(false); }}
              className="flex items-center gap-1.5 rounded-lg border dark:border-claude-darkBorder border-claude-border px-3 py-1.5 text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors dark:hover:text-claude-darkText hover:text-claude-text"
            >
              <ClockIcon className="h-3.5 w-3.5" />
              <span>{t('weeklyReportHistory')}</span>
            </button>
            {result && !generating && (
              <button
                onClick={() => { void handleGenerate(); }}
                disabled={generating}
                className="flex items-center gap-1.5 rounded-lg border dark:border-claude-darkBorder border-claude-border px-3 py-1.5 text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors dark:hover:text-claude-darkText hover:text-claude-text disabled:opacity-50"
              >
                <ArrowPathIcon className="h-3.5 w-3.5" />
                <span>{t('weeklyReportRegenerate')}</span>
              </button>
            )}
            <button
              onClick={() => { void handleGenerate(); }}
              disabled={generating || !llmOk || empty || rangeInvalid}
              className="rounded-lg bg-claude-accent px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-claude-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {generating ? t('weeklyReportGenerating') : t('weeklyReportGenerate')}
            </button>
          </div>
        </div>

        {/* 输出模板（可选，折叠） */}
        <div className="border-b dark:border-claude-darkBorder border-claude-border px-5">
          <button
            onClick={() => { setTemplateOpen((v) => !v); setHistoryOpen(false); }}
            className="flex w-full items-center gap-1.5 py-2 text-left text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary transition-colors dark:hover:text-claude-darkText hover:text-claude-text"
          >
            <ChevronDownIcon className={`h-3.5 w-3.5 transition-transform ${templateOpen ? 'rotate-180' : ''}`} />
            <span>{t('weeklyReportTemplate')}</span>
          </button>
          {templateOpen && (
            <div className="pb-3">
              <textarea
                value={templateText}
                onChange={(e) => setTemplateText(e.target.value)}
                onBlur={saveTemplate}
                spellCheck={false}
                placeholder={'## 本周工作\n## 关键进展与决议\n## 待跟进事项\n## 下周计划'}
                className="h-28 w-full resize-none rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkInput bg-white p-3 font-mono text-[13px] leading-relaxed dark:text-claude-darkText text-claude-text outline-none focus:border-claude-accent/60"
              />
              <p className="mt-1.5 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('weeklyReportTemplateHint')}</p>
            </div>
          )}
        </div>

        {/* 历史列表（生成成功自动存档） */}
        {historyOpen && (
          <div className="max-h-40 overflow-y-auto border-b dark:border-claude-darkBorder border-claude-border px-5 py-2">
            {historyList.length === 0 ? (
              <p className="py-2 text-center text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">{t('weeklyReportHistoryEmpty')}</p>
            ) : historyList.map((row) => (
              <div key={row.id} className="group flex items-center gap-2 rounded-lg px-2 py-1.5 dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover">
                <button
                  onClick={() => { void loadHistory(row.id); }}
                  className="min-w-0 flex-1 truncate text-left text-xs dark:text-claude-darkText text-claude-text"
                  title={row.title}
                >
                  <span className="mr-2 dark:text-claude-darkTextSecondary text-claude-textSecondary">{fmtHistoryTime(row.createdAt)}</span>
                  {row.title}
                </button>
                <button
                  onClick={() => { void deleteHistory(row.id); }}
                  title={t('weeklyReportDelete')}
                  className="rounded p-1 opacity-0 transition-opacity group-hover:opacity-100 dark:text-claude-darkTextSecondary text-claude-textSecondary dark:hover:text-red-400 hover:text-red-500"
                >
                  <TrashIcon className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* 主体：提示 / 生成中 / 结果编辑 */}
        <div className="flex min-h-[300px] flex-1 flex-col overflow-hidden px-5 pb-5">
          {!llmOk && (
            <div className="mb-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
              {t('weeklyReportLlmMissing')}
            </div>
          )}
          {rangeInvalid && (
            <div className="mb-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
              {t('weeklyReportRangeInvalid')}
            </div>
          )}
          {empty && !rangeInvalid && (
            <div className="mb-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-400">
              {t('weeklyReportEmpty')}
            </div>
          )}
          {error && (
            <div className="mb-3 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-500">{t('weeklyReportFailed')}：{error}</div>
          )}
          {generating ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 dark:text-claude-darkTextSecondary text-claude-textSecondary">
              <ArrowPathIcon className="h-6 w-6 animate-spin text-claude-accent" />
              <span className="text-sm">{t('weeklyReportGenerating')}</span>
            </div>
          ) : result ? (
            <>
              <textarea
                id="weekly-report-result"
                value={result}
                onChange={(e) => { setResult(e.target.value); setCopied(false); }}
                spellCheck={false}
                className="flex-1 resize-none rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkInput bg-white p-3 font-mono text-[13px] leading-relaxed dark:text-claude-darkText text-claude-text outline-none focus:border-claude-accent/60"
              />
              <div className="mt-3 flex justify-end">
                <button
                  onClick={() => { void handleCopy(); }}
                  className="rounded-lg bg-claude-accent px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-claude-accent/90"
                >
                  {copied ? t('weeklyReportCopied') : t('weeklyReportCopy')}
                </button>
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {`${t('wrIntroPrefix')}${range.label}${t('wrIntroSuffix')}`}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default WeeklyReportModal;
