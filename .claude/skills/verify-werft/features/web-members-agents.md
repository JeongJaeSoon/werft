# 웹 초대·멤버·에이전트

owner는 웹 콘솔 `/members`에서 초대 대화상자로 링크를 만들어 건네고, 받은 사람은 `/invite#token=…`에서 두 단계(계정 확인 → 비밀번호)로 들어온다. 같은 화면에서 역할을 바꾸고(확인 대화상자) 비활성화·재활성화한다. `/agents/new`는 네 단계 마법사(이름 → 하는 일 → 시험 → 채널 연결)로 에이전트를 만든다. "하는 일"을 저장하면 첫 설정이 만들어지지만 게시하기 전에는 쓰지 않는다. "시험"에서 미리보기 세션으로 써 보고 "게시"를 눌러야 지금 설정이 된다(member도 만든다. 만든 사람이 그 에이전트의 관리자가 된다). `/agents/{id}`의 "일반"(`?tab=general`)과 "모델과 지침"(`?tab=instructions`) 화면에서 설정을 고친다(실행 값이 바뀌면 새 version이 생기고, 게시한 에이전트는 바로 그 설정을 쓴다). "변경 이력"(`?tab=history`) 화면에서는 다른 설정으로 되돌리거나 더 새로 저장한 설정을 쓴다. 설정의 `policy_pins`는 서버가 카드에서 정하고 승인 대기 상태는 없다(첫 활성화가 `approved_by`를 채운다). 두 탭이 같은 상세에서 되돌리기를 다투면 늦은 탭은 덮어쓰지 않고 409를 안내한다. 홈 "시작하기"의 "멤버 초대하기"·"에이전트 준비하기"는 이 상태를 그대로 보인다.

## Sub-features

