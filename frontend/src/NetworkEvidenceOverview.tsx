import type { CSSProperties, ReactNode } from 'react';
import { Activity, ChevronRight, CircleDot, Database, GitFork, Link2, Network as NetworkIcon } from 'lucide-react';
import { Facts, PanelHead } from './ui';
import { LoadingRows, SkeletonLine } from './Skeleton';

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

export default function NetworkEvidenceOverview({ source, stateSource, nodes, tcpCount, tcpStates, tcpLoading, hasTcpPreview, sectionLink, indicatorsLink }: {
  source: string; stateSource: string; nodes: string; tcpCount?: number; tcpStates?: Record<string, number>;
  tcpLoading?: boolean; hasTcpPreview?: boolean;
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
      <nav className="network-explorer" aria-label="Evidence types">
        {evidenceSections.map(([id, , label, Icon]) => <a key={id} href={sectionLink(id)}>
          <Icon size={17} aria-hidden="true"/>{label}<ChevronRight size={15} aria-hidden="true"/>
        </a>)}
      </nav>
      <DataSource>{source}</DataSource>
    </section>
    <section className="panel" aria-busy={tcpLoading}>
      <PanelHead title="TCP State Distribution" sub={stateSource}/>
      <div className="network-detail" tabIndex={0}>
        <h3>TCP states</h3><p className="mono network-tcp-state-count">
          {tcpLoading && hasTcpPreview ? <SkeletonLine/> : tcpCount ?? '—'} sockets
        </p>
        <div className="network-state-bars">
          {tcpLoading ? <LoadingRows label="Loading TCP states" hasRecords={hasTcpPreview ?? false} count={3}/> :
            tcpStates ? <MiniBars items={states} max={Math.max(1, tcpCount ?? 0)}/> :
            <p className="muted">No TCP state counts are available.</p>}
        </div>
        <Facts items={[[ 'Capture nodes', nodes || '—' ]]}/>
        <div className="network-detail-actions">
          <a className="btn" href={indicatorsLink}>View indicators for this dump</a>
          <a className="btn primary" href={sectionLink('sockets')}>Open socket records</a>
        </div>
      </div>
    </section>
  </div>;
}
