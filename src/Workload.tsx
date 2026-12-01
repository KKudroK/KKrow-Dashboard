import React from 'react';
import { pods, contexts, contextFor } from './data';
import type { DemoContext, DemoProcess } from './data';
import type { UrlParams } from './live/contracts';
import { go, href, Metrics, PanelHead, Title, Facts } from './ui';
import podIcon from './assets/workload/pod.png';
import processIcon from './assets/workload/process.png';
import pathIcon from './assets/workload/path.png';
import './Workload.css';

const nodeHeight = 69;
const nodeGap = 57;
const headingHeight = 72;
const graphGeometry: React.CSSProperties & Record<`--${string}`, string> = {
  '--workload-node-height': `${nodeHeight}px`,
  '--workload-node-gap': `${nodeGap}px`,
  '--workload-heading-height': `${headingHeight}px`
};

type WorkloadNode = { name: string; pid?: number; runtime?: string };

function NodeColumn<T extends WorkloadNode>({ label, icon, color, items, selected, onPick }: {
  label: string;
  icon: React.ReactNode;
  color: string;
  items: T[];
  selected: number;
  onPick: (item: T) => void;
}) {
  return <div className={'node-column '+color}><div className="column-label"><span>{label}</span><span>{String(items.length).padStart(2,'0')}</span></div>
    <div className="node-list">{items.map((item,i)=><button type="button" key={item.pid || item.name} className={'node '+(i===selected?'selected':'')}
      aria-pressed={i===selected} onClick={()=>onPick(item)}>
      {icon}<span><b>{item.name}</b>{item.pid &&
        <small>PID {item.pid} / {item.runtime || '런타임 미확인'}</small>}</span>
    </button>)}</div></div>;
}
function Edges({ source, count, color }: { source: number; count: number; color: string }) {
  const center = (i: number) => nodeHeight / 2 + i * (nodeHeight + nodeGap);
  return <div className={'edges '+color} aria-hidden="true"><svg width="100%" height="322" viewBox="0 0 100 322" preserveAspectRatio="none">
    {Array.from({length:count},(_,i)=><path key={i} d={'M0 '+center(source)+' C50 '+center(source)+' 50 '+center(i)+' 100 '+center(i)} />)}
  </svg></div>;
}

function ProcessActions({ pod, container, process }: DemoContext) {
  if (process.kind === 'PodDump 분석 대상 미연결') return null;
  if (container.name === 'istio-proxy') {
    return <div className="bottom-actions">
      <a className="btn" href={href('workload', { pid: pod.containers[0].processes[0].pid })}>같은 Pod 보기</a>
    </div>;
  }
  return <div className="bottom-actions">
    <a className="btn primary" href={href('network')}>Network 열기</a>
    {process.pid === 18420 && <a className="btn" href={href('cfg', { pid: process.pid })}>함수 흐름 보기</a>}
  </div>;
}

export default function Workload({params}: { params: UrlParams }) {
  const {pod,container,process} = contextFor(params.pid) || contexts[0];
  const pi=pods.indexOf(pod), ci=pod.containers.indexOf(container);
  const pick = (proc: DemoProcess) => go('workload', { pid: proc.pid });
  return <div className="workload-screen"><Title>Workload Relation</Title><Metrics items={[
    ['Pod',pods.length,'blue'],['컨테이너',pods.flatMap(p=>p.containers).length,'amber'],['프로세스',contexts.length,'purple']
  ]}/>
    <div className="work-grid">
      <section className="panel graph-panel"><PanelHead title="워크로드 탐색" sub="worker-01 / namespace: commerce"/>
        <div className="graph-scroll" role="region" tabIndex={0} aria-label="워크로드 계층 그래프"><div className="graph" style={graphGeometry}>
          <NodeColumn label="POD" color="blue" icon={<img className="workload-node-icon" src={podIcon} width="20" height="20" alt=""/>}
            items={pods} selected={pi} onPick={p=>pick(p.containers[0].processes[0])}/>
          <Edges source={pi} count={pod.containers.length} color="amber"/>
          <NodeColumn label="CONTAINER" color="amber" icon={<span className="workload-node-icon workload-container-icon" aria-hidden="true"/>}
            items={pod.containers} selected={ci} onPick={c=>pick(c.processes[0])}/>
          <Edges source={ci} count={container.processes.length} color="purple"/>
          <NodeColumn label="PROCESS" color="purple" icon={<img className="workload-node-icon" src={processIcon} width="20" height="20" alt=""/>}
            items={container.processes} selected={container.processes.indexOf(process)} onPick={pick}/>
        </div></div>
        <footer className="trail"><img className="workload-path-icon" src={pathIcon} width="20" height="20" alt=""/>
          <span>{[pod.name, container.name, process.name].join(' / ')}</span></footer>
      </section>
      <section className="panel inspector"><PanelHead title="프로세스 상세"/><div className="detail-body">
        <h3>{process.name}</h3><p className="mono muted">PID {process.pid}</p>
        <Facts items={[
          ['노드', 'worker-01'],
          ['런타임', process.runtime || '미확인'],
          ['Pod UID', pod.uidLabel]
        ]}/>
        <ProcessActions pod={pod} container={container} process={process}/>
      </div></section>
    </div></div>;
}

