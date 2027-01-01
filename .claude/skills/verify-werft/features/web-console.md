# 웹 콘솔

API가 `WEB_DIST_DIR`(control-host 이미지는 `/app/apps/web/dist`)의 웹 콘솔을 같은 origin에서 서빙한다. 사용자는 브라우저로 `/bootstrap`에서 첫 owner를 만들고, `/login`에서 로그인해 `/`의 workspace shell(왼쪽 사이드바, 세션 항목의 답변 대기 배지)과 시작하기 checklist를 보고, 사이드바 아래 사용자 메뉴에서 로그아웃한다. `/v1`·`/internal` 밖의 경로는 모두 `index.html`이라 새로고침해도 화면이 열린다.

## Sub-features

- `serving` 페이지 경로는 `index.html`(`no-cache`, `script-src 'self'` CSP), `/assets/*`는 `immutable`, 없는 asset은 404.
- `api-404` `/v1/nope`는 fallback되지 않는다: 인증 없으면 JSON 401, 인증하면 JSON 404.
- `login-required` 로그인 없이 `/`를 열면 `/login?redirect=%2F`로 가고 "로그인이 필요합니다"와 "로그인하면 열려던 화면으로 돌아갑니다."가 보인다.
- `bootstrap` 설정 링크(`/bootstrap#setup=…`)로 열면 제목 "첫 오너 만들기"의 폼이 보이고(설정 링크 칸은 없다), 제출하면 `/login?notice=created`.
- `bootstrap-link` 링크 없이 `/bootstrap`을 열면 "설정 링크로 열어야 합니다", 모르는·만료된·쓴 링크면 "이 설정 링크는 쓸 수 없습니다"가 폼 대신 보인다. 로그인 화면에는 첫 오너 링크가 없다.
- `login` 로그인하면 `/`에 workspace 이름, “답이 필요한 요청”·“최근 세션”, 새 run에서는 "시작하기 1 / 4 완료"와 항목 넷(오너 계정 만들기·멤버 초대하기·에이전트 준비하기·첫 세션 확인하기, 첫째만 완료).
- `shell` 사이드바는 위에서부터 머리(워크스페이스 표지와 이름, 접기 단추), 검색, 줄 목록(`nav` "주요 메뉴": 수신함·내 비서·에이전트의 이름들. 담당 팀 밖이라도 쓸 수 있는 에이전트는 상태 점 없이 그 뒤에 선다), 아래 목록(`nav` "더보기": 세션·현황·워크스페이스 설정), 사용자 줄이다. 메뉴는 하나이고 업무와 관리로 나뉘지 않는다. "에이전트" 머리말 오른쪽의 "전체"가 `/agents`로 가고, 기다리는 일(Slack 앱 승인·관리자 없는 에이전트)의 수가 그 앞에 선다. 에이전트 이름을 누르면 대화(`/dm/{id}`)다. 비서를 켜기 전의 "내 비서"는 owner에게만 보이고 `/agents/assistant`로 간다. "현황"은 지금 화면이 그 아래일 때 "사용량"과 "성과"를 편다. 현황을 볼 수 없는 member에게는 "사용량"이 대신 선다. 워크스페이스 설정은 권한이 있을 때만 보인다. 줄의 이름은 `packages/contracts/src/shared/console-menu.ts`가 정한다. 새 대화를 여는 단추는 없고 에이전트를 눌러 말한다. 만들기는 각 목록 머리의 주 버튼(에이전트 "새 에이전트", 멤버 "초대 링크 만들기", 팀 "팀 만들기")이 한다.
- `shell-fold` 1280px 이상에서는 머리의 "사이드바 접기"가 폭을 236 → 48로 접고(`[data-slot=app-sidebar]`의 `data-collapsed`), 고른 값은 브라우저에 남아 다시 열어도 같다. 접으면 줄은 아이콘만, 사용자 줄은 아바타만 남고 단추 이름은 "사이드바 펼치기"가 된다. 768~1279px에서는 늘 접혀 있고 접기 단추가 없다. 767px 이하에는 사이드바가 없고, 아래 메뉴(수신함·에이전트·내 비서·세션·더보기)가 대신한다. 현황·사용량·성과·워크스페이스 설정·내 계정·팀·로그아웃은 "더보기"(`/more`)에 있다.
- `logout` 사이드바 아래 사용자 줄(글자 `<첫 글자><이름> · <역할>`, 이름 "<이름> · <역할>", 이메일은 `title`)이 메뉴(이메일과 역할·내 팀·모든 팀 보기·내 계정·Werft 문서·로그아웃)를 연다. 언어·테마·연동 계정·개인 API 키는 "내 계정"(`/account`)에만 있다. "로그아웃"하면 `/login?notice=logged_out`, 다시 `/`를 열면 로그인 화면.
- `session-ended` 로그인한 채 다른 곳에서 세션이 끝나면(다른 탭 로그아웃), 다음 `me` 재조회가 401을 받아 `/login?redirect=…`로 간다.
- `locale` 한국어·日本語·English. 로그인 전 화면(`/login`·`/bootstrap`·초대)은 오른쪽 아래 `<footer>`의 native select, 로그인 뒤에는 `/account`("언어·테마")에서 고른다. 첫 방문 언어는 브라우저 언어를 따른다. 로그인한 셸은 고른 언어를 `PATCH /v1/auth/me`로 저장하고(`GET /v1/auth/me`의 `user.locale`), 다음에 열 때는 저장된 언어가 브라우저 값을 이긴다. Slack 안내 문구가 이 값을 따른다(docs `integrations/slack`의 "알림 언어").
- `provider-callback` `/auth/callback/<공급자 id>`도 SPA 경로다. 로그인 화면의 공급자 버튼은 `login-methods`의 `providers`에 있는 것만 보인다([web-settings.md](./web-settings.md) `login-choice`).
- `states` 화면마다 로딩("로그인 상태를 확인하는 중입니다" 등)·오류("서버에 연결하지 못했습니다 — 네트워크 연결을 확인하세요.")·빈 상태가 있고, 390px 폭과 다크 모드(`prefers-color-scheme: dark`)에서도 가로로 넘치지 않는다.

