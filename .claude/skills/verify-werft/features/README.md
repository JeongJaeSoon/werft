# werft 검증 map

이 디렉터리는 werft의 사용자 표면을 확인하는 정본이다. 몰기 전에 이 index를 읽고, 해당 기능 파일을 절차로 쓴다.

## 기본 전제

- `scripts/verify/up.sh`로 이 run만의 스택을 띄웠고, 출력된 run id를 기록했다(fake model, ephemeral 포트, 이 run의 첫 owner 설정 링크).
- `scripts/verify/doctor.sh <run id>`가 exit 0이고 checkout SHA가 확인하려는 커밋이다.
- 드라이브하는 Bash 호출마다 `. scripts/verify/lib.sh <run id>`를 source한다. run id는 `up.sh`가 출력한 값이고 기본값은 없다.
- 이 run이 띄우지 않은 스택(기본 project `werft`, 다른 `verify-ap-*`)은 몰지 않는다.

## 몰기 규칙

- 경로·헤더·JSON 키는 적힌 그대로 쓴다.
- 웹 사용자 행동은 `ap_web`, key 호출자는 `ap_get`·`ap_post`로 한다. API key는 `web-user.mjs <run id> key`로 낸 개인 key·에이전트 key뿐이다. 비밀번호·초대 token·key secret이 본문에 드는 요청은 `web-user.mjs`, 화면은 `browser.mjs`로 한다. 그 값을 명령에 쓰면 agent-guard가 거부한다.
- 응답 마지막 줄이 HTTP 상태 코드다. 판정은 상태 코드와 본문의 `error.code`로 한다.
- bootstrap은 한 run에 한 번만 된다. 다른 상태에서 시작해야 하면 [SKILL.md Cleanup](../SKILL.md#cleanup) 뒤 `up.sh`.

## 증거와 생략 보고

- 출력은 `| tee "$EVIDENCE/<feature>.txt"`로 남긴다. 요청과 응답을 같이 남긴다.
- 상태를 바꾼 행동은 다른 읽기 경로로 다시 확인한다.
- key·cookie 값은 남기지 않는다.
- 몰 수 없던 진입점은 시도한 명령과 채워지지 않은 전제를 적는다. 다른 진입점으로 확인한 것을 그 진입점의 확인으로 보고하지 않는다.

## 기능 파일 형식

`procedures.md`는 실행 순서와 안정 id를 쓴다. 나머지 기능 파일은 H1 제목과 사용자에게 보이는 동작 한 문단, 그다음 H2 넷을 이 순서로 둔다: `Sub-features`, `How to get to it (user POV)`, `Driving it with lib.sh`, `Gotchas`.

## 기능

- [순서별 검증 절차](./procedures.md): 화면·API별 안정 id, 기본 스택 → mock Slack → 별도 데모 run.

- [웹 로그인](./web-login.md): 첫 owner bootstrap, 로그인 수단 목록(Google 꺼짐 404), 로그인, `me`(`permissions`·`workspace.settings`), 로그아웃, CSRF·잘못된 비밀번호 거절.
- [웹 콘솔](./web-console.md): 브라우저로 `/bootstrap` → `/login` → `/`(사이드바 shell) → 사용자 메뉴의 로그아웃, 언어(ko·ja·en), SPA fallback과 `/v1` JSON 404, `browser.mjs`로 1280·390 폭·light·dark·오류·로딩 스크린샷.
- [웹 초대·구성원·에이전트](./web-members-agents.md): `/members`의 초대 대화상자 → `/invite#token=…` 두 단계 수락 → 역할 변경(확인)·비활성, `/agents/new` 네 단계 마법사(member도), 상세 설정 탭의 저장 → 변경 이력 되돌리기와 두 탭 409.
- [웹 로그인 선택·팀·내 계정 연결·API key·워크스페이스 설정](./web-settings.md): 비밀번호/로그인 공급자 선택, 팀과 에이전트 관리자 지정, Slack 연결·해제, 내 계정의 개인 API 키·에이전트 키 구역과 만들기 화면, 조직 API 키 자리(준비 중), 감사 보존 29일 거절, Slack 게스트 사용 켜기 거절.
- [실제 Keycloak으로 로그인 공급자 몰기](./keycloak-login.md): 별도 run(`scripts/verify/keycloak-up.sh`)에서 화면으로 공급자 추가 → Keycloak의 폼을 거친 테스트 로그인 → 켜기 → 계정 연결 → 첫 가입 → 검증 안 된 주소 거절 → 끄기와 세션 끊김, 틀린 PKCE verifier 거절(`scripts/verify/keycloak-pkce.sh`), 로그에 secret 없음. `scripts/verify/keycloak-login.sh`가 전부 돌고, CI의 `Keycloak login` workflow도 같은 스크립트를 부른다.
- [API key](./api-keys.md): 개인 key를 내 scope 검사와 폐기 후 401을 확인한다. 역할별 상한과 에이전트 key는 access-control d.
- [세션](./sessions.md): fake model 대본으로 세션 생성·turn 완료·권한 요청·pause/resume (전체 경로는 `docs/quickstart.md` 3장), 웹 사용자가 개인 key로 만든 세션이 웹 `/sessions`에 보이기. 파일을 붙여 보내고 건넨 파일을 내려받기([P-WEB-FILES](./procedures.md)).
- [운영 조회](./ops-endpoints.md): `/readyz`, `/docs`(API reference), `/v1/limits`(owner, `scope=me`는 구성원), `/v1/usage/summary`, 세션 usage.
- [GitHub sandbox](./github-sandbox.md): 실제 `JeongJaeSoon/werft-sandbox`. 별도 run(`scripts/verify/github-sandbox/overlay.yml`, 버리는 master key)에서 App 등록(키는 파일 경로로만), 상한, 에이전트 릴리스의 GitHub 설정, clone·push(정책이 `allow`)·PR, 바로 인정 규칙의 PR 성과, workflow dispatch·rerun 거절, 게이트 receipt, 자기 PR 닫기와 volume 유지 정리.
- [Slack 대화: 부르면 답하기](./slack-conversation.md): rollout `on`에서 채널 멘션·DM의 👀와 스레드 답, 새 작업의 진행 메시지와 완료 답글, 열린 작업으로 넘기기, 멈춤 단어, 결정 없는 턴 세 번, 듣지 않는 채널의 하루 한 번 안내, 닫힌 작업의 스레드, M1 `speak`, rollout 내리기, 스레드 밖 글·상태 되돌리기 집계(P-Z1-*).
- [구성원·팀·권한](./access-control.md): 시나리오 a–e와 g 전부. a(초대·역할 변경·SELF_PROTECTED·비활성화와 재활성화), b(팀과 팀을 에이전트 관리자로), c(Slack 계정 연결과 멘션·승인 판정, mock IdP overlay), d(권한별 개인 key와 에이전트 key), e(판정 기록·보존 기간·공유 범위·SSE 끊김·감사 열람·관리 목록), g(에이전트의 Slack 앱 연결). DM 기본 "나만"만 경로가 없다.

## 현재 구현과 보류

- 세션 목록: `relation`·`q`·`status` 필터와 `/v1/sessions/counts`. `channel`·`created_by`는 응답 필드이며 query 필터가 아니다. 목록·상세에 `agent`·`created_by`·`channel`·`model`·`repository`가 있다.
- 사용량: `/operations/usage`의 내 사용량·설치 전체, `/operations`의 지금 도는 것, `/operations/limits`의 에이전트 예산(admin 전용). 설치 전체와 `/v1/limits`(`scope` 없음 또는 `installation`)는 owner cookie만 허용한다. `/v1/limits?scope=me`는 로그인한 구성원 누구나 세션 한도만 읽는다.
- Slack: 서명 검증 → inbox 중복 제거 → slack role claim·lease → binding·연결 계정이 맞으면 세션 생성(P-SLACK-MENTION-ONLY) → 세션이 기다리는 요청의 카드 → 카드 버튼의 서명된 interaction(P-SLACK-APPROVAL-CLICK).
- 새 에이전트의 첫 하루: 부르면 바로 답하고, 멘션 없는 글은 버퍼·묶음·M1 판단 기록만 남긴다(mock Slack + 대화 런타임 overlay). 하루 동안 M1은 Slack에 채널 안내 한 줄 말고는 올리지 않는다. 하루는 손님이 없다고 확인된 채널에서 시작한다. mock의 `users.list`는 앱의 봇을 내지 않으므로, 앱을 만든 뒤 설치하기 전에 `/fake/users`로 `U<app_id>BOT`(`is_bot:true`)을 심는다.
- 데모: `VERIFY_DEMO_ACCOUNTS=1`로 별도 run을 띄운다. 기본 run은 bootstrap을 위해 seed를 끈다.
