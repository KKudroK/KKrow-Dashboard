import { useEffect, useState } from 'react';
import { href } from './ui';
import type { RouteParams, UrlParams } from './routeTypes';

export type Row = Record<string, unknown>;
export type Field = readonly [label: string, key: string];
export type Table = { title: string; detail: string; id: string; columns: readonly Field[]; fields: readonly Field[] };
export const tables = {
  sockets: { title: 'Socket Records', detail: 'Socket Detail', id: 'sock_addr',
    columns: [['로컬 주소', 'local'], ['상대 주소', 'peer'], ['프로토콜', 'protocol'], ['상태', 'state']],
    fields: [['프로토콜', 'protocol'], ['로컬 주소', 'local'], ['상대 주소', 'peer'], ['상태', 'state'], ['네트워크 네임스페이스', 'netns_inum'], ['소유 프로세스 / FD', 'owner']] },
  queues: { title: 'TCP Queues', detail: 'Queue Detail', id: 'sock_addr',
    columns: [['소켓', 'sock_addr'], ['소유 프로세스 / FD', 'owner'], ['수신 미열람', 'unread'], ['미송신', 'unsent'], ['ACK 미수신', 'unacked']],
    fields: [['소유 프로세스 / FD', 'owner'], ['수신 미열람', 'unread'], ['미송신', 'unsent'], ['ACK 미수신', 'unacked'], ['다음 수신 시퀀스', 'rcv_nxt'], ['읽은 시퀀스', 'copied_seq'], ['다음 송신 시퀀스', 'snd_nxt'], ['미확인 송신 시퀀스', 'snd_una'], ['송신 바이트', 'bytes_sent'], ['수신 바이트', 'bytes_received']] },
  conntrack: { title: 'Conntrack', detail: 'Conntrack Detail', id: 'ct_addr',
    columns: [['원본 출발지', 'origSrc'], ['원본 목적지', 'origDst'], ['응답 출발지', 'replySrc'], ['프로토콜', 'protocol']],
    fields: [['커널 주소', 'ct_addr'], ['원본 출발지', 'origSrc'], ['원본 목적지', 'origDst'], ['응답 출발지', 'replySrc'], ['응답 목적지', 'replyDst'], ['주소 변환', 'translated'], ['Zone', 'zone_id'], ['상태 비트', 'status_bits']] },
  arp: { title: 'ARP Neighbors', detail: 'Neighbor Detail', id: 'neigh_addr',
    columns: [['IP 주소', 'ip_addr'], ['MAC 주소', 'mac_addr'], ['인터페이스', 'dev_name'], ['상태', 'state']],
    fields: [['이웃 주소', 'neigh_addr'], ['IP 주소', 'ip_addr'], ['MAC 주소', 'mac_addr'], ['인터페이스', 'dev_name'], ['주소 계열', 'family'], ['상태', 'state'], ['네트워크 네임스페이스', 'netns_inum']] },
  sessions: { title: 'HTTP & TLS Sessions', detail: 'Session Detail', id: 'session_id',
    columns: [['프로토콜', 'protocol'], ['호스트 / 상대', 'host'], ['메서드 / 상태', 'methodStatus'], ['프로세스', 'comm']],
    fields: [['수집 노드', 'node_id'], ['복원 출처', 'source_kind'], ['관측 상태', 'temporal_state'], ['소유 프로세스', 'comm'], ['PID', 'host_pid'], ['Pod', 'pod_name'], ['로컬 주소', 'local_endpoint'], ['상대 주소', 'remote_endpoint'], ['호스트', 'host_header'], ['경로', 'path_or_uri'], ['응답 코드', 'status_code'], ['TLS SNI', 'tls_sni'], ['암호군', 'tls_cipher'], ['바이트', 'byte_length']] },
  unix: { title: 'Unix & CRI', detail: 'Unix Socket Detail', id: 'sock_addr',
    columns: [['Unix 경로', 'unix_path'], ['소켓 주소', 'sock_addr'], ['소유 프로세스 / FD', 'owner'], ['상태', 'state']],
    fields: [['Unix 경로', 'unix_path'], ['상대 소켓 주소', 'peer_sk_addr'], ['상태', 'state'], ['네트워크 네임스페이스', 'netns_inum'], ['소유 프로세스 / FD', 'owner']] },
  calls: { title: 'Unix & CRI', detail: 'Call Detail', id: 'session_id',
    columns: [['메서드', 'method'], ['프로세스', 'comm'], ['복원 출처', 'source_kind'], ['상태', 'temporal_state']],
    fields: [['메서드', 'method'], ['대상', 'path_or_uri'], ['출처', 'source_kind'], ['프로토콜', 'protocol'], ['상태', 'temporal_state'], ['응답 코드', 'status_code'], ['PID', 'host_pid'], ['FD', 'fd'], ['소켓 주소', 'sock_addr']] },
  diff: { title: 'Pod Diff', detail: 'Difference Detail', id: 'diff_id',
    columns: [['워크로드', 'workload_stem'], ['기준 Pod', 'baseline'], ['비교 Pod', 'candidate'], ['유형', 'diff_category']],
    fields: [['워크로드', 'workload_stem'], ['기준 Pod', 'baseline'], ['기준 노드', 'baseline_node_id'], ['비교 Pod', 'candidate'], ['비교 노드', 'candidate_node_id'], ['차이 유형', 'diff_category'], ['심각도', 'severity'], ['관측 내용', 'summary']] },
  relations: { title: 'Pod 통신 관계', detail: '관계 상세', id: 'relation_id',
    columns: [['출발지', 'src_endpoint'], ['목적지', 'dst_endpoint'], ['관계', 'relation_kind'], ['근거 수준', 'tier']],
    fields: [['출발 Pod', 'src_pod_name'], ['출발 노드', 'src_node_id'], ['출발 주소', 'src_endpoint'], ['도착 Pod', 'dst_pod_name'], ['도착 노드', 'dst_node_id'], ['도착 주소', 'dst_endpoint'], ['서비스 IP', 'service_vip'], ['관계 유형', 'relation_kind'], ['신뢰도', 'confidence']] },
  references: { title: '소켓 본체 미복원 참조', detail: '소켓 참조 상세', id: 'sk_addr',
    columns: [['FD가 가리키는 주소', 'sk_addr'], ['노드', 'node_id'], ['FD 참조', 'reference_count']],
    fields: [['노드', 'node_id'], ['소켓 주소', 'sk_addr'], ['FD 참조', 'reference_count'], ['소유 프로세스 / FD', 'owner']] },
} as const satisfies Record<string, Table>;

