# KKudroK 조사 대시보드

Kubernetes 메모리 포렌식 결과를 탐색하는 React와 TypeScript 기반 프런트엔드입니다. Pod에서 프로세스를 선택한 뒤 같은 PID의 소켓과 함수 흐름을 열거나, 지표의 판단 근거가 된 레코드로 이동할 수 있습니다.

기본 화면은 러드럭 CLI가 저장한 결과를 표시합니다. Rust Dashboard API와 React 화면은 같은 로컬 주소를 사용합니다.

![KKudroK 대시보드의 Pod, 컨테이너, 프로세스 관계 그래프와 프로세스 상세](docs/images/dashboard.png)

## 메모리에서 얻은 결과로 발표하기

**“이 파드의 프로그램이 파일 번호 1에 쓰면, 어느 커널 자원으로 가는가?”** Workload Relation에서 시작한다. 실제 Go 객체와 연결된 파일이 있으면 관계 그래프 아래에 프로세스 이름과 FD 번호가 나타난다. 누르면 그 파일 번호를 참조한 Go 객체, 운영체제가 보관한 자원의 종류와 상태, 각 값의 원본 바이트를 볼 수 있다. 특정 프로세스에서 시작하려면 오른쪽 **메모리 근거 보기**를 연다.

| 발표에서 보여 줄 질문 | 여는 곳 | 실제 수집본에서 확인한 내용 |
|---|---|---|
| 어느 프로그램 객체가 파이프를 참조했나? | Workload Relation → Go 객체 연결 → 열린 자원 | 네 언어 시료의 `badge-lab` 파드에서 PID 66882의 FD 1을 참조한 Go 객체가 3개였다. 파이프의 읽기·쓰기 위치는 모두 1이었다. `pipe_inode_info.head`를 열면 LiME 위치 373,374,960의 `01 00 00 00`이 보인다. |
| 값이 0인 것과 읽지 못한 것을 어떻게 구분하나? | 같은 프로세스의 FD 6 → 이벤트 카운터 → 원본 바이트 | 카운터는 0이며 원본 8바이트가 모두 0이다. 파일의 소유 프로세스와 별도로, 이 FD를 직접 참조한 Go 객체는 0개라고 표시한다. |
| 수집 당시 CPU와 Go 작업에서 무엇을 확인했나? | 메모리 근거 보기 → 스레드·호출 / Go 스택 | TID 66882의 CPU 명령 주소·스택 주소와 원래 Core 기록을 확인한다. Go 스택에서는 수집본에서 복원한 함수와 프레임을 읽는다. CPU 주소 한 곳에서 과거 실행 순서를 추정하지 않는다. |
| IP로 상대가 표시되지 않는 소켓도 조사할 수 있나? | Workload Relation → 패킷 필터 연결 또는 Network → 패킷 필터 | RS09 worker1의 AF_PACKET 소켓에서 PID 2200, FD 3, 연결된 프로그램 길이 28을 확인했다. `bpf_prog.len`을 펼치면 원본 `1c 00 00 00`과 LiME 위치 175,320,684가 보인다. 필터의 용도는 별도 근거로 판단한다. |

![Go 객체 3개에서 프로세스 FD 1과 커널 파이프의 값 및 원본 위치까지 확인한 실제 화면](docs/images/memory_resource.png)

![RS09의 패킷 소켓에서 해당 프로세스와 필터 프로그램 길이 28을 확인한 실제 화면](docs/images/socket_filter.png)

이 화면은 rrudrok v11이 이미 저장한 값을 조회한다. 기존 rrudrok에도 파드·프로세스 귀속, Go 객체와 파일 번호, 소켓 필터 주소가 있었다. v11에서 추가한 자료는 연결된 커널 자원의 내부 값, 소켓 필터가 가리킨 프로그램의 필드, CPU 기록과 그 원본 위치다. 화면에서 확인하지 못한 값에는 읽기 상태를 표시한다. v11 표가 없는 결과를 열면 해당 조회의 가용 상태를 안내한다.

