import React, { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import Workload from './Workload';
import Cfg from './Cfg';
import Network from './Network';
import Indicators, { useLookupQueue } from './Indicators';
import IndicatorContext from './IndicatorContext';
import { FunctionTabsProvider } from './RecoveredCode';
import type { UrlParams } from './routeTypes';
import { usePreventDrag, useRoute } from './ui';
import Sidebar from './Sidebar';
import './style.css';
import './Shell.css';
import V13Dashboard from './V13Dashboard';

const screens = [
  { id: 'workload', name: 'Workload Relation', view: Workload },
  { id: 'cfg', name: 'CFG', view: Cfg },
  { id: 'network', name: 'Network', view: Network },
  { id: 'indicators', name: 'Indicators', view: Indicators }
];

type Screen = (typeof screens)[number];

function DemoView({ page, params, screen }: { page: string; params: UrlParams; screen: Screen }) {
  const queue = useLookupQueue();
  const View = page === 'network' && params.indicator ? IndicatorContext : screen.view;
  return <View params={params} queue={queue}/>;
}

function DashboardShell({ current, children }: { current: string; children: React.ReactNode }) {
  const preventDrag = usePreventDrag(current === 'indicators');
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [current]);
  const cfg = current === 'cfg';
  const english = cfg || current === 'network' || current === 'indicators';
  useLayoutEffect(() => {
    if (!cfg) return;
    const previous = document.documentElement.lang;
    document.documentElement.lang = 'en';
    return () => { document.documentElement.lang = previous; };
  }, [cfg]);
  return <div className="app" lang={english ? 'en' : undefined} {...preventDrag}>
    <a className="skip" href="#main" onClick={event => {
      event.preventDefault();
      document.getElementById('main')?.focus();
    }}>{english ? 'Skip to main content' : '본문으로 이동'}</a>
    <Sidebar current={current} language={english ? 'en' : 'ko'}/>
    <div className="workspace">
      <header className="topbar">
        <span>Dashboard</span>
        <span className="case-id"><span aria-hidden="true">/  </span>K-024 / {english ? 'Demo' : '데모'}</span>
      </header>
      <main id="main" className={current === 'workload' ? undefined : 'record-row-styles'} tabIndex={-1}>{children}</main>
    </div>
  </div>;
}

function Dashboard() {
  const { page, params } = useRoute();
  if (page === 'provenance' || page === 'activities' || page === 'pod-diff') return <V13Dashboard/>;
  const screen = screens.find(screen => screen.id === page) || screens[0];
  return <DashboardShell current={screen.id}>
    <DemoView page={page} params={params} screen={screen}/>
  </DashboardShell>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Dashboard root element is missing.');
createRoot(root).render(
  <FunctionTabsProvider>{new URLSearchParams(location.search).get('demo') === '1' ? <Dashboard/> : <V13Dashboard/>}</FunctionTabsProvider>
);
