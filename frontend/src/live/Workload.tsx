import { useLayoutEffect, useMemo, useRef } from 'react';
import RelationshipGraph, { PodDetails, WorkloadGraphSkeleton, processRuntime, type Relation } from '../WorkloadGraph';
import { Facts, Metrics, PanelHead, Title, Empty, Pending, go, href, type Fact } from '../ui';
import { SkeletonFacts, SkeletonLine } from '../Skeleton';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, shortContainerId, shown, type LiveScreenProps } from './api';
import type { Container, Page, Process, RouteParams, UrlParams, Workload as WorkloadRow } from './contracts';
import NodeFilter from './NodeFilter';

type ContainerChoice = Omit<Container, 'container_id'> & { container_id: string | null };

function containerChoices(pod?: WorkloadRow): ContainerChoice[] {
  return pod?.processes_unattributed.length
    ? [...pod.containers, { id: 'unattributed', container_id: null, processes: pod.processes_unattributed }]
    : pod?.containers ?? [];
}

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
  const name = (container ? container.container_name : p.container_name)?.trim();
  const nameSource = container?.name_from_pod_inventory ? 'From Pod observations' : undefined;
  const parent = p.parent_process;
  const facts: Fact[] = [
    ['Node', p.node_name],
    ['Runtime', processRuntime(p, true) ?? 'Unconfirmed'],
    ...(parent ? [['Parent process', `${parent.comm} (PID ${parent.pid})`] as const] : []),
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

export default function Workload({ params, activeCase, onPrepared }: LiveScreenProps) {
  const rawPod = podLinkParts(params.pod);
  const process = useApi<Process>(!params.pod && params.process_id
    ? '/processes/' + encodeURIComponent(params.process_id) : null);
  const fromProcess = process.data;
  const node = params.node || rawPod?.[0] || fromProcess?.node_id;
  const workloads = useApi<Page<WorkloadRow>>(process.loading || process.error ? null : '/workloads', {
    node, pod_uid: rawPod?.[1] || fromProcess?.pod_uid, limit: pageSize, offset: 0
  }, 0, true);
  const loading = process.loading || workloads.loading;
  const lastItems = useRef<readonly WorkloadRow[]>([]);
  useLayoutEffect(() => {
    if (workloads.data?.items.length) lastItems.current = workloads.data.items;
  }, [workloads.data]);

  const page = usePage(params);
  const preparing = useScreenPreparation(onPrepared, process, workloads);
  const { pod: podId, container: containerId, process_id: processId } = params;
  const data = workloads.data;
  const workloadError = workloads.error;
  const link = (changes: RouteParams) => href('workload', { ...params, node, process: null, ...changes });
  const items = data?.items || [];
  const pod = selectedPod(items, params, rawPod?.[1], fromProcess, page);
  const containers = containerChoices(pod);
  const conflictingLink = !pod && podId && items.some(item => item.conflict_id === podId);
  const processRequested = Boolean(processId || params.process);
  const matchesProcess = (item: Process) => item.id === processId || Boolean(params.process && item.process_key === params.process);
  const matchesContainer = (item: ContainerChoice) => item.id === containerId || item.container_id === containerId ||
    (containerId === '__unattributed__' && !item.container_id);
  const container = containerId
    ? containers.find(matchesContainer)
    : processRequested ? containers.find(item => item.processes.some(matchesProcess)) : containers[0];
  const processes = container?.processes || [];
  const processList = container && pod?.node_id
    ? href('processes', { node: pod.node_id, pod: pod.pod_uid, container_id: container.container_id, workload_scope: true })
    : href('processes', { node, pod: pod?.pod_uid });
  const selectedProcess = processRequested ? processes.find(matchesProcess) : undefined;
  const previewItems = loading
    ? ((workloads.firstPage as readonly WorkloadRow[] | undefined) ?? lastItems.current)
      .filter(item => !node || item.node_id === node)
    : [];
  const previewPod = selectedPod(previewItems, params, rawPod?.[1], fromProcess, page);
  const previewContainers = containerChoices(previewPod);
  const previewContainer = containerId ? previewContainers.find(matchesContainer)
    : processRequested ? previewContainers.find(item => item.processes.some(matchesProcess)) : previewContainers[0];
  const previewProcesses = previewContainer?.processes;
  const previewProcess = processRequested
    ? previewProcesses?.find(matchesProcess) ?? (!podId && !containerId ? fromProcess : undefined)
    : undefined;
  const unscoped = !node && !podId && !containerId && !processRequested && page === 1;
  const pendingPodCount = previewPod ? (podId || fromProcess ? 1 : previewItems.length)
    : unscoped ? activeCase.counts.pods : 0;
  const pendingStep = previewContainer && (containerId || processRequested) ? 'processes'
    : previewPod && podId ? 'containers' : 'pods';
  const showWorkloadSkeleton = loading && pendingPodCount > 0;
  const showInspectorSkeleton = loading && Boolean(processRequested ? previewProcess : previewPod?.pod_uid || pendingPodCount);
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
        <QueryState query={workloads} language="en" fallback={showWorkloadSkeleton ?
          <WorkloadGraphSkeleton counts={{ pods: pendingPodCount, containers: previewContainers.length, processes: previewProcesses?.length ?? 0 }}
            step={pendingStep}/> : loading ? <Pending label="Loading workloads"/> : null}>{data => {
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
              processes={processes.map(item => {
                const exited = item.lifecycle === 'exited_slab';
                const runtime = processRuntime(item);
                return {
                  id: item.id, title: item.comm, sub: exited ? [runtime, 'Exited'].filter(Boolean).join(' / ') : runtime,
                  exited, selected: item.id === selectedProcess?.id,
                  to: link({ pod: pod?.id, container: container?.id, process_id: item.id })
                };
              }).sort((a, b) => Number(a.exited) - Number(b.exited))}/>;
        }}</QueryState>
      </section>
      <section className="panel inspector" aria-busy={loading}>
        <PanelHead title={processRequested ? 'Process Details' : 'Pod Details'}/>
        {pod && !processRequested ? <PodDetails name={podLabel(pod)} uid={pod.pod_uid} node={pod.node_id} nodeName={pod.node_name} namespace={pod.namespace} multipleNodes={Boolean(pod.conflict_id)}/> :
          selectedProcess ? <ProcessDetails process={selectedProcess} container={container}/> :
          standaloneProcess ? <>
            <Empty>This process has no confirmed workload in the current scope.</Empty>
            <ProcessDetails process={standaloneProcess}/>
          </> : process.error ? <QueryState query={process} language="en">{() => null}</QueryState> :
            showInspectorSkeleton ? <div className="detail-body">
              <Pending label="Loading workload details"/>
              <h3>{previewProcess?.comm ?? (previewPod ? podLabel(previewPod) : <SkeletonLine size="medium"/>)}</h3>
              <SkeletonFacts labels={processRequested ? ['Node', 'Runtime', 'Pod', 'Container'] : ['Node', 'Namespace', 'Pod UID']}/>
            </div> :
            !workloadError && !loading && <Empty>{processRequested ?
              'This process was not found in the selected workload.' : conflictingLink ?
                'This Pod was observed running on multiple nodes. Select a Pod entry for the node you want to inspect.' : podId && !pod ?
                'The selected Pod was not found in the current node scope.' : 'No Pod to display.'}</Empty>}
      </section>
    </div>
  </div>;
}
