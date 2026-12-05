import { useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { Empty, Pager, PanelHead, Pending, Title, go, href } from './ui';
import { useCollection, useCollectionRead } from './useCollection';
import { LoadingRows, NetworkSkeleton } from './Skeleton';
import V13NetworkEvidence from './V13NetworkEvidence';
import FilterMenu from './FilterMenu';
import HelpTip from './live/HelpTip';
import { apiUrl, canonicalIp, endpoint, externalConntrack, evidenceLink, networkReadPlan, indexConnections, knownInternalFlows, knownInternalServices, matchesPeer, missingSocketReferences, networkFilters, rowKey, scopeOptions, separateSocketGroup, separateSocketGroups, socketConnections, socketScope, tables, translatedDestination, useNetworkRead, type ConnectionIndex, type InternalSocketEvidence, type Row } from './networkEvidenceV13';
import type { UrlParams } from './routeTypes';
import './Network.css';

type Socket = Row & {
  node_id: string; dst_ip: string | null; dst_port: number | null;
  owners: { pod_uid: string | null; pod_name: string | null; host_pid: number; fd: number }[];
};
type Bucket = { label: string; count: number; scopes: Record<string, number>; node?: string; pod?: string; namespace?: string; ip?: string; port?: string };
const percent = (count: number, total: number) => total ? 100 * count / total : 0;
const externalCandidateHelp = [
  { heading: '판정에 쓰는 IP', items: [
    '소켓에서 복원한 상대 IP',
    '노드의 conntrack에 기록된 목적지 IP',
  ] },
  { heading: '클러스터 내부로 분류하는 경우', items: [
    '수집된 Pod 또는 Service의 IP와 일치',
    '같은 노드의 conntrack에서 Service IP, 포트, 프로토콜이 일치하고 내부 Pod로 연결됨',
    '해당 연결의 conntrack이나 양쪽 소켓에서 내부 상대를 확인함',
  ] },
];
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
  return <section className="panel"><PanelHead title={title} sub={podView ? 'Network scope of recorded sockets' : undefined}
    end={resetPod && <a className="btn" href={resetPod}>All pods</a>}/>
    <div className={`network-list-heading ${columns}`}><span>{column}</span><span>{podView && 'Network scope'}</span><span>{podView ? 'Sockets' : 'Socket count'}</span></div>
    <div className={podView ? 'live-network-pods' : 'live-network-peers'} role="region" aria-label={title} tabIndex={buckets.length ? 0 : undefined}>
    {visible.map(b => <a key={JSON.stringify([b.node, b.pod, b.ip, b.port])}
      className={'network-overview-row ' + columns} href={to(b)} aria-current={podView && b.pod === activePod ? 'true' : undefined}>
      {b.ip ? <span className="network-address"><i className={'dot ' + scopeOptions.find(([id]) => b.scopes[id])?.[2]} aria-hidden="true"/>{b.label}</span>
        : <span>{b.label}<small>{b.namespace || b.node}</small></span>}
      <SocketBar counts={b.scopes} max={buckets[0].count}/>
      <span className="network-count mono">{b.count}<ChevronRight size={15}/></span>
    </a>)}
    {!buckets.length && <Empty>No records found.</Empty>}
    </div>
    {!podView && onPage && buckets.length > size && <Pager dragSelector=".live-network-peers, .network-list-heading"
      page={current} size={size} total={buckets.length} onChange={onPage}/>}
  </section>;
}

