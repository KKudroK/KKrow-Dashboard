import React from 'react';
import { ArrowRight, ChevronRight, Database } from 'lucide-react';
import { Empty, Facts, Metrics, PanelHead, Title, go, href, type Fact } from '../ui';
import { usePage, useApi, useScreenPreparation, QueryState, PageNav, shown, type ApiQuery, type LiveScreenProps } from './api';
import NodeFilter from './NodeFilter';
import PacketFilters from './PacketFilters';
import HelpTip from './HelpTip';
import { MemoryLocations } from './MemoryEvidence';
import type {
  NetworkEvidence, NetworkEvidencePage, NetworkKind,
  FilterEvidence, MemoryPage, NetworkPeer, NetworkPeerServiceKind, NetworkScope, NetworkSummary, Page, RouteParams, SocketDistribution, SocketGroup, TcpQueueBytes, TcpQueuePage, UrlParams
} from './contracts';
import '../Network.css';

const kinds: [NetworkKind, string][] = [
  ['socket', '소켓'], ['timewait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['arp', 'ARP'],
  ['session', '세션'], ['control_socket', '제어 소켓'], ['pod_relation', 'Pod 관계']
];
const socketCategories = [
  ['socket', 'TCP 소켓'], ['timewait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['external', '외부 후보'], ['all-sockets', '전체 소켓']
] as const;
type SocketCategory = typeof socketCategories[number][0];
function socketCategory(kind: NetworkKind, selection?: string) {
  const key = kind === 'socket' && (selection === 'all-sockets' || selection === 'external') ? selection : kind;
  return socketCategories.find(([id]) => id === key)?.[0];
}

const socketColumns: Record<SocketCategory, readonly string[]> = {
  socket: ['로컬 주소', '원격 주소', '원격 서비스', 'FD', '상태'],
  'all-sockets': ['로컬 주소 / 경로', '원격 주소', '원격 서비스', '프로토콜', '상태'],
  timewait: ['로컬 주소', '원격 주소'],
  conntrack: ['원본 목적지', '응답 출발지', '프로토콜'],
  external: ['로컬 주소', '원격 주소', '원격 서비스', '상태']
};
const socketDetailTitles: Record<SocketCategory, string> = {
  socket: '소켓 상세', 'all-sockets': '소켓 상세', timewait: 'TIME_WAIT 상세', conntrack: 'Conntrack 상세', external: '외부 후보 상세'
};
const scopes: [NetworkScope, string][] = [
  ['cluster', '클러스터 내부'], ['external_candidate', '외부 후보'], ['loop', '루프백'], ['unknown', '사설·예약 대역']
];
const scopeHelp: Partial<Record<NetworkScope, string>> = {
  external_candidate: '공개 IP 대역으로 향하는 통신입니다. 활성 소켓과 종료 후 conntrack 잔존 연결을 함께 표시합니다.',
  unknown: '클러스터 Pod·Service IP와 공개 IP에 모두 속하지 않는 주소(호스트 NAT·사설망·RFC 5737 등)입니다.'
};
const socketGroups: [SocketGroup, string][] = [
  ['unix', 'Unix 소켓'], ['netlink', 'Netlink 소켓'], ['tcp_listen', 'TCP 수신 대기'], ['no_peer', '미연결 소켓']
];
const labels: Record<string, string> = {
  protocol: '프로토콜', socket_address: '소켓 주소', netns: '네트워크 네임스페이스', unix_path: 'Unix 경로',
  owner_pids: '소유 PID', descriptors: 'FD', payload_recovered_bytes: '복원 바이트',
  status_bits: '상태 비트', reply_source: '응답 출발지', reply_destination: '응답 목적지',
  mac: 'MAC 주소', interface: '인터페이스', direction: '방향', source_kind: '근거 유형',
  host_pid: '호스트 PID', fd: 'FD', byte_length: '기록 크기', method_or_status: '요청 메서드 · 응답 상태',
  path_or_uri: '요청 경로',
  peer_pod_uid: '원격 Pod UID', paths: '후보 경로', holders: '소유 프로세스', facts: '관측값',
  reasons: '참고 사유', calls: '저장된 호출', relation_kind: '관계 유형', tier: '근거 등급',
  flow_category: '흐름 유형', source_node: '출발 노드', destination_node: '목적 노드',
  source_pod_uid: '출발 Pod UID', destination_pod_uid: '목적 Pod UID'
};

function endpoint(value: unknown) {
  if (typeof value === 'string') return value || '—';
  if (!value || typeof value !== 'object' || !('address' in value) || typeof value.address !== 'string' || !value.address) return '—';
  if (!('port' in value) || typeof value.port !== 'number') return value.address;
  const address = value.address.includes(':') ? '[' + value.address + ']' : value.address;
  return address + ':' + value.port;
}

function evidenceTitle(row: NetworkEvidence) {
  const peer = endpoint(row.peer);
  if (peer !== '—') return peer;
  const paths = Array.isArray(row.details.paths) ? row.details.paths : [];
  return [row.details.unix_path, paths[0], row.details.protocol]
    .find((value): value is string => typeof value === 'string' && value.length > 0)
    || kinds.find(([key]) => key === row.kind)?.[1] || '저장된 통신 근거';
}

const scopeTone: Record<NetworkScope, string> = {
  cluster: 'blue', external_candidate: 'amber', loop: 'purple', unknown: 'gray'
};

const serviceLabels: Record<NetworkPeerServiceKind, string> = {
  kubernetes_api: 'Kubernetes API', node_host_service: '노드 호스트 서비스'
};

function serviceLabel(kind?: NetworkPeerServiceKind | null) {
  return kind ? serviceLabels[kind] : '서비스 미확인';
}

function socketServiceLabel(row: NetworkEvidence) {
  return row.peer ? serviceLabel(row.peer_service?.kind) : '—';
}

type Link = (changes: RouteParams) => string;

function ScopeBar({ counts, max }: { counts: Partial<Record<NetworkScope, number>>; max: number }) {
  return <div className="bar network-bar" aria-hidden="true">{scopes.map(([scope]) => {
    const count = counts[scope] || 0;
    return count > 0 && <i key={scope} className={scopeTone[scope]} style={{ width: 100 * count / Math.max(max, 1) + '%' }}/>;
  })}</div>;
}

const fmtCount = (value: number) => value.toLocaleString('ko-KR');

function ScopeSummary({ query, scope, link, filter }: {
  query: ApiQuery<NetworkSummary>; scope?: NetworkScope; link: Link; filter: React.ReactNode;
}) {
  return <section className="panel network-scope">
    <QueryState query={query}>{data => <>
      <div className="network-scope-heading">
        <h2>통신 범위</h2>
        <span className="panel-meta-pill">원격 주소 확인 {fmtCount(data.socket_peer_count)}건</span>
        {filter}
        <span className="network-scope-total"><b>{fmtCount(data.counts.socket)}</b> 전체 소켓</span>
      </div>
      <ScopeBar counts={data.socket_scopes || {}} max={data.socket_peer_count}/>
      <div className="network-scopes">{scopes.map(([key, label]) => {
        const count = data.socket_scopes?.[key];
        const tip = scopeHelp[key];
        return <a key={key} className={scopeTone[key]} aria-current={scope === key ? 'true' : undefined}
          href={link({ scope: scope === key ? null : key, page: null })}>
          <span><i className="dot" aria-hidden="true"/>{label}{tip && <HelpTip align={key === 'unknown' ? 'right' : 'center'} text={tip}/>}</span>
          <small>{count == null ? '—' : fmtCount(count) + ' / ' + (data.socket_peer_count ? (100 * count / data.socket_peer_count).toFixed(1) : '0.0') + '%'}</small>
        </a>;
      })}</div>
      <section className="network-socket-groups" aria-labelledby="network-socket-groups-heading">
        <h3 id="network-socket-groups-heading">로컬 · 수신 대기 소켓 <span>{fmtCount(data.counts.socket - data.socket_peer_count)}건</span></h3>
        <div className="network-socket-group-list">{socketGroups.map(([key, label]) =>
          <a key={key} href={link({ view: 'evidence', tab: 'evidence', kind: 'all-sockets', scope: null,
            socket_group: key, page: null })}>
            <span>{label}</span><strong>{fmtCount(data.socket_groups[key])}</strong><ChevronRight size={14} aria-hidden="true"/>
          </a>
        )}</div>
      </section>
    </>}</QueryState>
  </section>;
}

function PodDistribution({ query, link, params, scope }: {
  query: ApiQuery<NetworkSummary>; link: Link; params: UrlParams; scope?: NetworkScope;
}) {
  const count = (row: SocketDistribution) => scope ? row.scopes[scope] : row.socket_count;
  return <section className="panel">
    <PanelHead title="Pod별 통신 분포" end={params.pod_uid && <a className="btn"
      href={link({ pod_uid: null, page: null })}>Pod 전체</a>}/>
    <QueryState query={query}>{data => {
      const pods = (data.socket_pods || []).filter(row => count(row) > 0);
      const max = Math.max(1, ...pods.map(count));
      return <>
        {!!pods.length && <div className="network-list-heading network-pod-columns">
          <span>Pod / 네임스페이스</span><span>통신 범위</span><span>소켓</span>
        </div>}
        <div className="live-network-pods">{pods.map(row => {
          const key = row.node + '/' + (row.pod_uid || '');
          const content = <>
            <span>{row.name || row.pod_uid || 'Pod 소속 미확인'}<small>{row.namespace || row.node_name}</small></span>
            <ScopeBar counts={scope ? { [scope]: count(row) } : row.scopes} max={max}/>
            <span className="network-count">{fmtCount(count(row))}{row.pod_uid && <ChevronRight size={15} aria-hidden="true"/>}</span>
          </>;
          return row.pod_uid ? <a key={key} className="network-overview-row network-pod-columns"
            aria-current={params.pod_uid === row.pod_uid && params.node === row.node ? 'true' : undefined}
            href={link({ pod_uid: row.pod_uid, node: row.node, page: null })}>{content}</a>
            : <div key={key} className="network-overview-row network-pod-columns live-network-unassigned">{content}</div>;
        })}</div>
        {!pods.length && <Empty>표시할 Pod별 소켓 분포가 없습니다.</Empty>}
      </>;
    }}</QueryState>
  </section>;
}

function PeerList({ query, link, page }: { query: ApiQuery<Page<NetworkPeer>>; link: Link; page: number }) {
  return <section className="panel">
    <PanelHead title="주요 원격 주소"/>
    <QueryState query={query}>{data => {
      const max = data.items[0]?.socket_count || 1;
      return <>
        <div className="network-list-heading network-peer-columns"><span>원격 주소 (IP:포트)</span><span/><span>소켓 수</span></div>
        {data.items.map(peer => {
          const address = endpoint({ address: peer.ip, port: peer.port });
          return <a key={peer.peer_id} className="network-overview-row network-peer-columns"
            href={link({ tab: 'evidence', view: null, kind: 'socket', peer_id: peer.peer_id, peer_address: address,
              page: null, evidence_id: null })}>
            <span className="network-peer-endpoint">
              <span className="network-address mono"><i className={'dot ' + scopeTone[peer.scope]} aria-hidden="true"/>{address}</span>
              <small>{serviceLabel(peer.peer_service_kind)}</small>
            </span>
            <ScopeBar counts={{ [peer.scope]: peer.socket_count }} max={max}/>
            <span className="network-count">{fmtCount(peer.socket_count)}<ChevronRight size={15} aria-hidden="true"/></span>
          </a>;
        })}
        {!data.items.length && <Empty>조건에 맞는 원격 주소가 없습니다.</Empty>}
        {data.total > data.limit && <div className="network-peer-pager">
          <small>원격 주소 {fmtCount(data.total)}개</small><PageNav data={data} page={page} go={next => { location.hash = link({ page: next }); }}/>
        </div>}
      </>;
    }}</QueryState>
  </section>;
}

function owners(row: NetworkEvidence) {
  return row.owner_pods?.map(pod => pod.name || pod.pod_uid).join(', ') || row.pod_uids?.join(', ') || '—';
}

function fds(row: NetworkEvidence) {
  const descriptors = Array.isArray(row.details.descriptors) ? row.details.descriptors : [];
  return descriptors.flatMap(record =>
    record && typeof record === 'object' && typeof record.fd === 'number' ? [record.fd] : []
  ).join(', ') || '—';
}

function socketOwnerLabel(row: NetworkEvidence) {
  return row.owner_labels?.join(', ') || (Array.isArray(row.details.owner_pids) &&
    row.details.owner_pids.map(pid => 'PID ' + pid).join(', ')) || '—';
}

function recordCells(row: NetworkEvidence, category?: SocketCategory) {
  const local = endpoint(row.local), peer = endpoint(row.peer);
  const localLink = local === '—' ? '미확인' : local;
  if (category === 'conntrack') {
    const destination = endpoint(row.details.original_destination ?? row.peer);
    return [destination === '—' ? '미확인' : destination, endpoint(row.details.reply_source), shown(row.details.protocol)];
  }
  if (category === 'timewait') return [localLink, peer];
  if (category === 'external') {
    const isCt = row.kind === 'conntrack';
    return [localLink, peer, isCt ? 'conntrack 추적' : socketServiceLabel(row), isCt ? 'conntrack (종료됨)' : shown(row.state)];
  }
  if (category === 'socket') return [localLink, peer, socketServiceLabel(row), fds(row), shown(row.state)];
  if (category === 'all-sockets') return [local === '—' ? evidenceTitle(row) : local, peer, socketServiceLabel(row), shown(row.details.protocol), shown(row.state)];
  return [evidenceTitle(row), local, row.node_name, row.peer_match === 'address_only' ? 'IP 일치' : shown(row.state)];
}

function PeerSockets({ query, params, link, page, caseId }: {
  query: ApiQuery<NetworkEvidencePage>; params: UrlParams; link: Link; page: number; caseId: string;
}) {
  const first = query.data?.items[0];
  const address = first?.peer ? endpoint(first.peer) : params.peer_address || '—';
  return <>
    <section className="panel network-peer-summary">
      <div><small>원격 주소</small><p className="network-address mono">
        <i className={'dot ' + scopeTone[first?.scope || 'unknown']} aria-hidden="true"/><span>{address}</span>
      </p></div>
      <div className="network-scope-total"><b>{query.data?.total != null ? fmtCount(query.data.total) : '—'}</b> 소켓</div>
    </section>
    <section className="panel network-linked">
      <PanelHead title="연결 소켓"/>
      <QueryState query={query}>{data => <>
        {data.items.length ? <div className="table-wrap" tabIndex={0} role="region" aria-label="원격 주소별 소켓 표">
          <table className="network-linked-table">
            <thead><tr>{['로컬 주소', '상태', '원격 서비스', '소유 Pod', 'PID', 'FD'].map(label =>
              <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{data.items.map(row => <tr key={row.evidence_id}>
              <td className="mono"><a href={link({ view: 'evidence', kind: row.kind, evidence_id: row.evidence_id })}>
                {row.local ? endpoint(row.local) : '미확인'}</a></td>
              <td>{row.kind === 'conntrack' ? 'conntrack (종료됨)' : shown(row.state)}</td>
              <td>{row.kind === 'conntrack' ? 'conntrack 추적' : socketServiceLabel(row)}</td>
              <td>{owners(row)}</td>
              <td className="mono">{Array.isArray(row.details.owner_pids) ? row.details.owner_pids.join(', ') || '—' : '—'}</td>
              <td className="mono">{fds(row)}</td>
            </tr>)}</tbody>
          </table>
        </div> : <Empty>이 원격 주소와 연결된 소켓이 없습니다.</Empty>}
        {data.total > data.limit && <PageNav data={data} page={page} go={next => { location.hash = link({ page: next }); }}/>}
      </>}</QueryState>
      <footer className="network-source mono">{caseId} / analysis.db</footer>
    </section>
  </>;
}

function socketFacts(row: NetworkEvidence, category: SocketCategory, link: Link): Fact[] {
  if (category === 'conntrack') return [
    ['원본 출발지', endpoint(row.details.original_source ?? row.local)],
    ['원본 목적지', endpoint(row.details.original_destination ?? row.peer)],
    ['응답 출발지', endpoint(row.details.reply_source)], ['응답 목적지', endpoint(row.details.reply_destination)],
    ['상태 비트', shown(row.details.status_bits)]
  ];
  const addresses: Fact[] = [['로컬 주소', endpoint(row.local)], ['원격 주소', endpoint(row.peer)]];
  if (row.details.netns != null) addresses.push(['네트워크 네임스페이스', shown(row.details.netns)]);
  if (category === 'timewait') return addresses;
  if (row.peer) {
    addresses.push(['원격 서비스', socketServiceLabel(row)]);
    const service = row.peer_service;
    if (service) {
      const openSocket = (id: string) => link({ view: 'evidence', tab: 'evidence', kind: 'all-sockets', evidence_id: id,
        peer_id: null, peer_address: null, node: null, pod_uid: null, process_id: null, socket_group: null, scope: null, page: null });
      addresses.push(['수신 프로세스', `${service.process_name} / PID ${service.host_pid} / ${service.node_name}`],
        ['서비스 식별 근거', <span className="network-record-links network-service-links">
          <a className="text-link" href={openSocket(service.listener_id)}>수신 대기 소켓</a>
          {service.connected_socket_id && <a className="text-link" href={openSocket(service.connected_socket_id)}>수신 IP 확인 소켓</a>}
        </span>]);
    } else {
      addresses.push(['서비스 식별 근거', '수신 서비스 미확인']);
    }
  }
  if (category === 'external') return [...addresses, ['소유 프로세스', socketOwnerLabel(row)]];
  if (category === 'all-sockets' && row.details.unix_path) addresses.push(['Unix 경로', shown(row.details.unix_path)]);
  const fd = fds(row);
  return [...addresses, ['FD', fd === '—' ? fd : 'FD ' + fd]];
}

function sessionFacts(row: NetworkEvidence): Fact[] {
  const { protocol, method_or_status: operation, path_or_uri: route, host_pid: pid, fd } = row.details;
  const local = endpoint(row.local), peer = endpoint(row.peer);
  const facts: Fact[] = [];
  if (typeof protocol === 'string' && protocol) facts.push(['프로토콜', protocol.toUpperCase()]);
  if (typeof operation === 'string' && operation) facts.push(['요청 메서드 · 응답 상태', operation]);
  if (typeof route === 'string' && route) facts.push(['경로', route]);
  if (local !== '—') facts.push(['로컬 주소', local]);
  if (peer !== '—') facts.push(['원격 주소', peer]);
  if (typeof pid === 'number') facts.push(['프로세스', 'PID ' + pid]);
  if (typeof fd === 'number') facts.push(['FD', 'FD ' + fd]);
  return facts;
}

function SessionPreview({ row }: { row: NetworkEvidence }) {
  const { preview_utf8: text, preview_hex: hex, byte_length: total } = row.details;
  if (!text && !hex) return <p className="memory-note">저장된 세션 미리보기가 없습니다.</p>;
  const bytes = typeof hex === 'string' && hex.length % 2 === 0 && /^[\da-f]+$/i.test(hex) ? hex.length / 2 : null;
  return <section className="network-session-preview" aria-label="저장된 세션 미리보기">
    {typeof text === 'string' && text && <>
      <h4>{row.details.source_kind === 'go_http_client' ? '복원된 요청 요약' : '텍스트 미리보기'}</h4>
      <pre className="live-field">{text}</pre>
    </>}
    {typeof hex === 'string' && hex && <details className="memory-proof">
      <summary><span>바이트 미리보기{bytes != null && ` · ${bytes} B`}</span>
        <span className="memory-proof-toggle" aria-hidden="true"/></summary>
      <div className="memory-proof-body">
        {typeof total === 'number' && bytes != null && bytes < total && <p className="memory-note">{bytes} B / {total} B 미리보기</p>}
        <pre className="live-field">{bytes != null ? hex.match(/../g)?.join(' ') : hex}</pre>
      </div>
    </details>}
  </section>;
}

function EvidenceDetails({ query, selected, category: selectedCategory, link }: {
  query: ApiQuery<NetworkEvidence>; selected?: NetworkEvidence; category?: SocketCategory; link: Link;
}) {
  const kind = query.data?.kind;
  const category = kind ? socketCategory(kind, selectedCategory) : selectedCategory;
  return <section className="panel">
    <PanelHead title={category ? socketDetailTitles[category] : '통신 근거 상세'}/>
    {!selected && !query.data && !query.loading && !query.error && <Empty>표에서 기록을 선택하세요.</Empty>}
    <QueryState query={query}>{row => {
      const socket = row.kind === 'socket';
      const protocol = typeof row.details.protocol === 'string' ? row.details.protocol.toUpperCase() : undefined;
      const isTcp = socket && protocol === 'TCP';
      const title = socket ? [protocol, '소켓'].filter(Boolean).join(' ') :
        category === 'conntrack' ? '추적된 연결' : category === 'timewait' ? 'TIME_WAIT' : evidenceTitle(row);
      const owner = socket ? socketOwnerLabel(row) : '—';
      const sub = owner !== '—' && (category === 'socket' || category === 'all-sockets') ? owner :
        row.node_name;
      const location = socket ? row.details.socket_address :
        category === 'timewait' || category === 'conntrack' ? row.source_record_id : null;
      const facts: Fact[] = category ? socketFacts(row, category, link) : row.kind === 'session' ? sessionFacts(row) : [
        ['유형', kinds.find(([key]) => key === row.kind)?.[1] || row.kind],
        ['로컬 주소', endpoint(row.local)], ['원격 주소', endpoint(row.peer)], ['상태', shown(row.state)],
        ...Object.entries(row.details).filter(([key, value]) => value != null && key !== 'preview_utf8' && key !== 'preview_hex')
          .map(([key, value]): [string, React.ReactNode, string] =>
          [labels[key] || key, typeof value === 'object' ?
            <pre className="live-field">{JSON.stringify(value, null, 2)}</pre> : shown(value), key])
      ];
      const hasLinks = Boolean(row.owner_process_ids?.length || row.related_indicator_ids?.length);
      return <div className="network-detail">
        <h3>{title}</h3>
        <p className="mono">{sub}</p>
        {selected?.peer_match === 'address_only' && <span className="panel-meta-pill">IP 일치 (포트 미지정)</span>}
        {row.kind === 'session' && <SessionPreview row={row}/>}
        <Facts items={facts}/>
        {typeof location === 'string' && <MemoryLocations locations={[["커널 기록", location]]}/>}
        {hasLinks && <div className={category ? 'network-record-links' : 'network-detail-actions'}>
          {row.owner_process_ids?.map((id, i) =>
            <a key={id} className={category ? 'text-link' : 'btn'} href={href('workload', { process_id: id })}>소유 프로세스 {i + 1}</a>)}
          {row.related_indicator_ids?.map((id, i) =>
            <a key={id} className={category ? 'text-link' : 'btn'} href={href('indicators', { indicator_id: id })}>관련 지표 {i + 1}</a>)}
        </div>}
        {isTcp && category && <div className="network-detail-actions">
          <a className="btn primary" href={link({ view: 'evidence', tab: 'queues', queue_socket: row.evidence_id, evidence_id: null })}>TCP 큐 보기</a>
        </div>}
      </div>;
    }}</QueryState>
  </section>;
}

const recordPageSize = 8;
const queueMetrics = [
  ['receive_unread_bytes', '수신 미열람', '미열람', 'blue'],
  ['send_not_sent_bytes', '미송신', '미송신', 'purple'],
  ['send_unacknowledged_bytes', 'ACK 미수신', '미확인', 'amber']
] as const satisfies readonly (readonly [keyof TcpQueueBytes, string, string, string])[];

function queueBytes(value?: number | null) {
  return value == null ? '—' : value.toLocaleString('ko-KR') + ' B';
}

function TcpQueues({ query, params, link, page, caseId, filters }: {
  query: ApiQuery<TcpQueuePage>; params: UrlParams; link: Link; page: number; caseId: string; filters: React.ReactNode;
}) {
  const data = query.data;
  const selected = data?.items.find(row => row.evidence_id === params.evidence_id) || data?.items[0];
  const max = Math.max(1, ...queueMetrics.map(([key]) => data?.queue_totals[key] ?? 0));

  return <div className="network-queue-view">
    <Metrics items={[
      [params.peer_id ? '원격 주소별 소켓' : 'TCP 소켓', data?.total != null ? fmtCount(data.total) : '—'],
      ...queueMetrics.map(([key, label]) => [label, queueBytes(data?.queue_totals[key])] as const)
    ]}/>
    <div className="network-evidence-grid">
      <section className="panel">
        <PanelHead title="TCP 큐" sub={params.peer_address || undefined} end={filters}/>
        <div className="network-records">
          <div className="network-mini-bars network-queue-bars">
            {queueMetrics.map(([key, label, , tone]) => <div key={key} className={tone}>
              <div><span>{label}</span><b className="mono">{queueBytes(data?.queue_totals[key])}</b></div>
              <div className="bar" aria-hidden="true"><i style={{ width: 100 * (data?.queue_totals[key] ?? 0) / max + '%' }}/></div>
            </div>)}
          </div>
          <QueryState query={query}>{result => <>
            <div className="table-wrap" role="region" aria-label="TCP 큐 기록" tabIndex={0}>
              <table className="network-record-table network-queue-table">
                <thead><tr>{['로컬 주소', 'FD', ...queueMetrics.map(([, , label]) => label)].map(label =>
                  <th key={label} scope="col">{label}</th>)}</tr></thead>
                <tbody>{result.items.map(row => {
                  const active = selected?.evidence_id === row.evidence_id;
                  return <tr key={row.evidence_id} className={active ? 'network-selected' : undefined}>
                    <td><a href={link({ evidence_id: row.evidence_id })} aria-current={active ? 'true' : undefined}>
                      {row.local ? endpoint(row.local) : '미확인'}</a></td>
                    <td>{fds(row)}</td>
                    {queueMetrics.map(([key]) => <td key={key}>{queueBytes(row.queue[key])}</td>)}
                  </tr>;
                })}</tbody>
              </table>
            </div>
            {!result.items.length && <Empty>표시할 TCP 큐 기록이 없습니다.</Empty>}
          </>}</QueryState>
        </div>
        {data && data.total > data.limit && <div className="network-record-pager">
          <PageNav data={data} page={page} go={next => go('network', { ...params, page: next, evidence_id: null })}/>
        </div>}
        <footer className="network-card-source mono"><Database size={16} aria-hidden="true"/>{caseId} / analysis.db</footer>
      </section>
      <section className="panel">
        <PanelHead title="TCP 큐 상세"/>
        <div className="network-detail">
          {selected ? <>
            <h3>TCP 소켓</h3>
            <p className="mono">{endpoint(selected.local)} → {endpoint(selected.peer)}</p>
            <Facts items={[
              ['소유 프로세스', socketOwnerLabel(selected)],
              ...queueMetrics.map(([key, label]) => [label, queueBytes(selected.queue[key])] as const),
              ['복원 바이트', queueBytes(selected.queue.payload_recovered_bytes)],
              ['복원 원문 상태', shown(selected.queue.payload_status)]
            ]}/>
          </> : data && <Empty>선택할 큐 기록이 없습니다.</Empty>}
          <div className="network-detail-actions">
            <a className="btn primary" href={link({ tab: 'evidence', view: 'evidence', kind: socketCategory('socket', params.kind),
              page: params.queue_socket ? params.page : null, queue_socket: null, evidence_id: selected?.evidence_id || params.queue_socket })}>소켓 보기</a>
          </div>
        </div>
      </section>
    </div>
  </div>;
}

function EvidenceRecords({ query, detail, params, link, kind, category, page, selected, caseId, filters }: {
  query: ApiQuery<NetworkEvidencePage>; detail: ApiQuery<NetworkEvidence>; params: UrlParams; link: Link; kind: NetworkKind; category?: SocketCategory;
  page: number; selected?: NetworkEvidence; caseId: string; filters: React.ReactNode;
}) {
  const columns = category ? socketColumns[category] : ['원격 주소 · 대상', '로컬 주소', '노드', '상태'];
  return <div className={'network-evidence-grid' + (category ? ' network-socket-records' : '')}>
    <section className="panel">
      <PanelHead title={category ? '소켓 목록' : kinds.find(([key]) => key === kind)?.[1]}
        sub={params.peer_address && '원격 주소 · ' + params.peer_address} end={filters}/>
      <div className="network-records">
        {category && <nav className="network-categories" aria-label="소켓 근거 유형">
          {socketCategories.map(([key, label]) => <a key={key} className="btn"
            aria-current={category === key ? 'page' : undefined}
            href={link({ kind: key, socket_group: key === 'all-sockets' ? params.socket_group : null, page: null, evidence_id: null })}>{label}</a>)}
        </nav>}
        <QueryState query={query}>{data => data.items.length ?
          <div className="table-wrap" role="region" aria-label="저장된 통신 기록" tabIndex={0}>
            <table className="network-record-table">
              <thead><tr>{columns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody>{data.items.map(row => {
                const [first, ...cells] = recordCells(row, category);
                const active = selected?.evidence_id === row.evidence_id;
                return <tr key={row.evidence_id} className={active ? 'network-selected' : undefined}>
                  <td><a href={link({ evidence_id: row.evidence_id })} aria-current={active ? 'true' : undefined}>{first}</a></td>
                  {cells.map((cell, index) => <td key={index}>{cell}</td>)}
                </tr>;
              })}</tbody>
            </table>
          </div> : <Empty>{data.features?.[kind]?.available === false ?
            '저장된 해당 유형의 근거가 없습니다.' : '조건에 맞는 기록이 없습니다.'}</Empty>}</QueryState>
      </div>
      {query.data && query.data.total > query.data.limit && <div className="network-record-pager">
        <PageNav data={query.data} page={page} go={next => { location.hash = link({ page: next, evidence_id: null }); }}/>
      </div>}
      <footer className="network-card-source mono">{category && <Database size={16} aria-hidden="true"/>}{caseId} / analysis.db</footer>
    </section>
    <EvidenceDetails query={detail} selected={selected} category={category} link={link}/>
  </div>;
}

export default function Network({ params, activeCase, onPrepared }: LiveScreenProps) {
  const page = usePage(params);
  const packetView = params.view === 'packet-filters';
  const queueView = !packetView && params.tab === 'queues';
  const evidenceView = packetView || queueView || params.view === 'evidence' || Boolean(params.evidence_id) || (params.tab === 'evidence' && !params.peer_id);
  const peerView = Boolean(params.peer_id) && !evidenceView;
  const overview = !evidenceView && !peerView;
  const kind = kinds.find(([key]) => key === params.kind)?.[0] ||
    kinds.find(([key]) => params.evidence_id?.startsWith(key + '_'))?.[0] || 'socket';
  const category = socketCategory(kind, params.kind);
  const selectedScope = scopes.find(([key]) => key === params.scope);
  const scope = selectedScope?.[0];
  const selectedGroup = category === 'all-sockets' ? socketGroups.find(([key]) => key === params.socket_group) : undefined;
  const filters = { node: params.node, pod_uid: params.pod_uid, process_id: params.process_id };
  const link: Link = changes => href('network', { ...params, ...changes });
  const statistics = link({ view: null, tab: null, peer_id: null, peer_address: null, evidence_id: null, queue_socket: null, socket_group: null, filter_row: null, page: null });
  const packetLink = href('network', { ...filters, view: 'packet-filters' });
  const evidenceLink = link({ view: 'evidence', tab: 'evidence', kind: overview && scope ? 'all-sockets' : 'socket',
    evidence_id: null, queue_socket: null, page: null });
  const summary = useApi<NetworkSummary>(peerView || queueView || packetView ? null : '/network/summary', filters);
  const peers = useApi<Page<NetworkPeer>>(overview ? '/network/peers' : null, {
    ...filters, limit: 5, offset: (page - 1) * 5, scope
  });
  const recordFilters = { ...filters, limit: recordPageSize, offset: (page - 1) * recordPageSize, peer_id: params.peer_id,
    scope: !peerView && category === 'external' ? 'external_candidate' : scope };
  const queues = useApi<TcpQueuePage>(queueView ? '/network/tcp-queues' : null, {
    ...recordFilters, socket_evidence_id: params.queue_socket, offset: params.queue_socket ? 0 : recordFilters.offset
  });
  const packets = useApi<MemoryPage<FilterEvidence>>(packetView ? '/memory/filters' : null, {
    ...filters, limit: recordPageSize, offset: (page - 1) * recordPageSize
  });
  const records = useApi<NetworkEvidencePage>(overview || queueView || packetView ? null : '/network/evidence', {
    ...recordFilters, kind: peerView || category === 'external' ? undefined : kind, socket_group: selectedGroup?.[0],
    protocol: !peerView && kind === 'socket' && category !== 'all-sockets' && category !== 'external' ? 'tcp' : undefined
  });
  const selected = params.evidence_id ? records.data?.items.find(row => row.evidence_id === params.evidence_id) : records.data?.items[0];
  const recordId = params.evidence_id || selected?.evidence_id;
  const detail = useApi<NetworkEvidence>(evidenceView && !queueView && !packetView && recordId ? '/network/evidence/' + encodeURIComponent(recordId) : null);
  if (useScreenPreparation(onPrepared, summary, peers, queues, records, detail, packets)) return null;
  const nodeFilter = <NodeFilter nodes={activeCase.nodes} selected={params.node} onChange={node => go('network', {
    ...params, node, pod_uid: null, process_id: null, page: null, evidence_id: null, queue_socket: null, filter_row: null
  })}/>;
  const evidenceTabs: [NetworkKind | 'queues', string][] = [
    ['socket', '소켓'], ['queues', 'TCP 큐'], ['arp', 'ARP'],
    ['session', 'HTTP / TLS'], ['control_socket', 'Unix / CRI'], ['pod_relation', 'Pod 간 통신']
  ];
  const recordControls = <div className="live-actions live-network-filters">{nodeFilter}
    {!packetView && params.peer_id && <a className="btn" href={link({ view: null, tab: 'evidence', kind: 'socket', page: !queueView && kind === 'socket' ? params.page : null, evidence_id: null, queue_socket: null })}>연결 소켓</a>}
    {!packetView && scope && <a className="btn" href={link({ scope: null, page: null, evidence_id: null, queue_socket: null })}>통신 범위 해제</a>}
    {!packetView && selectedGroup && <a className="btn" href={link({ socket_group: null, page: null, evidence_id: null, queue_socket: null })}>소켓 유형 해제</a>}
    {params.pod_uid && <a className="btn" href={link({ pod_uid: null, page: null, evidence_id: null, queue_socket: null, filter_row: null })}>Pod 필터 해제</a>}
    {params.process_id && <a className="btn" href={link({ process_id: null, page: null, evidence_id: null, queue_socket: null, filter_row: null })}>프로세스 필터 해제</a>}
  </div>;
  return <div className="network-screen live-screen">
    <Title sub={params.process_id ? '프로세스 필터 적용됨' : undefined}
      end={evidenceView ? <nav className="tabs network-tabs" aria-label="네트워크 근거 탭">
        <a href={statistics}>요약</a>
        {evidenceTabs.filter(([key]) => !params.peer_id || key !== 'control_socket').map(([key, label]) => {
          const active = !packetView && (key === 'queues' ? queueView : !queueView && (key === kind || (key === 'socket' && Boolean(category))));
          return <a key={key} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}
            href={link({ view: 'evidence', tab: key === 'queues' ? 'queues' : 'evidence',
              kind: key === 'queues' ? null : key, socket_group: null, page: null, evidence_id: null, queue_socket: null, filter_row: null })}>{label}</a>;
        })}
        <a href={packetLink} className={packetView ? 'active' : undefined} aria-current={packetView ? 'page' : undefined}>패킷 필터</a>
      </nav> : <div className={'network-actions' + (peerView ? ' network-peer-actions' : '')}>
        {peerView && <a className="btn" href={statistics}>요약으로 돌아가기</a>}
        {overview && params.process_id && <a className="btn" href={href('network')}>전체 통신 보기</a>}
        {overview && <a className="btn" href={packetLink}>패킷 필터</a>}
        <a className="btn" href={evidenceLink}>상세 근거</a>
      </div>}>Network</Title>
    {overview ? <>
      <ScopeSummary query={summary} scope={scope} link={link} filter={nodeFilter}/>
      <div className="network-evidence-grid network-overview-grid live-network-overview">
        <PodDistribution query={summary} params={params} scope={scope} link={link}/>
        <PeerList query={peers} link={link} page={page}/>
      </div>
    </> : packetView ? <PacketFilters query={packets} params={params} link={link} page={page} activeCase={activeCase} controls={recordControls}/>
      : peerView ? <PeerSockets query={records} params={params} link={link} page={page} caseId={activeCase.case_id}/>
      : queueView ? <TcpQueues query={queues} params={params} link={link} page={page} caseId={activeCase.case_id} filters={recordControls}/> : <>
      <QueryState query={summary}>{data => <Metrics items={[
        selectedGroup ? [selectedGroup[1], fmtCount(data.socket_groups[selectedGroup[0]])] :
          category === 'all-sockets' && selectedScope ? [selectedScope[1] + ' 소켓', data.socket_scopes?.[selectedScope[0]] != null ? fmtCount(data.socket_scopes[selectedScope[0]]!) : '—'] :
          category && category !== 'all-sockets' ? ['TCP 소켓', data.tcp_socket_count != null ? fmtCount(data.tcp_socket_count) : '—'] : ['소켓', fmtCount(data.counts.socket)],
        ['TIME_WAIT', fmtCount(data.counts.timewait)],
        ['conntrack', fmtCount(data.counts.conntrack)], ['ARP', fmtCount(data.counts.arp)]
      ]}/>}</QueryState>
      <EvidenceRecords query={records} detail={detail} params={params} link={link}
        kind={kind} category={category} page={page} selected={selected} caseId={activeCase.case_id} filters={recordControls}/>
    </>}
  </div>;
}
