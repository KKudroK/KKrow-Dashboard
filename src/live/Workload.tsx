import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Facts, Metrics, PanelHead, Title, Empty, go, href } from '../ui';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, PageNav, shortContainerId, shown, type LiveScreenProps } from './api';
import type { CaseSummary, Container, Page, Process, RouteParams, Workload as WorkloadRow } from './contracts';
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
    if (selected.top < area.top) list.scrollTop += selected.top - area.top;
    else if (selected.bottom > area.bottom) list.scrollTop += selected.bottom - area.bottom;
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
  if (!container.container_id) return '프로세스 ' + container.processes.length + '개';
  if (container.container_name?.trim()) return 'ID ' + shortContainerId(container.container_id);
  const processNames = new Set(container.processes.map(process => process.comm).filter(Boolean));
  return processNames.size ? '프로세스 ' + [...processNames].join(', ') : undefined;
}

function NodeFilter({ nodes, selected, onChange }: {
  nodes: CaseSummary['nodes']; selected?: string; onChange: (value: string) => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const options = [{ id: '', name: '전체 노드' }, ...nodes];
  const label = options.find(option => option.id === (selected || ''))?.name || '전체 노드';

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const menu = details.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);

  const close = () => {
    if (details.current) details.current.open = false;
    trigger.current?.focus();
  };

  return <div className="live-node-control">
    <span>노드</span>
    <details className="live-node-filter" ref={details}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open) {
          event.preventDefault();
          close();
        }
      }}>
      <summary className="btn live-node-trigger" ref={trigger} aria-label={'노드 선택, ' + label}>
        <span>{label}</span><ChevronDown aria-hidden="true"/>
      </summary>
      <div className="live-node-options" role="group" aria-label="노드 필터">
        {options.map(option => {
          const active = option.id === (selected || '');
          return <button type="button" key={option.id} aria-pressed={active} onClick={() => {
            close();
            if (!active) onChange(option.id);
          }}>
            <span>{option.name}</span>{active && <Check size={15} aria-hidden="true"/>}
          </button>;
        })}
      </div>
    </details>
  </div>;
}