서비스 간 네트워크 흐름을 보여 주는 Hubble UI, 프로세스의 소켓·필터를 조사하는 Volatility 3, Go 작업의 실행 상태를 복원한 Ali 등의 연구를 참고했다. 이 대시보드가 한 화면에 연결한 범위는 **쿠버네티스 파드의 신원에서 프로그램 객체, 커널 자원의 값, 그 값을 읽은 바이트까지**다. [Hubble UI](https://docs.cilium.io/en/stable/observability/hubble/hubble-ui/) · [Volatility 3 Linux Sockstat](https://volatility3.readthedocs.io/en/latest/volatility3.plugins.linux.sockstat.html) · [Go 런타임 메모리 연구](https://arxiv.org/abs/2605.14020)

## Go 요청과 근거 관계 보기

**Workload Relation → Provenance Graph**에서 요청을 고릅니다. Go 프로세스 상세의 **요청 관계 보기**로 열면 그 프로세스의 요청만 보입니다. 관계 카드에는 요청과 응답의 메모리 주소, Go 작업의 대기 상태, 파일 번호(FD), 커널 소켓 주소, 상대 파드가 근거가 확인된 범위에서 표시됩니다. 카드를 선택하면 저장된 분석 근거와 Go 스택에서 읽은 위치를 확인할 수 있습니다. 호출 스택을 저장한 v11 분석 결과에서는 호출한 함수까지 펼쳐 볼 수 있습니다.

프로그램 메모리(Core)와 커널 메모리(LiME)의 수집 구간은 화면 아래에서 따로 확인합니다. 관계선은 관측을 이은 근거를 나타냅니다. 현재 요청 관계가 확인되지 않은 객체에는 현재 작업이나 소켓을 붙이지 않습니다. 저장된 생성 자료에 Go HTTP 요청이 없으면 빈 화면에서 그 상태를 안내합니다.

## 빠른 시작

### 예시 화면 둘러보기

Node.js 22.12 이상과 pnpm을 설치한 뒤 GUI 저장소의 최상위 폴더에서 실행합니다.

~~~powershell
pnpm install --frozen-lockfile
pnpm dev
~~~

Vite가 출력한 주소에 ?demo=1을 붙이면 예시 사건을 둘러볼 수 있습니다. [기본 데모 주소](http://127.0.0.1:5173/?demo=1)

### 실제 분석 결과 열기

Windows에서 소스로 실행하려면 Git, Node.js 22.12 이상, pnpm, Rust 1.89 이상과 MSVC C++ 빌드 도구가 필요합니다. Cargo가 첫 빌드 때 rrudrok-storage를 고정된 Git 커밋에서 자동으로 가져오므로 GUI 저장소만 클론하면 됩니다. 현재 rrudrok 저장소는 비공개이므로 해당 저장소를 읽을 수 있는 GitHub 계정으로 Git을 인증해야 합니다. [rrudrok 저장소](https://github.com/KKudroK/rrudrok)

GUI 저장소의 최상위 폴더에서 실행합니다. CaseDir에는 러드럭 CLI가 만든 analysis.db가 들어 있는 결과 폴더를 지정합니다. v11의 메모리 근거는 이 DB 한 파일만으로 조회할 수 있습니다.

~~~powershell
pnpm install --frozen-lockfile
$caseDir = Read-Host '러드럭 분석 결과 폴더 경로'
.\Start-Dashboard.ps1 -CaseDir $caseDir
~~~

서버가 기본 화면 데이터를 준비하고 주소를 출력하면 브라우저에서 엽니다. 기본 포트는 8765입니다. -CaseId로 화면에 표시할 사건 이름을, -Port로 포트 번호를, -ClusterCidr로 클러스터의 주소 범위를 지정할 수 있습니다. [기본 대시보드 주소](http://127.0.0.1:8765/)

프런트엔드 개발 중에는 Dashboard API를 기본 포트에서 실행하고 pnpm dev를 사용하면 Vite가 조회 요청을 전달합니다.

Linux에서는 Node.js, pnpm, Rust와 rrudrok 저장소 접근 권한을 준비한 뒤 아래처럼 실행합니다. 이 스크립트는 GUI와 Dashboard, IoC Worker를 빌드하고 결과 폴더를 엽니다. Indicators에서 API 키를 등록하면 다음 실행부터 같은 Linux 사용자 계정에서 자동으로 읽습니다.

~~~bash
pnpm install --frozen-lockfile
bash ./Start-Dashboard.sh /path/to/analysis --port 8765
~~~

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

## 기존 GUI와 실제 비교

원격 `main`의 `d73e6f7`과 이 브랜치를 같은 PC에서 각각 빌드해 같은 사건을 열었다. 브라우저에서 메뉴와 버튼을 눌러 FD 1의 Go 객체와 파이프, FD 6의 카운터, TID 66882의 명령 주소·스택 주소, Go 호출 프레임 5개, RS09의 패킷 필터까지 확인했다. 화면에 표시된 커널 필드 169건을 두 원본 LiME의 해당 위치에서 다시 읽어 같은 바이트인지 대조했다. 구형 v10 DB, 두 노드의 v11 DB, 잘못된 노드와 프로세스 조합도 검사했다. GUI 백엔드 작업공간 테스트 17개, TypeScript 타입 검사와 제품 빌드를 통과했다. Rust 정적 검사에서 나오는 기존 경고 7개의 내용은 main과 같았다. 새로 고친 Rust 파일은 형식 검사를 통과했다. [검증 결과](evaluation/memory_dashboard_results.json) · [독립 대조 코드](evaluation/verify_memory_api.py)

| 확인 항목 | 비교 결과 |
|---|---|
| 데모 외형 | Chrome에서 1440×900, 1024×768, 390×844 크기로 기존 메뉴 네 개를 열었다. 12개 화면의 모든 픽셀이 main과 같았다. |
| 실제 사건 화면 | 상단과 왼쪽 메뉴는 12개 화면 모두 픽셀이 같았다. Workload에는 근거로 이동하는 버튼과 작은 화면에서의 줄바꿈이 추가됐다. Network에는 패킷 필터 탭이 추가됐다. CFG 세 화면은 같았고 Indicators 데스크톱에서 한 픽셀의 색상값이 1만큼 달랐다. |
| 잘못된 조회 | 한 노드가 소유한 프로세스를 다른 노드와 함께 지정하거나 없는 프로세스를 지정한 10개 요청이 모두 404를 반환했다. 새 표가 없는 v10에서는 메모리 근거를 지원하지 않는다고 표시했다. |
| 조회 지연 | 네 언어 DB, Windows 로컬 서버, 디버그 빌드에서 1회 예열 후 7회 요청했다. 기존 워크로드 목록은 중앙값이 main 467 ms, 새 GUI 475 ms였다. 새 메모리 요약은 54 ms, Go 객체가 연결된 FD 한 행은 49 ms였다. 두 새 조회의 상위 95% 경계는 각각 72 ms와 71 ms였다. 여기에는 HTTP와 JSON 해석 시간이 들어간다. |

분석 결과 파일은 읽기 전용으로 열었다. 네 DB의 브라우저용 API를 확인하기 전후로 파일 전체의 SHA-256이 같았다. 표시할 수 없는 값은 원인과 함께 확인할 수 있다. 외부 평판 서비스를 사용하지 않고 이 검사를 수행했다.

## 개별 빌드

GUI 저장소에서 다음 명령으로 각 구성 요소를 개별 빌드할 수 있습니다.

~~~powershell
pnpm build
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

PowerShell에서 따로 Worker를 실행할 때도 같은 등록 키를 사용할 수 있습니다. GUI 저장소의 최상위 폴더에서 다음 명령으로 등록하거나 변경합니다.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Set-VirusTotalKey.ps1
~~~

별도 PowerShell에서 Worker를 직접 실행할 때는 Dashboard API와 같은 결과 폴더를 지정합니다. 별도 평판 DB를 사용한다면 두 실행 스크립트에 동일한 -IocDb 경로를 전달합니다. 기본 위치는 결과 폴더의 ioc.db입니다. -CaseId를 사용 중이면 Worker에도 같은 값을 전달합니다.

~~~powershell
$caseDir = Read-Host 'Dashboard에서 사용한 분석 결과 폴더 경로'
.\Start-IocWorker.ps1 -CaseDir $caseDir -Prepare
~~~

Prepare는 외부 조회 없이 ioc.db에 후보와 대상 여부를 저장합니다. 실제 조회를 시작하려면 Prepare를 Watch로 바꿉니다. API 키는 [VirusTotal 계정에서 발급](https://www.virustotal.com/gui/my-apikey)받습니다.

~~~powershell
.\Start-IocWorker.ps1 -CaseDir $caseDir -Watch
~~~

Worker는 환경 변수 VIRUSTOTAL_API_KEY_FILE, VIRUSTOTAL_API_KEY, 위에서 등록한 사용자 키 순서로 사용합니다. Windows에서 키를 등록하지 않았다면 기존처럼 실행 시 가려진 입력창에서 한 번 입력할 수 있습니다. 외부 키 파일은 UTF-8 텍스트이며 암호화되지 않으므로 저장소 밖에 두어야 합니다. Dashboard API에는 키 설정이 필요하지 않습니다. Indicators가 열린 동안 목록과 상세는 5초 간격으로 저장된 상태를 읽습니다.

사건 폴더를 매번 지정하지 않으려면 결과 상위 폴더를 감시합니다. Worker는 완료된 분석 결과를 발견하면 지표를 선별하고 사건별 ioc.db에 VirusTotal 조회 결과를 저장합니다. 사용자 키를 등록했다면 감시 프로세스를 다시 시작해도 키 입력이 필요하지 않으며, 모든 사건이 같은 요청 한도를 사용합니다. Dashboard API는 보여줄 사건의 CaseDir을 계속 지정합니다.

~~~powershell
$resultsRoot = Read-Host '러드럭 분석 결과를 모아 둔 상위 폴더 경로'
.\Start-IocWorker.ps1 -ResultsRoot $resultsRoot -Watch
~~~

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

GET 경로와 응답 필드는 Dashboard API 설계에, 별도 IoC Worker와 VirusTotal 연동은 IoC 조회 API 설계에 정리했습니다. [Dashboard API 설계](docs/BACKEND_DASHBOARD_API_설계.md) / [IoC 조회 API 설계](docs/IOC_API_설계.md)
