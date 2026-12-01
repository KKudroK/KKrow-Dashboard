import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Search } from 'lucide-react';
import type { CaseSummary, FunctionDetail, FunctionListItem } from '../src/live/contracts';
import { readJson, readPages, readSaved } from './api';
import type { CallFlow } from './calls';
import { clueAvailabilityPath, codeIndexPath, codeSourcePath, functionMenuPath, isInvestigationClue, type ClueAvailability, type CodeIndex, type IndexedFunction } from './code-index';
import { codeEvidence, evidenceLocation, matchingOpenFiles, processFiles, type AnalysisProcess, type Evidence, type EvidenceSource, type FileEvidence, type FileRecord, type Pseudocode } from './evidence';
import { groupProcesses, hasCode, ProcessPicker } from './ProcessPicker';
import '../src/investigation/style.css';
import './style.css';

type Load<T> = { value: T } | { error: true } | undefined;
const initialParams = new URLSearchParams(location.search);

function useRead<T>(read?: (signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<Load<T>>();
  useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    read(controller.signal).then(value => {
      if (!controller.signal.aborted) setResult({ value });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ error: true });
    });
    return () => controller.abort();
  }, [read]);
  return result;
}

const loadCase = (signal: AbortSignal) => readSaved<CaseSummary>('/preview-case.json', signal,
  next => readJson<CaseSummary>('/api/v1/case', next));
const loadProcesses = (signal: AbortSignal) => readSaved<AnalysisProcess[]>('/preview-processes.json', signal,
  next => readPages<AnalysisProcess>('/processes', {}, next, 200));
const loadFiles = (signal: AbortSignal) => readJson<FileEvidence>('/file-evidence.json', signal);
const loadClueAvailability = (signal: AbortSignal) => readJson<ClueAvailability>('/' + clueAvailabilityPath, signal);
function valueOf<T>(result: Load<T>) {
  return result && 'value' in result ? result.value : undefined;
}

function failed<T>(result: Load<T>) {
  return result && 'error' in result;
}

function setLocation(processId: string, functionId?: string) {
  const url = new URL(location.href);
  url.searchParams.delete('target_id');
  url.searchParams.set('process_id', processId);
  if (functionId) url.searchParams.set('function_id', functionId);
  else url.searchParams.delete('function_id');
  history.replaceState(null, '', url);
}

function hasPseudocode(item: FunctionListItem) {
  return item.representations?.some(kind => /^(rust_like|pseudocode):/.test(kind));
}

function defaultFunction(items: FunctionListItem[]) {
  const withCode = items.filter(hasPseudocode);
  return withCode.find(item => item.name === 'main.main' || item.name === 'main' || item.name.endsWith('::main'))
    ?? withCode.find(item => item.name.startsWith('main.')) ?? withCode[0] ?? items[0];
}

function lineOf(source: EvidenceSource | undefined) {
  return source?.location?.line;
}

function App() {
  const caseInfo = useRead(loadCase);
  const processes = useRead(loadProcesses);
  const files = useRead(loadFiles);
  const clueAvailability = useRead(loadClueAvailability);
  const [selectedId, setSelectedId] = useState(initialParams.get('process_id') || '');
  const records = useMemo(() => [...(valueOf(processes) ?? [])].sort((a, b) =>
    Number(hasCode(b)) - Number(hasCode(a))
    || Number(Boolean(b.pod_uid)) - Number(Boolean(a.pod_uid))
    || a.node_name.localeCompare(b.node_name) || a.pid - b.pid), [processes]);
  const availability = valueOf(clueAvailability);
  const groups = useMemo(() => groupProcesses(records, availability), [records, availability]);
  const process = records.find(row => row.id === selectedId)
    ?? records.find(row => initialParams.has('target_id') && row.target_id === initialParams.get('target_id'))
    ?? (clueAvailability ? groups.clues[0] ?? records[0] : undefined);
  const summary = valueOf(caseInfo);

  return <div className="ci-app ci-general">
    <header className="ci-top">
      <div className="ci-brand">KKUDROK <span>증거 조사</span></div>
      {summary && <span className="ci-case-name">{summary.case_id}</span>}
    </header>
    {failed(caseInfo) || failed(processes) ? <p className="ci-error" role="alert">분석 API를 읽을 수 없습니다.</p>
      : process ? <Investigation key={process.id} process={process} processGroups={groups} files={files}
        onProcess={id => { setLocation(id); setSelectedId(id); }}/>
      : <p className="ci-muted-pad">{processes && clueAvailability ? '저장된 프로세스가 없습니다.' : '분석 결과를 불러오는 중입니다.'}</p>}
  </div>;
}

