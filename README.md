# KKrow Dashboard

![KKudroK 대시보드에서 Pod, 컨테이너, 프로세스의 연결 관계와 프로세스 상세를 확인하는 화면](docs/images/dashboard-overview.jpg)

[KKrow](https://github.com/KKudroK/KKrow)의 분석 결과를 확인할 수 있는 웹 대시보드입니다.


## 주요 기능


| 메뉴 | 용도 |
| --- | --- |
| **Workload Relation** | Node → Pod → 컨테이너 → 프로세스 관계를 탐색하고, 컨테이너 이미지에 포함된 프로그램(Lower)과 컨테이너 실행 이후 추가되거나 변경된 프로그램(Upper)을 구분합니다.|
| **CFG** | 프로세스의 함수를 탐색하고, 제어 흐름도와 복원된 의사코드를 확인합니다. |
| **Network** | Socket, conntrack, TCP Queue, ARP, HTTP / TLS, Unix / CRI 통신 근거를 확인합니다. |
| **Provenance Graph** | 프로세스나 Pod 등의 주체(Subject), 읽기, 쓰기, 송수신 등의 활동(Activity), 파일이나 통신 상대 등의 대상(Object)을 연결해 보여주며, 각 활동의 복원 데이터와 메모리 근거를 확인합니다. |
| **Pod Diff** | 같은 워크로드의 Replica Pod 간 프로세스, 파일, 네트워크와 메모리 데이터 차이를 비교합니다. |
| **Indicators** | 바이러스 토탈 API를 활용한 발견된 의심 판정 정보를 확인합니다.|

## 준비 사항

- 대시보드 실행: KKrow 도구 분석 결과 폴더
- IoC 평판 연동: VirusTotal 계정의 API 키가 필요합니다.


이미 분석과 IoC 조회를 마쳤다면 [대시보드 실행](#대시보드-실행) 단계만 진행합니다.

## 대시보드 실행

컨테이너 이미지는 [GitHub Packages의 kkudrok-dashboard](https://github.com/orgs/KKudroK/packages/container/package/kkudrok-dashboard)에서 제공합니다. 패키지 페이지에서 버전별 태그와 amd64 / arm64 이미지를 확인할 수 있습니다.


1. **이미지 내려받기**

   ~~~sh
   docker pull ghcr.io/kkudrok/kkudrok-dashboard:2026.12.10-57a7b1f
   ~~~

2. **Docker 경로와 분석 결과 폴더 Mount 하기**

   내 PC의 분석 결과 폴더를 컨테이너 내부의 **/case**에 연결합니다. 아래는 결과 폴더가 **C:/cases/demo/result**인 경우의 경로 예시입니다.

   | PC의 경로 예시 | 컨테이너 내부 경로 |
   | --- | --- |
   | C:/cases/demo/result | /case |
   | C:/cases/demo/result/analysis.db | /case/analysis.db |

   결과 폴더에는 **analysis.db**가 있어야 하며, 함께 생성된 파일도 그대로 유지합니다. 다음 단계의 실행 명령에서 이 폴더를 **읽기 전용**으로 연결합니다.

3. **Dashboard 띄우기**

   아래 명령의 **source=C:/cases/demo/result**를 실제 분석 결과 폴더 경로로 바꿔 실행합니다.

   ~~~sh
   docker run --rm -p 127.0.0.1:8765:8765 --mount "type=bind,source=C:/cases/demo/result,target=/case,readonly" ghcr.io/kkudrok/kkudrok-dashboard:2026.12.10-57a7b1f
   ~~~

   결과 폴더가 현재 터미널 위치의 result 폴더라면 **source=./result**로 지정해도 됩니다.

   실행 후 [http://127.0.0.1:8765/](http://127.0.0.1:8765/)에 접속합니다. 종료하려면 실행한 터미널에서 **Ctrl+C**를 누릅니다.

## 분석 및 IoC 연동

### 1. VirusTotal API 키 등록

[VirusTotal](https://www.virustotal.com)에 가입하고 로그인한 뒤, [API Key 화면](https://www.virustotal.com/gui/my-apikey)에서 본인의 키를 확인합니다. [공식 API 키 안내](https://docs.virustotal.com/docs/please-give-me-an-api-key)

다음 명령을 실행하고 입력창에 키를 붙여 넣습니다. 입력한 키는 화면에 표시되지 않습니다.

~~~sh
kkrow ioc --key
~~~

키를 등록한 사용자 환경에서 다음 단계의 IoC 조회를 실행합니다. 대시보드 컨테이너에는 API 키를 전달하지 않습니다.

### 2. IoC 평판 조회

분석에 사용한 것과 같은 결과 폴더를 지정합니다.

~~~sh
kkrow ioc search -o result
~~~

KKrow가 분석 결과의 네트워크 IoC 후보를 대상으로 VirusTotal 평판을 조회하고, 결과를 **analysis.db**에 저장합니다. 대시보드는 저장된 평판을 관측 근거와 연결해 표시합니다.

- 아직 평판이 저장되지 않은 IoC를 조회하며, **기존에 저장된 평판은 재사용**합니다. 명령을 다시 실행해도 전체 항목을 강제로 재조회하지 않습니다.
- 기본 요청 간격은 **15초**이므로 후보가 많으면 시간이 걸립니다.
- API 키 오류나 사용량 제한은 KKrow 실행 결과에서 확인합니다.

**분석 → IoC 조회 → 대시보드 실행** 순서로 진행하면 조회 결과가 포함된 대시보드를 열 수 있습니다.

### 3. Indicators에서 확인

![VirusTotal 악성 및 의심 판정이 있는 IP 목록](docs/images/indicators-overview.jpg)

![선택한 IP의 VirusTotal 판정과 관련 Pod 관측 근거](docs/images/indicators-detail.jpg)

**Indicators**에는 관측된 IP와 도메인 중 저장된 VirusTotal 보고서에 **malicious 또는 suspicious 판정이 있는 항목**이 표시됩니다. 악성 판정 수가 많은 순서로 정렬하고, 동률이면 의심 판정 수를 비교합니다.

항목을 선택하면 판정 집계와 조회 시각을 볼 수 있습니다. **Observation Sources**에서 관측 노드와 관련 Pod를 확인하고 연결된 근거로 이동합니다.

목록이 비어 있다면 다음 사항을 확인합니다.

- 같은 결과 폴더에 대해 IoC 조회를 완료했는지 확인합니다.
- KKrow 실행 결과에 키 오류나 조회 실패가 없는지 확인합니다.
- 악성 / 의심 판정이 없는 항목은 Indicators 목록에 표시되지 않습니다.

대시보드에서 VirusTotal을 자동으로 재조회하지 않습니다. 추가 IoC 조회를 마친 뒤에는 대시보드를 다시 실행해 갱신된 결과를 확인합니다.
