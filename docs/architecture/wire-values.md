# 내부 ID와 token

Werft의 부분들이 서로 주고받는 값의 표입니다. 무엇이라 부르는지, 어떤 모양인지, 로그에 남겨도 되는지를 값마다 적습니다.

앞 글자, 난수로 만드는 법, 가리는지는 코드의 정의 하나인 [`wire-values.ts`](../../packages/system/src/wire-values.ts)가 정합니다. 아래 표에서 "코드 이름"이 있는 줄은 그 정의의 값이고, 모양이나 가리는지가 정의와 다르면 [`wire-values.test.ts`](../../tests/wire-values.test.ts)가 실패합니다. 수명, 거두는 때, 저장하는 법은 값마다의 코드가 정합니다.

## 네 종류

| 종류 | 무엇인가 | 모양의 규칙 | 로그 | 새면 |
| --- | --- | --- | --- | --- |
| ID | 무엇을 가리키는 이름 | uuid, 또는 낱말 + uuid | 보통 보임. 사람이 쓴 글이 들어갈 수 있는 것은 남기지 않음 | 그것만으로는 아무것도 할 수 없음. 볼 권한은 따로 확인함 |
| 추적 번호 | 어디에서 온 일인지 찾는 번호 | `<무엇>-trace-` + 난수 43자 | 값마다 정함 | 허락에 쓰이지 않음. 남의 번호를 맞힐 수 없게 난수로 만듦 |
| 이용 token | 가진 쪽에게 정해진 일을 허락함. 대부분 짧고, API 키와 대화 서버 token은 오래감 | 소문자 앞 글자 + `_` + 난수 43자 | 가림. DB에는 해시만 | 끝나거나 거둘 때까지 그 일을 할 수 있음. 바로 거두고 새로 줌 |
| 비밀 키 | 오래 쓰고, 다른 값을 만들거나 바깥 서비스에 들어감 | 운영자나 바깥 서비스가 정함 | 가림. 저장하면 암호화, 비밀번호는 해시 | 가장 큼. 바꾸고, 그 키로 한 일을 확인 |

종류는 사람이 이해하기 위한 것입니다. 추적 번호라고 해서 저절로 로그에 드러내지 않습니다. 가리는지는 값마다 아래 표에 적습니다.

## 표를 읽는 법

- `<43자>`는 난수 32바이트를 base64url로 적은 것이고, `<64자 16진수>`는 32바이트를 16진수로 적은 것입니다.
- "읽기만"은 받는 쪽이 알아보고 가리지만 만들지 않는 모양입니다. 아직 만들지 않는 새 모양이거나, 이제 만들지 않는 옛 모양입니다. 새 모양은 읽고 가리는 릴리스가 먼저 나가고, 만드는 것은 그다음 릴리스부터입니다. 옛 모양은 그것을 만드는 버전이 더 돌지 않을 때 지웁니다.
- "해시만"은 DB에 원래 값이 없다는 뜻입니다.
- "가림"은 값이 로그에 나오면 안 된다는 뜻입니다. 앞 글자가 있는 값은 [`secret-rules.ts`](../../packages/system/src/secret-rules.ts)가 이 표의 앞 글자로 만든 규칙이 모양을 보고 지웁니다. 앞 글자가 없는 값은 모양으로 알아볼 수 없으므로 로그에 넣는 코드를 쓰지 않습니다.
- "남기지 않음"은 비밀은 아니지만 사람이 쓴 글이 들어갈 수 있거나 쓸 데가 없어 로그에 넣지 않는다는 뜻입니다.

## ID