export const shown = (value: unknown) => value == null || value === '' ? '—' : typeof value === 'boolean' ? value ? '예' : '아니요' : String(value);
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
export const bytes = (value?: number) => value == null ? '—' : value.toLocaleString('ko-KR') + ' B';
export function socketOwnerLabels(row: Row): string[] {
  const owners = Array.isArray(row.owners) ? row.owners : [];
  return owners.map(owner => [owner.comm || '이름 미확인', 'PID ' + shown(owner.host_pid), 'FD ' + shown(owner.fd)].join(' / '));
}

export function field(row: Row, key: string) {
  if (key === 'unread' || key === 'unsent' || key === 'unacked') return bytes(queueBytes(row, key));
  const addressFields: Record<string, string> = { local: 'src', peer: 'dst', origSrc: 'orig_src', origDst: 'orig_dst', replySrc: 'reply_src', replyDst: 'reply_dst' };
  const prefix = addressFields[key];
  if (prefix) return endpoint(row[prefix + '_ip'], row[prefix + '_port']);
  if (key === 'owner') return shown(socketOwnerLabels(row).join(', '));
  if (key === 'unix_path') return shown(row.unix_path || '경로 기록 없음');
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
export const evidenceSectionsV13 = { sockets: 'socket', arp: 'arp', sessions: 'session', unix: 'control_socket' } as const;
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
    (row.dst_port == null ? port == null : String(row.dst_port) === port);
}
export const isTcp = (r: Row) => String(r.protocol).toLowerCase() === 'tcp';
export const isUnix = (r: Row) => r.family === 'AF_UNIX' || String(r.protocol).toLowerCase() === 'unix';
export const separateSocketGroups = [['unix', 'Unix 소켓'], ['netlink', 'Netlink 소켓'], ['tcp_listen', 'TCP 수신 대기'], ['no_peer', '기타 소켓']] as const;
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
export const scopeOptions = [['cluster', '클러스터 내부', 'blue'], ['external_candidate', '외부 후보', 'amber'], ['loop', '루프백', 'purple'], ['unknown', '미확인', 'gray']] as const;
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
    const parts = /^(.+):(\d{1,5})$/.exec(service_vip);
    if (!parts) continue;
    const host = parts[1];
    const ip = canonicalIp(host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host);
    const port = Number(parts[2]);
    if (ip && hasAddress(ip) && port > 0 && port <= 65535) services.add(serviceKey(src_node_id, protocol, ip, port));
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

