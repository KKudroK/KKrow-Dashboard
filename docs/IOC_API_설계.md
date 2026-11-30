# IoC 조회 API 설계

## 역할과 데이터 흐름

rrudrok CLI의 분석이 끝난 결과 폴더를 GUI에 연결한다. Dashboard API의 증거 조회는 GET 요청으로 처리한다. VirusTotal 키 등록 요청은 로컬 POST 경로로 분리하고, 별도 IoC Worker를 시작한다.

1. IoC Worker가 읽기 전용 AnalysisReader의 indicator_candidates에서 지표와 근거 위치를 읽는다.
2. Worker가 지표를 정규화하고 외부 조회 가능 여부를 결정한다.
3. Worker가 새 지표나 캐시가 만료된 지표를 중복 없이 대기열에 넣고 VirusTotal API v3의 기존 보고서를 조회한다.
4. Worker가 지표, 근거 연결, 작업 상태, 조회 이력과 평판 요약을 ioc.db에 저장한다.
5. Dashboard API가 analysis.db와 ioc.db의 저장된 값을 읽어 GUI에 JSON으로 제공한다. GET 요청 자체는 외부 조회를 발생시키지 않는다.

이 문서의 대상은 기존 보고서 조회다. 파일 업로드, URL 제출, 재분석 요청은 포함하지 않는다. 사용자가 GUI에 입력한 API 키는 로컬 Dashboard API가 받아 Windows에서는 DPAPI로 암호화해, Linux에서는 사용자 전용 파일 권한(디렉터리 0700, 파일 0600)으로 저장한 뒤 Worker에 전달한다. Linux 저장 파일 자체는 암호화되지 않는다. 키 원문은 Dashboard API 응답, ioc.db, Git 저장소에 넣지 않는다.

## VirusTotal 조회 계약

| 로컬 지표 | 외부 요청 | 대상 조건 |
| --- | --- | --- |
| IP | GET https://www.virustotal.com/api/v3/ip_addresses/{ip} | 전역에서 라우팅 가능한 공인 IP |
| 도메인 | GET https://www.virustotal.com/api/v3/domains/{domain} | 공개가 확인되어 Worker 허용 목록에 정확한 호스트명이 지정된 도메인 |
| 파일 해시 | GET https://www.virustotal.com/api/v3/files/{sha256} | 복구한 전체 파일의 64자리 SHA-256과 완전한 해시 범위 |
| 전체 URL | 전체 URL 조회 없음 | 원본 URL은 로컬 근거로 보존한다. 절대 HTTP 또는 HTTPS URL에서 호스트를 별도 도메인 또는 IP 지표로 추출한 뒤 같은 로컬 필터를 적용한다. |

Worker는 각 요청에 x-apikey 헤더를 사용한다. 사설 IP, 루프백, 링크 로컬 주소, 내부 DNS 이름, 부분 파일 해시, Core 바이트와 원본 파일은 보내지 않는다. 조회 대상에는 민감한 정보가 들어 있지 않아야 한다. VirusTotal은 API로 조회한 IoC도 데이터셋에 추가할 수 있다고 안내한다.

허용 목록이 비어 있으면 모든 도메인을 로컬에 보존한다. Worker의 allow-domain 또는 PowerShell의 AllowDomain에는 공개가 확인된 전체 호스트명을 넣는다. 하위 도메인은 개별로 지정한다. ExcludeDomain에 지정된 내부 도메인과 하위 도메인의 제외 규칙이 허용 목록보다 우선한다.

