import React, { useLayoutEffect, useRef, useState } from 'react';
import { Empty, Facts, Pending, href } from './ui';
import { SkeletonLine } from './Skeleton';
import './Workload.css';
import './WorkloadGraph.css';

function Column({ name, color, icon, items, toList, count = items.length, onSelect, activeStep, pending = false }: {
  name: string; color: string; icon: React.ReactNode;
  items: WorkloadCard[]; count?: number; toList?: string;
  onSelect?: React.MouseEventHandler<HTMLAnchorElement>;
  activeStep: boolean;
  pending?: boolean;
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
  }, [selectedId, activeStep]);
  return <div className={'node-column ' + color}>
    <div className="column-label">{toList ? <a href={toList} title={`Open the ${name} list`}>{name}</a> : <span>{name}</span>}
      <span>{count > 0 || !pending ? count : null}</span></div>
    <div ref={listRef} className="node-list" role="region" aria-label={name + ' list'} tabIndex={items.length ? 0 : undefined}>
      {pending ? Array.from({ length: Math.min(count, 5) }, (_, index) => (
        <div className="node" key={index}>
          {icon}
          <span className="workload-card-label">
            <b><SkeletonLine size={index % 2 ? 'medium' : 'wide'}/></b>
            {name === stepMeta.pods.name && <small><SkeletonLine size="medium"/></small>}
          </span>
        </div>
      )) : items.map(item =>
      <a key={item.id} className={'node' + (item.selected ? ' selected' : '') +
        (item.withoutRelations ? ' without-relations' : '') + (item.exited ? ' process-exited' : '')}
        data-workload-card={item.id}
        title={item.tooltip || item.title}
        href={item.to} onClick={onSelect} aria-current={item.selected ? 'true' : undefined}>
        {icon}
        <span className="workload-card-label"><b>{item.title}</b>{item.sub && <small>{item.sub}</small>}</span>
        {item.upperLayer && <span className="workload-layer-marker" title="Upper layer" aria-label="Upper layer">▲</span>}
      </a>
    )}</div>
  </div>;
}

type WorkloadCard = {
  id: string; title: string; sub?: string; tooltip?: string;
  selected: boolean; to: string; withoutRelations?: boolean; exited?: boolean; upperLayer?: boolean;
};
export type Relation = { from: string; to: string; tone: 'amber' | 'purple' };

export function processRuntime(process: {
  runtime_family?: string | null; runtime?: string | null; runtime_version?: string | null;
}, includeVersion = false) {
  const rawFamily = (process.runtime_family?.trim() || process.runtime?.trim())?.toLowerCase();
  const family = rawFamily === 'go' ? 'Go' : rawFamily === 'rust' ? 'Rust' :
    rawFamily === 'native' ? 'Native' : undefined;
  if (!family || !includeVersion) return family;
  const version = process.runtime_version?.trim();
  return [family, family === 'Go' ? version?.replace(/^go(?=\d)/i, '') : version].filter(Boolean).join(' ');
}

export function PodDetails({ name, uid, node, nodeName, namespace, multipleNodes = false }: {
  name: string; uid: string | null; node: string | null; nodeName: string | null; namespace: string | null;
  multipleNodes?: boolean;
}) {
  if (!uid) return <Empty>Pod membership is unknown. Select a process to view its network activity.</Empty>;
  return <div className="detail-body" role="region" aria-label="Selected Pod details" tabIndex={0}>
    <h3>{name}</h3>
    {multipleNodes && <p className="muted">This Pod was observed running on multiple nodes. This view shows relationships from the selected node.</p>}
    <Facts items={[[ multipleNodes ? 'Observation Node' : 'Node', nodeName || node || 'N/A' ], [ 'Namespace', namespace || 'N/A' ], [ 'Pod UID', uid ]]}/>
    <div className="bottom-actions">
      <a className="btn primary" href={href('network', { node, pod: uid })}>Open Network</a>
    </div>
  </div>;
}

const steps = ['pods', 'containers', 'processes'] as const;
type Step = typeof steps[number];
const stepMeta = {
  pods: { name: 'Pod', color: 'blue', iconName: 'pod' },
  containers: { name: 'Containers', color: 'amber', iconName: 'container' },
  processes: { name: 'Processes', color: 'purple', iconName: 'process' },
} satisfies Record<Step, { name: string; color: string; iconName: string }>;

function WorkloadIcon({ step }: { step: Step }) {
  return <span className={'workload-node-icon workload-' + stepMeta[step].iconName + '-icon'} aria-hidden="true"/>;
}

export function WorkloadGraphSkeleton({ counts, step, pod, container }: {
  counts: Record<Step, number>; step: Step; pod?: string; container?: string;
}) {
  return <div className="graph-scroll">
    <Pending label="Loading workload relationships"/>
    <div aria-hidden="true" className="workload-steps">
      {steps.map(key => <span key={key} className={'btn ' + stepMeta[key].color}
        data-current={key === step || undefined}>{stepMeta[key].name}</span>)}
    </div>
    <div aria-hidden="true" className="graph live-workload-graph" data-step={step}>
      {steps.map(key => <div key={key} className={'workload-' + key}>
        {pod && key === 'containers' && <p className="workload-step-context">{pod}</p>}
        {pod && container && key === 'processes' && <p className="workload-step-context">{pod} / {container}</p>}
        <Column {...stepMeta[key]} items={[]} count={counts[key]} icon={<WorkloadIcon step={key}/>}
          activeStep={step === key} pending/>
      </div>)}
    </div>
  </div>;
}

