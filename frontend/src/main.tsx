import React, { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Workload from './Workload';
import Cfg from './Cfg';
import Network from './Network';
import Indicators, { useLookupQueue } from './Indicators';
import IndicatorContext from './IndicatorContext';
import { FunctionTabsProvider } from './RecoveredCode';
import LiveWorkload from './live/Workload';
import LiveCfg from './live/Cfg';
import LiveNetwork from './live/Network';
import LiveIndicators from './live/Indicators';
import ScreenSkeleton from './live/Skeleton';
import { CaseApiCache, loadStartupData, QueryState, useApi } from './live/api';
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

type Screen = (typeof screens)[number];
type LiveRoute = { key: string; screen: Screen; params: UrlParams };
const defaultRoutes: LiveRoute[] = screens.map(screen => ({ key: href(screen.id), screen, params: {} }));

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

function DashboardShell({ current, caseId, children }: { current: string; caseId: string; children: React.ReactNode }) {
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
        <span className="case-id"><span aria-hidden="true">/  </span>{caseId}</span>
      </header>
      <main id="main" tabIndex={-1}>{children}</main>
    </div>
  </div>;
}

function PrepareView({ route, activeCase, onReady }: { route: LiveRoute; activeCase: CaseSummary; onReady: (key: string) => void }) {
  const onPrepared = useCallback(() => onReady(route.key), [onReady, route.key]);
  const View = route.screen.live;
  return <View params={route.params} activeCase={activeCase} onPrepared={onPrepared}/>;
}

function CaseDashboard({ screen, params, activeCase }: { screen: Screen; params: UrlParams; activeCase: CaseSummary }) {
  const requested = useMemo<LiveRoute>(() => ({ key: href(screen.id, params), screen, params }), [screen, params]);
  const [preparedDefaults, setPreparedDefaults] = useState<ReadonlySet<string>>(() => new Set());
  const [visible, setVisible] = useState<LiveRoute>();
  const markDefault = useCallback((key: string) => {
    setPreparedDefaults(ready => ready.has(key) ? ready : new Set(ready).add(key));
  }, []);
  const showRequested = useCallback(() => setVisible(requested), [requested]);
  const defaultsReady = preparedDefaults.size === defaultRoutes.length;
  const requestedIsDefault = defaultRoutes.some(route => route.key === requested.key);
  const requestedDefaultReady = preparedDefaults.has(requested.key);
  useLayoutEffect(() => {
    if (requestedDefaultReady && visible?.key !== requested.key) showRequested();
  }, [requestedDefaultReady, requested.key, visible?.key, showRequested]);

  const readyRoute = visible?.key === requested.key ? visible : undefined;
  const View = readyRoute?.screen.live;
  return <>
    <DashboardShell current={screen.id} caseId={activeCase.case_id}>
      {readyRoute && View ? <View params={readyRoute.params} activeCase={activeCase}/> :
        <ScreenSkeleton screen={screen.id} params={params}/>}
    </DashboardShell>
    {!defaultsReady && defaultRoutes.map(route =>
      <PrepareView key={route.key} route={route} activeCase={activeCase} onReady={markDefault}/>)}
    {!requestedIsDefault && visible?.key !== requested.key &&
      <PrepareView key={requested.key} route={requested} activeCase={activeCase} onReady={showRequested}/>}
  </>;
}

function Dashboard() {
  const { page, params } = useRoute();
  const demo = new URLSearchParams(location.search).get('demo') === '1';
  const active = useApi<CaseSummary>(demo ? null : '/case', {}, page === 'indicators' ? 5000 : 0);
  const screen = screens.find(screen => screen.id === page) || screens[0];
  if (demo) return <DashboardShell current={screen.id} caseId="K-024 / 데모">
    <FunctionTabsProvider><DemoView page={page} params={params} screen={screen}/></FunctionTabsProvider>
  </DashboardShell>;
  if (active.error) return <DashboardShell current={screen.id} caseId="로컬 결과">
    <QueryState query={active}>{() => null}</QueryState>
  </DashboardShell>;
  if (!active.data) return <DashboardShell current={screen.id} caseId="불러오는 중">
    <ScreenSkeleton screen={screen.id} params={params}/>
  </DashboardShell>;
  const data = active.data;
  return <CaseApiCache key={JSON.stringify([data.case_id, data.run_id])} activeCase={data}>
    <FunctionTabsProvider><CaseDashboard screen={screen} params={params} activeCase={data}/></FunctionTabsProvider>
  </CaseApiCache>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Dashboard root element is missing.');
void loadStartupData().then(() => createRoot(root).render(<Dashboard/>));

