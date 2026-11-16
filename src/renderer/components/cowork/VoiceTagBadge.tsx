import React from 'react';

interface VoiceTagBadgeProps {
  kind: 'reply' | 'notify' | 'confirm' | 'close';
  children: React.ReactNode;
}

const tagStyles: Record<string, { bg: string; text: string; border: string; icon: string }> = {
  reply: {
    bg: 'bg-blue-100',
    text: 'text-blue-700',
    border: 'border-blue-200',
    icon: '🔊',
  },
  notify: {
    bg: 'bg-green-100',
    text: 'text-green-700',
    border: 'border-green-200',
    icon: '📢',
  },
  confirm: {
    bg: 'bg-yellow-100',
    text: 'text-yellow-700',
    border: 'border-yellow-200',
    icon: '❓',
  },
  close: {
    bg: 'bg-red-100',
    text: 'text-red-700',
    border: 'border-red-200',
    icon: '👋',
  },
};

export const VoiceTagBadge: React.FC<VoiceTagBadgeProps> = ({ kind, children }) => {
  const style = tagStyles[kind];
  
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-medium ${style.bg} ${style.text} ${style.border}`}>
      <span>{style.icon}</span>
      <span>{children}</span>
    </span>
  );
};