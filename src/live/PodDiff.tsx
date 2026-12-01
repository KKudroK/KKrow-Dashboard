import type { CSSProperties } from 'react';
import { Database } from 'lucide-react';
import { Empty, Metrics, PanelHead } from '../ui';
import { QueryState, useApi } from './api';
import FilterMenu from './FilterMenu';
import type { PodDiffData, PodDiffPair, PodDiffPod, RouteParams, UrlParams } from './contracts';

type Link = (changes: RouteParams) => string;
type PodRef = PodDiffPair['baseline'];
const observationLabels: Readonly<Record<string, string>> = {
  external_socket: '소켓 기록',
  conntrack_snat_egress: 'SNAT 통신 경로',
  intra_pod_loopback: 'Pod 내부 루프백',
  intra_pod_unix: 'Pod 내부 Unix 소켓',
  tls_egress_chain: 'TLS 연결 경로',
  cri_exec_chain: 'CRI Exec 통신',
  cri_control_chain: 'CRI 제어 통신',
  outbound_http_client: '복원된 HTTP 목적지',
};
const sides = [
  { side: 'right_only', label: '비교 Pod에서만 관측', color: 'purple' },
  { side: 'left_only', label: '기준 Pod에서만 관측', color: 'blue' },
] as const;

function name(pod?: Pick<PodDiffPod, 'pod_name' | 'pod_uid'>) {
  return pod?.pod_name || pod?.pod_uid.slice(0, 12) || '선택 안 됨';
}

function isLive(pod: PodDiffPod) {
  return !/dead|exited|terminated|deleted|failed/i.test(pod.state);
}

function podKey(pod: PodRef) {
  return JSON.stringify([pod.node_name, pod.pod_uid]);
}

function Observation({ kind, summary }: Pick<PodDiffPair['network_diffs'][number], 'kind' | 'summary'>) {
  const socket = kind === 'external_socket'
    ? summary.match(/^(?<process>.+) (?<protocol>\S+) -> (?<peer>\S+)$/)?.groups
    : undefined;

  return <li>{socket ? <dl className="network-pod-diff-socket">
    <dt>상대 주소</dt><dd className="network-pod-diff-address">{socket.peer}</dd>
    <dt>프로세스</dt><dd>{socket.process}</dd>
    <dt>프로토콜</dt><dd>{socket.protocol}</dd>
  </dl> : <>
    <span>{observationLabels[kind] ?? kind}</span>
    <p>{summary}</p>
  </>}</li>;
}

