import React, { useEffect, useMemo, useState } from 'react';
import { Activity, Boxes, Code2, Fingerprint, GitBranch, Network, Workflow } from 'lucide-react';
import { href, useRoute } from './ui';
import logo from './assets/shell/kkudrok.png';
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
  icon: React.ComponentType<{ size?: number }>;
  searchKey: string;
  searchHint: string;
  fields: Field[];
};

const sections: Section[] = [
  { id: 'pods', title: 'Workload', icon: Boxes, searchKey: 'pod', searchHint: 'Pod 이름 또는 UID', fields: [
    { key: 'pod_name', title: 'Pod' }, { key: 'pod_namespace', title: 'Namespace' },
    { key: 'node_id', title: 'Node' }, { key: 'state', title: '상태' },
    { key: 'live_proc_count', title: '프로세스' }, { key: 'activity_count', title: '활동' },
  ] },
  { id: 'processes', title: 'Processes', icon: Workflow, searchKey: 'comm', searchHint: '프로세스 이름', fields: [
    { key: 'comm', title: '프로세스' }, { key: 'host_pid', title: 'PID' },
    { key: 'pod_name', title: 'Pod' }, { key: 'lifecycle', title: '생명주기' },
    { key: 'exe_path', title: '실행 경로' },
  ] },
  { id: 'code', title: 'CFG', icon: Code2, searchKey: 'name', searchHint: '함수 이름', fields: [
    { key: 'name', title: '함수' }, { key: 'module_path', title: '모듈' },
    { key: 'comm', title: '프로세스' }, { key: 'start_addr', title: '주소' },
    { key: 'outgoing_edge_count', title: '호출' }, { key: 'status', title: '상태' },
  ] },
  { id: 'sockets', title: 'Sockets', icon: Network, searchKey: 'ip', searchHint: 'IP 주소', fields: [
    { key: 'protocol', title: '프로토콜' }, { key: 'src_ip', title: '출발 IP' },
    { key: 'src_port', title: '포트' }, { key: 'dst_ip', title: '도착 IP' },
    { key: 'dst_port', title: '포트' }, { key: 'state', title: '상태' },
  ] },
  { id: 'conntrack', title: 'Conntrack', icon: GitBranch, searchKey: 'ip', searchHint: 'IP 주소', fields: [
    { key: 'protocol', title: '프로토콜' }, { key: 'orig_src_ip', title: '원본 출발' },
    { key: 'orig_dst_ip', title: '원본 도착' }, { key: 'reply_src_ip', title: '응답 출발' },
    { key: 'translated', title: '변환' },
  ] },
  { id: 'indicators', title: 'Indicators', icon: Fingerprint, searchKey: 'value', searchHint: '지표 값', fields: [
    { key: 'indicator_kind', title: '종류' }, { key: 'indicator_value', title: '값' },
    { key: 'source_table', title: '출처' }, { key: 'node_id', title: 'Node' },
    { key: 'hash_coverage', title: '해시 범위' },
  ] },
  { id: 'activities', title: 'Activities', icon: Activity, searchKey: 'subject', searchHint: '주체 이름 또는 ID', fields: [
    { key: 'subject_label', title: '주체' }, { key: 'verb', title: '행위' },
    { key: 'object_label', title: '대상' }, { key: 'temporal_state', title: '시점' },
    { key: 'certainty', title: '확실성' },
  ] },
];

