import React, { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { Empty, Facts, PanelHead, Pending, Title, go, href } from '../ui';
import { CodeLine, RecoveredEditor } from '../RecoveredCode';
import { SkeletonFacts, SkeletonLine } from '../Skeleton';
import FilterMenu from './FilterMenu';
import { pageSize, usePage, useApi, QueryState, PageNav, shortContainerId, shown, type ApiQuery, type LiveScreenProps } from './api';
import type { ControlFlow, FunctionDetail, FunctionListItem, Page, Process, RecoveredPseudocode, RouteParams } from './contracts';
import codeIcon from '../assets/cfg/code.png';
import '../Cfg.css';

const Investigation = lazy(() => import('./CfgInvestigation'));

const canvasWidth = 792;
const blockWidth = 230;
const blockHeight = 92;
const rowHeight = 155;
const top = 72;

function blockPosition(x: number, y: number) {
  return { left: 100 * x / canvasWidth + '%', width: 100 * blockWidth / canvasWidth + '%', height: blockHeight, top: y };
}

type FlowEdge = ControlFlow['edges'][number];

function branchLabel(kind: FlowEdge['kind']) {
  return kind === 'branch_true' ? 'true' : kind === 'branch_false' ? 'false' : undefined;
}

function edgeStatusLabel(edge: FlowEdge, hasBlock: boolean) {
  if (!edge.target) return 'Unresolved';
  if (edge.status === 'unresolved') return edge.target_scope === 'internal' ? 'Unresolved in function' : 'Unresolved';
  if (edge.target_scope === 'external' || edge.status === 'external' || edge.kind === 'tail_call') return 'Outside function';
  if (!hasBlock) return edge.target_scope === 'internal' ? 'Unresolved in function' : 'Unresolved';
}

function layout(cfg: ControlFlow, selected?: string) {
  const blocks = cfg.blocks || [];
  const byStart = new Set(blocks.map(block => block.start));
  const referenced = new Set<string>();
  const successors = new Map<string, string[]>();
  for (const edge of cfg.edges || []) {
    const { source, target } = edge;
    referenced.add(source);
    if (target) referenced.add(target);
    if (!target || !byStart.has(source) || edgeStatusLabel(edge, byStart.has(target))) continue;
    const targets = successors.get(source) || [];
    targets.push(target);
    successors.set(source, targets);
  }
  const calls = cfg.calls || [];
  for (const call of calls) {
    if (call.target) referenced.add(call.target);
  }

  // Consecutive INT3 blocks at the end of the function can be alignment padding.
  let paddingStart = blocks.length;
  while (paddingStart > 1) {
    const block = blocks[paddingStart - 1];
    const next = blocks[paddingStart];
    if (block.terminator !== 'trap' || !block.end || (next && block.end !== next.start) ||
      !block.assembly?.length || block.instructions !== block.assembly.length ||
      block.assembly.some(({ mnemonic }) => mnemonic.toLowerCase() !== 'int3')) break;
    paddingStart--;
  }
  const hasPaddingRun = blocks.length - paddingStart > 1;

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
    const empty = !block.assembly?.length && !block.instructions && (!block.terminator || block.terminator === 'unknown');
    const padding = hasPaddingRun && index >= paddingStart;
    if (index > 0 && (empty || padding) && block.start !== selected && !referenced.has(block.start) &&
      !block.goroutine_ids?.length && !calls.some(call => inBlock(call.pc, block.start, block.end))) return;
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
  const { positions, height } = useMemo(() => layout(cfg, selected), [cfg, selected]);
  const arrow = useId();
  const lookup = new Map(positions.map(item => [item.block.start, item]));
  if (!positions.length) return <Empty>No basic blocks were saved.</Empty>;
  const branchTargets = new Map<string, { true?: number; false?: number }>();
  for (const edge of cfg.edges || []) {
    const branch = branchLabel(edge.kind);
    const target = edge.target ? lookup.get(edge.target) : undefined;
    if (!branch || !target || edgeStatusLabel(edge, true)) continue;
    const pair = branchTargets.get(edge.source) ?? {};
    pair[branch] = target.x;
    branchTargets.set(edge.source, pair);
  }
  const connections = (cfg.edges || []).flatMap((edge, index) => {
    const a = lookup.get(edge.source), b = edge.target ? lookup.get(edge.target) : undefined;
    if (!a) return [];
    const side = branchLabel(edge.kind);
    const pair = branchTargets.get(edge.source);
    const trueX = pair?.true, falseX = pair?.false;
    const hasPair = trueX != null && falseX != null;
    const reversed = hasPair && trueX > falseX;
    // Both branches leave from the same left-to-right order as their destination blocks.
    const left = side === (reversed ? 'false' : 'true');
    const x = a.x + blockWidth / 2 + (side ? (left ? -57 : 57) : 0);
    const y = a.y + blockHeight;
    const color = side === 'true' ? 'blue' : side === 'false' ? 'purple' : 'neutral';
    const status = edgeStatusLabel(edge, !!b);
    let path = 'M' + x + ' ' + y + ' V' + (y + 32);
    if (b && !status) {
      const x2 = b.x + blockWidth / 2;
      const y2 = b.y;
      const railX = left ? 12 : canvasWidth - 12;
      if (b.y - a.y === rowHeight) {
        // Place the outer bend first when both branches travel left through the same gap.
        const bothTargetsLeft = hasPair && Math.max(trueX, falseX) < a.x - 57;
        const bendOffset = side && hasPair ? (left === bothTargetsLeft ? -5 : 5) : 0;
        const bendY = Math.round((y + y2) / 2) + bendOffset;
        path = `M${x} ${y} V${bendY} H${x2} V${y2}`;
      } else {
        path = `M${x} ${y} V${y + 25} H${railX} V${y2 - 17} H${x2} V${y2}`;
      }
    }
    const label = [side, status].filter(Boolean).join(' / ');
    return [{ index, path, color, label, x, y: y + 4, status }];
  });

  return <div className="cfg-canvas-scroll live-cfg-graph" role="region" aria-label="Function control flow graph" tabIndex={0}>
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
        style={blockPosition(x, y)}
        aria-pressed={block.start === selected} onClick={() => select(block.start)}>
        <span className="cfg-block-title mono">B{index}<span>{block.start}</span></span>
        <code>{block.assembly?.length ? block.assembly.map(({ mnemonic, operands }, row) => <span key={row}>
          <span title={mnemonic}>{mnemonic}{operands && ' '}</span><span title={operands}>{operands}</span>
        </span>) : 'N/A'}</code>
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

function GraphSkeleton() {
  const center = (canvasWidth - blockWidth) / 2;
  const positions = [[center, top], [center - 129, top + rowHeight], [center + 129, top + rowHeight]];
  return <div className="cfg-canvas-scroll live-cfg-graph cfg-graph-skeleton" aria-busy="true">
    <Pending label="Loading control flow graph"/>
    <div className="cfg-canvas" aria-hidden="true">
      {positions.map(([x, y]) => <div className="cfg-block" key={x}
        style={blockPosition(x, y)}>
        <span className="cfg-block-title"><SkeletonLine size="medium"/></span>
        <code><SkeletonLine size="wide"/><SkeletonLine size="short"/></code>
      </div>)}
    </div>
  </div>;
}

function SourceSkeleton() {
  return <div aria-busy="true">
    <Pending label="Loading function source"/>
    <ol className="cfg-source-skeleton" aria-hidden="true">
      {(['medium', 'wide', 'short', 'wide', 'medium', 'short'] as const).map((size, index) =>
        <li key={index}><span className="source-number">{index + 1}</span><SkeletonLine size={size}/></li>)}
    </ol>
  </div>;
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

const blockFactLabels = ['Called functions', 'Successors', 'Source record'] as const;

function SnippetSkeleton() {
  return <pre className="cfg-snippet-skeleton" aria-hidden="true">
    <SkeletonLine size="wide"/><SkeletonLine size="medium"/><SkeletonLine size="short"/>
  </pre>;
}

function BlockDetails({ cfg, source, start, processId, blockLink, waiting, hasPreview, hasSource, inert }: {
  cfg?: ControlFlow; source: ApiQuery<FunctionDetail>; start?: string; processId?: string; blockLink: (start: string) => string;
  waiting: boolean; hasPreview: boolean; hasSource: boolean; inert?: boolean;
}) {
  const blocks = cfg?.blocks || [];
  const block = blocks.find(block => block.start === start);
  const edges = (cfg?.edges || []).filter(edge => edge.source === start);
  const calls = block ? (cfg?.calls || []).filter(call => inBlock(call.pc, block.start, block.end)) : [];
  return <section className="panel cfg-inspector" aria-busy={waiting} inert={inert}>
    <PanelHead title="Block Details"/>
    {block ? <div className="cfg-detail-content">
      <h3 className="mono">B{blocks.indexOf(block)} <span>{block.start}</span></h3>
      <small className="mono cfg-range">{[block.start, block.end].filter(Boolean).join(' – ')}</small>
      <Facts items={[
        [blockFactLabels[0], calls.length ? calls.map(call => shown(call.target_name || call.target)).join(', ') : 'N/A'],
        [blockFactLabels[1], edges.length ? edges.map((edge, index) => {
          const next = blocks.findIndex(item => item.start === edge.target);
          const side = branchLabel(edge.kind);
          const status = edgeStatusLabel(edge, next !== -1);
          return <React.Fragment key={index}>{index > 0 && ', '}{side && side + ' '}{status
            ? <span className="amber">{status}{edge.target && ' (' + edge.target + ')'}</span>
            : edge.target && <a href={blockLink(edge.target)}>B{next}</a>}</React.Fragment>;
        }) : block.terminator === 'trap' ? 'Trap instruction' : block.terminator === 'return' ? 'Function return' : 'N/A'],
        ...(block.goroutine_ids?.length ? [['Goroutines', 'goid ' + block.goroutine_ids.join(', ')] as const] : []),
        [blockFactLabels[2], cfg?.record_id ? <span className="cfg-record-id" title={cfg.record_id}>{cfg.record_id}</span> : 'N/A']
      ]}/>
      <div className="cfg-snippet">
        <h4>Recovered pseudocode</h4>
        <QueryState language="en" query={source} fallback={source.loading && <>
          <Pending label="Loading block source"/>
          {hasSource && <SnippetSkeleton/>}
        </>}>{detail => {
          if (detail.available && detail.view === 'pseudocode' && detail.pseudocode.mode === 'machine_listing') {
            return <pre>This function was recovered as an assembly listing.</pre>;
          }
          const code = detail.available && detail.view === 'pseudocode' && blockPseudocode(detail.pseudocode, block.start, block.end);
          return <pre tabIndex={code ? 0 : undefined}>{code ? code.split(/\r?\n/).map((line, index) =>
            <React.Fragment key={index}>{index > 0 && '\n'}<CodeLine text={line}/></React.Fragment>
          ) : 'No pseudocode maps to this block.'}</pre>;
        }}</QueryState>
      </div>
      {processId && <a className="btn primary detail-action cfg-process-link" href={href('workload', { process_id: processId })}>View Process</a>}
    </div> : waiting ? <>
      <Pending label="Loading block details"/>
      {hasPreview && <div className="cfg-detail-content" aria-hidden="true">
        <h3 className="mono"><SkeletonLine size="short"/></h3>
        <small className="mono cfg-range"><SkeletonLine size="medium"/></small>
        <SkeletonFacts labels={blockFactLabels}/>
        <div className="cfg-snippet">
          <h4>Recovered pseudocode</h4>
          {hasSource && <SnippetSkeleton/>}
        </div>
        {processId && <span className="btn primary detail-action cfg-process-link">View Process</span>}
      </div>}
    </> : <Empty>{cfg?.blocks?.length ? 'Select a block to inspect it.' : 'No blocks to display.'}</Empty>}
  </section>;
}

export default function Cfg(props: LiveScreenProps) {
  if (props.params.view !== 'investigation') return <CfgGraph {...props}/>;
  return <Suspense fallback={<div className="cfg-screen live-screen"><Title>Investigation Clues</Title></div>}>
    <Investigation {...props}/>
  </Suspense>;
}

function CfgGraph({ params }: LiveScreenProps) {
  const page = usePage(params);
  const targetPage = usePage({ page: params.target_page });
  const view = params.view === 'pseudocode' ? 'pseudocode' : 'cfg';
  const allFunctions = params.functions === 'all';
  const pickerRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const picker = pickerRef.current;
      if (picker?.open && event.target instanceof Node && !picker.contains(event.target)) picker.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);
  const emptyEditor = view === 'pseudocode' && params.empty === '1' && !params.function_id;
  const targets = useApi<Page<Process>>('/processes', {
    has_target: true, view, scope: allFunctions ? 'all' : 'key',
    limit: pageSize, offset: (targetPage - 1) * pageSize
  });
  const process = useApi<Process>(params.process_id && '/processes/' + encodeURIComponent(params.process_id));
  const requestedFunction = params.function_id && '/functions/' + encodeURIComponent(params.function_id);
  const functionOnly = !!requestedFunction && !params.target_id && !params.process_id;
  const linkedDetail = useApi<FunctionDetail>(functionOnly ? requestedFunction : null, { view });
  const candidates = targets.data?.items || [];
  const defaultTarget = candidates.find(p => view === 'cfg' ? p.cfg_units : p.source_units)
    ?? candidates.find(p => p.unreadable_units || (view === 'cfg' && p.source_units));
  const scopeConflict = !!(params.target_id && process.data && process.data.target_id !== params.target_id);
  let target = params.target_id || defaultTarget?.target_id;
  if (params.process_id) target = scopeConflict ? null : process.data?.target_id ?? null;
  else if (functionOnly) target = linkedDetail.data?.target_id ?? null;
  const activeProcess = process.data?.target_id === target ? process.data : candidates.find(p => p.target_id === target);
  const functions = useApi<Page<FunctionListItem> & { unfiltered_total: number; unreadable_total: number }>(target ? '/functions' : null, {
    target_id: target, view, scope: allFunctions ? 'all' : 'key', limit: pageSize, offset: (page - 1) * pageSize
  });
  const availableItems = functions.data?.items || [];
  const id = target && !emptyEditor ? params.function_id || availableItems[0]?.id : undefined;
  const functionPath = id && '/functions/' + encodeURIComponent(id);
  const scopedDetail = useApi<FunctionDetail>(functionOnly ? null : functionPath, { view, target_id: target });
  const detail = functionOnly ? linkedDetail : scopedDetail;
  const waiting = !emptyEditor && (detail.loading || (!id && (targets.loading || functions.loading || process.loading)));
  const listedFunction = availableItems.find(item => item.id === id);
  const hasSource = listedFunction?.representations?.some(representation => !representation.startsWith('control_flow:')) ?? false;
  const pendingFunction = detail.loading && (view === 'cfg'
    ? listedFunction?.representations?.some(representation => representation.startsWith('control_flow:'))
    : hasSource) ? listedFunction : undefined;
  const currentDetail = detail.data && detail.data.target_id === target ? detail.data : undefined;
  const code = currentDetail?.available && currentDetail.view === 'pseudocode' ? currentDetail.pseudocode.code : undefined;
  const source = useMemo(() => code?.split(/\r?\n/), [code]);
  const link = (changes: RouteParams) => href('cfg', { ...params, target_id: target, ...changes });
  const selectFunction = (id?: string) => link({ function_id: id, unit: null, block: null, empty: id ? null : 1 });
  const scopeLink = (all: boolean) => link({ functions: all ? 'all' : null, page: null, unit: null, function_id: null, empty: null, block: null });
  const scopeSwitch = <div className="cfg-function-scope" role="group" aria-label="Function scope">
    <a href={scopeLink(false)} aria-current={!allFunctions ? 'true' : undefined}>Key functions</a>
    <a href={scopeLink(true)} aria-current={allFunctions ? 'true' : undefined}>All functions</a>
  </div>;
  const cfg = currentDetail?.available && currentDetail.view === 'cfg' ? currentDetail.cfg : undefined;
  const selected = cfg?.blocks?.find(block => block.start === params.block)?.start || cfg?.blocks?.[0]?.start;
  const blockSource = useApi<FunctionDetail>(view === 'cfg' ? functionPath : null, {
    view: 'pseudocode', target_id: functionOnly ? undefined : target
  });
  const lastGraph = useRef<{ target: string; id: string; name: string; cfg: ControlFlow; start?: string; source: ApiQuery<FunctionDetail> }>(undefined);
  useLayoutEffect(() => {
    if (cfg?.blocks.length && target && id && currentDetail) {
      lastGraph.current = { target, id, name: currentDetail.name, cfg, start: selected, source: blockSource };
    }
  }, [cfg, target, id, currentDetail, selected, blockSource]);
  const previous = lastGraph.current;
  const retained = view === 'cfg' && detail.loading && id && previous?.target === target && previous?.id !== id
    ? previous : undefined;
  const visibleGraph = cfg ?? retained?.cfg;
  const visibleId = retained?.id ?? id;
  const visibleBlock = retained?.start ?? selected;
  if (scopeConflict) return <div className="cfg-screen live-screen">
    <Title>CFG</Title><Empty>The selected process belongs to a different target.</Empty>
  </div>;
  const sourceDetail = view === 'pseudocode' ? currentDetail : (retained?.source ?? blockSource).data;
  const storedText = sourceDetail?.available && sourceDetail.view === 'pseudocode' && sourceDetail.target_id === target
    ? sourceDetail.pseudocode : undefined;
  const assembly = storedText?.mode === 'machine_listing';
  const sourceLink = storedText && visibleId
    ? link({ function_id: visibleId, view: 'pseudocode', block: visibleBlock })
    : activeProcess?.source_units ? link({ function_id: null, unit: null, block: null, page: null, empty: null, view: 'pseudocode' }) : undefined;
  const nonempty = (value: string | null | undefined): value is string => Boolean(value);
  const header = activeProcess ? [
    activeProcess.pod_name, activeProcess.container_name || (activeProcess.container_id && 'ID ' + shortContainerId(activeProcess.container_id)),
    activeProcess.comm + ' (PID ' + activeProcess.pid + ')'
  ].filter(nonempty).join(' / ') : undefined;
  const runtime = activeProcess && [
    activeProcess.comm, [activeProcess.runtime_family, activeProcess.runtime_version].filter(nonempty).join(' '),
    activeProcess.node_name
  ].filter(nonempty).join(' / ');
  const unreadable = functions.data?.unreadable_total ?? 0;
  const readNotice = unreadable > 0 && <span role="status">Unreadable function records for this target: {unreadable}.</span>;
  const sourceStatus = <>{!emptyEditor && !id && !targets.loading && !functions.loading && !process.error && !detail.error && !targets.error && !functions.error &&
    <Empty>{target && !allFunctions && functions.data?.unfiltered_total ? <>No functions match the key function filter. <a className="cfg-all-functions" href={scopeLink(true)}>View all functions</a></> :
      unreadable ? readNotice : target ? view === 'cfg' ? 'No CFG was saved for this target.' : 'No function source was saved for this target.'
      : view === 'cfg' ? 'No control flow graphs were recovered.' : 'No pseudocode was saved.'}</Empty>}
    {!!targets.error && <QueryState language="en" query={targets}>{() => null}</QueryState>}
    {!!process.error && <QueryState language="en" query={process}>{() => null}</QueryState>}
    {!!functions.error && <QueryState language="en" query={functions}>{() => null}</QueryState>}
    <QueryState language="en" query={detail}>{unit => unit.target_id !== target
      ? <Empty>This function could not be matched to the selected target.</Empty>
      : !unit.available && <Empty>No recovered data was saved for this view.</Empty>}</QueryState></>;
  const targetFilter = <QueryState language="en" query={targets}>{data => <div>
    <div className="live-filter">
      <select aria-label="Analysis target" value={target || ''} onChange={event => go('cfg', { target_id: event.target.value, view, functions: params.functions, target_page: targetPage })}>
        {!target && <option value="">Select a target</option>}
        {target && !data.items.some(p => p.target_id === target) && <option value={target}>{activeProcess?.comm || target}</option>}
        {data.items.flatMap(p => p.target_id ? [<option key={p.id} value={p.target_id}>
          {p.comm} / PID {p.pid} / {p.node_name}
        </option>] : [])}
      </select>
    </div>
    {data.total > data.limit && <PageNav dragSelector=".live-filter" page={targetPage} data={data}
      go={next => go('cfg', { ...params, target_id: target, target_page: next })}/>}
  </div>}</QueryState>;
  const functionPager = (dragSelector: string, scopeSelector?: string) => <QueryState language="en" query={functions}>{data =>
    data.total > data.limit ? <PageNav dragSelector={dragSelector} scopeSelector={scopeSelector} page={page} data={data}
      go={next => go('cfg', {
        ...params, target_id: target, page: next,
        ...(view === 'pseudocode' ? { function_id: id } : { function_id: null, block: null })
      })}/> : null}</QueryState>;
  const targetOptions = candidates.reduce<{ id: string; name: string; muted: boolean }[]>((options, p) => {
    if (p.target_id && !options.some(option => option.id === p.target_id)) {
      options.push({
        id: p.target_id, name: p.comm + ' / PID ' + p.pid + ' / ' + p.node_name,
        muted: !p.cfg_units && !p.unreadable_units
      });
    }
    return options;
  }, []);
  if (target && !targetOptions.some(option => option.id === target)) {
    const option = {
      id: target,
      name: activeProcess ? activeProcess.comm + ' / PID ' + activeProcess.pid + ' / ' + activeProcess.node_name : target,
      muted: !!activeProcess && !activeProcess.cfg_units && !activeProcess.unreadable_units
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
  const cfgTargetFilter = <QueryState language="en" query={targets}>{data => <div>
    <FilterMenu language="en" name="Analysis target" options={targetOptions} selected={target || undefined} allLabel="Select a target" includeAll={false}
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
    <summary className="btn">Browse functions</summary>
    <div className="live-cfg-options">
      {scopeSwitch}
      {cfgTargetFilter}
      <div>
        <QueryState language="en" query={functions}>{() => <FilterMenu language="en" name="Function" options={functionOptions}
          selected={selectedFunction} allLabel="Select a function" includeAll={false} onChange={value => {
            closePicker();
            go('cfg', { ...params, target_id: target, function_id: value, block: null });
          }}/>}</QueryState>
        {functionPager('.live-filter-trigger, .live-filter-options')}
        {readNotice}
      </div>
    </div>
  </details>;

  if (view === 'pseudocode') {
    const entries = availableItems.map(item => ({ id: item.id, name: item.name, address: item.start_addr }));
    const current = entries.find(item => item.id === id) ?? (currentDetail && {
      id: currentDetail.id, name: currentDetail.name, address: currentDetail.start_addr ?? null
    });
    return <RecoveredEditor processName={activeProcess?.comm || 'Browse functions'} targetId={target}
      entries={entries} selectedId={id} selected={current}
      total={functions.data?.total ?? entries.length} source={source} assembly={assembly}
      state={emptyEditor && !targets.error && !process.error && !functions.error ? undefined
        : pendingFunction ? <SourceSkeleton/> : waiting ? <Pending label="Loading function source"/> : sourceStatus}
      controls={<div className="live-code-controls">{targetFilter}{scopeSwitch}{readNotice}
        {functionPager('.explorer-items, .explorer-summary', '.function-explorer')}
      </div>}
      codeLink={selectFunction} graphLink={link({ function_id: id, view: null, empty: null })}/>;
  }

  return <div className="cfg-screen live-screen cfg-graph-screen">
    <Title sub={header && <span title={header}>{header}</span>} end={sourceLink && <div className="cfg-page-actions" inert={!!retained}>
      <a className="btn primary cfg-code-link" href={sourceLink}>
        <img src={codeIcon} width="17" height="17" alt=""/>{assembly ? 'Assembly Listing' : storedText ? 'View Pseudocode' : 'View Function Source'}
      </a>
    </div>}>CFG</Title>
    <div className="cfg-layout">
      <section className="panel cfg-flow-panel">
        <PanelHead title={(visibleGraph?.blocks?.length ? retained?.name ?? currentDetail?.name : pendingFunction?.name) || 'Control Flow Graph'}
          sub={[runtime, visibleGraph?.cfg_closed === false && 'Unresolved branches'].filter(Boolean).join(' / ')}
          end={functionPicker}/>
        <div className="live-cfg-flow" aria-busy={waiting} inert={!!retained}>
          {visibleGraph ? <Graph key={visibleId} cfg={visibleGraph} selected={visibleBlock} select={block => go('cfg', {
            ...params, target_id: target, function_id: id, block
          })}/> : pendingFunction ? <GraphSkeleton/> : waiting ? <Pending label="Loading control flow graph"/> : sourceStatus}
        </div>
      </section>
      <BlockDetails cfg={visibleGraph} source={retained?.source ?? blockSource} start={visibleBlock} processId={activeProcess?.id}
        blockLink={block => link({ function_id: visibleId, block })} waiting={waiting} hasPreview={!!pendingFunction}
        hasSource={!retained && hasSource} inert={!!retained}/>
    </div>
  </div>;
}
