// 设置主视图（原弹窗迁移为普通视图）：结构与 McpView/SkillsView 对齐——
// 顶部 draggable 标题栏（折叠侧栏时露出更新徽章），内容区撑满内嵌 Settings（embedded）。
import React from 'react';
import { i18nService } from '../services/i18n';
import Settings, { type SettingsOpenOptions } from './Settings';
import WindowTitleBar from './window/WindowTitleBar';

interface SettingsViewProps extends SettingsOpenOptions {
  onClose: () => void;
  onChatPrefill?: (text: string) => void;
  /** 关于页「帮助中心」链接：跳整页帮助视图（三十一轮） */
  onShowHelp?: () => void;
  isSidebarCollapsed?: boolean;
}

const SettingsView: React.FC<SettingsViewProps> = ({
  onClose,
  initialTab,
  notice,
  onChatPrefill,
  onShowHelp,
  isSidebarCollapsed,
}) => {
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
            {i18nService.t('settings')}
          </h1>
        </div>
        <WindowTitleBar inline />
      </div>

      {/* Settings 内部自带滚动（contentRef 区），容器只负责撑满 */}
      <div className="flex-1 min-h-0 overflow-hidden">
        <Settings
          embedded
          onClose={onClose}
          initialTab={initialTab}
          notice={notice}
          onChatPrefill={onChatPrefill}
          onShowHelp={onShowHelp}
        />
      </div>
    </div>
  );
};

export default SettingsView;
