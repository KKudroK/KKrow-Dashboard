import type { CSSProperties, ReactNode } from 'react';
import { Activity, ChevronRight, CircleDot, Database, GitFork, Link2, Network as NetworkIcon } from 'lucide-react';
import { Facts, PanelHead } from './ui';

export const evidenceSections = [
  ['sockets', 'Sockets', 'Socket Records', Database],
  ['queues', 'TCP Queues', 'TCP Queues', Activity],
  ['arp', 'ARP', 'ARP Neighbors', CircleDot],
  ['sessions', 'HTTP / TLS', 'HTTP & TLS Sessions', NetworkIcon],
  ['unix', 'Unix / CRI', 'Unix & CRI', Link2],
  ['diff', 'Pod Diff', 'Pod Diff', GitFork]
] as const;

export type EvidenceSection = (typeof evidenceSections)[number][0];
export type Bar = readonly [label: string, value: number, display?: ReactNode];

export function DataSource({ children }: { children: ReactNode }) {
  return <footer className="network-card-source mono"><Database size={16} aria-hidden="true"/>{children}</footer>;
}

const tones = ['blue', 'purple', 'amber'];

export function MiniBars({ items, max = Math.max(1, ...items.map(([, value]) => value)) }: { items: readonly Bar[]; max?: number }) {
  const style: CSSProperties & { '--bars': number } = { '--bars': items.length };
  return <div className="network-mini-bars" style={style}>
    {items.map(([label, value, display], index) => <div key={label} className={tones[index % tones.length]}>
      <div><span>{label}</span><b className="mono">{display ?? value}</b></div>
      <div className="bar" aria-hidden="true"><i style={{ width: 100 * value / max + '%' }}/></div>
    </div>)}
  </div>;
}

export default function NetworkEvidenceOverview({ source, stateSource, nodes, tcpCount, tcpStates, sectionLink, indicatorsLink }: {
  source: string; stateSource: string; nodes: string; tcpCount?: number; tcpStates?: Record<string, number>;
  sectionLink: (section: EvidenceSection) => string; indicatorsLink: string;
}) {
  const states: Bar[] = tcpStates ? [
    ['ESTABLISHED', tcpStates.ESTABLISHED ?? 0],
    ['LISTEN', tcpStates.LISTEN ?? 0],
    ...Object.entries(tcpStates).filter(([state]) => state !== 'ESTABLISHED' && state !== 'LISTEN')
  ] : [];
  return <div className="network-evidence-grid network-evidence-home">
    <section className="panel">
      <PanelHead title="Evidence Explorer" sub={source}/>
      <nav className="network-explorer" aria-label="근거 유형">
        {evidenceSections.map(([id, , label, Icon]) => <a key={id} href={sectionLink(id)}>
          <Icon size={17} aria-hidden="true"/>{label}<ChevronRight size={15} aria-hidden="true"/>
        </a>)}
      </nav>
      <DataSource>{source}</DataSource>
    </section>
    <section className="panel">
      <PanelHead title="TCP State Distribution" sub={stateSource}/>
      <div className="network-detail" tabIndex={0}>
        <h3>TCP 상태</h3><p className="mono">{tcpCount ?? '—'} sockets</p>
        <div className="network-state-bars">
          {tcpStates ? <MiniBars items={states} max={Math.max(1, tcpCount ?? 0)}/> :
            <p className="muted">저장된 TCP 상태 집계를 확인할 수 없습니다.</p>}
        </div>
        <Facts items={[[ '수집 노드', nodes || '—' ]]}/>
        <div className="network-detail-actions">
          <a className="btn" href={indicatorsLink}>이 덤프의 지표 보기</a>
          <a className="btn primary" href={sectionLink('sockets')}>소켓 레코드 열기</a>
        </div>
      </div>
    </section>
  </div>;
}
