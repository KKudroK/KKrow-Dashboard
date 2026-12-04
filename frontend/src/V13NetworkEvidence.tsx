import { useLayoutEffect, useMemo, useRef } from 'react';
import { Empty, Facts, Metrics, Pager, PanelHead, Title, href } from './ui';
import { useCollection } from './useCollection';
import NetworkEvidenceOverview, { DataSource, MiniBars, evidenceSections, type Bar } from './NetworkEvidenceOverview';
import { LoadingRows } from './Skeleton';
import FilterMenu from './FilterMenu';
import V13PodDiff from './V13PodDiff';
import type { RouteParams, UrlParams } from './routeTypes';
import { apiUrl, bytes, endpoint, externalConntrack, evidenceLink, evidenceTab, field, isTcp, isUnix, matchesPeer, networkFilters, separateSocketGroup, queueBytes, rowKey, shown, socketOwnerLabels, socketScope, tables, useNetworkRead, type InternalSocketEvidence, type QueueField, type Row, type Table } from './networkEvidenceV13';

type Page = { total: number; items: Row[] };

const queueMetrics = [
  ['unread', '수신 미열람', '미열람'], ['unsent', '미송신', '미송신'], ['unacked', 'ACK 미수신', '미확인']
] as const satisfies readonly (readonly [QueueField, string, string])[];
const queueColumns = [
  ['소켓 / FD', 'queueSocket'], ['로컬 포트', 'src_port'], ...queueMetrics.map(([key, , label]) => [label, key] as const)
] as const;
const sessionColumns = [['Pod', 'sessionPod'], ['근거 소스', 'source_kind'], ['프로토콜', 'protocol'], ['크기', 'byteSize']] as const;
const timewaitColumns = [['로컬 주소', 'local'], ['상대 주소', 'peer'], ['TIME_WAIT', 'sock_addr']] as const;
const externalColumns = [['로컬 주소', 'local'], ['상대 주소', 'peer'], ['소켓', 'sock_addr']] as const;
const tcpColumns = [['로컬 주소', 'local'], ['상대 주소', 'peer'], ['소유 프로세스 / FD', 'owner'], ['상태', 'state']] as const;

function evidenceCell(row: Row, key: string) {
  if (key === 'sessionPod') return String(row.pod_name || row.pod_uid || 'Pod 미확인');
  if (key === 'byteSize') return bytes(typeof row.byte_length === 'number' ? row.byte_length : undefined);
  if (key !== 'queueSocket') return field(row, key);
  const fds = [...new Set((Array.isArray(row.owners) ? row.owners : [])
    .map(owner => owner.fd).filter((fd): fd is number => typeof fd === 'number'))].join(', ');
  return field(row, 'sock_addr') + (fds ? ' / FD ' + fds : '');
}

