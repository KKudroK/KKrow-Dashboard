import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  Binary,
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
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
import { Empty, Pager, Pending, Title, go, href } from '../ui';
import { SkeletonLine, SkeletonText } from '../Skeleton';
import { QueryState, shown, useApi, usePage, type LiveScreenProps } from './api';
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
const PREVIEW_LIMIT = 5;
const SEARCH_DELAY_MS = 200;
const bytePageSize = 65_536;
type EntitySide = 'subject' | 'object';

const TEMPORAL_META = {
  residual: { label: 'Before capture', description: '종료 또는 삭제 후 남은 흔적', tone: 'danger' },
  retained: { label: 'Retained in memory', description: '캡처 시점에 메모리에 남아 있던 흔적', tone: 'amber' },
  in_progress: { label: 'In progress', description: '캡처 시점에 진행 중이던 활동', tone: 'success' },
  unknown: { label: 'Timing unknown', description: '근거만으로 활동 시점을 판단하기 어렵습니다.', tone: 'unknown' },
} as const;

function ActivityClassificationHelp() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const titleId = useId();
  const closeHelp = () => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) dialog.current?.close();
    else setClosing(true);
  };
  const timingDescriptions = {
    residual: '캡처 전에 끝난 활동이나 삭제된 파일에 남은 기록이다.',
    retained: '캡처 당시 열린 파일이나 유지 중인 연결에 남아 있던 기록이다.',
    in_progress: '캡처 순간 진행 중이던 활동이다.',
  } satisfies Record<TemporalState, string>;

  return <>
    <button type="button" className="btn pg-classification-trigger" lang="ko" aria-label="분류 기준" aria-haspopup="dialog"
      onClick={() => { setClosing(false); dialog.current?.showModal(); }}>
      <HelpCircle aria-hidden="true"/>
    </button>
    <dialog ref={dialog} className={'pg-sheet-backdrop pg-classification-dialog' + (closing ? ' is-closing' : '')} lang="ko" aria-labelledby={titleId}
      onClose={() => setClosing(false)}
      onCancel={event => { event.preventDefault(); closeHelp(); }}
      onClick={event => { if (event.target === event.currentTarget) closeHelp(); }}>
      <div className="panel pg-drawer-sheet" onAnimationEnd={event => {
        if (event.target === event.currentTarget && event.animationName === 'kk-help-slide-out') dialog.current?.close();
      }}>
        <header className="pg-drawer-head">
          <h2 className="pg-drawer-title" id={titleId}>활동 분류 기준</h2>
          <button type="button" className="pg-icon-btn" aria-label="닫기" onClick={closeHelp}>
            <X size={18} aria-hidden="true"/>
          </button>
        </header>
        <div className="pg-drawer-body pg-classification-body">
          <p>기본 화면에는 Pod 관련 활동, 복구 데이터나 메모리 근거가 있는 활동, containerd-shim에서 관측된 활동을 표시한다. 일반적인 컨테이너 시작 연결은 <strong lang="en">start</strong> 필터에서 확인할 수 있다.</p>
          <section aria-labelledby={titleId + '-timing'}>
            <h3 id={titleId + '-timing'}>캡처 당시 상태</h3>
            <dl className="pg-classification-list">
              {(['residual', 'retained', 'in_progress'] as const).map(state => <div key={state}>
                <dt><i className={'dot ' + TEMPORAL_META[state].tone} aria-hidden="true"/><span lang="en">{TEMPORAL_META[state].label}:</span></dt>
                <dd>{timingDescriptions[state]}</dd>
              </div>)}
            </dl>
          </section>
          <section aria-labelledby={titleId + '-evidence'}>
            <h3 id={titleId + '-evidence'}>확인한 근거</h3>
            <dl className="pg-classification-list">
              <div><dt><i className="dot blue" aria-hidden="true"/><span lang="en">Recovered data:</span></dt>
                <dd>HTTP 본문이나 파일 조각처럼 실제 내용을 복구한 활동이다.</dd></div>
              <div><dt><i className="dot purple" aria-hidden="true"/><span lang="en">Memory evidence:</span></dt>
                <dd>함수 실행 흔적이나 전송 대기 데이터처럼 메모리에서 구체적인 근거를 확인한 활동이다.</dd></div>
            </dl>
          </section>
        </div>
      </div>
    </dialog>
  </>;
}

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
  temporalState: keyof typeof TEMPORAL_META;
  isRight: boolean;
}

function DataDirection({ verb }: { verb: string }) {
  if (!['read', 'receive', 'write', 'send'].includes(verb)) return null;
  const direction = verb === 'read' || verb === 'receive' ? 'object → subject' : 'subject → object';
  return <span className="pg-badge pg-badge-neutral">Data flow {direction}</span>;
}

