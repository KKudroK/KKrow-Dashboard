import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Binary,
  Box,
  Check,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  FileCode2,
  FileText,
  Filter,
  GitBranch,
  HelpCircle,
  Layers,
  LockOpen,
  Network,
  RotateCcw,
  Search,
  Terminal,
  Workflow,
  X,
} from 'lucide-react';
import { Empty, Pager, Title, go, href } from '../ui';
import { QueryState, useApi, usePage, type LiveScreenProps } from './api';
import FilterMenu from './FilterMenu';
import HelpTip from './HelpTip';
import type {
  ActivityDetailResponse,
  BlobBytesResponse,
  ProvenanceGraphEdge,
  ProvenanceGraphNode,
  ProvenanceGraphResponse,
  ProvenanceScope,
  RouteParams,
  TemporalState,
} from './contracts';
import './ProvenanceGraph.css';

const PAGE_LIMIT = 80;
const bytePageSize = 65_536;

const TEMPORAL_META = {
  residual: { label: 'Before capture', description: '종료 또는 삭제 후 남은 흔적', tone: 'danger' },
  retained: { label: 'Retained in memory', description: '캡처 시점에 메모리에 남아 있던 흔적', tone: 'amber' },
  in_progress: { label: 'In progress', description: '캡처 시점에 진행 중이던 활동', tone: 'success' },
  unknown: { label: 'Timing unknown', description: '근거만으로 활동 시점을 판단하기 어렵습니다.', tone: 'unknown' },
} as const;

const VERB_HINT: Record<string, string> = {
  start: '프로세스 시작',
  close: '프로세스 종료',
  clone: '자식 프로세스 생성',
  open: '파일 열기',
  exec: '프로그램 실행',
  read: '파일에서 읽기',
  write: '파일에 쓰기',
  delete: '파일 삭제',
  connect: '소켓 연결',
  send: '소켓으로 데이터 보내기',
  receive: '소켓에서 데이터 받기',
};

const ENTITY_KIND_LABEL: Record<string, string> = {
  process: 'Process',
  pod: 'Pod',
  socket: 'Socket',
  endpoint: 'Remote endpoint',
  file: 'File',
  library: 'Library',
  pipe: 'Pipe',
  tty: 'Terminal',
  namespace: 'Namespace',
  code_page: 'Code region',
  code_region: 'Code region',
  unknown: 'Unknown',
};

const CERTAINTY_LABEL: Record<string, string> = {
  observed: 'Directly observed',
  derived: 'Inferred',
  confirmed: 'Confirmed',
  inferred: 'Inferred',
  candidate: 'Candidate',
  unresolved: 'Unresolved',
};

function entityKindLabel(kind: string): string {
  return ENTITY_KIND_LABEL[kind] || kind;
}

function certaintyLabel(certainty: string): string {
  return CERTAINTY_LABEL[certainty] || certainty;
}

function cleanEntityLabel(raw: string): string {
  if (raw.startsWith('[special_path_unrendered:')) {
    return '특수 커널 파일 (경로 확인 불가)';
  }
  return raw;
}

function effectiveEntityKind(kind: string, label: string): string {
  if (kind === 'unknown' && label.startsWith('pod:')) return 'pod';
  return kind;
}

function parseEntityDisplay(label: string): { title: string; pid?: string } {
  const cleaned = cleanEntityLabel(label);
  const match = cleaned.match(/^(.+?)\s*\(pid=(\d+)(?:,\s*pod=[^)]*)?\)$/);
  if (match) {
    return { title: match[1].trim(), pid: match[2] };
  }
  const podMatch = cleaned.match(/^pod:(.+?)\s*\(([^)]+)\)$/);
  if (podMatch) {
    return { title: podMatch[1].trim() };
  }
  return { title: cleaned };
}

function countAfterClearing(count: number): string {
  return '필터 해제 시 ' + count.toLocaleString('ko-KR') + '건';
}

function verbTitle(verb: string): string {
  return VERB_HINT[verb] || verb;
}

function temporalGroup(state: string): keyof typeof TEMPORAL_META {
  return Object.prototype.hasOwnProperty.call(TEMPORAL_META, state)
    ? state as keyof typeof TEMPORAL_META
    : 'unknown';
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);

  return matches;
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function shortLabel(text: string, max = 46): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function EntityIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  switch (kind) {
    case 'process':
      return <Cpu size={size} aria-hidden="true" />;
    case 'pod':
      return <Box size={size} aria-hidden="true" />;
    case 'socket':
    case 'endpoint':
      return <Network size={size} aria-hidden="true" />;
    case 'file':
    case 'tty':
      return <FileText size={size} aria-hidden="true" />;
    case 'library':
      return <FileCode2 size={size} aria-hidden="true" />;
    case 'pipe':
      return <GitBranch size={size} aria-hidden="true" />;
    case 'namespace':
      return <Layers size={size} aria-hidden="true" />;
    case 'code_page':
    case 'code_region':
      return <Binary size={size} aria-hidden="true" />;
    default:
      return <Box size={size} aria-hidden="true" />;
  }
}

function badgeTone(badge: string): string {
  if (badge.includes('TLS') || badge.includes('AEAD') || badge.includes('Stack') || badge.includes('Runtime') || badge.includes('Handle')) {
    return 'pg-badge-accent';
  }
  if (badge.includes('Unlinked') || badge.includes('Anomaly') || badge.includes('Spoof') || badge.includes('Filter') || badge.includes('Ptrace')) {
    return 'pg-badge-alert';
  }
  if (badge.includes('Syscall') || badge.includes('Queue')) {
    return 'pg-badge-live';
  }
  return 'pg-badge-neutral';
}

interface CurveGeom {
  id: string;
  edgeId: number;
  source: string;
  target: string;
  d: string;
  dashed: boolean;
  isRight: boolean;
}

function DataDirection({ verb }: { verb: string }) {
  if (!['read', 'receive', 'write', 'send'].includes(verb)) return null;
  const direction = verb === 'read' || verb === 'receive' ? 'object → subject' : 'subject → object';
  return <span className="pg-badge pg-badge-neutral">Data flow {direction}</span>;
}

function ActivityDataChip({ edge }: { edge: ProvenanceGraphEdge }) {
  let label;
  if (edge.has_data) label = 'Recovered data ' + formatBytes(edge.recovered_bytes);
  else if (edge.traffic_bytes != null) label = 'Cumulative traffic ' + edge.traffic_bytes.toLocaleString('en-US') + ' B';
  else if (edge.file_position != null) label = 'File offset ' + edge.file_position.toLocaleString('en-US') + ' B';
  else if (edge.data_preview) label = 'Preview';
  else return null;
  return <div className="pg-data-chip">
    <Database size={12} aria-hidden="true" /><b>{label}</b>
    {edge.data_preview && <span title={edge.data_preview}>{shortLabel(edge.data_preview.replace(/\s+/g, ' '), 96)}</span>}
  </div>;
}

