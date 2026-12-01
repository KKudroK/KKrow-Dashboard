import { Activity, Box, ChevronRight, Cpu, File, Link2, Network } from 'lucide-react';
import { Empty, go, href } from '../ui';
import { useApi, usePage, useScreenPreparation, type LiveScreenProps } from './api';
import type { ProvenanceActivity, ProvenanceActivityPage, RouteParams } from './contracts';
import { original, ProvenanceFrame, ProvenancePager, ProvenanceScopeControls } from './ProvenanceControls';

const activityPageSize = 16;
const views = [
  ['all', 'All'],
  ['network', 'Network'],
  ['files', 'Files'],
  ['runtime', 'Runtime'],
  ['workload', 'Workloads']
] as const;
const kinds = {
  tls: { label: 'Network', icon: Network, tone: 'network' },
  aead: { label: 'Network', icon: Network, tone: 'network' },
  network_buffer: { label: 'Network', icon: Network, tone: 'network' },
  packet_filter: { label: 'Network', icon: Network, tone: 'network' },
  file: { label: 'File', icon: File, tone: 'file' },
  runtime_identity: { label: 'Runtime', icon: Cpu, tone: 'runtime' },
  api_action: { label: 'Workload', icon: Box, tone: 'workload' },
  workload: { label: 'Workload', icon: Box, tone: 'workload' }
} satisfies Record<string, { label: string; icon: typeof Activity; tone: string }>;
const contextFields = ['peer', 'remote', 'path', 'image', 'namespace', 'state', 'protocol'];

function contextFor(row: ProvenanceActivity, actor: string | null) {
  for (const label of contextFields) {
    const fact = row.facts.find(fact => fact.label.toLowerCase() === label && fact.value && fact.value !== actor);
    if (fact) return fact;
  }
  return row.subject && row.subject !== actor && row.subject !== row.label
    ? { label: 'Subject', value: row.subject } : null;
}

function ActivityGraph({ row }: { row: ProvenanceActivity }) {
  const kind = kinds[row.kind as keyof typeof kinds] ?? { label: 'Observation', icon: Activity, tone: 'activity' };
  const actor = row.pod || row.process || row.node;
  const actorType = row.pod ? 'Pod' : row.process ? 'Process' : 'Node';
  const context = contextFor(row, actor);
  const facts = row.facts.filter(fact => fact.label && fact.value);
  const artifact = row.label || kind.label;

  return <section className="panel provenance-main provenance-activity-main" aria-labelledby="provenance-activity-title">
    <header className="provenance-request-head">
      <div className="provenance-request-heading">
        <h2 id="provenance-activity-title">{original(artifact)}</h2>
      </div>
    </header>
    <div className="provenance-canvas">
      <div className={'provenance-graph' + (actor ? ' has-task' : '') + (context ? ' has-connection' : '')}
        role="group" aria-label="Activity graph">
        {actor && <>
          <div className="provenance-step provenance-activity-card provenance-activity-owner">
            <span><Box size={18} aria-hidden="true"/>{actorType}</span><strong>{original(actor)}</strong>
            {row.pod && row.process && row.process !== actor && <small>{original(row.process)}</small>}
          </div>
          <div className="provenance-edge provenance-edge-task" role="presentation"><span>Observed</span></div>
        </>}
        <div className={'provenance-step provenance-activity-card provenance-activity-observation provenance-activity-' + kind.tone}>
          <span><kind.icon size={18} aria-hidden="true"/>{kind.label}</span><strong>{original(artifact)}</strong>
        </div>
        {context && <>
          <div className="provenance-edge provenance-edge-connection" role="presentation"><span>Context</span></div>
          <div className="provenance-step provenance-activity-card provenance-activity-context">
            <span><Link2 size={18} aria-hidden="true"/>{original(context.label)}</span><strong>{original(context.value)}</strong>
          </div>
        </>}
      </div>
    </div>
    {(row.detail || facts.length > 0) && <section className="provenance-content" aria-label="Selected activity">
      <div className="provenance-content-title"><h3>Details</h3></div>
      {row.detail && <pre className="provenance-activity-detail">{original(row.detail, true)}</pre>}
      {facts.length > 0 && <dl className="provenance-http-fields">{facts.map((fact, index) => <div key={index}>
        <dt>{original(fact.label)}</dt><dd>{original(fact.value, true)}</dd>
      </div>)}</dl>}
    </section>}
  </section>;
}

