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

export type MemoryStatus = 'available' | 'partial' | 'unavailable';
export type MemoryPage<T> = Page<T> & { status: MemoryStatus };
export interface MemoryOverview extends CaseRef {
  status: MemoryStatus;
  counts: { resources: number; filters: number; threads: number; stacks?: number };
}
export interface MemoryOwner {
  node_id: string;
  node_name: string;
  process_id: string | null;
  process_key: string | null;
  host_pid: number | null;
  comm: string | null;
  pod_uid: string | null;
}
export interface ProvenanceCapture {
  id: string;
  started_at: string | null;
  ended_at: string | null;
}
export interface RequestProvenance extends Omit<MemoryOwner, 'process_key'> {
  id: string;
  record_id: string;
  pod_name: string | null;
  pod_namespace: string | null;
  runtime_version: string | null;
  method: string | null;
  path: string | null;
  protocol: string | null;
  request_state: 'current' | 'not_current' | 'unknown';
  socket_status: string | null;
  request_address: string | null;
  response_address: string | null;
  connection_address: string | null;
  current_response: string | null;
  goid: number | null;
  goroutine_status: string | null;
  top_function: string | null;
  wait_reason: string | null;
  fd: number | null;
  socket_address: string | null;
  local_endpoint: string | null;
  remote_endpoint: string | null;
  peer_pod_uid: string | null;
  peer_pod_name: string | null;
  peer_node: string | null;
  message?: {
    source: 'go_request_fields';
    host: string | null;
    request_remote: string | null;
    headers: { name: string; value: string }[];
    body_status: 'empty' | 'unavailable';
    body: string | null;
    wire: string | null;
  };
  process_observations?: {
    open_files: { fd: number; path: string }[];
    file_actions: { operation: string; fd: number | null; path: string | null; source: string }[];
    more_open_files: boolean;
  };
  core: ProvenanceCapture | null;
  kernel: ProvenanceCapture | null;
  basis: {
    request: string | null;
    goroutine: string | null;
    socket: string | null;
    peer: string | null;
    stack_references: { goid: number; request_slots: string[]; response_slots: string[] }[];
  };
}
export interface RequestProvenancePage {
  case_id: string;
  run_id?: string;
  status: 'available' | 'unavailable';
  items: RequestProvenance[];
  total: number;
  limit: number;
  offset: number;
}
export interface ProvenanceActivity {
  id: string;
  kind: string;
  label: string;
  subject: string | null;
  node: string | null;
  pod: string | null;
  process: string | null;
  detail: string | null;
  facts: { label: string; value: string }[];
}
export interface ProvenanceActivityPage {
  case_id: string;
  run_id?: string;
  status: 'available' | 'unavailable';
  items: ProvenanceActivity[];
  total: number;
  limit: number;
  offset: number;
}
export interface MemoryField {
  input_id: string;
  type: string;
  member: string;
  status: string;
  value: string | number | null;
  bytes_hex: string | null;
  address: string | null;
  bit_width?: number | null;
  more_spans?: boolean;
  spans: { source_offset: number; physical_address?: string | null; length: number }[];
}
export interface ResourceEvidence extends MemoryOwner {
  input_id: string;
  fd_row_id?: number;
  fd: number;
  path: string | null;
  file_address?: string | null;
  target_type: string | null;
  target_address: string | null;
  f_op_symbol: string | null;
  status: string;
  go_objects: { object_id: string; type_name: string | null; address: string | null }[];
  go_object_count: number;
  fields: MemoryField[];
}
export interface ThreadEvidence extends MemoryOwner {
  input_id: string;
  note_id: string | number;
  tid: number;
  instruction_address: string | null;
  stack_address: string | null;
  functions: string[];
  goroutines: string[];
  fields: MemoryField[];
}
export interface StackEvidence extends MemoryOwner {
  input_id?: string;
  goroutine_id: string;
  status: string | null;
  wait_reason: string | null;
  top_function: string | null;
  top_pc: string | null;
  stack_low: string | null;
  stack_high: string | null;
  frame_count: number | null;
  frames_status: MemoryStatus;
  frame_record_id?: string | null;
  frames: { name: string | null; address: string | null; status?: string | null }[];
}
export interface FilterEvidence extends MemoryOwner {
  fd: number | null;
  fd_row_id: number | null;
  file_address: string | null;
  socket_address: string;
  family: string | null;
  filter_address: string | null;
  program_address: string | null;
  program_length: number | null;
  status: string;
  fields: MemoryField[];
}

