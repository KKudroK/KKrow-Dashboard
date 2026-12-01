import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CaseSummary, FunctionDetail, FunctionListItem, NetworkEvidence, NetworkEvidencePage, Page, Process } from '../live/contracts';
import { extractFindings, type Finding, type FindingKind } from './findings';
import './standalone.css';
import './style.css';

async function api<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1' + path, { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
  if (!response.ok) throw new Error('분석 API 응답 오류: ' + response.status);
  return response.json() as Promise<T>;
}

async function allFunctions(targetId: string, signal: AbortSignal): Promise<FunctionListItem[]> {
  const items: FunctionListItem[] = [];
  while (true) {
    const query = new URLSearchParams({ target_id: targetId, limit: '100', offset: String(items.length) });
    const page = await api<Page<FunctionListItem>>('/functions?' + query, signal);
    items.push(...page.items);
    if (!page.items.length || items.length >= page.total) return items;
  }
}

function endpoint(value: NetworkEvidence['peer']): string {
  if (!value) return '상대 주소 없음';
  if (typeof value === 'string') return value;
  return value.address + (value.port == null ? '' : ':' + value.port);
}

function codeParts(text: string): React.ReactNode[] {
  const parts = text.split(/(\/\/.*|"(?:\\.|[^"\\])*"|\b(?:func|if|goto|return)\b)/g);
  return parts.map((part, index) => {
    if (part.startsWith('//')) return <span key={index} className="ci-syntax-comment">{part}</span>;
    if (part.startsWith('"')) return <span key={index} className="ci-syntax-string">{part}</span>;
    if (/^(func|if|goto|return)$/.test(part)) return <span key={index} className="ci-syntax-keyword">{part}</span>;
    return part;
  });
}

type CodeRow = { type: 'line'; number: number; text: string } | { type: 'gap'; count: number };

function visibleRows(lines: string[], findings: Finding[], focus: boolean): CodeRow[] {
  if (!focus) return lines.map((text, index) => ({ type: 'line', number: index + 1, text }));
  const selected = new Set<number>();
  for (const finding of findings) {
    for (let line = Math.max(1, finding.line - 2); line <= Math.min(lines.length, finding.line + 2); line++) selected.add(line);
  }
  if (!selected.size) for (let line = 1; line <= Math.min(lines.length, 22); line++) selected.add(line);
  const rows: CodeRow[] = [];
  let previous = 0;
  for (const line of [...selected].sort((a, b) => a - b)) {
    if (line > previous + 1) rows.push({ type: 'gap', count: line - previous - 1 });
    rows.push({ type: 'line', number: line, text: lines[line - 1] });
    previous = line;
  }
  if (previous < lines.length) rows.push({ type: 'gap', count: lines.length - previous });
  return rows;
}

const labels: Record<FindingKind, string> = { credential: '토큰', endpoint: '엔드포인트', call: '호출' };