export default function ActivityProvenanceView({ params, activeCase, onPrepared }: LiveScreenProps) {
  const view = views.find(([key]) => key === params.activity)?.[0] ?? 'all';
  const page = usePage({ page: params.activity_page });
  const scope = { node: params.node, process_id: params.process_id, pod_uid: params.pod_uid };
  const query = useApi<ProvenanceActivityPage>('/provenance/activity',
    { ...scope, view, limit: activityPageSize, offset: (page - 1) * activityPageSize });
  if (useScreenPreparation(onPrepared, query)) return null;

  const route = (changes: RouteParams = {}) => ({ evidence: 'provenance', activity: view, ...scope,
    activity_page: page > 1 ? page : null, activity_id: params.activity_id, ...changes });
  const data = query.data;
  const currentCase = data && data.case_id === activeCase.case_id && (!data.run_id || data.run_id === activeCase.run_id);
  const active = params.activity_id ? data?.items.find(item => item.id === params.activity_id) : data?.items[0];

  return <ProvenanceFrame scope={scope} mode="activity" caseId={activeCase.case_id}
    activityLabel={view === 'all' ? 'Activity' : views.find(([key]) => key === view)?.[1]}>
    <nav className="provenance-facets" aria-label="Activity types">{views.map(([key, label]) =>
      <a key={key} href={href('workload', route({ activity: key, activity_id: null, activity_page: null }))}
        aria-current={view === key ? 'page' : undefined}>{label}</a>
    )}</nav>
    <ProvenanceScopeControls scope={scope} nodes={activeCase.nodes}
      allProcesses={href('workload', { evidence: 'provenance', activity: view, node: scope.node })}
      onNode={node => go('workload', route({ node, process_id: null, pod_uid: null, activity_id: null, activity_page: null }))}/>
    {query.error && <div className="live-state" role="alert">
      <p>Activity unavailable</p><button type="button" className="btn" onClick={query.retry}>Retry</button>
    </div>}
    {data && (!currentCase || data.status === 'unavailable' ? <div className="panel"><Empty>Activity unavailable</Empty></div>
      : <div className="provenance-grid">
        <section className="panel provenance-list" aria-labelledby="provenance-activity-list-title">
          <div className="provenance-list-head">
            <Activity size={18} aria-hidden="true"/><h2 id="provenance-activity-list-title">Activity</h2><span>{data.total}</span>
          </div>
          {data.items.length ? <div className="provenance-request-groups provenance-activity-items"><ul>{data.items.map(row => {
            const summary = row.subject || row.pod || row.process || row.node;
            return <li key={row.id}>
              <a className="provenance-request-row provenance-activity-row" aria-current={row.id === active?.id || undefined}
                href={href('workload', route({ activity_id: row.id }))}>
                <strong>{original(row.label)}</strong><ChevronRight size={15} aria-hidden="true"/>
                {summary && <small>{original(summary)}</small>}
              </a>
            </li>;
          })}</ul></div> : <Empty>{data.total ? 'Empty page' : 'No activity records'}</Empty>}
          {(data.total > data.limit || page > 1) && <ProvenancePager label="Activity pages" page={page} size={data.limit} count={data.total}
            onChange={activity_page => go('workload', route({ activity_page, activity_id: null }))}/>}
        </section>
        {active ? <ActivityGraph row={active}/> : params.activity_id &&
          <div className="panel"><Empty>Activity not found</Empty></div>}
      </div>)}
  </ProvenanceFrame>;
}
