# GitHub sandbox (실제 GitHub)

owner가 워크스페이스에 GitHub App을 등록하고 에이전트 상한을 정하면, 에이전트 릴리스의 GitHub 설정(저장소 범위·기능·Actions 허용 목록·push 정책) 안에서 세션이 실제 GitHub 저장소를 clone하고, push 정책이 허용한 commit을 `agent/<session-id>`로 push하고, PR을 열고, 허용 목록의 workflow를 dispatch한다. 모든 토큰은 GitHub 게이트 한 곳이 발급하고, 발급과 거절은 receipt로 남는다.
## Sub-features

- `app-register` `PUT /v1/workspaces/{id}/github-app`(admin, cookie만, master key 필요) → `github_app`(`app_id`, `slug`, `permissions`, `warnings`)과 `set_github_app` receipt. `GET`은 `check.state: "ok"`와 sandbox 저장소의 `installation_id`.
- `ceiling` `GET`·`PUT /v1/workspaces/{id}/github-settings`: `ceiling`(workflows·actions·checks·issues·review), `revision`(처음 0, 쓸 때마다 +1, 다르면 `409 REVISION_CONFLICT`), `apps.author.permissions`. `set_github_ceiling` receipt.
- `agent-github` 설정(`repositories`, `features`, `actions_allow`)과 push 정책 `push_attached`는 `PUT /v1/agents/{id}/github/settings` `{expected_revision, settings, push_attached}`로 저장한다. `push_attached`는 `settings` 밖의 칸이고, 빼면 첫 저장은 활성 릴리스의 값(릴리스나 그 GitHub 설정이 없으면 `allow`)을, 그 뒤 저장은 행의 값을 그대로 둔다(웹 세션만, API key는 `403 web_session_required`, 어긋난 revision은 `409 REVISION_CONFLICT`). 설정 행이 아직 없는 에이전트의 첫 저장은 `expected_revision: null`이다. 읽기는 `GET /v1/agents/{id}/github`의 `github`·`settings_revision`·`legacy_defaults`·`options`. 설정 행이 생긴 에이전트에 `github`가 든 릴리스 요청은 `409 github_settings_exist`다. 아래 3단계의 릴리스 본문 `github`는 행이 없는 에이전트의 첫 설정에만 쓴다. `start_repository_id`는 아무것도 읽지 않는다. 요청에서는 빼도 되고(웹은 옛 API를 위해 null을 보낸다), 응답에서는 늘 null이다.
- `clone` 세션 생성(`agent_release_id`) → worker가 egress proxy로 clone. 시작 저장소 규칙: 요청의 `repository_id`가 있으면 그 저장소, 없으면 설정 행이 있는 에이전트는 저장소 없이 시작해 `attach_repository`로 붙인 저장소를 받아 오고, 행이 없는 에이전트(아래 3단계의 릴리스 `github`로 설정한 경우)는 릴리스의 저장소로 시작한다. 게이트가 `mint_github_token`(`purpose: clone`)을 남긴다.
- `push` `POST …/push-requests` `{}` → 정책이 허용하면 바로 `approved`(`resolved_by.kind: "policy"`) → `pushing` → `pushed`. 허용하지 않으면 `403 FORBIDDEN`(`repository_not_allowed`). 사람이 승인·거부하는 경로는 없다(`…/approve`·`…/reject`는 404).
- `pull-request` `POST …/push-requests/{id}/pull-request` → 201 `created: true`, 다시 부르면 200 `created: false`. GitHub 작성자는 `app/werft-sandbox-agent`.
- `dispatch` `POST /v1/sessions/{id}/github/workflow-dispatches` `{workflow, ref, inputs?}`. 게이트 순서대로 거절한다: 목록 밖 `403 workflow_not_allowed`, `agent/…` ref `403 agent_ref_refused`, 에이전트가 push하거나 병합한 적 있는 브랜치 `403 pushed_ref_refused`, App에 권한이 없으면 `409 app_permission_missing`(GitHub가 발급을 거절). 성공은 201 `{receipt_id, run}`.
- `runs` `GET …/github/workflow-runs/{run_id}`(`actions_read`), `POST …/workflow-runs/{run_id}/rerun` `{failed_only?}`(플랫폼이 dispatch한 run만, 아니면 `403 run_ref_unprovable`).
- `achievement` 바로 인정(`always`) 규칙이 있으면 PR 근거가 생긴 뒤 판정기 loop(마지막 trigger 2분 뒤, 30초마다)가 `GET /v1/sessions/{id}/achievements`에 성과를 남긴다: `title` `owner/repo#번호`, `judge: "always"`, `review_state: "auto"`, `payload`(PR 상태 복사), 판정 `trigger: "evidence"` `succeeded`, 비용 0. Luna 규칙은 연결 저장 전이라 `skipped`(`judge_unavailable`)다.
- `deps` 파생 worker(`scripts/verify/github-sandbox/derived-worker.yml`, 실제 node·npm)에서 공개 npm 설치와 `git+https://github.com/…` 의존성 설치. 붙인 저장소는 저장소 route로 받고, 붙이지 않은 저장소는 route가 없어 실패한다. 아래 "npm 의존성 설치".
- `receipts` `GET /v1/receipts/{id}`(거절은 `error.details.receipt_id`), `GET /v1/agents/{id}/github/activity`(그 에이전트의 게이트 receipt 최근 20개).

## How to get to it (user POV)

- 웹: 설정 > 연결·도구 > 앱 연동 > GitHub(`/settings/workspace/integrations/github`, App 등록·상한), 에이전트 상세 GitHub 탭. 이 파일은 같은 API를 cookie와 key로 몬다. 화면은 [web-settings.md](./web-settings.md)·[web-members-agents.md](./web-members-agents.md)의 `browser.mjs`로 본다.
- push·PR·dispatch는 콘솔에 화면이 없다. 세션 API로만 한다.
- GitHub 쪽 확인과 정리는 이 머신에 로그인된 `gh`로 한다.

## Driving it with lib.sh

Preconditions:

- 대상은 sandbox 저장소(`JeongJaeSoon/werft-sandbox`)와 작성용 App `werft-sandbox-agent`다. App ID는 환경 변수 `SANDBOX_APP_ID`로 준다(운영자가 따로 보관한다). App 키는 운영자가 둔 파일이고, 이 절차는 그 경로만 쓴다. 내용을 읽거나 출력하지 않는다. 키 파일과 그 디렉터리는 나열하지도 열지도 않는다. 키가 있는지는 2단계 App 등록 PUT 응답(`200`과 `github_app.app_id`)과 이어지는 `GET`의 `check.state`로 판단한다. 키가 없거나 읽히지 않으면 PUT이 실패하거나 `check.state`가 `ok`가 아니므로, 그 응답 본문의 `error`와 `check`만 보고 운영자에게 알린다. helper가 PUT 전에 멈춰 응답 본문이 없으면 helper의 오류 출력만 보고 알린다.
- master key는 이 run만 쓰는 버리는 값이다(값은 출력하지 않고 길이만). 사람의 Keychain 항목은 읽지 않는다.
- 열린 sandbox PR은 다른 카드의 증거일 수 있다. 자기가 연 PR만 닫는다.