/* Mobile-native single-column Subject -> Verb(+Data) -> Object flow list (zero horizontal scroll) */
function MobileFlowList({
  edges,
  selectedId,
  onSelectEdge,
}: {
  edges: ProvenanceGraphEdge[];
  selectedId: number | null;
  onSelectEdge: (edge: ProvenanceGraphEdge) => void;
}) {
  if (!edges.length) {
    return <Empty><span lang="ko">현재 필터 조건에 맞는 활동이 없습니다.</span></Empty>;
  }

  return (
    <div className="pg-mobile-list dashboard-scrollbar">
      {edges.map(e => {
        const tMeta = TEMPORAL_META[temporalGroup(e.temporal_state)];
        const isSelected = e.activity_id === selectedId;
        return (
          <button
            key={e.activity_id}
            type="button"
            className={`pg-mobile-card${isSelected ? ' is-selected' : ''}`}
            onClick={() => onSelectEdge(e)}
          >
            <div className="pg-action-row">
              <span className={`pg-temp-dot pg-temp-${tMeta.tone}`} title={tMeta.description}>
                <i aria-hidden="true" />
              </span>
              <span className="pg-verb-name">{e.verb}</span>
              <DataDirection verb={e.verb}/>
              {e.runtime_family && <span className="pg-rt-pill">{e.runtime_family}</span>}
              {e.memory_badges.slice(0, 1).map(b => (
                <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
              ))}
              <span className="pg-ev-count">Evidence ({e.evidence_count.toLocaleString('en-US')})</span>
            </div>

            <div className="pg-mobile-triple">
              <div className="pg-mobile-end">
                <EntityIcon kind={e.subject_kind} size={13} />
                <span title={e.subject_label}>{shortLabel(e.subject_label, 36)}</span>
              </div>
              <ArrowRight size={13} className="pg-mobile-arrow" aria-label="Subject to object" />
              <div className="pg-mobile-end pg-mobile-obj">
                <EntityIcon kind={e.object_kind} size={13} />
                <span title={e.object_label}>{shortLabel(e.object_label, 36)}</span>
              </div>
            </div>

            <ActivityDataChip edge={e}/>
          </button>
        );
      })}
    </div>
  );
}

const EntityTrack = memo(function EntityTrack({ side, nodes, focusedId, connectedId, onFocus, onHover }: {
  side: 'subject' | 'object';
  nodes: ProvenanceGraphNode[];
  focusedId: string | null;
  connectedId?: string;
  onFocus: (id: string | null) => void;
  onHover: (id: string | null) => void;
}) {
  const subject = side === 'subject';
  return (
    <div className={'pg-track pg-track-' + side + 's'}>
      <div className="pg-track-head"><span>{subject ? 'Subject' : 'Object'}</span><strong>{nodes.length}</strong></div>
      <div className="pg-track-body">
        {nodes.map(node => {
          const focused = node.id === focusedId;
          const kind = subject ? effectiveEntityKind(node.kind, node.label) : node.kind;
          const display = parseEntityDisplay(node.label);
          const owner = node.pod_name || node.node_name;
          return (
            <button key={node.id} type="button"
              data-pg-subj={subject ? node.id : undefined}
              data-pg-obj={subject ? undefined : node.id}
              className={'pg-entity-card pg-entity-' + side + (focused ? ' is-focused' : node.id === connectedId ? ' is-connected' : '')}
              onMouseEnter={() => onHover(node.id)} onMouseLeave={() => onHover(null)}
              onClick={() => onFocus(focused ? null : node.id)}>
              <div className="pg-entity-top">
                <span className="pg-entity-kind"><EntityIcon kind={kind} size={13} />{entityKindLabel(kind)}</span>
                {display.pid && <span className="pg-pid-pill mono">PID {display.pid}</span>}
                {node.runtime_family && <span className="pg-rt-pill">{node.runtime_family}</span>}
                {subject && node.lifecycle === 'exited_slab' && <span className="pg-exited-pill">Exited</span>}
                {node.memory_only && <span className="pg-mem-dot" lang="ko" title="메모리 근거가 있는 활동" aria-label="메모리 근거가 있는 활동" />}
              </div>
              <strong className="pg-entity-label" title={cleanEntityLabel(node.label)}>{shortLabel(display.title, 36)}</strong>
              <div className="pg-entity-meta"><span title={owner}>{owner}</span><b>{node.activity_count}</b></div>
            </button>
          );
        })}
      </div>
    </div>
  );
});

