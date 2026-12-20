---
name: verify-werft
description: Drive the Werft stack the way a user does — launch it locally with scripts/local.sh under a project of its own (fake model, ephemeral ports, optional mock Slack IdP), then exercise the web login API, the web console in a browser, members, teams, agents, scoped API keys, the key CLI, and the sessions API with curl, plus a real GitHub sandbox run (App registration, agent GitHub settings, push, pull request, workflow dispatch, gate receipts), and tear down only what it started. Use to prove a user-facing change in this repo (API route, auth, web screen, key CLI, session flow) in the running app, not only in tests.
---

# verify-werft

이 저장소의 사용자 표면을 실제로 띄워 사용자가 하듯 몬다. 지금 있는 표면은 넷이다.

| 표면 | 무엇 | 몰기 |
|---|---|---|
| web API (cookie) | `/v1/auth/**`(bootstrap·login-methods·login·me·logout, 로그인 공급자), 초대·구성원·팀·에이전트·권한별 key·연동 계정·공유·감사 열람·워크스페이스 설정 | `ap_web` (curl + CSRF 헤더 + cookie), 자격 값이 본문에 드는 요청은 `web-user.mjs` |
| 웹 콘솔 | `apps/web`을 API가 같은 origin에서 서빙: `/login`·`/bootstrap`·`/`·`/members`·`/invite/{token}`·`/sessions`·`/members/teams`·`/agents`·`/operations/usage`·`/settings/*` | 이 run의 headless ego lite(`browser.mjs`: 폭·다크·오류·로딩 스크린샷), 서빙 헤더는 curl |
| API | `/v1/sessions/**`, `/v1/receipts/{id}`, `/docs`, `/readyz` (`/v1/limits`·`/v1/usage/*`·`/v1/teams`·`/v1/achievement-*`·`/v1/sessions/counts`·세션 이름 바꾸기·`github/workflow-*`·`/achievements`는 owner cookie로 `ap_web`) | `ap_get`·`ap_post` (Bearer key) |
| CLI | key CLI(`apps/control-host/src/cli/keys.ts`)의 `create`·`revoke` | `ap_key`·`ap_revoke` |
| 실제 GitHub | `JeongJaeSoon/werft-sandbox`와 App `werft-sandbox-agent`: App 등록, 상한, 에이전트 GitHub 설정, clone·push·PR, workflow dispatch·run·rerun, 게이트 receipt | `scripts/verify/github-sandbox/overlay.yml`로 띄운 run에서 `web-user.mjs github-app`·`ap_web`·`ap_post`, GitHub 쪽은 `gh`. [github-sandbox.md](features/github-sandbox.md) |

기능 map은 [features/README.md](features/README.md), 한 스택에서 순서대로 실행할 절차는 [features/procedures.md](features/procedures.md)에 있다. 이 스킬을 수정할 때는 구현과 대조하고 실행 결과와 구분한다. 증명할 때는 map에 적힌 진입점을 모두 몬다. 실제 GitHub 표면만 fake가 아니다. 그 run은 따로 띄운다(아래 Launch).

## 확인 등급 (T0~T3)

PR마다 등급 하나를 정한다. 검증 sticky comment(`<!-- test-results -->`)의 **첫 줄**에 `등급: Tn — 이유`를 적는다(예: `등급: T0 — 스킬 문서만 바뀜`). 이 문서의 스택 절차(Launch~Cleanup)는 **T3만** 쓴다.

| 등급 | 해당하는 PR | sticky에 기록하는 것 | 스택 |
|---|---|---|---|
| T0 | 문서·CI 설정·스킬 문서·주석·번역만 바뀜 | CI 결과(문서 빌드 포함)와 바뀐 파일 목록 | 띄우지 않는다 |
| T1 | UI만 바뀜(`apps/web`, `packages/ui`, `packages/react`, `packages/core`의 표시 로직. API 계약·서버 변경 없음) | 목 데이터로 바뀐 화면을 채운 캡처(빈 상태·긴 텍스트·비활성 등 바뀐 경우 포함), 돌린 명령과 출력, CI 결과 | 띄우지 않는다 |
| T2 | 간단한 수정: diff가 작고 동작이 단위·통합 테스트로 덮인다 | 변경 전 실패·변경 후 통과하는 테스트(또는 기존 테스트가 그 경로를 덮는다는 근거), CI 결과 | 띄우지 않는다 |
| T3 | 그 외: 백엔드 동작, API 계약, 런타임·권한, DB 마이그레이션, Slack·GitHub 실연동, 여러 기능이 이어지는 흐름 | 이 스킬의 스택 절차로 실제 확인한 출력 | 띄운다 |

- 애매하면 한 등급 위로 정한다. 리뷰가 등급에 이의를 내면 그 등급으로 다시 확인하고 sticky 첫 줄을 고친다.
- 모든 등급이 같다: sticky에 head sha, 확인한 것, 확인하지 않은 것을 적는다. CI green, 독립 리뷰 Act-on 0. 비밀값·개인정보는 가린다.

### T1 절차: 목 데이터로 바뀐 화면 보기

전체 스택 없이 화면만 채운다. 웹 콘솔의 데모 모드를 쓴다.

