import { useEffect, useState } from 'react';
import { href, Pending, Title } from '../ui';
import V13Network from '../V13Network';
import { evidenceTab, networkReadPlan } from '../networkEvidenceV13';
import { CaseApiCache, QueryState, useApi, usePage } from './api';
import Cfg from './Cfg';
import Workload from './Workload';
import PodDiff from './PodDiff';
import Indicators from './Indicators';
import ProvenanceGraph from './ProvenanceGraph';
import WorkloadMemory from './WorkloadMemory';
import PacketFilters from './PacketFilters';
import { memoryPageSize } from './MemoryEvidence';
import type { CaseSummary, FilterEvidence, MemoryPage, Process, RouteParams, UrlParams } from './contracts';
import '../WorkloadGraph.css';
import '../ProvenanceGraph.css';

function DestinationPending({ page, params }: { page: string; params: UrlParams }) {
  const memory = page === 'workload' && !!params.evidence && ['resources', 'execution', 'stacks'].includes(params.evidence);
  const network = page === 'network' ? networkReadPlan(params) : undefined;
  const title = memory ? 'Process Memory Evidence' : page === 'workload' ? 'Workload Relation'
    : page === 'pod-diff' ? 'Pod Diff'
    : page === 'cfg' ? params.view === 'investigation' ? 'Investigation Clues' : 'CFG'
    : page === 'indicators' ? 'Indicators'
    : network ? network.unknown ? 'Unknown evidence' : network.evidence && evidenceTab(params) === 'overview' ? 'Evidence' : 'Network'
    : 'Provenance Graph';
  const screen = page === 'activities' ? 'provenance' : page;
  return <div className={screen + '-screen live-screen'}>
    <Title>{title}</Title>
    <Pending label={screen === 'provenance' ? '불러오는 중입니다' : 'Loading ' + title}/>
  </div>;
}

function CfgRoute({ activeCase, params }: { activeCase: CaseSummary; params: UrlParams }) {
  // Resolve older v13 links to the same scoped IDs the case API uses.
  const { node, target_id: target, unit } = params;
  const scoped = node && target && !target.startsWith(node + ':') ? node + ':' + target : target;
  const [resolved, setResolved] = useState<{ key: string; id: string }>();
  const key = node && target && unit ? JSON.stringify([node, target, unit]) : undefined;
  useEffect(() => {
    let current = true;
    if (key) crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)).then(bytes => {
      const id = 'function_' + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
      if (current) setResolved({key, id});
    });
    return () => { current = false; };
  }, [key]);
  if (key && resolved?.key !== key) return <DestinationPending page="cfg" params={params}/>;
  return <Cfg activeCase={activeCase} params={{...params, target_id: scoped, function_id: params.function_id || (key ? resolved?.id : undefined),
    view: params.view === 'source' ? 'pseudocode' : params.view}}/>;
}

function Screen({ page, params, activeCase }: { page: string; params: UrlParams; activeCase: CaseSummary }) {
  const memory = page === 'workload' && !!params.evidence && ['resources','execution','stacks'].includes(params.evidence);
  const packetFilters = page === 'network' && params.view === 'packet-filters';
  const resolveProcess = memory || (page === 'network' && !packetFilters);
  const process = useApi<Process>(params.process_id && resolveProcess ? '/processes/' + encodeURIComponent(params.process_id) : null);
  const filterPage = usePage(params);
  const filters = useApi<MemoryPage<FilterEvidence>>(packetFilters ? '/memory/filters' : null, {
    node: params.node, process_id: params.process_id, pod_uid: params.pod_uid, limit: memoryPageSize, offset: (filterPage-1)*memoryPageSize
  });
  if (memory) return <QueryState language="en" query={process} fallback={<DestinationPending page={page} params={params}/>}>
    {p => <WorkloadMemory params={params} activeCase={activeCase} process={p}/>}</QueryState>;
  if (packetFilters) {
    const link = (changes: RouteParams) => href('network', {...params, ...changes});
    return <div className="network-screen live-screen"><Title end={<a className="btn" href={href('workload',{...params,evidence:'resources',view:null})}>Memory evidence</a>}>Network</Title>
      <PacketFilters query={filters} params={params} link={link} activeCase={activeCase} controls={null} page={filterPage}/></div>;
  }
  if (page === 'workload') return <Workload activeCase={activeCase} params={params}/>;
  if (page === 'pod-diff') return <PodDiff params={params}/>;
  if (page === 'cfg') return <CfgRoute activeCase={activeCase} params={params}/>;
  if (page === 'indicators') return <Indicators params={params}/>;
  if (page === 'network') {
    if (params.process_id && !process.data) return <QueryState language="en" query={process}
      fallback={<DestinationPending page={page} params={params}/>}>{() => null}</QueryState>;
    const scope = process.data ? {...params,node:process.data.node_id,pid:String(process.data.host_pid)} : params;
    return <V13Network params={scope} caseId={activeCase.case_id} hasRecordedSockets={activeCase.counts.sockets > 0}
      nodes={activeCase.nodes.map(n=>({node_id:n.id,node_name:n.name}))}/>;
  }
  return <ProvenanceGraph activeCase={activeCase} params={params}/>;
}

export default function LiveScreen({ page, params, language }: { page: string; params: UrlParams; language: 'en' | 'ko' }) {
  const query = useApi<CaseSummary>('/case');
  const provenance = page === 'provenance' || page === 'activities';
  return <QueryState query={query} language={provenance ? 'ko' : language}
    fallback={<DestinationPending page={page} params={params}/>}>{activeCase =>
    <CaseApiCache key={JSON.stringify([activeCase.case_id,activeCase.run_id])} activeCase={activeCase}>
      <Screen page={page} params={params} activeCase={activeCase}/>
    </CaseApiCache>}</QueryState>;
}
