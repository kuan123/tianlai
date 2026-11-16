import React from 'react';
import VoiceModeIndicator from './VoiceModeIndicator';

interface CallStatusBarProps {
  isInCall: boolean;
  recordingStatus: 'idle' | 'recording';
  asrStatus: 'idle' | 'recognizing';
  currentTranscript: string;
  isAwaitingNextRound: boolean;
}

const VoiceWaveform: React.FC<{ isActive: boolean; color: string }> = ({ isActive, color }) => (
  <div className="flex items-center gap-0.5">
    {[1, 2, 3, 4, 5].map((i) => (
      <span
        key={i}
        className={`w-1 rounded-full transition-all duration-200 ${
          isActive ? 'voice-wave-bar' : 'h-2 opacity-30'
        }`}
        style={{ 
          backgroundColor: color, 
          animationDelay: `${(i - 1) * 150}ms` 
        }}
      />
    ))}
  </div>
);

const CallStatusBar: React.FC<CallStatusBarProps> = ({
  isInCall,
  recordingStatus,
  asrStatus,
  currentTranscript,
  isAwaitingNextRound,
}) => {
  if (!isInCall) return null;

  const getStatusText = () => {
    if (asrStatus === 'recognizing') return '正在识别...';
    if (isAwaitingNextRound) return '请说话...';
    return '通话中';
  };

  const isActive = recordingStatus === 'recording' || asrStatus === 'recognizing';
  const statusColor = asrStatus === 'recognizing' 
    ? 'var(--color-claude-voiceListening, #3B82F6)' 
    : 'var(--color-claude-voiceRecording, #EF4444)';

  return (
    <div className="mb-2 px-4 py-3 rounded-xl dark:bg-claude-darkSurface/80 bg-claude-surface/80 dark:border border-claude-border/50 dark:border-claude-darkBorder/50 backdrop-blur-sm">
      <VoiceModeIndicator className="mb-3" />

      <div className="flex items-center gap-3">
        <div className="relative">
          <div
            className={`w-2.5 h-2.5 rounded-full transition-colors ${
              isActive ? 'animate-pulse' : ''
            }`}
            style={{ 
              backgroundColor: isActive ? statusColor : 'var(--color-success, #10B981)',
              boxShadow: isActive ? `0 0 8px ${statusColor}` : 'none'
            }}
          />
        </div>

        <VoiceWaveform isActive={isActive} color={statusColor} />

        <span className="text-sm dark:text-claude-darkTextSecondary text-claude-textSecondary font-medium">
          {getStatusText()}
        </span>
      </div>

      {currentTranscript && (
        <div className="mt-2 text-sm">
          <span className="dark:text-claude-darkTextSecondary text-claude-textSecondary">我:</span>
          <span className="ml-1.5 dark:text-claude-darkText text-claude-text">
            {currentTranscript}
          </span>
        </div>
      )}
    </div>
  );
};

export default CallStatusBar;
