import type { DemoScope } from './data';

export interface DemoNetworkSocket {
  id: string;
  local: string;
  peer: string;
  scope: DemoScope;
  pod: string;
  state: string;
  number?: number;
  namespace?: string;
  nat?: string;
  pid?: number | null;
  process?: string;
  fd?: number;
  address?: string;
  conntrack?: string;
  netns?: string;
  rx?: number;
  tx?: number;
  unacked?: number;
}

type LabSocket = DemoNetworkSocket & {
  number: number;
  namespace: string;
  rx: number;
  tx: number;
  unacked: number;
};

type SocketFixture = [
  number: number, local: string, peer: string, scope: DemoScope, pod?: string,
  fields?: Pick<DemoNetworkSocket, 'pid' | 'process' | 'fd' | 'address' | 'conntrack' | 'netns'>
];

// Frontend demo records for the memory-net-lab frames. Capture totals and
// visible example records are separate because the design shows excerpts.
const labNamespace = 'rrudrok-api';
const service = '10.43.0.1:443';
export const peerNames = new Map([
  [service, 'kubernetes.default.svc'],
  ['10.42.0.85:33484', 'retained'],
  ['10.42.0.85:33482', 'retained'],
  ['10.42.0.84:41746', 'natural'],
  ['10.42.0.83:49452', 'copied'],
  ['10.42.0.82:42414', 'coredns-7cfb7bc9c7-kpjqb']
]);

function socket([number, local, peer, scope, pod = 'UNKNOWN', fields = {}]: SocketFixture): LabSocket {
  return {
    number, id: 'LAB-NET-' + number, local, peer, scope, pod,
    namespace: pod === 'UNKNOWN' ? '' : pod.startsWith('coredns-') ? 'kube-system' : labNamespace,
    nat: peer === service ? '10.0.2.15:6443' : undefined,
    state: 'ESTABLISHED', rx: 0, tx: 0, unacked: 0, ...fields
  };
}

const retained = { pid: 3174, process: 'fixture', netns: '4026532248' };
const socketFixtures: SocketFixture[] = [
  [2, '10.42.0.85:33482', service, 'cluster', 'retained', { ...retained, fd: 6, address: '0xffff8888c5814a00', conntrack: 'CT #56' }],
  [1, '10.42.0.85:33484', service, 'cluster', 'retained', { ...retained, fd: 7, address: '0xffff8888c5f58000', conntrack: 'CT #78' }],
  [3, '127.0.0.1:39913', '127.0.0.1:43922', 'loop', 'retained', { ...retained, fd: 10 }],
  [7, '127.0.0.1:43922', '127.0.0.1:39913', 'loop', 'retained', { ...retained, fd: 9 }],
  [4, '10.42.0.83:49452', service, 'cluster', 'copied', { pid: 3208, fd: 6, conntrack: 'CT #62' }],
  [5, '10.42.0.84:41746', service, 'cluster', 'natural', { pid: 3214, fd: 6, conntrack: 'CT #94' }],
  [36, '10.42.0.82:42414', service, 'cluster', 'coredns-7cfb7bc9c7-kpjqb', { conntrack: 'CT #24' }],
  ...([
    [9, '10.0.2.15:52424', '10.0.2.15:6443'],
    [10, '10.0.2.15:6443', '10.0.2.15:52424'],
    [22, '10.0.2.15:22', '10.0.2.2:62397']
  ] as const).map(([id, local, peer]): SocketFixture => [id, local, peer, 'external', 'UNKNOWN', { netns: '4026531840' }]),
  ...[
    [13, 50516], [17, 50504], [25, 50526], [27, 50490], [30, 45692],
    [33, 50692], [38, 50514], [41, 50506], [42, 45676]
  ].map(([id, port]): SocketFixture => [id, '127.0.0.1:' + port, '127.0.0.1:6444', 'loop']),
  ...[[11, 41356], [19, 41368], [21, 41348], [23, 47224]]
    .map(([id, port]): SocketFixture => [id, '127.0.0.1:' + port, '127.0.0.1:6443', 'loop']),
  ...([
    [12, '10.42.0.82:42414'], [14, '10.42.0.85:33484'],
    [15, '10.42.0.84:41746'], [29, '10.42.0.85:33482'], [39, '10.42.0.83:49452']
  ] as const).map(([id, peer]): SocketFixture => [id, '10.0.2.15:6443', peer, 'cluster']),
  ...[[8, 41368], [20, 41348], [37, 47224], [40, 41356]]
    .map(([id, port]): SocketFixture => [id, '127.0.0.1:6443', '127.0.0.1:' + port, 'loop']),
  ...[
    [16, 50506], [18, 50692], [24, 45676],
    [26, 45692], [28, 50490], [31, 50516], [32, 50504], [34, 50526],
    [35, 50514]
  ].map(([id, port]): SocketFixture => [id, '127.0.0.1:6444', '127.0.0.1:' + port, 'loop'])
];
export const labSockets = socketFixtures.map(socket);