```sh
# 1. 띄우기 (같은 Bash 호출)
export PLATFORM_SECRET_KEY="$(openssl rand -hex 32)"; echo "master key chars: ${#PLATFORM_SECRET_KEY}"   # 64
scripts/verify/up.sh scripts/verify/github-sandbox/overlay.yml
```

`run id`를 기록하고 `doctor.sh <run id>`가 exit 0인지 본다. 아래 블록은 모두 `. scripts/verify/lib.sh <run id>`로 시작하고, 블록 사이의 id는 블록이 `NAME=값` 줄로 출력하고, 그 줄을 Write 도구로 `$VERIFY_RUN/ids.sh`(이 run 디렉터리)에 적는다(Bash의 `>>`·heredoc으로 만들지 않는다. Write는 파일 전체를 덮어쓰므로 지금까지의 줄을 모두 적는다). 다음 블록에서 `. "$VERIFY_RUN/ids.sh"`로 읽는다.

```sh
# 2. owner와 App 등록
U=scripts/verify/web-user.mjs
node $U <run id> bootstrap owner; node $U <run id> login owner; ap_as owner
WS=$(ap_web GET /v1/auth/me | head -1 | jq -r .workspace.id); printf 'WS=%s\n' "$WS"
node $U <run id> github-app owner "$WS" "$SANDBOX_APP_ID" | tee "$EVIDENCE/gh-app-put.txt"
ap_web GET "/v1/workspaces/$WS/github-app" | tee "$EVIDENCE/gh-app-get.txt"
```

기대: PUT `200`, `github_app.app_id`(`$SANDBOX_APP_ID`), `slug: "werft-sandbox-agent"`, `permissions`(지금 App이 가진 권한), `receipt_id`. GET `200`, `check.state: "ok"`, `repositories`의 `sandbox`에 sandbox 설치의 `installation_id`. 키는 어느 응답에도 없다.

```sh
# 3. 상한(Actions)과 에이전트 릴리스
REV=$(ap_web GET "/v1/workspaces/$WS/github-settings" | head -1 | jq -r .revision)   # 모두 false. 새 설치도 revision이 0이 아니다
ap_web PUT "/v1/workspaces/$WS/github-settings" "$(jq -nc --argjson r "$REV" '{ceiling:{workflows:false,actions:true,checks:false,issues:false,review:false},revision:$r}')"
CARD='{"role":"sandbox","instructions":"Follow the script.","language":"ko","model":"claude-sonnet-5","capabilities":{"tools":["Read","Bash"],"mcp":null,"forbidden":[]},"rules":[]}'
TEAM=$(ap_web POST /v1/teams '{"name":"sandbox"}' | head -1 | jq -r .team.id)
ME=$(ap_web GET /v1/auth/me | head -1 | jq -r .user.id)
ap_web POST "/v1/teams/$TEAM/members" "$(jq -nc --arg u "$ME" '{user_id:$u}')"
A=$(ap_web POST /v1/agents "{\"slug\":\"sandbox\",\"name\":\"sandbox\",\"managing_team_id\":\"$TEAM\",\"monthly_budget_usd\":1000,\"card\":$CARD}" | head -1)
AID=$(echo "$A" | jq -r .agent.id); VID=$(echo "$A" | jq -r '.versions[0].id')
GH='{"repositories":["sandbox"],"features":{"workflows":false,"actions":true,"checks":false,"issues":false,"review":false},"actions_allow":[{"workflow":"sandbox-dispatch.yml"}]}'
REL=$(ap_web POST "/v1/agents/$AID/releases" "$(jq -nc --arg v "$VID" --argjson g "$GH" '{version_id:$v, connection_id:"fake-messages", repository_id:"sandbox", github:$g}')" | head -1 | jq -r .release.id)
ap_web POST "/v1/agents/$AID/activate" "$(jq -nc --arg r "$REL" '{release_id:$r, expected_revision:-1}')"
ap_web GET "/v1/agents/$AID/github" | tee "$EVIDENCE/gh-agent.txt"
printf 'AID=%s\nREL=%s\n' "$AID" "$REL"
```

```sh
# 3b. 성과 규칙: pull_request type에 바로 인정 규칙 (세션 전에)
. "$VERIFY_RUN/ids.sh"; ap_as owner
PRT=$(ap_web GET /v1/achievement-types | head -1 | jq -r '.items[] | select(.["key"]=="pull_request") | .id')
CAT=$(ap_web POST /v1/achievement-categories '{"name":"개발"}' | head -1 | jq -r .category.id)
ap_web POST /v1/achievement-rules "$(jq -nc --arg c "$CAT" --arg t "$PRT" '{category_id:$c,title:"PR 열기",type_id:$t,definition:"세션이 연 PR",judge:"always"}')" | head -1 | jq -c '.rule | {title, judge, version}'
ap_web GET "/v1/workspaces/$WS/achievement-judge" | head -1 | jq -c '.achievement_judge | {connection_id, on_evidence}'
```

기대: 규칙 `{"title":"PR 열기","judge":"always","version":1}`, 판정 설정 `connection_id: null`, `on_evidence: true`. type의 key 칸은 jq에서 `.["key"]`로 읽는다(점 표기는 agent-guard의 키 파일 경로 패턴에 걸린다).

기대: 상한 PUT `200` `revision`이 읽은 값 + 1. 상한 PUT이 실패하면 릴리스가 `actions_off`로 거절되어 아래 `REL`이 비므로 먼저 이 응답을 본다. 릴리스 `200` `release.id`(`sha256:…`), 활성화 `200`. `GET …/github`는 `enabled: true`, `github`가 보낸 값, `active_release_id`가 `REL`.

```sh
# 4. 세션: clone → commit(Bash 권한 허용)
. "$VERIFY_RUN/ids.sh"; U=scripts/verify/web-user.mjs
node $U <run id> key owner personal sessions:read,sessions:write,sessions:approve; ap_as owner
SPEC='GATE-SPEC {"id":"gh1","steps":[{"tool":"Bash","input":{"command":"mkdir -p notes && date -u +%FT%TZ > notes/verify-skill.txt && git add notes/verify-skill.txt && git commit -qm \"docs: verify-werft sandbox note\" && git log --oneline -1","description":"commit a note"}}],"final":"committed"}'
SID=$(ap_post /v1/sessions "$(jq -nc --arg r "$REL" --arg m "$SPEC" '{agent_release_id:$r, message:$m}')" | head -1 | jq -r .session_id)
printf 'SID=%s\n' "$SID"
for i in $(seq 1 90); do s=$(ap_get "/v1/sessions/$SID" | head -1 | jq -r .status); case $s in needs_input|idle|failed) break ;; esac; sleep 2; done; echo "$s"
REQ=$(ap_get "/v1/sessions/$SID/pending-requests" | head -1 | jq -r '.items[0].request_id // empty')
[ -z "$REQ" ] || ap_web POST "/v1/sessions/$SID/answers" "$(jq -nc --arg r "$REQ" '{request_id:$r, kind:"permission", action:"allow"}')"
for i in $(seq 1 60); do [ "$(ap_get "/v1/sessions/$SID/turns/1" | head -1 | jq -r .status)" = completed ] && break; sleep 2; done
ap_get "/v1/sessions/$SID/turns/1" | tee "$EVIDENCE/gh-turn.txt"
```

