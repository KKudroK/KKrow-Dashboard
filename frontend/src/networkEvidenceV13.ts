import { useEffect, useState } from 'react';
import { href } from './ui';
import type { RouteParams, UrlParams } from './routeTypes';

export type Row = Record<string, unknown>;
export type Field = readonly [label: string, key: string];
export type Table = { title: string; detail: string; id: string; columns: readonly Field[]; fields: readonly Field[] };
export const tables = {
  sockets: { title: 'Socket Records', detail: 'Socket Detail', id: 'sock_addr',
    columns: [['Local address', 'local'], ['Peer address', 'peer'], ['Protocol', 'protocol'], ['State', 'state']],
    fields: [['Protocol', 'protocol'], ['Local address', 'local'], ['Peer address', 'peer'], ['State', 'state'], ['Network namespace', 'netns_inum'], ['Owning process / FD', 'owner']] },
  queues: { title: 'TCP Queues', detail: 'Queue Detail', id: 'sock_addr',
    columns: [['Sockets', 'sock_addr'], ['Owning process / FD', 'owner'], ['Unread receive data', 'unread'], ['Unsent', 'unsent'], ['Unacknowledged', 'unacked']],
    fields: [['Owning process / FD', 'owner'], ['Unread receive data', 'unread'], ['Unsent', 'unsent'], ['Unacknowledged', 'unacked'], ['Next receive sequence', 'rcv_nxt'], ['Copied sequence', 'copied_seq'], ['Next send sequence', 'snd_nxt'], ['Oldest unacknowledged sequence', 'snd_una'], ['Bytes sent', 'bytes_sent'], ['Bytes received', 'bytes_received']] },
  conntrack: { title: 'Conntrack', detail: 'Conntrack Detail', id: 'ct_addr',
    columns: [['Original source', 'origSrc'], ['Original destination', 'origDst'], ['Reply source', 'replySrc'], ['Protocol', 'protocol']],
    fields: [['Kernel address', 'ct_addr'], ['Original source', 'origSrc'], ['Original destination', 'origDst'], ['Reply source', 'replySrc'], ['Reply destination', 'replyDst'], ['Address translation', 'translated'], ['Zone', 'zone_id'], ['Status bits', 'status_bits']] },
  arp: { title: 'ARP Neighbors', detail: 'Neighbor Detail', id: 'neigh_addr',
    columns: [['IP address / node', 'ip_addr'], ['MAC / interface', 'mac_addr'], ['State', 'state']],
    fields: [['MAC address', 'mac_addr'], ['Interface', 'dev_name'], ['Address family', 'family'], ['Network namespace', 'netns_inum'], ['Kernel address', 'neigh_addr']] },
  sessions: { title: 'HTTP & TLS Sessions', detail: 'Session Detail', id: 'session_id',
    columns: [['Protocol', 'protocol'], ['Host / peer', 'host'], ['Method / status', 'methodStatus'], ['Process', 'comm']],
    fields: [['Capture nodes', 'node_id'], ['Recovery source', 'source_kind'], ['Observation state', 'temporal_state'], ['Owning process', 'comm'], ['PID', 'host_pid'], ['Pod', 'pod_name'], ['Local address', 'local_endpoint'], ['Peer address', 'remote_endpoint'], ['Host', 'host_header'], ['Path', 'path_or_uri'], ['Response code', 'status_code'], ['TLS SNI', 'tls_sni'], ['Cipher suite', 'tls_cipher'], ['Bytes', 'byte_length']] },
  unix: { title: 'Unix & CRI', detail: 'Unix Socket Detail', id: 'sock_addr',
    columns: [['Unix path', 'unix_path'], ['Socket address', 'sock_addr'], ['Owning process / FD', 'owner'], ['State', 'state']],
    fields: [['Unix path', 'unix_path'], ['Peer socket address', 'peer_sk_addr'], ['State', 'state'], ['Network namespace', 'netns_inum'], ['Owning process / FD', 'owner']] },
  calls: { title: 'Unix & CRI', detail: 'Call Detail', id: 'session_id',
    columns: [['Method', 'method'], ['Process', 'comm'], ['Recovery source', 'source_kind'], ['State', 'temporal_state']],
    fields: [['Method', 'method'], ['Target', 'path_or_uri'], ['Source', 'source_kind'], ['Protocol', 'protocol'], ['State', 'temporal_state'], ['Response code', 'status_code'], ['PID', 'host_pid'], ['FD', 'fd'], ['Socket address', 'sock_addr']] },
  relations: { title: 'Pod connections', detail: 'Connection details', id: 'relation_id',
    columns: [['Endpoint A', 'src_endpoint'], ['Endpoint B', 'dst_endpoint'], ['Initiator direction', 'connection_direction'], ['Relation', 'relation_kind'], ['Evidence level', 'tier']],
    fields: [['Initiator direction', 'connection_direction'], ['Pod A', 'src_pod_name'], ['Node A', 'src_node_id'], ['Endpoint A', 'src_endpoint'], ['Pod B', 'dst_pod_name'], ['Node B', 'dst_node_id'], ['Endpoint B', 'dst_endpoint'], ['Service IP', 'service_vip'], ['Relation type', 'relation_kind'], ['Confidence', 'confidence']] },
  references: { title: 'FD references without a recovered socket', detail: 'Socket reference details', id: 'sk_addr',
    columns: [['FD target address', 'sk_addr'], ['Node', 'node_id'], ['FD references', 'reference_count']],
    fields: [['Node', 'node_id'], ['Socket address', 'sk_addr'], ['FD references', 'reference_count'], ['Owning process / FD', 'owner']] },
} as const satisfies Record<string, Table>;