| 이름 | 코드 이름 | 모양 | 만드는 곳 → 쓰는 곳 | 실리는 자리 | 저장과 수명 | 로그, 보이는 사람 |
| --- | --- | --- | --- | --- | --- | --- |
| 워크스페이스, 사용자, 팀, 에이전트, 세션의 ID | 없음 | `<uuid>` | api → 모두 | API, 콘솔 주소, 로그 | 그대로. 행이 있는 동안 | 보임. 공개 |
| 턴 번호 (turn ID) | 없음 | 에이전트 세션은 세션 안의 순번, 대화 서버의 턴은 `<uuid>` | api → 콘솔, SDK, worker, 대화 서버 | API, 이벤트 | 그대로 | 보임. 공개 |
| 턴 시도 ID (attempt ID) | `attemptId` | `att_<uuid>` | api → worker, 콘솔 | API 이벤트, 로그 | 그대로 | 보임. 공개 |
| 작업자 실행 ID (execution ID) | `executionId` | `exec-<uuid>` | 실행 배정기 → worker, Kubernetes | Pod 이름표, 로그 | 그대로 | 보임. 운영자 |
| 실행 시작 지문 | 없음 | `<64자 16진수>`. 저장된 해시를 다시 해시함 | api → 실행 배정기 | 실행 자원의 이름표 | 저장된 해시에서 계산 | 보임. 운영자 |
| 대화 서버 번호, 맡은 번호 (runtime ID, lease ID) | 없음 | `<uuid>` | 대화 서버, api → 서로 | `/conversation-runtime/*` 요청 | 그대로. 맡은 동안 | 보임. 운영자 |
| 요청 번호 (request ID) | 없음 | `<uuid>` | api → 부른 쪽 | `X-Request-Id`, 로그 | 감사 기록에 그대로 | 보임. 문의할 때 쓰는 번호 |
| 추적 ID (trace ID) | 없음 | `<32자 16진수>`. 세션과 턴에서 계산 | api, worker → 추적 수집기 | 추적 데이터 | 저장하지 않음 | 보임. 운영자 |
| 확인 요청 번호 | `approvalRequestId` | `req_<uuid>` | worker → 콘솔, Slack | API 이벤트 | 그대로 | 보임. 공개 |
| 도구 호출 번호 | 없음 | 모델이 정함 | 모델 → worker, 콘솔 | 확인 요청의 다른 칸 | 그대로 | 보임. 공개 |
| 접수 ID (receipt ID) | 없음 | `<uuid>` | api → 콘솔 | API | 그대로 | 보임. 공개 |
| 저장한 설정의 지문 (코드에 남은 옛 이름 release ID) | 없음 | `sha256:<64자 16진수>` | api가 설정의 내용에서 계산 | API의 옛 칸 | 옛 칸은 걷어 냄. 에이전트에 판(release)은 없고, 저장하면 바로 적용됨 | 보임. 화면과 공개 문서에 쓰지 않음 |
| 저장소 참조 (repository ref) | 없음 | `r1.<글자>` | api → SDK, 콘솔 | API | 저장하지 않음. 풀면 번호가 나옴 | 보임. 공개 |
| 이벤트 이어보기 위치 | `eventCursor` | `ev_<36진수>` | api → SDK, 콘솔, worker | `Last-Event-ID` | 저장하지 않음 | 보임. 뜻은 약속하지 않음 |
| 목록 이어보기 위치 (cursor) | 없음 | base64url로 적은 JSON | api → SDK, 콘솔 | 목록 API | 저장하지 않음 | 남기지 않음. 검색어가 들어가는 것이 있음 |
| 중복 방지 키 (idempotency key) | 없음 | 부르는 쪽이 정한 1~255자. SDK는 비우면 `<uuid>` | SDK, 사용자 → api | `Idempotency-Key` | 그대로. 부른 사람, 작업, 대상과 함께 견줌 | 남기지 않음. 무엇이든 들어올 수 있음 |
| 모델 호출 ID (exchange ID) | 없음 | `<uuid>` | proxy → api | `x-werft-exchange-id` | 사용량 기록에 그대로 | 보임. 내부 |
| 잠금 번호 (fence) | 없음 | `<uuid>` | db → 같은 일을 맡은 프로세스 | DB 안에서만 | 그대로. 맡은 동안 | 남기지 않음. 내부 |

## 추적 번호