기대: 세션 `201`(저장소 `sandbox`. 설정 행이 없는 에이전트라서이고, 행이 있는 에이전트는 `repository_id: null`로 시작한다). Bash 권한 요청은 올 때만 답한다. 권한 요청 없이 Bash가 실행되어 `needs_input`을 거치지 않고 turn 1이 끝날 수 있다. 요청이 오면 `needs_input`에 하나, answers `202`(사람의 cookie로 답한다. 웹에서 발급한 개인 key로 답하면 `403 FORBIDDEN` `web_session_required`(서비스에 닿기 전이라 receipt가 없다). key로 먼저 답해도 요청은 열린 채라, 이어서 cookie로 답하면 `202`다. 아래 "npm 의존성 설치"의 N1), turn 1 `completed`. clone이 실패하면 세션이 `failed`이고 이유는 6의 `mint_github_token` 거절 receipt에 있다.

```sh
# 4b. push 입력 거절 (push 요청이 없는 상태에서, 5보다 먼저)
. "$VERIFY_RUN/ids.sh"; ap_as owner
gh api "repos/JeongJaeSoon/werft-sandbox/branches/agent/$SID" --jq .name   # 404, 아직 원격에 브랜치가 없다
for B in refs/heads/main HEAD ../main main/x; do ap_post "/v1/sessions/$SID/push-requests" "$(jq -nc --arg b "$B" '{branch:$b}')"; done   # 모두 400 BAD_REQUEST
```

기대: 위 주석대로다. 400은 서비스를 부르기 전의 입력 검증이라 `details.refusal`·`receipt_id` 없이 `details.issues`만 있다. 대상 브랜치는 계약상 항상 `agent/<SID>[-접미사]`라 기본 브랜치를 가리킬 수 없다. 접미사 칸에 `main`·`master`를 넣으면 거절이 아니라 각각 `agent/<SID>-main`·`agent/<SID>-master` 요청이 201로 만들어지고 정책이 바로 승인해 그 브랜치로 push된다(기본 브랜치에는 닿지 않는다). 5와 브랜치가 달라 겹치지는 않지만 sandbox에 브랜치를 더 남기므로 이 절차에서는 보내지 않는다. 세션 안의 `git push`는 이 입력 검증과 다른 길이다. 공유 세션이면 egress proxy가 push를 api로 넘기고(`apps/egress-proxy/src/credential-route.ts`, `apps/control-host/src/api/egress/git-push.ts`), api가 push 요청과 같은 검사를 한 뒤 App의 이름으로 GitHub에 보낸다(`packages/platform/src/action/change-request/session-push.ts`). 브랜치 이름은 `agent/<SID>`가 아니어도 되고, 기본 브랜치·저장소에 정한 브랜치·태그·브랜치 삭제·강제 덮어쓰기는 거절한다. 개인 세션(DM, 나만 보기)의 `git push`는 나가지 않는다. 규칙은 공개 문서 `apps/docs/content/docs/integrations/github.mdx`의 "세션 안의 `git push`"가 정본이다.

```sh
# 5. push 요청(정책이 승인) → push → PR
. "$VERIFY_RUN/ids.sh"; ap_as owner
P=$(ap_post "/v1/sessions/$SID/push-requests" '{}' | head -1); PRID=$(echo "$P" | jq -r .id); COMMIT=$(echo "$P" | jq -r .git_commit)
ap_web POST "/v1/sessions/$SID/push-requests/$PRID/approve" "$(jq -nc --arg c "$COMMIT" '{git_commit:$c}')"   # 404, 승인 경로는 없다(옛 route면 이미 approved라 409)
for i in $(seq 1 30); do s=$(ap_get "/v1/sessions/$SID/push-requests/$PRID" | head -1 | jq -r .state); case $s in pushed|failed) break ;; esac; sleep 2; done; echo "$s"
ap_post "/v1/sessions/$SID/push-requests/$PRID/pull-request" '{"title":"verify-werft: GitHub sandbox flow"}' | tee "$EVIDENCE/gh-pr.txt"
ap_post "/v1/sessions/$SID/push-requests/$PRID/pull-request" '{}'      # 같은 PR, created: false
ap_post "/v1/sessions/$SID/push-requests/$PRID/pull-request/comments" '{"body":"verify-werft: sandbox comment"}'   # 201, comment.created: true
printf 'PRID=%s\n' "$PRID"
```

기대: push 요청 `201` `state: "approved"`, `resolved_by.kind: "policy"`, `target_branch: "agent/<SID>"`, 요청 id는 `.id`다(`push_request_id`가 아니다). 실제 요청 id로 보낸 `…/approve`는 `404`다. 에이전트의 첨부 저장소 push 정책이 `deny`(예전에 저장한 push 전 사람 승인 켬이나 `ask` 포함)면 `403 FORBIDDEN`, `details.refusal: "repository_not_allowed"`와 `receipt_id`다. 상태 `pushed`. PR `201` `created: true`와 `pull_request.url`, 두 번째 `200` `created: false`. `gh pr view <n> -R JeongJaeSoon/werft-sandbox --json author,headRefName,state`는 `app/werft-sandbox-agent`, `agent/<SID>`, `OPEN`.

기대: 코멘트 `201` `comment.created: true`와 `comment.url`·`receipt_id`. 같은 `marker`(기본 `status`)로 다시 부르면 새로 달지 않고 그 코멘트를 고쳐 `200` `created: false`다. PR을 열 때와 같은 key로 부르고, GitHub에서 코멘트 작성자는 PR 작성자와 같은 App이다.

```sh
# 5b. 성과: PR 근거 → 바로 인정 성과
. "$VERIFY_RUN/ids.sh"; ap_as owner
for i in $(seq 1 60); do n=$(ap_web GET "/v1/sessions/$SID/achievements" | head -1 | jq '.items | length'); [ "$n" -gt 0 ] && break; sleep 5; done
ap_web GET "/v1/sessions/$SID/achievements" | head -1 | jq -c '.items[] | {title, judge, review_state, evidence_kind, probability, payload}' | tee "$EVIDENCE/gh-achievement.txt"
ap_web GET "/v1/sessions/$SID/achievements" | head -1 | jq -c '{judgment: (.judgment | {trigger, status}), judgment_count, judge_cost_usd}'
ap_web GET "/v1/usage/achievements?scope=me&since=$(date -u -v-1d +%FT%TZ)" | head -1 | jq -c '{achievement_count, needs_review_count, cost_usd, cost_per_achievement_usd, judge_cost_usd}'
ap_compose exec -T postgres psql -U postgres -d sessions -c "select trigger, status, backend, calls, cost_usd, error_code from achievement_judgments where session_id = '$SID'"
```

