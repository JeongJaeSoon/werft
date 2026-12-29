# 화면·API 실행 절차

기본 run은 위에서 아래로 실행한다. Slack, 실제 GitHub, 데모는 아래 별도 run이다. 각 id에 요청·본문·마지막 상태 줄·화면 증거를 붙여 보고한다. 이 문서는 코드 대조 결과다. 라이브 실행 증거는 실행자가 채운다.

## P-SETUP — 공통 전제

zsh(Claude Code Bash 도구) 또는 bash 4 이상에서 실행한다. macOS 기본 `/bin/bash`·`/bin/sh`(3.2)는 `ap_post … "$(body "GATE-SPEC {\"id\":…,\"steps\":…}")"`처럼 큰따옴표 안 command substitution에 `\"`로 적은 대본의 중괄호를 brace expansion으로 풀어, 그 인자를 칸마다 하나씩 여러 인자로 나눈다. `ap_post`는 첫 인자만 본문으로 보내므로 메시지가 `GATE-SPEC "id":"…"`로 줄어든 채 간다. 그 turn은 `api_error`로 끝나고 fake 모델 로그에 `unterminated GATE-SPEC, got: "id":"…"`가 남는다. Bash 도구 안에서도 스크립트 파일을 `bash x.sh`·`sh x.sh`로 돌리면 `PATH`의 bash·sh가 돌고, 따로 깔지 않은 Mac에서는 둘 다 3.2다. `zsh x.sh`로 돌리거나, 대본을 작은따옴표나 변수에 먼저 담는다(`SPEC="GATE-SPEC {\"id\":\"$TAG\",…}"` 뒤 `"$(body "$SPEC")"`).

`up.sh` 기본 모드로 시작한다. 출력된 id를 아래 `RUN`에 넣는다. 이후 셸 호출마다 아래 doctor 앞의 prelude를 다시 실행한다. ID는 설정 직후 `NAME=값` 줄로 출력되고, 그 줄을 Write 도구로 run의 `ids.sh`에 적는다(Bash의 `>>`·heredoc으로 파일을 만들지 않는다). Write는 파일 전체를 덮어쓰므로 지금까지 출력된 줄을 모두 적는다. 새 셸에서는 이 파일을 복원한다. 각 절차의 `ap_as <who>`는 cookie와 개인 key를 다시 로드한다. 각 `sh` 블록은 앞 절차의 서버·브라우저 상태와 `ids.sh`만 이어받으며, 새 셸에서 prelude만 실행한 뒤 그대로 실행할 수 있다. 인증 API를 호출하는 블록은 블록 안에서 해당 사용자의 `ap_as`를 실행한다. 원시 key와 요청 직전 revision은 사용하는 블록 안에서 준비한다. 자격 파일 내용은 출력하지 않는다.

```sh
RUN='<run-id>'
. scripts/verify/lib.sh "$RUN"
U=scripts/verify/web-user.mjs
B=scripts/verify/browser.mjs
[ ! -f "$VERIFY_RUN/ids.sh" ] || . "$VERIFY_RUN/ids.sh"
scripts/verify/doctor.sh "$RUN"
```

`ids.sh` 경로는 `echo "$VERIFY_RUN/ids.sh"`로 읽는다. ID 저장은 아래 `printf`처럼 값이 UUID인 ID에만 쓴다. key·cookie·OAuth 값은 `ids.sh`에 저장하지 않는다. 새 run에서는 그 run의 파일만 복원한다.

기대: doctor exit 0. 출력 SHA가 검사할 checkout이다. 이후 JSON은 `head -1` 뒤 jq, 상태는 원래 출력 마지막 줄로 판정한다. POST에는 `ap_post`·`ap_web`이 Idempotency-Key를 붙인다.

## P-API-READY — 공개 운영 표면

전제: P-SETUP.

```sh
# Actor: unauthenticated public probe.
curl -sS -w '\n%{http_code}\n' "$API/readyz"
curl -sS -w '\n%{http_code}\n' "$API/healthz"
curl -sS -o "$EVIDENCE/docs.html" -w '%{http_code} %{content_type}\n' "$API/docs"
curl -sS -w '\n%{http_code}\n' "$API/v1/nope"
```

기대: readyz 200, `status:"ready"`, `checks.database/schema/config:"ok"`. healthz 200 `status:"ok"`. docs 200 HTML. 인증 없는 v1/nope는 401 JSON이며 SPA HTML이 아니다.

## P-WEB-LOGIN — 로그인·bootstrap·공개 콜백

전제: 사용자가 없는 기본 run. 화면 locale은 한국어로 맞춘다(공개 화면 footer의 언어 select에서 `ko`).

```sh
# Actor: unauthenticated until owner login below.
node "$B" "$RUN" start
node "$B" "$RUN" open /
node "$B" "$RUN" select "footer select" ko
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$U" "$RUN" bootstrap-bad-token owner
node "$U" "$RUN" bootstrap owner
node "$U" "$RUN" bootstrap owner
node "$U" "$RUN" login-wrong owner
node "$U" "$RUN" login-no-csrf owner
node "$B" "$RUN" bootstrap owner
node "$B" "$RUN" login owner
node "$U" "$RUN" login owner
ap_as owner
ap_web GET /v1/auth/me
ap_web GET /v1/auth/login-methods
ap_web POST /v1/auth/providers/00000000-0000-4000-8000-000000000000/start '{}'
```

기대: 처음 `/login?redirect=%2F`, “로그인이 필요합니다”. 잘못된 bootstrap 401, 첫 bootstrap 201, 두 번째 401(쓴 링크). 잘못된 로그인 401, CSRF 없는 로그인 403. 이미 owner가 있는 화면 bootstrap은 폼 없이 “이 설정 링크는 쓸 수 없습니다”와 로그인 화면으로 가는 버튼. 화면 로그인은 `/`. API 로그인 200, me 200과 `principal`·`user`·`workspace`·`permissions`·`scopes`. login-methods는 `{"password":"on","providers":[]}`, 없는 공급자의 start는 404. 기본 run에서는 공급자 로그인의 성공 콜백을 검증하지 않는다. 공급자 버튼은 [web-settings.md](web-settings.md) 1로 띄운다.

```sh
# Actor: owner.
ap_as owner
WS=$(ap_web GET /v1/auth/me | head -1 | jq -r .workspace.id)
printf 'WS=%s\n' "$WS"   # ids.sh에 적는다(P-SETUP)
node "$B" "$RUN" open /auth/callback/00000000-0000-4000-8000-000000000000
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" open /login
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
```

기대: code/state 없는 공급자 callback은 “SSO 로그인 / 로그인을 마치지 못했습니다 — 다시 시도하세요. / 로그인 화면으로”. 로그인 상태의 login은 “이미 owner@example.test 계정으로 로그인되어 있습니다”와 “워크스페이스로 가기”. 비밀번호·cookie·초대 링크는 eval로 읽지 않는다.

## P-API-MEMBERS — 초대·수락·목록

전제: owner cookie. member 수락은 화면으로 확인하고 API cookie도 만든다.

```sh
# Actor: owner.
ap_as owner
node "$U" "$RUN" invite owner member member
node "$B" "$RUN" open /
node "$B" "$RUN" click 'Verify Owner'
node "$B" "$RUN" click 로그아웃
node "$B" "$RUN" accept member
node "$U" "$RUN" login member
ap_as member
ap_web GET /v1/auth/me
ap_web GET /v1/members
ap_as owner
ap_web GET /v1/members
ap_web GET /v1/invites
MID=$(ap_web GET /v1/members | head -1 | jq -r '.items[] | select(.email=="member@example.test") | .user_id')
printf 'MID=%s\n' "$MID"
```

기대: invite 201 `invite_id`·`expires_at`(token은 helper가 저장). 브라우저 수락 `/`. member me의 역할 `member`, member 목록 API 403, owner 목록 200 `items`, API `/v1/invites`에는 수락한 초대도 `status:"accepted"`·`accepted_at`과 함께 남는다. 멤버의 “초대” 탭(`/members/invites`)은 pending과 만료된 초대만 “초대 중”·“만료” 행으로 보인다. `MID`가 비어 있으면 다음으로 가지 말고 실제 목록 키를 보고 실패로 보고한다.

## P-WEB-MEMBERS — 멤버·팀 화면

전제: member가 수락했고 owner로 브라우저 재로그인한다.

```sh
# Actor: owner.
ap_as owner
node "$B" "$RUN" open /
node "$B" "$RUN" click 'Verify Member'
node "$B" "$RUN" click 로그아웃
node "$B" "$RUN" login owner
node "$B" "$RUN" open /members
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" shot members
node "$B" "$RUN" eval '({table:document.querySelector("main table")?.getAttribute("aria-label"),headers:[...document.querySelectorAll("main th")].map(x=>x.innerText),tr:document.querySelectorAll("main tr").length})'
node "$B" "$RUN" click '멤버 초대'
node "$B" "$RUN" eval '({search:location.search,fields:[...document.querySelectorAll("[role=dialog] input,[role=dialog] select")].map(x=>({type:x.type,name:x.name})),buttons:[...document.querySelectorAll("[role=dialog] button")].map(x=>x.innerText)})'
node "$B" "$RUN" type '[role=dialog] input[type=email]' invitee@example.test
node "$B" "$RUN" click '[role=dialog] form button[type=submit]'
node "$B" "$RUN" click 닫기
node "$B" "$RUN" click '복사하지 않고 나가기'
node "$B" "$RUN" open /members/invites
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" open /members/teams
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
```

기대: 멤버·팀·초대 LinkTabs이고 건수는 초대 탭에만 붙으며 탭 아래 구역 제목은 없다. 머리의 버튼은 멤버·초대 탭에서 “멤버 초대”, 팀 탭에서 “팀 만들기”다. 표 위 select “역할”은 전체와 역할마다 하나이고 검색과 함께 거른다. 멤버 표는 이름이 “멤버 표”인 `table`이다. 행 메뉴에서 역할 바꾸기와 비활성화를 한다. “멤버 초대”로 `?invite.step=details`를 열고 제출 “초대 링크 만들기” 뒤 `?invite.step=link`로 간다. “닫기”의 확인에서 “복사하지 않고 나가기”를 고른다. 초대 완료 링크는 한 번만 보이며 snapshot/shot으로 남기지 않는다. 닫은 뒤 초대 탭(`/members/invites`)에 invitee가 상태 “초대 중” 행으로 있고, 그 행에 “거두기”가 있다. `/teams`는 없는 화면이다. 320px에서 표만 가로 스크롤하고 관리 버튼과 배지가 겹치지 않는다.

역할·비활성은 수락한 member에만 수행한다. 첫 오너(`owner`)을 비활성화하지 않는다.

```sh
# Actor: owner.
ap_as owner
ap_web PATCH "/v1/members/$MID" '{"role":"owner"}'
ap_web POST "/v1/members/$MID/disable" '{"reason":"verify"}'
ap_web POST "/v1/members/$MID/enable" '{}'
ap_web PATCH "/v1/members/$MID" '{"role":"member"}'
node "$U" "$RUN" login member
```

기대: 모두 200. PATCH는 member 객체 자체(`user_id`·`role`), disable/enable은 `member`·`receipt_id`. disable 뒤 `member.disabled_at`이 있고 enable 뒤 null. 마지막 role member. 비활성 때 기존 cookie는 무효가 되므로 다시 로그인한다. 보호된 owner·마지막 owner·사용자 단위 비활성 시나리오는 [access-control.md](access-control.md) a의 별도 계정으로 수행한다.

## P-API-TEAMS — 팀·에이전트 관리자

전제: owner cookie와 MID.

```sh
# Actor: owner.
ap_as owner
TEAM=$(ap_web POST /v1/teams '{"name":"Verify team"}')
printf '%s\n' "$TEAM"
TID=$(printf '%s\n' "$TEAM" | head -1 | jq -r .team.id)
printf 'TID=%s\n' "$TID"
ap_web POST "/v1/teams/$TID/members" "$(jq -nc --arg u "$MID" '{user_id:$u}')"
ap_web GET "/v1/teams/$TID"
ap_web PATCH "/v1/teams/$TID" '{"name":"Verify renamed"}'
ap_web GET /v1/teams
ap_as member
ap_web GET /v1/my-teams
ap_as owner
```

기대: create 201, add·get·rename·list 200. team 이름 Verify renamed와 member가 보인다. my-teams에도 그 팀이 있다. 브라우저 `/members/teams/$TID`에서 이름과 “팀에 있는 사람 N명” 표(멤버·역할·추가한 날·관리 열, 640px 이하에서 추가한 날이 빠진다), “멤버 추가” 버튼, 목록 검색 칸, 위험 영역의 “팀 삭제”를 확인한다. “멤버 추가”가 여는 대화상자의 검색 combobox “추가할 사람”은 이름·이메일로 찾고 고르면 칩으로 쌓인다(제출 버튼은 두 명부터 “N명 추가”). native select가 아니므로 `select`가 아니라 `type 'input[role=combobox]' '<이름>'` → `key ArrowDown` → `key Enter`로 고른다. 팀의 사람(member)에게는 역할·관리 열과 “멤버 추가”·위험 영역이 없고 `/v1/members`를 부르지 않는다. 삭제는 아래 마지막 정리에서 한다.

