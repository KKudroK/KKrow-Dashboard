import React, { useMemo, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, SearchX } from 'lucide-react';
import type { RouteParams, UrlParams } from './live/contracts';

export type Metric = readonly [label: ReactNode, value: ReactNode, color?: string];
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
export function PanelHead({ title, sub, end }: { title: ReactNode; sub?: ReactNode; end?: ReactNode }) {
  return (
    <header className="panel-head">
      <div className="panel-head-title">
        <h2>{title}</h2>
        {sub && <span className="panel-meta-pill">{sub}</span>}
      </div>
      {end}
    </header>
  );
}
export function Title({ children, sub, end }: { children: ReactNode; sub?: ReactNode; end?: ReactNode }) {
  return (
    <div className="page-title">
      <div className="page-title-group">
        <h1>{children}</h1>
        {sub && <span className="page-meta-chip">{sub}</span>}
      </div>
      {end}
    </div>
  );
}
export function Metrics({ items }: { items: readonly Metric[] }) {
  const style: CSSProperties & { '--count': number } = { '--count': items.length };
  return (
    <div className="metrics" style={style}>
      {items.map(([label, value, color], idx) => (
        <div className="metric" key={typeof label === 'string' ? label : idx}>
          <span className="metric-label">
            {color && <i className={`dot ${color}`} aria-hidden="true" />}
            {label}
          </span>
          <strong className="metric-value">{value}</strong>
        </div>
      ))}
    </div>
  );
}
export function Facts({ items }: { items: readonly Fact[] }) {
  return <dl className="facts">{items.map(([label, value, key = label]) => <div key={key}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty"><SearchX size={20} strokeWidth={1.7} /><p>{children}</p></div>;
}
export function Pager({ page, total, size, onChange }: { page: number; total: number; size: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <footer className="pager">
      <span>총 {total.toLocaleString('ko-KR')}건</span>
      <div>
        <button type="button" aria-label="이전 페이지" disabled={page <= 1} onClick={() => onChange(page - 1)}><ChevronLeft /></button>
        <span className="pager-status">{page} / {pages}</span>
        <button type="button" aria-label="다음 페이지" disabled={page >= pages} onClick={() => onChange(page + 1)}><ChevronRight /></button>
      </div>
    </footer>
  );
}
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return <a className="btn" href={to}><ArrowLeft size={15} />{children}</a>;
}
