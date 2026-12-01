import { startTransition, useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import EvidencePanels from '../../investigation-preview/EvidencePanels';
import { groupProcesses, hasCode, ProcessPicker } from '../../investigation-preview/ProcessPicker';
import { readJson } from '../../investigation-preview/api';
import type { CallFlow } from '../../investigation-preview/calls';
import { isInvestigationClue, type ClueAvailability, type CodeIndex } from '../../investigation-preview/code-index';
import { codeEvidence, type Pseudocode } from '../../investigation-preview/evidence';
import { Empty, Title, go, href } from '../ui';
import { QueryState, useApi, type LiveScreenProps } from './api';
import { InvestigationSkeleton } from './Skeleton';
import type { CaseRef, FunctionListItem, Page, Process } from './contracts';
import '../investigation/style.css';
import '../../investigation-preview/style.css';
import './CfgInvestigation.css';

type InvestigationUnit = FunctionListItem & {
  pseudocode: Pseudocode | null;
  cfg: CallFlow | null;
  complete: boolean;
};
type ScanState = { index: CodeIndex; offset: number; done: boolean; error: boolean };
const cachedProcessLimit = 4;
const preloadPageLimit = 2;
const initialScan: ScanState = { index: { total: 0, checked: 0, functions: [] }, offset: 0, done: false, error: false };
const cachedScans = new Map<string, ScanState>();
const pendingPages = new Map<string, Promise<ScanState>>();
let preloading = false;

function scanKey(target: string, activeCase: CaseRef) {
  return JSON.stringify([activeCase.case_id, activeCase.run_id, target]);
}

function rememberScan(key: string, scan: ScanState) {
  if (scan.done && scan.index.checked !== scan.index.total) return;
  cachedScans.delete(key);
  cachedScans.set(key, scan);
  const oldest = cachedScans.keys().next().value;
  if (cachedScans.size > cachedProcessLimit && oldest !== undefined) cachedScans.delete(oldest);
}

async function readCluePage(target: string, activeCase: CaseRef, current: ScanState, signal: AbortSignal): Promise<ScanState> {
  const query = new URLSearchParams({ target_id: target, offset: String(current.offset), view: 'investigation' });
  const page = await readJson<Page<InvestigationUnit>>('/api/v1/functions?' + query, signal);
  const offset = current.offset + page.items.length;
  if (page.case_id !== activeCase.case_id || page.run_id !== activeCase.run_id || page.offset !== current.offset
      || (current.offset > 0 && page.total !== current.index.total)
      || (offset < page.total && !page.items.length) || page.items.some(unit => unit.target_id !== target)) {
    throw new Error('분석 대상이 변경되었습니다.');
  }
  signal.throwIfAborted();
  const functions = page.items.flatMap(({ pseudocode, cfg, complete, ...fn }) => {
    const evidence = codeEvidence(pseudocode ?? undefined, cfg ?? undefined).filter(isInvestigationClue);
    const source = pseudocode && { code: pseudocode.code, mode: pseudocode.mode };
    return evidence.length ? [{ ...fn, evidence, source: source ?? undefined }] : [];
  });
  const index = {
    total: page.total,
    checked: current.index.checked + page.items.filter(unit => unit.complete).length,
    functions: functions.length ? [...current.index.functions, ...functions] : current.index.functions,
  };
  return { index, offset, done: offset >= page.total, error: false };
}

function loadCluePage(key: string, target: string, activeCase: CaseRef, current: ScanState) {
  const saved = cachedScans.get(key);
  if (saved && (saved.done || saved.offset > current.offset)) return Promise.resolve(saved);
  const pageKey = JSON.stringify([key, current.offset]);
  const pending = pendingPages.get(pageKey);
  if (pending) return pending;
  const request = readCluePage(target, activeCase, current, AbortSignal.timeout(30_000))
    .then(scan => { rememberScan(key, scan); return scan; })
    .finally(() => { pendingPages.delete(pageKey); });
  pendingPages.set(pageKey, request);
  return request;
}

export async function preloadClues(target: string, activeCase: CaseRef) {
  const key = scanKey(target, activeCase);
  const saved = cachedScans.get(key);
  if (preloading || saved?.done) return;
  preloading = true;
  try {
    let scan = saved ?? initialScan;
    for (let page = 0; page < preloadPageLimit && !scan.done; page++) {
      scan = await loadCluePage(key, target, activeCase, scan);
    }
  } catch {
    // The investigation view can retry a failed background request.
  } finally {
    preloading = false;
  }
}

function useClues(target: string | null, { case_id: caseId, run_id: runId }: CaseRef) {
  const key = target ? scanKey(target, { case_id: caseId, run_id: runId }) : '';
  const [scan, setScan] = useState(() => cachedScans.get(key) ?? initialScan);
  const [attempt, setAttempt] = useState(scan);
  useEffect(() => {
    if (!target || attempt.done) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let current = { ...attempt, error: false };
    const activeCase = { case_id: caseId, run_id: runId };
    const scanTarget = async () => {
      while (!signal.aborted) {
        const next = await loadCluePage(key, target, activeCase, current);
        if (signal.aborted) return;
        current = next;
        startTransition(() => setScan(next));
        if (next.done) return;
      }
    };
    void scanTarget().catch(() => {
      if (!signal.aborted) setScan({ ...current, error: true });
    });
    return () => controller.abort();
  }, [target, key, caseId, runId, attempt]);
  return {
    scan,
    retry: () => {
      setScan({ ...scan, error: false });
      setAttempt(scan);
    },
  };
}

function InvestigationBoard({ process, activeCase, preferredFunction, onAnalyzed }: {
  process: Process; activeCase: CaseRef; preferredFunction: string;
  onAnalyzed: (target: string, hasClues: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const hasStoredRecords = process.code_units !== 0 || hasCode(process);
  const target = hasStoredRecords ? process.target_id : null;
  const { scan, retry } = useClues(target, activeCase);
  const { index, offset, done, error } = scan;
  const found = index.functions.length > 0;
  const complete = done && index.checked === index.total;
  useEffect(() => {
    if (process.target_id && (found || complete)) onAnalyzed(process.target_id, found);
  }, [process.target_id, found, complete, onAnalyzed]);
  const scanning = !!target && !done && !error;
  const status = scanning ? (index.total ? `함수 ${offset} / ${index.total}개 확인 중` : '복원 기록을 읽는 중')
    : done && !complete ? `함수 ${index.total - index.checked}개의 복원 기록을 읽을 수 없습니다.` : '';
  return <>
    {error && <div className="cfg-investigation-state" role="alert">
      <span>복원 기록을 불러오지 못했습니다.</span>
      <button type="button" className="btn" onClick={retry}>다시 불러오기</button>
    </div>}
    <div className="ci-workspace">
      <EvidencePanels process={process} openFiles={[]} index={index} preferredFunction={preferredFunction}
        sourceMode="live" scopeStatus={status} emptyLabel={scanning ? '이 프로세스의 조사 단서를 찾는 중입니다.' : undefined}
        query={query} onQuery={setQuery} selected={selected} onSelect={setSelected}/>
    </div>
  </>;
}

export default function CfgInvestigation({ params, activeCase }: LiveScreenProps) {
  const { process_id: processId, target_id: targetId } = params;
  const list = useApi<Page<Process>>('/processes', { limit: 200 }, 0, true);
  const rows = list.data?.items;
  const listed = processId ? rows?.find(item => item.id === processId) : undefined;
  const exact = useApi<Process>(!listed && processId ? '/processes/' + encodeURIComponent(processId) : undefined);
  const process = processId ? listed ?? exact.data
    : targetId ? rows?.find(item => item.target_id === targetId)
    : rows?.find(hasCode) ?? rows?.[0];
  const mismatch = !!targetId && !!process && process.target_id !== targetId;
  const [availability, setAvailability] = useState<ClueAvailability>({});
  const groups = useMemo(() => groupProcesses(rows ?? [], availability), [rows, availability]);
  const recordClues = useCallback((target: string, hasClues: boolean) => {
    setAvailability(known => known[target] === hasClues ? known : { ...known, [target]: hasClues });
  }, []);

  if (!process && (list.loading || exact.loading)) return <InvestigationSkeleton/>;

  return <div className="cfg-screen live-screen ci-general ci-embedded">
    <Title sub={process && !mismatch && [process.pod_name, process.comm + ' (PID ' + process.pid + ')', process.node_name].filter(Boolean).join(' / ')}
      end={<div className="cfg-page-actions">
        {process && rows && !mismatch && <ProcessPicker groups={groups} selected={process} onPreview={candidate => {
          if (candidate.target_id && hasCode(candidate)) void preloadClues(candidate.target_id, activeCase);
        }} onSelect={id => {
          const selected = rows.find(row => row.id === id);
          if (selected) go('cfg', { view: 'investigation', process_id: selected.id, target_id: selected.target_id });
        }}/>}
        <a className="btn" href={href('cfg', { ...params, view: null, empty: null })}>
          <ArrowLeft size={16} aria-hidden="true"/>CFG로 돌아가기
        </a>
      </div>}>조사 단서</Title>
    {mismatch ? <Empty>요청한 분석 대상과 프로세스의 소속이 일치하지 않습니다.</Empty>
      : process ? <InvestigationBoard key={JSON.stringify([activeCase.case_id, activeCase.run_id, process.id])} process={process} activeCase={activeCase}
        preferredFunction={params.function_id || ''} onAnalyzed={recordClues}/>
      : exact.error ? <QueryState query={exact}>{() => null}</QueryState>
      : list.error ? <QueryState query={list}>{() => null}</QueryState>
      : <Empty>해당 프로세스를 찾을 수 없습니다.</Empty>}
  </div>;
}
