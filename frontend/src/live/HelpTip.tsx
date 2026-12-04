import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';
import './HelpTip.css';

interface TipPosition {
  top: number;
  left: number;
  placement: 'top' | 'bottom';
  align: 'left' | 'center' | 'right';
}

export default function HelpTip({
  text,
  align = 'center',
  lang,
}: {
  text: string;
  lang?: string;
  align?: 'left' | 'center' | 'right';
}) {
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const [pos, setPos] = useState<TipPosition | null>(null);

  const open = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const placement: 'top' | 'bottom' = rect.top < 110 ? 'bottom' : 'top';
    const top = placement === 'top' ? rect.top - 8 : rect.bottom + 8;
    const pad = 16;
    const maxHalf = 136;
    let effectiveAlign = align;
    let left = rect.left + rect.width / 2;
    if (align === 'left') {
      left = Math.max(pad, Math.min(rect.left, vw - 260 - pad));
    } else if (align === 'right') {
      left = Math.min(vw - pad, Math.max(rect.right, 260 + pad));
    } else {
      if (left < maxHalf + pad) {
        effectiveAlign = 'left';
        left = Math.max(pad, rect.left);
      } else if (left > vw - maxHalf - pad) {
        effectiveAlign = 'right';
        left = Math.min(vw - pad, rect.right);
      }
    }
    const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    setPos({ top: top / zoom, left: left / zoom, placement, align: effectiveAlign });
  }, [align]);

  const close = useCallback(() => setPos(null), []);

  useEffect(() => {
    if (!pos) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchorRef.current?.contains(event.target)) close();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', closeOutside);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', closeOutside);
    };
  }, [pos, close]);

  return (
    <span
      ref={anchorRef}
      className={`help-tip help-tip-${align}`}
      tabIndex={0}
      role="note"
      lang={lang}
      aria-label={text}
      onMouseEnter={open}
      onMouseLeave={close}
      onFocus={open}
      onBlur={close}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        open();
      }}
      onClick={event => {
        event.preventDefault();
        event.stopPropagation();
        open();
      }}
    >
      <HelpCircle size={13} strokeWidth={1.9} aria-hidden="true" />
      {pos && typeof document !== 'undefined' && createPortal(
        <span
          className={`help-tip-pop help-tip-pop-${pos.placement} help-tip-pop-${pos.align}`}
          role="tooltip"
          lang={lang}
          style={{ top: pos.top, left: pos.left }}
        >
          {text}
        </span>,
        document.body,
      )}
    </span>
  );
}
