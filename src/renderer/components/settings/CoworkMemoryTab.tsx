// CoworkMemoryTab —「记忆」设置页：记忆开关（即时保存）+ 记忆条目管理（统计/搜索/增删改）。
import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { RootState } from '../../store';
import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import { Toggle } from '../ui/Toggle';
import type { CoworkUserMemoryEntry, CoworkMemoryStats } from '../../types/cowork';
import { PlusCircleIcon } from '@heroicons/react/24/outline';

const CoworkMemoryTab: React.FC = () => {
  const coworkConfig = useSelector((state: RootState) => state.cowork.config);

  const [memoryEnabled, setMemoryEnabled] = useState<boolean>(coworkConfig.memoryEnabled ?? true);
  const [memoryLlmJudgeEnabled, setMemoryLlmJudgeEnabled] = useState<boolean>(coworkConfig.memoryLlmJudgeEnabled ?? false);
  const [memoryTrajectoryEnabled, setMemoryTrajectoryEnabled] = useState<boolean>(coworkConfig.memoryTrajectoryEnabled ?? true);
  const [memoryTrajectoryBatchEnabled, setMemoryTrajectoryBatchEnabled] = useState<boolean>(coworkConfig.memoryTrajectoryBatchEnabled ?? false);
  const [memoryTrajectoryBatchHour, setMemoryTrajectoryBatchHour] = useState<number>(coworkConfig.memoryTrajectoryBatchHour ?? 21);

  const [entries, setEntries] = useState<CoworkUserMemoryEntry[]>([]);
  const [stats, setStats] = useState<CoworkMemoryStats | null>(null);
  const [listLoading, setListLoading] = useState<boolean>(false);
  const [query, setQuery] = useState<string>('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState<string>('');
  const [showModal, setShowModal] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setMemoryEnabled(coworkConfig.memoryEnabled ?? true);
    setMemoryLlmJudgeEnabled(coworkConfig.memoryLlmJudgeEnabled ?? false);
    setMemoryTrajectoryEnabled(coworkConfig.memoryTrajectoryEnabled ?? true);
    setMemoryTrajectoryBatchEnabled(coworkConfig.memoryTrajectoryBatchEnabled ?? false);
    setMemoryTrajectoryBatchHour(coworkConfig.memoryTrajectoryBatchHour ?? 21);
  }, [
    coworkConfig.memoryEnabled,
    coworkConfig.memoryLlmJudgeEnabled,
    coworkConfig.memoryTrajectoryEnabled,
    coworkConfig.memoryTrajectoryBatchEnabled,
    coworkConfig.memoryTrajectoryBatchHour,
  ]);

  const loadMemoryData = useCallback(async () => {
    setListLoading(true);
    try {
      const [entryList, statsResult] = await Promise.all([
        coworkService.listMemoryEntries({
          query: query.trim() || undefined,
        }),
        coworkService.getMemoryStats(),
      ]);
      setEntries(entryList);
      setStats(statsResult);
    } catch (loadError) {
      console.error('Failed to load cowork memory data:', loadError);
      setEntries([]);
      setStats(null);
    } finally {
      setListLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void loadMemoryData();
  }, [loadMemoryData]);

  const resetEditor = () => {
    setEditingId(null);
    setDraftText('');
    setShowModal(false);
  };

  const openCreateModal = () => {
    resetEditor();
    setShowModal(true);
  };

  const handleToggleMemoryEnabled = async (next: boolean) => {
    setMemoryEnabled(next);
    try {
      await coworkService.updateConfig({ memoryEnabled: next });
    } catch (err) {
      console.error('Failed to toggle memory:', err);
      setMemoryEnabled(!next);
    }
  };

  const handleToggleMemoryLlmJudge = async (next: boolean) => {
    setMemoryLlmJudgeEnabled(next);
    try {
      await coworkService.updateConfig({ memoryLlmJudgeEnabled: next });
    } catch (err) {
      console.error('Failed to toggle memory llm judge:', err);
      setMemoryLlmJudgeEnabled(!next);
    }
  };

  const handleToggleMemoryTrajectory = async (next: boolean) => {
    setMemoryTrajectoryEnabled(next);
    try {
      await coworkService.updateConfig({ memoryTrajectoryEnabled: next });
    } catch (err) {
      console.error('Failed to toggle memory trajectory:', err);
      setMemoryTrajectoryEnabled(!next);
    }
  };

  const handleToggleMemoryTrajectoryBatch = async (next: boolean) => {
    setMemoryTrajectoryBatchEnabled(next);
    try {
      await coworkService.updateConfig({ memoryTrajectoryBatchEnabled: next });
    } catch (err) {
      console.error('Failed to toggle memory trajectory batch:', err);
      setMemoryTrajectoryBatchEnabled(!next);
    }
  };

  const handleTrajectoryBatchHour = async (hour: number) => {
    const prev = memoryTrajectoryBatchHour;
    setMemoryTrajectoryBatchHour(hour);
    try {
      await coworkService.updateConfig({ memoryTrajectoryBatchHour: hour });
    } catch (err) {
      console.error('Failed to set memory trajectory batch hour:', err);
      setMemoryTrajectoryBatchHour(prev);
    }
  };

  const getMemoryScopeLabel = (scope: CoworkUserMemoryEntry['scope']): string => {
    if (scope === 'agent-sdk') return i18nService.t('coworkMemoryScopeAgentSdk');
    if (scope === 'claude') return i18nService.t('coworkMemoryScopeClaude');
    if (scope === 'codex') return i18nService.t('coworkMemoryScopeCodex');
    return i18nService.t('coworkMemoryScopeAll');
  };

  const handleSaveEntry = async () => {
    const text = draftText.trim();
    if (!text) return;

    setListLoading(true);
    try {
      if (editingId) {
        await coworkService.updateMemoryEntry({
          id: editingId,
          text,
          status: 'created',
          isExplicit: true,
        });
      } else {
        await coworkService.createMemoryEntry({
          text,
          isExplicit: true,
        });
      }
      resetEditor();
      await loadMemoryData();
    } catch (saveError) {
      setActionError(saveError instanceof Error ? saveError.message : i18nService.t('coworkMemoryCrudSaveFailed'));
    } finally {
      setListLoading(false);
    }
  };

  const handleEditEntry = (entry: CoworkUserMemoryEntry) => {
    setEditingId(entry.id);
    setDraftText(entry.text);
    setShowModal(true);
  };

  const handleDeleteEntry = async (entry: CoworkUserMemoryEntry) => {
    setListLoading(true);
    try {
      await coworkService.deleteMemoryEntry({ id: entry.id });
      if (editingId === entry.id) {
        resetEditor();
      }
      await loadMemoryData();
    } catch (deleteError) {
      setActionError(deleteError instanceof Error ? deleteError.message : i18nService.t('coworkMemoryCrudDeleteFailed'));
    } finally {
      setListLoading(false);
    }
  };

  const getMemoryStatusLabel = (status: CoworkUserMemoryEntry['status']): string => {
    if (status === 'created') return i18nService.t('coworkMemoryStatusActive');
    if (status === 'stale') return i18nService.t('coworkMemoryStatusInactive');
    return i18nService.t('coworkMemoryStatusDeleted');
  };

  const formatMemoryUpdatedAt = (timestamp: number): string => {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return '-';
    try {
      return new Date(timestamp).toLocaleString();
    } catch {
      return '-';
    }
  };

  return (
    <div className="space-y-6">
      {/* 开关卡（即时保存） */}
      <div className="space-y-3 rounded-xl border px-4 py-4 dark:border-claude-darkBorder border-claude-border">
        <div className="text-sm font-medium dark:text-claude-darkText text-claude-text">
          {i18nService.t('coworkMemoryTitle')}
        </div>
        <label className="flex items-center justify-between cursor-pointer">
          <span>
            <span className="block text-sm dark:text-claude-darkText text-claude-text">
              {i18nService.t('coworkMemoryEnabled')}
            </span>
            <span className="block text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('coworkMemoryEnabledHint')}
            </span>
          </span>
          <Toggle on={memoryEnabled} onClick={() => { void handleToggleMemoryEnabled(!memoryEnabled); }} />
        </label>
        <label className={`flex items-center justify-between ${memoryEnabled ? 'cursor-pointer' : 'opacity-60 pointer-events-none'}`}>
          <span>
            <span className="block text-sm dark:text-claude-darkText text-claude-text">
              {i18nService.t('coworkMemoryLlmJudgeEnabled')}
            </span>
            <span className="block text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('coworkMemoryLlmJudgeEnabledHint')}
            </span>
          </span>
          <Toggle on={memoryLlmJudgeEnabled} onClick={() => { void handleToggleMemoryLlmJudge(!memoryLlmJudgeEnabled); }} />
        </label>
        {/* 轨迹记忆（每轮）：受总开关门控；关掉后定时批量一并失效（调度器同判） */}
        <label className={`flex items-center justify-between ${memoryEnabled ? 'cursor-pointer' : 'opacity-60 pointer-events-none'}`}>
          <span>
            <span className="block text-sm dark:text-claude-darkText text-claude-text">
              {i18nService.t('coworkMemoryTrajEnabled')}
            </span>
            <span className="block text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('coworkMemoryTrajEnabledHint')}
            </span>
          </span>
          <Toggle on={memoryTrajectoryEnabled} onClick={() => { void handleToggleMemoryTrajectory(!memoryTrajectoryEnabled); }} />
        </label>
        {/* 轨迹记忆（定时批量）：开关 + 时刻（同邮件定时提炼的 UI 形态） */}
        <div className={`flex items-center justify-between ${memoryEnabled && memoryTrajectoryEnabled ? '' : 'opacity-60 pointer-events-none'}`}>
          <label className={`flex items-center gap-3 ${memoryEnabled && memoryTrajectoryEnabled ? 'cursor-pointer' : ''}`}>
            <Toggle on={memoryTrajectoryBatchEnabled} onClick={() => { void handleToggleMemoryTrajectoryBatch(!memoryTrajectoryBatchEnabled); }} />
            <span>
              <span className="block text-sm dark:text-claude-darkText text-claude-text">
                {i18nService.t('coworkMemoryTrajBatch')}
              </span>
              <span className="block text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
                {i18nService.t('coworkMemoryTrajBatchHint')}
              </span>
            </span>
          </label>
          <label className="flex items-center gap-1.5 flex-shrink-0">
            <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('coworkMemoryTrajBatchAt')}
            </span>
            <select
              value={memoryTrajectoryBatchHour}
              disabled={!memoryTrajectoryBatchEnabled}
              onChange={(e) => { void handleTrajectoryBatchHour(Number(e.target.value)); }}
              className="px-1.5 py-1 text-xs rounded-lg border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkBg bg-claude-bg dark:text-claude-darkText text-claude-text disabled:opacity-50"
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* 管理卡：统计 + 搜索 + 条目列表 */}
      <div className="relative space-y-4 rounded-xl border px-4 py-4 dark:border-claude-darkBorder border-claude-border">
        <div className="flex items-center justify-between">
          <div className="space-y-1">
            <div className="text-sm font-medium dark:text-claude-darkText text-claude-text">
              {i18nService.t('coworkMemoryCrudTitle')}
            </div>
            <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('coworkMemoryManageHint')}
            </div>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center justify-center px-3 py-1.5 rounded-lg bg-claude-accent hover:bg-claude-accentHover text-white text-sm transition-colors active:scale-[0.98]"
          >
            <PlusCircleIcon className="h-4 w-4 mr-1.5" />
            {i18nService.t('coworkMemoryCrudCreate')}
          </button>
        </div>

        {actionError && (
          <div className="px-3 py-2 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg">
            {actionError}
          </div>
        )}

        {stats && (
          <div className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {`${i18nService.t('coworkMemoryTotalLabel')}: ${stats.created + stats.stale} · ${i18nService.t('coworkMemoryActiveLabel')}: ${stats.created} · ${i18nService.t('coworkMemoryInactiveLabel')}: ${stats.stale}`}
          </div>
        )}

        <input
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={i18nService.t('coworkMemorySearchPlaceholder')}
          className="w-full rounded-lg border px-3 py-2 text-sm dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface dark:text-claude-darkText text-claude-text"
        />

        <div className="max-h-[500px] overflow-auto rounded-lg border dark:border-claude-darkBorder border-claude-border">
          {listLoading ? (
            <div className="px-3 py-3 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('loading')}
            </div>
          ) : entries.length === 0 ? (
            <div className="px-3 py-3 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {i18nService.t('coworkMemoryEmpty')}
            </div>
          ) : (
            <div className="divide-y dark:divide-claude-darkBorder divide-claude-border">
              {entries.map((entry) => (
                <div key={entry.id} className="px-3 py-3 text-xs hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 space-y-1 min-w-0">
                      <div className="font-medium dark:text-claude-darkText text-claude-text break-words">
                        {entry.text}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 dark:text-claude-darkTextSecondary text-claude-textSecondary">
                        <span className="rounded-full border px-2 py-0.5 dark:border-claude-darkBorder border-claude-border">
                          {getMemoryStatusLabel(entry.status)}
                        </span>
                        {/* 作用域徽标：通用（灰）/ runtime 特定（主题色，只在对应 runtime 注入） */}
                        <span className={`rounded-full px-2 py-0.5 ${entry.scope !== 'all' ? 'bg-claude-accent/10 text-claude-accent' : 'dark:bg-claude-darkSurfaceMuted bg-claude-surfaceMuted'}`}>
                          {getMemoryScopeLabel(entry.scope)}
                        </span>
                        <span>
                          {`${i18nService.t('coworkMemoryUpdatedAt')}: ${formatMemoryUpdatedAt(entry.updatedAt)}`}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => handleEditEntry(entry)}
                        className="rounded border px-2 py-1 dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
                      >
                        {i18nService.t('edit')}
                      </button>
                      <button
                        type="button"
                        onClick={() => { void handleDeleteEntry(entry); }}
                        className="rounded border px-2 py-1 text-red-500 dark:border-claude-darkBorder border-claude-border hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-60 transition-colors"
                        disabled={listLoading}
                      >
                        {i18nService.t('delete')}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 新增/编辑弹窗 */}
        {showModal && (
          <div
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/35 px-4 rounded-2xl"
            onClick={resetEditor}
          >
            <div
              className="dark:bg-claude-darkSurface bg-claude-surface dark:border-claude-darkBorder border-claude-border border rounded-2xl shadow-xl w-full max-w-md"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 pt-5 pb-4 border-b dark:border-claude-darkBorder border-claude-border">
                <h3 className="text-base font-semibold dark:text-claude-darkText text-claude-text">
                  {editingId ? i18nService.t('coworkMemoryCrudUpdate') : i18nService.t('coworkMemoryCrudCreate')}
                </h3>
              </div>

              <div className="px-5 py-4 space-y-4">
                {editingId && (
                  <div className="rounded-lg border px-2 py-1 text-xs dark:border-claude-darkBorder border-claude-border dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {i18nService.t('coworkMemoryEditingTag')}
                  </div>
                )}
                <textarea
                  value={draftText}
                  onChange={(event) => setDraftText(event.target.value)}
                  placeholder={i18nService.t('coworkMemoryCrudTextPlaceholder')}
                  autoFocus
                  className="min-h-[200px] w-full rounded-lg border px-3 py-2 text-sm dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface bg-claude-surface dark:text-claude-darkText text-claude-text focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30"
                />
              </div>

              <div className="flex justify-end space-x-2 px-5 pb-5">
                <button
                  type="button"
                  onClick={resetEditor}
                  className="px-3 py-1.5 text-sm dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover rounded-xl border dark:border-claude-darkBorder border-claude-border transition-colors"
                >
                  {i18nService.t('cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => { void handleSaveEntry(); }}
                  disabled={!draftText.trim() || listLoading}
                  className="px-3 py-1.5 text-sm text-white bg-claude-accent hover:bg-claude-accentHover rounded-xl disabled:opacity-60 disabled:cursor-not-allowed transition-colors active:scale-[0.98]"
                >
                  {editingId ? i18nService.t('save') : i18nService.t('coworkMemoryCrudCreate')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default CoworkMemoryTab;
