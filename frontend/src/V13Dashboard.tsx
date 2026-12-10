import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Metrics, Pager, Pending, Title, href, usePreventDrag, useRoute, type Metric } from './ui';
import Sidebar from './Sidebar';
import { SkeletonLine, SkeletonTableRows } from './Skeleton';
import { useCollectionRead } from './useCollection';
import LiveScreen from './live/LiveScreen';
import { shortContainerId, useApi } from './live/api';
import type { CaseSummary } from './live/contracts';
import './V13Dashboard.css';
import './RecordRows.css';
import './DetailActions.css';

type Row = Record<string, unknown>;
type Page = { items: Row[]; total: number; offset: number; limit: number; has_more: boolean };
type Summary = {
  run_id: string;
  schema_version: number;
  overall_status: string;
  view_state: string;
  total_nodes: number;
  total_pods: number;
  total_processes: number;
  total_activities: number;
  counts: Record<string, number>;
  nodes: { node_id: string; node_name: string; kernel_release: string; overall_status: string }[];
};
type Envelope<T> = { case_id: string; data: T; error?: { message: string } };

function CaseInfo({ caseId, summary, english, failed }: {
  caseId: string; summary: Summary | null; english: boolean; failed: boolean;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  useEffect(() => {
    function close() {
      if (disclosure.current) disclosure.current.open = false;
    }
    function dismissOutside(event: PointerEvent) {
      const details = disclosure.current;
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) close();
    }
    document.addEventListener('pointerdown', dismissOutside, true);
    window.addEventListener('hashchange', close);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      window.removeEventListener('hashchange', close);
    };
  }, []);

  return <details className="case-info" ref={disclosure}
    onPointerLeave={event => {
      if (event.pointerType === 'mouse') event.currentTarget.open = false;
    }} onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.open = false;
      trigger.current?.focus();
    }}>
    <summary className="case-id" ref={trigger}>
      <span aria-hidden="true">/</span><span className="case-info-label">{caseId || (english ? 'Analysis Results' : '분석 결과')}</span>
      <ChevronDown size={13} aria-hidden="true"/>
    </summary>
    <div className="case-info-panel">{summary ? <dl className="case-info-facts">
      <div><dt>{english ? 'Analysis status' : '분석 상태'}</dt><dd className="case-info-status">{summary.overall_status}</dd></div>
      <div><dt>{english ? 'View status' : '화면 상태'}</dt><dd className="case-info-status">{summary.view_state}</dd></div>
      <div><dt>{english ? 'Schema version' : '스키마 버전'}</dt><dd>{summary.schema_version}</dd></div>
      <div className="case-info-run"><dt>{english ? 'Run ID' : '실행 ID'}</dt><dd><code>{summary.run_id}</code></dd></div>
    </dl> : <p role="status">{failed ? (english ? 'Analysis details unavailable.' : '분석 정보를 확인할 수 없습니다.')
      : (english ? 'Loading analysis results.' : '분석 결과를 불러오는 중입니다.')}</p>}</div>
  </details>;
}

type Field = { key: string; title: string };
type Section = {
  id: string;
  title: string;
  searchKey: string;
  searchHint: string;
  fields: Field[];
};

