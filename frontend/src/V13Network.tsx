import { useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { Empty, Pager, PanelHead, Title, go, href } from './ui';
import { useCollection } from './useCollection';
import { NetworkSkeleton } from './Skeleton';
import V13NetworkEvidence from './V13NetworkEvidence';
import FilterMenu from './FilterMenu';
import HelpTip from './live/HelpTip';
import { apiUrl, canonicalIp, endpoint, externalConntrack, evidenceLink, evidenceTab, knownInternalFlows, knownInternalServices, matchesPeer, missingSocketReferences, networkFilters, rowKey, scopeOptions, separateSocketGroup, separateSocketGroups, socketScope, tables, useNetworkRead, type InternalSocketEvidence, type Row } from './networkEvidenceV13';
import type { UrlParams } from './routeTypes';
import './Network.css';

type Socket = Row & {
  node_id: string; dst_ip: string | null; dst_port: number | null;
  owners: { pod_uid: string | null; pod_name: string | null; host_pid: number; fd: number }[];
};
type Bucket = { label: string; count: number; scopes: Record<string, number>; node?: string; pod?: string; namespace?: string; ip?: string; port?: string };
const percent = (count: number, total: number) => total ? 100 * count / total : 0;
const externalCandidateHelp = [
  '소켓은 커널 소켓에서 복원한 상대 IP를 봅니다.',
  'conntrack은 노드의 연결 추적 기록에서 목적지 IP를 봅니다.',
  '수집된 Pod와 Service IP는 클러스터 내부로 분류합니다.',
  '소켓은 같은 노드의 conntrack에서 내부 Pod로 연결된 서비스 IP, 포트, 프로토콜이 일치하는 경우도 내부로 분류합니다.',
  '개별 연결의 conntrack이나 양쪽 소켓에서 내부 상대가 확인된 경우도 포함합니다.',
].join(' ');
const unknownScopeHelp = [
  '소켓은 본체를 복원했지만 상대 IP가 없거나 해석되지 않은 기록입니다.',
  'FD 참조는 파일 디스크립터가 가리키는 주소에 해당하는 소켓 본체를 같은 노드에서 찾지 못한 경우입니다.',
].join('\n\n');

function SocketBar({ counts, max }: { counts: Record<string, number>; max: number }) {
  return <span className="bar network-bar" aria-hidden="true">
    {scopeOptions.map(([id,,color]) => <i key={id} className={color} style={{width:percent(counts[id] || 0, max) + '%'}}/>)}
  </span>;
}

function Distribution({ title, column, buckets, page, onPage, to, podView, activePod, resetPod }: {
  title: string; column: string; buckets: Bucket[]; page?: number; onPage?: (n: number) => void; to: (b: Bucket) => string;
  podView?: boolean; activePod?: string; resetPod?: string;
}) {
  const size = 5;
  const columns = podView ? 'network-pod-columns' : 'network-peer-columns';
  const current = Math.min(Math.max(1, Math.floor(page ?? 1) || 1), Math.max(1, Math.ceil(buckets.length / size)));
  const visible = podView ? buckets : buckets.slice((current - 1) * size, current * size);
  const isPod = columns === 'network-pod-columns';
  return <section className="panel"><PanelHead title={title} sub={isPod ? '저장된 소켓의 통신 범위' : undefined}
    end={resetPod && <a className="btn" href={resetPod}>Pod 전체</a>}/>
    <div className={`network-list-heading ${columns}`}><span>{column}</span><span>{isPod && '통신 범위'}</span><span>{isPod ? '소켓' : '소켓 수'}</span></div>
    <div className={isPod ? 'live-network-pods' : 'live-network-peers'} role="region" aria-label={title} tabIndex={buckets.length ? 0 : undefined}>
    {visible.map(b => <a key={JSON.stringify([b.node, b.pod, b.ip, b.port])}
      className={'network-overview-row ' + columns} href={to(b)} aria-current={isPod && b.pod === activePod ? 'true' : undefined}>
      {b.ip ? <span className="network-address"><i className={'dot ' + scopeOptions.find(([id]) => b.scopes[id])?.[2]} aria-hidden="true"/>{b.label}</span>
        : <span>{b.label}<small>{b.namespace || b.node}</small></span>}
      <SocketBar counts={b.scopes} max={buckets[0].count}/>
      <span className="network-count mono">{b.count}<ChevronRight size={15}/></span>
    </a>)}
    {!buckets.length && <Empty>저장된 기록이 없습니다.</Empty>}
    </div>
    {!isPod && onPage && buckets.length > size && <Pager dragSelector=".live-network-peers, .network-list-heading"
      page={current} size={size} total={buckets.length} onChange={onPage}/>}
  </section>;
}

function PeerSockets({ params, sockets, caseId, addresses, internal, scopeLabel }: { params: UrlParams; sockets: readonly Socket[]; caseId: string; addresses: ReadonlySet<string>; internal: InternalSocketEvidence; scopeLabel?: string }) {
  const rows = sockets.filter(row => matchesPeer(row, params.peerIp, params.peerPort));
  const scope = { ...networkFilters(params), workload_pod: params.workload_pod };
  const peer = { ...scope, peerIp: params.peerIp, peerPort: params.peerPort };
  const classifications = new Set(rows.map(row => socketScope(row, addresses, internal)));
  if (!classifications.size) classifications.add(socketScope({dst_ip: params.peerIp}, addresses));
  const tone = scopeOptions.find(([id]) => classifications.has(id))?.[2];
  return <div className="network-screen live-screen"><Title sub={scopeLabel} end={<div className="network-actions network-peer-actions">
    <a className="btn" href={href('network', scope)}>통계로 돌아가기</a>
    <a className="btn" href={evidenceLink('sockets', peer, {kind:'all-sockets'})}>Evidence</a>
    <a className="btn" href={evidenceLink('queues', peer)}>TCP Queues</a>
  </div>}>Network</Title><div className="network-body">
    <section className="panel network-peer-summary"><div><small>상대 주소</small>
      <p className="network-address mono"><i className={'dot ' + tone}/>{endpoint(params.peerIp,params.peerPort)}</p></div>
      <div className="network-scope-total"><b>{rows.length}</b> 소켓</div></section>
    <section className="panel network-linked"><PanelHead title="연결 소켓" sub="저장된 커널 기록"/>
      {rows.length ? <div className="table-wrap network-scroll-list" role="region" aria-label="상대별 소켓 표" tabIndex={0}>
        <table className="network-linked-table"><thead><tr>{['소켓','로컬 IP:포트','소유 Pod','PID','FD','conntrack','NAT 변환 목적지'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => {
            const key = rowKey(row,tables.sockets);
            const pods = row.owners.map(o => o.pod_name || o.pod_uid).filter(Boolean);
            return <tr key={key}><td><a href={evidenceLink('sockets',peer,{kind:'all-sockets',row:key})}>{String(row.sock_addr)}</a></td>
              <td>{endpoint(row.src_ip,row.src_port)}</td><td>{[...new Set(pods)].join(', ') || '—'}</td>
              <td>{[...new Set(row.owners.map(o=>o.host_pid))].join(', ') || '—'}</td><td>{row.owners.map(o=>o.fd).join(', ') || '—'}</td>
              <td>—</td><td>—</td></tr>;
          })}</tbody></table></div> : <Empty>이 상대의 저장된 소켓이 없습니다.</Empty>}
      <footer className="network-source mono">{caseId} / analysis.db</footer></section>
  </div></div>;
}

export default function V13Network({ params, caseId, nodes }: { params: UrlParams; caseId: string; nodes: {node_id:string; node_name:string}[] }) {
  const filters = networkFilters(params);
  const scope = { ...filters, workload_pod: params.workload_pod };
  const result = useCollection<Socket>(apiUrl('sockets', filters));
  const unknown = params.view === 'unknown';
  const evidence = !unknown && (params.view === 'evidence' || params.view === 'pod-diff' || !!(params.tab || params.evidence_id));
  const peerView = params.view === 'peer' && !!params.peerIp;
  const needsRefs = (!evidence && !peerView) || params.kind === 'socket_reference';
  const processResult = useNetworkRead<{ total: number; items: { comm: string | null; pod_uid: string | null }[] }>(
    scope.pid ? apiUrl('processes', {node: scope.node, pid: scope.pid, limit: 1}) : undefined
  );
  const processPage = processResult?.data;
  const pods = useCollection<Row>(apiUrl('pods'));
  const findPodName = (uid: string | undefined) => {
    const name = uid && pods?.items?.find(p => p.pod_uid === uid && (!scope.node || p.node_id === scope.node))?.pod_name;
    return typeof name === 'string' ? name : undefined;
  };
  const nodeLabel = nodes.find(n => n.node_id === scope.node)?.node_name || scope.node || '전체 노드';
  const processName = processPage && processPage.total > 1 ? '프로세스 ' + processPage.total + '개' : processPage?.items[0]?.comm;
  const scopeLabel = scope.pid ? [nodeLabel, processName, 'PID ' + scope.pid].filter(Boolean).join(' / ') :
    scope.pod ? [nodeLabel, findPodName(scope.pod) || scope.pod, 'Pod 전체'].join(' / ') : undefined;
  const refs = useCollection<Row>(needsRefs ? apiUrl('socket-references', filters) : undefined);
  const nodeEvidenceInScope = !scope.pod && !scope.pid;
  const nodeSockets = useCollection<Row>(!nodeEvidenceInScope && result?.items ? apiUrl('sockets', {node:scope.node}) : undefined);
  const capturedSockets = nodeEvidenceInScope ? result : nodeSockets;
  const unmatched = useMemo(() => missingSocketReferences(refs?.items || [], capturedSockets?.items || []), [refs, capturedSockets]);
  const config = useNetworkRead<{ service_ips: string[] }>(apiUrl('network-config'));
  const dnat = useCollection<Row>(apiUrl('peer-relations', {kind:'conntrack_dnat'}));
  const connections = useCollection<Row>(apiUrl('conntrack', {node:scope.node}));
  const podAddresses = useMemo(() => new Set((pods?.items || []).map(p => canonicalIp(p.pod_ip))
    .filter((ip): ip is string => ip != null)), [pods]);
  const addresses = useMemo(() => new Set([...podAddresses, ...(config?.data?.service_ips || [])
    .map(canonicalIp).filter((ip): ip is string => ip != null)]), [podAddresses, config]);
  const services = useMemo(() => knownInternalServices(dnat?.items || []), [dnat]);
  const internal = useMemo(() => ({ services, flows: knownInternalFlows(capturedSockets?.items || [], connections?.items || [], podAddresses) }),
    [services, capturedSockets, connections, podAddresses]);
  const podNamespaces = useMemo(() => new Map((pods?.items || []).flatMap(pod =>
    typeof pod.pod_namespace === 'string' ? [[JSON.stringify([pod.node_id, pod.pod_uid]), pod.pod_namespace] as const] : [])), [pods]);
  const statsView = !evidence && !peerView && params.view !== 'unknown';
  const externalCount = useMemo(() => statsView && nodeEvidenceInScope ? connections?.items?.filter(row => externalConntrack(row,addresses)).length : undefined,
    [statsView, nodeEvidenceInScope, connections, addresses]);
  const selectedScope = statsView && (params.scope === 'loop' || params.scope === 'cluster') ? params.scope : undefined;
  const summary = useMemo(() => {
    const pods = new Map<string, Bucket>(), peers = new Map<string, Bucket>();
    let withPeer = 0;
    const scopes: Record<string, number> = {};
    const groups: Record<string, number> = {};
    for (const socket of result?.items || []) {
      const ip = canonicalIp(socket.dst_ip);
      const group = separateSocketGroup(socket,ip);
      if (group) {
        groups[group] = (groups[group] || 0) + 1;
        continue;
      }
      const scope = socketScope(socket, addresses, internal, ip);
      scopes[scope] = (scopes[scope] || 0) + 1;
      if (ip && scope !== 'unknown') withPeer++;
      if (selectedScope && selectedScope !== scope) continue;
      const seen = new Set<string>();
      for (const owner of socket.owners) {
        if (!owner.pod_uid || seen.has(owner.pod_uid)) continue;
        seen.add(owner.pod_uid);
        const id = JSON.stringify([socket.node_id, owner.pod_uid]);
        const bucket: Bucket = pods.get(id) || { count: 0, scopes: {}, label: owner.pod_name || owner.pod_uid, node: socket.node_id, pod: owner.pod_uid, namespace: podNamespaces.get(id) };
        bucket.scopes[scope] = (bucket.scopes[scope] || 0) + 1;
        bucket.count++;
        pods.set(id, bucket);
      }
      if (!ip || scope === 'unknown') continue;
      const port = socket.dst_port?.toString();
      const id = JSON.stringify([ip, port]);
      const address = port ? (ip.includes(':') ? '[' + ip + ']' : ip) + ':' + port : ip;
      const bucket: Bucket = peers.get(id) || { label: address, ip, port, count: 0, scopes: {} };
      bucket.scopes[scope] = (bucket.scopes[scope] || 0) + 1;
      bucket.count++;
      peers.set(id, bucket);
    }
    const sorted = (items: Map<string, Bucket>) => [...items.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    return { pods: sorted(pods), peers: sorted(peers), withPeer, scopes, groups };
  }, [result, addresses, internal, selectedScope, podNamespaces]);
  const total = result?.items?.length;
  let emptySocketsLabel: string | undefined;
  if (scope.pid && total === 0) {
    if (scope.pod) emptySocketsLabel = '선택한 Pod와 프로세스 범위에 저장된 소켓이 없습니다.';
    else if (!scope.node || (processPage?.total ?? 0) > 1) emptySocketsLabel = '선택한 PID 범위에 저장된 소켓이 없습니다.';
    else emptySocketsLabel = '이 프로세스에 저장된 소켓이 없습니다.';
  } else if (scope.pod && total === 0) emptySocketsLabel = '이 Pod에 저장된 소켓이 없습니다.';
  const resolveDiffPod = evidence && evidenceTab(params) === 'diff' && params.group !== 'relations'
    && scope.pid && !scope.workload_pod && !scope.pod;
  const failure = result?.error || pods?.error || config?.error || dnat?.error || refs?.error || nodeSockets?.error || connections?.error || (resolveDiffPod && processResult?.error);
  if (failure) return <div className="network-screen"><Title sub={scopeLabel}>Network</Title><p className="v13-error" role="alert">{failure}</p></div>;
  if (!result || !capturedSockets || !pods || !config || !dnat || !connections || (needsRefs && !refs) || (resolveDiffPod && !processPage)) return <NetworkSkeleton/>;
  const sockets = result.items || [];
  if (peerView) return <PeerSockets params={params} sockets={sockets} addresses={addresses} internal={internal} caseId={caseId} scopeLabel={scopeLabel}/>;
  if (evidence) {
    const workloadPod = scope.workload_pod || (resolveDiffPod && processPage?.total === 1 ? processPage.items[0]?.pod_uid : undefined);
    const diffPod = workloadPod || scope.pod;
    return <V13NetworkEvidence params={workloadPod ? {...params, workload_pod: workloadPod} : params} diffPodName={findPodName(diffPod)}
      sockets={sockets} unmatched={unmatched} addresses={addresses} internal={internal}
      connectionRows={connections.items || []} caseId={caseId} nodes={nodes} scopeLabel={scopeLabel} emptySocketsLabel={emptySocketsLabel}/>;
  }
  const incomplete = summary.scopes.unknown || 0;
  const classified = summary.withPeer + incomplete + unmatched.length;
  const scopeCounts = { ...summary.scopes, unknown: incomplete + unmatched.length } as Record<string,number>;
  const unknownTypes = [
    ['all-sockets', '상대 IP 미복원 소켓', incomplete, '연결 기록은 있지만 상대 IP가 없거나 해석되지 않은 소켓입니다.'],
    ['socket_reference', '소켓 본체 미복원 참조', unmatched.length, 'FD가 가리키는 소켓 주소에 해당하는 소켓 기록이 없습니다.'],
  ] as const;
  return <div className="network-screen live-screen">
    <Title sub={scopeLabel} end={unknown ? <a className="btn" href={href('network',scope)}>통신 범위로 돌아가기</a> : <div className="network-actions">
      {(scope.node || scope.pid || scope.pod) && <a className="btn" href={href('network')}>전체 보기</a>}
      {selectedScope && <a className="btn" href={href('network',scope)}>통신 범위 해제</a>}
      <a className="btn" href={evidenceLink('overview', scope)}>Evidence</a>
    </div>}>{unknown ? '미확인 근거' : 'Network'}</Title>
    <div className="network-body">{result?.error ? <Empty>{result.error}</Empty> : total === undefined ? <Empty>소켓을 불러오는 중입니다.</Empty> : <>
      {!unknown && <section className="panel network-scope"><div className="network-scope-heading"><h2>통신 범위</h2>
        <FilterMenu name="노드" allLabel="전체 노드" options={nodes.map(n => ({id:n.node_id,name:n.node_name || n.node_id}))} selected={scope.node} onChange={node => go('network',{node})}/>
        <span className="network-scope-total">{emptySocketsLabel || <><b>{total}</b> 저장된 소켓</>}</span></div>
        <p className="network-scope-basis">통신 범위 집계 근거 <b>{classified}개</b> (상대 IP 확인 {summary.withPeer}개, 상대 IP 미복원 소켓 {incomplete}개, 소켓 본체 미복원 참조 {unmatched.length}개)</p>
        <div className="bar network-bar">{scopeOptions.map(([id,,color]) =>
          <i key={id} className={color} style={{width:percent(scopeCounts[id] || 0, classified) + '%'}}/>)}</div>
        <div className="network-scopes">
          {scopeOptions.map(([id,label,color]) => id === 'external_candidate' ? <div key={id} className={'network-scope-multi '+color}>
            <span className="network-scope-label">
              {scopeCounts[id] || externalCount
                ? <a className="network-scope-title" href={evidenceLink('sockets',scope,{kind:scopeCounts[id] ? 'external' : 'conntrack',scope:id})}>
                  <i className="dot" aria-hidden="true"/>{label}</a>
                : <span className="network-scope-title"><i className="dot" aria-hidden="true"/>{label}</span>}
              <HelpTip text={externalCandidateHelp}/>
            </span>
            <small className="network-scope-stats network-scope-unknown-stats">
              {scopeCounts[id] ? <a href={evidenceLink('sockets',scope,{kind:'external',scope:id})}>소켓 <strong>{scopeCounts[id]}</strong></a>
                : <span>소켓 <strong>0</strong></span>}
              {externalCount ? <a href={evidenceLink('sockets',scope,{kind:'conntrack',scope:id})}>conntrack <strong>{externalCount}</strong></a>
                : <span>conntrack <strong>{externalCount ?? '—'}</strong></span>}
            </small></div> : id === 'unknown' ?
            <div key={id} className={'network-scope-unknown ' + color}>
              <span className="network-scope-label">
                <a className="network-scope-title" href={href('network', {...scope, view: 'unknown'})}>
                  <i className="dot" aria-hidden="true"/>{label}
                </a>
                <HelpTip text={unknownScopeHelp}/>
              </span>
              <small className="network-scope-stats">
                <span>소켓 <strong>{incomplete}</strong></span>
                <span>FD 참조 <strong>{unmatched.length}</strong></span>
              </small>
            </div> :
            <a key={id} className={color} aria-current={selectedScope === id ? 'true' : undefined}
              href={href('network', {...scope, scope: selectedScope === id ? null : id})}>
              <span><i className="dot" aria-hidden="true"/>{label}</span>
              <small>{scopeCounts[id] || 0} / {percent(scopeCounts[id] || 0,classified).toFixed(1)}%</small>
            </a>)}
        </div>
        <section className="network-socket-groups" aria-label="별도 소켓 유형"><h3>별도 소켓 유형 <span>{Object.values(summary.groups).reduce((sum,n)=>sum+n,0)}개</span></h3>
          <div className="network-socket-group-list">{separateSocketGroups.map(([id,label]) => <a key={id}
            href={evidenceLink('sockets',scope,{kind:'all-sockets',socket_group:id})}><span>{label}</span><strong>{summary.groups[id] || 0}</strong><ChevronRight size={14}/></a>)}</div>
        </section>
      </section>}
      {unknown && <section className="panel network-unknown-page"><PanelHead title="미확인 근거" sub="저장된 기록에서 통신 상대나 소켓 본체를 복원하지 못한 경우"/>
        <div className="network-unknown-options">{unknownTypes.map(([kind,label,count,description]) => <div key={kind} className="network-unknown-option">
          <div><h3>{label}</h3><p>{description}</p></div><strong>{count}건</strong>
          {count ? <a className="btn" href={evidenceLink('sockets',scope,{kind,scope:'unknown'})}>기록 보기</a> : <span className="network-unknown-none">해당 기록 없음</span>}</div>)}
        </div></section>}
      {!unknown && <div className="network-evidence-grid network-overview-grid live-network-overview">
        <Distribution title="Pod별 통신 분포" column="Pod / 네임스페이스" buckets={summary.pods} podView activePod={scope.pod}
          resetPod={scope.pod && href('network', { ...scope, pod: undefined, scope: selectedScope })}
          to={b => href('network', { ...scope, scope:selectedScope, node: b.node, pod: b.pod })}/>
        <Distribution title="주요 통신 상대" column="상대 IP:포트" buckets={summary.peers}
          page={Number(params.peerPage)} onPage={peerPage => go('network', { ...params, peerPage })}
          to={b => evidenceLink('sockets', { ...scope, peerIp: b.ip, peerPort: b.port }, {kind:'all-sockets'})}/>
      </div>}</>}</div>
  </div>;
}
