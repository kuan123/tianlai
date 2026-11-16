import React, { useEffect, useState } from 'react';
import { XMarkIcon, InformationCircleIcon, CheckCircleIcon, ExclamationCircleIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';

export type ToastType = 'info' | 'success' | 'error' | 'warning';

interface ToastProps {
  message: string;
  type?: ToastType;
  duration?: number;
  onClose?: () => void;
}

const Toast: React.FC<ToastProps> = ({ 
  message, 
  type = 'info', 
  duration = 3000, 
  onClose 
}) => {
  const [isExiting, setIsExiting] = useState(false);
  const [progress, setProgress] = useState(100);

  useEffect(() => {
    const startTime = Date.now();
    const timer = setInterval(() => {
      const elapsed = Date.now() - startTime;
      const remaining = Math.max(0, 100 - (elapsed / duration) * 100);
      setProgress(remaining);
      if (remaining <= 0) {
        clearInterval(timer);
        setIsExiting(true);
        setTimeout(() => {
          onClose?.();
        }, 200);
      }
    }, 10);

    return () => clearInterval(timer);
  }, [duration, onClose]);

  const handleClose = () => {
    setIsExiting(true);
    setTimeout(() => {
      onClose?.();
    }, 200);
  };

  const iconMap = {
    info: <InformationCircleIcon className="h-4 w-4" />,
    success: <CheckCircleIcon className="h-4 w-4" />,
    error: <ExclamationCircleIcon className="h-4 w-4" />,
    warning: <ExclamationTriangleIcon className="h-4 w-4" />,
  };

  const colorMap = {
    info: {
      bg: 'bg-blue-50 dark:bg-blue-500/10',
      border: 'border-blue-200 dark:border-blue-500/30',
      text: 'text-blue-800 dark:text-blue-300',
      icon: 'text-blue-600 dark:text-blue-400',
      bar: 'bg-claude-info',
    },
    success: {
      bg: 'bg-green-50 dark:bg-green-500/10',
      border: 'border-green-200 dark:border-green-500/30',
      text: 'text-green-800 dark:text-green-300',
      icon: 'text-green-600 dark:text-green-400',
      bar: 'bg-claude-success',
    },
    error: {
      bg: 'bg-red-50 dark:bg-red-500/10',
      border: 'border-red-200 dark:border-red-500/30',
      text: 'text-red-800 dark:text-red-300',
      icon: 'text-red-600 dark:text-red-400',
      bar: 'bg-claude-error',
    },
    warning: {
      bg: 'bg-amber-50 dark:bg-amber-500/10',
      border: 'border-amber-200 dark:border-amber-500/30',
      text: 'text-amber-800 dark:text-amber-300',
      icon: 'text-amber-600 dark:text-amber-400',
      bar: 'bg-claude-warning',
    },
  };

  const colors = colorMap[type];

  return (
    <div className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 pointer-events-auto ${isExiting ? 'toast-exit' : 'toast-enter'}`}>
      <div className={`w-full max-w-sm rounded-xl border ${colors.border} ${colors.bg} px-4 py-3 shadow-lg backdrop-blur-sm`}>
        <div className="flex items-center gap-3">
          <div className={`shrink-0 ${colors.icon}`}>
            {iconMap[type]}
          </div>
          <div className="flex-1 text-sm font-medium leading-none">
            {message}
          </div>
          <button
            onClick={handleClose}
            className="shrink-0 rounded-full p-1 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            aria-label="Close"
          >
            <XMarkIcon className="h-4 w-4 opacity-60 hover:opacity-100" />
          </button>
        </div>
        <div className="absolute bottom-0 left-0 h-0.5 bg-black/5 dark:bg-white/5 w-full">
          <div
            className={`h-full transition-all duration-100 ease-linear ${colors.bar}`}
            style={{ width: `${progress}%` }}
          />
        </div>
      </div>
    </div>
  );
};

export default Toast;