| 이름 | 코드 이름 | 모양 | 만드는 곳 → 쓰는 곳 | 실리는 자리 | 저장과 수명 | 로그, 보이는 사람 |
| --- | --- | --- | --- | --- | --- | --- |
| 외부 접속 추적 번호 (egress trace ID) | `egressTraceId` | `egress-trace-<43자>` | api → worker → proxy | proxy 주소의 사용자 이름 자리. 비밀번호 자리는 늘 `none` | 해시만. 시도 동안 | 보임. 내부 |

## 이용 token: 사람이나 사용자의 프로그램이 가짐

| 이름 | 코드 이름 | 모양 | 만드는 곳 → 쓰는 곳 | 실리는 자리 | 저장과 수명 | 로그, 보이는 사람 |
| --- | --- | --- | --- | --- | --- | --- |
| API 키 | `apiKey` | `werft_<43자>`. 읽기만: `csp_<43자>` | api → 사용자의 프로그램 | `Authorization: Bearer` | 해시만. 비우면 90일. 최대는 개인과 에이전트 키 365일(없앨 수 있음), 조직 API 키 90일(없앨 수 없음). 옛 모양의 키도 만료나 폐기 전까지 되고 만료가 없는 것도 있어, 옛 모양을 지우지 않음 | 가림. 만들 때 한 번 보임 |
| 웹 로그인 token | `webLoginToken` | `aps_<43자>` | api → 브라우저 | 쿠키 `__Host-werft_session` | 해시만. 14일이고 쓰면 한 시간에 한 번 늘어남. 로그인부터 기본 90일까지 | 가림. 브라우저 안 |
| 비밀번호 재설정 token | `passwordResetToken` | `apr_<43자>` | api → 재설정하는 사람 | 재설정 링크, 만든 API의 답, 복구 명령의 출력. 쓸 때는 요청 본문 | 해시만. 60분, 한 번 | 가림. 만든 오너와 받은 사람 |
| 초대 token | `inviteToken` | `apv_<43자>` | api → 초대받은 사람 | 초대 링크 | 해시만. 7일, 한 번 | 가림. 만든 오너와 받은 사람 |
| 첫 설정 token | `setupToken` | `apb_<43자>` | 설치 명령 → 첫 관리자 | 첫 설정 링크 | 해시만. 24시간, 한 번 | 가림. 설치한 사람 |
| 로그인 서비스의 SCIM token | `directoryToken` | `wdt_<43자>` | api → 로그인 서비스의 SCIM 앱 | `Authorization: Bearer`. `/v1/scim/v2/<로그인 서비스>` 아래에서만 받음 | 해시만. 만료 없음. 새로 만들거나 자동 비활성화를 끄거나 서비스를 삭제하면 바로 못 씀 | 가림. 만들 때 한 번 보임 |
| 로그인 확인값 셋 (OIDC state, nonce, verifier) | `oidcCheck` | `<43자>` | api → 로그인 서비스 → api | state와 nonce는 로그인 주소, verifier는 코드를 바꿀 때. 셋 다 암호화한 쿠키 | DB에 저장하지 않음. 10분 | 가림. state와 nonce는 주소창에 잠깐 |
| 앱 연결 확인값 (Slack, GitHub, MCP의 state와 verifier) | `connectCheck` | `<43자>` | api → 각 서비스 → api | 돌아오는 주소 | state는 해시, verifier는 암호화. 10분, GitHub 앱은 60분 | 가림. 주소창에 잠깐 |
| GitHub App의 webhook 비밀 값 (오너가 새로 만들 때) | `githubWebhookSecret` | `<43자>` | api → GitHub | 보내지 않음. GitHub가 이 값으로 webhook에 서명하고 api가 확인 | 암호화. 바꿀 때까지 | 가림 |

## 이용 token: Werft의 부분끼리 씀

