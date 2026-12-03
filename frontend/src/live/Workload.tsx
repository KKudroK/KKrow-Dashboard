import React from 'react';
import RelationshipGraph, { type Relation } from '../WorkloadGraph';
import { Facts, Metrics, PanelHead, Title, Empty, go, href, type Fact } from '../ui';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, shortContainerId, shown, type LiveScreenProps } from './api';
import type { Container, Page, Process, RouteParams, Workload as WorkloadRow } from './contracts';
import NodeFilter from './NodeFilter';
import '../Workload.css';

const unconfirmedContainerLabel = '컨테이너 소속 미확인';

type ContainerChoice = Omit<Container, 'container_id'> & { container_id: string | null };

function podLabel(pod: WorkloadRow) {
  const name = pod.pod_name?.trim();
  const uid = pod.pod_uid;
  if (name) return name;
  if (!uid) return 'Pod 소속 미확인';
  return uid.length > 8 ? 'Pod UID ' + uid.slice(0, 8) + '…' : 'Pod UID ' + uid;
}

function containerLabel(container: ContainerChoice) {
  if (!container.container_id) return unconfirmedContainerLabel;
  return container.container_name?.trim() || 'ID ' + shortContainerId(container.container_id);
}

function containerSubtext(container: ContainerChoice) {
  if (!container.container_id) return '프로세스 ' + container.processes.length + '개';
  if (container.container_name?.trim()) return 'ID ' + shortContainerId(container.container_id);
  const processNames = new Set(container.processes.map(process => process.comm).filter(Boolean));
  return processNames.size ? '프로세스 ' + [...processNames].join(', ') : undefined;
}

function processRuntime(process: Process, includeVersion = false) {
  const rawFamily = process.runtime_family?.trim() || process.runtime?.trim();
  const family = rawFamily === 'go' ? 'Go' : rawFamily === 'rust' ? 'Rust' :
    rawFamily === 'native' ? 'Native' : rawFamily;
  const version = includeVersion ? process.runtime_version?.trim() : null;
  const shownVersion = family === 'Go' ? version?.replace(/^go(?=\d)/i, '') : version;
  return [family, shownVersion].filter(Boolean).join(' ') || null;
}

function IdentityValue({ name, label, value }: { name: string; label: string; value: string | null }) {
  return <span className="workload-identity">{name}{value && <small>{label} {value}</small>}</span>;
}

function ProcessDetails({ process: p }: { process: Process }) {
  const runtime = processRuntime(p, true);
  const facts: Fact[] = [
    ['노드', p.node_name],
    ['런타임', runtime || '미확인'],
    p.pod_name ? ['Pod', <IdentityValue name={p.pod_name} label="UID" value={p.pod_uid}/>] : ['Pod UID', shown(p.pod_uid)],
    p.container_name ? ['컨테이너', <IdentityValue name={p.container_name} label="ID" value={p.container_id}/>] : ['컨테이너 ID', p.container_id || '미확인']
  ];
  return <div className="detail-body" role="region" aria-label="선택한 프로세스 정보" tabIndex={0}>
    <h3>{p.comm}</h3><p className="muted">PID {p.host_pid}</p>
    <Facts items={facts}/>
    <div className="bottom-actions" role="group" aria-label="프로세스 관련 화면">
      <a className="btn primary" href={href('network', { node: p.node_id, pid: p.host_pid })}>Network 열기</a>
      {p.target_id && (p.cfg_units ?? 0) > 0 && <a className="btn" href={href('cfg', { target_id: p.target_id, process_id: p.id })}>함수 흐름 보기</a>}
    </div>
  </div>;
}