export function knownInternalFlows(sockets: readonly Row[], conntrack: readonly Row[], podAddresses: ReadonlySet<string>) {
  const capturedFlows = new Map<string, string>();
  const listeners = new Set<string>();
  for (const row of sockets) {
    const protocol = String(row.protocol).toLowerCase();
    const local = connectedEndpoint(row.src_ip, row.src_port);
    if (protocol === 'tcp' && String(row.state).toUpperCase() === 'LISTEN') {
      if (local && typeof row.netns_inum === 'number') listeners.add(JSON.stringify([row.node_id, row.netns_inum, protocol, local]));
      continue;
    }
    const pair = flowKeys(row.node_id, protocol, local, connectedEndpoint(row.dst_ip, row.dst_port));
    if (pair) capturedFlows.set(pair.key, pair.reverse);
  }

  const flows = new Set<string>();
  for (const [key, reverse] of capturedFlows) {
    if (capturedFlows.has(reverse)) flows.add(key);
  }
  for (const row of conntrack) {
    const status = Number(row.status_bits);
    if (!(status & seenReply)) continue;
    const protocol = String(row.protocol).toLowerCase();
    const originalTarget = connectedEndpoint(row.orig_dst_ip, row.orig_dst_port);
    const replySource = connectedEndpoint(row.reply_src_ip, row.reply_src_port);
    if (!originalTarget || !replySource) continue;
    const translated = (status & dstNat) === dstNat && originalTarget !== replySource;
    if (!translated && originalTarget !== replySource) continue;
    const pod = canonicalIp(row.reply_src_ip);
    const reachesPod = translated && !!pod && podAddresses.has(pod);
    const reachesListener = typeof row.netns_inum === 'number' && listeners.has(JSON.stringify([row.node_id, row.netns_inum, protocol, replySource]));
    if (!reachesPod && !reachesListener) continue;
    const pair = flowKeys(row.node_id, protocol, connectedEndpoint(row.orig_src_ip, row.orig_src_port), originalTarget);
    if (pair) flows.add(pair.key);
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
    if (pair && internal.flows.has(pair.key)) return 'cluster';
  }
  return 'external_candidate';
}
export function externalConntrack(row: Row, addresses: ReadonlySet<string>) {
  const translated = (Number(row.status_bits) & dstNat) === dstNat && row.orig_dst_ip && row.reply_src_ip && row.orig_dst_ip !== row.reply_src_ip;
  return socketScope({dst_ip: translated ? row.reply_src_ip : row.orig_dst_ip}, addresses) === 'external_candidate';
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
