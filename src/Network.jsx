import React from 'react';
import { ArrowRight, BookOpen, ChevronRight, ListFilter, X } from 'lucide-react';
import { contexts, contextFor, sockets, scopes, otherEvidence, evidenceById } from './data';
import { href, go, Title, PanelHead, Pager, Empty, Facts, BackLink } from './ui';

const tabs = [['overview','Overview'],['sockets','Sockets'],['queues','TCP Queues'],['arp','ARP'],['sessions','HTTP / TLS'],['unix','Unix / CRI'],['diff','Pod Diff']];
function frequency(rows, field) {
  const map = new Map();
  for(const row of rows) {
    const key=row[field];
    if(!map.has(key)) map.set(key,[]);
    map.get(key).push(row);
  }
  return [...map].sort((a,b)=>b[1].length-a[1].length);
}
function Bar({rows}) {
  return <div className="bar" aria-hidden="true">{scopes.map(s=>{
    const n=rows.filter(row=>row.scope===s.id).length;
    return n>0 && <i key={s.id} className={s.color} style={{width:(100*n/rows.length)+'%'}}/>;
  })}</div>;
}
export function Evidence({id,back}) {
  const item=evidenceById(id);
  if(!item)return <section className="panel"><Empty>선택한 근거를 찾을 수 없습니다.</Empty><div className="pad"><BackLink to={back}>목록</BackLink></div></section>;
  const ctx=contextFor(item.pid);
  const fields=item.peer ? [['프로토콜','TCP'],['로컬 주소',item.local],['상대 주소',item.peer],['소켓 상태',item.state],['수신 / 송신 큐',item.rx+' B / '+item.tx+' B'],['통신 범위',scopes.find(s=>s.id===item.scope)?.label]] :
    [['관측 유형',item.type],['관측 값',item.name],['근거 출처',item.source],['상세 내용',item.detail]];
  return <><Title end={<BackLink to={back}>돌아가기</BackLink>}>{item.tab==='files'?'File Evidence':'Network Evidence'}</Title><section className="panel evidence-panel"><PanelHead title={item.peer || item.name} sub={item.id+'　/　K-024'}/>
    <div className="pad"><Facts items={[...fields,['Pod',item.pod],['프로세스',ctx?ctx.process.name+' / PID '+ctx.process.pid:'소유자 미확인']]}/>
    {ctx && <a className="btn" href={href('workload',{pid:item.pid})}>소속 프로세스 <ArrowRight size={15}/></a>}</div></section></>;
}
export default function Network({params}) {
  const tab=tabs.some(([key])=>key===params.tab)?params.tab:'overview';
  const set=(changes)=>go('network',{...params,p:undefined,...changes});
  const pid=contextFor(params.pid)?.process.pid;
  const rows=sockets.filter(r=>(!pid || r.pid===pid) && (!params.pod || r.pod===params.pod) && (!params.scope || r.scope===params.scope) && (!params.peer || r.peer===params.peer));
  const types=['overview','sockets','queues'];
  const rowData=types.includes(tab)?rows:otherEvidence.filter(r=>r.tab===tab && (!pid || r.pid===pid) && (!params.pod || r.pod===params.pod));
  const peers=frequency(rows,'peer');
  const total=tab==='overview'?peers.length:rowData.length;
  const size=tab==='overview'?5:8;
  const page=Math.max(1,Math.min(parseInt(params.p,10)||1,Math.ceil(total/size)));
  const paginate=(list)=>list.slice((page-1)*size,page*size);
  const listParams={...params,record:undefined};
  if(params.record)return <Evidence id={params.record} back={href('network',listParams)}/>;
  return <><Title end={<a className="btn" href={href('network',{...listParams,tab:tab==='overview'?'sockets':'overview',p:undefined})}><BookOpen size={16}/>{tab==='overview'?'Evidence':'개요 보기'}</a>}>Network</Title>
    <div className="net-tools"><nav className="tabs" aria-label="네트워크 분석 종류">{tabs.map(([key,label])=><a key={key} className={key===tab?'active':''}
      href={href('network',{...listParams,tab:key,p:undefined,peer:undefined,scope:types.includes(key)?params.scope:undefined})}>{label}</a>)}</nav>
      <div className="filters"><ListFilter size={16}/>
      {pid && <button className="chip" onClick={()=>set({pid:undefined})}>PID {pid}<X size={12}/></button>}
      {params.peer && <button className="chip" onClick={()=>set({peer:undefined})}>{params.peer}<X size={12}/></button>}
      <select aria-label="Pod 필터" value={params.pod||''} onChange={e=>set({pod:e.target.value,pid:undefined})}><option value="">모든 Pod</option>{[...new Set([...contexts.map(c=>c.pod.name),'UNKNOWN'])].map(p=><option key={p}>{p}</option>)}</select>
      {types.includes(tab) && <select aria-label="통신 범위" value={params.scope||''} onChange={e=>set({scope:e.target.value})}><option value="">전체 범위</option>{scopes.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select>}</div></div>
    {tab==='overview'?<>
    <section className="panel scope-panel"><PanelHead title="통신 범위" sub="TCP　/　ESTABLISHED" end={<div><b className="big">{rows.length}</b>　관측 소켓</div>}/>
      <div className="scope-body"><Bar rows={rows}/><div className="legend">{scopes.map(s=>{const n=rows.filter(r=>r.scope===s.id).length;return <button key={s.id} aria-pressed={params.scope===s.id} onClick={()=>set({scope:params.scope===s.id?undefined:s.id})}><i className={'dot '+s.color}/><span>{s.label}<small>{n}　/　{rows.length?(100*n/rows.length).toFixed(1):'0.0'}%</small></span></button>;})}</div></div></section>
    <div className="equal-grid"><section className="panel"><PanelHead title="Pod별 통신 분포" sub="ESTABLISHED"/><div className="list-head three"><span>Pod / 네임스페이스</span><span>통신 범위</span><span>소켓</span></div>
      {frequency(rows,'pod').map(([pod,items])=><button key={pod} className="data-row three" onClick={()=>set({tab:'sockets',pod})}><span>{pod}<small>{pod==='UNKNOWN'?'소유자 미확인':'commerce'}</small></span><Bar rows={items}/><b>{items.length} <ChevronRight/></b></button>)}
      {!rows.length && <Empty>현재 범위에서 관측된 소켓이 없습니다.</Empty>}</section>
    <section className="panel"><PanelHead title="주요 통신 상대" end={<small>소켓 {rows.length}개</small>}/><div className="list-head three"><span>상대 IP:포트</span><span>소켓 비중</span><span>소켓</span></div>
      {paginate(peers).map(([peer,items])=><button key={peer} className="data-row three" onClick={()=>set({tab:'sockets',peer})}><span className="mono">{peer}</span><div className="bar"><i className={scopes.find(s=>s.id===items[0].scope).color} style={{width:(100*items.length/peers[0][1].length)+'%'}}/></div><b>{items.length} <ChevronRight/></b></button>)}
      {!peers.length && <Empty>표시할 통신 상대가 없습니다.</Empty>}<Pager page={page} total={total} size={size} onChange={p=>set({p})}/></section></div></>:
    <section className="panel"><PanelHead title={tab==='sockets'?'Socket Records':tabs.find(([key])=>key===tab)[1]} end={<small>{total}개 레코드</small>}/>
      <div className="table-wrap"><table><thead><tr><th>레코드</th><th>{types.includes(tab)?'로컬 → 상대':'관측 값'}</th><th>Pod</th><th>{tab==='queues'?'수신 / 송신 큐':'유형 / 상태'}</th><th>근거</th></tr></thead>
      <tbody>{paginate(rowData).map(r=><tr key={r.id}><td className="mono">{r.id}</td><td className="mono">{r.peer?r.local+' → '+r.peer:r.name}</td><td>{r.pod}</td><td>{tab==='queues'?r.rx+' B / '+r.tx+' B':r.type || r.state}</td><td><a className="text-link" href={href('network',{...listParams,record:r.id})} aria-label={r.id+' 근거 보기'}>보기 <ChevronRight size={12}/></a></td></tr>)}</tbody></table></div>
      {!total && <Empty>선택한 조건에 해당하는 레코드가 없습니다.</Empty>}<Pager page={page} total={total} size={size} onChange={p=>set({p})}/></section>}</>;
}