VirusTotal에는 [URL 보고서 조회 경로](https://docs.virustotal.com/reference/url-info)도 있지만 현재 설계에서는 사용하지 않는다. 전체 URL의 경로와 쿼리에 사건 정보가 들어갈 수 있기 때문이다. 공용 API 키는 비상업 용도에만 사용할 수 있으므로 배포 형태에 맞는 이용 조건도 확인해야 한다.

공식 문서: [IP 보고서](https://docs.virustotal.com/reference/ip-info), [도메인 보고서](https://docs.virustotal.com/reference/domain-info), [파일 보고서](https://docs.virustotal.com/reference/file-info), [IoC 조회 시 데이터셋 포함 안내](https://docs.virustotal.com/reference/ip-info).

## 외부 응답과 작업 상태

200 응답에서는 data.type, data.id, data.attributes.last_analysis_stats, data.attributes.last_analysis_date를 읽는다. 분석 날짜는 UTC 시각으로 변환하고, 누락된 필드는 0으로 꾸미지 않고 값 없음으로 기록한다. 엔진별 전체 판정보다 악성, 의심, 무해, 미탐, 실패와 시간 초과 건수를 우선 보존한다. VirusTotal의 엔진 판정 건수는 메모리에서 확인한 행위의 증명이 아니다.

| HTTP 응답 | 저장 상태 | 처리 |
| --- | --- | --- |
| 200 | found | 평판 요약과 VirusTotal 분석 시각을 저장한다. 기본 캐시 유효 기간은 7일이다. |
| 404 | no_report | 보고서 없음으로 기록한다. 무해 판정으로 바꾸지 않는다. 기본 재조회 간격은 1일이다. |
| 429 | rate_limited | 오류 코드가 TooManyRequestsError이면 분당 제한이 풀린 뒤 재시도한다. QuotaExceededError이면 해당 할당량이 회복될 때까지 중지한다. |
| 401 또는 403 | configuration_error | 키 또는 권한 문제로 대기열을 멈추고 운영자에게 상태를 표시한다. |
| 503 또는 504 | retry_wait | 간격을 늘려 제한된 횟수만 재시도하고, 계속 실패하면 failed로 남긴다. |
| 그 밖의 4xx | failed | 오류 코드와 메시지를 기록하고 자동 반복 요청하지 않는다. |

캐시 유효 기간과 재시도 간격은 이 프로젝트의 운영 정책이다. 기본 Worker 설정은 최소 16초 간격과 하루 500회다. 별도 할당량은 Worker의 interval-secs와 requests-per-day 옵션으로 지정할 수 있다. 동일 PC의 Worker는 사용자 상태 디렉터리의 요청 한도 DB를 공유한다. 429 응답은 Retry-After와 VirusTotal 오류 코드를 참고하며, QuotaExceededError는 가장 이른 다음 UTC 날짜까지 기다린다. API 키 원문은 SQLite나 로그에 저장하지 않는다.

공식 문서: [응답 오류 코드](https://docs.virustotal.com/reference/errors), [공용 API 제한](https://docs.virustotal.com/reference/public-vs-premium-api), [할당량 처리](https://docs.virustotal.com/docs/consumption-quotas-handled), [파일 응답 필드](https://docs.virustotal.com/reference/files), [도메인 응답 필드](https://docs.virustotal.com/reference/domains-object).

## ioc.db 저장 계약

| 대상 | 필수 역할 |
| --- | --- |
| indicators | 종류와 정규화된 값으로 중복을 제거하고 지표 ID를 부여한다. |
| evidence_links | 분석 결과 ID, 원본 근거 ID와 지표 ID를 연결한다. 동일 지표의 여러 발견 위치를 보존한다. |
| lookup_jobs | 조회 가능 여부, 대기, 실행, 완료, 실패 상태와 다음 시도 시각을 기록한다. 새 지표 또는 캐시 만료 지표에만 작업 한 건을 만든다. |
| reputation_cache | 제공자, 지표 ID, 보고서 유무, 엔진 판정 집계, VirusTotal 분석 시각, 로컬 조회 시각과 캐시 만료 시각을 기록한다. |
| lookup_attempts | 작업 ID, 시도 시각, HTTP 상태, VirusTotal 오류 코드와 재시도 결과를 기록한다. API 키는 기록하지 않는다. |
| case_indicators | 사건별 지표, 조회 상태, 평판과 발견 근거를 결합해 Dashboard API에 제공하는 읽기용 뷰다. |

지표 ID는 정규화된 종류와 값에 대해 안정적이어야 한다. 사건과 지표의 관계는 별도로 저장한다. 원본 근거 ID는 analysis.db의 socket_id, session_id, drift_id와 연결되며, GUI에서 해당 근거 화면으로 돌아가는 데 사용한다.

Dashboard API가 읽는 Worker 뷰의 열은 다음과 같다. 시간은 ISO 8601 UTC 텍스트이고, stats_json은 판정 범주별 집계를 담은 JSON 객체 텍스트다. 행은 case_id와 run_id로 저장된 분석 결과에 연결된다.

| 뷰 | 열 |
| --- | --- |
| case_indicators | case_id, run_id, kind, value, lookup_status, report_status, stats_json, vt_analyzed_at, looked_up_at |
| case_lookup_activity | case_id, run_id, job_id, kind, value, lookup_status, attempted_at, next_attempt_at |

case_indicators에는 사건과 실행, 종류와 값의 조합마다 한 행을 넣는다. job_id는 문자열이다. 서버는 기본으로 결과 폴더의 ioc.db를 조회하며 시작 옵션으로 다른 파일을 마운트할 수 있다.

## Dashboard API의 조회와 키 설정 계약

기본 경로는 /api/v1이며 현재 마운트한 사건 하나를 조회한다. 응답은 application/json이다.

| 경로 | 쿼리 | 응답 |
| --- | --- | --- |
| GET /api/v1/indicators | kind, status, view=list 또는 activity, limit, offset | 목록은 items, total, limit, offset을 반환한다. 각 지표에는 id, kind, value, status, report_status와 요약 판정 건수를 넣는다. activity는 작업 ID, 상태와 최근 시도 시각을 반환한다. |
| GET /api/v1/indicators/{id} | 없음 | id, kind, value, status, report_status, stats, vt_analyzed_at, looked_up_at, evidence 목록을 반환한다. |
| GET /api/v1/virustotal/status | 없음 | 키 등록 여부, 저장 가능 여부와 방식, 이 Dashboard가 시작한 Worker의 실행 여부와 오류 상태를 반환한다. 키 원문은 반환하지 않는다. |
| POST /api/v1/virustotal/key | JSON의 key | 같은 로컬 Dashboard 출처에서만 허용한다. Windows에서는 DPAPI로 암호화하고 Linux에서는 사용자 전용 파일 권한으로 저장한 뒤 현재 사건의 Worker를 시작한다. |

lookup_status는 not_started, pending, running, completed, retry_wait, rate_limited, configuration_error, failed, local_only, excluded 중 하나다. ioc.db가 아직 없으면 로컬 후보는 not_started로 표시한다. report_status는 found, no_report 또는 null이다. 조회 중 상태와 보고서 유무를 한 필드에 섞지 않는다. stats는 VirusTotal이 제공한 판정 범주별 건수이며, 보고서가 없거나 조회하지 않았으면 null이다. vt_analyzed_at과 looked_up_at은 서로 다른 시각이다.

응답의 evidence 항목에는 근거 종류와 원본 근거 ID, 노드, Pod UID, PID, 파일 경로 중 실제로 확인된 값만 넣는다. 조회 실패와 근거 부재는 빈 결과나 악성 0건으로 바꾸지 않는다. GET 요청은 ioc.db를 변경하거나 Worker 작업을 새로 만들지 않는다.

잘못된 kind, status, view, limit, offset은 400, 없는 지표 ID는 404, 저장소를 읽을 수 없으면 503을 반환한다. 목록의 limit과 offset은 서버에서 상한을 검사한다.

## 현재 프런트엔드에 연결할 때

실제 Indicators 화면은 위 두 GET 응답을 5초마다 읽어 Worker가 커밋한 조회 상태와 평판을 표시한다. Worker 시작 시 조회 대상과 작업을 등록한다. 평판 데이터가 없는 경우에도 저장된 지표 후보와 원본 근거를 조회할 수 있다.

Worker는 backend/ioc-worker에서 별도 빌드하고 Dashboard가 현재 사건의 Watch 프로세스를 자동 시작한다. PowerShell에서 직접 실행할 때는 Start-IocWorker.ps1을 사용한다. Dashboard API와 Worker는 backend/ioc-candidates의 후보 읽기 코드와 backend/ioc-credentials의 로컬 키 저장 코드를 공유한다. Prepare는 후보를 저장하고 종료한다. Watch는 자체 대기열을 계속 처리한다. Docker 등에서 배포할 때는 VIRUSTOTAL_API_KEY_FILE도 사용할 수 있다.

이 계약에는 MITRE ATT&CK 조회가 없다.
