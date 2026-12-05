# Docker 빌드와 배포

현재 소스의 기본 GUI는 러드럭 Schema v13의 완료된 analysis.db를 읽습니다. Indicators는 같은 DB의 관측 지표와 rrudrok이 ioc_reputation에 저장한 VirusTotal 평판을 표시합니다. GUI 컨테이너에는 VirusTotal 키나 별도의 평판 저장 볼륨을 설정할 필요가 없습니다.

| Compose 서비스 | 역할 |
| --- | --- |
| dashboard | GUI Dashboard. Nginx가 React 파일을 제공하고 /api/v1 요청을 GUI BE에 전달합니다. 호스트의 127.0.0.1:8765가 기본 접속 주소입니다. |
| gui-backend | GUI BE. Schema v13 Dashboard API가 내부 네트워크에서 요청을 받습니다. |

rrudrok CLI가 먼저 호스트에서 Schema v13 분석 결과를 생성합니다. Compose는 그 폴더를 GUI BE의 /case에 읽기 전용으로 연결합니다.

## 소스에서 빌드하고 실행

Docker 엔진을 실행하고 비공개 rrudrok 저장소를 읽을 수 있는 GitHub SSH 키를 빌드용 SSH 에이전트에 등록합니다. GUI BE의 첫 빌드는 Cargo에 고정된 rrudrok 커밋을 가져옵니다. 빌드용 SSH 에이전트는 GUI BE를 빌드할 때 사용합니다.

빌드 머신에 고정 커밋을 포함한 로컬 bare 저장소가 있다면 빌드 입력으로 전달할 수 있습니다. Cargo는 같은 고정 커밋과 잠금 파일을 사용합니다.

~~~bash
docker buildx build --load --platform linux/amd64 --target gui-backend \
  --build-context rrudrok-snapshot=/path/to/rrudrok.git \
  --tag kkudrok/gui-backend:release-1 --file deploy/docker/Dockerfile .
~~~

저장소 루트에서 analysis.db와 동반 근거가 들어 있는 결과 폴더를 지정합니다.

~~~powershell
$env:CASE_DIR = (Resolve-Path -LiteralPath (Read-Host '러드럭 분석 결과 폴더 경로')).Path
$env:CASE_ID = 'example-case'
docker compose up --build --wait --wait-timeout 300
~~~

Linux에서는 CASE_DIR과 CASE_ID를 export로 설정한 뒤 같은 Compose 명령을 실행합니다. 포트를 바꾸려면 DASHBOARD_PORT 환경 변수를 설정합니다.

기본 주소를 열고 CASE_ID와 실제 분석 내용이 표시되는지 확인합니다. [대시보드 열기](http://127.0.0.1:8765/)

~~~powershell
docker compose ps
docker compose logs -f dashboard gui-backend
~~~

## 빌드한 이미지로 서버에서 실행

빌드 환경에서 KKUDROK_IMAGE_TAG에 배포 버전을 지정한 뒤 두 이미지를 묶습니다. 배포 서버에 compose.yaml, 이미지 묶음, 분석 결과 폴더를 전달합니다. 이미지 묶음에는 분석 데이터가 포함되지 않습니다.

~~~bash
export KKUDROK_IMAGE_TAG=release-1
export CASE_DIR=/path/to/completed/analysis
docker compose build
docker save -o kkudrok-gui.tar kkudrok/gui-dashboard:release-1 kkudrok/gui-backend:release-1
~~~

배포 서버에서 같은 태그를 사용합니다. CASE_DIR에는 서버에서 읽을 수 있는 분석 결과의 경로를 지정합니다.

~~~bash
docker load -i kkudrok-gui.tar
export KKUDROK_IMAGE_TAG=release-1
export CASE_DIR=/srv/rrudrok/example-case/analysis
export CASE_ID=example-case
docker compose up --no-build --wait --wait-timeout 300
~~~

다른 컴퓨터에서는 SSH 포트 전달을 사용한 뒤 브라우저에서 http://127.0.0.1:8765/ 를 엽니다.

~~~bash
ssh -N -L 8765:127.0.0.1:8765 user@deployment-host
~~~

한 Compose 프로젝트에 한 사건을 연결합니다. 여러 사건을 동시에 열 때는 사건별로 CASE_DIR, CASE_ID, DASHBOARD_PORT와 Compose 프로젝트 이름을 지정합니다.

## 비공개 GHCR 이미지로 실행

프런트엔드와 백엔드의 배포 태그는 **2026.12.05-6ce70b2**입니다. 두 이미지가 linux/amd64와 linux/arm64를 제공하므로 Docker가 호스트 CPU에 맞는 버전을 선택합니다.

저장소 루트에서 compose.yaml 옆에 .env 파일을 만듭니다. CASE_DIR에는 완료된 analysis.db가 들어 있는 폴더를 지정합니다.

~~~dotenv
KKUDROK_IMAGE_TAG=2026.12.05-6ce70b2
CASE_DIR=./result
CASE_ID=example-case
~~~

패키지 읽기 권한이 있는 GitHub 계정과 read:packages 권한이 있는 클래식 토큰으로 ghcr.io에 로그인한 뒤 저장소 루트에서 실행합니다.

~~~bash
docker login ghcr.io -u GITHUB_USER
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml pull
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml up --no-build --wait --wait-timeout 300
~~~

새 버전을 게시할 때는 패키지 쓰기 권한으로 로그인한 뒤 검증한 두 이미지에 같은 버전 태그를 붙여 비공개 GHCR 패키지에 올립니다.

~~~bash
version=NEW_RELEASE_TAG
for image in gui-dashboard gui-backend; do
  docker tag "kkudrok/$image:$version" "ghcr.io/kkudrok/kkudrok-$image:$version"
  docker push "ghcr.io/kkudrok/kkudrok-$image:$version"
done
~~~
