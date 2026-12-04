import { Database, GitFork } from 'lucide-react';
import { href } from './ui';
import workloadIcon from './assets/shell/workload.png';
import cfgIcon from './assets/shell/cfg.png';
import networkIcon from './assets/shell/network.png';
import indicatorsIcon from './assets/shell/indicators.png';

const screens = [
  { id: 'workload', name: 'Workload Relation', icon: workloadIcon },
  { id: 'cfg', name: 'CFG', icon: cfgIcon },
  { id: 'network', name: 'Network', icon: networkIcon },
  { id: 'provenance', name: 'Provenance Graph', icon: null },
  { id: 'indicators', name: 'Indicators', icon: indicatorsIcon },
  { id: 'evidence', name: 'Evidence', icon: null },
];
export default function Sidebar({ current, showEvidence, language = 'ko' }: {
  current: string; showEvidence?: boolean; language?: 'en' | 'ko';
}) {
  const english = language === 'en';
  return <aside className="sidebar">
    <a className="brand" href={href('workload')} aria-label={english ? 'KKudroK Home' : 'KKudroK 홈'}>
      <span className="brand-mark" aria-hidden="true"/>
    </a>
    <nav className="main-nav" aria-label={english ? 'Main navigation' : '주 탐색'}>
      {screens.filter(screen => screen.id !== 'evidence' || showEvidence).map(({ id, name, icon }) => <a
        key={id}
        className="nav-item"
        href={href(id)}
        aria-current={id === current ? 'page' : undefined}
        aria-label={name}
        title={name}
      >
        {icon ? <img src={icon} alt="" width="20" height="20"/> : id === 'evidence'
          ? <Database size={18} aria-hidden="true"/> : <GitFork size={18} aria-hidden="true"/>}
        <span>{name}</span>
      </a>)}
    </nav>
  </aside>;
}
