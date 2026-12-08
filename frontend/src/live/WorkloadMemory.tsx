import { BackLink, Facts, Metrics, Title, go, href } from '../ui';
import { QueryState, shown, useApi, usePage } from './api';
import { FieldProofs, MemoryLocations, MemoryRecords, memoryPageSize, observation, sameCase } from './MemoryEvidence';
import type { CaseSummary, MemoryOverview, MemoryPage, Process, ResourceEvidence, RouteParams, StackEvidence, ThreadEvidence, UrlParams } from './contracts';

const tabs = [
  ['resources', '열린 FD'], ['execution', '스레드'], ['stacks', 'Go 스택']
] as const;
const resources: Record<string, string> = { eventfd_ctx: '이벤트 카운터', pipe_inode_info: '파이프', eventpoll: '이벤트 대기 목록' };
const memberLabels: Record<string, string> = {
  head: '쓰기 위치', tail: '읽기 위치', readers: '읽기 프로세스 수', writers: '쓰기 프로세스 수',
  count: '카운터', id: '이벤트 ID', flags: '플래그', ring_size: '버퍼 슬롯 수', max_usage: '최대 사용 슬롯', files: '파일 수'
};

function resourceName(row: ResourceEvidence) {
  return row.target_type ? resources[row.target_type] || row.target_type : row.path || '파일';
}

function ResourceDetail({ row }: { row: ResourceEvidence }) {
  const state = row.fields.filter(field => field.type === row.target_type && field.value != null);
  return <>
    <div className="memory-detail-title"><h3>FD {row.fd} <span>{resourceName(row)}</span></h3><small>{observation(row.status)}</small></div>
    <div className="memory-provenance">{row.comm} · PID {row.host_pid} · {row.node_name}</div>
    <div className="memory-section">
      <h3>이 FD에 연결된 Go 객체 <span>{row.go_object_count}개</span></h3>
      {row.go_objects.length ? <ul className="memory-objects">{row.go_objects.map(object =>
        <li key={object.object_id}><b>{object.type_name || '자료형 미확인'}</b>
          <MemoryLocations locations={[["Go 객체", object.address]]}/>
        </li>)}</ul> : <p className="memory-note">참조하는 Go 객체가 확인되지 않았습니다.</p>}
      {row.go_objects.length < row.go_object_count && <small>전체 {row.go_object_count}개 중 {row.go_objects.length}개 표시</small>}
    </div>
    <section className="memory-section">
      <h3>커널 자원 상태</h3>
      <Facts items={[
        ...(row.path ? [['파일 경로', row.path] as const] : []),
        ...(row.f_op_symbol ? [['파일 연산', row.f_op_symbol] as const] : []),
        ...(row.target_type ? [['자료형', row.target_type] as const] : []),
        ...state.filter(field => field.member in memberLabels).map(field => [memberLabels[field.member], shown(field.value), field.member] as const)
      ]}/>
      <MemoryLocations locations={[["파일", row.file_address], ["커널 자원", row.target_address]]}/>
    </section>
    <FieldProofs fields={row.fields}/>
  </>;
}

function ThreadDetail({ row, stackLink }: { row: ThreadEvidence; stackLink: (id: string) => string }) {
  return <>
    <div className="memory-detail-title"><h3>TID {row.tid}</h3><small>수집 시점 스레드</small></div>
    <Facts items={[
      ['실행 중 함수', row.functions.length ? row.functions.join(', ') : '확인된 함수 없음'],
      ['연결된 Go 스택', row.goroutines.length
        ? <div className="memory-stack-links">{row.goroutines.map(id => <a className="text-link" key={id} href={stackLink(id)}>고루틴 {id}</a>)}</div>
        : '확인된 스택 없음']
    ]}/>
    <MemoryLocations locations={[["명령어 (RIP)", row.instruction_address], ["스택 (RSP)", row.stack_address]]}/>
    <FieldProofs fields={row.fields}/>
  </>;
}

