import { useState } from 'react';
import { Boxes, Braces, ChevronRight, CircleDot, FileSearch, GitFork, Radio, ScanLine } from 'lucide-react';
import { BackLink, Empty, Facts, go, href, Pager, Title, type Fact } from '../ui';
import { QueryState, useApi, usePage, useScreenPreparation, type LiveScreenProps } from './api';
import type {
  CaseSummary, MemoryPage, ProvenanceCapture, RequestProvenance as Request, RequestProvenancePage, RouteParams, StackEvidence
} from './contracts';
import NodeFilter from './NodeFilter';
import { sameCase } from './MemoryEvidence';
import './RequestProvenance.css';

const requestPageSize = 16;
const states = {
  current: '수집 당시 처리 중',
  not_current: '이전 요청 흔적',
  unknown: '요청 상태 미확인'
};
const requestGroups = [
  ['current', '처리 중'],
  ['not_current', '이전 요청 흔적'],
  ['unknown', '상태 미확인']
] as const;
const panels = {
  owner: { name: '서버 파드·프로세스', icon: Boxes },
  request: { name: 'HTTP 요청', icon: Braces },
  task: { name: 'Go 작업', icon: GitFork },
  socket: { name: '커널 소켓', icon: Radio },
  peer: { name: '상대 파드', icon: Boxes }
};
type Panel = keyof typeof panels;

