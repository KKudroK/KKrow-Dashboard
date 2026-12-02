import React, { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import Workload from './Workload';
import Cfg from './Cfg';
import Network from './Network';
import Indicators, { useLookupQueue } from './Indicators';
import IndicatorContext from './IndicatorContext';
import { FunctionTabsProvider } from './RecoveredCode';
import type { UrlParams } from './routeTypes';
import { href, useRoute } from './ui';
import logo from './assets/shell/kkudrok.png';
import workloadIcon from './assets/shell/workload.png';
import cfgIcon from './assets/shell/cfg.png';
import networkIcon from './assets/shell/network.png';
import indicatorsIcon from './assets/shell/indicators.png';
import './style.css';
import './Shell.css';
import V13Dashboard from './V13Dashboard';

const screens = [
  { id: 'workload', name: 'Workload Relation', icon: workloadIcon, view: Workload },
  { id: 'cfg', name: 'CFG', icon: cfgIcon, view: Cfg },
  { id: 'network', name: 'Network', icon: networkIcon, view: Network },
  { id: 'indicators', name: 'Indicators', icon: indicatorsIcon, view: Indicators }
];

type Screen = (typeof screens)[number];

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

function DemoView({ page, params, screen }: { page: string; params: UrlParams; screen: Screen }) {
  const queue = useLookupQueue();
  const View = page === 'network' && params.indicator ? IndicatorContext : screen.view;
  return <View params={params} queue={queue}/>;
}

function DashboardShell({ current, children }: { current: string; children: React.ReactNode }) {
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [current]);
  return <div className="app">
    <a className="skip" href="#main" onClick={event => {
      event.preventDefault();
      document.getElementById('main')?.focus();
    }}>본문으로 이동</a>
    <Sidebar current={current}/>
    <div className="workspace">
      <header className="topbar">
        <span>Dashboard</span>
        <span className="case-id"><span aria-hidden="true">/  </span>K-024 / 데모</span>
      </header>
      <main id="main" tabIndex={-1}>{children}</main>
    </div>
  </div>;
}

function Dashboard() {
  const { page, params } = useRoute();
  const screen = screens.find(screen => screen.id === page) || screens[0];
  return <DashboardShell current={screen.id}>
    <FunctionTabsProvider><DemoView page={page} params={params} screen={screen}/></FunctionTabsProvider>
  </DashboardShell>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Dashboard root element is missing.');
createRoot(root).render(
  new URLSearchParams(location.search).get('demo') === '1' ? <Dashboard/> : <V13Dashboard/>
);
