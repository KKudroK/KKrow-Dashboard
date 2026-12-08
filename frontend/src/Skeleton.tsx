import { Facts, Pending } from './ui';
import './Skeleton.css';

export function SkeletonLine({ size = 'full' }: { size?: 'full' | 'wide' | 'medium' | 'short' }) {
  return <span className={'skeleton-line skeleton-' + size} aria-hidden="true"/>;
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

export function LoadingRows({ label = '목록을 불러오는 중입니다', hasRecords = true, count }: { label?: string; hasRecords?: boolean; count?: number } = {}) {
  if (!hasRecords) return <Pending label={label}/>;
  return <div className="skeleton-screen" role="status" aria-label={label} aria-busy="true"><Rows count={count}/></div>;
}

