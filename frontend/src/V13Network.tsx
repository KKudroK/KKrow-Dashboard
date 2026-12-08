import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Empty, Pager, PanelHead, Pending, Title, go, href } from './ui';
import { useCollection, useCollectionRead, useNetworkRead } from './useCollection';
import { LoadingValue, SkeletonLine, SkeletonTableRows, SkeletonText } from './Skeleton';
import V13NetworkEvidence from './V13NetworkEvidence';
import FilterMenu from './FilterMenu';
import HelpTip from './live/HelpTip';
import { apiUrl, canonicalIp, endpoint, evidenceLink, evidenceTab, networkReadPlan, indexConnections, knownInternalFlows, knownInternalServices, matchesPeer, missingSocketReferences, networkFilters, rowKey, scopeOptions, separateSocketGroup, separateSocketGroups, socketConnections, socketScope, tables, translatedDestination, type ConnectionIndex, type InternalSocketEvidence, type Row } from './networkEvidenceV13';
import type { UrlParams } from './routeTypes';
import './Network.css';

type Socket = Row & {
  node_id: string; dst_ip: string | null; dst_port: number | null;
  owners: { pod_uid: string | null; pod_name: string | null; host_pid: number; fd: number }[];
};
type Bucket = { label: string; count: number; scopes: Record<string, number>; node?: string; pod?: string; namespace?: string; ip?: string; port?: string };
type Overview = {
  total: number; with_peer: number; unresolved_references: number; scopes: Record<string, number>;
  groups: Record<string, number>; external_conntrack: number | null;
  pod_name: string | null; process_name: string | null; process_count: number | null;
  pods: Omit<Bucket, 'count'>[]; peers: Omit<Bucket, 'count'>[];
};
type NetworkProps = { params: UrlParams; caseId: string; nodes: {node_id:string; node_name:string}[]; hasRecordedSockets: boolean };
const scopeSkeletonMs = 280;

