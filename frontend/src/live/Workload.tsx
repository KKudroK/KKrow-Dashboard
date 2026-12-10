import { useLayoutEffect, useMemo, useRef } from 'react';
import RelationshipGraph, { PodDetails, WorkloadGraphSkeleton, processRuntime, type Relation } from '../WorkloadGraph';
import { Facts, Metrics, PanelHead, Title, Empty, Pending, go, href, type Fact } from '../ui';
import { SkeletonFacts, SkeletonLine } from '../Skeleton';
import { pageSize, usePage, useApi, QueryState, shortContainerId, shown, type LiveScreenProps } from './api';
import type { Container, Page, Process, RouteParams, UrlParams, Workload as WorkloadRow } from './contracts';
import NodeFilter from './NodeFilter';
import FilterMenu from './FilterMenu';
import HelpTip from './HelpTip';

type ContainerChoice = Omit<Container, 'container_id'> & { container_id: string | null };

const layerHelp = [
  '컨테이너에 낯선 프로그램이 추가됐는지 살펴보는 기능입니다.',
  '',
  'Lower: 이미지에 원래 들어 있던 프로그램입니다.',
  'Upper (▲): 컨테이너 실행 후 추가되거나 변경됐을 가능성이 있는 프로그램입니다.',
  'All layers: 분류되지 않은 프로그램까지 모두 보여줍니다. Upper에 해당하는 프로세스 카드 오른쪽에는 ▲가 표시됩니다.',
  '',
  'Upper에서 낯선 프로그램을 발견하면 네트워크 연결과 실행 흔적을 함께 확인해 보세요. 이 분류는 조사할 대상을 좁히는 단서입니다.',
].join('\n');

function workloadsInLayer(items: readonly WorkloadRow[], layer?: string, selection: UrlParams = {}) {
  if (!layer) return items;
  return items.flatMap(pod => {
    const selected = pod.id === selection.pod;
    const matches = (process: Process) => process.exec_layer === layer || selected &&
      (process.id === selection.process_id || process.process_key === selection.process);
    const containers = pod.containers.map(container => ({ ...container, processes: container.processes.filter(matches) }))
      .filter(container => container.processes.length > 0 || selected &&
        (container.id === selection.container || container.container_id === selection.container));
    const processes_unattributed = pod.processes_unattributed.filter(matches);
    return containers.length || processes_unattributed.length || selected
      ? [{ ...pod, containers, processes_unattributed }] : [];
  });
}

function containerChoices(pod?: WorkloadRow, selected?: string): ContainerChoice[] {
  return pod && (pod.processes_unattributed.length || selected === 'unattributed' || selected === '__unattributed__')
    ? [...pod.containers, { id: 'unattributed', container_id: null, processes: pod.processes_unattributed }]
    : pod?.containers ?? [];
}

function containerLabel(item: ContainerChoice) {
  return item.container_id ? item.container_name?.trim() || 'ID ' + shortContainerId(item.container_id) : 'Unknown container';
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

function ProcessDetails({ process: p, container, pending = false }: {
  process: Process; container?: ContainerChoice; pending?: boolean;
}) {
  const details = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!pending && window.matchMedia('(max-width: 736px)').matches) details.current?.focus();
  }, [p.id, pending]);
  const name = (container ? container.container_name : p.container_name)?.trim();
  const nameSource = container?.name_from_pod_inventory ? 'From Pod observations' : undefined;
  const parent = p.parent_process;
  const facts: Fact[] = [
    ['Node', shown(p.node_name || p.node_id)],
    ['Runtime', processRuntime(p, true) ?? 'Unconfirmed'],
    ...(parent ? [['Parent process', `${parent.comm} (PID ${parent.pid})`] as const] : []),
    p.pod_name ? ['Pod', <IdentityValue name={p.pod_name} label="UID" value={p.pod_uid}/>] : ['Pod UID', shown(p.pod_uid)],
    name ? ['Container', <IdentityValue name={name} label="ID" value={p.container_id} source={nameSource}/>] : ['Container ID', shown(p.container_id)]
  ];
  const canViewCfg = p.target_id && (p.cfg_units ?? 0) > 0;
  return <div ref={details} className="detail-body" role="region" aria-label="Selected process details"
    aria-busy={pending} tabIndex={pending ? undefined : 0}>
    {pending && <Pending label="Loading workload details"/>}
    <h3>{p.comm}</h3><p className="muted">PID {p.host_pid}</p>
    {pending ? <SkeletonFacts labels={facts.map(([label]) => label)}/> : <Facts items={facts}/>}
    <div className="bottom-actions" role="group" aria-label="Process actions">
      {pending ? <span className="btn primary" aria-hidden="true">Open Provenance</span>
        : <a className="btn primary" href={href('provenance', { node: p.node_id, pod_uid: p.pod_uid, process_id: p.id })}>Open Provenance</a>}
      {pending ? <span className="btn primary" aria-hidden="true">Open Network</span>
        : <a className="btn primary" href={href('network', { node: p.node_id, pid: p.host_pid })}>Open Network</a>}
      {canViewCfg && (pending ? <span className="btn" aria-hidden="true">View CFG</span>
        : <a className="btn" href={href('cfg', { target_id: p.target_id, process_id: p.id })}>View CFG</a>)}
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

