import React, { lazy, Suspense, useEffect, useId, useMemo, useRef } from 'react';
import { Search } from 'lucide-react';
import { Empty, Facts, PanelHead, Title, go, href } from '../ui';
import { CodeLine, RecoveredEditor } from '../RecoveredCode';
import FilterMenu from './FilterMenu';
import { pageSize, usePage, useApi, useScreenPreparation, QueryState, PageNav, shortContainerId, shown, type ApiQuery, type LiveScreenProps } from './api';
import type { ControlFlow, FunctionDetail, FunctionListItem, Page, Process, RecoveredPseudocode, RouteParams } from './contracts';
import codeIcon from '../assets/cfg/code.png';
import { InvestigationSkeleton } from '../Skeleton';
import '../Cfg.css';

const loadInvestigation = () => import('./CfgInvestigation');
const Investigation = lazy(loadInvestigation);

const canvasWidth = 792;
const blockWidth = 230;
const blockHeight = 92;
const rowHeight = 155;
const top = 72;

type FlowEdge = ControlFlow['edges'][number];

function branchLabel(kind: FlowEdge['kind']) {
  return kind === 'branch_true' ? 'true' : kind === 'branch_false' ? 'false' : undefined;
}

function edgeStatusLabel(edge: FlowEdge, hasBlock: boolean) {
  if (edge.status === 'unresolved' || !edge.target) return '미해결';
  if (edge.status === 'external' || !hasBlock) return '함수 외부';
}

function layout(cfg: ControlFlow) {
  const blocks = cfg.blocks || [];
  const byStart = new Set(blocks.map(block => block.start));
  const successors = new Map<string, string[]>();
  for (const edge of cfg.edges || []) {
    const { source, target } = edge;
    if (!target || !byStart.has(source) || edgeStatusLabel(edge, byStart.has(target))) continue;
    const targets = successors.get(source) || [];
    targets.push(target);
    successors.set(source, targets);
  }

  const levels = new Map<string, number>();
  const entry = blocks[0];
  if (entry) {
    const pending = [{ id: entry.start, level: 0 }];
    levels.set(entry.start, 0);
    for (let i = 0; i < pending.length; i++) {
      const { id, level } = pending[i];
      for (const target of successors.get(id) || []) {
        if (levels.has(target)) continue;
        levels.set(target, level + 1);
        pending.push({ id: target, level: level + 1 });
      }
    }
  }
  const detachedLevel = Array.from(levels.values()).reduce((max, level) => Math.max(max, level), -1) + 1;
  const layers: Array<{ block: typeof blocks[number]; index: number }[]> = [];
  blocks.forEach((block, index) => {
    const level = levels.get(block.start) ?? detachedLevel;
    (layers[level] ??= []).push({ block, index });
  });
  const rows = layers.flatMap(layer => {
    const packed = [];
    for (let i = 0; i < layer.length; i += 3) packed.push(layer.slice(i, i + 3));
    return packed;
  });
  const positions = rows.flatMap((row, y) => row.map((item, column) => ({
    ...item, x: (canvasWidth - (row.length * blockWidth + (row.length - 1) * 28)) / 2 + column * (blockWidth + 28),
    y: top + y * rowHeight
  })));
  return { positions, height: Math.max(460, top * 2 + Math.max(0, rows.length - 1) * rowHeight + blockHeight) };
}

