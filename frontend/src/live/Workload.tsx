import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import RelationshipGraph, { PodDetails, processRuntime, type Relation } from '../WorkloadGraph';
import { Facts, Metrics, PanelHead, Title, Empty, go, href, type Fact } from '../ui';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, shortContainerId, shown, type LiveScreenProps } from './api';
import type { Container, Page, Process, RouteParams, UrlParams, Workload as WorkloadRow } from './contracts';
import NodeFilter from './NodeFilter';

type ContainerChoice = Omit<Container, 'container_id'> & { container_id: string | null };

function podLabel(pod: WorkloadRow) {
  const name = pod.pod_name?.trim();
  const uid = pod.pod_uid;
  if (name) return name;
  if (!uid) return 'Unknown Pod';
  return uid.length > 8 ? 'Pod UID ' + uid.slice(0, 8) + '…' : 'Pod UID ' + uid;
}

function IdentityValue({ name, label, value, source }: { name: string; label: string; value: string | null; source?: string }) {
  return <span className="workload-identity">{name}{value && <small>{label} {value}</small>}{source && <small>{source}</small>}</span>;
}

function ProcessDetails({ process: p, container }: { process: Process; container?: ContainerChoice }) {
  const details = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (window.matchMedia('(max-width: 736px)').matches) details.current?.focus();
  }, [p.id]);
  const runtime = processRuntime(p, true);
  const name = (container ? container.container_name : p.container_name)?.trim();
  const nameSource = container?.name_from_pod_inventory ? 'From Pod observations' : undefined;
  const facts: Fact[] = [
    ['Node', p.node_name],
    ...(runtime ? [['Runtime', runtime] as const] : []),
    p.pod_name ? ['Pod', <IdentityValue name={p.pod_name} label="UID" value={p.pod_uid}/>] : ['Pod UID', shown(p.pod_uid)],
    name ? ['Container', <IdentityValue name={name} label="ID" value={p.container_id} source={nameSource}/>] : ['Container ID', p.container_id || 'Unknown']
  ];
  return <div ref={details} className="detail-body" role="region" aria-label="Selected process details" tabIndex={0}>
    <h3>{p.comm}</h3><p className="muted">PID {p.host_pid}</p>
    <Facts items={facts}/>
    <div className="bottom-actions" role="group" aria-label="Process actions">
      <a className="btn primary" href={href('network', { node: p.node_id, pid: p.host_pid, workload_pod: p.pod_uid })}>Open Network</a>
      {p.target_id && (p.cfg_units ?? 0) > 0 && <a className="btn" href={href('cfg', { target_id: p.target_id, process_id: p.id })}>View CFG</a>}
    </div>
  </div>;
}

function podLinkParts(podId?: string): [string, string] | undefined {
  if (podId?.startsWith('[')) {
    try {
      const pair = JSON.parse(podId);
      if (Array.isArray(pair) && pair.length === 2 && pair.every(id => typeof id === 'string')) return [pair[0], pair[1]];
    } catch { /* Fall through to the ordinary missing-selection state. */ }
  }
}

function selectedPod(items: WorkloadRow[], params: UrlParams, linkedUid: string | undefined, fromProcess: Process | undefined, page: number) {
  const podId = params.pod;
  if (podId) {
    return items.find(item => (linkedUid !== undefined && item.pod_uid === linkedUid) ||
      item.id === podId || item.observation_ids?.includes(podId));
  }
  if (fromProcess) return items.find(item => item.pod_uid === fromProcess.pod_uid && item.node_id === fromProcess.node_id);
  if (params.process_id) return;
  const pageStart = page > 1 ? items[(page - 1) * pageSize] : undefined;
  return pageStart || items.find(item => item.pod_uid && item.containers.length > 0) || items[0];
}

type LoadedWorkload = {
  params: UrlParams;
  node?: string;
  process?: Process;
  data: Page<WorkloadRow>;
};

