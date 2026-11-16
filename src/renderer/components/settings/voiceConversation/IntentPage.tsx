import React, { useEffect, useRef, useState } from 'react';
import { Intent, IntentCorpus } from '../../../types/intent';
import { intentService } from '../../../services/intentService';
import { configService } from '../../../services/config';
import { PlusCircleIcon, PencilIcon, CheckIcon, TrashIcon, ChevronDownIcon } from '@heroicons/react/20/solid';
import { XCircleIcon } from '@heroicons/react/24/outline';
import BrainIcon from '../../icons/BrainIcon';
import { i18nService } from '../../../services/i18n';
import { quickReplyService } from '../../../services/quickReplyService';
import { Toggle } from '../../ui/Toggle';
import { getActionDefaultResponse } from '../../../services/taskScheduler';

// 动作分组（选择卡片按组展示）
const ACTION_GROUPS: { titleKey: string; actionIds: string[] }[] = [
  { titleKey: 'vcActionGroupTask', actionIds: ['action_pause', 'action_resume', 'action_end', 'action_delete_all', 'action_clear'] },
  { titleKey: 'vcActionGroupConfirm', actionIds: ['action_confirm_next', 'action_reject_next'] },
  { titleKey: 'vcActionGroupMode', actionIds: ['action_chat_only', 'action_quick_reply', 'action_enter_chat', 'action_enter_agent'] },
  { titleKey: 'vcActionGroupListenSilent', actionIds: ['action_enter_listen', 'action_exit_listen', 'action_enter_silent', 'action_exit_silent'] },
];

const inputClass =
  'w-full rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border focus:border-claude-accent focus:ring-1 focus:ring-claude-accent/30 dark:text-claude-darkText text-claude-text px-3 py-2 text-sm';

const useActionName = () => {
  const t = (k: string) => i18nService.t(k);
  return (actionId: string) => {
    const action = intentService.getAvailableActions().find((a) => a.id === actionId);
    if (!action) return actionId;
    const localized = t(`imAction_${action.id}`);
    return localized !== `imAction_${action.id}` ? localized : action.name;
  };
};