기대: PR 전 `items` 0, `judgment` null. PR 뒤 2~3분 안에 성과 하나: `title` `JeongJaeSoon/werft-sandbox#<n>`, `judge: "always"`, `review_state: "auto"`, `evidence_kind: "github_pull_request"`, `probability: null`, `payload.state: "open"`. 판정은 `trigger: "evidence"`, `status: "succeeded"`, `judge_cost_usd` 0. Luna를 부르지 않은 것은 DB 행의 `backend` 빈 값, `calls` 0, `cost_usd` 0으로 본다(API 판정에는 backend 칸이 없다). 사용량은 `achievement_count: 1`, `cost_per_achievement_usd`가 세션 비용과 같고 `judge_cost_usd`는 0.

```sh
# 6. dispatch·run·rerun과 게이트 receipt
. "$VERIFY_RUN/ids.sh"; ap_as owner
ap_web POST "/v1/sessions/$SID/github/workflow-dispatches" '{"workflow":"sandbox-dispatch.yml","ref":"main"}' | tee "$EVIDENCE/gh-dispatch.txt"
ap_web POST "/v1/sessions/$SID/github/workflow-dispatches" '{"workflow":"sandbox-other.yml","ref":"main"}'        # 403 workflow_not_allowed
ap_web POST "/v1/sessions/$SID/github/workflow-dispatches" "$(jq -nc --arg r "agent/$SID" '{workflow:"sandbox-dispatch.yml", ref:$r}')"   # 403 agent_ref_refused
ap_web POST "/v1/sessions/$SID/github/workflow-runs/1/rerun" '{}'                                                  # 403 run_ref_unprovable
ap_web GET "/v1/sessions/$SID/github/workflow-runs/1"                                                              # actions_read: App에 Actions가 없으면 409 app_permission_missing
RC=$(ap_web POST "/v1/sessions/$SID/github/workflow-dispatches" '{"workflow":"sandbox-other.yml","ref":"main"}' | head -1 | jq -r .error.details.receipt_id)
ap_get "/v1/receipts/$RC" | head -1 | jq -c '{operation, status, result}'                                     # 거절을 다른 경로로 다시 읽는다
ap_web GET "/v1/agents/$AID/github/activity" | head -1 | jq -c '[.items[] | {operation, status, reason_code: .result.reason_code, purpose: .result.purpose}]'
ap_compose exec -T postgres psql -U postgres -d sessions -c "select operation, status, result->>'purpose' purpose, result->>'reason_code' reason from receipts where target_ref->>'session_id' = '$SID' order by created_at"
```

기대: 오류는 모두 `error.code: "GITHUB_REFUSED"`와 `details.reason_code`·`details.receipt_id`다. 목록 밖 `403 workflow_not_allowed`, `agent/` ref `403 agent_ref_refused`, 기록 없는 run의 rerun `403 run_ref_unprovable`은 GitHub를 부르지 않고 `dispatch_workflow`·`rerun_workflow` failed receipt를 남긴다. receipt `result`에는 `workflow`·`ref`·`purpose`·`agent_id`·`agent_release_id`·`repository_id`·`reason_code`가 있고 `inputs` 값은 없다. 목록 안 dispatch와 run 조회는 App 권한과 sandbox 워크플로에 달렸다(Gotchas). activity(최근 순)와 DB에 `mint_github_token`(`clone`·`push`·`pull_request`)이 succeeded, `create_agent_release`·`activate_agent`가 있다.

기대: receipt의 `actor`는 플랫폼 쪽 행위자다. `open_pull_request`와 `comment_pull_request`는 그 route를 부른 호출자, 곧 이 절차의 개인 key(`principal.kind: "api_key"`)와 그 소유자(`actor_user_id`)다. `push` receipt는 `actor`가 null이고 `result.approved_by`가 승인한 정책 판정자다. 작성용 App은 receipt가 아니라 GitHub 쪽 결과(PR 작성자, 코멘트 작성자)에서 확인하고, 두 쪽이 서로 어긋나지 않아야 한다. `actor`는 위 DB 조회에 `actor`와 `result->'approved_by'` 칸을 더해 읽는다.

기대: 성공 `mint_github_token` receipt는 토큰을 새로 발급할 때만 남는다. 토큰은 api 프로세스 안에서 저장소·권한 조합·용도(세션 작업 / 릴리스의 지시 파일 읽기)별로 캐시되어(만료 10분 전까지 다시 쓴다), 같은 세션의 다음 turn이나 같은 스택의 다른 세션이 캐시 토큰을 쓰면 receipt가 늘지 않는다. 그래서 같은 스택의 두 번째 세션에는 `mint_github_token` `clone`이 없을 수 있다. api 컨테이너를 재시작하면 캐시가 비어 다음 발급에서 receipt가 새로 남는다.

기대: 저장소 지시 파일을 읽는 릴리스(저장소가 있고 `project_settings.claude_md`가 켜진 릴리스)를 만들면 `mint_github_token` succeeded가 하나 남는다. `result.purpose: "release_instructions"`, `permissions: {"contents": "read"}`, `agent_id`·`repository_id`가 있고, 자리(`target_ref`)는 세션이 아니라 그 릴리스의 workspace(`resource.kind: "workspace"`)다. 그래서 에이전트 activity가 아니라 DB에서 본다(`operation = 'mint_github_token' AND result->>'purpose' = 'release_instructions'`). 같은 api 프로세스에서 10분 안에 다시 만든 릴리스는 캐시 토큰을 써서 늘지 않는다. 릴리스 읽기 토큰은 세션 clone과 나누어 캐시하므로, 릴리스 바로 뒤 첫 세션에도 `mint_github_token` `clone` receipt가 있다.

```sh
# 7. 정리: 자기 PR 닫기, 스택과 volume 내리기
gh pr close <n> -R JeongJaeSoon/werft-sandbox --delete-branch
# SKILL.md Cleanup의 한 줄과 "지워지지 않는 것" 확인을 함께 한다.
docker compose -p verify-ap-<run id> -f compose.yaml -f infra/compose.fake-model.yml -f scripts/verify/compose.cleanup.yml -f scripts/verify/github-sandbox/overlay.yml --profile apps --profile fake-model down --volumes
```

## Git LFS 객체 받기

sandbox에는 LFS 업로드 경로가 없다(worker도 egress proxy도 업로드를 열지 않는다). 그래서 앞선 검증이 올려 둔 객체 하나(oid `e503fa2e603377bc54e3173205a6a06e7392907ddcfc1bda377172df82a4f5d9`, 38 bytes, 한 줄짜리 텍스트)를 pointer로 다시 쓴다. pointer는 sandbox `main`에 없으므로 세션 안에서 로컬 브랜치에 commit하고 받는다. 4단계의 에이전트와 key로 새 세션을 만든다. 이 세션은 push하지 않는다.