| 이름 | 코드 이름 | 모양 | 만드는 곳 → 쓰는 곳 | 실리는 자리 | 저장과 수명 | 로그, 보이는 사람 |
| --- | --- | --- | --- | --- | --- | --- |
| 실행 시작 token | `launchToken` | `wln_<43자>` | 실행 배정기 → worker → api | 환경 변수, 요청 본문, `Bearer`. Kubernetes에서는 그 Pod의 Secret | 해시만. 10분이고 자원을 기다리면 늘어남. 답을 잃으면 같은 시도가 다시 쓸 수 있고, 그때 앞의 실행 token을 거둠. worker의 첫 신호가 받아들여진 뒤에는 거절함. 엔진은 그 뒤에 뜸 | 가림. 내부 |
| 실행 token | `runToken` | `wsc_<43자>` | api → worker → api, 추적 수집 | `Bearer` | 해시만. 12시간이고, 살아 있다는 신호가 오면 늘어남 | 가림. 내부 |
| 환경 준비 token | `environmentToken` | `wev_<43자>` | api → 환경을 준비하는 worker → api, proxy | `Bearer`. 파일 보관소에는 S3 서명의 access key ID 자리 | 해시만. 그 준비가 끝날 때까지. 세션의 것은 아무것도 열지 못하고, 저장소는 첫 명령이 돌기 전에 닫힘 | 가림. 내부 |
| 모델 호출 token | `providerToken` | `wep_<43자>` | api → 에이전트 엔진 → proxy | `x-api-key` 또는 `Bearer` | 해시만. 실행 token과 함께 늘고 끝남 | 가림. 내부 |
| 저장소 token | `repositoryToken` | `wer_<43자>` | api → worker 안의 중계 → proxy. git은 중계 주소만 앎 | `Bearer` | 위와 같음 | 가림. 내부 |
| 파일 보관소 token | `objectStoreToken` | `weo_<43자>` | api → worker → proxy | S3 서명의 access key ID 자리 | 위와 같음 | 가림. 내부 |
| MCP token | `mcpToken` | `wem_<43자>` | api → 에이전트 엔진 → proxy | `Bearer` | 위와 같음 | 가림. 내부 |
| 패키지 받기 token | `packagesToken` | `wek_<43자>` | api → worker 안의 중계 → proxy. 도구는 중계 주소만 앎 | `Bearer` | 위와 같음 | 가림. 내부 |
| 내장 MCP 허가서 | `builtinMcpGrant` | `v1.<내용>.<서명>` | api → proxy → api | `Bearer` | 저장하지 않고 서명을 확인함. 60초 | 가림. 내부 |
| 대화 서버 token | `conversationRuntimeToken` | `wrt_<43자>` | api → 대화 서버 → api | `Bearer` | 해시만. 바꾸거나 떠날 때까지 | 가림. 운영자는 번호만 봄 |
| 대화 턴 token | `conversationTurnToken` | `wct_<43자>` | api → 대화 서버 → proxy | `x-api-key` | 해시만. 맡은 시간(150초)까지. 턴 자체는 120초 | 가림. 내부 |
| 대화 판단과 요약 token | `conversationCallToken` | `wec_<43자>` | api → proxy | `x-api-key` | 해시만. 2분, 모델 호출 하나에 묶임 | 가림. 내부 |
| 세션 제목 token | `titleToken` | `wet_<43자>` | api → proxy | `x-api-key` | 해시만. 2분 | 가림. 내부 |
| 성과 판정 token | `judgmentToken` | `wej_<43자>` | api → proxy | `Bearer` | 해시만. 판정을 맡은 동안 | 가림. 내부 |
| 웹 읽기 token | `webReadToken` | `wew_<43자>` | api → proxy | `Bearer` | 해시만. 30초, 주소 하나를 한 번 | 가림. 내부 |
| 관측 자료 token | `telemetrySenderToken` | `wts_<43자>` | Slack 서버, 실행 배정기, reconciler가 DB에서 직접 만듦 → api | 관측 자료를 받는 포트(4319)의 `Bearer`. 다른 요청에는 쓰지 못함 | 해시만. 한 시간이고 반이 지나면 새로 만듦 | 가림. 내부 |
| 대화 서버 안의 중계 키 | `conversationRelayKey` | `<64자 16진수>` | 대화 서버 → 같은 컨테이너의 엔진 | 컨테이너 안의 요청 | 메모리에만. 엔진 세션마다 하나 | 가림. 내부 |
| 엔진 관측 자료의 중계 키 | `telemetryRelayKey` | `<64자 16진수>` | worker, 대화 서버 → 같은 컨테이너의 엔진 | 컨테이너 안의 요청 주소 | 메모리에만. 엔진마다 하나 | 가림. 내부 |