const sections: Section[] = [
  { id: 'pods', title: 'Workload Relation', searchKey: 'pod', searchHint: 'Pod name or UID', fields: [
    { key: 'pod_name', title: 'Pod' }, { key: 'pod_namespace', title: 'Namespace' },
    { key: 'node_id', title: 'Node' }, { key: 'state', title: 'Status' },
    { key: 'live_proc_count', title: 'Processes' }, { key: 'activity_count', title: 'Activities' },
  ] },
  { id: 'processes', title: 'Processes', searchKey: 'comm', searchHint: 'Process name', fields: [
    { key: 'comm', title: 'Process' }, { key: 'host_pid', title: 'PID' },
    { key: 'pod_name', title: 'Pod' }, { key: 'lifecycle', title: 'Lifecycle' },
    { key: 'exe_path', title: 'Executable Path' },
  ] },
  { id: 'code', title: 'CFG', searchKey: 'name', searchHint: 'Function name', fields: [
    { key: 'name', title: 'Function' }, { key: 'module_path', title: 'Module' },
    { key: 'comm', title: 'Process' }, { key: 'start_addr', title: 'Address' },
    { key: 'outgoing_edge_count', title: 'Calls' }, { key: 'status', title: 'Status' },
  ] },
  { id: 'sockets', title: 'Network', searchKey: 'ip', searchHint: 'IP address', fields: [
    { key: 'protocol', title: 'Protocol' }, { key: 'src_ip', title: 'Source IP' },
    { key: 'src_port', title: 'Source port' }, { key: 'dst_ip', title: 'Destination IP' },
    { key: 'dst_port', title: 'Destination port' }, { key: 'state', title: 'State' },
  ] },
  { id: 'conntrack', title: 'Conntrack', searchKey: 'ip', searchHint: 'IP address', fields: [
    { key: 'protocol', title: 'Protocol' }, { key: 'orig_src_ip', title: 'Original source' },
    { key: 'orig_dst_ip', title: 'Original destination' }, { key: 'reply_src_ip', title: 'Reply source' },
    { key: 'translated', title: 'Translated' },
  ] },
  { id: 'indicators', title: 'Indicators', searchKey: 'value', searchHint: '지표 값', fields: [
    { key: 'indicator_kind', title: '종류' }, { key: 'indicator_value', title: '값' },
    { key: 'source_table', title: '출처' }, { key: 'node_id', title: 'Node' },
    { key: 'hash_coverage', title: '해시 범위' },
  ] },
  { id: 'activities', title: 'Provenance Graph', searchKey: 'subject', searchHint: '주체 이름 또는 ID', fields: [
    { key: 'subject_label', title: '주체' }, { key: 'verb', title: '행위' },
    { key: 'object_label', title: '대상' }, { key: 'temporal_state', title: '시점' },
    { key: 'certainty', title: '확실성' },
  ] },
];

const navigation = [
  { id: 'pods', title: 'Workload Relation', screen: 'workload', sections: ['pods', 'processes'] },
  { id: 'activities', title: 'Provenance Graph', screen: 'provenance', sections: ['activities'] },
  { id: 'code', title: 'CFG', screen: 'cfg', sections: ['code'] },
  { id: 'sockets', title: 'Network', screen: 'network', sections: ['sockets', 'conntrack'] },
  { id: 'indicators', title: 'Indicators', screen: 'indicators', sections: ['indicators'] },
];

const defaultPageSize = 20;
const apiRoot = '/api/v1/v13';

async function load<T>(url: string, signal?: AbortSignal): Promise<Envelope<T>> {
  const response = await fetch(url, { signal, cache: 'no-store' });
  const body = await response.json() as Envelope<T>;
  if (!response.ok) throw new Error(body.error?.message || `HTTP ${response.status}`);
  return body;
}

function cell(value: unknown, english = false): string {
  if (value == null || value === '') return 'N/A';
  if (typeof value === 'boolean') return english ? (value ? 'Yes' : 'No') : (value ? '예' : '아니요');
  if (Array.isArray(value)) return english ? String(value.length) : `${value.length}개`;
  if (typeof value === 'object') return english ? 'View details' : '상세 보기';
  return String(value);
}

function rowKey(row: Row, section: string): string {
  const key = section === 'pods' ? 'pod_uid'
    : section === 'processes' ? 'process_key'
    : section === 'code' ? 'unit_id'
    : section === 'sockets' ? 'sock_addr'
    : section === 'conntrack' ? 'ct_addr'
    : section === 'indicators' ? 'indicator_id' : 'activity_id';
  return `${cell(row.node_id)}:${cell(row.target_id)}:${cell(row[key])}`;
}