- `invite-create` `/members`의 "초대 링크 만들기"가 대화상자 "초대"를 연다(`?invite.step=details`). 이메일·역할(select, 값 `admin`·`member`. `GET /v1/members`의 `assignable_roles`에 없는 값은 비활성이다)을 넣고 대화상자 안의 "초대 링크 만들기"를 누르면 둘째 단계(`?invite.step=link`)에 `<origin>/invite/<token>` 링크가 읽기 전용 칸에 한 번만 보인다("링크 복사"·"다른 사람 초대"·"닫기"). 복사하지 않고 "닫기"를 누르면 "복사하지 않고 나가기" 확인이 한 번 더 뜬다. 멤버의 "초대" 탭(`/members/invites`)에 "초대 중" 행으로 생기고 행의 "거두기"는 확인 대화상자를 거친다.
- `invite-accept` 로그인하지 않은 브라우저로 링크를 열면 `POST /v1/invites/check`가 묻고(링크를 쓰지 않는다) 제목 "<워크스페이스>에 초대받았습니다", "초대받은 이메일: m***@example.test"처럼 가린 이메일, "초대받은 이메일로 쓰는 계정이 있습니까?"와 "네, 계정이 있습니다"·"아니요, 처음입니다". 고르면 `?accept.step=password`에 이름(`display_name`, "처음"일 때만)·비밀번호 칸과 "초대 수락". 내면 `/`에 그 사람 이름으로 로그인된다.
- `invite-provider` 켜진 로그인 공급자가 있으면([web-settings.md](./web-settings.md) 1로 켠다) 첫 단계의 두 버튼 아래 "또는"과 구역 "비밀번호 없이 가입"에 공급자마다 "<이름> 계정으로 가입"이 있다. 누르면 `POST /v1/auth/providers/{id}/invite/start`(본문에 초대 token) 뒤 공급자 화면으로 가고, 돌아온 `/auth/callback/<공급자 id>`가 계정을 만들어 `/`에 로그인된다. 계정의 이메일은 초대받은 주소이고 비밀번호는 없다(`SELECT email, password_hash IS NULL FROM users`). 쓴 링크·회수된 링크로 누르면 `invite-used`·`invite-expired`와 같은 안내가 공급자 화면으로 가기 전에 나온다. 누른 뒤 공급자 화면으로 넘어가는 동안 이 구역의 버튼과 위의 두 선택지는 비활성이다. 콜백이 거절되면(그사이 회수된 초대, 공급자가 검증하지 않은 주소, 만료된 흐름: 모두 `401`) 콜백 화면이 "가입하지 못했습니다 — 받은 초대 링크를 다시 열어 처음부터 시도하세요. …"라고 말한다. 켜진 공급자가 없으면 구역이 없다. 비밀번호 단계에는 없다. 화면은 `browser.mjs <run id> invite <who>`로 연다(token을 파일에서 읽고 폼은 건드리지 않는다).
- `invite-signed-in` 이미 로그인한 브라우저로 쓸 수 있는 링크를 열면 "다른 사람의 초대일 수 있습니다"(지금 로그인한 이메일과 초대받은 이메일을 가린 꼴로 말한다)와 "워크스페이스로 가기"·"로그아웃하고 다른 계정으로 수락".
- `invite-unusable` 이미 쓴 링크, 회수했거나 만료된 링크, 모양이 틀린 token은 로그인했든 아니든 열자마자 모두 같은 화면 "쓸 수 없는 초대 링크입니다"다(`POST /v1/invites/check`는 `410 INVITE_EXPIRED` 하나로 답한다). "로그인 화면으로" 링크가 있고 누르면 `/login`으로 간다.
- `invite-former` 비활성화된 사람의 이메일로 초대하면 수락한 사람은 새 계정으로 시작한다. 멤버 목록에 예전 사람의 행이 이름과 이메일 그대로 남고 상태에 "이 이메일은 새 계정이 씁니다"가 있으며 "다시 활성화"가 없다.
- `member-forbidden` member로 `/members`를 열면 제목 "멤버"와 "멤버 초대와 관리는 워크스페이스 오너가 합니다."만 보인다. 목록을 묻지 않아 서버 403도, 초대 버튼도 없다. 사이드바에도 "멤버"가 없다.
- `role-change` 행의 [관리] 메뉴(`aria-label` "<이름> 관리")의 "오너로 올리기"(오너이면 "멤버로 내리기")가 확인 대화상자를 연다. 같은 이름의 단추를 눌러야 PATCH한다 → "<이름>의 역할을 바꿨습니다. 지금 역할은 <역할>입니다." 자기 자신의 역할은 "자기 자신의 역할은 바꿀 수 없습니다."로, 하나뿐인 owner의 역할은 "하나뿐인 오너의 역할은 바꿀 수 없습니다 — 다른 사람을 먼저 오너로 정하세요."로 막힌다.
- `disable` 행 메뉴의 "비활성화"는 확인 대화상자 "<이름> 계정을 비활성화할까요?"를 거친다 → "<이름> 계정을 비활성화했습니다." 비활성화된 사람의 cookie 세션은 바로 끊긴다(`ap_web`이 401). "다시 활성화"는 바로 된다 → "… 다시 활성화했습니다. 이제 다시 로그인할 수 있습니다."
- `agent-create` `/agents/new`(`?new-agent.step=name|job|preview|channels`). ① "이름": 담당 팀(select)·이름·식별자(이름에서 채워진다)·설명(선택)·캐릭터·"기억을 켠 채로 시작하기"(체크박스), "다음". 담당 팀은 필수다. 고를 수 있는 팀은 owner에게는 모든 팀, member에게는 자기가 든 팀(`GET /v1/my-teams`)이다. 하나뿐이면 저절로 골라지고, 둘 이상이면 비어 있어 "다음"이 "담당 팀을 고르세요."로 멈춘다. 없으면 폼 대신 member에게 "속한 팀이 없어 에이전트를 만들 수 없습니다. …", owner에게 "팀이 없어 … 팀 화면에서 먼저 팀을 만드세요."(링크 "팀으로")만 보인다. ② "하는 일": 지침·모델 연결(select, 로컬 스택은 `fake-messages · anthropic`)·모델(select, 처음은 "모델을 고르세요", 로컬 스택은 `claude-sonnet-5`)·판단 모델(select)·답변 언어(select, "사용자 언어 따라가기"·한국어·English·日本語)·월 예산(owner만), "저장하고 시험하기"(여기서 `POST /v1/agents`. 첫 설정이 만들어지지만 게시 전이라 아직 쓰지 않는다: `active_settings_id`가 null이고 옆 요약의 상태가 "미게시"다. 이후 나가도 에이전트는 남는다). ③ "시험": 미리보기 세션으로 써 보고 "게시"를 누르면 확인 대화상자 "이 에이전트를 게시할까요?"를 거쳐 그 설정이 지금 설정이 된다(담당 팀에 관리 Slack 채널이 없으면 이 대화상자가 채널을 묻고, 정하기 전에는 "게시"가 비활성이다. "나중에 게시"는 `/agents/<id>`로 간다). ④ "채널 연결": "Slack 앱" 구역의 "Slack 앱 만들고 설치". 워크스페이스에 App Configuration Token이 없으면 "… 앱을 만들 수 없습니다."가 보인다. 그 뒤에 owner에게는 "워크스페이스 설정 > 연결 > Slack에서 토큰 등록"이, member에게는 "오너에게 토큰 등록을 요청하세요."가 붙는다. "나중에 하기"는 `/agents/<id>`로 간다. owner·member 모두 만든다(`me.permissions`의 `agent.create`).
- `agent-save` "일반"의 이름·설명은 행의 "변경"(`aria-label` "이름 변경"·"설명 변경") 대화상자에서 "저장"한다. 바로 반영되고 새 버전은 생기지 않는다("저장했습니다. 바로 반영됩니다."). "모델과 지침"의 모델·판단 모델·답변 언어는 select를 고르는 즉시 저장한다. 지침은 "에이전트 지침" 구역의 "변경" → "저장"이다. 게시한 에이전트의 실행 값을 바꾸면 새 버전과 설정이 저장되어 바로 그 설정을 쓴다: "저장했습니다. 새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정을 씁니다." 게시 전이면 "저장했습니다. 아직 이 설정을 쓰지 않습니다."이고, 쓰지 못하면 까닭이 보인다.
- `settings-rollback` "변경 이력" 화면에는 설정을 만드는 폼이 없다("연결이나 카드를 바꿔 저장할 때마다 그 설정이 여기에 남습니다."). 표 열은 버전·상태·쓴 기간·만든 사람·동작이다. 버전 칸은 `<label> v<카드 버전>`이고 그 아래에 "첫 설정"이나 "바뀐 것: …"이 있다. `<label>`은 만든 시각(서울, `2026-11-18_09:08:45`)이다. 상태는 지금 설정·이전·쓴 적 없음(한 번도 쓰지 않은 설정)이다. 관리하는 사람에게는 지금 설정이 아닌 모든 행에 "이 설정으로 되돌리기"(지금 것보다 앞 행) 또는 "이 설정 쓰기"(뒤 행)가 있다. "이 설정으로 되돌리기"를 누르면 확인 대화상자 "<label>의 설정으로 되돌릴까요?"가 뜬다. 대화상자의 "이 설정으로 되돌리기"를 누르면 "<label> · <연결>의 설정으로 되돌렸습니다. 저장소와 GitHub 설정은 지금 그대로입니다."가 나오고, 그 설정이 지금 설정이 된다.
- `activate-conflict` 다른 탭이 먼저 되돌렸으면 409 "다른 곳에서 지금 설정을 먼저 바꿨습니다"와 "… 덮어쓰지 않고 멈췄습니다". "최신 상태 불러오기" 뒤 "보던 화면의 설정: …. 지금 설정: …."와 두 카드의 차이가 보이고, 그다음에야 다시 그 설정을 쓸 수 있다.
- `checklist` 홈 "시작하기"의 "멤버 초대하기"는 멤버가 둘 이상이거나 초대가 있으면, "에이전트 준비하기"는 게시한 에이전트가 있으면 완료. 조회가 실패하면(member는 멤버 목록을 못 본다) "확인할 수 없음".

