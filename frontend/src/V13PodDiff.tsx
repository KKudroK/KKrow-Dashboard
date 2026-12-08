import { useMemo, useState } from 'react';
import { useCollectionRead } from './useCollection';
import { MiniBars } from './NetworkEvidenceOverview';
import FilterMenu from './FilterMenu';
import HelpTip from './live/HelpTip';
import { Empty, Facts, Metrics, PanelHead, Pending } from './ui';
import { SkeletonFacts, SkeletonLine, SkeletonTableRows } from './Skeleton';
import { apiUrl, endpoint, evidenceLink, field, networkFilters, shown, splitEndpoint, type Row } from './networkEvidenceV13';
import type { UrlParams } from './routeTypes';

type Pair = { row: Row; records: Row[] };
const podKey = (r: Row, side: string) => JSON.stringify([r[side + '_node_id'], r[side + '_pod_uid']]);
const record = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
const detail = (row: Row) => record(row.detail_json);

function internalConnection(row: Row) {
  const info = detail(row);
  if (info.kind !== 'internal_socket') return;
  const connection = record(info.internal);
  const peer = record(connection.peer);
  const service = text(connection.service_endpoint);
  const sockets = Object.entries(record(connection.sockets));
  const ids = [...new Set(sockets.flatMap(([address, evidence]) => {
    const id = service ? text(record(evidence).relation_id) : /^0x[0-9a-f]+$/i.test(address) ? address : undefined;
    return id ? [id] : [];
  }))];
  const peerSocket = record(sockets[0]?.[1]);
  const side = info.side === 'baseline_only' ? 'baseline' : 'candidate';
  return {
    peer: text(peer.pod_name) || text(peer.pod_uid),
    address: service || (peerSocket.peer_ip ? endpoint(peerSocket.peer_ip, peerSocket.peer_port) : undefined),
    service,
    ids,
    node: text(row[side + '_node_id']),
    pod: text(row[side + '_pod_uid']),
    podName: text(row[side + '_pod_name']),
  };
}

function InternalConnectionDetail({ connection, back }: { connection: NonNullable<ReturnType<typeof internalConnection>>; back: string }) {
  const { ids, node, pod, podName, service } = connection;
  const [selected, setSelected] = useState(ids[0]);
  const id = ids.includes(selected) ? selected : ids[0];
  const { result, firstPage } = useCollectionRead<Row>(service
    ? apiUrl('peer-relations', { node, pod, pod_endpoint_scope: true, kind: 'conntrack_dnat' })
    : apiUrl('sockets', { node, pod }));
  const matches = (row: Row) => service
    ? row.relation_id === id && row.src_node_id === node && row.src_pod_uid === pod
    : row.sock_addr === id && row.node_id === node;
  const evidence = result?.items?.find(matches);
  const preview = firstPage?.find(matches);
  const fields = (row: Row) => service ? [
    ['Source Pod', shown(row.src_pod_name || podName || row.src_pod_uid)],
    ['Source address', shown(row.src_endpoint)], ['Service address', shown(row.service_vip)],
    ['Destination Pod', shown(row.dst_pod_name || row.dst_pod_uid)], ['Destination address', shown(row.dst_endpoint)],
    ['Protocol', shown(row.protocol)], ['Address translation', 'DNAT'], ['Relation ID', shown(row.relation_id)],
  ] as const : [
    ['Node', shown(row.node_id)], ['Owning Pod', shown(podName || pod)], ['Local address', field(row, 'local')],
    ['Peer address', field(row, 'peer')], ['Protocol', shown(row.protocol)], ['State', shown(row.state)],
    ['Socket address', shown(row.sock_addr)],
  ] as const;
  return <>
    <PanelHead title={service ? 'Peer Relation Detail' : 'Socket Detail'} end={<a className="btn" href={back}>Back to difference detail</a>}/>
    <div className="network-detail network-pod-diff-evidence">
      {ids.length > 1 && <FilterMenu language="en" name="Evidence source" selected={id}
        options={ids.map(value => ({ id: value, name: value }))} onChange={setSelected} includeAll={false}/>}
      {!result ? <><Pending label="Loading evidence"/>{preview &&
        <SkeletonFacts labels={fields(preview).map(([label]) => label)}/>}</> : result.error ?
        <p className="v13-error" role="alert">{result.error}</p> : evidence ?
        <Facts items={fields(evidence)}/> :
        <Empty>The selected evidence record was not found.</Empty>}
    </div>
  </>;
}

