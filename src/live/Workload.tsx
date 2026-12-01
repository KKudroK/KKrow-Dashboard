import React, { useLayoutEffect, useRef } from 'react';
import { GitFork } from 'lucide-react';
import { Facts, Metrics, PanelHead, Title, Empty, go, href } from '../ui';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, PageNav, shortContainerId, shown, type LiveScreenProps } from './api';
import type { CaseSummary, Container, MemoryOverview, MemoryPage, Page, Process, ResourceEvidence, RouteParams, Workload as WorkloadRow } from './contracts';
import { sameCase } from './MemoryEvidence';
import WorkloadMemory from './WorkloadMemory';
import RequestProvenanceScreen from './RequestProvenance';
import NodeFilter from './NodeFilter';
import podIcon from '../assets/workload/pod.png';
import processIcon from '../assets/workload/process.png';
import '../Workload.css';

const unconfirmedContainerLabel = '컨테이너 소속 미확인';

function Column({ name, color, icon, items, count = items.length }: {
  name: string; color: string; icon: React.ReactNode;
  items: WorkloadCard[]; count?: number;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const selectedId = items.find(item => item.selected)?.id;
  useLayoutEffect(() => {
    const list = listRef.current;
    const card = list?.querySelector('.node.selected');
    if (!list || !card) return;
    const area = list.getBoundingClientRect();
    const selected = card.getBoundingClientRect();
    const zoom = list.currentCSSZoom || Number(getComputedStyle(document.documentElement).zoom) || 1;
    if (selected.top < area.top) list.scrollTop += Math.floor((selected.top - area.top) / zoom);
    else if (selected.bottom > area.bottom) list.scrollTop += Math.ceil((selected.bottom - area.bottom) / zoom);
  }, [selectedId]);
  return <div className={'node-column ' + color}>
    <div className="column-label"><span>{name}</span><span>{count}</span></div>
    <div ref={listRef} className="node-list" role="region" aria-label={name + ' 목록'} tabIndex={items.some(item => item.to) ? 0 : undefined}>{items.map(item =>
      <a key={item.id} className={'node' + (item.selected ? ' selected' : '') + (item.withoutRelations ? ' without-relations' : '')}
        data-workload-card={item.id}
        title={item.tooltip || item.title}
        href={item.to} aria-current={item.to && item.selected ? 'true' : undefined}>
        {icon}
        <span className="workload-card-label"><b>{item.title}</b>{item.sub && <small>{item.sub}</small>}</span>
      </a>
    )}</div>
  </div>;
}

type WorkloadCard = { id: string; title: string; sub?: string; tooltip?: string; selected: boolean; to?: string; withoutRelations?: boolean };
type ContainerChoice = Omit<Container, 'container_id'> & { container_id: string | null };
type Relation = { from: string; to: string; tone: 'amber' | 'purple' };

function podLabel(pod: WorkloadRow) {
  const name = pod.pod_name?.trim();
  const uid = pod.pod_uid;
  if (name) return name;
  if (!uid) return 'Pod 소속 미확인';
  return uid.length > 8 ? 'Pod UID ' + uid.slice(0, 8) + '…' : 'Pod UID ' + uid;
}

function containerLabel(container: ContainerChoice) {
  if (!container.container_id) return unconfirmedContainerLabel;
  return container.container_name?.trim() || 'ID ' + shortContainerId(container.container_id);
}

function containerSubtext(container: ContainerChoice) {
  if (!container.container_id || container.container_name?.trim()) return '프로세스 ' + container.processes.length + '개';
  const processNames = new Set(container.processes.map(process => process.comm).filter(Boolean));
  return processNames.size ? '프로세스 ' + [...processNames].join(', ') : undefined;
}

function RelationshipGraph({ pods, podCount, containers, containerCount, processes, relations }: {
  pods: WorkloadCard[]; podCount: number; containers: WorkloadCard[]; containerCount: number;
  processes: WorkloadCard[]; relations: Relation[];
}) {
  const graphRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const graph = graphRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!graph || !canvas || !ctx) return;

    const draw = () => {
      const origin = graph.getBoundingClientRect();
      if (!origin.width || !origin.height) return;
      const scale = Math.min(window.devicePixelRatio || 1, 4096 / origin.width, 4096 / origin.height);
      canvas.width = Math.ceil(origin.width * scale);
      canvas.height = Math.ceil(origin.height * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.lineWidth = 2;
      const colors = getComputedStyle(graph);
      const cards = new Map<string, { left: number; right: number; middle: number }>();
      for (const list of graph.querySelectorAll<HTMLElement>('.node-list')) {
        const bounds = list.getBoundingClientRect();
        for (const card of list.querySelectorAll<HTMLElement>('[data-workload-card]')) {
          const id = card.dataset.workloadCard;
          const rect = card.getBoundingClientRect();
          const top = Math.max(rect.top, bounds.top);
          const bottom = Math.min(rect.bottom, bounds.bottom);
          if (id && bottom > top) {
            cards.set(id, { left: rect.left, right: rect.right, middle: (top + bottom) / 2 });
          }
        }
      }

      for (const { from, to, tone } of relations) {
        const source = cards.get(from);
        const target = cards.get(to);
        if (!source || !target) continue;
        const x1 = source.right - origin.left, x2 = target.left - origin.left;
        const y1 = source.middle - origin.top, y2 = target.middle - origin.top;
        const midX = (x1 + x2) / 2;
        ctx.strokeStyle = colors.getPropertyValue('--' + tone).trim();
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.bezierCurveTo(midX, y1, midX, y2, x2, y2);
        ctx.stroke();
      }
    };
    draw();
    let frame: number | undefined;
    const scheduleDraw = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        draw();
      });
    };
    const resize = new ResizeObserver(scheduleDraw);
    resize.observe(graph);
    graph.addEventListener('scroll', scheduleDraw, true);
    return () => {
      resize.disconnect();
      graph.removeEventListener('scroll', scheduleDraw, true);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [relations]);

  return <div className="graph-scroll" role="region" tabIndex={0} aria-label="워크로드 계층">
    <div className="graph live-workload-graph" ref={graphRef}>
      {!!relations.length && <canvas ref={canvasRef} className="live-workload-relations" aria-hidden="true"/>}
      <Column name="POD" color="blue" items={pods} count={podCount}
        icon={<img className="workload-node-icon" src={podIcon} width="20" height="20" alt=""/>}/>
      <div>
        <Column key={pods.find(pod => pod.selected)?.id} name="CONTAINER" color="amber"
          icon={<span className="workload-node-icon workload-container-icon" aria-hidden="true"/>}
          items={containers} count={containerCount}/>
        {!containers.length && <p className="live-workload-empty">연결된 컨테이너가 없습니다.</p>}
      </div>
      <div>
        <Column key={containers.find(container => container.selected)?.id} name="PROCESS" color="purple" items={processes}
          icon={<img className="workload-node-icon" src={processIcon} width="20" height="20" alt=""/>}/>
        {!processes.length && <p className="live-workload-empty">연결된 프로세스가 없습니다.</p>}
      </div>
    </div>
  </div>;
}