export default function Workload({ params: requestedParams, activeCase, onPrepared }: LiveScreenProps) {
  const requestedPod = podLinkParts(requestedParams.pod);
  const requestedProcessId = requestedParams.process_id;
  const process = useApi<Process>(!requestedParams.pod && requestedProcessId
    ? '/processes/' + encodeURIComponent(requestedProcessId) : null);
  const requestedNode = requestedParams.node || requestedPod?.[0] || process.data?.node_id;
  const workloads = useApi<Page<WorkloadRow>>('/workloads', {
    node: requestedNode, pod_uid: requestedPod?.[1] || process.data?.pod_uid, limit: pageSize, offset: 0
  }, 0, true);
  const loading = process.loading || workloads.loading;
  const [loaded, setLoaded] = useState<LoadedWorkload>();
  useLayoutEffect(() => {
    if (!loading && !process.error && workloads.data) {
      setLoaded({ params: requestedParams, node: requestedNode, process: process.data, data: workloads.data });
    }
  }, [loading, process.data, process.error, requestedNode, requestedParams, workloads.data]);

  // Keep the previous selection, links and data together until the new scope is ready.
  const previous = loading ? loaded : undefined;
  const params = previous?.params ?? requestedParams;
  const page = usePage(params);
  const preparing = useScreenPreparation(onPrepared, process, workloads);
  const { pod: podId, container: containerId, process_id: processId } = params;
  const rawPod = previous ? podLinkParts(podId) : requestedPod;
  const fromProcess = previous ? previous.process : process.data;
  const node = previous ? previous.node : requestedNode;
  const data = loading ? previous?.data : workloads.data;
  const workloadError = previous ? undefined : workloads.error;
  const link = (changes: RouteParams) => href('workload', { ...params, node, process: null, ...changes });
  const items = data?.items || [];
  const pod = selectedPod(items, params, rawPod?.[1], fromProcess, page);
  const containers: ContainerChoice[] = pod?.processes_unattributed.length
    ? [...pod.containers, { id: 'unattributed', container_id: null, processes: pod.processes_unattributed }]
    : pod?.containers ?? [];
  const conflictingLink = !pod && podId && items.some(item => item.conflict_id === podId);
  const processRequested = Boolean(processId || params.process);
  const matchesProcess = (item: Process) => item.id === processId || Boolean(params.process && item.process_key === params.process);
  const container = containerId
    ? containers.find(item => item.id === containerId || item.container_id === containerId ||
        (containerId === '__unattributed__' && !item.container_id))
    : processRequested ? containers.find(item => item.processes.some(matchesProcess)) : containers[0];
  const processes = container?.processes || [];
  const processList = container && pod?.node_id
    ? href('processes', { node: pod.node_id, pod: pod.pod_uid, container_id: container.container_id, workload_scope: true })
    : href('processes', { node, pod: pod?.pod_uid });
  const selectedProcess = processRequested ? processes.find(matchesProcess) : undefined;
  const standaloneProcess = !selectedProcess && !podId && !containerId && !params.node && data
    ? fromProcess : undefined;
  const workloadContext = pod ? (pod.node_name || 'Unknown node') + ' / Namespace ' + (pod.namespace || 'Unknown') :
    activeCase.nodes.find(item => item.id === node)?.name;
  const linkedContainer = container?.container_id ? container : undefined;
  const relations = useMemo(() => {
    const links: Relation[] = [];
    if (pod?.pod_uid) {
      for (const item of pod.containers) links.push({ from: pod.id, to: item.id, tone: 'amber' });
    }
    if (linkedContainer) {
      for (const item of linkedContainer.processes) links.push({ from: linkedContainer.id, to: item.id, tone: 'purple' });
    }
    return links;
  }, [pod, linkedContainer]);
  if (preparing) return null;
  return <div className="workload-screen live-screen">
    <Title>Workload Relation</Title>
    <Metrics items={[
      ['Pod', activeCase.counts.pods, 'blue'], ['Containers', activeCase.counts.containers, 'amber'],
      ['Processes', activeCase.counts.processes, 'purple']
    ]}/>
    <div className="work-grid">
      <section className="panel graph-panel" aria-busy={loading}>
        <PanelHead title="Workload Explorer" sub={workloadContext}
          end={<NodeFilter language="en" nodes={activeCase.nodes} selected={node} onChange={value => go('workload', { node: value })}/>}/>
        <QueryState query={{ ...workloads, data, error: workloadError }} language="en">{data => {
          if (!data.items.length) return <Empty>No workload records found.</Empty>;
          return <RelationshipGraph podList={href('pods', { view: 'records', node })} processList={processList} relations={relations} containerCount={pod?.containers.length ?? 0}
              podCount={new Set(data.items.flatMap(item => item.pod_uid ? [item.pod_uid] : [])).size}
              selectionStep={container && (containerId || processRequested) ? 'processes' : pod && podId ? 'containers' : 'pods'}
              pods={data.items.map(item => {
                const title = podLabel(item);
                const sub = [item.namespace, item.node_name || 'Unknown node',
                  item.conflict_id && 'Observed on multiple nodes'].filter(Boolean).join(' / ');
                return {
                  id: item.id, title, sub, selected: item === pod,
                  withoutRelations: !item.containers.length && !item.processes_unattributed.length,
                  tooltip: [title, sub, item.pod_uid && 'Pod UID ' + item.pod_uid].filter(Boolean).join('\n'),
                  to: link({ pod: item.id, container: null, process_id: null })
                };
              })}
              containers={containers.map(item => {
                const title = item.container_id ? item.container_name?.trim() || 'ID ' + shortContainerId(item.container_id) : 'Unknown container';
                const fullId = item.container_id && 'Container ID ' + item.container_id;
                return {
                  id: item.id, title, selected: item === container,
                  tooltip: [title, fullId, item.name_from_pod_inventory && 'From Pod observations'].filter(Boolean).join('\n'),
                  to: link({ pod: pod?.id, container: item.id, process_id: null })
                };
              })}
              processes={processes.map(item => ({
                id: item.id, title: item.comm, sub: processRuntime(item),
                selected: item.id === selectedProcess?.id, to: link({ pod: pod?.id, container: container?.id, process_id: item.id })
              }))}/>;
        }}</QueryState>
      </section>
      <section className="panel inspector" aria-busy={loading}>
        <PanelHead title={processRequested ? 'Process Details' : 'Pod Details'}/>
        {pod && !processRequested ? <PodDetails name={podLabel(pod)} uid={pod.pod_uid} node={pod.node_id} nodeName={pod.node_name} namespace={pod.namespace} multipleNodes={Boolean(pod.conflict_id)}/> :
          selectedProcess ? <ProcessDetails process={selectedProcess} container={container}/> :
          standaloneProcess ? <>
            <Empty>This process has no confirmed workload in the current scope.</Empty>
            <ProcessDetails process={standaloneProcess}/>
          </> : !previous && process.error ? <QueryState query={process} language="en">{() => null}</QueryState> :
            !workloadError && (!loading || previous) && <Empty>{processRequested ?
              'This process was not found in the selected workload.' : conflictingLink ?
                'This Pod was observed running on multiple nodes. Select a Pod entry for the node you want to inspect.' : podId && !pod ?
                'The selected Pod was not found in the current node scope.' : 'No Pod to display.'}</Empty>}
      </section>
    </div>
  </div>;
}
