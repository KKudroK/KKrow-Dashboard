import type { CSSProperties } from 'react';
import { Database } from 'lucide-react';
import { Empty, Facts, href, Metrics, PanelHead } from '../ui';
import { QueryState, useApi } from './api';
import { PodDiffSkeleton } from './Skeleton';
import FilterMenu from './FilterMenu';
import type { PodDiffData, PodDiffEvidence, PodDiffPair, RouteParams, UrlParams } from './contracts';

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
  { side: 'right_only', label: '비교 Pod에서만 관측' },
  { side: 'left_only', label: '기준 Pod에서만 관측' },
] as const;

function name(pod: PodRef) {
  return pod.pod_name || pod.pod_uid.slice(0, 12);
}

function podKey(pod: PodRef) {
  return JSON.stringify([pod.node_name, pod.pod_uid]);
}

function matchesPod(pod: PodRef, uid?: string, node?: string) {
  return pod.pod_uid === uid && (!node || pod.node_name === node);
}

function EvidenceLink({ href, summary }: { href: string; summary: string }) {
  return <a className="btn network-pod-diff-record-link" href={href} aria-label={'Evidence ' + summary}>Evidence</a>;
}

function Observation({ kind, summary, evidenceHref }: { kind: string; summary: string; evidenceHref?: string }) {
  const socket = kind === 'external_socket'
    ? summary.match(/^(?<process>.+) (?<protocol>\S+) -> (?<peer>\S+)$/)?.groups
    : undefined;

  return <li>
    <Facts items={socket
      ? [['상대 주소', socket.peer], ['프로세스', socket.process], ['프로토콜', socket.protocol]]
      : [[observationLabels[kind] ?? kind, summary]]}/>
    {evidenceHref && <EvidenceLink href={evidenceHref} summary={summary}/>}
  </li>;
}