```sh
# L0. 객체를 받을 곳: GitHub가 LFS 객체를 두는 host를 설치 설정에 넣는다(200)
. "$VERIFY_RUN/ids.sh"; ap_as owner
ap_web PATCH /v1/installation-config '{"packages_redirect_hosts":["github-cloud.githubusercontent.com:443"]}'
# L1. pointer commit → git lfs pull
CMD='git switch -qc lfs-check && mkdir -p lfs && printf "version https://git-lfs.github.com/spec/v1\noid sha256:e503fa2e603377bc54e3173205a6a06e7392907ddcfc1bda377172df82a4f5d9\nsize 38\n" > lfs/hello.bin && printf "lfs/hello.bin filter=lfs diff=lfs merge=lfs -text\n" > .gitattributes && git add .gitattributes lfs/hello.bin && git commit -qm "test: lfs pointer" && git lfs version && git lfs pull origin && cat lfs/hello.bin && sha256sum lfs/hello.bin'
SPEC="GATE-SPEC $(jq -nc --arg c "$CMD" '{id:"lfs1",steps:[{tool:"Bash",input:{command:$c,description:"pull the LFS object"}}],final:"pulled"}')"
LSID=$(ap_post /v1/sessions "$(jq -nc --arg r "$REL" --arg m "$SPEC" '{agent_release_id:$r, message:$m}')" | head -1 | jq -r .session_id)
printf 'LSID=%s\n' "$LSID"
for i in $(seq 1 90); do s=$(ap_get "/v1/sessions/$LSID" | head -1 | jq -r .status); case $s in needs_input|idle|failed) break ;; esac; sleep 2; done; echo "$s"
REQ=$(ap_get "/v1/sessions/$LSID/pending-requests" | head -1 | jq -r '.items[0].request_id // empty')
[ -z "$REQ" ] || ap_web POST "/v1/sessions/$LSID/answers" "$(jq -nc --arg r "$REQ" '{request_id:$r, kind:"permission", action:"allow"}')"
for i in $(seq 1 60); do [ "$(ap_get "/v1/sessions/$LSID/turns/1" | head -1 | jq -r .status)" = completed ] && break; sleep 2; done
ap_get "/v1/sessions/$LSID/turns/1" | head -1 | jq -r .status   # completed
ap_compose exec -T postgres psql -U postgres -d sessions -At -c "select payload->>'content' from events where session_id='$LSID' and type='tool_result'" | tee "$EVIDENCE/gh-lfs.txt"
ap_compose logs egress-proxy 2>&1 | grep -c "lfs"
```

기대: `git-lfs/…` 한 줄, `werft-sandbox LFS object for `로 시작하는 파일 내용 한 줄, `sha256sum`이 위 oid와 같다. oid가 내용의 sha256이므로 내용은 이 일치로 확인한다. LFS batch는 저장소 route(`/repository/sandbox/.git/info/lfs/objects/batch`)로, 객체는 설치 설정 `packages_redirect_hosts`(설정 › 시스템 설정 › 세션 규칙의 "패키지 파일을 받아 올 다른 주소". L0이 넣은 값. egress proxy는 자기 목록이 없어 이 목록만 따른다)의 `github-cloud.githubusercontent.com`으로 받는다. API가 그 목록을 저장소 grant의 `redirect_hosts`로 보낸다. egress proxy 로그에는 `Credential route LFS object` 줄이 남는다. 객체 주소는 batch 응답에서 온다. 그 host를 빼면(관리자 세션으로 `PATCH /v1/installation-config`에 `{"packages_redirect_hosts": []}`를 보낸다. 몇 초 안에 다음 grant부터 빈 목록이 간다) proxy가 그 주소를 처음 검사할 때 거절해 객체 다운로드가 `502`다(`apps/egress-proxy/src/credential.ts`의 `lfsObject`). `git lfs pull`은 `Server error … from HTTP 502`로 exit 2다. 파일은 pointer 그대로였고, proxy 로그에 `Credential route denied`(`purpose: repository`, `host: github-cloud.…`)가 git-lfs의 재시도마다 남았다. 끝나면 세션을 terminate한다.

## npm 의존성 설치 (파생 worker 이미지)

출하 worker 이미지에는 node·npm이 없다. `up.sh scripts/verify/github-sandbox/overlay.yml scripts/verify/github-sandbox/derived-worker.yml`로 띄운 run에서 한다(아래 Gotchas의 파생 이미지 항목). 에이전트는 설정 행이 있고 `repositories: ["sandbox"]`인 것(저장소 없이 시작)을 쓴다. git 의존성은 sandbox의 commit `738b715569f0ab7ba0bc414132c1a44c71df4a53`이다. 그 commit에만 `package.json`(`werft-sandbox-final-e2e`)이 있고 `main`에는 없다.

```sh
# N1. attach_repository → 공개 npm → 붙인 저장소의 git 의존성
. "$VERIFY_RUN/ids.sh"; ap_as owner
W='for i in $(seq 1 60); do git rev-parse -q --verify refs/remotes/sandbox/main && break; sleep 2; done; git remote'
N='mkdir -p deps-check && cd deps-check && printf "%s" "{\"name\":\"deps-check\",\"version\":\"1.0.0\",\"private\":true}" > package.json && node --version && npm --version && npm install --no-audit --no-fund is-number@7.0.0 2>&1 | tail -2; echo public_exit=${PIPESTATUS[0]}; npm install --no-audit --no-fund --loglevel=http "git+https://github.com/JeongJaeSoon/werft-sandbox.git#738b715569f0ab7ba0bc414132c1a44c71df4a53" 2>&1 | grep -vE "^npm http fetch GET 200" | tail -8; echo git_exit=${PIPESTATUS[0]}; ls node_modules'
SPEC="GATE-SPEC $(jq -nc --arg w "$W" --arg n "$N" '{id:"n1",steps:[{tool:"mcp__github__attach_repository",input:{repository_id:"sandbox"}},{tool:"Write",input:{file_path:".kube/n1.txt",content:"n1\n"}},{tool:"Bash",input:{command:$w,description:"wait for the attached ref"}},{tool:"Bash",input:{command:$n,description:"install npm dependencies"}}],final:"installed"}')"
N1=$(ap_post /v1/sessions "$(jq -nc --arg r "$REL" --arg m "$SPEC" '{agent_release_id:$r, message:$m}')" | head -1 | jq -r .session_id)
for i in $(seq 1 90); do s=$(ap_get "/v1/sessions/$N1" | head -1 | jq -r .status); case $s in needs_input|failed|idle) break;; esac; sleep 2; done
REQ=$(ap_get "/v1/sessions/$N1/pending-requests" | head -1 | jq -r '.items[0].request_id')
ap_post "/v1/sessions/$N1/answers" "$(jq -nc --arg r "$REQ" '{request_id:$r, kind:"permission", action:"allow"}')"    # 403 web_session_required
ap_web POST "/v1/sessions/$N1/answers" "$(jq -nc --arg r "$REQ" '{request_id:$r, kind:"permission", action:"allow"}')" # 202
# 승인 확인은 .kube/ 쓰기의 카드로 한다. 뒤의 Bash 줄은 auto에서 묻지 않는다. 설치가 끝나 idle이 될 때까지 기다린다.
for i in $(seq 1 150); do [ "$(ap_get "/v1/sessions/$N1" | head -1 | jq -r .status)" = idle ] && break; sleep 2; done
ap_compose exec -T postgres psql -U postgres -d sessions -At -c "select payload->>'content' from events where session_id='$N1' and type='tool_result' order by id" | tee "$EVIDENCE/n1.txt"
ap_compose logs --no-color egress-proxy 2>&1 | grep "$N1" | grep -c '"purpose":"repository","repository_id":"sandbox"'
```

