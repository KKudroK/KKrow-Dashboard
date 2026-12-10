import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import { apiUrl, evidenceLink, splitEndpoint } from '../networkEvidenceV13';
import { Empty, Facts, Pager, PanelHead, Pending, Title, go, href, selectTableRow, type Fact } from '../ui';
import { LoadingRows } from '../Skeleton';
import { categoryLabel, detail, diffCategories, differenceTitle, fields, matchingDifferences, relatedPairs,
  replicaPairs, replicaSelection, sideLabel, sides, text, type PodDiffRecord, type PodRef, type ReplicaPair } from '../podDiffModel';
import { QueryState, useAnalysisApi, usePage } from './api';
import HelpTip from './HelpTip';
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
      ['Categories', `${new Set(records.map(row => row.diff_category)).size} / ${diffCategories.length}`, 'purple'],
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
  // Only link where we can land precisely: process -> its Workload process, network -> that connection.
  if (row.diff_category === 'process' && info.process_key) {
    return { label: 'Open process', url: podLink(pod, { process: String(info.process_key) }) };
  }
  if (row.diff_category === 'network' && info.kind === 'internal_socket') {
    const internal = fields(info.internal);
    const entry = Object.entries(fields(internal.sockets))[0];
    const socket = fields(entry?.[1]);
    if (socket.peer_ip) return { label: 'Open network', url: evidenceLink('sockets', scope, {
      kind: 'all-sockets', peerIp: String(socket.peer_ip), peerPort: valueText(socket.peer_port),
      row: entry ? JSON.stringify([pod.node, entry[0]]) : undefined,
    }) };
  }
  if (row.diff_category === 'network' && info.kind === 'external_socket') {
    const peer = splitEndpoint(text(info.key)?.replace(/^\S+\s+/, ''));
    if (peer) return { label: 'Open network', url: evidenceLink('sockets', scope,
      { kind: 'all-sockets', peerIp: peer.ip, peerPort: peer.port }) };
  }
  if (row.diff_category === 'network' && info.kind === 'outbound_http_client') {
    return { label: 'Open network', url: evidenceLink('sessions', scope, { group: 'http', source: 'go_http_client' }) };
  }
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

function cmpItem(row: PodDiffRecord): string {
  const d = detail(row);
  switch (row.diff_category) {
    case 'process': return text(d.comm) ?? 'process';
    case 'drift': return text(d.path) ?? text(d.drift_kind) ?? 'file';
    case 'network': return 'TCP connection';
    case 'runtime_object': return text(d.field_path) ?? (text(d.type_name) ? `${d.type_name} object` : 'object');
    case 'goroutine': return 'Top functions';
    case 'secret': return text(d.key_or_label) ?? 'secret';
  }
  return differenceTitle(row);
}

function cmpValueText(row: PodDiffRecord, which: 'baseline' | 'candidate'): string | null {
  const d = detail(row);
  const s = String(d.side ?? '');
  const present = s === 'changed' || (which === 'baseline' ? s === 'baseline_only' : s === 'candidate_only');
  if (!present) return null;
  if (s === 'changed') {
    const v = which === 'baseline' ? d.baseline_value : d.candidate_value;
    return valueText(v) ?? (which === 'baseline' ? 'Baseline value' : 'Comparison value');
  }
  switch (row.diff_category) {
    case 'process': return `${text(d.comm) ?? 'process'}${d.host_pid != null ? ` (PID ${d.host_pid})` : ''}`;
    case 'drift': return valueText(d.path) ?? 'file';
    case 'network': {
      const internal = fields(d.internal);
      const peer = fields(internal.peer);
      const name = valueText(peer.pod_name) || valueText(peer.pod_uid);
      const ep = valueText(internal.service_endpoint) || valueText(d.key)?.replace(/^\S+\s+/, '') || valueText(d.summary);
      return [name, ep].filter(Boolean).join('\n') || valueText(d.summary) || 'connection';
    }
    case 'runtime_object': {
      if (d.candidate_count != null || d.baseline_count != null) {
        const n = Math.abs(Number(d.candidate_count ?? 0) - Number(d.baseline_count ?? 0)) || 1;
        return `+${n} object`;
      }
      return valueText(which === 'baseline' ? d.baseline_value : d.candidate_value)
        ?? (which === 'baseline' ? 'Baseline value' : 'Comparison value');
    }
    case 'goroutine': {
      const funcs = which === 'baseline' ? d.baseline_only_funcs : d.candidate_only_funcs;
      const arr = Array.isArray(funcs) ? funcs : [];
      const cnt = which === 'baseline' ? d.baseline_count : d.candidate_count;
      return arr.length ? `+${arr.length} top func` : (cnt != null ? `${cnt} goroutines` : 'goroutines');
    }
    case 'secret': return valueText(d.secret_kind) || valueText(d.key_or_label) || 'secret';
  }
  return valueText(row.summary);
}

function CompareCell({ row, which }: { row: PodDiffRecord; which: 'baseline' | 'candidate' }) {
  const value = cmpValueText(row, which);
  if (value == null) return <span className="pod-diff-cmp-value is-absent">Not observed</span>;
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
          <span className="cmp-item">{cmpItem(row)}</span></span>
        <CompareCell row={row} which={which}/>
      </button>)}
    </div>
  </div>;
}

