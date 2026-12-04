import { PanelHead, Title } from './ui';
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
  return <div className="network-screen live-screen skeleton-screen" role="status" aria-label="네트워크를 불러오는 중입니다" aria-busy="true">
    <Title>Network</Title>
    <div className="network-body">

        <section className="panel network-scope skeleton-panel skeleton-scope">
          <h2>통신 범위</h2><Line size="medium"/>
          <div className="skeleton-scope-bar skeleton-line"/>
          <div className="skeleton-scope-cards">{Array.from({ length: 2 }, (_, index) =>
            <div key={index}><Line size="medium"/><Line size="short"/></div>)}</div>
        </section>
        <div className="network-evidence-grid network-overview-grid">
          <ListPanel title="Pod별 통신 분포" count={6}/>
          <ListPanel title="주요 통신 상대" count={5}/>
        </div>
    </div>
  </div>;
}

export function LoadingRows({ label = '목록을 불러오는 중입니다' }: { label?: string } = {}) {
  return <div className="skeleton-screen" role="status" aria-label={label} aria-busy="true"><Rows/></div>;
}

export function InvestigationSkeleton() {
  return <div className="cfg-screen live-screen ci-general ci-embedded skeleton-screen skeleton-investigation"
    role="status" aria-label="Loading investigation clues" aria-busy="true">
    <Title>Investigation Clues</Title>
    <div className="ci-workspace">
      <section className="ci-panel skeleton-investigation-list">
        <div className="ci-panel-head"><h2>Clues</h2></div>
        <div className="skeleton-investigation-content"><Line size="wide"/><Line size="medium"/><Rows count={6}/></div>
      </section>
      <section className="ci-panel skeleton-investigation-detail">
        <div className="ci-panel-head"><h2>Source evidence</h2></div>
        <div className="skeleton-investigation-content"><Line size="medium"/><Rows count={5}/></div>
      </section>
    </div>
  </div>;
}

