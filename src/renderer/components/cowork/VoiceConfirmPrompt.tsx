import React, { useEffect, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { cancelConfirm, confirmAnswered } from '../../store/slices/voiceSlice';
import { i18nService } from '../../services/i18n';

export const VoiceConfirmPrompt: React.FC = () => {
  const { pendingConfirm } = useSelector((state: any) => state.voice);
  const dispatch = useDispatch();
  const [answer, setAnswer] = useState('');

  // Esc 取消（须置于 early return 之前以满足 hooks 规则；全局浮层，冒泡阶段监听）
  useEffect(() => {
    if (!pendingConfirm) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        dispatch(cancelConfirm());
        setAnswer('');
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [pendingConfirm, dispatch]);

  if (!pendingConfirm) return null;

  const handleConfirm = async () => {
    if (!answer.trim()) return;

    await window.electron?.cowork?.respondVoiceConfirm({
      requestId: pendingConfirm.requestId,
      answer: answer.trim(),
    });
    dispatch(confirmAnswered());
    setAnswer('');
  };

  const handleCancel = () => {
    dispatch(cancelConfirm());
    setAnswer('');
  };

  return (
    <div className="fixed inset-0 modal-backdrop flex items-center justify-center z-50" onClick={handleCancel}>
      <div className="dark:bg-claude-darkSurface bg-claude-surface rounded-2xl shadow-2xl p-6 max-w-md w-full mx-4 border dark:border-claude-darkBorder border-claude-border" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 mb-4">
          <div className="w-12 h-12 bg-yellow-100 dark:bg-yellow-500/15 rounded-full flex items-center justify-center">
            <span className="text-2xl">❓</span>
          </div>
          <div>
            <h3 className="text-lg font-semibold dark:text-claude-darkText text-claude-text">{i18nService.t('voiceConfirmTitle')}</h3>
            <p className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary">{i18nService.t('voiceConfirmSubtitle')}</p>
          </div>
        </div>

        <div className="bg-yellow-50 dark:bg-yellow-500/10 rounded-lg p-4 mb-4">
          <p className="dark:text-claude-darkText text-claude-text">{pendingConfirm.text}</p>
        </div>

        <div className="space-y-3">
          <input
            type="text"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={i18nService.t('voiceConfirmPlaceholder')}
            className="w-full px-4 py-2 border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurfaceInset bg-claude-surfaceInset dark:text-claude-darkText text-claude-text rounded-lg focus:ring-2 focus:ring-claude-accent focus:border-transparent outline-none"
            autoFocus
            onKeyDown={(e) => e.key === 'Enter' && handleConfirm()}
          />
          <div className="flex gap-3">
            <button
              type="button"
              onClick={handleCancel}
              className="flex-1 px-4 py-2 border dark:border-claude-darkBorder border-claude-border rounded-lg dark:text-claude-darkText text-claude-text dark:hover:bg-claude-darkSurfaceHover hover:bg-claude-surfaceHover transition-colors"
            >
              {i18nService.t('cancel')}
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={!answer.trim()}
              className="flex-1 px-4 py-2 bg-claude-accent text-white rounded-lg hover:bg-claude-accentHover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {i18nService.t('confirm')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
