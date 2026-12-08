import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import { Facts, Pending } from './ui';
import './Skeleton.css';

export function SkeletonLine({ size = 'full' }: { size?: 'full' | 'wide' | 'medium' | 'short' }) {
  return <span className={'skeleton-line skeleton-' + size} aria-hidden="true"/>;
}

export function SkeletonText({ children }: { children: ReactNode }) {
  return <span className="skeleton-text" aria-hidden="true">
    <span>{children}</span><SkeletonLine/>
  </span>;
}

export function LoadingValue({ hasPreview = false }: { hasPreview?: boolean }) {
  return hasPreview ? <SkeletonLine/> : <span className="loading-value"><Pending label="Loading value"/></span>;
}

export function SkeletonFacts({ labels }: { labels: readonly string[] }) {
  return <Facts items={labels.map(label => [label, <SkeletonLine size="medium"/>])}/>;
}

function Rows({ count = 5 }: { count?: number }) {
  return <div className="skeleton-rows">{Array.from({ length: count }, (_, index) =>
    <div className="skeleton-row" key={index}><SkeletonLine size="short"/><SkeletonLine size={index % 2 ? 'medium' : 'wide'}/></div>)}</div>;
}

export function SkeletonTableRows({ columns, count = 5 }: { columns: number; count?: number }) {
  return <tbody aria-hidden="true">{Array.from({ length: count }, (_, row) =>
    <tr className="skeleton-table-row" key={row}>{Array.from({ length: columns }, (_, column) =>
      <td key={column}><SkeletonLine size={(row + column) % 2 ? 'medium' : 'wide'}/></td>)}</tr>
  )}</tbody>;
}

export function useSkeletonRowCount(viewportRef: RefObject<HTMLDivElement | null>, loading: boolean, previewCount: number) {
  const [count, setCount] = useState(3);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const table = viewport?.querySelector('table');
    if (!loading || !viewport || !table) return;

    const fit = () => {
      const rows = Array.from(table.tBodies[0]?.rows ?? []);
      if (!rows.length || !viewport.clientHeight) return;
      const viewportHeight = viewport.getBoundingClientRect().height * viewport.clientHeight / viewport.offsetHeight;
      const bottom = table.getBoundingClientRect().top + viewportHeight;
      const lastVisible = rows.findIndex(row => row.getBoundingClientRect().bottom >= bottom - 1);
      if (lastVisible >= 0) {
        setCount(lastVisible + 1);
        return;
      }
      const first = rows[0].getBoundingClientRect();
      const header = table.tHead?.getBoundingClientRect();
      const rowHeight = Math.max(1, first.height + (header ? first.top - header.bottom : 0));
      const unfilled = bottom - rows[rows.length - 1].getBoundingClientRect().bottom;
      setCount(rows.length + Math.ceil(unfilled / rowHeight));
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(viewport);
    resize.observe(table);
    return () => resize.disconnect();
  }, [loading, previewCount, viewportRef]);
  return count;
}

export function LoadingRows({ label = '목록을 불러오는 중입니다', hasRecords = true, count }: { label?: string; hasRecords?: boolean; count?: number } = {}) {
  if (!hasRecords) return <Pending label={label}/>;
  return <div className="skeleton-screen" role="status" aria-label={label} aria-busy="true"><Rows count={count}/></div>;
}

