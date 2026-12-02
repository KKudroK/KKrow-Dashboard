import React, { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, Boxes, GitFork, ShieldCheck, Workflow } from 'lucide-react';
import { FunctionTabsProvider } from './recovered_editor';
import { ThemeProvider, ThemeToggle } from './theme';
import LiveProvenance from './live/ProvenanceGraph';
import LiveWorkload from './live/Workload';
import LiveCfg from './live/Cfg';
import LiveNetwork from './live/Network';
import LiveIndicators from './live/Indicators';
import { CaseApiCache, QueryState, useApi } from './live/api';
import type { CaseSummary, UrlParams } from './live/contracts';
import { href, useRoute } from './ui';
import logo from './assets/shell/kkudrok.png';
import './style.css';
import './Shell.css';
import './live/live.css';

const screens = [
  { id: 'provenance', name: 'Provenance Graph', shortName: '행위 연결', koName: '행위 연결', Icon: GitFork, live: LiveProvenance },
  { id: 'workload', name: 'Workload Relation', shortName: '워크로드', koName: '워크로드', Icon: Boxes, live: LiveWorkload },
  { id: 'cfg', name: 'CFG', shortName: '코드 흐름', koName: '코드 흐름', Icon: Workflow, live: LiveCfg },
  { id: 'network', name: 'Network', shortName: '네트워크', koName: '네트워크', Icon: Activity, live: LiveNetwork },
  { id: 'indicators', name: 'Indicators', shortName: '위협 지표', koName: '위협 지표', Icon: ShieldCheck, live: LiveIndicators },
];

type Screen = (typeof screens)[number];
type LiveRoute = { key: string; screen: Screen; params: UrlParams };

function Sidebar({ current, activeCase }: { current: string; activeCase?: CaseSummary }) {
  return (
    <aside className="sidebar">
      <a className="brand" href={href('provenance')} aria-label="KKudroK 홈">
        <img src={logo} alt="" width="28" height="28" />
        <strong>KKudroK</strong>
      </a>
      <nav className="main-nav" aria-label="주 메뉴">
        {screens.map(({ id, name, koName, Icon }) => (
          <a
            key={id}
            className="nav-item"
            href={href(id)}
            aria-current={id === current ? 'page' : undefined}
            aria-label={name}
            title={`${name} · ${koName}`}
          >
            <Icon size={18} aria-hidden="true" />
            <span className="nav-item-text">
              <span className="nav-item-primary">{name}</span>
              <span className="nav-item-sub">{koName}</span>
            </span>
          </a>
        ))}
      </nav>
      {activeCase && (
        <div className="sidebar-meta" aria-label="분석 DB 정보">
          <span className="sidebar-meta-title">Schema v{activeCase.schema_version}</span>
          <span className="sidebar-meta-sub">
            노드 {activeCase.nodes.length}개 · 읽기 전용
          </span>
        </div>
      )}
    </aside>
  );
}

function MobileBottomNav({ current }: { current: string }) {
  return (
    <nav className="mobile-nav" aria-label="모바일 하단 메뉴">
      {screens.map(({ id, name, shortName, Icon }) => (
        <a
          key={id}
          className="mobile-nav-item"
          href={href(id)}
          aria-current={id === current ? 'page' : undefined}
          aria-label={name}
        >
          <Icon size={19} strokeWidth={id === current ? 2.2 : 1.8} aria-hidden="true" />
          <span>{shortName}</span>
        </a>
      ))}
    </nav>
  );
}

function DashboardShell({
  current,
  caseId,
  activeCase,
  transitioning = false,
  children,
}: {
  current: string;
  caseId: string;
  activeCase?: CaseSummary;
  transitioning?: boolean;
  children: React.ReactNode;
}) {
  useLayoutEffect(() => { window.scrollTo(0, 0); }, [current]);
  const screenName = screens.find(s => s.id === current)?.name || 'Dashboard';
  return (
    <div className="app">
      <a
        className="skip"
        href="#main"
        onClick={event => {
          event.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        본문으로 건너뛰기
      </a>
      <Sidebar current={current} activeCase={activeCase} />
      <div className="workspace">
        <header className="topbar">
          <a className="topbar-brand-mobile" href={href('provenance')} aria-label="KKudroK 홈">
            <img src={logo} alt="" width="24" height="24" />
            <span>KKudroK</span>
          </a>
          <div className="topbar-crumb">
            <span className="topbar-screen">{screenName}</span>
            <span className="topbar-sep" aria-hidden="true">/</span>
            <span className="case-id" title={caseId}>{caseId}</span>
          </div>
          <div className="topbar-actions">
            {activeCase && (
              <span className="topbar-case-pill" aria-label="분석 범위">
                노드 {activeCase.nodes.length}개 · 읽기 전용
              </span>
            )}
            <ThemeToggle />
          </div>
          {transitioning && <div className="route-progress" role="progressbar" aria-label="화면 불러오는 중" />}
        </header>
        <main id="main" tabIndex={-1}>{children}</main>
      </div>
      <MobileBottomNav current={current} />
    </div>
  );
}

function PrepareView({ route, activeCase, onReady }: { route: LiveRoute; activeCase: CaseSummary; onReady: (key: string) => void }) {
  const onPrepared = useCallback(() => onReady(route.key), [onReady, route.key]);
  const View = route.screen.live;
  return <View params={route.params} activeCase={activeCase} onPrepared={onPrepared} />;
}

function CaseDashboard({ screen, params, activeCase }: { screen: Screen; params: UrlParams; activeCase: CaseSummary }) {
  const requested = useMemo<LiveRoute>(() => ({ key: href(screen.id, params), screen, params }), [screen, params]);
  const [visible, setVisible] = useState<LiveRoute>();
  const showRequested = useCallback(() => setVisible(requested), [requested]);
  const transitioning = Boolean(visible && visible.key !== requested.key);

  const View = visible?.screen.live;
  return (
    <>
      {visible && View && (
        <DashboardShell
          current={visible.screen.id}
          caseId={activeCase.case_id}
          activeCase={activeCase}
          transitioning={transitioning}
        >
          <View params={visible.params} activeCase={activeCase} />
        </DashboardShell>
      )}
      {!visible && (
        <DashboardShell current={screen.id} caseId={activeCase.case_id} activeCase={activeCase} transitioning>
          <div className="live-state" role="status">불러오는 중</div>
        </DashboardShell>
      )}
      {visible?.key !== requested.key && (
        <PrepareView key={requested.key} route={requested} activeCase={activeCase} onReady={showRequested} />
      )}
    </>
  );
}

function Dashboard() {
  const { page, params } = useRoute();
  const active = useApi<CaseSummary>('/case', {}, page === 'indicators' ? 5000 : 0);
  const screen = screens.find(screen => screen.id === page) || screens[0];
  if (active.error) {
    return (
      <DashboardShell current={screen.id} caseId="로컬 분석">
        <QueryState query={active}>{() => null}</QueryState>
      </DashboardShell>
    );
  }
  if (!active.data) return (
    <DashboardShell current={screen.id} caseId="" transitioning>
      <div className="live-state" role="status">분석 결과 불러오는 중</div>
    </DashboardShell>
  );
  const data = active.data;
  return (
    <CaseApiCache key={JSON.stringify([data.case_id, data.run_id])} activeCase={data}>
      <FunctionTabsProvider>
        <CaseDashboard screen={screen} params={params} activeCase={data} />
      </FunctionTabsProvider>
    </CaseApiCache>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Dashboard root element is missing.');
createRoot(root).render(
  <ThemeProvider>
    <Dashboard />
  </ThemeProvider>,
);