## How to get to it (user POV)

- owner로 `$VERIFY_API/`에 로그인해 왼쪽 사이드바의 "워크스페이스 설정" > 관리 > "멤버"와 "에이전트" 옆 "전체"로 간다. member도 "전체" → "새 에이전트"로 `/agents/new`에 간다.
- 초대받는 사람은 owner와 cookie를 나누지 않는 다른 브라우저(profile)로 링크를 연다.
- 마법사 ②단계의 모델 연결은 `GET /v1/connections`에서 고른다. 카드 모델이 연결의 모델 목록에 없으면 서버가 거절한다.

## Driving it with lib.sh

Preconditions: [web-login.md](./web-login.md)대로 owner를 `web-user.mjs`로 bootstrap·login했다. 에이전트를 만들려면 담당 팀에 활성 팀 관리자가 있어야 한다(없으면 저장이 409 `LAST_AGENT_MANAGER`. 빈 팀에 처음 넣은 사람이 관리자가 된다). 화면에서 게시까지 하면 담당 팀에 관리 Slack 채널이 없을 때 게시 대화상자가 채널을 묻는다(Slack 앱이 없으면 채널 ID나 링크를 붙여 넣는다). 에이전트를 만들려면 그 뒤 `ap_store_keys`로 설정 문서의 키를 넣는다(안 넣으면 `GET /v1/connections`가 `{"items":[]}`이고, 마법사 ②단계의 모델 연결 칸 아래에 "켜진 모델 연결이 없습니다. …"가 바로 보인다. 모델 연결·모델 칸에는 고를 값이 없고, "저장하고 시험하기"는 켜져 있지만 누르면 모델 칸에 "필수 항목입니다."가 붙고 저장되지 않는다). 화면은 이 run의 headless 브라우저(`browser.mjs`, [web-console.md](./web-console.md))으로 몬다. 비밀번호와 초대 token은 명령에 쓰지 않는다: `web-user.mjs invite`가 token을 `users/<who>.invite`에, 초대받는 사람의 무작위 비밀번호를 `users/<who>`에 두고, 수락은 API(`web-user.mjs accept`)나 화면(`browser.mjs accept`)이 그 파일에서 읽는다.