function original(value: string) {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

function value(text: string | number | null | undefined) {
  return text === null || text === undefined || text === '' ? '미확인' : original(String(text));
}

function address(text: string | null) {
  return text ? <code>{original(text)}</code> : '미확인';
}

function requestLabel(row: Request) {
  return [row.method, row.path].flatMap(part => part ? [original(part)] : []).join(' ') || '요청 경로 미확인';
}

function ownerLabel(row: Request) {
  return value(row.pod_name || row.pod_uid || row.comm);
}

function isWaiting(row: Request) {
  return /^_?G?waiting$/i.test(row.goroutine_status ?? '');
}

function Status({ state }: { state: Request['request_state'] }) {
  return <span className={'provenance-status provenance-' + state}><i aria-hidden="true"/>{states[state]}</span>;
}

const isBootClock = (time: string | null) => !!time && /^\d{1,20}$/.test(time);

function CaptureTime({ time }: { time: string | null }) {
  if (!time) return <span className="provenance-missing">시각 기록 없음</span>;
  if (!isBootClock(time)) return <code>{original(time)}</code>;
  const milliseconds = (BigInt(time) + 500_000n) / 1_000_000n;
  const seconds = String(milliseconds / 1_000n) + '.' + String(milliseconds % 1_000n).padStart(3, '0');
  return <><code>{seconds}초</code> <small>· 부팅 후</small></>;
}

function Capture({ label, capture }: { label: string; capture: ProvenanceCapture | null }) {
  return <div className="provenance-capture">
    <div className="provenance-capture-title"><ScanLine size={15} aria-hidden="true"/>{label}</div>
    {capture ? <>
      <dl><div><dt>시작</dt><dd><CaptureTime time={capture.started_at}/></dd></div>
        <div><dt>끝</dt><dd><CaptureTime time={capture.ended_at}/></dd></div></dl>
      <small className="provenance-input" title={original(capture.id)}>{original(capture.id)}</small>
      {(isBootClock(capture.started_at) || isBootClock(capture.ended_at)) && <details className="provenance-capture-raw">
        <summary>원래 시각 기록</summary>
        <dl>{isBootClock(capture.started_at) && <div><dt>시작</dt><dd><code>{capture.started_at}</code> ns</dd></div>}
          {isBootClock(capture.ended_at) && <div><dt>끝</dt><dd><code>{capture.ended_at}</code> ns</dd></div>}</dl>
      </details>}
    </> : <p className="provenance-missing">수집 입력 정보 없음</p>}
  </div>;
}

function GraphNode({ panel, label, sub, selected, select }: {
  panel: Panel; label: string; sub?: string; selected: Panel; select: (panel: Panel) => void;
}) {
  const { name, icon: Icon } = panels[panel];
  return <button type="button" className={'provenance-node provenance-node-' + panel}
    aria-pressed={selected === panel} onClick={() => select(panel)}>
    <span className="provenance-node-type"><Icon size={16} strokeWidth={1.8} aria-hidden="true"/>{name}</span>
    <strong>{label}</strong>{sub && <small>{sub}</small>}
  </button>;
}

function Connector({ kind, children }: {
  kind: 'ownership' | 'socket' | 'peer' | 'task'; children: string;
}) {
  return <div className={'provenance-connector provenance-connector-' + kind}><span>{children}</span></div>;
}

function Basis({ children }: { children: string | null }) {
  return <details className="provenance-basis">
    <summary>저장된 근거 문구</summary>
    <p>{children ? original(children) : '저장된 근거 문구 없음'}</p>
  </details>;
}

function Evidence({ row, panel, activeCase }: { row: Request; panel: Panel; activeCase: CaseSummary }) {
  const stack = useApi<MemoryPage<StackEvidence>>(
    panel === 'task' && activeCase.schema_version >= 11 && row.process_id && row.goid != null ? '/memory/stacks' : null,
    { node: row.node_id, process_id: row.process_id, goroutine_id: row.goid, limit: 1 }
  );
  const frames = stack.data && sameCase(stack.data, activeCase)
    ? stack.data.items.find(item => String(item.goroutine_id) === String(row.goid) && item.input_id === row.core?.id)?.frames
    : undefined;
  const refs = row.basis.stack_references.filter(ref => ref.goid === row.goid);
  const { name, icon: Icon } = panels[panel];
  let facts: Fact[];
  let basis: string | null | undefined;
  let source: string;
  switch (panel) {
    case 'owner':
      source = '수집 대상 · 파드 소속';
      facts = [['파드', value(row.pod_name)], ['파드 UID', value(row.pod_uid)],
        ['이름 공간', value(row.pod_namespace)], ['프로세스', value(row.comm)], ['PID', value(row.host_pid)],
        ['노드', value(row.node_name)], ['Go 버전', value(row.runtime_version)]];
      break;
    case 'task':
      source = 'Core · Go 스택';
      facts = [['Go 작업 번호', value(row.goid)], ['저장 상태', value(row.goroutine_status)],
        ['맨 위 함수', address(row.top_function)], ['대기 이유', value(row.wait_reason)]];
      basis = row.basis.goroutine;
      break;
    case 'socket':
      source = 'Core · LiME';
      facts = [['파일 번호', 'FD ' + value(row.fd)], ['커널 소켓 주소', address(row.socket_address)],
        ['로컬 주소', address(row.local_endpoint)], ['상대 주소', address(row.remote_endpoint)],
        ['관측된 Go 연결 주소', address(row.connection_address)], ['저장 상태', value(row.socket_status)]];
      basis = row.basis.socket;
      break;
    case 'peer':
      source = 'LiME · 역방향 소켓';
      facts = [['파드', value(row.peer_pod_name)], ['파드 UID', value(row.peer_pod_uid)],
        ['노드', value(row.peer_node)], ['주소', address(row.remote_endpoint)]];
      basis = row.basis.peer;
      break;
    case 'request':
      source = 'Core · Go 요청 객체';
      facts = [['요청', requestLabel(row)], ['HTTP 버전', value(row.protocol)],
        ['요청 상태', states[row.request_state]], ['요청 주소', address(row.request_address)],
        ['응답 주소', address(row.response_address)], ['연결이 가리킨 응답', address(row.current_response)],
        ['저장 레코드', address(row.record_id)]];
      basis = row.basis.request;
      break;
  }
  return <aside className="panel provenance-proof" aria-label="선택한 근거" aria-live="polite">
    <div className="provenance-section-title"><FileSearch size={18} aria-hidden="true"/><h2>연결 근거</h2></div>
    <div className="provenance-proof-content">
      <div className="provenance-proof-heading"><Icon size={18} aria-hidden="true"/><h3>{name}</h3></div>
      <small className="provenance-source">{source}</small>
      <Facts items={facts}/>
      {panel === 'task' && refs.length > 0 && <details className="provenance-basis" open>
        <summary>스택에서 두 주소를 읽은 위치</summary>
        {refs.map((ref, index) => <dl className="provenance-slots" key={index}>
          <div><dt>요청 주소가 든 위치</dt><dd>{ref.request_slots.map(slot => <code key={slot}>{original(slot)}</code>)}</dd></div>
          <div><dt>응답 주소가 든 위치</dt><dd>{ref.response_slots.map(slot => <code key={slot}>{original(slot)}</code>)}</dd></div>
        </dl>)}
      </details>}
      {basis !== undefined && <Basis>{basis}</Basis>}
      {frames && frames.length > 0 && <details className="provenance-basis">
        <summary>저장된 호출 스택 <span>{frames.length}개</span></summary>
        <ol className="provenance-call-frames">{frames.map((frame, index) =>
          <li key={index}><code>{value(frame.name || frame.address)}</code></li>)}</ol>
      </details>}
      {panel === 'owner' && row.process_id && <a className="btn provenance-proof-action"
        href={href('workload', { process_id: row.process_id })}>프로세스 상세 <ChevronRight size={15} aria-hidden="true"/></a>}
    </div>
  </aside>;
}

function RequestGraph({ row, activeCase }: { row: Request; activeCase: CaseSummary }) {
  const [selected, select] = useState<Panel>('request');
  const current = row.request_state === 'current';
  const task = current && row.goid != null;
  const socket = current && row.socket_status === 'linked' && row.fd != null && !!row.socket_address;
  const peer = socket && !!row.peer_pod_uid;
  const owner = !!row.pod_uid || row.process_id !== null || row.host_pid !== null;
  const waiting = task && isWaiting(row);
  const label = requestLabel(row);
  const peerLabel = value(row.peer_pod_name || row.peer_pod_uid);
  const differentResponse = row.current_response && row.response_address && row.current_response !== row.response_address;
  return <>
    <section className="panel provenance-main" aria-labelledby="provenance-request-title">
      <header className="provenance-request-head">
        <div className="provenance-request-heading"><Status state={row.request_state}/>
          <h2 id="provenance-request-title">{label}</h2>
          <p>{[row.pod_name || row.comm, row.runtime_version, row.protocol].flatMap(text => text ? [original(text)] : []).join(' · ')}</p>
        </div>
      </header>
      <div className="provenance-summary">
        <CircleDot size={18} aria-hidden="true"/>
        <div>
          {current ? <p>수집 당시 현재 요청으로 확인됐습니다.
            {task && <> <b>Go 작업 #{row.goid}</b>{waiting ? '은 대기 중이었습니다.' : '의 스택에서 요청과 응답 주소를 찾았습니다.'}</>}
            {socket && <> <b>FD {row.fd}</b>에서 커널 소켓을 확인했습니다.</>}
            {peer && <> 상대 파드는 <b>{peerLabel}</b>입니다.</>}</p>
          : row.request_state === 'not_current'
            ? <p>요청 객체가 메모리에 남아 있었습니다. {differentResponse
              ? '연결이 가리킨 현재 응답은 이 요청의 응답과 달랐습니다.'
              : '수집 당시 이 연결의 현재 요청에 해당하지 않는다고 기록됐습니다.'}</p>
            : <p>요청 객체가 메모리에서 확인됐습니다. 수집 당시 처리 중이었는지는 확인되지 않았습니다.</p>}
        </div>
      </div>
      <div className="provenance-canvas">
        <div className="provenance-canvas-heading"><h3>관측된 연결</h3><small>선은 근거가 있는 관계를 뜻합니다. 카드를 누르면 근거를 봅니다.</small></div>
        <div className={'provenance-graph' + (owner ? ' has-owner' : '') + (socket ? ' has-socket' : '') + (peer ? ' has-peer' : '')}
          role="group" aria-label="요청 관계 그래프">
          {owner && <>
            <GraphNode panel="owner" label={ownerLabel(row)} sub={row.host_pid != null ? 'PID ' + row.host_pid : undefined}
              selected={selected} select={select}/>
            <Connector kind="ownership">Core 관측</Connector>
          </>}
          <GraphNode panel="request" label={label} sub={row.protocol ? original(row.protocol) : undefined}
            selected={selected} select={select}/>
          {socket && <>
            <Connector kind="socket">FD·주소 일치</Connector>
            <GraphNode panel="socket" label={'FD ' + row.fd} sub={row.local_endpoint ? original(row.local_endpoint) : undefined}
              selected={selected} select={select}/>
          </>}
          {peer && <>
            <Connector kind="peer">상대 소켓 소유</Connector>
            <GraphNode panel="peer" label={peerLabel} sub={row.remote_endpoint ? original(row.remote_endpoint) : undefined}
              selected={selected} select={select}/>
          </>}
          {task && <>
            <Connector kind="task">스택에 두 주소</Connector>
            <GraphNode panel="task" label={'고루틴 #' + row.goid}
              sub={waiting ? '대기 중' : row.top_function ? original(row.top_function) : undefined}
              selected={selected} select={select}/>
          </>}
        </div>
        {(!task || !peer || !owner) && <p className="provenance-unknown">
          {row.request_state === 'not_current' ? '이전 요청의 당시 고루틴·소켓 연결은 미확인입니다.'
            : [!owner && '서버 소속', !task && 'Go 작업', !socket && '커널 소켓', !peer && '상대 파드'].filter(Boolean).join(' · ') + ' 미확인'}
        </p>}
      </div>
      <section className="provenance-captures" aria-label="입력별 수집 구간">
        <p>각 입력에 따로 기록된 수집 구간입니다.</p>
        <Capture label="프로그램 메모리 · Core" capture={row.core}/>
        <Capture label="커널 메모리 · LiME" capture={row.kernel}/>
      </section>
    </section>
    <Evidence row={row} panel={selected} activeCase={activeCase}/>
  </>;
}

export default function RequestProvenanceScreen({ params, activeCase, onPrepared }: LiveScreenProps) {
  const page = usePage({ page: params.provenance_page });
  const scope = { node: params.node, process_id: params.process_id, pod_uid: params.pod_uid };
  const query = useApi<RequestProvenancePage>('/provenance/requests',
    { ...scope, limit: requestPageSize, offset: (page - 1) * requestPageSize });
  if (useScreenPreparation(onPrepared, query)) return null;
  const route = (changes: RouteParams = {}) => ({ ...params, evidence: 'provenance', ...changes });
  const backTo = href('workload', { node: scope.node, process_id: scope.process_id });
  const processScoped = Boolean(scope.process_id || scope.pod_uid);
  return <div className="live-screen provenance-screen">
    <Title sub="수집된 Go 요청에서 작업과 소켓의 근거를 확인합니다."
      end={<BackLink to={backTo}>워크로드 탐색</BackLink>}>Provenance Graph</Title>
    <QueryState query={query}>{data => {
      if (data.case_id !== activeCase.case_id || (data.run_id && data.run_id !== activeCase.run_id))
        return <div className="panel"><Empty>현재 분석 결과의 요청을 읽을 수 없습니다.</Empty></div>;
      const active = params.request_id ? data.items.find(row => row.id === params.request_id) : data.items[0];
      return <>
        <div className="provenance-toolbar">
          <NodeFilter nodes={activeCase.nodes} selected={scope.node} onChange={node => go('workload', route({
            node, process_id: null, request_id: null, provenance_page: null
          }))}/>
          {processScoped && <a className="btn" href={href('workload', { evidence: 'provenance', node: scope.node })}>모든 프로세스 보기</a>}
        </div>
        {data.status === 'unavailable' ? <div className="panel"><Empty>이 분석 결과에서 Go 요청 관계를 읽을 수 없습니다.</Empty></div>
          : <div className="provenance-grid">
            <section className="panel provenance-list" aria-labelledby="provenance-list-title">
              <div className="provenance-section-title">
                <Braces size={18} aria-hidden="true"/><h2 id="provenance-list-title">수집된 요청</h2><span>{data.total}건</span>
              </div>
              {data.items.length ? <div className="provenance-request-groups">{requestGroups.map(([state, name]) => {
                const rows = data.items.filter(row => row.request_state === state);
                if (!rows.length) return null;
                return <section key={state}>
                  <h3 className={'provenance-group-name provenance-status provenance-' + state}><i aria-hidden="true"/>{name}</h3>
                  <ul>{rows.map(row => <li key={row.id}>
                    <a className="provenance-request-row" aria-current={row.id === active?.id || undefined}
                      href={href('workload', route({ request_id: row.id }))}>
                      <strong>{requestLabel(row)}</strong><ChevronRight size={15} aria-hidden="true"/>
                      <small>{ownerLabel(row)}</small>
                    </a>
                  </li>)}</ul>
                </section>;
              })}</div> : <Empty>{data.total ? '이 페이지에 요청이 없습니다.' : '이 범위에서 확인한 Go HTTP 요청이 없습니다.'}</Empty>}
              {(data.total > data.limit || page > 1) && <Pager page={page} size={data.limit} total={data.total}
                onChange={provenance_page => go('workload', route({ provenance_page, request_id: null }))}/>}
            </section>
            {active ? <RequestGraph key={active.id} row={active} activeCase={activeCase}/> : params.request_id &&
              <div className="panel provenance-main"><Empty>이 범위에서 지정한 요청을 찾을 수 없습니다. 목록에서 다시 고르세요.</Empty></div>}
          </div>}
      </>;
    }}</QueryState>
  </div>;
}