export interface CaseSummary extends CaseRef {
  overall_status: string;
  schema_version: number;
  counts: {
    pods: number;
    containers: number;
    processes: number;
    code_units: number;
    sockets: number;
    conntrack: number;
    activities?: number;
  };
  nodes: { id: string; name: string }[];
  features: Record<'workload' | 'cfg' | 'network' | 'indicators' | 'reputation', Availability> & {
    provenance?: Availability;
  };
}

export type TemporalState = 'residual' | 'retained' | 'in_progress';
export type ProvenanceScope = 'focus' | 'memory_only' | 'all';

export interface ProvenanceGraphNode {
  id: string;
  kind: string;
  raw_id: string;
  label: string;
  node_id: string;
  node_name: string;
  pod_uid: string | null;
  pod_name: string | null;
  process_id: string | null;
  runtime_family: string | null;
  lifecycle: string | null;
  activity_count: number;
  memory_only: boolean;
}

export interface ProvenanceGraphEdge {
  activity_id: number;
  source: string;
  target: string;
  subject_kind: string;
  subject_label: string;
  subject_process_id: string | null;
  subject_pod_uid: string | null;
  subject_pod_name: string | null;
  verb: string;
  object_kind: string;
  object_label: string;
  object_process_id: string | null;
  object_pod_uid: string | null;
  object_pod_name: string | null;
  temporal_state: string;
  certainty: string;
  basis: string;
  order_ns: number | null;
  time_basis: string | null;
  node_id: string;
  node_name: string;
  dst_node_id: string | null;
  has_data: boolean;
  data_bytes: number | null;
  data_preview: string | null;
  content_sha256: string | null;
  session_id: string | null;
  data_buffer_id: number | null;
  memory_badges: string[];
  evidence_count: number;
  evidence_tables: string[];
  runtime_family: string | null;
}

export interface ProvenancePodFacet {
  pod_uid: string;
  pod_name: string;
  node_id: string;
  node_name: string;
}

export interface ProvenanceProcessFacet {
  process_id: string;
  process_key: string;
  comm: string;
  host_pid: number;
  pod_uid: string | null;
  pod_name: string | null;
  node_id: string;
  node_name: string;
  runtime_family: string | null;
}

export interface ProvenanceGraphResponse extends CaseRef {
  status: string;
  scope: ProvenanceScope;
  summary: {
    total_all: number;
    total_matched: number;
    verb_filter_total?: number;
    temporal: Record<TemporalState, number>;
    verbs: Record<string, number>;
    with_data_count: number;
    memory_only_count: number;
    available_pods: ProvenancePodFacet[];
    available_processes: ProvenanceProcessFacet[];
  };
  nodes: ProvenanceGraphNode[];
  edges: ProvenanceGraphEdge[];
  total: number;
  limit: number;
  offset: number;
}

export interface ActivityEvidenceRow {
  activity_id: number;
  ordinal: number;
  source_table: string;
  source_key: string;
  node_id: string;
  input_id: string | null;
  address: string | null;
  file_offset: number | null;
  byte_length: number | null;
}

export interface ActivityPayloadPreview {
  sha256: string;
  encoding: string;
  raw_length: number;
  returned_length: number;
  truncated: boolean;
  utf8: string;
  hex: string;
}

