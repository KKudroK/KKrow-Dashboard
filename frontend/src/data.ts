export type DemoProcess = { pid: number; name: string; runtime: string; kind: string };
export type DemoContainer = { name: string; processes: DemoProcess[] };
export type DemoPod = { name: string; uidLabel: string; containers: DemoContainer[] };
export type DemoContext = { pod: DemoPod; container: DemoContainer; process: DemoProcess };

export const pods: DemoPod[] = [
  { name: 'checkout-api-7c9d', uidLabel: 'c920…8d44', containers: [
    { name: 'checkout-api', processes: [
      { pid: 18420, name: 'checkoutd', runtime: 'Go 1.26.8', kind: 'Go' },
      { pid: 18401, name: 'tini', runtime: '', kind: 'PodDump 분석 대상 미연결' }
    ] },
    { name: 'istio-proxy', processes: [{ pid: 18436, name: 'envoy', runtime: 'C++', kind: 'C++' }] }
  ] },
  { name: 'payment-worker-64fb', uidLabel: '534c…8021', containers: [
    { name: 'payment-worker', processes: [
      { pid: 21102, name: 'paymentd', runtime: 'Go 1.26.8', kind: 'Go' },
      { pid: 21090, name: 'tini', runtime: '', kind: 'PodDump 분석 대상 미연결' }
    ] }
  ] },
  { name: 'inventory-svc-8a2c', uidLabel: 'a53b…0ef1', containers: [
    { name: 'inventory-svc', processes: [{ pid: 23611, name: 'inventoryd', runtime: 'Go 1.26.8', kind: 'Go' }] }
  ] }
];
export const contexts: DemoContext[] = pods.flatMap(pod => pod.containers.flatMap(container =>
  container.processes.map(process => ({ pod, container, process }))
));
const previousDemoPids = new Map([['18453', '18436'], ['19250', '21102'], ['19218', '21090'], ['20312', '23611']]);
export function contextFor(pid?: number | string | null): DemoContext | undefined {
  const value = String(pid);
  const current = previousDemoPids.get(value) ?? value;
  return contexts.find(ctx => String(ctx.process.pid) === current);
}

export type DemoBlockId = 'B0' | 'B1' | 'B2' | 'B3';
export type DemoBlock = {
  id: DemoBlockId;
  address: string;
  endAddress?: string;
  label: string;
  asm: string[];
  next: string;
  goid?: number;
  call?: string;
  tone?: string;
  pseudo: string;
};

export const blocks: DemoBlock[] = [
  {
    id: 'B0', address: '0x47a120', endAddress: '0x47a12f', label: 'Entry block',
    asm: ['TESTQ   AX, AX', 'JE      0x47a150'], next: 'B1, B2', goid: 27,
    pseudo: 'if arg0 == 0 { goto loc_47a150 }'
  },
  {
    id: 'B1', address: '0x47a130', endAddress: '0x47a14f', label: 'Send block',
    asm: ['MOVQ    0x18(SP), AX', 'CALL    main.sendRequest'], next: 'B3', call: 'main.sendRequest',
    pseudo: 'rax = main.sendRequest(arg_18)\ngoto loc_47a170'
  },
  {
    id: 'B2', address: '0x47a150', endAddress: '0x47a16f', label: 'Error block', tone: 'amber',
    asm: ['MOVQ    $0x01, CX', 'CALL    main.recordError'], next: 'B3', call: 'main.recordError',
    pseudo: 'rax = main.recordError(rax, rbx, 1)\ngoto loc_47a170'
  },
  {
    id: 'B3', address: '0x47a170', label: 'Return block',
    asm: ['RET'], next: 'Function return', pseudo: 'return rax'
  }
];
export type DemoFunction = { name: string; address: string; text: string[] };

export const functions: DemoFunction[] = [
  {
    name: 'main.handleCheckout',
    address: '0x47a120',
    text: [
      'func main.handleCheckout(arg0 uintptr) {',
      '    // locals: arg_18',
      '    if arg0 == 0 { goto loc_47a150 }',
      '    rax = main.sendRequest(arg_18)',
      '    goto loc_47a170',
      'loc_47a150:',
      '    rax = main.recordError(rax, rbx, 1)',
      '    goto loc_47a170',
      'loc_47a170:',
      '    return rax',
      '}'
    ]
  },
  {
    name: 'main.sendRequest',
    address: '0x47a1a0',
    text: ['func main.sendRequest(arg0 uintptr) {', '    return arg0 + 1', '}']
  },
  {
    name: 'main.recordError',
    address: '0x47a1c0',
    text: ['func main.recordError(arg0 uintptr, arg1 uintptr, arg2 uintptr) {', '    return -arg2', '}']
  }
];

export type DemoScope = 'cluster' | 'external' | 'loop' | 'unknown';
export type DemoSocket = {
  id: string;
  ip: string;
  port: number;
  scope: DemoScope;
  pid: number | null;
  pod: string;
  peer: string;
  local: string;
  state: string;
  rx: number;
  tx: number;
};