function Investigation({ process, processGroups, files, onProcess }: {
  process: AnalysisProcess; processGroups: ReturnType<typeof groupProcesses>; files: Load<FileEvidence>;
  onProcess: (id: string) => void;
}) {
  const [preferredFunction] = useState(() => new URLSearchParams(location.search).get('function_id') || '');
  const target = process.target_id;
  const readIndex = useMemo(() => target ? (signal: AbortSignal) =>
    readJson<CodeIndex>('/' + codeIndexPath(target), signal) : undefined, [target]);
  const indexResult = useRead(readIndex);
  const index = valueOf(indexResult);
  const fallback = failed(indexResult);
  const loadFunctions = useMemo(() => target && fallback ? (signal: AbortSignal) =>
    readSaved<FunctionListItem[]>('/' + functionMenuPath(target), signal,
      next => readPages<FunctionListItem>('/functions', { target_id: target }, next, 200)) : undefined, [target, fallback]);
  const functionResult = useRead(loadFunctions);
  const functions = valueOf(functionResult) ?? [];
  const current = fallback ? functions.find(item => item.id === preferredFunction) ?? defaultFunction(functions) : undefined;
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const openFiles = useMemo(() => processFiles(process, valueOf(files)), [process, files]);

  return <>
    <section className="ci-process-header" aria-label="분석 대상">
      <div>
        <h1>{process.comm}</h1>
        <div className="ci-process-meta">
          <span>PID {process.pid}</span>
          <span>{process.node_name}</span>
          <span>{process.namespace || '네임스페이스 미확인'}</span>
          <span>저장된 함수 {index?.total ?? process.code_units ?? functions.length}개</span>
        </div>
      </div>
      <ProcessPicker groups={processGroups} selected={process} onSelect={onProcess}/>
    </section>
    <main className="ci-workspace">
      <EvidencePanels key={current?.id ?? ''} process={process} current={current} openFiles={openFiles}
        index={index} preferredFunction={preferredFunction}
        scopeStatus={index ? index.checked < index.total ? '원문 또는 호출 기록 ' + index.checked + ' / ' + index.total + '개 확인' : ''
          : fallback ? '자동 목록 미제공 / 함수 하나의 단서 표시'
            : target ? '프로세스의 함수 단서 불러오는 중' : ''}
        query={query} onQuery={setQuery} selected={selected} onSelect={setSelected}/>
    </main>
  </>;
}

type EvidenceCard = Evidence & { function?: IndexedFunction };
type CardGroup = { first: EvidenceCard; occurrences: EvidenceCard[] };
type OccurrencePicker = { options: EvidenceCard[]; select: (item: EvidenceCard) => void };
const cardPageSize = 60;

const shortTitles: Record<string, string> = {
  '핸들러 등록 경로 인자': '핸들러 등록 경로',
  '토큰 파일 접근 호출의 경로 인자': '토큰 파일 경로',
  '호출에 전달된 토큰 경로 인자': '토큰 파일 경로',
  '토큰 파일 경로 상수': '토큰 파일 경로',
  '파일 접근 호출의 경로 인자': '파일 경로',
  '호출에 전달된 URL 인자': 'URL',
  '코드에 있는 URL': 'URL',
  '호출에 전달된 API 경로 인자': 'API 경로',
  '코드에 있는 API 경로': 'API 경로',
  'HTTP 메서드 형태의 인자': 'HTTP 메서드 문자열',
  '호출에 전달된 경로 인자': '경로 문자열',
};

