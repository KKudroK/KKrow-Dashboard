import React, { useLayoutEffect, useRef } from 'react';
import podIcon from './assets/workload/pod.png';
import processIcon from './assets/workload/process.png';
import './Workload.css';
import './WorkloadGraph.css';

function Column({ name, color, icon, items, toList, count = items.length, countLabel }: {
  name: string; color: string; icon: React.ReactNode;
  items: WorkloadCard[]; count?: number; toList?: string; countLabel?: string;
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
    <div className="column-label">{toList ? <a href={toList} title={name + ' 목록 열기'}>{name}</a> : <span>{name}</span>}
      <span>{countLabel && countLabel + ' '}{count}</span></div>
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

export type WorkloadCard = { id: string; title: string; sub?: string; tooltip?: string; selected: boolean; to?: string; withoutRelations?: boolean };
export type Relation = { from: string; to: string; tone: 'amber' | 'purple' };
export default function RelationshipGraph({ pods, podCount, containers, containerCount, processes, relations, podList, processList }: {
  pods: WorkloadCard[]; podCount: number; containers: WorkloadCard[]; containerCount: number;
  processes: WorkloadCard[]; relations: Relation[]; podList: string; processList: string;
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

  return <div className="graph-scroll" role="region" aria-label="워크로드 계층">
    <div className="graph live-workload-graph" ref={graphRef}>
      {!!relations.length && <canvas ref={canvasRef} className="live-workload-relations" aria-hidden="true"/>}
      <Column toList={podList} name="POD" color="blue" items={pods} count={podCount} countLabel="현재 목록"
        icon={<img className="workload-node-icon" src={podIcon} width="20" height="20" alt=""/>}/>
      <div>
        <Column key={pods.find(pod => pod.selected)?.id} name="CONTAINER" color="amber"
          icon={<span className="workload-node-icon workload-container-icon" aria-hidden="true"/>}
          items={containers} count={containerCount}/>
        {!containers.length && <p className="live-workload-empty">연결된 컨테이너가 없습니다.</p>}
      </div>
      <div>
        <Column key={containers.find(container => container.selected)?.id} toList={processList} name="PROCESS" color="purple" items={processes}
          icon={<img className="workload-node-icon" src={processIcon} width="20" height="20" alt=""/>}/>
        {!processes.length && <p className="live-workload-empty">연결된 프로세스가 없습니다.</p>}
      </div>
    </div>
  </div>;
}

