import { useId, useMemo } from 'react';
import { Empty } from './ui';
import './Cfg.css';

export type ControlFlow = {
  blocks: { start: string; end: string; instructions: number; terminator: string }[];
  edges: { source: string; target: string | null; kind: string; status: string }[];
  disassembly_text?: string; pseudocode_text?: string;
  calls?: { block: string; target_name?: string; target?: string; kind: string }[];
  pseudocode_line_map?: { line: number; pcs: string[] }[];
};

// The stored block end is exclusive. Use BigInt for full-width machine addresses.
export function blockContains(block: ControlFlow['blocks'][number], address: string) {
  const valid = /^0x[0-9a-f]+$/i;
  if (![block.start, block.end, address].every(value => valid.test(value))) return false;
  const pc = BigInt(address);
  return BigInt(block.start) <= pc && pc < BigInt(block.end);
}

function blockPreviews(flow: ControlFlow) {
  const lines = (flow.disassembly_text || '').split(/\r?\n/);
  const instructions = new Map<string, { mnemonic: string; operands: string }>();
  for (const line of lines) {
    const match = /^\s*(0x[\da-f]+):\s+[\da-f]+\s+(\S+)\s*(.*)$/i.exec(line);
    if (match) instructions.set(BigInt(match[1]).toString(), { mnemonic: match[2], operands: match[3] });
  }
  const previews = new Map<string, { mnemonic: string; operands: string }[]>();
  let preview: { mnemonic: string; operands: string }[] = [];
  const starts = new Map(flow.blocks.filter(b => /^0x[\da-f]+$/i.test(b.start)).map(b => [BigInt(b.start).toString(), b]));
  let active: ControlFlow['blocks'][number] | undefined;
  for (const [pc, instruction] of instructions) {
    const start = starts.get(pc);
    if (start) {
      active = start;
      preview = [];
      previews.set(start.start, preview);
    }
    if (active && preview.length < 2 && blockContains(active, '0x' + BigInt(pc).toString(16))) preview.push(instruction);
  }
  return previews;
}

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

export default function Graph({ cfg, selected, select }: { cfg: ControlFlow; selected?: string; select: (start: string) => void }) {
  const { positions, height } = useMemo(() => layout(cfg), [cfg]);
  const previews = useMemo(() => blockPreviews(cfg), [cfg]);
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
      path = b.y - a.y === rowHeight
        ? 'M' + x + ' ' + y + ' V' + Math.round((y + y2) / 2) + ' H' + x2 + ' V' + y2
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
        <code>{previews.get(block.start)?.length ? previews.get(block.start)!.map((line, i) =>
          <span key={i} title={line.mnemonic + ' ' + line.operands}><span>{line.mnemonic}</span><span>{line.operands}</span></span>) :
          <><span>{block.terminator}</span><span>명령 {block.instructions}개</span></>}</code>
      </button>)}
    </div>
  </div>;
}
