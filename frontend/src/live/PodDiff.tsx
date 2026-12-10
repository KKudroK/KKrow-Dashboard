import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { apiUrl, evidenceLink, rowKey, splitEndpoint, tables } from '../networkEvidenceV13';
import { Empty, Facts, Pager, PanelHead, Pending, Title, go, href, selectTableRow, type Fact } from '../ui';
import { LoadingRows } from '../Skeleton';
import { categoryLabel, comparisonItem, comparisonRows, comparisonValue, detail, diffCategories, differenceTitle, fields,
  matchingDifferences, notObservedLabel, relatedPairs, replicaPairs, replicaSelection, sideLabel, sides,
  text, valueText, type PodDiffRecord, type PodRef, type ReplicaPair } from '../podDiffModel';
import { QueryState, useAnalysisApi, usePage } from './api';
import HelpTip from './HelpTip';
import FilterMenu from './FilterMenu';
import type { RouteParams, UrlParams } from './contracts';
import '../Network.css';
import './ProvenanceGraph.css';
import './PodDiff.css';

const pageSize = 10;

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
  const pod = detail(row).side === 'baseline_only' ? pair.baseline : pair.candidate;
  const url = rowNavLink(row, pod);
  if (!url) return;
  return { label: row.diff_category === 'process' ? 'Open process' : 'Open network', url };
}

function DifferenceDetail({ pair, row }: { pair: ReplicaPair; row: PodDiffRecord }) {
  const action = evidenceAction(row, pair);
  return <div className="detail-body pod-diff-detail-body dashboard-scrollbar">
    <h3>{differenceTitle(row)}</h3>
    <p className="muted">{[categoryLabel(row.diff_category), sideLabel(row)].filter(Boolean).join(' / ')}</p>
    <Facts items={evidenceFacts(row)}/>
    {action && <div className="bottom-actions"><a className="btn primary detail-action" href={action.url}>{action.label}</a></div>}
  </div>;
}

function ComparisonSelectors({ pair, pairs, workloads, onWorkloadChange, onPairChange }: {
  pair: ReplicaPair;
  pairs: readonly ReplicaPair[];
  workloads: readonly string[];
  onWorkloadChange: (value: string) => void;
  onPairChange: (value: string) => void;
}) {
  const sameBaseline = pairs.every(item => item.baseline.id === pair.baseline.id);
  const podLabel = (pod: PodRef, role: 'baseline' | 'candidate') => {
    const others = pairs.map(item => item[role]).filter(item => item.id !== pod.id && item.name === pod.name);
    return others.length ? `${pod.name} / ${pod.node}${others.some(item => item.node === pod.node) ? ` / ${pod.uid.slice(0, 8)}` : ''}` : pod.name;
  };
  return <div className="pod-diff-selectors" role="group" aria-label="Select comparison">
    {workloads.length > 1 && <FilterMenu name="Workload" language="en" includeAll={false}
      options={workloads.map(id => ({ id, name: id }))} selected={pair.workload} onChange={onWorkloadChange}/>}
    {pairs.length >= 1 && <FilterMenu name={sameBaseline ? 'Comparison Pod' : 'Replica pair'} language="en" includeAll={false}
      options={pairs.map(item => ({
        id: item.id, name: sameBaseline ? podLabel(item.candidate, 'candidate')
          : `${podLabel(item.baseline, 'baseline')} → ${podLabel(item.candidate, 'candidate')}`,
      }))} selected={pair.id} onChange={onPairChange}/>}
  </div>;
}

function CompareCell({ row, which }: { row: PodDiffRecord; which: 'baseline' | 'candidate' }) {
  const value = comparisonValue(row, which);
  if (value == null) return <span className="pod-diff-cmp-value is-absent">{notObservedLabel}</span>;
  const tone = which === 'candidate' ? row.severity : 'low';
  return <span className={`pod-diff-cmp-value tone-${tone}`}>{value.split('\n').map((line, i) =>
    <span key={i} className={i === 0 ? 'cmp-line-main' : 'cmp-line-sub'}>{line}</span>)}</span>;
}

function CompareColumn({ role, pod, rows, selected, onPick, which }: {
  role: string; pod: PodRef; rows: readonly PodDiffRecord[];
  selected?: PodDiffRecord; onPick: (row: PodDiffRecord) => void; which: 'baseline' | 'candidate';
}) {
  return <div className={`pod-diff-compare-col ${which}`}>
    <header className="pod-diff-compare-head">
      <span className="role">{role}</span>
      <strong>{pod.name}</strong>
      <small>{pod.node}</small>
    </header>
    <div className="pod-diff-compare-subhead"><span>Category / Item</span><span>Value</span></div>
    <div className="pod-diff-compare-rows">
      {rows.map(row => <button key={row.diff_id} type="button"
        className={'pod-diff-cmp-row' + (row === selected ? ' is-selected' : '')}
        onClick={() => onPick(row)}>
        <span className="pod-diff-cmp-item"><span className="cmp-cat">{categoryLabel(row.diff_category)}</span>
          <span className="cmp-item">{comparisonItem(row)}</span></span>
        <CompareCell row={row} which={which}/>
      </button>)}
    </div>
  </div>;
}

