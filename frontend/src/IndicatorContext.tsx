import React from 'react';
import { ArrowRight } from 'lucide-react';
import { indicators, type DemoEvidence, type DemoIndicator } from './data';
import { Evidence } from './Network';
import { statusFor, type DemoLookupProps, type DemoLookupQueue } from './Indicators';
import {
  formatLookupTime, indicatorFindings, indicatorProfile, indicatorReportTime,
  indicatorTone, type IndicatorFinding
} from './IndicatorDetails';
import { Empty, Facts, href, PanelHead, Title } from './ui';

type NetworkFinding = IndicatorFinding |
  (Pick<DemoEvidence, 'id' | 'pod' | 'pid' | 'name' | 'type' | 'source'> & { label: string; peer?: never });

function networkFindings(item: DemoIndicator): NetworkFinding[] {
  const findings = indicatorFindings(item);
  const [socket] = findings;
  if (!socket?.peer) return findings;
  return [
    { ...socket, label: 'TCP socket / FD ' + socket.fd },
    { id: 'NFT-009', pod: socket.pod, pid: socket.pid ?? undefined, name: socket.peer,
      type: 'conntrack', label: 'conntrack / original', source: 'original' }
  ];
}

function Reputation({ item, queue, detailLink }: { item: DemoIndicator; queue: DemoLookupQueue; detailLink: string }) {
  const { outcomes } = indicatorProfile(item);
  const pending = queue.pending.includes(item.id);
  const status = statusFor(item, queue);
  const count = !pending && outcomes ? outcomes.reduce((sum, value) => sum + value, 0) : 'N/A';
  return <section className="panel">
    <PanelHead title="VirusTotal"/>
    <div className="indicators-preview indicators-context-reputation">
      <small>{item.type}</small>
      <p className="mono">{item.value}</p>
      <strong className={pending ? 'blue' : indicatorTone(item)}>{status}</strong>
      <Facts items={[
        ['Detection engines', count], ['Last VirusTotal analysis', !pending && outcomes ? indicatorReportTime : 'N/A'],
        ['Last automatic lookup', pending ? 'N/A' : formatLookupTime(queue.checked[item.id])]
      ]}/>
      <a className="btn primary" href={detailLink}>View indicator details</a>
    </div>
  </section>;
}

export default function IndicatorContext({ params, queue }: DemoLookupProps) {
  const item = indicators.find(value => value.id === params.indicator && value.eligible);
  if (!item) return <section className="panel"><Empty>No linked indicator found.</Empty>
    <div className="pad"><a className="btn" href={href('indicators')}>View indicators</a></div></section>;

  const detailLink = href('indicators', { id: item.id, view: 'detail', type: params.type, eligible: params.eligible });
  const records = networkFindings(item);
  if (params.record) return <Evidence entry={records.find(record => record.id === params.record)}
    back={href('network', { ...params, record: undefined })}/>;

  return <div className="indicators-screen">
    <Title>Network</Title>
    <section className="panel indicators-context-summary">
      <small>Network evidence</small>
      <p className="mono">{item.value}</p>
    </section>
    <div className="indicators-grid indicators-context-grid">
      <section className="panel">
        <PanelHead title="Observed records"/>
        <div className="indicators-records">
          {records.map(record => <a key={record.id} className="indicators-finding indicators-context-record"
            aria-current={params.selected === record.id ? 'true' : undefined}
            href={href('network', { ...params, record: record.id })}>
            <div>
              <div><span className="blue mono">{record.id}</span><b>{record.pod}</b></div>
              <small>{record.label}</small><span className="mono">{record.peer || record.name}</span>
            </div>
            <ArrowRight size={16} aria-hidden="true"/>
          </a>)}
        </div>
        <footer className="indicators-footer"><small>Case</small><span className="mono">K-024</span></footer>
      </section>
      <Reputation item={item} queue={queue} detailLink={detailLink}/>
    </div>
  </div>;
}
