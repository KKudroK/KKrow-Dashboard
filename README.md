# KKudroK 조사 대시보드

Kubernetes 메모리 포렌식 결과를 탐색하는 React 프런트엔드입니다. Pod에서 프로세스를 선택한 뒤 같은 PID의 소켓과 함수 흐름을 열거나, 지표의 판단 근거가 된 레코드로 이동할 수 있습니다.

현재 버전은 예시 사건 K-024를 브라우저에서 실행합니다. Pod 3개, 컨테이너 4개, 프로세스 6개와 소켓 41개가 들어 있습니다. 지표 평판도 예시 데이터입니다. 실행에 덤프 파일이나 VirusTotal API 키는 필요하지 않습니다.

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
| Network | 통신 범위와 Pod로 통계를 좁히고 상대별 연결 소켓을 엽니다. Evidence에서 소켓, TCP 큐, ARP, HTTP / TLS, Unix / CRI, Pod Diff 레코드를 탐색합니다. |
| MITRE ATT&CK | 화면 구현 예정. 사이드바 메뉴는 비활성 상태입니다. |
| Indicators | 도메인, IP, 파일 해시, URL의 발견 위치를 확인하고 브라우저에서 예시 평판 조회 대기열을 실행합니다. |

## 예시 사건 따라가기

1. Workload Relation에서 **payment-worker-64fb**를 선택합니다. 오른쪽 패널에 **paymentd, PID 21102**가 표시됩니다.
2. **Network 열기**를 누르면 통신 범위 개요가 열립니다. 주요 통신 상대에서 **10.43.0.1:443**을 선택하면 연결된 소켓을 확인할 수 있습니다.
3. Workload Relation으로 돌아가 **checkout-api-7c9d**의 **checkoutd**를 선택한 뒤 **함수 흐름 보기**를 눌러 CFG를 엽니다.

## 코드 구성

| 파일 | 역할 |
| --- | --- |
| [src/main.jsx](src/main.jsx) | React 진입점, 공통 메뉴, 화면 선택 |
| [src/ui.jsx](src/ui.jsx) | URL 해시 기반 탐색, 상세 패널과 페이지 이동에 쓰는 공통 컴포넌트 |
| [src/data.js](src/data.js) | 예시 사건 데이터와 PID, 근거 ID 조회 |
| [src/Workload.jsx](src/Workload.jsx), [src/Cfg.jsx](src/Cfg.jsx) | 워크로드 관계 그래프와 함수 제어 흐름도 |
| [src/Network.jsx](src/Network.jsx) | 통신 통계, 상대별 연결 소켓, 공용 근거 상세 |
| [src/NetworkEvidence.jsx](src/NetworkEvidence.jsx) | Evidence 개요, 분석 탭과 선택 레코드 상세 |
| [src/networkData.js](src/networkData.js) | 통신 통계와 Evidence 화면의 예시 데이터 |
| [src/Indicators.jsx](src/Indicators.jsx) | 지표 탐색, 예시 조회 대기열 |
| [src/Shell.css](src/Shell.css), [src/assets/shell](src/assets/shell) | 공통 사이드바와 헤더 스타일, Figma 원본 로고 및 메뉴 아이콘 |
| [src/style.css](src/style.css) | 화면 배치, 그래프 색상, 반응형 스타일 |

선택한 PID, 필터, 근거 ID는 URL에 반영되어 상세 화면을 직접 열거나 뒤로 갈 수 있습니다.

기본 Network 화면은 피그마의 memory-net-lab 예시를 표시합니다. Evidence의 요약 카드는 예시 전체 건수이며, 목록에는 피그마에 표시된 소켓, TIME_WAIT, conntrack과 외부 후보 예시 행이 들어 있습니다.
