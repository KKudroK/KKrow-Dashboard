import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, ScanLine } from 'lucide-react';
import { indicators, type DemoIndicator } from './data';
import type { UrlParams } from './routeTypes';
import { labSockets } from './networkData';
import { Evidence } from './Network';
import IndicatorDetails, {
  EngineBar, formatLookupTime, indicatorContextHref, indicatorEvidence, indicatorFindings,
  indicatorProfile, indicatorReportTime, indicatorTone
} from './IndicatorDetails';
import { href, Title, Metrics, PanelHead, Facts, Empty, type Fact } from './ui';
import './Indicators.css';

const eligible = indicators.filter(item => item.eligible);
const lookupExamples = ['04:12:02', '04:12:18'];
const lookupScope: Fact[] = [
  ['Public IPs', 'Automatic lookup'], ['Public domains', 'Look up allowlisted domains'],
  ['Hosts extracted from URLs', 'Use the same IP or domain lookup rules'], ['Private IPs / internal DNS', 'Excluded']
];

type LookupRun = {
  pending: DemoIndicator['id'][];
  checked: Partial<Record<DemoIndicator['id'], string>>;
  replay: boolean;
};

export function useLookupQueue() {
  const [run, setRun] = useState<LookupRun | null>(null);
  const pending = run?.pending ?? [];
  const checked = run?.checked ?? {};
  useEffect(() => {
    if (!run?.pending.length) return;
    const [id, ...remaining] = run.pending;
    const timer = setTimeout(() => {
      const timestamp = new Date().toISOString();
      setRun({
        ...run, pending: remaining,
        checked: run.replay ? run.checked : { ...run.checked, [id]: timestamp }
      });
    }, 900);
    return () => clearTimeout(timer);
  }, [run]);
  const start = useCallback((replay = false) => {
    setRun(previous => previous?.pending.length || (replay && previous) ? previous : {
      pending: eligible.map(item => item.id), checked: {}, replay
    });
  }, []);
  return { started: run !== null, pending, checked, start };
}

export type DemoLookupQueue = ReturnType<typeof useLookupQueue>;
export type DemoLookupProps = { params: UrlParams; queue: DemoLookupQueue };
type IndicatorSelection = { item: DemoIndicator; params: UrlParams };

export function statusFor(item: DemoIndicator, queue: DemoLookupQueue) {
  if (queue.pending[0] === item.id) return 'Looking up';
  return queue.pending.includes(item.id) ? 'Queued' : item.result;
}

function IndicatorFindings({ item, params }: IndicatorSelection) {
  return <div className="indicators-findings">
    <h3>Observation Sources</h3>
    {indicatorFindings(item).map(finding => <a className="indicators-finding" key={finding.id}
      href={indicatorContextHref(item, params, finding.id)}>
      <span><b>{finding.pod}</b><small>{finding.id} / {finding.label}</small></span>
      <ArrowRight size={16} aria-hidden="true"/>
    </a>)}
  </div>;
}

function SelectedIndicator({ item, params, queue }: IndicatorSelection & { queue: DemoLookupQueue }) {
  const profile = indicatorProfile(item);
  const pending = queue.pending.includes(item.id);
  const outcomes = pending ? undefined : profile.outcomes;
  const lookup = item.eligible && !pending ? formatLookupTime(queue.checked[item.id]) : 'N/A';

  return <div className="indicators-preview">
    <div className="indicators-preview-title">
      <small>{item.type} / {profile.classification}</small>
      <p className="mono">{item.value}</p>
    </div>
    <div className="indicators-score">
      <div><small>VirusTotal</small>{outcomes && <small>{outcomes.reduce((sum, count) => sum + count, 0)} engines</small>}</div>
      <strong className={pending ? 'blue' : indicatorTone(item)}>{statusFor(item, queue)}</strong>
      {outcomes && <EngineBar outcomes={outcomes}/>}
      {!outcomes && <small className="mono">{pending ? 'Lookup queue' : item.eligible ? 'HTTP 404' : 'Lookup scope / domain'}</small>}
    </div>
    <Facts items={[[ 'Last VirusTotal analysis', outcomes ? indicatorReportTime : 'N/A' ], [ 'Report retrieved', lookup ]]}/>
    <IndicatorFindings item={item} params={params}/>
  </div>;
}