function WorkloadSources({ node, activeCase }: { node?: string; activeCase: CaseSummary }) {
  const files = useApi<MemoryPage<ResourceEvidence>>('/memory/resources', { node, go_linked: true, limit: 1, offset: 0 });
  const counts = useApi<MemoryOverview>('/memory/overview', { node });
  const file = files.data && sameCase(files.data, activeCase) && files.data.status !== 'unavailable'
    ? files.data.items.find(row => row.process_id && row.go_object_count > 0) : undefined;
  const filters = counts.data && sameCase(counts.data, activeCase) && counts.data.status !== 'unavailable' && counts.data.counts.filters;
  if (!file && !filters) return null;
  return <nav className="memory-shortcuts" aria-label="관측된 메모리 근거">
    {file && <a href={href('workload', { process_id: file.process_id, evidence: 'resources', fd: file.fd })}>
      Go 객체 연결 · {file.comm} · FD {file.fd}</a>}
    {Boolean(filters) && <a href={href('network', { view: 'packet-filters', node })}>패킷 필터 연결 {filters}건</a>}
  </nav>;
}

function ProcessDetails({ process: p }: { process: Process }) {
  const podName = p.pod_name?.trim(), containerName = p.container_name?.trim();
  const identifiers = [
    ...(podName && p.pod_uid ? [['Pod UID', p.pod_uid] as const] : []),
    ...(containerName && p.container_id ? [['컨테이너 ID', p.container_id] as const] : [])
  ];
  return <div className="detail-body">
    <h3>{p.comm}</h3><p className="muted">PID {p.host_pid}</p>
    <Facts items={[
      ['노드', p.node_name], ['런타임', [p.runtime_family, p.runtime_version].filter(Boolean).join(' ') || '—'],
      podName ? ['Pod', podName] : ['Pod UID', shown(p.pod_uid)],
      containerName ? ['컨테이너', containerName] : ['컨테이너 ID', p.container_id || '미확인'],
      ['매칭 상태', shown(p.match_status)]
    ]}/>
    {identifiers.length > 0 && <details className="workload-identifiers">
      <summary>Pod·컨테이너 식별자</summary>
      <Facts items={identifiers}/>
    </details>}
    <div className="bottom-actions memory-actions" role="group" aria-label="프로세스 관련 화면">
      <a className="btn primary" href={href('workload', { process_id: p.id, evidence: 'resources' })}>메모리 근거 보기</a>
      <a className="btn" href={href('network', { process_id: p.id })}>Network 열기</a>
      {p.runtime_family === 'go' && <a className="btn" href={href('workload', {
        evidence: 'provenance', node: p.node_id, process_id: p.id
      })}>요청 관계 보기</a>}
      {p.target_id && (p.cfg_units ?? 0) > 0 && <a className="btn" href={href('cfg', { target_id: p.target_id, process_id: p.id })}>함수 흐름 보기</a>}
    </div>
  </div>;
}