export interface ActivityDetailResponse extends CaseRef {
  activity_id: number;
  node_id: string;
  node_name: string;
  dst_node_id: string | null;
  subject_kind: string;
  subject_id: string;
  subject_label: string;
  subject_process_id: string | null;
  subject_pod_uid: string | null;
  verb: string;
  object_kind: string;
  object_id: string;
  object_label: string;
  object_process_id: string | null;
  object_pod_uid: string | null;
  temporal_state: string;
  certainty: string;
  basis: string;
  order_ns: number | null;
  time_basis: string | null;
  has_data: boolean;
  data_bytes: number | null;
  data_preview: string | null;
  content_sha256: string | null;
  session: {
    session_id: string;
    protocol: string;
    direction: string;
    source_kind: string;
    local_endpoint: string | null;
    remote_endpoint: string | null;
    method: string | null;
    host_header: string | null;
    path_or_uri: string | null;
    status_code: number | null;
    tls_sni: string | null;
    tls_cipher: string | null;
    decrypted: boolean;
    byte_length: number;
    headers?: Record<string, string[] | string> | null;
    body?: string | null;
  } | null;
  memory_badges: string[];
  runtime_family: string | null;
  detail: Record<string, unknown> & {
    argv?: string[] | string;
    exit_status?: number;
    term_signal?: number;
    status_flags?: string[];
    status_bits?: number;
    bytes_sent?: number;
    bytes_received?: number;
    evidence_chain?: {
      goroutines?: { goid: number; g_addr?: string; status?: string; waitreason?: string; top_func?: string }[];
      elf_threads?: { tid: number; input_id?: string; rip?: string; orig_rax?: number }[];
      stack_frames?: { function?: string; func?: string; pc?: string }[];
      code_units?: {
        unit_id: string;
        name: string;
        dialect?: string;
        start_addr?: string;
        end_addr?: string;
        source_file?: string;
        source_line?: number;
        function_id?: string;
        target_id?: string;
      }[];
      code_edges?: {
        caller_unit_id?: string;
        pc?: string;
        callee_name?: string;
        callee_addr?: string;
        edge_kind?: string;
      }[];
      runtime_roots?: {
        root_id: string;
        kind?: string;
        func_name?: string;
        raw_pc?: string;
        target_object_id?: string;
      }[];
      runtime_objects?: {
        object_id: string;
        type_name?: string;
        object_kind?: string;
        addr?: string;
        summary?: string;
      }[];
      runtime_links?: {
        source_id: string;
        dst_id: string;
        relationship?: string;
        member_name?: string;
      }[];
      resource_bindings?: {
        binding_id: number;
        object_id?: string;
        runtime_family?: string;
        handle_type?: string;
        fd?: number;
        resource_kind?: string;
        sock_addr?: string;
        file_path?: string;
        remote_endpoint?: string;
      }[];
    };
  };
  evidence: ActivityEvidenceRow[];
  payload: ActivityPayloadPreview | null;
}

export interface BlobBytesResponse extends CaseRef {
  sha256: string;
  encoding: string;
  total_length: number;
  offset: number;
  returned_length: number;
  truncated: boolean;
  utf8: string;
  hex: string;
}

export interface Process {
  process_key: string;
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
  source_units?: number;
  unreadable_units?: number;
}

export interface Container {
  id: string;
  container_id: string;
  container_name?: string | null;
  name_from_pod_inventory?: boolean;
  is_pod_sandbox?: boolean;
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
  conflict_id?: string;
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
type CodeEdge = { source: string; target: string | null; kind: string; status: string; target_scope?: 'internal' | 'external' | null };
export type CodeCall = {
  pc: string; target?: string | null; target_name?: string | null;
  args?: unknown[]; arg_status?: string; arg_candidates?: string[];
  arguments?: { position: number; status: string; expression: string | null }[];
};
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
    node_id: string;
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
