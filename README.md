# KKudroK 조사 대시보드

## 현재 분석 DB 지원 범위

기본 화면은 러드럭 Schema v13의 완료된 analysis.db를 읽습니다. Dashboard API는 시작할 때 스키마 버전과 view_state를 확인합니다. Workload, Processes, CFG, Sockets, Conntrack, Indicators, Activities 화면에서 노드와 Pod 범위를 지정하고 저장된 행의 상세 필드를 볼 수 있습니다. CFG 함수는 저장된 흐름과 호출 관계도 조회합니다.

실제 DB 조회는 /api/v1/v13/summary, /api/v1/v13/pods, /processes, /code, /sockets, /conntrack, /indicators, /activities 경로를 사용합니다. 각 목록은 20건씩 표시하며, 노드와 Pod 필터 및 화면별 검색을 지원합니다.

기존 관계 그래프와 평판 조회 예시는 ?demo=1 화면에만 남아 있습니다. 이 화면의 값은 예시 데이터이며, 아래의 화면별 사용법은 실제 Schema v13 DB 화면에 적용되지 않습니다.

Kubernetes 메모리 포렌식 결과를 탐색하는 React와 TypeScript 기반 프런트엔드입니다. 러드럭 Schema v13의 Pod, 프로세스, 코드 함수, 네트워크, 지표, 활동 기록을 조회합니다.

기본 화면은 러드럭 CLI가 저장한 결과를 표시합니다. Rust Dashboard API와 React 화면은 같은 로컬 주소를 사용합니다.

![KKudroK 대시보드의 Pod, 컨테이너, 프로세스 관계 그래프와 프로세스 상세](docs/images/dashboard.png)

### Indicators와 rrudrok 평판 결과 연동

VirusTotal 조회와 키 관리는 rrudrok이 담당합니다. GUI는 사건의 analysis.db를 읽기 전용으로 열어 관측 지표와 저장된 평판을 표시합니다. **관측 지표**에는 관측된 도메인과 악성 또는 의심 판정이 있는 관측 IP가 표시됩니다. **저장된 평판**에는 탐지 수와 관계없이 해당 분석 실행의 모든 IP 및 도메인 보고서가 표시됩니다. 상세 화면에서 판정별 엔진 수, VirusTotal 분석 시각, rrudrok 조회 시각과 연결된 관측 근거를 확인할 수 있습니다.

아래는 추후 rrudrok 작성기와 연동하기 위해 GUI가 지원하는 선택 테이블 형식입니다. 작성기는 성공적으로 받은 최신 VirusTotal 보고서 한 건을 분석 실행 및 정규화한 지표별로 저장합니다. 도메인은 소문자로 저장하고 끝의 점을 제거하며, IP는 표준 문자열로 저장합니다. stats_json은 VirusTotal last_analysis_stats 형식의 객체이며 각 값은 음수가 아닌 정수입니다. 집계가 없으면 NULL을 사용합니다. 시각은 UTC RFC 3339 문자열 또는 Unix 초로 읽을 수 있습니다.

~~~sql
CREATE TABLE ioc_reputation (
    run_id TEXT NOT NULL,
    indicator_kind TEXT NOT NULL CHECK (indicator_kind IN ('ip', 'domain')),
    indicator_value TEXT NOT NULL,
    stats_json TEXT,
    vt_analyzed_at TEXT,
    looked_up_at TEXT,
    PRIMARY KEY (run_id, indicator_kind, indicator_value)
);
~~~

테이블이 없는 기존 DB에서는 관측 근거를 계속 볼 수 있습니다. 평판 행이 없는 지표는 **평판 미저장**으로 표시합니다. GUI는 이 테이블을 생성하거나 갱신하지 않습니다.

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

서버가 Schema v13 분석 DB를 확인하고 주소를 출력하면 브라우저에서 엽니다. 기본 포트는 8765입니다. -CaseId로 화면에 표시할 사건 이름을, -Port로 포트 번호를 지정할 수 있습니다. [기본 대시보드 주소](http://127.0.0.1:8765/)

프런트엔드 개발 중에는 Dashboard API를 기본 포트에서 실행하고 pnpm --dir frontend dev를 사용하면 Vite가 조회 요청을 전달합니다.

Linux에서는 Node.js, pnpm, Rust와 rrudrok 저장소 접근 권한을 준비한 뒤 아래처럼 실행합니다. 이 스크립트는 GUI와 Dashboard를 빌드하고 결과 폴더를 엽니다.

~~~bash
pnpm --dir frontend install --frozen-lockfile
bash ./scripts/Start-Dashboard.sh /path/to/analysis --port 8765
~~~

### Docker로 실행

저장소 루트의 Compose에서 GUI Dashboard와 GUI BE를 별도 컨테이너로 실행합니다. [Docker 빌드와 배포 방법](deploy/docker/README.md)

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

1. **관측 지표**에서 유형과 상태로 IP와 도메인 후보를 좁힌 뒤 지표를 선택하면 오른쪽에 미리보기가 열립니다. URL에서 확인된 공개 호스트는 IP나 도메인 후보로 합칩니다.
2. **지표 상세**의 **발견 위치**에서 저장된 노드, Pod UID, PID 또는 파일 경로를 확인합니다. 소켓이나 세션 링크가 표시되면 **Network**의 원본 근거로 이동합니다.
3. **조회 현황**에서 Worker 작업 상태를 확인합니다. 저장된 평판 보고서와 조회 시각은 **지표 상세**에 표시됩니다.

v9처럼 지표 후보를 저장하지 않은 결과는 Indicators에서 가용 상태를 안내합니다.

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
| [docs](docs) | API 설계와 대시보드 스크린샷 |

## API 계약

현재 Schema v13 조회 경로는 위의 지원 범위를 기준으로 합니다.