function EvidenceKind({ kind, loading = false }: { kind: 'recovered' | 'memory'; loading?: boolean }) {
  const label = kind === 'recovered' ? 'Recovered data' : 'Memory evidence';
  return <span className="pg-badge pg-evidence-kind" data-evidence-kind={kind}>
    <i aria-hidden="true"/>{loading ? <SkeletonText>{label}</SkeletonText> : label}
  </span>;
}

function ActivityRow({ edge, mobile = false, loading = false }: {
  edge: ProvenanceGraphEdge; mobile?: boolean; loading?: boolean;
}) {
  const temporal = TEMPORAL_META[temporalGroup(edge.temporal_state)];
  const evidence = `Evidence (${edge.evidence_count.toLocaleString('en-US')})`;
  return <div className="pg-action-row">
    <span className={`pg-temp-dot pg-temp-${temporal.tone}`} title={temporal.description}>
      <i aria-hidden="true" />
    </span>
    <span className="pg-verb-name" title={mobile ? undefined : verbTitle(edge.verb)}>
      {loading ? <SkeletonText>{edge.verb}</SkeletonText> : edge.verb}
    </span>
    <DataDirection verb={edge.verb}/>
    {edge.has_data && <EvidenceKind kind="recovered" loading={loading}/>}
    {edge.memory_badges.length > 0 && <EvidenceKind kind="memory" loading={loading}/>}
    {mobile && edge.runtime_family && <span className="pg-rt-pill">{edge.runtime_family}</span>}
    {edge.memory_badges.slice(0, mobile ? 1 : 2).map(badge => (
      <span key={badge} className={`pg-badge ${badgeTone(badge)}`}>{loading ? <SkeletonText>{badge}</SkeletonText> : badge}</span>
    ))}
    <span className="pg-ev-count" title={mobile ? undefined : edge.evidence_tables.join(', ')}>
      {loading ? <SkeletonText>{evidence}</SkeletonText> : evidence}
    </span>
  </div>;
}

function ActivityDataChip({ edge, loading = false }: { edge: ProvenanceGraphEdge; loading?: boolean }) {
  let label;
  if (edge.has_data) label = 'Recovered data ' + formatBytes(edge.recovered_bytes);
  else if (edge.traffic_bytes != null) label = 'Cumulative traffic ' + edge.traffic_bytes.toLocaleString('en-US') + ' B';
  else if (edge.file_position != null) label = 'File offset ' + edge.file_position.toLocaleString('en-US') + ' B';
  else if (edge.data_preview) label = 'Preview';
  else return null;
  const excerpt = edge.data_preview && shortLabel(edge.data_preview.replace(/\s+/g, ' '), 96);
  return <div className="pg-data-chip">
    <Database size={12} aria-hidden="true" /><b>{loading ? <SkeletonText>{label}</SkeletonText> : label}</b>
    {excerpt && <span title={edge.data_preview || undefined}>{loading ? <SkeletonText>{excerpt}</SkeletonText> : excerpt}</span>}
  </div>;
}

function MobileActivityEndpoints({ edge, loading = false }: { edge: ProvenanceGraphEdge; loading?: boolean }) {
  const subject = shortLabel(edge.subject_label, 36);
  const object = shortLabel(edge.object_label, 36);
  return <div className="pg-mobile-triple">
    <div className="pg-mobile-end">
      <EntityIcon kind={edge.subject_kind} size={13}/>
      <span title={edge.subject_label}>{loading ? <SkeletonText>{subject}</SkeletonText> : subject}</span>
    </div>
    <ArrowRight size={13} className="pg-mobile-arrow" aria-label="Subject to object"/>
    <div className="pg-mobile-end pg-mobile-obj">
      <EntityIcon kind={edge.object_kind} size={13}/>
      <span title={edge.object_label}>{loading ? <SkeletonText>{object}</SkeletonText> : object}</span>
    </div>
  </div>;
}

const flowTrackLabels = { subjects: 'Subject', actions: 'Activity and recovered data', objects: 'Object' };

function FlowTrack({ track, count, children }: {
  track: keyof typeof flowTrackLabels; count?: number; children: ReactNode;
}) {
  return <div className={'pg-track pg-track-' + track}>
    <div className="pg-track-head"><span>{flowTrackLabels[track]}</span>{count !== undefined && <strong>{count}</strong>}</div>
    <div className="pg-track-body">{children}</div>
  </div>;
}

function ActivityRowSkeleton() {
  return <div className="pg-action-row"><SkeletonLine size="short"/><SkeletonLine size="medium"/></div>;
}