export default function RelationshipGraph({ pods, podCount, containers, containerCount, processes, relations, podList, processList, selectionStep = 'pods' }: {
  pods: WorkloadCard[]; podCount: number; containers: WorkloadCard[]; containerCount: number;
  processes: WorkloadCard[]; relations: Relation[]; podList: string; processList: string; selectionStep?: Step;
}) {
  const graphRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stepsRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef<Step | null>(null);
  const [stepOverride, setStepOverride] = useState<{ step: Step; selection: Step }>();
  const step = stepOverride?.selection === selectionStep ? stepOverride.step : selectionStep;
  const pod = pods.find(item => item.selected);
  const container = containers.find(item => item.selected);

  function advance(event: React.MouseEvent<HTMLAnchorElement>, next: Step) {
    if (!stepsRef.current?.offsetParent || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    pendingFocus.current = next;
    setStepOverride(undefined);
  }

  useLayoutEffect(() => {
    if (pendingFocus.current !== step) return;
    pendingFocus.current = null;
    stepsRef.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  }, [step]);

  useLayoutEffect(() => {
    const graph = graphRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!graph || !canvas || !ctx) return;

    const endpoints = new Set(relations.flatMap(({ from, to }) => [from, to]));
    const lists = Array.from(graph.querySelectorAll<HTMLElement>('.node-list'), list => ({
      list,
      cards: Array.from(list.querySelectorAll<HTMLElement>('[data-workload-card]'))
        .filter(card => endpoints.has(card.dataset.workloadCard!))
    }));
    const draw = () => {
      if (!canvas.clientWidth) return;
      const origin = graph.getBoundingClientRect();
      if (!origin.width || !origin.height) return;
      const scale = Math.min(window.devicePixelRatio || 1, 4096 / origin.width, 4096 / origin.height);
      const width = Math.ceil(origin.width * scale);
      const height = Math.ceil(origin.height * scale);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, width / scale, height / scale);
      ctx.lineWidth = 2;
      const colors = getComputedStyle(graph);
      const connectorColors = {
        amber: colors.getPropertyValue('--workload-orange').trim(),
        purple: colors.getPropertyValue('--workload-purple').trim(),
      };
      const cards = new Map<string, { left: number; right: number; middle: number }>();
      for (const { list, cards: endpointsInList } of lists) {
        if (!endpointsInList.length) continue;
        const bounds = list.getBoundingClientRect();
        for (const card of endpointsInList) {
          const rect = card.getBoundingClientRect();
          const top = Math.max(rect.top, bounds.top);
          const bottom = Math.min(rect.bottom, bounds.bottom);
          if (bottom > top) {
            cards.set(card.dataset.workloadCard!, { left: rect.left, right: rect.right, middle: (top + bottom) / 2 });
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
        ctx.strokeStyle = connectorColors[tone];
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

  return <div className="graph-scroll" role="region" aria-label="Workload hierarchy">
    <nav className="workload-steps" aria-label="Workload steps" ref={stepsRef}>
      {steps.map(item => <button type="button" key={item} className={'btn ' + stepMeta[item].color} aria-pressed={step === item}
        disabled={(item === 'containers' && !pod) || (item === 'processes' && !container)}
        onClick={() => setStepOverride({ step: item, selection: selectionStep })}>{stepMeta[item].name}</button>)}
    </nav>
    <div className="graph live-workload-graph" ref={graphRef} data-step={step}>
      {!!relations.length && <canvas ref={canvasRef} className="live-workload-relations" aria-hidden="true"/>}
      <div className="workload-pods">
        <Column toList={podList} {...stepMeta.pods} items={pods} count={podCount} activeStep={step === 'pods'}
          onSelect={event => advance(event, 'containers')}
          icon={<WorkloadIcon step="pods"/>}/>
      </div>
      <div className="workload-containers">
        {pod && <p className="workload-step-context">{pod.title}</p>}
        <Column key={pod?.id} {...stepMeta.containers} activeStep={step === 'containers'} onSelect={event => advance(event, 'processes')}
          icon={<WorkloadIcon step="containers"/>}
          items={containers} count={containerCount}/>
        {!containers.length && <p className="live-workload-empty">No containers linked to this Pod.</p>}
      </div>
      <div className="workload-processes">
        {pod && container && <p className="workload-step-context">{pod.title} / {container.title}</p>}
        <Column key={container?.id} toList={processList} {...stepMeta.processes} items={processes} activeStep={step === 'processes'}
          icon={<WorkloadIcon step="processes"/>}/>
        {!processes.length && <p className="live-workload-empty">No linked processes.</p>}
      </div>
    </div>
  </div>;
}

