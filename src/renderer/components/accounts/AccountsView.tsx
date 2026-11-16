import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRightStartOnRectangleIcon,
  EnvelopeIcon,
  UserCircleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import EmailSkillConfig from '../skills/EmailSkillConfig';
import WindowTitleBar from '../window/WindowTitleBar';
import type { CoworkUsageStats, MailState } from '../../types/electron';

interface AccountsViewProps {
  onClose: () => void;
  /** 退出登录（回登录门，语义与头像菜单一致） */
  onLogout: () => void;
  isSidebarCollapsed?: boolean;
}

// 头像字符：优先取中文名首字（如 "zhangsan(张三)" → 张），无中文则取首字母大写（与 Sidebar 同规则）
const avatarChar = (name: string): string => {
  const cn = name.match(/[一-龥]/);
  if (cn) return cn[0];
  const c = name.trim().charAt(0);
  return /[a-zA-Z]/.test(c) ? c.toUpperCase() : c;
};

// token/时长格式化（CoworkTrajectoryPanel 同规则本地复刻，不跨组件 import）
const fmtTokens = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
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

type LoginStatus = Awaited<ReturnType<typeof window.electron.login.getStatus>>;

/** 账号及登录主视图（三十一轮）：账号卡（头像/姓名/徽章）+ 用量统计 5 格 + 登录信息列表
 *  （邮箱统一管理，未登录可直接在此配置）。 */