export const socketSamples = labSockets.slice(0, 2);
export const timeWaitSamples = ([
  [1, '127.0.0.1:45484', '0xffff8888c17b2000'],
  [2, '127.0.0.1:33500', '0xffff8888c17b2108']
] as const).map(([number, local, address]): DemoNetworkSocket => ({
  id: 'TW-EX-' + number, number, local, peer: '127.0.0.1:8080', state: 'TIME_WAIT',
  scope: 'loop', pod: 'UNKNOWN', netns: '4026532252', address
}));

export const captureTotals = {
  tcp: 61, timeWait: 103, conntrack: 134, arp: 20, reachable: 9, stale: 7, permanent: 4,
  sessions: 25, https: 15, http: 5, wire: 5, withAddress: 6, memoryOnly: 19,
  controlConnections: 17
};

export const arpSamples = ([
  [1, '10.42.0.82', '06:35:3d:c2:05:ae', 'eth0', 'STALE'],
  [3, '10.42.0.1', 'de:a3:53:a2:14:35', 'eth0', 'REACHABLE'],
  [2, '224.0.0.22', '01:00:5e:00:00:16', 'cni0', 'PERMANENT'],
  [11, '10.0.2.2', '52:55:0a:00:02:02', 'enp0s2', 'REACHABLE']
] as const).map(([number, name, mac, device, state], index) => ({ id: 'LAB-ARP-' + (index + 1), number, name, mac, device, state }));

interface SessionSample {
  id: string;
  name: string;
  source: string;
  protocol: string;
  bytes: number;
  record: string;
  host?: string;
  runtime?: string;
  socket?: LabSocket;
  pid?: number;
  process?: string;
  method?: string;
}

export const sessionSamples: SessionSample[] = [
  { id: 'LAB-SESS-8', name: 'retained', source: 'go_http_client', protocol: 'HTTPS', bytes: 96,
    record: 'sess:8:go_http_client', host: peerNames.get(service), runtime: 'http_persist_conn', socket: socketSamples[0] },
  { id: 'LAB-SESS-2', name: 'copied', source: 'core_rw_buffer', protocol: 'HTTP', bytes: 1357,
    record: 'sess:3:core', pid: 3208, process: 'fixture', host: peerNames.get(service), method: 'GET' },
  { id: 'LAB-SESS-3', name: 'natural', source: 'core_rw_buffer', protocol: 'wire_payload', bytes: 512,
    record: 'sess:5:core', pid: 3214, process: 'fixture' }
];

interface CallSample {
  id: string;
  name: string;
  state: 'complete' | 'partial';
  path: string;
  stream: number;
  grpc: number;
  fragments: number;
  pod?: string;
  title?: string;
  exit?: number;
}

export const callSamples = ([
  { id: 'LAB-CRI-1', name: 'Status' },
  { id: 'LAB-CRI-2', name: 'Version' },
  { id: 'LAB-CRI-3', name: 'Unidentified', title: 'Partial stream', state: 'partial',
    path: '/run/k3s/containerd/containerd.sock', fragments: 4 },
  { id: 'LAB-CRI-4', name: 'Exec', pod: 'rrudrok-control/worker' },
  { id: 'LAB-CRI-5', name: 'ExecSync', exit: 7, pod: 'rrudrok-control/worker' },
  { id: 'LAB-CRI-6', name: 'ExecSync', exit: 0, pod: 'rrudrok-control/worker' }
] satisfies (Pick<CallSample, 'id' | 'name'> & Partial<CallSample>)[]).map((call): CallSample => ({
  state: 'complete', path: '/scenario/control.sock', stream: 1, grpc: 0, fragments: 2, ...call
}));

export const diffSamples = [
  { id: 'LAB-DIFF-1', name: 'natural', baseline: 11, compared: 0 },
  { id: 'LAB-DIFF-2', name: 'copied', baseline: 11, compared: 1, tlsChainCount: 1 }
];
