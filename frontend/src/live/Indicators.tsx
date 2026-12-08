import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Empty, PanelHead, Pending, Title, go, href } from '../ui';
import { OutcomeCounts } from '../IndicatorDetails';
import { SkeletonLine } from '../Skeleton';
import { pageSize, usePage, useApi, QueryState, shown } from './api';
import type { Indicator, IndicatorDetail, IndicatorPage, LookupStatus, RouteParams, UrlParams } from './contracts';
import FilterMenu from './FilterMenu';
import '../Indicators.css';

const statuses: Record<LookupStatus, string> = {
  completed: 'Stored',
  not_started: 'No stored report'
};
const kinds: [Indicator['kind'], string][] = [['ip', 'IP'], ['domain', 'DOMAIN']];
const kindOptions = kinds.map(([id, name]) => ({ id, name }));
const kindLabel = (kind: Indicator['kind']) => kinds.find(([key]) => key === kind)?.[1] || kind;
const serviceDnsName = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.svc\.cluster\.local$/i;
const sourceHeading = 'Observation Sources';
const sourceLabels: Record<string, string> = {
  sockets: 'Socket',
  conntrack: 'Conntrack',
  sessions: 'Session',
  drift_files: 'File',
};
const indicatorColumns = <div className="indicators-row indicators-column-head">
  <span>Indicator</span><span>VirusTotal verdict</span><span>Evidence</span><span/>
</div>;

function displayValue({ kind, value }: Indicator) {
  const service = kind === 'domain' ? serviceDnsName.exec(value) : null;
  return { name: service?.[1] ?? value, namespace: service?.[2] };
}

function observationCount(count: number) {
  return count + (count === 1 ? ' observation' : ' observations');
}

function workloadCount(count: number) {
  return count + (count === 1 ? ' workload' : ' workloads');
}

function utc(value: string) {
  const [date, time] = value.split('T');
  return time ? date + ' ' + time.slice(0, 8) + ' UTC' : value;
}

function reputation(item: Indicator) {
  const counts = Object.values(item.stats ?? {});
  if (counts.length > 0) {
    const malicious = item.stats?.malicious ?? 0;
    const suspicious = item.stats?.suspicious ?? 0;
    const count = counts.reduce((sum, value) => sum + value, 0);
    const outcomes: [number, number, number] = [malicious, suspicious, count - malicious - suspicious];
    const flags = [malicious > 0 && malicious + ' malicious', suspicious > 0 && suspicious + ' suspicious'].filter(Boolean);
    return { outcomes, text: flags.length ? flags.join(' / ') : 'No detections', tone: malicious ? 'amber' : suspicious ? 'purple' : 'blue' };
  }
  return { text: statuses[item.status], tone: 'muted' };
}

function ReportTimes({ item }: { item: Indicator }) {
  if (!item.looked_up_at && !item.vt_analyzed_at) return null;
  return <dl className="indicator-report-times">
    {item.looked_up_at && <div><dt>Retrieved from VirusTotal</dt>
      <dd><time dateTime={item.looked_up_at}>{utc(item.looked_up_at)}</time></dd></div>}
    {item.vt_analyzed_at && <div><dt>Last analysis</dt>
      <dd><time dateTime={item.vt_analyzed_at}>{utc(item.vt_analyzed_at)}</time></dd></div>}
  </dl>;
}

function FindingSkeleton({ count }: { count: number }) {
  return <>
    <Pending label="Loading observation sources"/>
    {Array.from({ length: Math.min(count, 4) }, (_, index) =>
      <div className="live-finding-card indicator-source-skeleton" aria-hidden="true" key={index}>
        <span className="indicator-source-context"><SkeletonLine size="short"/><SkeletonLine size="medium"/></span>
        <span className="indicator-source-object"><SkeletonLine size="wide"/></span>
      </div>)}
  </>;
}

function MoreFindings({ id, offset, total }: { id: string; offset: number; total: number }) {
  const marker = useRef<HTMLElement>(null);
  const [requested, setRequested] = useState(false);
  const query = useApi<IndicatorDetail>(requested ? '/indicators/' + encodeURIComponent(id) : null, { offset });
  useEffect(() => {
    if (requested || !marker.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setRequested(true);
    });
    observer.observe(marker.current);
    return () => observer.disconnect();
  }, [requested]);

  if (!requested) return <small ref={marker}>Showing {offset} of {total} observations</small>;
  if (query.loading) return <FindingSkeleton count={total - offset}/>;
  return <QueryState language="en" query={query}>{page => <FindingBatch item={page} offset={offset}/>}</QueryState>;
}

