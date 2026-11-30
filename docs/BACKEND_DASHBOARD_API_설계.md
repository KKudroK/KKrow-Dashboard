# 로컬 백엔드와 Dashboard API 설계

## 결정된 범위

이 문서는 CLI가 이미 만든 분석 결과를 GUI에서 읽는 계약이다. KernelDump와 PodDump가 수집하고 rrudrok CLI가 분석한다. Dashboard API는 완료된 결과를 조회해 JSON으로 바꾼다. 브라우저의 분석 시작, 덤프 수집, 보고서 생성, VirusTotal 재조회 명령은 포함하지 않는다. 증거 조회 API는 GET이며, VirusTotal 키 등록과 Worker 실행은 별도 로컬 POST 경로에서만 허용한다. MITRE ATT&CK 화면과 경로도 포함하지 않는다.

GUI 설계의 기술 선택에 맞춰 백엔드는 Rust, Axum, Serde를 사용하고 rrudrok-storage의 AnalysisReader를 호출한다. 백엔드는 AnalysisReader::open_for_dashboard로 완료된 조회 뷰만 연다. IoC Worker는 별도 프로세스로 analysis.db에서 후보를 읽고 ioc.db에 작업과 평판을 기록한다. Dashboard API는 키를 로컬에서 저장하고 Worker를 시작하지만 VirusTotal과 직접 통신하지 않는다.

    KernelDump / PodDump → rrudrok CLI → 완료된 analysis.db
                                      ↓
                              AnalysisReader
                                      ↓
    React GUI ← GET JSON ← Dashboard API ← 읽기 전용 ioc.db
                                      ↑
                       별도 IoC Worker가 ioc.db 갱신

## 메모리 근거 조회

모두 `GET /api/v1/memory/` 아래에 있다. 응답에 `case_id`, `run_id`가 포함된다. 클러스터인 경우 선택한 노드에 속하는 표를 읽는다. 여러 프로세스를 비교할 때 GUI가 반환한 `process_id`를 사용한다.

| 경로 | 자료와 기준 |
|---|---|
| `overview` | 선택한 범위의 FD 행·소켓 필터 소유자 행·스레드·고루틴 수와 노드별 가용 상태 |
| `resources` | 프로세스의 FD와 같은 실행에서 확인된 파일, 연결된 Go 객체 수와 근거, 파이프·이벤트 카운터 등 커널 필드 |
| `filters` | 소켓의 0이 아닌 필터 주소, 프로그램 주소·길이, 확인된 FD 소유자. 하나의 소켓을 여러 FD에서 확인하면 각 소유 행을 표시한다. |
| `threads` | Core 상태 기록의 TID·명령 주소·스택 주소, 같은 입력에서 맞는 함수·고루틴 구간, 기록의 원본 위치 |
| `stacks` | 해당 프로세스의 Go 작업, 스택 범위·기다림 사유·프레임 수, DB 안에 보관한 프레임 기록의 식별자와 해시 검사를 거친 함수 목록 |

목록은 `limit` 1~50과 `offset`으로 나누어 읽는다. `node`, `pod_uid`, `process_id`로 범위를 줄일 수 있다. `resources`에서는 `fd`나 `go_linked=true`, `filters`에서는 `fd`, `stacks`에서는 `goroutine_id`를 쓸 수 있다. 커널 필드 근거에는 입력 ID, 읽기 상태, 값, 필드 너비, 보존된 원본 바이트, 물리 주소와 LiME 내 위치가 들어간다. Core 기록에서는 Core 파일 안의 위치를 표시한다.

`available`은 선택한 범위에 해당 저장 표가 있다는 뜻이다. 목록이 0건인 경우와 필요한 표 자체가 빠진 `unavailable`을 구분한다. `partial`은 일부 노드나 항목에 해당 저장 표가 있는 경우다. 개별 필드의 읽기 상태는 목록의 가용 상태와 별개다. [실제 DB와 API 대조 코드](../evaluation/verify_memory_api.py)

## 실행과 저장소 경계

