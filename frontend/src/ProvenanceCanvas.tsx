import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Binary, Box, Cpu, Database, FileCode2, FileText, GitBranch, HelpCircle, Network, Layers } from 'lucide-react';
import type { ProvenanceGraphNode, ProvenanceGraphEdge } from './V13Provenance';
import { Empty } from './ui';
import './ProvenanceGraph.css';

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

function entityKindLabel(kind: string): string {
  return ENTITY_KIND_LABEL[kind] || kind;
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

function parseEntityDisplay(node: ProvenanceGraphNode): { title: string; pid?: string } {
  const cleaned = cleanEntityLabel(node.label);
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

export function useMediaQuery(query: string): boolean {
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
export function MobileFlowList({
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
    <div className="pg-mobile-list">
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

export function DirectedFlowCanvas({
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
    if (!wrap || !grid) return;

    let rafId: number | undefined;
    const compute = () => {
      const origin = wrap.getBoundingClientRect();
      if (!origin.width || !origin.height) return;
      const style = getComputedStyle(wrap);
      const zoom = wrap.currentCSSZoom || 1;
      const w = Math.max(wrap.clientWidth, grid.offsetLeft + grid.scrollWidth + parseFloat(style.paddingRight));
      const h = grid.offsetTop + grid.offsetHeight + parseFloat(style.paddingBottom);
      setSvgSize(prev => (prev.w === w && prev.h === h ? prev : { w, h }));

      const rectOf = (sel: string) => {
        const el = wrap.querySelector<HTMLElement>(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          left: (r.left - origin.left) / zoom + wrap.scrollLeft,
          right: (r.right - origin.left) / zoom + wrap.scrollLeft,
          midY: (r.top + r.height / 2 - origin.top) / zoom + wrap.scrollTop,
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
    <div className="pg-flow-scroll" ref={wrapRef}>
      <svg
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
              const display = parseEntityDisplay(n);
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
                      {isKernelByteCounter(e.basis) && <span title={TCP_COUNTER_HELP} aria-label={TCP_COUNTER_HELP}><HelpCircle size={13}/></span>}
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
              const display = parseEntityDisplay(n);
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

