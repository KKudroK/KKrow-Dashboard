import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { SkeletonLine, SkeletonText } from '../Skeleton';
import { Facts, Metrics, Title, go, href } from '../ui';
import { QueryState, shown, useApi, usePage } from './api';
import { FieldProofs, MemoryLocations, MemoryRecords, memoryPageSize, observation, sameCase } from './MemoryEvidence';
import HelpTip from './HelpTip';
import type { CaseSummary, MemoryOverview, MemoryPage, Process, ResourceEvidence, RouteParams, StackEvidence, ThreadEvidence, UrlParams } from './contracts';

const tabs = [
  ['resources', 'Open FDs'], ['execution', 'Threads'], ['stacks', 'Go stacks']
] as const;
const resources: Record<string, string> = { eventfd_ctx: 'Event counter', pipe_inode_info: 'Pipe', eventpoll: 'Event polling' };
const memberLabels: Record<string, string> = {
  head: 'Write position', tail: 'Read position', readers: 'Reader count', writers: 'Writer count',
  count: 'Counter', id: 'Event ID', flags: 'Flags', ring_size: 'Buffer slots', max_usage: 'Maximum buffer slots', files: 'File count'
};

function resourceName(row: ResourceEvidence) {
  return row.target_type ? resources[row.target_type] || row.target_type : row.path || 'File';
}

function ResourceDetail({ row, loading = false }: { row: ResourceEvidence; loading?: boolean }) {
  const text = (value: ReactNode) => loading ? <SkeletonText>{value}</SkeletonText> : value;
  const state = row.fields.filter(field => field.type === row.target_type && field.value != null);
  return <>
    <div className="memory-detail-title"><h3>{text('FD ' + row.fd)} <span>{text(resourceName(row))}</span></h3><small>{text(observation(row.status, true))}</small></div>
    <div className="memory-provenance">{text(`${row.comm} / PID ${row.host_pid} / ${row.node_name}`)}</div>
    <div className="memory-section">
      <h3>Linked Go objects <span>{text(row.go_object_count)}</span></h3>
      {row.go_objects.length ? <ul className="memory-objects">{row.go_objects.map(object =>
        <li key={object.object_id}><b>{text(object.type_name || 'Unknown type')}</b>
          <MemoryLocations english locations={[["Go objects", object.address]]}/>
        </li>)}</ul> : <p className="memory-note">No linked Go objects identified.</p>}
      {row.go_objects.length < row.go_object_count && <small>Showing {row.go_objects.length} of {row.go_object_count} objects</small>}
    </div>
    <section className="memory-section">
      <h3>Kernel resource state</h3>
      <Facts items={[
        ...(row.path ? [['File path', text(row.path)] as const] : []),
        ...(row.f_op_symbol ? [['File operations', text(row.f_op_symbol)] as const] : []),
        ...(row.target_type ? [['Type', text(row.target_type)] as const] : []),
        ...state.filter(field => field.member in memberLabels).map(field => [memberLabels[field.member], text(shown(field.value)), field.member] as const)
      ]}/>
      <MemoryLocations english locations={[["File", row.file_address], ["Kernel resource", row.target_address]]}/>
    </section>
    <FieldProofs english fields={row.fields} loading={loading}/>
  </>;
}

function ThreadDetail({ row, stackLink, loading = false }: { row: ThreadEvidence; stackLink: (id: string) => string; loading?: boolean }) {
  const text = (value: ReactNode) => loading ? <SkeletonText>{value}</SkeletonText> : value;
  return <>
    <div className="memory-detail-title"><h3>{text('TID ' + row.tid)}</h3><small>Captured thread</small></div>
    <Facts items={[
      ['Executing functions', text(row.functions.length ? row.functions.join(', ') : 'No functions identified')],
      ['Linked Go stacks', row.goroutines.length
        ? <div className="memory-stack-links">{row.goroutines.map(id => <a className="btn" key={id} href={stackLink(id)}>{text('Goroutine ' + id)}</a>)}</div>
        : 'No linked stacks']
    ]}/>
    <MemoryLocations english locations={[["Instruction pointer (RIP)", row.instruction_address], ["Stack pointer (RSP)", row.stack_address]]}/>
    <FieldProofs english fields={row.fields} loading={loading}/>
  </>;
}