## How to get to it (user POV)

- 브라우저로 `$VERIFY_API/`를 연다. 첫 설치면 운영자가 받은 설정 링크(`/bootstrap#setup=…`)를 연다.
- 403(권한 없음) 화면은 cookie 세션이 `me`에서 403을 받아야 나오는데, 웹 사용자는 owner·member 모두 `sessions:read`를 가져 사용자 경로로는 만들 수 없다. 컴포넌트 테스트(`apps/web/src/app.test.tsx`)가 본다.

## Driving it with lib.sh

Preconditions: 새 `up.sh` 직후(bootstrap 전). `<run id>`는 `up.sh`가 출력한 값이다.

서빙은 curl로 본다.

```sh
. scripts/verify/lib.sh <run id>
for p in / /login /bootstrap /sessions/deep/link; do curl -sS -o /dev/null -D - "$VERIFY_API$p" | grep -iE '^HTTP|cache-control|content-security'; done
curl -sS -w '\n%{http_code}\n' "$VERIFY_API/v1/nope"            # 401 JSON
curl -sS -o /dev/null -w '%{http_code}\n' "$VERIFY_API/assets/missing.js"   # 404
```

화면은 이 run의 headless 브라우저로 몬다: `scripts/verify/browser.mjs`. 실행 파일은 `CHROME` 값, 없으면 ego lite(`/Applications/ego lite.app/Contents/MacOS/ego lite`), 그것도 없으면(CI) Playwright 기본 chromium이다. Google Chrome은 띄우지 않는다. run 디렉터리 안의 전용 user-data-dir(`browser/profile`)로 띄우고 PID를 `browser/pid`에 적으며, `stop`은 그 PID만(명령줄에 이 profile이 있을 때만) 끝내고 profile을 지운다. 사람의 브라우저 프로필이나 다른 브라우저 프로세스는 건드리지 않는다.

```sh
B=scripts/verify/browser.mjs
node $B <run id> start                   # started headless browser pid N
node $B <run id> open /                  # /login?redirect=%2F | Werft
node $B <run id> login owner             # web-user.mjs가 만든 users/owner로 /login 폼을 채운다 → "login owner -> /"
W=1280 THEME=light node $B <run id> shot home-1280-light   # evidence/home-1280-light.png, scrollWidth/innerWidth=1280/1280
W=390 THEME=dark node $B <run id> shot home-390-dark       # 390px, 다크. scrollWidth가 390이면 넘침 없음
node $B <run id> blockshot /sessions '*/v1/sessions*' sessions-error   # 그 요청을 실패시킨 오류 화면과 main 텍스트
node $B <run id> slowshot /sessions sessions-loading 3000              # 2.5초 지연 중 로딩 화면
node $B <run id> key Tab 3               # 포커스가 간 요소와 outline
node $B <run id> press "연결 해제"        # 그 버튼에 포커스를 두고 Enter → 경로와 그 뒤 포커스가 간 요소
node $B <run id> open /                  # 사용자 메뉴가 있는 shell로 이동
node $B <run id> click "Verify Owner"    # 사이드바 아래 사용자 메뉴를 연다(로그아웃은 그 안에만 있다)
node $B <run id> click 로그아웃           # → /login?notice=logged_out
node $B <run id> select "footer select" ja   # 로그인 전 화면의 언어. h1이 "ログイン"이 된다. 되돌릴 때 ko
node $B <run id> stop                    # stopped pid N; profile removed
```

