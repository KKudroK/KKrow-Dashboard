import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { BackLink, href, Title } from '../ui';
import type { CaseSummary } from './contracts';

export type ProvenanceScope = { node?: string; process_id?: string; pod_uid?: string };

export function original(value: string, multiline = false) {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, char =>
    multiline && '\t\r\n'.includes(char) ? char : '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

export function ProvenanceFrame({ scope, mode, caseId, activityLabel, children }: {
  scope: ProvenanceScope; mode: 'requests' | 'activity'; caseId: string; activityLabel?: string; children: ReactNode;
}) {
  useEffect(() => {
    const prior = document.title;
    const label = mode === 'requests' ? 'Requests' : activityLabel || 'Activity';
    document.title = original(caseId) + ' · ' + label + ' | KKudroK';
    return () => { document.title = prior; };
  }, [caseId, mode, activityLabel]);

  const root = { evidence: 'provenance', ...scope };
  const workload = href('workload', { node: scope.node, process_id: scope.process_id });
  return <div className="live-screen provenance-screen" lang="en">
    <Title end={<BackLink to={workload}>Workload</BackLink>}>Provenance Graph</Title>
    <nav className="provenance-modes" aria-label="Provenance views">
      <a href={href('workload', root)} aria-current={mode === 'requests' ? 'page' : undefined}>Requests</a>
      <a href={href('workload', { ...root, activity: 'all' })} aria-current={mode === 'activity' ? 'page' : undefined}>Activity</a>
    </nav>
    {children}
  </div>;
}

export function ProvenanceScopeControls({ scope, nodes, allProcesses, onNode }: {
  scope: ProvenanceScope; nodes: CaseSummary['nodes']; allProcesses: string; onNode: (node: string) => void;
}) {
  const processScoped = Boolean(scope.process_id || scope.pod_uid);
  const nodeChoice = nodes.length > 1 || Boolean(scope.node);
  if (!nodeChoice && !processScoped) return null;
  return <div className="provenance-toolbar">
    {nodeChoice && <select className="provenance-node-filter" aria-label="Node" value={scope.node ?? ''}
      onChange={event => onNode(event.currentTarget.value)}>
      <option value="">All nodes</option>
      {nodes.map(node => <option key={node.id} value={node.id}>{original(node.name)}</option>)}
    </select>}
    {processScoped && <a className="btn" href={allProcesses}>All processes</a>}
  </div>;
}

export function ProvenancePager({ page, count, size, label, onChange }: {
  page: number; count: number; size: number; label: string; onChange: (page: number) => void;
}) {
  const last = Math.max(1, Math.ceil(count / size));
  return <nav className="pager provenance-pager" aria-label={label}>
    <div>
      <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        <ChevronLeft aria-hidden="true"/>
      </button>
      <span>{page} / {last}</span>
      <button type="button" aria-label="Next page" disabled={page >= last} onClick={() => onChange(page + 1)}>
        <ChevronRight aria-hidden="true"/>
      </button>
    </div>
  </nav>;
}