function FindingBatch({ item, offset = 0 }: { item: IndicatorDetail; offset?: number }) {
  const records = item.evidence;
  const next = offset + records.length;
  return <>
    {records.map(record => {
      const label = sourceLabels[record.source_table] ?? record.source_table;
      const sourceId = shown(record.source_record_id ?? record.id);
      const object = record.file_path || record.pod_uid;
      const meta = [record.node_name || record.node_id, record.host_pid == null ? null : 'PID ' + record.host_pid]
        .filter(Boolean).join(' / ');
      const to = record.network_evidence_id ? href('network', {
        view: 'evidence', tab: 'evidence', kind: record.kind === 'socket' ? 'all-sockets' : record.kind,
        node: record.node_id, group: record.kind === 'session' ? 'all' : undefined,
        row: JSON.stringify([record.node_id, record.source_record_id])
      }) : null;
      const content = <>
        <span className="indicator-source-context"><strong>{label}</strong><small>{meta}</small></span>
        <span className="indicator-source-object mono">
          {object && <span title={object}>{object}</span>}
          <small title={sourceId}>{sourceId}</small>
        </span>
        {to && <ArrowRight size={16} aria-hidden="true"/>}
      </>;
      return to ? <a key={record.id} href={to}>{content}</a>
        : <div className="live-finding-card" key={record.id}>{content}</div>;
    })}
    {!offset && !records.length && <Empty>No observation sources were recorded.</Empty>}
    {records.length > 0 && next < item.evidence_count &&
      <MoreFindings key={next} id={item.id} offset={next} total={item.evidence_count}/>}
  </>;
}

function DetailPage({ item, detail, back }: { item: Indicator; detail?: IndicatorDetail; back: string }) {
  const score = reputation(item);
  return <div className="ioc-details live-ioc-details">
    <Title sub={kindLabel(item.kind)} end={<a className="btn" href={back}>Back to list</a>}><span className="mono">{item.value}</span></Title>
    <div className="indicator-detail-panels" role="region" aria-label="Indicator details" tabIndex={0}>
      <section className="panel indicator-report" aria-label="VirusTotal Results">
        <PanelHead title="VirusTotal Results" end={item.status === 'completed' && <small>Saved report</small>}/>
        <div className="indicator-report-body" role="region" aria-label="VirusTotal report data" tabIndex={0}>
          <div className="indicator-report-summary">
            <strong className={'indicator-verdict ' + score.tone}>{score.text}</strong>
          </div>
          <ReportTimes item={item}/>
          {score.outcomes && <div className="ioc-report-content indicator-engine-results">
            <OutcomeCounts outcomes={score.outcomes}/>
          </div>}
        </div>
      </section>
      <section className="panel indicator-observation-panel">
        <PanelHead title={sourceHeading} end={<small>{observationCount(item.evidence_count)}
          {item.workload_count ? ' / ' + workloadCount(item.workload_count) : null}</small>}/>
        <div className="ioc-finding-list" role="region" aria-label={sourceHeading} tabIndex={0}>
          {detail ? <FindingBatch key={item.id} item={detail}/>
            : item.evidence_count > 0 ? <FindingSkeleton count={item.evidence_count}/>
              : <Empty>No observation sources were recorded.</Empty>}
        </div>
      </section>
    </div>
  </div>;
}

function DetectionSkeleton({ count }: { count: number }) {
  return <>
    <Pending label="Loading VirusTotal detections"/>
    {indicatorColumns}
    {Array.from({ length: Math.min(count, 4) }, (_, index) =>
      <div key={index} className="indicators-row indicators-select indicator-list-skeleton" aria-hidden="true">
        <span className="indicator-value"><SkeletonLine size="wide"/><SkeletonLine size="short"/></span>
        <SkeletonLine size="medium"/><SkeletonLine size="medium"/><span/>
      </div>)}
  </>;
}

function EmptyDetections({ summary }: { summary: IndicatorPage['summary'] }) {
  return <Empty>{summary.stored_reports === 0 ? 'No VirusTotal reports are stored for indicators observed in this case.'
    : summary.flagged === 0 ? 'No stored VirusTotal report flagged an observed indicator as malicious or suspicious.'
      : 'No matching detections on this page.'}</Empty>;
}

