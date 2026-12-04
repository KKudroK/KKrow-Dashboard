import HelpTip from './live/HelpTip';
import { Metrics, type Metric } from './ui';

const socketCountHelp = '현재 표에 포함된 TCP 소켓 수입니다. 노드, Pod 또는 통신 상대를 선택하면 해당 범위의 소켓만 셉니다.';
const help: Record<string, string> = {
  'TCP sockets': socketCountHelp,
  'Peer sockets': socketCountHelp,
  'Unread receive data': '캡처 시점에 커널이 수신했지만 애플리케이션이 아직 읽지 않은 데이터의 합계입니다. 수신 위치와 읽기 위치가 모두 기록된 소켓에서 계산합니다.',
  Unsent: '애플리케이션이 송신 큐에 넣었지만 아직 전송되지 않은 데이터의 합계입니다. 계산에 필요한 송신 위치가 기록되지 않으면 대시(—)로 표시합니다. 0 B는 계산된 합계가 0이라는 뜻입니다.',
  Unacknowledged: '전송한 데이터 중 캡처 시점까지 상대의 수신 확인(ACK)을 기다리던 바이트의 합계입니다. 계산 가능한 소켓만 더합니다.',
};

export default function NetworkQueueMetrics({ items }: { items: readonly Metric[] }) {
  return <Metrics items={items} labelExtra={label => help[label] && <HelpTip text={help[label]} lang="ko"/>}/>;
}
