import { ArrowRight } from 'lucide-react';
import { Empty, Facts, PanelHead, Title, go, href, type Fact } from '../ui';
import { OutcomeCounts } from '../IndicatorDetails';
import { pageSize, usePage, useApi, QueryState, shown } from './api';
import type { Indicator, IndicatorDetail, IndicatorPage, LookupStatus, RouteParams, UrlParams } from './contracts';
import FilterMenu from './FilterMenu';
import '../Indicators.css';

const statuses: Record<LookupStatus, string> = {
  completed: 'Stored',
  not_started: 'No stored report'
};
const statusOptions = (Object.keys(statuses) as LookupStatus[]).map(id => ({ id, name: statuses[id] }));
const kinds: [Indicator['kind'], string][] = [['ip', 'IP'], ['domain', 'DOMAIN']];
const kindOptions = kinds.map(([id, name]) => ({ id, name }));
const kindLabel = (kind: Indicator['kind']) => kinds.find(([key]) => key === kind)?.[1] || kind;
const serviceDnsName = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.svc\.cluster\.local$/i;
const sourceHeading = 'Observation Sources';

function displayValue({ kind, value }: Indicator) {
  const service = kind === 'domain' ? serviceDnsName.exec(value) : null;
  return { name: service?.[1] ?? value, namespace: service?.[2] };
}

