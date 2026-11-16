import React from 'react';
import { i18nService } from '../../services/i18n';
import { USER_MANUAL_HTML } from '../settings/userManual';
import WindowTitleBar from '../window/WindowTitleBar';
import { XMarkIcon } from '@heroicons/react/24/outline';

interface HelpCenterViewProps {
  onClose: () => void;
  isSidebarCollapsed?: boolean;
}

/** 帮助中心主视图（三十一轮）：操作说明 HTML 升级为左侧导航+右侧详情的离线手册，
 *  以整页视图覆盖主界面（头像菜单 → 帮助 → 帮助中心；设置 → 关于页同入口）。
 *  iframe srcDoc 内嵌——离线可用、dev/打包行为一致（仅文末一段内联锚点脚本，
 *  无外链，不加 sandbox——srcDoc 的 fragment 导航会冲掉内容，详见 userManual 注释）。 */
const HelpCenterView: React.FC<HelpCenterViewProps> = ({ onClose, isSidebarCollapsed }) => {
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
            {i18nService.t('helpCenterTitle')}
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

      {/* 手册整页铺满（自带左导航右详情布局与暗色适配） */}
      <div className="flex-1 min-h-0 overflow-hidden">
        <iframe
          srcDoc={USER_MANUAL_HTML}
          title={i18nService.t('helpCenterTitle')}
          className="w-full h-full border-0 bg-white dark:bg-claude-darkBg"
        />
      </div>
    </div>
  );
};

export default HelpCenterView;
