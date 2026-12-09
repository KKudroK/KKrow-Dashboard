import { useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { apiUrl, evidenceLink, splitEndpoint } from '../networkEvidenceV13';
import { Empty, Facts, Pager, PanelHead, Pending, Title, go, href, selectTableRow, type Fact } from '../ui';
import { LoadingRows } from '../Skeleton';
import { categoryLabel, detail, diffCategories, differenceTitle, fields, matchingDifferences, relatedPairs,
  replicaPairs, replicaSelection, sideLabel, sides, text, type PodDiffRecord, type PodRef, type ReplicaPair } from '../podDiffModel';
import { QueryState, useAnalysisApi, usePage } from './api';
import FilterMenu from './FilterMenu';
import type { RouteParams, UrlParams } from './contracts';
import '../Network.css';
import './ProvenanceGraph.css';
import './PodDiff.css';

const pageSize = 10;
const allCategories = { id: '', name: 'All' };

function useReplicaPairs() {
  const query = useAnalysisApi<PodDiffRecord[]>(apiUrl('pod-diff'), true);
  const pairs = useMemo(() => replicaPairs(query.data ?? []), [query.data]);
  return { query, pairs };
}

function podLink(pod: PodRef, changes: RouteParams = {}) {
  return href('workload', { node: pod.node, pod: pod.id, ...changes });
}

function ComparisonCards({ pair }: { pair: ReplicaPair }) {
  return <section className="metrics pod-diff-pod-cards" aria-label="Compared Pods">
    {([
      ['Baseline Pod', pair.baseline, 'blue'],
      ['Comparison Pod', pair.candidate, 'amber'],
    ] as const).map(([role, pod, tone]) => <a className="metric pod-diff-pod-card" key={role} href={podLink(pod)}>
      <span className="pod-diff-card-meta">
        <span><i className={`dot ${tone}`} aria-hidden="true"/>{role}</span>
        <small>{pod.node}</small>
      </span>
      <strong>{pod.name}</strong>
    </a>)}
  </section>;
}

function ComparisonSummary({ pairs, records }: { pairs: number; records: readonly PodDiffRecord[] }) {
  return <dl className="panel pg-kpi-strip pod-diff-stats" aria-label="Comparison summary">
    {([
      ['Replica pairs', pairs, 'blue'],
      ['Differences', records.length, 'amber'],
      ['Categories', new Set(records.map(row => row.diff_category)).size, 'purple'],
    ] as const).map(([label, count, tone]) => <div key={label} className="pg-kpi">
      <dt className="pg-kpi-label"><i className={`dot ${tone}`} aria-hidden="true"/>{label}</dt>
      <dd><strong>{count.toLocaleString('en-US')}</strong></dd>
    </div>)}
  </dl>;
}

function valueText(value: unknown): string | undefined {
  if (value == null || value === '') return;
  if (typeof value === 'object') return Array.isArray(value) ? value.map(valueText).filter(Boolean).join(', ') : JSON.stringify(value);
  return String(value);
}

function evidenceFacts(row: PodDiffRecord): Fact[] {
  const d = detail(row);
  const peer = fields(fields(d.internal).peer);
  const fieldsByType: Record<string, [string, unknown][]> = {
    process: [['Process', d.comm], ['Host PID', d.host_pid], ['Executable path', d.exe_path], ['Process key', d.process_key]],
    drift: [['Path', d.path], ['File evidence', d.drift_kind], ['Source', d.backing_source], ['Preview', d.preview_text], ['SHA-256', d.sha256]],
    network: [['Peer Pod', peer.pod_name || peer.pod_uid], ['Connection', d.summary || d.key], ['Scope', d.scope],
      ['Service endpoint', fields(d.internal).service_endpoint], ['Socket address', Object.keys(fields(fields(d.internal).sockets))]],
    runtime_object: [['Object type', d.type_name], ['Field', d.field_path], ['Baseline value', d.baseline_value],
      ['Comparison value', d.candidate_value], ['Baseline count', d.baseline_count], ['Comparison count', d.candidate_count]],
    goroutine: [['Baseline goroutines', d.baseline_count], ['Comparison goroutines', d.candidate_count],
      ['Baseline-only top functions', d.baseline_only_funcs], ['Comparison-only top functions', d.candidate_only_funcs]],
    secret: [['Secret type', d.secret_kind], ['Observed in', d.key_or_label], ['Sightings', d.sighting_count]],
  };
  return [...(fieldsByType[row.diff_category] ?? []), ['Severity', row.severity] as [string, unknown]]
    .flatMap(([label, value]) => {
      const shown = valueText(value);
      return shown ? [[label, shown] as const] : [];
    });
}

function evidenceAction(row: PodDiffRecord, pair: ReplicaPair) {
  const info = detail(row);
  const pod = info.side === 'baseline_only' ? pair.baseline : pair.candidate;
  const scope = { node: pod.node, pod: pod.uid };
  if (row.diff_category === 'process' && info.process_key) {
    return { label: 'Open process', url: podLink(pod, { process: String(info.process_key) }) };
  }
  if (row.diff_category === 'network' && info.kind === 'internal_socket') {
    const internal = fields(info.internal);
    const entry = Object.entries(fields(internal.sockets))[0];
    const socket = fields(entry?.[1]);
    if (socket.peer_ip) return { label: 'View sockets', url: evidenceLink('sockets', scope, {
      kind: 'all-sockets', peerIp: String(socket.peer_ip), peerPort: valueText(socket.peer_port),
      row: entry ? JSON.stringify([pod.node, entry[0]]) : undefined,
    }) };
  }
  if (row.diff_category === 'network' && info.kind === 'external_socket') {
    const peer = splitEndpoint(text(info.key)?.replace(/^\S+\s+/, ''));
    if (peer) return { label: 'View sockets', url: evidenceLink('sockets', scope,
      { kind: 'all-sockets', peerIp: peer.ip, peerPort: peer.port }) };
  }
  if (row.diff_category === 'network' && info.kind === 'outbound_http_client') {
    return { label: 'View sessions', url: evidenceLink('sessions', scope, { group: 'http', source: 'go_http_client' }) };
  }
}

function DifferenceDetail({ pair, row }: { pair: ReplicaPair; row: PodDiffRecord }) {
  const action = evidenceAction(row, pair);
  return <div className="detail-body pod-diff-detail-body dashboard-scrollbar">
    <h3>{differenceTitle(row)}</h3>
    <p className="muted">{[categoryLabel(row.diff_category), sideLabel(row)].filter(Boolean).join(' / ')}</p>
    <Facts items={evidenceFacts(row)}/>
    {action && <div className="bottom-actions"><a className="btn detail-action" href={action.url}>{action.label}</a></div>}
  </div>;
}

function ComparisonSelectors({ pair, pairs, workloads, onWorkloadChange, onPairChange }: {
  pair: ReplicaPair;
  pairs: readonly ReplicaPair[];
  workloads: readonly string[];
  onWorkloadChange: (value: string) => void;
  onPairChange: (value: string) => void;
}) {
  if (workloads.length < 2 && pairs.length < 2) return null;
  const sameBaseline = pairs.every(item => item.baseline.id === pair.baseline.id);
  const podLabel = (pod: PodRef, role: 'baseline' | 'candidate') => {
    const others = pairs.map(item => item[role]).filter(item => item.id !== pod.id && item.name === pod.name);
    return others.length ? `${pod.name} / ${pod.node}${others.some(item => item.node === pod.node) ? ` / ${pod.uid.slice(0, 8)}` : ''}` : pod.name;
  };
  return <div className="pod-diff-selectors" role="group" aria-label="Select comparison">
    {workloads.length > 1 && <FilterMenu name="Workload" language="en" includeAll={false}
      options={workloads.map(id => ({ id, name: id }))} selected={pair.workload} onChange={onWorkloadChange}/>}
    {pairs.length > 1 && <FilterMenu name={sameBaseline ? 'Comparison Pod' : 'Replica pair'} language="en" includeAll={false}
      options={pairs.map(item => ({
        id: item.id, name: sameBaseline ? podLabel(item.candidate, 'candidate')
          : `${podLabel(item.baseline, 'baseline')} → ${podLabel(item.candidate, 'candidate')}`,
      }))} selected={pair.id} onChange={onPairChange}/>}
  </div>;
}

function DiffRecords({ pair, params }: {
  pair: ReplicaPair;
  params: UrlParams;
}) {
  const category = diffCategories.find(item => item.id === params.category)?.id;
  const side = sides.find(item => item.id === params.side)?.id;
  const all = matchingDifferences(pair.records, category, side, params.q);
  const pages = Math.max(1, Math.ceil(all.length / pageSize));
  const routePage = usePage(params);
  const selectionPage = Math.floor(all.findIndex(row => String(row.diff_id) === params.diff) / pageSize) + 1;
  const page = Math.min(pages, params.page ? routePage : selectionPage || 1);
  const visible = all.slice((page - 1) * pageSize, page * pageSize);
  const explicitSelection = visible.find(row => String(row.diff_id) === params.diff);
  const selected = explicitSelection || visible[0];
  const mobileDetail = !!explicitSelection && params.detail === '1';
  const detailPanel = useRef<HTMLElement>(null);
  const edit = (changes: RouteParams) => ({ ...params, pair: pair.id, ...changes });
  const link = (changes: RouteParams) => href('pod-diff', edit(changes));
  const change = (changes: RouteParams) => go('pod-diff', edit(changes));
  const resetRow = { diff: null, page: null, detail: null };
  useLayoutEffect(() => {
    if (mobileDetail && window.matchMedia('(max-width: 736px)').matches) detailPanel.current?.focus();
  }, [mobileDetail, explicitSelection?.diff_id]);

  return <div className={'network-evidence-grid pod-diff-grid' + (mobileDetail ? ' pod-diff-show-detail' : '')}>
    <section className="panel pod-diff-list">
      <PanelHead title="Differences" sub={pair.workload}/>
      <nav className="tabs pod-diff-tabs pod-diff-category-tabs" aria-label="Difference categories">
        {[allCategories, ...diffCategories].map(item => {
          const active = (category ?? '') === item.id;
          const count = item.id ? pair.records.filter(row => row.diff_category === item.id).length : pair.records.length;
          return <a key={item.id} href={link({ category: item.id, ...resetRow })}
            className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>{item.name} <small>{count}</small></a>;
        })}
      </nav>
      <div className="pod-diff-controls">
        <FilterMenu name="Side" language="en" options={sides} selected={side} allLabel="All sides" hideLabel align="left"
          onChange={value => change({ side: value, ...resetRow })}/>
        <form className="network-search-field pod-diff-search" key={params.q || ''} onSubmit={event => {
          event.preventDefault();
          const q = String(new FormData(event.currentTarget).get('query') ?? '').trim();
          change({ q, ...resetRow });
        }}>
          <Search size={15} aria-hidden="true"/>
          <input name="query" type="search" aria-label="Search differences" placeholder="Search differences"
            autoComplete="off" spellCheck={false} defaultValue={params.q || ''}/>
          <button type="submit" className="btn">Search</button>
          {params.q && <a href={link({ q: null, ...resetRow })} className="btn" aria-label="Clear search">Clear</a>}
        </form>
      </div>
      {visible.length ? <div className="network-records">
        <div className="table-wrap dashboard-scrollbar" role="region" aria-label="Difference records" tabIndex={0}>
          <table className="network-record-table pod-diff-table" onClick={selectTableRow}>
            <thead><tr><th scope="col">Category</th><th scope="col">Difference</th><th scope="col">Side</th></tr></thead>
            <tbody>{visible.map(row => {
              const label = categoryLabel(row.diff_category);
              const title = differenceTitle(row);
              return <tr key={row.diff_id} className={row === selected ? 'network-selected' : undefined}>
                <td><a href={link({ diff: row.diff_id, detail: '1' })} aria-label={`${label}: ${title}`}
                  aria-current={row === selected ? 'true' : undefined}>{label}</a></td>
                <td>{title}</td><td>{sideLabel(row) || '—'}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </div> : <Empty>No differences match these filters.</Empty>}
      {pages > 1 && <nav className="network-search-pages pod-diff-pages" aria-label="Difference pages">
        <button className="btn" type="button" aria-label="Previous page" disabled={page === 1}
          onClick={() => change({ page: page - 1, diff: null, detail: null })}><ChevronLeft size={16}/></button>
        <span>{page} / {pages}</span>
        <button className="btn" type="button" aria-label="Next page" disabled={page === pages}
          onClick={() => change({ page: page + 1, diff: null, detail: null })}><ChevronRight size={16}/></button>
      </nav>}
      <Pager page={page} size={pageSize} total={all.length} onChange={p => change({ page: p, diff: null, detail: null })}
        dragSelector=".table-wrap, .panel-head"/>
    </section>
    <section className="panel pod-diff-inspector" ref={detailPanel} tabIndex={-1} aria-label="Difference details">
      <PanelHead title="Difference Details" end={<a className="btn pod-diff-back" href={link({ detail: null })}><ArrowLeft/>Back</a>}/>
      {selected ? <DifferenceDetail pair={pair} row={selected}/> : <Empty>Select a difference to inspect it.</Empty>}
    </section>
  </div>;
}

export default function PodDiff({ params }: { params: UrlParams }) {
  const { query, pairs } = useReplicaPairs();
  const scoped = relatedPairs(pairs, params.pod, params.node);
  const { workloads, activeWorkload, workloadPairs, pair } = replicaSelection(scoped, params.workload, params.pair);
  const select = (changes: RouteParams) => go('pod-diff', {
    node: params.node, pod: params.pod, ...changes,
  });
  return <div className="network-screen live-screen pod-diff-screen">
    <Title end={pair && <ComparisonSelectors pair={pair} pairs={workloadPairs} workloads={workloads}
      onWorkloadChange={workload => select({ workload })}
      onPairChange={id => select({ pair: id, workload: activeWorkload })}/>}>Pod Diff</Title>
    <QueryState language="en" query={query} fallback={<div className="panel"><PanelHead title="Differences"/><LoadingRows label="Loading comparisons" count={4}/></div>}>{() => <>
      {pair && <ComparisonCards pair={pair}/>}
      <ComparisonSummary pairs={workloadPairs.length} records={pair?.records ?? []}/>
      {pair ? <DiffRecords key={pair.id} pair={pair} params={params}/> :
        <section className="panel"><PanelHead title="Differences" end={params.pod && <a className="btn" href={href('pod-diff')}>All pairs</a>}/>
          <Empty>{params.pod ? 'No recorded comparison includes this Pod.' : 'No replica comparisons were recorded in this analysis.'}</Empty>
        </section>}
    </>}</QueryState>
  </div>;
}