function App() {
  const [caseInfo, setCaseInfo] = useState<CaseSummary>();
  const [processes, setProcesses] = useState<Process[]>([]);
  const [targetId, setTargetId] = useState(() => new URLSearchParams(location.search).get('target_id') || '');
  const [functions, setFunctions] = useState<FunctionListItem[]>([]);
  const [loadedFunctionsTargetId, setLoadedFunctionsTargetId] = useState('');
  const [functionId, setFunctionId] = useState(() => new URLSearchParams(location.search).get('function_id') || '');
  const [detail, setDetail] = useState<FunctionDetail>();
  const [sockets, setSockets] = useState<NetworkEvidence[]>([]);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | FindingKind>('all');
  const [query, setQuery] = useState('');
  const [functionQuery, setFunctionQuery] = useState('');
  const [showRuntime, setShowRuntime] = useState(false);
  const [focus, setFocus] = useState(true);
  const [selectedFindingId, setSelectedFindingId] = useState('');
  const [expandedLines, setExpandedLines] = useState<ReadonlySet<number>>(() => new Set());
  const codeScroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api<CaseSummary>('/case', controller.signal),
      api<Page<Process>>('/processes?has_target=true&limit=100', controller.signal),
    ]).then(([summary, page]) => {
      setCaseInfo(summary);
      const available = page.items.filter(process => process.target_id && process.code_units);
      setProcesses(available);
      setTargetId(current => available.some(process => process.target_id === current)
        ? current : available.find(process => process.comm === 'peirates')?.target_id || available[0]?.target_id || '');
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '분석 결과를 읽지 못했습니다.');
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  const process = processes.find(item => item.target_id === targetId);
  useEffect(() => {
    if (!targetId || !process) return;
    const controller = new AbortController();
    setFunctions([]);
    setLoadedFunctionsTargetId('');
    setDetail(undefined);
    setSockets([]);
    setLoadError('');
    Promise.all([
      allFunctions(targetId, controller.signal),
      api<NetworkEvidencePage>('/network/evidence?' + new URLSearchParams({ kind: 'socket', process_id: process.id, limit: '100' }), controller.signal),
    ]).then(([items, network]) => {
      setFunctions(items);
      setSockets(network.items);
      setFunctionId(current => items.some(item => item.id === current) ? current
        : items.find(item => item.name === 'main.main')?.id
          || items.find(item => item.name.startsWith('main.'))?.id || items[0]?.id || '');
      setLoadedFunctionsTargetId(targetId);
    }).catch(error => {
      if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '함수 목록을 읽지 못했습니다.');
    });
    return () => controller.abort();
  }, [targetId, process?.id]);

  useEffect(() => {
    if (!targetId || !functionId || !functions.some(item => item.id === functionId)) return;
    const controller = new AbortController();
    setDetail(undefined);
    const query = new URLSearchParams({ target_id: targetId, view: 'pseudocode' });
    api<FunctionDetail>('/functions/' + encodeURIComponent(functionId) + '?' + query, controller.signal)
      .then(setDetail)
      .catch(error => { if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : '함수 원문을 읽지 못했습니다.'); });
    return () => controller.abort();
  }, [targetId, functionId, functions]);

  useEffect(() => {
    if (!targetId || loadedFunctionsTargetId !== targetId) return;
    if (functionId && !functions.some(item => item.id === functionId)) return;
    const url = new URL(location.href);
    url.searchParams.set('target_id', targetId);
    if (functionId) url.searchParams.set('function_id', functionId);
    else url.searchParams.delete('function_id');
    history.replaceState(null, '', url);
  }, [targetId, functionId, functions, loadedFunctionsTargetId]);

  const source = detail?.available && detail.view === 'pseudocode' ? detail.pseudocode : undefined;
  const lines = useMemo(() => source?.code.split(/\r?\n/) || [], [source?.code]);
  const findings = useMemo(() => source ? extractFindings(source) : [], [source]);
  useEffect(() => {
    setSelectedFindingId(current => findings.some(item => item.id === current) ? current : findings[0]?.id || '');
    setExpandedLines(new Set());
  }, [findings]);
  const selectedFinding = findings.find(item => item.id === selectedFindingId);
  const filteredFindings = findings.filter(item =>
    (filter === 'all' || item.kind === filter)
    && (item.title + ' ' + item.value + ' ' + item.note).toLowerCase().includes(query.toLowerCase()));
  const rows = useMemo(() => visibleRows(lines, findings, focus), [lines, findings, focus]);
  const shownFunctions = functions.filter(item =>
    (showRuntime || item.name.startsWith('main.'))
    && (item.name + ' ' + (item.start_addr || '')).toLowerCase().includes(functionQuery.toLowerCase()));
  const current = functions.find(item => item.id === functionId);
  const counts = {
    credential: findings.filter(item => item.kind === 'credential').length,
    endpoint: findings.filter(item => item.kind === 'endpoint').length,
    call: findings.filter(item => item.kind === 'call').length,
  };
  const tokenValues = findings.filter(item => item.title === '토큰 문자열 상수').length;
  const graphLink = '/#/cfg?' + new URLSearchParams({ target_id: targetId, function_id: functionId });

  useEffect(() => {
    if (!selectedFinding || !codeScroll.current) return;
    const line = codeScroll.current.querySelector<HTMLElement>('#ci-line-' + selectedFinding.line);
    if (line) codeScroll.current.scrollTop = Math.max(0, line.offsetTop - codeScroll.current.offsetTop - 80);
  }, [selectedFinding?.id, rows]);

  return <div className="ci-app">
    <header className="ci-top"><div className="ci-brand">KKUDROK <span>CFG</span></div><div className="ci-top-actions"><span>함수 탐색 / 의사코드 조사 보기</span><span className="ci-live-badge">실제 분석 결과</span></div></header>
    <section className="ci-header">
      <div className="ci-crumb">메모리 덤프 분석 / {caseInfo?.case_id || '결과 확인 중'} / {process?.node_name || '노드'} / 함수 의사코드</div>
      <div className="ci-title-row"><div><h1>함수별 의사코드</h1><p>{process ? process.comm + ' (PID ' + process.pid + ')' : '분석 대상 확인 중'} / {current?.name || '함수 선택'} / {current?.start_addr || '주소 확인 중'}</p></div><a href={graphLink} className="ci-graph-link">기존 CFG로 이동 ↗</a></div>
    </section>
    {loadError && <div className="ci-error" role="alert">{loadError}</div>}
    <main className="ci-workspace">
      <aside className="ci-panel ci-explorer">
        <div className="ci-panel-head"><h2>함수 탐색</h2><p>저장된 함수 {functions.length}개</p></div>
        <label className="ci-target-label">분석 대상
          <select value={targetId} onChange={event => { setTargetId(event.target.value); setFunctionId(''); }}>
            {processes.map(item => <option value={item.target_id || ''} key={item.id}>{item.comm} / PID {item.pid}</option>)}
          </select>
        </label>
        <div className="ci-explorer-sub">{process?.node_name || '노드'} / PID {process?.pid || '—'}</div>
        <div className="ci-section-label">FUNCTIONS</div>
        <input className="ci-function-search" aria-label="함수 검색" placeholder="함수 이름 또는 주소" value={functionQuery} onChange={event => setFunctionQuery(event.target.value)}/>
        <div className="ci-function-list">
          {shownFunctions.map(item => <button className={'ci-function' + (item.id === functionId ? ' active' : '')} key={item.id} type="button" onClick={() => setFunctionId(item.id)} title={item.name}>
            <span className="ci-function-icon">ƒ</span><span className="ci-function-name">{item.name}</span><small>{item.start_addr || '—'}</small>
          </button>)}
          {!shownFunctions.length && <p className="ci-muted-pad">조건에 맞는 함수가 없습니다.</p>}
        </div>
        <button className="ci-runtime-toggle" type="button" onClick={() => setShowRuntime(value => !value)}>{showRuntime ? '사용자 함수만 보기' : '전체 함수 보기'}</button>
        <div className="ci-source-note">{caseInfo?.case_id || '분석 결과'}의 저장된 분석 DB와 복원 원문을 읽습니다. 원시 덤프를 다시 분석하는 화면은 아닙니다.</div>
      </aside>

      <section className="ci-panel ci-findings" aria-label="조사 단서">
        <div className="ci-findings-head"><div className="ci-eyebrow">INVESTIGATION VIEW</div><div className="ci-findings-title"><h2>주요 단서</h2><span>총 {findings.length}건</span></div>
          <div className="ci-summary"><div><strong>{counts.credential}</strong><span>토큰 관련</span></div><div><strong>{counts.endpoint}</strong><span>주소와 경로</span></div><div><strong>{counts.call}</strong><span>호출 코드</span></div></div>
          <div className="ci-token-status">실제 토큰 문자열 값 <strong>{tokenValues ? tokenValues + '건 복원' : '복원되지 않음'}</strong></div>
          {!!sockets.length && <div className="ci-socket-summary"><span>같은 프로세스의 소켓 관측</span><strong>{endpoint(sockets[0].peer)}</strong><small>개별 API 요청과는 별도 근거</small></div>}
        </div>
        <div className="ci-filters">{(['all', 'credential', 'endpoint', 'call'] as const).map(kind => <button key={kind} className={filter === kind ? 'active' : ''} type="button" onClick={() => setFilter(kind)}>{kind === 'all' ? '전체' : labels[kind]} {kind === 'all' ? findings.length : counts[kind]}</button>)}</div>
        <input className="ci-finding-search" aria-label="단서 검색" placeholder="값, 주소, 함수명 검색" value={query} onChange={event => setQuery(event.target.value)}/>
        <div className="ci-finding-scroll">
          {filteredFindings.map(item => <button key={item.id} className={'ci-finding-card ' + item.kind + (selectedFinding?.id === item.id ? ' active' : '')} type="button" onClick={() => setSelectedFindingId(item.id)}>
            <span className="ci-finding-top"><span className={'ci-tag ' + item.kind}>{item.kind === 'credential' && item.title === '토큰 문자열 상수' ? '문자열 값 확인' : item.kind === 'call' ? '정적 호출 단서' : '복원 코드 확인'}</span><span>{item.line}행{item.pc && ' / ' + item.pc}</span></span>
            <strong>{item.title}</strong><span className="ci-finding-value">{item.value}</span><span className="ci-finding-note">{item.note}</span>
          </button>)}
          {source && !filteredFindings.length && <p className="ci-muted-pad">{findings.length ? '검색 조건에 맞는 단서가 없습니다.' : '이 함수에서 선택한 유형의 단서를 찾지 못했습니다.'}</p>}
          {!source && <p className="ci-muted-pad">{loading || !detail ? '복원 원문을 읽는 중입니다.' : '저장된 의사코드가 없습니다.'}</p>}
          {!!sockets.length && <div className="ci-network"><div className="ci-network-head">같은 프로세스의 소켓 관측 <span>{sockets.length}건</span></div>
            {sockets.slice(0, 3).map((socket, index) => <a key={socket.evidence_id || index} href={'/#/network?' + new URLSearchParams({ tab: 'evidence', kind: 'socket', evidence_id: socket.evidence_id })}>
              <strong>{endpoint(socket.local)} → {endpoint(socket.peer)}</strong><span>{socket.state || '상태 미상'} / 원본 레코드 {socket.source_record_id ?? '—'}</span>
            </a>)}
            <p>소켓은 연결 관측입니다. 위의 개별 API 경로 요청과 직접 대응한다고 단정할 수 없습니다.</p>
          </div>}
        </div>
      </section>

      <section className="ci-panel ci-document" aria-label="복원 의사코드 원문">
        <div className="ci-tab">ƒ {current?.name || '함수 선택'}</div>
        <div className="ci-document-head"><div><h2>{current?.name || '함수 원문'}</h2><p>{source?.mode === 'machine_listing' ? '어셈블리 목록' : '복원 의사코드'} / 함수 시작 {current?.start_addr || '—'} / {lines.length}행</p></div><span>{source?.mode === 'machine_listing' ? '어셈블리 목록' : '구조화된 의사코드'}</span></div>
        <div className="ci-code-tools"><span>{selectedFinding ? <><strong>{selectedFinding.title}</strong>의 원문 {selectedFinding.line}행 표시</> : '단서를 선택하면 대응하는 원문 행을 표시합니다.'}</span><div><button className={focus ? 'active' : ''} type="button" onClick={() => setFocus(true)}>관련 줄 보기</button><button className={!focus ? 'active' : ''} type="button" onClick={() => setFocus(false)}>전체 보기</button></div></div>
        <div className="ci-code-scroll" ref={codeScroll} role="region" aria-label="의사코드 줄 목록" tabIndex={0}>
          {rows.map((row, index) => row.type === 'gap'
            ? <div className="ci-gap" key={'gap-' + index}>생략된 원문 {row.count}행 / 전체 보기에서 확인</div>
            : <div className={'ci-code-row' + (row.number === selectedFinding?.line ? ' active' : '') + (findings.some(item => item.line === row.number) ? ' relevant' : '')} key={row.number} id={'ci-line-' + row.number}>
              <span className="ci-line-number">{row.number}</span><code>{codeParts(focus && row.text.length > 260 && !expandedLines.has(row.number) ? row.text.slice(0, 240) + ' …' : row.text)}
                {focus && row.text.length > 260 && !expandedLines.has(row.number) && <button type="button" className="ci-expand-line" onClick={() => setExpandedLines(previous => new Set(previous).add(row.number))}>긴 줄 펼치기</button>}
              </code>
            </div>)}
          {!rows.length && <p className="ci-muted-pad">{loading || !detail ? '함수를 불러오는 중입니다.' : '복원 원문이 없습니다.'}</p>}
        </div>
        <div className="ci-document-foot">출처: {caseInfo?.case_id || '분석 결과'} / analysis.db / 함수 복원 원문. 코드에 존재하는 값과 실제 실행 관측은 구분해 표시합니다.</div>
      </section>
    </main>
  </div>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Investigation root is missing.');
createRoot(root).render(<App/>);