function Overview({ params, queue, item, list }: DemoLookupProps & { item?: DemoIndicator; list: DemoIndicator[] }) {
  const ready = eligible.length - queue.pending.length;
  const flagged = indicators.filter(indicator => (indicator.hits ?? 0) > 0 && !queue.pending.includes(indicator.id)).length;
  const heading = queue.pending.length ? <span className="blue" role="status">Lookup in progress</span>
    : <a className="btn" href={href('indicators', { ...params, view: 'queue' })}>Lookup Activity</a>;

  return <div className="indicators-screen indicators-dashboard">
    <Title end={heading}>Indicators</Title>
    <Metrics items={[
      ['Unique indicators', indicators.length], ['Eligible for lookup', eligible.length], ['Completed lookups', ready + ' / ' + eligible.length],
      ['Flagged indicators', !ready && queue.pending.length ? 'N/A' : flagged]
    ]}/>
    <div className="indicators-grid indicators-overview-grid">
      <section className="panel">
        <PanelHead title="Observed Indicators" end={<small>{list.length}</small>}/>
        {(params.type || params.eligible) && <div className="indicators-active-filters">
          <small>{[params.type, params.eligible && 'Eligible for lookup'].filter(Boolean).join(' / ')}</small>
          <a className="btn" href={href('indicators', { id: item?.id })}>Clear filters</a>
        </div>}
        <div className="indicators-list">
          <div className="indicators-row indicators-column-head"><span>Type</span><span>Indicator</span><span>VirusTotal</span><span>Workloads</span><span/></div>
          {list.map(indicator => {
            const status = statusFor(indicator, queue);
            return <a className="indicators-row indicators-select" key={indicator.id} aria-current={indicator === item ? 'true' : undefined}
              href={href('indicators', { ...params, id: indicator.id })}>
              <small className="mono">{indicator.type}</small>
              <span><b className="mono">{indicator.value}</b><small>{indicator.note}</small></span>
              <span className="indicators-row-status">{(indicator.hits ?? 0) > 0 && !queue.pending.includes(indicator.id) && <i className="dot amber" aria-hidden="true"/>}{status}</span>
              <span className="mono">{new Set(indicatorFindings(indicator).map(record => record.pod)).size}</span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>;
          })}
          {!list.length && <Empty>No indicators match these filters.</Empty>}
        </div>
        <footer className="indicators-footer"><small>Observation sources</small><span>Sockets / HTTP / TLS</span></footer>
      </section>
      <section className="panel">
        <PanelHead title="Selected Indicator" end={item && !queue.pending.length &&
          <a className="btn" href={href('indicators', { ...params, id: item.id, view: 'detail' })}>View details</a>}/>
        {item ? <SelectedIndicator item={item} params={params} queue={queue}/> : <Empty>Select an indicator.</Empty>}
      </section>
    </div>
  </div>;
}

