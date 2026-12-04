import HelpTip from './live/HelpTip';
import type { EvidenceSection } from './NetworkEvidenceOverview';

export const panelHelp: Partial<Record<EvidenceSection, string>> = {
  queues: '캡처한 TCP 소켓의 송수신 대기량을 보여줍니다. 위 카드는 계산 가능한 소켓의 합계이고, 아래 표는 소켓별 값입니다. 소켓을 선택하면 계산에 쓰인 TCP 시퀀스 번호를 확인할 수 있습니다.',
  arp: '캡처 당시 노드의 이웃 테이블에 남은 IP 주소와 MAC 주소를 보여줍니다. 같은 IP도 노드나 인터페이스에 따라 여러 번 나올 수 있습니다. 행을 선택하면 해당 항목의 상태와 주소 정보를 확인할 수 있습니다.',
  sessions: '메모리에서 복구한 통신 기록입니다. 한 연결에서 여러 기록이 나올 수 있습니다. 행을 선택하면 복구된 주소, 프로토콜 정보와 데이터 출처를 확인할 수 있습니다.',
  unix: 'Unix 소켓은 같은 노드 안에서 프로세스가 통신할 때 씁니다. 컨테이너 런타임 인터페이스(CRI) 호출이 복구된 경우에는 요청한 작업과 남아 있는 응답 정보도 살펴볼 수 있습니다.',
};

export const unixGroupHelp: Readonly<Record<string, string>> = {
  sockets: '캡처한 Unix 소켓 목록입니다. 소켓을 선택하면 경로와 소유 프로세스를 보고, 같은 노드에서 상대 소켓도 복구된 경우 그 기록으로 이동할 수 있습니다.',
  calls: '제어 소켓에서 복구한 호출 기록입니다. 행을 선택하면 확인된 메서드, 호출 대상과 응답 코드를 볼 수 있습니다.',
  runtime: '컨테이너 런타임의 Go 객체에서 복구한 CRI 기록입니다. 행을 선택하면 메모리에 남은 메서드나 호출 대상을 확인할 수 있습니다.',
};

const socketCountHelp = '현재 표에 포함된 TCP 소켓 수입니다. 노드, Pod 또는 통신 상대를 선택하면 해당 범위의 소켓만 셉니다.';
const neighborCountHelp = '선택한 노드 범위에서 복구한 이웃 테이블의 항목 수입니다. 같은 IP 주소가 여러 항목에 있으면 각각 셉니다.';
const help: Record<string, string> = {
  'TCP sockets': socketCountHelp,
  'Peer sockets': socketCountHelp,
  'Unread receive data': '캡처 시점에 커널이 수신했지만 애플리케이션이 아직 읽지 않은 데이터의 합계입니다. 수신 위치와 읽기 위치가 모두 기록된 소켓에서 계산합니다.',
  Unsent: '애플리케이션이 송신 큐에 넣었지만 아직 전송되지 않은 데이터의 합계입니다. 계산에 필요한 송신 위치가 기록되지 않으면 대시(—)로 표시합니다. 0 B는 계산된 합계가 0이라는 뜻입니다.',
  Unacknowledged: '전송한 데이터 중 캡처 시점까지 상대의 수신 확인(ACK)을 기다리던 바이트의 합계입니다. 계산 가능한 소켓만 더합니다.',
  'ARP / NDP neighbors': neighborCountHelp,
  ARP: neighborCountHelp,
  REACHABLE: '커널이 최근에 이웃에 도달할 수 있음을 확인한 상태입니다.',
  STALE: '이웃의 주소는 남아 있지만 최근 도달 여부를 다시 확인해야 하는 상태입니다.',
  PERMANENT: '자동으로 만료되지 않도록 설정된 이웃 항목입니다.',
  NOARP: '커널이 도달 여부를 따로 검사하지 않고 사용하는 이웃 항목입니다.',
  DELAY: '이웃의 도달 여부를 다시 검사하기 전에 잠시 기다리는 상태입니다.',
  PROBE: '커널이 탐색 메시지를 보내 이웃이 응답하는지 확인하는 중입니다.',
  INCOMPLETE: '이웃의 링크 계층 주소를 알아내는 중입니다.',
  FAILED: '정해진 횟수만큼 시도했지만 이웃의 도달 여부를 확인하지 못한 상태입니다.',
  NONE: '이웃 항목에 아직 유효한 도달 상태가 지정되지 않았습니다.',
  'Total records': '현재 조회 범위에서 불러온 전체 세션 기록 수입니다. 아래에서 HTTP나 TLS를 선택해도 이 합계는 유지됩니다.',
  'HTTP family': '프로토콜 이름에 HTTP가 포함된 기록 수입니다. 같은 기록에 TLS 정보도 있으면 두 지표에 모두 포함됩니다.',
  TLS: '프로토콜 이름에 TLS가 있거나, TLS 서버 이름(SNI), 암호 스위트 또는 TLS 상세 정보가 남은 기록 수입니다.',
  wire_payload: '메모리에서 복구한 통신 데이터 조각을 wire_payload로 분류한 기록 수입니다. 상세 화면에서 데이터의 크기와 출처를 볼 수 있습니다.',
  'Unix sockets': '현재 조회 범위에서 복구한 Unix 소켓 수입니다. 아래에서 호출 기록을 선택해도 위 카드는 계속 소켓을 셉니다.',
  'Reciprocal peers': '같은 노드에서 두 소켓이 서로를 상대 소켓으로 가리킵니다. 조회 범위에 양쪽이 모두 있으면 소켓 두 개로 셉니다.',
  'Peer reference only': '상대 소켓의 커널 주소는 남아 있지만, 같은 노드의 복구 기록에서 두 소켓이 서로를 가리키는지 확인할 수 없는 소켓 수입니다.',
  'No peer reference': '상대 소켓의 커널 주소가 기록되지 않은 Unix 소켓 수입니다.',
  'Session buffers': '메모리에서 복구한 세션 버퍼의 수입니다. 한 연결에서 여러 버퍼가 나올 수 있습니다.',
  HTTPS: 'HTTPS로 분류된 세션 버퍼 수입니다.',
  HTTP: 'HTTP로 분류된 세션 버퍼 수입니다.',
  'Control socket connections': '캡처에서 확인한 제어 소켓 연결 수입니다. 한 연결에서 여러 호출이 오갈 수 있습니다.',
  'CRI calls': '표에 포함된 컨테이너 런타임 인터페이스(CRI) 호출 기록 수입니다.',
  'Fully recovered': '복구 상태가 완료로 표시된 호출 수입니다. 호출의 실행 결과는 상세 화면의 응답 코드에서 확인합니다.',
  'Partially recovered': '호출의 일부만 복구된 기록 수입니다. 상세 화면에서 남아 있는 필드를 확인할 수 있습니다.',
  Record: '현재 조회 조건에 해당하는 기록 수입니다.',
};

export function metricHelp(label: string) {
  return Object.hasOwn(help, label) ? <HelpTip text={help[label]} lang="ko"/> : null;
}