function RelationshipGraph({ pods, containers, containerCount, processes, relations }: {
  pods: WorkloadCard[]; containers: WorkloadCard[]; containerCount: number;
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
      <Column name="POD" color="blue" items={pods}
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

function IdentityValue({ name, label, value }: { name: string; label: string; value: string | null }) {
  return <span className="workload-identity">{name}{value && <small>{label} {value}</small>}</span>;
}

function ProcessDetails({ process: p }: { process: Process }) {
  return <div className="detail-body">
    <h3>{p.comm}</h3><p className="muted">PID {p.host_pid}</p>
    <Facts items={[
      ['노드', p.node_name], ['런타임', [p.runtime_family, p.runtime_version].filter(Boolean).join(' ') || '—'],
      p.pod_name ? ['Pod', <IdentityValue name={p.pod_name} label="UID" value={p.pod_uid}/>] : ['Pod UID', shown(p.pod_uid)],
      p.container_name ? ['컨테이너', <IdentityValue name={p.container_name} label="ID" value={p.container_id}/>] : ['컨테이너 ID', p.container_id || '미확인'],
      ['매칭 상태', shown(p.match_status)]
    ]}/>
    <div className="bottom-actions" role="group" aria-label="프로세스 관련 화면">
      <a className="btn primary" href={href('network', { process_id: p.id })}>Network 열기</a>
      {p.target_id && <a className="btn" href={href('cfg', { target_id: p.target_id, process_id: p.id })}>함수 흐름 보기</a>}
    </div>
  </div>;
}

export default function Workload({ params, activeCase, onPrepared }: LiveScreenProps) {
  const page = usePage(params);
  const process = useApi<Process>(params.process_id && '/processes/' + encodeURIComponent(params.process_id));
  const fromProcess = params.process_id && !params.pod ? process.data : undefined;
  const node = params.node || fromProcess?.node_id;
  const workloads = useApi<Page<WorkloadRow>>('/workloads', { node, pod_uid: fromProcess?.pod_uid, limit: pageSize, offset: (page - 1) * pageSize });
  if (useScreenPreparation(onPrepared, process, workloads)) return null;
  const link = (changes: RouteParams) => href('workload', { ...params, ...changes });
  const items = workloads.data?.items || [];
  const pod = items.find(item => item.id === params.pod || (fromProcess &&
    item.pod_uid === fromProcess.pod_uid && item.node_id === fromProcess.node_id)) ||
    items.find(item => item.pod_uid && item.containers.length > 0) || items[0];
  const containers: ContainerChoice[] = pod ? [
    ...pod.containers,
    ...(pod.processes_unattributed.length > 0 ?
      [{ id: 'unattributed', container_id: null, processes: pod.processes_unattributed }] : [])
  ] : [];
  const container = containers.find(item => item.id === params.container ||
    (fromProcess && item.processes.some(p => p.id === params.process_id))) || containers[0];
  const processes = container?.processes || [];
  const selectedProcess = process.data || (!params.process_id ? processes[0] : undefined);
  const trail = [pod && podLabel(pod), container && containerLabel(container), selectedProcess?.comm].filter(Boolean).join(' / ');
  const workloadContext = pod ? pod.node_name + ' / namespace: ' + (pod.namespace || '미확인') :
    activeCase.nodes.find(item => item.id === node)?.name;
  const relations: Relation[] = [];
  if (pod?.pod_uid) {
    relations.push(...pod.containers.map((item): Relation => ({ from: pod.id, to: item.id, tone: 'amber' })));
  }
  if (container?.container_id) {
    relations.push(...processes.map((item): Relation => ({ from: container.id, to: item.id, tone: 'purple' })));
  }
  return <div className="workload-screen live-screen">
    <Title>Workload Relation</Title>
    <Metrics items={[
      ['Pod', activeCase.counts.pods, 'blue'], ['컨테이너', activeCase.counts.containers, 'amber'],
      ['프로세스', activeCase.counts.processes, 'purple']
    ]}/>
    <div className="work-grid">
      <section className="panel graph-panel">
        <PanelHead title="워크로드 탐색" sub={workloadContext}
          end={<NodeFilter nodes={activeCase.nodes} selected={node} onChange={value => go('workload', { node: value })}/>}/>
        <QueryState query={workloads}>{data => {
          if (!pod) return <Empty>저장된 워크로드가 없습니다.</Empty>;
          return <>
            <RelationshipGraph relations={relations} containerCount={pod.containers.length}
              pods={data.items.map(item => {
                const title = podLabel(item);
                const sub = [item.namespace, item.node_name].filter(Boolean).join(' / ');
                return {
                  id: item.id, title, sub, selected: item === pod,
                  withoutRelations: !item.containers.length && !item.processes_unattributed.length,
                  tooltip: [title, sub, item.pod_uid && 'Pod UID ' + item.pod_uid].filter(Boolean).join('\n'),
                  to: link({ pod: item.id, container: null, process_id: null })
                };
              })}
              containers={containers.map(item => {
                const title = containerLabel(item);
                const sub = containerSubtext(item);
                const fullId = item.container_id && '컨테이너 ID ' + item.container_id;
                return {
                  id: item.id, title, sub, selected: item === container,
                  tooltip: [item.container_name || fullId || title, item.container_name ? fullId : sub].filter(Boolean).join('\n'),
                  to: link({ pod: pod.id, container: item.id, process_id: null })
                };
              })}
              processes={processes.map(item => ({
                id: item.id, title: item.comm, sub: 'PID ' + item.host_pid,
                selected: item.id === selectedProcess?.id, to: link({ pod: pod.id, container: container?.id, process_id: item.id })
              }))}/>
            <footer className="trail"><span title={trail}>{trail}</span></footer>
            {data.total > data.limit && <PageNav data={data} page={page} go={page => go('workload', { node: params.node, page })}/>}
          </>;
        }}</QueryState>
      </section>
      <section className="panel inspector">
        <PanelHead title="프로세스 상세"/>
        {params.process_id ? <QueryState query={process}>{p => <ProcessDetails process={p}/>}</QueryState> :
          selectedProcess ? <ProcessDetails process={selectedProcess}/> :
            !workloads.loading && <Empty>소속이 확인된 프로세스가 없습니다.</Empty>}
      </section>
    </div>
  </div>;
}
