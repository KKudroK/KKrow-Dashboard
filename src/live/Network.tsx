import React from 'react';
import { BackLink, Empty, Facts, Metrics, PanelHead, Title, go, href } from '../ui';
import { pageSize, usePage, useApi, QueryState, ResultList, RecordLink, shown, type ApiQuery } from './api';
import type {
  CaseSummary, NetworkEndpoint, NetworkEvidence, NetworkEvidencePage, NetworkKind,
  NetworkPeer, NetworkScope, NetworkSummary, Page, RouteParams, UrlParams
} from './contracts';
import '../Network.css';

const kinds: [NetworkKind, string][] = [
  ['socket', '소켓'], ['timewait', 'TIME_WAIT'], ['conntrack', 'conntrack'], ['arp', 'ARP'],
  ['session', '세션'], ['control_socket', '제어 소켓'], ['pod_relation', 'Pod 관계']
];
const scopes: [NetworkScope, string][] = [
  ['loop', '루프백'], ['cluster', '클러스터'], ['external_candidate', '외부 후보'], ['unknown', '미확인']
];
const labels: Record<string, string> = {
  protocol: '프로토콜', socket_address: '소켓 주소', netns: '네트워크 네임스페이스', unix_path: 'Unix 경로',
  owner_pids: '소유 PID', descriptors: '파일 디스크립터', payload_recovered_bytes: '복원 바이트',
  status_bits: '상태 비트', reply_source: '응답 출발지', reply_destination: '응답 목적지',
  mac: 'MAC 주소', interface: '인터페이스', direction: '방향', source_kind: '근거 유형',
  host_pid: '호스트 PID', fd: '파일 디스크립터', byte_length: '바이트', method_or_status: '메서드 또는 응답 상태',
  peer_pod_uid: '상대 Pod UID', paths: '후보 경로', holders: '소유 프로세스', facts: '관측값',
  reasons: '제약', calls: '저장된 호출', relation_kind: '관계 유형', tier: '근거 등급',
  flow_category: '흐름 유형', source_node: '출발 노드', destination_node: '목적 노드',
  source_pod_uid: '출발 Pod UID', destination_pod_uid: '목적 Pod UID'
};

function endpoint(value?: NetworkEndpoint | string | null) {
  if (typeof value === 'string') return value;
  if (!value?.address) return '—';
  if (value.port == null) return value.address;
  const address = value.address.includes(':') ? '[' + value.address + ']' : value.address;
  return address + ':' + value.port;
}

function evidenceTitle(row: NetworkEvidence) {
  if (row.peer) return endpoint(row.peer);
  const paths = Array.isArray(row.details.paths) ? row.details.paths : [];
  return [row.details.unix_path, paths[0], row.details.socket_address, row.source_record_id]
    .find(value => typeof value === 'string' || typeof value === 'number')?.toString() || '저장된 통신 근거';
}

function Evidence({ query, back }: { query: ApiQuery<NetworkEvidence>; back: string }) {
  return <section className="panel">
    <PanelHead title="통신 근거 상세" end={<BackLink to={back}>목록으로</BackLink>}/>
    <QueryState query={query}>{row => <div className="detail-body">
      <h3>{evidenceTitle(row)}</h3>
      <Facts items={[
        ['유형', kinds.find(([key]) => key === row.kind)?.[1] || row.kind], ['노드', shown(row.node_name)],
        ['원본 레코드', shown(row.source_record_id)], ['출발지', endpoint(row.local)],
        ['상대', endpoint(row.peer)], ['상태', shown(row.state)],
        ...Object.entries(row.details).filter(([, value]) => value != null).map(([key, value]): [string, React.ReactNode, string] =>
          [labels[key] || key, typeof value === 'object' ?
            <pre className="live-field">{JSON.stringify(value, null, 2)}</pre> : shown(value), key])
      ]}/>
      <div className="live-actions">
        {row.owner_process_ids?.map((id, i) =>
          <a key={id} className="btn" href={href('workload', { process_id: id })}>소유 프로세스 {i + 1}</a>)}
        {row.related_indicator_ids?.map((id, i) =>
          <a key={id} className="btn" href={href('indicators', { indicator_id: id })}>관련 지표 {i + 1}</a>)}
      </div>
    </div>}</QueryState>
  </section>;
}

