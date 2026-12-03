import { useEffect, useMemo, useState } from 'react';
import { Metrics, Pager, Title, href, useRoute, type Metric } from './ui';
import Sidebar from './Sidebar';
import { LoadingRows } from './Skeleton';
import { useCollection } from './useCollection';
import LiveScreen from './live/LiveScreen';
import './V13Dashboard.css';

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
type Field = { key: string; title: string };
type Section = {
  id: string;
  title: string;
  searchKey: string;
  searchHint: string;
  fields: Field[];
};

const sections: Section[] = [
  { id: 'pods', title: 'Workload Relation', searchKey: 'pod', searchHint: 'Pod 이름 또는 UID', fields: [
    { key: 'pod_name', title: 'Pod' }, { key: 'pod_namespace', title: 'Namespace' },
    { key: 'node_id', title: 'Node' }, { key: 'state', title: '상태' },
    { key: 'live_proc_count', title: '프로세스' }, { key: 'activity_count', title: '활동' },
  ] },
  { id: 'processes', title: 'Processes', searchKey: 'comm', searchHint: '프로세스 이름', fields: [
    { key: 'comm', title: '프로세스' }, { key: 'host_pid', title: 'PID' },
    { key: 'pod_name', title: 'Pod' }, { key: 'lifecycle', title: '생명주기' },
    { key: 'exe_path', title: '실행 경로' },
  ] },
  { id: 'code', title: 'CFG', searchKey: 'name', searchHint: '함수 이름', fields: [
    { key: 'name', title: '함수' }, { key: 'module_path', title: '모듈' },
    { key: 'comm', title: '프로세스' }, { key: 'start_addr', title: '주소' },
    { key: 'outgoing_edge_count', title: '호출' }, { key: 'status', title: '상태' },
  ] },
  { id: 'sockets', title: 'Network', searchKey: 'ip', searchHint: 'IP 주소', fields: [
    { key: 'protocol', title: '프로토콜' }, { key: 'src_ip', title: '출발 IP' },
    { key: 'src_port', title: '포트' }, { key: 'dst_ip', title: '도착 IP' },
    { key: 'dst_port', title: '포트' }, { key: 'state', title: '상태' },
  ] },
  { id: 'conntrack', title: 'Conntrack', searchKey: 'ip', searchHint: 'IP 주소', fields: [
    { key: 'protocol', title: '프로토콜' }, { key: 'orig_src_ip', title: '원본 출발' },
    { key: 'orig_dst_ip', title: '원본 도착' }, { key: 'reply_src_ip', title: '응답 출발' },
    { key: 'translated', title: '변환' },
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

function cell(value: unknown): string {
  if (value == null || value === '') return '—';
  if (typeof value === 'boolean') return value ? '예' : '아니요';
  if (Array.isArray(value)) return `${value.length}개`;
  if (typeof value === 'object') return '상세 보기';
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

function Detail({ section, row }: { section: string; row: Row | undefined }) {
  const [detail, setDetail] = useState<Row | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setDetail(null);
    setError('');
    if (section !== 'code' || !row) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ node: String(row.node_id), target_id: String(row.target_id) });
    load<Row>(`${apiRoot}/code/${encodeURIComponent(String(row.unit_id))}?${params}`, controller.signal)
      .then(result => setDetail(result.data))
      .catch(cause => { if (!controller.signal.aborted) setError(String(cause)); });
    return () => controller.abort();
  }, [section, row]);
  if (!row) return <div className="v13-empty">행을 선택하면 저장된 증거와 필드를 볼 수 있습니다.</div>;
  const title = row.pod_name ?? row.comm ?? row.name ?? row.indicator_value ?? row.subject_label ?? row.orig_src_ip ?? row.src_ip;
  return <div className="network-detail v13-detail-body" tabIndex={0} aria-label="선택한 기록 상세">
    {title != null && <h3 className="v13-detail-title">{cell(title)}</h3>}
    <dl className="facts">
      {Object.entries(row).map(([key, value]) => <div key={key}>
        <dt>{key}</dt><dd>{typeof value === 'object' && value !== null ?
          <pre className="live-field">{JSON.stringify(value, null, 2)}</pre> : cell(value)}</dd>
      </div>)}
    </dl>
    {section === 'code' && <section className="v13-code-detail">
            <a className="btn primary" href={href('cfg', { node: String(row.node_id), target_id: String(row.target_id), unit: String(row.unit_id) })}>함수 흐름 보기</a>
      <h3>저장된 CFG와 호출 관계</h3>
      {error && <p role="alert">{error}</p>}
      {!detail && !error && <p>함수 상세를 불러오는 중입니다.</p>}
      {detail && <>
        <p>나가는 호출 {Array.isArray(detail.outgoing_edges) ? detail.outgoing_edges.length : 0}개,
          들어오는 호출 {Array.isArray(detail.incoming_edges) ? detail.incoming_edges.length : 0}개</p>
        <pre>{JSON.stringify({ flow: detail.flow, outgoing_edges: detail.outgoing_edges, incoming_edges: detail.incoming_edges }, null, 2)}</pre>
      </>}
    </section>}
  </div>;
}