기대: `node` `v24.22.1`, `npm` `11.19.1`. `public_exit=0`. git 의존성은 먼저 `npm http fetch GET 403 https://codeload.github.com/…/tar.gz/738b715…`(proxy 로그 `Egress denied` `codeload.github.com` `destination is not allowlisted`)이고, npm이 git clone으로 넘어가 `added 1 package`, `git_exit=0`, `node_modules`에 `is-number`와 `werft-sandbox-final-e2e`가 있다. clone은 engine HOME의 `insteadOf`로 저장소 route를 타므로 proxy 로그에 `Credential route`(`purpose: repository`, `repository_id: sandbox`) 줄이 남는다. npm 출력의 `ssh://git@github.com/…`은 npm이 붙이는 이름일 뿐이고 실제 요청은 그 route다.

N2는 같은 릴리스로 새 세션을 만들고 `attach_repository` 없이 위 `N`의 git 의존성 설치만 한다. 기대: `npm error code 128`, `ls-remote ssh://git@github.com/JeongJaeSoon/werft-sandbox.git`가 `ssh: not found`로 실패하고 `git_exit=128`, `node_modules` 없음. proxy 로그는 `codeload.github.com`과 `github.com`의 `Egress denied`(`destination is not allowlisted`)뿐이다. 요청이 저장소 route에 닿지 않아 게이트를 지나지 않으므로 `repository_not_allowed` receipt는 없다(같은 run에서 0건).

## PR 본문 읽기와 꼬리 교체 (`get_pull_request`, `expected_body_sha256`)

위 1–5단계로 세션이 commit A를 push하고 PR을 연 뒤 한다. 릴리스의 `features`는 모두 false여도 된다. fake 모델의 GATE-SPEC으로 MCP 도구를 부르고, 도구 결과는 DB `events`의 `tool_result`에서 읽는다(`/v1/sessions/{id}/events`는 SSE라 `head`로 끊기지 않는다).

```sh
# R1. 사람 글(CRLF 줄, HTML 주석, 끝 공백)과 옛 모양 꼬리로 본문을 바꾼다
#     옛 모양: "---", <!-- werft:pr-tail -->, "Opened by Werft from session `<SID>`, commit `<A7>`.", 빈 줄,
#     "- Agent: …", "- Push request: …", "- Trigger: …", "- Started by: …", <!-- /werft:pr-tail -->
#     파일은 Write 도구나 printf로 만들고 gh api -X PATCH …/pulls/<n> -F body=@<file>로 넣는다.
#     jq -j .body로 받아 cmp하면 GitHub가 CRLF까지 그대로 둔 것을 본다.
# R2. 같은 세션에서 commit B(GATE-SPEC Bash) → push 요청(정책 승인) → pushed → POST …/pull-request '{}' (created: false)
# R3. 꼬리 교체 확인: 꼬리 하나, commit B, 사람 글은 "\n\n---\n<!-- werft:pr-tail -->" 앞부분이 바이트 그대로
# R4. 읽기
M=$(jq -nc --arg p "$PRID2" '"PR 읽어 GATE-SPEC " + ({id:"r1",steps:[{tool:"mcp__github__get_pull_request",input:{push_request_id:$p}}],final:"read"}|tojson)' -r)
ap_post "/v1/sessions/$SID/messages" "$(jq -nc --arg m "$M" '{message:$m}')"
ap_compose exec -T postgres psql -U postgres -d sessions -At -c "select payload->>'content' from events where session_id='$SID' and turn_id='<n>' and type='tool_result'"
# R5. 사람이 GitHub에서 본문을 고친 뒤 R4의 body_sha256으로 update_pull_request → body_changed, 본문·제목 그대로
# R6. 지금 본문의 sha256(jq -j .body | shasum -a 256)으로 다시 부르면 성공하고 꼬리는 하나
# R7. 사람이 연 PR을 번호로: input을 {number:<n>}, 붙인 저장소는 {number:<n>,repository_id:"<id>"}, 붙이지 않은 저장소도 하나
```

기대:

- R4의 `result.body`는 R1의 사람 글이고(꼬리와 그 위 `---` 없이, CRLF·주석 그대로), `body_sha256`은 `jq -j .body | shasum -a 256`과 같고, `untrusted: true`다.
- R5는 `{"ok":false,"refusal":{"code":"body_changed","by":"platform","retryable":false,…}}`이고 receipt `update_pull_request` failed `refusal: body_changed`가 남는다. GitHub의 본문과 제목은 바뀌지 않는다.
- R7은 제목, 상태, 본문(꼬리까지 GitHub에 있는 그대로)을 답하고, 붙이지 않은 저장소는 `github_refused`(`reason_code: repository_not_allowed`)와 `attach_repository`를 말하는 `hint`다.
- 토큰 receipt `mint_github_token`(`purpose: pull_request_read`, `permissions: {"pull_requests": "read"}`)는 새로 발급할 때만 남는다. 같은 저장소의 `outcome_refresh`가 같은 권한 조합의 토큰을 먼저 캐시에 두므로, 보려면 `ap_compose restart api`(Gotchas의 주소 갱신) 직후 R4를 부른다.
- 에이전트 GitHub 스위치를 끄면(`PUT /v1/agents/{id}/github/enabled {"enabled":false}`) 읽기는 MCP 허가에서 막혀 `tool_result`가 `egress token refused`다. 게이트까지 가지 않으므로 receipt가 없다.

## 머지 허용 측정 (`merge_pull_request`)

워크스페이스 상한 `ceiling.merge`(기본 off)가 켜져 있을 때만 에이전트의 MCP 도구 `merge_pull_request(push_request_id)`가 PR을 squash 머지한다. 꺼져 있으면 resolver와 토큰 발급 전에 `GITHUB_REFUSED` 409 `merge_off`로 거부한다. 머지에 관한 거부 사유는 `merge_off`·`merge_blocked`·`head_moved`·`pull_request_closed`·`no_pull_request`다(PR 공통 거부 `not_pushed`·`not_found` 등도 같은 도구에서 나올 수 있다). fake 모델은 GATE-SPEC 단계의 `tool`을 그대로 내보내므로 실제 모델 키 없이 사용자 메시지 "머지해"를 도구 호출로 바꿀 수 있다(`tool: "mcp__github__merge_pull_request"`, `input: {push_request_id}`). 위 1–3단계(App 등록·릴리스)와 5단계(push·PR)를 먼저 한다. 릴리스의 `features`는 모두 false여도 된다. 머지는 워크스페이스 상한만 본다.

