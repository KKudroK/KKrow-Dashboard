import { useCollection } from './useCollection';
import { Empty, Facts, Metrics, Pager, PanelHead, Title, go, href } from './ui';
import FilterMenu from './FilterMenu';
import { WorkloadSkeleton } from './Skeleton';
import WorkloadGraph, { type Relation } from './WorkloadGraph';
import type { UrlParams } from './routeTypes';

type Pod = {
  node_id: string; pod_uid: string; pod_name: string | null; pod_namespace: string | null;
  containers: string[]; live_proc_count: number; dead_proc_count: number;
};
type Process = {
  process_key: string; comm: string; host_pid: number; pod_uid: string | null; node_id: string;
  container_id: string | null; container_name: string | null; target_id: string | null;
  runtime_family: string | null; runtime_version: string | null;
};
type Node = { node_id: string; node_name: string };
export default function V13Workload({ params, nodes, totalProcesses }: {
  params: UrlParams; nodes: Node[]; totalProcesses?: number;
}) {
  const all = useCollection<Pod>('/api/v1/v13/pods');
  const pods = all?.items || [];
  const filtered = params.node ? pods.filter(p => p.node_id === params.node) : pods;
  const size = 40;
  const podKey = (p: Pod) => JSON.stringify([p.node_id, p.pod_uid]);
  const linkedPage = params.pod ? Math.floor(filtered.findIndex(p => podKey(p) === params.pod) / size) + 1 : 1;
  const page = Math.min(Math.max(1, Math.floor(Number(params.page) || linkedPage)), Math.max(1, Math.ceil(filtered.length / size)));
  const visible = filtered.slice((page - 1) * size, page * size);
  const pod = params.pod ? visible.find(p => podKey(p) === params.pod) :
    visible.find(p => p.containers.length && p.live_proc_count) || visible.find(p => p.containers.length) || visible[0];
  const processes = useCollection<Process>(pod && '/api/v1/v13/processes?' + new URLSearchParams({node: pod.node_id, pod: pod.pod_uid}));
  const matched = processes?.items?.filter(p => p.node_id === pod?.node_id && p.pod_uid === pod?.pod_uid) || [];
  const ids = [...new Set([...(pod?.containers || []), ...matched.map(p => p.container_id)])];
  const linkedProcess = params.process ? matched.find(p => p.process_key === params.process) : undefined;
  const container = params.container === undefined ? (linkedProcess ? linkedProcess.container_id : ids.find(id => matched.some(p => id === p.container_id)) ?? ids[0]) :
    ids.find(id => (id ?? '__unattributed__') === params.container);
  const inContainer = matched.filter(p => p.container_id === container);
  const proc = params.process ? inContainer.find(p => p.process_key === params.process) : inContainer[0];
  const containerKey = (id: string | null) => 'container:' + (id ?? '');
  const isContainerId = (value: string) => /^(?:[a-z]+:\/\/)?[a-f0-9]{12,64}$/i.test(value);
  const containerName = (id: string | null) => id
    ? matched.find(p => p.container_id === id && p.container_name)?.container_name || (isContainerId(id) ? 'ID ' + id.slice(0, 12) : id)
    : '컨테이너 소속 미확인';
  const nodeName = (id: string) => nodes.find(n => n.node_id === id)?.node_name || id;
  const link = (selection: UrlParams) => href('workload', { ...params, ...selection });
  const relations: Relation[] = [];
  if (pod) for (const id of ids) if (id) relations.push({ from: podKey(pod), to: containerKey(id), tone: 'amber' });
  if (container) for (const p of inContainer) relations.push({ from: containerKey(container), to: p.process_key, tone: 'purple' });
  const containerCount = new Set(pods.flatMap(p => p.containers.map(id => JSON.stringify(isContainerId(id) ? [p.node_id, id] : [p.node_id, p.pod_uid, id])))).size;
  const podLabel = (p: Pod) => p.pod_name || p.pod_uid;
  function containerSubtext(id: string | null) {
    const members = matched.filter(p => p.container_id === id);
    if (!id) return '프로세스 ' + members.length + '개';
    if (members.some(p => p.container_name) && isContainerId(id)) return 'ID ' + id.replace(/^[\w-]+:\/\//, '').slice(0, 12);
    const names = [...new Set(members.map(p => p.comm).filter(Boolean))];
    return names.length ? '프로세스 ' + names.join(', ') : undefined;
  }
  if (!all) return <WorkloadSkeleton/>;
  return <div className="workload-screen live-screen">
    <Title>Workload Relation</Title>
    <Metrics items={[[ 'Pod', all?.items ? pods.length : '—', 'blue'], ['컨테이너', all?.items ? containerCount : '—', 'amber'], ['프로세스', totalProcesses ?? '—', 'purple']]}/>
    <div className="work-grid">
      <section className="panel graph-panel">
        <PanelHead title="워크로드 탐색" sub={pod && [nodeName(pod.node_id), pod.pod_namespace && 'namespace: ' + pod.pod_namespace].filter(Boolean).join(' / ')}
          end={<FilterMenu name="노드" allLabel="전체 노드" selected={params.node} options={nodes.map(n => ({ id: n.node_id, name: n.node_name || n.node_id }))} onChange={node => go('workload', { node })}/>}/>
        {all?.error ? <Empty>{all.error}</Empty> : !visible.length ? <Empty>{'저장된 워크로드가 없습니다.'}</Empty> :
          <WorkloadGraph podList={href('pods', { view: 'records', node: params.node })} processList={href('processes', { node: params.node })} relations={relations} podCount={visible.length} containerCount={ids.filter(Boolean).length}
            pods={visible.map(p => ({ id: podKey(p), title: podLabel(p), selected: p === pod,
              sub: [p.pod_namespace, nodeName(p.node_id)].filter(Boolean).join(' / '),
              withoutRelations: !p.containers.length && !p.live_proc_count && !p.dead_proc_count,
              tooltip: [podLabel(p), p.pod_namespace, nodeName(p.node_id), p.pod_uid].filter(Boolean).join('\n'),
              to: link({ pod: podKey(p), container: undefined, process: undefined }) }))}
            containers={ids.map(id => ({ id: containerKey(id), title: containerName(id), sub: containerSubtext(id),
              tooltip: id || undefined, selected: id === container,
              to: link({ pod: pod && podKey(pod), container: id ?? '__unattributed__', process: undefined }) }))}
            processes={inContainer.map(p => ({ id: p.process_key, title: p.comm, sub: 'PID ' + p.host_pid + ' / ' + (p.runtime_family || '런타임 미확인'),
              selected: p === proc, to: link({ pod: pod && podKey(pod), container: container ?? '__unattributed__', process: p.process_key }) }))}/>}
        {filtered.length > size && <Pager dragSelector=".graph-scroll, .panel-head" page={page} total={filtered.length} size={size} onChange={page => go('workload', { node: params.node, page })}/>}
      </section>
      <section className="panel inspector"><PanelHead title="프로세스 상세"/>
        {proc && pod ? <div className="detail-body" role="region" aria-label="선택한 프로세스 정보" tabIndex={0}>
          <h3>{proc.comm}</h3><p className="muted">PID {proc.host_pid}</p>
          <Facts items={[[ '노드', nodeName(proc.node_id)], ['런타임', [proc.runtime_family, proc.runtime_version].filter(Boolean).join(' ') || '미확인'],
            ['Pod', <span className="workload-identity">{podLabel(pod)}<small>UID {pod.pod_uid}</small></span>],
            ['컨테이너', <span className="workload-identity">{containerName(proc.container_id)}<small>{proc.container_id}</small></span>]]}/>
          <div className="bottom-actions">
            <a className="btn primary" href={href('network', { node: proc.node_id, pid: proc.host_pid })}>Network 열기</a>
            {proc.target_id && <a className="btn" href={href('cfg', { node: proc.node_id, target_id: proc.target_id })}>함수 흐름 보기</a>}
          </div>
        </div> : <Empty>{processes?.error || (pod && !processes ? '프로세스를 불러오는 중입니다.' : '소속이 확인된 프로세스가 없습니다.')}</Empty>}
      </section>
    </div>
  </div>;
}
