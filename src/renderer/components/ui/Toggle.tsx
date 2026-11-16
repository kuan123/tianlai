import type { MouseEvent } from 'react';

interface ToggleProps {
  on: boolean;
  /** 缺省时为纯展示开关（配合 disabled，用于功能未开放的场景） */
  onClick?: () => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
}

/** 全局唯一开关实现：md=h-6 w-11（设置页行内），sm=h-5 w-9（卡片头部紧凑位）。 */
export function Toggle({ on, onClick, disabled, size = 'md' }: ToggleProps) {
  const track = size === 'sm'
    ? 'h-5 w-9'
    : 'h-6 w-11';
  const thumb = size === 'sm'
    ? 'h-3.5 w-3.5'
    : 'h-4 w-4';
  const shift = size === 'sm'
    ? (on ? 'translate-x-4' : 'translate-x-1')
    : (on ? 'translate-x-6' : 'translate-x-1');
  return (
    <button
      type='button'
      role='switch'
      aria-checked={on}
      disabled={disabled}
      onClick={(e: MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (!disabled && onClick) onClick();
      }}
      className={`relative inline-flex ${track} flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
        on ? 'bg-claude-accent' : 'bg-gray-300 dark:bg-gray-600'
      }`}
    >
      <span className={`inline-block ${thumb} transform rounded-full bg-white transition-transform ${shift}`} />
    </button>
  );
}
