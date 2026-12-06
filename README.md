# KKudroK 조사 대시보드

KKudroK은 KKrow가 Kubernetes 메모리 덤프에서 복원한 결과를 읽는 웹 대시보드입니다. 완료된 analysis.db를 열면 Pod와 프로세스의 관계를 살펴보고, 네트워크 연결이나 함수에 어떤 근거가 남았는지 확인할 수 있습니다.

## Docker로 실제 분석 결과 열기

KKrow가 만든 **analysis.db**를 대시보드에서 열 수 있습니다. 실행 도구가 PC에서 결과 폴더를 찾고, 컨테이너 안의 **/case**에 읽기 전용으로 연결합니다. /case는 Docker 안에서 그 결과 폴더가 보이는 위치입니다. 화면과 백엔드는 태그 **2026.12.06-3aeb34f**의 통합 이미지 하나에 들어 있습니다. [GHCR 통합 이미지](https://github.com/orgs/KKudroK/packages/container/package/kkudrok-gui-standalone)

![KKrow 분석 결과를 실행 도구가 찾아 통합 컨테이너의 /case에 읽기 전용으로 연결하는 구조도](docs/images/gui-container-deployment.png)

### 1. 처음 한 번 준비하기

Linux 컨테이너를 실행할 수 있는 Docker와 **kkudrok-dashboard-launcher** 실행 파일을 준비합니다. 통합 이미지는 amd64와 arm64를 지원합니다.

<details>
<summary>저장소에서 실행 파일 만들기</summary>

Go 1.20 이상으로 저장소 최상위 폴더에서 실행하면 output 폴더에 실행 파일이 생깁니다.

**macOS, Linux**

~~~sh
go -C scripts/dashboard-launcher build -o ../../output/kkudrok-dashboard-launcher .
~~~

**Windows PowerShell**

~~~powershell
go -C scripts/dashboard-launcher build -o ../../output/kkudrok-dashboard-launcher.exe .
~~~

Windows에서 WSL의 Docker를 쓰는 경우 Ubuntu 터미널에서 Linux용 실행 파일을 사용합니다.

</details>

비공개 이미지를 처음 받으려면 패키지 읽기 권한이 있는 GitHub 계정으로 로그인합니다. GITHUB_USER를 본인의 GitHub 사용자 이름으로 바꾸고, 비밀번호 입력란에 read:packages 권한이 있는 클래식 토큰을 입력합니다. 통합 이미지는 첫 실행 때 Docker가 받습니다. [GitHub 패키지 로그인 안내](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-with-a-personal-access-token-classic)

~~~sh
docker login ghcr.io -u GITHUB_USER
~~~

### 2. 분석 결과 열기

이미 분석했다면 실행 파일을 **분석을 실행했던 폴더**에 두고 터미널에서 아래처럼 실행합니다. 도구가 KKrow에서 선택한 경로나 현재 폴더 또는 result 폴더의 analysis.db를 찾습니다. 완료된 Schema v13 결과 폴더를 사용하고, 함께 생성된 파일도 같은 폴더에 둡니다.

**macOS, Linux**

~~~sh
./kkudrok-dashboard-launcher
~~~

**Windows PowerShell**

~~~powershell
.\kkudrok-dashboard-launcher.exe
~~~

- **분석부터 한 번에 하려면** case.json이 있는 폴더에서 실행 명령 뒤에 **--case case.json**을 붙입니다. 실행 도구가 PC에 설치된 KKrow의 rrudrok 명령을 호출합니다. 분석이 끝나면 result 폴더를 연결하고, **-o**로 저장 폴더를 정했다면 그 폴더를 연결합니다. [KKrow 분석 사용법](https://github.com/KKudroK/rrudrok#readme)
- **예전에 만든 결과를 따로 모아뒀다면** 실행 명령 뒤에 **--search-root**와 상위 폴더 경로를 붙입니다. DB가 여러 개면 터미널에서 보고 싶은 결과의 번호를 고릅니다.

대시보드가 시작되면 같은 컴퓨터의 브라우저에서 엽니다. 종료할 때는 실행한 터미널에서 Ctrl+C를 누릅니다. [대시보드 열기](http://127.0.0.1:8765/)

기존 프런트엔드와 백엔드 이미지의 Compose 실행 및 빌드 방법은 별도 문서에서 볼 수 있습니다. [Docker 빌드와 배포](deploy/docker/README.md)

## 실제 DB에서 볼 수 있는 화면

| 화면 | 확인할 수 있는 내용 |
| --- | --- |
| **Workload Relation** | 노드를 고르고 Pod → 컨테이너 → 프로세스를 따라갑니다. 프로세스 상세에서 PID를 확인하고 **Open Network**로 해당 프로세스의 통신 기록을 엽니다. |
| **Provenance Graph** | 프로세스가 접근한 파일이나 소켓을 그래프에서 따라갑니다. 활동을 선택해 근거를 읽고, 캡처 전에 끝난 흔적과 메모리에 남아 있던 흔적, 캡처 당시 진행 중인 활동을 구분합니다. |
| **CFG** | 대상 프로세스와 함수를 선택해 기본 블록과 호출 관계를 봅니다. 복원된 의사코드가 있는 함수에서는 **View Pseudocode**를 열 수 있습니다. |
| **Network** | Pod 또는 상대 IP와 포트에서 연결을 찾습니다. **Evidence**에서 소켓과 conntrack 기록을, **TCP Queues**에서 수신과 송신 큐에 남은 바이트 수를 확인합니다. |
| **Indicators** | 사건에서 관측된 IP와 도메인 중 저장된 VirusTotal 평판에 악성 또는 의심 판정이 1건 이상인 지표를 표시합니다. 지표를 선택하면 판정 집계와 조회 시각을 확인하고, Observation Sources에서 스크롤해 전체 관측 근거를 볼 수 있습니다. |

## 소스에서 실행하기

아래 명령은 GUI 저장소의 최상위 폴더에서 실행합니다. 프런트엔드 도구는 Node.js 22.13 이상과 pnpm 11.25.0을 기준으로 합니다. 먼저 의존성을 설치합니다.

~~~sh
pnpm --dir frontend install --frozen-lockfile
~~~

### 실제 분석 결과로 개발하기

백엔드를 빌드하려면 Git, Rust 도구 체인과 C/C++ 빌드 도구가 필요합니다. 워크스페이스에 선언된 Rust 최소 버전은 1.89입니다. Windows에서는 MSVC C++ 빌드 도구를 사용합니다. Cargo는 KKrow 저장소의 고정 커밋에서 DB 조회 라이브러리를 받으므로 Git에 해당 저장소의 읽기 권한이 있어야 합니다. [백엔드 빌드 설정](backend/Cargo.toml)

**Windows PowerShell**에서 실행하면 결과 폴더 경로를 입력할 수 있습니다.

~~~powershell
$caseDir = Read-Host '분석 결과 폴더 경로'
.\scripts\Start-Dashboard.ps1 -CaseDir $caseDir
~~~

**Linux**에서는 마지막 인수를 실제 결과 폴더로 바꿉니다.

~~~bash
bash ./scripts/Start-Dashboard.sh /path/to/result
~~~

두 스크립트 모두 프런트엔드와 백엔드를 빌드합니다. 터미널에 Dashboard 주소가 표시되면 브라우저에서 엽니다. 기본 포트는 8765입니다. 화면을 수정하면서 확인하려면 서버를 기본 포트에 둔 채 다른 터미널에서 아래 명령을 실행합니다. 개발 서버가 조회 요청을 같은 백엔드에 전달합니다.

~~~sh
pnpm --dir frontend dev
~~~

서버를 띄우지 않고 개별 빌드만 하려면 아래 명령을 사용합니다. 기본 설정에서는 저장소와 같은 상위 폴더의 kkudrok_GUI-build/dist에 화면 파일이, kkudrok_GUI-build/rust/debug에 서버 실행 파일이 생성됩니다.

~~~sh
pnpm --dir frontend build
cargo build --locked --manifest-path backend/Cargo.toml -p rrudrok-dashboard
~~~

### DB 없이 예시 화면만 둘러보기

아래 명령은 개발 서버를 시작하고, 브라우저에서 예시 사건 **K-024**를 바로 엽니다. Workload Relation, CFG, Network, Indicators를 예시 데이터로 볼 수 있습니다. Provenance Graph를 보려면 위의 실제 분석 결과 실행 방법을 사용합니다.

~~~sh
pnpm --dir frontend run dev --open "/?demo=1"
~~~

## 저장소 구성

| 경로 | 내용 |
| --- | --- |
| [frontend](frontend) | React 대시보드와 프런트엔드 빌드 설정 |
| [backend/dashboard-api](backend/dashboard-api) | 결과 폴더에서 조사 화면에 필요한 데이터를 읽는 Rust 서버 |
| [scripts](scripts) | Docker 실행 도구와 소스에서 실행하는 스크립트 |
| [deploy/docker](deploy/docker) | 컨테이너 이미지 빌드, 프록시와 배포 설정 |