## 비밀 키

| 이름 | 모양 | 만드는 곳 → 쓰는 곳 | 실리는 자리 | 저장과 수명 | 로그, 보이는 사람 |
| --- | --- | --- | --- | --- | --- |
| 암호화 마스터 키 `PLATFORM_SECRET_KEY` | 64자 16진수 | 운영자 → api, Slack 서버 | 환경 변수나 파일 | 저장하지 않음. 운영자가 바꿈 | 가림. 운영자 |
| proxy 확인 키 `EGRESS_AUTHORIZER_TOKEN` | 32자 이상 | 운영자 → api와 proxy | 환경 변수, `Bearer` | 저장하지 않음. 운영자가 바꿈. 바꾸는 동안만 api가 앞의 값(`EGRESS_AUTHORIZER_TOKEN_PREVIOUS`)도 받음 | 가림. 운영자 |
| 다른 키에서 계산한 키 | 32바이트 | api 안에서만 | 로그인 쿠키, 계정 연결 쿠키, 로그인 시도 집계, 내장 MCP 허가서의 서명, Slack 창의 메모(`private_metadata`)의 서명(창의 `external_id`) | 저장하지 않음. 원래 키를 바꾸면 함께 바뀜 | 가림. 없음 |
| 비서의 웹 주소를 견주는 키 | `<43자>` | api가 만들고 api와 Slack 서버가 씀 | 없음 | 암호화. 비서를 처음 켤 때 설치마다 하나. 마스터 키를 바꾸면 새 키로 다시 싸고, 값은 그대로 둠. 바꾸면 앞서 남긴 값과 견줄 수 없으므로 새로 만들지 않음 | 가림. 없음 |
| Kubernetes 서비스 계정 token | Kubernetes가 정함 | Kubernetes → 대화 서버, 실행 배정기, worker, api. worker의 것은 Werft에 등록하는 데만 쓸 수 있음 | 파일, `Bearer` | 저장하지 않음. Kubernetes가 바꿈 | 가림. 운영자 |
| 외부 접속 인증기관(CA)의 개인 키 | PKCS#8 | api가 만들고 api가 서명함. proxy로 가지 않음 | 없음 | 암호화. 730일. 바꾼 뒤 24시간은 옛 인증기관의 공개 인증서도 믿음 | 가림. 없음 |
| 외부 접속 서버 인증서의 개인 키 | PEM | proxy가 만들고 proxy만 씀. api에는 공개 키만 보냄 | 없음 | proxy 메모리에만. 프로세스마다 하나, 인증서는 24시간 | 가림. 없음 |
| 외부 서비스의 비밀 값 | 서비스마다 다름 | Slack, GitHub, 모델, MCP, 로그인 서비스 → 관리자가 등록 | 그 서비스로 가는 요청 | 암호화. 관리자가 바꿈. Slack 설정 token과 MCP 로그인은 저절로 갱신 | 가림. 넣을 때만 보이고 뒤에는 끝 네 글자. 모니터링의 키는 끝 글자도 보이지 않음 |
| 사용자 비밀번호 | 사용자가 정함 | 사용자 → api | 요청 본문 | Argon2id 해시만 | 가림. 없음 |

## 오가는 길