function cardTitle(item: Evidence) {
  if (item.source.call?.targetName === 'os/exec.Command' && item.source.argument?.position === 1
    && (item.source.argument.text || item.source.argument.reference?.recoveredText)) return '실행 명령';
  return shortTitles[item.title] ?? item.title;
}

function groupCards(cards: EvidenceCard[]) {
  const groups = new Map<string, CardGroup>();
  for (const item of cards) {
    const source = item.source;
    const call = source.call;
    const key = call?.target || call?.targetName
      ? JSON.stringify([item.function?.id, item.title, item.value, call.target, call.targetName, source.argument?.position])
      : item.id;
    const group = groups.get(key);
    if (group) group.occurrences.push(item);
    else groups.set(key, { first: item, occurrences: [item] });
  }
  return [...groups.values()];
}

function codePriority(item: EvidenceCard) {
  if (item.credential === 'literal') return 5;
  if (item.credential === 'path') return 4;
  if (item.source.argument?.reference) return 3;
  if (item.source.call) return 2;
  return 1;
}

function loadPseudocode(fn: FunctionListItem, signal: AbortSignal) {
  const query = new URLSearchParams({ view: 'pseudocode', target_id: fn.target_id });
  return readJson<FunctionDetail>('/api/v1/functions/' + encodeURIComponent(fn.id) + '?' + query, signal);
}

