import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';
import './HelpTip.css';

interface TipPosition {
  top: number;
  left: number;
}

type TipSection = { heading: string; items: readonly string[] };

export default function HelpTip({
  text,
  align = 'center',
  lang,
}: {
  text: string | readonly TipSection[];
  lang?: string;
  align?: 'left' | 'center' | 'right';
}) {
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<TipPosition | 'pending' | null>(null);
  const isOpen = pos !== null;
  const label = typeof text === 'string' ? text : text.map(({ heading, items }) => [heading, ...items].join('. ')).join('. ');

  const open = useCallback(() => setPos(current => current ?? 'pending'), []);
  const close = useCallback(() => setPos(null), []);

  useLayoutEffect(() => {
    if (pos !== 'pending') return;
    const anchor = anchorRef.current?.getBoundingClientRect();
    const popup = popupRef.current?.getBoundingClientRect();
    if (!anchor || !popup) return;

    const pad = 16;
    const gap = 8;
    const x = align === 'left' ? anchor.left : align === 'right' ? anchor.right - popup.width
      : anchor.left + (anchor.width - popup.width) / 2;
    const above = anchor.top - popup.height - gap;
    const y = above >= pad ? above : anchor.bottom + gap;
    const left = Math.max(pad, Math.min(x, window.innerWidth - popup.width - pad));
    const top = Math.max(pad, Math.min(y, window.innerHeight - popup.height - pad));
    const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    setPos({ top: top / zoom, left: left / zoom });
  }, [pos, align]);

  useEffect(() => {
    if (!isOpen) return;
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
  }, [isOpen, close]);

  return (
    <span
      ref={anchorRef}
      className={`help-tip help-tip-${align}`}
      tabIndex={0}
      role="note"
      lang={lang}
      aria-label={label}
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
        <div
          ref={popupRef}
          className={typeof text === 'string' ? 'help-tip-pop' : 'help-tip-pop help-tip-pop-sections'}
          role="tooltip"
          lang={lang}
          style={pos === 'pending' ? { top: 0, left: 0, visibility: 'hidden' } : pos}
        >
          {typeof text === 'string' ? text : text.map(({ heading, items }) => <div key={heading}>
            <strong>{heading}</strong>
            <ul>{items.map(item => <li key={item}>{item}</li>)}</ul>
          </div>)}
        </div>,
        document.body,
      )}
    </span>
  );
}
