import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CaseSummary, FunctionListItem } from '../src/live/contracts';
import { readJson, readPages, readSaved } from './api';
import { clueAvailabilityPath, codeIndexPath, functionMenuPath, type ClueAvailability, type CodeIndex } from './code-index';
import { processFiles, type AnalysisProcess, type FileEvidence } from './evidence';
import EvidencePanels from './EvidencePanels';
import { failed, useRead, valueOf, type Load } from './useRead';
import { groupProcesses, hasCode, ProcessPicker } from './ProcessPicker';
import '../src/investigation/standalone.css';
import '../src/investigation/style.css';
import './style.css';

const initialParams = new URLSearchParams(location.search);

const loadCase = (signal: AbortSignal) => readSaved<CaseSummary>('/preview-case.json', signal,
  next => readJson<CaseSummary>('/api/v1/case', next));
const loadProcesses = (signal: AbortSignal) => readSaved<AnalysisProcess[]>('/preview-processes.json', signal,
  next => readPages<AnalysisProcess>('/processes', {}, next, 200));
const loadFiles = (signal: AbortSignal) => readJson<FileEvidence>('/file-evidence.json', signal);
const loadClueAvailability = (signal: AbortSignal) => readJson<ClueAvailability>('/' + clueAvailabilityPath, signal);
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
        query={query} onQuery={setQuery} selected={selected} onSelect={setSelected}
        onEvidenceSelect={functionId => setLocation(process.id, functionId)}/>
    </main>
  </>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Investigation root is missing.');
createRoot(root).render(<App />);
