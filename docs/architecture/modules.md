# 모듈 지도

## 층

층은 셋입니다.

- 1층: LLM API (Werft 밖, BYOK)
- 2층: Kiel (세션 실행: 격리된 run, 제어, 강제, 복구)
- 3층: Wache (상시)

| 층 | 하는 일 |
| --- | --- |
| LLM API | Werft가 부르는 모델 API. Werft 밖에 있고, 설치한 쪽이 자기 key로 잇는다(BYOK) |
| Kiel | 세션을 격리해 돌리고, 제어하고, 한도·권한을 강제하고, 끊겨도 되살리는 실행 기반 |
| Wache | 늘 켜져 있는 층. 듣기(Slack intake), 판단(attention loop, 대화 runtime), 말하기(outbox), 세션 띄우기(spawn_task), 둘러보기를 맡는다. 앞으로 들어올 일 루프도 여기에 둔다 |

## import 방향

Kiel은 Wache를 import하지 않습니다. Wache는 Kiel을 쓸 수 있습니다. Kiel과 Wache가 같이 써야 하는 것은 Kiel이나 그 아래 공용 폴더에 둡니다.

곁 모듈(`agents`, `access-control`, `extensions`, `memory`)은 Kiel과 Wache를 import하지 않습니다. 타입과 `ports/`도 검사합니다. 곁 모듈이 위층의 기능을 써야 한다면 자기 `ports/`에 필요한 인터페이스를 선언하고 위층에서 구현을 연결합니다.

`Lotse`(`handoffs`)는 Kiel과 곁 모듈을 쓰고, Wache는 `Lotse`를 씁니다. Kiel과 곁 모듈은 `Lotse`를 import하지 않고, `Lotse`는 Wache를 import하지 않습니다. 거꾸로 불러야 하는 일은 부르는 쪽이 `ports/`에 인터페이스를 두고 `packages/db/src/entry/`가 구현을 끼웁니다.

`tests/architecture.test.ts`의 L1 시험은 `contracts`, `platform`, `db`, route 층(`apps/control-host/src/api/routes`)의 도메인 폴더를 아래 표의 모듈 칸에 따라 검사합니다. `apps/worker`는 패키지 전체를 Kiel로 봅니다. 걸침, 공용 폴더, 도메인 폴더 밖의 파일, 시험 파일과 그 밖의 Kiel 패키지는 제외합니다.

패키지 진입점을 거쳐도 가져온 이름을 선언한 파일까지 확인합니다. `tests/architecture.baseline.ts`에는 남아 있는 파일 쌍을 Kiel → Wache(`kielToWacheImports`)와 곁 모듈 → Kiel·Wache(`sideToLayerImports`)로 나눠 기록합니다. 두 목록은 줄기만 합니다.

## 곁 모듈

곁 모듈은 층이 아니고, 여러 층이 씁니다.

| 곁 모듈 | 하는 일 | 폴더 |
| --- | --- | --- |
| Kollegium | 에이전트 명부(정의, release, 관리 팀, 채널 연결 설정) | `agents` |
| Musterrolle | 누구인지 확인하고, 해도 되는지 판정하고, 그 판정을 기록 | `access-control` |
| Takelage | 스킬, 원격 MCP 서버, HTTP API 연결을 등록하고 검사해 에이전트에 제공한다 | `extensions` |
| Logbuch | 에이전트 기억: 종류(agent, channel, person), 범위 판정, 세션에 넣기, 쓰기, 콘솔에서 보기와 고치기, 보존. 이것은 맡을 범위이고, 지금 코드에는 에이전트 기억 폴더의 거두기·되돌리기·격리 풀기·영구 삭제, 받지 않은 기록 목록, 세션의 attempt와 대화 turn에 폴더를 펴는 길이 있음 | `memory` |
| Lotse | 에이전트 사이의 협업: 세션이나 대화의 에이전트가 다른 에이전트에게 일을 맡기고 답을 돌려받는다 | `handoffs` |