| 구성 | 소유 데이터와 책임 |
| --- | --- |
| rrudrok CLI | case.json 또는 .rrudrok.json의 입력을 분석하고 analysis.db와 근거 레코드를 만든다. |
| Dashboard API | 서버 시작 시 지정한 사건 결과 디렉터리 한 곳만 연다. AnalysisReader::open_for_dashboard를 통해 완료된 분석 결과를 읽고 화면별 응답으로 투영한다. 분석 파일을 수정하지 않는다. |
| IoC Worker | 분석 완료 후 지표 후보를 수집하고 외부 조회 결과를 ioc.db에 기록한다. 브라우저 요청과 독립적으로 동작한다. 세부 계약은 IOC_API_설계.md를 따른다. |
| React GUI | 같은 출처의 GET 응답을 표시한다. 화면 선택과 필터는 URL에 유지한다. |

버전 1은 서버가 시작할 때 사건 ID와 결과 디렉터리를 지정한다. case_id는 이 설정에서 가져오고 run_id는 analysis.db에서 읽는다. 브라우저가 파일 경로나 임의의 사건 디렉터리를 전달하는 기능은 두지 않는다. 서버는 127.0.0.1에 바인딩하고 정적 GUI 파일과 API를 같은 출처에서 제공한다. 다른 장치에서 접근해야 할 때는 별도 인증과 접근 제어를 설계한다.

analysis.db와 연결된 근거 파일은 CLI가 완료한 스냅샷으로 취급한다. API는 SQLite 읽기 전용 연결을 사용한다. ioc.db에는 Worker만 쓴다. API는 읽기 전용 연결로 Worker가 커밋한 상태를 조회한다. rusqlite 연결을 Axum의 비동기 공유 상태로 직접 돌리지 않고, 차단 작업 풀에서 요청별 읽기 연결을 연다. 분석 결과 디렉터리가 교체되면 기존 연결을 재사용하지 않고 새 스냅샷을 다시 연다.

백엔드 내부는 설정과 사건 마운트, AnalysisReader 어댑터, 화면별 JSON 투영, ioc.db 읽기, HTTP 라우터로 나눈다. 어댑터는 저장소의 선택자와 ID를 처리하고, 투영 계층은 근거가 확인된 필드만 내보낸다. HTTP 라우터는 필터 검증과 상태 코드, 페이지 크기 제한을 맡는다. 정적 파일 제공은 같은 프로세스에 둘 수 있지만 분석 로직을 포함하지 않는다.

구현 단위는 config, repository, projection, routes, ioc_reader로 나눈다. config는 한 사건의 결과 디렉터리와 로컬 바인드 주소를 검증한다. repository는 요청마다 AnalysisReader::open_for_dashboard를 열고 결과의 run_id를 확인한다. projection은 저장소 모델을 아래 JSON 계약으로 바꾼다. routes는 GET만 등록한다. ioc_reader는 ioc.db가 없을 때와 Worker가 갱신 중일 때를 구분해 읽는다.

## 공통 HTTP 계약

- 기본 경로는 /api/v1이다. 목록의 기본 limit은 50, 최대 limit은 200, offset 기본값은 0이다. 순서가 같은 요청은 같은 정렬 기준을 사용한다.
- 모든 시각은 ISO 8601 UTC 문자열로 반환한다. 관측되지 않은 값은 null로 두며 0이나 빈 문자열로 꾸미지 않는다.
- 응답의 case_id와 run_id는 현재 마운트한 분석 결과를 가리킨다. 목록 응답은 items, total, limit, offset을 사용한다. 상세 응답은 요청한 객체를 직접 반환한다.
- ID는 표시 이름이나 PID 대신 저장소의 키를 바탕으로 만든 불투명 문자열이다. 다중 노드에서 프로세스는 노드와 process_key의 조합으로 식별한다. URL 경로에 쓸 때는 인코딩한다.
- 잘못된 필터나 페이지 값은 400, 없는 ID는 404, 분석 결과가 아직 준비되지 않았거나 읽기 실패이면 503을 반환한다. 오류 본문은 error.code, error.message, case_id를 가진다.
- GET은 analysis.db, ioc.db, 작업 대기열, 외부 API를 변경하지 않는다. 모든 목록은 서버에서 페이지 크기와 응답 크기를 제한한다.

## 화면별 API