function DiffContent({ data, params, caseId, link }: {
  data: PodDiffData; params: UrlParams; caseId: string; link: Link;
}) {
  const first = data.pairs[0];
  if (!first) return <section className="panel">
    <PanelHead title="Pod Diff" sub={caseId}/>
    <Empty>{data.available ? '러드럭이 자동으로 비교할 Pod 쌍을 찾지 못했습니다.' : '저장된 Pod 비교 자료가 없습니다.'}</Empty>
  </section>;

  const groups = new Map<string, PodDiffPair[]>();
  for (const item of data.pairs) {
    const key = podKey(item.baseline);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const group = data.pairs.find(item => matchesPod(item.baseline, params.baseline_pod_uid, params.baseline_node)) ?? first;
  const groupKey = podKey(group.baseline);
  const rows = groups.get(groupKey) ?? [group];
  const pair = rows.find(item => matchesPod(item.target, params.target_pod_uid, params.target_node)) ?? rows[0];
  const { baseline, target } = pair;
  const singleObservation = pair.network_diffs.length === 1 ? pair.network_diffs[0] : undefined;
  const max = Math.max(1, pair.baseline_only, pair.target_only);
  const selection = (item: PodDiffPair) => ({
    baseline_pod_uid: item.baseline.pod_uid, baseline_node: item.baseline.node_name,
    target_pod_uid: item.target.pod_uid, target_node: item.target.node_name,
  });
  const comparisonLink = (item: PodDiffPair) => link({
    view: 'pod-diff', tab: 'pod-diff', ...selection(item), pod_uid: null, process_id: null, node: null,
    peer_id: null, evidence_id: null, page: null,
  });
  const bar = (label: string, count: number, color: string) => <div className={color} key={label}>
    <div><span>{label}</span><b className="mono">{count}건</b></div>
    <div className="bar" aria-hidden="true"><i style={{ width: 100 * count / max + '%' }}/></div>
  </div>;
  const evidenceLink = (evidence: PodDiffEvidence) => href('network', {
    view: 'evidence', tab: 'evidence', kind: evidence.kind === 'socket' ? 'all-sockets' : evidence.kind,
    evidence_id: evidence.id, node: evidence.node_id, pod_uid: evidence.pod_uid,
    ...selection(pair),
  });
  return <>
    <Metrics items={[
      ['기준 Pod', name(baseline), 'network-pod-diff-name'],
      ['비교 Pod', name(target), 'network-pod-diff-name'],
      ['기준 Pod에서만 발견된 통신', `${pair.baseline_only}건`],
      ['비교 Pod에서만 발견된 통신', `${pair.target_only}건`]
    ]}/>
    <div className="network-evidence-grid network-pod-diff-grid">
      <section className="panel network-pod-diff-list">
        <PanelHead title="Pod Diff" sub={`${caseId} / ${pair.workload_stem}`}/>
        <div className="network-records">
          {groups.size > 1 && <div className="network-pod-diff-groups">
            <FilterMenu name="자동 비교 그룹" options={Array.from(groups, ([id, [item]]) => ({ id, name: item.workload_stem }))}
              selected={groupKey} includeAll={false} onChange={value => {
                const selected = groups.get(value)?.[0];
                if (selected) location.hash = comparisonLink(selected);
              }}/>
          </div>}
          <div className="network-mini-bars network-pod-diff-bars" style={{ '--bars': 2 } as CSSProperties}>
            {bar('기준 Pod에서만 발견', pair.baseline_only, 'blue')}
            {bar('비교 Pod에서만 발견', pair.target_only, 'purple')}
          </div>
          <div className="table-wrap" role="region" aria-label="비교 Pod 목록" tabIndex={0}>
            <table className="network-record-table network-pod-diff-table">
              <caption>두 Pod를 비교해 한쪽에서만 발견된 통신 기록을 셉니다.</caption>
              <thead><tr>
                <th scope="col">비교할 Pod</th>
                <th scope="col">기준 Pod에서만 발견된 통신</th>
                <th scope="col">이 Pod에서만 발견된 통신</th>
              </tr></thead>
              <tbody>{rows.map(item => {
                const pod = item.target;
                const active = item === pair;
                return <tr key={podKey(pod)} className={active ? 'network-selected' : undefined}>
                  <td><a aria-current={active ? 'true' : undefined} href={comparisonLink(item)}>{name(pod)}</a></td>
                  <td>{item.baseline_only}건</td><td>{item.target_only}건</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        </div>
        <footer className="network-card-source mono"><Database size={16} aria-hidden="true"/>{caseId} / analysis.db</footer>
      </section>
      <section className="panel network-pod-diff-result">
        <PanelHead title="Difference Detail"/>
        <div className="network-detail" tabIndex={0}>
          <h3>{name(baseline)} / {name(target)}</h3>
          <div className="network-pod-diff-observations">
            {sides.map(({ side, label }) => {
              const observations = pair.network_diffs.filter(item => item.side === side);
              return observations.length > 0 && <section key={side}>
                <h4>{label}</h4>
                <ul className="network-pod-diff-changes">{observations.map((observation, index) =>
                  <Observation key={JSON.stringify([observation.kind, observation.summary, index])}
                    kind={observation.kind} summary={observation.summary}
                    evidenceHref={observation !== singleObservation && observation.evidence ? evidenceLink(observation.evidence) : undefined}/>)}
                </ul>
              </section>;
            })}
            {!pair.network_diffs.length && <p className="network-pod-diff-note">저장된 통신 흔적에서 차이가 발견되지 않았습니다.</p>}
          </div>
        </div>
        {singleObservation?.evidence && <footer className="network-pod-diff-evidence-footer">
          <EvidenceLink href={evidenceLink(singleObservation.evidence)} summary={singleObservation.summary}/>
        </footer>}
      </section>
    </div>
  </>;
}

export default function PodDiff({ params, caseId, link }: { params: UrlParams; caseId: string; link: Link }) {
  const auto = useApi<PodDiffData>('/network/pod-diff');
  return <QueryState query={auto} fallback={<PodDiffSkeleton/>}>
    {data => <DiffContent data={data} params={params} caseId={caseId} link={link}/>}
  </QueryState>;
}