function StackDetail({ row }: { row: StackEvidence }) {
  return <>
    <div className="memory-detail-title"><h3>고루틴 {row.goroutine_id}</h3><small>{shown(row.status)}</small></div>
    <Facts items={[
      ['대기 이유', shown(row.wait_reason)], ['최상위 함수', shown(row.top_function)], ['저장된 프레임 수', shown(row.frame_count)]
    ]}/>
    <MemoryLocations locations={[["최상위 명령어 (PC)", row.top_pc], ["스택 시작", row.stack_low], ["스택 끝", row.stack_high]]}/>
    <section className="memory-section"><h3>저장된 호출 프레임</h3>
      {row.frames.length ? <><ol className="memory-frames">{row.frames.map((frame, i) =>
        <li key={i}><b>{frame.name || '함수 이름 미확인'}</b>{frame.status && <small>{observation(frame.status)}</small>}</li>)}</ol>
        <MemoryLocations locations={row.frames.map((frame, index) => [frame.name ? `${index + 1}. ${frame.name}` : `프레임 ${index + 1}`, frame.address])}/>
        {row.frames_status === 'partial' && <small>앞의 {row.frames.length}개 프레임을 표시합니다.</small>}</>
        : <p className="memory-note">{row.frame_count ? '프레임 요약만 저장됨' : '조회된 호출 프레임이 없습니다.'}</p>}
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
  const base = { ...params, process_id: process.id };
  const context = [process.namespace, process.pod_name || process.pod_uid, process.comm + ' · PID ' + process.host_pid, process.node_name].filter(Boolean).join(' / ');
  const tabLink = (tab: string, more: RouteParams = {}) => href('workload', {
    ...base, evidence: tab, memory_page: null, memory_row: null, fd: null, goroutine_id: null, ...more
  });
  const switchPage = (next: number) => go('workload', { ...base, memory_page: next, memory_row: null });
  const rowLink = (key: string) => href('workload', { ...base, memory_row: key });
  const shared = { activeCase, page, changePage: switchPage, sub: process.comm + ' · PID ' + process.host_pid, selectedId: params.memory_row };
  const scopeKey = JSON.stringify([process.id, mode, params.fd, params.goroutine_id]);
  const knownCounts = overview.data?.status !== 'unavailable' && overview.data && sameCase(overview.data, activeCase) ? overview.data.counts : undefined;
  const fdKey = (row: ResourceEvidence) => String(row.fd_row_id ?? [row.input_id, row.fd, row.file_address, row.target_address].join('/'));
  const threadKey = (row: ThreadEvidence) => [row.input_id, row.note_id, row.tid].join('/');
  const back = href('workload', { ...base, evidence: null, memory_row: null, memory_page: null, fd: null, goroutine_id: null });
  return <div className="workload-screen live-screen memory-workload">
    <Title sub={context} end={<BackLink to={back}>워크로드 탐색</BackLink>}>프로세스 메모리 근거</Title>
    <QueryState query={overview}>{data => sameCase(data, activeCase) && data.status !== 'unavailable' && <Metrics items={[
      ['열린 FD', data.counts.resources.toLocaleString('ko-KR'), 'blue'], ['수집 스레드', data.counts.threads.toLocaleString('ko-KR'), 'purple'],
      ['패킷 필터', <a href={href('network', { ...scope, view: 'packet-filters' })} aria-label={'패킷 필터 ' + data.counts.filters + '건 보기'}>{data.counts.filters.toLocaleString('ko-KR')}</a>, 'amber']
    ]}/>}</QueryState>
    <nav className="tabs memory-tabs" role="tablist" aria-label="프로세스 메모리 근거 유형">{tabs.map(([key, label]) =>
      <a key={key} role="tab" href={tabLink(key)} className={key === mode ? 'active' : undefined} aria-selected={key === mode} aria-current={key === mode ? 'page' : undefined}>{label}</a>)}</nav>
    {mode === 'resources' ? <MemoryRecords<ResourceEvidence> {...shared} title="열린 FD와 커널 자원" detailTitle="FD · 커널 자원 상세" query={files}
      scopeKey={scopeKey} previewTotal={params.fd ? undefined : knownCounts?.resources} detailLabels={[]}
      controls={params.fd && <a className="btn" href={tabLink('resources')}>FD 전체</a>} preferred={row => Boolean(row.target_type && row.go_object_count)}
      empty="연결된 FD 근거가 없습니다." identify={fdKey} select={row => rowLink(fdKey(row))}
      columns={[
        { label: 'FD', cell: row => 'FD ' + row.fd }, { label: '커널 자원', cell: resourceName },
        { label: 'Go 객체', cell: row => row.go_object_count + '개' }, { label: '관측 상태', cell: row => observation(row.status) }
      ]} render={row => <ResourceDetail row={row}/>}/>
      : mode === 'execution' ? <MemoryRecords<ThreadEvidence> {...shared} title="수집 스레드" detailTitle="스레드 실행 위치" query={threads}
        scopeKey={scopeKey} previewTotal={knownCounts?.threads} detailLabels={['실행 중 함수', '연결된 Go 스택']}
        empty="저장된 스레드 레지스터가 없습니다." identify={threadKey} select={row => rowLink(threadKey(row))}
        columns={[
          { label: '스레드', cell: row => 'TID ' + row.tid }, { label: '실행 중 함수', cell: row => row.functions.join(', ') || '—' }
        ]} render={row => <ThreadDetail row={row} stackLink={id => tabLink('stacks', { goroutine_id: id })}/>}/>
        : <MemoryRecords<StackEvidence> {...shared} title="Go 고루틴" detailTitle="고루틴 호출 스택" query={stacks}
          scopeKey={scopeKey} previewTotal={params.goroutine_id ? undefined : knownCounts?.stacks} detailLabels={['대기 이유', '최상위 함수', '저장된 프레임 수']}
          controls={params.goroutine_id && <a className="btn" href={tabLink('stacks')}>고루틴 전체</a>}
          empty="복원된 Go 고루틴 스택이 없습니다." identify={row => row.goroutine_id} select={row => rowLink(row.goroutine_id)}
          columns={[
            { label: '고루틴', cell: row => '고루틴 ' + row.goroutine_id }, { label: '최상위 함수', cell: row => shown(row.top_function) },
            { label: '프레임', cell: row => shown(row.frame_count) }
          ]} render={row => <StackDetail row={row}/>}/>}
  </div>;
}