function WorkloadExplorer({ params, activeCase, onPrepared }: LiveScreenProps) {
  const page = usePage(params);
  const { pod: podId, container: containerId, process_id: processId } = params;
  const process = useApi<Process>(!podId && processId ? '/processes/' + encodeURIComponent(processId) : null);
  const fromProcess = process.data;
  const node = params.node || fromProcess?.node_id;
  const workloads = useApi<Page<WorkloadRow>>('/workloads', { node, pod_uid: fromProcess?.pod_uid, limit: pageSize, offset: (page - 1) * pageSize });
  if (useScreenPreparation(onPrepared, process, workloads)) return null;
  const link = (changes: RouteParams) => href('workload', { ...params, ...changes });
  const items = workloads.data?.items || [];
  const pod = podId ? items.find(item => item.id === podId || item.observation_ids?.includes(podId)) :
    fromProcess ? items.find(item => item.pod_uid === fromProcess.pod_uid && item.node_id === fromProcess.node_id) :
    !processId ? items.find(item => item.pod_uid && item.containers.length > 0) || items[0] : undefined;
  const containers: ContainerChoice[] = pod ? [
    ...pod.containers,
    ...(pod.processes_unattributed.length > 0 ?
      [{ id: 'unattributed', container_id: null, processes: pod.processes_unattributed }] : [])
  ] : [];
  const container = containerId ? containers.find(item => item.id === containerId) :
    processId ? containers.find(item => item.processes.some(p => p.id === processId)) : containers[0];
  const processes = container?.processes || [];
  const selectedProcess = processId ? processes.find(item => item.id === processId) : processes[0];
  const standaloneProcess = !selectedProcess && !podId && !containerId && !params.node && workloads.data
    ? fromProcess : undefined;
  const evidenceProcess = selectedProcess || standaloneProcess;
  if (evidenceProcess && ['resources', 'execution', 'stacks'].includes(params.evidence || '')) {
    return <WorkloadMemory process={evidenceProcess} params={params} activeCase={activeCase}/>;
  }
  const trail = [pod && podLabel(pod), container && containerLabel(container), selectedProcess?.comm].filter(Boolean).join(' / ');
  const workloadContext = pod ? (pod.node_name || '노드 소속 미확인') + ' / namespace: ' + (pod.namespace || '미확인') :
    activeCase.nodes.find(item => item.id === node)?.name;
  const relations: Relation[] = [];
  if (pod?.pod_uid) {
    relations.push(...pod.containers.map((item): Relation => ({ from: pod.id, to: item.id, tone: 'amber' })));
  }
  if (container?.container_id) {
    relations.push(...processes.map((item): Relation => ({ from: container.id, to: item.id, tone: 'purple' })));
  }
  return <div className="workload-screen live-screen">
    <Title end={<a className="btn primary" href={href('workload', {
      evidence: 'provenance', node: params.node
    })}><GitFork size={16} aria-hidden="true"/>Provenance Graph</a>}>Workload Relation</Title>
    <Metrics items={[
      ['Pod', activeCase.counts.pods, 'blue'], ['컨테이너', activeCase.counts.containers, 'amber'],
      ['프로세스', activeCase.counts.processes, 'purple']
    ]}/>
    <div className="work-grid">
      <section className="panel graph-panel">
        <PanelHead title="워크로드 탐색" sub={workloadContext}
          end={<NodeFilter nodes={activeCase.nodes} selected={node} onChange={value => go('workload', { node: value })}/>}/>
        <QueryState query={workloads}>{data => {
          if (!data.items.length) return <Empty>저장된 워크로드가 없습니다.</Empty>;
          return <>
            <RelationshipGraph relations={relations} containerCount={pod?.containers.length ?? 0}
              podCount={data.items.filter(item => item.pod_uid).length}
              pods={data.items.map(item => {
                const title = podLabel(item);
                const sub = [item.namespace, item.node_name || '노드 소속 미확인'].filter(Boolean).join(' / ');
                return {
                  id: item.id, title, sub, selected: item === pod,
                  withoutRelations: !item.containers.length && !item.processes_unattributed.length,
                  tooltip: [title, sub, !item.pod_name?.trim() && item.pod_uid && 'Pod UID ' + item.pod_uid].filter(Boolean).join('\n'),
                  to: link({ pod: item.id, container: null, process_id: null })
                };
              })}
              containers={containers.map(item => {
                const title = containerLabel(item);
                const sub = containerSubtext(item);
                const fullId = !item.container_name?.trim() && item.container_id && '컨테이너 ID ' + item.container_id;
                return {
                  id: item.id, title, sub, selected: item === container,
                  tooltip: [fullId || title, sub].filter(Boolean).join('\n'),
                  to: link({ pod: pod?.id, container: item.id, process_id: null })
                };
              })}
              processes={processes.map(item => ({
                id: item.id, title: item.comm, sub: 'PID ' + item.host_pid,
                selected: item.id === selectedProcess?.id, to: link({ pod: pod?.id, container: container?.id, process_id: item.id })
              }))}/>
            <footer className="trail memory-trail"><span title={trail}>{trail}</span><WorkloadSources node={params.node} activeCase={activeCase}/></footer>
            {data.total > data.limit && <PageNav data={data} page={page} go={page => go('workload', { node: params.node, page })}/>}
          </>;
        }}</QueryState>
      </section>
      <section className="panel inspector">
        <PanelHead title="프로세스 상세"/>
        {selectedProcess ? <ProcessDetails process={selectedProcess}/> :
          standaloneProcess ? <>
            <Empty>현재 워크로드 범위에서 이 프로세스의 소속을 확인할 수 없습니다.</Empty>
            <ProcessDetails process={standaloneProcess}/>
          </> : process.error ? <QueryState query={process}>{() => null}</QueryState> :
            !process.loading && !workloads.loading && !workloads.error && <Empty>{processId ?
              '선택한 워크로드에 해당 프로세스가 없습니다.' : podId && !pod ?
                '현재 노드 범위에서 선택한 Pod를 찾을 수 없습니다.' : '소속이 확인된 프로세스가 없습니다.'}</Empty>}
      </section>
    </div>
  </div>;
}

export default function Workload(props: LiveScreenProps) {
  return props.params.evidence === 'provenance'
    ? <RequestProvenanceScreen {...props}/>
    : <WorkloadExplorer {...props}/>;
}