## P-API-AGENTS — 카드·release·활성화·관리자

전제: owner cookie. 모델과 연결은 fake-model 설정 문서 기준이다(연결 `fake-messages`).

```sh
# Actor: owner.
ap_as owner
ap_web GET /v1/connections
CARD='{"role":"verify helper","instructions":"Answer briefly.","language":"ko","model":"claude-sonnet-5","capabilities":{"tools":["Read"],"mcp":null,"forbidden":[]},"rules":[]}'
# Every new agent names a managing team (400 without one) that has an active
# member (409 LAST_AGENT_MANAGER on an empty one), so the owner joins it first.
TEAM=$(ap_web POST /v1/teams '{"name":"verify"}' | head -1 | jq -r .team.id)
ME=$(ap_web GET /v1/auth/me | head -1 | jq -r .user.id)
ap_web POST "/v1/teams/$TEAM/members" "$(jq -nc --arg u "$ME" '{user_id:$u}')"
AGENT=$(ap_web POST /v1/agents "$(jq -nc --argjson c "$CARD" --arg t "$TEAM" '{slug:"verify-helper",name:"Verify Helper",managing_team_id:$t,monthly_budget_usd:1000,card:$c}')")   # with no budget an agent runs for no one (409 agent_budget_zero)
printf '%s\n' "$AGENT"
AID=$(printf '%s\n' "$AGENT" | head -1 | jq -r .agent.id)
printf 'AID=%s\n' "$AID"
VID=$(printf '%s\n' "$AGENT" | head -1 | jq -r '.versions[0].id')
printf 'VID=%s\n' "$VID"
SAVED=$(ap_web POST "/v1/agents/$AID/settings" "$(jq -nc --arg v "$VID" '{version_id:$v,connection_id:"fake-messages",repository_id:"sample-app"}')")
printf '%s\n' "$SAVED"
SETTINGS=$(printf '%s\n' "$SAVED" | head -1 | jq -r .settings.id)
printf 'SETTINGS=%s\n' "$SETTINGS"
ap_web POST "/v1/agents/$AID/activate" "$(jq -nc --arg s "$SETTINGS" '{settings_id:$s,expected_revision:-1}')"
ap_web GET "/v1/agents/$AID"
ap_web GET /v1/agents
ap_web GET /v1/assigned-agents
ap_web POST "/v1/agents/$AID/additional-teams" "$(jq -nc --arg t "$TID" '{team_id:$t}')"
ap_web GET "/v1/agents/$AID/managers"
```

기대: connections 200 `items`(연결마다 모델 목록). agent create 201 `agent`·`versions`. settings 200 `settings.id`. activate 200. 관리 목록에 에이전트가 있고 관리자 목록에 만든 owner와 추가 팀이 있다. 소스: `apps/control-host/src/api/routes/agents/agents.ts`, `agent-identities.ts`, `teams.ts`와 contracts의 access-control 스키마.

## P-WEB-AGENTS — 목록·마법사·상세

전제: owner 브라우저, API로 만든 Verify Helper가 있다.

```sh
# Actor: owner.
ap_as owner
node "$B" "$RUN" open /agents
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" shot agents
node "$B" "$RUN" open "/agents/$AID"
node "$B" "$RUN" press 설정 Enter
node "$B" "$RUN" eval '({search:location.search,tabs:[...document.querySelectorAll("[role=tab]")].map(x=>({text:x.innerText,selected:x.getAttribute("aria-selected")}))})'
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" press 권한 Enter
node "$B" "$RUN" eval '({search:location.search,tabs:[...document.querySelectorAll("[role=tab]")].map(x=>({text:x.innerText,selected:x.getAttribute("aria-selected")}))})'
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" open /agents/new
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
```

기대: 목록 “전체”·“관리하는 에이전트” SegmentedControl과 개수, 카드/표 보기. 상세 탭은 개요·설정·권한·기억·정해진 시간 실행·Slack·GitHub·대화. 각 탭의 `aria-selected`가 true인지 출력으로 확인한다. Radix 탭은 `el.click()`만으로 활성화되지 않으므로 `press … Enter`를 쓴다. 탭 주소 `?tab=settings|permissions|…`, 개요는 생략한다. 새 에이전트 마법사는 이름 → 하는 일 → 시험 → 채널 연결이다. [web-members-agents.md](web-members-agents.md)의 `/agents/new` 명령을 지금 owner 브라우저에서 한 번 실행한다(owner는 고를 팀이 둘 이상이면 `select @3 "$TID"`. 이름이 겹치면 실패).

기대: 새 상세에 Member Helper가 있다("나중에 게시"라 게시 전). 설정 탭에서 카드 저장 후 버전 증가를 API로 재조회한다. API PATCH 카드·관리자 삭제·활성화 충돌은 같은 파일의 상세 절차를 쓴다.

## P-API-KEYS — 개인 key·에이전트 key

전제: owner/member cookie. key secret은 helper만 받는다.

```sh
# Actor: owner. A read-only key first: the next `key owner` replaces keys/owner.
node "$U" "$RUN" key owner personal sessions:read
ap_as owner
ap_get /v1
ap_post /v1/sessions "$(jq -nc --arg a "$AID" '{agent_id:$a,repository_id:"sample-app",message:"scope probe"}')"
KID=$(ap_web GET /v1/api-keys | head -1 | jq -r '[.items[] | select(.scopes == ["sessions:read"] and .revoked_at == null)][0].id')
ap_web DELETE "/v1/api-keys/$KID"
ap_get /v1
node "$U" "$RUN" key owner personal sessions:read,sessions:write,sessions:approve,sessions:control,sessions:recover
node "$U" "$RUN" key member personal sessions:read,sessions:write,sessions:approve,sessions:control
ap_as owner
ap_web GET /v1/api-keys
ap_get /v1/auth/me
```

기대: read-only key의 root는 200, POST는 403(scope 검사), 폐기 200 뒤 같은 key로 401. 이어 두 개인 key 201, 목록 200 `items`, key me 200 `principal.kind:"api_key"`. 사용자 개인 key는 뒤 절차에 쓰므로 아직 폐기하지 않는다. 에이전트 key 상한은 [access-control.md](access-control.md) d(별도 사용자 이름 사용).

## P-API-SESSIONS-CREATE — 모델 선택·턴·receipt

전제: owner 개인 key, AID. 이 세션은 뒤 절차 끝까지 유지한다.

```sh
# Actor: owner.
ap_as owner
CREATED=$(ap_post /v1/sessions "$(jq -nc --arg a "$AID" '{repository_id:"sample-app",agent_id:$a,model:"claude-sonnet-5",title:"Verify list target",message:"GATE-SPEC {\"id\":\"verify-list\",\"steps\":[],\"final\":\"hello from verify\"}"}')")
printf '%s\n' "$CREATED"
SID=$(printf '%s\n' "$CREATED" | head -1 | jq -r .session_id)
printf 'SID=%s\n' "$SID"
RCPT=$(printf '%s\n' "$CREATED" | head -1 | jq -r .receipt_id)
printf 'RCPT=%s\n' "$RCPT"
for i in $(seq 1 90); do
  [ "$(ap_get "/v1/sessions/$SID/turns/1" | head -1 | jq -r .status)" = completed ] && break
  sleep 2
done
ap_get "/v1/sessions/$SID/turns/1"
ap_get "/v1/sessions/$SID/turns"
ap_get "/v1/receipts/$RCPT"
ap_get "/v1/sessions/$SID"
```

기대: create 201 `status:"queued"`, `turn_id:"1"`. turn 200 `status:"completed"`, `result.subtype:"success"`. turns `items`. receipt 200. detail `model:"claude-sonnet-5"`, `runtime.model`도 동일, `agent.id==AID`, `agent.settings_version_no:1`, `created_by.display_name:"Verify Owner"`, `channel:"api"`, `repository.id:"sample-app"`, `repository.full_name:"agent/sample-app"`, `repository.branch:"main"`이다.

`model`을 빼면 에이전트 카드 모델이다. 선택은 POST body의 `model`, 가능한 값은 지금 설정의 연결이 가진 모델 목록(`/v1/connections`, `tests/fixtures/settings/fake-model.json`의 `connections.fake-messages.models`)이다. `agent_id`는 언제나 필요하다. `repository.branch`는 clone 기준이며 push 작업 브랜치는 `agent/$SID`다. 상세 정보 탭의 브랜치는 현재 “아직 볼 수 없습니다”이다. 소스: `packages/contracts/src/api/session.ts`, `packages/platform/src/sessions/session-service.ts`, `packages/react/src/blocks/session-detail.tsx`.

다음은 허용하지 않은 모델을 거절하는 경로다.

```sh
# Actor: owner.
ap_as owner
ap_post /v1/sessions "$(jq -nc --arg a "$AID" '{agent_id:$a,repository_id:"sample-app",model:"verify-unlisted-model",message:"model probe"}')"
```

기대: 422 `UNSUPPORTED_CAPABILITY`. fake-model 설정 문서의 `fake-messages` 연결은 모델 목록에 claude-sonnet-5 하나만 둔다. 서로 다른 허용 모델 사이의 선택까지 검증하려면 같은 fake provider를 쓰며 models 허용 목록에 두 모델을 둔 별도 설정 문서가 필요하다. 실제 provider로 바꾸지 않는다. source: `tests/fixtures/settings/fake-model.json`, `packages/platform/src/sessions/session-service.ts`, `apps/control-host/src/api/routes/errors.ts`.

## P-API-SESSIONS-LIST — 필터·개수·응답 필드

전제: P-API-SESSIONS-CREATE 완료, 생성한 SID가 idle. 새 기본 run에서 만든 유일한 세션의 제목이다.

```sh
# Actor: owner.
ap_as owner
ap_get '/v1/sessions?relation=started&q=Verify%20list%20target&status=idle'
ap_web GET '/v1/sessions/counts?relation=started&q=Verify%20list%20target'
ap_get '/v1/sessions?relation=shared&q=Verify%20list%20target'
ap_get '/v1/sessions?relation=assigned&q=Verify%20list%20target'
ap_get '/v1/sessions?relation=all&q=Verify%20list%20target'
ap_get '/v1/sessions?relation=invalid'
ap_get '/v1/sessions?status=closed'
```

기대: 첫 목록 200 `items` 한 개, `next_cursor:null`; id=SID. counts 200 `total:1`, `counts.idle:1`, `queued/running/needs_input/failed/stopped:0`. shared는 자기 세션을 빼므로 빈 items. assigned는 자신이 관리하는 AID의 세션을 포함한다. all도 포함. 잘못된 relation/status는 400. API q는 제목 대소문자 무시 부분 일치·ID prefix이며 최대 200자. 다른 사람의 private 세션은 목록·counts로 넓혀 볼 수 없다([access-control.md](access-control.md) e).

`channel`·`created_by`는 query가 아니다. 응답 필드다. 목록의 `agent`·`created_by`·`channel`·`model`·`repository`를 detail과 비교한다. `created_by`는 최초 시작한 사람이고 legacy·발급자 없는 key는 null일 수 있다. 소스: `packages/contracts/src/api/session.ts`, `packages/db/src/session-relations.integration.test.ts`.

## P-API-SHARE — 제목·공유·관리 열람

전제: SID·MID·TID와 owner/member cookie. owner가 만든 세션으로 공유를 바꿔 확인하고 원복한다.

```sh
# Actor: owner.
ap_as owner
ap_web PATCH "/v1/sessions/$SID" '{"title":"Verify renamed target"}'
ap_web GET "/v1/sessions/$SID/share"
ap_web POST "/v1/sessions/$SID/share" '{"scope":"private"}'
ap_as member
ap_web GET "/v1/sessions/$SID"
ap_web GET '/v1/sessions?relation=shared&q=Verify%20renamed%20target'
ap_as owner
ap_web POST "/v1/sessions/$SID/share" "$(jq -nc --arg u "$MID" '{scope:"people",user_ids:[$u]}')"
ap_as member
ap_web GET '/v1/sessions?relation=shared&q=Verify%20renamed%20target'
ap_web GET '/v1/sessions/counts?relation=shared&q=Verify%20renamed%20target'
ap_as owner
ap_web POST "/v1/sessions/$SID/share" "$(jq -nc --arg t "$TID" '{scope:"team",team_ids:[$t]}')"
ap_web POST "/v1/sessions/$SID/share" '{"scope":"workspace"}'
ap_web GET /v1/workspace/sessions
ap_web POST "/v1/sessions/$SID/audit-read" '{"justification_category":"other","justification":"verify audit read","justification_reference":"verify"}'
```