const pageSize = 20;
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
  return <div className="v13-detail-body">
    <dl>
      {Object.entries(row).map(([key, value]) => <div key={key}>
        <dt>{key}</dt><dd>{typeof value === 'object' && value !== null ?
          <pre>{JSON.stringify(value, null, 2)}</pre> : cell(value)}</dd>
      </div>)}
    </dl>
    {section === 'code' && <section className="v13-code-detail">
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
  const { page } = useRoute();
  const section = sections.find(item => item.id === page) || sections[0];
  const [summary, setSummary] = useState<Summary | null>(null);
  const [caseId, setCaseId] = useState('분석 결과');
  const [summaryError, setSummaryError] = useState('');
  const [node, setNode] = useState('');
  const [pod, setPod] = useState('');
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [pageNumber, setPageNumber] = useState(1);
  const [rows, setRows] = useState<Page | null>(null);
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
    setDraft(''); setSearch(''); setPageNumber(1); setSelectedKey(''); setRows(null);
  }, [section.id]);

  const query = useMemo(() => {
    const params = new URLSearchParams({ limit: String(pageSize), offset: String((pageNumber - 1) * pageSize) });
    if (node) params.set('node', node);
    if (pod && section.id !== 'conntrack') params.set('pod', pod);
    if (search) params.set(section.searchKey, search);
    return params.toString();
  }, [node, pod, pageNumber, search, section.id, section.searchKey]);

  useEffect(() => {
    const controller = new AbortController();
    setRows(null); setRowsError(''); setSelectedKey('');
    load<Page>(`${apiRoot}/${section.id}?${query}`, controller.signal)
      .then(result => { setRows(result.data); setSelectedKey(result.data.items[0] ? rowKey(result.data.items[0], section.id) : ''); })
      .catch(cause => { if (!controller.signal.aborted) setRowsError(String(cause)); });
    return () => controller.abort();
  }, [section.id, query]);

  const selected = rows?.items.find(row => rowKey(row, section.id) === selectedKey);
  const totals = summary?.counts;
  const metrics = [
    ['노드', summary?.total_nodes], ['Pod', summary?.total_pods],
    ['프로세스', summary?.total_processes], ['코드 함수', totals?.code_units],
    ['소켓', totals?.sockets], ['지표', totals?.indicators], ['활동', summary?.total_activities],
  ];
  return <div className="app v13-app">
    <a className="skip" href="#main">본문으로 이동</a>
    <aside className="sidebar">
      <a className="brand" href={href('pods')} aria-label="KKudroK 홈"><img src={logo} alt="" width="48" height="48"/><strong>KKudroK</strong></a>
      <nav className="main-nav" aria-label="주 탐색">
        {sections.map(item => <a key={item.id} className="nav-item" href={href(item.id)}
          aria-current={item.id === section.id ? 'page' : undefined}><item.icon size={20}/><span>{item.title}</span></a>)}
      </nav>
    </aside>
    <div className="workspace">
      <header className="topbar"><span>Dashboard</span><span className="case-id">/ {caseId}</span></header>
      <main id="main" tabIndex={-1}>
        <div className="v13-heading"><div><h1>{section.title}</h1><p>러드럭 스키마 {summary?.schema_version ?? 13} 분석 결과</p></div>
          <span className="v13-run">{summary?.run_id || '결과를 불러오는 중'}</span></div>
        {summaryError && <div className="v13-error" role="alert">분석 결과를 열 수 없습니다. {summaryError}</div>}
        {summary && <>
          <div className="v13-metrics">{metrics.map(([label, value]) => <div className="metric" key={label}><span>{label}</span><strong>{value ?? '—'}</strong></div>)}</div>
          <div className="v13-scope">분석 상태: {summary.overall_status} / 뷰: {summary.view_state}</div>
        </>}
        <div className="v13-toolbar">
          <label>노드 <select value={node} onChange={event => { setNode(event.target.value); setPageNumber(1); }}>
            <option value="">전체 노드</option>{summary?.nodes.map(item => <option key={item.node_id} value={item.node_id}>{item.node_name || item.node_id}</option>)}
          </select></label>
          {section.id !== 'conntrack' && <label>Pod <input value={pod} onChange={event => { setPod(event.target.value); setPageNumber(1); }} placeholder="이름 또는 UID"/></label>}
          <form onSubmit={event => { event.preventDefault(); setSearch(draft.trim()); setPageNumber(1); }}>
            <input aria-label="검색" value={draft} onChange={event => setDraft(event.target.value)} placeholder={section.searchHint}/>
            <button type="submit">검색</button>
            {search && <button type="button" onClick={() => { setDraft(''); setSearch(''); setPageNumber(1); }}>초기화</button>}
          </form>
        </div>
        <div className="v13-grid">
          <section className="panel v13-list">
            <header className="panel-head"><div><h2>{section.title} 목록</h2><small>저장된 분석 결과를 그대로 조회합니다.</small></div><strong>{rows?.total ?? '—'}건</strong></header>
            {rowsError ? <div className="v13-error" role="alert">목록을 읽지 못했습니다. {rowsError}</div> : !rows ?
              <div className="v13-empty">목록을 불러오는 중입니다.</div> : rows.items.length === 0 ?
              <div className="v13-empty">이 조건에 맞는 기록이 없습니다.</div> :
              <div className="v13-table-scroll"><table><thead><tr>{section.fields.map(field => <th key={field.key}>{field.title}</th>)}</tr></thead>
                <tbody>{rows.items.map((row, index) => <tr key={`${rowKey(row, section.id)}:${index}`}
                  className={selectedKey === rowKey(row, section.id) ? 'selected' : ''}
                  onClick={() => setSelectedKey(rowKey(row, section.id))}>
                  {section.fields.map(field => <td key={field.key} title={cell(row[field.key])}>{cell(row[field.key])}</td>)}
                </tr>)}</tbody></table></div>}
            <footer className="v13-pager"><span>{rows ? `${rows.offset + (rows.items.length ? 1 : 0)}–${rows.offset + rows.items.length} / ${rows.total}` : '—'}</span>
              <div><button disabled={pageNumber === 1} onClick={() => setPageNumber(value => value - 1)}>이전</button>
                <span>{pageNumber}쪽</span><button disabled={!rows?.has_more} onClick={() => setPageNumber(value => value + 1)}>다음</button></div></footer>
          </section>
          <section className="panel v13-detail"><header className="panel-head"><div><h2>상세 정보</h2><small>선택한 행의 원본 필드와 증거</small></div></header>
            <Detail section={section.id} row={selected}/></section>
        </div>
      </main>
    </div>
  </div>;
}