| 사이 | 약속 | 신분을 보이는 값 | 함께 가는 ID |
| --- | --- | --- | --- |
| worker → api | HTTP `/internal/worker/*` | 실행 시작 token이나 그 Pod의 Kubernetes 서비스 계정 token으로 시작하고, 그 뒤 실행 token | 실행, 시도, 세션, 턴 |
| 대화 서버 → api | HTTP 또는 Unix 소켓 `/conversation-runtime/*` | 대화 서버 token. 등록할 때는 Kubernetes 서비스 계정이나 Unix 소켓 | 대화 서버, 턴, 맡은 번호 |
| worker → proxy (정해진 서비스) | 모델 API, git, S3, MCP, 패키지 registry의 원래 모양 | 종류별 이용 token | 없음. token에서 찾음 |
| worker → proxy (그 밖의 사이트) | HTTP proxy | 출발 주소와 외부 접속 추적 번호 | 외부 접속 추적 번호 |
| proxy ↔ api | HTTP. 허락 묻기와 사용량 알리기 | proxy 확인 키 | 세션, 시도, 모델 호출 |
| Slack → api | 이벤트 API | 요청마다 새로 만드는 Slack의 서명 | Slack 팀, 채널, 이벤트 |
| api → Slack, GitHub | 각 서비스의 API | 봇 token, 앱 token | 저장소, 채널 |
| GitHub → api | webhook | 요청마다 새로 만드는 GitHub의 서명 | 전달, 저장소 |
| 콘솔 → api | HTTP, 이벤트 스트림 | 웹 로그인 쿠키 | 세션, 턴, 이어보기 위치 |
| 사용자의 프로그램 → api | HTTP | API 키 | 세션, 중복 방지 키 |
| api → proxy (판단, 요약, 제목, 판정) | 모델 API의 원래 모양 | 그 일에만 쓰는 token | 없음 |
| 실행 배정기 → Kubernetes, Docker | 각자의 API | 서비스 계정, 소켓 | 작업자 실행 ID |

## 이름과 모양의 규칙

- 새 이용 token은 소문자 앞 글자와 `_`로, 새 추적 번호는 `<무엇>-trace-`로 시작합니다. 이미 쓰는 앞 글자는 그대로 둡니다. DB, 감사 기록, 사용자의 프로그램에 저장된 값이 계속 되어야 하기 때문입니다.
- 이용 token과 추적 번호는 `mint()`로만 만듭니다. 다른 곳에서 난수를 뽑으면 `wire-values.test.ts`가 실패합니다. token이 아닌 난수(암호화 nonce, 인증서 번호, 파일 이름에 붙이는 글자)는 그 시험의 예외 표에 파일과 까닭을 적습니다.
- 앞 글자는 값을 어디로 보낼지 고르고 로그에서 가리는 데만 씁니다. 허락은 저장된 행이나 서명이 정합니다. API 키는 받은 글자 전체의 해시로 찾으므로 앞 글자로 거절하지 않습니다.
- 받는 쪽이 앞 글자로 갈래를 고르는 token은 두 모양을 모두 읽는 릴리스를 먼저 내보낸 뒤 만드는 모양을 바꿉니다. 새 앞 글자는 정의의 `reads`에 먼저 넣습니다.
- 가리는 규칙은 앞 글자만 보지 않습니다. 뒤가 40자 이상이고 대문자가 있는 것만 값으로 봅니다. `werft_slack_link`나 `werft_`로 시작하는 메트릭 이름은 비밀이 아니므로 남습니다.
- DB 열과 환경 변수의 이름은 이 규칙에 맞추려고 바꾸지 않습니다. 글에서는 아래의 말을 씁니다.

| 코드나 설정의 이름 | 글에서 쓰는 말 | 까닭 |
| --- | --- | --- |
| `claim_token`, `lease_token` 같은 DB 열 | 잠금 번호 (fence) | 두 곳이 같은 일을 하지 않게 하는 번호이고, 아무것도 허락하지 않음 |
| launch nonce, bootstrap nonce | 실행 시작 token | 한 번 쓰고 버리는 값이 아니라 허락하는 값 |
| `egress_report` (worker에게 주는 답의 칸, DB의 용도) | 외부 접속 추적 번호 | 어디에서 온 접속인지 찾는 번호이고, 아무것도 허락하지 않음 |
| `EGRESS_AUTHORIZER_TOKEN` | proxy 확인 키 | 오래 쓰는 비밀 키 |
| request ID | API 요청은 "요청 번호", 사람에게 묻는 요청은 "확인 요청 번호" | 같은 이름을 둘이 씀 |
| session | 에이전트 세션만 "세션". 나머지는 "웹 로그인", "실행 token" | 같은 이름을 셋이 씀 |