export const scopes: { id: DemoScope; label: string; color: string }[] = [
  { id: 'cluster', label: 'In-cluster', color: 'blue' },
  { id: 'external', label: 'External candidate', color: 'amber' },
  { id: 'loop', label: 'Loopback', color: 'purple' },
  { id: 'unknown', label: 'Unknown', color: 'gray' }
];
// Deterministic local socket fixtures. Each row represents one observed socket.
type SocketGroup = [ip: string, port: number, scope: DemoScope, pids: (number | null)[]];
const groups: SocketGroup[] = [
  ['10.43.0.1', 443, 'cluster', [18420,18420,18436,21102,23611]],
  ['10.42.0.84', 8080, 'cluster', [18420,21102]],
  ['10.42.0.85', 9090, 'cluster', [23611,18436,21102]],
  ['10.0.2.2', 62397, 'external', [18420]],
  ['1.1.1.1', 443, 'external', [18420,21102]],
  ['127.0.0.1', 6444, 'loop', Array<null>(9).fill(null)],
  ['127.0.0.1', 6443, 'loop', Array<null>(4).fill(null)],
  ...[39913,41348,41356,41368,43922,45676,45692,47224,50490,50504,50506,50514,50516,50526,50692]
    .map<SocketGroup>(port => ['127.0.0.1', port, 'loop', [null]])
];
export const sockets: DemoSocket[] = groups.flatMap(([ip, port, scope, pids]) => pids.map(pid => ({ ip, port, scope, pid })))
  .map((s, i) => ({ ...s, id: 'NET-' + String(i + 1).padStart(3,'0'), pod: contextFor(s.pid)?.pod.name || 'UNKNOWN',
    peer: s.ip + ':' + s.port, local: (s.scope === 'loop' ? '127.0.0.1' : '10.42.0.' + (82 + Math.max(0,pods.findIndex(p => p.name === contextFor(s.pid)?.pod.name)))) + ':' + (40100+i),
    state: 'ESTABLISHED', rx: i % 5 === 0 ? 128 : 0, tx: i % 7 === 0 ? 64 : 0 }));

export type DemoEvidence = {
  id: string;
  tab: 'arp' | 'sessions' | 'unix' | 'diff' | 'files';
  name: string;
  type: string;
  pod: string;
  pid?: number;
  detail: string;
  source: string;
};

export const otherEvidence: DemoEvidence[] = [
  { id: 'ARP-001', tab: 'arp', name: '10.42.0.84', type: 'ARP neighbor', pod: 'UNKNOWN', detail: 'eth0 / 02:42:0a:2a:00:54 / REACHABLE', source: 'neighbour' },
  { id: 'TLS-001', tab: 'sessions', name: 'one.one.one.one', type: 'TLS SNI', pod: pods[0].name, pid: 18420, detail: 'TLS server name retained in checkoutd memory', source: 'TLS ClientHello / ServerName' },
  { id: 'HTTP-002', tab: 'sessions', name: 'one.one.one.one', type: 'HTTP Host', pod: pods[1].name, pid: 21102, detail: 'Host field recovered from a paymentd request object', source: 'http.Request.Host' },
  { id: 'URL-003', tab: 'sessions', name: 'one.one.one.one/status', type: 'HTTP URL', pod: pods[1].name, pid: 21102, detail: 'Path retained in the HTTP request buffer', source: 'http.Request.URL' },
  { id: 'UNIX-001', tab: 'unix', name: '/run/checkout/worker.sock', type: 'Unix socket', pod: pods[0].name, pid: 18420, detail: 'AF_UNIX / SOCK_STREAM', source: 'unix_sock' },
  { id: 'DIFF-001', tab: 'diff', name: 'checkout-api ↔ payment-worker', type: 'Pod comparison', pod: pods[0].name, detail: 'The same domain appears in both pods, in TLS SNI and HTTP Host evidence', source: 'TLS-001 / HTTP-002' },
  { id: 'FILE-001', tab: 'files', name: '/usr/local/bin/checkoutd', type: 'ELF executable', pod: pods[0].name, pid: 18420, detail: 'Executable mapping in the checkout-api container', source: 'ELF mapping / captured bytes' },
  { id: 'FILE-002', tab: 'files', name: '/usr/lib/libpricing.so', type: 'Shared library', pod: pods[1].name, pid: 21102, detail: 'Shared library mapping in the payment-worker container', source: 'ELF mapping / captured bytes' }
];

export type DemoIndicator = {
  id: 'domain' | 'ip';
  type: 'DOMAIN' | 'IP';
  value: string;
  note: string;
  result: string;
  hits?: number;
  eligible: boolean;
  refs: string[];
};

const indicatorSocket = sockets.find(socket => socket.ip === '1.1.1.1');
if (!indicatorSocket) throw new Error('Missing demo socket for the IP indicator.');

export const indicators: DemoIndicator[] = [
  { id: 'domain', type: 'DOMAIN', value: 'one.one.one.one', note: 'TLS SNI / HTTP Host', result: 'No detections', hits: 0, eligible: true, refs: ['TLS-001', 'HTTP-002', 'URL-003'] },
  { id: 'ip', type: 'IP', value: '1.1.1.1', note: 'TCP socket / conntrack', result: 'No detections', hits: 0, eligible: true, refs: [indicatorSocket.id] }
];

export function evidenceById(id?: string): DemoEvidence | DemoSocket | undefined {
  return otherEvidence.find(row => row.id === id) || sockets.find(row => row.id === id);
}