export default function Indicators({ params }: { params: UrlParams }) {
  const page = usePage(params);
  const full = Boolean(params.indicator_id && params.view === 'detail');
  const kind = kinds.find(([value]) => value === params.kind)?.[0];
  const list = useApi<IndicatorPage>(full ? null : '/indicators', {
    view: 'list', kind, limit: pageSize, offset: (page - 1) * pageSize
  }, 5000);
  const id = full ? params.indicator_id : undefined;
  const detail = useApi<IndicatorDetail>(id ? '/indicators/' + encodeURIComponent(id) : null, {}, 5000);
  const lastList = useRef<{ kind: typeof kind; data: IndicatorPage } | undefined>(undefined);
  useLayoutEffect(() => {
    if (list.data) lastList.current = { kind, data: list.data };
  }, [kind, list.data]);
  const matchingList = lastList.current?.kind === kind ? lastList.current?.data : undefined;
  const knownList = list.data ?? (list.loading ? matchingList : undefined);
  const pages = knownList ? Math.max(1, Math.ceil(knownList.total / knownList.limit)) : 1;
  const pendingCount = matchingList ? Math.max(0, matchingList.total - (page - 1) * pageSize) : undefined;

  const link = (changes: RouteParams) => href('indicators', {
    kind, page: page > 1 ? page : null, ...changes
  });
  const updateFilter = (changes: RouteParams) => go('indicators', { kind, ...changes });
  const changePage = (next: number) => updateFilter({ page: next > 1 ? next : null });
  const back = link({ indicator_id: id });

  if (full) {
    const preview = lastList.current?.data.items.find(item => item.id === id);
    return <QueryState language="en" query={detail}
      fallback={preview ? <DetailPage item={preview} back={back}/>
        : <div className="ioc-details"><Title end={<a className="btn" href={back}>Back to list</a>}>Indicator Details</Title>
          <Pending label="Loading indicator details"/></div>}>
      {item => <DetailPage item={item} detail={item} back={back}/>}
    </QueryState>;
  }

  return <div className="indicators-screen indicators-dashboard live-indicators live-screen">
    <Title>Indicators</Title>
    <section className="panel indicators-results">
      <PanelHead title="VirusTotal Detections" sub={knownList ?
        knownList.total.toLocaleString('en-US') + (knownList.total === 1 ? ' detection' : ' detections') +
        (knownList.total ? ' from saved reports' : '') : undefined}
        end={<FilterMenu language="en" allLabel="All" name="Type" options={kindOptions} selected={kind} onChange={kind => updateFilter({ kind })}/>}/>
      <div className="indicators-list" role="region" aria-label="Detected indicators" tabIndex={0}>
        <QueryState language="en" query={list} fallback={pendingCount === undefined ? <Pending label="Loading VirusTotal detections"/>
          : pendingCount > 0 ? <DetectionSkeleton count={pendingCount}/> : matchingList && <EmptyDetections summary={matchingList.summary}/>}>{data => data.items.length ? <>
          {indicatorColumns}
          {data.items.map(row => {
            const { name, namespace } = displayValue(row);
            const score = reputation(row);
            return <a className="indicators-row indicators-select" key={row.id}
              aria-current={row.id === params.indicator_id ? 'true' : undefined}
              href={link({ view: 'detail', indicator_id: row.id })}>
              <span className="indicator-value" title={namespace ? row.value : undefined}>
                <b className="mono">{name}</b>
                <small>{kindLabel(row.kind)}{namespace ? ' / ' + namespace : ''}</small>
              </span>
              <span className={'indicator-verdict ' + score.tone}>{score.text}</span>
              <span className="indicator-evidence-counts">
                {observationCount(row.evidence_count)}
                {row.workload_count ? <small>{workloadCount(row.workload_count)}</small> : null}
              </span>
              <ArrowRight size={16} aria-hidden="true"/>
            </a>;
          })}
        </> : <EmptyDetections summary={data.summary}/>}
        </QueryState>
      </div>
      {knownList && (pages > 1 || page > 1) && <nav className="indicator-pagination" aria-label="Indicator pages">
        <button className="btn" type="button" disabled={page <= 1}
          onClick={() => changePage(Math.min(page - 1, pages))}>Previous</button>
        <small>Page {page} of {pages}</small>
        <button className="btn" type="button" disabled={page >= pages}
          onClick={() => changePage(page + 1)}>Next</button>
      </nav>}
    </section>
  </div>;
}
