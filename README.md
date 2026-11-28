# KKudroK 조사 대시보드

Kubernetes 메모리 포렌식 결과를 탐색하는 React 프런트엔드입니다. Pod에서 프로세스를 선택한 뒤 같은 PID의 소켓과 함수 흐름을 열거나, 지표와 ATT&CK 기법에서 판단 근거가 된 레코드로 이동할 수 있습니다.

현재 버전은 예시 사건 K-024를 브라우저에서 실행합니다. Pod 3개, 컨테이너 4개, 프로세스 6개와 소켓 41개가 들어 있습니다. 지표 평판과 ATT&CK 검토 상태도 예시 데이터입니다. 실행에 덤프 파일이나 VirusTotal API 키는 필요하지 않습니다.

## 빠른 시작

검증 환경은 Node.js 24와 pnpm 11입니다. 저장소를 처음 받는 경우 다음 명령을 실행합니다.

    git clone https://github.com/KKudroK/kkudrok_GUI.git
    cd kkudrok_GUI
    pnpm install --frozen-lockfile
    pnpm dev

터미널에 표시된 로컬 주소를 브라우저에서 엽니다. 프로덕션용 정적 파일을 dist 폴더에 생성하고 로컬에서 확인하려면 다음 명령을 실행합니다.

    pnpm build
    pnpm preview

## 화면

| 화면 | 할 수 있는 일 |
| --- | --- |
| Workload Relation | Pod, 컨테이너, 프로세스의 소속 관계를 따라가며 PID와 런타임을 확인합니다. |
| CFG | checkoutd의 분기 블록을 선택해 어셈블리, 후속 블록, 호출 함수와 복원 의사코드를 확인합니다. |
| Network | PID, Pod, 통신 범위, 상대 주소로 소켓을 좁히고 TCP 큐, ARP, HTTP/TLS, Unix 소켓과 Pod 비교 근거를 확인합니다. |
| MITRE ATT&CK | 기법별 검토 상태와 설명을 읽고 해당 판단에 연결된 근거를 엽니다. |
| Indicators | 도메인, IP, 파일 해시, URL의 발견 위치를 확인하고 브라우저에서 예시 평판 조회 대기열을 실행합니다. |

## 예시 사건 따라가기

1. Workload Relation에서 **payment-worker-64fb**를 선택합니다. 오른쪽 패널에 **paymentd, PID 19250**이 표시됩니다.
2. **Network 열기**를 누릅니다. 이 PID에 속한 소켓 4개를 기준으로 통신 분포가 표시됩니다.
3. **Sockets** 탭에서 **NET-004**의 근거를 엽니다. 로컬 주소 10.42.0.83:40103과 상대 주소 10.43.0.1:443을 확인합니다.
4. **소속 프로세스**를 누르면 같은 paymentd로 돌아갑니다.

## 코드 구성

| 파일 | 역할 |
| --- | --- |
| [src/main.jsx](src/main.jsx) | React 진입점, 공통 메뉴, 화면 선택 |
| [src/ui.jsx](src/ui.jsx) | URL 해시 기반 탐색, 상세 패널과 페이지 이동에 쓰는 공통 컴포넌트 |
| [src/data.js](src/data.js) | 예시 사건 데이터와 PID, 근거 ID 조회 |
| [src/Workload.jsx](src/Workload.jsx), [src/Cfg.jsx](src/Cfg.jsx) | 워크로드 관계 그래프와 함수 제어 흐름도 |
| [src/Network.jsx](src/Network.jsx) | 통신 통계, 소켓 필터, 여러 화면이 공유하는 근거 상세 보기 |
| [src/Attack.jsx](src/Attack.jsx), [src/Indicators.jsx](src/Indicators.jsx) | 기법 검토, 지표 탐색, 예시 조회 대기열 |
| [src/style.css](src/style.css) | 화면 배치, 그래프 색상, 반응형 스타일 |

선택한 PID, 필터, 근거 ID는 URL에 반영되어 상세 화면을 직접 열거나 뒤로 갈 수 있습니다.