function StackDetail({ row, loading = false }: { row: StackEvidence; loading?: boolean }) {
  const text = (value: ReactNode) => loading ? <SkeletonText>{value}</SkeletonText> : value;
  return <>
    <div className="memory-detail-title"><h3>{text('Goroutine ' + row.goroutine_id)}</h3><small>{text(shown(row.status))}</small></div>
    <Facts items={[
      ['Wait reason', text(shown(row.wait_reason))], ['Top function', text(shown(row.top_function))], ['Recorded frame count', text(shown(row.frame_count))]
    ]}/>
    <MemoryLocations english locations={[["Top instruction (PC)", row.top_pc], ["Stack start", row.stack_low], ["Stack end", row.stack_high]]}/>
    <section className="memory-section"><h3>Recorded stack frames</h3>
      {row.frames.length ? <><ol className="memory-frames">{row.frames.map((frame, i) =>
        <li key={i}><b>{text(frame.name || 'Unknown function')}</b>{frame.status && <small>{text(observation(frame.status, true))}</small>}</li>)}</ol>
        <MemoryLocations english locations={row.frames.map((frame, index) => [frame.name ? `${index + 1}. ${frame.name}` : `Frame ${index + 1}`, frame.address])}/>
        {row.frames_status === 'partial' && <small>Showing the first {row.frames.length} frames.</small>}</>
        : <p className="memory-note">{row.frame_count ? 'Only the frame summary was recorded' : 'No stack frames recorded.'}</p>}
    </section>
  </>;
}