export const shown = (value: unknown) => value == null || value === '' ? '—' : typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value);
export function endpoint(ip: unknown, port: unknown) {
  if (!ip) return '—';
  if (port == null) return String(ip);
  return (String(ip).includes(':') ? '[' + ip + ']' : ip) + ':' + port;
}
export type QueueField = 'unread' | 'unsent' | 'unacked';
export function queueBytes(row: Row, key: QueueField) {
  if (['LISTEN', 'CLOSE', 'CLOSED', 'TIME_WAIT'].includes(String(row.state).toUpperCase())) return undefined;
  const [hi, lo] = key === 'unread' ? [row.rcv_nxt, row.copied_seq] :
    key === 'unsent' ? [row.write_seq, row.snd_nxt] : [row.snd_nxt, row.snd_una];
  if (typeof hi !== 'number' || typeof lo !== 'number') return undefined;
  // Same wrapping TCP sequence delta as rrudrok's kernel socket reader.
  const delta = (hi - lo) >>> 0;
  return delta < 0x80000000 ? delta : 0;
}
export const bytes = (value?: number) => value == null ? '—' : value.toLocaleString('en-US') + ' B';
export function socketOwnerLabels(row: Row): string[] {
  const owners = Array.isArray(row.owners) ? row.owners : [];
  return owners.map(owner => [owner.comm || 'Unknown name', 'PID ' + shown(owner.host_pid), 'FD ' + shown(owner.fd)].join(' / '));
}