function observationCount(count: number) {
  return count + (count === 1 ? ' observation' : ' observations');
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

function TimeFacts({ item }: { item: Indicator }) {
  const times: Fact[] = [];
  if (item.vt_analyzed_at) times.push(['Last VirusTotal analysis', utc(item.vt_analyzed_at)]);
  if (item.looked_up_at) times.push(['Report retrieved', utc(item.looked_up_at)]);
  return times.length ? <div className="ioc-report-times"><Facts items={times}/></div> : null;
}

function Findings({ item, preview = false }: { item: IndicatorDetail; preview?: boolean }) {
  const records = preview ? item.evidence.slice(0, 4) : item.evidence;
  const className = preview ? 'indicators-findings' : 'ioc-finding-list';
  return <div className={className} role={preview ? undefined : 'region'} aria-label={preview ? undefined : sourceHeading} tabIndex={preview ? undefined : 0}>
    {preview && <h3>{sourceHeading}</h3>}
    {records.map(record => {
      const title = record.file_path || record.pod_uid || record.node_name || 'Observation';
      const sourceId = shown(record.source_record_id ?? record.id);
      const meta = [record.source_table, record.node_name || record.node_id, record.host_pid == null ? null : 'PID ' + record.host_pid]
        .filter(Boolean).join(' / ');
      const to = record.network_evidence_id ? href('network', {
        view: 'evidence', tab: 'evidence', kind: record.kind === 'socket' ? 'all-sockets' : record.kind,
        node: record.node_id, group: record.kind === 'session' ? 'all' : undefined,
        row: JSON.stringify([record.node_id, record.source_record_id])
      }) : null;
      const content = <>
        {!preview && <span className="ioc-finding-id mono blue" title={sourceId}>{sourceId}</span>}
        <span><strong>{title}</strong><small>{meta}</small>{preview && <small>{sourceId}</small>}</span>
        {to && <ArrowRight size={16} aria-hidden="true"/>}
      </>;
      return to ? <a className={preview ? 'indicators-finding' : undefined} key={record.id} href={to}>{content}</a>
        : <div className={preview ? 'indicators-finding live-finding-card' : 'live-finding-card'} key={record.id}>{content}</div>;
    })}
    {!records.length && <Empty>No observation sources were recorded.</Empty>}
    {item.evidence_count > records.length && <small>Showing {records.length} of {item.evidence_count} observations</small>}
  </div>;
}

function SelectedIndicator({ item }: { item: IndicatorDetail }) {
  const { name, namespace } = displayValue(item);
  return <div className="indicators-preview dashboard-scrollbar">
    <div className="indicators-preview-title">
      <small>{kindLabel(item.kind)} / {observationCount(item.evidence_count)}</small>
      <p className="mono" title={namespace ? item.value : undefined}>{name}</p>
      {namespace && <small className="indicator-namespace">{namespace}</small>}
    </div>
    <Findings item={item} preview/>
  </div>;
}

function DetailPage({ item, back }: { item: IndicatorDetail; back: string }) {
  const score = item.status === 'completed' ? reputation(item) : null;
  const attributes: Fact[] = [
    ['Type', kindLabel(item.kind)], ['Value', item.value], ['Observations', item.evidence_count]
  ];
  if (item.workload_count) attributes.push(['Workloads', item.workload_count]);
  return <div className="ioc-details live-ioc-details">
    <Title end={<a className="btn" href={back}>Back to list</a>}>Indicator Details</Title>
    <section className="panel ioc-value-summary" aria-label="Indicator">
      <div><span className="blue mono">{kindLabel(item.kind)}</span><small>{observationCount(item.evidence_count)}</small></div>
      <p className="mono">{item.value}</p>
    </section>
    <div className="ioc-details-grid">
      {score && <section className="panel ioc-report">
        <PanelHead title="VirusTotal Results"/>
        <div className="ioc-report-content">
          <p className={'ioc-report-status ' + score.tone}>{score.text}</p>
          {score.outcomes && <OutcomeCounts outcomes={score.outcomes}/>}
        </div>
        <TimeFacts item={item}/>
      </section>}
      <div className="ioc-details-side">
        <section className="panel"><PanelHead title={sourceHeading}/><Findings item={item}/></section>
        <section className="panel">
          <PanelHead title="Indicator Attributes"/>
          <div className="ioc-attributes"><Facts items={attributes}/></div>
        </section>
      </div>
    </div>
  </div>;
}

export default function Indicators({ params }: { params: UrlParams }) {
  const page = usePage(params);
  const full = Boolean(params.indicator_id && params.view === 'detail');
  const kind = kinds.find(([value]) => value === params.kind)?.[0];
  const status = statusOptions.find(option => option.id === params.status)?.id;
  const list = useApi<IndicatorPage>(full ? null : '/indicators', {
    view: 'list', kind, status, limit: pageSize, offset: (page - 1) * pageSize
  }, 5000);
  const id = params.indicator_id || list.data?.items[0]?.id;
  const detail = useApi<IndicatorDetail>(id ? '/indicators/' + encodeURIComponent(id) : null, {}, 5000);
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.limit)) : 1;

  const link = (changes: RouteParams) => href('indicators', {
    kind, status, page: page > 1 ? page : null, ...changes
  });
  const updateFilter = (changes: RouteParams) => go('indicators', { kind, status, ...changes });
  const changePage = (next: number) => updateFilter({ page: next > 1 ? next : null });

  if (full) {
    return <QueryState language="en" query={detail}>{item => <DetailPage item={item}
      back={link({ indicator_id: item.id })}/>}</QueryState>;
  }

  return <div className="indicators-screen indicators-dashboard live-indicators live-screen">
    <Title>Indicators</Title>
    <div className="indicators-grid indicators-overview-grid">
      <section className="panel">
        <PanelHead title="Observed Indicators" end={<small>{list.data ? list.data.total.toLocaleString('en-US') : ''}</small>}/>
        <div className="indicators-active-filters">
          <FilterMenu language="en" allLabel="All" name="Type" options={kindOptions} selected={kind} onChange={kind => updateFilter({ kind })}/>
          {(status || (list.data?.summary.stored_reports ?? 0) > 0) &&
            <FilterMenu language="en" allLabel="All" name="Reputation" options={statusOptions} selected={status} onChange={status => updateFilter({ status })}/>}
        </div>
        <QueryState language="en" query={list}>{data => data.items.length ?
          <div className="indicators-list" role="region" aria-label="Observed indicators" tabIndex={0}>
            <div className="indicators-row indicators-column-head">
              <span>Type</span><span>Indicator</span><span>Observations</span><span>Workloads</span><span/>
            </div>
            {data.items.map(row => {
              const { name, namespace } = displayValue(row);
              return <a className="indicators-row indicators-select" key={row.id}
                aria-current={row.id === (detail.data?.id ?? id) ? 'true' : undefined}
                href={link({ indicator_id: row.id })}>
                <small className="indicator-kind">{kindLabel(row.kind)}</small>
                <span className="indicator-value" title={namespace ? row.value : undefined}>
                  <b className="mono">{name}</b>
                  {namespace && <small className="indicator-namespace">{namespace}</small>}
                </span>
                <span className="indicator-observations">{row.evidence_count}<span>{row.evidence_count === 1 ? ' observation' : ' observations'}</span></span>
                <span className="indicator-workloads">{!!row.workload_count && <>{row.workload_count}<span>{row.workload_count === 1 ? ' workload' : ' workloads'}</span></>}</span>
                <ArrowRight size={16} aria-hidden="true"/>
              </a>;
            })}
          </div> : <Empty>{kind || status ? 'No indicators match these filters.' : 'No IP addresses or domains were observed.'}</Empty>}
        </QueryState>
        {list.data && (pages > 1 || page > 1) && <nav className="indicator-pagination" aria-label="Indicator pages">
          <button className="btn" type="button" disabled={page <= 1}
            onClick={() => changePage(Math.min(page - 1, pages))}>Previous</button>
          <small>Page {page} of {pages}</small>
          <button className="btn" type="button" disabled={page >= pages}
            onClick={() => changePage(page + 1)}>Next</button>
        </nav>}
      </section>
      <section className="panel">
        <PanelHead title="Selected Indicator" end={detail.data && <a className="btn"
          href={link({ view: 'detail', indicator_id: detail.data.id })}>View details</a>}/>
        {!id && list.data && <Empty>Select an indicator.</Empty>}
        <QueryState language="en" query={detail}>{item => <SelectedIndicator item={item}/>}</QueryState>
      </section>
    </div>
  </div>;
}