| 화면 | GET 경로 | 입력 | 핵심 응답과 원천 |
| --- | --- | --- | --- |
| 공통 헤더 | /api/v1/case | 없음 | case_id, run_id, overall_status, capture_windows, counts, features. AnalysisReader.summary와 nodes 사용. |
| Workload Relation | /api/v1/workloads | node, pod_uid, limit, offset | Pod, 컨테이너, 프로세스 계층과 각 안정 ID. pods와 processes를 결합한다. 전체 관계가 확인된 Pod를 먼저 배치한 뒤 페이지를 나눈다. |
| 프로세스 상세 | /api/v1/processes/{id} | 노드와 process_key로 만든 ID | PID, 런타임, Pod UID, 컨테이너 ID, 분석 상태. 저장된 프로세스 키와 정확히 일치하는 행을 사용한다. |
| 프로세스 목록 | /api/v1/processes | node, pod_uid, has_target, limit, offset | 저장된 프로세스 식별자와 소속. CFG 대상 선택에는 has_target=true를 사용한다. |
| CFG 함수 목록 | /api/v1/functions | target_id 필수, limit, offset | unit_id, 이름, 주소, 복원 표현 가용 상태. 프로세스 응답의 target_id로 대상을 지정한다. |
| CFG와 의사코드 | /api/v1/functions/{id} | view=cfg 또는 pseudocode | 저장된 블록과 간선 또는 복원 텍스트, 생성 상태와 한계. code의 detail 사용. |
| Network 개요 | /api/v1/network/summary | node, pod_uid | 소켓, TIME_WAIT, conntrack, ARP, 세션을 종류별로 분리한 건수. summary와 net, sessions 사용. |
| 통신 상대 | /api/v1/network/peers | node, pod_uid, scope, limit, offset | peer_id, ip, port, scope, socket_count. 목적지 IP와 포트 조합별로 소켓을 집계한다. |
| TCP 큐 | /api/v1/network/tcp-queues | node, pod_uid, process_id, peer_id, scope, socket_evidence_id, limit, offset | 큐 수치가 저장된 TCP 소켓과 필터 범위의 큐 합계. 상대 ID는 목적지 IP와 포트가 일치할 때 적용한다. |
| 통신 근거 목록 | /api/v1/network/evidence | peer_id, kind, protocol=tcp, limit, offset | 소켓, TIME_WAIT, conntrack, ARP, 세션, Unix 또는 CRI 제어 소켓, Pod 관계의 저장된 관측값. TCP 소켓 목록에는 데이터가 있는 FD를 포함한다. |
| 통신 근거 상세 | /api/v1/network/evidence/{id} | 근거 ID | 원본 저장소 ID, 소유 PID와 FD, 주소, 상태, 연결 가능한 지표 ID 중 확인된 값. |
| Indicators | /api/v1/indicators | kind, status, view=list 또는 activity, limit, offset | 지표 목록 또는 Worker 조회 현황. indicator_candidates와 ioc.db 읽기. |
| 지표 상세 | /api/v1/indicators/{id} | 지표 ID | 값, 조회 상태, 보고서 상태, 판정 건수, 시각과 원본 근거 링크. |

기존 GUI 설계 표의 /attack 경로는 제외한다. 실제 프런트엔드에는 Network의 세부 탭과 조회 현황이 있어서 /network/summary, /network/evidence/{id}, /case를 추가했다.

## 버전 1 JSON 필드 계약

| 응답 | 필수 필드 | 선택 또는 null 가능 필드 |
| --- | --- | --- |
| /case | case_id, run_id, overall_status, schema_version, counts, capture_windows, features | 분석 결과에 없는 노드 정보 |
| /workloads의 Pod | id, node_id, pod_uid, containers, processes_unattributed | pod_name, namespace, pod_ip, observation_ids |
| 컨테이너 | id, container_id, processes | container_name. 이름이 여러 값으로 관측된 그룹의 이름은 null |
| 프로세스 | id, process_key, host_pid, comm, match_status | target_id, runtime_family, runtime_version, container_id, container_name, pod_uid |
| /functions의 함수 | id, unit_id, target_id, name, representations | start_addr, end_addr, source_file, source_line |
| /functions/{id} | id, view, available, execution_history | cfg, pseudocode, reason 중 해당하는 값 |
| /network/peers의 상대 | id, address, socket_count, scope, evidence_ids | pod_uid, attribution_status |
| /network/evidence의 근거 | evidence_id, kind, node_id, source_record_id, details | owner_process_ids, fd, local, peer, peer_match, state, related_indicator_ids |
| /indicators의 지표 | id, kind, value, status, report_status, evidence_count | stats, vt_analyzed_at, looked_up_at |