기대: rename 200 title 변경, share GET 200 `scope:"workspace"`, share 변경 200 `share`·`receipt_id`. private 뒤 member detail 404, shared 목록 items 빈 배열. people 뒤 shared 목록 SID 한 개와 counts total 1. team·workspace 변경 200. owner 목록 200 `items[].session_id`(내용 없는 메타데이터), audit-read 200 `session`·`turns`. source: `packages/contracts/src/access-control/session-shares.ts`, `session-share-requests.ts`, `apps/control-host/src/api/routes/access-control/session-shares.ts`.

## P-API-USAGE — 내 합계·설치 합계·한도

전제: owner key와 member cookie. UTC 오늘보다 앞선 기간을 쓴다.

```sh
# Actor: owner.
ap_as owner
SINCE=$(date -u +%Y-%m-01)
ap_get "/v1/usage/summary?scope=me&since=$SINCE"
ap_web GET "/v1/usage/summary?scope=me&since=$SINCE"
ap_web GET "/v1/usage/summary?scope=installation&since=$SINCE"
ap_web GET /v1/limits
ap_get /v1/limits
ap_get "/v1/usage/summary?scope=installation&since=$SINCE"
ap_get "/v1/sessions/$SID/usage"
ap_web GET '/v1/usage/summary?scope=me&since=2026-10-02&until=2026-10-01'
ap_as member
ap_web GET "/v1/usage/summary?scope=me&since=$SINCE"
ap_web GET "/v1/usage/summary?scope=installation&since=$SINCE"
ap_web GET /v1/limits
ap_as owner
```

기대: owner cookie `me`는 200, owner key `me`는 403 `web_session_required`(사용량 집계는 로그인 cookie 전용). summary 키 `scope,period,refreshed_at,session_count,cost_usd,cost_complete,token_count,run_seconds,basis`. basis는 `sessions:"created_in_period"`, `cost:"provider_usage_estimate"`, `run_time:"turn_wall_clock"`. 기간은 since 포함·until 제외이며 생성 시각 기준이다. owner cookie installation·limits만 200. key의 installation·limits와 member의 installation·limits는 403. member me는 200(아직 만든 세션이 없으면 session_count 0). 역순 기간은 400.

limits는 `scope:"installation"`, `limits.execution_slot_limit`, `usage.execution_slots_used`, `usage.storage.accounted_content:["input_messages"]`. session usage는 200 `session_id==SID`, `period:"session_lifetime"`, `cost.source:"provider_usage"`, `cost.completeness_scope:"turn_reports"`, `token_count`, `queued_input_count`. 가변 비용·토큰에 고정 숫자를 기대하지 않는다. 소스: `packages/contracts/src/api/usage.ts`, `packages/platform/src/usage/usage-service.ts`.

## P-WEB-HOME — shell·요청함·상대 시각

전제: owner 브라우저. 완료된 SID가 있다.

```sh
# Actor: owner.
ap_as owner
node "$B" "$RUN" open /
node "$B" "$RUN" shot home
node "$B" "$RUN" eval '({links:[...document.querySelectorAll("[data-slot=app-sidebar] nav a")].map(x=>x.innerText),times:[...document.querySelectorAll("main time")].map(x=>({text:x.innerText,tabIndex:x.tabIndex}))})'
node "$B" "$RUN" key Tab 1
node "$B" "$RUN" eval '(async()=>{const t=document.querySelector("main time"); t.focus(); await new Promise(r=>setTimeout(r,800)); return [...document.querySelectorAll("[role=tooltip]")].map(x=>x.innerText).join()})()'
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
```

`key Tab 1`로 키보드 입력 모드(focus-visible)를 활성화해야 focus 시 tooltip이 열린다.

기대: sidebar는 "업무 | 관리" 전환과 그 쪽의 줄이다. `/`는 관리 쪽이라 owner sidebar 링크는 홈·에이전트·세션·사용량·성과·멤버·워크스페이스 설정이다(업무 쪽의 "대화"는 전환을 눌러야 보인다). member에는 홈·멤버·워크스페이스 설정이 없으며 /usage와 팀 단독 sidebar 링크는 없다. 감사 기록 줄은 그 기록을 볼 수 있는 사람에게 보인다. 내 계정 연결·개인 API 키·언어·테마는 sidebar 아래 사용자 줄이 여는 내 계정에 있다. 홈 최근 세션의 에이전트는 이 SID에서 “—”다. 홈 “답이 필요한 요청”·“최근 세션”, 요청이 없으면 “지금 답할 요청이 없습니다”. 세션의 최근 시각은 상대 시각이다. 시각에 hover 또는 키보드 focus하면 정확한 시각 tooltip. 제목 속성만 검사하지 않는다. 요청이 있는 경우는 다음 권한 대본을 만든 뒤 다시 온다. 소스: `apps/web/src/routes/home.tsx`, `components/app-sidebar.tsx`, `apps/web/src/i18n/home.ts`.

## P-API-PENDING — 권한 요청·응답·SSE

전제: owner key, AID. SID를 덮어쓰지 않고 QSID를 쓴다. fake 연결의 설정은 `auto`로 돌고 fake가 안전 검사를 모두 허용하므로, 이 절차의 권한 요청은 대본의 `.kube/` 아래 쓰기에서 온다. 그 쓰기는 모든 모드에서 사람에게 간다(`.claude/` 아래 쓰기는 `auto`에서 분류기가 보므로 카드가 뜨지 않는다).

```sh
# Actor: owner.
ap_as owner
Q=$(ap_post /v1/sessions "$(jq -nc --arg a "$AID" --arg m 'GATE-SPEC {"id":"verify-permission","steps":[{"tool":"Write","input":{"file_path":".kube/hello.txt","content":"alpha\n"}}],"final":"wrote .kube/hello.txt"}' '{agent_id:$a,repository_id:"sample-app",message:$m}')")
printf '%s\n' "$Q"
QSID=$(printf '%s\n' "$Q" | head -1 | jq -r .session_id)
printf 'QSID=%s\n' "$QSID"
for i in $(seq 1 90); do
  [ "$(ap_get "/v1/sessions/$QSID" | head -1 | jq -r .status)" = needs_input ] && break
  sleep 2
done
ap_web GET "/v1/sessions/$QSID/pending-requests"
node "$B" "$RUN" open /
node "$B" "$RUN" shot home-request
REQ=$(ap_get "/v1/sessions/$QSID/pending-requests" | head -1 | jq -r '.items[0].request_id')
printf 'REQ=%s\n' "$REQ"
ap_web POST "/v1/sessions/$QSID/answers" "$(jq -nc --arg r "$REQ" '{request_id:$r,kind:"permission",action:"allow"}')"
ap_curl key -N --max-time 5 "$API/v1/sessions/$QSID/events" > "$EVIDENCE/pending-events.txt" || test "$?" = 28
```

기대: pending 200 `answerable:true`, items 한 개 `kind:"permission"`, `tool:"Write"`, `input.file_path:".kube/hello.txt"`. 홈 요청 카드와 세션 sidebar 대기 배지. 답 202. turn 1이 completed가 될 때까지 위 poll 방식으로 확인한다. 홈에서 카드가 사라지고 배지가 숨는다. SSE에 question/status/result 이벤트가 있고 curl timeout 28은 스트림 캡처 종료다.

## P-WEB-SESSIONS — 목록·검색·상세·결과물

전제: SID와 QSID. owner 브라우저.

```sh
# Actor: owner.
ap_as owner
node "$B" "$RUN" open /sessions
node "$B" "$RUN" type 'input[type=search]' 'Verify renamed target'
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" shot sessions-search
node "$B" "$RUN" type 'input[type=search]' 'no-such-verify-title'
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" click '필터 지우기'
node "$B" "$RUN" eval '({search:document.querySelector("input[type=search]")?.value,searchFocused:document.activeElement===document.querySelector("input[type=search]")})'
node "$B" "$RUN" open '/sessions?status=idle'
node "$B" "$RUN" open "/sessions/$SID"
node "$B" "$RUN" press 정보 Enter
node "$B" "$RUN" eval '({search:location.search,tabs:[...document.querySelectorAll("[role=tab]")].map(x=>({text:x.innerText,selected:x.getAttribute("aria-selected")}))})'
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" shot session-info
node "$B" "$RUN" press 결과물 Enter
node "$B" "$RUN" eval '({search:location.search,tabs:[...document.querySelectorAll("[role=tab]")].map(x=>({text:x.innerText,selected:x.getAttribute("aria-selected")}))})'
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" press 진행 Enter
node "$B" "$RUN" eval '({search:location.search,tabs:[...document.querySelectorAll("[role=tab]")].map(x=>({text:x.innerText,selected:x.getAttribute("aria-selected")}))})'
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
```

기대: “전체”·답변 대기·진행 중·쉬는 중·멈춤·실패 상태 SegmentedControl(정확한 번역은 `packages/react/src/messages/sessions.ts`). 표 열 세션·상태·모델·저장소·최근. 없는 검색은 “조건에 맞는 세션이 없습니다”, 필터 지우기 뒤 검색칸에 focus. 이 SID 행의 모델은 `claude-sonnet-5`, 저장소는 `agent/sample-app · main`, footer는 “1개 표시 · 검색은 지금 불러온 세션 안에서만 찾습니다.”다. 검색은 현재 불러온 페이지 안에서만 적용된다. API q와 아직 연결되지 않았고 상태 개수도 UI에 없다. “새 세션”은 사용할 수 없는 이유를 보이며 웹에서 모델을 골라 세션을 만들 수 없다.

상세 탭 진행·결과물·정보. 모델은 runtime.model, 정보에는 “에이전트 정보 없음”·“시작한 사람·경로 정보 없음”이 보이고 브랜치는 “아직 볼 수 없습니다”다. API에 필드가 생겼다고 UI가 모두 표시한다고 판정하지 않는다. 제어·ID 복사는 28×28 버튼. 결과물을 만들지 않은 SID는 빈 상태이며 결과물 다운로드 검증에는 Write 대본이 필요하다.

```sh
# Actor: owner.
ap_as owner
ap_get "/v1/sessions/$SID/outputs"
```

기대: 200 빈 items.