function Detail({ section, row, english, pending = false }: {
  section: string; row: Row | undefined; english: boolean; pending?: boolean;
}) {
  const [detail, setDetail] = useState<Row | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setDetail(null);
    setError('');
    if (pending || section !== 'code' || !row) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ node: String(row.node_id), target_id: String(row.target_id) });
    load<Row>(`${apiRoot}/code/${encodeURIComponent(String(row.unit_id))}?${params}`, controller.signal)
      .then(result => setDetail(result.data))
      .catch(cause => { if (!controller.signal.aborted) setError(String(cause)); });
    return () => controller.abort();
  }, [section, row, pending]);
  if (!row) return <div className="v13-empty">{english ? 'Select a row to view its details.' : '행을 선택하면 저장된 증거와 필드를 볼 수 있습니다.'}</div>;
  const title = section === 'processes'
    ? [row.comm, row.host_pid == null ? null : 'PID ' + cell(row.host_pid)].filter(Boolean).join(' / ')
    : row.pod_name ?? row.comm ?? row.name ?? row.indicator_value ?? row.subject_label ?? row.orig_src_ip ?? row.src_ip;
  return <div className="network-detail v13-detail-body" tabIndex={pending ? undefined : 0} aria-label={english ? 'Selected record details' : '선택한 기록 상세'}>
    {title != null && <h3 className="v13-detail-title">{cell(title)}</h3>}
    <dl className="facts">
      {Object.entries(row).map(([key, value]) => <div key={key}>
        <dt>{key}</dt><dd>{pending ? <SkeletonLine size="medium"/> : typeof value === 'object' && value !== null ?
          <pre className="live-field">{JSON.stringify(value, null, 2)}</pre> : cell(value, english)}</dd>
      </div>)}
    </dl>
    {section === 'code' && !pending && <section className="v13-code-detail">
            <a className="btn primary" href={href('cfg', { node: String(row.node_id), target_id: String(row.target_id), unit: String(row.unit_id) })}>View Control Flow Graph</a>
      <h3>Saved CFG and call relationships</h3>
      {error && <p role="alert">{error}</p>}
      {!detail && !error && <p>Loading function details…</p>}
      {detail && <>
        <p>Outgoing calls: {Array.isArray(detail.outgoing_edges) ? detail.outgoing_edges.length : 0},
          incoming calls: {Array.isArray(detail.incoming_edges) ? detail.incoming_edges.length : 0}</p>
        <pre>{JSON.stringify({ flow: detail.flow, outgoing_edges: detail.outgoing_edges, incoming_edges: detail.incoming_edges }, null, 2)}</pre>
      </>}
    </section>}
  </div>;
}

