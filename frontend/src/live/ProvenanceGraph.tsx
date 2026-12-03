import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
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
import { QueryState, useApi, usePage, useScreenPreparation, type LiveScreenProps } from './api';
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
  residual: { label: '수집 이전', tone: 'danger' },
  retained: { label: '메모리 잔존', tone: 'amber' },
  in_progress: { label: '진행 중', tone: 'success' },
  unknown: { label: '시점 미확인', tone: 'unknown' },
} as const;

const VERB_HINT: Record<string, string> = {
  start: '프로세스 시작',
  close: '프로세스 종료',
  clone: '프로세스 복제',
  open: '파일 열기',
  exec: '프로그램 실행',
  read: '파일 읽기',
  write: '파일 쓰기',
  delete: '파일 삭제',
  connect: '소켓 연결',
  send: '소켓 송신',
  receive: '소켓 수신',
};

const ENTITY_KIND_LABEL: Record<string, string> = {
  process: '프로세스',
  pod: 'Pod',
  socket: '소켓',
  endpoint: '원격 주소',
  file: '파일',
  library: '라이브러리',
  pipe: '파이프',
  tty: '터미널',
  namespace: '네임스페이스',
  code_page: '코드 영역',
  code_region: '코드 영역',
  unknown: '미확인',
};

const CERTAINTY_LABEL: Record<string, string> = {
  observed: '직접 관측',
  confirmed: '확정',
  inferred: '추정',
  candidate: '후보',
  unresolved: '미확정',
};

function entityKindLabel(kind: string): string {
  return ENTITY_KIND_LABEL[kind] || kind;
}

function certaintyLabel(certainty: string): string {
  return CERTAINTY_LABEL[certainty] || certainty;
}

