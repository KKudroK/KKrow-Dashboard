import FilterMenu from './FilterMenu';
import type { CaseSummary } from './contracts';

export default function NodeFilter({ nodes, selected, onChange }: {
  nodes: CaseSummary['nodes']; selected?: string; onChange: (value: string) => void;
}) {
  return <FilterMenu name="노드" allLabel="전체 노드" options={nodes} selected={selected} onChange={onChange}/>;
}