export function field(row: Row, key: string) {
  if (key === 'unread' || key === 'unsent' || key === 'unacked') return bytes(queueBytes(row, key));
  const addressFields: Record<string, string> = { local: 'src', peer: 'dst', origSrc: 'orig_src', origDst: 'orig_dst', replySrc: 'reply_src', replyDst: 'reply_dst' };
  const prefix = addressFields[key];
  if (prefix) return endpoint(row[prefix + '_ip'], row[prefix + '_port']);
  if (key === 'owner') return shown(socketOwnerLabels(row).join(', '));
  if (key === 'unix_path') return shown(row.unix_path || 'No path recorded');
  if (key === 'host') return shown(row.host_header || row.tls_sni || row.remote_endpoint);
  if (key === 'methodStatus') return shown([row.method, row.status_code].filter(x => x != null).join(' / '));
  if (key === 'baseline' || key === 'candidate') return shown(row[key + '_pod_name'] || row[key + '_pod_uid']);
  return shown(row[key]);
}
export function rowKey(row: Row, table: Table) {
  return JSON.stringify([row.node_id ?? row.baseline_node_id ?? row.src_node_id, row[table.id]]);
}
export function missingSocketReferences(refs: readonly Row[], sockets: readonly Row[]) {
  const key = (node: unknown, address: unknown) => JSON.stringify([node, address]);
  const saved = new Set(sockets.map(s => key(s.node_id, s.sock_addr)));
  const missing = new Map<string, Row[]>();
  for (const ref of refs) {
    if (typeof ref.sk_addr !== 'string' || !ref.sk_addr.trim()) continue;
    const id = key(ref.node_id, ref.sk_addr);
    if (saved.has(id)) continue;
    const descriptors = missing.get(id);
    if (descriptors) descriptors.push(ref);
    else missing.set(id, [ref]);
  }
  return [...missing.values()].map(owners => ({ node_id: owners[0].node_id, sk_addr: owners[0].sk_addr, reference_count: owners.length, owners }));
}
const evidenceSectionsV13 = { sockets: 'socket', arp: 'arp', sessions: 'session', unix: 'control_socket' } as const;
export function networkFilters(params: UrlParams) {
  return { node: params.node, pid: params.pid, pod: params.pod || params.pod_uid };
}

export function evidenceLink(tab: string, scope: RouteParams = {}, extra: RouteParams = {}) {
  const kind = evidenceSectionsV13[tab as keyof typeof evidenceSectionsV13];
  return href('network', { ...scope, view: tab === 'diff' ? 'pod-diff' : 'evidence',
    tab: tab === 'overview' || tab === 'queues' ? tab : tab === 'diff' ? 'pod-diff' : 'evidence', kind, ...extra });
}
export function evidenceTab(p: UrlParams) {
  if (p.view === 'pod-diff' || p.tab === 'pod-diff') return 'diff';
  if (p.tab === 'overview' || p.tab === 'queues') return p.tab;
  if (p.kind === 'session') return 'sessions';
  if (p.kind === 'control_socket') return 'unix';
  if (p.kind === 'arp') return 'arp';
  return 'sockets';
}

export function evidenceSocketScope({ kind, scope }: UrlParams) {
  return scope || (kind === 'external' ? 'external_candidate' : undefined);
}

