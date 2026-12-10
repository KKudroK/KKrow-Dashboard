# KKudroK 조사 대시보드

KKrow가 Kubernetes 메모리 덤프에서 복원한 분석 결과를 탐색하는 웹 대시보드입니다. 덤프 분석과 VirusTotal 조회는 KKrow에서 수행하며, 대시보드는 저장된 결과를 읽습니다.

[대시보드 실행](#대시보드-실행) | [IoC 연동](#분석-및-ioc-연동) | [주요 기능](#주요-기능)

![KKudroK 대시보드에서 Pod, 컨테이너, 프로세스의 연결 관계와 프로세스 상세를 확인하는 화면](docs/images/dashboard-overview.jpg)

## 주요 기능

| 메뉴 | 용도 |
| --- | --- |
| **Workload Relation** | 노드 → Pod → 컨테이너 → 프로세스 관계를 탐색하고, Lower / Upper 레이어로 실행 파일을 구분합니다. |
| **CFG** | 프로세스의 핵심 함수와 전체 함수를 탐색하고, 제어 흐름도와 복원된 의사코드를 확인합니다. |
| **Network** | 소켓, conntrack, TCP 큐, ARP, HTTP / TLS, Unix / CRI 통신 근거를 확인합니다. |
| **Provenance Graph** | Subject → Activity → Object 관계를 따라 파일 및 통신 활동과 복원 데이터, 메모리 근거를 확인합니다. |
| **Pod Diff** | 같은 워크로드의 복제본 Pod 간 프로세스, 파일, 네트워크와 메모리 데이터 차이를 비교합니다. |
| **Indicators** | 저장된 VirusTotal 악성 / 의심 판정을 우선 확인하고, 관련 Pod와 관측 근거를 추적합니다. |

**Process Memory Evidence**에서는 열린 FD와 커널 자원, 스레드 실행 위치, Go 호출 스택을 확인합니다.

## 준비 사항

- 대시보드 실행: Docker와 완료된 **Schema v13 분석 결과 폴더**가 필요합니다. Windows와 macOS는 Docker Desktop의 Linux 컨테이너를 사용합니다.
- IoC 평판 연동: **KKrow**, VirusTotal 계정의 API 키, 인터넷 연결이 필요합니다.
- 공개 컨테이너 이미지는 로그인 없이 받을 수 있으며 **amd64 / arm64**를 지원합니다.

이미 분석과 IoC 조회를 마쳤다면 [대시보드 실행](#대시보드-실행) 단계부터 진행합니다.

## 대시보드 실행

분석 결과 폴더의 이름이 result인 경우, **result 폴더가 들어 있는 상위 폴더**에서 실행합니다. 이미지가 없으면 Docker가 자동으로 내려받습니다.

~~~sh
docker run --rm -p 127.0.0.1:8765:8765 --mount "type=bind,source=./result,target=/case,readonly" ghcr.io/kkudrok/kkudrok-dashboard:2026.12.10-57a7b1f
~~~

폴더 이름이나 위치가 다르면 위 명령의 **source=./result**를 실제 결과 폴더 경로로 바꿉니다. 결과 폴더 안에 analysis.db가 있어야 합니다.

[http://127.0.0.1:8765/](http://127.0.0.1:8765/)에 접속합니다. 종료하려면 실행한 터미널에서 **Ctrl+C**를 누릅니다. 컨테이너는 결과 폴더를 **읽기 전용**으로 연결합니다.

## 분석 및 IoC 연동

### 1. 분석 결과 준비

아래 명령은 KKrow 실행 파일이 PATH에 등록된 환경을 기준으로 합니다. Windows에서 실행 파일을 현재 폴더에 두었다면 명령의 **kkrow**를 **.\kkrow.exe**로 바꿉니다.

덤프 입력을 연결한 **case.json**이 있는 폴더에서 입력을 검사합니다. case.json의 입력 경로는 해당 파일의 위치를 기준으로 해석됩니다.

~~~sh
kkrow analyze --case case.json --check-inputs
~~~

검사가 성공하면 분석을 실행합니다. 이미 완료된 분석 결과가 있다면 이 과정은 생략합니다.

~~~sh
kkrow analyze --case case.json -o result
~~~

완료 후 **result/analysis.db**가 생성됩니다. 함께 생성된 파일도 같은 결과 폴더에 유지합니다. 덤프 수집과 case.json 구성은 [KKrow 저장소](https://github.com/KKudroK/rrudrok)를 참고하세요.

### 2. VirusTotal API 키 등록

[VirusTotal](https://www.virustotal.com)에 가입하고 로그인한 뒤, [API Key 화면](https://www.virustotal.com/gui/my-apikey)에서 본인의 키를 확인합니다. [공식 API 키 안내](https://docs.virustotal.com/docs/please-give-me-an-api-key)

다음 명령을 실행하고 입력창에 키를 붙여 넣습니다. 입력한 키는 화면에 표시되지 않습니다.

~~~sh
kkrow ioc --key
~~~

키를 등록한 사용자 환경에서 다음 단계의 IoC 조회를 실행합니다. 대시보드 컨테이너에는 API 키를 전달하지 않습니다.

### 3. IoC 평판 조회

분석에 사용한 것과 같은 결과 폴더를 지정합니다.

~~~sh
kkrow ioc search -o result
~~~

KKrow가 분석 결과의 네트워크 IoC 후보를 대상으로 VirusTotal 평판을 조회하고, 결과를 **analysis.db**에 저장합니다. 대시보드는 저장된 평판을 관측 근거와 연결해 표시합니다.

- 아직 평판이 저장되지 않은 IoC를 조회하며, **기존에 저장된 평판은 재사용**합니다. 명령을 다시 실행해도 전체 항목을 강제로 재조회하지 않습니다.
- 기본 요청 간격은 **15초**이므로 후보가 많으면 시간이 걸립니다.
- API 키 오류나 사용량 제한은 KKrow 실행 결과에서 확인합니다.

**분석 → IoC 조회 → 대시보드 실행** 순서로 진행하면 조회 결과가 포함된 대시보드를 열 수 있습니다.

### 4. Indicators에서 확인

**Indicators**에는 관측된 IP와 도메인 중 저장된 VirusTotal 보고서에 **malicious 또는 suspicious 판정이 있는 항목**이 표시됩니다. 악성 판정 수가 많은 순서로 정렬하고, 동률이면 의심 판정 수를 비교합니다.

항목을 선택하면 판정 집계와 조회 시각을 볼 수 있습니다. **Observation Sources**에서 관측 노드와 관련 Pod를 확인하고 연결된 근거로 이동합니다.

목록이 비어 있다면 다음 사항을 확인합니다.

- 같은 결과 폴더에 대해 IoC 조회를 완료했는지 확인합니다.
- KKrow 실행 결과에 키 오류나 조회 실패가 없는지 확인합니다.
- 악성 / 의심 판정이 없는 항목은 Indicators 목록에 표시되지 않습니다.

대시보드에서 VirusTotal을 자동으로 재조회하지 않습니다. 추가 IoC 조회를 마친 뒤에는 대시보드를 다시 실행해 갱신된 결과를 확인합니다.

## 소스에서 실행

<details>
<summary>개발 환경과 실행 명령 펼치기</summary>

Node.js 22.13 이상, pnpm 11.25.0, Rust 1.89 이상, C/C++ 빌드 도구와 KKrow 저장소 읽기 권한이 필요합니다. 저장소 최상위 폴더에서 의존성을 설치합니다.

~~~sh
pnpm --dir frontend install --frozen-lockfile
~~~

**Windows PowerShell**

~~~powershell
.\scripts\Start-Dashboard.ps1 -CaseDir "[결과폴더]"
~~~

**Linux**

~~~bash
bash ./scripts/Start-Dashboard.sh "[결과폴더]"
~~~

**[결과폴더]**는 analysis.db가 있는 경로입니다. 기본 접속 주소는 [http://127.0.0.1:8765/](http://127.0.0.1:8765/)입니다. 이미지 빌드와 Compose 배포는 [Docker 문서](deploy/docker/README.md)를 참고하세요.

</details>