function Graph({ cfg, selected, select }: { cfg: ControlFlow; selected?: string; select: (start: string) => void }) {
  const { positions, height } = useMemo(() => layout(cfg), [cfg]);
  const arrow = useId();
  const lookup = new Map(positions.map(item => [item.block.start, item]));
  if (!positions.length) return <Empty>저장된 기본 블록이 없습니다.</Empty>;
  const connections = (cfg.edges || []).flatMap((edge, index) => {
    const a = lookup.get(edge.source), b = edge.target ? lookup.get(edge.target) : undefined;
    if (!a) return [];
    const side = branchLabel(edge.kind);
    const x = a.x + blockWidth / 2 + (side === 'true' ? -57 : side === 'false' ? 57 : 0);
    const y = a.y + blockHeight;
    const color = side === 'true' ? 'blue' : side === 'false' ? 'purple' : 'neutral';
    const status = edgeStatusLabel(edge, !!b);
    let path = 'M' + x + ' ' + y + ' V' + (y + 32);
    if (b && !status) {
      const x2 = b.x + blockWidth / 2;
      const y2 = b.y;
      const bendY = Math.round((y + y2) / 2) + (side === 'false' ? 10 : 0);
      path = b.y - a.y === rowHeight
        ? 'M' + x + ' ' + y + ' V' + bendY + ' H' + x2 + ' V' + y2
        : 'M' + x + ' ' + y + ' V' + (y + 25) + ' H' + (canvasWidth - 12) + ' V' + (y2 - 17) + ' H' + x2 + ' V' + y2;
    }
    const label = [side, status].filter(Boolean).join(' / ');
    return [{ index, path, color, label, x, y: y + 4, status }];
  });

  return <div className="cfg-canvas-scroll live-cfg-graph" role="region" aria-label="함수 제어 흐름도 그래프" tabIndex={0}>
    <div className="cfg-canvas" style={{ height }}>
      <svg className="cfg-edges" viewBox={'0 0 ' + canvasWidth + ' ' + height} preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id={arrow} markerWidth="10" markerHeight="12" refX="8" refY="6" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M2 2 L8 6 L2 10" fill="none" stroke="context-stroke" strokeWidth="2"/>
          </marker>
        </defs>
        {connections.map(({ index, path, color, status }) =>
          <path key={index} className={'cfg-edge-' + color + (status ? ' cfg-edge-incomplete' : '')}
            d={path} markerEnd={status ? undefined : 'url(#' + arrow + ')'}/>)}
      </svg>
      {connections.map(({ index, label, x, y, status }) => label && <span key={index} className="cfg-branch-label" aria-hidden="true"
        data-incomplete={status ? '' : undefined} style={{ left: 100 * x / canvasWidth + '%', top: y }}>
        {label}
      </span>)}
      {positions.map(({ block, index, x, y }) => <button key={block.start} type="button" className="cfg-block"
        style={{ left: 100 * x / canvasWidth + '%', width: 100 * blockWidth / canvasWidth + '%', height: blockHeight, top: y }}
        aria-pressed={block.start === selected} onClick={() => select(block.start)}>
        <span className="cfg-block-title mono">B{index}<span>{block.start}</span></span>
        <code>{block.assembly?.length ? block.assembly.map(({ mnemonic, operands }, row) => <span key={row}>
          <span title={mnemonic}>{mnemonic}{operands && ' '}</span><span title={operands}>{operands}</span>
        </span>) : '—'}</code>
      </button>)}
    </div>
  </div>;
}

function inBlock(pc: string, start: string, end?: string) {
  try {
    const address = BigInt(pc);
    return address >= BigInt(start) && (end ? address < BigInt(end) : address === BigInt(start));
  } catch {
    return false;
  }
}

function blockPseudocode(source: RecoveredPseudocode, start: string, end?: string) {
  if (source.mode === 'machine_listing' || !Array.isArray(source.line_map)) return '';
  const lines = source.code.split(/\r?\n/);
  const matches = new Set<number>();
  for (const entry of source.line_map) {
    if (!entry) continue;
    const { line, pcs } = entry;
    if (Number.isInteger(line) && line > 0 && line <= lines.length && Array.isArray(pcs) &&
        pcs.some(pc => inBlock(pc, start, end))) matches.add(line);
  }
  return Array.from(matches).sort((a, b) => a - b).map(line => lines[line - 1])
    .filter(text => text.trim() && !text.trimStart().startsWith('//')).join('\n');
}