function DiffContent({ data, pair, params, caseId, link }: {
  data: PodDiffData; pair?: PodDiffPair; params: UrlParams; caseId: string; link: Link;
}) {
  const baseline = pair?.baseline ?? data.pods.find(pod => pod.pod_uid === params.baseline_pod_uid &&
    (!params.baseline_node || pod.node_name === params.baseline_node)) ??
    (!data.pairs.length ? data.pods.find(pod => isLive(pod) && pod.pod_namespace !== 'kube-system' && pod.network_count > 0) ??
      data.pods.find(isLive) ?? data.pods[0] : undefined);
  const target = pair?.target ?? data.pods.find(pod => pod.pod_uid === params.target_pod_uid &&
    (!params.target_node || pod.node_name === params.target_node));
  const choices = [...data.pods].sort((a, b) =>
    Number(isLive(b)) - Number(isLive(a)) ||
    (a.pod_namespace || '').localeCompare(b.pod_namespace || '') || name(a).localeCompare(name(b)));
  const options = (pods: readonly PodRef[]) => pods.map(pod => ({ id: podKey(pod), name: `${name(pod)} / ${pod.node_name}` }));
  const baselineKey = baseline && podKey(baseline);
  const targetKey = target && podKey(target);
  const groups = [...new Map(data.pairs.map(item => [podKey(item.baseline), item.baseline])).values()];
  const groupPairs = data.pairs.filter(item => item.baseline.pod_uid === baseline?.pod_uid && item.baseline.node_name === baseline.node_name);
  const rows = pair && !groupPairs.some(item => item.target.pod_uid === pair.target.pod_uid && item.target.node_name === pair.target.node_name)
    ? [...groupPairs, pair] : groupPairs;
  const max = Math.max(1, pair?.baseline_only ?? 0, pair?.target_only ?? 0);
  const comparisonLink = (left?: PodRef, right?: PodRef) => {
    const comparison = left && left.pod_uid !== right?.pod_uid ? right : undefined;
    return link({ view: 'pod-diff', tab: 'pod-diff', baseline_pod_uid: left?.pod_uid ?? null,
      baseline_node: left?.node_name ?? null, target_pod_uid: comparison?.pod_uid ?? null,
      target_node: comparison?.node_name ?? null, pod_uid: null, process_id: null, node: null,
      peer_id: null, evidence_id: null, page: null });
  };
  const bar = (label: string, count: number, color: string) => <div className={color} key={label}>
    <div><span>{label}에서만 발견</span><b className="mono">{count}건</b></div>
    <div className="bar" aria-hidden="true"><i style={{ width: 100 * count / max + '%' }}/></div>
  </div>;
  return <>
    <Metrics items={[
      ['기준 Pod', name(baseline)], ['비교 Pod', name(target)],
      ['기준 Pod에서만 발견된 통신', pair ? `${pair.baseline_only}건` : '—'],
      ['비교 Pod에서만 발견된 통신', pair ? `${pair.target_only}건` : '—']
    ]}/>
    <div className="network-evidence-grid network-pod-diff-grid">
      <section className="panel network-pod-diff-list">
        <PanelHead title="Pod Diff" sub={baseline ? `${caseId} / namespace: ${baseline.pod_namespace || '미확인'}` : caseId}/>
        <div className="network-records">
          {!data.available ? <Empty>저장된 Pod 비교 프로필이 없습니다.</Empty> : <>
            {groups.length > 1 && <div className="network-pod-diff-group">
              <FilterMenu name="기준 Pod" options={options(groups)}
                selected={baselineKey} includeAll={false}
                onChange={value => { location.hash = comparisonLink(groups.find(pod => podKey(pod) === value)); }}/>
            </div>}
            {!data.pairs.length && <div className="network-pod-diff-filters">
              <FilterMenu name="기준 Pod" options={options(choices)} selected={baselineKey} includeAll={false}
                onChange={value => { location.hash = comparisonLink(choices.find(pod => podKey(pod) === value), target); }}/>
              <FilterMenu name="비교 Pod" options={options(choices.filter(pod => pod.pod_uid !== baseline?.pod_uid))}
                selected={targetKey} allLabel="비교 Pod 선택"
                onChange={value => { location.hash = comparisonLink(baseline, choices.find(pod => podKey(pod) === value)); }}/>
            </div>}
            {pair && <div className="network-mini-bars network-pod-diff-bars" style={{ '--bars': 2 } as CSSProperties}>
              {bar(name(pair.baseline), pair.baseline_only, 'blue')}
              {bar(name(pair.target), pair.target_only, 'purple')}
            </div>}
            {baseline && rows.length ? <div className="table-wrap" role="region" aria-label="비교 Pod 목록" tabIndex={0}><table className="network-record-table network-pod-diff-table">
              <caption>두 Pod를 비교해 한쪽에서만 발견된 통신 기록을 셉니다.</caption>
              <thead><tr>
                <th scope="col">비교할 Pod</th>
                <th scope="col">기준 Pod에서만 발견된 통신</th>
                <th scope="col">이 Pod에서만 발견된 통신</th>
              </tr></thead>
              <tbody>{rows.map(item => {
                const pod = item.target;
                const active = pod.pod_uid === target?.pod_uid && pod.node_name === target.node_name;
                return <tr key={podKey(pod)} className={active ? 'network-selected' : undefined}>
                <td><a aria-current={active ? 'true' : undefined} href={comparisonLink(baseline, pod)}>{name(pod)}</a></td>
                <td>{item.baseline_only}건</td><td>{item.target_only}건</td>
              </tr>;
              })}</tbody>
            </table></div> : <Empty>비교할 Pod 쌍이 없습니다. 두 Pod를 선택하세요.</Empty>}
          </>}
        </div>
        <footer className="network-card-source mono"><Database size={16} aria-hidden="true"/>{caseId} / analysis.db</footer>
      </section>
      <section className="panel network-pod-diff-result">
        <PanelHead title="Difference Detail"/>
        {pair ? <div className="network-detail" tabIndex={0}>
          <h3>{name(pair.baseline)} / {name(pair.target)}</h3>
          <p>기준 노드 {pair.baseline.node_name} / 비교 노드 {pair.target.node_name}</p>
          <div className="network-pod-diff-observations">
            {sides.map(({ side, label, color }) => {
              const observations = pair.network_diffs.filter(item => item.side === side);
              return observations.length > 0 && <section key={side}>
                <h4 className={color}>{label}</h4>
                <ul className="network-pod-diff-changes">{observations.map((observation, index) =>
                  <Observation key={JSON.stringify([observation.kind, observation.summary, index])} {...observation}/>)}
                </ul>
              </section>;
            })}
            {!pair.network_diffs.length && <p className="network-pod-diff-note">저장된 통신 흔적에서 차이가 발견되지 않았습니다.</p>}
          </div>
        </div> : <Empty>{data.available ? '비교할 두 Pod를 선택하세요.' : '저장된 Pod 비교 결과가 없습니다.'}</Empty>}
      </section>
    </div>
  </>;
}

export default function PodDiff({ params, caseId, link }: { params: UrlParams; caseId: string; link: Link }) {
  const auto = useApi<PodDiffData>('/network/pod-diff');
  const { baseline_pod_uid: baseline, target_pod_uid: target, baseline_node: baselineNode, target_node: targetNode } = params;
  const matchesSelection = (pair: PodDiffPair) =>
    (!baseline || pair.baseline.pod_uid === baseline) && (!baselineNode || pair.baseline.node_name === baselineNode) &&
    (!target || pair.target.pod_uid === target) && (!targetNode || pair.target.node_name === targetNode);
  const autoPair = auto.data?.pairs.find(matchesSelection);
  const explicit = Boolean(auto.data?.available && baseline && target && !(autoPair && baselineNode && targetNode));
  const selected = useApi<PodDiffData>(explicit ? '/network/pod-diff' : null, {
    baseline_pod_uid: baseline, target_pod_uid: target, baseline_node: baselineNode, target_node: targetNode
  });
  return <QueryState query={auto}>{autoData => explicit
    ? <QueryState query={selected}>{data => <DiffContent data={autoData} pair={data.pairs.find(matchesSelection)} params={params} caseId={caseId} link={link}/>}</QueryState>
    : <DiffContent data={autoData} pair={autoPair} params={params} caseId={caseId} link={link}/>}
  </QueryState>;
}
