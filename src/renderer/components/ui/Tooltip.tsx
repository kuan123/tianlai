import React, { useState, useRef, useCallback, useLayoutEffect, useEffect } from 'react';

interface TooltipProps {
  content: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  position?: 'top' | 'bottom' | 'left' | 'right';
  delay?: number;
  maxWidth?: string;
  disabled?: boolean;
}

const Tooltip: React.FC<TooltipProps> = ({
  content,
  children,
  className = '',
  position = 'top',
  delay = 300,
  maxWidth = '280px',
  disabled = false,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const [tooltipStyle, setTooltipStyle] = useState<React.CSSProperties | null>(null);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);

  const showTooltip = useCallback(() => {
    if (disabled) return;
    timeoutRef.current = setTimeout(() => {
      setIsVisible(true);
    }, delay);
  }, [delay, disabled]);

  const hideTooltip = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    setIsVisible(false);
  }, []);

  const updatePosition = useCallback(() => {
    if (!wrapperRef.current || !tooltipRef.current) return;
    const anchorRect = wrapperRef.current.getBoundingClientRect();
    const tooltipRect = tooltipRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const margin = 8;
    type TooltipPosition = 'top' | 'bottom' | 'left' | 'right';

    // Local-space coordinates (relative to the wrapper, which is the tooltip's
    // offsetParent): an ancestor transform (e.g. modal scale-in animation)
    // shifts anchor and tooltip together, so positioning stays correct.
    // position:fixed would instead re-anchor to the transformed ancestor
    // mid-animation and render far from the row — the reported bug.
    const localMiddle = anchorRect.height / 2 - tooltipRect.height / 2;
    const positions = {
      top: { top: -tooltipRect.height - margin, left: anchorRect.width / 2 - tooltipRect.width / 2 },
      bottom: { top: anchorRect.height + margin, left: anchorRect.width / 2 - tooltipRect.width / 2 },
      left: { top: localMiddle, left: -tooltipRect.width - margin },
      right: { top: localMiddle, left: anchorRect.width + margin },
    };

    // Viewport-space fit check: both rects share the same origin, so the
    // comparison stays valid inside a scaled/transformed ancestor.
    const fits = (pos: { top: number; left: number }) => {
      const absTop = anchorRect.top + pos.top;
      const absLeft = anchorRect.left + pos.left;
      return absTop >= margin &&
        absLeft >= margin &&
        absTop + tooltipRect.height <= viewportHeight - margin &&
        absLeft + tooltipRect.width <= viewportWidth - margin;
    };

    const fallbackOrderMap: Record<TooltipPosition, TooltipPosition[]> = {
      top: ['top', 'bottom', 'right', 'left'],
      bottom: ['bottom', 'top', 'right', 'left'],
      left: ['left', 'right', 'top', 'bottom'],
      right: ['right', 'left', 'top', 'bottom'],
    };
    const fallbackOrder = fallbackOrderMap[position];

    let chosen = positions[fallbackOrder[0]];
    for (const key of fallbackOrder) {
      const candidate = positions[key];
      if (fits(candidate)) {
        chosen = candidate;
        break;
      }
    }

    // Clamp in viewport space, then convert back to wrapper-local coordinates.
    const absTop = anchorRect.top + chosen.top;
    const absLeft = anchorRect.left + chosen.left;
    const clampedAbsLeft = Math.min(
      Math.max(absLeft, margin),
      viewportWidth - tooltipRect.width - margin
    );
    const clampedAbsTop = Math.min(
      Math.max(absTop, margin),
      viewportHeight - tooltipRect.height - margin
    );

    setTooltipStyle({
      top: Math.round(clampedAbsTop - anchorRect.top),
      left: Math.round(clampedAbsLeft - anchorRect.left),
      maxWidth,
      width: 'max-content',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
    });
  }, [maxWidth, position]);

  useLayoutEffect(() => {
    if (!isVisible) return;
    updatePosition();
  }, [isVisible, updatePosition, content]);

  useEffect(() => {
    if (!isVisible) return;
    const handleUpdate = () => updatePosition();
    window.addEventListener('resize', handleUpdate);
    window.addEventListener('scroll', handleUpdate, true);
    return () => {
      window.removeEventListener('resize', handleUpdate);
      window.removeEventListener('scroll', handleUpdate, true);
    };
  }, [isVisible, updatePosition]);

  return (
    <div
      ref={wrapperRef}
      className={`relative inline-block ${className}`}
      onMouseEnter={showTooltip}
      onMouseLeave={hideTooltip}
    >
      {children}
      {isVisible && content && (
        <div
          ref={tooltipRef}
          className={`absolute z-[100] px-3.5 py-2.5 text-[13px] leading-relaxed rounded-xl shadow-xl
            dark:bg-claude-darkBg bg-claude-bg
            dark:text-claude-darkText text-claude-text
            dark:border-claude-darkBorder border-claude-border border`}
          style={tooltipStyle ?? { maxWidth }}
        >
          {content}
        </div>
      )}
    </div>
  );
};

export default Tooltip;
