import React from 'react';
import { createRoot } from 'react-dom/client';
import Workload from './Workload';
import Cfg from './Cfg';
import Network from './Network';
import Indicators, { useLookupQueue } from './Indicators';
import IndicatorContext from './IndicatorContext';
import { href, useRoute } from './ui';
import logo from './assets/shell/kkudrok.png';
import workloadIcon from './assets/shell/workload.png';
import cfgIcon from './assets/shell/cfg.png';
import networkIcon from './assets/shell/network.png';
import attackIcon from './assets/shell/attack.png';
import indicatorsIcon from './assets/shell/indicators.png';
import './style.css';
import './Shell.css';

const screens = [
  { id: 'workload', name: 'Workload Relation', icon: workloadIcon, view: Workload },
  { id: 'cfg', name: 'CFG', icon: cfgIcon, view: Cfg },
  { id: 'network', name: 'Network', icon: networkIcon, view: Network },
  { id: 'attack', name: 'MITRE ATT&CK', icon: attackIcon },
  { id: 'indicators', name: 'Indicators', icon: indicatorsIcon, view: Indicators }
];

function Sidebar({ current }) {
  return <aside className="sidebar">
    <a className="brand" href={href('workload')} aria-label="KKudroK 홈">
      <img src={logo} alt="" width="48" height="48"/>
      <strong>KKudroK</strong>
    </a>
    <nav className="main-nav" aria-label="주 탐색">
      {screens.map(({ id, name, icon, view }) => <a
        key={id}
        className="nav-item"
        href={view ? href(id) : undefined}
        role={view ? undefined : 'link'}
        aria-disabled={view ? undefined : true}
        aria-current={id === current ? 'page' : undefined}
        aria-label={name}
        title={name}
      >
        <img src={icon} alt="" width="20" height="20"/>
        <span>{name}</span>
      </a>)}
    </nav>
  </aside>;
}

function Dashboard() {
  const { page, params } = useRoute();
  const queue = useLookupQueue();
  const screen = screens.find(screen => screen.id === page && screen.view) || screens[0];
  const View = (page === 'network' || page === 'files') && params.indicator ? IndicatorContext : screen.view;
  const caseId = page === 'indicators' && params.view === 'local' ? 'api-usage-lab' : 'K-024';

  return <div className="app">
    <a className="skip" href="#main" onClick={event => {
      event.preventDefault();
      document.getElementById('main').focus();
    }}>본문으로 이동</a>
    <Sidebar current={screen.id}/>
    <div className="workspace">
      <header className="topbar">
        <span>Dashboard</span>
        <span className="case-id"><span aria-hidden="true">/  </span>{caseId}</span>
      </header>
      <main id="main" tabIndex="-1"><View params={params} queue={queue}/></main>
    </div>
  </div>;
}
createRoot(document.getElementById('root')).render(<Dashboard/>);