const CATEGORY_HELP = [
  { heading: 'Processes : 프로세스 실행 정보', items: ['특정 복제본에서만 실행되는 프로세스 식별'] },
  { heading: 'Files : 파일 관련 정보', items: ['특정 복제본의 파일 차이 식별'] },
  { heading: 'Network : 네트워크 연결', items: ['특정 복제본의 통신 상대 식별'] },
  { heading: 'Go Objects : 메모리 객체 및 복원 데이터', items: ['프로세스 내부 데이터 차이 식별'] },
  { heading: 'Goroutines : Go 실행 단위', items: ['프로그램 실행 상태 차이 식별'] },
  { heading: 'Secrets : 메모리 내 인증정보', items: ['인증정보 보유 및 값의 차이 확인'] },
];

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
  }, [searchInput, composing]);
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

function CategoryTabs({ pair, params }: { pair: ReplicaPair; params: UrlParams }) {
  const category = diffCategories.find(item => item.id === params.category)?.id;
  const link = (changes: RouteParams) => href('pod-diff', { ...params, pair: pair.id, diff: null, page: null, detail: null, ...changes });
  return <div className="pod-diff-tabs-row">
    <nav className="tabs pod-diff-tabs pod-diff-category-tabs" aria-label="Difference categories">
      {[allCategories, ...diffCategories].map(item => {
        const active = (category ?? '') === item.id;
        const count = item.id ? pair.records.filter(row => row.diff_category === item.id).length : pair.records.length;
        return <a key={item.id} href={link({ category: item.id })}
          className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}>{item.name} <small>{count}</small></a>;
      })}
      <HelpTip lang="ko" text={CATEGORY_HELP} align="right"/>
    </nav>
    <PodDiffSearch pair={pair} params={params}/>
  </div>;
}

function rowNavLink(row: PodDiffRecord, pod: PodRef): string | null {
  const info = detail(row);
  if (row.diff_category === 'process' && info.process_key) {
    return href('workload', { node: pod.node, pod: pod.uid, process: String(info.process_key) });
  }
  if (row.diff_category === 'network') {
    const scope = { node: pod.node, pod: pod.uid };
    if (info.kind === 'internal_socket') {
      const internal = fields(info.internal);
      const entry = Object.entries(fields(internal.sockets))[0];
      const socket = fields(entry?.[1]);
      if (socket.peer_ip) return evidenceLink('sockets', scope, { kind: 'all-sockets', peerIp: String(socket.peer_ip), peerPort: valueText(socket.peer_port), row: entry ? JSON.stringify([pod.node, entry[0]]) : undefined });
    }
    if (info.kind === 'external_socket') {
      const peer = splitEndpoint(text(info.key)?.replace(/^\S+\s+/, ''));
      if (peer) return evidenceLink('sockets', scope, { kind: 'all-sockets', peerIp: peer.ip, peerPort: peer.port });
    }
    if (info.kind === 'outbound_http_client') {
      return evidenceLink('sessions', scope, { group: 'http', source: 'go_http_client' });
    }
  }
  return null;
}

function DiffRecords({ pair, params }: { pair: ReplicaPair; params: UrlParams; }) {
  const category = diffCategories.find(item => item.id === params.category)?.id;
  const side = sides.find(item => item.id === params.side)?.id;
  const all = matchingDifferences(pair.records, category, side, params.q);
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
    const value = cmpValueText(row, which);
    if (value == null) return <span className="cmp-absent">Not observed</span>;
    const sev = which === 'candidate' ? row.severity : undefined;
    const nav = rowNavLink(row, which === 'baseline' ? pair.baseline : pair.candidate);
    const body = <>
      {(sev === 'high' || sev === 'medium') && <i className={`dot ${sev === 'high' ? 'danger' : 'amber'}`} aria-hidden="true"/>}
      {value.split('\n').map((line, i) => <span key={i} className="cmp-val-line">{line}</span>)}
      {nav && <ArrowUpRight size={13} className="cmp-val-go" aria-hidden="true"/>}
    </>;
    return nav
      ? <a className="cmp-val cmp-val-link" href={nav}>{body}</a>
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
          <thead><tr><th scope="col">Category / Item</th><th scope="col">Value</th></tr></thead>
          <tbody>{all.map(row => <tr key={row.diff_id} className={row === selected ? 'network-selected' : undefined}>
            <td><a href={link({ diff: row.diff_id, detail: '1' })} aria-current={row === selected ? 'true' : undefined}>
              <span className="cmp-cat">{categoryLabel(row.diff_category)}</span>
              <small>{cmpItem(row)}</small></a></td>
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

    </> : <Empty>No differences match these filters.</Empty>}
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
      onPairChange={id => select({ pair: id, workload: activeWorkload })}/>}>Pod Diff <HelpTip lang="ko" text="동일한 컨트롤러에서 생성된 활성 Replica Pod들의 메모리 분석 결과를 비교하여, 각 Pod의 실행 상태 및 내부 데이터 차이를 식별하는 기능입니다."/></Title>
    <QueryState language="en" query={query} fallback={<div className="panel"><PanelHead title="Differences"/><LoadingRows label="Loading comparisons" count={4}/></div>}>{() => <>
      {pair && <div className="pod-diff-top-card">
        <ComparisonSummary pairs={workloadPairs.length} records={pair.records}/>
        <ComparisonCards pair={pair}/>
        <CategoryTabs pair={pair} params={params}/>
      </div>}
      {pair ? <DiffRecords key={pair.id} pair={pair} params={params}/> :
        <section className="panel"><PanelHead title="Differences" end={params.pod && <a className="btn" href={href('pod-diff')}>All pairs</a>}/>
          <Empty>{params.pod ? 'No recorded comparison includes this Pod.' : 'No replica comparisons were recorded in this analysis.'}</Empty>
        </section>}
    </>}</QueryState>
  </div>;
}
