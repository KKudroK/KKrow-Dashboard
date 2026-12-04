import FilterMenu from './FilterMenu';
import type { CaseSummary } from './contracts';

export default function NodeFilter({ nodes, selected, onChange, language = 'ko' }: {
  nodes: CaseSummary['nodes']; selected?: string; onChange: (value: string) => void;
  language?: 'en' | 'ko';
}) {
  const english = language === 'en';
  return <FilterMenu name={english ? 'Node' : '노드'} allLabel={english ? 'All Nodes' : '전체 노드'}
    language={language} options={nodes} selected={selected} onChange={onChange}/>;
}
