import React, { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GitFork } from 'lucide-react';
import { FunctionTabsProvider } from './RecoveredCode';
import LiveProvenance from './live/ProvenanceGraph';
import LiveWorkload from './live/Workload';
import LiveCfg from './live/Cfg';
import LiveNetwork from './live/Network';
import LiveIndicators from './live/Indicators';
import { CaseApiCache, QueryState, useApi } from './live/api';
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
  { id: 'provenance', name: 'Provenance Graph', icon: null, live: LiveProvenance },
  { id: 'workload', name: 'Workload Relation', icon: workloadIcon, live: LiveWorkload },
  { id: 'cfg', name: 'CFG', icon: cfgIcon, live: LiveCfg },
  { id: 'network', name: 'Network', icon: networkIcon, live: LiveNetwork },
  { id: 'indicators', name: 'Indicators', icon: indicatorsIcon, live: LiveIndicators }
];

type Screen = (typeof screens)[number];
type LiveRoute = { key: string; screen: Screen; params: UrlParams };

function Sidebar({ current }: { current: string }) {
  return <aside className="sidebar">
    <a className="brand" href={href('provenance')} aria-label="KKudroK Home">
      <img src={logo} alt="" width="48" height="48"/>
      <strong>KKudroK</strong>
    </a>
    <nav className="main-nav" aria-label="Main navigation">
      {screens.map(({ id, name, icon }) => <a
        key={id}
        className="nav-item"
        href={href(id)}
        aria-current={id === current ? 'page' : undefined}
        aria-label={name}
        title={name}
      >
        {icon ? <img src={icon} alt="" width="20" height="20"/> : <GitFork size={20} aria-hidden="true"/>}
        <span>{name}</span>
      </a>)}
    </nav>
  </aside>;
}

function DashboardShell({ current, caseId, children }: { current: string; caseId: string; children: React.ReactNode }) {
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [current]);
  return <div className="app">
    <a className="skip" href="#main" onClick={event => {
      event.preventDefault();
      document.getElementById('main')?.focus();
    }}>Skip to content</a>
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
  const [visible, setVisible] = useState<LiveRoute>();
  const showRequested = useCallback(() => setVisible(requested), [requested]);

  const View = visible?.screen.live;
  return <>
    {visible && View && <DashboardShell current={visible.screen.id} caseId={activeCase.case_id}>
      <View params={visible.params} activeCase={activeCase}/>
    </DashboardShell>}
    {visible?.key !== requested.key &&
      <PrepareView key={requested.key} route={requested} activeCase={activeCase} onReady={showRequested}/>}
  </>;
}

function Dashboard() {
  const { page, params } = useRoute();
  const active = useApi<CaseSummary>('/case', {}, page === 'indicators' ? 5000 : 0);
  const screen = screens.find(screen => screen.id === page) || screens[0];
  if (active.error) return <DashboardShell current={screen.id} caseId="Local analysis">
    <QueryState query={active}>{() => null}</QueryState>
  </DashboardShell>;
  if (!active.data) return null;
  const data = active.data;
  return <CaseApiCache key={JSON.stringify([data.case_id, data.run_id])} activeCase={data}>
    <FunctionTabsProvider><CaseDashboard screen={screen} params={params} activeCase={data}/></FunctionTabsProvider>
  </CaseApiCache>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Dashboard root element is missing.');
createRoot(root).render(<Dashboard/>);

