import React from 'react';
import { ChevronRight, Crosshair } from 'lucide-react';
import { techniques, evidenceById } from './data';
import { Evidence } from './Network';
import { Title, PanelHead, Facts, Empty, href, go } from './ui';

export default function Attack({params}) {
  const item=techniques.find(t=>t.id===params.technique) || techniques[0];
  if(params.record)return <Evidence id={params.record} back={href('attack',{technique:item.id})}/>;
  return <><Title sub="Containers Matrix　/　기법 판정과 근거 체인">MITRE ATT&CK</Title>
    <div className="equal-grid"><section className="panel"><PanelHead title="기법별 검토 목록" end={<small>{techniques.length}개 기법</small>}/>
      <div className="pick-list">{techniques.map(t=><button key={t.id} aria-pressed={item===t} className={item===t?'picked':''} onClick={()=>go('attack',{technique:t.id})}><Crosshair/><span><small>{t.tactic}</small><b>{t.id}　{t.name}</b></span><ChevronRight/></button>)}</div></section>
      <section className="panel"><PanelHead title="판정 근거"/><div className="pad"><small className="blue mono">{item.id}</small><h3>{item.name}</h3>
      <Facts items={[['전술',item.tactic],['검토 상태',item.status]]}/><p className="explain">{item.explanation}</p><h4>근거 체인</h4>
      {item.refs.length?<div className="pick-list">{item.refs.map(id=><a key={id} href={href('attack',{technique:item.id,record:id})}><span>{id}<small>{evidenceById(id).source}</small></span><ChevronRight size={16}/></a>)}</div>:<Empty>연결된 배포 근거가 없습니다.</Empty>}</div></section></div></>;
}

