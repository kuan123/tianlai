import React from 'react';
import { i18nService } from '../../services/i18n';
import SkillsManager from './SkillsManager';
import WindowTitleBar from '../window/WindowTitleBar';

interface SkillsViewProps {
  isSidebarCollapsed?: boolean;
}

const SkillsView: React.FC<SkillsViewProps> = ({ isSidebarCollapsed }) => {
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
            {i18nService.t('skills')}
          </h1>
        </div>
        <WindowTitleBar inline />
      </div>

      <div className="flex-1 overflow-y-auto min-h-0 [scrollbar-gutter:stable]">
        <div className="px-6 py-6">
          <SkillsManager />
        </div>
      </div>
    </div>
  );
};

export default SkillsView;
