import React, { useEffect, useRef, useState } from 'react';
import { i18nService } from '../services/i18n';

/**
 * 登录门（本地账号登录）。
 *
 * - 打开程序检测登录态：无记录或版本更新后 → 全屏阻断展示本组件
 * - 预填系统用户名，一键确认登录（也可先修改用户名）
 */

interface LoginGateProps {
  onAgreed: () => void;
}

const LoginGate: React.FC<LoginGateProps> = ({ onAgreed }) => {
  const [suggestedUsername, setSuggestedUsername] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // App 传 inline 箭头每次渲染都变，经 ref 取用避免回调漂移
  const onAgreedRef = useRef(onAgreed);
  onAgreedRef.current = onAgreed;

  useEffect(() => {
    window.electron.login.getStatus().then((status) => {
      setSuggestedUsername(status.suggestedUsername || '');
    }).catch(() => {
      // 取不到状态时仍展示登录按钮，点击后按空用户名失败提示
    });
  }, []);

  const handleLogin = async () => {
    const trimmed = suggestedUsername.trim();
    if (!trimmed) {
      setError(i18nService.t('loginGateAgreeFailed'));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await window.electron.login.agree(trimmed);
      if (!result.success) {
        setError(result.error || i18nService.t('loginGateAgreeFailed'));
        return;
      }
      onAgreedRef.current();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex flex-col items-center justify-center overflow-hidden dark:bg-claude-darkBg bg-claude-bg">
      <div className="flex flex-col items-center gap-5 p-10 max-w-md text-center">
        <img src="logo.png" alt="天籁" className="h-16 w-16 rounded-2xl select-none" />
        <div className="text-xl font-semibold dark:text-claude-darkText text-claude-text">
          {i18nService.t('loginGateTitle')}
        </div>
        <button
          onClick={() => { void handleLogin(); }}
          disabled={submitting}
          className="px-4 py-2 rounded-lg bg-claude-accent text-white text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {submitting ? i18nService.t('loginGateSubmitting') : i18nService.t('loginGateAgree')}
        </button>
        {suggestedUsername && (
          <p className="text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary">
            {suggestedUsername}
          </p>
        )}
        {error && (
          <p className="text-xs text-red-500 dark:text-red-400">{error}</p>
        )}
      </div>
    </div>
  );
};

export default LoginGate;