```sh
# M0. 기본값(C): 상한을 한 번도 바꾸지 않은 새 워크스페이스
. "$VERIFY_RUN/ids.sh"; ap_as owner
ap_web GET "/v1/workspaces/$WS/github-settings" | head -1 | jq -c '{revision, ceiling}'      # ceiling.merge: false

# M1. 켜기(A): 웹 GitHub 연동의 머지 허용 스위치와 같은 API
REV=$(ap_web GET "/v1/workspaces/$WS/github-settings" | head -1 | jq -r .revision)
ap_web PUT "/v1/workspaces/$WS/github-settings" "$(jq -nc --argjson r "$REV" '{ceiling:{workflows:false,actions:false,checks:false,issues:false,review:false,merge:true},revision:$r}')"

# M2. 측정 전 에이전트 값
ap_web GET "/v1/agents/$AID" | head -1 | jq -c '{behavior_revision, active_release: {id: .active_release.id}}' | tee "$EVIDENCE/before-agent.json"

# M3. 5단계로 push·PR을 만든 뒤(그 세션이 SID, push 요청이 PRID) 같은 세션에 "머지해"
M=$(jq -nc --arg p "$PRID" '"머지해 GATE-SPEC " + ({id:"m2",steps:[{tool:"mcp__github__merge_pull_request",input:{push_request_id:$p}}],final:"done"}|tojson)' -r)
T=$(ap_post "/v1/sessions/$SID/messages" "$(jq -nc --arg m "$M" '{message:$m}')" | head -1 | jq -r .turn_id)
# 도구 호출이 Bash 권한과 같은 방식으로 needs_input에 권한 요청을 하나 올린다: 4단계의 answers로 allow
ap_compose exec -T postgres psql -U postgres -d sessions -c "select operation, status, result->>'purpose' purpose from receipts where target_ref->>'session_id' = '$SID' order by created_at"
gh pr view <n> -R JeongJaeSoon/werft-sandbox --json state,mergedAt,mergeCommit
ap_web GET "/v1/agents/$AID" | head -1 | jq -c '{behavior_revision, active_release: {id: .active_release.id}}' | tee "$EVIDENCE/after-agent.json"   # M2와 같다

# M4. 끄기(B): 4·5단계를 새 세션으로 되풀이해 새 PR을 열고(SID2, PRID2), 요청 직전 시각을 잡은 뒤 "머지해"
REV2=$(ap_web GET "/v1/workspaces/$WS/github-settings" | head -1 | jq -r .revision)
ap_web PUT "/v1/workspaces/$WS/github-settings" "$(jq -nc --argjson r "$REV2" '{ceiling:{workflows:false,actions:false,checks:false,issues:false,review:false,merge:false},revision:$r}')"
T0=$(ap_compose exec -T postgres psql -U postgres -d sessions -At -c "select now()")
# M3와 같은 메시지를 SID2·PRID2로 보내고 권한 요청에 allow로 답한 뒤 turn이 끝나기를 기다린다
ap_compose exec -T postgres psql -U postgres -d sessions -c "select operation, status, result->>'purpose' purpose from receipts where target_ref->>'session_id' = '$SID2' and created_at > '$T0' order by created_at"
ap_compose exec -T postgres psql -U postgres -d sessions -At -c "select result::text from receipts where operation='merge_pull_request' and target_ref->>'session_id'='$SID2'"
```

기대:

- 켜기(A): 영수증 `mint_github_token`(`purpose: merge`) 성공(캐시된 토큰을 쓰면 새로 남지 않을 수 있다) 뒤 `merge_pull_request` 성공, PR `MERGED`와 `mergeCommit`. 측정 전후 `behavior_revision`과 `active_release.id`가 같다.
- 승인 리뷰: sandbox `main`의 ruleset이 승인 리뷰 1개를 요구하고 에이전트의 머지는 `bypass_rules: false`다. 승인 없이 켠 상태로 부르면 GitHub가 거절해 영수증 `merge_pull_request` `failed`, `result.refusal: "merge_blocked"`, PR은 OPEN으로 남는다(`mint_github_token` `merge`는 성공으로 남는다). 성공 측정에는 사람의 승인이 필요하다. 에이전트나 이 절차가 승인하지 않는다. 승인 계정은 PR 작성 App과 달라야 한다.
- 끄기(B): 구간 안 영수증은 `append_message`·`answer`와 `merge_pull_request` failed 둘뿐이고 `mint_github_token`은 없다. 둘 중 하나는 게이트가 남긴 것이고(`purpose: merge`), 다른 하나는 서비스가 거부를 잡아 남긴 것이다. 게이트 쪽 `result`는 `reason_code: "merge_off"`·`purpose`·`agent_id`·`agent_release_id`·`repository_id`·`workspace_ceiling_revision`·`policy_source`이고, 서비스 쪽은 `refusal: "github_refused"`·`reason_code: "merge_off"`·`push_request_id`와 PR 정보다. 어느 쪽에도 `connection_id`·`app_id`·`role`은 없다. PR은 OPEN이다.
- 기본값(C): `ceiling.merge: false`.

## Gotchas

- **App ID 없이 push 경로만 볼 때는 가짜 `github.com`을 쓴다.** `up.sh scripts/verify/github-com/overlay.yml`이 `github.com`과 `api.github.com`을 스택 안의 가짜로 바꾼다. 세션은 제품의 `github.com` 경로(App 신원, 읽기 전용 `api.github.com`, `git push`)를 그대로 지나고 실제 GitHub에는 아무것도 닿지 않는다. 저장소는 `sample-app` 하나이고, 그 App 키는 `ap_store_keys`가 넣는다. 가짜가 받은 요청과 token의 권한은 `ap_compose logs github-com`에서 본다(token 값은 찍지 않는다). 이 overlay의 네트워크는 대역이 정해져 있어 한 번에 한 스택만 띄운다. 실제 GitHub의 답을 본 증거로는 쓰지 않는다.

- **`ap_store_keys`가 `No settings row <id> the console manages`(404)로 멈추면 DB가 가져온 설정 문서와 지금 스택의 문서가 다르다.** 설정 문서는 빈 설치에 한 번만 들어가는데(`apps/control-host/src/cli/settings.ts`), `store-keys`는 지금 `migrate` 컨테이너에 붙은 문서의 연결에 키를 넣는다(`scripts/local.sh`의 `settings_document`). 그래서 띄운 뒤 overlay를 더하거나 빼서 `migrate`를 다시 만들면 DB에 없는 연결을 찾는다. 처음 띄울 때의 overlay를 끝까지 그대로 두거나 새 run을 띄운다. 404에서 멈추면 그 뒤의 키와 쉬는 작업자 시간은 저장되지 않는다. 시간만 필요하면 `ap_worker_idle owner`를 따로 부른다.

- **실제 GitHub App 흐름은 이 절차에서만 본다.** CI의 e2e 스택(`tests/e2e`)은 실제 GitHub가 아니라 로컬 가짜 git host와 가짜 App 키(fake-git이 만든 `FAKE_GITHUB_APP_KEY_FILE`, 콘솔 API로 저장소마다 저장)로 돈다. 그래서 실제 App 토큰이 있어야 하는 흐름(실제 저장소 clone, `attach_repository`로 붙이기, 실제 GitHub로의 push·PR, LFS 객체의 redirect)은 CI가 확인하지 않고, 이 로컬 sandbox run으로만 확인한다. 이 흐름을 바꾼 PR은 이 절차의 출력을 근거로 남긴다.

