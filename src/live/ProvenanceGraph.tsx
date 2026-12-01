import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Binary,
  Box,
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
  ShieldAlert,
  Sparkles,
  Terminal,
  Workflow,
  X,
} from 'lucide-react';
import { Empty, Pager, Title, go, href } from '../ui';
import { QueryState, useApi, useScreenPreparation, type LiveScreenProps } from './api';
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

const TEMPORAL_META: Record<TemporalState, { label: string; sub: string; tone: string }> = {
  residual: { label: 'Residual', sub: '수집 이전 흔적', tone: 'rose' },
  retained: { label: 'Retained', sub: '메모리 잔존 상태', tone: 'amber' },
  in_progress: { label: 'In progress', sub: '수집 순간 진행 중', tone: 'emerald' },
};

const VERB_TONE: Record<string, string> = {
  spawn: 'indigo',
  execute: 'indigo',
  load: 'slate',
  open: 'amber',
  read: 'amber',
  write: 'amber',
  listen: 'cyan',
  connect: 'cyan',
  accept: 'cyan',
  send: 'blue',
  receive: 'blue',
  attach: 'rose',
  trace: 'rose',
  change_identity: 'rose',
  enter: 'purple',
  modify: 'rose',
  delete: 'rose',
};

const VERB_ORDER = [
  'send',
  'receive',
  'connect',
  'accept',
  'listen',
  'spawn',
  'execute',
  'write',
  'read',
  'open',
  'attach',
  'change_identity',
  'modify',
  'delete',
  'enter',
  'trace',
  'load',
];

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function shortLabel(text: string, max = 46): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function EntityIcon({ kind, size = 15 }: { kind: string; size?: number }) {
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
  if (badge.includes('TLS') || badge.includes('AEAD')) return 'pg-badge-crypto';
  if (badge.includes('Unlinked') || badge.includes('Anomaly') || badge.includes('Spoof') || badge.includes('Filter') || badge.includes('Ptrace')) {
    return 'pg-badge-alert';
  }
  if (badge.includes('Stack') || badge.includes('Runtime') || badge.includes('Handle')) return 'pg-badge-runtime';
  if (badge.includes('Syscall') || badge.includes('Queue')) return 'pg-badge-live';
  return 'pg-badge-neutral';
}

interface CurveSpec {
  id: string;
  d: string;
  tone: string;
  active: boolean;
  dimmed: boolean;
  dashed: boolean;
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
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<number | null>(null);
  const [curves, setCurves] = useState<CurveSpec[]>([]);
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

