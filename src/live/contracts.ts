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
  pod_name: string | null;
  namespace: string | null;
  container_id: string | null;
  container_name?: string | null;
  runtime: string | null;
  runtime_family: string | null;
  runtime_version: string | null;
  match_status: string;
  code_units?: number;
  cfg_units?: number;
}

export interface Container {
  id: string;
  container_id: string;
  container_name?: string | null;
  processes: Process[];
}

export interface Workload {
  id: string;
  node_id: string | null;
  node_name: string | null;
  pod_uid: string | null;
  pod_name: string | null;
  namespace: string | null;
  observation_ids?: string[];
  containers: Container[];
  processes_unattributed: Process[];
}

export interface FunctionListItem {
  id: string;
  target_id: string;
  name: string;
  start_addr: string | null;
  end_addr: string | null;
  representations?: string[];
}

type CodeBlock = {
  start: string;
  end?: string;
  instructions?: number;
  terminator?: string;
  assembly?: { mnemonic: string; operands: string }[];
  goroutine_ids?: string[];
};
type CodeEdge = { source: string; target: string | null; kind: string; status: string };
type CodeCall = { pc: string; target?: string | null; target_name?: string | null };
export interface ControlFlow {
  blocks: CodeBlock[];
  edges: CodeEdge[];
  calls?: CodeCall[];
  cfg_closed?: boolean;
  record_id?: string;
}

export interface RecoveredPseudocode {
  code: string;
  mode?: string;
  line_map?: { line: number; pcs?: string[] }[];
}

export type FunctionDetail = (CaseRef & { id: string; target_id: string; name: string; start_addr?: string | null; execution_history: false }) & (
  | { available: false; view: 'cfg' | 'pseudocode'; reason: string }
  | { available: true; view: 'cfg'; cfg: ControlFlow }
  | { available: true; view: 'pseudocode'; pseudocode: RecoveredPseudocode }
);

export type NetworkKind = 'socket' | 'socket_reference' | 'timewait' | 'conntrack' | 'arp' | 'session' | 'control_socket' | 'pod_relation' | 'chain';
export interface PodDiffEvidence {
  id: string;
  kind: 'socket' | 'session' | 'chain';
  node_id: string;
  pod_uid: string;
}
export interface PodDiffPod {
  pod_uid: string;
  pod_name: string | null;
  pod_namespace: string | null;
  node_name: string;
  state: string;
  workload_stem: string | null;
  network_count: number;
  network_kinds: Record<string, number>;
}
export interface PodDiffPair {
  workload_stem: string;
  baseline: Pick<PodDiffPod, 'pod_uid' | 'pod_name' | 'pod_namespace' | 'node_name' | 'state'>;
  target: Pick<PodDiffPod, 'pod_uid' | 'pod_name' | 'pod_namespace' | 'node_name' | 'state'>;
  baseline_only: number;
  target_only: number;
  network_diffs: { side: 'left_only' | 'right_only'; kind: string; summary: string; evidence?: PodDiffEvidence | null }[];
}
export interface PodDiffData extends CaseRef {
  available: boolean;
  mode: 'unavailable' | 'auto_replicas' | 'explicit';
  pods: PodDiffPod[];
  pairs: PodDiffPair[];
  unmatched_groups?: string[];
}
export type NetworkScope = 'loop' | 'cluster' | 'external_candidate' | 'unknown';
export type NetworkPeerServiceKind = 'kubernetes_api' | 'node_host_service';
export interface NetworkPeerService {
  kind: NetworkPeerServiceKind;
  node_name: string;
  process_name: string;
  host_pid: number;
  listener_id: string;
  connected_socket_id: string | null;
}
export type SocketGroup = 'unix' | 'netlink' | 'tcp_listen' | 'no_peer';
export interface NetworkEndpoint { address: string; port: number | null }

export interface NetworkPeer {
  peer_id: string;
  ip: string;
  port: number | null;
  scope: NetworkScope;
  socket_count: number;
  peer_service_kind?: NetworkPeerServiceKind | null;
}

export interface NetworkPodOwner {
  pod_uid: string;
  name: string | null;
  namespace: string | null;
}

export interface NetworkEvidence {
  evidence_id: string;
  kind: NetworkKind;
  node_name: string;
  source_record_id: string | number | null;
  details: Record<string, unknown>;
  local?: NetworkEndpoint | string | null;
  peer?: NetworkEndpoint | string | null;
  peer_service?: NetworkPeerService | null;
  peer_match?: 'endpoint' | 'address_only';
  state?: string | null;
  owner_process_ids?: string[];
  owner_labels?: string[];
  pod_uids?: string[];
  owner_pods?: NetworkPodOwner[];
  scope?: NetworkScope;
  socket_group?: SocketGroup;
  related_indicator_ids?: string[];
}

export type NetworkEvidencePage = Page<NetworkEvidence> & {
  features?: Partial<Record<NetworkKind, Availability>>;
};
export interface TcpQueueBytes {
  receive_unread_bytes: number | null;
  send_not_sent_bytes: number | null;
  send_unacknowledged_bytes: number | null;
}

export type TcpQueue = NetworkEvidence & {
  queue: TcpQueueBytes & { payload_recovered_bytes: number | null; payload_status: string | null };
};

export type TcpQueuePage = Page<TcpQueue> & { queue_totals: TcpQueueBytes };

export interface SocketDistribution {
  node: string;
  node_name: string;
  pod_uid: string | null;
  name: string | null;
  namespace: string | null;
  socket_count: number;
  scopes: Record<NetworkScope, number>;
}

export interface ExternalCandidates {
  ip_count: number;
  socket_count: number;
  conntrack_count: number;
}

export type NetworkSummary = CaseRef & {
  counts: Record<NetworkKind, number>;
  tcp_socket_count?: number;
  tcp_states?: Record<string, number>;
  socket_peer_count: number;
  socket_scopes?: Record<NetworkScope, number>;
  socket_groups: Record<SocketGroup, number>;
  socket_pods?: SocketDistribution[];
  external_candidates?: ExternalCandidates;
};

export type LookupStatus = 'not_started' | 'pending' | 'running' | 'completed' | 'retry_wait' |
  'rate_limited' | 'configuration_error' | 'failed' | 'local_only' | 'excluded';

export interface Indicator {
  id: string;
  kind: 'ip' | 'domain';
  value: string;
  status: LookupStatus;
  report_status: 'found' | 'no_report' | null;
  stats: Record<string, number> | null;
  vt_analyzed_at: string | null;
  looked_up_at: string | null;
  evidence_count: number;
  workload_count?: number;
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

export interface IndicatorSummary {
  indicators: number;
  jobs: { targets: number; completed: number; found: number; no_report: number; waiting: number } | null;
  malicious: number | null;
}

export type IndicatorPage = Page<Indicator | IndicatorActivity> & {
  feature?: Availability;
  summary?: IndicatorSummary;
  available_statuses?: LookupStatus[];
};