export default function WorkloadMemory({ process, params, activeCase }: {
  process: Process; params: UrlParams; activeCase: CaseSummary;
}) {
  const mode = tabs.find(([key]) => key === params.evidence)?.[0] || 'resources';
  const page = usePage({ page: params.memory_page });
  const scope = { process_id: process.id, node: process.node_id, pod_uid: process.pod_uid };
  const request = { ...scope, limit: memoryPageSize, offset: (page - 1) * memoryPageSize };
  const overview = useApi<MemoryOverview>('/memory/overview', scope);
  const files = useApi<MemoryPage<ResourceEvidence>>(mode === 'resources' ? '/memory/resources' : null, { ...request, fd: params.fd });
  const threads = useApi<MemoryPage<ThreadEvidence>>(mode === 'execution' ? '/memory/threads' : null, request);
  const stacks = useApi<MemoryPage<StackEvidence>>(mode === 'stacks' ? '/memory/stacks' : null, { ...request, goroutine_id: params.goroutine_id });
  const filePreview = useApi<MemoryPage<ResourceEvidence>>(files.loading ? '/memory/resources' : null, { ...request, fd: params.fd, limit: 1 });
  const threadPreview = useApi<MemoryPage<ThreadEvidence>>(threads.loading ? '/memory/threads' : null, { ...request, limit: 1 });
  const stackPreview = useApi<MemoryPage<StackEvidence>>(stacks.loading ? '/memory/stacks' : null, { ...request, goroutine_id: params.goroutine_id, limit: 1 });
  const base = { ...params, process_id: process.id };
  const context = [process.namespace, process.pod_name || process.pod_uid, process.comm + ' / PID ' + process.host_pid, process.node_name].filter(Boolean).join(' / ');
  const tabLink = (tab: string, more: RouteParams = {}) => href('workload', {
    ...base, evidence: tab, memory_page: null, memory_row: null, fd: null, goroutine_id: null, ...more
  });
  const switchPage = (next: number) => go('workload', { ...base, memory_page: next, memory_row: null });
  const rowLink = (key: string) => href('workload', { ...base, memory_row: key });
  const shared = { english: true, showSource: false, activeCase, page, changePage: switchPage, sub: process.comm + ' / PID ' + process.host_pid, selectedId: params.memory_row };
  const scopeKey = JSON.stringify([process.id, mode, params.fd, params.goroutine_id]);
  const knownCounts = overview.data?.status !== 'unavailable' && overview.data && sameCase(overview.data, activeCase) ? overview.data.counts : undefined;
  const hasPreview = [files.data, threads.data, stacks.data, filePreview.data, threadPreview.data, stackPreview.data]
    .some(data => data && sameCase(data, activeCase) && data.status !== 'unavailable' && data.total > 0);
  const fdKey = (row: ResourceEvidence) => String(row.fd_row_id ?? [row.input_id, row.fd, row.file_address, row.target_address].join('/'));
  const threadKey = (row: ThreadEvidence) => [row.input_id, row.note_id, row.tid].join('/');
  const back = href('workload', { ...base, evidence: null, memory_row: null, memory_page: null, fd: null, goroutine_id: null });
  const tabBar = <nav className="tabs network-tabs" role="tablist" aria-label="Process memory evidence types">{tabs.map(([key, label]) =>
    <a key={key} role="tab" href={tabLink(key)} className={key === mode ? 'active' : undefined} aria-selected={key === mode} aria-current={key === mode ? 'page' : undefined}>{label}</a>)}</nav>;
  return <div className="network-screen live-screen memory-workload" lang="en">
    <Title sub={context} start={<a className="btn network-statistics-back" href={back} aria-label="Back to Workload Explorer" title="Back to Workload Explorer">
      <ArrowLeft size={18} aria-hidden="true"/>
    </a>} end={tabBar}>Process Memory Evidence <HelpTip lang="ko" text={
      '선택한 프로세스가 열어 둔 자원과 실행 흔적을 확인하는 화면입니다. 왼쪽 항목을 누르면 오른쪽에 상세 근거가 나옵니다.\n\n' +
      'Open FDs: 열린 파일과 연결된 커널 자원\n' +
      'Threads: 덤프에 남은 스레드 실행 위치\n' +
      'Go stacks: Go 함수 호출 흐름과 대기 상태\n\n' +
      'Memory locations와 Fields and raw bytes를 펼치면 주소와 원본 바이트를 확인할 수 있습니다.'
    }/></Title>
    <div className="network-body">
    <QueryState language="en" query={overview} fallback={hasPreview && <Metrics items={[
      ['Open FDs', <SkeletonLine/>], ['Captured threads', <SkeletonLine/>], ['Packet filters', <SkeletonLine/>]
    ]}/>}>{data => sameCase(data, activeCase) && data.status !== 'unavailable' && <Metrics items={[
      ['Open FDs', data.counts.resources.toLocaleString('en-US')], ['Captured threads', data.counts.threads.toLocaleString('en-US')],
      ['Packet filters', <a href={href('network', { ...scope, view: 'packet-filters' })} aria-label={'Packet filters ' + data.counts.filters + ' records'}>{data.counts.filters.toLocaleString('en-US')}</a>]
    ]}/>}</QueryState>
    {mode === 'resources' ? <MemoryRecords<ResourceEvidence> {...shared} title="Open FDs and kernel resources" detailTitle="FD and kernel resource details" query={files} preview={filePreview.data}
      scopeKey={scopeKey} previewTotal={params.fd ? undefined : knownCounts?.resources} detailLabels={[]}
      controls={params.fd && <a className="btn" href={tabLink('resources')}>All FDs</a>} preferred={row => Boolean(row.target_type && row.go_object_count)}
      empty="No linked FD evidence recorded." identify={fdKey} select={row => rowLink(fdKey(row))}
      columns={[
        { label: 'FD', cell: row => 'FD ' + row.fd }, { label: 'Kernel resource', cell: resourceName },
        { label: 'Go objects', cell: row => row.go_object_count }, { label: 'Observation state', cell: row => observation(row.status, true) }
      ]} render={(row, loading) => <ResourceDetail row={row} loading={loading}/>}/>
      : mode === 'execution' ? <MemoryRecords<ThreadEvidence> {...shared} title="Captured threads" detailTitle="Thread execution locations" query={threads} preview={threadPreview.data}
        scopeKey={scopeKey} previewTotal={knownCounts?.threads} detailLabels={['Executing functions', 'Linked Go stacks']}
        empty="No thread registers recorded." identify={threadKey} select={row => rowLink(threadKey(row))}
        columns={[
          { label: 'Threads', cell: row => 'TID ' + row.tid }, { label: 'Executing functions', cell: row => row.functions.join(', ') || 'N/A' }
        ]} render={(row, loading) => <ThreadDetail row={row} loading={loading} stackLink={id => tabLink('stacks', { goroutine_id: id })}/>}/>
        : <MemoryRecords<StackEvidence> {...shared} title="Go goroutines" detailTitle="Goroutine call stack" query={stacks} preview={stackPreview.data}
          scopeKey={scopeKey} previewTotal={params.goroutine_id ? undefined : knownCounts?.stacks} detailLabels={['Wait reason', 'Top function', 'Recorded frame count']}
          controls={params.goroutine_id && <a className="btn" href={tabLink('stacks')}>All goroutines</a>}
          empty="No recovered Go stacks." identify={row => row.goroutine_id} select={row => rowLink(row.goroutine_id)}
          columns={[
            { label: 'Goroutine', cell: row => 'Goroutine ' + row.goroutine_id }, { label: 'Top function', cell: row => shown(row.top_function) },
            { label: 'Frame', cell: row => shown(row.frame_count) }
          ]} render={(row, loading) => <StackDetail row={row} loading={loading}/>}/>}
    </div>
  </div>;
}
