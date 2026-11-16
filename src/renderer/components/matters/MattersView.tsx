import React from 'react';
import { i18nService } from '../../services/i18n';
import MattersTab from './MattersTab';
import WindowTitleBar from '../window/WindowTitleBar';

interface MattersViewProps {
  isSidebarCollapsed?: boolean;
  /** 邮件条目跨视图跳转：切到 MailView 并定位该封（二期三源时间线） */
  onShowMailAt?: (folder: string, uid: number) => void;
}

/** 事项主导航页：语音记录经大模型归类聚合后的事项卡片墙 + 总结详情 */
const MattersView: React.FC<MattersViewProps> = ({ isSidebarCollapsed, onShowMailAt }) => {
  const isMac = window.electron.platform === 'darwin';
  return (
    <div className="flex-1 flex flex-col dark:bg-claude-darkBg bg-claude-bg h-full">
      <div className="draggable flex h-12 items-center justify-between px-4 border-b dark:border-claude-darkBorder border-claude-border shrink-0">
        <div className="flex items-center space-x-3 h-8">
          {isSidebarCollapsed && (
            <div className={`non-draggable flex items-center gap-1 ${isMac ? 'pl-[68px]' : ''}`}>
            </div>
          )}
          <h1 className="text-lg font-semibold dark:text-claude-darkText text-claude-text">
            {i18nService.t('voiceMatters')}
          </h1>
        </div>
        <WindowTitleBar inline />
      </div>

      <div className="flex-1 overflow-y-auto min-h-0 [scrollbar-gutter:stable]">
        <div className="w-full px-4 py-6">
          <MattersTab onShowMailAt={onShowMailAt} />
        </div>
      </div>
    </div>
  );
};

export default MattersView;
