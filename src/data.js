export const pods = [
  { name: 'checkout-api-7c9d', uid: 'c920d113-8e7e-4fd5-b921-211304fd8d44', containers: [
    { name: 'checkout-api', processes: [
      { pid: 18420, name: 'checkoutd', runtime: 'Go 1.26.8', kind: 'Go' },
      { pid: 18401, name: 'tini', runtime: '커널 전용', kind: '커널 전용' }
    ] },
    { name: 'istio-proxy', processes: [{ pid: 18453, name: 'envoy', runtime: 'Native', kind: 'Native' }] }
  ] },
  { name: 'payment-worker-64fb', uid: '9c66b840-c579-4c1d-8149-17cd39cfe639', containers: [
    { name: 'payment-worker', processes: [
      { pid: 19250, name: 'paymentd', runtime: 'Go 1.26.8', kind: 'Go' },
      { pid: 19218, name: 'tini', runtime: '커널 전용', kind: '커널 전용' }
    ] }
  ] },
  { name: 'inventory-svc-8a2c', uid: 'f82c10a1-3fa4-4931-8a55-783187e92cc6', containers: [
    { name: 'inventory-svc', processes: [{ pid: 20312, name: 'inventoryd', runtime: 'Rust', kind: 'Rust' }] }
  ] }
];
export const contexts = pods.flatMap(pod => pod.containers.flatMap(container =>
  container.processes.map(process => ({ pod, container, process }))
));
export function contextFor(pid) {
  return contexts.find(ctx => String(ctx.process.pid) === String(pid));
}

export const blocks = [
  { id: 'B0', address: '0x47a120', asm: ['TESTQ  AX, AX', 'JE     0x47a150'], next: 'B1, B2', call: '없음', pseudo: 'if arg0 == 0 { goto error }', label: '진입 블록' },
  { id: 'B1', address: '0x47a130', asm: ['MOVQ   0x10(SP), AX', 'CALL   main.sendRequest'], next: 'B3', call: 'main.sendRequest', pseudo: 'result = sendRequest(req)', label: '전송 블록' },
  { id: 'B2', address: '0x47a150', asm: ['MOVQ   $0x01, CX', 'CALL   main.recordError'], next: 'B3', call: 'main.recordError', pseudo: 'recordError(1)', label: '오류 블록' },
  { id: 'B3', address: '0x47a170', asm: ['RET'], next: '없음', call: '없음', pseudo: 'return result', label: '반환 블록' }
];
export const functions = [
  { name: 'main.handleCheckout', address: '0x47a120', text: ['func handleCheckout(req *Request) error {','    if req == nil {','        recordError(1)','        return ErrInvalid','    }','    return sendRequest(req)','}'] },
  { name: 'main.sendRequest', address: '0x47b040', text: ['func sendRequest(req *Request) error {','    buf := encode(req)','    _, err := conn.Write(buf)','    return err','}'] },
  { name: 'main.recordError', address: '0x47b200', text: ['func recordError(code int) {','    errors.count++','    errors.lastCode = code','}'] }
];

export const scopes = [
  { id: 'cluster', label: '클러스터 내부', color: 'blue' },
  { id: 'external', label: '외부 후보', color: 'amber' },
  { id: 'loop', label: '루프백', color: 'purple' },
  { id: 'unknown', label: '미분류', color: 'gray' }
];
// Deterministic local socket fixtures. Each row represents one observed socket.
const groups = [
  ['10.43.0.1', 443, 'cluster', [18420,18420,18453,19250,20312]],
  ['10.42.0.84', 8080, 'cluster', [18420,19250]],
  ['10.42.0.85', 9090, 'cluster', [20312,18453,19250]],
  ['10.0.2.2', 62397, 'external', [18420]],
  ['1.1.1.1', 443, 'external', [18420,19250]],
  ['127.0.0.1', 6444, 'loop', Array(9).fill(null)],
  ['127.0.0.1', 6443, 'loop', Array(4).fill(null)],
  ...[39913,41348,41356,41368,43922,45676,45692,47224,50490,50504,50506,50514,50516,50526,50692]
    .map(port => ['127.0.0.1', port, 'loop', [null]])
];
export const sockets = groups.flatMap(([ip, port, scope, pids]) => pids.map(pid => ({ ip, port, scope, pid })))
  .map((s, i) => ({ ...s, id: 'NET-' + String(i + 1).padStart(3,'0'), pod: contextFor(s.pid)?.pod.name || 'UNKNOWN',
    peer: s.ip + ':' + s.port, local: (s.scope === 'loop' ? '127.0.0.1' : '10.42.0.' + (82 + Math.max(0,pods.findIndex(p => p.name === contextFor(s.pid)?.pod.name)))) + ':' + (40100+i),
    state: 'ESTABLISHED', rx: i % 5 === 0 ? 128 : 0, tx: i % 7 === 0 ? 64 : 0 }));

