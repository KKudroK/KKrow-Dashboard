import React from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, Boxes, Crosshair, Fingerprint, GitFork, Layers3 } from 'lucide-react';
import Workload from './Workload';
import Cfg from './Cfg';
import Network from './Network';
import Indicators, { useLookupQueue } from './Indicators';
import Attack from './Attack';
import { href, useRoute } from './ui';
import './style.css';

const screens=[
  { id:'workload', name:'Workload Relation', icon:Layers3, view:Workload },
  { id:'cfg', name:'CFG', icon:GitFork, view:Cfg },
  { id:'network', name:'Network', icon:Activity, view:Network },
  { id:'attack', name:'MITRE ATT&CK', icon:Crosshair, view:Attack },
  { id:'indicators', name:'Indicators', icon:Fingerprint, view:Indicators }
];
function Dashboard() {
  const {page,params}=useRoute();
  const queue=useLookupQueue();
  const screen=screens.find(s=>s.id===page) || screens[0];
  const View=screen.view;
  return <div className="app"><a className="skip" href="#main" onClick={e=>{e.preventDefault();document.getElementById('main').focus();}}>본문으로 이동</a>
    <aside className="sidebar"><a className="brand" href={href('workload')} aria-label="KKudroK 홈"><Boxes aria-hidden="true"/><strong>KKudroK</strong></a>
      <nav className="main-nav" aria-label="주 탐색">{screens.map(({id,name,icon:Icon})=><a key={id} href={href(id)} title={name} aria-current={id===screen.id?'page':undefined}><Icon size={19}/><span>{name}</span></a>)}</nav>
    </aside>
    <div className="workspace"><header className="topbar"><span>Dashboard</span><i>/</i><span className="mono">K-024</span><small>예시 사건</small></header>
      <main id="main" tabIndex="-1"><View params={params} queue={queue}/></main></div></div>;
}
createRoot(document.getElementById('root')).render(<Dashboard/>);