function EvidencePanels({ process, current, openFiles, index, preferredFunction, scopeStatus, query, onQuery, selected, onSelect }: {
  process: AnalysisProcess; current?: FunctionListItem; openFiles: FileRecord[];
  index?: CodeIndex; preferredFunction: string; scopeStatus: string;
  query: string; onQuery: (value: string) => void;
  selected: string; onSelect: (value: string) => void;
}) {
  const [visibleCount, setVisibleCount] = useState(cardPageSize);
  const loadCode = useMemo(() => current ? (signal: AbortSignal) => loadPseudocode(current, signal) : undefined, [current]);
  const codeResult = useRead(loadCode);
  const loadCfg = useMemo(() => (signal: AbortSignal) => current && process.target_id
    ? readJson<FunctionDetail>('/api/v1/functions/' + encodeURIComponent(current.id) + '?' + new URLSearchParams({
      view: 'cfg', target_id: process.target_id,
    }), signal) : Promise.resolve(undefined), [current, process.target_id]);
  const cfgResult = useRead(loadCfg);
  const detail = valueOf(codeResult);
  const flow = valueOf(cfgResult);
  const cfg: CallFlow | undefined = flow?.available && flow.view === 'cfg' ? flow.cfg : undefined;
  const source: Pseudocode | undefined = detail?.available && detail.view === 'pseudocode' ? detail.pseudocode : undefined;
  const extracted = useMemo(() => codeEvidence(source, cfg), [source, cfg]);
  const functionCards: EvidenceCard[] = useMemo(() => index ? index.functions.flatMap(fn => fn.evidence
    .filter(isInvestigationClue)
    .map(item => ({ ...item, id: fn.id + ':' + item.id, function: fn }))).sort((a, b) =>
      Number(b.function.id === preferredFunction) - Number(a.function.id === preferredFunction)
      || codePriority(b) - codePriority(a)) : extracted, [index, preferredFunction, extracted]);
  const all = useMemo(() => groupCards(functionCards), [functionCards]);
  const search = query.trim().toLowerCase();
  const matchesSearch = (item: EvidenceCard) => !search ||
    [cardTitle(item), item.title, item.value, evidenceLocation(item.source), item.function?.name,
      item.source.call?.targetName, item.source.call?.target,
      item.source.argument?.reference?.address, item.source.argument?.reference?.recoveredText,
    ].some(text => text?.toLowerCase().includes(search));
  const filtered = all.filter(group => group.occurrences.some(matchesSearch));
  const selectedGroup = filtered.find(group => group.occurrences.some(item => item.id === selected && matchesSearch(item)));
  const activeGroup = selectedGroup ?? filtered[0];
  const active = selectedGroup?.occurrences.find(item => item.id === selected) ?? activeGroup?.occurrences.find(matchesSearch);
  const matchedOpenFiles = active ? matchingOpenFiles(active, openFiles) : [];
  const selectCard = (item: EvidenceCard) => {
    onSelect(item.id);
    setLocation(process.id, item.function?.id ?? current?.id);
  };
  const occurrencePicker = activeGroup && activeGroup.occurrences.length > 1
    ? { options: activeGroup.occurrences, select: selectCard } : undefined;
  const functionCount = index ? new Set(functionCards.map(item => item.function?.id)).size : 0;
  const codeStatus = failed(codeResult) ? '함수 원문 조회 실패'
    : current && !codeResult ? '함수 원문 조회 중' : current && !source ? '저장된 함수 원문 없음' : '';
  const callStatus = failed(cfgResult) ? '호출 기록 조회 실패' : current && !cfgResult ? '호출 기록 조회 중'
    : current && !cfg?.calls?.length ? '저장된 호출 기록 없음' : '';

  return <>
    <section className="ci-panel ci-findings" aria-label="증거 목록">
      <div className="ci-findings-head">
        <div className="ci-findings-title">
          <h2>조사 단서</h2>
          <span aria-live="polite">{search ? `검색 ${filtered.length}건 / 전체 ${all.length}건` : `${all.length}건`}</span>
        </div>
        <p className="ci-findings-scope">{functionCount > 0 ? `함수 ${functionCount}개의 복원 코드에서 발견` : '복원 코드 기준'}</p>
        {(scopeStatus || codeStatus || callStatus) && <p className="ci-read-status" role="status">
          {[scopeStatus, codeStatus, callStatus].filter(Boolean).join(' / ')}
        </p>}
        <label className="ci-search-field">
          <Search size={16} aria-hidden="true"/>
          <input type="search" aria-label="증거 검색" placeholder="값, 함수 이름, 주소 검색" value={query}
            onChange={event => { onQuery(event.target.value); setVisibleCount(cardPageSize); }}/>
        </label>
      </div>
      <div className="ci-finding-scroll">
        {filtered.slice(0, visibleCount).map(group => {
          const currentGroup = group === activeGroup;
          const item = group.occurrences.find(matchesSearch) ?? group.first;
          const line = lineOf(item.source);
          const location = group.occurrences.length > 1 ? group.occurrences.length + '곳'
            : line ? line + '행' : evidenceLocation(item.source);
          const functionName = item.function?.name ?? current?.name;
          return <button type="button" key={group.first.id} onClick={() => selectCard(item)} aria-pressed={currentGroup}
            className={'ci-finding-card' + (currentGroup ? ' active' : '')}>
            <span className="ci-finding-top"><strong>{cardTitle(item)}</strong><span>{location}</span></span>
            <span className="ci-finding-value">{item.value}</span>
            {functionName && <span className="ci-finding-note">{functionName}</span>}
            {matchingOpenFiles(item, openFiles).length > 0 && <span className="ci-open-file-badge">덤프에서 열려 있었음</span>}
          </button>;
        })}
        {filtered.length > visibleCount && <button type="button" className="ci-findings-more"
          onClick={() => setVisibleCount(count => count + cardPageSize)}>단서 더 보기</button>}
        {!filtered.length && <p className="ci-muted-pad">{all.length ? '검색 조건에 맞는 단서가 없습니다.' : '현재 표시할 단서가 없습니다.'}</p>}
      </div>
    </section>
    {active?.function ? <IndexedDetail key={active.function.id} fn={active.function} active={active}
      occurrences={occurrencePicker} matchedOpenFiles={matchedOpenFiles}/>
      : <EvidenceDetail key={source?.code ? current?.id : 'no-code'} current={current}
        source={source} active={active} extracted={extracted}
        codeStatus={codeStatus || (all.length && !filtered.length ? '검색 조건에 맞는 단서가 없습니다.' : '')}
        occurrences={occurrencePicker} matchedOpenFiles={matchedOpenFiles}/>}
  </>;
}