```sh
. scripts/verify/lib.sh <run id>
U=scripts/verify/web-user.mjs
B=scripts/verify/browser.mjs
node $U <run id> invite owner member member   # 201 {invite_id, invite_token: (saved, N chars), expires_at}
node $B <run id> start                         # PID는 browser/pid에 남는다
node $B <run id> accept member                 # 계정 확인에서 "처음"을 고르고 이름·비밀번호를 넣어 수락 → "accept member -> /"
node $U <run id> login member                  # 같은 비밀번호로 API 로그인 → 200 role member, cookie.member
```

- API로만 수락하려면 `node $U <run id> accept member` → `200` `{user_id, workspace, role: "member"}`, cookie가 생긴다.
- 브라우저는 cookie를 하나만 가진다. 다른 사람으로 화면을 보려면 사이드바 아래 사용자 메뉴를 열고 로그아웃한 뒤(`node $B <run id> open /`, `click "Verify Owner"`, `click 로그아웃`. [web-console.md](./web-console.md) `logout`) `node $B <run id> login <who>`. 이미 로그인한 브라우저로 초대 링크를 열면 `invite-signed-in` 화면이 나온다.
- 초대 대화상자(`invite-create`)는 `<main>` 밖에 그려져 `@N`이 닿지 않는다. CSS로 몬다: `open /members` → `click "멤버 초대"` → `type '[role=dialog] input[type=email]' invitee@example.test` → `click '[role=dialog] form button[type=submit]'`(같은 글자의 바깥 버튼이 먼저 잡히므로 글자로 누르지 않는다) → `?invite.step=link`. 그 링크의 token은 출력하지 않는다(`eval`로 읽지 말고 대화상자 버튼 이름이나 "초대" 탭의 "초대 중" 행으로 확인한다). 끝내려면 `click 닫기` → `click "복사하지 않고 나가기"`.
- `accept`는 `/`에 닿아야 exit 0이다. 폼 대신 안내 화면이 나오면 그 제목을 출력하고 exit 1로 끝난다. 그래서 다른 상태 화면도 `accept`로 본다(token을 `open` 인자로 넘기지 않는다. 명령줄 인자는 `ps`에 보인다): 로그인한 브라우저로 `accept member` → 아직 쓰지 않은 링크면 `| 다른 사람의 초대일 수 있습니다`, 이미 수락한 링크면 로그인했든 아니든 `| 쓸 수 없는 초대 링크입니다`. 모양이 틀린 token은 `open /invite#token=not-a-real-token` → 같은 화면. zsh에서는 `[...]`가 든 CSS를 따옴표로 감싼다.

역할 변경·비활성은 owner 화면에서 몬다. 확인 대화상자 둘이 동시에 열리지 않도록 하나씩 끝낸다(`click`은 `el.click()`이라 열린 modal 뒤의 버튼도 누른다).

```sh
node $B <run id> click '[aria-label="Verify Member 관리"]'
node $B <run id> click "오너로 올리기"
node $B <run id> click '[role=dialog] button:last-child'                          # 대화상자의 "오너로 올리기" → "Verify Member의 역할을 바꿨습니다. 지금 역할은 오너입니다."
node $B <run id> click '[aria-label="Verify Member 관리"]'
node $B <run id> click "비활성화"
node $B <run id> click '[role=dialog] button:last-child'                          # 대화상자의 "비활성화" → "… 계정을 비활성화했습니다."
node $B <run id> click '[aria-label="Verify Member 관리"]'
node $B <run id> click "다시 활성화"
```

그 뒤 DB로 다시 읽는다(읽기만).