function SocketOwners({ row, preview = false }: { row: Row; preview?: boolean }) {
  const owners = socketOwnerLabels(row);
  if (!owners.length) return <span className="muted">소유 기록 없음</span>;
  if (preview) return <span className="network-owner-preview" title={owners.join('\n')}>
    <span>{owners[0]}</span>
    {owners.length > 1 && <small>외 {owners.length - 1}건</small>}
  </span>;
  return <ul className="network-socket-owners">{owners.map((owner, index) => <li key={index}>{owner}</li>)}</ul>;
}
type Props = { params: UrlParams; sockets: readonly Row[]; unmatched: Row[]; addresses: ReadonlySet<string>; internal: InternalSocketEvidence; connectionRows: readonly Row[]; caseId: string; nodes: {node_id: string; node_name: string}[]; scopeLabel?: string; emptySocketsLabel?: string; diffPodName?: string };
const size = 8;
const socketGroups = [['socket', 'TCP 소켓'], ['timewait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['external', '외부 후보']];
const unixGroups = [['sockets', 'Unix 소켓'], ['calls', '복원된 호출'], ['runtime', '런타임 CRI 기록']];
const sessionGroups = [['http', 'HTTP'], ['tls', 'TLS'], ['all', '전체 세션']];
const diffGroups = [['diff', 'Pod 차이'], ['relations', 'Pod 통신 관계']];
const emptyRows: Row[] = [];
const clearEvidenceScope = { pid: null, process_id: null, pod: null, pod_uid: null, workload_pod: null, peerIp: null, peerPort: null, queue_socket: null };
const percentFormat = new Intl.NumberFormat('ko-KR', { style: 'percent', maximumFractionDigits: 1 });

function sessionProtocolTotals(rows: Row[]) {
  let http = 0, tls = 0, wire = 0;
  for (const row of rows) {
    const protocol = String(row.protocol || '').toLowerCase();
    if (protocol.includes('http')) http++;
    if (protocol.includes('tls')) tls++;
    if (protocol === 'wire_payload') wire++;
  }
  return { http, tls, wire };
}

function SessionAddressSummary({ rows }: { rows: readonly Row[] }) {
  const total = rows.length;
  const withAddress = rows.filter(row => [row.local_endpoint, row.remote_endpoint]
    .some(endpoint => typeof endpoint === 'string' && endpoint.trim() !== '')).length;
  const displayCount = (count: number) => {
    const countLabel = count.toLocaleString('ko-KR') + '건';
    return total ? countLabel + ' (' + percentFormat.format(count / total) + ')' : countLabel;
  };
  return <section className="network-session-address-summary" aria-label="선택한 기록의 주소 분포">
    <p>선택한 기록 <strong>{total.toLocaleString('ko-KR')}건</strong></p>
    <MiniBars max={Math.max(1, total)} items={[
      ['주소 기록 있음', withAddress, displayCount(withAddress)],
      ['주소 기록 없음', total - withAddress, displayCount(total - withAddress)],
    ]}/>
  </section>;
}

function SourceRecords({ row, tab }: { row: Row; tab: string }) {
  const attached = tab === 'queues' ? 'socket_skb' : 'control_socket';
  const buffers = useCollection<Row>(apiUrl('buffers', { node: String(row.node_id), kind: attached }));
  const calls = useCollection<Row>(tab === 'unix' ? apiUrl('sessions', { node: String(row.node_id), kind: 'control_socket_call' }) : undefined);
  const matched = (records?: Row[]) => records?.filter(item => item.node_id === row.node_id && item.sock_addr != null && item.sock_addr === row.sock_addr);
  const data = matched(buffers?.items);
  const decoded = matched(calls?.items);
  return <div className="network-linked-data">
    {tab === 'unix' && <><h4>이 소켓에서 복원된 호출</h4>
      {calls?.error ? <p role="alert">{calls.error}</p> : !decoded ? <LoadingRows/> : !decoded.length ? <small>연결된 호출 기록이 없습니다.</small> :
        decoded.map(call => <details key={String(call.session_id)}><summary>{shown(call.method || call.session_id)}</summary>
          <pre>{JSON.stringify(call, null, 2)}</pre></details>)}</>}
    <h4>{tab === 'queues' ? '복원된 큐 버퍼' : '복원된 Unix 버퍼'}</h4>
    {buffers?.error ? <p role="alert">{buffers.error}</p> : !data ? <LoadingRows/> : !data.length ? <small>소켓 주소에 연결된 버퍼 기록이 없습니다.</small> :
      data.map(buffer => <details key={String(buffer.buffer_id)}><summary>{shown(buffer.direction)} / {shown(buffer.byte_length)} B</summary>
        <pre>{JSON.stringify(buffer, null, 2)}</pre></details>)}
  </div>;
}

function Details({ row, table, tab, scope, sockets, params }: {
  row: Row; table: Table; tab: string; scope: RouteParams; sockets: readonly Row[]; params: UrlParams;
}) {
  const socket = row.sock_addr != null ? sockets.find(item => row.node_id === item.node_id && item.sock_addr === row.sock_addr) : undefined;
  const socketDetail = table === tables.sockets || table === tables.unix;
  const unixDetail = table === tables.unix || (table === tables.sockets && isUnix(row));
  const unixPeer = unixDetail && row.peer_sk_addr ? sockets.find(item => row.node_id === item.node_id && item.sock_addr === row.peer_sk_addr && isUnix(item)) : undefined;
  const fields = unixDetail ? tables.unix.fields : table.fields;
  const record = shown(row[table.id]);
  const title = table === tables.queues ? 'Socket ' + evidenceCell(row, 'queueSocket')
    : table === tables.diff ? field(row, 'workload_stem') : table === tables.arp ? field(row, 'ip_addr')
    : table === tables.sessions ? evidenceCell(row, 'sessionPod')
    : table === tables.calls ? shown(row.method || row.host_header || row.protocol)
    : table === tables.references ? '소켓 참조 ' + record
    : table === tables.conntrack ? 'Conntrack ' + record
    : unixDetail ? 'Unix 소켓 ' + record
    : table === tables.sockets ? (row.is_timewait ? 'TIME_WAIT ' : 'Socket ') + record
    : record;
  const subtitle = table === tables.queues ? field(row, 'local') + ' → ' + field(row, 'peer')
    : table === tables.sessions ? record : shown(row.node_id || row.baseline_node_id || row.src_node_id);
  return <div className={tab === 'sessions' ? 'network-detail network-session-detail' : 'network-detail'} tabIndex={0} aria-label={table.detail}>
    <h3>{title}</h3><p className="mono">{subtitle}</p>
    <Facts items={fields.map(([label, key]) => [label, socketDetail && key === 'owner' ? <SocketOwners row={row}/> : field(row, key)])}/>
    {(table === tables.sessions || table === tables.calls) && row.preview_text != null &&
      <><h4>복원된 내용</h4><pre className="live-field">{String(row.preview_text)}</pre></>}
    {(table === tables.diff || table === tables.relations) && <><h4>비교 근거</h4>
      <pre className="live-field">{JSON.stringify(row.detail_json ?? row.basis, null, 2)}</pre></>}
    {(tab === 'queues' || unixDetail) && <SourceRecords row={row} tab={unixDetail ? 'unix' : tab}/>}
    <details className="network-control-evidence"><summary className="btn">저장된 필드 보기</summary><pre className="live-field">{JSON.stringify(row, null, 2)}</pre></details>
    <div className="network-detail-actions">
      {(table === tables.sessions || table === tables.calls) && row.process_key != null && row.pod_uid != null &&
        <a className="btn" href={href('workload',{node:String(row.node_id),pod:JSON.stringify([row.node_id,row.pod_uid]),process:String(row.process_key)})}>소유 프로세스 보기</a>}
      {unixPeer && <a className="btn" href={evidenceLink('unix',scope,{row:rowKey(unixPeer,tables.unix)})}>상대 Unix 소켓 보기</a>}
      {table === tables.sockets && isTcp(row) && !row.is_timewait && <a className="btn primary" href={evidenceLink('queues', scope, {
        queue_socket: rowKey(row, tables.queues), queue_kind: params.kind, queue_scope: params.scope, queue_group: params.socket_group
      })}>TCP 큐 보기</a>}
      {socket && table !== tables.sockets && table !== tables.unix && <a className="btn primary" href={evidenceLink('sockets', scope, {
        kind: params.queue_kind || 'all-sockets', scope: params.queue_scope, socket_group: params.queue_group,
        row: rowKey(socket, tables.sockets)
      })}>{tab === 'queues' ? '소켓 보기' : '연결된 소켓 보기'}</a>}
      {row.target_id != null && <a className="btn" href={href('cfg', {node: String(row.node_id), target_id: String(row.target_id)})}>함수 흐름 보기</a>}
      {table === tables.diff && <a className="btn" href={evidenceLink('diff', {node: String(row.candidate_node_id), pod: String(row.candidate_pod_uid)}, {group: 'relations'})}>비교 Pod의 통신 관계</a>}
    </div>
  </div>;
}

export default function V13NetworkEvidence({ params, sockets, unmatched, addresses, internal, connectionRows, caseId, nodes, scopeLabel, emptySocketsLabel, diffPodName }: Props) {
  const tab = evidenceTab(params);
  const queryScope = networkFilters(params);
  const scope = { ...queryScope, workload_pod: params.workload_pod };
  const group = params.group || (tab === 'sessions' ? 'http' : tab === 'unix' ? 'sockets' : 'diff');
  const kind = params.kind || 'socket';
  const socketFilter = params.scope || (kind === 'external' ? 'external_candidate' : undefined);
  const peer = params.peerIp;
  const peerScope = { ...scope, peerIp: peer, peerPort: params.peerPort };
  const sockTable = tab === 'sockets';
  const queueSocket = tab === 'queues' && params.queue_socket?.startsWith('[') ? params.queue_socket : undefined;
  const isCtx = sockTable && kind === 'conntrack';
  // Conntrack and ARP have node ownership only in the saved records.
  const nodeEvidenceInScope = !scope.pod && !scope.pid;
  const needsNodeScope = (isCtx || tab === 'arp') && !nodeEvidenceInScope;
  const externalCt = isCtx && params.scope === 'external_candidate';
  const isRef = sockTable && kind === 'socket_reference';
  const isCalls = tab === 'unix' && group !== 'sockets';
  const isRelations = tab === 'diff' && group === 'relations';
  const scrollRecords = sockTable || tab === 'queues' || tab === 'arp' || (tab === 'unix' && !isCalls);
  const tableWrap = useRef<HTMLDivElement>(null);
  const table: Table = tab === 'queues' ? tables.queues : tab === 'arp' ? tables.arp :
    tab === 'diff' ? isRelations ? tables.relations : tables.diff : tab === 'sessions' ? tables.sessions :
    tab === 'unix' ? isCalls ? tables.calls : tables.unix : isCtx ? tables.conntrack : isRef ? tables.references : tables.sockets;
  const collection = isCalls ? 'sessions' : isRelations ? 'peer-relations' : undefined;
  const pageParam = Math.max(1, Math.floor(Number(params.page) || 1));
  const query: RouteParams = { node: scope.node, limit: size, offset: (pageParam - 1) * size };
  if (isCalls || tab === 'diff') query.pod = scope.pod;
  if (isCalls) query.pid = scope.pid;
  if (isCalls) query.kind = group === 'runtime' ? 'go_cri_object' : 'control_socket_call';
  if (tab === 'diff' && !isRelations && params.stem) query.name = params.stem;
  const paged = useNetworkRead<Page>(collection ? apiUrl(collection, query) : undefined);
  const sessions = useCollection<Row>(tab === 'sessions' ? apiUrl('sessions',{...queryScope,kind:params.source,value:params.search}) : undefined);
  const protocolTotals = useMemo(() => sessions?.items && sessionProtocolTotals(sessions.items), [sessions]);
  const arp = useCollection<Row>(tab === 'arp' && nodeEvidenceInScope ? apiUrl('neighbors', {node: scope.node}) : undefined);
  const needsFilteredConntrack = nodeEvidenceInScope && isCtx && Boolean(params.ip || params.port);
  const filteredConntrack = useCollection<Row>(needsFilteredConntrack ? apiUrl('conntrack', {node: scope.node, ip:params.ip, port:params.port}) : undefined);
  const ctRows = !nodeEvidenceInScope ? emptyRows : needsFilteredConntrack ? filteredConntrack?.items || emptyRows : connectionRows;
  const isOverview = tab === 'overview';
  const neighbors = useNetworkRead<Page>(isOverview && nodeEvidenceInScope ? apiUrl('neighbors', { node: scope.node, limit: 1 }) : undefined);
  const localRows = useMemo(() => {
    if (collection || isOverview || tab === 'diff') return emptyRows;
    if (isRef) return unmatched;
    if (tab === 'sessions') {
      const records = sessions?.items || emptyRows;
      if (group === 'all') return records;
      return records.filter(row => String(row.protocol).toLowerCase().includes(group));
    }
    if (tab === 'arp') return arp?.items || emptyRows;
    if (externalCt) return ctRows.filter(row => externalConntrack(row,addresses));
    if (isCtx) return ctRows;
    return sockets.filter(s => {
      if (!matchesPeer(s, peer, params.peerPort)) return false;
      if (params.socket_group) return separateSocketGroup(s) === params.socket_group;
      if (socketFilter && (separateSocketGroup(s) || socketScope(s, addresses, internal) !== socketFilter)) return false;
      if (tab === 'queues') return isTcp(s) && !s.is_timewait && (!queueSocket || rowKey(s, tables.queues) === queueSocket);
      if (tab === 'unix') return isUnix(s);
      if (kind === 'timewait') return s.is_timewait;
      if (kind === 'external') return socketFilter === 'external_candidate';
      return kind === 'all-sockets' || (isTcp(s) && !s.is_timewait);
    });
  }, [isCtx, sockets, unmatched, sessions, group, arp, ctRows, externalCt, tab, kind, collection, isRef, isOverview, addresses, internal, peer, params.peerPort, socketFilter, params.socket_group, queueSocket]);
  const requested = params.row;
  const index = requested && !collection ? localRows.findIndex(row => rowKey(row, table) === requested) : -1;
  const page = collection ? pageParam : Math.min(index >= 0 ? Math.floor(index / size) + 1 : pageParam, Math.max(1, Math.ceil(localRows.length / size)));
  const rows = collection ? paged?.data?.items || emptyRows : scrollRecords ? localRows : localRows.slice((page - 1) * size, page * size);
  const total = collection ? paged?.data?.total : localRows.length;
  const loading = collection ? !paged : (tab === 'sessions' && !sessions) || (nodeEvidenceInScope && tab === 'arp' && !arp) || (needsFilteredConntrack && !filteredConntrack);
  const error = paged?.error || sessions?.error || arp?.error || filteredConntrack?.error;
  const selected = requested ? rows.find(r => rowKey(r, table) === requested) : rows[0];
  const scrollIndex = scrollRecords ? requested ? index : page > 1 ? (page - 1) * size : -1 : -1;
  useLayoutEffect(() => {
    const wrap = tableWrap.current;
    const table = wrap?.querySelector('table');
    const row = scrollIndex < 0 ? undefined : table?.tBodies[0]?.rows[scrollIndex];
    if (!wrap || !row) return;
    const viewport = wrap.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    const top = viewport.top + (table?.tHead?.getBoundingClientRect().height ?? 0);
    const zoom = wrap.currentCSSZoom || 1;
    if (bounds.top < top) wrap.scrollTop -= (top - bounds.top) / zoom;
    else if (bounds.bottom > viewport.bottom) wrap.scrollTop += (bounds.bottom - viewport.bottom) / zoom;
  }, [rows, scrollIndex]);
  const edit = (change: RouteParams) => href('network', { ...params, row: null, page: null, ...change });
  const stats = sockets.filter(s => isTcp(s) && !s.is_timewait);
  const states: Record<string, number> = {};
  for (const s of stats) { const state = shown(s.state); states[state] = (states[state] || 0) + 1; }
  const navLink = (section: string) => {
    if (!peer || !['overview','sockets','queues'].includes(section)) return evidenceLink(section,scope);
    return evidenceLink(section,peerScope,section === 'sockets' ? {kind:'all-sockets'} : {});
  };
  const queueTotals = (key: QueueField) => {
    const values = localRows.map(row => queueBytes(row, key)).filter((n): n is number => n != null);
    return values.length ? values.reduce((sum, n) => sum + n, 0) : undefined;
  };
  const queueBars: Bar[] = tab === 'queues' ? queueMetrics.map(([key, label]) => {
    const total = queueTotals(key);
    return [label, total ?? 0, bytes(total)];
  }) : [];
  const columns = tab === 'queues' ? queueColumns : tab === 'sessions' ? sessionColumns
    : sockTable && kind === 'timewait' ? timewaitColumns : sockTable && kind === 'external' ? externalColumns
    : sockTable && kind === 'socket' ? tcpColumns : table.columns;
  const tableLayout = tab === 'queues' ? ' network-queue-table'
    : columns === tcpColumns ? ' network-tcp-table' : table === tables.unix ? ' network-unix-table' : '';
  const title = sockTable && !isRef && params.scope === 'unknown' ? '상대 IP 미복원 소켓'
    : externalCt ? '외부 후보 conntrack' : sockTable && kind === 'external' ? '외부 후보 소켓'
    : sockTable && isCtx ? 'Socket Records' : table.title;
  const options = sockTable && !isRef ? socketGroups : tab === 'unix' ? unixGroups : tab === 'diff' ? diffGroups : tab === 'sessions' ? sessionGroups : [];
  const arpBars: Bar[] = tab === 'arp' ? ['REACHABLE', 'STALE', 'PERMANENT'].map(state => [state, localRows.filter(r => r.state === state).length]) : [];
  const unix = tab === 'unix' ? sockets.filter(isUnix) : emptyRows;
  const unixPeers = new Map(unix.map(s => [rowKey(s,tables.unix),s]));
  const linkedUnix = unix.filter(s => s.peer_sk_addr);
  const pairedUnix = linkedUnix.filter(s => unixPeers.get(JSON.stringify([s.node_id,s.peer_sk_addr]))?.peer_sk_addr === s.sock_addr).length;
  function categoryHref(id: string) {
    const changes: RouteParams = { kind: id, scope: id === 'external' ? 'external_candidate' : externalCt || kind === 'external' ? null : params.scope, socket_group: null };
    if (id === 'conntrack') Object.assign(changes, {peerIp:null, peerPort:null});
    return edit(changes);
  }
  const filters = <>
    <FilterMenu name="노드" allLabel="전체 노드" selected={scope.node} options={nodes.map(n => ({id:n.node_id, name:n.node_name || n.node_id}))}
      onChange={node => { location.hash = edit({...clearEvidenceScope, node}); }}/>
    {params.scope && <a className="btn" href={edit({scope:null, queue_socket:null})}>통신 범위 해제</a>}
    {params.socket_group && <a className="btn" href={edit({socket_group:null, queue_socket:null})}>소켓 유형 해제</a>}
    {scope.pod && <a className="btn" href={edit({pod:null, pod_uid:null, queue_socket:null})}>Pod 필터 해제</a>}
    {scope.pid && <a className="btn" href={edit({pid:null, process_id:null, workload_pod:null, queue_socket:null})}>프로세스 필터 해제</a>}
  </>;
  return <div className="network-screen live-screen">
    <Title sub={tab === 'diff' ? undefined : scopeLabel} end={<nav className="tabs network-tabs" aria-label="네트워크 탭">
      <a href={href('network', scope)}>통계</a>
      {([['overview', 'Overview'], ...evidenceSections.map(([id, label]) => [id, label])]).map(([id, label]) =>
        <a key={id} className={id === tab ? 'active' : undefined} aria-current={id === tab ? 'page' : undefined} href={navLink(id)}>{label}</a>)}
    </nav>}>{isOverview ? 'Evidence' : 'Network'}</Title>
    <div className="network-body" key={[tab, group, kind, peer, params.peerPort].join('/')}>
      {isOverview ? <>
        <Metrics items={[[ 'TCP 소켓', stats.length ], ['TIME_WAIT', sockets.filter(s => s.is_timewait).length], ['Conntrack', nodeEvidenceInScope ? connectionRows.length : '—'], ['ARP / NDP', neighbors?.data?.total ?? '—']]}/>
        {neighbors?.error && <p className="v13-error" role="alert">{neighbors.error}</p>}
        <NetworkEvidenceOverview source={caseId} stateSource="analysis.db" nodes={nodes.filter(n => !scope.node || n.node_id === scope.node).map(n => n.node_name || n.node_id).join(' / ')}
          tcpCount={stats.length} tcpStates={states} sectionLink={navLink} indicatorsLink={href('indicators')}/>
      </> : tab === 'diff' && !isRelations ? <V13PodDiff params={params} caseId={caseId} podName={diffPodName}/> : <>
        {tab === 'arp' && <Metrics items={[[ 'ARP / NDP', arp?.items?.length ?? '—'], ...arpBars.map(([label,count]) => [label, arp?.items ? count : '—'] as const)]}/>}
        {tab === 'sessions' && <Metrics items={[[ '전체 조회 기록',sessions?.items?.length ?? '—' ],
          ['HTTP 계열', protocolTotals?.http ?? '—'], ['TLS', protocolTotals?.tls ?? '—'], ['wire_payload', protocolTotals?.wire ?? '—']]}/>}
        {tab === 'unix' && <Metrics items={[[ 'Unix 소켓', unix.length ], ['양쪽 소켓 확인', pairedUnix],
          ['상대 소켓 참조 확인', linkedUnix.length - pairedUnix], ['소켓만 확인', unix.length - linkedUnix.length]]}/>}
        {tab === 'queues' && <Metrics items={[[peer ? '피어 소켓' : 'TCP 소켓', localRows.length],
          ...queueBars.map(([label, , display]) => [label, display] as const)]}/>}
        {peer && <section className="panel network-peer-summary"><div><small>선택한 통신 상대</small><h2 className="network-address">{endpoint(peer, params.peerPort)}</h2></div>
          <div className="network-actions">
            {tab !== 'queues' && <a className="btn" href={navLink('queues')}>TCP Queues</a>}
            <a className="btn" href={href('network',{...peerScope,view:'peer'})}>연결 소켓</a>
          </div></section>}
        <div className={tab === 'sessions' ? 'network-session-layout' + (requested ? ' showing-session-detail' : '') : tab === 'queues' ? 'network-queue-view' : 'network-record-layout'}>
        <div className={'network-evidence-grid' + (tab === 'arp' || tab === 'sessions' ? ' network-evidence-distribution' : '')}>
          <section className="panel"><PanelHead title={title}
            sub={peer ? '상대 주소 / ' + endpoint(peer, params.peerPort) : tab === 'arp' || isCtx ? '노드 단위 커널 기록' : caseId}
            end={<div className="live-actions">{filters}{sockTable && !isRef && !needsNodeScope && <a className="btn" href={href(isCtx?'conntrack':'sockets',{...queryScope,ip:peer || params.ip,port:params.peerPort || params.port})}>기록 검색</a>}</div>}/>
            <div className="network-records">
              {!!options.length && <nav className="network-categories" aria-label={sockTable ? '소켓 유형' : '기록 유형'}>{options.map(([id, name]) =>
                <a className="btn" key={id} aria-current={(externalCt ? 'external' : sockTable ? kind : group) === id ? 'page' : undefined}
                  href={sockTable ? categoryHref(id) : edit({group:id})}>{name}</a>)}</nav>}
              {(kind === 'external' || externalCt) && <nav className="network-external-types" aria-label="외부 후보 근거 유형">
                <a className="btn" href={categoryHref('external')} aria-current={externalCt ? undefined : 'page'}>소켓</a>
                <a className="btn" href={edit({kind:'conntrack',scope:'external_candidate',peerIp:null,peerPort:null})} aria-current={externalCt ? 'page' : undefined}>conntrack</a></nav>}
              {tab === 'arp' && arp?.items && <MiniBars items={arpBars}/>}
              {tab === 'sessions' && sessions?.items && <SessionAddressSummary rows={localRows}/>}
              {tab === 'queues' && <>
                <MiniBars items={queueBars}/>
                <p className="network-scope-basis">저장된 TCP 시퀀스로 계산한 바이트입니다. 미송신 계산에 필요한 write_seq는 이 스키마에서 제공하지 않습니다.</p>
              </>}
              {needsNodeScope ? <div className="network-scope-empty">
                <Empty>{isCtx ? 'Conntrack' : 'ARP / NDP'} 기록은 노드 단위로 조회합니다.</Empty>
                <a className="btn" href={edit(clearEvidenceScope)}>노드 범위로 보기</a>
              </div> : loading ? <LoadingRows/> : error ? <p className="v13-error" role="alert">{error}</p> : !rows.length ? <Empty>
                {(sockTable && !isRef && !isCtx && emptySocketsLabel) || '이 조건에 저장된 기록이 없습니다.'}
              </Empty> :
                <div ref={tableWrap} className={scrollRecords ? 'table-wrap network-scroll-list' : 'table-wrap'}
                  role="region" aria-label="저장된 통신 기록" tabIndex={0}>
                  <table className={'network-record-table' + tableLayout}>
                    <thead><tr>{columns.map(([label]) => <th key={label} scope="col">{label}</th>)}</tr></thead>
                    <tbody>{rows.map(row => {
                      const id = rowKey(row, table);
                      const active = selected === row;
                      return <tr key={id} className={active ? 'network-selected' : undefined}>
                        {columns.map(([label, key], index) => {
                          const value = evidenceCell(row, key);
                          return <td key={key}>{index === 0 ? <a href={edit({page: scrollRecords ? null : page, row:id})} aria-label={label + ' ' + value}
                            aria-current={active ? 'true' : undefined}>{value}</a> :
                            key === 'owner' && (columns === tcpColumns || table === tables.unix) ? <SocketOwners row={row} preview/> : value}</td>;
                        })}
                      </tr>;
                    })}</tbody>
                  </table>
                </div>}
            </div>
            {!scrollRecords && total != null && !error && !loading && <Pager dragSelector=".table-wrap, .panel-head"
              page={page} size={size} total={total} onChange={n => { location.hash=edit({page:n}); }}/>}
            <DataSource>analysis.db / {collection || (isRef ? 'open_files' : isCtx ? 'conntrack' : tab === 'arp' ? 'neighbors' : tab === 'sessions' ? 'sessions' : 'sockets')}</DataSource>
          </section>
          <section className="panel"><PanelHead title={kind === 'timewait' ? 'TIME_WAIT Detail' : kind === 'external' ? 'Candidate Detail' : table.detail}
            end={tab === 'sessions' && requested && <a className="btn network-session-back" href={edit({page})}>세션 목록</a>}/>
            {selected ? <Details row={selected} table={table} tab={tab} scope={peerScope} sockets={sockets} params={params}/> :
              <Empty>{needsNodeScope ? '노드 범위에서 기록을 선택하세요.' : loading ? '기록을 불러오는 중입니다.' : '표에서 기록을 선택하세요.'}</Empty>}
          </section>
        </div>
        </div>
      </>}
    </div>
  </div>;
}
