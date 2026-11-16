import React, { useEffect, useMemo, useState } from 'react';
import { PlusIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { apiService } from '../../services/api';
import { i18nService } from '../../services/i18n';
import { draftFromMail } from '../../services/matterService';
import type { MailArchiveInput, MailMessageDetail, MailMessageSummary, MatterListItem } from '../../types/electron';

interface MailArchiveDialogProps {
  /** 当前打开的邮件（归档主体，携带 threadKey/正文摘要） */
  detail: MailMessageDetail;
  /** 同线程未归档邮件（当前列表内，不含本封）：「一并归档这串」候选 */
  threadCandidates: MailMessageSummary[];
  onClose: () => void;
  /** 归档完成（count = 实际写入封数） */
  onArchived: (count: number) => void;
}

/** [归入事项] 对话框（二期 §4.2 手工归档）：
 *  选现有事项（搜索 + 最近更新排序）→ 写 matterId；或「从这封邮件新建」→
 *  LLM 生成事项名+摘要（所配模型）→ 就地可编辑确认 → matter.create + 挂载。
 *  同线程未归档邮件可勾选一并归档（§4.4 线程聚合，防一串回信炸出 N 个事项）。 */
const MailArchiveDialog: React.FC<MailArchiveDialogProps> = ({ detail, threadCandidates, onClose, onArchived }) => {
  const [matters, setMatters] = useState<MatterListItem[]>([]);
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState<'pick' | 'new'>('pick');
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');
  const [generating, setGenerating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [includeThread, setIncludeThread] = useState(threadCandidates.length > 0);

  useEffect(() => {
    // 已完结事项不再接收归档（完结=封版；与新完结规则同口径，提炼/手工一致）
    void window.electron.matter.list().then((list) => setMatters(
      Array.isArray(list) ? list.filter((m) => !m.completedAt) : []
    ));
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return matters;
    return matters.filter((m) => `${m.name} ${m.summary}`.toLowerCase().includes(q));
  }, [matters, search]);

  const snippetOf = (text: string | null | undefined, fallback: string): string =>
    (text || '').replace(/\s+/g, ' ').trim().slice(0, 300) || fallback.slice(0, 120);

  /** 组装归档写入清单：本封（带正文摘要）+ 勾选的同线程邮件（无正文，摘要留空） */
  const buildInputs = (): MailArchiveInput[] => {
    const inputs: MailArchiveInput[] = [{
      folder: detail.folder,
      uid: detail.uid,
      messageId: detail.messageId,
      threadKey: detail.threadKey,
      subject: detail.subject,
      from: detail.from,
      date: detail.date,
      snippet: snippetOf(detail.text, detail.subject),
    }];
    if (includeThread) {
      for (const m of threadCandidates) {
        inputs.push({
          folder: m.folder, uid: m.uid, messageId: m.messageId, threadKey: m.threadKey,
          subject: m.subject, from: m.from, date: m.date, snippet: '',
        });
      }
    }
    return inputs;
  };

  const archiveTo = async (matterId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await window.electron.mail.archive(buildInputs(), matterId);
      if (!r.success) throw new Error(r.error || 'archive failed');
      onArchived(r.count ?? 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const startNew = async (): Promise<void> => {
    setMode('new');
    if (!apiService.isLlmConfigured()) return; // 未配置 LLM：空表单手填
    setGenerating(true);
    setError(null);
    try {
      const draft = await draftFromMail({ subject: detail.subject, from: detail.from, text: detail.text || '' });
      if (draft) { setName(draft.name); setSummary(draft.summary); }
      else setError(i18nService.t('mailArchiveLlmFailed'));
    } catch {
      setError(i18nService.t('mailArchiveLlmFailed'));
    } finally {
      setGenerating(false);
    }
  };

  const createAndArchive = async (): Promise<void> => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await window.electron.matter.create(trimmed, summary.trim());
      if (!created?.id) throw new Error('matter create failed');
      const r = await window.electron.mail.archive(buildInputs(), created.id);
      if (!r.success) throw new Error(r.error || 'archive failed');
      onArchived(r.count ?? 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="absolute inset-0 z-40 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div className="relative w-[380px] max-w-[calc(100%-32px)] rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface shadow-2xl flex flex-col max-h-[80%]">
        <div className="flex items-center justify-between px-4 h-12 border-b dark:border-claude-darkBorder border-claude-border shrink-0">
          <h3 className="text-sm font-medium dark:text-claude-darkText text-claude-text truncate">
            {i18nService.t('mailArchiveToMatter')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="px-4 pt-2 pb-1 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary truncate shrink-0" title={detail.subject}>
          {detail.subject || i18nService.t('mailNoSubject')}
        </div>

        {/* 同线程一并归档（§4.4） */}
        {threadCandidates.length > 0 && (
          <label className="mx-4 mb-2 flex items-center gap-2 px-2.5 py-1.5 rounded-lg dark:bg-claude-darkSurfaceMuted/60 bg-claude-surfaceMuted/60 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={includeThread}
              onChange={(e) => setIncludeThread(e.target.checked)}
              className="h-3.5 w-3.5 text-claude-accent rounded"
            />
            <span className="text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('mailArchiveThreadAlso')} ({threadCandidates.length + 1})
            </span>
          </label>
        )}

        {mode === 'pick' ? (
          <>
            <div className="px-4 pb-2 shrink-0">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={i18nService.t('mailArchiveSearch')}
                className="w-full px-3 py-1.5 text-xs rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkBg bg-claude-bg dark:text-claude-darkText text-claude-text outline-none focus:border-claude-accent/60"
              />
            </div>
            <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5 min-h-0">
              {filtered.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={busy}
                  onClick={() => { void archiveTo(m.id); }}
                  className="w-full text-left rounded-lg px-2.5 py-2 hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors disabled:opacity-50"
                >
                  <div className="text-xs font-medium dark:text-claude-darkText text-claude-text truncate">{m.name}</div>
                  {m.summary && (
                    <div className="mt-0.5 text-[11px] dark:text-claude-darkTextSecondary text-claude-textSecondary truncate">{m.summary}</div>
                  )}
                </button>
              ))}
              {filtered.length === 0 && (
                <div className="px-3 py-4 text-center text-[11px] dark:text-claude-darkTextSecondary/60 text-claude-textSecondary/60">
                  {matters.length === 0 ? i18nService.t('mailArchiveEmpty') : i18nService.t('mailEmpty')}
                </div>
              )}
            </div>
            <div className="p-3 border-t dark:border-claude-darkBorder border-claude-border shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={() => { void startNew(); }}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-claude-accent text-white hover:opacity-90 transition-opacity disabled:opacity-50"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                {i18nService.t('mailArchiveNewMatter')}
              </button>
            </div>
          </>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0">
            <div>
              <label className="block text-[11px] font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                {i18nService.t('mailArchiveName')}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value.slice(0, 32))}
                placeholder={generating ? i18nService.t('mailArchiveGenerating') : ''}
                disabled={generating || busy}
                className="w-full px-3 py-1.5 text-xs rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkBg bg-claude-bg dark:text-claude-darkText text-claude-text outline-none focus:border-claude-accent/60"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                {i18nService.t('mailArchiveSummary')}
              </label>
              <textarea
                value={summary}
                onChange={(e) => setSummary(e.target.value.slice(0, 200))}
                rows={3}
                disabled={generating || busy}
                className="w-full px-3 py-1.5 text-xs rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkBg bg-claude-bg dark:text-claude-darkText text-claude-text outline-none focus:border-claude-accent/60 resize-none"
              />
            </div>
            <p className="text-[10px] leading-relaxed dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
              {i18nService.t('mailLlmPrivacyHint')}
            </p>
            {error && <div className="text-[11px] text-red-500 break-words">{error}</div>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMode('pick')}
                disabled={busy}
                className="px-3 py-1.5 text-xs rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors disabled:opacity-50"
              >
                {i18nService.t('back')}
              </button>
              <button
                type="button"
                onClick={() => { void createAndArchive(); }}
                disabled={!name.trim() || generating || busy}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-claude-accent text-white hover:opacity-90 transition-opacity disabled:opacity-50"
              >
                {generating ? i18nService.t('mailArchiveGenerating') : i18nService.t('mailArchiveConfirm')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default MailArchiveDialog;