export const otherEvidence = [
  { id: 'ARP-001', tab: 'arp', name: '10.42.0.84', type: 'ARP neighbor', pod: 'UNKNOWN', detail: 'eth0 / 02:42:0a:2a:00:54 / REACHABLE', source: 'neighbour' },
  { id: 'TLS-001', tab: 'sessions', name: 'one.one.one.one', type: 'TLS SNI', pod: pods[0].name, pid: 18420, detail: 'checkoutd의 메모리에 보존된 TLS 서버 이름', source: 'TLS ClientHello / ServerName' },
  { id: 'HTTP-002', tab: 'sessions', name: 'one.one.one.one', type: 'HTTP Host', pod: pods[1].name, pid: 19250, detail: 'paymentd의 요청 객체에서 복원한 Host 필드', source: 'http.Request.Host' },
  { id: 'URL-003', tab: 'sessions', name: 'one.one.one.one/status', type: 'HTTP URL', pod: pods[1].name, pid: 19250, detail: 'HTTP 요청 버퍼에 보존된 경로', source: 'http.Request.URL' },
  { id: 'UNIX-001', tab: 'unix', name: '/run/checkout/worker.sock', type: 'Unix socket', pod: pods[0].name, pid: 18420, detail: 'AF_UNIX / SOCK_STREAM', source: 'unix_sock' },
  { id: 'DIFF-001', tab: 'diff', name: 'checkout-api ↔ payment-worker', type: 'Pod 비교', pod: pods[0].name, detail: '두 Pod에서 동일 도메인 발견 / TLS SNI와 HTTP Host 관측', source: 'TLS-001 / HTTP-002' },
  { id: 'FILE-001', tab: 'files', name: '/usr/local/bin/checkoutd', type: 'ELF executable', pod: pods[0].name, pid: 18420, detail: 'checkout-api 컨테이너의 실행 파일 매핑', source: 'ELF mapping / captured bytes' },
  { id: 'FILE-002', tab: 'files', name: '/usr/lib/libpricing.so', type: 'Shared library', pod: pods[1].name, pid: 19250, detail: 'payment-worker 컨테이너의 공유 라이브러리 매핑', source: 'ELF mapping / captured bytes' }
];

export const indicators = [
  { id: 'domain', type: 'DOMAIN', value: 'one.one.one.one', note: 'TLS SNI / HTTP Host', result: '탐지 0건', hits: 0, eligible: true, refs: ['TLS-001','HTTP-002'] },
  { id: 'hash', type: 'SHA-256', value: '7e91c3bb592ce73d9a2dc731a1ef1c82de98e469218cd2b87a08018736aba541', note: 'checkoutd / 실행 파일', result: '악성 3, 의심 1', hits: 3, eligible: true, refs: ['FILE-001'] },
  { id: 'ip', type: 'IP', value: '1.1.1.1', note: 'TCP 소켓 / conntrack', result: '탐지 0건', hits: 0, eligible: true, refs: [sockets.find(s=>s.ip==='1.1.1.1').id] },
  { id: 'library', type: 'SHA-256', value: 'b811f02a473c88ee1c45e0af2c25b124da1eccc97439cd76e689d1220e358a61', note: 'libpricing.so / 공유 라이브러리', result: '보고서 없음', eligible: true, refs: ['FILE-002'] },
  { id: 'url', type: 'URL', value: 'one.one.one.one/status', note: 'HTTP 요청 버퍼', result: '로컬 전용', eligible: false, refs: ['URL-003'] }
];

export const techniques = [
  { id: 'T1071.001', name: 'Web Protocols', tactic: 'Command and Control', status: '검토 후보', explanation: 'TLS 서버 이름과 HTTP Host가 보존되어 있습니다. 웹 프로토콜 사용 흔적만으로 명령 제어 목적을 확정할 수 없습니다.', refs:['TLS-001','HTTP-002'] },
  { id: 'T1610', name: 'Deploy Container', tactic: 'Execution', status: '근거 부족', explanation: '예시 사건에 컨테이너 소속 정보가 있습니다. 배포 요청과 생성 주체를 연결하는 관측이 필요합니다.', refs: [] }
];
export function evidenceById(id) {
  return otherEvidence.find(row => row.id === id) || sockets.find(row => row.id === id);
}