```sh
ap_compose exec -T postgres psql -U postgres -d sessions -c "select u.email, m.role, m.disabled_at from memberships m join users u on u.id=m.user_id order by u.email" | tee "$EVIDENCE/members-db.txt"
```

비활성 뒤 초대받은 사람으로 `node $B <run id> open /`을 다시 열면 `/login?redirect=%2F`.

에이전트는 `/agents/new` 마법사로 만든다. 담당 팀이 필수라 member는 먼저 팀에 들어 있어야 한다. 위 절차를 거쳤으면 이 사람은 오너이고 cookie 세션도 끊겨 있다(비활성화가 끊고, 다시 활성화는 새 로그인만 허락한다). 그대로 두면 `MID`가 `null`이 되어 팀원 추가가 400이고, 오너는 `my-teams`가 아니라 모든 팀을 고르므로 member 경로가 몰리지 않는다. 그래서 owner cookie로 역할을 member로 되돌리고, member로 다시 로그인한 뒤 팀을 만들어 넣는다(`MID`는 member cookie의 `GET /v1/auth/me` `user.id`):

```sh
node $U <run id> login member                                                      # 200 role member, 새 cookie.member
ap_as member; MID=$(ap_web GET /v1/auth/me | head -1 | jq -r .user.id)
ap_as owner
ap_web PATCH "/v1/members/$MID" '{"role":"member"}'                                # 200 (role-change를 건너뛰었으면 생략)
TID=$(ap_web POST /v1/teams '{"name":"Member team"}' | head -1 | jq -r .team.id)   # 201
ap_web POST "/v1/teams/$TID/members" "$(jq -nc --arg u "$MID" '{user_id:$u}')"     # 200, member_count 1
```

단계마다 칸이 바뀌고 `@N`(main 안 N번째 칸, 0부터)은 지금 단계의 칸만 센다. 브라우저를 로그아웃한 뒤(위 "다른 사람으로 화면을 보려면") `node $B <run id> login member`로 로그인한 브라우저에서:

```sh
node $B <run id> open /agents/new                    # /agents/new?new-agent.step=name
node $B <run id> type @1 "Member Helper"             # 이름. 식별자(@2)는 member-helper로 채워진다
                                                     # 담당 팀(@0)은 팀이 하나면 저절로 골라진다. 둘 이상이면 select @0 "$TID". @3은 설명
node $B <run id> click 다음                          # → ?new-agent.step=job
node $B <run id> select @2 claude-sonnet-5           # 모델 (@0은 지침, @1은 모델 연결 fake-messages, @3은 판단 모델, @4는 답변 언어, owner의 @5는 월 예산)
node $B <run id> click "저장하고 시험하기"           # → ?new-agent.step=preview, 첫 설정이 만들어지지만 게시 전이다
node $B <run id> click "나중에 게시"                 # → /agents/<id>
```

상세의 옆 메뉴는 개요·대화 기록·일반·모델과 지침·기억·스킬·루틴·Slack·GitHub·MCP 서버·비밀 값·외부 사이트 접속·격리와 Docker·사람과 권한·예산·변경 이력이다(주소 `?tab=conversations|general|instructions|memory|skills|routines|slack|github|mcp|secrets|network|runtime|permissions|budget|history`, 개요는 생략). 폰에서는 개요에 이 메뉴가 있다. 옛 주소(`?tab=settings#set-budget`, `?tab=connect#con-addr` 등)는 새 화면으로 옮겨진다. `@N`은 화면과 상관없이 main 안의 칸을 세므로 번호는 `eval`로 label을 찍어 찾는다. 숨은 칸에는 `type`이 들어가지 않으므로 화면을 주소로 연다: 설명은 `open "/agents/<id>?tab=general"` → `click '[aria-label="설명 변경"]'` → `type '[role=dialog] textarea' "<설명>"` → `click '[role=dialog] button[type=submit]'`. 답변 언어는 `open "/agents/<id>?tab=instructions"` → `select '[aria-label="답변 언어"]' en`(고르면 바로 저장한다). "변경 이력" 화면(`?tab=history`)의 `click "이 설정으로 되돌리기"`(표의 첫 버튼) 뒤 대화상자의 같은 이름 버튼은 `click`이 표의 버튼을 먼저 잡으므로 CSS로 누른다: `click '[role=dialog] button:last-child'`. "사람과 권한" 화면의 관리자 추가 칸은 고르는 즉시 추가하는 Combobox("이름·이메일·팀 이름으로 찾기")다. owner 브라우저에서 `type 'input[placeholder="이름·이메일·팀 이름으로 찾기"]' "<팀 이름>"` → `click '[role=option]'` → "관리자로 추가했습니다: <팀 이름>" 팀 관리 권한이 없는 member 관리자는 자기가 속한 팀의 사람만 고른다("내가 속한 팀의 사람만 고를 수 있습니다. …").