function LookupQueue({ params, queue }: DemoLookupProps) {
  const remaining = queue.pending.length;
  const ready = eligible.filter(item => !queue.pending.includes(item.id));
  const noReport = ready.filter(item => !indicatorProfile(item).outcomes).length;
  const latest = eligible.map(item => queue.checked[item.id]).filter(Boolean).sort().at(-1);
  const lastLookup = latest ? latest.slice(5, 10).replace('-', '.') + ' ' + latest.slice(11, 19) + ' UTC'
    : ready.length ? '11.24 ' + lookupExamples[ready.length - 1] + ' UTC' : 'N/A';
  return <div className="indicators-screen indicators-dashboard">
    <Title end={<a className="btn" href={href('indicators', { ...params, view: undefined })}>Back to Indicators</a>}>Lookup Activity</Title>
    <Metrics items={[[ 'Eligible for lookup', eligible.length ], [ 'Report received', ready.length - noReport ], [ 'No report', noReport ], [ 'Queued', remaining ]]}/>
    <div className="indicators-grid indicators-queue-grid">
      <section className="panel">
        <PanelHead title="Lookup History"/>
        <div className="indicators-list">
          <div className="indicators-row indicators-queue-row indicators-column-head"><span>Lookup time / UTC</span><span>Indicator</span><span>Result</span><span/></div>
          {eligible.map((item, index) => {
            const status = statusFor(item, queue);
            const pending = queue.pending.includes(item.id);
            const time = queue.checked[item.id]?.slice(11, 19) ?? lookupExamples[index];
            return <a className="indicators-row indicators-select indicators-queue-row" key={item.id}
              href={href('indicators', { ...params, id: item.id, view: 'detail' })}>
              <small className="mono">{pending ? 'N/A' : time}</small>
              <span><b className="mono">{item.value}</b><small>{item.type}</small></span>
              <span>{pending ? status : indicatorProfile(item).outcomes ? 'Report received' : 'No report'}</span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>;
          })}
        </div>
        <footer className="indicators-footer"><small>Last lookup</small><span className="mono">{lastLookup}</span>
          <button className="btn" type="button" onClick={() => queue.start()} disabled={remaining > 0}>Rerun example lookup</button>
        </footer>
      </section>
      <section className="panel">
        <PanelHead title="Lookup Scope"/>
        <div className="indicators-preview"><h3>VirusTotal</h3><Facts items={lookupScope}/></div>
      </section>
    </div>
  </div>;
}

function LocalObservations() {
  const ips = new Set(labSockets.map(row => row.peer.split(':')[0])).size;
  return <div className="indicators-screen">
    <Title>Indicators</Title>
    <Metrics items={[[ 'Eligible for lookup', 0 ], [ 'Unique remote IPs', ips ], [ 'Established sockets', labSockets.length ], [ 'Absolute URL records', 9 ]]}/>
    <div className="indicators-grid indicators-local-grid">
      <section className="panel">
        <PanelHead title="Automatic lookup"/>
        <div className="indicators-local-empty">
          <ScanLine size={54} strokeWidth={0.75} aria-hidden="true"/><h3>No eligible indicators</h3><p>No external API calls</p>
        </div>
        <footer className="indicators-footer"><small>Analysis result</small><span className="mono">api-usage-lab / analysis-verified</span></footer>
      </section>
      <section className="panel">
        <PanelHead title="Local Observations"/>
        <div className="indicators-preview indicators-observations">
          <small>Socket destinations</small><Facts items={[[ 'Unique remote IPs', ips ], [ 'Public IPs', 0 ]]}/>
          <small>Hosts in absolute URLs</small><Facts items={[[ 'kubernetes.default.svc', '8' ], [ '127.0.0.1', '1' ]]}/>
          <a className="btn" href={href('network')}>View Network</a>
        </div>
      </section>
    </div>
  </div>;
}

export default function Indicators({ params, queue }: DemoLookupProps) {
  const { start, started } = queue;
  useEffect(() => {
    if (!params.view && !params.record && !params.type && !params.eligible && !started) start(true);
  }, [params.view, params.record, params.type, params.eligible, start, started]);
  const list = indicators.filter(item => (!params.type || item.type === params.type) && (!params.eligible || item.eligible));
  const item = list.find(item => item.id === params.id) || list[0];
  const detail = indicators.find(item => item.id === params.id) || item;
  if (params.record) return <Evidence entry={indicatorEvidence(detail, params.record)}
    back={href('indicators', { ...params, record: undefined })}/>;
  if (params.view === 'queue') return <LookupQueue params={params} queue={queue}/>;
  if (params.view === 'local') return <LocalObservations/>;
  if (params.view === 'detail' && detail) return <IndicatorDetails item={detail} params={params}
    status={statusFor(detail, queue)} pending={queue.pending.includes(detail.id)} checkedAt={queue.checked[detail.id]}/>;
  return <Overview params={params} queue={queue} item={item} list={list}/>;
}