function BlockDetails({ cfg, source, start, processId, blockLink }: {
  cfg?: ControlFlow; source: ApiQuery<FunctionDetail>; start?: string; processId?: string; blockLink: (start: string) => string;
}) {
  const blocks = cfg?.blocks || [];
  const block = blocks.find(block => block.start === start);
  const edges = (cfg?.edges || []).filter(edge => edge.source === start);
  const calls = block ? (cfg?.calls || []).filter(call => inBlock(call.pc, block.start, block.end)) : [];
  return <section className="panel cfg-inspector">
    <PanelHead title="블록 상세"/>
    {block ? <div className="cfg-detail-content">
      <h3 className="mono">B{blocks.indexOf(block)} <span>{block.start}</span></h3>
      <small className="mono cfg-range">{[block.start, block.end].filter(Boolean).join(' – ')}</small>
      <Facts items={[
        ['호출 함수', calls.length ? calls.map(call => shown(call.target_name || call.target)).join(', ') : '—'],
        ['후속 블록', edges.length ? edges.map((edge, index) => {
          const next = blocks.findIndex(item => item.start === edge.target);
          const side = branchLabel(edge.kind);
          const status = edgeStatusLabel(edge, next !== -1);
          return <React.Fragment key={index}>{index > 0 && ', '}{side && side + ' '}{status
            ? <span className="amber">{status}{edge.target && ' (' + edge.target + ')'}</span>
            : edge.target && <a href={blockLink(edge.target)}>B{next}</a>}</React.Fragment>;
        }) : block.terminator === 'return' ? '함수 종료' : '—'],
        ...(block.goroutine_ids?.length ? [['고루틴', 'goid ' + block.goroutine_ids.join(', ')] as const] : []),
        ['원본 레코드', cfg?.record_id ? <span className="cfg-record-id" title={cfg.record_id}>{cfg.record_id}</span> : '—']
      ]}/>
      <div className="cfg-snippet">
        <h4>복원 의사코드</h4>
        <QueryState query={source}>{detail => {
          if (detail.available && detail.view === 'pseudocode' && detail.pseudocode.mode === 'machine_listing') {
            return <pre>이 함수에는 어셈블리 목록이 저장되어 있습니다.</pre>;
          }
          const code = detail.available && detail.view === 'pseudocode' && blockPseudocode(detail.pseudocode, block.start, block.end);
          return <pre tabIndex={code ? 0 : undefined}>{code ? code.split(/\r?\n/).map((line, index) =>
            <React.Fragment key={index}>{index > 0 && '\n'}<CodeLine text={line}/></React.Fragment>
          ) : '이 블록에 대응하는 의사코드가 없습니다.'}</pre>;
        }}</QueryState>
      </div>
      {processId && <a className="btn cfg-process-link" href={href('workload', { process_id: processId })}>소속 프로세스</a>}
    </div> : <Empty>{cfg?.blocks?.length ? '저장된 블록을 선택하세요.' : '표시할 블록이 없습니다.'}</Empty>}
  </section>;
}

export default function Cfg(props: LiveScreenProps) {
  return props.params.view === 'investigation' ? <InvestigationRoute {...props}/> : <CfgGraph {...props}/>;
}

function InvestigationRoute(props: LiveScreenProps) {
  if (useScreenPreparation(props.onPrepared)) return null;
  return <Suspense fallback={<InvestigationSkeleton/>}>
    <Investigation {...props}/>
  </Suspense>;
}