Werft는 제품 전체의 이름이고, 바깥에 내놓는 유일한 이름입니다.

## 이름 규칙

코드의 폴더, 패키지, 파일 이름에는 기능 이름만 씁니다. 코드명은 도메인 폴더를 묶는 이름이고, 저장소에서는 이 문서가 정합니다. 바깥(API, 화면, 문서 사이트, Slack, 모델이 읽는 글)에는 Werft만 나옵니다. 옛 프로젝트를 출처로 적은 주석, 변경 기록, migration, 시험 자료에는 옛 이름이 남아 있습니다.

`tests/module-map.test.ts`가 아래 두 표를 실제 패키지와 폴더에 맞춥니다. 패키지나 도메인 폴더를 더하거나 옮기는 PR은 같은 PR에서 이 표를 고칩니다.

아래 두 표의 모듈 칸에는 층과 곁 모듈의 이름, 그리고 다음 넷을 씁니다.

- Werft: 제품 표면(화면, 문서 사이트, client)
- 걸침: 두 모듈 이상의 책임이 한 곳에 있음
- 미정: 소속을 아직 정하지 않음
- 공용: 모든 도메인이 쓰는 것

## 패키지

<!-- packages:begin -->
| 패키지 | 모듈 |
| --- | --- |
| `apps/egress-proxy` | Kiel |
| `apps/worker` | Kiel |
| `packages/adapters/execution/kubernetes` | Kiel |
| `packages/adapters/execution/local-docker` | Kiel |
| `packages/adapters/forge/github` | Kiel |
| `packages/adapters/runtimes/claude` | Kiel |
| `packages/adapters/runtimes/claude-codec` | Kiel |
| `packages/adapters/runtimes/codec-kit` | Kiel |
| `packages/adapters/runtimes/codecs` | Kiel |
| `packages/adapters/runtimes/registry` | Kiel |
| `packages/runtime-core` | Kiel |
| `packages/storage` | Kiel |
| `apps/control-host` | 걸침 |
| `packages/adapters/chat/slack` | 걸침 |
| `packages/contracts` | 걸침 |
| `packages/db` | 걸침 |
| `packages/platform` | 걸침 |
| `apps/docs` | Werft |
| `apps/web` | Werft |
| `packages/client` | Werft |
| `packages/core` | Werft |
| `packages/react` | Werft |
| `packages/ui` | Werft |
| `packages/observability` | 공용 |
| `packages/system` | 공용 |
| `packages/testkit` | 공용 |
<!-- packages:end -->

`contracts`, `platform`, `db`, `control-host` 네 패키지는 모듈이 아니라 코드 층(계약, 도메인, DB, 앱)입니다. 위의 세 층과는 다른 말입니다. 이 넷 안에서는 아래 도메인 폴더가 단위입니다.

## 도메인 폴더

도메인 폴더는 네 코드 층의 첫 폴더입니다: `packages/contracts/src`, `packages/platform/src`, `packages/db/src`, `apps/control-host/src/api/routes`. 한 도메인의 폴더 이름은 모든 코드 층에서 같습니다. 그 바로 아래에 놓인 파일은 공용입니다.