function FlowSkeleton({ count = 0, compact, preview }: {
  count?: number; compact: boolean; preview?: ProvenanceGraphResponse;
}) {
  const rows = Array.from({ length: Math.min(count, PREVIEW_LIMIT) }, (_, index) => index);
  const previewNodes = preview ? orderFlowNodes(preview.nodes, preview.edges) : undefined;
  return <div className={(compact ? 'pg-mobile-list' : 'pg-flow-scroll') + ' dashboard-scrollbar pg-flow-skeleton'} aria-busy="true">
    <Pending label="Loading activities"/>
    {compact ? rows.map(index => <div className="pg-mobile-card" aria-hidden="true" key={index}>
      {preview?.edges[index] ? <>
        <ActivityRow edge={preview.edges[index]} mobile loading/>
        <MobileActivityEndpoints edge={preview.edges[index]} loading/>
        <ActivityDataChip edge={preview.edges[index]} loading/>
      </> : <><ActivityRowSkeleton/><div className="pg-mobile-triple">
        <div className="pg-mobile-end"><SkeletonLine/></div>
        <ArrowRight size={13} className="pg-mobile-arrow"/>
        <div className="pg-mobile-end pg-mobile-obj"><SkeletonLine/></div>
      </div></>}
    </div>) : <div className="pg-tri-grid" aria-hidden="true">
      {(['subjects', 'actions', 'objects'] as const).map(track =>
        <FlowTrack key={track} track={track} count={track === 'actions' ? count || undefined : undefined}>
          {track === 'actions' ? rows.map(index => {
            const edge = preview?.edges[index];
            return <div key={index} className="pg-action-pill">
              {edge ? <><ActivityRow edge={edge} loading/><ActivityDataChip edge={edge} loading/></> : <ActivityRowSkeleton/>}
            </div>;
          }) : previewNodes ? previewNodes[track].map(node => <div key={node.id} className="pg-entity-card">
            <EntityCardContent node={node} subject={track === 'subjects'} loading/>
          </div>) : rows.map(row => <div key={row} className="pg-entity-card">
              <div className="pg-entity-top"><SkeletonLine size="short"/></div>
              <SkeletonLine size="wide"/>
              <div className="pg-entity-meta"><SkeletonLine size="medium"/></div>
            </div>)}
        </FlowTrack>)}
    </div>}
  </div>;
}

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
        const isSelected = e.activity_id === selectedId;
        return (
          <button
            key={e.activity_id}
            type="button"
            className={`pg-mobile-card${isSelected ? ' is-selected' : ''}`}
            onClick={() => onSelectEdge(e)}
          >
            <ActivityRow edge={e} mobile/>

            <MobileActivityEndpoints edge={e}/>

            <ActivityDataChip edge={e}/>
          </button>
        );
      })}
    </div>
  );
}

function EntityCardContent({ node, subject, loading = false }: {
  node: ProvenanceGraphNode; subject: boolean; loading?: boolean;
}) {
  const kind = subject ? effectiveEntityKind(node.kind, node.label) : node.kind;
  const display = parseEntityDisplay(node.label);
  const label = shortLabel(display.title, 36);
  const owner = node.pod_name || node.node_name;
  return <>
    <div className="pg-entity-top">
      <span className="pg-entity-kind"><EntityIcon kind={kind} size={13}/>{entityKindLabel(kind)}</span>
      {display.pid && <span className="pg-pid-pill mono">PID {display.pid}</span>}
      {node.runtime_family && <span className="pg-rt-pill">{node.runtime_family}</span>}
      {subject && node.lifecycle === 'exited_slab' && <span className="pg-exited-pill">Exited</span>}
      {node.memory_only && <span className="pg-mem-dot" lang="ko" title="메모리 근거가 있는 활동" aria-label="메모리 근거가 있는 활동"/>}
    </div>
    <strong className="pg-entity-label" title={cleanEntityLabel(node.label)}>{loading ? <SkeletonText>{label}</SkeletonText> : label}</strong>
    <div className="pg-entity-meta">
      <span title={owner}>{loading ? <SkeletonText>{owner}</SkeletonText> : owner}</span>
      <b>{loading ? <SkeletonText>{node.activity_count}</SkeletonText> : node.activity_count}</b>
    </div>
  </>;
}

const EntityTrack = memo(function EntityTrack({ side, nodes, focusedId, connectedId, onFocus, onHover }: {
  side: EntitySide;
  nodes: ProvenanceGraphNode[];
  focusedId: string | null;
  connectedId?: string;
  onFocus: (id: string | null, side: EntitySide) => void;
  onHover: (id: string | null) => void;
}) {
  const subject = side === 'subject';
  return (
    <FlowTrack track={subject ? 'subjects' : 'objects'} count={nodes.length}>
        {nodes.map(node => {
          const focused = node.id === focusedId;
          return (
            <button key={node.id} type="button"
              data-pg-subj={subject ? node.id : undefined}
              data-pg-obj={subject ? undefined : node.id}
              className={'pg-entity-card pg-entity-' + side + (focused ? ' is-focused' : node.id === connectedId ? ' is-connected' : '')}
              aria-pressed={focused}
              onMouseEnter={() => onHover(node.id)} onMouseLeave={() => onHover(null)}
              onClick={() => onFocus(focused ? null : node.id, side)}>
              <EntityCardContent node={node} subject={subject}/>
            </button>
          );
        })}
    </FlowTrack>
  );
});