데모 결과물 조회·다운로드 검증은 별도 demo run의 [P-DEMO-SEED](#p-demo-seed--데모-별도-run)를 따른다.

## P-WEB-USAGE — 사용량 화면

전제: owner 브라우저와 SID.

```sh
# Actor: owner.
ap_as owner
node "$B" "$RUN" open /operations/usage
node "$B" "$RUN" shot usage-installation
node "$B" "$RUN" click '내 사용량'
node "$B" "$RUN" shot usage-owner
node "$B" "$RUN" open /operations/limits
node "$B" "$RUN" shot budgets-owner
node "$B" "$RUN" open /operations
node "$B" "$RUN" shot now-owner
node "$B" "$RUN" open /
node "$B" "$RUN" click 'Verify Owner'
node "$B" "$RUN" click 로그아웃
node "$B" "$RUN" login member
node "$B" "$RUN" open /operations/usage
node "$B" "$RUN" shot usage-member
node "$B" "$RUN" open /operations/limits
node "$B" "$RUN" shot budgets-member-sent-to-cost
```

기대: 제목 “사용량”, 탭은 비용·지금 도는 것·도구 활동·에이전트 예산(`/operations/usage`, `/operations`, `/operations/tools`, `/operations/limits`). 비용 탭은 기간(24시간·7일·30일·90일), “기간 합계”, 추이 셋, 나눠 보기, “비용이 큰 세션”, “누가 시작했나”를 보인다. 나눠 보기 표는 한 줄에 하나이고, 비용 값에 초점을 두거나 누르면 세션과 대화로 나눈 값이 뜬다. owner에게는 집계 범위 “내 사용량”·“설치 전체”가 있고 처음은 “설치 전체”다. “설치 전체”에는 “살펴볼 것”과 자리 시간 표 둘이, “내 사용량”에는 “세션 하나의 최대치”가 더 있다. member에게는 집계 범위 선택이 없고 범위는 “내 사용량”이다. 그 기간에 시작한 세션이 하나도 없으면 추이와 표 대신 “이 기간에 시작한 세션이 없습니다.”가 보인다. 지금 도는 것 탭은 owner에게 “실행 자리” 그래프, “줄”, “지금 자리를 쓰는 세션”, “보관 용량”, “에이전트별 지금”을, member에게는 맨 위의 자기 세션 수만 보인다. 에이전트 예산 탭은 owner에게만 있고, member가 주소로 열면 비용 탭으로 간다. API 수치와 같은 범위·기간으로 비교한다. 소스: `apps/web/src/routes/operations.tsx`, `operations-now.tsx`, `agent-budgets.tsx`, `packages/react/src/components/operations/`.

## P-WEB-SETTINGS — 연동·key·언어·워크스페이스

전제: member 브라우저. 기본 stack은 Slack 설정을 하지 않았다.

```sh
# Actor: member.
ap_as member
node "$B" "$RUN" open /account
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" shot account
node "$B" "$RUN" open /account/api-keys/new
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" open /account/api-keys/agents/new
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" eval '({targets:[...document.querySelectorAll("main select option")].map(x=>x.textContent),submit:[...document.querySelectorAll("main button[type=submit]")].map(x=>({text:x.innerText,disabled:x.disabled,ariaDisabled:x.getAttribute("aria-disabled")}))})'
node "$B" "$RUN" open /settings/workspace
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" eval '({switches:document.querySelectorAll("main [role=switch]").length,links:[...document.querySelectorAll("[data-slot=app-sidebar] nav a")].map(x=>x.innerText)})'
```

기대: 연동 목록 Slack “연결 안 됨”, GitHub “오너가 사용자 연결을 켜야 합니다”(“연결” 비활성), Google Workspace “준비 중”. 같은 쪽에 언어·테마, 로그인 수단, 로그인한 기기, 개인 API 키, 에이전트 키 구역이 있다(관리하는 에이전트가 없는 member는 에이전트 키 구역이 없다). member에게 “조직 API 키”는 없다. 폼은 이름·권한 카드·만료일(필수 아님), 에이전트 폼은 에이전트 선택. 이 member는 P-API-TEAMS·AGENTS에서 Verify Helper 담당 팀의 팀 관리자(팀 관리자가 없는 팀에 처음 들어간 사람)이므로 그 에이전트의 에이전트 key를 발급할 수 있다. 폼의 에이전트 칸은 “에이전트를 고르세요 / Verify Helper”이며 선택 전 제출은 비활성이다. owner는 모든 에이전트, 에이전트 관리자는 그 에이전트의 key를 발급한다(`api-key-service.ts`의 `rightFor`, `api-keys.tsx`의 `AgentKeyForm`). 역할 member만으로 발급 불가라고 판정하지 않는다. key를 화면에서 발급하면 “새 key”에 값이 한 번 보이므로 shot/eval을 하지 않고 “목록으로”를 누른다. 발급·폐기 API는 P-API-KEYS와 마지막 정리로 확인한다.

언어·테마 구역에서 한국어·日本語·English와 테마를 고른다. member가 `/settings/workspace`를 열면 권한 없음 안내만 보인다. owner로 다시 로그인한다.

```sh
# Actor: owner.
ap_as owner
node "$B" "$RUN" open /
node "$B" "$RUN" click 'Verify Member'
node "$B" "$RUN" click 로그아웃
node "$B" "$RUN" login owner
node "$B" "$RUN" open /settings/workspace
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" shot workspace
ap_web POST "/v1/workspaces/$WS/audit-retention" '{"audit_retention_days":29}'
ap_web POST "/v1/workspaces/$WS/audit-retention" '{"audit_retention_days":30}'
ap_web POST "/v1/workspaces/$WS/audit-retention" '{"audit_retention_days":90}'
ap_web POST "/v1/workspaces/$WS/slack-guest" '{"slack_guest_enabled":true}'
node "$B" "$RUN" open /audit-log
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" open /settings/workspace/integrations/slack
node "$B" "$RUN" eval '[...document.querySelectorAll("[role=switch]")].map(x=>({label:x.getAttribute("aria-label"),checked:x.getAttribute("aria-checked")}))'
ap_web GET /v1/auth/me
ap_as member
ap_web POST "/v1/workspaces/$WS/slack-guest" '{"slack_guest_enabled":false}'
ap_as owner
```

기대: workspace는 이름·ID·모델 Card. 감사 보존은 `/audit-log`에 있다. ID는 SecretField 복사, 모델은 mono Badge. 보존 29일은 400 `BAD_REQUEST` “Request body is invalid”, 30일은 200 `audit_retention_days:30`, 90일 복원도 200이다. 허용 범위 30–3650일. guest를 켜는 요청은 owner 422 `UNSUPPORTED_CAPABILITY`, me.settings 값은 false, member 403 `details.reason_code:"role"`. Slack 화면에 switch는 없다. 소스: `apps/web/src/routes/workspace-settings.tsx`, `apps/control-host/src/api/routes/access-control/workspaces.ts`. 다른 JSON 키로 보내 생긴 400을 보존 기간 경계 검증 성공으로 세지 않는다.

## P-API-SESSION-CONTROL — 후속 메시지·pause·resume·close

전제: SID 완료, QSID가 idle이며 닫히지 않았음, owner key. 각 변경 직전 revision을 읽는다.

```sh
# Actor: owner.
ap_as owner
ap_post "/v1/sessions/$SID/messages" '{"message":"GATE-SPEC {\"id\":\"verify-follow\",\"steps\":[],\"final\":\"second\"}"}'
for i in $(seq 1 90); do
  [ "$(ap_get "/v1/sessions/$SID/turns/2" | head -1 | jq -r .status)" = completed ] && break
  sleep 2
done
ap_post "/v1/sessions/$SID/interrupt" '{"target_turn_id":"2"}'
for i in $(seq 1 90); do
  [ "$(ap_get "/v1/sessions/$QSID" | head -1 | jq -r .status)" = idle ] && break
  sleep 2
done
ap_get "/v1/sessions/$QSID"
REV=$(ap_get "/v1/sessions/$SID" | head -1 | jq -r .revision)
ap_post "/v1/sessions/$SID/pause" "$(jq -nc --argjson r "$REV" '{expected_revision:$r,reason:"verify"}')"
```

기대: message 202 turn_id 2, turn completed. 이미 완료된 turn의 interrupt는 202(no-op receipt), QSID는 idle이 된다(세션의 profile 변경 경로는 없어졌다). pause 202. 아래 poll의 마지막 출력에서 paused를 확인한다.

```sh
# Actor: owner.
ap_as owner
for i in $(seq 1 90); do
  [ "$(ap_get "/v1/sessions/$SID" | head -1 | jq -r .admission_state)" = paused ] && break
  sleep 2
done
ap_get "/v1/sessions/$SID"
```

 이후 최신 revision으로 resume 202, idle/active으로 돌아오면 close한다.

```sh
# Actor: owner.
ap_as owner
REV=$(ap_get "/v1/sessions/$SID" | head -1 | jq -r .revision)
ap_post "/v1/sessions/$SID/resume" "$(jq -nc --argjson r "$REV" '{expected_revision:$r}')"
```

resume 정착을 읽어 확인한 뒤:

```sh
# Actor: owner.
ap_as owner
for i in $(seq 1 90); do
  [ "$(ap_get "/v1/sessions/$SID" | head -1 | jq -r .admission_state)" = active ] && break
  sleep 2
done
ap_get "/v1/sessions/$SID"
```

기대: admission_state active. 이어 turn 3을 느리게 만들고 terminate를 확인한다. 세션은 그 자리에서 닫히고 다시 이어 가지 않는다.

```sh
# Actor: owner.
ap_as owner
ap_post "/v1/sessions/$SID/messages" '{"message":"GATE-SPEC {\"id\":\"verify-kill\",\"steps\":[],\"final\":\"never\",\"finalDelayMs\":300000}"}'
for i in $(seq 1 90); do
  CURRENT=$(ap_get "/v1/sessions/$SID" | head -1)
  [ "$(printf '%s\n' "$CURRENT" | jq -r '[.current_turn_id,.status]|join(":")')" = '3:running' ] && break
  sleep 2
done
ap_get "/v1/sessions/$SID/turns/3"
REV=$(ap_get "/v1/sessions/$SID" | head -1 | jq -r .revision)
TERMINATE=$(ap_post "/v1/sessions/$SID/terminate" "$(jq -nc --argjson r "$REV" '{expected_revision:$r,reason:"verify terminate"}')")
printf '%s\n' "$TERMINATE"
ap_get "/v1/sessions/$SID"
TRCPT=$(printf '%s\n' "$TERMINATE" | head -1 | jq -r .receipt_id)
for i in $(seq 1 90); do
  [ "$(ap_get "/v1/receipts/$TRCPT" | head -1 | jq -r .status)" = succeeded ] && break
  sleep 2
done
ap_get "/v1/receipts/$TRCPT"
ap_get "/v1/sessions/$SID/turns/3"
```

기대: message 202 turn_id 3, 실행 중 turn running. terminate 202 `external_effects_reverted:false`, 바로 읽은 세션은 `admission_state:"closed"`, `ending:true`. 실행이 사라진 뒤 receipt succeeded, turn outcome_unknown. poll 기한이 끝나면 다음 단계로 넘기지 말고 마지막 출력으로 실패를 보고한다. source: `packages/contracts/src/api/control.ts`, `packages/platform/src/sessions/session-service.ts`, `docs/quickstart.md` 3장 ⑨. 이제 새 세션을 만들어 turn 1이 `completed`가 되면 그 `SID`로 close한다:

```sh
# Actor: owner.
ap_as owner
REV=$(ap_get "/v1/sessions/$SID" | head -1 | jq -r .revision)
ap_post "/v1/sessions/$SID/close" "$(jq -nc --argjson r "$REV" '{expected_revision:$r,reason:"verify close"}')"
for i in $(seq 1 45); do
  [ "$(ap_get "/v1/sessions/$SID" | head -1 | jq -r .admission_state)" = closed ] && break
  sleep 2
done
ap_get "/v1/sessions/$SID"
ap_post "/v1/sessions/$SID/messages" '{"message":"closed probe"}'
```

기대: close 202, 최종 detail `admission_state:"closed"`, `status:"stopped"`, message 409 `SESSION_CLOSED`. 중간 closing일 때만 `SESSION_CLOSING`. 복구가 필요한 상태 없이 recovery 성공을 기대하지 않는다. retry_restore는 실제 checkpoint 복원 실패를 만든 별도 fixture가 필요하다.

## P-WEB-LAYOUT — 좁은 화면·다크·오류·로딩

전제: owner 브라우저. 세션 화면을 다시 연다.

```sh
# Actor: owner.
ap_as owner
node "$B" "$RUN" open /sessions
W=390 THEME=dark node "$B" "$RUN" shot sessions-390-dark
W=320 THEME=light node "$B" "$RUN" open /members
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
W=320 THEME=light node "$B" "$RUN" shot members-320
node "$B" "$RUN" blockshot /sessions '*v1/sessions*' sessions-error
node "$B" "$RUN" slowshot /sessions sessions-loading 6000
node "$B" "$RUN" open /sessions
```

기대: 390px에서 sidebar가 “메뉴 열기” 뒤에 숨고 내용이 viewport보다 넓어지지 않는다. 멤버 320px은 표 내부만 스크롤된다. blockshot은 오류 안내·재시도, slowshot은 로딩 상태이며 빈 목록 성공으로 보이지 않는다. 마지막 open 뒤 실제 목록이 돌아온다. source: `apps/web/src/routes/layout.tsx`, `members.tsx`, `scripts/verify/browser.mjs`.

## P-API-CLEANUP — 에이전트·key·팀·로그아웃

전제: 본문 앞 절차를 마쳤다. key 폐기를 마지막에 한다. 만든 에이전트는 모두 지운다. `AID` 말고도 화면이나 다른 절차로 만든 것이 있으면 같은 요청으로 지운다([SKILL.md 원칙](../SKILL.md#원칙)).

```sh
# Actor: owner.
ap_as owner
ap_web DELETE "/v1/agents/$AID/additional-teams/$TID"
ap_web DELETE "/v1/agents/$AID"
ap_web GET /v1/agents
ap_web DELETE "/v1/teams/$TID/members/$MID"
ap_web DELETE "/v1/teams/$TID"
ap_web GET /v1/teams
ap_web GET /v1/api-keys
```

기대: 삭제 200, `GET /v1/agents`에서 AID가, 팀 목록에서 TID가 없다. 다음 블록은 owner 개인 key로 먼저 me 200과 key ID를 확인하고, 그 key 자체를 폐기한 뒤 같은 값으로 401을 확인한다.

```sh
# Actor: owner.
ap_as owner
REVOKED_KEY=$KEY
KEY_ME=$(ap_get /v1/auth/me)
printf '%s\n' "$KEY_ME"
KID=$(printf '%s\n' "$KEY_ME" | head -1 | jq -er '.principal | select(.kind=="api_key") | .id')
printf 'KID=%s\n' "$KID"
ap_web DELETE "/v1/api-keys/$KID"
KEY=$REVOKED_KEY
ap_get /v1/auth/me
unset KEY REVOKED_KEY KEY_ME
ap_web POST /v1/auth/logout '{}'
ap_web GET /v1/auth/me
node "$B" "$RUN" open /
node "$B" "$RUN" click 'Verify Owner'
node "$B" "$RUN" click 로그아웃
node "$B" "$RUN" open /
```

기대: revoke 200 receipt_id, key me 401, logout 204, cookie me 401. 브라우저는 `/login?redirect=%2F`. 종료는 [SKILL.md Cleanup](../SKILL.md#cleanup)의 한 줄이며 다른 project를 내리지 않는다.

## P-SLACK-SETUP — mock Slack 별도 run

전제: 기본 run과 다른 id. master key를 api와 slack role에 전달한다. 값은 출력하지 않는다.

```sh
# Actor: stack operator; select owner after login below.
export PLATFORM_SECRET_KEY=$(openssl rand -hex 32)
scripts/verify/up.sh infra/compose.mock-slack.yml
```

새 RUN으로 P-SETUP·P-WEB-LOGIN의 owner 생성/로그인, P-API-AGENTS의 agent 생성·release·활성화까지만 실행한다(팀·관리자 부분 제외). WS·AID를 기록한다. config token은 helper로 저장한다.

```sh
# Actor: owner.
ap_as owner
node "$U" "$RUN" slack-config owner "$WS"
ap_web GET "/v1/workspaces/$WS/slack/config-token"
ap_web POST "/v1/agents/$AID/slack/app" '{}'
ap_web GET "/v1/agents/$AID/slack/app"
node "$U" "$RUN" slack-install owner "$AID"
ap_web GET "/v1/agents/$AID/identities"
```

기대: config 200 `configured:true`, app 200 `created:true`, `slack_app.app_id`가 A0FAKE로 시작한다. helper 내부 install start 200 authorize_url·expires_at(출력하지 않음). complete 200 `installation.status:"verified"`, `agent_identity`. mock overlay의 `CONSOLE_ORIGIN`(`http://127.0.0.1:3000`, 로컬 호스트라 http 허용)에서 이벤트 주소를 계산하므로 `GET /v1/agents/{id}/slack/app`의 `event_url`이 `http://127.0.0.1:3000/v1/slack/events/<agent_id>`이고 `warnings:[]`, `events.state:"pending"`이다(`events_url_unset`은 콘솔 주소가 없거나 https가 아닌 비로컬 주소일 때만 온다). config token GET·PUT의 `urls`는 `redirect_url`(`http://127.0.0.1:3000/settings/linked-accounts/slack`)과 `events_url_template`(`…/v1/slack/events/{agent_id}`)이다. identities에는 active `slack_bot` 한 행이 남고 P-SLACK-INBOUND의 로컬 signed POST도 동작한다. `finalized:true`는 이벤트 주소(`CONSOLE_ORIGIN`에서 계산한 값, 이벤트 입구를 콘솔과 따로 둘 때만 owner가 설정 > 연결·도구 > 앱 연동 > Slack의 "이벤트 입구 주소"에 저장한 값, `PUT /v1/slack-settings`)가 있고 이벤트 구독 URL을 포함한 앱 manifest 갱신이 성공할 때 반환된다(권한이 변경되면 `reinstall_required` warning이 함께 올 수 있다). 소스: `packages/adapters/chat/slack/src/slack-events-finalize.ts`. 실제 Slack 배달에는 Slack이 닿는 HTTPS 콘솔 주소(`CONSOLE_ORIGIN`, 이벤트 입구가 따로면 그 저장한 주소)와 설치 finalize가 필요하다.

`mock-slack`은 앱·토큰·사용자를 메모리에만 둔다(`packages/testkit/src/fakes/slack.ts`). 그래서 재시작하면 앞서 만든 앱, bot token, config token이 모두 사라진다. DB에는 옛 기록이 남는다. 그 뒤 이벤트는 `users.info: invalid_auth`로 실패한다. 저장된 config token도 mock이 모르는 값이 되지만, 재시작만으로는 DB 상태가 바뀌지 않아 `GET …/slack/config-token`은 아직 `configured:true`, `state:"active"`다. config token을 쓰는 첫 호출이 mock에 거절되면서 상태가 바뀐다. 첫 설치 시작(`POST /v1/agents/$AID/slack/install/start`)은 그 거절을 삼키고 200 `authorize_url`을 준다. 그 뒤 GET은 `configured:false`, `state:"needs_reentry"`이고, 설치 시작은 몇 번을 불러도 409 `CONFIG_TOKEN_INVALID`("No Slack App Configuration Token is set…"), 앱 지우기도 409 `CONFIG_TOKEN_INVALID`다. 되살리는 순서는 다음과 같다.

1. `node "$U" "$RUN" slack-config owner "$WS"`로 config token을 다시 저장한다. 이때부터 설치 시작은 409 `SLACK_APP_GONE`이다.
2. `ap_web DELETE "/v1/workspaces/$WS/slack/apps/<slack_app.id>"`로 옛 앱을 지운다. 경로에 넣는 값은 플랫폼의 `slack_app.id`(UUID, `GET /v1/workspaces/$WS/slack/apps`의 `id`)이고 Slack의 `app_id`(`A0FAKE…`)가 아니다.
3. 위 블록의 `POST /v1/agents/$AID/slack/app`부터 다시 돌린다.

같은 AID에 옛 앱 기록이 남은 채 2를 건너뛰면 POST는 `created:false`를 돌려주고 설치는 `SLACK_APP_GONE`이 된다. 새 에이전트로 이 절을 처음부터 돌려도 된다. 1보다 먼저 앱을 지우려 하면(409 `CONFIG_TOKEN_INVALID`) 그 앱은 지우는 중으로 남아, 설치 시작이 409 `REVISION_CONFLICT`("This agent's Slack app is being deleted…")가 된다. 1 뒤에 2를 하면 풀린다. 이 순서와 응답은 mock Slack run에서 `ap_compose restart mock-slack`으로 확인했다.

## P-SLACK-INBOUND — 서명·inbox·중복·claim/lease

전제: P-SLACK-SETUP. helper는 mock이 생성한 일회용 signing secret을 DB에서 읽기만 하고 컨테이너 안에서 서명한다. 비밀값을 host 명령 인자나 출력으로 옮기지 않는다. inbox를 DB 쓰기로 만들지 않는다.

```sh
# Actor: owner.
ap_as owner
node "$U" "$RUN" slack-event "$AID" challenge
node "$U" "$RUN" slack-event "$AID" bad
node "$U" "$RUN" slack-event "$AID" stale
node "$U" "$RUN" slack-event "$AID" malformed
node "$U" "$RUN" slack-event "$AID" event
node "$U" "$RUN" slack-event "$AID" duplicate
node "$U" "$RUN" slack-event "$AID" bot
ap_compose exec -T postgres psql -U postgres -d sessions -c "select event_id,status,drop_reason,attempts,claim_token is null as claim_clear,lease_expires_at is null as lease_clear from slack_inbound_events where event_id in ('EvVerify1','EvVerifyBot') order by event_id"
ap_compose logs slack | grep -E 'Slack event claimed|Slack inbox pass'
```

기대: challenge 200 `challenge:"verify-challenge"`; bad/stale 401 `UNAUTHORIZED`; 서명은 맞지만 JSON이 틀리면 400 `BAD_REQUEST`. event/duplicate/bot 모두 200 `ok:true`. EvVerify1은 한 행뿐이다. slack loop가 처리하면 status processed, attempts 1, claim_clear·lease_clear true. EvVerifyBot은 dropped, drop_reason bot_message, attempts 0. SQL이 received를 보여도 완료로 보고하지 않는다. 다음 pass 뒤 재조회한다. 로그 “Slack event claimed”와 “Slack inbox pass”의 claimed/processed를 실제 출력으로 확인한다.

claim은 thread head를 DB advisory lock·SKIP LOCKED로 직렬화하고 lease가 살아 있는 thread 뒤 이벤트를 막는다. complete/fail은 claim_token과 DB now()로 fence하며 만료 claim은 재시도, 최대 5회 뒤 failed다. handler의 성공 경로만으로 lease 만료·경합·실패 복구를 검증했다고 보고하지 않는다. 전제는 handler를 지연/실패시키는 제어 가능한 실행 환경이다. 해당 경합 증거는 `packages/db/src/surface/slack-inbound-claims.test.ts`의 실제 PostgreSQL 테스트로 따로 수집한다. slack role의 handler는 더 이상 no-op이 아니다. 채널 binding과 연결된 계정이 맞으면 멘션이 세션을 열고(P-SLACK-MENTION-ONLY), 세션이 기다리는 요청은 카드로 게시되며 그 카드의 버튼은 서명된 interaction으로 처리된다(P-SLACK-APPROVAL-CLICK). 이 절차는 서명·inbox·claim 상태만 본다.

## P-SLACK-REVOKED — 앱 제거 뒤 연결 해제와 재설치

전제: P-SLACK-SETUP로 설치까지 끝난 run(active identity 한 행). `slack-event`의 `uninstall`은 지금 보낸 `app_uninstalled`, `uninstall-late`는 한 시간 전에 보낸 것이다(seq가 같으면 같은 event id, 즉 재전송).

```sh
# Actor: owner.
ap_as owner
Q="select i.status inst, a.status ident, a.revision, a.revoked_at is not null as revoked_at_set from agent_identities a join slack_installations i on i.id=a.installation_id where a.agent_id='$AID' order by a.created_at"
node "$U" "$RUN" slack-event "$AID" uninstall C0VERIFY 1
node "$U" "$RUN" slack-event "$AID" uninstall C0VERIFY 1          # 재전송
ap_compose exec -T postgres psql -U postgres -d sessions -c "$Q"
ap_web GET "/v1/agents/$AID/identities"
node "$B" "$RUN" open "/agents/$AID?tab=slack"
node "$U" "$RUN" slack-install owner "$AID"                       # 재설치
node "$U" "$RUN" slack-event "$AID" uninstall-late C0VERIFY 2    # 재설치 뒤 늦게 온 옛 이벤트
ap_compose exec -T postgres psql -U postgres -d sessions -c "$Q"
# 이벤트 없는 제거: mock이 bot token을 token_revoked로 답하게 한다.
ap_compose exec -T api bun -e "await fetch('http://mock-slack:4020/fake/revoked-tokens',{method:'POST',body:JSON.stringify({app_id:'<slack_app.app_id>'})})"
ap_web GET "/v1/agents/$AID/slack-channels?ids=C0A"
ap_compose exec -T postgres psql -U postgres -d sessions -c "$Q"
```

기대: 첫 이벤트 뒤 install `revoked`, identity `revoked`·revision 2·`revoked_at` 채움, 재전송은 변화 없음. 콘솔 Slack 탭 상단은 "재설치 필요". 재설치하면 새 active 행이 하나 더 생기고 상단이 "연결됨". 늦은 이벤트는 `processed`로 받되 새 행은 active 그대로. 이벤트 없는 제거는 channels가 409 `SLACK_NOT_INSTALLED`이고 같은 호출로 identity가 `revoked`가 된다. `invalid_auth`는 이 경로를 타지 않는다(상태 불변).

Slack 연결 콜백 화면·연결 해제는 [access-control.md](access-control.md) c의 4와 [web-settings.md](web-settings.md) 4를 이어서 실행한다. 에이전트 신원 수동 연결/회수·Slack 채널 binding·처리 시점 권한 판정은 c·g의 진단 블록이다. 함수 직접 호출 결과와 HTTP inbound 증거를 구분한다.

## P-SLACK-MENTION-ONLY — 채널 사용과 에이전트 멘션 설정

전제: P-SLACK-SETUP, 그리고 owner가 [access-control.md](access-control.md) c의 4로 Slack 계정(`U0MOCK`)을 연결한 상태. mock의 채널 목록은 비어 있어 이름을 모르는 채널은 화면에 "채널 ID: …"로 보인다. 이름이 보여야 하면 api 컨테이너에서 `http://mock-slack:4020/fake/channels`에 `{app_id, channels:[{name}]}`를 POST하고, 돌아온 id로 binding을 만든다(목록이 고른 채널처럼).

```sh
# Actor: owner.
ap_as owner
ap_web PUT "/v1/agents/$AID/slack-bindings" "{\"channel_id\":\"$SUP\",\"mode\":\"on\",\"home\":true}"
ap_web PUT "/v1/agents/$AID/slack-bindings" "{\"channel_id\":\"$ALR\",\"mode\":\"off\"}"
ap_web PUT "/v1/agents/$AID/slack-bindings" "{\"channel_id\":\"$ALR\",\"mode\":\"mention\"}"   # 400
ap_web GET "/v1/agents/$AID/slack/app/settings"                                            # mention_only:true
node "$U" "$RUN" slack-event "$AID" plain "$SUP" 1
node "$U" "$RUN" slack-event "$AID" mention "$SUP" 2
node "$U" "$RUN" slack-event "$AID" mention "$ALR" 3
ap_web PUT "/v1/agents/$AID/slack/app/settings" '{"mention_only":false}'
node "$U" "$RUN" slack-event "$AID" plain "$SUP" 4
node "$U" "$RUN" slack-event "$AID" plain "$ALR" 5
ap_compose exec -T postgres psql -U postgres -d sessions -c "select surface_ref from session_links order by created_at"
```

기대: binding PUT 200, 옛 값 `mention`은 400(`expected one of "off"|"on"`). 이벤트는 모두 200 `ok:true`이고 `slack_inbound_events`는 processed. session_links는 `<SUP>:1792800002.000001`(멘션)과 `<SUP>:1792800004.000001`(꺼진 뒤 멘션 없는 글) 둘뿐이다. 1(켜짐인데 멘션 없음), 3·5(사용 꺼진 채널)는 세션을 열지 않는다. `slack-event`의 `mention`·`plain`은 `[channel seq]`를 받아 seq마다 새 event id와 thread를 만든다. `plain`은 `channel_type: channel`이라 비공개 채널(G…)에 보내면 채널 종류 불일치로 거절된다. `D…` 채널에 보낸 `plain`은 `U0MOCK`이 bot에게 보낸 DM(`channel_type: im`)이다.

스레드 답글은 `reply <channel> <seq> <parent seq>`로 보낸다(멘션 없는 `message`, `thread_ts`는 parent seq의 글). 위 2(멘션)의 스레드에 `reply "$SUP" 3 2`를 보내면 `mention_only`가 켜져 있어도 그 세션의 turn 2가 된다(대화 중인 스레드는 멘션 없이 잇는다). 세션이 없는 1의 스레드에 `reply "$SUP" 4 1`은 켜짐·꺼짐 모두 무시된다. turn 수는 `select l.thread_id, (select count(*) from turns t where t.session_id=l.session_id) from session_links l`로 읽는다.

## P-SLACK-APPROVAL-CLICK — Slack 스레드 세션의 승인 카드를 눌러 처리

전제: P-SLACK-SETUP과 owner의 Slack 계정(`U0MOCK`) 연결([access-control.md](access-control.md) c의 4를 owner로), 에이전트 활성화, `C0SUP`에 `home` binding(P-SLACK-MENTION-ONLY의 첫 PUT). worker 슬롯이 기본 3개이고 idle 세션도 슬롯을 쥔다. 세션이 `queued`에 머물면 이미 끝난 세션을 `POST /v1/sessions/{id}/terminate`(`expected_revision`)로 닫는다. mock의 카드 기록에는 앱 표시가 없으므로 한 run에는 Slack 에이전트를 하나만 둔다(`slack-cards`·`slack-click`은 모든 카드를 본다). 이미 update된 카드는 답한 카드로 보고 건너뛴다. 서명은 mock이 자기 앱 secret으로 만든다. helper는 secret도 컨테이너 환경도 읽지 않는다.

```sh
# Actor: owner. 모든 모드에서 사람에게 가는 .kube/ 쓰기 두 번: 허용한 뒤에도 두 번째 쓰기에 카드가 다시 온다.
ap_as owner
SPEC='GATE-SPEC {"id":"s2","steps":[{"tool":"Write","input":{"file_path":".kube/a.txt","content":"a\n"}},{"tool":"Write","input":{"file_path":".kube/b.txt","content":"b\n"}}],"final":"done"}'
node "$U" "$RUN" slack-event "$AID" mention C0SUP 11 "" "run $SPEC"
node "$U" "$RUN" slack-cards "$AID"                      # 카드 한 장: permission.allow·permission.deny
node "$U" "$RUN" slack-click "$AID" allow
node "$U" "$RUN" slack-cards "$AID"                      # 첫 카드의 last_update가 "허용됨", 같은 스레드에 두 번째 카드
node "$U" "$RUN" slack-click "$AID" deny
node "$U" "$RUN" slack-cards "$AID"                      # 두 번째 카드의 last_update가 "거부됨"
ap_compose exec -T postgres psql -U postgres -d sessions -c "select answer->>'decision' decision, answer->>'remember' remember, settled_answer_result, payload->'remember_offer' from pending_requests where tool='Write' order by created_at"
node "$U" "$RUN" slack-click-bad "$AID"                  # 401 UNAUTHORIZED
```

기대: `slack-event`는 200 `ok:true`, 카드는 스레드마다 새로 온다(몇 초 걸린다. 필요하면 `slack-cards`를 다시). `slack-click`은 `{"ok":true,"status":200,"body":{"ok":true}}`. 두 카드의 `last_update`는 각각 `*허용됨* · <@U0MOCK>`, `*거부됨* · <@U0MOCK>`으로 시작한다(뒤에 카드 요약이 붙는다). `pending_requests`에는 두 행이 생긴다. 하나는 `allow`이고 다른 하나는 `deny`이며, 둘 다 `remember`는 비어 있고 `settled_answer_result`는 `applied`, `remember_offer`는 비어 있다. 세션은 idle이 된다. 틀린 서명은 401 `UNAUTHORIZED`.

주의: "이 세션 동안 허용" 버튼(`permission.allow_session`)은 엔진이 그 호출을 덮는 규칙을 제안할 때(`remember_offer`)만 붙고, 그 규칙 문장이 너무 길면 빠진다. 이 대본의 카드는 `.kube/` 아래 쓰기에서 온다. 기본 mock run에서 예전 셸 명령 카드에는 제안이 없어 이 버튼이 붙지 않았다. `.kube/` 쓰기 카드에서는 아직 다시 보지 않았으므로, 엔진이 제안을 주면 버튼이 붙고 아래 `slack-click allow-session` 결과와 `remember_offer`도 달라진다. 코드는 버튼이 없음을 보장하지 않는다: `offerableRules`는 호출이 묻기 규칙에 걸렸는지 보지 않으므로 엔진이 제안을 주면 붙는다. 버튼이 나올 수 있는 곳은 `default` 모드에서 규칙 밖 호출을 물을 때다. 예전 셸 카드의 기본 mock run에서 `slack-click allow-session`은 `no open card offers permission.allow_session`으로 끝난다. 세션 허용은 단계마다 시험이 지킨다. 제안 거르기는 `packages/adapters/runtimes/claude/src/runtime.test.ts`의 "canUseTool hands the host only the allow rules it may offer…"가 맡는다. 버튼은 `packages/adapters/chat/slack/src/slack-prompts.test.ts`의 "an offered rule adds a button…"과 "an allow kept for the session says so…"가 맡는다. 저장과 전달은 `packages/db/src/pending-requests.integration.test.ts`의 "a request that offered rules takes the answer…"가, worker가 엔진에 넘기는 일은 `apps/worker/src/pending-requests.test.ts`의 "hands the run the registered rules with an allow that asked to remember"가 맡는다. 클릭 처리 중 Slack 호출이 실패하면(예: `users.info` 429) 클릭은 200을 받지만 답은 반영되지 않는다. 그때 누른 사람에게 "지금은 요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요" ephemeral이 가고 카드는 그대로다. push 승인 카드는 없다. push 요청은 에이전트의 push 정책이 바로 결정한다.

## P-A0 — Slack 이벤트·DB helper

mock Slack run(P-SLACK-SETUP)에서 Slack 이벤트를 보내고 DB를 읽는 helper다. P-CONVERSATION-RUNTIME과 [Slack 대화](./slack-conversation.md)가 쓴다. 이벤트는 api 컨테이너 안에서 보낸다(`a0_event`). seq가 6자리를 넘으므로 `web-user.mjs`를 거치지 않는다. 글의 ts는 `1792800000+seq`이다. 이벤트마다 `{"ok":true}`와 200이 나와야 한다. 빈 출력이면 같은 줄을 다시 보낸다.

```sh
# Actor: stack operator. 새 셸이면 이 함수들을 다시 정의하고 시작한다.
a0_event() { ap_compose exec -T -w /app api bun -e "$(cat scripts/verify/slack-event.ts)" "$@"; }
a0_mock() { ap_compose exec -T api bun -e 'const [path, body] = process.argv.slice(1); const r = await fetch("http://mock-slack:4020" + path, body ? { method: "POST", body } : {}); console.log(await r.text())' "$@"; }
a0_sql() { ap_compose exec -T postgres psql -U postgres -d sessions -c "$1"; }
a0_val() { ap_compose exec -T postgres psql -U postgres -d sessions -tA -c "$1"; }
a0_settle() { # 받은 이벤트를 worker가 모두 처리할 때까지(최대 60초)
  for i in $(seq 1 60); do
    [ "$(a0_val "select count(*) from slack_inbound_events where status='received'")" = 0 ] && return 0
    sleep 1
  done
  echo "inbox not settled"; return 1
}
a0_link() { # <who> <slack user>: mock IdP의 mock_user로 다른 Slack 사람을 잇는다
  ap_as "$1"
  START=$(ap_web POST /v1/linked-accounts/slack/start | head -1)
  AP_COOKIE_EXTRA=$(sed -n 's/^[Ss]et-[Cc]ookie: \(werft_slack_link=[^;]*\).*/\1/p' "$VERIFY_RUN/headers" | tr -d '\r')
  BODY=$(printf '%s' "$START" | jq -r --arg u "$2" '.authorize_url + "&mock_user=" + $u' | ap_compose exec -T api bun -e 'const r = await fetch((await Bun.stdin.text()).trim(), { redirect: "manual" }); const q = new URL(r.headers.get("location")).searchParams; console.log(JSON.stringify({code: q.get("code"), state: q.get("state")}));')
  ap_web POST /v1/linked-accounts/slack/callback "$BODY" | tail -1
  unset START BODY AP_COOKIE_EXTRA
}
```

`a0_link <who> <slack user>`는 P-API-MEMBERS로 초대·수락한 사람에게 mock IdP의 Slack 사람을 잇는다. callback은 201이다.

## P-A0-DEFERRED — 호출자가 없는 경로

route·운영자 명령·런타임 호출자가 없는 진입점은 `tests/a0-deferred-paths.test.ts`의 목록에 적고, 실제 postgres에서 돈 통합 시험 출력으로 실제 출력을 대신한다. mock DB 시험은 해당하지 않는다. 에이전트 lead 아래에서는 로컬 통합 시험이 막혀 있으므로 main CI의 integration job 로그를 쓴다. 그 run의 `headSha`가 확인할 커밋이고, integration job이 `success`로 실제로 돌았는지(건너뛴 job이 아닌지) 본다.

```sh
# Actor: anyone with gh. 호출자가 없다는 증거.
bun test tests/a0-deferred-paths.test.ts
gh run list --workflow ci.yml --branch main --commit <sha> --json databaseId,headSha,conclusion
gh run view <run> --json jobs --jq '.jobs[]|select(.name|test("integration"))|{name,databaseId,conclusion}'
gh run view --job <job> --log > "$EVIDENCE/ci-<job>.log"
grep -E '\((pass|fail|skip)\)' "$EVIDENCE/ci-<job>.log" | grep -F '<test name>'
```

기대: `tests/a0-deferred-paths.test.ts` 2 pass(호출자 `[]`). 목록의 진입점을 다루는 시험 파일마다 fail 0·skip 0이다.

`tests/a0-deferred-paths.test.ts`는 선언한 파일 밖의 제품 코드·`scripts/`에서 그 이름(식별자나 문자열)이 나오면 실패한다. 실패하면 그 경로에 호출자가 생긴 것이다. 그 epic에서 그 경로의 실제 출력을 verify stack으로 내고 시험의 목록에서 뺀다. 지금 목록은 비어 있다.

실제 Slack(개발 워크스페이스)에서만 보이는 것은 mock으로 대신하지 않는다. `conversations.members`의 실제 응답, metadata가 붙은 mirror 왕복, tombstone 원본 필드는 bot token을 여는 단계가 필요하므로 오너가 직접 돌린다.

## P-CONVERSATION-RUNTIME — 대화 런타임의 턴 하나

전제: mock Slack run에 런타임 overlay를 더해 띄운다. `up.sh infra/compose.mock-slack.yml infra/compose.conversation-runtime.yml`(P-SLACK-SETUP처럼 버리는 `PLATFORM_SECRET_KEY`를 같은 호출에서 준다). doctor 목록에 `conversation-runtime running healthy`가 있어야 한다. P-SLACK-SETUP까지 끝낸 뒤, owner의 Slack 사람(`U0MOCK`)을 잇고(P-A0의 `a0_link owner U0MOCK`), 채널 하나를 만들어 binding `on`으로 켜고 멘션 하나를 보낸다. 런타임이 있으면 에이전트는 몇 초 안에 저절로 부르면 답하게 된다(rollout `on`). DB는 읽기만 한다. 런타임 컨테이너의 환경을 읽는 probe는 쓰지 않는다(agent-guard가 막는다).

```sh
# Actor: stack operator. a0_event·a0_mock·a0_sql은 P-A0의 것.
PUB=$(a0_mock /fake/channels "$(jq -nc --arg app "$APP" '{app_id:$app, channels:[{name:"t2-runtime", bot_member:true, user_ids:["U0MOCK"]}]}')" | jq -r '.channels[0].id')
ap_as owner
ap_web PUT "/v1/agents/$AID/slack-bindings" "{\"channel_id\":\"$PUB\",\"mode\":\"on\",\"home\":true}"
ap_web GET "/v1/agents/$AID/slack/proactive" | head -1   # switches_mention_path:false면 부르면 답한다
a0_event "$AID" mention "$PUB" 2 "" 'GATE-SPEC {"id":"t2-verify","steps":[{"tool":"mcp__conversation__reply","input":{"body":"conversation runtime verify","reason":"asked directly"}}],"final":"done"}'
a0_settle; sleep 5
ap_compose logs --no-log-prefix conversation-runtime | grep conversation_turn
a0_sql "select root_kind, requester_user_id, call_class, call_key, attempt, state, conversation_turn_id from conversation_calls"
a0_sql "select id, origin, state, requester_kind, decision, answer_text from conversation_turns where origin = 'm2'"
a0_sql "select calls, tool_calls, refusal from conversation_turn_permits"
ap_compose exec -T api bun -e 'const r = await fetch("http://fake-messages:4011/requests?spec=t2-verify"); console.log(await r.text())'
ap_compose logs --no-log-prefix egress-proxy | grep conversation_call_id
docker inspect "$(ap_compose ps -q conversation-runtime)" --format 'readonly={{.HostConfig.ReadonlyRootfs}} mounts={{len .Mounts}} networks={{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'
ap_compose exec -T conversation-runtime sh -c 'ls -A /conversation | wc -l'
```

기대: 턴에는 도구가 실리므로 fake 모델은 `CALL-SPEC`(도구 없는 호출용)을 읽지 않고 `GATE-SPEC`을 읽는다. 런타임 로그는 `conversation_turn.started`·`ended`(`outcome:"completed"`)·`reported`(`reported:"recorded"`) 세 줄이고 id만 있다(입력·답·토큰 없음). 원장은 턴의 provider 호출마다 한 줄이고(이 대본은 결정 하나와 마무리로 두 줄), 줄마다 proxy가 그 요청을 물을 때 예약되어 따로 정산된다: `root_kind` `user`, `requester_user_id`는 연결한 owner, `call_class` `m2`, `call_key` `<turn id>:m2`, `attempt`는 턴 안 호출 순번(1부터), `state` `settled`. 턴 줄은 `m2`·`decided`·`user`·`reply`·`conversation runtime verify`, 허가 줄은 `calls`가 원장 줄 수와 같고 `tool_calls` 1, `refusal` 비어 있음. fake 모델 기록은 `spec_id:"t2-verify"` 두 건(`step` 0, 1)이고, `tools`는 모두 `mcp__conversation__`로 시작한다. proxy 로그는 `purpose:"provider"`와 그 호출 id, status 200. inspect는 `readonly=true mounts=1`(등록 소켓)이고 network는 `…_conversation-runtime` 하나다. 주제 디렉터리는 1개다. 주제 세션이 10분 동안 살아 있기 때문이다.

같은 주제로 10분 안에 턴을 더 보내면 같은 엔진에서 이어진다. 런타임 안 `/proc/*/status`의 `claude` pid가 턴 사이에 그대로이고, proxy 로그에는 턴마다 자기 호출 id로 status 200이 한 줄씩 남는다. 세션이 본 멘션을 지우고(`slack-event "$AID" delete "$PUB" 2 0`) 턴을 보내면 새 pid로 시작한다. `ap_compose restart conversation-runtime` 뒤에는 주제 디렉터리 0개, `claude` 프로세스 없음이고 다음 턴은 `completed`다. fake 모델 기록(`/requests`)에는 메시지 본문이 없어서 새 세션의 첫 요청 내용은 여기서 보지 못한다. 그것은 `tests/conversation-runtime-flow.test.ts`가 본다.

결정 도구는 `GATE-SPEC`의 `steps`로 부른다(예: `{"tool":"mcp__conversation__reply","input":{"body":"…","reason":"…"}}`, 그 뒤 `final`). 턴 행에 `decision`·`decision_reason`이 남으며 `answer_text`는 reply의 본문일 때만 채워진다. 결정 뒤에도 턴은 `completed`로 끝난다. permit이 decided 턴의 provider 호출을 받기 때문이다. 없는 task id의 `route_to_task`는 거절되어 `no_decision`이다. 같은 턴의 두 번째 결정과 결정 뒤의 읽기 도구는 거절되며, 둘 다 `conversation_turn_permits.tool_calls`에 더해지지 않는다. 읽은 글이 지워진 턴은 `voided_by_delete`다. mock 스레드는 bot이 쓴 글만 알므로 `a0_mock /fake/threads`로 U0MOCK 답글(`1792800005.000001`)을 심는다. 그다음 `read_thread` 뒤의 결정 step에 `delayMs`를 주고, 그사이 `slack-event "$AID" delete "$PUB" 5 2`로 지운다. 그 턴의 엔진은 마지막 provider 호출이 거절되어 `failed`(`api_error`)로 끝나고, 기록은 `voided_by_delete`다.

런타임을 끄면 멘션은 기다린다. `ap_compose stop conversation-runtime` 뒤 새 seq로 멘션을 보내면 답이 없고 원장 줄 수는 그대로다. `ap_compose start conversation-runtime` 뒤 몇 초 안에 그 턴이 `decided`가 된다. 런타임 안에서 다른 서비스로 직접 가는 길이 없는 것은 `ap_compose exec -T conversation-runtime bun -e`로 `node:net` 연결을 시도해 본다: `egress-proxy:3128`·`3129`만 열리고 `api`·`postgres`·`fake-messages`는 이름이 풀리지 않는다. 소스: `apps/control-host/src/api/conversation-runtime.ts`, `apps/worker/src/conversation/`.

## P-WEBDM-WRITE — 웹 DM에 글 쓰기

전제: P-CONVERSATION-RUNTIME과 같은 overlay로 띄운 run(`up.sh infra/compose.mock-slack.yml infra/compose.conversation-runtime.yml`, 버리는 `PLATFORM_SECRET_KEY`). P-WEB-LOGIN의 owner bootstrap·login, `ap_store_keys`, P-API-AGENTS의 팀·에이전트·release·활성화까지 끝낸다. Slack 앱과 계정 연결은 없어도 된다(글의 거울은 `not_target`). `ids.sh`에 `AID`.

```sh
# Actor: owner. 1) 개인 대화가 꺼진 에이전트: 409, 아무것도 남지 않는다.
ap_as owner
ap_web PUT "/v1/agents/$AID/dm/settings" '{"dm_enabled":false}'
ap_web POST "/v1/agents/$AID/dm/messages" '{"topic_id":null,"client_message_id":"t3-off-1","body":"hello while off"}'
ap_compose exec -T postgres psql -U postgres -d sessions -tA -c "select (select count(*) from conversations where agent_id='$AID'), (select count(*) from conversation_inputs where agent_id='$AID'), (select count(*) from conversation_turns where agent_id='$AID' and origin='m2')"
# 2) 켜고 답하는 대본을 쓴다. 에이전트는 런타임이 있으면 저절로 부르면 답한다.
ap_web PUT "/v1/agents/$AID/dm/settings" '{"dm_enabled":true}'
SPEC='GATE-SPEC {"id":"t3-webdm","steps":[{"tool":"mcp__conversation__reply","input":{"body":"web dm answer","reason":"asked directly"}}],"final":"done"}'
ap_web POST "/v1/agents/$AID/dm/messages" "$(jq -nc --arg b "$SPEC" '{topic_id:null,client_message_id:"t3-on-1",body:$b}')"
ap_web GET "/v1/agents/$AID/dm/topics/<topic_id>" | head -1 | jq -c '[.messages[] | {source, mirror, not_started, turns: [.turns[] | {attempt, state, decision, end_reason, answer}]}]'
# 3) 같은 키·같은 본문, 같은 키·다른 본문.
ap_web POST "/v1/agents/$AID/dm/messages" "$(jq -nc --arg b "$SPEC" '{topic_id:null,client_message_id:"t3-on-1",body:$b}')"
ap_web POST "/v1/agents/$AID/dm/messages" '{"topic_id":null,"client_message_id":"t3-on-1","body":"another body"}'
```

기대: 1은 409 `AGENT_NOT_RUNNABLE`(`details.reason_code` `dm_off`)이고 세 수가 `0|0|0`이다. 2의 쓰기는 201 `{"id":…,"topic_id":…,"seq":1,"mirror":"not_target","not_started":null}`. 몇 초 뒤 주제 읽기의 글은 `source` `web`이고 턴 하나가 `attempt` 1·`ended`·`reply`·`decided`·`answer` `web dm answer`다. 런타임 로그는 `started`·`ended`(`completed`)·`reported`(`recorded`). 턴 줄은 `requester_kind` `user`, `requester_id`는 owner다. 3의 첫째는 201로 같은 `id`·`seq`, 둘째는 409 `IDEMPOTENCY_CONFLICT`이고 m2 턴 수는 그대로다. 결정 없는 대본(`"steps":[]`)을 쓰면 그 글의 턴이 결정 없이 끝나 다시 시도되고, 셋째 줄이 `gave_up_after_retries`로 끝난다. `topic_id`를 null로 쓴 글은 모두 이어지는 한 대화라서 응답의 `topic_id`가 같고, 쓴 차례대로 하나씩 답한다. 아래의 읽기에는 앞의 글도 함께 나오니 마지막 글을 본다.

```sh
# Actor: owner. 4) 받은 뒤 시작 전에 끈 글. 런타임을 멈추고 45초(묻는 간격의 두 배) 뒤에 쓴다.
ap_compose stop conversation-runtime
ap_web POST "/v1/agents/$AID/dm/messages" '{"topic_id":null,"client_message_id":"t3-late-off-2","body":"late"}'
ap_web GET "/v1/agents/$AID/dm/topics/<topic_id>" | head -1 | jq -c '[.messages[] | {not_started, turns: [.turns[] | {state, waiting, end_reason}]}]'
ap_web PUT "/v1/agents/$AID/dm/settings" '{"dm_enabled":false}'
ap_web GET "/v1/agents/$AID/dm/topics/<topic_id>" | head -1 | jq -c '[.messages[] | {not_started, turns: [.turns[] | {state, end_reason}]}]'
# 5) 턴이 서지 않은 글: 스위치 shadow에서 쓰고 개인 대화를 끈다. 런타임이 있는 동안 내린 스위치는
# 몇 초 안에 다시 on이 되므로, 4에서 런타임을 멈춘 지 3분 20초가 지난 뒤에 한다.
ap_web PUT "/v1/agents/$AID/dm/settings" '{"dm_enabled":true}'
ap_web POST "/v1/agents/$AID/slack/notice/rollout" '{"rollout":"shadow"}'
ap_web POST "/v1/agents/$AID/dm/messages" '{"topic_id":null,"client_message_id":"t3-shadow","body":"written in shadow"}'
ap_web PUT "/v1/agents/$AID/dm/settings" '{"dm_enabled":false}'
ap_web GET "/v1/agents/$AID/dm/topics/<topic_id>" | head -1 | jq -c '[.messages[] | {not_started, turns}]'
# 6) API key와 거울 다시 보내기.
node "$U" "$RUN" key owner personal sessions:read,sessions:write
ap_as owner
ap_post "/v1/agents/$AID/dm/messages" '{"topic_id":null,"client_message_id":"t3-key","body":"from a key"}'
ap_web POST "/v1/agents/$AID/dm/messages/<2의 id>/mirror" '{}'
```

기대: 4의 쓰기는 201 `not_started` null이고, 끄기 전 턴은 `waiting`(`reason` `queued`)이다. 끈 뒤 턴은 `ended`·`end_reason` `dm_turned_off`이고 줄은 `ended`(`{"outcome":"failed","reason":"dm_turned_off"}`)다. 멈춘 직후(45초 전)에 쓰면 멈추던 런타임의 열린 요청이 턴을 가져가 줄이 `leased`로 남고, 끄기가 그 턴을 끝내지 않는다. 5의 쓰기는 201 `not_started` `rollout_not_on`·턴 없음이고, 끈 뒤 읽기는 `not_started` `dm_off`다. 6의 key는 403 `FORBIDDEN`(`This principal does not hold conversation.post`)이고, 쓸 수 있는 개인 key라 `reason_code`는 `role`이다(폐기했거나 DB에 없는 key는 `disabled`). 그리고 `authz_decisions`에 `conversation.post` deny 한 줄이 는다. 거울이 `not_target`인 글의 다시 보내기는 409 `REVISION_CONFLICT`(`reason_code` `not_unconfirmed`)다. 소스: `apps/control-host/src/api/routes/surface/direct-message-writes.ts`, `packages/platform/src/conversations/direct-message-writes.ts`, `web-inputs.ts`.

## P-WEBDM-MOVE — 웹 DM의 스레드와 말 옮기기

전제: P-WEBDM-WRITE의 2까지(에이전트가 켜져 있다). 다른 사람의 확인에는 P-API-MEMBERS의 `member`.

```sh
# Actor: owner. 1) 일을 맡기면 스레드가 생기고, 그 답은 대화에도 보인다.
ap_as owner
dm_talk() { ap_web GET "/v1/agents/$AID/dm/talk" | head -1 | jq -c '.items[]|{kind,id,threads,text}'; }
dm_threads() { ap_web GET "/v1/agents/$AID/dm/threads" | head -1 | jq -c '.items[]|{id,group,session:.session.id,from_talk}'; }
dm_say() { ap_web POST "/v1/agents/$AID/dm/messages" "$(jq -nc --arg k "$1" --arg b "$2" '{topic_id:null,client_message_id:$k,body:$b}')" | head -1; }
dm_say move-1 'GATE-SPEC {"id":"move-1","steps":[{"tool":"mcp__conversation__spawn_task","input":{"goal":"notes","done_when":"done","reason":"work"}}],"final":"notes done"}'
dm_say move-2 'GATE-SPEC {"id":"move-2","steps":[{"tool":"mcp__conversation__spawn_task","input":{"goal":"tests","done_when":"done","reason":"work"}}],"final":"tests done"}'
sleep 60; dm_talk; dm_threads
# 2) 에이전트가 첫 스레드로 보낸 말. <A>와 <B>는 위 두 스레드의 id, <세션 A>는 A의 session이다.
dm_say move-3 'GATE-SPEC {"id":"move-3","steps":[{"tool":"mcp__conversation__route_to_task","input":{"task_id":"<세션 A>","reason":"same work"}}],"final":"went on"}'
sleep 40
# 3) B로, 새 스레드로 옮긴다. <M>은 move-3의 id다.
ap_web POST "/v1/agents/$AID/dm/messages/<M>/move" '{"from_topic_id":"<A>","to":{"kind":"thread","topic_id":"<B>"}}'
sleep 40; dm_talk; dm_threads
ap_web POST "/v1/agents/$AID/dm/messages/<M>/move" '{"from_topic_id":"<B>","to":{"kind":"new_thread"}}'
sleep 40; dm_talk; dm_threads
# Actor: member. 4) 남의 대화는 비어 있고, 말도 스레드의 세션도 없는 것이다.
ap_as member
dm_talk; dm_threads
ap_web POST "/v1/agents/$AID/dm/messages/<M>/move" '{"from_topic_id":"<A>","to":{"kind":"talk"}}'
ap_web GET "/v1/sessions/<세션 A>"
```

기대: 1의 두 말에는 `threads`가 하나씩(`placed_by` `agent`) 있고, `answer`의 `text`는 `notes done`과 `tests done`이다. 3의 옮기기는 200과 옮겨 간 `topic_id`이고, 같은 요청을 다시 보내도 같은 답이다. 옮긴 말의 `threads`는 새 자리 하나(`placed_by` `person`)이고, 떠난 스레드의 `from_talk`에는 `moved` true와 되돌리는 턴 `undo_turn_id`가 남는다. 떠난 스레드가 되돌리며 한 답은 대화에 나오지 않는다. 4의 목록은 200에 빈 줄이고 옮기기와 세션은 404다.

## P-WEB-FILES — 웹에서 파일 주고받기

전제: P-SETUP, P-API-AGENTS의 팀·에이전트·활성화. `ids.sh`에 `AID`. 화면으로 볼 때는 새 대화, 새 세션, 세션, 개인 대화의 입력칸에서 + 버튼, 끌어다 놓기, 붙여 넣기를 각각 한다. 개인 대화는 P-WEBDM-WRITE의 전제도 필요하고, 답은 카드를 눌러 연 세션에서 본다.

```sh
# Actor: owner. 올리고, 붙여 보내고, 둘을 만들어 하나만 건네받는다.
ap_as owner
printf 'name,sum\nseoul,3\n' > "$VERIFY_RUN/in.csv"
FID=$(ap_curl cookie -X POST "$API/v1/files" -H 'content-type: application/octet-stream' -H 'x-file-name: %EB%A7%A4%EC%B6%9C.csv' --data-binary "@$VERIFY_RUN/in.csv" | jq -r .id)
SPEC='GATE-SPEC {"id":"web-files","steps":[{"tool":"Bash","input":{"command":"ls /home/worker/attachments/*; mkdir -p out; echo a > out/report.html; echo b > out/working.txt","description":"make"}},{"tool":"mcp__werft__send_files","input":{"paths":["out/report.html"]}}],"final":"done"}'
SID=$(ap_web POST /v1/sessions "$(jq -nc --arg a "$AID" --arg m "$SPEC" --arg f "$FID" '{agent_id:$a,message:$m,file_ids:[$f]}')" | head -1 | jq -r .session_id)
# 턴이 끝난 뒤
T=$(ap_web GET "/v1/sessions/$SID/turns" | head -1); jq -c '.items[0] | {status, files, sent_files}' <<<"$T"
for f in "$FID" "$(jq -r '.items[0].sent_files[0].id' <<<"$T")"; do ap_web GET "/v1/sessions/$SID/files/$f" | tail -1; grep -i '^content-\|^x-content\|^cache-control' "$VERIFY_RUN/headers"; done
# 이미 보낸 파일을 다른 말에 다시 붙인다.
ap_web POST /v1/sessions "$(jq -nc --arg a "$AID" --arg f "$FID" '{agent_id:$a,message:"again",file_ids:[$f]}')" | head -1 | jq -c '.error | {code, details}'
```

기대: 턴은 `completed`, `files`는 `매출.csv` 하나, `sent_files`는 `out/report.html` 하나(`state` `ready`)이고 `out/working.txt`는 없다. 두 내려받기는 200이고 `Content-Type: application/octet-stream`, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`다. 마지막은 `REQUEST_STALE`(`reason_code` `file_unavailable`). 세션을 볼 수 없는 사람의 내려받기는 404다. 소스: `apps/control-host/src/api/routes/sessions/files.ts`, `packages/platform/src/sessions/message-file-service.ts`.

## P-GITHUB-SANDBOX — 실제 GitHub 별도 run

전제: 새 run. 기본 run·Slack run과 같이 띄우지 않는다. `up.sh scripts/verify/github-sandbox/overlay.yml`과 버리는 master key로 띄우고, [github-sandbox.md](github-sandbox.md)의 1–7을 순서대로 실행한다(App 등록 → 상한 → 에이전트 설정 → 세션 clone·commit → push·PR → dispatch·rerun 거절과 receipt → 자기 PR 닫기·[SKILL.md Cleanup](../SKILL.md#cleanup)). 실제 GitHub에 브랜치와 PR이 생기므로 7의 정리까지가 한 절차다.

## P-DEMO-SEED — 데모 별도 run

전제: 새 run. 기본 bootstrap 절차를 같이 실행하지 않는다.

```sh
# Actor: stack operator; select demo-owner after login below.
VERIFY_DEMO_ACCOUNTS=1 scripts/verify/up.sh
```

출력 id로 P-SETUP 후:

```sh
# Actor: demo-owner after login; switch to demo-member below.
node "$U" "$RUN" demo-login owner
ap_as demo-owner
ap_web GET /v1/auth/me
ap_web GET /v1/agents
ap_web GET /v1/sessions
ap_web GET /v1/sessions | head -1 | jq -r '.items[] | [.status, (.title//"null")] | @tsv'
RS=$(ap_web GET /v1/sessions | head -1 | jq -r '.items[] | select(.title=="결제 모듈 릴리스 노트 초안") | .id')
printf 'RS=%s\n' "$RS"
ap_web GET "/v1/sessions/$RS/outputs"
ap_web GET "/v1/sessions/$RS/outputs/out%2Frelease-notes.md"
node "$U" "$RUN" demo-login member
ap_as demo-member
ap_web GET /v1/auth/me
ap_web GET /v1/sessions
ap_web GET /v1/sessions | head -1 | jq -r '.items[] | [.status, (.title//"null")] | @tsv'
node "$B" "$RUN" start
node "$B" "$RUN" login demo-owner
node "$B" "$RUN" open /
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" shot demo-home
node "$B" "$RUN" open /agents
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
node "$B" "$RUN" open /sessions
node "$B" "$RUN" eval 'document.querySelector("main").innerText'
```

기대: 두 login 200. 이메일 demo-owner@example.test·demo-member@example.test, 역할 owner·member. 에이전트 release-notes(릴리스 노트 작성)·code-review(코드 리뷰)·support-triage(문의 분류). 새 seed의 목록은 아래와 같다(정렬 순서는 고정하지 않는다). jq 출력의 `null`은 제목 없는 세션이다.

| 상태 | 제목 | demo-owner | demo-member |
|---|---|---|---|
| idle | null | 보임 | 보임 |
| idle | README 오타 수정 | 보임 | 보임 |
| needs_input | 온보딩 문서 번역 범위 확인 | 보임 | 보임 |
| stopped | 지난주 문의 분류 | 보임 | 보임 |
| needs_input | 의존성 업데이트 영향 확인 | 보임 | 안 보임 |
| running | API 응답 시간 회귀 원인 찾기 | 보임 | 안 보임 |
| idle | 결제 모듈 릴리스 노트 초안 | 보임 | 보임 |

제목 없는 행은 `demo-data.ts`의 `DEMO_SESSIONS` 마지막 항목으로 의도적으로 seed된다. Demo Member가 공백 메시지로 만든 web 세션이며 저장소 없이 데모 에이전트 release로 돈다. `demo-accounts.ts`의 계정 생성용 인증 세션과 구분한다. 두 코드 리뷰 세션은 Demo Owner의 private 세션이므로 member 목록에서 빠진다. 실행·대기 상태는 이후 진행이나 사용자 조작으로 바뀔 수 있어 상태별 숫자는 고정하지 않는다.

결과물 조회는 위의 `ap_as demo-owner` 상태에서 수행한다. 목록 200 객체의 `session_id`는 RS, `checkpoint_revision:0`, `items`는 `path:"out/release-notes.md"`·`bytes:146`·`sha256`(해시 문자열, 값은 고정하지 않음)·`omitted:null`인 항목 한 개다(`packages/contracts/src/api/output.ts`). 다운로드 200이며 본문에 `# 결제 모듈 릴리스 노트`, “카드 결제 실패 시 재시도 안내를 보여 준다.”, “영수증 메일에 주문 번호를 넣는다.”가 나온다. 브라우저 로그인은 `/`로 이동한다. `/`의 innerText에는 “답이 필요한 요청”과 대기 요청이, `/sessions`에는 상태 필터와 owner에게 보이는 위 세션 제목들이 나온다. source: `scripts/local.sh`, `apps/control-host/src/cli/demo-accounts.ts`, `demo-data.ts`. seed 재실행은 기존 행을 덮어쓰지 않는다. `LOCAL_DEMO_DATA=0`은 이 데이터 검증의 전제를 충족하지 않는다.

## P-LIST-SCALE — 큰 목록 시드와 응답 시간

전제: 별도 run. owner bootstrap, member 초대·수락, `P-API-AGENTS`의 에이전트 생성·release·활성화, 팀 하나(`POST /v1/teams`), owner 웹 key(`web-user.mjs … key owner personal sessions:read,sessions:write`)와 그 key로 만든 세션 하나까지 API로 만든다. 시드는 그 행들을 복제하므로 API가 지키는 제약이 그대로 맞는다. DB 쓰기로 상태를 만드는 유일한 절차이며, 화면·API 동작이 아니라 규모만 만든다.

```sh
# Actor: owner. 그 run의 postgres에서만 돈다. 두 번째 실행은 아무것도 더하지 않는다.
ap_compose exec -T postgres psql -U postgres -d sessions -v ON_ERROR_STOP=1 \
  -v sessions=50000 -v agents=2000 -v members=2000 -v teams=300 \
  -v team_members=500 -v keys=1000 < scripts/verify/seed-scale.sql
. scripts/verify/bench-lists.sh
ap_as owner
ap_bench 15 '/v1/sessions?limit=50'
ap_bench 15 '/v1/sessions?limit=50&q=zzznomatch'
ap_bench 15 /v1/sessions/counts
ap_bench 15 '/v1/agents?limit=50&include=summary'
ap_bench_pages '/v1/agents?include=summary'
```

기대: 시드 끝에 행 수 표(세션 50,001 등). `ap_bench`는 경로마다 200이 아닌 응답 수(`failed=`)·마지막 응답의 항목 수·200 응답만의 p50·p95를, `ap_bench_pages`는 limit=100으로 끝까지 읽은 페이지 수·항목 수·합계 시간을 한 줄씩 낸다. 200이 아닌 응답이 하나라도 있으면 둘 다 1로 끝난다(member로 `/v1/agents`는 403이라 `failed=3 of 3`). 시드는 sessions·agents·memberships·member_teams·api_keys만 키우고 events·pending_requests·session_shares는 늘리지 않으므로, 그 표에 기대는 서브쿼리 비용은 운영보다 작게 나온다.

계획을 보려면 이 run의 postgres에서만 `LOAD 'auto_explain'` 뒤 `ALTER SYSTEM SET auto_explain.log_min_duration = 40`·`auto_explain.log_analyze = on`, `pg_reload_conf()`, `ap_compose restart api` 하고 `ap_compose logs postgres`를 읽는다. api를 재시작하면 ephemeral 포트가 바뀐다. `ap_compose`가 재시작 뒤 `$API`와 `state.json`·`VERIFY_API`를 새 포트로 고친다(`ap_urls`로 확인). source: `scripts/verify/seed-scale.sql`, `scripts/verify/bench-lists.sh`.
