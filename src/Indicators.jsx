import React, { useEffect, useState } from 'react';
import { ArrowRight, ChevronRight, ListChecks, RefreshCw } from 'lucide-react';
import { indicators, evidenceById } from './data';
import { Evidence } from './Network';
import { href, go, Title, Metrics, PanelHead, Facts, BackLink, Empty } from './ui';

export function useLookupQueue() {
  const [pending,setPending]=useState([]);
  const [checked,setChecked]=useState({});
  useEffect(()=>{
    if(!pending.length)return;
    const [id,...rest]=pending;
    const timer=setTimeout(()=>{
      setChecked(prev=>({...prev,[id]:new Date().toISOString()}));
      setPending(rest);
    },900);
    return ()=>clearTimeout(timer);
  },[pending]);
  return { pending,checked,start:()=>setPending(prev=>prev.length?prev:indicators.filter(i=>i.eligible).map(i=>i.id)) };
}
function Findings({item,params}) {
  return <><h4>발견 위치</h4><div className="pick-list">{item.refs.map(id=>{
    const r=evidenceById(id);
    return <a key={id} href={href('indicators',{...params,id:item.id,record:id})}><span>{r.pod}<small>{id}　/　{r.type || 'TCP 소켓'}</small></span><ChevronRight size={15}/></a>;
  })}</div></>;
}
function kind(item) { return item.hits?'amber':item.hits===0?'blue':'muted'; }
const shortValue=item=>item.type==='SHA-256'?item.value.slice(0,8)+'…'+item.value.slice(-8):item.value;
export default function Indicators({params,queue}) {
  const eligible=indicators.filter(i=>i.eligible);
  const list=indicators.filter(i=>(!params.type || i.type===params.type) && (!params.eligible || i.eligible));
  const item=list.find(i=>i.id===params.id) || list[0];
  const set=changes=>go('indicators',{...params,...changes});
  const currentStatus=i=>queue.pending.includes(i.id)?'조회 대기':i.result;
  if(params.record)return <Evidence id={params.record} back={href('indicators',{...params,record:undefined})}/>;
  if(params.view==='queue')return <><Title end={<BackLink to={href('indicators')}>지표 개요</BackLink>}>조회 현황</Title>
    <section className="panel"><PanelHead title="조회 대기열" sub="공개 도메인, IP, 파일 해시의 예시 평판" end={<button className="btn primary" disabled={!!queue.pending.length} onClick={queue.start}><RefreshCw size={15}/>{queue.pending.length?'조회 중':'예시 조회 재실행'}</button>}/>
      <div className="pick-list">{eligible.map(i=><a key={i.id} href={href('indicators',{id:i.id,view:'detail'})}><span className="mono">{shortValue(i)}<small>{i.type}</small></span><span>{queue.pending.includes(i.id)?'대기 중':'완료'} <ChevronRight size={14}/></span></a>)}</div>
      <footer className="trail" role="status">완료 {eligible.length-queue.pending.length} / {eligible.length}</footer></section></>;
  const detail=params.view==='detail' && item;
  const detailContent=item && <><div className="indicator-type">{item.type}　/　{item.note}</div><h3 className="mono indicator-value">{detail?item.value:shortValue(item)}</h3>
    <div className="score"><small>VirusTotal　/　예시 평판</small><strong className={kind(item)}>{currentStatus(item)}</strong></div>
    <Facts items={[['조회 정책',item.eligible?'자동 조회 대상':'로컬 분석 전용'],['마지막 조회',!item.eligible?'해당 없음':queue.checked[item.id]?new Date(queue.checked[item.id]).toLocaleTimeString('ko-KR'):'11.24 04:12 UTC'],['발견 레코드',item.refs.length+'개']]}/>
    <Findings item={item} params={params}/></>;
  if(detail)return <><Title end={<BackLink to={href('indicators',{...params,view:undefined})}>지표 개요</BackLink>}>Indicator Details</Title>
    <section className="panel evidence-panel"><PanelHead title="지표 상세"/><div className="pad">{detailContent}</div></section></>;
  return <><Title end={<a className="btn" href={href('indicators',{view:'queue'})}><ListChecks size={16}/>조회 현황</a>}>Indicators</Title>
    <Metrics items={[['고유 지표',indicators.length],['자동 조회 대상',eligible.length],['조회 완료',(eligible.length-queue.pending.length)+' / '+eligible.length],['악성 판정 지표',indicators.filter(i=>i.hits>0).length,'amber']]}/>
    <div className="ioc-grid"><section className="panel"><PanelHead title="관측 지표" end={<small>{list.length}개</small>}/>
      <div className="filters pad-inline"><select aria-label="지표 유형" value={params.type||''} onChange={e=>set({type:e.target.value,id:undefined})}><option value="">모든 유형</option>{[...new Set(indicators.map(i=>i.type))].map(v=><option key={v}>{v}</option>)}</select>
      <label><input type="checkbox" checked={!!params.eligible} onChange={e=>set({eligible:e.target.checked?'yes':undefined,id:undefined})}/> 자동 조회 대상만</label></div>
      <div className="ioc-head"><span>유형</span><span>지표</span><span>VirusTotal</span><span>레코드</span></div>
      {list.map(i=><button key={i.id} className={'ioc-row '+(i===item?'picked':'')} aria-pressed={i===item} onClick={()=>set({id:i.id})}><small>{i.type}</small><span className="mono">{shortValue(i)}<small>{i.note}</small></span><span className={kind(i)}>{currentStatus(i)}</span><span>{i.refs.length} <ChevronRight size={13}/></span></button>)}
      {!list.length && <Empty>조건에 맞는 지표가 없습니다.</Empty>}</section>
      <section className="panel"><PanelHead title="선택한 지표" end={item && <a className="btn" href={href('indicators',{...params,id:item.id,view:'detail'})}>지표 상세 보기 <ArrowRight size={14}/></a>}/>
        <div className="pad">{detailContent || <Empty>지표를 선택하세요.</Empty>}</div></section></div></>;
}

