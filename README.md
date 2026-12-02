# KKudroK 조사 대시보드

Kubernetes 메모리 포렌식 결과를 탐색하는 React와 TypeScript 기반 프런트엔드입니다. Pod에서 프로세스를 선택한 뒤 같은 PID의 소켓과 함수 흐름을 열거나, 지표의 판단 근거가 된 레코드로 이동할 수 있습니다.

기본 화면은 러드럭 CLI가 저장한 결과를 표시합니다. Rust Dashboard API와 React 화면은 같은 로컬 주소를 사용합니다.

![KKudroK 대시보드의 Pod, 컨테이너, 프로세스 관계 그래프와 프로세스 상세](docs/images/dashboard.png)

## 빠른 시작

### 예시 화면 둘러보기

Node.js 22.12 이상과 pnpm을 설치한 뒤 GUI 저장소의 최상위 폴더에서 실행합니다.

~~~powershell
pnpm --dir frontend install --frozen-lockfile
pnpm --dir frontend dev
~~~

Vite가 출력한 주소에 ?demo=1을 붙이면 예시 사건을 둘러볼 수 있습니다. [기본 데모 주소](http://127.0.0.1:5173/?demo=1)

### 실제 분석 결과 열기

Windows에서 소스로 실행하려면 Git, Node.js 22.12 이상, pnpm, Rust 1.89 이상과 MSVC C++ 빌드 도구가 필요합니다. Cargo가 첫 빌드 때 rrudrok-storage를 고정된 Git 커밋에서 자동으로 가져오므로 GUI 저장소만 클론하면 됩니다. 현재 rrudrok 저장소는 비공개이므로 해당 저장소를 읽을 수 있는 GitHub 계정으로 Git을 인증해야 합니다. [rrudrok 저장소](https://github.com/KKudroK/rrudrok)

GUI 저장소의 최상위 폴더에서 실행합니다. CaseDir에는 러드럭 CLI가 만든 analysis.db와 동반 근거가 함께 들어 있는 결과 폴더를 지정합니다.

~~~powershell
pnpm --dir frontend install --frozen-lockfile
$caseDir = Read-Host '러드럭 분석 결과 폴더 경로'
.\scripts\Start-Dashboard.ps1 -CaseDir $caseDir
~~~

서버가 기본 화면 데이터를 준비하고 주소를 출력하면 브라우저에서 엽니다. 기본 포트는 8765입니다. -CaseId로 화면에 표시할 사건 이름을, -Port로 포트 번호를, -ClusterCidr로 클러스터의 주소 범위를 지정할 수 있습니다. [기본 대시보드 주소](http://127.0.0.1:8765/)

프런트엔드 개발 중에는 Dashboard API를 기본 포트에서 실행하고 pnpm --dir frontend dev를 사용하면 Vite가 조회 요청을 전달합니다.

Linux에서는 Node.js, pnpm, Rust와 rrudrok 저장소 접근 권한을 준비한 뒤 아래처럼 실행합니다. 이 스크립트는 GUI와 Dashboard, IoC Worker를 빌드하고 결과 폴더를 엽니다. Indicators에서 API 키를 등록하면 다음 실행부터 같은 Linux 사용자 계정에서 자동으로 읽습니다.

~~~bash
pnpm --dir frontend install --frozen-lockfile
bash ./scripts/Start-Dashboard.sh /path/to/analysis --port 8765
~~~

### Docker로 실행

저장소 루트의 Compose에서 GUI Dashboard와 GUI BE를 별도 컨테이너로 실행합니다. [Docker 빌드와 배포 방법](deploy/docker/README.md)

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

1. **관측 지표**에서 유형과 상태로 IP와 도메인 후보를 좁힌 뒤 지표를 선택하면 오른쪽에 미리보기가 열립니다. URL에서 확인된 공개 호스트는 IP나 도메인 후보로 합칩니다.
2. **지표 상세**의 **발견 위치**에서 저장된 노드, Pod UID, PID 또는 파일 경로를 확인합니다. 소켓이나 세션 링크가 표시되면 **Network**의 원본 근거로 이동합니다.
3. **조회 현황**에서 Worker 작업 상태를 확인합니다. 저장된 평판 보고서와 조회 시각은 **지표 상세**에 표시됩니다.

v9처럼 지표 후보를 저장하지 않은 결과는 Indicators에서 가용 상태를 안내합니다.

## 개별 빌드

GUI 저장소에서 다음 명령으로 각 구성 요소를 개별 빌드할 수 있습니다.

~~~powershell
pnpm --dir frontend build
cargo build --locked --manifest-path backend/dashboard-api/Cargo.toml
cargo build --locked --manifest-path backend/ioc-worker/Cargo.toml
~~~

빌드하면 GUI 저장소에 인접한 kkudrok_GUI-build 폴더 아래 dist에 정적 파일이, rust/debug에 실행 파일이 생성됩니다. 두 Rust 패키지는 backend/Cargo.lock을 공유합니다. 이미 빌드된 파일을 사용하려면 Dashboard 실행 파일에 결과 폴더와 정적 파일 폴더를 전달합니다.

~~~powershell
$caseDir = Read-Host '러드럭 분석 결과 폴더 경로'
& ..\kkudrok_GUI-build\rust\debug\rrudrok-dashboard.exe --case-dir $caseDir --gui-dir ..\kkudrok_GUI-build\dist --port 8766
~~~

## VirusTotal IoC Worker

실제 분석 결과의 Indicators 화면에서 VirusTotal API 키를 한 번 등록하면 현재 사건의 IoC Worker가 자동으로 시작됩니다. Windows에서는 현재 사용자 영역에 DPAPI로 암호화해 저장합니다. Linux에서는 XDG_STATE_HOME/kkudrok/virustotal-key 또는 HOME/.local/state/kkudrok/virustotal-key에 저장하며, 디렉터리는 0700, 파일은 0600으로 제한합니다. Linux 파일 자체는 암호화되지 않으므로 디스크 암호화가 필요하면 운영체제에서 설정해야 합니다. 두 운영체제 모두 GUI 저장소나 브라우저 저장소에는 키를 두지 않습니다. 다음에 Dashboard를 실행할 때도 등록된 키로 Worker를 자동 시작합니다. 별도 평판 DB를 지정했다면 Dashboard가 그 경로를 Worker에도 전달합니다.

같은 사건 ID와 IoC DB를 여는 대시보드들은 Worker 하나를 공유합니다. 처음 실행한 대시보드가 종료되면, 같은 사건을 열어 둔 다른 대시보드가 자동으로 이어서 처리합니다. Indicators의 **공용 Worker 연결됨**은 이미 실행 중인 Worker를 사용한다는 뜻입니다. Windows와 Linux의 기본 실행 스크립트는 두 실행 파일을 함께 준비합니다. 별도 미리보기나 설치에서는 Worker를 대시보드와 같은 폴더에 두거나, 환경 변수 RRUDROK_IOC_WORKER에 실행 파일의 전체 경로를 지정할 수 있습니다. 명령행에서 경로를 지정할 때는 Windows PowerShell의 IocWorker 옵션이나 Linux의 --ioc-worker 옵션을 사용합니다.

PowerShell에서 따로 Worker를 실행할 때도 같은 등록 키를 사용할 수 있습니다. GUI 저장소의 최상위 폴더에서 다음 명령으로 등록하거나 변경합니다.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\Set-VirusTotalKey.ps1
~~~

별도 PowerShell에서 Worker를 직접 실행할 때는 Dashboard API와 같은 결과 폴더를 지정합니다. 별도 평판 DB를 사용한다면 두 실행 스크립트에 동일한 -IocDb 경로를 전달합니다. 기본 위치는 결과 폴더의 ioc.db입니다. -CaseId를 사용 중이면 Worker에도 같은 값을 전달합니다.

~~~powershell
$caseDir = Read-Host 'Dashboard에서 사용한 분석 결과 폴더 경로'
.\scripts\Start-IocWorker.ps1 -CaseDir $caseDir -Prepare
~~~

Prepare는 외부 조회 없이 ioc.db에 후보와 대상 여부를 저장합니다. 실제 조회를 시작하려면 Prepare를 Watch로 바꿉니다. API 키는 [VirusTotal 계정에서 발급](https://www.virustotal.com/gui/my-apikey)받습니다.

~~~powershell
.\scripts\Start-IocWorker.ps1 -CaseDir $caseDir -Watch
~~~

Worker는 환경 변수 VIRUSTOTAL_API_KEY_FILE, VIRUSTOTAL_API_KEY, 위에서 등록한 사용자 키 순서로 사용합니다. Windows에서 키를 등록하지 않았다면 CLI 실행 시 가려진 입력창에서 한 번 입력할 수 있습니다. 외부 키 파일은 UTF-8 텍스트이며 암호화되지 않으므로 저장소 밖에 두어야 합니다. 실행 환경에서 키를 지정하면 GUI에도 그 설정이 표시됩니다. Indicators가 열린 동안 목록과 상세는 5초 간격으로 저장된 상태를 읽습니다.

대시보드를 닫은 뒤에도 조회를 계속하려면 별도로 Worker의 결과 폴더 감시 모드를 실행합니다. Worker는 결과 상위 폴더의 바로 아래 사건을 감시하고, 조회 결과를 사건별 ioc.db에 저장합니다. 대시보드에서는 같은 IoC DB와 사건 ID를 지정하면 실행 중인 감시 Worker에 연결됩니다. 사용자 키를 등록했다면 다시 시작할 때도 키 입력이 필요하지 않으며, 같은 키를 쓰는 사건은 요청 한도를 공유합니다.

~~~powershell
$resultsRoot = Read-Host '러드럭 분석 결과를 모아 둔 상위 폴더 경로'
.\scripts\Start-IocWorker.ps1 -ResultsRoot $resultsRoot -Watch
~~~

외부 조회 없이 발견 대상만 준비하려면 Watch 대신 Prepare를 사용합니다. 새 분석 결과를 자동 처리하려면 Watch 프로세스를 실행해 둡니다.

클러스터의 내부 주소 범위와 DNS 도메인은 ClusterCidr, ExcludeDomain으로 지정합니다. 도메인 평판을 조회하는 경우 공개가 확인된 전체 호스트명을 AllowDomain에 지정합니다. 허용 목록이 비어 있으면 도메인은 로컬에만 표시되며, ExcludeDomain 규칙은 허용보다 우선합니다. VirusTotal은 API로 조회한 지표도 자사 데이터셋에 포함한다고 안내합니다. [VirusTotal 지표 조회 안내](https://docs.virustotal.com/reference/ip-info).

## 코드 구성

| 경로 | 구조도에서 맡는 역할 |
| --- | --- |
| [frontend](frontend) | GUI Dashboard의 React 화면, 이미지, 폰트와 빌드 설정 |
| [frontend/src/live](frontend/src/live) | 실제 분석 결과 화면과 Dashboard API 연결 |
| [frontend/src/investigation](frontend/src/investigation) | CFG 조사 단서 추출, 검색, 함수 원문 표시 |
| [backend/dashboard-api](backend/dashboard-api) | GUI BE의 Dashboard API. 분석 결과와 IoC 캐시를 화면에 제공 |
| [backend/ioc-worker](backend/ioc-worker) | GUI BE의 IoC Worker. 지표 후보를 조회하고 IoC DB 갱신 |
| [backend](backend) | 공용 Rust 워크스페이스와 지표 후보, 키, Worker 실행 상태 관리 코드 |
| [scripts](scripts) | Windows와 Linux의 로컬 실행 스크립트 |
| [deploy/docker](deploy/docker) | GUI Dashboard와 GUI BE의 이미지 빌드, API 프록시, 배포 방법 |
| [compose.yaml](compose.yaml) | 저장소 루트에서 실행하는 Compose 설정 |
| [docs](docs) | API 설계와 대시보드 스크린샷 |

## API 계약

GET 경로와 응답 필드는 Dashboard API 설계에, 별도 IoC Worker와 VirusTotal 연동은 IoC 조회 API 설계에 정리했습니다. [Dashboard API 설계](docs/BACKEND_DASHBOARD_API_설계.md) / [IoC 조회 API 설계](docs/IOC_API_설계.md)