function IndexedDetail({ fn, active, occurrences, matchedOpenFiles }: {
  fn: IndexedFunction; active: Evidence; occurrences?: OccurrencePicker; matchedOpenFiles: FileRecord[];
}) {
  const load = useMemo(() => (signal: AbortSignal) => readSaved<Pseudocode | undefined>('/' + codeSourcePath(fn.id), signal, async next => {
    const detail = await loadPseudocode(fn, next);
    return detail.available && detail.view === 'pseudocode' ? detail.pseudocode : undefined;
  }), [fn]);
  const result = useRead(load);
  const source = valueOf(result);
  return <EvidenceDetail current={fn} active={active} source={source} extracted={fn.evidence} occurrences={occurrences}
    matchedOpenFiles={matchedOpenFiles}
    codeStatus={failed(result) ? '함수 원문 조회 실패' : !result ? '함수 원문 조회 중' : !source ? '저장된 함수 원문 없음' : ''}/>;
}

function EvidenceDetail({ current, source, active, extracted, codeStatus, occurrences, matchedOpenFiles }: {
  current?: FunctionListItem; source?: Pseudocode; active?: Evidence; extracted: Evidence[]; codeStatus: string;
  occurrences?: OccurrencePicker;
  matchedOpenFiles: FileRecord[];
}) {
  const [showAll, setShowAll] = useState(false);
  const codeArea = useRef<HTMLDivElement>(null);
  const activeLine = lineOf(active?.source);
  const callEvidence = active?.source.call ? active.source : undefined;
  const recordView = active && callEvidence && !activeLine;
  const body = source?.code.split(/\r?\n/) ?? [];
  const evidenceLines = new Set(extracted.map(item => lineOf(item.source)));
  const first = !showAll && activeLine ? Math.max(1, activeLine - 2) : 1;
  const last = showAll ? body.length : Math.min(body.length, activeLine ? activeLine + 2 : 22);
  useEffect(() => {
    const list = codeArea.current;
    if (!list) return;
    const row = activeLine ? list.querySelector<HTMLElement>('#evidence-line-' + activeLine) : null;
    list.scrollTop = row ? Math.max(0, row.offsetTop - 65) : 0;
  }, [activeLine, showAll, recordView, body.length]);

  return <section className="ci-panel ci-document" aria-label="원본 근거">
    <div className="ci-document-head">
      <div className="ci-document-info">
        {(recordView || current) && <span className="ci-document-label">{recordView ? '호출 근거' : '함수 원문'}</span>}
        <h2>{recordView ? cardTitle(active) : current?.name || '함수 원문'}</h2>
        {source && !recordView && <p>
          {source.mode === 'machine_listing' ? '어셈블리 목록' : '복원 의사코드'} {body.length}행
          {activeLine && <span>선택한 줄 {activeLine}행</span>}
        </p>}
      </div>
      {!recordView && body.length > 0 && <div className="ci-view-switch" role="group" aria-label="원문 표시 범위">
        <button aria-pressed={!showAll} type="button" onClick={() => setShowAll(false)}>관련 줄 보기</button>
        <button aria-pressed={showAll} type="button" onClick={() => setShowAll(true)}>전체 보기</button>
      </div>}
    </div>
    {callEvidence && <CallDetails source={callEvidence}/>}
    {matchedOpenFiles.length > 0 && <details className="ci-record ci-call-record">
      <summary><span>덤프에서 열려 있었음</span><span className="ci-call-more">파일 기록</span></summary>
      <dl>{matchedOpenFiles.map(record => <React.Fragment key={record.database + ':' + record.id}>
        <dt>FD {record.fd}</dt><dd>{record.database} / 레코드 {record.id}</dd>
      </React.Fragment>)}</dl>
    </details>}
    {occurrences && <div className="ci-occurrences" role="group" aria-label="발견 위치">
      <span>발견 위치</span>
      {occurrences.options.map(item => {
        const line = lineOf(item.source);
        const distinct = line && occurrences.options.filter(option => lineOf(option.source) === line).length === 1;
        return <button key={item.id} type="button" aria-pressed={item.id === active?.id} onClick={() => occurrences.select(item)}>
          {distinct ? line + '행' : evidenceLocation(item.source)}
        </button>;
      })}
    </div>}
    {recordView ? null
      : <>
        <div className="ci-code-scroll" ref={codeArea} role="region" aria-label="원문 줄 목록" tabIndex={0}>
          {first > 1 && <div className="ci-gap">앞 {first - 1}행 생략</div>}
          {body.slice(first - 1, last).map((line, index) => {
            const number = first + index;
            const state = number === activeLine ? ' active' : evidenceLines.has(number) ? ' relevant' : '';
            return <div className={'ci-code-row' + state} key={number} id={'evidence-line-' + number}>
              <span className="ci-line-number">{number}</span><code>{highlight(line)}</code>
            </div>;
          })}
          {last < body.length && <div className="ci-gap">뒤 {body.length - last}행 생략</div>}
          {!body.length && <p className="ci-muted-pad">{codeStatus || '표시할 함수 원문이 없습니다.'}</p>}
        </div>
        {active && !callEvidence && <div className="ci-document-foot">{active.credential === 'path' ? '토큰 경로가 있는 코드입니다. 토큰 값은 이 단서로 확인할 수 없습니다.'
          : active.credential === 'literal' ? '복원 코드에서 인증 관련 이름의 변수에 들어간 문자열입니다. 실제 사용 여부는 별도 근거가 필요합니다.'
            : '정적 복원 결과입니다. 접근이나 호출 실행을 확인하려면 실행 기록이 필요합니다.'}</div>}
      </>}
  </section>;
}

