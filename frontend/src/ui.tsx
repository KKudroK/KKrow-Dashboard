import React, { useEffect, useMemo, useRef, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeft, SearchX } from 'lucide-react';
import { flushSync } from 'react-dom';
import type { RouteParams, UrlParams } from './routeTypes';

export type Metric = readonly [label: string, value: ReactNode, color?: string];
export type Fact = readonly [label: string, value: ReactNode, key?: string];

const readHash = () => window.location.hash;
function subscribe(fn: () => void) {
  window.addEventListener('hashchange', fn);
  return () => window.removeEventListener('hashchange', fn);
}
export function useRoute(): { page: string; params: UrlParams } {
  const hash = useSyncExternalStore(subscribe, readHash);
  return useMemo(() => {
    const [page, query = ''] = hash.replace(/^#\/?/, '').split('?');
    return { page: page || 'workload', params: Object.fromEntries(new URLSearchParams(query)) };
  }, [hash]);
}
export function href(page: string, params: RouteParams = {}) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value != null && value !== '') search.append(name, String(value));
  }
  const query = search.toString();
  return '#/' + page + (query ? '?' + query : '');
}
export function go(page: string, params?: RouteParams) { window.location.hash = href(page, params); }

export function selectTableRow(event: React.MouseEvent<HTMLTableElement>, route = '#/') {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const link = event.target instanceof Element
    ? event.target.closest<HTMLAnchorElement>('tbody > tr > td:first-child > a[href]')
    : null;
  if (!link?.getAttribute('href')?.startsWith(route)) return;

  event.preventDefault();
  if (link.hash === window.location.hash) return;
  // Keep pressed and selected rows on the same paint.
  const oldURL = window.location.href;
  window.history.pushState(null, '', link.hash);
  flushSync(() => window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href })));
}
export function PanelHead({ title, sub, end }: { title: ReactNode; sub?: ReactNode; end?: ReactNode }) {
  return <header className="panel-head"><div><h2>{title}</h2>{sub && <small>{sub}</small>}</div>{end}</header>;
}
export function Title({ children, sub, start, end }: { children: ReactNode; sub?: ReactNode; start?: ReactNode; end?: ReactNode }) {
  const heading = <div><h1>{children}</h1>{sub && <p>{sub}</p>}</div>;
  return <div className="page-title">{start ? <div className="page-title-start">{start}{heading}</div> : heading}{end}</div>;
}
export function Metrics({ items, labelExtra }: { items: readonly Metric[]; labelExtra?: (label: string) => ReactNode }) {
  const style: CSSProperties & { '--count': number } = { '--count': items.length };
  return <div className="metrics" style={style}>{items.map(([label,value,color]) =>
    <div className="metric" key={label}><span>{label}{labelExtra?.(label)}</span><strong className={color}>{value}</strong></div>)}</div>;
}
export function Facts({ items }: { items: readonly Fact[] }) {
  return <dl className="facts">{items.map(([label, value, key = label]) => <div key={key}><dt>{label}</dt><dd>{value == null || value === '' ? 'N/A' : value}</dd></div>)}</dl>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><SearchX size={23}/><p>{children}</p></div>;
}
export function Pending({ label = '목록을 불러오는 중입니다' }: { label?: string } = {}) {
  return <span className="visually-hidden" role="status">{label}</span>;
}

