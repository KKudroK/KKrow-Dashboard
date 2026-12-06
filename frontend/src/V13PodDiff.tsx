import { useMemo } from 'react';
import { useCollectionRead } from './useCollection';
import { DataSource, MiniBars } from './NetworkEvidenceOverview';
import FilterMenu from './FilterMenu';
import HelpTip from './live/HelpTip';
import { Empty, Metrics, PanelHead, Pending } from './ui';
import { LoadingRows, SkeletonLine, SkeletonTableRows } from './Skeleton';
import { apiUrl, evidenceLink, field, networkFilters, shown, splitEndpoint, type Row } from './networkEvidenceV13';
import type { UrlParams } from './routeTypes';

type Pair = { row: Row; records: Row[] };
const podKey = (r: Row, side: string) => JSON.stringify([r[side + '_node_id'], r[side + '_pod_uid']]);
const detail = (row: Row) => (row.detail_json ?? {}) as Row;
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
    const hasComparison = firstPage?.some(row => (!workloadPodKey || podKey(row,'baseline') === workloadPodKey) &&
      (!params.baseline_pod_uid || row.baseline_pod_uid === params.baseline_pod_uid) &&
      (!params.baseline_node || row.baseline_node_id === params.baseline_node) &&
      (!params.target_pod_uid || row.candidate_pod_uid === params.target_pod_uid) &&
      (!params.target_node || row.candidate_node_id === params.target_node));
    return <>
      {hasComparison && <Metrics items={['Baseline pod', 'Comparison pod', 'Baseline only', 'Comparison only']
        .map(label => [label, <SkeletonLine/>] as const)}/>}
      <div className="network-evidence-grid network-pod-diff-grid">
      <section className="panel network-pod-diff-list" aria-busy="true">
        <PanelHead title="Pod Diff" sub={podName || selectedPod}/>
        <Pending label="Loading comparisons"/>
        {hasComparison && <div className="network-records"><div className="table-wrap">
          <table className="network-record-table network-pod-diff-table">
            <thead><tr><th scope="col">Pod to compare</th><th scope="col">Baseline only</th><th scope="col">Comparison only</th></tr></thead>
            <SkeletonTableRows columns={3}/>
          </table>
        </div></div>}
        <DataSource>analysis.db / replica_differences</DataSource>
      </section>
      <section className="panel network-pod-diff-result" aria-busy="true">
        <PanelHead title="Difference Detail"/>
        {hasComparison && <LoadingRows label="Loading comparison details" count={4}/>}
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
  const link = (row: Row) => evidenceLink('diff',scope,{ baseline_node:String(row.baseline_node_id),baseline_pod_uid:String(row.baseline_pod_uid),target_node:String(row.candidate_node_id),target_pod_uid:String(row.candidate_pod_uid) });
  const observations = (p: Pair | undefined, side: string) => (p?.records || []).filter(r => r.diff_category === 'network' && detail(r).side === side);
  const baseline = observations(pair, 'baseline_only'), target = observations(pair, 'candidate_only');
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
      </div><DataSource>analysis.db / replica_differences</DataSource></section>
      <section className="panel network-pod-diff-result"><PanelHead title="Difference Detail"/>
        {pair ? <>
          <div className="network-detail" tabIndex={0}>
            <h3>{field(base,'baseline')} / {field(pair.row,'candidate')}</h3>
            <div className="network-pod-diff-observations">
              {observationGroups.map(({label, records}) => records.length > 0 && <section key={label}>
                <h4>{label}</h4>
                <ul className="network-pod-diff-changes">
                  {records.map(row => {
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
      </section></div>
  </>;
}
