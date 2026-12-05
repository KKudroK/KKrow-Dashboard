import { PanelHead, Pending, Title } from './ui';
import './Skeleton.css';

function Line({ size = 'full' }: { size?: 'full' | 'wide' | 'medium' | 'short' }) {
  return <span className={'skeleton-line skeleton-' + size}/>;
}

function Rows({ count = 5 }: { count?: number }) {
  return <div className="skeleton-rows">{Array.from({ length: count }, (_, index) =>
    <div className="skeleton-row" key={index}><Line size="short"/><Line size={index % 2 ? 'medium' : 'wide'}/></div>)}</div>;
}

function ListPanel({ title, count = 5, className = '' }: { title: string; count?: number; className?: string }) {
  return <section className={'panel skeleton-panel ' + className}>
    <PanelHead title={title}/><Rows count={count}/>
  </section>;
}

export function NetworkSkeleton() {
  return <div className="network-screen live-screen skeleton-screen" role="status" aria-label="Loading Network" aria-busy="true">
    <Title>Network</Title>
    <div className="network-body">

        <section className="panel network-scope skeleton-panel skeleton-scope">
          <h2>Network scope</h2><Line size="medium"/>
          <div className="skeleton-scope-bar skeleton-line"/>
          <div className="skeleton-scope-cards">{Array.from({ length: 2 }, (_, index) =>
            <div key={index}><Line size="medium"/><Line size="short"/></div>)}</div>
        </section>
        <div className="network-evidence-grid network-overview-grid">
          <ListPanel title="Network scope by pod" count={6}/>
          <ListPanel title="Top peers" count={5}/>
        </div>
    </div>
  </div>;
}

export function LoadingRows({ label = '목록을 불러오는 중입니다', hasRecords = true }: { label?: string; hasRecords?: boolean } = {}) {
  if (!hasRecords) return <Pending label={label}/>;
  return <div className="skeleton-screen" role="status" aria-label={label} aria-busy="true"><Rows/></div>;
}

