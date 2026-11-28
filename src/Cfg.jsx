import React from 'react';
import { Braces, GitFork } from 'lucide-react';
import { blocks, contexts, contextFor, functions } from './data';
import { Title, PanelHead, href, go, Facts, BackLink, Empty } from './ui';

export default function Cfg({params}) {
  const {pod,container,process} = contextFor(params.pid) || contexts[0];
  const base = {pid:process.pid};
  const block=blocks.find(b=>b.id===params.block) || blocks[0];
  const fn=functions.find(f=>f.name===params.fn) || functions[0];
  const graphLink=href('cfg',{...base,block:block.id});
  const codeLink = name=>href('cfg',{...base,block:block.id,view:'code',fn:name});
  const code=params.view==='code';
  const supported=process.pid===18420;
  return <><Title sub={pod.name+'　/　'+container.name+'　/　'+process.name+' (PID '+process.pid+')'}
    end={supported && (code?<BackLink to={graphLink}>CFG 보기</BackLink>:<a className="btn primary" href={codeLink(functions.some(f=>f.name===block.call)?block.call:functions[0].name)}><Braces/>함수별 의사코드</a>)}>{code?'Recovered Pseudocode':'CFG'}</Title>
    {!supported?<section className="panel"><PanelHead title={process.name}/><Empty>이 프로세스의 예시 덤프에는 복원된 함수 블록이 없습니다.</Empty><div className="pad"><BackLink to={href('workload',base)}>소속 프로세스</BackLink></div></section>:
    code?<div className="code-grid"><section className="panel"><PanelHead title="복원 함수" sub={functions.length+'개 함수'}/>
      <div className="pick-list">{functions.map(f=><a className={f===fn?'picked':''} href={codeLink(f.name)} key={f.name}><Braces size={16}/>{f.name}</a>)}</div></section>
      <section className="panel"><PanelHead title={fn.name} sub={fn.address+'　/　Go'}/><div className="source-code">{fn.text.map((line,i)=><div key={i}><span>{i+1}</span><code>{line}</code></div>)}</div></section></div>:
    <div className="cfg-grid"><section className="panel"><PanelHead title="main.handleCheckout" sub="checkoutd　/　Go 1.26.8　/　linux-amd64"/>
      <div className="cfg-scroll"><div className="cfg-graph">
        <svg className="cfg-lines" viewBox="0 0 640 400" preserveAspectRatio="none" aria-hidden="true">
          <defs><marker id="arrow" markerWidth="7" markerHeight="7" refX="5" refY="3" orient="auto"><path d="M0 0 L5 3 L0 6" fill="none" stroke="context-stroke"/></marker></defs>
          <path d="M320 88 V121 H158 V153" className="blue"/><path d="M320 88 V121 H482 V153" className="purple"/>
          <path d="M158 240 V277 H320 V314 M482 240 V277 H320" className="gray"/></svg>
        <span className="branch true">true</span><span className="branch false">false</span>
        {blocks.map((b,i)=><button key={b.id} aria-pressed={block===b} className={'cfg-node b'+i+(b===block?' active':'')} onClick={()=>go('cfg',{...base,block:b.id})}>
          <strong>{b.id}　{b.address}</strong><code>{b.asm.join('\n')}</code></button>)}
      </div></div></section>
      <section className="panel inspector"><PanelHead title="블록 상세"/><div className="detail-body">
        <h3 className="mono">{block.id}　{block.address}</h3><p className="muted">{block.label}</p>
        <Facts items={[['호출 함수',functions.some(f=>f.name===block.call)?<a href={codeLink(block.call)}>{block.call}</a>:block.call],['후속 블록',block.next],['고루틴','goid 27'],['원본 레코드','CFG-01 / '+block.id]]}/>
        <h4>복원 의사코드</h4><pre>{block.pseudo}</pre>
        <div className="bottom-actions"><a className="btn" href={href('workload',base)}><GitFork size={15}/>소속 프로세스</a></div>
      </div></section></div>}</>;
}