export default function V13Dashboard() {
  const { page, params } = useRoute();
  const workload = page === 'workload' || (page === 'pods' && params.view !== 'records');
  const aliases: Record<string, string> = { workload: 'pods', provenance: 'activities', cfg: 'code', network: 'sockets' };
  const collection = aliases[page] || page;
  const section = sections.find(item => item.id === collection) || sections[0];
  const live = workload || ['cfg','network','provenance','activities','indicators','evidence'].includes(page);
  const networkRecords = section.id === 'sockets' || section.id === 'conntrack';
  const pageSize = defaultPageSize;
  const activeNav = navigation.find(item => item.sections.includes(section.id)) || navigation[0];
  const sectionTabs = activeNav.sections.map(id => sections.find(item => item.id === id)!);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [caseId, setCaseId] = useState('분석 결과');
  const [summaryError, setSummaryError] = useState('');
  const [node, setNode] = useState('');
  const [pod, setPod] = useState('');
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [pageNumber, setPageNumber] = useState(1);
  const [loadedPage, setLoadedPage] = useState<{ key: string; data: Page } | null>(null);
  const [rowsError, setRowsError] = useState('');
  const [selectedKey, setSelectedKey] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    load<Summary>(`${apiRoot}/summary`, controller.signal)
      .then(result => { setSummary(result.data); setCaseId(result.case_id); })
      .catch(cause => { if (!controller.signal.aborted) setSummaryError(String(cause)); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    setNode(params.node || ''); setPod(params.pod || ''); setDraft(params.ip || ''); setSearch(params.ip || ''); setPageNumber(1); setSelectedKey(''); setLoadedPage(null);
  }, [section.id, params.node, params.pod, params.ip, workload]);

  const { pid: routePid, target_id: routeTarget, port: routePort } = params;
  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (!networkRecords) {
      params.set('limit', String(pageSize));
      params.set('offset', String((pageNumber - 1) * pageSize));
    }
    if (node) params.set('node', node);
    if (pod && section.id !== 'conntrack') params.set('pod', pod);
    if (routePort && networkRecords) params.set('port', routePort);
    if (routePid && section.id === 'sockets') params.set('pid', routePid);
    if (routeTarget && section.id === 'code') params.set('target_id', routeTarget);
    if (search) params.set(section.searchKey, search);
    return params.toString();
  }, [node, pod, pageNumber, pageSize, search, section.id, section.searchKey, routePid, routeTarget, routePort, networkRecords]);
  const requestKey = section.id + '?' + query;
  const rows = loadedPage?.key === requestKey ? loadedPage.data : null;
  const networkRows = useCollection<Row>(!live && networkRecords ? `${apiRoot}/${requestKey}` : undefined);
  const items = networkRecords ? networkRows?.items : rows?.items;
  const recordsError = networkRecords ? networkRows?.error : rowsError;
  const recordTotal = networkRecords ? items?.length : rows?.total;

  useEffect(() => {
    if (live) return;
    setLoadedPage(null); setRowsError(''); setSelectedKey('');
    if (networkRecords) return;
    const controller = new AbortController();
    load<Page>(`${apiRoot}/${section.id}?${query}`, controller.signal)
      .then(result => { if (controller.signal.aborted) return; setLoadedPage({key: requestKey, data: result.data}); setSelectedKey(result.data.items[0] ? rowKey(result.data.items[0], section.id) : ''); })
      .catch(cause => { if (!controller.signal.aborted) setRowsError(String(cause)); });
    return () => controller.abort();
  }, [section.id, query, live, page, networkRecords]);

  const selected = items?.find(row => rowKey(row, section.id) === selectedKey) ?? (networkRecords ? items?.[0] : undefined);
  const totals = summary?.counts;
  const metrics: Metric[] = [
    ['노드', summary?.total_nodes], ['Pod', summary?.total_pods],
    ['프로세스', summary?.total_processes], ['코드 함수', totals?.code_units],
    ['소켓', totals?.sockets], ['지표', totals?.indicators], ['활동', summary?.total_activities],
  ];
  const metricOrder: Record<string, number[]> = {
    pods: [1, 2, 6], processes: [2, 1, 3], code: [3, 2, 1],
    sockets: [4, 0, 1], conntrack: [4, 0, 1],
    indicators: [5, 1, 2, 6], activities: [6, 2, 1],
  };
  const visibleMetrics: Metric[] = metricOrder[section.id].map(index => [metrics[index][0], metrics[index][1] ?? '—']);
  const detailHeading = section.id === 'pods' ? 'Pod 상세' : section.id === 'processes' ? '프로세스 상세'
    : section.id === 'code' ? '함수 상세' : section.id === 'indicators' ? '선택한 지표' : `${section.title} 상세`;
  const tabs = sectionTabs.length > 1 && <nav className="tabs network-tabs" aria-label={activeNav.title + ' 화면'}>
    {networkRecords && <a href={href('network', {view:'evidence', tab:'overview',node:params.node,pod:params.pod,pid:params.pid})}>Evidence</a>}
    {sectionTabs.map(item => <a key={item.id} href={href(item.id, { node: params.node, pod: params.pod, view: item.id === 'pods' ? 'records' : undefined })}
      className={section.id === item.id ? 'active' : undefined} aria-current={section.id === item.id ? 'page' : undefined}>
      {item.id === 'pods' ? 'Pods' : item.id === 'sockets' ? 'Sockets' : item.title}
    </a>)}
  </nav>;
  return <div className={`app v13-app v13-${section.id}`}>
    <a className="skip" href="#main" onClick={event => { event.preventDefault(); document.getElementById('main')?.focus(); }}>본문으로 이동</a>
    <Sidebar current={page === 'evidence' ? 'evidence' : activeNav.screen} showEvidence/>
    <div className="workspace">
      <header className="topbar"><span>Dashboard</span>
        <details className="case-info"><summary className="case-id"><span aria-hidden="true">/  </span>{caseId}</summary>
          <div>{summary ? <><b>{summary.run_id}</b><span>스키마 {summary.schema_version}</span>
            <span>분석 상태 {summary.overall_status} / 뷰 {summary.view_state}</span></> : '분석 결과를 불러오는 중입니다.'}</div>
        </details>
      </header>
      <main id="main" tabIndex={-1}>
        {live ? <LiveScreen page={workload ? 'workload' : page} params={params}/> : <div className="network-screen live-screen">
        <Title end={tabs}>{section.title}</Title>
        <div className="network-body">
        {summaryError && <div className="v13-error" role="alert">분석 결과를 열 수 없습니다. {summaryError}</div>}
        <Metrics items={visibleMetrics}/>

        <div className="network-evidence-grid">
          <section className="panel v13-list">
            <header className="panel-head"><div><h2>{({ activities: '활동 그래프', indicators: '관측 지표', sockets: 'Sockets', conntrack: 'Conntrack', code: '함수 탐색' } as Record<string, string>)[section.id] || section.title + ' 목록'}</h2></div><small>{recordTotal != null ? recordTotal + '개' : ''}</small></header>
            <div id="record-filters" className="filters v13-toolbar">
          <label>노드 <select value={node} onChange={event => { setNode(event.target.value); setPageNumber(1); }}>
            <option value="">전체 노드</option>{summary?.nodes.map(item => <option key={item.node_id} value={item.node_id}>{item.node_name || item.node_id}</option>)}
          </select></label>
          {section.id !== 'conntrack' && <label>Pod <input value={pod} onChange={event => { setPod(event.target.value); setPageNumber(1); }} placeholder="이름 또는 UID"/></label>}
          <form onSubmit={event => { event.preventDefault(); setSearch(draft.trim()); setPageNumber(1); }}>
            <input aria-label="검색" value={draft} onChange={event => setDraft(event.target.value)} placeholder={section.searchHint}/>
            <button className="btn primary" type="submit">검색</button>
            {search && <button className="btn" type="button" onClick={() => { setDraft(params.ip || ''); setSearch(params.ip || ''); setPageNumber(1); }}>초기화</button>}
          </form>
            </div>
            {recordsError ? <div className="v13-error" role="alert">목록을 읽지 못했습니다. {recordsError}</div> : !items ?
              <LoadingRows/> : items.length === 0 ?
              <div className="v13-empty">이 조건에 맞는 기록이 없습니다.</div> :
              <div className="network-records"><div className={networkRecords ? 'table-wrap v13-table-scroll network-scroll-list' : 'table-wrap v13-table-scroll'} tabIndex={networkRecords ? 0 : undefined}
                role={networkRecords ? 'region' : undefined} aria-label={networkRecords ? '저장된 통신 기록' : undefined}><table className="network-record-table"><thead><tr>{section.fields.map(field => <th key={field.key}>{field.title}</th>)}</tr></thead>
                <tbody>{items.map((row, index) => <tr key={`${rowKey(row, section.id)}:${index}`}
                  className={selected === row ? 'network-selected' : ''}
                  tabIndex={0} onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedKey(rowKey(row, section.id)); }
                  }} onClick={() => setSelectedKey(rowKey(row, section.id))}>
                  {section.fields.map(field => <td key={field.key} title={cell(row[field.key])}>{cell(row[field.key])}</td>)}
                </tr>)}</tbody></table></div></div>}
            {!networkRecords && rows && <Pager dragSelector=".table-wrap, .panel-head" page={pageNumber} size={pageSize} total={rows.total} onChange={setPageNumber}/>}
          </section>
          <section className="panel v13-detail"><header className="panel-head"><h2>{detailHeading}</h2></header>
            <Detail section={section.id} row={selected}/></section>
        </div>
        </div></div>}
      </main>
    </div>
  </div>;
}