export function networkReadPlan(params: UrlParams) {
  const unknown = params.view === 'unknown';
  const peer = params.view === 'peer' && !!params.peerIp;
  const evidence = !unknown && !peer &&
    (params.view === 'evidence' || params.view === 'pod-diff' || !!(params.tab || params.evidence_id));
  const statistics = !evidence && !peer && !unknown;
  const tab = evidence ? evidenceTab(params) : undefined;
  const conntrackTable = tab === 'sockets' && params.kind === 'conntrack';
  const referenceTable = tab === 'sockets' && params.kind === 'socket_reference';
  const socketTable = tab === 'sockets' && !conntrackTable && !referenceTable;
  const relations = tab === 'diff' && params.group === 'relations';
  const unixSockets = tab === 'unix' && (!params.group || params.group === 'sockets');
  const { pod, pid } = networkFilters(params);
  const nodeOnly = !pod && !pid;
  const socketScope = evidenceSocketScope(params);
  const classify = statistics || peer ||
    ((socketScope === 'cluster' || socketScope === 'external_candidate') && !params.socket_group && (socketTable || tab === 'queues' || unixSockets)) ||
    (nodeOnly && conntrackTable && socketScope === 'external_candidate');
  const references = statistics || unknown || referenceTable;
  const capturedUnix = tab === 'unix' || (socketTable &&
    (params.socket_group === 'unix' || (!socketScope && !params.socket_group && params.kind === 'all-sockets')));

  return {
    evidence, statistics, unknown, peer, classify, references, relations,
    scopedSockets: statistics || unknown || peer || socketTable || tab === 'overview' ||
      tab === 'queues' || tab === 'sessions' || tab === 'unix',
    nodeSockets: classify || references || capturedUnix,
    conntrack: classify || relations || (nodeOnly && conntrackTable && !params.ip && !params.port),
    connectionIndex: peer || relations,
    resolvePod: tab === 'diff' && !!pid && !params.workload_pod && !pod,
    pods: classify || (!!pod && !pid) || (tab === 'diff' && !!(pod || pid || params.workload_pod)),
    nodeOnly,
  };
}
export function canonicalIp(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  if (!value.includes(':')) {
    if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value) &&
        value.split('.').every(part => Number(part) <= 255)) return value;
    return;
  }
  if (!/^[\da-f:.]+$/i.test(value)) return;
  try {
    const ip = new URL('http://[' + value + ']').hostname.slice(1, -1);
    const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(ip);
    if (!mapped) return ip;
    const high = parseInt(mapped[1], 16), low = parseInt(mapped[2], 16);
    return [high >>> 8, high & 255, low >>> 8, low & 255].join('.');
  } catch { return; }
}
function hasAddress(ip?: string) {
  return ip != null && ip !== '0.0.0.0' && ip !== '::';
}
export function matchesPeer(row: Row, ip?: string, port?: string) {
  if (!ip) return true;
  const selected = canonicalIp(ip);
  return hasAddress(selected) && canonicalIp(row.dst_ip) === selected &&
    (port == null ? row.dst_port == null : String(row.dst_port) === port);
}
export const isTcp = (r: Row) => String(r.protocol).toLowerCase() === 'tcp';
export const isUnix = (r: Row) => r.family === 'AF_UNIX' || String(r.protocol).toLowerCase() === 'unix';
export const separateSocketGroups = [['unix', 'Unix sockets'], ['netlink', 'Netlink sockets'], ['tcp_listen', 'TCP listeners'], ['no_peer', 'Other sockets']] as const;
const connectedTcpStates = new Set(['SYN_SENT', 'SYN_RECV', 'ESTABLISHED', 'FIN_WAIT1', 'FIN_WAIT2', 'TIME_WAIT', 'CLOSE_WAIT', 'LAST_ACK', 'CLOSING', 'NEW_SYN_RECV']);
export function separateSocketGroup(row: Row, ip = canonicalIp(row.dst_ip)): typeof separateSocketGroups[number][0] | undefined {
  const tcp = isTcp(row), udp = String(row.protocol).toLowerCase() === 'udp';
  const state = String(row.state).toUpperCase();
  if (!hasAddress(ip) && (tcp || udp)) {
    const invalid = row.dst_ip != null && ip == null;
    if (invalid || (tcp && connectedTcpStates.has(state)) || (udp && Number(row.dst_port) > 0)) return;
  }
  if (isUnix(row)) return 'unix';
  if (row.family === 'AF_NETLINK' || row.protocol === 'AF_NETLINK') return 'netlink';
  if (tcp && state === 'LISTEN') return 'tcp_listen';
  if (!hasAddress(ip)) return 'no_peer';
}
export const scopeOptions = [['cluster', 'In-cluster', 'blue'], ['external_candidate', 'External candidate', 'amber'], ['loop', 'Loopback', 'purple'], ['unknown', 'Unknown', 'gray']] as const;
function serviceKey(node: string, protocol: string, ip: string, port: number) {
  return JSON.stringify([node, protocol.toLowerCase(), ip, port]);
}

export function knownInternalServices(relations: readonly Row[]) {
  const services = new Set<string>();
  for (const { relation_kind, dst_pod_uid, src_node_id, protocol, service_vip } of relations) {
    if ((relation_kind !== 'conntrack_dnat' && relation_kind !== 'conntrack_dnat_timewait') ||
        typeof dst_pod_uid !== 'string' || !dst_pod_uid.trim() ||
        typeof src_node_id !== 'string' || !src_node_id || typeof protocol !== 'string' || !protocol ||
        typeof service_vip !== 'string') continue;
    const target = splitEndpoint(service_vip);
    if (target && hasAddress(target.ip)) services.add(serviceKey(src_node_id, protocol, target.ip, target.port));
  }
  return services;
}