<!-- domains:begin -->
| 도메인 폴더 | 모듈 | 있는 코드 층 | 비고 |
| --- | --- | --- | --- |
| `action` | Kiel | contracts · platform · db · route | 내장 github MCP 서버 코드(`action/github`)가 여기 있음 |
| `api` | Kiel | contracts | 공개 API 계약면 |
| `catalog` | Kiel | platform |  |
| `checkpoints` | Kiel | platform · db |  |
| `decision` | Kiel | platform | 답할 자격·승인 가능성 판단이 같이 있어 Musterrolle과 맞닿음 |
| `environments` | Kiel | contracts · db · platform | 저장소의 환경을 미리 준비하는 일: 등록 브랜치에서 무엇으로 준비하는지 읽기(`.werft/config.yaml`의 `setup`, 도구 버전, 잠금 파일), 다시 준비할 때와 세션이 그것을 쓸 수 있는지의 규칙, 준비한 파일의 삭제, 저장소의 환경 화면. 준비를 띄우고 멈추는 일은 `scheduler`에, 준비하는 worker는 `apps/worker`에, 준비하는 동안 나가는 요청의 판정과 기록, 세션이 시작할 때 다시 받아 견주는 일은 `apps/egress-proxy`에 있음 |
| `limits` | Kiel | platform · db · route | 호출마다 잡고 거절하는 집행 |
| `package-security` | Kiel | contracts · platform · db · route | 공개 패키지를 받을 때의 검사와 기록: 악성으로 알려진 패키지의 목록, 거절과 설치의 기록, 막힌 버전의 허용, 기본 브랜치의 잠금 파일 읽기, 취약한 버전의 업데이트와 알림. 받는 요청의 판정은 `apps/egress-proxy/src/package-security`에 있음 |
| `scheduler` | Kiel | platform · db |  |
| `secrets` | Kiel | platform · db |  |
| `sessions` | Kiel | platform · db · route |  |
| `settings` | Kiel | platform · db | 설치 설정 문서(연결·저장소·판정 모델)를 읽고 콘솔에서 바꾸고, 워크스페이스 설정을 파일로 내보내고 가져온다. 설정 목록은 [settings.md](settings.md), 연결·저장소를 쓰는 db 몫과 route 몫은 아직 `sessions`에 있음 |
| `titles` | Kiel | platform | 첫 메시지로 정하는 제목과, 작은 모델 호출로 다시 짓는 제목. db 몫은 아직 `sessions`에 있음 |
| `worker-protocol` | Kiel | contracts | worker gateway 계약면 |
| `workers` | Kiel | platform · route | `workers/mcp-egress`는 실행 중 MCP 호출 중계 |
| `access-control` | Musterrolle | contracts · platform · db · route | 안에 다른 모듈과 걸친 파일이 있음(변수 부여). `slack-secrets.ts`는 이름과 달리 범용 비밀 목적 계약, 제자리는 contracts/secrets(이름 바꿈과 함께 뒤 PR). 스레드 알림(`surface/action-notices.ts`, `surface/model-cut-notices.ts`)은 Wache의 outbox에 쓰므로 surface에 있다. 세션 runtime이 스레드에 알리는 줄은 sessions의 `SessionThreadNotices`로 부르고, Slack 구현은 `packages/db/src/entry/`가 끼운다 |
| `agents` | Kollegium | contracts · platform · db · route |  |
| `conversations` | Wache | contracts · platform · db | 결정·문맥은 대화 기능, 턴 큐·permit·호출 정산은 실행 책임(Kiel) |
| `surface` | Wache | contracts · platform · db · route | 채널 연결 설정(binding, Slack 앱)은 Kollegium과 맞닿음. Slack 바깥 계약은 contracts의 `surface/slack/`(Kiel도 읽는 `slack-notices.ts`는 `domain/`) |
| `inbound` | Wache | platform · db | 이벤트 박스의 공용 칸. 바깥에서 에이전트로 온 일과 그 결말을 남기는 표와 store. 낱말은 `waits`의 것을 쓴다 |
| `routines` | Wache | contracts · platform · db · route | 정해진 시간에 실행할 루틴과 회차의 용어·표·store, 시간대와 서머타임을 반영한 일정 계산, 둘러보기 대상 확인 |
| `waits` | Wache | contracts · platform · db | 기다리기(에이전트가 "이 일이 생기면 이어서 할게요"를 거는 것). 낱말과 순수 규칙(같은 꼴 세 번, 예산 멈춤, 끝나는 날, 이어 갈 세션 고르기), 기다리기 표와 store(걸기, 거두기, 읽기, 상태 바꾸기). GitHub를 읽어 일이 생겼는지 보는 돌기(API 복제본)와, 생긴 일을 판정해 세션에 turn을 세우는 돌기(reconciler). 이벤트 박스(바깥 일이 턴이 되기까지 남는 줄)의 낱말과 같은 것을 가르는 열쇠도 여기 둔다 |
| `handoffs` | Lotse | contracts · platform · db · route | 에이전트가 다른 에이전트에게 맡긴 일. 낱말과 순수 규칙(어느 턴에서 맡기나, 무엇이 맡긴 쪽을 깨우나, 언제 사람을 기다리나), 세션과 대화가 함께 쓰는 맡기는 도구, 맡긴 일과 주고받은 글의 표와 store, 맡은 세션을 여는 일, 세션 화면이 읽는 API |
| `extensions` | Takelage | contracts · platform · db · route | `skills` `bundles` `mcp` `builtin` `api-connections`. `builtin`(내장 werft MCP 서버와 그 안내)은 걸침: 제품 표면이고 호출 허가에 Kiel·Musterrolle이 관여 |
| `memory` | Logbuch | platform · db · route | 에이전트 기억 폴더의 검사·상태 기계·store와, 에이전트 관리자가 받지 않은 기록을 읽는 콘솔 route(`GET /v1/agents/{id}/memory/refusals`), 사람이 자기가 읽을 수 있는 폴더의 파일을 읽고, 고치고, 옮기고, 삭제하는 콘솔 route(`/v1/agents/{id}/memory/files`, 폴더가 없는 파일은 `/v1/agents/{id}/memory/unplaced`). worker가 폴더를 받는 `/memory-files`와 turn이 바꾼 파일을 넘기는 `/memory-harvest`는 `workers`의 worker protocol에 있음 |
| `achievements` | 걸침 | platform | 성과 규칙은 workspace 설정, 판정은 세션 결과. db·route 몫은 아직 `sessions`에 있음 |
| `github` | 걸침 | contracts · platform · db · route | 토큰 발급·작업 실행은 Kiel, App·workspace·에이전트 설정은 관리 권한 |
| `monitoring` | 걸침 | db | 서버와 실행 엔진의 로그·메트릭·트레이스를 보낼 연결, 항목별 전송 결과, 메트릭을 보낼 차례, 다른 역할이 api로 보낼 때 쓰는 토큰. 보내는 코드는 `apps/control-host/src/monitoring`, route는 `limits`에 있음 |
| `usage` | 걸침 | platform · db · route | 집계는 Kiel, 사람별 열람 권한과 보고서는 Musterrolle·Kollegium |
| `entry` | 걸침 | platform · db | 패키지 진입점이 내보내는 이름을 기능마다 한 파일에 둔다. db에서는 도메인을 서로 끼우는 조립 함수도 그 기능의 파일에 있다. `index.ts`는 이 파일들을 내보내기만 하고, 도메인 폴더는 `entry`를 import하지 않는다 |
| `domain` | 공용 | contracts | 소속을 정하지 않은 계약 |
| `notices` | 공용 | contracts | 한 사람에게 가는 알림의 정의: 사실, 세 언어의 글, 할 일, 아이콘, 여는 곳. 세션이 끝났거나 승인을 기다린다는 사실은 Kiel이, 나머지는 다른 모듈이 채우므로 공용이다. 받을 사람을 정하고 보내는 코드와 표와 store, route는 `surface`에 있음. 자세한 것은 [slack-notices.md](slack-notices.md#한-사람에게-가는-알림) |
| `ports` | 공용 | platform |  |
| `shared` | 공용 | contracts |  |
| `testing` | 공용 | platform · db |  |
<!-- domains:end -->

`packages/db/src/schema.ts`의 표마다 주인 도메인 폴더가 하나 있습니다: [표 주인](table-owners.md).

에이전트의 Slack 앱이 무슨 권한을 묻고, 누가 다시 승인하는지는 따로 적습니다: [Slack 앱의 권한과 재승인](slack-app-permissions.md).

## 세션 접수와 출처

- 출처: 세션 생성과 이어 붙이기는 입력이 어디서 왔는지를 `origin`(`{surface, ref}`) 하나로만 받습니다. 접수에서 `ref`(`OriginRef`)를 해석하는 곳은 그 surface의 접수 참여뿐이고, Kiel 접수는 참여가 읽은 장소를 그대로 turn에 둡니다. 이 빌드가 모르는 surface의 출처는 접수가 거절합니다. 세션 읽기는 모르는 `channel`을 `null`로 내보내지만, turn의 Slack 칸(`slack_permalink`)은 아직 Kiel의 읽기 코드가 직접 읽습니다.
- 접수 참여: 출처를 읽고, 그 surface가 접수 안에서 맡는 거절·잠금·행을 하는 자리는 `SessionInputParticipation`(`packages/db/src/sessions/input-participation.ts`)입니다. Slack 몫은 `packages/db/src/surface/session-input-participation.ts`가 구현하고, 둘은 `packages/db/src/entry/`에서 묶습니다. 참여 없이 묶은 접수는 출처가 붙은 입력을 받지 않습니다.

## `extensions` 안

`extensions` 바로 아래에는 다음 다섯 폴더와 진입점(`index.ts`, `ports/`)만 둡니다. 네 코드 층(contracts, platform, db, route)이 같은 이름을 씁니다. contracts의 공개 API 계약은 대부분 아직 `api`에 있고, `extensions`에는 곁 모듈이 함께 쓰는 계약을 둡니다.

| 폴더 | 담는 것 |
| --- | --- |
| `skills` | 사용자가 올린 skill을 등록하고, 검토하고, Git 저장소와 맞춘다 |
| `bundles` | 세션에 skill을 실어 나르는 꾸러미를 저장하고 검사한다. 꾸러미는 내용 digest로 고정되고, worker가 `.ext/<digest>`에 풀어 Claude plugin으로 붙인다 |
| `mcp` | workspace에 등록한 원격 MCP 서버와, 에이전트마다 그 가운데 무엇을 쓸지 정한 지정을 다룬다 |
| `builtin` | Werft가 스스로 붙이는 것. 내장 werft MCP 서버와 그 안내를 담는다. `werft_mcp`를 지원한다고 알린 worker가 맡은 세션에 붙는다 |
| `api-connections` | workspace에 등록한 HTTP API 연결(주소, 키 칸)과 워크스페이스·에이전트 두 단계의 키, 에이전트마다 켠 연결을 다룬다. 키 값은 `secret_values`에 봉한다 |

이름이 `skill-`, `skills.`, `extension-bundle`, `workspace-mcp`, `agent-workspace-mcp`, `agent-mcp`, `werft-mcp`로 시작하는 파일은 세 코드 층에서 `extensions` 아래, 그 이름의 폴더에만 둡니다(port는 `extensions/ports`). 실행 중 MCP 호출을 중계하는 파일(이름이 `mcp-egress`로 끝남)은 Kiel 몫이라 예외이고, platform에서는 `workers/mcp-egress`(port는 `workers/ports`)에 모읍니다.

control-host의 두 파일은 route 층(`apps/control-host/src/api/routes/`)에 있습니다. `extensions/builtin/werft-mcp.ts`는 내장 werft MCP 서버의 부품 목록을 만들고, 서버는 `apps/control-host/src/api/assembly/werft-mcp.ts`가 조립합니다. `extensions/mcp/workspace-mcp.ts`는 workspace MCP의 서버 주소 검사와 바깥 연결 정책을 담고, route는 `extensions/mcp/workspace-mcp-servers.ts`가 등록합니다.
