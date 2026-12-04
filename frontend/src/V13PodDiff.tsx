import { useMemo } from 'react';
import { useCollection } from './useCollection';
import { DataSource, MiniBars } from './NetworkEvidenceOverview';
import FilterMenu from './FilterMenu';
import { Empty, Metrics, PanelHead } from './ui';
import { LoadingRows } from './Skeleton';
import { apiUrl, evidenceLink, field, networkFilters, shown, type Row } from './networkEvidenceV13';
import type { UrlParams } from './routeTypes';

type Pair = { row: Row; records: Row[] };
const podKey = (r: Row, side: string) => JSON.stringify([r[side + '_node_id'], r[side + '_pod_uid']]);
const detail = (row: Row) => (row.detail_json ?? {}) as Row;
export default function V13PodDiff({ params, caseId, podName }: {params: UrlParams; caseId: string; podName?: string}) {
  const scope = { ...networkFilters(params), workload_pod: params.workload_pod };
  const selectedPod = scope.workload_pod || scope.pod;
  const workloadPodKey = scope.workload_pod && scope.node && JSON.stringify([scope.node, scope.workload_pod]);
  const missingPod = scope.pid && !selectedPod;
  const result = useCollection<Row>(missingPod ? undefined : apiUrl('pod-diff', {node:scope.node, pod:selectedPod}));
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
  if (missingPod) return <section className="panel"><PanelHead title="Pod Diff"/><Empty>선택한 프로세스의 소속 Pod를 확인할 수 없습니다.</Empty></section>;
  if (!result) return <LoadingRows/>;
  if (result.error) return <p className="v13-error" role="alert">{result.error}</p>;
  const choices = [...groups.values()].map(group => [...group.values()][0].row);
  const base = params.baseline_pod_uid ? choices.find(r => r.baseline_pod_uid === params.baseline_pod_uid && (!params.baseline_node || r.baseline_node_id === params.baseline_node)) : choices[0];
  if (!base) return <section className="panel"><PanelHead title="Pod Diff" sub={podName || selectedPod}/><Empty>
    {groups.size ? '선택한 비교 쌍이 없습니다.' : selectedPod ? '이 Pod가 포함된 rrudrok 비교 결과가 없습니다.' : '이 범위에 저장된 비교 쌍이 없습니다.'}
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
      const match = /^(.*):(\d+)$/.exec(String(info.key));
      if (match) return evidenceLink('sockets',context,{kind:'all-sockets',peerIp:match[1],peerPort:match[2]});
    }
    if (info.kind === 'outbound_http_client') return evidenceLink('sessions',context,{group:'http',source:'go_http_client',search:String(info.key)});
  }
  const singleObservation = baseline.length + target.length === 1 ? baseline[0] || target[0] : undefined;
  const singleEvidence = singleObservation && evidence(singleObservation);
  const observationGroups = [['기준 Pod에서만 관측', baseline], ['비교 Pod에서만 관측', target]] as const;
  return <>
    <Metrics items={[[ '기준 Pod',field(base,'baseline'),'network-pod-diff-name' ],['비교 Pod',pair ? field(pair.row,'candidate') : '—','network-pod-diff-name'],
      ['기준 Pod에서만 발견된 통신',baseline.length+'건'],['비교 Pod에서만 발견된 통신',target.length+'건']]}/>
    <div className="network-evidence-grid network-pod-diff-grid"><section className="panel network-pod-diff-list">
      <PanelHead title="Pod Diff" sub={caseId + ' / ' + (podName || selectedPod || shown(base.workload_stem))} end={choices.length > 1 && <FilterMenu name="자동 비교 그룹"
        options={choices.map(row => ({id:podKey(row,'baseline'),name:field(row,'baseline')}))} selected={podKey(base,'baseline')} includeAll={false}
        onChange={value=>{const r=choices.find(row=>podKey(row,'baseline')===value); if(r) location.hash=link(r);}}/>}/>
      <div className="network-records"><div className="network-pod-diff-bars"><MiniBars items={[[ '기준 Pod에서만 발견',baseline.length ],['비교 Pod에서만 발견',target.length]]}/></div>
        <div className="table-wrap" role="region" aria-label="비교 Pod 목록" tabIndex={0}>
          <table className="network-record-table network-pod-diff-table">
            <caption>두 Pod를 비교해 한쪽에서만 발견된 통신 기록을 셉니다.</caption>
            <thead><tr><th scope="col">비교할 Pod</th><th scope="col">기준 Pod에서만 발견된 통신</th>
              <th scope="col">이 Pod에서만 발견된 통신</th></tr></thead>
          <tbody>{pairs.map(p=><tr key={podKey(p.row,'candidate')} className={p===pair?'network-selected':undefined}><td><a href={link(p.row)} aria-current={p === pair ? "true" : undefined}>{field(p.row,'candidate')}</a></td>
            <td>{observations(p,'baseline_only').length}건</td><td>{observations(p,'candidate_only').length}건</td></tr>)}</tbody></table></div>
      </div><DataSource>analysis.db / replica_differences</DataSource></section>
      <section className="panel network-pod-diff-result"><PanelHead title="Difference Detail"/>
        {pair ? <>
          <div className="network-detail" tabIndex={0}>
            <h3>{field(base,'baseline')} / {field(pair.row,'candidate')}</h3>
            <div className="network-pod-diff-observations">
              {observationGroups.map(([label, records]) => records.length > 0 && <section key={label}>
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
              {!baseline.length && !target.length && <p className="network-pod-diff-note">저장된 통신 흔적에서 차이가 발견되지 않았습니다.</p>}
            </div>
            <div className="network-detail-actions">
              <a className="btn" href={evidenceLink('diff',{node:String(pair.row.candidate_node_id),pod:String(pair.row.candidate_pod_uid)},{group:'relations'})}>비교 Pod의 통신 관계</a>
            </div>
          </div>
          {singleEvidence && <footer className="network-pod-diff-evidence-footer">
            <a className="btn network-pod-diff-record-link" href={singleEvidence}>Evidence</a>
          </footer>}
        </> : <Empty>선택한 비교 쌍이 없습니다.</Empty>}
      </section></div>
  </>;
}