function PodDiffSearch({ pair, params }: { pair: ReplicaPair; params: UrlParams }) {
  const [searchInput, setSearchInput] = useState(params.q || '');
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    const routeSearch = params.q || '';
    setSearchInput(current => current.trim() === routeSearch ? current : routeSearch);
  }, [params.q]);
  useEffect(() => {
    const search = searchInput.trim();
    if (composing || search === (params.q || '').trim()) return;
    const timer = window.setTimeout(
      () => go('pod-diff', { ...params, pair: pair.id, diff: null, page: null, detail: null, q: search || null }), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput, composing, params, pair.id]);
  return <div className="pg-search pod-diff-search" role="search" aria-label="Difference search">
    <Search size={14} aria-hidden="true"/>
    <input type="search" lang="en" placeholder="Search differences" value={searchInput}
      aria-label="Search differences" autoComplete="off" spellCheck={false}
      onChange={e => setSearchInput(e.target.value)}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={e => { setSearchInput(e.currentTarget.value); setComposing(false); }}/>
    {searchInput && <button type="button" className="pg-search-clear" aria-label="Clear search"
      onClick={() => { setSearchInput(''); go('pod-diff', { ...params, pair: pair.id, diff: null, page: null, detail: null, q: null }); }}>
      <X size={13} aria-hidden="true"/></button>}
  </div>;
}

function CategoryTabs({ pair, records, params }: {
  pair: ReplicaPair; records: readonly PodDiffRecord[]; params: UrlParams;
}) {
  const category = diffCategories.find(item => item.id === params.category)?.id;
  const allActive = !category && params.rows !== 'different';
  const counts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { diff_category } of records) counts.set(diff_category, (counts.get(diff_category) ?? 0) + 1);
    return counts;
  }, [records]);
  const route = (changes: RouteParams) => ({ ...params, pair: pair.id, diff: null, page: null, detail: null, ...changes });
  return <div className="pod-diff-tabs-row">
    <nav className="tabs pod-diff-tabs pod-diff-category-tabs" aria-label="Difference categories">
      <a href={href('pod-diff', route({ rows: null, category: null }))}
        className={allActive ? 'active' : undefined} aria-current={allActive ? 'page' : undefined}>All</a>
      {diffCategories.map(item => {
        const active = category === item.id;
        const count = counts.get(item.id) ?? 0;
        return <a key={item.id} href={href('pod-diff', route({ category: item.id }))}
          className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>{item.name} <small>{count}</small></a>;
      })}
    </nav>
    <PodDiffSearch pair={pair} params={params}/>
  </div>;
}

function rowNavLink(row: PodDiffRecord, pod: PodRef): string | null {
  const info = detail(row);
  if (row.diff_category === 'process') {
    const process = text(info.process_key);
    return process ? podLink(pod, { process }) : null;
  }
  if (row.diff_category !== 'network') return null;
  const scope = { node: pod.node, pod: pod.uid };
  if (info.kind === 'internal_socket') {
    const addresses = Object.keys(fields(fields(info.internal).sockets));
    const address = addresses.find(value => /^0x[\da-f]+$/i.test(value));
    if (address) return evidenceLink('sockets', scope, {
      kind: 'all-sockets', row: rowKey({ node_id: pod.node, sock_addr: address }, tables.sockets),
    });
  }
  if (info.kind === 'internal_socket' || info.kind === 'external_socket') {
    const peer = text(info.key)?.trim().split(/\s+/).map(splitEndpoint).find(Boolean);
    if (peer) return evidenceLink('sockets', scope, { kind: 'all-sockets', peerIp: peer.ip, peerPort: peer.port });
  }
  if (info.kind === 'outbound_http_client') {
    const destination = text(info.key);
    if (destination && destination !== '-') return evidenceLink('sessions', scope, {
      group: 'http', source: 'go_http_client', search: destination,
    });
  }
  return null;
}