/** 动作选择卡片（分组的单选卡片，替代原下拉框） */
const ActionPicker: React.FC<{ value: string; onChange: (id: string) => void }> = ({ value, onChange }) => {
  const t = (k: string) => i18nService.t(k);
  const getActionName = useActionName();
  return (
    <div className="space-y-3">
      {ACTION_GROUPS.map((group) => (
        <div key={group.titleKey}>
          <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1.5">
            {t(group.titleKey)}
          </p>
          <div className="grid grid-cols-2 gap-2">
            {group.actionIds.map((id) => {
              const selected = value === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onChange(id)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm text-left transition-colors ${
                    selected
                      ? 'border-claude-accent bg-claude-accent/10 text-claude-accent'
                      : 'dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text hover:border-claude-accent/50'
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full shrink-0 ${selected ? 'bg-claude-accent' : 'bg-gray-300 dark:bg-gray-600'}`} />
                  <span className="truncate">{getActionName(id)}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
};

/** 语料芯片云：展示 + 内联输入添加（回车确认），无弹窗 */
const CorpusCloud: React.FC<{
  corpusList: IntentCorpus[];
  onAdd: (text: string) => Promise<void>;
  onRemove: (corpusId: string) => Promise<void>;
}> = ({ corpusList, onAdd, onRemove }) => {
  const t = (k: string) => i18nService.t(k);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      await onAdd(text);
      setInput('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap gap-1.5 p-2 rounded-lg bg-claude-surfaceInset dark:bg-claude-darkSurfaceInset dark:border-claude-darkBorder border-claude-border border min-h-[42px]">
      {corpusList.map((corpus) => (
        <span
          key={corpus.id}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium bg-claude-accent/10 text-claude-accent dark:bg-claude-darkAccent/20 dark:text-claude-darkAccent"
        >
          {corpus.text}
          <button
            type="button"
            onClick={() => { void onRemove(corpus.id); }}
            className="ml-0.5 hover:text-red-500 transition-colors"
          >
            <XCircleIcon className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void add();
          }
        }}
        placeholder={t('imCorpusPlaceholder')}
        disabled={busy}
        className="flex-1 min-w-[140px] bg-transparent border-none outline-none text-xs dark:text-claude-darkText text-claude-text placeholder:text-claude-textSecondary dark:placeholder:text-claude-darkTextSecondary"
      />
    </div>
  );
};

/** 单个意图卡片：折叠态显示摘要，展开态显示详情/编辑/语料芯片云 */
const IntentCard: React.FC<{
  intent: Intent;
  expanded: boolean;
  onToggle: () => void;
  onSaved: () => Promise<void>;
  onRequestDelete: (intent: Intent) => void;
}> = ({ intent, expanded, onToggle, onSaved, onRequestDelete }) => {
  const t = (k: string) => i18nService.t(k);
  const getActionName = useActionName();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(intent.name);
  const [description, setDescription] = useState(intent.description);
  const [actionId, setActionId] = useState(intent.actionId);
  // 话术输入预填生效值（意图话术 ?? 动作默认话术），手改过则不再随动作切换跟随
  const [response, setResponse] = useState(intent.response ?? getActionDefaultResponse(intent.actionId) ?? '');
  const responseTouchedRef = useRef<boolean>(intent.response != null);

  useEffect(() => {
    if (!editing) {
      setName(intent.name);
      setDescription(intent.description);
      setActionId(intent.actionId);
      setResponse(intent.response ?? getActionDefaultResponse(intent.actionId) ?? '');
      responseTouchedRef.current = intent.response != null;
    }
  }, [intent, editing]);

  // 编辑中切换动作：话术未被手改时跟随新动作的默认话术
  useEffect(() => {
    if (!responseTouchedRef.current) {
      setResponse(getActionDefaultResponse(actionId) ?? '');
    }
  }, [actionId]);

  const saveEdit = async () => {
    if (!name.trim() || !actionId) return;
    await intentService.saveIntent({
      ...intent,
      name: name.trim(),
      description: description.trim(),
      actionId,
      // 意图话术：所有动作通用（与快速回答一致）；快速回答必填语义由调用侧自行保证
      response: response.trim() || undefined,
    });
    setEditing(false);
    await onSaved();
  };

  return (
    <div className="rounded-xl dark:border-claude-darkBorder border-claude-border border overflow-hidden">
      {/* 卡片头：折叠/展开 + 意图名 + 动作徽标 + 语料数 */}
      <button
        type="button"
        onClick={onToggle}
        className="w-full flex items-center gap-3 px-4 py-3 text-left dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
      >
        <ChevronDownIcon className={`h-4 w-4 shrink-0 dark:text-claude-darkTextSecondary text-claude-textSecondary transition-transform ${expanded ? '' : '-rotate-90'}`} />
        <span className="text-sm font-medium dark:text-claude-darkText text-claude-text truncate">
          {intent.name}
        </span>
        {intent.isPreset && (
          <span className="text-xs px-1.5 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded shrink-0">
            {t('ttsTagPreset')}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 shrink-0">
          <span className="text-xs px-2 py-0.5 rounded-md bg-claude-accent/10 text-claude-accent dark:bg-claude-darkAccent/20 dark:text-claude-darkAccent truncate max-w-[180px]">
            {getActionName(intent.actionId)}
          </span>
          <span className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {intent.corpusList.length}{t('imCorpusCountSuffix')}
          </span>
        </span>
      </button>

      {/* 展开内容 */}
      {expanded && (
        <div className="px-4 pb-4 space-y-4 dark:border-claude-darkBorder border-t border-claude-border pt-4">
          {editing ? (
            <>
              <div>
                <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                  {t('imNameLabel')}
                </label>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
              </div>
              <div>
                <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                  {t('imDescLabel')}
                </label>
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  className={`${inputClass} resize-none`}
                />
              </div>
              <div>
                <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                  {t('imActionLabel')}
                </label>
                <ActionPicker value={actionId} onChange={setActionId} />
              </div>
              <div>
                <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                  {actionId === 'action_quick_reply' ? t('quickReplyReplyLabel') : t('imResponseLabel')}
                </label>
                <input
                  type="text"
                  value={response}
                  onChange={(e) => {
                    setResponse(e.target.value);
                    responseTouchedRef.current = true;
                  }}
                  placeholder={actionId === 'action_quick_reply' ? '' : t('imResponsePlaceholder')}
                  className={inputClass}
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="px-3 py-1.5 text-sm rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => { void saveEdit(); }}
                  disabled={!name.trim() || !actionId}
                  className="px-3 py-1.5 text-sm rounded-lg bg-claude-accent hover:bg-claude-accentHover text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
                >
                  <CheckIcon className="h-3.5 w-3.5" />
                  {t('save')}
                </button>
              </div>
            </>
          ) : (
            <>
              {intent.description && (
                <p className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
                  {intent.description}
                </p>
              )}

              {/* 意图话术（任意动作可选配置；常显生效值=意图话术??动作默认话术，与运行时播报一致） */}
              {(intent.response?.trim() || getActionDefaultResponse(intent.actionId)) && (
                <div className="flex items-center gap-2 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary flex-wrap">
                  <span>{t('vcLinkedResponse')}</span>
                  <span className="dark:text-claude-darkText text-claude-text">
                    “{intent.response?.trim() || getActionDefaultResponse(intent.actionId)}”
                  </span>
                </div>
              )}

              {/* 语料芯片云（内联添加/删除，即时保存） */}
              <div>
                <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
                  {t('imCorpusList')}
                </label>
                <CorpusCloud
                  corpusList={intent.corpusList}
                  onAdd={async (text) => {
                    await intentService.addCorpus(intent.id, text);
                    await onSaved();
                  }}
                  onRemove={async (corpusId) => {
                    await intentService.removeCorpus(intent.id, corpusId);
                    await onSaved();
                  }}
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => { void onRequestDelete(intent); }}
                  className="px-3 py-1.5 text-sm rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors inline-flex items-center gap-1.5"
                >
                  <TrashIcon className="h-3.5 w-3.5" />
                  {t('delete')}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="px-3 py-1.5 text-sm rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors inline-flex items-center gap-1.5"
                >
                  <PencilIcon className="h-3.5 w-3.5" />
                  {t('edit')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};

const IntentPage: React.FC = () => {
  const t = (k: string) => i18nService.t(k);
  const [intents, setIntents] = useState<Intent[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: '', description: '', actionId: '', response: '' });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Intent | null>(null);
  // 新增表单话术未手改标记：切换动作时话术跟随新动作默认值
  const draftResponseTouchedRef = useRef<boolean>(false);
  const [qrEnabled, setQrEnabled] = useState(() => configService.getConfig().quickReply?.enabled ?? true);
  const [qrRefine, setQrRefine] = useState(() => configService.getConfig().quickReply?.useModelRefinement ?? false);

  // 快速回答开关（即时保存；启用状态同时同步内存标志立即生效）
  const toggleQrEnabled = () => {
    const next = !qrEnabled;
    setQrEnabled(next);
    quickReplyService.setEnabled(next);
    configService.updateConfig({
      quickReply: { ...configService.getConfig().quickReply, enabled: next },
    });
  };

  const toggleQrRefine = () => {
    if (!qrEnabled) return;
    const next = !qrRefine;
    setQrRefine(next);
    configService.updateConfig({
      quickReply: { ...configService.getConfig().quickReply, enabled: qrEnabled, useModelRefinement: next },
    });
  };

  // Esc 取消删除确认（嵌套于 Settings 弹窗内：capture 捕获阶段监听并 stopPropagation，
  // 先于 Settings 的冒泡阶段 Esc 消费，避免确认小弹窗开着时整个设置窗被一并关闭）
  useEffect(() => {
    if (!deleteTarget) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setDeleteTarget(null);
      }
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [deleteTarget]);

  const showNotice = (key: string) => {
    setNotice(t(key));
    setTimeout(() => setNotice(''), 3000);
  };

  const loadIntents = async (keepExpanded = true) => {
    try {
      const loaded = await intentService.listIntents();
      setIntents(loaded);
      if (!keepExpanded) setExpandedId(null);
      setError('');
    } catch (err) {
      setError(t('imErrLoad'));
      console.error('Failed to load intents:', err);
    }
  };

  useEffect(() => {
    // 首次进入先完成旧快速回答规则迁移，再加载意图列表（迁移写入的快速回答意图需要展示）
    void quickReplyService.ensureMigrated().finally(() => void loadIntents());
  }, []);

  const handleAddIntent = async () => {
    if (!draft.name.trim()) {
      setError(t('imErrNameRequired'));
      return;
    }
    if (!draft.actionId) {
      setError(t('imErrActionRequired'));
      return;
    }
    try {
      const intent = intentService.createNewIntent(
        draft.name.trim(),
        draft.description.trim(),
        draft.actionId,
        draft.response.trim() || undefined
      );
      await intentService.saveIntent(intent);
      await loadIntents();
      setDraft({ name: '', description: '', actionId: '', response: '' });
      setAdding(false);
      setExpandedId(intent.id);
      showNotice('imCreateSuccess');
    } catch (err) {
      setError(t('imCreateFailed'));
      console.error('Failed to add intent:', err);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await intentService.deleteIntent(deleteTarget.id);
      await loadIntents();
      if (expandedId === deleteTarget.id) setExpandedId(null);
      setDeleteTarget(null);
      showNotice('imDeleteSuccess');
    } catch (err) {
      setError(t('imDeleteFailed'));
      console.error('Failed to delete intent:', err);
    }
  };

  return (
    <div className="space-y-4">
      {/* 通知 / 错误 */}
      {notice && (
        <div className="px-4 py-2 bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800 rounded-lg text-sm text-green-700 dark:text-green-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="px-4 py-2 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* 页头说明 + 新增按钮 */}
      <div className="flex items-start justify-between gap-4">
        <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary max-w-xl">
          {t('vcIntentsDesc')}
        </p>
        <button
          type="button"
          onClick={() => {
            setAdding(true);
            setDraft({ name: '', description: '', actionId: '', response: '' });
            draftResponseTouchedRef.current = false;
          }}
          className="px-3 py-1.5 text-sm bg-claude-accent hover:bg-claude-accentHover text-white rounded-lg transition-colors shrink-0 inline-flex items-center gap-1.5"
        >
          <PlusCircleIcon className="h-4 w-4" />
          {t('imAddIntent')}
        </button>
      </div>

      {/* 快速回答全局开关（即时保存；规则即下方关联「快速回答」动作的意图） */}
      <div className="rounded-xl dark:border-claude-darkBorder border-claude-border border px-4 py-3 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {t('quickReplyEnableDesc')}
          </span>
          <Toggle on={qrEnabled} onClick={toggleQrEnabled} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {t('quickReplyRefineDesc')}
          </span>
          <Toggle on={qrRefine} onClick={toggleQrRefine} disabled={!qrEnabled} />
        </div>
      </div>

      {/* 新增意图表单 */}
      {adding && (
        <div className="rounded-xl dark:border-claude-darkBorder border-claude-border border p-4 space-y-3">
          <div>
            <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
              {t('imNameLabel')}
            </label>
            <input
              type="text"
              value={draft.name}
              onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
              placeholder={t('imNamePlaceholder')}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
              {t('imDescLabel')}
            </label>
            <textarea
              value={draft.description}
              onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
              placeholder={t('imDescPlaceholder')}
              rows={2}
              className={`${inputClass} resize-none`}
            />
          </div>
          <div>
            <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
              {t('imActionLabel')}
            </label>
            <ActionPicker
              value={draft.actionId}
              onChange={(id) => setDraft((prev) => ({
                ...prev,
                actionId: id,
                // 未手改过话术时跟随新动作的默认话术
                response: draftResponseTouchedRef.current ? prev.response : (getActionDefaultResponse(id) ?? ''),
              }))}
            />
          </div>
          <div>
            <label className="block text-xs font-medium dark:text-claude-darkTextSecondary text-claude-textSecondary mb-1">
              {draft.actionId === 'action_quick_reply' ? t('quickReplyReplyLabel') : t('imResponseLabel')}
            </label>
            <input
              type="text"
              value={draft.response}
              onChange={(e) => {
                setDraft((prev) => ({ ...prev, response: e.target.value }));
                draftResponseTouchedRef.current = true;
              }}
              placeholder={draft.actionId === 'action_quick_reply' ? '' : t('imResponsePlaceholder')}
              className={inputClass}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="px-3 py-1.5 text-sm rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              onClick={() => { void handleAddIntent(); }}
              disabled={!draft.name.trim() || !draft.actionId}
              className="px-3 py-1.5 text-sm rounded-lg bg-claude-accent hover:bg-claude-accentHover text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('create')}
            </button>
          </div>
        </div>
      )}

      {/* 意图卡片列表 */}
      {intents.length > 0 ? (
        <div className="space-y-2">
          {intents.map((intent) => (
            <IntentCard
              key={intent.id}
              intent={intent}
              expanded={expandedId === intent.id}
              onToggle={() => setExpandedId((prev) => (prev === intent.id ? null : intent.id))}
              onSaved={() => loadIntents()}
              onRequestDelete={setDeleteTarget}
            />
          ))}
        </div>
      ) : (
        !adding && (
          <div className="py-10 flex flex-col items-center justify-center">
            <BrainIcon className="h-12 w-12 mb-3 dark:text-claude-darkTextSecondary text-claude-textSecondary" />
            <p className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">
              {t('imEmpty')}
            </p>
          </div>
        )
      )}

      {/* 删除确认对话框 */}
      {deleteTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center modal-backdrop" onClick={() => setDeleteTarget(null)}>
          <div
            className="bg-white dark:bg-claude-darkSurface rounded-xl p-6 w-96 shadow-xl border dark:border-claude-darkBorder border-claude-border"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold mb-2 dark:text-claude-darkText text-claude-text">
              {t('confirmDelete')}
            </h3>
            <p className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary mb-6">
              {t('imDeleteConfirmPrefix')}{deleteTarget.name}{t('imDeleteConfirmSuffix')}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 border rounded-lg text-sm dark:border-claude-darkBorder border-claude-border dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => { void confirmDelete(); }}
                className="px-4 py-2 bg-red-600 text-white rounded-lg text-sm hover:bg-red-700 transition-colors"
              >
                {t('delete')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default IntentPage;
