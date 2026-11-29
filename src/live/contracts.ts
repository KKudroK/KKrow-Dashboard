export type RouteParams = Record<string, string | number | boolean | null | undefined>;
export type UrlParams = Record<string, string | undefined>;

export interface CaseRef {
  case_id: string;
  run_id: string;
}

export interface Page<T> extends CaseRef {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface Availability {
  available: boolean;
  reason: string | null;
}

export interface CaseSummary extends CaseRef {
  overall_status: string;
  schema_version: number;
  counts: { pods: number; containers: number; processes: number; code_units: number; sockets: number; conntrack: number };
  nodes: { id: string; name: string }[];
  features: Record<'workload' | 'cfg' | 'network' | 'indicators' | 'reputation', Availability>;
}

export interface Process {
  id: string;
  target_id: string | null;
  node_id: string;
  node: string;
  node_name: string;
  pid: number;
  host_pid: number;
  comm: string;
  pod_uid: string | null;
  container_id: string | null;
  runtime: string | null;
  runtime_family: string | null;
  runtime_version: string | null;
  match_status: string;
}

export interface Container {
  id: string;
  container_id: string;
  processes: Process[];
}

export interface Workload {
  id: string;
  node_id: string;
  node_name: string;
  pod_uid: string | null;
  pod_name: string | null;
  namespace: string | null;
  containers: Container[];
  processes_unattributed: Process[];
}

export interface FunctionListItem {
  id: string;
  target_id: string;
  name: string;
  start_addr: string | null;
  end_addr: string | null;
}

type CodeBlock = { start: string; end?: string; instructions?: number; terminator?: string };
type CodeEdge = { source: string; target: string | null; kind: string; status: string };
type CodeCall = { pc: string; target?: string | null; target_name?: string | null };
export interface ControlFlow {
  blocks: CodeBlock[];
  edges: CodeEdge[];
  calls?: CodeCall[];
  cfg_closed?: boolean;
}

export type FunctionDetail = (CaseRef & { id: string; name: string; execution_history: false }) & (
  | { available: false; view: 'cfg' | 'pseudocode'; reason: string }
  | { available: true; view: 'cfg'; cfg: ControlFlow }
  | { available: true; view: 'pseudocode'; pseudocode: { code: string; mode?: string } }
);

export type NetworkKind = 'socket' | 'timewait' | 'conntrack' | 'arp' | 'session' | 'control_socket' | 'pod_relation';
export type NetworkScope = 'loop' | 'cluster' | 'external_candidate' | 'unknown';
export interface NetworkEndpoint { address: string; port: number | null }

export interface NetworkPeer {
  peer_id: string;
  ip: string;
  port: number | null;
  scope: NetworkScope;
  socket_count: number;
}

export interface NetworkEvidence {
  evidence_id: string;
  kind: NetworkKind;
  node_name: string;
  source_record_id: string | number | null;
  details: Record<string, unknown>;
  local?: NetworkEndpoint | string | null;
  peer?: NetworkEndpoint | string | null;
  peer_match?: 'endpoint' | 'address_only';
  state?: string | null;
  owner_process_ids?: string[];
  related_indicator_ids?: string[];
}

export type NetworkEvidencePage = Page<NetworkEvidence> & {
  features?: Partial<Record<NetworkKind, Availability>>;
};
export type NetworkSummary = CaseRef & { counts: Record<NetworkKind, number> };

export type LookupStatus = 'not_started' | 'pending' | 'running' | 'completed' | 'retry_wait' |
  'rate_limited' | 'configuration_error' | 'failed' | 'local_only' | 'excluded';

export interface Indicator {
  id: string;
  kind: 'ip' | 'domain' | 'sha256' | 'url';
  value: string;
  status: LookupStatus;
  report_status: 'found' | 'no_report' | null;
  stats: Record<string, number> | null;
  vt_analyzed_at: string | null;
  looked_up_at: string | null;
  evidence_count: number;
}

export interface IndicatorActivity {
  indicator_id: string;
  job_id: string;
  kind: Indicator['kind'];
  value: string;
  status: LookupStatus;
  attempted_at: string | null;
  next_attempt_at: string | null;
}

export interface IndicatorDetail extends CaseRef, Indicator {
  evidence: {
    id: number;
    kind: string | null;
    source_record_id: string | number | null;
    network_evidence_id: string | null;
    node_name: string | null;
    pod_uid: string | null;
    host_pid: number | null;
    file_path: string | null;
  }[];
}

export type IndicatorPage = Page<Indicator | IndicatorActivity> & { feature?: Availability };
