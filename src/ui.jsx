import React, { useEffect, useSyncExternalStore } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, SearchX } from 'lucide-react';

const readHash = () => window.location.hash;
function subscribe(fn) {
  window.addEventListener('hashchange', fn);
  return () => window.removeEventListener('hashchange', fn);
}
export function useRoute() {
  const hash = useSyncExternalStore(subscribe, readHash);
  const [page = 'workload', query = ''] = hash.replace(/^#\/?/, '').split('?');
  const params = Object.fromEntries(new URLSearchParams(query));
  useEffect(() => { window.scrollTo(0, 0); }, [page]);
  return { page: page || 'workload', params };
}
export function href(page, params = {}) {
  const query = new URLSearchParams(Object.entries(params).filter(([,v]) => v != null && v !== '')).toString();
  return '#/' + page + (query ? '?' + query : '');
}
export function go(page, params) { window.location.hash = href(page,params); }
export function PanelHead({ title, sub, end }) {
  return <header className="panel-head"><div><h2>{title}</h2>{sub && <small>{sub}</small>}</div>{end}</header>;
}
export function Title({ children, sub, end }) {
  return <div className="page-title"><div><h1>{children}</h1>{sub && <p>{sub}</p>}</div>{end}</div>;
}
export function Metrics({ items }) {
  return <div className="metrics" style={{'--count':items.length}}>{items.map(([label,value,color]) =>
    <div className="metric" key={label}><span>{label}</span><strong className={color}>{value}</strong></div>)}</div>;
}
export function Facts({items}) {
  return <dl className="facts">{items.map(([label, value, key = label]) => <div key={key}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
export function Empty({children}) {
  return <div className="empty"><SearchX size={23}/><p>{children}</p></div>;
}
export function Pager({page,total,size,onChange}) {
  const pages = Math.max(1, Math.ceil(total / size));
  return <footer className="pager"><span>총 {total}개</span><div><button aria-label="이전 페이지" disabled={page<=1} onClick={()=>onChange(page-1)}><ChevronLeft/></button>
    <span>{page} / {pages}</span><button aria-label="다음 페이지" disabled={page>=pages} onClick={()=>onChange(page+1)}><ChevronRight/></button></div></footer>;
}
export function BackLink({to,children}) {
  return <a className="btn" href={to}><ArrowLeft size={15}/>{children}</a>;
}