const AccountsView: React.FC<AccountsViewProps> = ({
  onClose,
  onLogout,
  isSidebarCollapsed,
}) => {
  const isMac = window.electron.platform === 'darwin';

  // ===== 账号卡 =====
  const [loginStatus, setLoginStatus] = useState<LoginStatus | null>(null);
  const refreshLogin = useCallback(async () => {
    try {
      setLoginStatus(await window.electron.login.getStatus());
    } catch {
      // 状态读取失败保持现状
    }
  }, []);

  // ===== 用量统计 =====
  const [stats, setStats] = useState<CoworkUsageStats | null>(null);

  // ===== 登录列表 =====
  const [mailState, setMailState] = useState<MailState | null>(null);
  const [showMailForm, setShowMailForm] = useState(false);

  const refreshMail = useCallback(async () => {
    try {
      const r = await window.electron.mail.getState();
      if (r.success && r.state) setMailState(r.state);
    } catch {
      // 状态读取失败保持现状
    }
  }, []);

  // 挂载即拉全量状态
  useEffect(() => {
    void refreshLogin();
    window.electron.cowork.usageStats().then((r) => {
      if (r.success && r.stats) setStats(r.stats);
    }).catch(() => undefined);
    void refreshMail();
  }, [refreshLogin, refreshMail]);

  // ===== 展示派生 =====
  const displayName = loginStatus?.displayName ?? loginStatus?.username ?? '';
  const secondaryName = loginStatus?.userFullName && loginStatus.userFullName !== displayName
    ? loginStatus.userFullName
    : (loginStatus?.username ?? '');
  const needLogin = Boolean(loginStatus?.needLogin);

  const statCards: Array<{ label: string; value: string }> = stats
    ? [
        { label: i18nService.t('accountsStatTotalTokens'), value: fmtTokens(stats.totalTokens) },
        { label: i18nService.t('accountsStatPeakDayTokens'), value: fmtTokens(stats.peakDayTokens) },
        { label: i18nService.t('accountsStatLongestTask'), value: stats.longestTaskMs > 0 ? fmtDuration(stats.longestTaskMs) : '—' },
        { label: i18nService.t('accountsStatLongestStreak'), value: String(stats.longestStreakDays) },
        { label: i18nService.t('accountsStatCurrentStreak'), value: String(stats.currentStreakDays) },
      ]
    : [];

  const rowBtn = 'text-xs px-2.5 py-1.5 rounded-lg border dark:border-claude-darkBorder border-claude-border dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-claude-accent dark:hover:text-claude-accent hover:border-claude-accent dark:hover:border-claude-accent transition-colors disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <div className="flex-1 flex flex-col dark:bg-claude-darkBg bg-claude-bg h-full">
      <div className="draggable flex h-12 items-center justify-between px-4 border-b dark:border-claude-darkBorder border-claude-border shrink-0">
        <div className="flex items-center space-x-3 h-8">
          {isSidebarCollapsed && (
            <div className={`non-draggable flex items-center gap-1 ${isMac ? 'pl-[68px]' : ''}`}>
            </div>
          )}
          <h1 className="text-lg font-semibold dark:text-claude-darkText text-claude-text">
            {i18nService.t('accountsTitle')}
          </h1>
        </div>
        <div className="non-draggable flex items-center gap-1">
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 inline-flex items-center justify-center rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary hover:bg-claude-surfaceHover dark:hover:bg-claude-darkSurfaceHover transition-colors"
            title={i18nService.t('close')}
            aria-label={i18nService.t('close')}
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
          <WindowTitleBar inline />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto min-h-0 [scrollbar-gutter:stable]">
        <div className="px-6 py-6 max-w-4xl mx-auto space-y-6">

          {/* 账号卡：头像 + 姓名三件套 + 徽章 + 退出登录 */}
          <div className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface/30 bg-claude-surface/30 p-5 flex items-center gap-4">
            <div className="h-14 w-14 rounded-full bg-claude-accent text-white flex items-center justify-center text-xl font-semibold shrink-0 select-none">
              {avatarChar(displayName || '?')}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-base font-semibold dark:text-claude-darkText text-claude-text truncate">
                  {displayName || i18nService.t('accountsNotLoggedIn')}
                </span>
                <span className="text-[11px] px-1.5 py-0.5 rounded-full shrink-0 bg-claude-accent/10 text-claude-accent">
                  {i18nService.t('accountsBadgeLocal')}
                </span>
              </div>
              {secondaryName && (
                <div className="mt-0.5 text-xs dark:text-claude-darkTextSecondary text-claude-textSecondary truncate">
                  {secondaryName}
                </div>
              )}
            </div>
            {!needLogin && (
              <button
                type="button"
                onClick={onLogout}
                className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg dark:text-claude-darkTextSecondary text-claude-textSecondary hover:text-red-500 dark:hover:text-red-400 hover:bg-red-500/10 transition-colors"
              >
                <ArrowRightStartOnRectangleIcon className="h-3.5 w-3.5" />
                {i18nService.t('logout')}
              </button>
            )}
          </div>

          {/* 用量统计 5 格（cowork:usageStats 全表扫推导） */}
          <div>
            <div className="grid grid-cols-5 gap-3">
              {statCards.length > 0 ? statCards.map((card) => (
                <div
                  key={card.label}
                  className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface/30 bg-claude-surface/30 px-3 py-3 text-center"
                >
                  <div className="text-lg font-semibold dark:text-claude-darkText text-claude-text truncate" title={card.value}>
                    {card.value}
                  </div>
                  <div className="mt-1 text-[11px] leading-tight dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {card.label}
                  </div>
                </div>
              )) : Array.from({ length: 5 }, (_, i) => (
                <div
                  key={i}
                  className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface/30 bg-claude-surface/30 px-3 py-3 text-center"
                >
                  <div className="text-lg font-semibold dark:text-claude-darkTextSecondary text-claude-textSecondary">—</div>
                </div>
              ))}
            </div>
            {/* 仅空态提示（统计起点文案三十二轮按需移除）；统计加载后不占位 */}
            {!stats && (
              <p className="mt-2 text-[11px] dark:text-claude-darkTextSecondary/70 text-claude-textSecondary/70">
                {i18nService.t('accountsStatsEmpty')}
              </p>
            )}
          </div>

          {/* 登录信息列表 */}
          <div className="rounded-xl border dark:border-claude-darkBorder border-claude-border dark:bg-claude-darkSurface/30 bg-claude-surface/30 overflow-hidden">
            <div className="px-4 pt-3.5 pb-1 text-sm font-medium dark:text-claude-darkText text-claude-text">
              {i18nService.t('accountsLoginSection')}
            </div>

            {/* 本地登录（当前账号只读展示；登录/改名走登录门与关于页） */}
            <div className="border-t dark:border-claude-darkBorder border-claude-border">
              <div className="flex items-center gap-3 px-4 py-3.5">
                <UserCircleIcon className="h-5 w-5 shrink-0 dark:text-claude-darkTextSecondary text-claude-textSecondary" />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium dark:text-claude-darkText text-claude-text">
                    {i18nService.t('accountsBadgeLocal')}
                  </div>
                  <div className="text-xs truncate dark:text-claude-darkTextSecondary text-claude-textSecondary">
                    {needLogin ? i18nService.t('accountsNotLoggedIn') : displayName}
                  </div>
                </div>
              </div>
            </div>

            {/* 邮箱（EmailSkillConfig 内嵌） */}
            <div className="border-t dark:border-claude-darkBorder border-claude-border">
              <div className="flex items-center gap-3 px-4 py-3.5">
                <EnvelopeIcon className="h-5 w-5 shrink-0 dark:text-claude-darkTextSecondary text-claude-textSecondary" />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium dark:text-claude-darkText text-claude-text">
                    {i18nService.t('mailNavLabel')}
                  </div>
                  <div className={`text-xs truncate ${mailState?.configured ? 'text-emerald-600 dark:text-emerald-400' : 'dark:text-claude-darkTextSecondary text-claude-textSecondary'}`}>
                    {mailState == null
                      ? '…'
                      : mailState.configured
                        ? `${i18nService.t('accountsConfigured')} · ${mailState.account}`
                        : i18nService.t('accountsNotConfigured')}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !showMailForm;
                      setShowMailForm(next);
                      // 收起表单时刷新状态行——内嵌表单保存无事件钩子，收起即读取最新配置时机
                      if (!next) void refreshMail();
                    }}
                    className={rowBtn}
                  >
                    {showMailForm ? i18nService.t('accountsCollapse') : i18nService.t('accountsConfigure')}
                  </button>
                </div>
              </div>
              {showMailForm && (
                <div className="px-4 pb-4 border-t dark:border-claude-darkBorder border-claude-border">
                  <EmailSkillConfig />
                </div>
              )}
            </div>

          </div>
        </div>
      </div>
    </div>
  );
};

export default AccountsView;