export type InternalSocketEvidence = {
  services: ReadonlySet<string>;
  flows: ReadonlySet<string>;
};

const dstNat = (1 << 5) | (1 << 8);
const seenReply = 1 << 1;

function connectedEndpoint(address: unknown, port: unknown) {
  const ip = canonicalIp(address);
  if (!ip || !hasAddress(ip) || typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return;
  return endpoint(ip, port);
}

function flowKeys(node: unknown, protocol: string, local: string | undefined, peer: string | undefined) {
  if (typeof node !== 'string' || !node || (protocol !== 'tcp' && protocol !== 'udp') || !local || !peer || local === peer) return;
  return {
    key: JSON.stringify([node, protocol, local, peer]),
    reverse: JSON.stringify([node, protocol, peer, local]),
  };
}

type FlowTuple = ReturnType<typeof flowKeys>;
function conntrackTuples(row: Row): { original: FlowTuple; reply: FlowTuple } {
  const protocol = String(row.protocol).toLowerCase();
  return {
    original: flowKeys(row.node_id, protocol, connectedEndpoint(row.orig_src_ip, row.orig_src_port), connectedEndpoint(row.orig_dst_ip, row.orig_dst_port)),
    reply: flowKeys(row.node_id, protocol, connectedEndpoint(row.reply_src_ip, row.reply_src_port), connectedEndpoint(row.reply_dst_ip, row.reply_dst_port)),
  };
}

function destinationNat(row: Row) {
  const original = connectedEndpoint(row.orig_dst_ip, row.orig_dst_port);
  const translated = connectedEndpoint(row.reply_src_ip, row.reply_src_port);
  return (Number(row.status_bits) & dstNat) === dstNat && !!original && !!translated && original !== translated;
}

type ConnectionMatch = { row: Row; direction: 'original' | 'reply' };
export type ConnectionIndex = ReadonlyMap<string, readonly ConnectionMatch[]>;

export function indexConnections(rows: readonly Row[]): ConnectionIndex {
  const index = new Map<string, ConnectionMatch[]>();
  function add(key: string, match: ConnectionMatch) {
    const matches = index.get(key);
    if (matches) matches.push(match);
    else index.set(key, [match]);
  }
  for (const row of rows) {
    const { original, reply } = conntrackTuples(row);
    if (original) add(original.key, { row, direction: 'original' });
    if (reply && (Number(row.status_bits) & seenReply)) {
      add(reply.key, { row, direction: 'reply' });
      if (reply.reverse !== original?.key) add(reply.reverse, { row, direction: 'original' });
    }
  }
  return index;
}

export function socketConnections(socket: Row, index: ConnectionIndex) {
  const tuple = flowKeys(socket.node_id, String(socket.protocol).toLowerCase(),
    connectedEndpoint(socket.src_ip, socket.src_port), connectedEndpoint(socket.dst_ip, socket.dst_port));
  const matches = tuple ? index.get(tuple.key) || [] : [];
  return [...new Set(matches.map(match => match.row))];
}

export function translatedDestination(row: Row) {
  return destinationNat(row) ? connectedEndpoint(row.reply_src_ip, row.reply_src_port) : undefined;
}

export function splitEndpoint(value: unknown) {
  if (typeof value !== 'string') return;
  const parts = /^(.+):(\d{1,5})$/.exec(value);
  if (!parts) return;
  const ip = canonicalIp(parts[1].replace(/^\[|\]$/g, ''));
  const port = Number(parts[2]);
  if (ip && port > 0 && port <= 65535) return { ip, port };
}

export function relationDirection(row: Row, index: ConnectionIndex) {
  const a = splitEndpoint(row.src_endpoint), b = splitEndpoint(row.dst_endpoint);
  if (!a || !b) return 'Unknown';
  const protocol = String(row.protocol).toLowerCase();
  const matches = new Set<ConnectionMatch['direction']>();
  for (const node of new Set([row.src_node_id, row.dst_node_id])) {
    const tuple = flowKeys(node, protocol, endpoint(a.ip, a.port), endpoint(b.ip, b.port));
    if (tuple) for (const match of index.get(tuple.key) || []) matches.add(match.direction);
  }
  if (matches.size !== 1) return 'Unknown';
  return matches.has('original') ? 'A → B' : 'B → A';
}

function hasNetns(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function scopedFlow(tuple: string, netns: number) {
  return JSON.stringify([tuple, netns]);
}

export function knownInternalFlows(sockets: readonly Row[], conntrack: readonly Row[], pods: readonly Row[], hostNetns: readonly (readonly [string, number])[]) {
  const capturedFlows = new Map<string, string>();
  const listeners = new Set<string>();
  const hostNamespaces = new Set(hostNetns.map(ns => JSON.stringify(ns)));
  const hostAddresses = new Set<string>();
  const podAddresses = new Set<string>();
  // A reused Pod IP cannot identify which namespace owns a host-observed flow.
  const nodePodNamespaces = new Map<string, number | null>();
  for (const pod of pods) {
    const ip = canonicalIp(pod.pod_ip);
    if (!ip) continue;
    podAddresses.add(ip);
    if (!hasNetns(pod.netns_inum)) continue;
    const key = JSON.stringify([pod.node_id, ip]);
    const known = nodePodNamespaces.get(key);
    nodePodNamespaces.set(key, known === undefined || known === pod.netns_inum ? pod.netns_inum : null);
  }
  for (const row of sockets) {
    const ns = row.netns_inum;
    if (!hasNetns(ns)) continue;
    const protocol = String(row.protocol).toLowerCase();
    const local = connectedEndpoint(row.src_ip, row.src_port);
    if (local && hostNamespaces.has(JSON.stringify([row.node_id, ns]))) {
      hostAddresses.add(JSON.stringify([row.node_id, ns, canonicalIp(row.src_ip)]));
    }
    if (protocol === 'tcp' && String(row.state).toUpperCase() === 'LISTEN') {
      const bindIp = canonicalIp(row.src_ip);
      if (bindIp && typeof row.src_port === 'number') {
        listeners.add(JSON.stringify([row.node_id, ns, protocol, endpoint(bindIp, row.src_port)]));
      }
      continue;
    }
    const pair = flowKeys(row.node_id, protocol, local, connectedEndpoint(row.dst_ip, row.dst_port));
    if (pair) capturedFlows.set(scopedFlow(pair.key, ns), scopedFlow(pair.reverse, ns));
  }

  const flows = new Set<string>();
  for (const [key, reverse] of capturedFlows) {
    if (capturedFlows.has(reverse)) flows.add(key);
  }
  for (const row of conntrack) {
    const status = Number(row.status_bits);
    const ns = row.netns_inum;
    if (!(status & seenReply) || !hasNetns(ns)) continue;
    const protocol = String(row.protocol).toLowerCase();
    const originalTarget = connectedEndpoint(row.orig_dst_ip, row.orig_dst_port);
    const replyIp = canonicalIp(row.reply_src_ip);
    const replySource = connectedEndpoint(row.reply_src_ip, row.reply_src_port);
    if (!originalTarget || !replyIp || !replySource) continue;
    const translated = destinationNat(row);
    if (!translated && originalTarget !== replySource) continue;
    const reachesPod = translated && podAddresses.has(replyIp);
    const wildcard = endpoint(replyIp.includes(':') ? '::' : '0.0.0.0', row.reply_src_port);
    const reachesListener = listeners.has(JSON.stringify([row.node_id, ns, protocol, replySource])) ||
      (hostAddresses.has(JSON.stringify([row.node_id, ns, replyIp])) &&
        listeners.has(JSON.stringify([row.node_id, ns, protocol, wildcard])));
    const { original, reply } = conntrackTuples(row);
    // NAT can rewrite both endpoints, so the two local sockets need not be exact reverses.
    if (translated && original && reply) {
      const clientSocket = scopedFlow(original.key, ns);
      const serverSocket = scopedFlow(reply.key, ns);
      if (capturedFlows.has(clientSocket) && capturedFlows.has(serverSocket)) {
        flows.add(clientSocket);
        flows.add(serverSocket);
      }
    }
    const initiator = canonicalIp(row.orig_src_ip);
    if (original && (reachesPod || reachesListener)) {
      flows.add(scopedFlow(original.key, ns));
      // A host conntrack record can also describe the initiating Pod's socket.
      if (hostNamespaces.has(JSON.stringify([row.node_id, ns]))) {
        const sourceNs = nodePodNamespaces.get(JSON.stringify([row.node_id, initiator]));
        if (sourceNs != null) flows.add(scopedFlow(original.key, sourceNs));
      }
    }
    // For a direct Pod flow, require a matching host-local endpoint before treating its reply peer as internal.
    if (!translated && original && reply && reply.key === original.reverse &&
        hostAddresses.has(JSON.stringify([row.node_id, ns, initiator]))) {
      const destinationNs = nodePodNamespaces.get(JSON.stringify([row.node_id, replyIp]));
      if (destinationNs != null) flows.add(scopedFlow(reply.key, destinationNs));
    }
  }
  return flows;
}

export function socketScope(row: Row, addresses: ReadonlySet<string>, internal?: InternalSocketEvidence, ip = canonicalIp(row.dst_ip)) {
  if (!ip || !hasAddress(ip)) return 'unknown';
  if (ip === '::1' || ip.startsWith('127.')) return 'loop';
  if (addresses.has(ip)) return 'cluster';
  if (internal && typeof row.node_id === 'string' && typeof row.protocol === 'string' && typeof row.dst_port === 'number') {
    if (internal.services.has(serviceKey(row.node_id, row.protocol, ip, row.dst_port))) return 'cluster';
    const pair = flowKeys(row.node_id, row.protocol.toLowerCase(), connectedEndpoint(row.src_ip, row.src_port), connectedEndpoint(ip, row.dst_port));
    if (pair && hasNetns(row.netns_inum) && internal.flows.has(scopedFlow(pair.key, row.netns_inum))) return 'cluster';
  }
  return 'external_candidate';
}
export function externalConntrack(row: Row, addresses: ReadonlySet<string>, internal: InternalSocketEvidence) {
  const { original } = conntrackTuples(row);
  if (original && hasNetns(row.netns_inum) && internal.flows.has(scopedFlow(original.key, row.netns_inum))) return false;
  const translated = destinationNat(row);
  return socketScope({
    node_id: row.node_id, netns_inum: row.netns_inum, protocol: row.protocol, src_ip: row.orig_src_ip, src_port: row.orig_src_port,
    dst_ip: translated ? row.reply_src_ip : row.orig_dst_ip,
    dst_port: translated ? row.reply_src_port : row.orig_dst_port,
  }, addresses, internal) === 'external_candidate';
}
export function apiUrl(collection: string, params: RouteParams = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value != null && value !== '') query.set(key, String(value));
  return '/api/v1/v13/' + collection + '?' + query;
}
export function useNetworkRead<T>(url?: string) {
  const [state, setState] = useState<{ url: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const ctl = new AbortController();
    fetch(url, { signal: ctl.signal }).then(async res => {
      const body = await res.json();
      if (!res.ok) throw new Error(body.error?.message || String(res.status));
      if (!ctl.signal.aborted) setState({ url, data: body.data });
    }).catch(e => { if (!ctl.signal.aborted) setState({ url, error: String(e) }); });
    return () => ctl.abort();
  }, [url]);
  return state?.url === url ? state : undefined;
}