- 간격·폭·정렬은 `measure`로 잰다. `W=1440 THEME=light node $B <run id> measure <set>-<화면>-1440-light`가 지금 화면의 `getBoundingClientRect` 값(사이드바 머리·줄마다의 자리와 접힘 여부, 접힌 사이드바에서 아이콘·표지·아바타의 가운데가 사이드바 가운데 선에서 벗어난 px(`shell.centre`), topbar 경계선 y, 좌측 정렬선 x, 콘텐츠 폭, 머리→첫 섹션·섹션·블록 간격(상자와 글자 잉크 둘 다), 카드·목록 행 padding과 오른쪽 버튼 위치)을 `evidence/layout/<이름>.json`에 쓴다(`scripts/verify/measure-layout.js`). 화면마다 1440·390 × light·dark로 잰 뒤 `node scripts/verify/layout-report.mjs $EVIDENCE/layout <out dir> before after`가 콘솔 간격 규칙(page-top 32·390은 16, page-head 24, section 32, block 16, 카드 안은 척도만, 필드 16, 카드 padding 16, 목록 행 12 16(따로 테두리 친 행 포함), topbar 52와 같은 선, 좌측선 하나, 본문 폭 wide 1200·narrow 840과 목록·표·패널이 그 폭을 다 씀, 가로 넘침 없음)과 비교한 `before-vs-after.md`와 접두사별 csv를 쓰고, 화면끼리 다른 값(제목 y·섹션 간격)도 따로 모은다.
- 실패한 요청의 본문: 페이지 명령(`open`·`login`·`click`·`shot` …)은 끝에 4xx·5xx 응답마다 stderr에 `! failed request: POST /v1/auth/login?(query hidden) -> 401 | {"error":…}`를 한 줄씩 출력한다(메서드·경로·상태·본문). 본문은 2000자까지다(넘으면 "+N chars cut"). 쿼리 문자열은 싣지 않고, 초대 token은 옛 링크(`/invite/<token>`)처럼 경로에 있고 여러 번 인코딩돼 있어도 `/invite/(token)`으로 바꾼다.
  - 가림의 기본은 **숨김**이다. 허용 목록에 있는 이름의 값만 보인다.
  - 파싱되는 JSON(그대로, 또는 `)]}'`·`while(1);` 같은 접두어 뒤): 키와 구조는 남는다. 숫자·`true`·`false`·`null`은 이름이 비밀이 아니면 남는다(`code` 단독의 숫자, 예: 404는 남는다). 문자열은 허용 목록 이름(`error`·`errors`·`message`·`title`·`reason`·`status`·`type`·`kind`·`role`·`scope(s)`·`id`·`request_id`·`retryable`·`path`·`field`·`method`·`count`·`total`, `error`·`errors` 아래의 `code`)에서만 보인다. 그 밖의 문자열은 `(hidden, N chars)`로 길이만 남는다. 비밀 이름(`token`·`password`·`api_key` …) 아래가 객체나 배열이면 그 아래 모든 문자열과 숫자는 이름과 상관없이 길이만 남는다(`id`·`message`·`type`도 가린다). session 객체는 키별로 읽어 `id`만 가리고 `status`는 남긴다. 문자열 안에 든 JSON은 같은 규칙으로 한 단계 더 들어가 가린다. 32단보다 깊은 중첩은 `(hidden: nested too deep)`이다.
  - 허용된 문자열도 비밀 단어 목록으로 한 번 더 가린다. 대상은 `token`·`secret`·`password`·`cookie`·`authorization`·`api_key`·`session_id`·`session_key`·`email`·`sid`·OAuth `code`(`authCode`·`user_code` 포함)와 `session`으로 끝나는 이름의 값, 그리고 문자열 안 form 쌍·Bearer·Cookie 줄·이메일 주소다.
  - 한계: 허용된 이름의 값(`message`·`error` …)에 이름 없이 그대로 들어간 비밀(예: `"token "` 뒤에 값만 적은 문장)은 Bearer·Cookie·쿼리·초대 경로·이메일 같은 deny 패턴에만 걸린다.
  - 파싱되지 않는 본문(잘린 JSON, form, 문장, 마크업, JSON 앞의 접두어): `(not JSON, N chars)` 뒤에 앞 512자의 구조만 남는다. 이름·구두점·허용된 값은 보이고, 다른 낱말과 값은 길이로 바뀐다. `{`·`[` 중첩을 따라가므로 잘린 본문에서도 `error.code`·`session.id`를 구별한다. 비밀처럼 보이는 이름이 든 마크업은 `(markup with secret-like names withheld, N chars)`로 통째로 바꾼다.