export default function V13Dashboard() {
  const { page: route, params: routeParams } = useRoute();
  const openWorkload = route === 'evidence';
  const priorDiff = route === 'network' && (routeParams.view === 'pod-diff' || routeParams.tab === 'pod-diff'
    || (routeParams.view === 'evidence' && routeParams.tab === 'diff'));
  const page = openWorkload ? 'workload' : priorDiff ? 'pod-diff' : route;
  const preventDrag = usePreventDrag(page === 'indicators');
  const params = openWorkload ? {} : routeParams;
  const workload = page === 'workload' || (page === 'pods' && params.view !== 'records');
  const memoryEvidence = workload && ['resources', 'execution', 'stacks'].includes(params.evidence || '');
  const aliases: Record<string, string> = { workload: 'pods', provenance: 'activities', cfg: 'code', network: 'sockets' };
  const collection = aliases[page] || page;
  const section = sections.find(item => item.id === collection) || sections[0];
  const podRecords = section.id === 'pods';
  const workloadRecords = podRecords || section.id === 'processes';
  const containerScoped = section.id === 'processes' && params.workload_scope === 'true';
  const containerId = containerScoped ? params.container_id : undefined;
  const initialSearch = (podRecords ? params.pod : params.ip) || '';
  const live = workload || ['cfg','network','provenance','activities','indicators','pod-diff'].includes(page);
  const { data: workloadSummary } = useApi<CaseSummary>(!live && workloadRecords ? '/case' : null);
  const networkRecords = section.id === 'sockets' || section.id === 'conntrack';
  const english = memoryEvidence || section.id === 'code' || networkRecords || page === 'indicators' || page === 'pod-diff' || section.id === 'activities'
    || (workload && !params.evidence) || (!live && workloadRecords);
  const language = english ? 'en' : 'ko';
  useEffect(() => {
    const original = document.documentElement.lang;
    document.documentElement.lang = language;
    return () => { document.documentElement.lang = original; };
  }, [language]);
  const pageSize = defaultPageSize;
  const activeNav = navigation.find(item => item.sections.includes(section.id)) || navigation[0];
  const sectionTabs = activeNav.sections.map(id => sections.find(item => item.id === id)!);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [caseId, setCaseId] = useState('');
  const [summaryError, setSummaryError] = useState('');
  const [node, setNode] = useState('');
  const [pod, setPod] = useState('');
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [pageNumber, setPageNumber] = useState(1);
  const [loadedPage, setLoadedPage] = useState<{ key: string; data: Page } | null>(null);
  const [rowsError, setRowsError] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const requestNode = containerScoped ? params.node : node;
  const requestPod = containerScoped ? params.pod : pod;

  useEffect(() => {
    const controller = new AbortController();
    load<Summary>(`${apiRoot}/summary`, controller.signal)
      .then(result => { setSummary(result.data); setCaseId(result.case_id); })
      .catch(cause => { if (!controller.signal.aborted) setSummaryError(String(cause)); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    setNode(params.node || ''); setPod(params.pod || ''); setDraft(initialSearch); setSearch(initialSearch); setPageNumber(1); setSelectedKey('');
  }, [section.id, params.node, params.pod, initialSearch, workload, containerScoped, containerId]);

  const { pid: routePid, target_id: routeTarget, port: routePort } = params;
  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (!networkRecords) {
      params.set('limit', String(pageSize));
      params.set('offset', String((pageNumber - 1) * pageSize));
    }
    if (requestNode) params.set('node', requestNode);
    if (requestPod && !podRecords && section.id !== 'conntrack') params.set('pod', requestPod);
    if (containerScoped) params.set('workload_scope', 'true');
    if (containerId) params.set('container_id', containerId);
    if (routePort && networkRecords) params.set('port', routePort);
    if (routePid && section.id === 'sockets') params.set('pid', routePid);
    if (routeTarget && section.id === 'code') params.set('target_id', routeTarget);
    if (search) params.set(section.searchKey, search);
    return params.toString();
  }, [requestNode, requestPod, pageNumber, pageSize, search, section.id, section.searchKey, routePid, routeTarget, routePort, networkRecords, podRecords, containerScoped, containerId]);
  const requestKey = section.id + '?' + query;
  const rows = loadedPage?.key === requestKey ? loadedPage.data : null;
  const { result: networkRows, firstPage } = useCollectionRead<Row>(!live && networkRecords ? `${apiRoot}/${requestKey}` : undefined);
  const items = networkRecords ? networkRows?.items : rows?.items;
  const recordsError = networkRecords ? networkRows?.error : rowsError;
  const recordTotal = networkRecords ? items?.length : rows?.total;
  const unfilteredCount = section.id === 'pods' ? summary?.total_pods : section.id === 'processes' ? summary?.total_processes
    : section.id === 'code' ? summary?.counts.code_units : summary?.counts[section.id];
  const hasKnownRecords = networkRecords ? !!firstPage?.length :
    pageNumber === 1 && new URLSearchParams(query).size === 2 && (unfilteredCount ?? 0) > 0;
  const recordsPending = !items && !recordsError;

  useEffect(() => {
    if (live) return;
    setLoadedPage(null); setRowsError(''); setSelectedKey('');
    if (networkRecords) return;
    const controller = new AbortController();
    load<Page>(`${apiRoot}/${section.id}?${query}`, controller.signal)
      .then(result => { if (!controller.signal.aborted) setLoadedPage({key: requestKey, data: result.data}); })
      .catch(cause => { if (!controller.signal.aborted) setRowsError(String(cause)); });
    return () => controller.abort();
  }, [section.id, query, live, networkRecords]);

  const selected = items?.find(row => rowKey(row, section.id) === selectedKey) ?? items?.[0];
  const previewRecord = selectedKey ? firstPage?.find(row => rowKey(row, section.id) === selectedKey) : firstPage?.[0];
  const totals = summary?.counts;
  const metrics: Metric[] = [
    [english ? 'Nodes' : '노드', summary?.total_nodes],
    ['Pod', workloadRecords ? workloadSummary?.counts.pods : summary?.total_pods],
    [english ? 'Processes' : '프로세스', summary?.total_processes], [english ? 'Functions' : '코드 함수', totals?.code_units],
    [english ? 'Sockets' : '소켓', totals?.sockets], ['지표', totals?.indicators], [english ? 'Activities' : '활동', summary?.total_activities],
  ];
  const metricOrder: Record<string, number[]> = {
    pods: [1, 2, 6], processes: [2, 1, 3], code: [3, 2, 1],
    sockets: [4, 0, 1], conntrack: [4, 0, 1],
    indicators: [5, 1, 2, 6], activities: [6, 2, 1],
  };
  const visibleMetrics: Metric[] = metricOrder[section.id].map(index => [metrics[index][0], metrics[index][1] ?? 'N/A']);
  const detailHeading = section.id === 'pods' ? 'Pod Details' : section.id === 'processes' ? 'Process Details'
    : section.id === 'code' ? 'Function Details' : section.id === 'indicators' ? '선택한 지표' : networkRecords ? section.title + ' details' : `${section.title} 상세`;
  // An automatically previewed first row must not change an unfiltered list's scope.
  const selectedPod = podRecords && (selectedKey || (search && recordTotal === 1)) ? selected : undefined;
  const processesScope = {
    node: requestNode || (typeof selectedPod?.node_id === 'string' ? selectedPod.node_id : undefined),
    pod: typeof selectedPod?.pod_uid === 'string' ? selectedPod.pod_uid : search,
  };
  const tabs = sectionTabs.length > 1 && <nav className="tabs network-tabs" aria-label={activeNav.title + (english ? ' views' : ' 화면')}>
    {networkRecords && <a href={href('network', {view:'evidence', tab:'overview',node:params.node,pod:params.pod,pid:params.pid})}>Evidence</a>}
    {sectionTabs.map(item => <a key={item.id} href={workloadRecords && section.id === item.id ? href(page, params) :
      href(item.id, item.id === 'processes' ? processesScope : item.id === 'pods'
        ? { node: requestNode, pod: requestPod, view: 'records' } : { node: params.node, pod: params.pod })}
      className={section.id === item.id ? 'active' : undefined} aria-current={section.id === item.id ? 'page' : undefined}>
      {item.id === 'pods' ? 'Pods' : item.id === 'sockets' ? 'Sockets' : item.title}
    </a>)}
  </nav>;
  return <div className={`app v13-app v13-${section.id}`} lang={english ? 'en' : undefined} {...preventDrag}>
    <a className="skip" href="#main" onClick={event => { event.preventDefault(); document.getElementById('main')?.focus(); }}>{english ? 'Skip to main content' : '본문으로 이동'}</a>
    <Sidebar current={page === 'pod-diff' ? page : activeNav.screen}
      language={english ? 'en' : 'ko'}/>
    <div className="workspace">
      <header className="topbar"><span>Dashboard</span>
        <CaseInfo caseId={caseId} summary={summary} english={english} failed={!!summaryError}/>
      </header>
      <main id="main" className={workload && !memoryEvidence ? undefined : 'record-row-styles'} tabIndex={-1}>
        {live ? <LiveScreen page={workload ? 'workload' : page} params={params} language={language}/> : <div className="network-screen live-screen">
        <Title end={tabs}>{section.title}</Title>
        <div className="network-body">
        {summaryError && <div className="v13-error" role="alert">{english ? 'Could not open the analysis results.' : '분석 결과를 열 수 없습니다.'} {summaryError}</div>}
        <Metrics items={visibleMetrics}/>

        <div className="network-evidence-grid">
          <section className="panel v13-list" aria-busy={recordsPending}>
            <header className="panel-head">
              <div><h2>{({ pods: 'Pod Observations', processes: 'Process List', activities: '활동 그래프', indicators: '관측 지표', sockets: 'Sockets', conntrack: 'Conntrack', code: 'Function Explorer' } as Record<string, string>)[section.id] || section.title + ' 목록'}</h2></div>
              <small>{recordTotal != null && (podRecords ? `${recordTotal} node ${recordTotal === 1 ? 'observation' : 'observations'}`
                : english ? `${recordTotal} ${recordTotal === 1 ? 'record' : 'records'}` : recordTotal + '개')}</small>
            </header>
            <div id="record-filters" className="filters v13-toolbar">
          <label>{english ? 'Node' : '노드'} <select value={requestNode || ''} disabled={containerScoped} onChange={event => { setNode(event.target.value); setPageNumber(1); }}>
            <option value="">{english ? 'All Nodes' : '전체 노드'}</option>{summary?.nodes.map(item => <option key={item.node_id} value={item.node_id}>{item.node_name || item.node_id}</option>)}
          </select></label>
          {!podRecords && section.id !== 'conntrack' && !containerScoped && <label>Pod <input value={pod} onChange={event => { setPod(event.target.value); setPageNumber(1); }} placeholder={english ? 'Name or UID' : '이름 또는 UID'}/></label>}
          {containerScoped && <>
            <span title={containerId}>{containerId ? 'Container ID ' + shortContainerId(containerId) : 'Unknown container'}</span>
            <a className="btn" href={href('processes',{node:params.node,pod:params.pod})}>Clear Container Filter</a>
          </>}
          <form onSubmit={event => { event.preventDefault(); setSearch(draft.trim()); setPageNumber(1); }}>
            <input aria-label={english ? 'Search' : '검색'} value={draft} onChange={event => setDraft(event.target.value)} placeholder={section.searchHint}/>
            <button className={'btn primary' + (networkRecords ? ' detail-action' : '')} type="submit">{english ? 'Search' : '검색'}</button>
            {search && <button className="btn" type="button" onClick={() => {
              const reset = podRecords ? '' : initialSearch;
              setDraft(reset); setSearch(reset); setPageNumber(1);
            }}>{english ? 'Reset' : '초기화'}</button>}
          </form>
            </div>
            {recordsError ? <div className="v13-error" role="alert">{english ? 'Could not load the records.' : '목록을 읽지 못했습니다.'} {recordsError}</div> : items?.length === 0 ?
              <div className="v13-empty">{english ? 'No matching records.' : '이 조건에 맞는 기록이 없습니다.'}</div> :
              <div className="network-records"><div className={networkRecords ? 'table-wrap v13-table-scroll network-scroll-list' : 'table-wrap v13-table-scroll'} tabIndex={networkRecords && !recordsPending ? 0 : undefined}
                role={networkRecords ? 'region' : undefined} aria-label={networkRecords ? 'Recorded network evidence' : undefined}><table className="network-record-table"><thead><tr>{section.fields.map(field => <th key={field.key}>{field.title}</th>)}</tr></thead>
                {items ? <tbody>{items.map((row, index) => <tr key={`${rowKey(row, section.id)}:${index}`}
                  className={selected === row ? 'network-selected' : ''}
                  tabIndex={0} onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedKey(rowKey(row, section.id)); }
                  }} onClick={() => setSelectedKey(rowKey(row, section.id))}>
                  {section.fields.map(field => <td key={field.key} title={cell(row[field.key], english)}>{cell(row[field.key], english)}</td>)}
                </tr>)}</tbody> : hasKnownRecords && <SkeletonTableRows columns={section.fields.length}
                  count={Math.min(5, networkRecords ? firstPage?.length ?? 0 : unfilteredCount ?? 0)}/>}</table>
                {recordsPending && <Pending label={english ? 'Loading records' : undefined}/>}
              </div></div>}
            {!networkRecords && rows && <Pager dragSelector=".table-wrap, .panel-head" page={pageNumber} size={pageSize} total={rows.total} onChange={setPageNumber}/>}
          </section>
          <section className="panel v13-detail" aria-busy={recordsPending}><header className="panel-head"><h2>{detailHeading}</h2></header>
            {recordsPending ? <><Pending label={english ? 'Loading record details' : undefined}/>
              {previewRecord && <Detail section={section.id} row={previewRecord} english={english} pending/>}</> :
              <Detail section={section.id} row={selected} english={english}/>}</section>
        </div>
        </div></div>}
      </main>
    </div>
  </div>;
}