0. 설치: worktree에서 `bun install --frozen-lockfile`(bun 1.4.5). 빌드가 남긴 `dist` 디렉터리(`apps/web/dist`, `packages/ui/dist` 등)는 `biome.json`의 `files.includes`가 검사에서 빼므로 `biome check` 전에 지우지 않아도 된다.
1. **web dev 서버의 데모 모드**: `cd apps/web && bun --bun vite --mode demo --port <port> --host 127.0.0.1`. GET은 `src/demo/fixtures.json`에서 답하고 쓰기는 `DEMO_READ_ONLY`로 거절하며, 기록 없는 GET은 `NOT_FOUND` 화면이 된다. 들어 있는 기록은 2026-12-16 콘솔 시안의 예시 데이터(홈, 세션·에이전트·구성원 목록, 업적, 운영의 사용량·도구·한도)이고, 날짜는 `recorded_at`에서 지난 UTC 날 수만큼, 시각은 지난 시간만큼 밀어 오늘 기준으로 보인다. 세션 상세·대화·설정·루틴은 기록이 없어 `NOT_FOUND`로 그려진다. 바뀐 화면을 채우려면 `src/demo/fixtures.json`을 scratch에 복사해 그 화면이 부르는 GET을 `responses`에 더하고 `DEMO_FIXTURES=<json 경로>`로 주고 띄운다(구조는 `{ recorded_at, responses: { "<경로>": { status, json } } }`, 같은 경로의 기록이 있으면 query가 달라도 그 응답으로 답한다). 라우트는 해시에 있다. 캡처: `W=390 node scripts/verify/page-shot.mjs http://127.0.0.1:<port> '/#/members' <out.png> [full]`. `W`·`H`·`THEME=dark`·`LOCALE=ja|en`·`SETTLE=<ms>`(기본 1500)를 환경에서 받고, `scrollWidth/innerWidth`와 페이지 오류를 출력한다(수집한 페이지 오류는 종료 코드에 반영하지 않으니 출력을 읽는다). 두 값이 같으면 가로로 넘치지 않는다. 데이터가 늦게 오는 페이지는 `SETTLE`을 늘려 원하는 상태가 그려진 뒤 찍는다. 저장소의 `playwright-core`로 ego lite(`/Applications/ego lite.app/Contents/MacOS/ego lite`)를 띄운다. 다른 실행 파일은 `--browser-path <경로>`로 주고(`page-shot.mjs --browser-path <경로> <base url> …`), ego lite가 없으면(CI) Playwright 기본 chromium이다. Chrome으로 떨어지지 않는다.
2. 캡처 규칙은 [features/web-console.md](features/web-console.md)와 같다. 390px·1280px을 light·dark로, 위 상태마다 찍고 `scrollWidth/innerWidth`를 적는다. 화면을 바꾼 PR은 [화면 구성 원칙](../../../packages/ui/README.md#화면-구성-원칙)으로 점검한다.
3. sticky에 돌린 명령과 출력, 어떤 상태를 채웠는지, 캡처를 적는다. 목은 응답 모양을 그대로 믿으므로 실제 API 연동·권한·서버 경로는 확인하지 못한 것으로 적는다. 저장소 fixture가 `contracts`와 맞는지는 `fixtures.test.tsx`가 모든 GET 응답을 계약 검사기로 본다. scratch에 더한 응답은 그 시험 밖이라 계약 일치를 확인하지 못한 것으로 적는다. 요청·응답 모양을 바꾸는 PR이면 T1이 아니라 T3다.

## 원칙

- **자기 스택만.** `up.sh`가 새 compose project(`verify-ap-<run id>`)와 installation id를 만들고, 모든 단계가 그 project에만 compose를 건다. 기본 project `werft`이나 다른 사람의 스택은 몰지도 내리지도 않는다.
- **보호 대상.** 4620 데모 스택(`verify-ap-20261031-094644-90075`)과 `werft-fresh`는 인자로 주든, run 상태가 가리키든, `DOCKER_CONTEXT`·`DOCKER_HOST`에 적든 verify 스크립트가 거절한다(`protected.sh`, `.mjs` helper는 `run-state.mjs`). `ap_compose`의 인자도 같다. 이름으로 거르므로 주소(URL)로 직접 여는 것은 막지 않는다. `janitor.sh`는 멈춰 있는 4620도 건너뛰고, `up.sh`는 `VERIFY_STATE_VARS`에 `COMPOSE_PROJECT_NAME`·`COMPOSE_FILE`·`EXECUTION_INSTALLATION_ID`를 받지 않는다. 직접 친 `docker compose`는 아무도 거절하지 않는다.
- **실제 모델 없이.** 항상 `--fake-model`이다. 세션은 프롬프트에 적은 GATE-SPEC 대본대로 돈다(`docs/quickstart.md` § 스크립트된 프롬프트). 실제 Claude(`local.sh up` 옵션 없음)는 유료라 이 스킬은 쓰지 않는다.
- **비밀값을 출력하지 않는다.** API key는 변수에만 담고 길이만 보인다. 첫 owner 설정 링크의 token은 이 run의 빈 스택이 낸 일회용 값이고 `state.env`(700 디렉터리)에만 있다.
- **자격 값을 명령에 쓰지 않는다.** 명령 텍스트에 비밀번호 JSON 리터럴이 있으면 agent-guard PreToolUse hook이 "secret-like value detected in shell command"로 그 호출을 거부한다. bootstrap·login·초대 수락·웹 key 발급은 `web-user.mjs`가 run 디렉터리의 값으로 보내고, 화면 로그인·수락은 `browser.mjs`가 같은 값을 칸에 넣는다.
- **프로세스는 PID·project로.** `pkill`·`killall`·이름 패턴 종료는 쓰지 않는다. 내릴 때는 [Cleanup](#cleanup)의 한 줄에 이 run의 project 이름만 적는다.
- **run은 항상 이름으로.** 같은 머신의 여러 세션이 같은 root에 run을 만든다. 그래서 "마지막 run" 같은 기본값은 없다. `up.sh`가 출력한 run id를 기록해 두고 `lib.sh`·`doctor.sh`에 매번 넘기고, 내릴 때 project 이름에 쓴다. 인자 없이 부르면 사용법과 살아 있는 run 목록만 출력하고 실패로 끝난다(`lib.sh`는 1, `doctor.sh`는 2. 아무것도 내리지 않는다). 목록의 다른 run은 다른 세션의 것이니 넘기지 않는다.

## 상태 파일

Claude Code의 Bash 호출은 매번 새 셸이다. 그래서 `up.sh`가 run 디렉터리를 만들고 거기에 상태를 쓴다.

- run 디렉터리: `${VERIFY_AP_ROOT:-$TMPDIR/verify-werft}/<run id>/`
- `state.env`: `COMPOSE_PROJECT_NAME`, `EXECUTION_INSTALLATION_ID`, `COMPOSE_FILE`(compose.yaml + 이 run의 ports overlay), `API_IMAGE`·`WORKER_IMAGE`·`EGRESS_PROXY_IMAGE`(run별 태그), `VERIFY_API`, `VERIFY_SETUP_TOKEN`(데모 run에는 없다)
- `state.json`: 비밀이 없는 주소. `project`, `web_url`(콘솔, API와 같은 origin), `api_url`, `ports`(서비스별 `{"<컨테이너 포트>": <호스트 포트>}`, 예: `api`의 `3000`, `postgres`의 `5432`). `scripts/verify/run-urls.mjs`가 이 run의 `docker compose ps`에서 읽어 쓰고, 같은 값으로 `state.env`의 `VERIFY_API`도 고친다. `up.sh`가 끝날 때 한 번, 그 뒤에는 `ap_compose up`·`restart`·`start`가 끝날 때마다 다시 쓴다(서비스를 다시 만들거나 재시작하면 ephemeral 포트가 바뀐다). 토큰·비밀번호·key는 넣지 않는다. 비밀 이름(`token`·`secret`·`password`·`key`·`cookie`·`credential`)의 칸이나 `state.env`의 그런 값이 들어가면 쓰지 않고 exit 1이다(`tests/verify-stack.test.ts`). agent는 `state.env`를 열지 않고(agent-guard가 `*.env` 읽기를 막는다) `ap_urls`로 이 값을 본다
- `users/<who>`(이메일·무작위 비밀번호), `users/<who>.invite`(초대 token), `keys/<who>`(웹에서 발급한 key secret), `cookie.<who>`: `web-user.mjs`가 쓴다. 모두 0600이고 `rm-volumes.sh`(CI·사람용)가 지운다
- `browser/`: `browser.mjs`의 브라우저 profile과 `pid`. `stop`(또는 `down.sh`)이 그 PID만 끝내고 profile을 지운다
- `evidence/`: 증거. 내린 뒤에도 남는다

드라이브하는 Bash 호출은 매번 이렇게 시작한다. `<run id>`는 `up.sh`가 출력한 값(예: `20261011-133324-76616`)이다. run 디렉터리 경로나 project 이름(`verify-ap-<run id>`)도 받는다.

```sh
. scripts/verify/lib.sh <run id>
```

## Launch

```sh
scripts/verify/up.sh
```

- 선택형 overlay는 인자로 더한다: `up.sh infra/compose.mock-slack.yml`. mock Slack 하나가 Sign in with Slack IdP와 Slack Web API의 가짜(config token 발급 `/fake/config-tokens`, 앱 생성, 설치 동의 `/fake/oauth/authorize`)를 맡고, api의 `CONSOLE_ORIGIN`을 `http://127.0.0.1:3000`으로 두고 mock 시험 전용 `MOCK_SLACK_OIDC_ISSUER`·`MOCK_SLACK_API_URL`을 그쪽으로 돌린다(api는 시작할 때 "Mock Slack override in use" 경고 한 줄을 낸다). 계정 연결은 워크스페이스의 link 앱으로 한다. `COMPOSE_FILE`에 이어 붙으므로 이후 `lib.sh`·`down.sh`도 같은 스택을 본다.
- fake GitHub 시험 전용 `MOCK_GITHUB_API_URL`: api가 워크스페이스 GitHub App을 확인하고 스킬 저장소를 읽는 주소(App JWT와 installation token이 가는 곳)를 GitHub 대신 fake-git(`http://fake-git:3000`, 공개 `anthropics/skills`를 낸다)으로 돌린다. `tests/e2e/compose.yml`이 켜고, https만 받으며 http는 `localhost`·`127.0.0.1`·`[::1]`·`fake-git`에만 허용한다. api는 시작할 때 "Mock GitHub override in use" 경고 한 줄을 낸다. 이 값으로 등록한 App 행은 그 주소를 저장하므로, env를 지운 뒤에도 그 App을 env 없이 다시 등록할 때까지 fake를 읽는다.
- Slack 비밀값(config token, 앱의 secret·bot token)은 master key가 있어야 저장된다. Slack 시나리오([access-control.md](features/access-control.md) c·g, [web-settings.md](features/web-settings.md) 4)는 run마다 `openssl rand -hex 32`로 만든 버리는 값을 `PLATFORM_SECRET_KEY`로 export하고 같은 Bash 호출에서 `up.sh`를 부른다(그 문서의 한 줄). 사람의 Keychain 항목은 읽지 않는다. 그 밖의 시나리오는 `scripts/local.sh`가 프로젝트별 key를 만들어 `~/.local/state/werft/<project>.secret-key`에 두고 쓴다. key 없는 api는 기동을 거부한다.
- 빈 설치 검증: `SETTINGS_DOCUMENT= up.sh`로 띄우면 migrate가 설정 문서를 넣지 않는다. 연결·저장소·MCP 서버·상한이 하나도 없는 설치를 콘솔에서 채우는 절차를 몰 때 쓴다.
- 실제 GitHub run은 `up.sh scripts/verify/github-sandbox/overlay.yml`이다. overlay는 migrate가 넣는 설정 문서를 sandbox 저장소(`auth: { kind: github_app }`)를 더한 `scripts/verify/github-sandbox/settings.json`으로 바꾼다. egress proxy는 그 저장소 행 덕분에 `github.com:443`에 자격을 붙이며, 따로 넘길 목록은 없다. App 키는 compose를 지나지 않는다. 스택이 뜬 뒤 `web-user.mjs github-app`이 키 파일을 읽어 API로 등록한다. App 등록은 master key가 있어야 저장되므로 Slack처럼 버리는 `PLATFORM_SECRET_KEY`를 같은 Bash 호출에서 넘긴다. 순서와 기대값은 [github-sandbox.md](features/github-sandbox.md). overlay 인자는 repo 기준 상대 경로라 repo 밖 overlay는 `../../…`로 넘긴다. 세션에 실제 node·npm이 필요하면 `scripts/verify/github-sandbox/derived-worker.yml`을 그 뒤에 더한다. 같은 up에서 이 run의 worker 이미지로 파생 이미지를 build하고, scheduler가 처음부터 그 이미지로 worker를 띄운다.
- 실제 Keycloak을 로그인 공급자로 둔 run은 `scripts/verify/keycloak-up.sh`다(`up.sh`를 직접 부르지 않는다). 래퍼가 빈 loopback 포트 둘을 골라 콘솔을 그 포트에 고정하고(`VERIFY_CONSOLE_PORT`: 공급자가 브라우저를 `CONSOLE_ORIGIN`으로 돌려보내므로 뜨기 전에 주소가 정해져 있어야 한다), realm의 client secret과 사용자 비밀번호를 `openssl rand`로 만들어 `infra/compose.keycloak.yml`을 겹친다. overlay가 요구하는 값은 `VERIFY_STATE_VARS`로 `state.env`에 적혀 `lib.sh`·`down.sh`의 compose 호출이 그대로 돈다. 값은 `browser.mjs … type-state <칸> <이름>`이 칸에 넣는다. 절차는 [keycloak-login.md](features/keycloak-login.md)다.
- Orca 프로그램 안에서 돌면 무거운 작업 잠금으로 감싼다: `orch heavy <program> -- scripts/verify/up.sh`. 내릴 때도 같다.
- 하는 일: run 디렉터리와 `ports.yml`(postgres·localstack·fake-git·api 포트를 `127.0.0.1::<port>` ephemeral로)을 만들고 `COMPOSE_PROJECT_NAME=verify-ap-… EXECUTION_INSTALLATION_ID=… COMPOSE_FILE=compose.yaml:ports.yml LOCAL_DEMO_ACCOUNTS=0 scripts/local.sh up --fake-model`을 돌린다(데모 계정 없이: 기능 절차가 bootstrap부터 한다). 끝나면 `docker compose port api 3000`으로 API 주소를, `setup-link` 명령으로 받은 첫 owner 설정 링크의 `#setup=` 뒤를 `state.env`에 적고 run 디렉터리를 stdout에, `run id: …`를 stderr에 출력한다. run id는 시작할 때도 stderr에 한 번 나온다. **이 run id를 기록한다.** 이후 모든 단계와 내릴 때 이것을 넘긴다. 빌드가 중간에 실패하면 `up.sh`가 스스로 `down.sh`를 부른다. 그때도 시작할 때 나온 run id로 [Cleanup](#cleanup)의 한 줄을 친다.
- 설정 문서의 키(`"stored": true`: fake model 연결, fake MCP bearer, 가짜 GitHub App 키)는 데모 계정이 없는 run에서 비어 있다. 세션을 몰기 전에 `web-user.mjs … bootstrap owner`·`login owner` 뒤 `ap_store_keys`(lib.sh)로 owner cookie를 stdin에 실어 `scripts/local.sh store-keys`를 돌린다. 이것을 빼면 release·세션이 `stored: <ref> is not set`으로 실패한다. `VERIFY_DEMO_ACCOUNTS=1` run은 `local.sh`가 데모 owner로 이미 넣는다.
- worker 슬롯은 기본 3개, `VERIFY_DEMO_ACCOUNTS=1`이면 7개다. `up.sh`가 `state.env`에 `EXECUTION_SLOT_LIMIT`을 적어 scheduler가 그 수만큼만 worker를 띄운다. 데모 데이터는 worker를 쥔 채 끝나는 세션 6개(idle 2, 승인 뒤 idle 1, 권한 요청 1, 질문 1, 실행 중 1)에 terminate할 세션 하나를 더 몬다. 그보다 슬롯이 적으면 시드가 queued 세션을 기다리다 `timed out waiting for <session> to go idle`로 실패한다. 다른 값이 필요하면 `VERIFY_SLOT_LIMIT=5 up.sh`처럼 준다. 이 값이 언제나 우선한다(10000 미만의 양의 정수만). worker마다 `werft-net-*` 네트워크가 하나씩 생기므로 스택 하나가 쓰는 네트워크는 compose 기본 네트워크를 더해 최대 슬롯 + 1개다. 슬롯은 worker 컨테이너가 사라졌다고 scheduler가 확인할 때까지 풀리지 않는다(`slot_released_at`). 입력이 없는 worker도 실행 설정의 쉬는 작업자 시간(`worker_idle_sec`) 동안 슬롯을 쥔다. 그래서 세션이 슬롯보다 많으면 나머지는 queued로 기다리고, 앞 세션을 pause하거나 terminate하면 다음 pass에서 뜬다. 이 스택은 `ap_store_keys`가 owner로 120초(`up.sh` 때 `WORKER_IDLE_TIMEOUT_SEC`를 주면 그 값)를 저장하고, scheduler가 그 값으로 pass를 돌 때까지 기다린다. 그 전에는 제품 기본값 120초다. `ap_store_keys`를 돌리지 않는 데모 run은 `web-user.mjs … demo-login owner` 뒤 `ap_worker_idle demo-owner`를 돌린다.
- 주소 풀 확인: Docker 네트워크 하나가 기본 주소 풀에서 항목 하나를 가져간다. 풀은 머신마다 다르므로 `docker info --format '{{json .DefaultAddressPools}}'`로 본다(풀 하나의 항목 수는 2^(Size − base prefix)). 데몬이 풀을 보고하지 않으면 Docker 내장 기본값(172.17–31.0.0/16 각 1개, 192.168.0.0/16의 /20 16개)으로 센다. `up.sh`는 run 디렉터리를 만들기 전에 `scripts/verify/address-pool.sh <슬롯 + 1>`로 남은 풀을 읽기만 해서 센다. 모자라면 아무것도 만들지 않고 exit 1이다. Docker를 읽지 못해도(daemon 무응답 등) 아무것도 만들지 않고 exit 1이며, 이때는 `check that Docker answers`라고 따로 안내한다. 부족 메시지는 `address-pool.sh: Docker's address pools are short: 7 free of 30, 41 needed` 다음에 쥐고 있는 풀 항목 수를 compose project(scheduler가 만든 네트워크는 installation id)별로 적는다(보통 네트워크 하나가 한 항목). 이때는 자기가 띄운 스택을 [Cleanup](#cleanup)대로 내리거나 `VERIFY_SLOT_LIMIT`를 줄인다. 남의 스택은 지우지 않는다. 확인과 실제 생성 사이에 다른 스택이 풀을 가져갈 수는 있다.
- 준비 표시: stderr 끝에 `{"status":"ready","checks":{"database":"ok","schema":"ok","config":"ok"}}`. 로그는 `evidence/up.log`.
- 이미지 태그도 run마다 따로 둔다(`werft-*:verify-ap-…`, `tests/e2e/run.sh`와 같은 방식). 기본 `:dev` 태그를 덮어쓰면 다른 스택의 scheduler가 이 checkout의 worker를 띄우게 된다. `down.sh`(CI·사람용)가 이 태그만 지운다.
  - 공용 태그로 바꾸지 않는 이유: 빌드 캐시는 태그가 아니라 레이어 내용으로 맞춰지므로 새 태그로 빌드해도 같은 소스의 레이어를 재사용한다. 반면 scheduler가 `WORKER_IMAGE`로 worker를 띄우므로 공용 태그는 한 run의 빌드가 다른 run의 worker를 바꾼다. 비용은 태그가 남는 것이었고 `down.sh`가 푼다.
  - compose가 `image:` 없이 빌드하는 서비스의 이미지(`<project>-migrate`·`-fake-git`·`-gitea`, 태그 `latest`)도 이 project 이름이 붙는다. `down.sh`는 위 세 태그와 이 셋을 정확한 이름으로만 지운다.
- 시간: 첫 빌드는 5–10분. 이 checkout에서 이미지를 매번 다시 빌드한다. bash 도구의 timeout을 15분으로 주거나 background로 돌린다.
- 왜 ephemeral 포트인가: 기본 포트(3000·5432·4566·3001)는 다른 스택이 쓰고 있을 수 있다. 이 머신에서는 3000을 다른 컨테이너가 쥐고 있어 기본값으로는 `local.sh`의 포트 점검에서 멈춘다. overlay는 `tests/e2e/compose.yml`과 같은 `ports: !override` 방식이다.

## Doctor

```sh
scripts/verify/doctor.sh <run id>
```

run, project, 이미지를 빌드한 소스(`up.sh` 때의 HEAD + 커밋하지 않은 변경 digest, `scripts/verify/tree-id.sh`)와 지금 checkout, API 주소, 서비스별 상태, `/readyz`를 보여 준다. ready가 아니거나 `up.sh` 뒤 HEAD나 커밋하지 않은 변경(`.claude/`·`scripts/verify/` 밖)이 바뀌었으면 exit 1(바뀐 코드는 [Cleanup](#cleanup) 뒤 `up.sh`로 다시 빌드한다). 이상해 보이면 먼저 이것을 돌린다. `api`·`scheduler`·`reconciler`·`postgres`·`localstack`·`fake-git`·`egress-proxy`·`fake-messages`·`fake-mcp`가 모두 `running`(healthcheck가 있으면 `healthy`)이 아니면 exit 1이다. doctor는 돌린 그 순간의 상태만 본다. doctor가 보는 서비스 중 restart 정책이 있는 것(`egress-proxy`·`scheduler`·`reconciler`·`slack`)은 모두 healthcheck가 있어서, 재시작을 되풀이하면 `restarting`일 때도 막 다시 떠 `starting`일 때도 exit 1이다. 다만 healthcheck를 통과한 뒤 다시 죽기 전에 돌리면 `healthy`라 exit 0이다. 의심되면 `ap_compose ps`의 상태 열(Up 시간)을 잠시 간격을 두고 두 번 보고 그 서비스의 로그를 본다. 이 run의 compose가 켜진 profile로 정의하는 `slack`(기본 run), `mock-slack`(mock Slack run)도 같은 조건으로 본다. `infra/compose.dev.yml` overlay run은 `slack`을 꺼 두므로 doctor가 `slack`을 점검하지 않는다. `slack`의 healthy는 pass loop가 돌고 있다는 뜻일 뿐, Slack에 닿는다는 뜻은 아니다. mock Slack run에서는 이렇다. `/fake/answers`로 500을 주면 전송이 `uncertain`으로 남는다. `/fake/rate-limits`로 429를 주면 이벤트가 `ratelimited`로 다시 시도된다. 두 경우 모두 `slack`은 healthy이고 doctor는 exit 0이다. `mock-slack`을 멈추거나(`stop`) `docker pause`하면 이벤트가 `unreachable`·`timeout`으로 다시 시도되고 `slack`은 healthy다. 이때 doctor는 `mock-slack`이 running이 아니라서 exit 1이다. 응답 실패는 `slack` 로그(`Slack send not delivered`, `Slack event failed`)에서 본다. `/readyz`는 database·schema·config만 보므로 scheduler가 죽어도 ready다. `up.sh` 직후에는 scheduler와 `slack`이 잠시(`slack`은 길면 30초) `starting`일 수 있으니 잠시 뒤 다시 돌린다(`migrate`·`worker`는 한 번 돌고 끝나 목록에 없다).

## 동시 부하 측정 전

여러 세션을 한꺼번에 돌리는 측정은 시작하기 전에 Docker VM의 여유를 확인한다. VM은 다른 verify 스택·4620 데모와 같이 쓰고, 차면 OOM killer가 컨테이너를 죽인다.

```sh
total=$(docker info --format '{{.MemTotal}}') && usage=$(docker stats --no-stream --format '{{.MemUsage}}') &&
  printf '%s\n' "$usage" | awk -v total="$total" \
    '{ m = $1 ~ /GiB/ ? 1024 : $1 ~ /MiB/ ? 1 : $1 ~ /KiB/ ? 1/1024 : 1/1048576; used += $1 * m }
     END { vm = total / 1048576; printf "containers %.0f MiB, VM %.0f MiB, headroom %.0f MiB\n", used, vm, vm - used }' ||
  echo "docker를 읽지 못했다: 측정을 시작하지 않는다" >&2
```

- headroom은 어림값이다. 커널과 이미지 빌드가 쓰는 몫은 합계에 없어 실제 여유는 더 작다.
- 이번 부하가 더 쓸 메모리보다 headroom이 작으면 시작하지 않고, 합계를 맡긴 사람에게 알린다. 남의 컨테이너는 내리지 않는다. 참고로 동시 6 세션 측정에서 worker 하나가 0.5~0.8 GB, 그 스택 전체가 최대 6.6 GB였다.
- 출력 줄을 측정 결과에 같이 적는다.
- 끝나면 `ap_compose ps -a fake-messages`가 `running`인지, `docker inspect -f '{{.State.OOMKilled}}' "$(ap_compose ps -aq fake-messages)"`가 `false`인지 본다. fake-messages가 죽으면 이후 turn은 다른 신호 없이 `terminal_reason=api_error`로 끝난다. `up.sh`는 이 컨테이너를 512 MiB로 제한한다. `true`면 그 회차는 버린다.

## Drive

`lib.sh`가 주는 함수. 모든 응답은 본문 뒤 마지막 줄에 HTTP 상태 코드를 붙인다.

| 함수 | 용도 |
|---|---|
| `ap_web METHOD PATH [JSON]` | 브라우저처럼 부른다: `x-requested-with: werft-web` 헤더, `$VERIFY_RUN/cookie`의 세션 cookie를 보내고 응답의 `__Host-werft_session`을 저장한다. cookie 파일은 하나라 여러 사람을 몰 때는 사람마다 복사해 둔다([access-control.md](features/access-control.md) Preconditions). POST에는 새 `Idempotency-Key`를 붙인다(세션 POST에 필요하고 나머지 route는 보지 않는다) |
| `ap_key <owner> --scopes a,b` | key CLI로 운영자 key를 발급한다. stdout에 key, stderr에 `key_id …`. 운영자 key는 워크스페이스에 속하지 않아 세션을 만들지 못한다(`sessions:write`가 있어도 `POST /v1/sessions` → `404`, 그 scope가 없으면 먼저 `403`). 세션은 구성원의 개인 key(`web-user.mjs … key`)로 만든다 |
| `ap_revoke <key_id>` | key 폐기 |
| `ap_get PATH` / `ap_post PATH JSON` | `$KEY`로 Bearer 호출. `ap_post`는 `Idempotency-Key`를 새로 붙인다 |
| `ap_curl key\|cookie <curl 인자…>` | 위 셋의 바탕. `$KEY`(Bearer) 또는 cookie와 CSRF 헤더를 `-H @<(…)`로 넘기는 `curl -sS`. 스트림(`-N`)이나 key로 보내는 `PATCH`처럼 위 셋이 못 하는 호출에 쓴다. cookie 쪽은 `$AP_COOKIE_EXTRA`(따로 한 줄로 대입)를 세션 cookie 뒤에 붙인다 |
| `$VERIFY_RUN/headers` | `ap_get`·`ap_post`·`ap_web`이 남기는 마지막 응답 헤더(`X-Request-Id`, `Set-Cookie`) |
| `ap_compose …` | 이 run의 project에만 거는 `docker compose` (`logs api`, `ps` 등). `up`·`restart`·`start` 뒤에는 `ap_urls`로 주소를 새로 읽어 `$API`·`state.json`을 고치고, 포트가 바뀌었으면 stderr에 `ap_compose: the API moved to …`를 낸다. 파이프 안(`ap_compose restart api \| tail`)에서는 subshell이라 파일만 바뀌고 그 셸의 `$API`는 그대로다. 그 뒤 같은 셸에서 `ap_urls`를 부르거나 다음 Bash 호출에서 `lib.sh`를 다시 source한다 |
| `ap_urls` | 이 run의 주소를 compose에서 지금 읽어 `state.json`에 쓰고 그 JSON(`web_url`·`api_url`·`ports`)을 출력한다. `$API`·`$VERIFY_API`도 그 값으로 바꾼다. `ap_compose`를 거치지 않고 포트가 바뀌었으면(직접 부른 `docker compose`) 한 번 부른다 |
| `ap_as <who>` | `web-user.mjs`가 로그인시킨 사람의 cookie로 바꾸고, 그 사람의 웹 key가 있으면 `$KEY`에 담는다(길이만 출력) |

자격 값이 드는 요청과 화면은 node 스크립트로 몬다(host의 `node`, 의존성 없음). 둘 다 첫 인자가 run id다.

| 스크립트 | 용도 |
|---|---|
| `node scripts/verify/web-user.mjs <run id> <command> <who> …` | `bootstrap`·`bootstrap-bad-token`·`login`·`login-wrong`·`login-no-csrf`·`invite <inviter> <who> <role>`·`accept`·`key <who> <personal\|agent> <scopes> [agent id]`. 비밀번호·token·secret은 run 디렉터리에만 두고, 응답 본문(그 칸은 `(saved, N chars)`)과 상태 코드를 출력한다. [web-login.md](features/web-login.md) |
| `node scripts/verify/web-user.mjs <run id> github-app <who> <workspace id> <app id>` | `<who>`의 cookie로 `PUT /v1/workspaces/{id}/github-app`. 키는 `VERIFY_GITHUB_APP_KEY_FILE`(기본 `~/.config/werft/github-app.pem`, 오너의 파일)에서 스크립트가 읽어 본문에만 넣는다. 경로도 명령에 쓰지 않는다(agent-guard가 키 파일 모양의 경로를 막는다). [github-sandbox.md](features/github-sandbox.md) |
| `node scripts/verify/browser.mjs <run id> <command> …` | 이 run 전용 headless 브라우저(CDP). 실행 파일은 `CHROME` 값, 없으면 ego lite, 그것도 없으면(CI) Playwright 기본 chromium이다. 주소는 `state.json`의 `web_url`(없는 예전 run은 `state.env`의 `VERIFY_API`)에서 읽는다: `start`·`stop`, `open`, `login <who>`·`accept <who>`·`invite <who>`(초대 화면만 연다)·`bootstrap <who>`, `shot`(`W`·`THEME` env), `blockshot`(오류 상태), `slowshot`(로딩 상태), `click`·`press`(포커스 후 키)·`type`·`select`·`key`·`eval`, `measure`(간격·폭·정렬 실측, `layout-report.mjs`가 콘솔 간격 규칙 표로). 모든 페이지 명령은 끝에 4xx·5xx 응답의 본문을 가려서 stderr의 `! failed request:` 줄로 남긴다(`CAPTURE_URL` glob으로 성공 응답도). [web-console.md](features/web-console.md) |

기능별 명령과 기대 결과는 `features/*.md`에 있다. 가장 짧은 한 바퀴는 [web-login.md](features/web-login.md)다.

## 멈춘 뒤 이어 가기 (stop-resume)

세션의 worker를 여러 방법으로 멈추고, 같은 세션이 새 worker에서 이어 가는지 본다. `scripts/verify/stop-resume.mjs`가 장면을 차례로 몰고 장면마다 JSON 한 줄을 낸다.

```sh
WORKER_IDLE_TIMEOUT_SEC=60 VERIFY_SLOT_LIMIT=2 scripts/verify/up.sh
RUN=<run id>
node scripts/verify/web-user.mjs "$RUN" bootstrap owner && node scripts/verify/web-user.mjs "$RUN" login owner
. scripts/verify/lib.sh "$RUN" && ap_store_keys
node scripts/verify/web-user.mjs "$RUN" key owner personal sessions:read,sessions:write,sessions:control
node scripts/verify/stop-resume.mjs "$RUN"            # 모든 장면, 약 50분. 장면만: … "$RUN" b d
```

- 스크립트가 모든 도구를 쓰는 에이전트 하나를 따로 만든다. 표지 파일은 저장소의 보통 파일(`marker-<장면>.txt`)이라 권한을 묻지 않는다.
- worker 컨테이너는 끝나면 scheduler가 지운다. 그래서 스크립트가 `docker events`로 이 run의 worker가 뜨자마자 `docker logs -f`를 붙여 `evidence/stop-resume-<시각>/worker-*.log`에 남기고, 같은 events로 종료 시각과 종료 코드를 읽는다. 장면마다 세션 이벤트 스트림과 `summary.json`도 남는다.
- `docker stop`은 `-t 120`으로 보낸다. 제품이 worker를 내릴 때의 유예(local-docker의 stop timeout, Pod의 `terminationGracePeriodSeconds`)와 같다. worker 컨테이너에는 StopTimeout이 없어 그냥 `docker stop`은 10초 뒤 SIGKILL이다.
- 이 스택의 fake-messages는 요청 본문을 남기지 않는다(`/requests`에는 대본 id와 단계만 있다). 그래서 입력 맨 앞 줄은 다음 턴 대본의 `probe`로 본다. fake가 받은 요청에서 "줄의 끝 + 빈 줄 + 그 턴 입력의 첫머리"를 찾아 답 끝에 `[probe:found]`나 `[probe:missing]`를 붙이므로, 둘이 맞붙어 있을 때만 found다. 끊긴 줄은 turn의 `prepended_turn_id`도 본다. 줄이 없어야 하는 장면은 배경 멈춤 줄이 missing이고 `prepended_turn_id`가 null이다. 대본이 몇 번째 단계까지 갔는지는 `/requests?spec=`에서 읽는다. 그 control 포트는 worker가 닿는 곳에 없으므로 fake-messages 컨테이너 안에서 읽는다.
- fake model이라 엔진이 조용해지는 시간이 실제보다 짧다. 시간 값은 길의 순서와 120초 안인지만 보여 준다.

합격 줄(장면 표의 열):

| | 본다 | 어떻게 |
|---|---|---|
| a | 세션이 `active` 그대로 | `GET /v1/sessions/{id}`의 `admission_state` |
| b | 새 worker가 되살린 저장본 = 앞 worker가 마지막에 commit한 것 | 앞 worker의 마지막 저장(턴 끝 저장은 `worker.checkpoint.published {point:"turn_end"}`, 턴 뒤 빚진 저장은 `worker.checkpoint.committed`)과 새 worker의 `worker.checkpoint.restored`의 `revision` |
| c | 앞 턴이 쓴 표지 파일을 다음 턴이 읽는다 | 다음 턴 `tool_result`에 표지 값 |
| d | 다음 턴 입력의 맨 앞 줄 | 없음, "While this session was idle, the background work…", "The request before this one was cut off midway…" 중 장면이 기대하는 것 |
| e | 앞 worker 로그 순서, 신호부터 컨테이너 끝까지 120초 안, 종료 코드 0, `worker.released {released:true}` | worker 로그, `docker events`의 `die` |
| f | 자리가 돌아온다 | 다음 턴이나 줄 선 세션의 worker가 떠서 턴이 `completed` |

| 장면 | 하는 일 | 기대 |
|---|---|---|
| `a` | 턴 끝 → 쉬는 시간(60초) → worker가 스스로 내려감 → 같은 세션에 메시지 | a~f, d는 줄 없음, e는 `worker.stopping` → `worker.released` |
| `b` | 배경 명령(`sleep 900`, `run_in_background`)을 남긴 턴 끝 → `docker stop` → 메시지 | a~f, d는 배경 멈춤 줄, e는 `worker.stopping` → `worker.drain.capture_owed` → `worker.idle.background_stopped` → `worker.checkpoint.committed` → `worker.released` |
| `c` | 25초 걸리는 턴 중에 `docker stop` | 턴 `completed`, a~f, d는 줄 없음, e는 `worker.stopping` → `worker.checkpoint.published` → `worker.released` |
| `d` | 100초(drain 예산)보다 긴 턴 중에 `docker stop` | 턴 `failed`(`worker_gone` 또는 `worker_ownership_lost`), 다음 입력 맨 앞에 끊긴 줄과 끊긴 입력, a~f. 긴 단계는 정한 시각 전에만 자므로 새 worker에서 다시 돌 때는 자지 않는다 |
| `e1` | 배경 명령을 남긴 worker에 `docker stop` 둘을 함께 | b와 같고, `worker.stopping`·`worker.released`·배경 멈춤 알림이 한 번씩 |
| `e2` | 잇달아 온 멈춤: 자리를 다 채운 채 쉬는 worker가 있을 때 새 세션을 만들고(scheduler가 그 자리를 거둠) 같은 worker에 `docker stop` | 먼저 온 멈춤 하나(`worker.stopping` 하나), release 하나, a, 줄 선 세션이 뜬다. 두 멈춤이 같은 순간에 겹치는 경우는 단위 시험이 본다 |
| `f` | 배경 명령을 남긴 턴 끝 → `docker kill` | `recovery_required`와 `context_gap_detected`가 보인다. 지금 동작을 기록하는 장면이다(저장 안 된 턴을 조용히 잃지 않는다) |
| `g` | 30초 배경 명령을 남긴 턴 끝(턴 끝 저장은 `background_writer`로 거절, 저장이 빚짐) → 바로 localstack을 `docker pause` → 쉬는 시간이 지남 → 풀기 | 아래 저장소 막힘 합격 줄 |
| `g2` | g와 같은 턴 → 배경 명령과 엔진 답(스트림의 `after_turn` result)이 모두 끝난 순간 localstack을 `docker pause` → 쉬는 시간이 지남 → 풀기. 남는 까닭이 저장 실패인 판 | 아래 저장소 막힘 합격 줄 |
| `gt` | 20초 걸리는 단계가 도는 턴 도중 localstack을 `docker pause` → worker가 `worker.transcript.held`를 내면(쓰기 하나가 약 90초 뒤 실패해 batch를 쥐고 다시 보내기 시작) 3초 뒤 풀기. 막힌 시간은 약 110초 | 턴 `completed`, a~f(d는 줄 없음, e는 `worker.transcript.held` → `worker.transcript.resent` → `worker.checkpoint.published` → `worker.stopping` → `worker.released`), 아래 `turn`·`stays`·`after` |
| `gx` | 끝난 턴 하나 뒤, 20초 걸리는 단계가 도는 턴 도중 localstack을 `docker pause` → worker가 내려갈 때까지 그대로 둠(약 3분) → 풀기 → 메시지 | 턴 `failed`(`storage_unavailable`), a, b(새 worker가 되살린 저장본 = 막기 전 턴의 저장), d는 끊긴 줄과 끊긴 입력, e는 `worker.transcript.held` → `worker.stopping {kind:"drain"}` → `worker.turn.finalized` → `worker.released`와 종료 코드 0, f |

`gt`의 합격 줄:

| | 본다 | 어떻게 |
|---|---|---|
| `turn` | 막힌 동안 돌던 턴이 끝까지 간다 | 그 턴이 `completed` |
| `stays` | worker가 스스로 내려가지 않는다 | 턴이 끝난 때 그 worker가 살아 있고 `worker.stopping`이 없으며, 그 세션에 다른 worker가 없다. `held`에 `worker.transcript.held`의 필드를 적는다 |
| `after` | 저장은 풀린 뒤에 된다 | 막은 뒤 첫 저장(`worker.checkpoint.published`)이 푼 시각 뒤, `worker.transcript.resent`가 있음, 그 뒤 `worker.stopping {kind:"idle"}` |

저장소 막힘 합격 줄(`g`, `g2`):

| | 본다 | 어떻게 |
|---|---|---|
| `stays` | 저장소가 막힌 동안 worker가 남는다 | 앞 worker의 `worker.idle.stop_blocked`(필드를 그대로 `stop_blocked`에 적음), 막힌 동안 컨테이너가 살아 있고 그 세션에 다른 worker가 없다. 그 전 마지막 `worker.checkpoint.failed`·`rejected`를 `cause`에 적는다(g는 `turn_in_flight`, g2는 저장 실패가 기대) |
| `turns` | 잃은 턴이 없다 | `GET /v1/sessions/{id}/turns`의 모든 턴이 `completed` |
| `after` | 풀린 뒤 엔진 답이 끝나고, between_turns 저장이 되고, 쉬는 시간에 내려간다 | 풀린 뒤 첫 `worker.checkpoint.committed`가 `capture_kind:"between_turns"`, 그 전에 `after_turn` result가 있음, 그 뒤 `worker.stopping {kind:"idle"}`, `worker.released {released:true}`, 종료 코드 0 |
| `a` | 세션이 `active`(`recovery_required` 아님) | `admission_state` |
| `b`, `c` | 다음 턴의 새 worker가 그 저장을 되살리고 표지를 읽는다 | 풀린 뒤 저장의 `revision` = 새 worker의 `worker.checkpoint.restored`, 다음 턴 `tool_result`에 표지 값 |

- 결과의 `timings`는 `signal_to_exit_ms`(신호 → 컨테이너 끝)와 `signal_to_commit_ms`(신호 → 그 뒤 첫 `worker.checkpoint.committed`)다. 저장소 장면은 `blocked_ms`, `unblock_to_commit_ms`, `unblock_to_exit_ms`다(`gt`는 `blocked_ms`, `block_to_held_ms`, `unblock_to_save_ms`).
- `f`의 세션은 `recovery_required`로 남는다. 다른 장면은 끝날 때 자기 worker가 모두 내려갈 때까지 기다려 다음 장면이 빈 자리에서 시작한다. `e2`는 `VERIFY_SLOT_LIMIT`에서 하나 뺀 수만큼 긴 턴 세션으로 자리를 채운다.
- `gt`: `docker pause`는 요청을 받고 답하지 않는다. 그래서 대화 기록 쓰기 하나가 요청 한도(30초)를 세 번 쓴 뒤에야 실패하고, 그때 worker가 `worker.transcript.held`를 낸다. worker는 엔진에 50초에 먼저 답하고 batch를 쥔 채 2분까지 다시 보낸다. 그 안에 풀면 턴이 그대로 끝난다. 2분 넘게 막아 두면 그 턴은 `failed`(`storage_unavailable`)로 끝나고 worker가 내려간다(`gx`가 그 길을 본다).
- `gx`: 2분이 지나면 새로 보내지 않지만 이미 보낸 요청은 자르지 않는다. 그래서 둘째 보냄이 요청 한도를 다 쓴 약 3분에 턴이 끝난다. 그 턴이 바꾼 파일과 대화는 저장되지 않고, 다음 턴의 worker는 그 앞 턴의 저장본에서 시작해 끊긴 입력을 먼저 받는다. 결과의 `timings`는 `blocked_ms`, `block_to_held_ms`, `block_to_turn_end_ms`, `block_to_exit_ms`다.
- `g`: 막힌 동안 배경 명령이 끝나면 엔진이 스스로 답을 시작하는데, 쉬는 시간의 저장은 그 답 때문에 `turn_in_flight`로 거절되고 worker가 남는다. 막지 않으면 배경이 끝난 뒤 `worker.checkpoint.committed {capture_kind:"between_turns"}`가 남고 쉬는 시간에 내려간다.
- `g2`: 쉬는 사이 저장은 엔진 답이 끝난 뒤 첫 빈 입력 poll(20초)에 한다. 그래서 스트림에서 그 답을 보자마자 막는다. 막기 전에 저장이 끝났으면 빚이 없어 worker가 그냥 내려가고 `stays`가 빨강이다(`cause`가 null). 그때는 다시 돌린다.
- 예산이 다 찬 세션의 배경 명령, 넘김 장면은 여기 없다.

## Evidence

- 위치: `$VERIFY_RUN/evidence/`. `up.log`, `down.log`, `leftovers.txt`는 스크립트가 쓴다. 드라이브 출력은 기능 이름으로 `tee`한다(예: `| tee "$EVIDENCE/web-login.txt"`).
- 행동과 결과를 같이 남긴다: 요청(메서드·경로), 응답 본문, 상태 코드. 바뀐 상태는 다른 경로로 다시 읽어 확인한다(로그인 뒤 `GET /v1/auth/me`, key 폐기 뒤 같은 key로 401, 세션 생성 뒤 `GET /v1/sessions/{id}`).
- 사용자 경로만 쓴다. `/internal/**`나 DB 직접 쓰기로 상태를 만들지 않는다. DB는 읽기 확인에만 쓴다(`ap_compose exec -T postgres psql -U postgres -d sessions -c '…'`).
- 기본 mock은 fake model이다. Slack 절차는 명시적으로 `infra/compose.mock-slack.yml`을 더해 외부 Slack 경계도 대체한다.
- key·cookie 값은 증거에 넣지 않는다. 남기기 전에 `sed -E 's/(csp_[A-Za-z0-9_]{2})[A-Za-z0-9_-]+/\1…/g'`처럼 가린다.

## Cleanup

에이전트는 이번에 자기가 띄운 run만, project 이름을 그대로 적은 한 줄로 내린다. repo root에서 `<run id>`를 `up.sh`가 출력한 값으로 바꿔 친다.

```sh
docker compose -p verify-ap-<run id> -f compose.yaml -f infra/compose.fake-model.yml -f scripts/verify/compose.cleanup.yml --profile apps --profile fake-model down --volumes
```

- 이 줄은 컨테이너, 그 익명 volume, compose의 네트워크와 이름 있는 volume(`postgres-data`·`local-s3-data`·`fake-github-key`)을 지운다.
- scheduler가 만든 worker 컨테이너(와 그 익명 volume), `werft-net-*` 네트워크, `werft-ws-` 작업공간 volume도 함께 지운다. `up.sh`가 모든 run에 더하는 `scripts/verify/compose.cleanup.yml`의 `stack-cleanup` 서비스가 맡는다. 이 서비스는 compose가 자기를 세울 때 이 run의 installation label로 그것들을 지운다(`scripts/stack-cleanup/`). scheduler가 이 서비스에 기대므로 down은 scheduler를 먼저 세운다. 그래서 정리하는 동안 새 worker가 뜨지 않는다. 정리할 때 이 run의 scheduler가 아직 돌고 있으면 아무것도 지우지 않는다.
- `-f scripts/verify/compose.cleanup.yml`을 빠뜨리면 compose가 `stack-cleanup`을 모르는 컨테이너로 두고 세우지 않는다. 그러면 정리가 돌지 않고 그 컨테이너도 남는다. `-p`만 준 `down --volumes`는 compose가 label로 서비스를 찾으므로 같이 지운다.
- 시험 스택은 서비스 이름 없이 stop·restart·`rm -s`만 해도 작업공간이 지워진다. compose가 scheduler를 먼저 세우고, `stack-cleanup`은 down과 전체 stop을 가르지 못한다. 스택 전체를 세우되 작업공간을 남기려면 먼저 `ap_compose kill -s SIGKILL stack-cleanup`으로 끈다. SIGKILL에는 정리가 돌지 않는다.
- Docker Desktop을 끄거나 재시작하면 compose의 순서를 따르지 않고 컨테이너가 SIGTERM을 받는다. scheduler가 아직 돌고 있으면 `stack-cleanup`은 아무것도 지우지 않고, scheduler가 먼저 멈췄으면 정리가 돈다. 그래서 다시 켠 run은 작업공간을 잃었을 수도, 자원을 남겼을 수도 있다. 이것은 남는 동작이다. 남은 자원은 `down.sh`와 `rm-volumes.sh`가 이름으로 지운다.
- 4620 데모 스택과 `werft-fresh`는 어떤 꼴로도 내리지 않는다. 이 줄은 스크립트의 거절을 거치지 않으므로 치기 전에 run id를 기록한 값과 맞춰 본다.
- overlay를 더해 띄운 run은 그 파일을 `-f`로 더 적는다(예: `-f infra/compose.mock-slack.yml`). Keycloak overlay는 필수 값이 없으면 compose가 거절하므로 적지 않는다. 그러면 `keycloak` 컨테이너가 남으니 아래대로 보고한다.
- `browser.mjs`를 켰으면 `node scripts/verify/browser.mjs <run id> stop`으로 먼저 끈다.
- 에이전트는 `down.sh`·`rm-volumes.sh`·`janitor.sh --apply`로 정리하지 않고, `docker volume rm`·prune·이미지 삭제도 하지 않는다.
- 이 줄이 권한이나 guard에 거절되면 다시 치거나 고쳐 치지 않고, 친 명령과 거절 문구를 보고한다.

### 이 한 줄로 지워지지 않는 것

이미지와 run 디렉터리는 남는다(아래). scheduler가 만든 자원은 `stack-cleanup`이 지운다. 다만 다음 경우에는 남는다.

- `stack-cleanup`이 생기기 전에 띄운 run. `state.env`의 `COMPOSE_FILE`에 `compose.cleanup.yml`이 없다.
- 같은 installation id를 쓰는 egress proxy나 컨테이너가 다른 project에 있을 때. 다른 곳에서 build해 다른 compose project의 label이 붙은 worker 이미지도 이 경우다. 이때 `stack-cleanup`은 아무것도 지우지 않는다.
- 정리할 때 이 run의 scheduler가 아직 돌고 있을 때(위 Docker Desktop의 경우). 이때도 아무것도 지우지 않는다.
- 이 스택이 시작되기 전에 만들어진 자원. 시작 시각은 compose가 이 project에 만든 네트워크와 이 run의 `stack-cleanup` 컨테이너의 생성 시각 가운데 가장 이른 것이다. 네트워크는 첫 `up`에 생겨 `down`까지 남으므로, overlay를 바꾼 `up`이나 `--force-recreate`로 `stack-cleanup`을 새로 만들어도 시작 시각은 그대로다. `-f scripts/verify/compose.cleanup.yml`을 빠뜨린 down이 네트워크를 지운 뒤에는 남은 `stack-cleanup` 컨테이너의 시각을 쓴다. 그래서 둘이 겹친 경우(새로 만든 뒤 overlay를 빠뜨린 down)에만 그 전 자원이 남는다. 컨테이너·volume은 Docker가 초 단위로 적으므로 그 시각의 초와, 네트워크는 그 시각 자체와 비교한다. 읽을 시각이 하나도 없거나 Docker가 준 시각을 읽지 못하면 아무것도 지우지 않는다.
- scheduler가 만들지 않은 것. 컨테이너는 `werft.managed=true`, 네트워크는 `werft.worker-network=true`, volume은 `<namespace>.managed=true`(namespace는 `EXECUTION_VOLUME_LABEL_NAMESPACE`, 기본 `werft`)인 것만 지운다. namespace를 바꾼 run은 아래 volume 확인도 그 namespace의 label로 한다.
- 다른 project의 컨테이너가 붙은 `werft-net-*` 네트워크. 그 컨테이너도 떼어 내지 않는다.
내린 뒤 이 run의 label로 0개인지 확인한다.

```sh
docker ps -a --filter label=com.docker.compose.project=verify-ap-<run id>
docker ps -a --filter label=werft.installation=verify-ap-<run id>
docker network ls --filter label=com.docker.compose.project=verify-ap-<run id>
docker network ls --filter label=werft.installation=verify-ap-<run id>
docker volume ls --filter label=com.docker.compose.project=verify-ap-<run id>
docker volume ls --filter label=werft.installation=verify-ap-<run id>
docker image ls --filter 'reference=*:verify-ap-<run id>'
docker image ls --filter 'reference=verify-ap-<run id>-*'
```

worker의 익명 volume은 label이 없어 위 목록에 안 나온다. 남은 worker 컨테이너가 있으면 `docker inspect --format '{{range .Mounts}}{{.Name}} {{end}}' <컨테이너>`로 그 이름도 적는다.

남은 것이 있으면 지우지 말고 이름을 보고한다. 남은 것은 Assistant의 7일 미사용 정리가 맡는다. 이미지(`werft-*:verify-ap-…` 등)와 run 디렉터리(cookie·`users/`·`keys/` 포함)도 남고, run 목록에는 컨테이너 0개로 계속 보인다.

### down.sh·rm-volumes.sh (CI와 사람용)

```sh
scripts/verify/down.sh <run id>         # 컨테이너·익명 volume·네트워크·이미지. 이름 있는 volume은 남긴다
scripts/verify/rm-volumes.sh [--dry-run] <run id>   # 별도 단계: 이 run의 volume을 정확한 이름으로 rm
```

- run id는 필수다. 인자 없이, 또는 없는 run으로 부르면 사용법과 살아 있는 run 목록(run id, project, 실행 중인 컨테이너 수)을 stderr에 보이고 exit 2로 끝난다. 이때 compose는 하나도 부르지 않는다.

- `down.sh`는 이름 있는 volume을 지우지 않는다(`down -v`도 `docker volume rm`도 없다). 그것은 `rm-volumes.sh`가 따로 맡는다.
- 가장 먼저 `stack-cleanup`이 이 run의 compose에 있으면 `docker compose … kill -s SIGKILL stack-cleanup`으로 끈다. SIGKILL이라 정리가 돌지 않으므로 작업공간 volume이 `rm-volumes.sh`를 위해 남는다. 그 서비스가 없는 옛 run은 이 단계를 건너뛴다(`scripts/verify/teardown.test.sh`).
- 이어서 `state.env`의 `COMPOSE_FILE`(overlay 포함)로 `docker compose --profile apps --profile fake-model rm -s -f -v`를 돌린다. 컨테이너를 세워 지우면서 그 익명 volume(끝난 `worker`의 `/workspace`, `local-s3-init` 이미지의 `VOLUME`)도 함께 지운다. `-v` 없는 `down`이 먼저 컨테이너를 지우면 익명 volume만 남는다.
- 보호 대상(4620 데모 스택, `werft-fresh`)이면 인자나 state 파일 어느 쪽이 가리키든 docker 명령을 하나도 돌리지 않고 exit 1이다.
- `scripts/local.sh down --keep-volumes`를 같은 env로 돌린다(installation label이 붙은 worker 컨테이너·네트워크는 지우고 volume은 남긴다).
- 이어서 `--profile apps --profile fake-model`과 `-f compose.yaml -f ports.yml -f infra/compose.fake-model.yml`로 `down --remove-orphans`(`-v`도 `--rmi`도 없음)를 한 번 더 한다. `--rmi local`은 이미지를 id로 지워 같은 id에 붙인 다른 태그(섞인 판 확인용 `old-…` 태그)까지 사라지므로 쓰지 않는다. profile이나 fake-model overlay가 빠지면 api·scheduler·reconciler와 `fake-messages`, `<project>_default` 네트워크가 남는 일이 있었다.
- 지우기 전에 대상(컨테이너 수, 네트워크, 볼륨, 이미지)을 출력하고 `evidence/teardown-targets.txt`에 남긴다. 대상은 label 값이나 태그가 이 run과 정확히 같은 것뿐이다. 접두어·glob은 쓰지 않는다. 장기 실행 스택의 project 이름도 `verify-ap-`로 시작하기 때문이다. `COMPOSE_PROJECT_NAME`과 installation id가 `verify-ap-<run id>`와 정확히 같지 않으면 `down.sh`는 아무것도 지우지 않고 exit 1이다.
- 컴포즈가 모르는 것도 지운다. `werft-net-*-exec-*` 네트워크는 installation label로 지운다. worker의 익명 볼륨(`local.sh`가 worker를 `rm -f`로 지워 남는다)은 컨테이너의 마운트에서 미리 읽어 `teardown-targets.txt`에 남겨 둔다. 이미지는 `docker image rm <정확한 이름>`을 `-f` 없이 쓰므로 다른 곳에서 쓰는 이미지는 실패하고 건너뛴다. 같은 이미지에 다른 태그(`old-…` 등)가 붙어 있으면 그 이름만 떼고 이미지와 다른 태그는 남는다.
- `up.sh`가 스택을 못 띄우고 실패하면 같은 `down.sh`로 그 run의 컨테이너·네트워크를 정리한다(`evidence/up.log`는 남는다). 이름 있는 volume은 남으므로 이어서 `rm-volumes.sh <run id>`를 돌린다.
- 마지막에 `docker ps -a --filter label=com.docker.compose.project=<project>`와 installation label로 남은 컨테이너, 같은 두 label로 남은 네트워크, label이나 남은 컨테이너의 mount로 찾을 수 있는 volume 목록, 이 run의 이미지 태그를 보여 주고 `evidence/leftovers.txt`에 쓴다. 컨테이너·네트워크가 남았으면 exit 1.
- `ports.yml`과 run 목록의 항목은 `rm-volumes.sh`가 끝날 때까지 남는다. `stack-cleanup`을 SIGKILL로 껐으므로 compose의 `down`은 scheduler가 만든 worker 컨테이너와 `werft-net-*` 네트워크를 남긴다. 네트워크마다 Docker 주소 풀 하나를 계속 쥐므로 `down.sh`가 따로 지운다.
- 처음에 `browser/pid`가 있으면 `browser.mjs stop`으로 그 브라우저만 끝낸다.
- `down.sh`가 실패하면(Docker daemon 응답 없음 등) `ports.yml`을 남기고 exit 1이다. Docker를 살린 뒤 `down.sh <run id>`를 다시 돌린다. 실패한 시도 뒤에도 매번 `down.sh`를 돌린다.

### rm-volumes.sh — volume 정리 단계

- `down.sh` 뒤에 돌린다. 컨테이너가 아직 떠 있으면 아무것도 지우지 않고 exit 1이다.
- 같은 가드(`COMPOSE_PROJECT_NAME`·installation id가 `verify-ap-<run id>`와 정확히 같음)를 통과해야 한다.
- 대상은 `evidence/teardown-targets.txt`의 volume과 label이 붙은 volume 중 이름이 `verify-ap-<run id>_`(compose volume) 또는 `werft-ws-verify-ap-<run id>-`(이 설치의 세션 작업공간)로 시작하는 것뿐이다. 끝의 `_`·`-`까지 맞추므로 run id가 다른 run id의 접두사여도 겹치지 않는다. 하나씩 `docker volume rm <정확한 이름>`을 한다. `-f`, glob, prune은 쓰지 않는다. 작업공간 volume은 그것을 쓰는 컨테이너가 하나라도 있으면(멈춘 컨테이너 포함) `left (a container still uses it): …`로 출력하고 남긴다. 그 확인이 실패한 volume도 남기고, 나머지 이름은 계속 처리한 뒤 exit 1로 끝낸다. 접두사는 `werft-ws-`로 고정이다(`up.sh`가 `EXECUTION_VOLUME_NAME_PREFIX`를 바꾸지 않는다). 후보가 이 run의 label과 targets 파일로 먼저 좁혀지므로, 손으로 띄운 다른 설치(`verify-ap-<run id>-x`)의 volume은 후보에 들지 않는다. 그 밖의 이름은 `left (…)`로 출력하고 지우지 않는다. worker의 익명 volume(이름이 64자리 16진수)은 이름도 compose label도 없으므로, `down.sh`가 지우기 전에 run의 label이 붙은 컨테이너의 mount에서 읽어 `teardown-targets.txt`에 적어 둔 것만 후보다. 후보여도 volume이 있고, 쓰는 컨테이너가 없고, 익명 표시(`com.docker.volume.anonymous`) 하나만 label로 갖고 있을 때(compose project·installation 같은 다른 label이 하나라도 있으면 남긴다)만 지운다. 하나라도 어긋나면 `left (…)`로 남긴다. 보호 대상(4620 데모 스택, `werft-fresh`)은 state 파일이 무엇을 가리키든 run으로 받지 않고 exit 1이다. 먼저 `rm-volumes.sh --dry-run <run id>`로 지울 목록(`would remove: …`)만 보고, 아무것도 지우지 않은 채 exit 0으로 끝낼 수 있다.
- 출력은 `evidence/rm-volumes.txt`에 남는다. 다 지워졌으면 `ports.yml`, cookie, `users/`·`keys/`를 지운다. 하나라도 실패하면 `ports.yml`을 남기고 exit 1이다. 성공하면 run은 목록에서 사라지므로 `left (…)`로 출력된 volume은 이 스킬이 더 추적하지 않는다. 그 이름은 `evidence/teardown-targets.txt`에만 남는다. `janitor.sh --apply`는 별도 도구라 오래된 run의 volume을 정확한 이름으로 `docker volume rm` 한다.
- `lib.sh`와 `down.sh`는 run 상태(`state.env`, `verify-ap-*` project)를 읽지 못하면 아무 helper도 정의하지 않거나 아무것도 지우지 않고 멈춘다. 기본 project나 다른 세션의 run으로 넘어가지 않게 하려는 것이다.
- 예전 판의 스킬은 공유 `latest` 파일을 따라가 인자 없는 `down.sh`가 다른 세션의 스택을 volume까지 지웠다. 지금 스크립트는 `latest`를 쓰지도 읽지도 않는다. root에 남은 `latest` 파일은 예전 판이 쓴 것이다.

## 오래 남은 run 정리 (janitor)

```sh
scripts/verify/janitor.sh                 # 드라이런: 목록만, 아무것도 지우지 않는다
scripts/verify/janitor.sh --hours 6 --exclude <run id>
scripts/verify/janitor.sh --apply         # 목록에 나온 것만 지운다
```

- 에이전트는 `--apply`를 쓰지 않는다. 사람이 쓰는 도구다.
- 대상: 가장 새 자원(컨테이너·이미지·네트워크·볼륨)이 `--hours`(기본 24)보다 오래됐고 실행 중인 컨테이너가 없는 `verify-ap-<날짜>-<시각>-<pid>` project. 이미지·볼륨·네트워크를 project별로 출력한다.
- 제외 판별: 4620 데모 스택은 멈춰 있어도 언제나 건너뛴다. 실행 중인 컨테이너가 있으면 건너뛴다(쓰는 중인 스택). `werft.keep` label이 붙은 컨테이너·볼륨·네트워크가 있어도 건너뛴다. 그 밖에는 `--exclude <run id>`(여러 번 가능)로 이름을 준다. 완전히 멈춘 장기 실행 스택은 오래된 run과 구별되지 않으므로 `--apply` 전에 드라이런 목록을 읽고 제외한다.
- 컨테이너가 이미 사라진 project의 익명 볼륨은 소유자를 알 수 없어 목록에 없다. 이것이 `down.sh`가 컨테이너를 지우기 전에 볼륨을 수집하는 이유다.
- 삭제는 `down.sh`와 같은 정확한 이름 삭제이고 `-f`가 없다. 시험: `bash scripts/verify/teardown.test.sh`(가짜 `docker`, 실제 Docker를 건드리지 않는다).

## 알려진 함정

- 절차는 zsh(Claude Code Bash 도구) 또는 bash 4 이상에서 실행한다. macOS 기본 `/bin/bash`·`/bin/sh`(3.2)는 `ap_post … "$(body "GATE-SPEC {\"id\":…,\"steps\":…}")"`처럼 큰따옴표 안 command substitution에 `\"`로 적은 대본의 중괄호를 brace expansion으로 풀어, 그 인자를 칸마다 하나씩 여러 인자로 나눈다. `ap_post`는 첫 인자만 본문으로 보내므로 메시지가 `GATE-SPEC "id":"…"`로 줄어든 채 간다. 그 turn은 `api_error`로 끝나고 fake 모델 로그에 `unterminated GATE-SPEC, got: "id":"…"`가 남는다. Bash 도구 안에서도 스크립트 파일을 `bash x.sh`·`sh x.sh`로 돌리면 `PATH`의 bash·sh가 돌고, 따로 깔지 않은 Mac에서는 둘 다 3.2다. `zsh x.sh`로 돌리거나, 대본을 작은따옴표나 변수에 먼저 담는다(`SPEC="GATE-SPEC {\"id\":\"$TAG\",…}"` 뒤 `"$(body "$SPEC")"`).

- host bun이 `package.json`의 `packageManager`(bun 1.4.5)와 다르면 main에서도 실패하는 로컬 테스트가 있다. 이 스킬은 bun을 host에서 쓰지 않는다(key CLI도 api 컨테이너 안에서 돈다). 테스트 판정은 CI가 기준이다.
- `local.sh status`·`key`·`down`은 env의 `COMPOSE_PROJECT_NAME`·`COMPOSE_FILE`을 따른다. `lib.sh`를 source하지 않은 셸에서 부르면 기본 project `werft`을 건드린다.
- `__Host-` cookie는 `Secure`라 curl이 http에서 저장하지 않는다. `ap_web`이 `Set-Cookie`에서 직접 꺼내 보낸다.
- key·cookie·OAuth `state`/`code`·config 값은 명령줄 인자에 두지 않는다. `ps`로 같은 머신의 누구나 본다. curl은 `ap_curl`·`ap_get`·`ap_post`·`ap_web`으로만 부르고(헤더와 본문이 `<(…)`로 간다), 컨테이너 안 스크립트에는 stdin으로 넘긴다. `VAR=값 ap_web …`처럼 앞에 붙인 대입은 curl의 환경으로 export되니 쓰지 않는다. `<(…)`를 배열에 담아 두면 curl이 돌기 전에 닫힌다(exit 26).
- 로그인은 실패가 쌓이면 잠긴다(429 `RATE_LIMITED`, `Retry-After`). 틀린 비밀번호 시험은 한두 번만.
- bootstrap은 사용자가 0명일 때 한 번만 된다. 쓴 링크는 바로 무효라 두 번째는 401이다. 처음부터 다시 하려면 [Cleanup](#cleanup) 뒤 `up.sh`.
- macOS에는 `timeout`이 없다. 필요하면 `perl -e 'alarm N; exec @ARGV' <cmd>`.

## 유지

기능이 바뀌면 [features/](features/)를 고친다.

## 데모와 추가 드라이버

기본 `up.sh`는 `LOCAL_DEMO_ACCOUNTS=0`이다. bootstrap 검증과 데모 검증은 별도 run이다.

```sh
VERIFY_DEMO_ACCOUNTS=1 scripts/verify/up.sh
```

이 모드는 `local.sh`에 `LOCAL_DEMO_ACCOUNTS=1`을 넘긴다. `LOCAL_DEMO_DATA=0`을 함께 주면 계정만 만든다. 기본값은 fake model 데모 에이전트·세션도 만든다. 절차는 `P-DEMO-SEED`다. 기존 사용자·데이터를 덮어쓰지 않는다.

`web-user.mjs <run id> demo-login owner|member`는 소스의 데모 계정으로 로그인하고 `users/demo-owner|demo-member`와 cookie를 저장한다. 비밀번호를 명령에 적지 않는다.
`web-user.mjs <run id> slack-config owner <workspace id>`는 mock config token을 컨테이너 안에서 받아 저장한다.
`web-user.mjs <run id> slack-event <agent id> <challenge|event|duplicate|bad|stale|malformed|bot|mention|plain|reply|uninstall|uninstall-late>`는 이 run의 Slack 앱 signing secret을 컨테이너 안에서 읽어 HMAC을 계산한다. secret을 출력하지 않는다. `event`는 `EvVerify1`, `duplicate`는 같은 event id다. 새 overlay run에서 한 번 실행한다. mock overlay가 아니면 거절한다. 상세 전제는 `P-SLACK-INBOUND`다. `person-join`·`person-leave`는 bot이 아닌 사람(`text`, 비면 `U0MOCK`)의 채널 입장·퇴장이고 member cache를 무효로 한다. `person-plain`은 그 사람이 쓴 멘션 없는 글이다. 이 셋은 `web-user.mjs`가 받지 않으므로 P-A0의 `a0_event`로 보낸다.
`web-user.mjs <run id> slack-cards <agent id>`는 mock이 기록한 카드(버튼이 있는 채널 글)를 한 줄씩 보인다: ts, 스레드, 버튼 id, 지금까지의 update 수와 마지막 update 본문. 끝에 `cards: N`.
`web-user.mjs <run id> slack-click <agent id> <allow|allow-session|deny>`는 그 버튼이 있는 가장 새 카드를 눌러, 서명된 interaction 요청을 `/v1/slack/interactions/{agent_id}`로 보낸다. 서명은 mock이 자기 앱 secret으로 만들므로 helper는 secret을 읽지 않고 컨테이너 환경도 보지 않는다. 앱 id는 owner cookie로 `GET /v1/agents/{id}/slack/app`에서 읽는다(owner 로그인이 먼저). 사람은 `U0MOCK`(연결된 계정)이다. `slack-click-bad`는 틀린 서명으로 보내 401을 확인한다. 절차는 `P-SLACK-APPROVAL-CLICK`이다.