목록의 total은 필터를 적용한 전체 건수이며 현재 페이지의 길이가 아니다. 각 증거 항목의 observed는 수집된 사실만 담는다. 없는 필드를 빈 텍스트로 채우지 않는다. 유효한 kind는 network에서 socket, timewait, conntrack, arp, session, control_socket, pod_relation이고 Indicators에서 ip, domain, sha256, url이다. 유효하지 않은 값은 400이다. control_sockets의 feature_status가 unavailable이면 해당 탭에도 그 상태와 이유를 전달한다.

예를 들어 함수 상세에서 CFG가 저장되지 않았다면 200 응답에 id, view=cfg, available=false, reason=representation_missing, cfg=null, execution_history=false를 보낸다. 함수 자체가 없을 때만 404다. 이를 통해 지원하지 않는 화면과 관측 건수 0을 구분한다.

## 주요 응답 필드

### 사건과 가용성

/case의 features에는 workload, cfg, network, indicators, reputation 각각의 available과 reason을 넣는다. 예를 들어 해당 프로세스에 코드 복원이 없으면 cfg.available이 false다. 저장되지 않은 기능을 빈 결과나 정상 0건으로 표시하지 않는다. overall_status가 partial인 결과는 조회할 수 있지만, 화면에는 부분 분석 상태를 표시한다.

### Workload Relation

Pod 목록과 집계는 UID별로 중복을 제거한다. 로컬 프로세스나 런타임 근거가 한 노드에서만 확인되면 해당 노드의 컨테이너와 프로세스를 연결한다. 근거가 없거나 여러 노드에서 확인되면 node_id와 node_name은 null이며 전체 노드 목록에서 확인할 수 있다. 소속이 확인된 Pod의 ID는 node_id와 pod_uid를 결합하고, 소속 미확인 Pod의 ID는 pod_uid에서 만든다. observation_ids는 같은 UID의 예전 관측 ID를 담는다.

프로세스는 container_id를 기준으로 컨테이너에 묶는다. 컨테이너 소속을 확인할 수 없는 프로세스와 Pod UID가 없는 프로세스는 각각 별도 그룹에 표시한다. 프로세스에는 process_id, process_key, host_pid, comm, runtime_family, runtime_version, match_status, target_id를 제공한다. 프로세스 조회는 노드와 저장된 프로세스 키를 결합한 ID를 사용한다.

### CFG

함수 목록은 프로세스 결과에 저장된 target_id를 정확히 일치시킨다. 여러 캡처를 합친 결과에서는 캡처별로 구분한 target_id를 사용한다. target_id가 없으면 400, 저장된 대상이 없으면 404다. 상세의 cfg에는 blocks, edges, calls, cfg_closed를 제공하고 pseudocode에는 code와 저장된 표현의 메타데이터를 제공한다. 저장된 표현이 없으면 available=false와 reason을 반환한다. CFG는 저장된 기본 블록 수에 맞게 그린다. execution_history는 false로 명시한다.

### Network

/network/peers의 socket_count는 정규화된 목적지 IP와 포트 조합별 소켓 레코드 수다. 포트가 저장되지 않은 소켓은 port=null 그룹에 속한다. scope는 loop, cluster, external_candidate, unknown 중 하나다.

/network/tcp-queues는 같은 노드와 네트워크 네임스페이스의 소켓 주소로 저장된 TCP 상태를 연결한다. socket_evidence_id를 전달하면 선택한 소켓의 큐만 읽는다. LISTEN 소켓은 큐 목록과 합계에서 제외한다. queue와 queue_totals는 receive_unread_bytes, send_not_sent_bytes, send_unacknowledged_bytes를 제공한다. 저장된 0은 숫자 0으로, 해당 범위에 저장된 값이 없으면 null로 반환한다. queue_totals는 페이지를 나누기 전에 필터 범위 안에서 저장된 값만 더한다.

