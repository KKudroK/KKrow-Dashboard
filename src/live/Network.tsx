import React from 'react';
import { ChevronRight, Database } from 'lucide-react';
import { Empty, Facts, Metrics, PanelHead, Title, go, href, type Fact, type Metric } from '../ui';
import { usePage, useApi, useScreenPreparation, QueryState, PageNav, shown, type ApiQuery, type LiveScreenProps } from './api';
import NodeFilter from './NodeFilter';
import PodDiff from './PodDiff';
import ControlCalls, { recoveredControlCalls } from './ControlCalls';
import NetworkEvidenceOverview, { MiniBars, evidenceSections, type Bar, type EvidenceSection } from '../NetworkEvidenceOverview';
import type {
  NetworkEvidence, NetworkEvidencePage, NetworkKind,
  NetworkPeer, NetworkPeerServiceKind, NetworkScope, NetworkSummary, Page, Process, RouteParams, SocketDistribution, SocketGroup, TcpQueue, TcpQueueBytes, TcpQueuePage, UrlParams
} from './contracts';
import '../Network.css';

const kinds: [NetworkKind, string][] = [
  ['socket_reference', '소켓 본체 미복원 참조'], ['socket', '소켓'], ['timewait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['arp', 'ARP'],
  ['session', '세션'], ['control_socket', '제어 소켓'], ['pod_relation', 'Pod 관계'], ['chain', '통신 경로 기록']
];
const socketCategories = [
  ['socket', 'TCP 소켓'], ['timewait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['external', '외부 후보']
] as const;
type SocketCategory = typeof socketCategories[number][0] | 'all-sockets';
function socketCategory(kind: NetworkKind, selection?: string): SocketCategory | undefined {
  if (kind === 'socket' && selection === 'all-sockets') return selection;
  const key = kind === 'socket' && selection === 'external' ? selection : kind;
  return socketCategories.find(([id]) => id === key)?.[0];
}

const socketColumns: Record<SocketCategory, readonly string[]> = {
  socket: ['로컬 주소', '상대 주소', 'FD', '상태'],
  'all-sockets': ['로컬 주소 / 경로', '상대 주소', '프로토콜', '상태'],
  timewait: ['로컬 주소', '상대 주소', '레코드'],
  conntrack: ['원본 목적지', '응답 출발지', 'conntrack', '통신 범위'],
  external: ['로컬 주소', '상대 주소', '소켓']
};
const socketDetailTitles: Record<SocketCategory, string> = {
  socket: 'Socket Detail', 'all-sockets': 'Socket Detail', timewait: 'TIME_WAIT Detail', conntrack: 'Conntrack Detail', external: 'Candidate Detail'
};
const detailTitles: Partial<Record<NetworkKind, string>> = {
  arp: 'Neighbor Detail', session: 'Session Detail', control_socket: 'Call Detail', pod_relation: '관계 상세', chain: '통신 경로 상세',
  socket_reference: '소켓 참조 상세'
};
const socketSources: Record<SocketCategory, string> = {
  socket: 'kernel_sockets', 'all-sockets': 'kernel_sockets', timewait: 'kernel_timewait_sockets', conntrack: 'kernel_conntrack', external: 'kernel_sockets'
};
const scopes: [NetworkScope, string][] = [
  ['cluster', '클러스터 내부'], ['external_candidate', '외부 후보'], ['loop', '루프백'], ['unknown', '미확인']
];
const externalScope = 'external_candidate';
const peerServiceLabels: Record<NetworkPeerServiceKind, string> = {
  kubernetes_api: 'Kubernetes API', node_host_service: '노드 호스트 서비스'
};
const evidenceKinds = { sockets: 'socket', arp: 'arp', sessions: 'session', unix: 'control_socket' } as const;

function countStates(rows: readonly NetworkEvidence[]) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const state = row.state?.trim() || 'UNKNOWN';
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  return Object.fromEntries(counts);
}
const socketGroups: [SocketGroup, string][] = [
  ['unix', 'Unix 소켓'], ['netlink', 'Netlink 소켓'], ['tcp_listen', 'TCP 수신 대기'], ['no_peer', '기타 소켓']
];
const labels: Record<string, string> = {
  protocol: '프로토콜', socket_address: '소켓 주소', netns: '네트워크 네임스페이스', unix_path: 'Unix 경로',
  owner_pids: '소유 PID', descriptors: '파일 디스크립터', payload_recovered_bytes: '복원 바이트',
  status_bits: '상태 비트', reply_source: '응답 출발지', reply_destination: '응답 목적지',
  mac: 'MAC 주소', interface: '인터페이스', direction: '방향', source_kind: '근거 소스',
  host_pid: '호스트 PID', fd: '파일 디스크립터', byte_length: '바이트', method_or_status: '메서드 또는 응답 상태',
  peer_pod_uid: '상대 Pod UID', paths: '후보 경로', holders: '소유 프로세스', facts: '관측값',
  reasons: '제약', calls: '저장된 호출', relation_kind: '관계 유형',
  flow_category: '흐름 유형', source_node: '출발 노드', destination_node: '목적 노드',
  source_pod_uid: '출발 Pod UID', destination_pod_uid: '목적 Pod UID',
  chain_kind: '통신 경로 유형', source_process: '출발 프로세스', destination_process: '목적 프로세스',
  reference_source: '참조 근거', socket_record_missing: '소켓 본체 기록 누락',
  service_address: '서비스 주소', summary: '복원된 기록', correlation_ids: '연관 기록 ID'
};

function endpoint(value: unknown) {
  if (typeof value === 'string') return value || '—';
  if (!value || typeof value !== 'object' || !('address' in value) || typeof value.address !== 'string' || !value.address) return '—';
  if (!('port' in value) || typeof value.port !== 'number') return value.address;
  const address = value.address.includes(':') ? '[' + value.address + ']' : value.address;
  return address + ':' + value.port;
}

function evidenceTitle(row: NetworkEvidence) {
  if (row.peer) return endpoint(row.peer);
  const paths = Array.isArray(row.details.paths) ? row.details.paths : [];
  return [row.details.unix_path, paths[0], row.details.socket_address, row.source_record_id]
    .find(value => typeof value === 'string' || typeof value === 'number')?.toString() || '저장된 기록';
}

const scopeTone: Record<NetworkScope, string> = {
  cluster: 'blue', external_candidate: 'amber', loop: 'purple', unknown: 'gray'
};

type Link = (changes: RouteParams) => string;

function scopeLabel(scope?: NetworkScope) {
  return scopes.find(([key]) => key === scope)?.[1] ?? '—';
}

function externalEvidence(kind: 'socket' | 'conntrack'): RouteParams {
  return {
    view: 'evidence', tab: 'evidence', kind: kind === 'socket' ? 'external' : kind,
    scope: kind === 'conntrack' ? externalScope : null,
    peer_id: null, peer_address: null, socket_group: null, evidence_id: null, queue_socket: null, page: null
  };
}

function ScopeBar({ counts, max }: { counts: Partial<Record<NetworkScope, number>>; max: number }) {
  return <div className="bar network-bar" aria-hidden="true">{scopes.map(([scope]) => {
    const count = counts[scope] || 0;
    return count > 0 && <i key={scope} className={scopeTone[scope]} style={{ width: 100 * count / Math.max(max, 1) + '%' }}/>;
  })}</div>;
}

function ScopeSummary({ query, scope, link, filter }: {
  query: ApiQuery<NetworkSummary>; scope?: NetworkScope; link: Link; filter: React.ReactNode;
}) {
  return <section className="panel network-scope">
    <QueryState query={query}>{data => {
      const incompleteSockets = data.socket_scopes?.unknown ?? 0;
      const missingSocketReferences = data.counts.socket_reference ?? 0;
      const unknownCount = incompleteSockets + missingSocketReferences;
      const classifiedCount = data.socket_peer_count + unknownCount;
      const scopeCounts = { ...data.socket_scopes, unknown: unknownCount };
      const separateCount = socketGroups.reduce((total, [group]) => total + (data.socket_groups[group] ?? 0), 0);
      const evidenceMetric = (label: string, count: number, changes: RouteParams) => {
        const content = <>{label} <strong>{count}</strong></>;
        return count > 0 ? <a href={link(changes)}>{content}</a> :
          <span title="해당 근거 없음">{content}</span>;
      };
      return <>
      <div className="network-scope-heading">
        <h2>통신 범위</h2>{filter}
        <span className="network-scope-total"><b>{data.counts.socket}</b> 저장된 소켓</span>
      </div>
      <p className="network-scope-basis">통신 범위 집계 근거 <b>{classifiedCount}개</b> (상대 IP 확인 {data.socket_peer_count}개, 상대 IP 미복원 소켓 {incompleteSockets}개, 소켓 본체 미복원 참조 {missingSocketReferences}개)</p>
      <ScopeBar counts={scopeCounts} max={classifiedCount}/>
      <div className="network-scopes">{scopes.map(([key, label]) => {
        const count = scopeCounts[key];
        const conntrack = key === externalScope ? data.external_candidates?.conntrack_count : undefined;
        const socketShare = count == null ? '—' : count + ' / ' + (classifiedCount ? (100 * count / classifiedCount).toFixed(1) : '0.0') + '%';
        const changes = count === 0 && conntrack ? externalEvidence('conntrack') : { scope: scope === key ? null : key, page: null };
        if (key === 'unknown') return <a key={key} className={'network-scope-unknown ' + scopeTone[key]}
          href={link(changes)} aria-current={scope === key ? 'true' : undefined}
          title="상대 IP를 복원하지 못한 연결형 소켓과 소켓 본체가 없는 FD 참조">
          <span><i className="dot" aria-hidden="true"/>{label}</span>
          <small className="network-scope-stats">
            <span>소켓 <strong>{incompleteSockets}</strong></span>
            <span>FD 참조 <strong>{missingSocketReferences}</strong></span>
          </small>
        </a>;
        if (key === externalScope) {
          const socketTarget = externalEvidence('socket');
          const conntrackTarget = externalEvidence('conntrack');
          const titleTarget = (count ?? 0) > 0 ? socketTarget : conntrack ? conntrackTarget : null;
          const titleContent = <><i className="dot" aria-hidden="true"/>{label}</>;
          return <div key={key} className={'network-scope-multi ' + scopeTone[key]}
            title="Pod, Service, 클러스터 대역으로 확인되지 않은 상대 IP">
            {titleTarget ? <a className="network-scope-title" href={link(titleTarget)}>{titleContent}</a> :
              <span>{titleContent}</span>}
            <small className="network-scope-stats network-scope-unknown-stats">
              {evidenceMetric('소켓', count ?? 0, socketTarget)}
              {evidenceMetric('conntrack', conntrack ?? 0, conntrackTarget)}
            </small>
          </div>;
        }
        return <a key={key} className={scopeTone[key]} aria-current={scope === key ? 'true' : undefined}
          href={link(changes)}>
          <span><i className="dot" aria-hidden="true"/>{label}</span>
          <small>{socketShare}</small>
        </a>;
      })}</div>
      <section className="network-socket-groups" aria-labelledby="network-socket-groups-heading">
        <h3 id="network-socket-groups-heading">별도 소켓 유형 <span>{separateCount}개</span></h3>
        <div className="network-socket-group-list">{socketGroups.map(([key, label]) =>
          <a key={key} href={link({ view: 'evidence', tab: 'evidence', kind: 'all-sockets', scope: null,
            socket_group: key, page: null })}>
            <span>{label}</span><strong>{data.socket_groups[key]}</strong><ChevronRight size={14} aria-hidden="true"/>
          </a>
        )}</div>
      </section>
    </>;
    }}</QueryState>
  </section>;
}

function UnknownEvidenceList({ kind, count, filters, link }: {
  kind: 'socket' | 'socket_reference'; count: number; filters: RouteParams; link: Link;
}) {
  const socket = kind === 'socket';
  const title = socket ? '상대 IP 미복원 소켓' : '소켓 본체 미복원 참조';
  const description = socket ? '상대 IP를 확인할 수 없는 소켓 기록' : 'FD가 가리키는 소켓 기록을 찾지 못한 경우';
  const query = useApi<NetworkEvidencePage>(count > 0 ? '/network/evidence' : null, {
    ...filters, kind, scope: 'unknown', limit: 5, offset: 0
  });
  const recordLink = (id?: string) => link({
    view: 'evidence', tab: 'evidence', kind: socket ? 'all-sockets' : kind, scope: 'unknown',
    socket_group: null, peer_id: null, peer_address: null, evidence_id: id, queue_socket: null, page: null
  });
  return <section className="panel">
    <PanelHead title={title} sub={description} end={<small>{query.data?.total ?? count}건</small>}/>
    {count === 0 ? <Empty>해당 기록이 없습니다.</Empty> :
      <QueryState query={query} fallback={<div className="live-state" role="status">기록을 불러오는 중입니다.</div>}>
        {data => data.items.length ? <>
          <div className="network-list-heading network-unresolved-columns">
            <span>{socket ? '로컬 주소' : 'FD가 가리키는 주소'}</span><span>{socket ? '연결 상태' : 'FD 참조'}</span><span/>
          </div>
          <div className="live-network-peers">
            {data.items.map(row => {
              const address = socket ? endpoint(row.local) : sourceName(row);
              const references = row.details.reference_count;
              const status = socket ? [row.details.protocol, row.state].filter(Boolean).join(' / ') || '—'
                : typeof references === 'number' ? references + '개' : '—';
              return <a key={row.evidence_id} className="network-overview-row network-unresolved-columns" href={recordLink(row.evidence_id)}>
                <span className="mono">{address === '—' ? sourceName(row) : address}<small>{row.node_name}</small></span>
                <span>{status}</span>
                <ChevronRight size={15} aria-hidden="true"/>
              </a>;
            })}
          </div>
          {data.total > data.items.length && <footer className="network-peer-pager">
            <a className="btn" href={recordLink()}>전체 기록 보기</a>
          </footer>}
        </> : <Empty>해당 기록이 없습니다.</Empty>}
      </QueryState>}
  </section>;
}

function PodDistribution({ query, link, params, scope }: {
  query: ApiQuery<NetworkSummary>; link: Link; params: UrlParams; scope?: NetworkScope;
}) {
  const count = (row: SocketDistribution) => scope ? row.scopes[scope] : row.socket_count;
  return <section className="panel">
    <PanelHead title="Pod별 통신 분포" sub="저장된 소켓의 통신 범위" end={params.pod_uid && <a className="btn"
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
            <span>{row.name || row.pod_uid || '소속 Pod 미확인'}<small>{row.namespace || row.node_name}</small></span>
            <ScopeBar counts={scope ? { [scope]: count(row) } : row.scopes} max={max}/>
            <span className="network-count">{count(row)}{row.pod_uid && <ChevronRight size={15} aria-hidden="true"/>}</span>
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
    <PanelHead title="주요 통신 상대"/>
    <QueryState query={query}>{data => {
      const max = data.items[0]?.socket_count || 1;
      return <>
        <div className="network-list-heading network-peer-columns"><span>상대 IP:포트</span><span/><span>소켓 수</span></div>
        <div className="live-network-peers" role="region" aria-label="주요 통신 상대 목록"
          tabIndex={data.items.length ? 0 : undefined}>{data.items.map(peer => {
          const address = endpoint({ address: peer.ip, port: peer.port });
          return <a key={peer.peer_id} className="network-overview-row network-peer-columns"
            href={link({ tab: 'evidence', view: null, kind: 'socket', peer_id: peer.peer_id, peer_address: address,
              page: null, evidence_id: null })}>
            <span className="network-address mono"><i className={'dot ' + scopeTone[peer.scope]} aria-hidden="true"/>{address}</span>
            <ScopeBar counts={{ [peer.scope]: peer.socket_count }} max={max}/>
            <span className="network-count">{peer.socket_count}<ChevronRight size={15} aria-hidden="true"/></span>
          </a>;
        })}
        {!data.items.length && <Empty>조건에 맞는 통신 상대가 없습니다.</Empty>}</div>
        {data.total > data.limit && <div className="network-peer-pager">
          <small>상대 {data.total}개</small><PageNav data={data} page={page} go={next => { location.hash = link({ page: next }); }}/>
        </div>}
      </>;
    }}</QueryState>
  </section>;
}

function sourceName(row: NetworkEvidence) {
  if (row.source_record_id != null) return row.kind === 'socket' ? '#' + row.source_record_id : String(row.source_record_id);
  return typeof row.details.socket_address === 'string' ? row.details.socket_address : evidenceTitle(row);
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

function socketReferenceFds(row: NetworkEvidence) {
  const descriptors = Array.isArray(row.details.descriptors) ? row.details.descriptors : [];
  return descriptors.flatMap(record => {
    if (!record || typeof record !== 'object') return [];
    const descriptor = record as Record<string, unknown>;
    if (typeof descriptor.host_pid !== 'number' || typeof descriptor.fd !== 'number') return [];
    return ['PID ' + descriptor.host_pid + ' / FD ' + descriptor.fd];
  }).join(', ') || '—';
}

function socketOwnerLabel(row: NetworkEvidence) {
  return row.owner_labels?.join(', ') || (Array.isArray(row.details.owner_pids) &&
    row.details.owner_pids.map(pid => 'PID ' + pid).join(', ')) || '—';
}

function recordCells(row: NetworkEvidence, category?: SocketCategory) {
  const local = endpoint(row.local), peer = endpoint(row.peer);
  if (row.kind === 'arp') return [peer, shown(row.details.mac), shown(row.details.interface), shown(row.state)];
  if (row.kind === 'socket_reference') return [shown(row.details.socket_address), row.node_name,
    typeof row.details.reference_count === 'number' ? row.details.reference_count + '개' : '—', '미복원'];
  if (row.kind === 'control_socket') return [strings(row.details.paths).join(', ') || '경로 미확인', row.node_name,
    controlSocketHolders(row.details.holders).join(', ') || '—', controlPeerEvidence(row)];
  if (row.kind === 'session') {
    const bytes = row.details.byte_length;
    return [sessionPod(row), shown(row.details.source_kind), shown(row.details.protocol),
      typeof bytes === 'number' ? bytes.toLocaleString() + ' B' : '—'];
  }
  if (category === 'conntrack') return [endpoint(row.details.original_destination ?? row.peer), endpoint(row.details.reply_source),
    sourceName(row), scopeLabel(row.scope)];
  if (category === 'timewait') return [local, peer, sourceName(row)];
  if (category === 'external') return [local, peer, sourceName(row)];
  if (category === 'socket') return [local, peer, fds(row), shown(row.state)];
  if (category === 'all-sockets') return [local === '—' ? evidenceTitle(row) : local, peer, shown(row.details.protocol), shown(row.state)];
  return [sourceName(row), local, evidenceTitle(row), row.peer_match === 'address_only' ? 'IP 일치' : row.state || row.node_name];
}

function sessionPod(row: NetworkEvidence, ownerProcess?: Process) {
  const saved = typeof row.details.pod_name === 'string' ? row.details.pod_name : undefined;
  return saved || row.owner_pods?.[0]?.name || ownerProcess?.pod_name || 'Pod 미확인';
}

type DistributionKind = 'arp' | 'session' | 'control_socket';

function evidenceDistribution(kind: DistributionKind, data: NetworkEvidencePage): {
  metrics: readonly Metric[]; bars?: readonly Bar[]; otherArpStates?: string;
} {
  const rows = data.items;
  if (kind === 'control_socket') {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const observed = controlPeerEvidence(row);
      counts.set(observed, (counts.get(observed) ?? 0) + 1);
    }
    const unavailable = data.features?.control_socket?.available === false && !rows.length;
    return { metrics: [['제어 소켓 기록', unavailable ? '—' : data.total] as const,
      ...controlPeerLabels.map(label => [label, unavailable ? '—' : counts.get(label) ?? 0] as const)], bars: undefined };
  }
  if (kind === 'arp') {
    const counts = countStates(rows);
    const displayedStates = ['REACHABLE', 'STALE', 'PERMANENT'];
    const bars: Bar[] = displayedStates.map(state => [state, counts[state] ?? 0]);
    const otherArpStates = Object.entries(counts).filter(([state]) => !displayedStates.includes(state))
      .sort(([left], [right]) => left.localeCompare(right)).map(([state, count]) => `${state} ${count}`).join(' / ');
    return { metrics: [['ARP', rows.length], ...bars.map(([state, count]) => [state, count] as const)], bars, otherArpStates };
  }
  const protocols = new Map<string, number>();
  let addressed = 0;
  for (const row of rows) {
    const protocol = typeof row.details.protocol === 'string' ? row.details.protocol.toLowerCase() : '';
    protocols.set(protocol, (protocols.get(protocol) ?? 0) + 1);
    if (row.local || row.peer) addressed += 1;
  }
  return { metrics: [['세션 버퍼', rows.length], ['HTTPS / TLS', (protocols.get('https') ?? 0) + (protocols.get('tls') ?? 0)],
    ['HTTP', protocols.get('http') ?? 0], ['wire_payload', protocols.get('wire_payload') ?? 0]] as const,
    bars: [['주소 있음', addressed], ['메모리 근거만', rows.length - addressed]] as readonly Bar[] };
}

function PeerSockets({ query, params, link, page, caseId }: {
  query: ApiQuery<NetworkEvidencePage>; params: UrlParams; link: Link; page: number; caseId: string;
}) {
  const first = query.data?.items[0];
  const address = first?.peer ? endpoint(first.peer) : params.peer_address || '—';
  return <>
    <section className="panel network-peer-summary">
      <div><small>상대 주소</small><p className="network-address mono">
        <i className={'dot ' + scopeTone[first?.scope || 'unknown']} aria-hidden="true"/><span>{address}</span>
      </p></div>
      <div className="network-scope-total"><b>{query.data?.total ?? '—'}</b> 소켓</div>
    </section>
    <section className="panel network-linked">
      <PanelHead title="연결 소켓" sub="저장된 커널 기록"/>
      <QueryState query={query}>{data => <>
        {data.items.length ? <div className="table-wrap" tabIndex={0} role="region" aria-label="상대별 소켓 표">
          <table className="network-linked-table">
            <thead><tr>{['소켓', '로컬 IP:포트', '소유 Pod', 'PID', 'FD', 'conntrack', 'NAT 변환 목적지'].map(label =>
              <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{data.items.map(row => <tr key={row.evidence_id}>
              <td className="mono"><a href={link({ view: 'evidence', kind: 'socket', evidence_id: row.evidence_id })}>{sourceName(row)}</a></td>
              <td className="mono">{endpoint(row.local)}</td><td>{owners(row)}</td>
              <td className="mono">{Array.isArray(row.details.owner_pids) ? row.details.owner_pids.join(', ') || '—' : '—'}</td>
              <td className="mono">{fds(row)}</td><td>—</td><td>—</td>
            </tr>)}</tbody>
          </table>
        </div> : <Empty>이 상대의 저장된 소켓이 없습니다.</Empty>}
        {data.total > data.limit && <PageNav data={data} page={page} go={next => { location.hash = link({ page: next }); }}/>}
      </>}</QueryState>
      <footer className="network-source mono">{caseId}　/　analysis.db</footer>
    </section>
  </>;
}

function socketFacts(row: NetworkEvidence, category: SocketCategory): Fact[] {
  if (category === 'conntrack') return [
    ['원본 출발지', endpoint(row.details.original_source ?? row.local)],
    ['원본 목적지', endpoint(row.details.original_destination ?? row.peer)],
    ['응답 출발지', endpoint(row.details.reply_source)], ['응답 목적지', endpoint(row.details.reply_destination)],
    ['통신 범위', scopeLabel(row.scope)],
    ['상태 비트', shown(row.details.status_bits)]
  ];
  const peer = endpoint(row.peer);
  const service = row.peer_service;
  const serviceLabel = service && peerServiceLabels[service.kind];
  const peerAddress = serviceLabel ?
    <span title={`${service.node_name} / ${service.process_name} / PID ${service.host_pid}`}>{peer} / {serviceLabel}</span> : peer;
  const addresses: Fact[] = [['로컬 주소', endpoint(row.local)], ['상대 주소', peerAddress]];
  if (category === 'timewait') return [...addresses, ['netns', shown(row.details.netns)], ['커널 주소', sourceName(row)]];
  if (category === 'external') return [...addresses, ['소유 프로세스', socketOwnerLabel(row)], ['netns', shown(row.details.netns)]];
  if (category === 'all-sockets' && row.details.unix_path) addresses.push(['Unix 경로', shown(row.details.unix_path)]);
  const fd = fds(row);
  return [...addresses, ['파일 디스크립터', fd === '—' ? fd : 'FD ' + fd], ['소켓 주소', shown(row.details.socket_address)],
    ['netns', shown(row.details.netns)], ['conntrack', shown(row.details.conntrack)]];
}

function sessionFacts(row: NetworkEvidence, ownerProcess?: Process): Fact[] {
  const pid = row.details.host_pid;
  const process = ownerProcess ? ownerProcess.comm + ' / PID ' + ownerProcess.host_pid :
    row.owner_labels?.length === 1 ? row.owner_labels[0] :
    typeof pid === 'number' ? 'PID ' + pid + ' / 프로세스 연결 미확인' : '프로세스 연결 미확인';
  const bytes = row.details.byte_length;
  const methodOrStatus = row.details.method_or_status;
  const methodLabel = typeof methodOrStatus === 'string' && /^(?:HTTP\/\d|\d{3}(?:\s|$))/.test(methodOrStatus)
    ? '응답 상태' : 'HTTP 메서드';
  const ownerId = row.owner_process_ids?.length === 1 ? row.owner_process_ids[0] : undefined;
  return [
    ['프로세스', ownerId ? <a href={href('workload', { process_id: ownerId })}>{process}</a> : process],
    ['FD', shown(row.details.fd)],
    ['호스트', shown(row.details.host_header)],
    [methodLabel, shown(methodOrStatus)],
    ['버퍼 크기', typeof bytes === 'number' ? bytes.toLocaleString() + ' B' : '—'],
    ['근거 소스', shown(row.details.source_kind)]
  ];
}

function strings(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

const controlPeerLabels = ['양쪽 소켓 확인', '상대 소켓 참조 확인', '소켓만 확인'] as const;

function controlPeerEvidence(row: NetworkEvidence) {
  const facts = strings(row.details.facts);
  if (facts.includes('bidirectional_peer_observed')) return controlPeerLabels[0];
  if (facts.includes('peer_link_observed')) return controlPeerLabels[1];
  return controlPeerLabels[2];
}

function controlSocketHolders(value: unknown, includeFds = false) {
  const holders = Array.isArray(value) ? value : [];
  return [...new Set(holders.map(holder => {
    if (!holder || typeof holder !== 'object') return '';
    const process = holder as { comm?: string; host_pid?: number; fds?: number[] };
    return [process.comm, typeof process.host_pid === 'number' ? 'PID ' + process.host_pid : '',
      includeFds && Array.isArray(process.fds) && process.fds.length ? 'FD ' + process.fds.join(', ') : ''].filter(Boolean).join(' / ');
  }).filter(Boolean))];
}

function controlSocketFacts(row: NetworkEvidence): Fact[] {
  const factLabels: Record<string, string> = {
    endpoint_candidate: '런타임 소켓 경로 후보',
    peer_link_observed: '상대 소켓 참조 확인',
    bidirectional_peer_observed: '양쪽 소켓의 참조가 서로 일치'
  };
  return [
    ['노드', row.node_name],
    ['Unix 경로 후보', strings(row.details.paths).join(', ') || '—'],
    ['소켓 보유 프로세스', controlSocketHolders(row.details.holders, true).join(', ') || '—'],
    ['연결 근거', controlPeerEvidence(row)],
    ['러드럭 기록 상태', shown(row.state)],
    ['근거 소스', strings(row.details.facts).map(fact => factLabels[fact] || fact).join(', ') || '—']
  ];
}

function EvidenceDetails({ query, selected, ownerProcess, kind, category: selectedCategory, link, overviewHref, callId }: {
  query: ApiQuery<NetworkEvidence>; selected?: NetworkEvidence; ownerProcess?: Process; kind: NetworkKind; category?: SocketCategory;
  link: Link; overviewHref: string; callId?: string;
}) {
  const currentKind = query.data?.kind ?? kind;
  const category = socketCategory(currentKind, selectedCategory);
  return <section className="panel">
    <PanelHead title={category ? socketDetailTitles[category] : detailTitles[currentKind] ?? '상세'}
      end={kind === 'session' && <a className="btn network-session-back" href={link({ evidence_id: null })}>세션 목록</a>}/>
    {!selected && !query.data && !query.loading && !query.error && <Empty>표에서 기록을 선택하세요.</Empty>}
    <QueryState query={query}>{row => {
      const socket = row.kind === 'socket';
      const socketReference = row.kind === 'socket_reference';
      const protocol = typeof row.details.protocol === 'string' ? row.details.protocol.toUpperCase() : undefined;
      const isTcp = socket && protocol === 'TCP';
      const arp = row.kind === 'arp';
      const session = row.kind === 'session';
      const title = socketReference ? '소켓 참조 ' + shown(row.details.socket_address) :
        socket ? 'Socket ' + sourceName(row) : category === 'conntrack' ? 'Conntrack ' + sourceName(row) :
        category === 'timewait' ? 'TIME_WAIT ' + sourceName(row) : session ? sessionPod(row, ownerProcess) : evidenceTitle(row);
      const owner = socket ? socketOwnerLabel(row) : '—';
      const sessionSource = sourceName(row);
      const sessionSub = sessionSource.startsWith(row.node_name + ':')
        ? sessionSource.slice(row.node_name.length + 1) : sessionSource;
      const sub = socketReference ? row.node_name + ' / kernel_fds' :
        arp ? 'ARP / neighbor ' + sourceName(row) : session ?
        sessionSub :
        row.kind === 'control_socket' ? row.node_name :
        owner !== '—' && (category === 'socket' || category === 'all-sockets') ? owner :
        [row.node_name, category ? protocol : sourceName(row)].filter(Boolean).join(' / ');
      const facts: Fact[] = socketReference ? [
        ['FD가 가리키는 소켓 주소', shown(row.details.socket_address)],
        ['소켓 본체', '저장된 커널 소켓 기록 없음'],
        ['FD 참조', socketReferenceFds(row)],
        ['근거', shown(row.details.reference_source)]
      ] : category ? socketFacts(row, category) : session ? sessionFacts(row, ownerProcess) : arp ? [
        ['MAC 주소', shown(row.details.mac)], ['인터페이스', shown(row.details.interface)],
        ['상태', shown(row.state)], ['노드', row.node_name]
      ] :
        row.kind === 'control_socket' ? controlSocketFacts(row) : [
        ['유형', kinds.find(([key]) => key === row.kind)?.[1] || row.kind],
        ['출발지', endpoint(row.local)], ['상대', endpoint(row.peer)], [row.kind === 'chain' ? '신뢰도' : '상태', shown(row.state)],
        ...Object.entries(row.details).filter(([key, value]) => value != null && (row.kind !== 'pod_relation' || key !== 'tier'))
          .map(([key, value]): [string, React.ReactNode, string] =>
          [labels[key] || key, typeof value === 'object' ?
            <pre className="live-field">{JSON.stringify(value, null, 2)}</pre> : shown(value), key])
      ];
      const socketId = session && typeof row.details.socket_evidence_id === 'string' ? row.details.socket_evidence_id : null;
      return <div className={session ? 'network-detail network-session-detail' : 'network-detail'} tabIndex={0}>
        <h3>{title}</h3>
        <p className="mono" title={session ? sessionSource : undefined}>{sub}</p>
        {selected?.peer_match === 'address_only' && <p>IP 일치 / 포트 없음</p>}
        <Facts items={facts}/>
        {row.kind === 'control_socket' && <ControlCalls key={row.evidence_id} calls={row.details.calls} selected={callId}/>}
        {isTcp && category && <div className="network-detail-actions">
          <a className="btn primary" href={link({ view: 'evidence', tab: 'queues', queue_socket: row.evidence_id, evidence_id: null })}>TCP 큐 보기</a>
        </div>}
        {(arp || session) && <div className="network-detail-actions">
          {socketId ? <a className="btn primary" href={href('network', { view: 'evidence', tab: 'evidence', kind: 'socket', evidence_id: socketId })}>연결된 소켓 보기</a> :
            <a className="btn" href={overviewHref}>Evidence</a>}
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
  const socketLabel = (row: TcpQueue) => {
    const fd = fds(row);
    return sourceName(row) + (fd === '—' ? '' : ' / FD ' + fd);
  };

  return <div className="network-queue-view">
    <Metrics items={[
      [params.peer_id ? '피어 소켓' : 'TCP 소켓', data?.total || '—'],
      ...queueMetrics.map(([key, label]) => [label, queueBytes(data?.queue_totals[key])] as const)
    ]}/>
    <div className="network-evidence-grid">
      <section className="panel">
        <PanelHead title="TCP Queues" sub={params.peer_address || '저장된 커널 기록'} end={filters}/>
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
                <thead><tr>{['소켓 / FD', '로컬 포트', ...queueMetrics.map(([, , label]) => label)].map(label =>
                  <th key={label} scope="col">{label}</th>)}</tr></thead>
                <tbody>{result.items.map(row => {
                  const active = selected?.evidence_id === row.evidence_id;
                  return <tr key={row.evidence_id} className={active ? 'network-selected' : undefined}>
                    <td><a href={link({ evidence_id: row.evidence_id })} aria-current={active ? 'true' : undefined}>{socketLabel(row)}</a></td>
                    <td>{shown(typeof row.local === 'object' ? row.local?.port : undefined)}</td>
                    {queueMetrics.map(([key]) => <td key={key}>{queueBytes(row.queue[key])}</td>)}
                  </tr>;
                })}</tbody>
              </table>
            </div>
            {!result.items.length && <Empty>데이터 없음</Empty>}
          </>}</QueryState>
        </div>
        {data && data.total > data.limit && <div className="network-record-pager">
          <PageNav data={data} page={page} go={next => go('network', { ...params, page: next, evidence_id: null })}/>
        </div>}
        <footer className="network-card-source mono"><Database size={16} aria-hidden="true"/>{caseId} / analysis.db</footer>
      </section>
      <section className="panel">
        <PanelHead title="Queue Detail"/>
        <div className="network-detail" tabIndex={0}>
          {selected ? <>
            <h3>Socket {socketLabel(selected)}</h3>
            <p className="mono">{endpoint(selected.local)} → {endpoint(selected.peer)}</p>
            <Facts items={[
              ['소유 프로세스', socketOwnerLabel(selected)],
              ...queueMetrics.map(([key, label]) => [label, queueBytes(selected.queue[key])] as const),
              ['회수 바이트', queueBytes(selected.queue.payload_recovered_bytes)],
              ['페이로드', shown(selected.queue.payload_status)]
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

function EvidenceRecords({ query, detail, params, link, kind, category, page, selected, ownerProcess, caseId, filters, bars, otherArpStates, overviewHref }: {
  query: ApiQuery<NetworkEvidencePage>; detail: ApiQuery<NetworkEvidence>; params: UrlParams; link: Link; kind: NetworkKind; category?: SocketCategory;
  page: number; selected?: NetworkEvidence; ownerProcess?: Process; caseId: string; filters: React.ReactNode;
  bars?: readonly Bar[]; otherArpStates?: string; overviewHref: string;
}) {
  const columns = category ? socketColumns[category] : kind === 'socket_reference' ?
    ['FD가 가리키는 주소', '노드', 'FD 참조', '소켓 본체'] : kind === 'session' ? ['Pod', '근거 소스', '프로토콜', '크기'] :
    kind === 'arp' ? ['IP 주소', 'MAC 주소', '인터페이스', '상태'] :
    kind === 'control_socket' ? ['Unix 소켓 경로 후보', '노드', '소켓 보유 프로세스', '연결 근거'] :
    ['기록', '로컬/출발지', '상대/대상', kind === 'chain' ? '신뢰도' : '상태'];
  const title = category === 'all-sockets' && params.scope === 'unknown' ? '상대 IP 미복원 소켓' :
    category === 'external' ? '외부 후보 소켓' :
    category === 'conntrack' && params.scope === externalScope ? '외부 후보 conntrack' :
    category ? 'Socket Records' : kind === 'arp' ? 'ARP Neighbors' : kind === 'session' ? 'HTTP & TLS Sessions' :
    kind === 'control_socket' ? '제어 소켓 기록' : kinds.find(([key]) => key === kind)?.[1];
  const source = category ? socketSources[category] : kind === 'socket_reference' ? caseId + ' / kernel_fds' :
    kind === 'arp' ? caseId + ' / kernel_arp_neighbors' :
    kind === 'session' ? caseId + ' / session_buffers' : kind === 'control_socket' ? caseId + ' / control_socket_connections' : undefined;
  const externalConntrack = category === 'conntrack' && params.scope === externalScope;
  const activeCategory = externalConntrack ? 'external' : category;
  const pager = query.data && query.data.total > query.data.limit &&
    <PageNav data={query.data} page={page} go={next => { location.hash = link({ page: next, evidence_id: null, call_id: null }); }}/>;
  const provenance = <>{source && <Database size={16} aria-hidden="true"/>}{caseId} / analysis.db</>;
  const subtitle = params.peer_address ? '상대 주소 / ' + params.peer_address : source;
  const grid = <div className={'network-evidence-grid' + (bars ? ' network-evidence-distribution' : '')}>
    <section className="panel">
      <PanelHead title={title} sub={otherArpStates ? <span title={otherArpStates}>{subtitle} / {otherArpStates}</span> : subtitle} end={filters}/>
      <div className="network-records">
        {category && <nav className="network-categories" aria-label="소켓 유형">
          {socketCategories.map(([key, label]) => <a key={key} className="btn"
            aria-current={activeCategory === key ? 'page' : undefined}
            href={link(key === 'external' ? externalEvidence('socket') : {
              kind: key, scope: externalConntrack ? null : params.scope,
              socket_group: null, page: null, evidence_id: null
            })}>{label}</a>)}
        </nav>}
        {activeCategory === 'external' && <nav className="network-external-types" aria-label="외부 후보 근거 유형">
          <a className="btn" aria-current={externalConntrack ? undefined : 'page'} href={link(externalEvidence('socket'))}>소켓</a>
          <a className="btn" aria-current={externalConntrack ? 'page' : undefined} href={link(externalEvidence('conntrack'))}>conntrack</a>
        </nav>}
        {bars && <MiniBars items={bars}/>}
        <QueryState query={query}>{data => data.items.length ?
          <div className="table-wrap" role="region" aria-label="저장된 통신 기록" tabIndex={0}>
            <table className="network-record-table">
              <thead><tr>{columns.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody>{data.items.map(row => {
                const [first, ...cells] = recordCells(row, category);
                const active = selected?.evidence_id === row.evidence_id;
                return <tr key={row.evidence_id} className={active ? 'network-selected' : undefined}>
                  <td><a href={link({ evidence_id: row.evidence_id, call_id: null })} aria-current={active ? 'true' : undefined}>{first}</a></td>
                  {cells.map((cell, index) => <td key={index}>{cell}</td>)}
                </tr>;
              })}</tbody>
            </table>
          </div> : <Empty>{data.features?.[kind]?.available === false ?
            '이 분석 결과에 해당 종류의 근거가 저장되지 않았습니다.' : '조건에 맞는 기록이 없습니다.'}</Empty>}</QueryState>
      </div>
      {kind === 'session' ? <div className="network-card-source mono network-session-footer"><span>{provenance}</span>{pager}</div> : <>
        {pager && <div className="network-record-pager">{pager}</div>}
        <footer className="network-card-source mono">{provenance}</footer>
      </>}
    </section>
    <EvidenceDetails query={detail} selected={selected} ownerProcess={ownerProcess} kind={kind} category={category}
      link={link} overviewHref={overviewHref} callId={params.call_id}/>
  </div>;
  return kind === 'session' ? <div className={'network-session-layout' + (params.evidence_id ? ' showing-session-detail' : '')}>{grid}</div> : grid;
}

export default function Network({ params: routeParams, activeCase, onPrepared }: LiveScreenProps) {
  const params = routeParams.view === 'unknown' ? { ...routeParams, view: undefined, scope: 'unknown' } : routeParams;
  const page = usePage(params);
  const podDiffView = params.view === 'pod-diff' || params.tab === 'pod-diff';
  const queueView = params.tab === 'queues';
  const evidenceView = !podDiffView && (queueView || params.view === 'evidence' || Boolean(params.evidence_id) || (params.tab === 'evidence' && !params.peer_id));
  const evidenceHome = evidenceView && params.tab === 'overview' && !params.evidence_id;
  const peerView = Boolean(params.peer_id) && !evidenceView && !podDiffView;
  const overview = !evidenceView && !peerView && !podDiffView;
  const kind = kinds.find(([key]) => key === params.kind)?.[0] ||
    kinds.find(([key]) => params.evidence_id?.startsWith(key + '_'))?.[0] || 'socket';
  const distributionKind = evidenceView && !evidenceHome && (kind === 'arp' || kind === 'session' || kind === 'control_socket') ? kind : null;
  const category = socketCategory(kind, params.kind);
  const selectedScope = distributionKind === 'control_socket' ? undefined : scopes.find(([key]) => key === params.scope);
  const scope = selectedScope?.[0];
  const unknownOverview = overview && scope === 'unknown';
  const externalConntrack = category === 'conntrack' && scope === externalScope;
  const selectedGroup = category === 'all-sockets' ? socketGroups.find(([key]) => key === params.socket_group) : undefined;
  const filters = { node: params.node, pod_uid: params.pod_uid, process_id: params.process_id };
  const link: Link = changes => href('network', { ...params, ...changes });
  const statistics = link({ view: null, tab: null, peer_id: null, peer_address: null, evidence_id: null, queue_socket: null,
    baseline_pod_uid: null, target_pod_uid: null, baseline_node: null, target_node: null,
    socket_group: null, scope: externalConntrack ? null : scope, page: null });
  const evidenceOverviewLink = href('network', { ...filters, view: 'evidence', tab: 'overview' });
  const evidenceSectionLink = (section: EvidenceSection) => section === 'diff'
    ? link({ view: 'pod-diff', tab: 'pod-diff', node: null, pod_uid: null, process_id: null,
      peer_id: null, peer_address: null, evidence_id: null, page: null })
    : link({ view: 'evidence', tab: section === 'queues' ? 'queues' : 'evidence',
      kind: section === 'queues' ? null : evidenceKinds[section], socket_group: null,
      scope: externalConntrack || section === 'unix' ? null : scope,
      peer_id: section === 'unix' ? null : params.peer_id,
      peer_address: section === 'unix' ? null : params.peer_address,
      baseline_pod_uid: null, target_pod_uid: null, baseline_node: null, target_node: null,
      page: null, evidence_id: null, queue_socket: null, call_id: null });
  const evidenceLink = peerView ? evidenceSectionLink('sockets') : scope && !unknownOverview
    ? link({ view: 'evidence', tab: 'evidence', kind: 'all-sockets', evidence_id: null, queue_socket: null, page: null })
    : evidenceOverviewLink;
  const summary = useApi<NetworkSummary>(peerView || queueView || podDiffView || distributionKind ? null : '/network/summary', filters);
  const overviewSockets = useApi<NetworkEvidencePage>(evidenceHome && summary.data && !summary.data.tcp_states ? '/network/evidence' : null,
    { ...filters, kind: 'socket', protocol: 'tcp', limit: 200 }, 0, true);
  const peers = useApi<Page<NetworkPeer>>(overview && !unknownOverview ? '/network/peers' : null, {
    ...filters, limit: 5, offset: (page - 1) * 5, scope
  });
  const recordFilters = { ...filters, limit: recordPageSize, offset: (page - 1) * recordPageSize, peer_id: params.peer_id,
    scope: !peerView && category === 'external' ? externalScope : scope };
  const queues = useApi<TcpQueuePage>(queueView ? '/network/tcp-queues' : null, {
    ...recordFilters, socket_evidence_id: params.queue_socket, offset: params.queue_socket ? 0 : recordFilters.offset
  });
  const evidenceRecords = useApi<NetworkEvidencePage>(overview || evidenceHome || queueView || podDiffView ? null : '/network/evidence', {
    ...recordFilters, kind: peerView ? 'socket' : kind, socket_group: selectedGroup?.[0],
    ...(distributionKind && { limit: 200, offset: 0 }),
    protocol: !peerView && category === 'socket' ? 'tcp' : undefined
  }, 0, Boolean(distributionKind));
  const records = distributionKind && evidenceRecords.data ? { ...evidenceRecords, data: {
    ...evidenceRecords.data,
    items: evidenceRecords.data.items.slice(recordFilters.offset, recordFilters.offset + recordPageSize),
    offset: recordFilters.offset, limit: recordPageSize
  }} : evidenceRecords;
  const distribution = distributionKind && evidenceRecords.data ? evidenceDistribution(distributionKind, evidenceRecords.data) : undefined;
  const requestedConnection = kind === 'control_socket' && params.call_id ? evidenceRecords.data?.items.find(row =>
    recoveredControlCalls(row.details.calls).some(call => call.id === params.call_id)) : undefined;
  const selected = params.evidence_id ? records.data?.items.find(row => row.evidence_id === params.evidence_id) :
    requestedConnection ?? records.data?.items[0];
  const recordId = params.evidence_id || selected?.evidence_id;
  const detail = useApi<NetworkEvidence>(evidenceView && !queueView && recordId ? '/network/evidence/' + encodeURIComponent(recordId) : null);
  const ownerRow = detail.data ?? selected;
  const sessionOwnerId = ownerRow?.kind === 'session' && ownerRow.owner_process_ids?.length === 1 ? ownerRow.owner_process_ids[0] : undefined;
  const ownerProcess = useApi<Process>(sessionOwnerId ? '/processes/' + encodeURIComponent(sessionOwnerId) : null);
  if (useScreenPreparation(onPrepared, summary, overviewSockets, peers, queues, records, detail)) return null;
  const nodeFilter = <NodeFilter nodes={activeCase.nodes} selected={params.node} onChange={node => go('network', {
    ...params, node, pod_uid: null, process_id: null, page: null, evidence_id: null, queue_socket: null, call_id: null
  })}/>;
  const recordControls = <div className="live-actions live-network-filters">{nodeFilter}
    {params.peer_id && <a className="btn" href={link({ view: null, tab: 'evidence', kind: 'socket', page: !queueView && kind === 'socket' ? params.page : null, evidence_id: null, queue_socket: null })}>연결 소켓</a>}
    {scope && <a className="btn" href={link({ scope: null, page: null, evidence_id: null, queue_socket: null })}>통신 범위 해제</a>}
    {selectedGroup && <a className="btn" href={link({ socket_group: null, page: null, evidence_id: null, queue_socket: null })}>소켓 유형 해제</a>}
    {params.pod_uid && <a className="btn" href={link({ pod_uid: null, page: null, evidence_id: null, queue_socket: null })}>Pod 필터 해제</a>}
    {params.process_id && <a className="btn" href={link({ process_id: null, page: null, evidence_id: null, queue_socket: null })}>프로세스 필터 해제</a>}
  </div>;
  return <div className="network-screen live-screen">
    <Title end={evidenceView || podDiffView ? <nav className="tabs network-tabs" aria-label="네트워크 탭">
        <a className={evidenceHome ? 'active' : undefined} aria-current={evidenceHome ? 'page' : undefined} href={evidenceOverviewLink}>Overview</a>
        {evidenceSections.map(([section, label]) => {
          const active = section === 'diff' ? podDiffView : !podDiffView && !evidenceHome &&
            (section === 'queues' ? queueView : !queueView && (evidenceKinds[section] === kind || (section === 'sockets' && (Boolean(category) || kind === 'socket_reference'))));
          return <a key={section} className={active ? 'active' : undefined} aria-current={active ? 'page' : undefined}
            href={evidenceSectionLink(section)}>{label}</a>;
        })}
      </nav> :
      <div className={'network-actions' + (peerView ? ' network-peer-actions' : '')}>
        {peerView && <a className="btn" href={statistics}>통계로 돌아가기</a>}
        {overview && params.process_id && <a className="btn" href={href('network')}>전체 통신 보기</a>}
        {unknownOverview && params.pod_uid && !params.process_id && <a className="btn" href={link({ pod_uid: null, page: null })}>Pod 전체</a>}
        <a className="btn" href={evidenceLink}>Evidence</a>
      </div>}>{evidenceHome ? 'Evidence' : 'Network'}</Title>
    <div className="network-body" key={[params.view, params.tab, params.kind, params.peer_id].join('/')}>
    {podDiffView ? <PodDiff params={params} caseId={activeCase.case_id} link={link}/> : evidenceHome ?
      <QueryState query={summary}>{data => {
        const tcpCount = data.tcp_socket_count ?? overviewSockets.data?.total;
        const tcpStates = data.tcp_states ?? (overviewSockets.data && countStates(overviewSockets.data.items));
        return <>
          <Metrics items={[
            ['TCP 소켓', tcpCount ?? '—'], ['TIME_WAIT', data.counts.timewait],
            ['conntrack', data.counts.conntrack], ['ARP', data.counts.arp]
          ]}/>
          <NetworkEvidenceOverview source={activeCase.case_id} stateSource="analysis.db"
            nodes={activeCase.nodes.filter(node => !params.node || params.node === node.id).map(node => node.name).join(' / ')}
            tcpCount={tcpCount} tcpStates={tcpStates}
            sectionLink={evidenceSectionLink} indicatorsLink={href('indicators')}/>
        </>;
      }}</QueryState> : overview ? <>
        <ScopeSummary query={summary} scope={scope} link={link} filter={nodeFilter}/>
        <div className="network-evidence-grid network-overview-grid live-network-overview">
          {unknownOverview ? <QueryState query={summary}>{data => <>
            <UnknownEvidenceList kind="socket" count={data.socket_scopes?.unknown ?? 0} filters={filters} link={link}/>
            <UnknownEvidenceList kind="socket_reference" count={data.counts.socket_reference ?? 0} filters={filters} link={link}/>
          </>}</QueryState> : <>
            <PodDistribution query={summary} params={params} scope={scope} link={link}/>
            <PeerList query={peers} link={link} page={page}/>
          </>}
        </div>
    </> : peerView ? <PeerSockets query={records} params={params} link={link} page={page} caseId={activeCase.case_id}/>
      : queueView ? <TcpQueues query={queues} params={params} link={link} page={page} caseId={activeCase.case_id} filters={recordControls}/>
      : <>
        {distributionKind ? distribution && <Metrics items={distribution.metrics}/> : <QueryState query={summary}>{data => <Metrics items={(category === 'external' || externalConntrack) ? [
            ['외부 후보 소켓', data.socket_scopes?.external_candidate ?? 0],
            ['외부 후보 conntrack', data.external_candidates?.conntrack_count ?? 0]
          ] : scope === 'unknown' &&
          (category === 'all-sockets' || category === 'socket' || kind === 'socket_reference') ? [
            ['상대 IP 미복원 소켓', data.socket_scopes?.unknown ?? 0],
            ['소켓 본체 미복원 참조', data.counts.socket_reference ?? 0]
          ] : [
          kind === 'socket_reference' ? ['소켓 본체 미복원 참조', data.counts.socket_reference ?? '—'] :
          selectedGroup ? [selectedGroup[1], data.socket_groups[selectedGroup[0]]] :
            category === 'all-sockets' && selectedScope ? [selectedScope[1] + ' 소켓', data.socket_scopes?.[selectedScope[0]] ?? '—'] :
            category && category !== 'all-sockets' ? ['TCP 소켓', data.tcp_socket_count ?? '—'] : ['소켓', data.counts.socket],
          ['TIME_WAIT', data.counts.timewait],
          ['conntrack', data.counts.conntrack],
          ['ARP', data.counts.arp]
        ]}/>}</QueryState>}
        <EvidenceRecords query={records} detail={detail} params={params} link={link}
          kind={kind} category={category} page={page} selected={selected}
          ownerProcess={ownerProcess.data?.id === sessionOwnerId ? ownerProcess.data : undefined}
          caseId={activeCase.case_id} filters={recordControls} bars={distribution?.bars}
          otherArpStates={distribution?.otherArpStates} overviewHref={evidenceOverviewLink}/>
      </>}
    </div>
  </div>;
}