function DirectedFlowCanvas({
  nodes,
  edges,
  selectedId,
  focusedNodeId,
  onSelectEdge,
  onFocusNode,
}: {
  nodes: ProvenanceGraphNode[];
  edges: ProvenanceGraphEdge[];
  selectedId: number | null;
  focusedNodeId: string | null;
  onSelectEdge: (edge: ProvenanceGraphEdge) => void;
  onFocusNode: (nodeId: string | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<number | null>(null);
  const [geoms, setGeoms] = useState<CurveGeom[]>([]);
  const [svgSize, setSvgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Place each endpoint near the average row of its connected activities.
  const { subjects, objects } = useMemo(() => {
    const nodeMap = new Map(nodes.map(node => [node.id, node]));
    function orderedNodes(endpoint: 'source' | 'target') {
      const stats = new Map<string, { node: ProvenanceGraphNode; sum: number; count: number; first: number }>();
      edges.forEach((edge, row) => {
        const id = edge[endpoint];
        const current = stats.get(id);
        if (current) {
          current.sum += row;
          current.count++;
        } else {
          const node = nodeMap.get(id);
          if (node) stats.set(id, { node, sum: row, count: 1, first: row });
        }
      });
      return [...stats.values()]
        .sort((a, b) => a.sum / a.count - b.sum / b.count || a.first - b.first)
        .map(item => item.node);
    }
    return { subjects: orderedNodes('source'), objects: orderedNodes('target') };
  }, [nodes, edges]);

  // Compute SVG geometry ONLY on data/layout/zoom/font changes — never on casual mouse hover!
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const grid = gridRef.current;
    const svg = svgRef.current;
    if (!wrap || !grid || !svg) return;

    let active = true;
    let rafId: number | undefined;
    const compute = () => {
      const origin = svg.getBoundingClientRect();
      const gridWidth = parseFloat(getComputedStyle(grid).width);
      const scale = grid.getBoundingClientRect().width / gridWidth;
      if (!Number.isFinite(scale) || scale <= 0 || !wrap.clientHeight) return;
      const style = getComputedStyle(wrap);
      const w = Math.max(wrap.clientWidth, grid.offsetLeft + grid.scrollWidth + parseFloat(style.paddingRight));
      const h = grid.offsetTop + grid.offsetHeight + parseFloat(style.paddingBottom);
      setSvgSize(prev => (prev.w === w && prev.h === h ? prev : { w, h }));

      // Measure each card once in unzoomed SVG coordinates.
      const positions = (attribute: string) => {
        const result = new Map<string, { left: number; right: number; midY: number }>();
        for (const el of grid.querySelectorAll<HTMLElement>('[' + attribute + ']')) {
          const rect = el.getBoundingClientRect();
          result.set(el.getAttribute(attribute)!, {
            left: (rect.left - origin.left) / scale,
            right: (rect.right - origin.left) / scale,
            midY: (rect.top + rect.height / 2 - origin.top) / scale,
          });
        }
        return result;
      };
      const subjPos = positions('data-pg-subj');
      const objPos = positions('data-pg-obj');
      const edgePos = positions('data-pg-edge');

      const next: CurveGeom[] = [];
      for (const e of edges) {
        const s = subjPos.get(e.source);
        const o = objPos.get(e.target);
        const mid = edgePos.get(String(e.activity_id));
        if (!s || !o || !mid) continue;

        const dashed = e.temporal_state === 'residual';
        const dx1 = (mid.left - s.right) * 0.5;
        const dLeft = `M ${s.right} ${s.midY} C ${s.right + dx1} ${s.midY}, ${mid.left - dx1} ${mid.midY}, ${mid.left} ${mid.midY}`;
        const dx2 = (o.left - mid.right) * 0.5;
        const dRight = `M ${mid.right} ${mid.midY} C ${mid.right + dx2} ${mid.midY}, ${o.left - dx2} ${o.midY}, ${o.left} ${o.midY}`;

        next.push(
          { id: `L-${e.activity_id}`, edgeId: e.activity_id, source: e.source, target: e.target, d: dLeft, dashed, isRight: false },
          { id: `R-${e.activity_id}`, edgeId: e.activity_id, source: e.source, target: e.target, d: dRight, dashed, isRight: true },
        );
      }
      setGeoms(next);
    };

    const schedule = () => {
      if (!active || rafId !== undefined) return;
      rafId = requestAnimationFrame(() => {
        rafId = undefined;
        compute();
      });
    };

    compute();
    const ro = new ResizeObserver(schedule);
    ro.observe(wrap);
    ro.observe(grid);
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    document.fonts?.ready.then(schedule);

    return () => {
      active = false;
      ro.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
      if (rafId !== undefined) cancelAnimationFrame(rafId);
    };
  }, [nodes, edges]);

  if (!edges.length) {
    return <Empty><span lang="ko">현재 필터 조건에 맞는 활동이 없습니다.</span></Empty>;
  }

  const activeEdge = edges.find(e => e.activity_id === selectedId) ?? null;
  const layers: CurveGeom[][] = [[], [], []];
  for (const curve of geoms) {
    const emphasized = curve.edgeId === selectedId || curve.edgeId === hoveredEdge;
    const connected = curve.source === hoveredNode || curve.target === hoveredNode;
    layers[emphasized ? 2 : connected ? 1 : 0].push(curve);
  }

  return (
    <div className="pg-flow-scroll dashboard-scrollbar" ref={wrapRef}>
      <svg
        ref={svgRef}
        className="pg-svg-layer"
        width={svgSize.w}
        height={svgSize.h}
        aria-hidden="true"
      >
        <defs>
          <marker
            id="pg-arrow-default"
            viewBox="0 0 10 9"
            refX="7.8"
            refY="4.5"
            markerWidth="8"
            markerHeight="7.2"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 8 4.5 L 0 8 L 2.2 4.5 z" className="pg-marker-default" />
          </marker>
          <marker
            id="pg-arrow-active"
            viewBox="0 0 10 9"
            refX="7.8"
            refY="4.5"
            markerWidth="9.5"
            markerHeight="8.5"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 8 4.5 L 0 8 L 2.2 4.5 z" className="pg-marker-active" />
          </marker>
        </defs>
        {layers.flatMap((curves, layer) => curves.map(c => (
            <path
              key={c.id}
              d={c.d}
              className={
                'pg-curve' +
                (layer > 0 ? ' is-active' : '') +
                (activeEdge && layer === 0 ? ' is-dimmed' : '') +
                (c.dashed ? ' is-dashed' : '')
              }
              markerEnd={c.isRight ? `url(#${layer > 0 ? 'pg-arrow-active' : 'pg-arrow-default'})` : undefined}
            />
        )))}
      </svg>

      <div className="pg-tri-grid" ref={gridRef}>
        <EntityTrack side="subject" nodes={subjects} focusedId={focusedNodeId} connectedId={activeEdge?.source}
          onFocus={onFocusNode} onHover={setHoveredNode} />

        <div className="pg-track pg-track-actions">
          <div className="pg-track-head">
            <span>Activity and recovered data</span>
            <strong>{edges.length}</strong>
          </div>
          <div className="pg-track-body">
            {edges.map(e => {
              const tMeta = TEMPORAL_META[temporalGroup(e.temporal_state)];
              const isSelected = e.activity_id === selectedId;
              return (
                <button
                  key={e.activity_id}
                  type="button"
                  data-pg-edge={e.activity_id}
                  className={
                    'pg-action-pill' +
                    (isSelected ? ' is-selected' : '')
                  }
                  onMouseEnter={() => setHoveredEdge(e.activity_id)}
                  onMouseLeave={() => setHoveredEdge(null)}
                  onClick={() => onSelectEdge(e)}
                >
                  <div className="pg-action-row">
                    <span className={`pg-temp-dot pg-temp-${tMeta.tone}`} title={tMeta.description}>
                      <i aria-hidden="true" />
                    </span>
                    <span className="pg-verb-name" title={verbTitle(e.verb)}>{e.verb}</span>
                    <DataDirection verb={e.verb}/>
                    {e.memory_badges.slice(0, 2).map(b => (
                      <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
                    ))}
                    <span className="pg-ev-count" title={e.evidence_tables.join(', ')}>
                      Evidence ({e.evidence_count.toLocaleString('en-US')})
                    </span>
                  </div>
                  <ActivityDataChip edge={e}/>
                </button>
              );
            })}
          </div>
        </div>

        <EntityTrack side="object" nodes={objects} focusedId={focusedNodeId} connectedId={activeEdge?.target}
          onFocus={onFocusNode} onHover={setHoveredNode} />
      </div>
    </div>
  );
}

function LaneEntity({ roleLabel, kind, label }: { roleLabel: string; kind: string; label: string }) {
  const entityKind = effectiveEntityKind(kind, label);
  const { title, pid } = parseEntityDisplay(label);
  return (
    <span className="pg-lane-entity" title={label}>
      <EntityIcon kind={entityKind} />
      <span className="pg-lane-entity-role">{roleLabel}</span>
      <span className="pg-lane-entity-value">
        <strong>{entityKind === 'pod' ? title.replace(/^pod:/, '') : title}</strong>
        {pid && <small>PID {pid}</small>}
      </span>
    </span>
  );
}

function TemporalSwimlanes({
  edges,
  selectedId,
  onSelectEdge,
}: {
  edges: ProvenanceGraphEdge[];
  selectedId: number | null;
  onSelectEdge: (edge: ProvenanceGraphEdge) => void;
}) {
  const laneId = useId();
  const grouped = useMemo(() => {
    const map: Record<keyof typeof TEMPORAL_META, ProvenanceGraphEdge[]> = {
      residual: [],
      retained: [],
      in_progress: [],
      unknown: [],
    };
    for (const e of edges) {
      map[temporalGroup(e.temporal_state)].push(e);
    }
    return map;
  }, [edges]);

  if (!edges.length) {
    return <Empty><span lang="ko">현재 필터 조건에 맞는 활동이 없습니다.</span></Empty>;
  }

  const lanes: (keyof typeof TEMPORAL_META)[] = ['residual', 'retained', 'in_progress'];
  if (grouped.unknown.length) lanes.push('unknown');

  return (
    <div className="pg-lanes dashboard-scrollbar">
      {lanes.map(state => {
        const meta = TEMPORAL_META[state];
        const list = grouped[state];
        return (
          <section key={state} className={`pg-lane${list.length ? '' : ' is-empty'}`} aria-labelledby={`${laneId}-${state}`}>
            <header className="pg-lane-head">
              <div className="pg-lane-title">
                <span className={`pg-temp-dot pg-temp-${meta.tone}`}>
                  <i aria-hidden="true" />
                </span>
                <h3 id={`${laneId}-${state}`}>{meta.label}</h3>
              </div>
              <b className="pg-lane-count">{list.length}</b>
            </header>
            <div className="pg-lane-list dashboard-scrollbar" tabIndex={list.length ? 0 : undefined}>
              {list.length === 0 ? (
                <p className="pg-lane-empty" lang="ko">이 상태에 해당하는 활동이 없습니다.</p>
              ) : (
                list.map(e => {
                  const isSelected = e.activity_id === selectedId;
                  return (
                    <button
                      key={e.activity_id}
                      type="button"
                      className={`pg-lane-card${isSelected ? ' is-selected' : ''}`}
                      aria-pressed={isSelected}
                      onClick={() => onSelectEdge(e)}
                    >
                      <span className="pg-lane-relation">
                        <LaneEntity roleLabel="Subject" kind={e.subject_kind} label={e.subject_label} />
                        <span className="pg-lane-action">
                          <span className="pg-lane-connection">
                            <span className="pg-lane-verb" title={verbTitle(e.verb)}>{e.verb}</span>
                            <span className="pg-lane-direction" role="img" aria-label="Subject to object">
                              <ArrowRight size={16} aria-hidden="true" />
                            </span>
                          </span>
                          <DataDirection verb={e.verb}/>
                          {e.memory_badges.length > 0 && (
                            <span className="pg-lane-badges">
                              {e.memory_badges.slice(0, 2).map(b => (
                                <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
                              ))}
                            </span>
                          )}
                        </span>
                        <LaneEntity roleLabel="Object" kind={e.object_kind} label={e.object_label} />
                      </span>
                      <ActivityDataChip edge={e}/>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function EvidenceDrawer({
  activityId,
  overlay = false,
  updating = false,
  onClose,
  onPivotProcess,
}: {
  activityId: number | null;
  overlay?: boolean;
  updating?: boolean;
  onClose: () => void;
  onPivotProcess: (processId: string) => void;
}) {
  const [byteMode, setByteMode] = useState<'utf8' | 'hex'>('utf8');
  const [byteOffset, setByteOffset] = useState(0);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'done' | 'failed'>('idle');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const showSheet = overlay && activityId != null;

  const detail = useApi<ActivityDetailResponse>(
    activityId != null ? `/provenance/activities/${activityId}` : null,
  );
  const sha = detail.data?.content_sha256;
  const extraBytes = useApi<BlobBytesResponse>(
    sha && byteOffset > 0 ? `/bytes/${encodeURIComponent(sha)}` : null,
    byteOffset > 0 ? { byte_offset: byteOffset, byte_length: bytePageSize } : {},
  );

  useEffect(() => {
    setByteOffset(0);
    setByteMode('utf8');
    setCopyStatus('idle');
  }, [activityId]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!showSheet || !dialog) return;
    const opener = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [showSheet]);

  useEffect(() => {
    if (copyStatus === 'idle') return;
    const timer = window.setTimeout(() => setCopyStatus('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [copyStatus]);

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus('done');
    } catch {
      setCopyStatus('failed');
    }
  };

  if (activityId == null) {
    if (overlay) return null;
    return (
      <aside className="panel pg-drawer pg-drawer-empty">
        <div className="pg-drawer-placeholder">
          <Workflow size={22} strokeWidth={1.7} aria-hidden="true" />
          <strong lang="ko">상세 근거를 보려면 활동을 선택하세요.</strong>
        </div>
      </aside>
    );
  }

  const drawerNode = (
    <aside
      className={`panel pg-drawer${overlay ? ' pg-drawer-sheet' : ''}`}
      aria-label="Activity details"
    >
      {overlay && <div className="pg-sheet-handle" aria-hidden="true" />}
      <header className="pg-drawer-head">
        <div className="pg-drawer-title">
          <strong>Activity details</strong>
          <span className="pg-id-pill">#{activityId}</span>
        </div>
        <button type="button" className="pg-icon-btn" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </header>

      {updating && overlay && <p className="pg-drawer-loading" role="status" lang="ko">활동을 불러오는 중입니다</p>}
      <div className="pg-drawer-body dashboard-scrollbar" inert={updating || undefined}>
        {detail.loading && !detail.data && (
          <p className="pg-drawer-loading" role="status" lang="ko">근거를 불러오는 중입니다</p>
        )}
        <QueryState language="ko" query={detail}>
          {d => {
            const tMeta = TEMPORAL_META[temporalGroup(d.temporal_state)];
            const chain = d.detail?.evidence_chain;
            const payload = extraBytes.data
              ? {
                  sha256: extraBytes.data.sha256,
                  encoding: extraBytes.data.encoding,
                  raw_length: extraBytes.data.total_length,
                  returned_length: extraBytes.data.returned_length,
                  truncated: extraBytes.data.truncated,
                  utf8: extraBytes.data.utf8,
                  hex: extraBytes.data.hex,
                }
              : byteOffset === 0 ? d.payload : null;

            const hasChain = Boolean(
              chain &&
                ((chain.goroutines?.length ?? 0) > 0 ||
                  (chain.elf_threads?.length ?? 0) > 0 ||
                  (chain.stack_frames?.length ?? 0) > 0 ||
                  (chain.code_units?.length ?? 0) > 0 ||
                  (chain.code_edges?.length ?? 0) > 0 ||
                  (chain.runtime_roots?.length ?? 0) > 0 ||
                  (chain.runtime_objects?.length ?? 0) > 0 ||
                  (chain.runtime_links?.length ?? 0) > 0 ||
                  (chain.resource_bindings?.length ?? 0) > 0),
            );

            const copySource = payload
              ? (byteMode === 'hex' ? payload.hex : payload.utf8)
              : (byteOffset === 0 ? d.data_preview || '' : '');

            return (
              <>
                <section className="pg-insp-section">
                  <div className="pg-insp-badges">
                    <span className="pg-verb-pill-strong">{d.verb}</span>
                    <span className={`pg-temp-pill pg-temp-${tMeta.tone}`}>
                      <i aria-hidden="true" />
                      {tMeta.label}
                    </span>
                    <span className="pg-certainty-pill">{certaintyLabel(d.certainty)}</span>
                    <DataDirection verb={d.verb}/>
                    {d.runtime_family && <span className="pg-rt-pill">{d.runtime_family}</span>}
                  </div>
                  <div className="pg-triple-visual">
                    <div className="pg-triple-end">
                      <small>
                        Subject{' '}
                        {entityKindLabel(effectiveEntityKind(d.subject_kind, d.subject_label))}
                      </small>
                      <strong>{cleanEntityLabel(d.subject_label)}</strong>
                    </div>
                    <ArrowRight size={15} className="pg-triple-sep" aria-label="Subject to object" />
                    <div className="pg-triple-end">
                      <small>
                        Object{' '}
                        {entityKindLabel(effectiveEntityKind(d.object_kind, d.object_label))}
                      </small>
                      <strong>{cleanEntityLabel(d.object_label)}</strong>
                    </div>
                  </div>
                  <div className="pg-basis-line">
                    <code>{d.basis}</code>
                    <span>{d.node_name}</span>
                  </div>
                  {d.verb === 'delete' && (d.basis === 'unlinked_file_in_page_cache' || d.basis === 'unlinked_open_file') && (
                    <p lang="ko">캡처 시점에 이 파일의 디렉터리 항목은 이미 삭제된 상태였습니다. 삭제를 요청한 주체와 시점은 이 근거만으로 확인할 수 없습니다.</p>
                  )}
                  {(d.file_position != null || d.traffic_bytes != null) && (
                    <dl className="pg-kv-grid">
                      {d.file_position != null && <div><dt>File offset</dt><dd>{d.file_position.toLocaleString('en-US')} B</dd></div>}
                      {d.traffic_bytes != null && <div><dt>Cumulative traffic</dt><dd>{d.traffic_bytes.toLocaleString('en-US')} B</dd></div>}
                    </dl>
                  )}
                  {d.memory_badges.length > 0 && (
                    <div className="pg-insp-badges">
                      {d.memory_badges.map(b => (
                        <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
                      ))}
                    </div>
                  )}
                  {(d.subject_process_id || d.object_process_id) && (
                    <div className="pg-pivot-bar">
                      {d.subject_process_id && (
                        <>
                          <button
                            type="button"
                            className="pg-mini-btn"
                            onClick={() => { onPivotProcess(d.subject_process_id!); if (overlay) onClose(); }}
                          >
                            Filter by subject process
                          </button>
                          <a
                            className="pg-mini-btn"
                            href={href('workload', { process_id: d.subject_process_id, evidence: 'resources' })}
                          >
                            Memory evidence <ExternalLink size={11} />
                          </a>
                        </>
                      )}
                      {d.object_process_id && d.object_process_id !== d.subject_process_id && (
                        <button
                          type="button"
                          className="pg-mini-btn"
                          onClick={() => { onPivotProcess(d.object_process_id!); if (overlay) onClose(); }}
                        >
                          Filter by object process
                        </button>
                      )}
                    </div>
                  )}
                </section>

                {d.session && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span><LockOpen size={13} /> Session details</span>
                      <small>{d.session.protocol} / {d.session.direction}</small>
                    </header>
                    <dl className="pg-kv-grid">
                      {d.session.method && (
                        <div><dt>Request method</dt><dd><code>{d.session.method} {d.session.path_or_uri || ''}</code></dd></div>
                      )}
                      {d.session.host_header && (
                        <div><dt>Host</dt><dd><code>{d.session.host_header}</code></dd></div>
                      )}
                      {d.session.tls_sni && (
                        <div><dt>TLS SNI</dt><dd><code>{d.session.tls_sni}</code></dd></div>
                      )}
                      {d.session.tls_cipher && (
                        <div><dt>Cipher suite</dt><dd><code>{d.session.tls_cipher}</code></dd></div>
                      )}
                      {d.session.remote_endpoint && (
                        <div><dt>Remote endpoint</dt><dd><code>{d.session.remote_endpoint}</code></dd></div>
                      )}
                      <div><dt>Transport protocol</dt><dd>{d.session.protocol.toUpperCase()}</dd></div>
                      <div>
                        <dt>Decryption status</dt>
                        <dd>{d.session.decrypted ? <span className="pg-badge pg-badge-live">Decryption confirmed</span> : 'Decryption unconfirmed'}</dd>
                      </div>
                      {d.session.headers && Object.keys(d.session.headers).length > 0 && (
                        <div>
                          <dt>HTTP headers</dt>
                          <dd>
                            <div className="pg-header-list">
                              {Object.entries(d.session.headers).slice(0, 8).map(([k, v]) => (
                                <code key={k}>{k}: {Array.isArray(v) ? v.join(', ') : String(v)}</code>
                              ))}
                            </div>
                          </dd>
                        </div>
                      )}
                    </dl>
                  </section>
                )}

                {((Array.isArray(d.detail?.argv) && d.detail.argv.length > 0) ||
                  (typeof d.detail?.argv === 'string' && d.detail.argv.trim().length > 0) ||
                  d.detail?.exit_status != null ||
                  d.detail?.term_signal != null ||
                  (Array.isArray(d.detail?.status_flags) && d.detail.status_flags.length > 0)) && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span><Terminal size={13} /> Recovered metadata</span>
                    </header>
                    <dl className="pg-kv-grid">
                      {(Array.isArray(d.detail?.argv) && d.detail.argv.length > 0) && (
                        <div>
                          <dt>Command-line arguments</dt>
                          <dd><code>{d.detail.argv.join(' ')}</code></dd>
                        </div>
                      )}
                      {(typeof d.detail?.argv === 'string' && d.detail.argv.trim().length > 0) && (
                        <div>
                          <dt>Command-line arguments</dt>
                          <dd><code>{d.detail.argv}</code></dd>
                        </div>
                      )}
                      {d.detail?.exit_status != null && (
                        <div>
                          <dt>Exit code</dt>
                          <dd><code>{d.detail.exit_status}</code></dd>
                        </div>
                      )}
                      {d.detail?.term_signal != null && (
                        <div>
                          <dt>Termination signal</dt>
                          <dd><code>{d.detail.term_signal}</code></dd>
                        </div>
                      )}
                      {Array.isArray(d.detail?.status_flags) && d.detail.status_flags.length > 0 && (
                        <div>
                          <dt>Connection tracking state</dt>
                          <dd><code>{d.detail.status_flags.join(' | ')}</code></dd>
                        </div>
                      )}
                    </dl>
                  </section>
                )}

                {(d.payload || d.data_preview) && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span>
                        <Database size={13} />{' '}
                        {d.payload ? 'Recovered data' : 'Preview'}
                      </span>
                      <div className="pg-payload-tools">
                        {copySource && (
                          <button
                            type="button"
                            className="pg-copy-btn"
                            onClick={() => copyText(copySource)}
                            aria-label="Copy (표시된 내용 복사)"
                          >
                            {copyStatus === 'done' ? <Check size={12} /> : <Copy size={12} />}
                            <span role="status">{copyStatus === 'done' ? '복사했습니다' : copyStatus === 'failed' ? '복사하지 못했습니다' : 'Copy'}</span>
                          </button>
                        )}
                        {payload && (
                          <div className="pg-seg-mini">
                            <button
                              type="button"
                              className={byteMode === 'utf8' ? 'is-on' : ''}
                              onClick={() => setByteMode('utf8')}
                            >
                              UTF-8
                            </button>
                            <button
                              type="button"
                              className={byteMode === 'hex' ? 'is-on' : ''}
                              onClick={() => setByteMode('hex')}
                            >
                              Hex
                            </button>
                          </div>
                        )}
                      </div>
                    </header>
                    {payload ? (
                      <>
                        <div className="pg-blob-meta">
                          <span>{formatBytes(payload.raw_length)} ({payload.raw_length.toLocaleString('en-US')} B)</span>
                          <code>sha256:{payload.sha256}</code>
                          <span>{payload.encoding}</span>
                        </div>
                        <pre className="pg-payload-pre dashboard-scrollbar">
                          {byteMode === 'hex' ? payload.hex : payload.utf8}
                        </pre>
                        {(byteOffset > 0 || payload.truncated) && (
                          <div className="pg-byte-pages">
                            <button type="button" className="pg-mini-btn" disabled={!byteOffset}
                              onClick={() => setByteOffset(byteOffset === d.payload?.returned_length
                                ? 0 : Math.max(d.payload?.returned_length || 0, byteOffset - bytePageSize))}>
                              Previous range
                            </button>
                            <span>{(byteOffset + 1).toLocaleString('en-US')}–{(byteOffset + payload.returned_length).toLocaleString('en-US')} B</span>
                            <button type="button" className="pg-mini-btn" disabled={!payload.truncated}
                              onClick={() => setByteOffset(byteOffset + payload.returned_length)}>
                              Next range
                            </button>
                          </div>
                        )}
                      </>
                    ) : byteOffset > 0 ? (
                      <>
                        {extraBytes.loading && <div role="status" lang="ko">데이터를 불러오는 중입니다</div>}
                        <QueryState language="ko" query={extraBytes}>{() => null}</QueryState>
                        <button type="button" className="pg-mini-btn" onClick={() => setByteOffset(0)}>First range</button>
                      </>
                    ) : (
                      <pre className="pg-payload-pre dashboard-scrollbar">{d.data_preview}</pre>
                    )}
                  </section>
                )}

                {hasChain && chain && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span><Workflow size={13} /> Runtime and kernel evidence</span>
                    </header>
                    <div className="pg-chain-steps">
                      {chain.goroutines && chain.goroutines.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Goroutines</div>
                          {chain.goroutines.map((g, i) => (
                            <div key={i} className="pg-chain-item">
                              <code>goid={g.goid}</code>
                              {g.g_addr && <code>{g.g_addr}</code>}
                              {g.status && <span className="pg-chip-muted">{g.status}</span>}
                              {g.top_func && <span>{g.top_func}</span>}
                            </div>
                          ))}
                        </div>
                      )}

                      {chain.elf_threads && chain.elf_threads.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">OS threads</div>
                          {chain.elf_threads.map((t, i) => (
                            <div key={i} className="pg-chain-item">
                              <code>tid={t.tid}</code>
                              {t.rip && <code>rip={t.rip}</code>}
                              {t.orig_rax != null && t.orig_rax >= 0 && (
                                <span className="pg-chip-muted">orig_rax={t.orig_rax}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {chain.stack_frames && chain.stack_frames.length > 0 && (
                        <details className="pg-chain-details">
                          <summary>Stack frames / {chain.stack_frames.length}</summary>
                          {chain.stack_frames.map((frame, index) => (
                            <div key={index} className="pg-chain-item">
                              <strong>{frame.function || frame.func}</strong>
                              {frame.pc && <code>{frame.pc}</code>}
                            </div>
                          ))}
                        </details>
                      )}

                      {chain.code_units && chain.code_units.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Functions</div>
                          {chain.code_units.map((u, i) => (
                            <div key={i} className="pg-chain-item">
                              <FileCode2 size={12} />
                              <strong>{u.name}</strong>
                              {u.dialect && <span className="pg-rt-pill">{u.dialect}</span>}
                              {u.start_addr && <code>{u.start_addr}</code>}
                              {u.function_id && u.target_id && (
                                <a
                                  className="pg-cfg-link"
                                  href={href('cfg', {
                                    target_id: u.target_id,
                                    function_id: u.function_id,
                                    process_id: d.subject_process_id,
                                  })}
                                >
                                  CFG <ExternalLink size={10} />
                                </a>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {chain.code_edges && chain.code_edges.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Call sites</div>
                          {chain.code_edges.map((ce, i) => (
                            <div key={i} className="pg-chain-item">
                              {ce.pc && <code>{ce.pc}</code>}
                              <ArrowRight size={11} />
                              <span>{ce.callee_name || ce.callee_addr || ce.edge_kind}</span>
                              {ce.edge_kind && <span className="pg-chip-muted">{ce.edge_kind}</span>}
                            </div>
                          ))}
                        </div>
                      )}

                      {chain.runtime_roots && chain.runtime_roots.length > 0 && (
                        <details className="pg-chain-details">
                          <summary>Object reference locations / {chain.runtime_roots.length}</summary>
                          {chain.runtime_roots.map(root => (
                            <div key={root.root_id} className="pg-chain-item">
                              <strong>{root.func_name || root.kind}</strong>
                              <code>{root.root_id}</code>
                              {root.raw_pc && <code>{root.raw_pc}</code>}
                              {root.target_object_id && <><ArrowRight size={11} /><code>{root.target_object_id}</code></>}
                            </div>
                          ))}
                        </details>
                      )}

                      {chain.runtime_objects && chain.runtime_objects.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Runtime objects</div>
                          {chain.runtime_objects.map((o, i) => (
                            <div key={i} className="pg-chain-item">
                              <strong>{o.type_name || o.object_kind}</strong>
                              <code>{o.object_id}</code>
                              {o.addr && <code>{o.addr}</code>}
                            </div>
                          ))}
                        </div>
                      )}

                      {chain.runtime_links && chain.runtime_links.length > 0 && (
                        <details className="pg-chain-details">
                          <summary>Object references / {chain.runtime_links.length}</summary>
                          {chain.runtime_links.map((link, index) => (
                            <div key={index} className="pg-chain-item">
                              <code>{link.source_id}</code>
                              <span>{link.member_name || link.relationship}</span>
                              <ArrowRight size={11} />
                              <code>{link.dst_id}</code>
                            </div>
                          ))}
                        </details>
                      )}

                      {chain.resource_bindings && chain.resource_bindings.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Kernel file descriptor bindings</div>
                          {chain.resource_bindings.map((rb, i) => (
                            <div key={i} className="pg-chain-item">
                              {rb.object_id && <code>{rb.object_id}</code>}
                              {rb.fd != null && <code>fd={rb.fd}</code>}
                              <span>{rb.handle_type}</span>
                              {rb.sock_addr && <code>{rb.sock_addr}</code>}
                              {rb.remote_endpoint && <code>{rb.remote_endpoint}</code>}
                              {rb.file_path && <code>{rb.file_path}</code>}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </section>
                )}

                <section className="pg-insp-section">
                  <header className="pg-insp-head">
                    <span><Terminal size={13} /> Source evidence</span>
                    <small>{d.evidence.length.toLocaleString('en-US')}</small>
                  </header>
                  <div className="pg-ev-table-wrap dashboard-scrollbar">
                    <table className="pg-ev-table">
                      <thead>
                        <tr>
                          <th>Source</th>
                          <th>Address / offset</th>
                          <th>Capture input</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.evidence.map(ev => (
                          <tr key={ev.ordinal}>
                            <td>
                              <b>{ev.source_table}</b>
                              <small title={ev.source_key}>{shortLabel(ev.source_key, 24)}</small>
                            </td>
                            <td>
                              {ev.address ? <code>{ev.address}</code> : '—'}
                              {ev.file_offset != null && (
                                <small>off 0x{ev.file_offset.toString(16)}</small>
                              )}
                            </td>
                            <td>
                              <small>{ev.input_id || '—'}</small>
                              {ev.byte_length != null && ev.byte_length > 0 && (
                                <small>{formatBytes(ev.byte_length)}</small>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            );
          }}
        </QueryState>
      </div>
    </aside>
  );

  if (overlay) {
    return (
      <dialog ref={dialogRef} className="pg-sheet-backdrop" aria-label="Activity details"
        onCancel={event => { event.preventDefault(); onClose(); }}
        onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
        {drawerNode}
      </dialog>
    );
  }
  return drawerNode;
}

export default function ProvenanceGraphScreen({ params, activeCase }: Pick<LiveScreenProps, 'params' | 'activeCase'>) {
  const scope: ProvenanceScope =
    params.scope === 'memory_only' || params.scope === 'all' ? params.scope : 'focus';
  const viewMode: 'graph' | 'lanes' = params.mode === 'lanes' ? 'lanes' : 'graph';
  const page = usePage(params);

  const isOverlayDrawer = useMediaQuery('(max-width: 1080px)');
  const isCompactFlow = useMediaQuery('(max-width: 720px)');

  const [searchInput, setSearchInput] = useState(params.q || '');
  const focusedNodeId = params.entity_id || null;
  const [showGuide, setShowGuide] = useState(false);
  // A cleared selection stays closed. Only an untouched desktop view previews its first row.
  const [chosenId, setSelectedActivityId] = useState<number | null | undefined>(
    params.activity_id ? Number(params.activity_id) || undefined : undefined,
  );

  useEffect(() => {
    setSearchInput(params.q || '');
  }, [params.q]);

  const queryFilters = useMemo(
    () => ({
      node: params.node,
      pod_uid: params.pod_uid,
      process_id: params.process_id,
      verb: params.verb,
      temporal_state: params.state,
      provenance_scope: scope,
      with_data_only: params.data === '1' ? true : undefined,
      memory_only: params.mem === '1' ? true : undefined,
      search: params.q,
      entity_id: focusedNodeId,
      limit: PAGE_LIMIT,
      offset: (page - 1) * PAGE_LIMIT,
    }),
    [params.node, params.pod_uid, params.process_id, params.verb, params.state, scope, params.data, params.mem, params.q, focusedNodeId, page],
  );

  const graphQuery = useApi<ProvenanceGraphResponse>('/provenance/graph', queryFilters);
  const lastGraph = useRef<ProvenanceGraphResponse | undefined>(undefined);
  useLayoutEffect(() => {
    if (graphQuery.data) lastGraph.current = graphQuery.data;
  }, [graphQuery.data]);
  // Keep the committed results visible until the requested filter or page is available.
  const shownGraph = graphQuery.loading ? lastGraph.current : graphQuery.data;
  const updating = graphQuery.loading && shownGraph !== undefined;

  const edges = shownGraph?.edges;
  const selectedActivityId = chosenId != null && edges?.some(edge => edge.activity_id === chosenId)
    ? chosenId
    : chosenId === null || isOverlayDrawer ? null : edges?.[0]?.activity_id ?? null;

  const updateRoute = (changes: RouteParams) => {
    go('provenance', {
      node: params.node,
      pod_uid: params.pod_uid,
      process_id: params.process_id,
      verb: params.verb,
      state: params.state,
      scope,
      mode: viewMode,
      data: params.data,
      mem: params.mem,
      q: params.q,
      entity_id: focusedNodeId,
      page: 1,
      ...changes,
    });
  };

  const resetFilters = () => {
    setSearchInput('');
    go('provenance', { scope: 'focus', mode: viewMode });
  };

  const summary = shownGraph?.summary;
  const clearStateHint = summary && countAfterClearing(Object.values(summary.temporal).reduce((sum, n) => sum + n, 0));
  const allVerbsTotal = summary?.verb_filter_total ?? (params.verb ? undefined : shownGraph?.total);

  const activeChips: { key: string; label: string; clear: () => void }[] = [];
  if (params.node) {
    const n = activeCase.nodes.find(item => item.id === params.node);
    activeChips.push({ key: 'node', label: `Node: ${n?.name || params.node}`, clear: () => updateRoute({ node: null, pod_uid: null, process_id: null }) });
  }
  if (params.pod_uid) {
    const p = summary?.available_pods.find(item => item.pod_uid === params.pod_uid);
    activeChips.push({ key: 'pod', label: `Pod: ${p?.pod_name || params.pod_uid.slice(0, 8)}`, clear: () => updateRoute({ pod_uid: null, process_id: null }) });
  }
  if (params.process_id) {
    const pr = summary?.available_processes.find(item => item.process_id === params.process_id);
    activeChips.push({ key: 'proc', label: `Process: ${pr ? `${pr.comm} (${pr.host_pid})` : params.process_id}`, clear: () => updateRoute({ process_id: null }) });
  }
  if (params.state && Object.prototype.hasOwnProperty.call(TEMPORAL_META, params.state)) {
    const meta = TEMPORAL_META[params.state as TemporalState];
    activeChips.push({ key: 'state', label: `Temporal state: ${meta.label}`, clear: () => updateRoute({ state: null }) });
  }
  if (params.verb) {
    activeChips.push({ key: 'verb', label: `Activity: ${params.verb}`, clear: () => updateRoute({ verb: null }) });
  }
  if (params.data === '1') {
    activeChips.push({ key: 'data', label: 'Has recovered data', clear: () => updateRoute({ data: null }) });
  }
  if (params.mem === '1') {
    activeChips.push({ key: 'mem', label: 'Memory evidence only', clear: () => updateRoute({ mem: null }) });
  }
  if (params.q) {
    activeChips.push({ key: 'q', label: `Search: ${params.q}`, clear: () => { setSearchInput(''); updateRoute({ q: null }); } });
  }

  const focusedNodeLabel = focusedNodeId
    ? shownGraph?.nodes.find(n => n.id === focusedNodeId)?.label
    : null;
  const focusedEdgeCount = shownGraph?.total ?? 0;

  const handleFocusNode = (nodeId: string | null) => {
    if (updating) return;
    setSelectedActivityId(undefined);
    updateRoute({ entity_id: nodeId });
  };

  const handleSelectEdge = (edge: ProvenanceGraphEdge) => {
    if (updating) return;
    setSelectedActivityId(edge.activity_id);
  };

  return (
    <div className="pg-screen live-screen provenance-screen" data-theme="dark">
      <Title
        end={
          <div className="pg-head-actions">
            <div className="pg-seg" role="group" aria-label="Analysis scope">
              {(
                [
                  ['focus', 'Focused'],
                  ['memory_only', 'Memory evidence only'],
                  ['all', 'All'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={scope === key ? 'is-on' : ''}
                  onClick={() => updateRoute({ scope: key })}
                >
                  {label}
                </button>
              ))}
            </div>
            <HelpTip
              align="right"
              lang="ko"
              text="Focused는 Pod와 관련된 활동 또는 복구 데이터나 메모리 근거가 있는 활동을 표시합니다. 전체 기록을 보려면 All을 선택하세요."
            />
            <div className="pg-seg" role="group" aria-label="View mode">
              <button
                type="button"
                className={viewMode === 'graph' ? 'is-on' : ''}
                onClick={() => updateRoute({ mode: 'graph', page })}
              >
                <Activity size={14} /> Graph
              </button>
              <button
                type="button"
                className={viewMode === 'lanes' ? 'is-on' : ''}
                onClick={() => updateRoute({ mode: 'lanes', page })}
              >
                <Layers size={14} /> Temporal view
              </button>
            </div>
          </div>
        }
      >
        Provenance Graph
      </Title>

      {summary && (
        <section className="panel pg-kpi-strip" aria-label="Activity summary">
          <button
            type="button"
            className={`pg-kpi${params.state === 'residual' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'residual' ? null : 'residual' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot danger" aria-hidden="true" />Before capture</span>
              <span className="pg-kpi-desc" lang="ko">{params.state === 'residual' ? clearStateHint : TEMPORAL_META.residual.description}</span>
            </div>
            <strong>{summary.temporal.residual.toLocaleString('en-US')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.state === 'retained' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'retained' ? null : 'retained' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot amber" aria-hidden="true" />Retained in memory</span>
              <span className="pg-kpi-desc" lang="ko">{params.state === 'retained' ? clearStateHint : TEMPORAL_META.retained.description}</span>
            </div>
            <strong>{summary.temporal.retained.toLocaleString('en-US')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.state === 'in_progress' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'in_progress' ? null : 'in_progress' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot success" aria-hidden="true" />In progress</span>
              <span className="pg-kpi-desc" lang="ko">{params.state === 'in_progress' ? clearStateHint : TEMPORAL_META.in_progress.description}</span>
            </div>
            <strong>{summary.temporal.in_progress.toLocaleString('en-US')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.data === '1' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ data: params.data === '1' ? null : '1' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot blue" aria-hidden="true" />Recovered data</span>
              <span className="pg-kpi-desc" lang="ko">{params.data === '1' ? countAfterClearing(summary.without_data_filter) : '복구한 데이터가 있는 활동'}</span>
            </div>
            <strong>{summary.with_data_count.toLocaleString('en-US')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.mem === '1' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ mem: params.mem === '1' ? null : '1' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label">
                <i className="dot purple" aria-hidden="true" />
                Memory evidence
                <HelpTip
                  align="right"
                  lang="ko"
                  text="페이지 캐시 내용, 스택, 커널 큐, 종료된 프로세스의 흔적 등 메모리 근거와 연결된 활동입니다."
                />
              </span>
              <span className="pg-kpi-desc" lang="ko">{params.mem === '1' ? countAfterClearing(summary.without_memory_filter) : '메모리 근거가 있는 활동'}</span>
            </div>
            <strong>{summary.memory_only_count.toLocaleString('en-US')}</strong>
          </button>
        </section>
      )}

      <section className="panel pg-toolbar">
        <div className="pg-filter-row">
          <div className="pg-select-group">
            <Filter size={14} aria-hidden="true" />
            {activeCase.nodes.length > 1 && (
              <FilterMenu
                language="ko"
                name="Node"
                hideLabel
                align="left"
                allLabel={`All nodes (${activeCase.nodes.length})`}
                options={activeCase.nodes.map(n => ({ id: n.id, name: n.name }))}
                selected={params.node}
                onChange={value => updateRoute({ node: value || null, pod_uid: null, process_id: null })}
              />
            )}
            <FilterMenu
              language="ko"
              name="Pod"
              hideLabel
              align="left"
              disabled={!summary}
              allLabel={`All pods (${summary?.available_pods.length ?? '—'})`}
              options={(summary?.available_pods ?? []).map(p => ({
                id: p.pod_uid,
                name: `${p.pod_name} (${p.node_name})`,
              }))}
              selected={params.pod_uid}
              onChange={value => updateRoute({ pod_uid: value || null, process_id: null })}
            />
            <FilterMenu
              language="ko"
              name="Process"
              hideLabel
              align="left"
              disabled={!summary}
              allLabel={`All processes (${summary?.available_processes.length ?? '—'})`}
              options={(summary?.available_processes ?? []).map(p => ({
                id: p.process_id,
                name: `${p.comm} (PID ${p.host_pid}${p.pod_name ? ` / ${p.pod_name}` : ''})`,
              }))}
              selected={params.process_id}
              onChange={value => updateRoute({ process_id: value || null })}
            />
          </div>

          <form
            className="pg-search"
            onSubmit={e => {
              e.preventDefault();
              updateRoute({ q: searchInput.trim() || null });
            }}
          >
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              lang="ko"
              placeholder="프로세스, Pod, 주소 또는 내용 검색"
              value={searchInput}
              aria-label="활동 검색"
              onChange={e => setSearchInput(e.target.value)}
            />
            {searchInput && (
              <button
                type="button"
                className="pg-search-clear"
                aria-label="Clear search"
                onClick={() => {
                  setSearchInput('');
                  if (params.q) updateRoute({ q: null });
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
            <button type="submit" className="pg-search-submit">Search</button>
          </form>
        </div>

        {summary && (
          <div className="pg-verb-rail" role="group" aria-label="Activity filters">
            <button
              type="button"
              className={`pg-verb-chip${!params.verb ? ' is-on' : ''}`}
              onClick={() => updateRoute({ verb: null })}
            >
              All <b>{allVerbsTotal?.toLocaleString('en-US') ?? '—'}</b>
            </button>
            {Object.keys(summary.verbs).filter(v => summary.verbs[v] > 0 || params.verb === v).map(v => {
              const active = params.verb === v;
              return (
                <button
                  key={v}
                  type="button"
                  title={verbTitle(v)}
                  className={`pg-verb-chip${active ? ' is-on' : ''}`}
                  onClick={() => updateRoute({ verb: active ? null : v })}
                >
                  {v} <b>{(summary.verbs[v] ?? 0).toLocaleString('en-US')}</b>
                </button>
              );
            })}
          </div>
        )}

        {activeChips.length > 0 && (
          <div className="pg-active-filters" aria-label="Active filters">
            {activeChips.map(chip => (
              <button key={chip.key} type="button" className="pg-active-chip" onClick={chip.clear}>
                <span>{chip.label}</span>
                <X size={12} aria-hidden="true" />
              </button>
            ))}
            <button type="button" className="pg-clear-all" onClick={resetFilters}>
              <RotateCcw size={12} aria-hidden="true" />Reset filters
            </button>
          </div>
        )}
      </section>

      <QueryState language="ko" query={{ ...graphQuery, data: shownGraph }}
        fallback={<div className="panel pg-canvas-loading" role="status" lang="ko">활동을 불러오는 중입니다</div>}>
        {data => (
          <div className="pg-workspace">
            <section className="panel pg-canvas-panel">
              <header className="pg-canvas-head">
                <div className="pg-canvas-status">
                  <strong>
                    {viewMode === 'graph'
                      ? 'Subject → Activity → Object'
                      : 'Activities by temporal state'}
                  </strong>
                  <span className="panel-meta-pill" role="status">
                    {updating ? '활동을 불러오는 중입니다' : `${data.edges.length} / ${data.total.toLocaleString('en-US')} (${data.summary.total_all.toLocaleString('en-US')} total)`}
                  </span>
                </div>
                <div className="pg-canvas-right">
                  {focusedNodeId ? (
                    <button
                      type="button"
                      className="pg-active-chip"
                      onClick={() => handleFocusNode(null)}
                    >
                      <span>{shortLabel(cleanEntityLabel(focusedNodeLabel || 'Selected node'), 24)} / {updating ? '불러오는 중' : 'Connections: ' + focusedEdgeCount.toLocaleString('en-US')}</span>
                      <X size={12} aria-hidden="true" />
                    </button>
                  ) : viewMode === 'graph' && !isCompactFlow && (
                    <div className="pg-legend-inline" aria-hidden="true">
                      <span><i className="pg-legend-dash" />Before capture</span>
                      <span><i className="dot amber" />Retained in memory</span>
                      <span><i className="dot success" />In progress</span>
                    </div>
                  )}
                  <button
                    type="button"
                    className={`pg-help-btn${showGuide ? ' is-on' : ''}`}
                    aria-expanded={showGuide}
                    aria-label="Help (그래프 사용 방법)"
                    title="그래프 사용 방법"
                    onClick={() => setShowGuide(v => !v)}
                  >
                    <HelpCircle size={14} aria-hidden="true" />
                    <span>Help</span>
                  </button>
                </div>
              </header>

              {showGuide && (
                <div className="pg-guide-bar" role="note" lang="ko">
                  {viewMode === 'lanes' ? <span>활동을 선택하면 복구 데이터와 커널 근거를 확인할 수 있습니다.</span> : <span>
                    왼쪽 <strong>Subject</strong> 또는 오른쪽 <strong>Object</strong>를 선택하면 연결된 활동을 볼 수 있습니다.{' '}
                    가운데 <strong>Activity</strong>를 선택하면 복구 데이터와 커널 근거를 확인할 수 있습니다.
                  </span>}
                </div>
              )}

              {viewMode === 'graph' ? (
                isCompactFlow ? (
                  <MobileFlowList
                    edges={data.edges}
                    selectedId={selectedActivityId}
                    onSelectEdge={handleSelectEdge}
                  />
                ) : (
                  <DirectedFlowCanvas
                    nodes={data.nodes}
                    edges={data.edges}
                    selectedId={selectedActivityId}
                    focusedNodeId={focusedNodeId}
                    onSelectEdge={handleSelectEdge}
                    onFocusNode={handleFocusNode}
                  />
                )
              ) : (
                <TemporalSwimlanes
                  edges={data.edges}
                  selectedId={selectedActivityId}
                  onSelectEdge={handleSelectEdge}
                />
              )}

              {!updating && data.total > data.limit && (
                <Pager dragSelector=".pg-canvas-head, .pg-mobile-list, .pg-lanes"
                  page={page}
                  size={data.limit}
                  total={data.total}
                  onChange={nextPage => updateRoute({ page: nextPage })}
                />
              )}
            </section>

            <EvidenceDrawer
              activityId={selectedActivityId}
              overlay={isOverlayDrawer}
              updating={updating}
              onClose={() => setSelectedActivityId(null)}
              onPivotProcess={pid => updateRoute({ process_id: pid })}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}