function distributions(buckets: Overview['pods'], scope?: string): Bucket[] {
  return buckets.flatMap(bucket => {
    const count = scope ? bucket.scopes[scope] || 0 : Object.values(bucket.scopes).reduce((sum, n) => sum + n, 0);
    return count ? [{ ...bucket, count, scopes: scope ? { [scope]: count } : bucket.scopes }] : [];
  }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}
const percent = (count: number, total: number) => total ? 100 * count / total : 0;
const unknownScopeHelp = [
  '소켓은 복원됐지만 상대 IP 주소를 확인할 수 없는 기록입니다.',
  'FD가 가리키는 주소에 해당하는 소켓이 같은 노드에서 복원되지 않은 기록입니다.',
].join('\n\n');
const otherSocketTypesHelp = [
  { heading: 'Other socket types', items: [
    '위쪽 Network scope와 별도로 집계합니다. 제목 옆 숫자는 아래 네 유형의 합계입니다.',
  ] },
  { heading: 'Other sockets', items: [
    '유효한 상대 IP가 없는 소켓 중 Unix 소켓, Netlink 소켓, TCP 리스너를 제외한 기록입니다.',
    'TCP 연결이나 UDP 통신 흔적은 있으나 상대 IP를 확인할 수 없는 기록은 위쪽 Unknown에서 볼 수 있습니다.',
  ] },
];

function SocketBar({ counts, max }: { counts: Record<string, number>; max: number }) {
  return <span className="bar network-bar" aria-hidden="true">
    {scopeOptions.map(([id,,color]) => <i key={id} className={color} style={{width:percent(counts[id] || 0, max) + '%'}}/>)}
  </span>;
}

function Distribution({ title, column, buckets, page, onPage, to, podView, activePod, actions, loading, hasPreview, preparing = false }: {
  title: string; column: string; buckets: Bucket[]; page?: number; onPage?: (n: number) => void; to: (b: Bucket) => string;
  podView?: boolean; activePod?: string; actions?: ReactNode; loading: boolean; hasPreview: boolean; preparing?: boolean;
}) {
  const size = 5;
  const columns = podView ? 'network-pod-columns' : 'network-peer-columns';
  const current = Math.min(Math.max(1, Math.floor(page ?? 1) || 1), Math.max(1, Math.ceil(buckets.length / size)));
  const visible = onPage ? buckets.slice((current - 1) * size, current * size) : buckets;
  const Row = preparing ? 'div' : 'a';
  const rowClass = 'network-overview-row ' + columns + (preparing ? ' network-overview-placeholder' : '');
  const text = (value: ReactNode) => preparing ? <SkeletonText>{value}</SkeletonText> : value;
  return <section className="panel"><PanelHead title={title} sub={podView ? 'Network scope of recorded sockets' : undefined}
    end={actions}/>
    <div className={`network-list-heading ${columns}`}><span>{column}</span><span>{podView && 'Network scope'}</span><span>{podView ? 'Sockets' : 'Socket count'}</span></div>
    <div className={podView ? 'live-network-pods' : 'live-network-peers'} role="region" aria-label={title}
      aria-busy={loading || (preparing && buckets.length > 0)} tabIndex={buckets.length ? 0 : undefined}>
    {loading ? hasPreview && Array.from({length: podView ? 6 : size}, (_, i) =>
      <div key={i} className={'network-overview-row network-overview-placeholder ' + columns} aria-hidden="true">
        {podView ? <span><SkeletonLine size="wide"/><small><SkeletonLine size="medium"/></small></span>
          : <span className="network-address"><i className="dot"/><SkeletonLine size="wide"/></span>}
        <span className="bar network-bar"><SkeletonLine/></span>
        <span className="network-count"><SkeletonLine size="short"/><ChevronRight size={15}/></span>
      </div>) : visible.map(b => <Row key={JSON.stringify([b.node, b.pod, b.ip, b.port])}
      className={rowClass} aria-hidden={preparing || undefined} href={preparing ? undefined : to(b)}
      aria-current={!preparing && podView && b.pod === activePod ? 'true' : undefined}>
      {b.ip ? <span className="network-address"><i className={'dot ' + scopeOptions.find(([id]) => b.scopes[id])?.[2]} aria-hidden="true"/>{text(b.label)}</span>
        : <span>{text(b.label)}<small>{text(b.namespace || b.node)}</small></span>}
      {preparing ? <span className="bar network-bar" aria-hidden="true">
        <span style={{ width: percent(b.count, buckets[0].count) + '%' }}><SkeletonLine/></span>
      </span> : <SocketBar counts={b.scopes} max={buckets[0].count}/>}
      <span className="network-count mono">{text(b.count)}<ChevronRight size={15}/></span>
    </Row>)}
    {!loading && !buckets.length && <Empty>No records found.</Empty>}
    </div>
    {onPage && buckets.length > size && <Pager dragSelector=".live-network-peers, .network-list-heading"
      page={current} size={size} total={buckets.length} onChange={onPage}/>}
  </section>;
}

function PeerSockets({ params, sockets, addresses, internal, connectionIndex, scopeLabel, pending }: {
  params: UrlParams; sockets: readonly Socket[]; addresses: ReadonlySet<string>;
  internal: InternalSocketEvidence; connectionIndex: ConnectionIndex; scopeLabel?: string; pending: boolean;
}) {
  const rows = sockets.filter(row => matchesPeer(row, params.peerIp, params.peerPort) &&
    (!params.scope || (!separateSocketGroup(row) && socketScope(row, addresses, internal) === params.scope)));
  const scope = { ...networkFilters(params), workload_pod: params.workload_pod };
  const peer = { ...scope, peerIp: params.peerIp, peerPort: params.peerPort, scope: params.scope };
  const classifications = new Set(rows.map(row => socketScope(row, addresses, internal)));
  if (!classifications.size) classifications.add(socketScope({dst_ip: params.peerIp}, addresses));
  const tone = scopeOptions.find(([id]) => classifications.has(id))?.[2];
  const showSkeleton = pending && rows.length > 0 && !params.scope;
  const columns = ['Sockets','Local IP:port','Owning pod','PID','FD','conntrack','Translated destination'];
  return <div className="network-screen live-screen"><Title sub={scopeLabel} end={<div className="network-actions network-peer-actions">
    <a className="btn" href={href('network', {...scope, scope:params.scope})}>Back to statistics</a>
    <a className="btn" href={evidenceLink('sockets', peer, {kind:'all-sockets'})}>Evidence</a>
    <a className="btn" href={evidenceLink('queues', peer)}>TCP Queues</a>
  </div>}>Network</Title><div className="network-body">
    <section className="panel network-peer-summary"><div><small>Peer address</small>
      <p className="network-address mono"><i className={'dot ' + tone}/>{endpoint(params.peerIp,params.peerPort)}</p></div>
      <div className="network-scope-total">
        {pending ? <LoadingValue hasPreview={showSkeleton}/> : <b>{rows.length}</b>}
        {(!pending || showSkeleton) && ' sockets'}
      </div></section>
    <section className="panel network-linked" aria-busy={pending}><PanelHead title="Linked sockets" sub="Recorded kernel evidence"/>
      {pending && <Pending label="Loading linked sockets"/>}
      {(pending || rows.length > 0) ? <div className="table-wrap network-scroll-list" role="region" aria-label="Sockets for this peer" tabIndex={pending ? undefined : 0}>
        <table className="network-linked-table"><thead><tr>{columns.map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
          {pending ? showSkeleton && <SkeletonTableRows columns={columns.length} count={Math.min(5, rows.length)}/> : <tbody>{rows.map(row => {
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
          })}</tbody>}</table></div> : !pending && <Empty>No sockets recorded for this peer.</Empty>}
    </section>
  </div></div>;
}

export default function V13Network(props: NetworkProps) {
  const plan = networkReadPlan(props.params);
  return plan.statistics || plan.unknown ? <NetworkStatistics {...props} unknown={plan.unknown}/>
    : <NetworkDetails {...props} plan={plan}/>;
}

function NetworkDetails({ params, caseId, nodes, hasRecordedSockets, plan }: NetworkProps & { plan: ReturnType<typeof networkReadPlan> }) {
  const filters = networkFilters(params);
  const scope = { ...filters, workload_pod: params.workload_pod };
  const { peer: peerView, nodeOnly: nodeEvidenceInScope } = plan;
  const queueOnly = plan.evidence && evidenceTab(params) === 'queues';
  const { result, firstPage } = useCollectionRead<Socket>(plan.scopedSockets
    ? apiUrl('sockets', { ...filters, protocol: queueOnly ? 'tcp' : undefined }) : undefined);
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
  const readNodeSockets = plan.nodeSockets && (queueOnly || !nodeEvidenceInScope || !plan.scopedSockets);
  const nodeSockets = useCollection<Row>(readNodeSockets ? apiUrl('sockets', {node:scope.node}) : undefined);
  const capturedSockets = readNodeSockets ? nodeSockets : result;
  const unmatched = useMemo(() => refs?.items?.length ? missingSocketReferences(refs.items, capturedSockets?.items || []) : [], [refs, capturedSockets]);
  const configResult = useNetworkRead<{ service_ips: string[]; host_netns?: [string, number][] }>(plan.classify ? apiUrl('network-config', {node:scope.node}) : undefined);
  const config = configResult?.data;
  const dnat = useCollection<Row>(plan.classify ? apiUrl('peer-relations', {kind:'conntrack_dnat', node:scope.node}) : undefined);
  const connections = useCollection<Row>(plan.conntrack ? apiUrl('conntrack', {node:scope.node}) : undefined);
  const connectionIndex = useMemo(() => indexConnections(plan.connectionIndex ? connections?.items || [] : []), [plan.connectionIndex, connections]);
  const podAddresses = useMemo(() => new Set((pods?.items || []).map(p => canonicalIp(p.pod_ip))
    .filter((ip): ip is string => ip != null)), [pods]);
  const addresses = useMemo(() => new Set([...podAddresses, ...(config?.service_ips || [])
    .map(canonicalIp).filter((ip): ip is string => ip != null)]), [podAddresses, config]);
  const services = useMemo(() => knownInternalServices(dnat?.items || []), [dnat]);
  const internal = useMemo(() => ({
    services,
    flows: plan.classify ? knownInternalFlows(capturedSockets?.items || [], connections?.items || [], pods?.items || [], config?.host_netns || []) : new Set<string>(),
  }), [plan.classify, services, capturedSockets, connections, pods, config]);
  const total = result?.items?.length;
  const emptySocketsLabel = emptySocketsMessage(scope, total, processPage?.total);
  const resolveDiffPod = plan.resolvePod;
  const failure = result?.error || pods?.error || configResult?.error || dnat?.error || refs?.error || nodeSockets?.error || connections?.error || (resolveDiffPod && processResult?.error);
  if (failure) return <div className="network-screen"><Title sub={scopeLabel}>Network</Title><p className="v13-error" role="alert">{failure}</p></div>;
  const socketsLoading = plan.scopedSockets && !result;
  const conntrackLoading = plan.conntrack && !connections;
  const referencesLoading = plan.references && !refs;
  const pending = socketsLoading || (plan.nodeSockets && !capturedSockets) || (plan.pods && !pods) ||
      (plan.classify && (!config || !dnat)) || conntrackLoading || referencesLoading || (resolveDiffPod && !processPage);
  const sockets = result?.items || firstPage || [];
  if (peerView) return <PeerSockets params={params} sockets={sockets} addresses={addresses} internal={internal}
    connectionIndex={connectionIndex} scopeLabel={scopeLabel} pending={pending}/>;
  const workloadPod = scope.workload_pod || (resolveDiffPod && processPage?.total === 1 ? processPage.items[0]?.pod_uid : undefined);
  const diffPod = workloadPod || scope.pod;
  return <V13NetworkEvidence params={workloadPod ? {...params, workload_pod: workloadPod} : params} diffPodName={findPodName(diffPod)}
    sockets={sockets} unmatched={unmatched} addresses={addresses} internal={internal}
    capturedSockets={capturedSockets?.items || []} connectionRows={connections?.items || []}
    caseId={caseId} nodes={nodes} scopeLabel={scopeLabel} emptySocketsLabel={emptySocketsLabel} pending={pending}
    socketsLoading={socketsLoading} conntrackLoading={conntrackLoading} referencesLoading={referencesLoading}
    hasRecordedSockets={hasRecordedSockets}/>;
}

function emptySocketsMessage(scope: ReturnType<typeof networkFilters>, total?: number, processCount = 0) {
  if (total !== 0) return;
  if (scope.pid) {
    if (scope.pod) return 'No sockets recorded for this pod and process.';
    return !scope.node || processCount > 1 ? 'No sockets recorded for this PID.' : 'No sockets recorded for this process.';
  }
  if (scope.pod) return 'No sockets recorded for this pod.';
}

function NetworkStatistics({ params, nodes, hasRecordedSockets, unknown }: NetworkProps & { unknown: boolean }) {
  const filters = networkFilters(params);
  const scope = { ...filters, workload_pod: params.workload_pod };
  const query = useNetworkRead<Overview>(apiUrl('network-overview', filters));
  const summary = query?.data;
  const selectedScope = unknown ? 'unknown' : scopeOptions.find(([id]) => id === params.scope)?.[0];
  const externalSelected = selectedScope === 'external_candidate';
  const focusedSummary = useMemo(() => summary && selectedScope
    ? { summary, selectedScope } : null, [summary, selectedScope]);
  const [displayedSummary, setDisplayedSummary] = useState<typeof focusedSummary>(null);
  useEffect(() => {
    if (!focusedSummary) return;
    const timer = window.setTimeout(() => setDisplayedSummary(focusedSummary), scopeSkeletonMs);
    return () => window.clearTimeout(timer);
  }, [focusedSummary]);
  const preparing = focusedSummary !== null && displayedSummary !== focusedSummary;
  const podBuckets = useMemo(() => distributions(summary?.pods || [], selectedScope), [summary, selectedScope]);
  const peerBuckets = useMemo(() => distributions(summary?.peers || [], selectedScope), [summary, selectedScope]);
  const nodeLabel = nodes.find(node => node.node_id === scope.node)?.node_name || scope.node || 'All nodes';
  const processCount = summary?.process_count ?? 0;
  const processName = processCount > 1 ? processCount + ' processes' : summary?.process_name;
  const scopeLabel = scope.pid ? [nodeLabel, processName, 'PID ' + scope.pid].filter(Boolean).join(' / ') :
    scope.pod ? [nodeLabel, summary?.pod_name || scope.pod, 'All processes'].join(' / ') : undefined;
  const emptySocketsLabel = emptySocketsMessage(scope, summary?.total, processCount);
  const incomplete = summary?.scopes.unknown || 0;
  const unresolved = summary?.unresolved_references || 0;
  const classified = (summary?.with_peer || 0) + incomplete + unresolved;
  const scopeCounts: Record<string, number> = { ...summary?.scopes, unknown: incomplete + unresolved };
  const externalCount = summary?.external_conntrack;
  const unknownTypes = [
    ['all-sockets', 'Sockets without a peer IP', incomplete],
    ['socket_reference', 'FD references without a recovered socket', unresolved],
  ] as const;
  const loading = !query;
  const showScopeSkeleton = loading && hasRecordedSockets && !scope.pod && !scope.pid;
  const showDistributionSkeleton = showScopeSkeleton && !scope.node && !selectedScope;
  const loadingValue = <LoadingValue hasPreview={showScopeSkeleton}/>;
  const scopeHref = (id: typeof scopeOptions[number][0]) =>
    href('network', { ...scope, scope: selectedScope === id ? null : id });
  return <div className="network-screen live-screen">
    <Title sub={scopeLabel} end={<div className="network-actions">
      {(scope.node || scope.pid || scope.pod) && <a className="btn" href={href('network')}>Show all</a>}
      {selectedScope && <a className="btn" href={href('network',scope)}>Clear scope filter</a>}
      <a className="btn" href={evidenceLink('overview', scope)}>Evidence</a>
    </div>}>Network</Title>
    <div className="network-body">
      {loading && <Pending label="Loading Network"/>}
      {query?.error ? <div role="alert"><p className="v13-error">{query.error}</p><button className="btn" onClick={query.retry}>Retry</button></div> :
      (summary || loading) && <>
      <section className="panel network-scope" aria-busy={loading}><div className="network-scope-heading"><h2>Network scope</h2>
        <FilterMenu language="en" name="Node" allLabel="All nodes" options={nodes.map(n => ({id:n.node_id,name:n.node_name || n.node_id}))} selected={scope.node} onChange={node => go('network',{node, scope:selectedScope})}/>
        <span className="network-scope-total">{emptySocketsLabel || <><b>{summary ? summary.total : loadingValue}</b> recorded sockets</>}</span></div>
        <p className="network-scope-basis"><b>{summary ? classified : loadingValue}</b> records used to classify network scope
          {' '}({summary ? summary.with_peer : loadingValue} with a peer IP, {summary ? incomplete : loadingValue} without a peer IP,
          {' '}{summary ? unresolved : loadingValue} unresolved socket references)</p>
        <div className="bar network-bar">{summary ? scopeOptions.map(([id,,color]) =>
          <i key={id} className={color} style={{width:percent(scopeCounts[id] || 0, classified) + '%'}}/>) : showScopeSkeleton && <SkeletonLine/>}</div>
        <div className="network-scopes">
          {scopeOptions.map(([id,label,color]) => id === 'external_candidate' ? <div key={id} className={'network-scope-multi '+color}>
            <a className="network-scope-title" aria-current={externalSelected ? 'true' : undefined} href={scopeHref(id)}>
              <i className="dot" aria-hidden="true"/>{label}
            </a>
            <small className="network-scope-stats">
              <span>Sockets <strong>{loading ? loadingValue : scopeCounts[id] || 0}</strong></span>
              <span>conntrack <strong>{loading ? loadingValue : externalCount ?? '—'}</strong></span>
            </small></div> : id === 'unknown' ?
            <div key={id} className={'network-scope-unknown ' + color}>
              <span className="network-scope-label">
                <a className="network-scope-title" aria-current={selectedScope === id ? 'true' : undefined} href={scopeHref(id)}>
                  <i className="dot" aria-hidden="true"/>{label}
                </a>
                <HelpTip lang="ko" text={unknownScopeHelp}/>
              </span>
              <small className="network-scope-stats">
                <span>Sockets <strong>{loading ? loadingValue : incomplete}</strong></span>
                <span>FD references <strong>{loading ? loadingValue : unresolved}</strong></span>
              </small>
            </div> : loading ? <div key={id} className={'network-scope-multi '+color}>
              <span><i className="dot" aria-hidden="true"/>{label}</span><small>{loadingValue}</small>
            </div> :
            <a key={id} className={color} aria-current={selectedScope === id ? 'true' : undefined}
              href={scopeHref(id)}>
              <span><i className="dot" aria-hidden="true"/>{label}</span>
              <small>{scopeCounts[id] || 0} / {percent(scopeCounts[id] || 0,classified).toFixed(1)}%</small>
            </a>)}
        </div>
        <section className="network-socket-groups" aria-label="Other socket types">
          <div className="network-socket-group-heading">
            <h3>Other socket types <span className="network-socket-group-total">{summary ? Object.values(summary.groups).reduce((sum,n)=>sum+n,0) : loadingValue}</span></h3>
            <HelpTip lang="ko" text={otherSocketTypesHelp} align="left"/>
          </div>
          <div className="network-socket-group-list">{separateSocketGroups.map(([id,label]) => summary ? <a key={id}
            href={evidenceLink('sockets',scope,{kind:'all-sockets',socket_group:id})}><span>{label}</span><strong>{summary.groups[id] || 0}</strong><ChevronRight size={14}/></a> :
            <div className="network-socket-group-placeholder" key={id}><span>{label}</span>{loadingValue}<ChevronRight size={14} aria-hidden="true"/></div>)}</div>
        </section>
      </section>
      <div className="network-evidence-grid network-overview-grid live-network-overview" key={selectedScope}>
        {selectedScope === 'unknown' ? unknownTypes.map(([kind,label,count]) => <section className="panel" key={kind}>
          <PanelHead title={label}/>
          <div className="live-network-peers network-unknown-options" role="region" aria-label={label}
            aria-busy={loading || preparing} tabIndex={0}>
            {summary && (count > 0 ? <div className="network-unknown-option">
              <strong>{preparing ? <SkeletonText>{count}</SkeletonText> : count}</strong>
              {preparing ? <span className="btn" aria-hidden="true"><SkeletonText>View records</SkeletonText></span>
                : <a className="btn" href={evidenceLink('sockets',scope,{kind,scope:'unknown'})}>View records</a>}
            </div> : <Empty>{preparing ? <SkeletonText>No records found.</SkeletonText> : 'No records found.'}</Empty>)}
          </div>
        </section>) : <>
          <Distribution title="Network scope by pod" column="Pod / namespace" buckets={podBuckets} loading={loading}
            hasPreview={showDistributionSkeleton} preparing={preparing} podView activePod={scope.pod}
            actions={scope.pod && <a className="btn" href={href('network', { ...scope, pod: undefined, scope: selectedScope })}>All pods</a>}
            to={b => href('network', { ...scope, scope:selectedScope, node: b.node, pod: b.pod })}/>
          <Distribution title="Top peers" column="Peer IP:port" buckets={peerBuckets} loading={loading}
            hasPreview={showDistributionSkeleton} preparing={preparing}
            actions={externalSelected && <div className="live-actions">
              {!!scopeCounts.external_candidate && <a className="btn" href={evidenceLink('sockets',scope,{kind:'external',scope:selectedScope})}>Sockets</a>}
              {!!externalCount && <a className="btn" href={evidenceLink('sockets',scope,{kind:'conntrack',scope:selectedScope})}>conntrack</a>}
            </div>}
            page={Number(params.peerPage)} onPage={externalSelected ? undefined : peerPage => go('network', { ...params, peerPage })}
            to={b => evidenceLink('sockets', { ...scope, scope:selectedScope, peerIp: b.ip, peerPort: b.port }, {kind:'all-sockets'})}/>
        </>}
      </div></>}
    </div>
  </div>;
}
