# GUI 컨테이너 빌드와 배포

이 문서는 GUI 프런트엔드와 백엔드 이미지를 Compose로 실행하고 빌드하는 방법을 다룹니다. [통합 이미지로 실행](../../README.md#docker로-실제-분석-결과-열기)

| Compose 서비스 | 역할 | 연결 |
| --- | --- | --- |
| dashboard | Nginx가 React 화면을 제공하고 조회 요청을 백엔드로 전달합니다. | 호스트의 127.0.0.1:8765 → 컨테이너의 8080 |
| gui-backend | Rust Dashboard API가 완료된 Schema v13 분석 결과를 읽습니다. | Compose 내부 주소 gui-backend:8765. 호스트의 결과 폴더는 이 컨테이너의 /case에만 읽기 전용으로 연결됩니다. |

두 이미지는 GUI를 배포합니다. 덤프 분석과 VirusTotal 평판 수집은 호스트의 KKrow CLI가 담당하며, GUI는 결과 폴더에 저장된 내용을 표시합니다.

## GHCR 프런트엔드와 백엔드 이미지로 실행

저장소 최상위 폴더의 compose.yaml 옆에 .env를 만듭니다. CASE_DIR은 완료된 analysis.db가 있는 결과 폴더입니다.

~~~dotenv
KKUDROK_IMAGE_TAG=2026.12.05-6ce70b2
CASE_DIR=./result
~~~

두 비공개 패키지를 읽을 수 있는 GitHub 계정으로 ghcr.io에 로그인한 뒤 같은 폴더에서 실행합니다. [GitHub 패키지 로그인 안내](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-with-a-personal-access-token-classic)

~~~sh
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml pull
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml up --no-build --wait --wait-timeout 300
~~~

사용을 마치면 아래 명령으로 종료합니다. [대시보드 열기](http://127.0.0.1:8765/)

~~~sh
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml down
~~~

## 설정과 실행 확인

compose.yaml과 같은 위치의 .env에서 아래 값을 설정할 수 있습니다.

| 변수 | 용도 |
| --- | --- |
| CASE_DIR | 필수. 완료된 analysis.db와 동반 파일이 있는 호스트 폴더입니다. 상대 경로는 compose.yaml 위치를 기준으로 해석합니다. |
| KKUDROK_IMAGE_TAG | GHCR 실행 시 두 이미지에 적용할 배포 태그입니다. 소스 빌드에서는 생략하면 local을 사용합니다. |
| CASE_ID | 화면에 표시할 사건 이름입니다. Compose 기본값은 case입니다. |
| DASHBOARD_PORT | 브라우저로 접속할 호스트 포트입니다. 기본값은 8765입니다. |

배포 이미지로 실행했을 때 화면이 열리지 않으면 저장소 최상위 폴더에서 두 컨테이너의 상태와 로그를 확인합니다.

~~~sh
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml ps -a
docker compose -f compose.yaml -f deploy/docker/compose.ghcr.yaml logs --tail=50 gui-backend dashboard
~~~

- **백엔드 시작 오류**가 나면 CASE_DIR 바로 아래에 analysis.db가 있는지 확인합니다. 백엔드는 스키마 버전이 13이고 마지막 분석 실행의 view_state가 complete인 DB를 엽니다. Linux에서는 컨테이너 사용자(UID 10001)가 결과 폴더에 접근하고 파일을 읽을 수 있어야 합니다.
- **포트를 이미 사용 중**이면 .env에 DASHBOARD_PORT=8766을 추가하고 실행 명령을 다시 사용합니다. 브라우저에서도 변경한 포트로 접속합니다.
- **다른 컴퓨터에서 접속**하려면 서버의 기본 포트가 서버 내부에서만 열려 있으므로 SSH 포트 전달을 사용합니다. 아래 명령을 사용자 컴퓨터에서 실행한 뒤 접속합니다. [대시보드 열기](http://127.0.0.1:8765/)

~~~sh
ssh -N -L 8765:127.0.0.1:8765 user@deployment-host
~~~

여러 사건을 동시에 열려면 사건마다 CASE_DIR과 DASHBOARD_PORT를 다르게 설정하고, docker compose -p 뒤에 사건별 프로젝트 이름을 지정합니다.

## 소스에서 이미지 빌드

저장소 최상위 폴더에서 실행합니다. 기본 compose.yaml에는 빌드 설정이 들어 있습니다. 백엔드 빌드 시 Cargo가 고정된 버전의 rrudrok-storage를 받으므로, 비공개 KKrow 저장소를 읽을 수 있는 SSH 키를 빌드용 SSH 에이전트에 등록합니다.

예를 들어 compose.yaml 옆의 .env에 아래 값을 지정하면 이미지 이름은 kkudrok/gui-dashboard:local-build와 kkudrok/gui-backend:local-build가 됩니다.

~~~dotenv
KKUDROK_IMAGE_TAG=local-build
CASE_DIR=./result
~~~

~~~sh
docker compose build
docker compose up --no-build --wait --wait-timeout 300
~~~

### 로컬 Git 저장소를 백엔드 빌드에 쓰는 경우

고정 커밋을 포함한 KKrow bare 저장소가 있으면 그 경로를 빌드에 전달할 수 있습니다. 아래는 linux/amd64 예시입니다. 이어서 같은 .env로 프런트엔드를 빌드하고 실행합니다.

~~~bash
docker buildx build --load --platform linux/amd64 --target gui-backend \
  --build-context rrudrok-snapshot=/path/to/rrudrok.git \
  --tag kkudrok/gui-backend:local-build --file deploy/docker/Dockerfile .
docker compose build dashboard
docker compose up --no-build --wait --wait-timeout 300
~~~

## 빌드한 이미지를 파일로 전달하기

빌드한 컴퓨터에서 이미지 두 개를 한 파일에 저장합니다. 이 방법은 같은 CPU 아키텍처의 배포 서버로 옮길 때 사용할 수 있습니다.

~~~sh
docker image save -o kkudrok-gui.tar kkudrok/gui-dashboard:local-build kkudrok/gui-backend:local-build
~~~

배포 서버에 이미지 파일과 저장소의 compose.yaml을 복사합니다. compose.yaml 옆에 .env를 만들고 KKUDROK_IMAGE_TAG=local-build와 서버의 CASE_DIR을 지정한 뒤 같은 폴더에서 실행합니다.

~~~sh
docker image load -i kkudrok-gui.tar
docker compose up --no-build --pull never --wait --wait-timeout 300
~~~

## 새 버전을 GHCR에 게시하기

linux/amd64와 linux/arm64를 모두 빌드할 수 있는 Buildx 빌더를 사용합니다. ghcr.io에는 두 패키지의 쓰기 권한이 있는 계정과 write:packages 권한의 클래식 토큰으로 로그인합니다. 백엔드 빌드에는 KKrow 저장소를 읽을 수 있는 SSH 에이전트도 필요합니다. [Docker 멀티플랫폼 빌드 안내](https://docs.docker.com/build/building/multi-platform/)

저장소 최상위 폴더의 Bash에서 새 버전 태그를 입력합니다. 두 이미지에 같은 새 태그를 사용합니다.

~~~bash
read -r -p '게시할 새 버전 태그 입력 > ' tag
docker buildx build --platform linux/amd64,linux/arm64 --target gui-dashboard \
  --tag "ghcr.io/kkudrok/kkudrok-gui-dashboard:${tag}" --file deploy/docker/Dockerfile --push .
docker buildx build --platform linux/amd64,linux/arm64 --target gui-backend --ssh default \
  --tag "ghcr.io/kkudrok/kkudrok-gui-backend:${tag}" --file deploy/docker/Dockerfile --push .
~~~

게시 후 두 태그에 linux/amd64와 linux/arm64 항목이 모두 있는지 확인합니다.

~~~bash
docker buildx imagetools inspect "ghcr.io/kkudrok/kkudrok-gui-dashboard:${tag}"
docker buildx imagetools inspect "ghcr.io/kkudrok/kkudrok-gui-backend:${tag}"
~~~