- 그 밖의 동작: 텍스트가 아닌 MIME(이미지·`application/octet-stream` …)과 브라우저가 크기를 알려 주지 않은 본문은 읽지 않고 `not read (…)`로 남긴다. Content-Length나 받은 바이트, 실제로 받은 본문이 64KiB를 넘으면 본문을 버리고 `body omitted: N bytes (…)`로 남긴다(브라우저에도 `Network.enable`의 `maxResourceBufferSize`로 64KiB 넘는 본문을 들고 있지 않게 한다). 한 명령에서 읽는 본문은 모두 합쳐 256KiB, 목록은 100줄까지다. stdout은 그대로라 `eval`의 JSON을 파싱하는 호출자는 영향이 없다(`2>&1`로 합치면 보인다). 명령이 끝나면 네트워크가 300ms 조용하고 헤더·본문을 기다리는 요청이 없을 때까지(최대 3초) 기다리므로, 헤더가 늦게 온 실패 요청도 올라온다. 응답이 안 끝났거나, 헤더가 오지 않았거나, 연결이 끊긴 요청은 그 사유와 함께 올라온다. 성공 응답도 보려면 `CAPTURE_URL='*/v1/sessions*'`처럼 `*` glob을 준다. 이 줄을 PR 검증 sticky comment에 그대로 붙인다. `tests/verify-werft-response-capture.test.ts`가 마스킹·상한·필터를 고정하고, 그 안의 `maskBody: review inputs` 표가 리뷰마다 나온 누출 입력을 모은다.
- 폭(`W`, 기본 1280)·높이(`H`, 900)·테마(`THEME`, `light`|`dark`)는 명령마다 `Emulation.setDeviceMetricsOverride`·`setEmulatedMedia`로 다시 건다. 600px 미만은 mobile로 그린다.
- 화면을 바꾼 PR은 `W=1440`으로 찍은 스크린샷을 [화면 구성 원칙](../../../../packages/ui/README.md#화면-구성-원칙)으로 점검하고, 위에서 아래로 나열만 된 곳이 있는지 PR의 검증 sticky comment에 적는다.
- 다른 명령: `click <버튼 글자|css>`, `press <버튼 글자|css> [Key]`, `type <css|@N> <text>`, `select <css|@N> <value>`, `eval <expr>`, `shot <name> full`(페이지 전체). `@N`은 main 안 N번째 입력 칸(0부터)이다.
- bootstrap 화면은 `node $B <run id> bootstrap <who>`로 몬다. `state.env`의 `VERIFY_SETUP_TOKEN`으로 `/bootstrap#setup=…`을 열고 `users/<who>`(없으면 `web-user.mjs`와 같은 모양으로 만든다)로 폼 다섯 칸을 채워 제출하며, 값은 출력하지 않는다. 첫 제출은 `bootstrap owner -> /login?notice=created |`, 링크를 이미 썼으면(`web-user.mjs bootstrap owner` 뒤 등) 폼 없이 `bootstrap owner -> /bootstrap | <화면 글자>`다. 링크와 비밀번호를 `type`으로 명령에 쓰지 않는다.
- 포커스 회복(대화상자를 닫은 뒤, 보내기·삭제 뒤 포커스가 어디로 가는지)은 `press <버튼 글자|css> [Key]`로 본다. `click`은 `el.click()`이라 버튼에 포커스를 주지 않아, 키보드 사용자가 겪는 포커스 이동을 재현하지 못한다. `press`는 그 요소에 `focus()`를 한 뒤 CDP로 실제 키(기본 `Enter`)를 보내고, 끝난 뒤 `document.activeElement`(태그·이름·outline)를 출력한다. 찾지 못하면 `not found`, 찾았지만 포커스가 가지 않으면(disabled·숨김·포커스 불가 요소) `not focusable <태그> <글자>`만 출력하고 키를 보내지 않는다.

Orca 브라우저(`orca tab`·`orca snapshot`)도 쓸 수 있다. 다른 스택이 같은 host에 로그인해 있으면 isolated profile(`orca tab profile create --scope isolated`)로 연다. 다만 Orca 탭이 hidden이면 `orca screenshot`이 "page did not draw a frame"으로 실패하고, 창 폭·color scheme·네트워크 실패를 바꾸지 못한다. 스크린샷·폭·상태 확인은 `browser.mjs`로 한다.

## Gotchas

- 실제 GitHub App 키를 쓰지 않고 채워진 연결 행의 레이아웃만 볼 때는 `browser.mjs <run> mockshot <path> <responses.json> <name> [full]`을 쓴다. JSON은 정확한 `/v1/…` 경로를 키로, 가짜 GET 응답 본문을 값으로 둔다. 이 명령은 해당 verify origin에서만 돌고, 모의 캡처 중 쓰기 요청은 차단한다. `<name>.response-mock.json`에 `response_mock: true`와 실제 바꾼 경로를 기록하므로 PR에서도 응답 모의 캡처임을 명시한다. 실제 App 연결·발급·권한 검증을 대신하지 않는다. 비밀값이나 실제 App 키는 fixture에 넣지 않는다.

- headless Chrome의 `--window-size=360,…`은 최소 창 폭(약 500px) 때문에 360px로 그려지지 않는다. `browser.mjs`는 창 크기 대신 device metrics를 바꿔서 390px도 그대로 그린다.
- `__Host-werft_session`은 `Secure`지만 Chromium은 `http://127.0.0.1`을 안전한 origin으로 보아 cookie를 저장한다. 브라우저 profile이 run마다 따로라 다른 스택의 cookie와 섞이지 않는다.
- `session-ended`를 몰려면 페이지에서 `fetch('/v1/auth/logout',{method:'POST',headers:{'x-requested-with':'werft-web'}})`로 세션을 끝내고, 30초(`me`의 staleTime) 뒤 `window.dispatchEvent(new Event('visibilitychange'))`로 포커스 복귀를 흉내 낸다. `document`에 보내면 React Query가 듣지 않는다.
- `/bootstrap`은 열 때 `POST /v1/auth/setup-link/check`로 링크를 확인한다(살아 있으면 204, 아니면 401). 오너가 생기면 링크가 모두 지워지므로 두 번째 방문은 "이 설정 링크는 쓸 수 없습니다"다.
- `slowshot` 직후의 다음 명령은 페이지가 아직 불러오는 중일 수 있다. `open`으로 다시 연 뒤 이어 간다.
- 화면 글자는 브라우저 언어를 따른다. `browser.mjs`의 브라우저는 OS 언어로 뜨므로(이 머신은 `navigator.languages` = `ko-KR,ko,…`) 이 map의 한국어 글자가 그대로 맞는다. 다른 언어로 첫 방문을 보려면 `start` 전에 `$VERIFY_RUN/browser/profile/Default/Preferences`를 `{"intl":{"accept_languages":"ja,en-US,en"}}`로 쓴다(Write 도구).
- `click`은 보이는 글자만 맞춘다(`aria-label`은 보지 않는다). 글자 없는 버튼은 CSS로 누른다(예: `click '[aria-label="Slack 계정 연결"]'`).

홈 요청함은 “답이 필요한 요청”, 빈 상태는 “지금 답할 요청이 없습니다”다. 최근 세션·가장 오래된 요청 시각은 상대 시각이며 focus/hover tooltip으로 정확한 시각을 확인한다. `/sessions`는 상태 SegmentedControl과 “제목이나 ID로 찾기” SearchInput이다. 웹 검색은 불러온 목록 안에서만 하고 상태별 count는 아직 표시하지 않는다. API의 q/counts 지원과 구분한다. 소스: `apps/web/src/routes/home.tsx`, `sessions.tsx`, `components/app-sidebar.tsx`. 절차: [procedures.md](procedures.md) P-WEB-HOME·P-WEB-SESSIONS.

Radix 탭은 `click` 대신 `press "접속 기록" Enter`처럼 키보드로 활성화하거나 탭 URL을 연다. 전환 뒤 `eval`로 `[role=tab]`의 `aria-selected`와 `location.search`를 출력해 확인한다.
