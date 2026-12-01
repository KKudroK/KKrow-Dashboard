import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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

const TEMPORAL_META: Record<TemporalState, { label: string; sub: string; tone: 'danger' | 'amber' | 'success' }> = {
  residual: { label: 'Residual', sub: '수집 이전', tone: 'danger' },
  retained: { label: 'Retained', sub: '메모리 잔존', tone: 'amber' },
  in_progress: { label: 'In progress', sub: '진행 중', tone: 'success' },
};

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
    case 'socket':
    case 'endpoint':
      return <Network size={size} aria-hidden="true" />;
    case 'file':
    case 'tty':
      return <FileText size={size} aria-hidden="true" />;
    case 'pipe':
      return <GitBranch size={size} aria-hidden="true" />;
    case 'namespace':
      return <Layers size={size} aria-hidden="true" />;
    case 'code_page':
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
    <div className="pg-mobile-list">
      {edges.map(e => {
        const tMeta = TEMPORAL_META[e.temporal_state] ?? TEMPORAL_META.retained;
        const isSelected = e.activity_id === selectedId;
        return (
          <button
            key={e.activity_id}
            type="button"
            className={`pg-mobile-card${isSelected ? ' is-selected' : ''}`}
            onClick={() => onSelectEdge(e)}
          >
            <div className="pg-action-row">
              <span className={`pg-temp-dot pg-temp-${tMeta.tone}`} title={`${tMeta.label} · ${tMeta.sub}`}>
                <i aria-hidden="true" />
              </span>
              <span className="pg-verb-name">{e.verb}</span>
              {e.runtime_family && <span className="pg-rt-pill">{e.runtime_family}</span>}
              {e.memory_badges.slice(0, 1).map(b => (
                <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
              ))}
              <span className="pg-ev-count">{e.evidence_count} ev</span>
            </div>

            <div className="pg-mobile-triple">
              <div className="pg-mobile-end">
                <EntityIcon kind={e.subject_kind} size={13} />
                <span title={e.subject_label}>{shortLabel(e.subject_label, 36)}</span>
              </div>
              <ArrowRight size={13} className="pg-mobile-arrow" aria-hidden="true" />
              <div className="pg-mobile-end pg-mobile-obj">
                <EntityIcon kind={e.object_kind} size={13} />
                <span title={e.object_label}>{shortLabel(e.object_label, 36)}</span>
              </div>
            </div>

            {e.has_data && (
              <div className="pg-data-chip">
                <Database size={12} aria-hidden="true" />
                {e.data_bytes ? <b>{formatBytes(e.data_bytes)}</b> : <b>DATA</b>}
                <span>{shortLabel((e.data_preview || e.basis).replace(/\s+/g, ' '), 48)}</span>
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
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<number | null>(null);
  const [geoms, setGeoms] = useState<CurveGeom[]>([]);
  const [svgSize, setSvgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const nodeMap = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);

  const { subjects, objects } = useMemo(() => {
    const subjIds = new Set<string>();
    const objIds = new Set<string>();
    const subjList: ProvenanceGraphNode[] = [];
    const objList: ProvenanceGraphNode[] = [];
    for (const e of edges) {
      if (!subjIds.has(e.source)) {
        subjIds.add(e.source);
        const n = nodeMap.get(e.source);
        if (n) subjList.push(n);
      }
      if (!objIds.has(e.target)) {
        objIds.add(e.target);
        const n = nodeMap.get(e.target);
        if (n) objList.push(n);
      }
    }
    return { subjects: subjList, objects: objList };
  }, [edges, nodeMap]);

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
      const w = Math.max(wrap.clientWidth, grid.offsetLeft + grid.scrollWidth + parseFloat(style.paddingRight));
      const h = grid.offsetTop + grid.offsetHeight + parseFloat(style.paddingBottom);
      setSvgSize(prev => (prev.w === w && prev.h === h ? prev : { w, h }));

      const rectOf = (sel: string) => {
        const el = wrap.querySelector<HTMLElement>(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          left: r.left - origin.left + wrap.scrollLeft,
          right: r.right - origin.left + wrap.scrollLeft,
          midY: r.top + r.height / 2 - origin.top + wrap.scrollTop,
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
      for (const e of edges) {
        const s = subjPos.get(e.source);
        const o = objPos.get(e.target);
        const mid = rectOf(`[data-pg-edge="${e.activity_id}"]`);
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
  }, [subjects, objects, edges]);

  if (!edges.length) {
    return <Empty>조건에 맞는 행위가 없습니다.</Empty>;
  }

  // Only explicit click focus dims unrelated cards; casual hover smoothly illuminates curves only.
  const curveHighlightNode = focusedNodeId ?? hoveredNode;
  const curveLayer = (curve: CurveGeom) => {
    if (curve.edgeId === selectedId || curve.edgeId === hoveredEdge) return 2;
    return curveHighlightNode === curve.source || curveHighlightNode === curve.target ? 1 : 0;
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
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="5.5"
            markerHeight="5.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" className="pg-marker-default" />
          </marker>
          <marker
            id="pg-arrow-active"
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="5.5"
            markerHeight="5.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" className="pg-marker-active" />
          </marker>
        </defs>
        {paintOrder.map(c => {
          const isSelected = c.edgeId === selectedId;
          const isHovered = c.edgeId === hoveredEdge;
          const touchesHighlight = curveHighlightNode
            ? c.source === curveHighlightNode || c.target === curveHighlightNode
            : false;
          const touchesFocus = focusedNodeId
            ? c.source === focusedNodeId || c.target === focusedNodeId
            : false;
          const active = isSelected || isHovered || touchesHighlight;
          const dimmed = Boolean(focusedNodeId && !touchesFocus && !isSelected && !isHovered);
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
              markerEnd={c.isRight ? `url(#${active ? 'pg-arrow-active' : 'pg-arrow-default'})` : undefined}
            />
          );
        })}
      </svg>

      <div className="pg-tri-grid" ref={gridRef}>
        <div className="pg-track pg-track-subjects">
          <div className="pg-track-head">
            <span>Subject</span>
            <strong>{subjects.length}</strong>
          </div>
          <div className="pg-track-body">
            {subjects.map(n => {
              const isFocused = focusedNodeId === n.id;
              const isRelated = focusedNodeId
                ? n.id === focusedNodeId || edges.some(e => e.source === n.id && e.target === focusedNodeId)
                : true;
              return (
                <button
                  key={n.id}
                  type="button"
                  data-pg-subj={n.id}
                  className={
                    'pg-entity-card pg-entity-subject' +
                    (isFocused ? ' is-focused' : '') +
                    (!isRelated ? ' is-dimmed' : '')
                  }
                  onMouseEnter={() => setHoveredNode(n.id)}
                  onMouseLeave={() => setHoveredNode(null)}
                  onClick={() => onFocusNode(focusedNodeId === n.id ? null : n.id)}
                >
                  <div className="pg-entity-top">
                    <span className="pg-entity-kind">
                      <EntityIcon kind={n.kind} size={13} />
                      {n.kind}
                    </span>
                    {n.runtime_family && <span className="pg-rt-pill">{n.runtime_family}</span>}
                    {n.lifecycle === 'exited_slab' && <span className="pg-exited-pill">exited</span>}
                    {n.memory_only && <span className="pg-mem-dot" title="Memory-Only" aria-label="Memory-Only" />}
                  </div>
                  <strong className="pg-entity-label" title={n.label}>{shortLabel(n.label, 38)}</strong>
                  <div className="pg-entity-meta">
                    <span>{n.pod_name || n.node_name}</span>
                    <b>{n.activity_count}</b>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pg-track pg-track-actions">
          <div className="pg-track-head">
            <span>Activity · Data</span>
            <strong>{edges.length}</strong>
          </div>
          <div className="pg-track-body">
            {edges.map(e => {
              const tMeta = TEMPORAL_META[e.temporal_state] ?? TEMPORAL_META.retained;
              const isSelected = e.activity_id === selectedId;
              const isDimmed = Boolean(focusedNodeId && e.source !== focusedNodeId && e.target !== focusedNodeId && !isSelected);
              return (
                <button
                  key={e.activity_id}
                  type="button"
                  data-pg-edge={e.activity_id}
                  className={
                    'pg-action-pill' +
                    (isSelected ? ' is-selected' : '') +
                    (isDimmed ? ' is-dimmed' : '')
                  }
                  onMouseEnter={() => setHoveredEdge(e.activity_id)}
                  onMouseLeave={() => setHoveredEdge(null)}
                  onClick={() => onSelectEdge(e)}
                >
                  <div className="pg-action-row">
                    <span className={`pg-temp-dot pg-temp-${tMeta.tone}`} title={`${tMeta.label} · ${tMeta.sub}`}>
                      <i aria-hidden="true" />
                    </span>
                    <span className="pg-verb-name">{e.verb}</span>
                    {e.memory_badges.slice(0, 2).map(b => (
                      <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
                    ))}
                    <span className="pg-ev-count" title={e.evidence_tables.join(', ')}>
                      {e.evidence_count} ev
                    </span>
                  </div>
                  {e.has_data && (
                    <div className="pg-data-chip">
                      <Database size={12} aria-hidden="true" />
                      {e.data_bytes ? <b>{formatBytes(e.data_bytes)}</b> : <b>DATA</b>}
                      <span title={e.data_preview || ''}>
                        {shortLabel((e.data_preview || e.basis).replace(/\s+/g, ' '), 56)}
                      </span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="pg-track pg-track-objects">
          <div className="pg-track-head">
            <span>Object</span>
            <strong>{objects.length}</strong>
          </div>
          <div className="pg-track-body">
            {objects.map(n => {
              const isFocused = focusedNodeId === n.id;
              const isRelated = focusedNodeId
                ? n.id === focusedNodeId || edges.some(e => e.target === n.id && e.source === focusedNodeId)
                : true;
              return (
                <button
                  key={n.id}
                  type="button"
                  data-pg-obj={n.id}
                  className={
                    'pg-entity-card pg-entity-object' +
                    (isFocused ? ' is-focused' : '') +
                    (!isRelated ? ' is-dimmed' : '')
                  }
                  onMouseEnter={() => setHoveredNode(n.id)}
                  onMouseLeave={() => setHoveredNode(null)}
                  onClick={() => onFocusNode(focusedNodeId === n.id ? null : n.id)}
                >
                  <div className="pg-entity-top">
                    <span className="pg-entity-kind">
                      <EntityIcon kind={n.kind} size={13} />
                      {n.kind}
                    </span>
                    {n.runtime_family && <span className="pg-rt-pill">{n.runtime_family}</span>}
                    {n.memory_only && <span className="pg-mem-dot" title="Memory-Only" aria-label="Memory-Only" />}
                  </div>
                  <strong className="pg-entity-label" title={n.label}>{shortLabel(n.label, 38)}</strong>
                  <div className="pg-entity-meta">
                    <span>{n.pod_name || n.node_name}</span>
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

function TemporalSwimlanes({
  edges,
  selectedId,
  onSelectEdge,
}: {
  edges: ProvenanceGraphEdge[];
  selectedId: number | null;
  onSelectEdge: (edge: ProvenanceGraphEdge) => void;
}) {
  const lanes: TemporalState[] = ['residual', 'retained', 'in_progress'];
  const grouped = useMemo(() => {
    const map: Record<TemporalState, ProvenanceGraphEdge[]> = {
      residual: [],
      retained: [],
      in_progress: [],
    };
    for (const e of edges) {
      (map[e.temporal_state] ?? map.retained).push(e);
    }
    return map;
  }, [edges]);

  if (!edges.length) {
    return <Empty>조건에 맞는 행위가 없습니다.</Empty>;
  }

  return (
    <div className="pg-lanes">
      {lanes.map(state => {
        const meta = TEMPORAL_META[state];
        const list = grouped[state];
        return (
          <section key={state} className="pg-lane">
            <header className="pg-lane-head">
              <div className="pg-lane-title">
                <span className={`pg-temp-dot pg-temp-${meta.tone}`}>
                  <i aria-hidden="true" />
                </span>
                <strong>{meta.label}</strong>
                <small>{meta.sub}</small>
              </div>
              <b className="pg-lane-count">{list.length}</b>
            </header>
            <div className="pg-lane-list">
              {list.length === 0 ? (
                <div className="pg-lane-empty">—</div>
              ) : (
                list.map(e => {
                  const isSelected = e.activity_id === selectedId;
                  return (
                    <button
                      key={e.activity_id}
                      type="button"
                      className={`pg-lane-card${isSelected ? ' is-selected' : ''}`}
                      onClick={() => onSelectEdge(e)}
                    >
                      <div className="pg-triple-line">
                        <span className="pg-triple-node" title={e.subject_label}>
                          <EntityIcon kind={e.subject_kind} size={13} />
                          {shortLabel(e.subject_label, 28)}
                        </span>
                        <span className="pg-triple-arrow">
                          <span className="pg-verb-chip-inline">{e.verb}</span>
                          <ArrowRight size={12} aria-hidden="true" />
                        </span>
                        <span className="pg-triple-node pg-triple-obj" title={e.object_label}>
                          <EntityIcon kind={e.object_kind} size={13} />
                          {shortLabel(e.object_label, 28)}
                        </span>
                      </div>
                      {e.memory_badges.length > 0 && (
                        <div className="pg-lane-badges">
                          {e.memory_badges.slice(0, 2).map(b => (
                            <span key={b} className={`pg-badge ${badgeTone(b)}`}>{b}</span>
                          ))}
                        </div>
                      )}
                      {e.has_data && (
                        <div className="pg-data-chip">
                          <Database size={12} aria-hidden="true" />
                          {e.data_bytes ? <b>{formatBytes(e.data_bytes)}</b> : <b>DATA</b>}
                          <span>{shortLabel((e.data_preview || e.basis).replace(/\s+/g, ' '), 46)}</span>
                        </div>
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
  onClose,
  onPivotProcess,
}: {
  activityId: number | null;
  overlay?: boolean;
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
      aria-label="Evidence Inspector"
    >
      {overlay && <div className="pg-sheet-handle" aria-hidden="true" />}
      <header className="pg-drawer-head">
        <div className="pg-drawer-title">
          <strong>Evidence Inspector</strong>
          <span className="pg-id-pill">#{activityId}</span>
        </div>
        <button type="button" className="pg-icon-btn" onClick={onClose} aria-label="닫기">
          <X size={16} />
        </button>
      </header>

      <div className="pg-drawer-body">
        {detail.loading && !detail.data && (
          <div className="skeleton-stack" aria-label="근거 불러오는 중">
            <div className="skeleton-bar" style={{ width: '52%' }} />
            <div className="skeleton-box" />
            <div className="skeleton-bar" style={{ width: '74%' }} />
            <div className="skeleton-box" style={{ height: '120px' }} />
          </div>
        )}
        <QueryState query={detail}>
          {d => {
            const tMeta = TEMPORAL_META[d.temporal_state] ?? TEMPORAL_META.retained;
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
                    <span className="pg-certainty-pill">{d.certainty}</span>
                    {d.runtime_family && <span className="pg-rt-pill">{d.runtime_family}</span>}
                  </div>
                  <div className="pg-triple-visual">
                    <div className="pg-triple-end">
                      <small>{d.subject_kind}</small>
                      <strong>{d.subject_label}</strong>
                    </div>
                    <ArrowRight size={15} className="pg-triple-sep" aria-hidden="true" />
                    <div className="pg-triple-end">
                      <small>{d.object_kind}</small>
                      <strong>{d.object_label}</strong>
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
                            Subject 집중
                          </button>
                          <a
                            className="pg-mini-btn"
                            href={href('workload', { process_id: d.subject_process_id, evidence: 'resources' })}
                          >
                            프로세스 메모리 <ExternalLink size={11} />
                          </a>
                        </>
                      )}
                      {d.object_process_id && d.object_process_id !== d.subject_process_id && (
                        <button
                          type="button"
                          className="pg-mini-btn"
                          onClick={() => { onPivotProcess(d.object_process_id!); if (overlay) onClose(); }}
                        >
                          Object 집중
                        </button>
                      )}
                    </div>
                  )}
                </section>

                {d.session && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span><LockOpen size={13} /> Session</span>
                      <small>{d.session.protocol} · {d.session.direction}</small>
                    </header>
                    <dl className="pg-kv-grid">
                      {d.session.method && (
                        <div><dt>Method</dt><dd><code>{d.session.method} {d.session.path_or_uri || ''}</code></dd></div>
                      )}
                      {d.session.host_header && (
                        <div><dt>Host</dt><dd><code>{d.session.host_header}</code></dd></div>
                      )}
                      {d.session.tls_sni && (
                        <div><dt>TLS SNI</dt><dd><code>{d.session.tls_sni}</code></dd></div>
                      )}
                      {d.session.tls_cipher && (
                        <div><dt>Cipher</dt><dd><code>{d.session.tls_cipher}</code></dd></div>
                      )}
                      {d.session.remote_endpoint && (
                        <div><dt>Remote</dt><dd><code>{d.session.remote_endpoint}</code></dd></div>
                      )}
                      <div>
                        <dt>AEAD Tag</dt>
                        <dd>{d.session.decrypted ? <span className="pg-badge pg-badge-live">Decrypted Verified</span> : d.session.source_kind}</dd>
                      </div>
                    </dl>
                  </section>
                )}

                {(d.payload || d.data_preview) && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span><Database size={13} /> Recovered Data</span>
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
                        <pre className="pg-payload-pre">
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
                      <pre className="pg-payload-pre">{d.data_preview}</pre>
                    )}
                  </section>
                )}

                {hasChain && chain && (
                  <section className="pg-insp-section">
                    <header className="pg-insp-head">
                      <span><Workflow size={13} /> Evidence Chain</span>
                      <small>Runtime ↔ Kernel</small>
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
                          <div className="pg-chain-label">ELF Threads</div>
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
                          <div className="pg-chain-label">Callsites</div>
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
                          <summary>객체를 참조한 위치 · {chain.runtime_roots.length}</summary>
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
                          <div className="pg-chain-label">Runtime Objects</div>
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
                          <summary>객체 사이의 연결 · {chain.runtime_links.length}</summary>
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
                          <div className="pg-chain-label">Kernel FD Bindings</div>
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
                    <span><Terminal size={13} /> Backing Evidence</span>
                    <small>{d.evidence.length} rows</small>
                  </header>
                  <div className="pg-ev-table-wrap">
                    <table className="pg-ev-table">
                      <thead>
                        <tr>
                          <th>Table</th>
                          <th>Address / Offset</th>
                          <th>Input</th>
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
      <dialog ref={dialogRef} className="pg-sheet-backdrop" aria-label="Evidence Inspector"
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

  const edges = graphQuery.data?.edges;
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

  const summary = graphQuery.data?.summary;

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
  if (params.state && params.state in TEMPORAL_META) {
    const meta = TEMPORAL_META[params.state as TemporalState];
    activeChips.push({ key: 'state', label: `시점: ${meta.label}`, clear: () => updateRoute({ state: null }) });
  }
  if (params.verb) {
    activeChips.push({ key: 'verb', label: `동사: ${params.verb}`, clear: () => updateRoute({ verb: null }) });
  }
  if (params.data === '1') {
    activeChips.push({ key: 'data', label: '페이로드 있음', clear: () => updateRoute({ data: null }) });
  }
  if (params.mem === '1') {
    activeChips.push({ key: 'mem', label: 'Memory-Only', clear: () => updateRoute({ mem: null }) });
  }
  if (params.q) {
    activeChips.push({ key: 'q', label: `검색: ${params.q}`, clear: () => { setSearchInput(''); updateRoute({ q: null }); } });
  }

  const focusedNodeLabel = focusedNodeId
    ? graphQuery.data?.nodes.find(n => n.id === focusedNodeId)?.label
    : null;

  return (
    <div className="pg-screen live-screen">
      <Title
        end={
          <div className="pg-head-actions">
            <div className="pg-seg" role="group" aria-label="Scope preset">
              {(
                [
                  ['focus', 'Pod & High-Signal'],
                  ['memory_only', 'Memory-Only'],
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
            <div className="pg-seg" role="group" aria-label="Visualization mode">
              <button
                type="button"
                className={viewMode === 'graph' ? 'is-on' : ''}
                onClick={() => updateRoute({ mode: 'graph', page })}
              >
                <Activity size={14} /> Directed Graph
              </button>
              <button
                type="button"
                className={viewMode === 'lanes' ? 'is-on' : ''}
                onClick={() => updateRoute({ mode: 'lanes', page })}
              >
                <Layers size={14} /> Temporal Lanes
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
              <span className="pg-kpi-label"><i className="dot danger" aria-hidden="true" />Residual</span>
              <small>수집 이전</small>
            </div>
            <strong>{summary.temporal.residual.toLocaleString('ko-KR')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.state === 'retained' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'retained' ? null : 'retained' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot amber" aria-hidden="true" />Retained</span>
              <small>메모리 잔존</small>
            </div>
            <strong>{summary.temporal.retained.toLocaleString('ko-KR')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.state === 'in_progress' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'in_progress' ? null : 'in_progress' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot success" aria-hidden="true" />In progress</span>
              <small>진행 중</small>
            </div>
            <strong>{summary.temporal.in_progress.toLocaleString('ko-KR')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.data === '1' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ data: params.data === '1' ? null : '1' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot blue" aria-hidden="true" />Data Attached</span>
              <small>원문 페이로드</small>
            </div>
            <strong>{summary.with_data_count.toLocaleString('ko-KR')}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi${params.mem === '1' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ mem: params.mem === '1' ? null : '1' })}
          >
            <div className="pg-kpi-top">
              <span className="pg-kpi-label"><i className="dot purple" aria-hidden="true" />Memory-Only</span>
              <small>메모리 고유</small>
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
              <select
                aria-label="Node"
                value={params.node || ''}
                onChange={e => updateRoute({ node: e.target.value || null, pod_uid: null, process_id: null })}
              >
                <option value="">All Nodes ({activeCase.nodes.length})</option>
                {activeCase.nodes.map(n => (
                  <option key={n.id} value={n.id}>{n.name}</option>
                ))}
              </select>
            )}
            <select
              aria-label="Pod"
              value={params.pod_uid || ''}
              onChange={e => updateRoute({ pod_uid: e.target.value || null, process_id: null })}
            >
              <option value="">All Pods ({summary?.available_pods.length ?? 0})</option>
              {summary?.available_pods.map(p => (
                <option key={p.pod_uid} value={p.pod_uid}>
                  {p.pod_name} ({p.node_name})
                </option>
              ))}
            </select>
            <select
              aria-label="Process"
              value={params.process_id || ''}
              onChange={e => updateRoute({ process_id: e.target.value || null })}
            >
              <option value="">All Processes ({summary?.available_processes.length ?? 0})</option>
              {summary?.available_processes.map(p => (
                <option key={p.process_id} value={p.process_id}>
                  {p.comm} (pid={p.host_pid}{p.pod_name ? ` · ${p.pod_name}` : ''})
                </option>
              ))}
            </select>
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
              placeholder="Subject · Object · Payload 검색"
              value={searchInput}
              aria-label="행위 검색"
              onChange={e => setSearchInput(e.target.value)}
            />
          </form>
        </div>

        {summary && (
          <div className="pg-verb-rail" role="group" aria-label="Verb filter">
            <button
              type="button"
              className={`pg-verb-chip${!params.verb ? ' is-on' : ''}`}
              onClick={() => updateRoute({ verb: null })}
            >
              ALL <b>{summary.total_matched}</b>
            </button>
            {Object.keys(summary.verbs).filter(v => summary.verbs[v] > 0 || params.verb === v).map(v => {
              const active = params.verb === v;
              return (
                <button
                  key={v}
                  type="button"
                  className={`pg-verb-chip${active ? ' is-on' : ''}`}
                  onClick={() => updateRoute({ verb: active ? null : v })}
                >
                  {v} <b>{summary.verbs[v] ?? 0}</b>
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

      <QueryState query={graphQuery}>
        {data => (
          <div className="pg-workspace">
            <section className="panel pg-canvas-panel">
              <header className="pg-canvas-head">
                <div className="pg-canvas-status">
                  <strong>
                    {viewMode === 'graph'
                      ? 'Subject → Activity → Object'
                      : 'Residual · Retained · In progress'}
                  </strong>
                  <span className="panel-meta-pill">
                    {data.edges.length} / {data.total.toLocaleString('ko-KR')} (전체 {data.summary.total_all.toLocaleString('ko-KR')})
                  </span>
                </div>
                <div className="pg-canvas-right">
                  {focusedNodeId ? (
                    <button
                      type="button"
                      className="pg-active-chip"
                      onClick={() => setFocusedNodeId(null)}
                    >
                      <span>{shortLabel(focusedNodeLabel || '선택 노드', 24)}</span>
                      <X size={12} aria-hidden="true" />
                    </button>
                  ) : viewMode === 'graph' && !isCompactFlow && (
                    <div className="pg-legend-inline" aria-hidden="true">
                      <span><i className="pg-legend-dash" />Residual</span>
                      <span><i className="dot amber" />Retained</span>
                      <span><i className="dot success" />In progress</span>
                    </div>
                  )}
                </div>
              </header>

              {viewMode === 'graph' ? (
                isCompactFlow ? (
                  <MobileFlowList
                    edges={data.edges}
                    selectedId={selectedActivityId}
                    onSelectEdge={edge => setSelectedActivityId(edge.activity_id)}
                  />
                ) : (
                  <DirectedFlowCanvas
                    nodes={data.nodes}
                    edges={data.edges}
                    selectedId={selectedActivityId}
                    focusedNodeId={focusedNodeId}
                    onSelectEdge={edge => setSelectedActivityId(edge.activity_id)}
                    onFocusNode={setFocusedNodeId}
                  />
                )
              ) : (
                <TemporalSwimlanes
                  edges={data.edges}
                  selectedId={selectedActivityId}
                  onSelectEdge={edge => setSelectedActivityId(edge.activity_id)}
                />
              )}

              {data.total > data.limit && (
                <Pager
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
              onClose={() => setSelectedActivityId(null)}
              onPivotProcess={pid => updateRoute({ process_id: pid })}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}