상대별 통신 근거는 저장된 목적지 IP와 포트가 모두 일치할 때 peer_match=endpoint로 표시한다. conntrack은 원래 방향의 목적지를 비교한다. ARP는 같은 노드에서 IP만 일치할 때 peer_match=address_only로 표시하며 port는 null이다. 이 일치는 근거 탐색을 위한 필터이며 소켓 소유권이나 같은 통신에 속한다는 판정을 뜻하지 않는다. 포트를 구분할 수 없는 기존 IPv6 문자열은 상대 ID 연결에 사용하지 않는다.

### Indicators

지표 종류는 ip, domain, sha256, url로 정규화한다. 전체 URL은 로컬 근거로만 표시하며 외부 조회 대상에서 제외한다. lookup_status는 Worker 작업 상태이고 report_status는 found, no_report 또는 null이다. stats가 null이면 미조회 또는 보고서 없음이며 무해 0건과 다르다. vt_analyzed_at과 looked_up_at은 별개다. ioc.db가 아직 없으면 로컬 후보를 보여주되 lookup_status는 not_started, report_status는 null, /case의 reputation.available은 false로 반환한다. 조회 현황은 Worker가 기록한 작업만 읽는다.

## 저장소 연결과 현재 코드의 수정 지점

| 현재 확인된 상태 | 백엔드 연동 때 필요한 조치 |
| --- | --- |
| 완료 결과 읽기 진입점 구현 완료 | AnalysisReader::open_for_dashboard는 schema 10에서 dashboard_view_state=complete를 확인한다. 해당 표시가 없는 기존 결과는 view_state=complete일 때 연다. 미완료 결과는 거부하고 기존 AnalysisReader::open의 ATT&CK 검사 동작은 유지한다. 백엔드는 새 진입점을 사용한다. |
| SocketView의 근거 ID 노출 구현 완료 | SocketView.socket_id는 단일 노드의 저장소 ID와 클러스터 통합 카탈로그 ID를 반환한다. 클러스터에서 정확한 카탈로그 행을 찾지 못하면 null이다. Indicator 후보와 소켓 근거는 이 ID로 연결하고 주소 문자열로 연결하지 않는다. |
| pod_detail은 이름 또는 부분 일치로 첫 항목을 고르고 process_detail은 PID나 이름도 허용한다. | Dashboard API는 먼저 정확한 node_id와 pod_uid 또는 process_key를 확인하고 일치하는 결과만 돌려준다. 부분 일치 선택자를 API ID로 사용하지 않는다. |
| CodeUnitView.detail은 저장된 representation을 읽을 때만 채워진다. | 목록과 상세 호출을 분리한다. 상세에서 필요한 함수 한 건만 읽고 텍스트 크기를 제한한다. |
| 정확한 함수 상세 조회 구현 완료 | code_unit_detail은 노드, unit_id, target_id가 정확하게 일치하는 함수에서 저장된 표현을 조회한다. 표현 한 건의 읽기 상한은 2 MiB다. |
| 실제 결과 화면 연동 완료 | 기본 화면은 GET API를 사용한다. URL에는 process_id, function_id, evidence_id, indicator_id를 저장한다. 기존 예시 화면은 ?demo=1에서 열 수 있다. |

Dashboard API와 IoC Worker는 별도 패키지로 빌드한다. 두 패키지는 backend/Cargo.toml에서 커밋을 고정한 rrudrok-storage 의존성과 backend/Cargo.lock을 공유한다. Cargo는 rrudrok를 Git으로 가져오며, 첫 빌드에는 원본 저장소 읽기 권한이 필요하다.

## 실행과 구현 범위

Start-Dashboard.ps1에 결과 폴더를 전달하면 기본 주소 http://127.0.0.1:8765/에서 정적 GUI와 Dashboard API를 함께 제공한다. Node.js와 Cargo가 PATH에 있으면 GUI, Dashboard, IoC Worker를 소스에서 빌드하고, 둘 중 하나가 없으면 기존 빌드 파일로 시작한다. 키 등록 경로를 제외한 POST 요청은 405를 반환한다. 이전 버전 결과에도 Workload, CFG, Network가 저장된 범위에서 표시된다. 조회 가능한 지표 후보와 평판은 각 저장소의 가용 상태를 따른다.