function cleanEntityLabel(raw: string): string {
  if (raw.startsWith('[special_path_unrendered:')) {
    return '특수 커널 파일 (경로 미지원)';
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

function verbTitle(verb: string): string {
  const ko = VERB_HINT[verb];
  return ko ? `${ko} (${verb})` : verb;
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
  inbound: boolean;
}

const isInboundVerb = (verb: string) => verb === 'receive';
const isKernelByteCounter = (basis: string) =>
  basis === 'tcp_sock_bytes_received' || basis === 'tcp_sock_bytes_sent';
const TCP_COUNTER_HELP =
  '리눅스 커널 소켓(tcp_sock)에 기록된 누적 송수신 바이트 수입니다. 프로세스가 이미 읽어 간 본문은 커널 버퍼에서 비워져 원문이 남지 않으며, 미열람 잔여 버퍼는 Network → 상세 근거 → TCP Queues에서, 앱 메모리 원문은 HTTP·TLS 세션 행위에서 확인할 수 있습니다.';

function dataChipLabel(edge: ProvenanceGraphEdge): string {
  if (edge.data_bytes && edge.data_bytes > 0) return formatBytes(edge.data_bytes);
  if (edge.basis.includes('conntrack')) return 'FLOW';
  if (edge.verb === 'close') return 'EXIT';
  if (edge.verb === 'start' || edge.verb === 'clone' || edge.verb === 'exec') return 'ARGV';
  return 'DATA';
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
    return <Empty>조건에 맞는 행위가 없습니다.</Empty>;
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
              <span className={`pg-temp-dot pg-temp-${tMeta.tone}`} title={tMeta.label}>
                <i aria-hidden="true" />
              </span>
              <span className="pg-verb-name">{e.verb}</span>
              {e.runtime_family && <span className="pg-rt-pill">{e.runtime_family}</span>}
              {e.memory_badges.slice(0, 1).map(b => (
                <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
              ))}
              <span className="pg-ev-count">근거 {e.evidence_count.toLocaleString('ko-KR')}건</span>
            </div>

            <div className="pg-mobile-triple">
              <div className="pg-mobile-end">
                <EntityIcon kind={e.subject_kind} size={13} />
                <span title={e.subject_label}>{shortLabel(e.subject_label, 36)}</span>
              </div>
              {isInboundVerb(e.verb)
                ? <ArrowLeft size={13} className="pg-mobile-arrow" aria-hidden="true" />
                : <ArrowRight size={13} className="pg-mobile-arrow" aria-hidden="true" />}
              <div className="pg-mobile-end pg-mobile-obj">
                <EntityIcon kind={e.object_kind} size={13} />
                <span title={e.object_label}>{shortLabel(e.object_label, 36)}</span>
              </div>
            </div>

            {e.has_data && (
              <div className="pg-data-chip">
                <Database size={12} aria-hidden="true" />
                <b>{dataChipLabel(e)}</b>
                <span>{shortLabel((e.data_preview || e.basis).replace(/\s+/g, ' '), 96)}</span>
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}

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

  const nodeMap = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);

  // Isolate ONLY the focused node's connected subgraph when a Subject/Object is clicked,
  // eliminating plunging off-screen arrows and disjoint competing selections.
  const visibleEdges = useMemo(
    () => (focusedNodeId ? edges.filter(e => e.source === focusedNodeId || e.target === focusedNodeId) : edges),
    [edges, focusedNodeId],
  );

  // Order Subjects & Objects by barycenter (average connected Activity row index) so connected cards
  // sit naturally close horizontally instead of stretching arrows vertically across the canvas.
  const { subjects, objects } = useMemo(() => {
    const subjStats = new Map<string, { node: ProvenanceGraphNode; sum: number; count: number; first: number }>();
    const objStats = new Map<string, { node: ProvenanceGraphNode; sum: number; count: number; first: number }>();
    visibleEdges.forEach((e, idx) => {
      const sNode = nodeMap.get(e.source);
      if (sNode) {
        const cur = subjStats.get(e.source);
        if (cur) { cur.sum += idx; cur.count += 1; }
        else subjStats.set(e.source, { node: sNode, sum: idx, count: 1, first: idx });
      }
      const oNode = nodeMap.get(e.target);
      if (oNode) {
        const cur = objStats.get(e.target);
        if (cur) { cur.sum += idx; cur.count += 1; }
        else objStats.set(e.target, { node: oNode, sum: idx, count: 1, first: idx });
      }
    });
    const order = (a: { sum: number; count: number; first: number }, b: { sum: number; count: number; first: number }) =>
      (a.sum / a.count) - (b.sum / b.count) || a.first - b.first;
    return {
      subjects: [...subjStats.values()].sort(order).map(v => v.node),
      objects: [...objStats.values()].sort(order).map(v => v.node),
    };
  }, [visibleEdges, nodeMap]);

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

      const rectOf = (sel: string) => {
        const el = wrap.querySelector<HTMLElement>(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        // Both rectangles already include scrolling and CSS zoom. SVG units are unzoomed.
        return {
          left: (r.left - origin.left) / scale,
          right: (r.right - origin.left) / scale,
          midY: (r.top + r.height / 2 - origin.top) / scale,
        };
      };

      const subjPos = new Map<string, { right: number; midY: number }>();
      for (const s of subjects) {
        const r = rectOf(`[data-pg-subj="${CSS.escape(s.id)}"]`);
        if (r) subjPos.set(s.id, { right: r.right, midY: r.midY });
      }
      const objPos = new Map<string, { left: number; midY: number }>();
      for (const o of objects) {
        const r = rectOf(`[data-pg-obj="${CSS.escape(o.id)}"]`);
        if (r) objPos.set(o.id, { left: r.left, midY: r.midY });
      }

      const next: CurveGeom[] = [];
      for (const e of visibleEdges) {
        const s = subjPos.get(e.source);
        const o = objPos.get(e.target);
        const mid = rectOf(`[data-pg-edge="${e.activity_id}"]`);
        if (!s || !o || !mid) continue;

        const dashed = e.temporal_state === 'residual';
        const dx1 = (mid.left - s.right) * 0.5;
        const dLeft = `M ${s.right} ${s.midY} C ${s.right + dx1} ${s.midY}, ${mid.left - dx1} ${mid.midY}, ${mid.left} ${mid.midY}`;
        const dx2 = (o.left - mid.right) * 0.5;
        const dRight = `M ${mid.right} ${mid.midY} C ${mid.right + dx2} ${mid.midY}, ${o.left - dx2} ${o.midY}, ${o.left} ${o.midY}`;

        const inbound = isInboundVerb(e.verb);
        next.push(
          { id: `L-${e.activity_id}`, edgeId: e.activity_id, source: e.source, target: e.target, d: dLeft, dashed, isRight: false, inbound },
          { id: `R-${e.activity_id}`, edgeId: e.activity_id, source: e.source, target: e.target, d: dRight, dashed, isRight: true, inbound },
        );
      }
      setGeoms(next);
    };

    const schedule = () => {
      if (!active) return;
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(compute);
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
  }, [subjects, objects, visibleEdges]);

  if (!visibleEdges.length) {
    return <Empty>조건에 맞는 행위가 없습니다.</Empty>;
  }

  const activeEdge = visibleEdges.find(e => e.activity_id === selectedId) ?? null;
  const curveLayer = (curve: CurveGeom) => {
    if (curve.edgeId === selectedId || curve.edgeId === hoveredEdge) return 2;
    return hoveredNode && (hoveredNode === curve.source || hoveredNode === curve.target) ? 1 : 0;
  };
  const paintOrder = [...geoms].sort((a, b) => curveLayer(a) - curveLayer(b));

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
        {paintOrder.map(c => {
          const isSelected = c.edgeId === selectedId;
          const isHovered = c.edgeId === hoveredEdge;
          const touchesHover = hoveredNode ? c.source === hoveredNode || c.target === hoveredNode : false;
          const active = isSelected || isHovered || touchesHover;
          const dimmed = Boolean(activeEdge && !active);
          return (
            <path
              key={c.id}
              d={c.d}
              className={
                'pg-curve' +
                (active ? ' is-active' : '') +
                (dimmed ? ' is-dimmed' : '') +
                (c.dashed ? ' is-dashed' : '')
              }
              markerStart={c.inbound && !c.isRight ? `url(#${active ? 'pg-arrow-active' : 'pg-arrow-default'})` : undefined}
              markerEnd={!c.inbound && c.isRight ? `url(#${active ? 'pg-arrow-active' : 'pg-arrow-default'})` : undefined}
            />
          );
        })}
      </svg>

      <div className="pg-tri-grid" ref={gridRef}>
        <div className="pg-track pg-track-subjects">
          <div className="pg-track-head">
            <span>주체 (Subject)</span>
            <strong>{subjects.length}</strong>
          </div>
          <div className="pg-track-body">
            {subjects.map(n => {
              const isFocused = focusedNodeId === n.id;
              const isConnected = !isFocused && activeEdge?.source === n.id;
              const display = parseEntityDisplay(n.label);
              const effKind = effectiveEntityKind(n.kind, n.label);
              return (
                <button
                  key={n.id}
                  type="button"
                  data-pg-subj={n.id}
                  className={
                    'pg-entity-card pg-entity-subject' +
                    (isFocused ? ' is-focused' : '') +
                    (isConnected ? ' is-connected' : '')
                  }
                  onMouseEnter={() => setHoveredNode(n.id)}
                  onMouseLeave={() => setHoveredNode(null)}
                  onClick={() => onFocusNode(focusedNodeId === n.id ? null : n.id)}
                >
                  <div className="pg-entity-top">
                    <span className="pg-entity-kind">
                      <EntityIcon kind={effKind} size={13} />
                      {entityKindLabel(effKind)}
                    </span>
                    {display.pid && <span className="pg-pid-pill mono">PID {display.pid}</span>}
                    {n.runtime_family && <span className="pg-rt-pill">{n.runtime_family}</span>}
                    {n.lifecycle === 'exited_slab' && <span className="pg-exited-pill">종료됨</span>}
                    {n.memory_only && <span className="pg-mem-dot" title="메모리 근거만" aria-label="메모리 근거만" />}
                  </div>
                  <strong className="pg-entity-label" title={cleanEntityLabel(n.label)}>{shortLabel(display.title, 36)}</strong>
                  <div className="pg-entity-meta">
                    <span title={n.pod_name || n.node_name}>{n.pod_name || n.node_name}</span>
                    <b>{n.activity_count}</b>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pg-track pg-track-actions">
          <div className="pg-track-head">
            <span>행위 · 복원 데이터</span>
            <strong>{visibleEdges.length}</strong>
          </div>
          <div className="pg-track-body">
            {visibleEdges.map(e => {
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
                    <span className={`pg-temp-dot pg-temp-${tMeta.tone}`} title={tMeta.label}>
                      <i aria-hidden="true" />
                    </span>
                    <span className="pg-verb-name" title={verbTitle(e.verb)}>{e.verb}</span>
                    {e.memory_badges.slice(0, 2).map(b => (
                      <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
                    ))}
                    <span className="pg-ev-count" title={e.evidence_tables.join(', ')}>
                      근거 {e.evidence_count.toLocaleString('ko-KR')}건
                    </span>
                  </div>
                  {e.has_data && (
                    <div className="pg-data-chip">
                      <Database size={12} aria-hidden="true" />
                      <b>{dataChipLabel(e)}</b>
                      <span title={e.data_preview || ''}>
                        {shortLabel((e.data_preview || e.basis).replace(/\s+/g, ' '), 110)}
                      </span>
                      {isKernelByteCounter(e.basis) && <HelpTip text={TCP_COUNTER_HELP} />}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="pg-track pg-track-objects">
          <div className="pg-track-head">
            <span>대상 (Object)</span>
            <strong>{objects.length}</strong>
          </div>
          <div className="pg-track-body">
            {objects.map(n => {
              const isFocused = focusedNodeId === n.id;
              const isConnected = !isFocused && activeEdge?.target === n.id;
              const display = parseEntityDisplay(n.label);
              return (
                <button
                  key={n.id}
                  type="button"
                  data-pg-obj={n.id}
                  className={
                    'pg-entity-card pg-entity-object' +
                    (isFocused ? ' is-focused' : '') +
                    (isConnected ? ' is-connected' : '')
                  }
                  onMouseEnter={() => setHoveredNode(n.id)}
                  onMouseLeave={() => setHoveredNode(null)}
                  onClick={() => onFocusNode(focusedNodeId === n.id ? null : n.id)}
                >
                  <div className="pg-entity-top">
                    <span className="pg-entity-kind">
                      <EntityIcon kind={n.kind} size={13} />
                      {entityKindLabel(n.kind)}
                    </span>
                    {display.pid && <span className="pg-pid-pill mono">PID {display.pid}</span>}
                    {n.runtime_family && <span className="pg-rt-pill">{n.runtime_family}</span>}
                    {n.memory_only && <span className="pg-mem-dot" title="메모리 근거만" aria-label="메모리 근거만" />}
                  </div>
                  <strong className="pg-entity-label" title={cleanEntityLabel(n.label)}>{shortLabel(display.title, 36)}</strong>
                  <div className="pg-entity-meta">
                    <span title={n.pod_name || n.node_name}>{n.pod_name || n.node_name}</span>
                    <b>{n.activity_count}</b>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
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
    return <Empty>조건에 맞는 행위가 없습니다.</Empty>;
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
                <p className="pg-lane-empty">표시할 행위 없음</p>
              ) : (
                list.map(e => {
                  const isSelected = e.activity_id === selectedId;
                  const inbound = isInboundVerb(e.verb);
                  const Direction = inbound ? ArrowLeft : ArrowRight;
                  const preview = e.has_data ? (e.data_preview || e.basis).replace(/\s+/g, ' ') : null;
                  return (
                    <button
                      key={e.activity_id}
                      type="button"
                      className={`pg-lane-card${isSelected ? ' is-selected' : ''}`}
                      aria-pressed={isSelected}
                      onClick={() => onSelectEdge(e)}
                    >
                      <span className="pg-lane-relation">
                        <LaneEntity roleLabel="주체" kind={e.subject_kind} label={e.subject_label} />
                        <span className="pg-lane-action">
                          <span className="pg-lane-connection">
                            <span className="pg-lane-verb" title={verbTitle(e.verb)}>{e.verb}</span>
                            <span className="pg-lane-direction" role="img" aria-label={inbound ? '대상에서 주체로' : '주체에서 대상으로'}>
                              <Direction size={16} aria-hidden="true" />
                            </span>
                          </span>
                          {e.memory_badges.length > 0 && (
                            <span className="pg-lane-badges">
                              {e.memory_badges.slice(0, 2).map(b => (
                                <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
                              ))}
                            </span>
                          )}
                        </span>
                        <LaneEntity roleLabel="대상" kind={e.object_kind} label={e.object_label} />
                      </span>
                      {preview !== null && (
                        <span className="pg-data-chip pg-lane-preview" title={preview}>
                          <Database size={13} aria-hidden="true" />
                          <b>{dataChipLabel(e)}</b>
                          <span>{preview}</span>
                        </span>
                      )}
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
          <strong>행위를 선택하세요</strong>
        </div>
      </aside>
    );
  }

  const drawerNode = (
    <aside
      className={`panel pg-drawer${overlay ? ' pg-drawer-sheet' : ''}`}
      aria-label="행위 상세"
    >
      {overlay && <div className="pg-sheet-handle" aria-hidden="true" />}
      <header className="pg-drawer-head">
        <div className="pg-drawer-title">
          <strong>행위 상세</strong>
          <span className="pg-id-pill">#{activityId}</span>
        </div>
        <button type="button" className="pg-icon-btn" onClick={onClose} aria-label="닫기">
          <X size={16} />
        </button>
      </header>

      {updating && overlay && <p className="pg-drawer-loading" role="status">행위 결과 불러오는 중</p>}
      <div className="pg-drawer-body dashboard-scrollbar" inert={updating || undefined}>
        {detail.loading && !detail.data && (
          <p className="pg-drawer-loading" role="status">근거 불러오는 중</p>
        )}
        <QueryState query={detail}>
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
                    {d.runtime_family && <span className="pg-rt-pill">{d.runtime_family}</span>}
                  </div>
                  <div className="pg-triple-visual">
                    <div className="pg-triple-end">
                      <small>
                        {isInboundVerb(d.verb) ? '수신 · ' : ''}
                        {entityKindLabel(effectiveEntityKind(d.subject_kind, d.subject_label))}
                      </small>
                      <strong>{cleanEntityLabel(d.subject_label)}</strong>
                    </div>
                    {isInboundVerb(d.verb)
                      ? <ArrowLeft size={15} className="pg-triple-sep" aria-hidden="true" />
                      : <ArrowRight size={15} className="pg-triple-sep" aria-hidden="true" />}
                    <div className="pg-triple-end">
                      <small>
                        {isInboundVerb(d.verb) ? '송신 상대 · ' : ''}
                        {entityKindLabel(effectiveEntityKind(d.object_kind, d.object_label))}
                      </small>
                      <strong>{cleanEntityLabel(d.object_label)}</strong>
                    </div>
                  </div>
                  <div className="pg-basis-line">
                    <code>{d.basis}</code>
                    <span>{d.node_name}</span>
                  </div>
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
                            출발 프로세스만
                          </button>
                          <a
                            className="pg-mini-btn"
                            href={href('workload', { process_id: d.subject_process_id, evidence: 'resources' })}
                          >
                            메모리 근거 <ExternalLink size={11} />
                          </a>
                        </>
                      )}
                      {d.object_process_id && d.object_process_id !== d.subject_process_id && (
                        <button
                          type="button"
                          className="pg-mini-btn"
                          onClick={() => { onPivotProcess(d.object_process_id!); if (overlay) onClose(); }}
                        >
                          대상 프로세스만
                        </button>
                      )}
                    </div>
                  )}
                </section>

                {d.session && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span><LockOpen size={13} /> 세션 정보</span>
                      <small>{d.session.protocol} · {d.session.direction}</small>
                    </header>
                    <dl className="pg-kv-grid">
                      {d.session.method && (
                        <div><dt>요청 메서드</dt><dd><code>{d.session.method} {d.session.path_or_uri || ''}</code></dd></div>
                      )}
                      {d.session.host_header && (
                        <div><dt>호스트</dt><dd><code>{d.session.host_header}</code></dd></div>
                      )}
                      {d.session.tls_sni && (
                        <div><dt>TLS SNI</dt><dd><code>{d.session.tls_sni}</code></dd></div>
                      )}
                      {d.session.tls_cipher && (
                        <div><dt>암호화 스위트</dt><dd><code>{d.session.tls_cipher}</code></dd></div>
                      )}
                      {d.session.remote_endpoint && (
                        <div><dt>원격 주소</dt><dd><code>{d.session.remote_endpoint}</code></dd></div>
                      )}
                      <div>
                        <dt>복호화 상태</dt>
                        <dd>{d.session.decrypted ? <span className="pg-badge pg-badge-live">복호화된 데이터</span> : '평문 · 미암호화'}</dd>
                      </div>
                      {d.session.headers && Object.keys(d.session.headers).length > 0 && (
                        <div>
                          <dt>HTTP 헤더</dt>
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
                      <span><Terminal size={13} /> 추출 메타데이터</span>
                    </header>
                    <dl className="pg-kv-grid">
                      {(Array.isArray(d.detail?.argv) && d.detail.argv.length > 0) && (
                        <div>
                          <dt>실행 인자</dt>
                          <dd><code>{d.detail.argv.join(' ')}</code></dd>
                        </div>
                      )}
                      {(typeof d.detail?.argv === 'string' && d.detail.argv.trim().length > 0) && (
                        <div>
                          <dt>실행 인자</dt>
                          <dd><code>{d.detail.argv}</code></dd>
                        </div>
                      )}
                      {d.detail?.exit_status != null && (
                        <div>
                          <dt>종료 코드</dt>
                          <dd><code>{d.detail.exit_status}</code></dd>
                        </div>
                      )}
                      {d.detail?.term_signal != null && (
                        <div>
                          <dt>종료 시그널</dt>
                          <dd><code>{d.detail.term_signal}</code></dd>
                        </div>
                      )}
                      {Array.isArray(d.detail?.status_flags) && d.detail.status_flags.length > 0 && (
                        <div>
                          <dt>연결 추적 상태</dt>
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
                        {isKernelByteCounter(d.basis) && !payload ? (
                          <>커널 누적 통신량<HelpTip text={TCP_COUNTER_HELP} /></>
                        ) : (
                          '복원 원문'
                        )}
                      </span>
                      <div className="pg-payload-tools">
                        {copySource && (
                          <button
                            type="button"
                            className="pg-copy-btn"
                            onClick={() => copyText(copySource)}
                            aria-label="복원 데이터 복사"
                          >
                            {copyStatus === 'done' ? <Check size={12} /> : <Copy size={12} />}
                            <span role="status">{copyStatus === 'done' ? '복사됨' : copyStatus === 'failed' ? '복사 실패' : '복사'}</span>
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
                          <span>{formatBytes(payload.raw_length)} ({payload.raw_length.toLocaleString()} B)</span>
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
                              이전 구간
                            </button>
                            <span>{(byteOffset + 1).toLocaleString()}–{(byteOffset + payload.returned_length).toLocaleString()} B</span>
                            <button type="button" className="pg-mini-btn" disabled={!payload.truncated}
                              onClick={() => setByteOffset(byteOffset + payload.returned_length)}>
                              다음 구간
                            </button>
                          </div>
                        )}
                      </>
                    ) : byteOffset > 0 ? (
                      <>
                        {extraBytes.loading && <div role="status">불러오는 중</div>}
                        <QueryState query={extraBytes}>{() => null}</QueryState>
                        <button type="button" className="pg-mini-btn" onClick={() => setByteOffset(0)}>첫 구간</button>
                      </>
                    ) : (
                      <pre className="pg-payload-pre dashboard-scrollbar">{d.data_preview}</pre>
                    )}
                  </section>
                )}

                {hasChain && chain && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span><Workflow size={13} /> 런타임 ↔ 커널 근거 체인</span>
                    </header>
                    <div className="pg-chain-steps">
                      {chain.goroutines && chain.goroutines.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">고루틴</div>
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
                          <div className="pg-chain-label">OS 스레드</div>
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
                          <summary>스택 프레임 · {chain.stack_frames.length}</summary>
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
                          <div className="pg-chain-label">호출 함수</div>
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
                          <div className="pg-chain-label">호출 지점</div>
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
                          <summary>객체 참조 위치 · {chain.runtime_roots.length}</summary>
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
                          <div className="pg-chain-label">런타임 객체</div>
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
                          <summary>객체 간 참조 · {chain.runtime_links.length}</summary>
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
                          <div className="pg-chain-label">커널 FD 연결</div>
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
                    <span><Terminal size={13} /> 원본 증거 항목</span>
                    <small>{d.evidence.length.toLocaleString('ko-KR')}건</small>
                  </header>
                  <div className="pg-ev-table-wrap dashboard-scrollbar">
                    <table className="pg-ev-table">
                      <thead>
                        <tr>
                          <th>출처</th>
                          <th>주소 · 오프셋</th>
                          <th>수집 입력</th>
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
      <dialog ref={dialogRef} className="pg-sheet-backdrop" aria-label="행위 상세"
        onCancel={event => { event.preventDefault(); onClose(); }}
        onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
        {drawerNode}
      </dialog>
    );
  }
  return drawerNode;
}

export default function ProvenanceGraphScreen({ params, activeCase, onPrepared }: LiveScreenProps) {
  const scope: ProvenanceScope =
    params.scope === 'memory_only' || params.scope === 'all' ? params.scope : 'focus';
  const viewMode: 'graph' | 'lanes' = params.mode === 'lanes' ? 'lanes' : 'graph';
  const page = usePage(params);

  const isOverlayDrawer = useMediaQuery('(max-width: 1080px)');
  const isCompactFlow = useMediaQuery('(max-width: 720px)');

  const [searchInput, setSearchInput] = useState(params.q || '');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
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
      limit: PAGE_LIMIT,
      offset: (page - 1) * PAGE_LIMIT,
    }),
    [params.node, params.pod_uid, params.process_id, params.verb, params.state, scope, params.data, params.mem, params.q, page],
  );

  const graphQuery = useApi<ProvenanceGraphResponse>('/provenance/graph', queryFilters);
  const preparing = useScreenPreparation(onPrepared, graphQuery);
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

  if (preparing) return null;

  const updateRoute = (changes: RouteParams) => {
    setFocusedNodeId(null);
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
      page: 1,
      ...changes,
    });
  };

  const resetFilters = () => {
    setSearchInput('');
    setFocusedNodeId(null);
    go('provenance', { scope: 'focus', mode: viewMode });
  };

  const summary = shownGraph?.summary;
  const allVerbsTotal = summary?.verb_filter_total ?? (params.verb ? undefined : shownGraph?.total);

  const activeChips: { key: string; label: string; clear: () => void }[] = [];
  if (params.node) {
    const n = activeCase.nodes.find(item => item.id === params.node);
    activeChips.push({ key: 'node', label: `노드: ${n?.name || params.node}`, clear: () => updateRoute({ node: null, pod_uid: null, process_id: null }) });
  }
  if (params.pod_uid) {
    const p = summary?.available_pods.find(item => item.pod_uid === params.pod_uid);
    activeChips.push({ key: 'pod', label: `Pod: ${p?.pod_name || params.pod_uid.slice(0, 8)}`, clear: () => updateRoute({ pod_uid: null, process_id: null }) });
  }
  if (params.process_id) {
    const pr = summary?.available_processes.find(item => item.process_id === params.process_id);
    activeChips.push({ key: 'proc', label: `프로세스: ${pr ? `${pr.comm} (${pr.host_pid})` : params.process_id}`, clear: () => updateRoute({ process_id: null }) });
  }
  if (params.state && Object.prototype.hasOwnProperty.call(TEMPORAL_META, params.state)) {
    const meta = TEMPORAL_META[params.state as TemporalState];
    activeChips.push({ key: 'state', label: `시점: ${meta.label}`, clear: () => updateRoute({ state: null }) });
  }
  if (params.verb) {
    activeChips.push({ key: 'verb', label: `행위: ${params.verb}`, clear: () => updateRoute({ verb: null }) });
  }
  if (params.data === '1') {
    activeChips.push({ key: 'data', label: '복원 원문 있음', clear: () => updateRoute({ data: null }) });
  }
  if (params.mem === '1') {
    activeChips.push({ key: 'mem', label: '메모리 근거만', clear: () => updateRoute({ mem: null }) });
  }
  if (params.q) {
    activeChips.push({ key: 'q', label: `검색: ${params.q}`, clear: () => { setSearchInput(''); updateRoute({ q: null }); } });
  }

  const focusedNodeLabel = focusedNodeId
    ? shownGraph?.nodes.find(n => n.id === focusedNodeId)?.label
    : null;
  const focusedEdgeCount = focusedNodeId && edges
    ? edges.filter(e => e.source === focusedNodeId || e.target === focusedNodeId).length
    : 0;

  const handleFocusNode = (nodeId: string | null) => {
    if (updating) return;
    setFocusedNodeId(nodeId);
    if (nodeId && edges) {
      const first = edges.find(e => e.source === nodeId || e.target === nodeId);
      if (first) setSelectedActivityId(first.activity_id);
    }
  };

  const handleSelectEdge = (edge: ProvenanceGraphEdge) => {
    if (updating) return;
    if (focusedNodeId && edge.source !== focusedNodeId && edge.target !== focusedNodeId) {
      setFocusedNodeId(null);
    }
    setSelectedActivityId(edge.activity_id);
  };

  return (
    <div className="pg-screen live-screen provenance-screen" data-theme="dark">
      <Title
        end={
          <div className="pg-head-actions">
            <a className="btn" href={href('evidence', { tab: 'files', q: params.q, node: params.node })}>파일 메타데이터</a>
            <div className="pg-seg" role="group" aria-label="분석 범위">
              {(
                [
                  ['focus', 'Pod·주요 행위'],
                  ['memory_only', '메모리 근거만'],
                  ['all', '전체'],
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
              text="'Pod·주요 행위'는 Pod 관련 행위와 주요 시스템 행위만 추려 보여줍니다. 전체 시스템 노이즈까지 확인하려면 '전체'를 선택하세요."
            />
            <div className="pg-seg" role="group" aria-label="보기 방식">
              <button
                type="button"
                className={viewMode === 'graph' ? 'is-on' : ''}
                onClick={() => updateRoute({ mode: 'graph', page })}
              >
                <Activity size={14} /> 연결 그래프
              </button>
              <button
                type="button"
                className={viewMode === 'lanes' ? 'is-on' : ''}
                onClick={() => updateRoute({ mode: 'lanes', page })}
              >
                <Layers size={14} /> 시점별 보기
              </button>
            </div>
          </div>
        }
      >
        Provenance Graph
      </Title>

      {summary && (
        <section className="panel pg-kpi-strip" aria-label="행위 요약">
          <button
            type="button"
            className={`pg-kpi${params.state === 'residual' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'residual' ? null : 'residual' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot danger" aria-hidden="true" />수집 이전</span>
              <span className="pg-kpi-desc">종료·삭제 후 흔적</span>
            </div>
            <strong>{summary.temporal.residual.toLocaleString('ko-KR')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.state === 'retained' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'retained' ? null : 'retained' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot amber" aria-hidden="true" />메모리 잔존</span>
              <span className="pg-kpi-desc">메모리에 남아 있음</span>
            </div>
            <strong>{summary.temporal.retained.toLocaleString('ko-KR')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.state === 'in_progress' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'in_progress' ? null : 'in_progress' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot success" aria-hidden="true" />진행 중</span>
              <span className="pg-kpi-desc">수집 시점 실행 중</span>
            </div>
            <strong>{summary.temporal.in_progress.toLocaleString('ko-KR')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.data === '1' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ data: params.data === '1' ? null : '1' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot blue" aria-hidden="true" />복원 원문</span>
              <span className="pg-kpi-desc">원문 데이터 보유</span>
            </div>
            <strong>{summary.with_data_count.toLocaleString('ko-KR')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.mem === '1' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ mem: params.mem === '1' ? null : '1' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label">
                <i className="dot purple" aria-hidden="true" />
                메모리 전용
                <HelpTip
                  align="right"
                  text="실행 중인 프로세스·파일·소켓 목록에는 남지 않고 메모리 구조체·슬랩·캐시 흔적으로만 확인된 행위입니다."
                />
              </span>
              <span className="pg-kpi-desc">메모리에서만 확인</span>
            </div>
            <strong>{summary.memory_only_count.toLocaleString('ko-KR')}</strong>
          </button>
        </section>
      )}

      <section className="panel pg-toolbar">
        <div className="pg-filter-row">
          <div className="pg-select-group">
            <Filter size={14} aria-hidden="true" />
            {activeCase.nodes.length > 1 && (
              <FilterMenu
                name="노드"
                hideLabel
                align="left"
                allLabel={`전체 노드 (${activeCase.nodes.length})`}
                options={activeCase.nodes.map(n => ({ id: n.id, name: n.name }))}
                selected={params.node}
                onChange={value => updateRoute({ node: value || null, pod_uid: null, process_id: null })}
              />
            )}
            <FilterMenu
              name="Pod"
              hideLabel
              align="left"
              disabled={!summary}
              allLabel={`전체 Pod (${summary?.available_pods.length ?? '—'})`}
              options={(summary?.available_pods ?? []).map(p => ({
                id: p.pod_uid,
                name: `${p.pod_name} (${p.node_name})`,
              }))}
              selected={params.pod_uid}
              onChange={value => updateRoute({ pod_uid: value || null, process_id: null })}
            />
            <FilterMenu
              name="프로세스"
              hideLabel
              align="left"
              disabled={!summary}
              allLabel={`전체 프로세스 (${summary?.available_processes.length ?? '—'})`}
              options={(summary?.available_processes ?? []).map(p => ({
                id: p.process_id,
                name: `${p.comm} (PID ${p.host_pid}${p.pod_name ? ` · ${p.pod_name}` : ''})`,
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
              placeholder="프로세스 · Pod · 주소 · 원문 검색"
              value={searchInput}
              aria-label="행위 검색"
              onChange={e => setSearchInput(e.target.value)}
            />
            {searchInput && (
              <button
                type="button"
                className="pg-search-clear"
                aria-label="검색어 지우기"
                onClick={() => {
                  setSearchInput('');
                  if (params.q) updateRoute({ q: null });
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
            <button type="submit" className="pg-search-submit">검색</button>
          </form>
        </div>

        {summary && (
          <div className="pg-verb-rail" role="group" aria-label="행위 필터">
            <button
              type="button"
              className={`pg-verb-chip${!params.verb ? ' is-on' : ''}`}
              onClick={() => updateRoute({ verb: null })}
            >
              전체 <b>{allVerbsTotal?.toLocaleString('ko-KR') ?? '—'}</b>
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
                  {v} <b>{(summary.verbs[v] ?? 0).toLocaleString('ko-KR')}</b>
                </button>
              );
            })}
          </div>
        )}

        {activeChips.length > 0 && (
          <div className="pg-active-filters" aria-label="적용된 필터">
            {activeChips.map(chip => (
              <button key={chip.key} type="button" className="pg-active-chip" onClick={chip.clear}>
                <span>{chip.label}</span>
                <X size={12} aria-hidden="true" />
              </button>
            ))}
            <button type="button" className="pg-clear-all" onClick={resetFilters}>
              <RotateCcw size={12} aria-hidden="true" />초기화
            </button>
          </div>
        )}
      </section>

      <QueryState query={{ ...graphQuery, data: shownGraph }}
        fallback={<div className="panel pg-canvas-loading" role="status">행위 결과 불러오는 중</div>}>
        {data => (
          <div className="pg-workspace">
            <section className="panel pg-canvas-panel">
              <header className="pg-canvas-head">
                <div className="pg-canvas-status">
                  <strong>
                    {viewMode === 'graph'
                      ? '주체 → 행위 → 대상'
                      : '시점별 행위'}
                  </strong>
                  <span className="panel-meta-pill" role="status">
                    {updating ? '행위 결과 불러오는 중' : `${data.edges.length} / ${data.total.toLocaleString('ko-KR')} (전체 ${data.summary.total_all.toLocaleString('ko-KR')})`}
                  </span>
                </div>
                <div className="pg-canvas-right">
                  {focusedNodeId ? (
                    <button
                      type="button"
                      className="pg-active-chip"
                      onClick={() => handleFocusNode(null)}
                    >
                      <span>{shortLabel(cleanEntityLabel(focusedNodeLabel || '선택 노드'), 24)} · 연결 {focusedEdgeCount}건</span>
                      <X size={12} aria-hidden="true" />
                    </button>
                  ) : viewMode === 'graph' && !isCompactFlow && (
                    <div className="pg-legend-inline" aria-hidden="true">
                      <span><i className="pg-legend-dash" />수집 이전</span>
                      <span><i className="dot amber" />메모리 잔존</span>
                      <span><i className="dot success" />진행 중</span>
                    </div>
                  )}
                  <button
                    type="button"
                    className={`pg-help-btn${showGuide ? ' is-on' : ''}`}
                    aria-expanded={showGuide}
                    aria-label="그래프 사용 도움말"
                    title="그래프 사용 도움말"
                    onClick={() => setShowGuide(v => !v)}
                  >
                    <HelpCircle size={14} aria-hidden="true" />
                    <span>도움말</span>
                  </button>
                </div>
              </header>

              {showGuide && (
                <div className="pg-guide-bar" role="note">
                  {viewMode === 'lanes' ? <span>행위 카드를 선택하면 복원 원문과 커널 근거를 확인할 수 있습니다.</span> : <span>
                    왼쪽 <strong>주체(Subject)</strong>나 오른쪽 <strong>대상(Object)</strong> 카드를 클릭하면 해당 항목과 연결된 행위만 모아 보여줍니다.
                    가운데 <strong>행위(Activity)</strong> 카드를 클릭하면 복원 원문과 커널 근거를 확인합니다.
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