export default function Network({ params, activeCase }: { params: UrlParams; activeCase: CaseSummary }) {
  const page = usePage(params);
  const tab = params.tab === 'evidence' ? 'evidence' : 'peers';
  const kind = params.kind || 'socket';
  const filters = { node: params.node, pod_uid: params.pod_uid, process_id: params.process_id };
  const pagination = { limit: pageSize, offset: (page - 1) * pageSize };
  const link = (changes: RouteParams) => href('network', { ...params, ...changes });
  const summary = useApi<NetworkSummary>('/network/summary', filters);
  const peers = useApi<Page<NetworkPeer>>(tab === 'peers' ? '/network/peers' : null, {
    ...filters, ...pagination, scope: params.scope
  });
  const evidence = useApi<NetworkEvidencePage>(tab === 'evidence' ? '/network/evidence' : null, {
    ...filters, ...pagination, kind, peer_id: params.peer_id
  });
  const detail = useApi<NetworkEvidence>(params.evidence_id && '/network/evidence/' + encodeURIComponent(params.evidence_id));
  const kindsForView = params.peer_id ? kinds.filter(([key]) => key !== 'control_socket') : kinds;
  return <div className="network-screen live-screen">
    <Title sub={params.process_id ? '선택한 프로세스의 통신 근거' : undefined}
      end={params.process_id && <a className="btn" href={href('network')}>전체 통신 보기</a>}>Network</Title>
    <QueryState query={summary}>{data => <Metrics items={kinds.slice(0, 5).map(([key, label], i) =>
      [label, data.counts[key], ['blue', 'purple', 'amber'][i % 3]])}/>}</QueryState>
    <div className="live-actions live-tabs">
      <a className="btn" aria-current={tab === 'peers' ? 'page' : undefined}
        href={link({ tab: 'peers', peer_id: null, peer_address: null, evidence_id: null, page: null })}>통신 상대</a>
      <a className="btn" aria-current={tab === 'evidence' ? 'page' : undefined}
        href={link({ tab: 'evidence', peer_id: null, peer_address: null, evidence_id: null, page: null })}>통신 근거</a>
    </div>
    <div className="ioc-grid">
      <section className="panel">
        <PanelHead title={tab === 'peers' ? '통신 상대' : '통신 근거'}
          sub={params.peer_address ? '상대 주소 ' + params.peer_address : undefined}
          end={<div className="live-actions">
            <label className="live-filter">노드<select value={params.node || ''} onChange={e =>
              go('network', { ...params, node: e.target.value, page: null, evidence_id: null })}>
              <option value="">전체</option>{activeCase.nodes.map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
            </select></label>
            {tab === 'peers' ?
              <label className="live-filter">범위<select value={params.scope || ''} onChange={e =>
                go('network', { ...params, scope: e.target.value, page: null, evidence_id: null })}>
                <option value="">전체</option>{scopes.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label> :
              <label className="live-filter">근거<select value={kind} onChange={e =>
                go('network', { ...params, kind: e.target.value, page: null, evidence_id: null })}>
                {kindsForView.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select></label>}
          </div>}/>
        {params.peer_id && <div className="pad-inline"><a className="btn"
          href={link({ peer_id: null, peer_address: null, page: null, evidence_id: null })}>상대 주소 필터 해제</a></div>}
        {tab === 'peers' ?
          <QueryState query={peers}>{data => <ResultList data={data} page={page}
            go={page => go('network', { ...params, page, evidence_id: null })}
            empty="조건에 맞는 통신 상대가 없습니다."
            render={row => {
              const address = endpoint({ address: row.ip, port: row.port });
              return <RecordLink key={row.peer_id} title={address} subtitle={scopes.find(([k]) => k === row.scope)?.[1]}
                end={row.socket_count + '개'} to={link({ tab: 'evidence', kind: 'socket', peer_id: row.peer_id,
                  peer_address: address, page: null, evidence_id: null })}/>;
            }}/>}</QueryState> :
          <QueryState query={evidence}>{data => <ResultList data={data} page={page}
            go={page => go('network', { ...params, page, evidence_id: null })}
            empty={data.features?.control_socket?.available === false ?
              '이 분석 결과에서 제어 소켓 근거를 사용할 수 없습니다.' : '조건에 맞는 기록이 없습니다.'}
            render={row => <RecordLink key={row.evidence_id} title={evidenceTitle(row)}
              subtitle={row.peer_match === 'address_only' ? row.node_name + ' / IP 일치, 포트 없음' : row.node_name}
              end={row.state || (typeof row.details.protocol === 'string' ? row.details.protocol : undefined)}
              current={row.evidence_id === params.evidence_id} to={link({ evidence_id: row.evidence_id })}/>}/>}</QueryState>}
      </section>
      {params.evidence_id ? <Evidence query={detail} back={link({ evidence_id: null })}/> :
        <section className="panel"><PanelHead title="통신 근거 상세"/>
          <Empty>{tab === 'peers' ? 'IP와 포트가 표시된 통신 상대를 선택하세요.' : '기록을 선택하세요.'}</Empty>
        </section>}
    </div>
  </div>;
}