export default function V13PodDiff({ params, caseId, podName, resolvingScope = false }: {params: UrlParams; caseId: string; podName?: string; resolvingScope?: boolean}) {
  const scope = { ...networkFilters(params), workload_pod: params.workload_pod };
  const selectedPod = scope.workload_pod || scope.pod;
  const workloadPodKey = scope.workload_pod && scope.node && JSON.stringify([scope.node, scope.workload_pod]);
  const missingPod = scope.pid && !selectedPod;
  const { result, firstPage } = useCollectionRead<Row>(resolvingScope || missingPod ? undefined : apiUrl('pod-diff', {node:scope.node, pod:selectedPod}));
  const groups = useMemo(() => {
    const grouped = new Map<string, Map<string, Pair>>();
    for (const row of result?.items || []) {
      const base = podKey(row,'baseline'), target = podKey(row,'candidate');
      if (workloadPodKey && base !== workloadPodKey && target !== workloadPodKey) continue;
      const pairs = grouped.get(base) || new Map<string,Pair>();
      const pair = pairs.get(target) || {row,records:[]};
      pair.records.push(row); pairs.set(target,pair); grouped.set(base,pairs);
    }
    return grouped;
  },[result, workloadPodKey]);
  if (!resolvingScope && missingPod) return <section className="panel"><PanelHead title="Pod Diff"/><Empty>The owning pod could not be determined for this process.</Empty></section>;
  if (!result) {
    const preview = firstPage?.find(row => (!workloadPodKey || podKey(row,'baseline') === workloadPodKey || podKey(row,'candidate') === workloadPodKey) &&
      (!params.baseline_pod_uid || row.baseline_pod_uid === params.baseline_pod_uid) &&
      (!params.baseline_node || row.baseline_node_id === params.baseline_node) &&
      (!params.target_pod_uid || row.candidate_pod_uid === params.target_pod_uid) &&
      (!params.target_node || row.candidate_node_id === params.target_node));
    return <>
      {preview && <Metrics items={['Baseline pod', 'Comparison pod', 'Baseline only', 'Comparison only']
        .map(label => [label, <SkeletonLine/>] as const)}/>}
      <div className="network-evidence-grid network-pod-diff-grid">
      <section className="panel network-pod-diff-list" aria-busy="true">
        <PanelHead title="Pod Diff" sub={podName || selectedPod}/>
        <Pending label="Loading comparisons"/>
        {preview && <div className="network-records"><div className="table-wrap">
          <table className="network-record-table network-pod-diff-table">
            <thead><tr><th scope="col">Pod to compare</th><th scope="col">Baseline only</th><th scope="col">Comparison only</th></tr></thead>
            <SkeletonTableRows columns={3} count={1}/>
          </table>
        </div></div>}
      </section>
      <section className="panel network-pod-diff-result" aria-busy="true">
        <PanelHead title="Difference Detail"/>
        {preview && <div className="network-detail"><Pending label="Loading comparison details"/>
          <h3>{field(preview,'baseline')} / {field(preview,'candidate')}</h3>
          {preview.diff_category === 'network' && <SkeletonLine size="wide"/>}
        </div>}
      </section>
      </div>
    </>;
  }
  if (result.error) return <p className="v13-error" role="alert">{result.error}</p>;
  const choices = [...groups.values()].map(group => [...group.values()][0].row);
  const base = params.baseline_pod_uid ? choices.find(r => r.baseline_pod_uid === params.baseline_pod_uid && (!params.baseline_node || r.baseline_node_id === params.baseline_node)) : choices[0];
  if (!base) return <section className="panel"><PanelHead title="Pod Diff" sub={podName || selectedPod}/><Empty>
    {groups.size ? 'The selected comparison pair was not found.' : selectedPod ? 'No comparison includes this pod.' : 'No comparison pairs were recorded in this scope.'}
  </Empty></section>;
  const pairs = [...groups.get(podKey(base,'baseline'))!.values()];
  const pair = params.target_pod_uid ? pairs.find(p => p.row.candidate_pod_uid === params.target_pod_uid && (!params.target_node || p.row.candidate_node_id === params.target_node)) : pairs[0];
  const link = (row: Row, evidenceId?: string) => evidenceLink('diff',scope,{ baseline_node:String(row.baseline_node_id),baseline_pod_uid:String(row.baseline_pod_uid),target_node:String(row.candidate_node_id),target_pod_uid:String(row.candidate_pod_uid),diff_evidence:evidenceId });
  const observations = (p: Pair | undefined, side: string) => (p?.records || []).filter(r => r.diff_category === 'network' && detail(r).side === side);
  const baseline = observations(pair, 'baseline_only'), target = observations(pair, 'candidate_only');
  const evidenceRow = params.diff_evidence ? [...baseline, ...target].find(row => String(row.diff_id) === params.diff_evidence) : undefined;
  const activeEvidence = evidenceRow && internalConnection(evidenceRow);
  function evidence(row: Row) {
    const info = detail(row);
    const prefix = info.side === 'baseline_only' ? 'baseline' : 'candidate';
    const context = {node:String(row[prefix+'_node_id']),pod:String(row[prefix+'_pod_uid'])};
    if (info.kind === 'external_socket') {
      const peer = splitEndpoint(info.key);
      if (peer) return evidenceLink('sockets',context,{kind:'all-sockets',peerIp:peer.ip,peerPort:peer.port});
    }
    if (info.kind === 'outbound_http_client') return evidenceLink('sessions',context,{group:'http',source:'go_http_client',search:String(info.key)});
  }
  const singleObservation = baseline.length + target.length === 1 ? baseline[0] || target[0] : undefined;
  const singleEvidence = singleObservation && evidence(singleObservation);
  const observationGroups = [
    { label: 'Baseline only', records: baseline, help: '두 Pod를 비교했을 때 기준 Pod에서만 관측된 네트워크 기록 수입니다.' },
    { label: 'Comparison only', records: target, help: '두 Pod를 비교했을 때 해당 행의 비교 Pod에서만 관측된 네트워크 기록 수입니다.' },
  ];
  return <>
    <Metrics items={[[ 'Baseline pod',field(base,'baseline'),'network-pod-diff-name' ],['Comparison pod',pair ? field(pair.row,'candidate') : '—','network-pod-diff-name'],
      ...observationGroups.map(({label, records}) => [label, records.length] as const)]}/>
    <div className="network-evidence-grid network-pod-diff-grid"><section className="panel network-pod-diff-list">
      <PanelHead title="Pod Diff" sub={caseId + ' / ' + (podName || selectedPod || shown(base.workload_stem))} end={choices.length > 1 && <FilterMenu language="en" name="Comparison group"
        options={choices.map(row => ({id:podKey(row,'baseline'),name:field(row,'baseline')}))} selected={podKey(base,'baseline')} includeAll={false}
        onChange={value=>{const r=choices.find(row=>podKey(row,'baseline')===value); if(r) location.hash=link(r);}}/>}/>
      <div className="network-records"><div className="network-pod-diff-bars"><MiniBars items={observationGroups.map(({label, records}) => [label, records.length])}/></div>
        <div className="table-wrap" role="region" aria-label="Pod comparison list" tabIndex={0}>
          <table className="network-record-table network-pod-diff-table" aria-label="Network observations by pod">
            <thead><tr><th scope="col">Pod to compare</th>
              {observationGroups.map(({label, help}) => <th key={label} scope="col">
                {label} <HelpTip lang="ko" text={help}/>
              </th>)}
            </tr></thead>
          <tbody>{pairs.map(p=><tr key={podKey(p.row,'candidate')} className={p===pair?'network-selected':undefined}><td><a href={link(p.row)} aria-current={p === pair ? "true" : undefined}>{field(p.row,'candidate')}</a></td>
            <td>{observations(p,'baseline_only').length}</td><td>{observations(p,'candidate_only').length}</td></tr>)}</tbody></table></div>
      </div></section>
      <section className="panel network-pod-diff-result">
        {pair && activeEvidence?.ids.length && activeEvidence.node && activeEvidence.pod ?
          <InternalConnectionDetail key={caseId + ':' + params.diff_evidence} connection={activeEvidence} back={link(pair.row)}/> : <>
        <PanelHead title="Difference Detail"/>
        {pair ? <>
          <div className="network-detail" tabIndex={0}>
            <h3>{field(base,'baseline')} / {field(pair.row,'candidate')}</h3>
            <div className="network-pod-diff-observations">
              {observationGroups.map(({label, records}) => records.length > 0 && <section key={label}>
                <h4>{label}</h4>
                <ul className="network-pod-diff-changes">
                  {records.map(row => {
                    const connection = internalConnection(row);
                    if (connection) return <li key={String(row.diff_id)} className="network-pod-diff-internal">
                      <div className="network-pod-diff-internal-row">
                        <div><span className="network-pod-diff-internal-label">Internal connection</span> <strong>{connection.peer || shown(detail(row).summary || row.summary)}</strong></div>
                        {!!connection.ids.length && connection.node && connection.pod && <a className="btn" href={link(pair.row, String(row.diff_id))}
                          aria-label={(connection.peer ? connection.peer + ' ' : '') + 'evidence'}>View evidence</a>}
                      </div>
                      {connection.address && <p><span className="mono">{connection.address}</span>{connection.service && <small>via Service</small>}</p>}
                    </li>;
                    const dest = row !== singleObservation ? evidence(row) : undefined;
                    return <li key={String(row.diff_id)}>
                      <p>{shown(detail(row).summary || row.summary)}</p>
                      {dest && <a className="btn network-pod-diff-record-link" href={dest}>Evidence</a>}
                    </li>;
                  })}
                </ul>
              </section>)}
              {!baseline.length && !target.length && <p className="network-pod-diff-note">No differences were found in the recorded network evidence.</p>}
            </div>
          </div>
          {singleEvidence && <footer className="network-pod-diff-evidence-footer">
            <a className="btn network-pod-diff-record-link" href={singleEvidence}>Evidence</a>
          </footer>}
        </> : <Empty>The selected comparison pair was not found.</Empty>}
        </>}
      </section></div>
  </>;
}