function CfgGraph({ params, activeCase, onPrepared }: LiveScreenProps) {
  const page = usePage(params);
  const targetPage = usePage({ page: params.target_page });
  const view = params.view === 'pseudocode' ? 'pseudocode' : 'cfg';
  const allFunctions = params.functions === 'all';
  const pickerRef = useRef<HTMLDetailsElement>(null);
  const emptyEditor = view === 'pseudocode' && params.empty === '1' && !params.function_id;
  const targets = useApi<Page<Process>>('/processes', {
    has_target: true, view: 'cfg', scope: allFunctions ? 'all' : 'key',
    limit: pageSize, offset: (targetPage - 1) * pageSize
  });
  const process = useApi<Process>(params.process_id && '/processes/' + encodeURIComponent(params.process_id));
  const requestedFunction = params.function_id && '/functions/' + encodeURIComponent(params.function_id);
  const functionOnly = !!requestedFunction && !params.target_id && !params.process_id;
  const linkedDetail = useApi<FunctionDetail>(functionOnly ? requestedFunction : null, { view });
  const candidates = targets.data?.items || [];
  const orderedCandidates = view === 'cfg' ? [...candidates].sort((a, b) =>
    Number((b.cfg_units ?? 0) > 0) - Number((a.cfg_units ?? 0) > 0)) : candidates;
  const defaultTarget = orderedCandidates.find(p => view === 'cfg' ? p.cfg_units : p.code_units);
  const scopeConflict = !!(params.target_id && process.data && process.data.target_id !== params.target_id);
  let target = params.target_id || defaultTarget?.target_id;
  if (params.process_id) target = scopeConflict ? null : process.data?.target_id ?? null;
  else if (functionOnly) target = linkedDetail.data?.target_id ?? null;
  const activeProcess = process.data?.target_id === target ? process.data : orderedCandidates.find(p => p.target_id === target);
  const functions = useApi<Page<FunctionListItem> & { unfiltered_total: number }>(target ? '/functions' : null, {
    target_id: target, view, scope: allFunctions ? 'all' : 'key', limit: pageSize, offset: (page - 1) * pageSize
  });
  const items = functions.data?.items || [];
  const availableItems = items.filter(fn => fn.representations?.some(kind => view === 'cfg'
    ? kind.startsWith('control_flow:') : kind.startsWith('pseudocode:') || kind.startsWith('rust_like:')));
  const id = target && !emptyEditor ? params.function_id || availableItems[0]?.id : undefined;
  const functionPath = id && '/functions/' + encodeURIComponent(id);
  const scopedDetail = useApi<FunctionDetail>(functionOnly ? null : functionPath, { view, target_id: target });
  const detail = functionOnly ? linkedDetail : scopedDetail;
  const currentDetail = detail.data && detail.data.target_id === target ? detail.data : undefined;
  const code = currentDetail?.available && currentDetail.view === 'pseudocode' ? currentDetail.pseudocode.code : undefined;
  const source = useMemo(() => code?.split(/\r?\n/), [code]);
  const link = (changes: RouteParams) => href('cfg', { ...params, target_id: target, ...changes });
  const selectFunction = (id?: string) => link({ function_id: id, unit: null, block: null, empty: id ? null : 1 });
  const scopeLink = (all: boolean) => link({ functions: all ? 'all' : null, page: null, unit: null, function_id: null, empty: null, block: null });
  const scopeSwitch = <div className="cfg-function-scope" role="group" aria-label="함수 표시 범위">
    <a href={scopeLink(false)} aria-current={!allFunctions ? 'true' : undefined}>주요 함수</a>
    <a href={scopeLink(true)} aria-current={allFunctions ? 'true' : undefined}>전체 함수</a>
  </div>;
  const cfg = currentDetail?.available && currentDetail.view === 'cfg' ? currentDetail.cfg : undefined;
  const selected = cfg?.blocks?.find(block => block.start === params.block)?.start || cfg?.blocks?.[0]?.start;
  const blockSource = useApi<FunctionDetail>(view === 'cfg' && currentDetail ? functionPath : null, {
    view: 'pseudocode', target_id: functionOnly ? undefined : target
  });
  const preparing = useScreenPreparation(onPrepared, targets, process, functions, detail, blockSource);
  const { case_id: caseId, run_id: runId } = activeCase;
  const preloadTarget = !preparing && view === 'cfg' && !scopeConflict && !functions.loading
    && !detail.loading && !blockSource.loading && target
    && (activeProcess?.code_units !== 0 || (activeProcess.cfg_units ?? 0) > 0) ? target : undefined;
  useEffect(() => {
    if (!preloadTarget) return;
    let active = true;
    void loadInvestigation().then(({ preloadClues }) => {
      if (active) return preloadClues(preloadTarget, { case_id: caseId, run_id: runId });
    }).catch(() => {});
    return () => { active = false; };
  }, [preloadTarget, caseId, runId]);
  if (preparing) return null;
  if (scopeConflict) return <div className="cfg-screen live-screen">
    <Title>CFG</Title><Empty>요청한 분석 대상과 프로세스의 소속이 일치하지 않습니다.</Empty>
  </div>;
  const sourceDetail = view === 'pseudocode' ? currentDetail : blockSource.data;
  const storedText = sourceDetail?.available && sourceDetail.view === 'pseudocode' && sourceDetail.target_id === target
    ? sourceDetail.pseudocode : undefined;
  const assembly = storedText?.mode === 'machine_listing';
  const nonempty = (value: string | null | undefined): value is string => Boolean(value);
  const header = activeProcess ? [
    activeProcess.pod_name, activeProcess.container_name || (activeProcess.container_id && 'ID ' + shortContainerId(activeProcess.container_id)),
    activeProcess.comm + ' (PID ' + activeProcess.pid + ')'
  ].filter(nonempty).join(' / ') : undefined;
  const runtime = activeProcess && [
    activeProcess.comm, [activeProcess.runtime_family, activeProcess.runtime_version].filter(nonempty).join(' '),
    activeProcess.node_name
  ].filter(nonempty).join(' / ');
  const sourceStatus = <>{!emptyEditor && !id && !targets.loading && !functions.loading && !process.error && !detail.error && !targets.error && !functions.error &&
    <Empty>{target && !allFunctions && functions.data?.unfiltered_total ? <>주요 함수 기준에 맞는 함수가 없습니다. <a className="cfg-all-functions" href={scopeLink(true)}>전체 함수 보기</a></> :
      target ? view === 'cfg' ? '선택한 대상에 저장된 CFG가 없습니다.' : '선택한 대상에 저장된 의사코드가 없습니다.'
      : view === 'cfg' ? '저장된 CFG 복원 결과가 없습니다.' : '저장된 의사코드가 없습니다.'}</Empty>}
    {!!targets.error && <QueryState query={targets}>{() => null}</QueryState>}
    {!!process.error && <QueryState query={process}>{() => null}</QueryState>}
    {!!functions.error && <QueryState query={functions}>{() => null}</QueryState>}
    <QueryState query={detail}>{unit => unit.target_id !== target
      ? <Empty>선택한 분석 대상의 함수로 확인되지 않았습니다.</Empty>
      : !unit.available && <Empty>해당 복원 결과가 저장되지 않았습니다.</Empty>}</QueryState></>;
  const targetFilter = <QueryState query={targets}>{data => <div>
    <label className="live-filter">분석 대상
      <select value={target || ''} onChange={event => go('cfg', { target_id: event.target.value, view, functions: params.functions, target_page: targetPage })}>
        {!target && <option value="">대상 선택</option>}
        {target && !data.items.some(p => p.target_id === target) && <option value={target}>{activeProcess?.comm || target}</option>}
        {data.items.flatMap(p => p.target_id ? [<option key={p.id} value={p.target_id}>
          {p.comm} / PID {p.pid} / {p.node_name}
        </option>] : [])}
      </select>
    </label>
    {data.total > data.limit && <PageNav dragSelector=".live-filter" page={targetPage} data={data}
      go={next => go('cfg', { ...params, target_id: target, target_page: next })}/>}
  </div>}</QueryState>;
  const functionPager = (dragSelector: string, scopeSelector?: string) => <QueryState query={functions}>{data =>
    data.total > data.limit ? <PageNav dragSelector={dragSelector} scopeSelector={scopeSelector} page={page} data={data}
      go={next => go('cfg', {
        ...params, target_id: target, page: next,
        ...(view === 'pseudocode' ? { function_id: id } : { function_id: null, block: null })
      })}/> : null}</QueryState>;
  const targetOptions = orderedCandidates.reduce<{ id: string; name: string; muted: boolean }[]>((options, p) => {
    if (p.target_id && !options.some(option => option.id === p.target_id)) {
      options.push({
        id: p.target_id, name: p.comm + ' / PID ' + p.pid + ' / ' + p.node_name,
        muted: (p.cfg_units ?? 0) === 0
      });
    }
    return options;
  }, []);
  if (target && !targetOptions.some(option => option.id === target)) {
    const option = {
      id: target,
      name: activeProcess ? activeProcess.comm + ' / PID ' + activeProcess.pid + ' / ' + activeProcess.node_name : target,
      muted: !!activeProcess && (activeProcess.cfg_units ?? 0) === 0
    };
    if (option.muted) targetOptions.push(option);
    else targetOptions.unshift(option);
  }
  const functionOptions = availableItems.map(fn => ({ id: fn.id, name: fn.name }));
  if (id && currentDetail?.available && !functionOptions.some(option => option.id === id)) {
    functionOptions.unshift({ id, name: currentDetail.name });
  }
  const selectedFunction = id && (functionOptions.some(option => option.id === id)) ? id : undefined;
  const closePicker = () => {
    if (!pickerRef.current) return;
    pickerRef.current.open = false;
    pickerRef.current.querySelector<HTMLElement>(':scope > summary')?.focus();
  };
  const cfgTargetFilter = <QueryState query={targets}>{data => <div>
    <FilterMenu name="분석 대상" options={targetOptions} selected={target || undefined} allLabel="대상 선택" includeAll={false}
      onChange={value => {
        closePicker();
        go('cfg', { target_id: value, view, functions: params.functions, target_page: targetPage });
      }}/>
    {data.total > data.limit && <PageNav dragSelector=".live-filter-trigger, .live-filter-options" page={targetPage} data={data}
      go={next => go('cfg', { ...params, target_id: target, target_page: next })}/>}
  </div>}</QueryState>;
  const functionPicker = <details className="live-cfg-picker" ref={pickerRef}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        closePicker();
      }
    }}>
    <summary className="btn">함수 탐색</summary>
    <div className="live-cfg-options">
      {scopeSwitch}
      {cfgTargetFilter}
      <div>
        <QueryState query={functions}>{() => <FilterMenu name="함수" options={functionOptions}
          selected={selectedFunction} allLabel="함수 선택" includeAll={false} onChange={value => {
            closePicker();
            go('cfg', { ...params, target_id: target, function_id: value, block: null });
          }}/>}</QueryState>
        {functionPager('.live-filter-trigger, .live-filter-options')}
      </div>
    </div>
  </details>;

  if (view === 'pseudocode') {
    const entries = availableItems.map(item => ({ id: item.id, name: item.name, address: item.start_addr }));
    const current = entries.find(item => item.id === id) ?? (currentDetail && {
      id: currentDetail.id, name: currentDetail.name, address: currentDetail.start_addr ?? null
    });
    return <RecoveredEditor processName={activeProcess?.comm || '함수 탐색'} targetId={target}
      entries={entries} selectedId={id} selected={current}
      total={functions.data?.total ?? entries.length} source={source} assembly={assembly}
      state={emptyEditor && !targets.error && !process.error && !functions.error ? undefined : sourceStatus}
      controls={<div className="live-code-controls">{targetFilter}{scopeSwitch}
        {functionPager('.explorer-items, .explorer-summary', '.function-explorer')}
      </div>}
      codeLink={selectFunction} graphLink={link({ function_id: id, view: null, empty: null })}/>;
  }

  return <div className="cfg-screen live-screen cfg-graph-screen">
    <Title sub={header} end={<div className="cfg-page-actions">
      {!!cfg?.blocks?.length && id && storedText && <a className="btn primary cfg-code-link" href={link({ function_id: id, view: 'pseudocode', block: selected })}>
        <img src={codeIcon} width="17" height="17" alt=""/>{assembly ? '어셈블리 목록' : '함수별 의사코드'}
      </a>}
      {target && <a className="btn primary cfg-code-link" href={link({
        view: 'investigation', process_id: params.process_id || activeProcess?.id, function_id: id, block: selected,
      })}><Search size={17} aria-hidden="true"/>조사 단서</a>}
    </div>}>CFG</Title>
    <div className="cfg-layout">
      <section className="panel cfg-flow-panel">
        <PanelHead title={cfg?.blocks?.length ? currentDetail?.name || '함수 제어 흐름도' : '함수 제어 흐름도'}
          sub={[runtime, cfg?.cfg_closed === false && '미해결 분기 있음'].filter(Boolean).join(' / ')}
          end={functionPicker}/>
        <div className="live-cfg-flow">
          {cfg ? <Graph cfg={cfg} selected={selected} select={block => go('cfg', {
            ...params, target_id: target, function_id: id, block
          })}/> : !detail.loading && sourceStatus}
        </div>
      </section>
      <BlockDetails cfg={cfg} source={blockSource} start={selected} processId={activeProcess?.id}
        blockLink={block => link({ function_id: id, block })}/>
    </div>
  </div>;
}