export default function Workload({ params, activeCase, onPrepared }: LiveScreenProps) {
  const page = usePage(params);
  const { pod: podId, container: containerId, process_id: processId } = params;
  let rawPod: [string, string] | undefined;
  if (podId?.startsWith('[')) {
    try {
      const pair = JSON.parse(podId);
      if (Array.isArray(pair) && pair.length === 2 && pair.every(id => typeof id === 'string')) rawPod = [pair[0], pair[1]];
    } catch { /* Fall through to the ordinary missing-selection state. */ }
  }
  const process = useApi<Process>(!podId && processId ? '/processes/' + encodeURIComponent(processId) : null);
  const fromProcess = process.data;
  const node = params.node || rawPod?.[0] || fromProcess?.node_id;
  const workloads = useApi<Page<WorkloadRow>>('/workloads', { node, pod_uid: rawPod?.[1] || fromProcess?.pod_uid, limit: pageSize, offset: 0 }, 0, true);
  if (useScreenPreparation(onPrepared, process, workloads)) return null;
  const link = (changes: RouteParams) => href('workload', { ...params, process: null, ...changes });
  const items = workloads.data?.items || [];
  const pod = podId ? items.find(item => (rawPod && item.pod_uid === rawPod[1]) || item.id === podId || item.observation_ids?.includes(podId)) :
    fromProcess ? items.find(item => item.pod_uid === fromProcess.pod_uid && item.node_id === fromProcess.node_id) :
    !processId ? (page > 1 ? items[(page - 1) * pageSize] : undefined) ||
      items.find(item => item.pod_uid && item.containers.length > 0) || items[0] : undefined;
  const containers: ContainerChoice[] = pod ? [
    ...pod.containers,
    ...(pod.processes_unattributed.length > 0 ?
      [{ id: 'unattributed', container_id: null, processes: pod.processes_unattributed }] : [])
  ] : [];
  const container = containerId ? containers.find(item => item.id === containerId || item.container_id === containerId || (containerId === "__unattributed__" && !item.container_id)) :
    (processId || params.process) ? containers.find(item => item.processes.some(p => p.id === processId || !!params.process && p.process_key === params.process)) : containers[0];
  const processes = container?.processes || [];
  const selectedProcess = (processId || params.process) ? processes.find(item => item.id === processId || !!params.process && item.process_key === params.process) : processes[0];
  const standaloneProcess = !selectedProcess && !podId && !containerId && !params.node && workloads.data
    ? fromProcess : undefined;
  const workloadContext = pod ? (pod.node_name || '노드 소속 미확인') + ' / namespace: ' + (pod.namespace || '미확인') :
    activeCase.nodes.find(item => item.id === node)?.name;
  const relations: Relation[] = [];
  if (pod?.pod_uid) {
    relations.push(...pod.containers.map((item): Relation => ({ from: pod.id, to: item.id, tone: 'amber' })));
  }
  if (container?.container_id) {
    relations.push(...processes.map((item): Relation => ({ from: container.id, to: item.id, tone: 'purple' })));
  }
  return <div className="workload-screen live-screen">
    <Title>Workload Relation</Title>
    <Metrics items={[
      ['전체 Pod', activeCase.counts.pods, 'blue'], ['컨테이너', activeCase.counts.containers, 'amber'],
      ['프로세스', activeCase.counts.processes, 'purple']
    ]}/>
    <div className="work-grid">
      <section className="panel graph-panel">
        <PanelHead title="워크로드 탐색" sub={workloadContext}
          end={<NodeFilter nodes={activeCase.nodes} selected={node} onChange={value => go('workload', { node: value })}/>}/>
        <QueryState query={workloads}>{data => {
          if (!data.items.length) return <Empty>저장된 워크로드가 없습니다.</Empty>;
          return <>
            <RelationshipGraph podList={href('pods',{view:'records',node})} processList={href('processes',{node})} relations={relations} containerCount={pod?.containers.length ?? 0}
              podCount={data.items.filter(item => item.pod_uid).length}
              pods={data.items.map(item => {
                const title = podLabel(item);
                const sub = [item.namespace, item.node_name || '노드 소속 미확인'].filter(Boolean).join(' / ');
                return {
                  id: item.id, title, sub, selected: item === pod,
                  withoutRelations: !item.containers.length && !item.processes_unattributed.length,
                  tooltip: [title, sub, item.pod_uid && 'Pod UID ' + item.pod_uid].filter(Boolean).join('\n'),
                  to: link({ pod: item.id, container: null, process_id: null })
                };
              })}
              containers={containers.map(item => {
                const title = containerLabel(item);
                const sub = containerSubtext(item);
                const fullId = item.container_id && '컨테이너 ID ' + item.container_id;
                return {
                  id: item.id, title, sub, selected: item === container,
                  tooltip: [item.container_name || fullId || title, item.container_name ? fullId : sub].filter(Boolean).join('\n'),
                   to: link({ pod: pod?.id, container: item.id, process_id: null })
                };
              })}
              processes={processes.map(item => ({
                id: item.id, title: item.comm,
                sub: 'PID ' + item.host_pid + ' / ' + (processRuntime(item) || '런타임 미확인'),
                tooltip: [item.comm, 'PID ' + item.host_pid,
                  '런타임: ' + (processRuntime(item, true) || '미확인')].join('\n'),
                selected: item.id === selectedProcess?.id, to: link({ pod: pod?.id, container: container?.id, process_id: item.id })
              }))}/>
          </>;
        }}</QueryState>
      </section>
      <section className="panel inspector">
        <PanelHead title="프로세스 상세"/>
        {selectedProcess ? <ProcessDetails process={selectedProcess}/> :
          standaloneProcess ? <>
            <Empty>현재 워크로드 범위에서 이 프로세스의 소속을 확인할 수 없습니다.</Empty>
            <ProcessDetails process={standaloneProcess}/>
          </> : process.error ? <QueryState query={process}>{() => null}</QueryState> :
            !process.loading && !workloads.loading && !workloads.error && <Empty>{processId ?
              '선택한 워크로드에 해당 프로세스가 없습니다.' : podId && !pod ?
                '현재 노드 범위에서 선택한 Pod를 찾을 수 없습니다.' : '소속이 확인된 프로세스가 없습니다.'}</Empty>}
      </section>
    </div>
  </div>;
}