function CallDetails({ source }: { source: EvidenceSource }) {
  const { call, argument } = source;
  if (!call) return null;
  const ref = argument?.reference;
  const addressLabel = ref?.basis === 'block_value' || ref?.basis === 'block_prefix' ? '문자열 주소 후보' : '문자열 주소';
  return <details className="ci-record ci-call-record">
    <summary>
      <span>호출 대상 <strong>{call.targetName || call.target || '대상 미복원'}</strong></span>
      <span className="ci-call-more">주소와 근거</span>
    </summary>
    <dl>
      <dt>호출 명령 주소</dt><dd>{call.pc}</dd>
      {call.target && <><dt>대상 주소</dt><dd>{call.target}</dd></>}
      {argument && <><dt>인자 {argument.position}</dt><dd>{argument.expression}</dd></>}
      {ref && <>
        <dt>{addressLabel}</dt><dd>{ref.address}</dd>
        {ref.recoveredText && <><dt>주소에서 복원한 값</dt><dd>{ref.recoveredText}</dd></>}
        {ref.pc && <><dt>참조 명령 주소</dt><dd>{ref.pc}</dd></>}
      </>}
    </dl>
  </details>;
}

function highlight(line: string) {
  return line.split(/("(?:\\.|[^"\\])*"|\/\/.*|\b(?:if|goto|return|func|fn)\b)/g).map((part, index) =>
    index % 2 === 0 ? part : <span key={index} className={'ci-syntax-' + (part.startsWith('"') ? 'string' : part.startsWith('//') ? 'comment' : 'keyword')}>{part}</span>);
}

const root = document.getElementById('root');
if (!root) throw new Error('Investigation root is missing.');
createRoot(root).render(<App />);
