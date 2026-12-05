# KKudroK 조사 대시보드

KKudroK은 Kubernetes 메모리 포렌식 결과를 탐색하는 조사 대시보드입니다. React 화면과 Rust Dashboard API를 통해 러드럭 Schema v13에 저장된 Pod, 프로세스, 코드 함수, 네트워크, 지표와 활동 기록을 조회합니다.

## 빠른 시작

### GHCR 이미지로 실행

Docker와 Docker Compose를 준비합니다. Windows와 macOS에서는 Docker Desktop에서 Linux 컨테이너를 실행합니다. 배포 태그는 **2026.12.05-6ce70b2**이며, 프런트엔드와 백엔드 모두 linux/amd64 및 linux/arm64 이미지를 제공합니다. [프런트엔드 패키지](https://github.com/orgs/KKudroK/packages/container/package/kkudrok-gui-dashboard), [백엔드 패키지](https://github.com/orgs/KKudroK/packages/container/package/kkudrok-gui-backend)

![KKudroK GUI 컨테이너와 analysis.db 읽기 전용 마운트 구조](docs/images/gui-container-deployment.png)

#### 1. 분석 결과 준비

러드럭 CLI는 컨테이너 밖에서 실행합니다. 새로 분석하려면 rrudrok init case.json으로 템플릿을 만들고, case.json에 수집한 덤프와 해당 커널의 ISF 경로를 지정합니다. 아래 명령은 GUI 저장소의 최상위 폴더에서 실행하는 예입니다.

~~~shell
rrudrok analyze --case case.json -o result
~~~

분석이 끝나면 result/analysis.db가 생성됩니다. 완료된 Schema v13 결과를 이미 가지고 있다면 해당 결과 폴더를 사용합니다.

#### 2. Compose 설정

[compose.yaml](compose.yaml)과 [deploy/docker/compose.ghcr.yaml](deploy/docker/compose.ghcr.yaml)을 저장소의 폴더 구조에 맞춰 준비합니다. compose.yaml 옆에 .env 파일을 만들고 CASE_DIR에 analysis.db가 들어 있는 폴더를 지정합니다. ./result는 compose.yaml 옆의 result 폴더를 가리킵니다.

~~~dotenv
KKUDROK_IMAGE_TAG=2026.12.05-6ce70b2
CASE_DIR=./result
~~~

#### 3. 이미지 받기와 실행

비공개 패키지를 받으려면 두 패키지의 읽기 권한이 있는 GitHub 계정으로 로그인합니다. GITHUB_USER에는 GitHub 사용자 이름을, 비밀번호 입력에는 read:packages 권한이 있는 클래식 토큰을 사용합니다. [GitHub 패키지 인증 안내](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-with-a-personal-access-token-classic)

~~~shell
docker login ghcr.io -u GITHUB_USER
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml pull
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml up --no-build --wait --wait-timeout 300
~~~

지정한 태그의 이미지 두 개를 이미 받았다면 마지막 실행 명령부터 사용합니다.

시작이 끝나면 [대시보드 열기](http://127.0.0.1:8765/)에서 결과를 확인합니다. Compose는 결과 폴더를 백엔드의 /case에 읽기 전용으로 연결합니다. [Docker 빌드와 배포 방법](deploy/docker/README.md)

## 현재 분석 DB 지원 범위

기본 화면은 러드럭 Schema v13의 완료된 analysis.db를 읽습니다. Dashboard API는 시작할 때 스키마 버전과 view_state를 확인합니다. 화면별로 저장된 행의 상세 정보와 관련 필터를 제공합니다. CFG 함수는 저장된 흐름과 호출 관계도 조회합니다.

Indicators는 관측 지표와 저장된 평판을 함께 표시합니다.

기존 관계 그래프와 평판 조회 예시는 ?demo=1 화면에만 남아 있습니다. 이 화면의 값은 예시 데이터이며, 아래의 화면별 사용법은 실제 Schema v13 DB 화면에 적용되지 않습니다.

기본 화면은 러드럭 CLI가 저장한 결과를 표시합니다. Rust Dashboard API와 React 화면은 같은 로컬 주소를 사용합니다.

### Indicators와 rrudrok 평판 결과 연동

Indicators는 analysis.db에 관측 출처가 있는 IP와 도메인을 표시합니다. VirusTotal 조회와 키 관리는 rrudrok CLI에서 수행합니다. 대시보드는 저장된 보고서가 있는 지표의 상세 화면에 판정 집계와 시각을 표시합니다.

현재 ioc_reputation 테이블은 indicator_kind와 normalized_value를 복합 기본 키로 사용합니다. last_analysis_stats에 판정 집계를, last_analysis_date와 fetched_at에 각각 분석 시각과 조회 시각을 Unix 초로 저장합니다. 예전 형식의 DB에서는 run_id로 현재 분석 실행을 선택하고 indicator_value, stats_json, vt_analyzed_at, looked_up_at을 읽습니다.

## 소스에서 실행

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

서버가 Schema v13 분석 DB를 확인하고 주소를 출력하면 브라우저에서 엽니다. 기본 포트는 8765입니다. -CaseId로 화면에 표시할 사건 이름을, -Port로 포트 번호를 지정할 수 있습니다. [기본 대시보드 주소](http://127.0.0.1:8765/)

프런트엔드 개발 중에는 Dashboard API를 기본 포트에서 실행하고 pnpm --dir frontend dev를 사용하면 Vite가 조회 요청을 전달합니다.

Linux에서는 Node.js, pnpm, Rust와 rrudrok 저장소 접근 권한을 준비한 뒤 아래처럼 실행합니다. 이 스크립트는 GUI와 Dashboard를 빌드하고 결과 폴더를 엽니다.

~~~bash
pnpm --dir frontend install --frozen-lockfile
bash ./scripts/Start-Dashboard.sh /path/to/analysis --port 8765
~~~

## 화면별 사용법

이 절은 ?demo=1 예시 화면의 기존 동작을 설명합니다. 현재 실제 DB 화면은 위의 Schema v13 지원 범위를 기준으로 사용합니다.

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

1. **Observed Indicators**에서 실제 관측된 IP와 도메인을 유형별로 확인합니다. URL에서 확인된 호스트도 목록에 포함됩니다. 같은 지표는 정규화한 값으로 묶고 관측 출처는 상세에서 확인합니다. 저장된 평판이 있으면 평판 필터도 표시됩니다.
2. **Indicator Details**에서 노드, Pod UID, PID, 출처 테이블과 레코드 ID를 확인합니다. VirusTotal 판정 집계와 분석 및 조회 시각은 analysis.db의 ioc_reputation에서 읽습니다. 저장된 평판이 없으면 관측 기록만 표시합니다.
3. 평판을 수집하려면 rrudrok CLI에서 결과 디렉터리를 선택하고 API 키를 등록한 다음 조회를 실행합니다. Dashboard는 완료된 analysis.db를 읽기 전용으로 엽니다.

~~~text
rrudrok use ./result
rrudrok ioc --key
rrudrok ioc search
~~~

## 개별 빌드

GUI 저장소에서 다음 명령으로 각 구성 요소를 개별 빌드할 수 있습니다.

~~~powershell
pnpm --dir frontend build
cargo build --locked --manifest-path backend/dashboard-api/Cargo.toml
~~~

빌드하면 GUI 저장소에 인접한 kkudrok_GUI-build 폴더 아래 dist에 정적 파일이, rust/debug에 실행 파일이 생성됩니다. 이미 빌드된 파일을 사용하려면 Dashboard 실행 파일에 결과 폴더와 정적 파일 폴더를 전달합니다.

~~~powershell
$caseDir = Read-Host '러드럭 분석 결과 폴더 경로'
& ..\kkudrok_GUI-build\rust\debug\rrudrok-dashboard.exe --case-dir $caseDir --gui-dir ..\kkudrok_GUI-build\dist --port 8766
~~~

## 코드 구성

| 경로 | 구조도에서 맡는 역할 |
| --- | --- |
| [frontend](frontend) | GUI Dashboard의 React 화면, 이미지, 폰트와 빌드 설정 |
| [frontend/src/V13Dashboard.tsx](frontend/src/V13Dashboard.tsx) | Schema v13 분석 결과 화면과 Dashboard API 연결 |
| [backend/dashboard-api](backend/dashboard-api) | GUI BE의 Schema v13 Dashboard API |
| [backend](backend) | Dashboard API의 Rust 작업공간과 Schema v13 저장소 의존성 |
| [scripts](scripts) | Windows와 Linux의 로컬 실행 스크립트 |
| [deploy/docker](deploy/docker) | GUI Dashboard와 GUI BE의 이미지 빌드, API 프록시, 배포 방법 |
| [compose.yaml](compose.yaml) | 저장소 루트에서 실행하는 Compose 설정 |
| [docs](docs) | 대시보드 이미지 자료 |