충돌에는 저장한 설정이 셋 필요하다(카드의 답변 언어를 두 번 바꾸면 v2·v3가 생긴다). `browser.mjs`는 탭 하나만 쓰므로 B는 브라우저, A는 API다. 브라우저로 `?tab=history`를 열어 둔 채, A로 `ap_web GET "/v1/agents/<id>"`의 `agent.activation_revision`과 `settings_history[].id`를 읽고 `ap_web POST "/v1/agents/<id>/activate" '{"settings_id":"<v2 id>","expected_revision":<revision>}'` → `200`. 그다음 B에서 v1 행의 되돌리기(`click '[aria-label="<v1 label> · fake-messages의 설정으로 되돌리기"]'`. 같은 초에 저장한 설정은 label 끝에 `-2`가 붙으므로 부분 일치로 고르지 않는다 → `click '[role=dialog] button:last-child'`) → `409 REVISION_CONFLICT`("Activation revision is N+1, not N")와 위 `activate-conflict` 안내.

```sh
ap_compose exec -T postgres psql -U postgres -d sessions -c "select a.slug, a.activation_revision, v.version_no as active_version, u.email as created_by from agents a left join agent_releases r on r.id=a.active_release_id left join agent_versions v on v.id=r.version_id left join users u on u.id=a.created_by" | tee "$EVIDENCE/agents-db.txt"
```

409 직후에는 revision과 version이 A가 활성화한 그대로여야 한다. B에서 "최신 상태 불러오기"를 누르면 보던 설정과 지금 설정, 카드 차이가 보이고, 그 뒤 같은 되돌리기는 성공한다("<label> · fake-messages의 설정으로 되돌렸습니다. …", revision +1).

끝나면 `node $B <run id> stop`(`down.sh`도 부른다). Orca 탭을 열었으면 `orca tab close --page <id>`, profile은 `orca tab profile delete --profile <id>`로 지운다.

## Gotchas

- member가 만든 에이전트는 월 예산이 0이라 미리보기도 대화도 409 `agent_budget_zero`다. 이어서 써 보려면 owner cookie로 `ap_web PUT "/v1/agents/<id>/budget-limit" '{"cost_usd":100}'`을 먼저 부른다. 오너는 마법사에서 금액을 함께 정한다.
- 마법사 ②단계를 넘기면 에이전트가 저장된다(게시 전). 같은 식별자로 다시 만들면 거절되니 run마다 이름을 바꾸거나 새 run에서 한다.
- `orca click`을 ref로 눌러 "저장"이 거절되면 `orca click --selector '<css>'`로 누른다. `browser.mjs click`은 `el.click()`으로 누른다.
- 비활성된 사람의 탭은 열린 채로는 `me`의 staleTime(30초)이 지나고 포커스가 돌아와야 로그인 화면으로 간다. 다시 열면 바로 간다.
- `GET /v1/members`가 owner(`member.manage`) 전용이라 member는 멤버 목록을 못 본다. 권한 없음 화면이 맞는 결과다.
- Slack 앱 설치 설정은 API로 한다([access-control.md](./access-control.md) g).
- 초대 token은 URL 경로에 있다. 텍스트 증거에는 링크를 남기지 않는다. 초대 링크 스크린샷의 token은 수락이나 회수 뒤 무효다.
- 같은 사람을 두 번 초대하지 않는다. `invite`는 그 사람의 `users/<who>`가 이미 있으면 새 비밀번호를 만들지 않고 그대로 쓴다.

현재 멤버 화면은 멤버·초대 LinkTabs다. 멤버 표 위의 select "역할"이 검색과 함께 거른다. 대기 중·만료된 초대는 초대 탭(`/members/invites`)에 상태 "초대 중"·"만료" 행으로 있다. 팀은 모두가 같은 `/teams`를 쓴다. 에이전트 목록은 전체/관리하는 에이전트 SegmentedControl과 개수, 카드/표 보기다. 소스: `apps/web/src/routes/members.tsx`, `agents.tsx`. 실행 순서는 [procedures.md](procedures.md)를 따른다.
