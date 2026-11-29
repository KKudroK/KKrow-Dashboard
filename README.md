# KKudroK 조사 대시보드

Kubernetes 메모리 포렌식 결과를 탐색하는 React와 TypeScript 기반 프런트엔드입니다. Pod에서 프로세스를 선택한 뒤 같은 PID의 소켓과 함수 흐름을 열거나, 지표의 판단 근거가 된 레코드로 이동할 수 있습니다.

기본 화면은 러드럭 CLI가 저장한 결과를 표시합니다. Rust Dashboard API와 React 화면은 같은 로컬 주소를 사용합니다.

![KKudroK 대시보드의 Pod, 컨테이너, 프로세스 관계 그래프와 프로세스 상세](docs/images/dashboard.png)

## 빠른 시작

Windows에서 소스 빌드에는 Node.js 22.12 이상, pnpm, Rust가 필요합니다. Node.js 또는 Cargo가 PATH에 없으면 Start-Dashboard.ps1은 저장소 밖에 이미 빌드된 GUI와 Dashboard 실행 파일을 사용합니다.

    cd N:\GUI\kkudrok_GUI
    pnpm install --frozen-lockfile
    .\Start-Dashboard.ps1 -CaseDir 'N:\GUI\output\case-01\analysis' -CaseId case-01

브라우저에서 http://127.0.0.1:8765/를 엽니다. CaseDir은 analysis.db와 CLI가 만든 동반 근거가 함께 있는 결과 폴더입니다. 별도 Worker가 만든 평판 DB는 IocDb 옵션으로 지정합니다. 기본 위치는 결과 폴더의 ioc.db입니다.

    .\Start-Dashboard.ps1 -CaseDir 'N:\GUI\output\case-01\analysis' -CaseId case-01 -Port 8766 -ClusterCidr '10.42.0.0/16','10.43.0.0/16'

개발 중에는 백엔드를 기본 포트에서 실행한 상태로 pnpm dev를 사용하면 Vite가 조회 요청을 전달합니다. 데모 화면은 주소에 ?demo=1을 붙여 열 수 있습니다.

## 화면별 사용법

프로세스에서 시작하면 **Workload Relation**, 상대 IP와 포트에서 시작하면 **Network**, 관측된 지표에서 시작하면 **Indicators**를 엽니다. 선택한 프로세스, 필터, 상세 근거가 주소에 반영되므로 주소를 복사해 같은 화면을 다시 열 수 있습니다.

### Workload Relation

1. **워크로드 탐색**에서 노드로 범위를 좁힐 수 있습니다. **POD**, **CONTAINER**, **PROCESS** 순서로 조사할 프로세스를 선택합니다.
2. 오른쪽 **프로세스 상세**에서 PID, 노드, 런타임, Pod UID, 컨테이너 ID를 확인합니다.
3. **Network 열기**를 누르면 이 프로세스의 통신 근거가 열립니다. **함수 흐름 보기**가 표시되면 같은 프로세스의 코드 분석 결과를 **CFG**에서 열 수 있습니다.

### CFG

1. **함수 흐름 보기**로 들어오거나, **CFG**를 직접 열고 **함수 탐색**에서 **분석 대상**을 고릅니다.
2. 목록에서 함수 이름과 시작 주소를 확인해 함수를 선택합니다. 그래프에는 블록의 어셈블리가 표시됩니다. 블록을 누르면 오른쪽에 호출 함수, 후속 블록, 고루틴 관측, 원본 레코드와 주소가 대응하는 복원 의사코드가 표시됩니다.
3. **함수별 의사코드**를 눌러 같은 함수에 저장된 의사코드를 확인합니다.

### Network

1. 통신 범위나 **Pod별 통신 분포**로 목록을 좁힌 뒤 **주요 통신 상대**에서 상대 IP와 포트를 선택합니다. 워크로드에서 이동했다면 **전체 통신 보기**로 범위를 넓힐 수 있습니다.
2. 상대의 **연결 소켓**이 열립니다. **Evidence → Sockets**에서 TCP 소켓, TIME_WAIT, conntrack, 외부 후보를 확인합니다. ARP는 IP로 연결됩니다.
3. **Socket Detail**에서 선택한 소켓의 주소, FD와 TCP 큐를 확인합니다. **Conntrack Detail**에는 원본과 응답 방향의 출발지 및 목적지가 각각 표시됩니다. 관련 근거가 저장된 경우 **소유 프로세스**와 **관련 지표**를 열 수 있습니다.
4. **TCP Queues**에서 소켓별 수신 미열람, 미송신, ACK 미수신 바이트를 확인할 수 있습니다. 큐 수치가 저장되지 않은 결과에는 **데이터 없음**이 표시됩니다.

### Indicators

1. **관측 지표**에서 유형과 상태로 IP, 도메인, SHA-256, URL 후보를 좁힌 뒤 지표를 선택하면 오른쪽에 미리보기가 열립니다.
2. **지표 상세**의 **발견 위치**에서 저장된 노드, Pod UID, PID 또는 파일 경로를 확인합니다. 소켓이나 세션 링크가 표시되면 **Network**의 원본 근거로 이동합니다.
3. **조회 현황**에서 Worker 작업 상태를 확인합니다. 저장된 평판 보고서와 조회 시각은 **지표 상세**에 표시됩니다.

v9처럼 지표 후보를 저장하지 않은 결과는 Indicators에서 가용 상태를 안내합니다.

## 로컬 폴더와 개별 빌드

| 경로 | 내용 |
| --- | --- |
| N:\GUI\kkudrok_GUI | GUI 저장소와 실행 스크립트 |
| N:\GUI\kkudrok_GUI-build\dist | React 정적 파일 |
| N:\GUI\kkudrok_GUI-build\rust | Cargo 빌드 캐시와 실행 파일 |
| N:\GUI\output | 러드럭 분석 결과와 사건별 IoC DB |
| N:\최종도구 | KernelDump, PodDump, 러드럭 CLI |

