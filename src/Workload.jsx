import React from 'react';
import { Box, Container, Cpu, Link2 } from 'lucide-react';
import { pods, contexts, contextFor } from './data';
import { go, href, Metrics, PanelHead, Title, Facts } from './ui';

function NodeColumn({ label, icon:Icon, color, items, selected, onPick }) {
  return <div className={'node-column '+color}><div className="column-label"><span>{label}</span><span>{String(items.length).padStart(2,'0')}</span></div>
    <div className="node-list">{items.map((item,i)=><button key={item.pid || item.name} className={'node '+(i===selected?'selected':'')}
      aria-pressed={i===selected} onClick={()=>onPick(item)}>
      <Icon size={20}/><span><b>{item.name}</b>{item.pid && <small>PID {item.pid}　/　{item.kind}</small>}</span>
    </button>)}</div></div>;
}
function Edges({ source, count, color }) {
  const center = i=>35+i*126;
  return <div className={'edges '+color} aria-hidden="true"><svg width="100%" height="322" viewBox="0 0 100 322" preserveAspectRatio="none">
    {Array.from({length:count},(_,i)=><path key={i} d={'M0 '+center(source)+' C50 '+center(source)+' 50 '+center(i)+' 100 '+center(i)} />)}
  </svg></div>;
}
export default function Workload({params}) {
  const {pod,container,process} = contextFor(params.pid) || contexts[0];
  const pi=pods.indexOf(pod), ci=pod.containers.indexOf(container);
  const pick = proc=>go('workload',{pid:proc.pid});
  return <><Title>Workload Relation</Title><Metrics items={[
    ['Pod',pods.length,'blue'],['컨테이너',pods.flatMap(p=>p.containers).length,'amber'],['프로세스',contexts.length,'purple']
  ]}/>
    <div className="work-grid">
      <section className="panel graph-panel"><PanelHead title="워크로드 탐색" sub="worker-01　/　namespace: commerce"/>
        <div className="graph-scroll" tabIndex="0" aria-label="워크로드 계층 그래프"><div className="graph">
          <NodeColumn label="POD" color="blue" icon={Box} items={pods} selected={pi} onPick={p=>pick(p.containers[0].processes[0])}/>
          <Edges source={pi} count={pod.containers.length} color="amber"/>
          <NodeColumn label="CONTAINER" color="amber" icon={Container} items={pod.containers} selected={ci} onPick={c=>pick(c.processes[0])}/>
          <Edges source={ci} count={container.processes.length} color="purple"/>
          <NodeColumn label="PROCESS" color="purple" icon={Cpu} items={container.processes} selected={container.processes.indexOf(process)} onPick={pick}/>
        </div></div>
        <footer className="trail"><Link2 size={17}/><span>{pod.name}　/　{container.name}　/　{process.name}</span></footer>
      </section>
      <section className="panel inspector"><PanelHead title="프로세스 상세"/><div className="detail-body">
        <h3>{process.name}</h3><p className="mono muted">PID {process.pid}</p>
        <Facts items={[['노드','worker-01'],['런타임',process.runtime],['Pod UID',<abbr title={pod.uid}>{pod.uid.slice(0,4)}…{pod.uid.slice(-4)}</abbr>]]}/>
        <div className="bottom-actions"><a className="btn primary" href={href('network',{pid:process.pid})}>Network 열기</a>
          <a className="btn" href={href('cfg',{pid:process.pid})}>함수 흐름 보기</a></div>
      </div></section>
    </div></>;
}