function selectedPod(items: readonly WorkloadRow[], params: UrlParams, linkedUid: string | undefined, fromProcess: Process | undefined, page: number) {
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

export default function Workload({ params, activeCase }: LiveScreenProps) {
  const layer = params.exec_layer === 'overlay_lower' || params.exec_layer === 'overlay_upper' ? params.exec_layer : undefined;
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
  const { pod: podId, container: containerId, process_id: processId } = params;
  const data = workloads.data;
  const workloadError = workloads.error;
  const link = (changes: RouteParams) => href('workload', { ...params, node, process: null, ...changes });
  const retainedPodId = podId || fromProcess ? selectedPod(data?.items || [], params, rawPod?.[1], fromProcess, page)?.id : undefined;
  const items = useMemo(() => workloadsInLayer(data?.items || [], layer, { ...params, pod: retainedPodId ?? podId }),
    [data, layer, retainedPodId, podId, params]);
  const pod = selectedPod(items, params, rawPod?.[1], fromProcess, page);
  const containers = containerChoices(pod, containerId);
  const conflictingLink = !pod && podId && items.some(item => item.conflict_id === podId);
  const processRequested = Boolean(processId || params.process);
  const matchesProcess = (item: Process) => item.id === processId || Boolean(params.process && item.process_key === params.process);
  const matchesContainer = (item: ContainerChoice) => item.id === containerId || item.container_id === containerId ||
    (containerId === '__unattributed__' && !item.container_id);
  const selectContainer = (choices: ContainerChoice[]) => {
    if (containerId) return choices.find(matchesContainer);
    if (processRequested) return choices.find(item => item.processes.some(matchesProcess));
    return choices[0];
  };
  const container = selectContainer(containers);
  const processes = container?.processes || [];
  const processList = container && pod?.node_id
    ? href('processes', { node: pod.node_id, pod: pod.pod_uid, container_id: container.container_id, workload_scope: true })
    : href('processes', { node, pod: pod?.pod_uid });
  const selectedProcess = processRequested ? processes.find(matchesProcess) : undefined;
  const previewItems = workloadsInLayer(loading
    ? ((workloads.firstPage as readonly WorkloadRow[] | undefined) ?? lastItems.current)
      .filter(item => !node || item.node_id === node)
    : [], layer, { ...params, pod: retainedPodId ?? podId });
  const previewPod = selectedPod(previewItems, params, rawPod?.[1], fromProcess, page);
  const previewContainers = containerChoices(previewPod, containerId);
  const previewContainer = selectContainer(previewContainers);
  const previewProcesses = previewContainer?.processes;
  const previewProcess = processRequested
    ? previewProcesses?.find(matchesProcess) ?? (!podId && !containerId ? fromProcess : undefined)
    : undefined;
  const unscoped = !node && !layer && !podId && !containerId && !processRequested && page === 1;
  const pendingPodCount = previewPod ? (podId || fromProcess ? 1 : previewItems.length)
    : unscoped ? activeCase.counts.pods : 0;
  const pendingStep = previewContainer && (containerId || processRequested) ? 'processes'
    : previewPod && podId ? 'containers' : 'pods';
  const showWorkloadSkeleton = loading && pendingPodCount > 0;
  const showInspectorSkeleton = loading && Boolean(processRequested ? previewProcess
    : previewPod ? previewPod.pod_uid : pendingPodCount);
  const standaloneProcess = !selectedProcess && !podId && !containerId && !params.node && data && (!layer || fromProcess?.exec_layer === layer)
    ? fromProcess : undefined;
  const contextPod = pod ?? previewPod;
  const workloadContext = contextPod ? (contextPod.node_name || 'Unknown node') + ' / Namespace ' + (contextPod.namespace || 'Unknown') :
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
  return <div className="workload-screen live-screen">
    <Title>Workload Relation</Title>
    <Metrics items={[
      ['Pod', activeCase.counts.pods, 'blue'], ['Containers', activeCase.counts.containers, 'amber'],
      ['Processes', activeCase.counts.processes, 'purple']
    ]}/>
    <div className="work-grid">
      <section className="panel graph-panel" aria-busy={loading}>
        <PanelHead title="Workload Explorer" sub={workloadContext}
          end={<div className="live-actions">
            <NodeFilter language="en" nodes={activeCase.nodes} selected={node}
              onChange={value => go('workload', { node: value, exec_layer: layer })}/>
            <div className="live-filter-control">
              <span>Layer<HelpTip text={layerHelp} lang="ko" align="right"/></span>
              <FilterMenu language="en" name="Layer" hideLabel allLabel="All layers" selected={layer}
                options={[{ id: 'overlay_lower', name: 'Lower' }, { id: 'overlay_upper', name: 'Upper' }]}
                onChange={value => go('workload', {
                  ...params, node, pod: pod?.id ?? podId, container: container?.id ?? containerId,
                  process_id: selectedProcess?.id ?? processId, process: selectedProcess ? undefined : params.process,
                  exec_layer: value || undefined
                })}/>
            </div>
          </div>}/>
        <QueryState query={workloads} language="en" fallback={showWorkloadSkeleton ?
          <WorkloadGraphSkeleton counts={{ pods: pendingPodCount, containers: previewContainers.length, processes: previewProcesses?.length ?? 0 }}
            step={pendingStep} pod={previewPod && podLabel(previewPod)}
            container={previewContainer && containerLabel(previewContainer)}/> :
          loading ? <Pending label="Loading workloads"/> : null}>{() => {
          if (!items.length) return <Empty>No workload records found.</Empty>;
          return <RelationshipGraph podList={href('pods', { view: 'records', node })} processList={processList} relations={relations} containerCount={pod?.containers.length ?? 0}
              podCount={new Set(items.flatMap(item => item.pod_uid ? [item.pod_uid] : [])).size}
              selectionStep={container && (containerId || processRequested) ? 'processes' : pod && podId ? 'containers' : 'pods'}
              pods={items.map(item => {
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
                const title = containerLabel(item);
                const fullId = item.container_id && 'Container ID ' + item.container_id;
                return {
                  id: item.id, title, selected: item === container,
                  tooltip: [title, fullId, item.name_from_pod_inventory && 'From Pod observations'].filter(Boolean).join('\n'),
                  to: link({ pod: pod?.id, container: item.id, process_id: null })
                };
              })}
              processes={processes.map(item => {
                const exited = item.lifecycle === 'exited_slab';
                const upperLayer = item.exec_layer === 'overlay_upper';
                const runtime = processRuntime(item);
                return {
                  id: item.id, title: item.comm, sub: exited ? [runtime, 'Exited'].filter(Boolean).join(' / ') : runtime,
                  exited, upperLayer, selected: item.id === selectedProcess?.id,
                  tooltip: [item.comm, upperLayer && 'Upper layer'].filter(Boolean).join(' — '),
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
            showInspectorSkeleton && previewProcess ? <ProcessDetails process={previewProcess} container={previewContainer} pending/> :
            showInspectorSkeleton ? <div className="detail-body">
              <Pending label="Loading workload details"/>
              <h3>{previewPod ? podLabel(previewPod) : <SkeletonLine size="medium"/>}</h3>
              <SkeletonFacts labels={[previewPod?.conflict_id ? 'Observation Node' : 'Node', 'Namespace', 'Pod UID']}/>
              <div className="bottom-actions" aria-hidden="true">
                <span className="btn primary">Open Network</span>
              </div>
            </div> :
            !workloadError && !loading && <Empty>{processRequested ?
              'This process was not found in the selected workload.' : conflictingLink ?
                'This Pod was observed running on multiple nodes. Select a Pod entry for the node you want to inspect.' : podId && !pod ?
                'The selected Pod was not found in the current node scope.' : 'No Pod to display.'}</Empty>}
      </section>
    </div>
  </div>;
}