function PeerSockets({ params, sockets, caseId, addresses, internal, connectionIndex, scopeLabel, pending }: {
  params: UrlParams; sockets: readonly Socket[]; caseId: string; addresses: ReadonlySet<string>;
  internal: InternalSocketEvidence; connectionIndex: ConnectionIndex; scopeLabel?: string; pending: boolean;
}) {
  const rows = sockets.filter(row => matchesPeer(row, params.peerIp, params.peerPort) &&
    (!params.scope || (!separateSocketGroup(row) && socketScope(row, addresses, internal) === params.scope)));
  const scope = { ...networkFilters(params), workload_pod: params.workload_pod };
  const peer = { ...scope, peerIp: params.peerIp, peerPort: params.peerPort, scope: params.scope };
  const classifications = new Set(rows.map(row => socketScope(row, addresses, internal)));
  if (!classifications.size) classifications.add(socketScope({dst_ip: params.peerIp}, addresses));
  const tone = scopeOptions.find(([id]) => classifications.has(id))?.[2];
  return <div className="network-screen live-screen"><Title sub={scopeLabel} end={<div className="network-actions network-peer-actions">
    <a className="btn" href={href('network', {...scope, scope:params.scope})}>Back to statistics</a>
    <a className="btn" href={evidenceLink('sockets', peer, {kind:'all-sockets'})}>Evidence</a>
    <a className="btn" href={evidenceLink('queues', peer)}>TCP Queues</a>
  </div>}>Network</Title><div className="network-body">
    {pending ? <LoadingRows label="Loading linked sockets" hasRecords={rows.length > 0 && !params.scope}/> : <>
    <section className="panel network-peer-summary"><div><small>Peer address</small>
      <p className="network-address mono"><i className={'dot ' + tone}/>{endpoint(params.peerIp,params.peerPort)}</p></div>
      <div className="network-scope-total"><b>{rows.length}</b> sockets</div></section>
    <section className="panel network-linked"><PanelHead title="Linked sockets" sub="Recorded kernel evidence"/>
      {rows.length ? <div className="table-wrap network-scroll-list" role="region" aria-label="Sockets for this peer" tabIndex={0}>
        <table className="network-linked-table"><thead><tr>{['Sockets','Local IP:port','Owning pod','PID','FD','conntrack','Translated destination'].map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{rows.map(row => {
            const key = rowKey(row,tables.sockets);
            const pods = row.owners.map(o => o.pod_name || o.pod_uid).filter(Boolean);
            const connections = socketConnections(row, connectionIndex);
            const destinations = [...new Set(connections.map(translatedDestination))];
            return <tr key={key}><td><a href={evidenceLink('sockets',peer,{kind:'all-sockets',row:key})}>{String(row.sock_addr)}</a></td>
              <td>{endpoint(row.src_ip,row.src_port)}</td><td>{[...new Set(pods)].join(', ') || '—'}</td>
              <td>{[...new Set(row.owners.map(o=>o.host_pid))].join(', ') || '—'}</td><td>{row.owners.map(o=>o.fd).join(', ') || '—'}</td>
              <td>{connections.length ? <ul className="network-socket-owners">{connections.map(connection => {
                const id = rowKey(connection, tables.conntrack);
                return <li key={id}><a href={evidenceLink('sockets', {node:row.node_id}, {kind:'conntrack', row:id})}>{String(connection.ct_addr)}</a></li>;
              })}</ul> : '—'}</td>
              <td>{destinations.length > 1 ? 'Multiple candidates' : destinations[0] || '—'}</td></tr>;
          })}</tbody></table></div> : <Empty>No sockets recorded for this peer.</Empty>}
      <footer className="network-source mono">{caseId} / analysis.db</footer></section>
    </>}
  </div></div>;
}

export default function V13Network({ params, caseId, nodes }: { params: UrlParams; caseId: string; nodes: {node_id:string; node_name:string}[] }) {
  const filters = networkFilters(params);
  const scope = { ...filters, workload_pod: params.workload_pod };
  const plan = networkReadPlan(params);
  const { unknown, evidence, peer: peerView, statistics: statsView, nodeOnly: nodeEvidenceInScope } = plan;
  const { result, firstPage } = useCollectionRead<Socket>(plan.scopedSockets ? apiUrl('sockets', filters) : undefined);
  const processResult = useNetworkRead<{ total: number; items: { comm: string | null; pod_uid: string | null }[] }>(
    scope.pid ? apiUrl('processes', {node: scope.node, pid: scope.pid, limit: 1}) : undefined
  );
  const processPage = processResult?.data;
  const pods = useCollection<Row>(plan.pods ? apiUrl('pods') : undefined);
  const findPodName = (uid: string | undefined) => {
    const name = uid && pods?.items?.find(p => p.pod_uid === uid && (!scope.node || p.node_id === scope.node))?.pod_name;
    return typeof name === 'string' ? name : undefined;
  };
  const nodeLabel = nodes.find(n => n.node_id === scope.node)?.node_name || scope.node || 'All nodes';
  const processName = processPage && processPage.total > 1 ? processPage.total + ' processes' : processPage?.items[0]?.comm;
  const scopeLabel = scope.pid ? [nodeLabel, processName, 'PID ' + scope.pid].filter(Boolean).join(' / ') :
    scope.pod ? [nodeLabel, findPodName(scope.pod) || scope.pod, 'All processes'].join(' / ') : undefined;
  const refs = useCollection<Row>(plan.references ? apiUrl('socket-references', filters) : undefined);
  const readNodeSockets = plan.nodeSockets && !(nodeEvidenceInScope && plan.scopedSockets);
  const nodeSockets = useCollection<Row>(readNodeSockets ? apiUrl('sockets', {node:scope.node}) : undefined);
  const capturedSockets = readNodeSockets ? nodeSockets : result;
  const unmatched = useMemo(() => refs?.items?.length ? missingSocketReferences(refs.items, capturedSockets?.items || []) : [], [refs, capturedSockets]);
  const config = useNetworkRead<{ service_ips: string[]; host_netns?: [string, number][] }>(plan.classify ? apiUrl('network-config', {node:scope.node}) : undefined);
  const dnat = useCollection<Row>(plan.classify ? apiUrl('peer-relations', {kind:'conntrack_dnat', node:scope.node}) : undefined);
  const connections = useCollection<Row>(plan.conntrack ? apiUrl('conntrack', {node:scope.node}) : undefined);
  const connectionIndex = useMemo(() => indexConnections(plan.connectionIndex ? connections?.items || [] : []), [plan.connectionIndex, connections]);
  const podAddresses = useMemo(() => new Set((pods?.items || []).map(p => canonicalIp(p.pod_ip))
    .filter((ip): ip is string => ip != null)), [pods]);
  const addresses = useMemo(() => new Set([...podAddresses, ...(config?.data?.service_ips || [])
    .map(canonicalIp).filter((ip): ip is string => ip != null)]), [podAddresses, config]);
  const services = useMemo(() => knownInternalServices(dnat?.items || []), [dnat]);
  const internal = useMemo(() => ({
    services,
    flows: plan.classify ? knownInternalFlows(capturedSockets?.items || [], connections?.items || [], pods?.items || [], config?.data?.host_netns || []) : new Set<string>(),
  }), [plan.classify, services, capturedSockets, connections, pods, config]);
  const podNamespaces = useMemo(() => new Map((pods?.items || []).flatMap(pod =>
    typeof pod.pod_namespace === 'string' ? [[JSON.stringify([pod.node_id, pod.pod_uid]), pod.pod_namespace] as const] : [])), [pods]);
  const externalCount = useMemo(() => statsView && nodeEvidenceInScope ? connections?.items?.filter(row => externalConntrack(row,addresses,internal)).length : undefined,
    [statsView, nodeEvidenceInScope, connections, addresses, internal]);
  const selectedScope = statsView && (params.scope === 'loop' || params.scope === 'cluster') ? params.scope : undefined;
  const summarySockets = statsView || unknown ? result?.items : undefined;
  const summary = useMemo(() => {
    const pods = new Map<string, Bucket>(), peers = new Map<string, Bucket>();
    let withPeer = 0;
    const scopes: Record<string, number> = {};
    const groups: Record<string, number> = {};
    for (const socket of summarySockets || []) {
      const ip = canonicalIp(socket.dst_ip);
      const group = separateSocketGroup(socket,ip);
      if (group) {
        groups[group] = (groups[group] || 0) + 1;
        continue;
      }
      const scope = socketScope(socket, addresses, internal, ip);
      scopes[scope] = (scopes[scope] || 0) + 1;
      if (ip && scope !== 'unknown') withPeer++;
      if (!statsView || (selectedScope && selectedScope !== scope)) continue;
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
  }, [statsView, summarySockets, addresses, internal, selectedScope, podNamespaces]);
  const total = result?.items?.length;
  let emptySocketsLabel: string | undefined;
  if (scope.pid && total === 0) {
    if (scope.pod) emptySocketsLabel = 'No sockets recorded for this pod and process.';
    else if (!scope.node || (processPage?.total ?? 0) > 1) emptySocketsLabel = 'No sockets recorded for this PID.';
    else emptySocketsLabel = 'No sockets recorded for this process.';
  } else if (scope.pod && total === 0) emptySocketsLabel = 'No sockets recorded for this pod.';
  const resolveDiffPod = plan.resolvePod;
  const failure = result?.error || pods?.error || config?.error || dnat?.error || refs?.error || nodeSockets?.error || connections?.error || (resolveDiffPod && processResult?.error);
  if (failure) return <div className="network-screen"><Title sub={scopeLabel}>Network</Title><p className="v13-error" role="alert">{failure}</p></div>;
  const pending = (plan.scopedSockets && !result) || (plan.nodeSockets && !capturedSockets) || (plan.pods && !pods) ||
      (plan.classify && (!config || !dnat)) || (plan.conntrack && !connections) ||
      (plan.references && !refs) || (resolveDiffPod && !processPage);
  const sockets = result?.items || firstPage || [];
  if (peerView) return <PeerSockets params={params} sockets={sockets} addresses={addresses} internal={internal}
    connectionIndex={connectionIndex} caseId={caseId} scopeLabel={scopeLabel} pending={pending}/>;
  if (evidence) {
    const workloadPod = scope.workload_pod || (resolveDiffPod && processPage?.total === 1 ? processPage.items[0]?.pod_uid : undefined);
    const diffPod = workloadPod || scope.pod;
    return <V13NetworkEvidence params={workloadPod ? {...params, workload_pod: workloadPod} : params} diffPodName={findPodName(diffPod)}
      sockets={sockets} unmatched={unmatched} addresses={addresses} internal={internal}
      capturedSockets={capturedSockets?.items || []} connectionRows={connections?.items || []}
      caseId={caseId} nodes={nodes} scopeLabel={scopeLabel} emptySocketsLabel={emptySocketsLabel} pending={pending}/>;
  }
  if (pending && statsView && !selectedScope && sockets.length > 0) return <NetworkSkeleton/>;
  const incomplete = summary.scopes.unknown || 0;
  const classified = summary.withPeer + incomplete + unmatched.length;
  const scopeCounts = { ...summary.scopes, unknown: incomplete + unmatched.length } as Record<string,number>;
  const unknownTypes = [
    ['all-sockets', 'Sockets without a peer IP', incomplete, '연결 기록은 있지만 상대 IP가 없거나 해석되지 않은 소켓입니다.'],
    ['socket_reference', 'FD references without a recovered socket', unmatched.length, 'FD가 가리키는 소켓 주소에 해당하는 소켓 기록이 없습니다.'],
  ] as const;
  return <div className="network-screen live-screen">
    <Title sub={scopeLabel} end={unknown ? <a className="btn" href={href('network',scope)}>Back to network scope</a> : <div className="network-actions">
      {(scope.node || scope.pid || scope.pod) && <a className="btn" href={href('network')}>Show all</a>}
      {selectedScope && <a className="btn" href={href('network',scope)}>Clear scope filter</a>}
      <a className="btn" href={evidenceLink('overview', scope)}>Evidence</a>
    </div>}>{unknown ? 'Unknown evidence' : 'Network'}</Title>
    <div className="network-body">
      {pending ? <Pending label="Loading Network"/> : <>
      {!unknown && <section className="panel network-scope"><div className="network-scope-heading"><h2>Network scope</h2>
        <FilterMenu language="en" name="Node" allLabel="All nodes" options={nodes.map(n => ({id:n.node_id,name:n.node_name || n.node_id}))} selected={scope.node} onChange={node => go('network',{node})}/>
        <span className="network-scope-total">{emptySocketsLabel || <><b>{total}</b> recorded sockets</>}</span></div>
        <p className="network-scope-basis"><b>{classified}</b> records used to classify network scope ({summary.withPeer} with a peer IP, {incomplete} without a peer IP, {unmatched.length} unresolved socket references)</p>
        <div className="bar network-bar">{scopeOptions.map(([id,,color]) =>
          <i key={id} className={color} style={{width:percent(scopeCounts[id] || 0, classified) + '%'}}/>)}</div>
        <div className="network-scopes">
          {scopeOptions.map(([id,label,color]) => id === 'external_candidate' ? <div key={id} className={'network-scope-multi '+color}>
            <span className="network-scope-label">
              {scopeCounts[id] || externalCount
                ? <a className="network-scope-title" href={evidenceLink('sockets',scope,{kind:scopeCounts[id] ? 'external' : 'conntrack',scope:id})}>
                  <i className="dot" aria-hidden="true"/>{label}</a>
                : <span className="network-scope-title"><i className="dot" aria-hidden="true"/>{label}</span>}
              <HelpTip lang="ko" text={externalCandidateHelp}/>
            </span>
            <small className="network-scope-stats network-scope-unknown-stats">
              {scopeCounts[id] ? <a href={evidenceLink('sockets',scope,{kind:'external',scope:id})}>Sockets <strong>{scopeCounts[id]}</strong></a>
                : <span>Sockets <strong>0</strong></span>}
              {externalCount ? <a href={evidenceLink('sockets',scope,{kind:'conntrack',scope:id})}>conntrack <strong>{externalCount}</strong></a>
                : <span>conntrack <strong>{externalCount ?? '—'}</strong></span>}
            </small></div> : id === 'unknown' ?
            <div key={id} className={'network-scope-unknown ' + color}>
              <span className="network-scope-label">
                <a className="network-scope-title" href={href('network', {...scope, view: 'unknown'})}>
                  <i className="dot" aria-hidden="true"/>{label}
                </a>
                <HelpTip lang="ko" text={unknownScopeHelp}/>
              </span>
              <small className="network-scope-stats">
                <span>Sockets <strong>{incomplete}</strong></span>
                <span>FD references <strong>{unmatched.length}</strong></span>
              </small>
            </div> :
            <a key={id} className={color} aria-current={selectedScope === id ? 'true' : undefined}
              href={href('network', {...scope, scope: selectedScope === id ? null : id})}>
              <span><i className="dot" aria-hidden="true"/>{label}</span>
              <small>{scopeCounts[id] || 0} / {percent(scopeCounts[id] || 0,classified).toFixed(1)}%</small>
            </a>)}
        </div>
        <section className="network-socket-groups" aria-label="Other socket types"><h3>Other socket types <span>{Object.values(summary.groups).reduce((sum,n)=>sum+n,0)}</span></h3>
          <div className="network-socket-group-list">{separateSocketGroups.map(([id,label]) => <a key={id}
            href={evidenceLink('sockets',scope,{kind:'all-sockets',socket_group:id})}><span>{label}</span><strong>{summary.groups[id] || 0}</strong><ChevronRight size={14}/></a>)}</div>
        </section>
      </section>}
      {unknown && <section className="panel network-unknown-page"><PanelHead title="Unknown evidence" sub={<span lang="ko">저장된 기록에서 통신 상대나 소켓 본체를 복원하지 못한 경우</span>}/>
        <div className="network-unknown-options">{unknownTypes.map(([kind,label,count,description]) => <div key={kind} className="network-unknown-option">
          <div><h3>{label}</h3><p lang="ko">{description}</p></div><strong>{count}</strong>
          {count ? <a className="btn" href={evidenceLink('sockets',scope,{kind,scope:'unknown'})}>View records</a> : <span className="network-unknown-none">No matching records</span>}</div>)}
        </div></section>}
      {!unknown && <div className="network-evidence-grid network-overview-grid live-network-overview">
        <Distribution title="Network scope by pod" column="Pod / namespace" buckets={summary.pods} podView activePod={scope.pod}
          resetPod={scope.pod && href('network', { ...scope, pod: undefined, scope: selectedScope })}
          to={b => href('network', { ...scope, scope:selectedScope, node: b.node, pod: b.pod })}/>
        <Distribution title="Top peers" column="Peer IP:port" buckets={summary.peers}
          page={Number(params.peerPage)} onPage={peerPage => go('network', { ...params, peerPage })}
          to={b => evidenceLink('sockets', { ...scope, scope:selectedScope, peerIp: b.ip, peerPort: b.port }, {kind:'all-sockets'})}/>
      </div>}</>}
    </div>
  </div>;
}
