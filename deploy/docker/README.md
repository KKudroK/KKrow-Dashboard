# Docker 실행

현재 Compose는 GUI 정적 파일, Dashboard API, IoC Worker가 들어 있는 통합 이미지를 실행합니다. 사건 결과 폴더는 읽기 전용으로 연결하고, 호스트의 127.0.0.1에만 대시보드 포트를 공개합니다.

Docker 엔진을 실행하고 비공개 rrudrok 저장소를 읽을 수 있는 GitHub SSH 키를 빌드용 SSH 에이전트에 등록합니다. 첫 빌드에서는 기본 이미지, 패키지와 고정된 rrudrok 커밋을 내려받습니다. SSH 키는 빌드 중 에이전트를 통해 전달됩니다.

저장소 루트에서 analysis.db와 동반 근거가 들어 있는 결과 폴더를 지정합니다.

~~~powershell
$env:CASE_DIR = (Resolve-Path -LiteralPath (Read-Host '러드럭 분석 결과 폴더 경로')).Path
$env:CASE_ID = 'example-case'
docker compose up --build -d
~~~

기본 주소는 http://127.0.0.1:8765/ 입니다. 포트를 바꾸려면 실행 전에 DASHBOARD_PORT 환경 변수를 설정합니다. 상태와 로그는 다음 명령으로 확인합니다.

~~~powershell
docker compose ps
docker compose logs -f dashboard
~~~

Dashboard API는 등록된 VirusTotal 키로 IoC Worker를 시작합니다. Worker의 ioc.db, 요청 한도 DB, 등록한 키는 dashboard-state 볼륨에 저장됩니다. 새 볼륨으로 처음 실행하면 Worker가 해당 볼륨에 새 ioc.db를 만듭니다.

한 Compose 프로젝트에 한 사건을 연결합니다. 여러 사건을 동시에 열 때는 사건별로 CASE_DIR, CASE_ID, DASHBOARD_PORT와 Compose 프로젝트 이름을 지정합니다.

~~~powershell
docker compose -p example-case up --build -d
docker compose -p example-case down
~~~
