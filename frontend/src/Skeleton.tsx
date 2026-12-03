import type { CSSProperties } from 'react';
import { PanelHead, Title } from './ui';
import './Skeleton.css';

function Line({ size = 'full' }: { size?: 'full' | 'wide' | 'medium' | 'short' }) {
  return <span className={'skeleton-line skeleton-' + size}/>;
}

function MetricSkeleton({ count }: { count: number }) {
  const style = { '--count': count } as CSSProperties;
  return <div className="metrics skeleton-metrics" style={style}>
    {Array.from({ length: count }, (_, index) => <div className="metric" key={index}>
      <Line size="short"/><span className="skeleton-value skeleton-line"/>
    </div>)}
  </div>;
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

function DetailPanel({ title }: { title: string }) {
  return <section className="panel skeleton-panel skeleton-detail-panel">
    <PanelHead title={title}/>
    <div className="skeleton-detail-body">
      <span className="skeleton-line skeleton-heading"/><Line size="medium"/>
      <Rows count={5}/><span className="skeleton-line skeleton-button"/>
    </div>
  </section>;
}

export function WorkloadSkeleton() {
  return <div className="workload-screen live-screen skeleton-screen" role="status" aria-label="워크로드를 불러오는 중입니다" aria-busy="true">
    <Title>Workload Relation</Title><MetricSkeleton count={3}/>
    <div className="work-grid">
      <section className="panel graph-panel skeleton-panel">
        <PanelHead title="워크로드 탐색"/>
        <div className="graph-scroll skeleton-work-graph">
          {['POD', 'CONTAINER', 'PROCESS'].map((label, index) => <div key={label}>
            <span className="skeleton-column-label">{label}</span>
            {Array.from({ length: index === 0 ? 2 : 3 }, (_, row) =>
              <div className="skeleton-work-node" key={row}><Line size="medium"/><Line size="short"/></div>)}
          </div>)}
        </div>
      </section>
      <DetailPanel title="프로세스 상세"/>
    </div>
  </div>;
}

export function CfgSkeleton() {
  return <div className="cfg-screen live-screen skeleton-screen" role="status" aria-label="CFG를 불러오는 중입니다" aria-busy="true">
    <Title>CFG</Title>
    <div className="cfg-layout">
      <section className="panel cfg-flow-panel skeleton-panel">
        <PanelHead title="함수 제어 흐름도"/>
        <div className="skeleton-cfg-graph">
          <div className="skeleton-cfg-node"><Line size="medium"/><Line size="wide"/></div>
          <div className="skeleton-cfg-branches">
            <div className="skeleton-cfg-node"><Line size="medium"/><Line size="wide"/></div>
            <div className="skeleton-cfg-node"><Line size="medium"/><Line size="wide"/></div>
          </div>
          <div className="skeleton-cfg-node"><Line size="medium"/><Line size="wide"/></div>
        </div>
      </section>
      <DetailPanel title="블록 상세"/>
    </div>
  </div>;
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

export function LoadingRows() {
  return <div className="skeleton-screen" role="status" aria-label="목록을 불러오는 중입니다" aria-busy="true"><Rows/></div>;
}

export function InvestigationSkeleton() {
  return <div className="cfg-screen live-screen ci-general ci-embedded skeleton-screen skeleton-investigation"
    role="status" aria-label="조사 단서를 불러오는 중입니다" aria-busy="true">
    <Title>조사 단서</Title>
    <div className="ci-workspace">
      <section className="ci-panel skeleton-investigation-list">
        <div className="ci-panel-head"><h2>조사 대상</h2></div>
        <div className="skeleton-investigation-content"><Line size="wide"/><Line size="medium"/><Rows count={6}/></div>
      </section>
      <section className="ci-panel skeleton-investigation-detail">
        <div className="ci-panel-head"><h2>주요 단서</h2></div>
        <div className="skeleton-investigation-content"><Line size="medium"/><Rows count={5}/></div>
      </section>
    </div>
  </div>;
}