function DiffRecords({ pair, records, params }: { pair: ReplicaPair; records: readonly PodDiffRecord[]; params: UrlParams }) {
  const category = diffCategories.find(item => item.id === params.category)?.id;
  const all = useMemo(() => category ? records.filter(row => row.diff_category === category) : records, [records, category]);
  const selected = all.find(row => String(row.diff_id) === params.diff);
  useLayoutEffect(() => {
    if (!params.diff) return;
    for (const el of Array.from(document.querySelectorAll('.pod-diff-card-scroll tr.network-selected'))) {
      (el as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  }, [params.diff]);
  const edit = (changes: RouteParams) => ({ ...params, pair: pair.id, ...changes });
  const link = (changes: RouteParams) => href('pod-diff', edit(changes));
  const change = (changes: RouteParams) => go('pod-diff', edit(changes));
  const resetRow = { diff: null, page: null, detail: null };
  const valueCell = (row: PodDiffRecord, which: 'baseline' | 'candidate') => {
    const value = comparisonValue(row, which);
    if (value == null) return <span className="cmp-absent">{notObservedLabel}</span>;
    const sev = which === 'candidate' ? row.severity : undefined;
    const nav = rowNavLink(row, which === 'baseline' ? pair.baseline : pair.candidate);
    const body = <>
      {(sev === 'high' || sev === 'medium') && <i className={`dot ${sev === 'high' ? 'danger' : 'amber'}`} aria-hidden="true"/>}
      {value.split('\n').map((line, i) => <span key={i} className="cmp-val-line">{line}</span>)}
    </>;
    return nav
      ? <a className="cmp-val cmp-val-link" href={nav}>
        <ArrowUpRight size={13} className="cmp-val-go" aria-hidden="true"/>
        <span>{body}</span>
      </a>
      : <span className="cmp-val">{body}</span>;
  };
  const sideCard = (which: 'baseline' | 'candidate') => {
    const pod = which === 'baseline' ? pair.baseline : pair.candidate;
    return <div className={`metric pod-diff-detail-card ${which}`}>
      <div className="pod-diff-detail-card-head">
        <span><i className={`dot ${which === 'baseline' ? 'blue' : 'amber'}`} aria-hidden="true"/>{which === 'baseline' ? 'Baseline Pod' : 'Comparison Pod'}</span>
        <small>{pod.name}</small>
      </div>
      <div className="table-wrap dashboard-scrollbar pod-diff-card-scroll" role="region" aria-label={`${which} values`} tabIndex={0}>
        <table className="network-record-table pod-diff-table pod-diff-side-table" onClick={selectTableRow}>
          <thead><tr><th scope="col">Item</th><th scope="col">Value</th></tr></thead>
          <tbody>{all.map(row => <tr key={row.diff_id} className={row === selected ? 'network-selected' : undefined}>
            <td><a href={link({ diff: row.diff_id, detail: '1' })} aria-current={row === selected ? 'true' : undefined}>
              {comparisonItem(row)}</a></td>
            <td>{valueCell(row, which)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </div>;
  };

  return <div className="pod-diff-compare-screen">

    {all.length ? <>
      <div className="pod-diff-detail-cards">
        {sideCard('baseline')}
        {sideCard('candidate')}
      </div>

    </> : <Empty>No rows match these filters.</Empty>}
  </div>;
}

export default function PodDiff({ params }: { params: UrlParams }) {
  const { query, pairs } = useReplicaPairs();
  const scoped = relatedPairs(pairs, params.pod, params.node);
  const { workloads, activeWorkload, workloadPairs, pair } = replicaSelection(scoped, params.workload, params.pair);
  const differentOnly = params.rows === 'different';
  const modeRecords = useMemo(() => comparisonRows(pair?.records ?? [], differentOnly), [pair, differentOnly]);
  const side = sides.find(item => item.id === params.side)?.id;
  const search = params.q;
  const records = useMemo(() => matchingDifferences(modeRecords, undefined, side, search), [modeRecords, side, search]);
  const select = (changes: RouteParams) => go('pod-diff', {
    node: params.node, pod: params.pod, rows: params.rows, ...changes,
  });
  return <div className="network-screen live-screen pod-diff-screen">
    <Title end={pair && <ComparisonSelectors pair={pair} pairs={workloadPairs} workloads={workloads}
      onWorkloadChange={workload => select({ workload })}
      onPairChange={id => select({ pair: id, workload: activeWorkload })}/>}>Pod Diff <HelpTip lang="ko" text="동일한 컨트롤러에서 생성된 활성 Replica Pod들의 메모리 분석 결과를 비교하여, 각 Pod의 실행 상태 및 내부 데이터 차이를 식별하는 기능입니다."/></Title>
    <QueryState language="en" query={query} fallback={<div className="panel"><PanelHead title="Differences"/><LoadingRows label="Loading comparisons" count={4}/></div>}>{() => <>
      {pair && <div className="pod-diff-top-card">
        <ComparisonCards pair={pair}/>
        <CategoryTabs pair={pair} records={records} params={params}/>
      </div>}
      {pair ? <DiffRecords key={pair.id} pair={pair} records={records} params={params}/> :
        <section className="panel"><PanelHead title="Differences" end={params.pod && <a className="btn" href={href('pod-diff')}>All pairs</a>}/>
          <Empty>{params.pod ? 'No recorded comparison includes this Pod.' : 'No replica comparisons were recorded in this analysis.'}</Empty>
        </section>}
    </>}</QueryState>
  </div>;
}