  const activeNode = hoveredNode ?? focusedNodeId;

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const compute = () => {
      const origin = wrap.getBoundingClientRect();
      if (!origin.width || !origin.height) return;
      const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
      const w = wrap.scrollWidth;
      const h = wrap.scrollHeight;
      setSvgSize({ w, h });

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

      const next: CurveSpec[] = [];
      for (const e of edges) {
        const s = subjPos.get(e.source);
        const o = objPos.get(e.target);
        const mid = rectOf(`[data-pg-edge="${e.activity_id}"]`);
        if (!s || !o || !mid) continue;

        const isSelected = e.activity_id === selectedId;
        const isHovered = e.activity_id === hoveredEdge;
        const touchesNode = activeNode ? e.source === activeNode || e.target === activeNode : false;
        const active = isSelected || isHovered || touchesNode;
        const dimmed = Boolean(activeNode && !touchesNode && !isSelected && !isHovered);
        const tone = VERB_TONE[e.verb] ?? 'blue';
        const dashed = e.temporal_state === 'residual';

        const c1x = s.right + (mid.left - s.right) * 0.52;
        const dLeft = `M ${s.right} ${s.midY} C ${c1x} ${s.midY}, ${mid.left - (mid.left - s.right) * 0.42} ${mid.midY}, ${mid.left} ${mid.midY}`;
        const c2x = mid.right + (o.left - mid.right) * 0.48;
        const dRight = `M ${mid.right} ${mid.midY} C ${c2x} ${mid.midY}, ${o.left - (o.left - mid.right) * 0.45} ${o.midY}, ${o.left - 3} ${o.midY}`;

        next.push(
          { id: `L-${e.activity_id}`, d: dLeft, tone, active, dimmed, dashed },
          { id: `R-${e.activity_id}`, d: dRight, tone, active, dimmed, dashed },
        );
      }
      setCurves(next);
    };

    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [subjects, objects, edges, selectedId, hoveredEdge, activeNode]);

  if (!edges.length) {
    return <Empty>조건에 맞는 객관적 행위 그래프가 없습니다.</Empty>;
  }

  return (
    <div className="pg-flow-scroll" ref={wrapRef}>
      <svg
        className="pg-svg-layer"
        width={svgSize.w}
        height={svgSize.h}
        aria-hidden="true"
      >
        <defs>
          {['indigo', 'amber', 'cyan', 'blue', 'rose', 'purple', 'slate'].map(tone => (
            <marker
              key={tone}
              id={`pg-arrow-${tone}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" className={`pg-marker-${tone}`} />
            </marker>
          ))}
        </defs>
        {curves.map(c => (
          <path
            key={c.id}
            d={c.d}
            className={
              `pg-curve pg-curve-${c.tone}` +
              (c.active ? ' is-active' : '') +
              (c.dimmed ? ' is-dimmed' : '') +
              (c.dashed ? ' is-dashed' : '')
            }
            markerEnd={c.id.startsWith('R-') ? `url(#pg-arrow-${c.tone})` : undefined}
          />
        ))}
      </svg>

      <div className="pg-tri-grid">
        {/* Track 1: Subjects */}
        <div className="pg-track pg-track-subjects">
          <div className="pg-track-head">
            <span>SUBJECT</span>
            <strong>{subjects.length}</strong>
          </div>
          <div className="pg-track-body">
            {subjects.map(n => {
              const isFocused = activeNode === n.id;
              const isRelated = activeNode
                ? n.id === activeNode || edges.some(e => e.source === n.id && e.target === activeNode)
                : true;
              return (
                <button
                  key={n.id}
                  type="button"
                  data-pg-subj={n.id}
                  className={
                    'pg-entity-card pg-entity-subject' +
                    (isFocused ? ' is-focused' : '') +
                    (!isRelated ? ' is-dimmed' : '') +
                    (n.memory_only ? ' has-mem-only' : '')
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

        {/* Track 2: Directed Verb + Data Chips */}
        <div className="pg-track pg-track-actions">
          <div className="pg-track-head">
            <span>VERB + RECOVERED DATA</span>
            <strong>{edges.length}</strong>
          </div>
          <div className="pg-track-body">
            {edges.map(e => {
              const tone = VERB_TONE[e.verb] ?? 'blue';
              const tMeta = TEMPORAL_META[e.temporal_state] ?? TEMPORAL_META.retained;
              const isSelected = e.activity_id === selectedId;
              const isDimmed = Boolean(activeNode && e.source !== activeNode && e.target !== activeNode && !isSelected);
              return (
                <button
                  key={e.activity_id}
                  type="button"
                  data-pg-edge={e.activity_id}
                  className={
                    `pg-action-pill pg-verb-border-${tone}` +
                    (isSelected ? ' is-selected' : '') +
                    (isDimmed ? ' is-dimmed' : '')
                  }
                  onMouseEnter={() => setHoveredEdge(e.activity_id)}
                  onMouseLeave={() => setHoveredEdge(null)}
                  onClick={() => onSelectEdge(e)}
                >
                  <div className="pg-action-row">
                    <span className={`pg-verb-tag pg-verb-${tone}`}>{e.verb}</span>
                    <span className={`pg-temp-dot pg-temp-${tMeta.tone}`} title={tMeta.sub}>
                      <i aria-hidden="true" />
                      {tMeta.label}
                    </span>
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

        {/* Track 3: Objects */}
        <div className="pg-track pg-track-objects">
          <div className="pg-track-head">
            <span>OBJECT</span>
            <strong>{objects.length}</strong>
          </div>
          <div className="pg-track-body">
            {objects.map(n => {
              const isFocused = activeNode === n.id;
              const isRelated = activeNode
                ? n.id === activeNode || edges.some(e => e.target === n.id && e.source === activeNode)
                : true;
              return (
                <button
                  key={n.id}
                  type="button"
                  data-pg-obj={n.id}
                  className={
                    'pg-entity-card pg-entity-object' +
                    (isFocused ? ' is-focused' : '') +
                    (!isRelated ? ' is-dimmed' : '') +
                    (n.memory_only ? ' has-mem-only' : '')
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
          <section key={state} className={`pg-lane pg-lane-${meta.tone}`}>
            <header className="pg-lane-head">
              <div>
                <span className={`pg-temp-dot pg-temp-${meta.tone}`}>
                  <i aria-hidden="true" />
                  <strong>{meta.label}</strong>
                </span>
                <small>{meta.sub}</small>
              </div>
              <b className="pg-lane-count">{list.length}</b>
            </header>
            <div className="pg-lane-list">
              {list.length === 0 ? (
                <div className="pg-lane-empty">—</div>
              ) : (
                list.map(e => {
                  const tone = VERB_TONE[e.verb] ?? 'blue';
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
                          <span className={`pg-verb-tag pg-verb-${tone}`}>{e.verb}</span>
                          <ArrowRight size={13} aria-hidden="true" />
                        </span>
                        <span className="pg-triple-node pg-triple-obj" title={e.object_label}>
                          <EntityIcon kind={e.object_kind} size={13} />
                          {shortLabel(e.object_label, 28)}
                        </span>
                      </div>
                      {e.memory_badges.length > 0 && (
                        <div className="pg-lane-badges">
                          {e.memory_badges.slice(0, 3).map(b => (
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
  onClose,
  onPivotProcess,
}: {
  activityId: number | null;
  onClose: () => void;
  onPivotProcess: (processId: string) => void;
}) {
  const [byteMode, setByteMode] = useState<'utf8' | 'hex'>('utf8');
  const [expandedLength, setExpandedLength] = useState<number>(0);

  const detail = useApi<ActivityDetailResponse>(
    activityId != null ? `/provenance/activities/${activityId}` : null,
  );
  const sha = detail.data?.content_sha256;
  const extraBytes = useApi<BlobBytesResponse>(
    sha && expandedLength > 0 ? `/bytes/${encodeURIComponent(sha)}` : null,
    expandedLength > 0 ? { byte_offset: 0, byte_length: expandedLength } : {},
  );

  useEffect(() => {
    setExpandedLength(0);
    setByteMode('utf8');
  }, [activityId]);

  if (activityId == null) {
    return (
      <aside className="panel pg-drawer pg-drawer-empty">
        <div className="pg-drawer-placeholder">
          <Workflow size={28} aria-hidden="true" />
          <strong>행위 엣지 또는 Data Chip 선택</strong>
          <small>복원된 원문 바이트 · 메모리 주소 · 런타임↔커널 근거 체인을 표시합니다</small>
        </div>
      </aside>
    );
  }

  return (
    <aside className="panel pg-drawer" aria-label="Evidence Inspector">
      <header className="pg-drawer-head">
        <div className="pg-drawer-title">
          <Sparkles size={15} aria-hidden="true" />
          <strong>Evidence Inspector</strong>
          <span className="pg-id-pill">#{activityId}</span>
        </div>
        <button type="button" className="pg-icon-btn" onClick={onClose} aria-label="닫기">
          <X size={15} />
        </button>
      </header>

      <div className="pg-drawer-body">
        <QueryState query={detail}>
          {d => {
            const tone = VERB_TONE[d.verb] ?? 'blue';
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
              : d.payload;

            const hasChain = Boolean(
              chain &&
                ((chain.goroutines?.length ?? 0) > 0 ||
                  (chain.elf_threads?.length ?? 0) > 0 ||
                  (chain.code_units?.length ?? 0) > 0 ||
                  (chain.code_edges?.length ?? 0) > 0 ||
                  (chain.runtime_roots?.length ?? 0) > 0 ||
                  (chain.runtime_objects?.length ?? 0) > 0 ||
                  (chain.runtime_links?.length ?? 0) > 0 ||
                  (chain.resource_bindings?.length ?? 0) > 0),
            );

            return (
              <>
                {/* 1. Subject -> Verb -> Object Triple */}
                <section className="pg-insp-block pg-triple-box">
                  <div className="pg-insp-badges">
                    <span className={`pg-verb-tag pg-verb-${tone}`}>{d.verb}</span>
                    <span className={`pg-temp-dot pg-temp-${tMeta.tone}`}>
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
                    <ArrowRight size={16} className="pg-triple-sep" aria-hidden="true" />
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
                            onClick={() => onPivotProcess(d.subject_process_id!)}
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
                          onClick={() => onPivotProcess(d.object_process_id!)}
                        >
                          Object 집중
                        </button>
                      )}
                    </div>
                  )}
                </section>

                {/* 2. Session Metadata (TLS / HTTP / CRI) */}
                {d.session && (
                  <section className="pg-insp-block">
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
                        <dd>{d.session.decrypted ? <span className="pg-badge pg-badge-crypto">Decrypted Verified</span> : d.session.source_kind}</dd>
                      </div>
                    </dl>
                  </section>
                )}

                {/* 3. Recovered Data / Content Blob */}
                {(payload || d.data_preview) && (
                  <section className="pg-insp-block">
                    <header className="pg-insp-head">
                      <span><Database size={13} /> Recovered Data</span>
                      <div className="pg-seg-mini">
                        {payload && (
                          <>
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
                          </>
                        )}
                      </div>
                    </header>
                    {payload ? (
                      <>
                        <div className="pg-blob-meta">
                          <span>{formatBytes(payload.raw_length)} ({payload.raw_length.toLocaleString()} B)</span>
                          <code>sha256:{payload.sha256.slice(0, 16)}…</code>
                          <span>{payload.encoding}</span>
                        </div>
                        <pre className="pg-payload-pre">
                          {byteMode === 'hex' ? payload.hex : payload.utf8}
                        </pre>
                        {payload.truncated && payload.returned_length < 65536 && (
                          <button
                            type="button"
                            className="pg-mini-btn pg-load-more"
                            onClick={() => setExpandedLength(Math.min(65536, payload.returned_length + 16384))}
                          >
                            원문 바이트 더 보기 ({formatBytes(payload.returned_length)} / {formatBytes(payload.raw_length)})
                          </button>
                        )}
                      </>
                    ) : (
                      <pre className="pg-payload-pre">{d.data_preview}</pre>
                    )}
                  </section>
                )}

                {/* 4. Objective Runtime <-> Kernel Evidence Chain */}
                {hasChain && chain && (
                  <section className="pg-insp-block">
                    <header className="pg-insp-head">
                      <span><Workflow size={13} /> Objective Evidence Chain</span>
                      <small>Runtime ↔ Code ↔ Kernel</small>
                    </header>
                    <div className="pg-chain-steps">
                      {chain.goroutines && chain.goroutines.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Goroutines (Go)</div>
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
                          <div className="pg-chain-label">ELF Threads (CPU State)</div>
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

                      {chain.code_units && chain.code_units.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Reconstructed Functions</div>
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
                          <div className="pg-chain-label">Callsites (code_edges)</div>
                          {chain.code_edges.slice(0, 6).map((ce, i) => (
                            <div key={i} className="pg-chain-item">
                              {ce.pc && <code>{ce.pc}</code>}
                              <ArrowRight size={11} />
                              <span>{ce.callee_name || ce.callee_addr || ce.edge_kind}</span>
                              {ce.edge_kind && <span className="pg-chip-muted">{ce.edge_kind}</span>}
                            </div>
                          ))}
                        </div>
                      )}

                      {chain.runtime_objects && chain.runtime_objects.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Typed Runtime Objects</div>
                          {chain.runtime_objects.slice(0, 6).map((o, i) => (
                            <div key={i} className="pg-chain-item">
                              <strong>{o.type_name || o.object_kind}</strong>
                              {o.addr && <code>{o.addr}</code>}
                            </div>
                          ))}
                        </div>
                      )}

                      {chain.resource_bindings && chain.resource_bindings.length > 0 && (
                        <div className="pg-chain-step">
                          <div className="pg-chain-label">Kernel Resource Bindings (Sysfd)</div>
                          {chain.resource_bindings.slice(0, 6).map((rb, i) => (
                            <div key={i} className="pg-chain-item">
                              {rb.fd != null && <code>fd={rb.fd}</code>}
                              <span>{rb.handle_type}</span>
                              {rb.sock_addr && <code>{rb.sock_addr}</code>}
                              {rb.remote_endpoint && <code>{rb.remote_endpoint}</code>}
                              {rb.file_path && <code>{shortLabel(rb.file_path, 34)}</code>}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </section>
                )}

                {/* 5. Backing Physical / Virtual Evidence Records */}
                <section className="pg-insp-block">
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
}

export default function ProvenanceGraphScreen({ params, activeCase, onPrepared }: LiveScreenProps) {
  const scope: ProvenanceScope =
    params.scope === 'memory_only' || params.scope === 'all' ? params.scope : 'focus';
  const viewMode: 'graph' | 'lanes' = params.mode === 'lanes' ? 'lanes' : 'graph';
  const page = Math.max(1, Number(params.page) || 1);

  const [searchInput, setSearchInput] = useState(params.q || '');
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null);
  const [selectedActivityId, setSelectedActivityId] = useState<number | null>(
    params.activity_id ? Number(params.activity_id) || null : null,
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

  // Auto-select the first high-signal activity when the page loads with no selection
  useEffect(() => {
    const edges = graphQuery.data?.edges;
    if (!edges || edges.length === 0) {
      setSelectedActivityId(null);
      return;
    }
    if (selectedActivityId == null || !edges.some(e => e.activity_id === selectedActivityId)) {
      setSelectedActivityId(edges[0].activity_id);
    }
  }, [graphQuery.data, selectedActivityId]);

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

  const hasActiveFilter = Boolean(
    params.node || params.pod_uid || params.process_id || params.verb || params.state || params.data || params.mem || params.q,
  );

  const summary = graphQuery.data?.summary;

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

      {/* Executive Temporal & Memory-Differentiator KPI Strip */}
      {summary && (
        <div className="pg-kpi-strip">
          <button
            type="button"
            className={`pg-kpi pg-kpi-rose${params.state === 'residual' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'residual' ? null : 'residual' })}
          >
            <div>
              <span>Residual</span>
              <small>수집 이전 흔적</small>
            </div>
            <strong>{summary.temporal.residual}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi pg-kpi-amber${params.state === 'retained' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'retained' ? null : 'retained' })}
          >
            <div>
              <span>Retained</span>
              <small>메모리 잔존</small>
            </div>
            <strong>{summary.temporal.retained}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi pg-kpi-emerald${params.state === 'in_progress' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ state: params.state === 'in_progress' ? null : 'in_progress' })}
          >
            <div>
              <span>In progress</span>
              <small>수집 순간 실행</small>
            </div>
            <strong>{summary.temporal.in_progress}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi pg-kpi-cyan${params.data === '1' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ data: params.data === '1' ? null : '1' })}
          >
            <div>
              <span>Data Attached</span>
              <small>복원 원문 페이로드</small>
            </div>
            <strong>{summary.with_data_count}</strong>
          </button>
          <button
            type="button"
            className={`pg-kpi pg-kpi-purple${params.mem === '1' ? ' is-active' : ''}`}
            onClick={() => updateRoute({ mem: params.mem === '1' ? null : '1' })}
          >
            <div>
              <span>Memory-Only</span>
              <small>메모리 분석 차별 근거</small>
            </div>
            <strong>{summary.memory_only_count}</strong>
          </button>
        </div>
      )}

      {/* Filter Bar + Verb Chips */}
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
              {summary?.available_processes.slice(0, 150).map(p => (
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
              placeholder="Subject · Object · Payload · Basis 검색"
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
            />
          </form>

          {hasActiveFilter && (
            <button type="button" className="pg-reset-btn" onClick={resetFilters}>
              <RotateCcw size={13} /> 초기화
            </button>
          )}
        </div>

        {/* 17-Verb Interactive Pill Rail */}
        {summary && (
          <div className="pg-verb-rail" role="group" aria-label="Verb filter">
            <button
              type="button"
              className={`pg-verb-chip${!params.verb ? ' is-on' : ''}`}
              onClick={() => updateRoute({ verb: null })}
            >
              ALL <b>{summary.total_matched}</b>
            </button>
            {VERB_ORDER.filter(v => (summary.verbs[v] ?? 0) > 0 || params.verb === v).map(v => {
              const tone = VERB_TONE[v] ?? 'blue';
              const active = params.verb === v;
              return (
                <button
                  key={v}
                  type="button"
                  className={`pg-verb-chip pg-vchip-${tone}${active ? ' is-on' : ''}`}
                  onClick={() => updateRoute({ verb: active ? null : v })}
                >
                  {v} <b>{summary.verbs[v] ?? 0}</b>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Main Workspace: Graph/Lanes Canvas + Evidence Inspector Drawer */}
      <QueryState query={graphQuery}>
        {data => (
          <div className="pg-workspace">
            <section className="panel pg-canvas-panel">
              <header className="pg-canvas-head">
                <div className="pg-canvas-status">
                  <ShieldAlert size={15} aria-hidden="true" />
                  <strong>
                    {viewMode === 'graph'
                      ? 'Subject → Verb(+Data) → Object'
                      : 'Residual → Retained → In progress'}
                  </strong>
                  <small>
                    표시 {data.edges.length} / 조건 일치 {data.total} (전체 {data.summary.total_all})
                  </small>
                </div>
                {focusedNodeId && (
                  <button
                    type="button"
                    className="pg-mini-btn"
                    onClick={() => setFocusedNodeId(null)}
                  >
                    노드 강조 해제 <X size={11} />
                  </button>
                )}
              </header>

              {viewMode === 'graph' ? (
                <DirectedFlowCanvas
                  nodes={data.nodes}
                  edges={data.edges}
                  selectedId={selectedActivityId}
                  focusedNodeId={focusedNodeId}
                  onSelectEdge={edge => setSelectedActivityId(edge.activity_id)}
                  onFocusNode={setFocusedNodeId}
                />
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
              onClose={() => setSelectedActivityId(null)}
              onPivotProcess={pid => updateRoute({ process_id: pid })}
            />
          </div>
        )}
      </QueryState>
    </div>
  );
}