function orderFlowNodes(nodes: ProvenanceGraphNode[], edges: ProvenanceGraphEdge[]) {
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
}

function DirectedFlowCanvas({
  nodes,
  edges,
  selectedId,
  focusedNodeId,
  focusedSide,
  onSelectEdge,
  onFocusNode,
}: {
  nodes: ProvenanceGraphNode[];
  edges: ProvenanceGraphEdge[];
  selectedId: number | null;
  focusedNodeId: string | null;
  focusedSide?: EntitySide;
  onSelectEdge: (edge: ProvenanceGraphEdge) => void;
  onFocusNode: (nodeId: string | null, side: EntitySide) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const arrowId = useId();
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<number | null>(null);
  const [geoms, setGeoms] = useState<CurveGeom[]>([]);
  const [svgSize, setSvgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Place each endpoint near the average row of its connected activities.
  const { subjects, objects } = useMemo(() => orderFlowNodes(nodes, edges), [nodes, edges]);
  const selectedSide = focusedSide ?? (subjects.some(node => node.id === focusedNodeId) ? 'subject' : 'object');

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

        const temporalState = temporalGroup(e.temporal_state);
        const dx1 = (mid.left - s.right) * 0.5;
        const dLeft = `M ${s.right} ${s.midY} C ${s.right + dx1} ${s.midY}, ${mid.left - dx1} ${mid.midY}, ${mid.left} ${mid.midY}`;
        const dx2 = (o.left - mid.right) * 0.5;
        const dRight = `M ${mid.right} ${mid.midY} C ${mid.right + dx2} ${mid.midY}, ${o.left - dx2} ${o.midY}, ${o.left} ${o.midY}`;

        next.push(
          { id: `L-${e.activity_id}`, edgeId: e.activity_id, source: e.source, target: e.target, d: dLeft, temporalState, isRight: false },
          { id: `R-${e.activity_id}`, edgeId: e.activity_id, source: e.source, target: e.target, d: dRight, temporalState, isRight: true },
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
          {Object.keys(TEMPORAL_META).map(state => <marker
            key={state}
            id={arrowId + '-' + state}
            viewBox="0 0 10 9"
            refX="7.8"
            refY="4.5"
            markerWidth="8"
            markerHeight="7.2"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 8 4.5 L 0 8 L 2.2 4.5 z" className="pg-marker" data-temporal-state={state}/>
          </marker>)}
        </defs>
        {layers.flatMap((curves, layer) => curves.map(c => (
            <path
              key={c.id}
              d={c.d}
              className={
                'pg-curve' +
                (layer > 0 ? ' is-active' : '') +
                (activeEdge && layer === 0 ? ' is-dimmed' : '')
              }
              data-temporal-state={c.temporalState}
              markerEnd={c.isRight ? `url(#${arrowId}-${c.temporalState})` : undefined}
            />
        )))}
      </svg>

      <div className="pg-tri-grid" ref={gridRef}>
        <EntityTrack side="subject" nodes={subjects} focusedId={selectedSide === 'subject' ? focusedNodeId : null} connectedId={activeEdge?.source}
          onFocus={onFocusNode} onHover={setHoveredNode} />

        <FlowTrack track="actions" count={edges.length}>
            {edges.map(e => {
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
                  <ActivityRow edge={e}/>
                  <ActivityDataChip edge={e}/>
                </button>
              );
            })}
        </FlowTrack>

        <EntityTrack side="object" nodes={objects} focusedId={selectedSide === 'object' ? focusedNodeId : null} connectedId={activeEdge?.target}
          onFocus={onFocusNode} onHover={setHoveredNode} />
      </div>
    </div>
  );
}

function EvidenceDrawer({
  activityId,
  preview,
  outsideGraph,
  overlay = false,
  onClose,
  onPivotProcess,
}: {
  activityId: number | null;
  preview?: ProvenanceGraphEdge;
  outsideGraph: boolean;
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

  if (activityId == null) return null;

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
      {outsideGraph && <p className="pg-drawer-scope" role="status">This activity is outside the current graph results.</p>}

      <div className="pg-drawer-body dashboard-scrollbar" aria-busy={detail.loading}>
        {detail.loading && <>
          <Pending label="Loading activity details"/>
          <section className="pg-insp-section">
            <div className="pg-insp-badges">
              <span className="pg-verb-pill-strong">{preview ? <SkeletonText>{preview.verb}</SkeletonText> : <SkeletonLine size="short"/>}</span>
              {preview && <DataDirection verb={preview.verb}/>}
              {preview?.runtime_family && <span className="pg-rt-pill">{preview.runtime_family}</span>}
            </div>
            <div className="pg-triple-visual">
              <div className="pg-triple-end"><small>Subject {preview && entityKindLabel(preview.subject_kind)}</small>
                <strong>{preview ? <SkeletonText>{cleanEntityLabel(preview.subject_label)}</SkeletonText> : <SkeletonLine size="wide"/>}</strong></div>
              <ArrowRight size={15} className="pg-triple-sep" aria-hidden="true"/>
              <div className="pg-triple-end"><small>Object {preview && entityKindLabel(preview.object_kind)}</small>
                <strong>{preview ? <SkeletonText>{cleanEntityLabel(preview.object_label)}</SkeletonText> : <SkeletonLine size="wide"/>}</strong></div>
            </div>
            <div className="pg-basis-line"><code>{preview ? <SkeletonText>{preview.basis}</SkeletonText> : <SkeletonLine size="medium"/>}</code>
              <span>{preview ? <SkeletonText>{preview.node_name}</SkeletonText> : <SkeletonLine size="short"/>}</span></div>
          </section>
          {(preview?.has_data || preview?.data_preview) && <section className="pg-insp-section">
            <header className="pg-insp-head"><span><Database size={13}/> {preview.has_data ? 'Recovered data' : 'Preview'}</span></header>
            <div className="pg-payload-pre pg-payload-skeleton">
              <SkeletonLine size="wide"/><SkeletonLine size="medium"/><SkeletonLine size="short"/>
            </div>
          </section>}
        </>}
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
                    <dl className="pg-kv-grid pg-session-facts">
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
                        {extraBytes.loading && <>
                          <Pending label="Loading recovered bytes"/>
                          {!!d.payload && byteOffset < d.payload.raw_length && <div className="pg-payload-pre pg-payload-skeleton">
                            <SkeletonLine size="wide"/><SkeletonLine size="medium"/><SkeletonLine size="short"/>
                          </div>}
                        </>}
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
                              <strong>{shown(frame.function || frame.func)}</strong>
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
                              <strong>{shown(u.name)}</strong>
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
                              <span>{shown(ce.callee_name || ce.callee_addr || ce.edge_kind)}</span>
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
                              <strong>{shown(root.func_name || root.kind)}</strong>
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
                              <strong>{shown(o.type_name || o.object_kind)}</strong>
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
                              <span>{shown(link.member_name || link.relationship)}</span>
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
                              {ev.address ? <code>{ev.address}</code> : 'N/A'}
                              {ev.file_offset != null && (
                                <small>off 0x{ev.file_offset.toString(16)}</small>
                              )}
                            </td>
                            <td>
                              <small>{ev.input_id || 'N/A'}</small>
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
  const page = usePage(params);

  const isOverlayDrawer = useMediaQuery('(max-width: 1080px)');
  const isCompactFlow = useMediaQuery('(max-width: 720px)');

  const [searchInput, setSearchInput] = useState(params.q || '');
  const [composingSearch, setComposingSearch] = useState(false);
  const focusedNodeId = params.entity_id || null;
  const focusedSide = params.entity_side === 'subject' || params.entity_side === 'object' ? params.entity_side : undefined;
  const parsedActivityId = Number(params.activity_id);
  const routeActivityId = Number.isSafeInteger(parsedActivityId) && parsedActivityId > 0 ? parsedActivityId : undefined;
  // An activity permalink stays readable even when its card is outside the visible graph page.
  const [selection, setSelection] = useState<{ routeId?: number; id: number | null }>();
  const chosenId = (selection && selection.routeId === routeActivityId ? selection.id : routeActivityId) ?? null;
  const setSelectedActivityId = (id: number | null) => setSelection({ routeId: routeActivityId, id });

  useEffect(() => {
    const routeSearch = params.q || '';
    setSearchInput(current => current.trim() === routeSearch ? current : routeSearch);
  }, [params.q]);

  const graphFilters = useMemo(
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
      entity_side: focusedNodeId ? focusedSide : undefined,
      limit: PAGE_LIMIT,
    }),
    [params.node, params.pod_uid, params.process_id, params.verb, params.state, scope, params.data, params.mem, params.q, focusedNodeId, focusedSide],
  );

  const offset = (page - 1) * PAGE_LIMIT;
  const graphQuery = useApi<ProvenanceGraphResponse>('/provenance/graph', { ...graphFilters, offset });
  const lastGraph = useRef<{ data: ProvenanceGraphResponse; filters: typeof graphFilters } | undefined>(undefined);
  useLayoutEffect(() => {
    if (graphQuery.data) lastGraph.current = { data: graphQuery.data, filters: graphFilters };
  }, [graphQuery.data, graphFilters]);
  const graph = graphQuery.data;
  const previous = lastGraph.current;
  const updating = graphQuery.loading;
  const changedFilters = previous && (Object.keys(graphFilters) as (keyof typeof graphFilters)[])
    .filter(key => previous.filters[key] !== graphFilters[key]);
  const retainedGraph = updating && changedFilters?.length && changedFilters.every(
    key => key === 'entity_id' || key === 'entity_side' || key === 'search'
  ) ? previous : undefined;
  const displayedGraph = graph ?? retainedGraph?.data;
  const unchangedFilters = changedFilters?.length === 0;
  const changedFilter = changedFilters?.length === 1 ? changedFilters[0] : undefined;
  const priorSummary = previous?.data.summary;
  const facetTotal = changedFilter === 'verb' ? (params.verb ? priorSummary?.verbs[params.verb] : priorSummary?.verb_filter_total)
    : changedFilter === 'temporal_state' && params.state ? priorSummary?.temporal[params.state as TemporalState]
      : changedFilter === 'with_data_only' ? (graphFilters.with_data_only ? priorSummary?.with_data_count : priorSummary?.without_data_filter)
        : changedFilter === 'memory_only' ? (graphFilters.memory_only ? priorSummary?.memory_only_count : priorSummary?.without_memory_filter)
          : undefined;
  const unfiltered = !params.node && !params.pod_uid && !params.process_id && !params.verb &&
    !params.state && !graphFilters.with_data_only && !graphFilters.memory_only && !params.q && !focusedNodeId;
  const caseActivityCount = activeCase.counts.activities;
  const scopedTotal = (unchangedFilters ? previous?.data.total : facetTotal) ??
    (caseActivityCount === 0 || (unfiltered && scope === 'all') ? caseActivityCount : undefined);
  const needsPreview = updating && unfiltered && !displayedGraph && scopedTotal === undefined;
  const preview = useApi<ProvenanceGraphResponse>(needsPreview ? '/provenance/graph' : null, {
    ...graphFilters, limit: PREVIEW_LIMIT, offset,
  }).data;
  const knownTotal = graph?.total ?? (updating ? preview?.total ?? scopedTotal : undefined);
  const displayedTotal = displayedGraph?.total ?? knownTotal;
  const displayedPage = displayedGraph ? Math.floor(displayedGraph.offset / displayedGraph.limit) + 1 : page;
  const pageCount = Math.ceil((displayedTotal ?? 0) / PAGE_LIMIT);
  const pendingCount = knownTotal === undefined ? undefined : Math.max(0, Math.min(PAGE_LIMIT, knownTotal - offset));
  const edges = displayedGraph?.edges;
  const selectedEdge = edges?.find(edge => edge.activity_id === chosenId);
  const selectedActivityId = chosenId != null && (chosenId === routeActivityId || selectedEdge)
    ? chosenId
    : null;

  const updateRoute = useCallback((changes: RouteParams, replace = false) => {
    const nextParams = {
      node: params.node,
      pod_uid: params.pod_uid,
      process_id: params.process_id,
      verb: params.verb,
      state: params.state,
      scope,
      data: params.data,
      mem: params.mem,
      q: params.q,
      entity_id: focusedNodeId,
      entity_side: focusedNodeId ? focusedSide : undefined,
      page: 1,
      ...changes,
    };
    if (replace) window.location.replace(href('provenance', nextParams));
    else go('provenance', nextParams);
  }, [params, scope, focusedNodeId, focusedSide]);

  useEffect(() => {
    const search = searchInput.trim();
    if (composingSearch || search === (params.q || '').trim()) return;
    const timer = window.setTimeout(() => updateRoute({ q: search || null }, true), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [composingSearch, params.q, searchInput, updateRoute]);

  const clearSearch = () => {
    setSearchInput('');
    if (params.q) updateRoute({ q: null }, true);
  };

  const resetFilters = () => {
    setSearchInput('');
    go('provenance', { scope: 'focus' });
  };

  const summary = graph?.summary ?? (updating ? preview?.summary ?? priorSummary : undefined);
  const displayedScope = graph?.scope ?? preview?.scope ?? scope;
  const excluded = graph?.summary.scope_excluded ?? preview?.summary.scope_excluded ??
    (unchangedFilters ? priorSummary?.scope_excluded : undefined);
  const allVerbsTotal = summary?.verb_filter_total ?? (params.verb ? undefined : knownTotal);
  const activityMetrics = [
    ...(['residual', 'retained', 'in_progress'] as const).map(state => ({
      label: TEMPORAL_META[state].label, tone: TEMPORAL_META[state].tone, count: summary?.temporal[state],
      active: params.state === state, filter: { state: params.state === state ? null : state },
    })),
    { label: 'Recovered data', tone: 'blue', count: summary?.with_data_count,
      active: params.data === '1', filter: { data: params.data === '1' ? null : '1' } },
    { label: 'Memory evidence', tone: 'purple', count: summary?.memory_only_count,
      active: params.mem === '1', filter: { mem: params.mem === '1' ? null : '1' } },
  ];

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
    activeChips.push({ key: 'q', label: `Search: ${params.q}`, clear: clearSearch });
  }

  const headerNodeId = retainedGraph ? retainedGraph.filters.entity_id : focusedNodeId;
  const focusedNodeLabel = headerNodeId
    ? (displayedGraph ?? previous?.data)?.nodes.find(n => n.id === headerNodeId)?.label
    : null;

  const handleFocusNode = (nodeId: string | null, side?: EntitySide) => {
    if (updating) return;
    updateRoute({ entity_id: nodeId, entity_side: nodeId ? side : null,
      activity_id: selectedActivityId });
  };

  const handleSelectEdge = (edge: ProvenanceGraphEdge) => {
    if (updating) return;
    if (routeActivityId != null && routeActivityId !== edge.activity_id) updateRoute({ activity_id: edge.activity_id, page });
    else setSelectedActivityId(edge.activity_id);
  };

  const closeActivity = () => {
    setSelectedActivityId(null);
    if (routeActivityId != null) updateRoute({ page, activity_id: null });
  };

  return (
    <div className="pg-screen live-screen provenance-screen" data-theme="dark">
      <Title end={<ActivityClassificationHelp/>}>Provenance Graph</Title>

      {(summary || updating) && (
        <section className="panel pg-kpi-strip" aria-label="Activity summary" aria-busy={!summary}>
          {activityMetrics.map(({label, tone, count, active, filter}) => (
            <button key={label} type="button" className="pg-kpi" aria-pressed={active}
              disabled={!summary} onClick={() => updateRoute(filter)}>
              <span className="pg-kpi-label"><i className={'dot ' + tone} aria-hidden="true"/>{label}</span>
              <strong>{count?.toLocaleString('en-US') ?? (pendingCount ? <SkeletonLine/> : 'N/A')}</strong>
            </button>
          ))}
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
              allLabel={`All pods (${summary?.available_pods.length ?? 'N/A'})`}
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
              allLabel={`All processes (${summary?.available_processes.length ?? 'N/A'})`}
              options={(summary?.available_processes ?? []).map(p => ({
                id: p.process_id,
                name: `${p.comm} (PID ${p.host_pid}${p.pod_name ? ` / ${p.pod_name}` : ''})`,
              }))}
              selected={params.process_id}
              onChange={value => updateRoute({ process_id: value || null })}
            />
          </div>

          <div className="pg-search" role="search" aria-label="Activity search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              lang="en"
              placeholder="Search processes, Pods, addresses, or content"
              value={searchInput}
              aria-label="Search activities"
              autoComplete="off"
              spellCheck={false}
              onChange={e => setSearchInput(e.target.value)}
              onCompositionStart={() => setComposingSearch(true)}
              onCompositionEnd={e => {
                setSearchInput(e.currentTarget.value);
                setComposingSearch(false);
              }}
            />
            {searchInput && (
              <button
                type="button"
                className="pg-search-clear"
                aria-label="Clear search"
                onClick={clearSearch}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {(summary || updating) && (
          <div className="pg-verb-rail" role="group" aria-label="Activity filters">
            <button
              type="button"
              className={`pg-verb-chip${!params.verb ? ' is-on' : ''}`}
              disabled={!summary}
              onClick={() => updateRoute({ verb: null })}
            >
              All actions <b>{allVerbsTotal?.toLocaleString('en-US') ?? 'N/A'}</b>
            </button>
            {summary && Object.keys(summary.verbs).filter(v => summary.verbs[v] > 0 || params.verb === v).map(v => {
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

        {(summary || updating) && (
          <p className="pg-scope-status" role="status">
            {displayedScope === 'focus' ? 'Focused view includes activity linked to a Pod, recovered data, or memory evidence.'
              : displayedScope === 'memory_only' ? 'This view includes activity with memory evidence.'
              : 'Showing all recorded activity that matches the current filters.'}
            {displayedScope !== 'all' && excluded != null && <> <strong>{excluded.toLocaleString('en-US')}</strong>
              {excluded === 1 ? ' activity excluded by this view.' : ' activities excluded by this view.'}</>}
          </p>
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

      <QueryState language="ko" query={graphQuery}>{() => null}</QueryState>
      {!graphQuery.error && (
          <div className={'pg-workspace' + (selectedActivityId != null && !isOverlayDrawer ? ' has-inspector' : '')}>
            <section className="panel pg-canvas-panel" aria-busy={updating}>
              <header className="pg-canvas-head">
                <div className="pg-canvas-status">
                  <strong>Subject → Activity → Object</strong>
                  <HelpTip lang="ko" text={[
                    { heading: '활동 표시 순서', items: [
                      '현재 필터에 맞는 활동에 아래 기준을 순서대로 적용합니다. 앞 기준이 같으면 다음 기준으로 비교합니다.',
                      '1. 실제 데이터를 복구한 활동',
                      '2. Go Stack, Page Cache 같은 메모리 근거가 있는 활동',
                      '3. Subject 또는 Object가 Pod와 연결된 활동',
                      '4. Before capture → Retained in memory → In progress → Timing unknown',
                      '5. 기록된 시간이 빠른 활동. 시간이 없는 활동은 같은 조건에서 뒤에 표시합니다.',
                      '6. 앞 조건이 모두 같으면 활동 ID 순서',
                    ] },
                    { heading: '페이지 구분', items: [
                      `정렬된 활동을 페이지당 최대 ${PAGE_LIMIT}개씩 표시합니다. Pod나 사건별로 묶어 나눈 페이지는 아닙니다.`,
                    ] },
                  ]}/>
                  {displayedTotal !== undefined && <span className="panel-meta-pill">
                    {edges ? edges.length : pendingCount ?? 0} / {displayedTotal.toLocaleString('en-US')} activities
                  </span>}
                  {pageCount > 1 && <div className="pg-page-controls" role="group" aria-label="Activity pages" lang="en">
                    <button type="button" className="btn" aria-label="Previous page" disabled={updating || page <= 1}
                      onClick={() => updateRoute({ page: Math.min(page - 1, pageCount) })}>
                      <ChevronLeft aria-hidden="true"/>
                    </button>
                    <span>{displayedPage.toLocaleString('en-US')} / {pageCount.toLocaleString('en-US')}</span>
                    <button type="button" className="btn" aria-label="Next page" disabled={updating || page >= pageCount}
                      onClick={() => updateRoute({ page: page + 1 })}>
                      <ChevronRight aria-hidden="true"/>
                    </button>
                  </div>}
                </div>
                <div className="pg-canvas-right">
                  {headerNodeId ? (
                    <button
                      type="button"
                      className="pg-active-chip"
                      aria-disabled={updating || undefined}
                      onClick={() => handleFocusNode(null)}
                    >
                      <span>{shortLabel(cleanEntityLabel(focusedNodeLabel || 'Selected node'), 24)}
                        {displayedTotal !== undefined && ' / Connections: ' + displayedTotal.toLocaleString('en-US')}</span>
                      <X size={12} aria-hidden="true" />
                    </button>
                  ) : !isCompactFlow && (
                    <div className="pg-legend-inline" role="group" aria-label="Connection states and evidence types">
                      {Object.entries(TEMPORAL_META).filter(([state]) => state !== 'unknown' || edges?.some(edge => temporalGroup(edge.temporal_state) === 'unknown'))
                        .map(([state, meta]) => <span key={state} title={meta.description}>
                          <i className="pg-legend-line" data-temporal-state={state} aria-hidden="true"/>{meta.label}
                        </span>)}
                      <EvidenceKind kind="recovered"/>
                      <EvidenceKind kind="memory"/>
                    </div>
                  )}
                </div>
              </header>

              {displayedGraph ? (isCompactFlow ? (
                <MobileFlowList
                  edges={displayedGraph.edges}
                  selectedId={selectedActivityId}
                  onSelectEdge={handleSelectEdge}
                />
              ) : (
                <DirectedFlowCanvas
                  nodes={displayedGraph.nodes}
                  edges={displayedGraph.edges}
                  selectedId={selectedActivityId}
                  focusedNodeId={focusedNodeId}
                  focusedSide={focusedSide}
                  onSelectEdge={handleSelectEdge}
                  onFocusNode={handleFocusNode}
                />
              )) : updating && (pendingCount === 0 ? <Empty><span lang="ko">현재 필터 조건에 맞는 활동이 없습니다.</span></Empty>
                : <FlowSkeleton count={pendingCount} compact={isCompactFlow} preview={preview}/>)}

              {isCompactFlow && graph && pageCount > 1 && (
                <Pager dragSelector=".pg-mobile-list"
                  page={page}
                  size={graph.limit}
                  total={graph.total}
                  onChange={nextPage => updateRoute({ page: nextPage })}
                />
              )}
            </section>

            <EvidenceDrawer
              activityId={selectedActivityId}
              preview={selectedEdge}
              outsideGraph={!!graph && selectedActivityId != null && !selectedEdge}
              overlay={isOverlayDrawer}
              onClose={closeActivity}
              onPivotProcess={pid => updateRoute({ process_id: pid })}
            />
          </div>
      )}
    </div>
  );
}