export function usePreventDrag(enabled: boolean) {
  const canceledDrag = useRef(false);
  if (!enabled) return;

  return {
    onPointerDownCapture: () => { canceledDrag.current = false; },
    onDragStart: (event: React.DragEvent) => {
      event.preventDefault();
      canceledDrag.current = true;
    },
    onClickCapture: (event: React.MouseEvent) => {
      // A canceled link drag may still be followed by a pointer click.
      if (!canceledDrag.current || event.detail === 0) return;
      canceledDrag.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  };
}

const pageDragDistance = 48;

export function Pager({ page, total, size, onChange, dragSelector, scopeSelector }: {
  page: number; total: number; size: number; onChange: (page: number) => void;
  dragSelector: string; scopeSelector?: string;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const pages = Math.max(1, Math.ceil(total / size));

  useEffect(() => {
    const scope = scopeSelector ? anchor.current?.closest(scopeSelector) : anchor.current?.parentElement;
    if (!scope || pages < 2) return;
    const surfaces = [...scope.querySelectorAll<HTMLElement>(dragSelector)];
    const addedTabStops = new Set<HTMLElement>();
    let gesture: { id: number; x: number; y: number; surface: HTMLElement; horizontal: boolean } | undefined;
    let suppressClick = false;

    const updateSurfaces = () => {
      for (const surface of surfaces) {
        // Let wide tables scroll horizontally. Their existing heading can still turn the page.
        const enabled = surface.scrollWidth <= surface.clientWidth + 1;
        surface.toggleAttribute('data-page-drag', enabled);
        if (enabled && surface.tabIndex < 0 && !surface.hasAttribute('tabindex')) {
          surface.tabIndex = 0;
          addedTabStops.add(surface);
        } else if (!enabled && addedTabStops.delete(surface)) {
          surface.removeAttribute('tabindex');
        }
      }
    };
    const resize = new ResizeObserver(updateSurfaces);
    for (const surface of surfaces) {
      resize.observe(surface);
      if (surface.firstElementChild) resize.observe(surface.firstElementChild);
    }
    updateSurfaces();

    const pointerDown = (event: PointerEvent) => {
      const surface = event.currentTarget as HTMLElement;
      if (!event.isPrimary || event.button !== 0 || !surface.hasAttribute('data-page-drag')) return;
      if (event.target instanceof Element && event.target.closest('select, input, textarea, [contenteditable="true"]')) return;
      suppressClick = false;
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, surface, horizontal: false };
    };
    const pointerMove = (event: PointerEvent) => {
      if (event.pointerId !== gesture?.id || gesture.horizontal) return;
      const x = Math.abs(event.clientX - gesture.x);
      const y = Math.abs(event.clientY - gesture.y);
      if (y > 12 && y >= x) {
        gesture = undefined;
        return;
      }
      if (x < 12 || x <= y * 1.25) return;
      gesture.horizontal = true;
      suppressClick = true;
      gesture.surface.setPointerCapture(event.pointerId);
    };
    const pointerUp = (event: PointerEvent) => {
      if (event.pointerId !== gesture?.id) return;
      const { x, y, horizontal } = gesture;
      gesture = undefined;
      const dx = event.clientX - x;
      if (!horizontal || Math.abs(dx) < pageDragDistance || Math.abs(dx) <= Math.abs(event.clientY - y) * 1.25) return;
      const next = Math.max(1, Math.min(pages, page + (dx < 0 ? 1 : -1)));
      if (next !== page) onChange(next);
    };
    const pointerCancel = (event: PointerEvent) => {
      if (event.pointerId === gesture?.id) gesture = undefined;
    };
    const cancelNativeDrag = (event: DragEvent) => {
      if (gesture) event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      if (!suppressClick || !event.detail) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    const keyDown = (event: KeyboardEvent) => {
      if (event.target !== event.currentTarget || event.defaultPrevented ||
          !(event.currentTarget as HTMLElement).hasAttribute('data-page-drag')) return;
      const offset = event.key === 'ArrowRight' || event.key === 'PageDown' ? 1
        : event.key === 'ArrowLeft' || event.key === 'PageUp' ? -1 : 0;
      if (!offset) return;
      event.preventDefault();
      const next = Math.max(1, Math.min(pages, page + offset));
      if (next !== page) onChange(next);
    };

    for (const surface of surfaces) {
      surface.addEventListener('keydown', keyDown);
      surface.addEventListener('pointerdown', pointerDown);
      surface.addEventListener('dragstart', cancelNativeDrag);
      surface.addEventListener('click', click, true);
    }
    window.addEventListener('pointermove', pointerMove);
    window.addEventListener('pointerup', pointerUp);
    window.addEventListener('pointercancel', pointerCancel);

    return () => {
      resize.disconnect();
      for (const surface of surfaces) {
        surface.removeEventListener('keydown', keyDown);
        surface.removeEventListener('pointerdown', pointerDown);
        surface.removeEventListener('dragstart', cancelNativeDrag);
        surface.removeEventListener('click', click, true);
      }
      for (const surface of surfaces) surface.removeAttribute('data-page-drag');
      for (const surface of addedTabStops) surface.removeAttribute('tabindex');
      window.removeEventListener('pointermove', pointerMove);
      window.removeEventListener('pointerup', pointerUp);
      window.removeEventListener('pointercancel', pointerCancel);
    };
  }, [dragSelector, scopeSelector, page, pages, onChange]);

  return pages > 1 ? <span hidden ref={anchor}/> : null;
}
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return <a className="btn" href={to}><ArrowLeft size={15}/>{children}</a>;
}

