import React from 'react';
import { createRoot } from 'react-dom/client';
import Workload from './Workload';
import Cfg from './Cfg';
import Network from './Network';
import Indicators, { useLookupQueue } from './Indicators';
import IndicatorContext from './IndicatorContext';
import LiveWorkload from './live/Workload';
import LiveCfg from './live/Cfg';
import LiveNetwork from './live/Network';
import LiveIndicators from './live/Indicators';
import { QueryState, useApi } from './live/api';
import type { CaseSummary, UrlParams } from './live/contracts';
import { href, useRoute } from './ui';
import logo from './assets/shell/kkudrok.png';
import workloadIcon from './assets/shell/workload.png';
import cfgIcon from './assets/shell/cfg.png';
import networkIcon from './assets/shell/network.png';
import indicatorsIcon from './assets/shell/indicators.png';
import './style.css';
import './Shell.css';
import './live/live.css';

const screens = [
  { id: 'workload', name: 'Workload Relation', icon: workloadIcon, view: Workload, live: LiveWorkload },
  { id: 'cfg', name: 'CFG', icon: cfgIcon, view: Cfg, live: LiveCfg },
  { id: 'network', name: 'Network', icon: networkIcon, view: Network, live: LiveNetwork },
  { id: 'indicators', name: 'Indicators', icon: indicatorsIcon, view: Indicators, live: LiveIndicators }
];

function Sidebar({ current }: { current: string }) {
  return <aside className="sidebar">
    <a className="brand" href={href('workload')} aria-label="KKudroK 홈">
      <img src={logo} alt="" width="48" height="48"/>
      <strong>KKudroK</strong>
    </a>
    <nav className="main-nav" aria-label="주 탐색">
      {screens.map(({ id, name, icon }) => <a
        key={id}
        className="nav-item"
        href={href(id)}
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

function DemoView({ page, params, screen }: { page: string; params: UrlParams; screen: (typeof screens)[number] }) {
  const queue = useLookupQueue();
  const View = (page === 'network' || page === 'files') && params.indicator ? IndicatorContext : screen.view;
  return <View params={params} queue={queue}/>;
}

function Dashboard() {
  const { page, params } = useRoute();
  const demo = new URLSearchParams(location.search).get('demo') === '1';
  const active = useApi<CaseSummary>(demo ? null : '/case', {}, page === 'indicators' ? 5000 : 0);
  const screen = screens.find(screen => screen.id === page) || screens[0];
  const View = screen.live;
  const caseId = demo ? 'K-024 / 데모' : active.data?.case_id || '로컬 결과';

  return <div className="app">
    <a className="skip" href="#main" onClick={event => {
      event.preventDefault();
      document.getElementById('main')?.focus();
    }}>본문으로 이동</a>
    <Sidebar current={screen.id}/>
    <div className="workspace">
      <header className="topbar">
        <span>Dashboard</span>
        <span className="case-id"><span aria-hidden="true">/  </span>{caseId}</span>
      </header>
      <main id="main" tabIndex={-1}>{demo ? <DemoView page={page} params={params} screen={screen}/> :
        <QueryState query={active}>{data => <View params={params} activeCase={data}/>}</QueryState>}
      </main>
    </div>
  </div>;
}
const root = document.getElementById('root');
if (!root) throw new Error('Dashboard root element is missing.');
createRoot(root).render(<Dashboard/>);

