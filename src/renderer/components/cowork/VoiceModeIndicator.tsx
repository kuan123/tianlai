import React from 'react';
import { useSelector } from 'react-redux';

interface VoiceModeIndicatorProps {
  className?: string;
}

const VoiceModeIndicator: React.FC<VoiceModeIndicatorProps> = ({ className = '' }) => {
  const {
    listenModeEnabled,
    listenModeBuffer,
    silentModeEnabled,
  } = useSelector((state: any) => state.voice);

  if (!listenModeEnabled && !silentModeEnabled) {
    return null;
  }

  if (listenModeEnabled) {
    return (
      <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full ${className} dark:bg-claude-accent/10 bg-claude-accent/10 dark:text-claude-accentLight text-claude-accent`}>
        <div className="relative">
          <div className="w-2.5 h-2.5 rounded-full dark:bg-claude-accentLight bg-claude-accent animate-pulse" />
          <div className="absolute inset-0 w-2.5 h-2.5 rounded-full dark:bg-claude-accentLight bg-claude-accent animate-ping opacity-50" />
        </div>
        <span className="text-xs font-medium">聆听模式</span>
        <span className="text-xs opacity-70">
          ({listenModeBuffer.length} 条)
        </span>
      </div>
    );
  }

  if (silentModeEnabled) {
    return (
      <div className={`flex items-center gap-2 px-3 py-1.5 rounded-full ${className} dark:bg-claude-darkSurfaceHover bg-claude-surfaceHover dark:text-claude-darkTextSecondary text-claude-textSecondary`}>
        <div className="w-2.5 h-2.5 rounded-full dark:bg-claude-darkTextSecondary bg-claude-textSecondary" />
        <span className="text-xs font-medium">静默模式</span>
        <span className="text-xs opacity-60">说 "你听我说" 退出</span>
      </div>
    );
  }

  return null;
};

export default VoiceModeIndicator;