- **파생 worker 이미지는 `derived-worker.yml`로 스택을 처음 띄울 때 함께 만든다.** 출하 worker 이미지에는 node·npm·go가 없고, Bun의 node shim 위 npm은 실제 npm과 다르게 실패해 결과를 근거로 쓸 수 없다. overlay의 `worker-deps` 서비스가 같은 `up --build`에서 `additional_contexts: base: service:worker`로 이 run의 worker 이미지를 base로 받아 `werft-worker-deps:<project>`를 build하고(`scripts/verify/github-sandbox/derived-worker/Dockerfile`, node 이미지는 digest 고정), scheduler의 `WORKER_IMAGE`를 그 태그로 둔다. 그래서 첫 세션부터 그 이미지로 뜬다. 띄운 뒤 scheduler만 다시 만들지 않는다(바로 아래 master key 항목). `WORKER_IMAGES`는 두지 않는다(값이 있으면 스택이 멈춘다, `infra/compose.core.yml`). `worker-deps` 컨테이너는 `npm --version`을 찍고 exit 0으로 끝난다. 확인은 재생성과 다른 호출에서 한다: 세션 worker 컨테이너(`label=werft.installation=<project>`)의 `docker inspect` `.Config.Image`가 `werft-worker-deps:<project>`의 image id와 같고, base(`werft-worker:<project>`)의 id와는 다르다. `down.sh`가 이 태그를 run 태그와 함께 정확한 이름으로 지운다. `FROM`에 쓴 `node:24.22.1-bookworm-slim`은 run 밖 이미지라 지우지 않는다. go 같은 다른 도구가 필요하면 같은 Dockerfile에 더한다.

- **run 안에서 api(또는 master key를 받는 서비스)를 `ap_compose up -d`로 다시 만들지 않는다.** `PLATFORM_SECRET_KEY`는 `up.sh`를 부른 Bash 호출에만 있다. 다른 호출에서 컨테이너를 다시 만들면 그 값을 받지 못한다. key가 없으면 api가 `PLATFORM_SECRET_KEY is required`로 뜨지 않는다. 다른 key로 뜨면 등록한 App 키를 풀지 못해 clone이 실패한다(api 로그 `SecretDecryptError`, 2026-11-15 run이 이 경우였다). `EGRESS_AUTHORIZER_TOKEN`과 `POSTGRES_APP_PASSWORD`도 같다. `scripts/local.sh`가 project마다 상태 폴더(`~/.local/state/werft/<project>.*`)에 만들어 두고 그 호출에만 넘기므로, 다른 호출에서 다시 만든 컨테이너는 compose의 공개 기본값으로 떠서 DB 앱 role 비밀번호나 egress-proxy와 맞지 않는다. 코드를 바꿔 다시 봐야 하면 그 run을 내리고 새 run을 띄운다. `ap_compose restart`는 컨테이너를 다시 만들지 않는다(바로 아래의 주소 항목).
- **카탈로그에 같은 GitHub 저장소를 두 항목으로 넣지 않는다.** `catalog_repositories_full_name_key`가 지워지지 않은 `github_app` 항목의 `lower(owner), lower(name)`을 unique로 묶는다. 그래서 같은 저장소를 가리키는 `github_app` 항목이 둘이면 migrate가 exit 1로 멈춘다. 다른 브랜치를 써야 하면(예: 시험용 브랜치) 기존 `sandbox` 항목의 `branch`를 바꾼 설정 문서를 overlay로 넣는다.

- **api만 재시작하면 주소가 바뀐다.** `ap_compose restart api`는 ephemeral 포트를 새로 받는다. `ap_compose`가 끝난 뒤 `ap_urls`로 `$API`·`state.json`·`state.env`의 `VERIFY_API`를 새 포트로 고치므로, 다음 `ap_*`·`browser.mjs`·`web-user.mjs`가 그대로 닿는다. 새 주소는 `ap_urls`로 본다. `state.env`는 agent-guard가 막으므로 열지 않는다.

- **운영자 단계에 달린 항목.** 목록 안 dispatch와 run 조회는 App의 Actions 권한 승인과 werft-sandbox `main`의 `.github/workflows/` 워크플로 배치에 달렸다. Actions 권한이 승인되지 않았으면 워크플로 배치와 무관하게 목록 안 dispatch가 `409 app_permission_missing`에서 멈춘다(GitHub가 `actions: write` 토큰 발급을 거절해 dispatch 호출까지 가지 않는다). run 조회(`actions_read`)도 같은 이유로 `409 app_permission_missing`이다. Actions 권한은 승인됐고 워크플로만 없으면 토큰은 발급되고 GitHub가 dispatch 호출에 404로 답한다. 이때 API 응답은 404가 아니라 `503 BACKEND_UNAVAILABLE`(`details.receipt_id`)이고, 그 `dispatch_workflow` failed receipt의 `result.status`가 `404`다. 성공·run 조회·rerun 성공은 둘 다 갖춘 뒤 같은 명령으로 확인한다.
- **릴리스 없는 세션은 GitHub 설정이 없다.** 개인 key로 `repository_id: "sandbox"`만 주고 만든 세션은 기본 설정(Actions 꺼짐)이라 dispatch가 `403 feature_off`다(코드 기준: `packages/platform/src/github/service/github-gate.ts`의 `settings === null`). dispatch를 보려면 위처럼 `agent_release_id`로 만든다.
- **키 경로를 명령에 쓰지 않는다.** agent-guard가 키 파일 모양의 경로가 든 명령을 막는다. 다른 파일이면 `VERIFY_GITHUB_APP_KEY_FILE`을 따로 export하는 줄도 같은 이유로 막힐 수 있으니, 기본 경로에 둔다.
- **머지는 사람의 리뷰가 있어야 한다.** werft-sandbox `main`의 ruleset이 승인 리뷰 1개를 요구해 `gh pr merge`가 거절된다. `--admin`으로 넘지 않는다. 그래서 머지 뒤 근거 상태(`merged`)와 Luna 규칙의 다시 판정은 이 절차로 보지 못한다(연결 저장 뒤 후속 검증).
- **sandbox 저장소는 공유 상태다.** 다른 카드가 연 PR·브랜치가 있다. `gh pr list -R JeongJaeSoon/werft-sandbox`로 자기 `agent/<SID>`만 골라 닫는다. 머지는 하지 않는다(auto mode가 [Merge Without Review]로 막는다. 필요하면 사람에게 명령 한 줄로 넘긴다).
- **다른 run의 파일을 읽지 않는다.** 남겨 둔 run의 `state.env`는 agent-guard가 막는다. 자기 run을 새로 띄운다.
- **repo 밖 overlay**(예: 저장소 밖 디렉터리의 카탈로그 App overlay)는 `up.sh`가 repo 기준으로 붙이므로 `../../…` 상대 경로로 넘긴다.