GUI 저장소에서 다음 명령으로 각 구성 요소를 개별 빌드할 수 있습니다.

    pnpm build
    cargo build --locked --manifest-path backend/dashboard-api/Cargo.toml
    cargo build --locked --manifest-path backend/ioc-worker/Cargo.toml

두 Rust 패키지는 하나의 Cargo.lock을 사용합니다. 별도 위치에 체크아웃할 경우 backend/Cargo.toml의 rrudrok-storage 경로를 로컬 러드럭의 crates/rrudrok-storage에 맞춥니다.

이미 빌드한 Dashboard를 바로 실행할 때는 결과 폴더, 정적 파일 폴더, 포트를 전달합니다.

    & 'N:\GUI\kkudrok_GUI-build\rust\debug\rrudrok-dashboard.exe' --case-dir 'N:\GUI\output\case-01\analysis' --gui-dir 'N:\GUI\kkudrok_GUI-build\dist' --case-id case-01 --port 8766

## VirusTotal IoC Worker

별도 PowerShell에서 Dashboard API와 같은 CaseDir과 CaseId를 전달합니다. Dashboard API에서 IocDb를 지정했다면 Worker에도 같은 값을 전달합니다.

    .\Start-IocWorker.ps1 -CaseDir 'N:\GUI\output\case-01\analysis' -CaseId case-01 -Prepare

Prepare는 외부 조회 없이 ioc.db에 후보와 대상 여부를 저장합니다. 실제 조회를 시작하려면 Prepare를 Watch로 바꿉니다. [VirusTotal 계정에서 발급받은 API 키](https://www.virustotal.com/gui/my-apikey)를 PowerShell의 가려진 입력에 넣습니다.

    .\Start-IocWorker.ps1 -CaseDir 'N:\GUI\output\case-01\analysis' -CaseId case-01 -Watch

이미 프로세스 환경의 VIRUSTOTAL_API_KEY 또는 VIRUSTOTAL_API_KEY_FILE이 설정되어 있으면 Worker가 이를 사용합니다. 키 파일은 UTF-8 텍스트입니다. Dashboard API에는 키 설정이 필요하지 않습니다. Indicators가 열린 동안 목록과 상세는 5초 간격으로 저장된 상태를 읽습니다.

사건 폴더를 매번 지정하지 않으려면 결과 상위 폴더를 감시합니다. Worker는 완료된 분석 결과를 발견하면 지표를 선별하고 사건별 ioc.db에 VirusTotal 조회 결과를 저장합니다. API 키 입력은 감시 프로세스를 시작할 때 한 번만 필요하며 모든 사건이 같은 요청 한도를 사용합니다. Dashboard API는 보여줄 사건의 CaseDir을 계속 지정합니다.

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'N:\GUI\kkudrok_GUI\Start-IocWorker.ps1' -ResultsRoot 'N:\GUI\output' -Watch

외부 조회 없이 발견 대상만 준비하려면 Watch 대신 Prepare를 사용합니다. 새 분석 결과를 자동 처리하려면 Watch 프로세스를 실행해 둡니다.

클러스터의 내부 주소 범위와 DNS 도메인은 ClusterCidr, ExcludeDomain으로 지정합니다. 도메인 평판을 조회하는 경우 공개가 확인된 전체 호스트명을 AllowDomain에 지정합니다. 허용 목록이 비어 있으면 도메인은 로컬에만 표시되며, ExcludeDomain 규칙은 허용보다 우선합니다. VirusTotal은 API로 조회한 지표도 자사 데이터셋에 포함한다고 안내합니다. [VirusTotal 지표 조회 안내](https://docs.virustotal.com/reference/ip-info).

## 코드 구성

| 파일 | 역할 |
| --- | --- |
| src/main.tsx | React 진입점, 공통 메뉴, 화면 선택 |
| src/live | 실데이터 화면과 GET 요청 처리 |
| src/live/contracts.ts | 애플리케이션이 사용하는 Dashboard API 응답 타입 |
| backend/dashboard-api | 러드럭 결과와 IoC 캐시를 읽는 GET 전용 Dashboard API |
| backend/ioc-worker | 선택 실행하는 평판 조회 Worker와 캐시 쓰기 |
| backend/ioc-candidates | Dashboard API와 Worker가 공유하는 지표 후보 읽기 |
| src/ui.tsx | URL 해시 기반 탐색, 상세 패널과 페이지 이동에 쓰는 공통 컴포넌트 |
| src/data.ts | 예시 사건 데이터와 PID, 근거 ID 조회 |
| src/Workload.tsx, src/Cfg.tsx | 워크로드 관계 그래프와 함수 제어 흐름도 |
| src/Network.tsx | 통신 통계, 상대별 연결 소켓, 공용 근거 상세 |
| src/NetworkEvidence.tsx | Evidence 개요, 분석 탭과 선택 레코드 상세 |
| src/networkData.ts | 통신 통계와 Evidence 화면의 예시 데이터 |
| src/Indicators.tsx | 지표 탐색, 예시 조회 대기열 |
| src/Shell.css, src/assets/shell | 공통 사이드바와 헤더 스타일, Figma 원본 로고 및 메뉴 아이콘 |
| src/style.css | 화면 배치, 그래프 색상, 반응형 스타일 |

## API 계약

GET 경로와 응답 필드는 백엔드와 Dashboard API 설계 문서에 정리했습니다. 별도 IoC Worker와 VirusTotal 조회 계약은 IoC 조회 API 설계 문서를 참고하세요.
