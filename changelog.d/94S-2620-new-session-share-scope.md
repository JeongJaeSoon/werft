### 운영자가 할 일

- **콘솔의 새 세션 대화상자에서 누가 볼지(나만 보기, 팀이 보기)를 고르고, 고른 것을 사람마다 워크스페이스별로 기억한다.** 세션 만들기 요청에 `share_scope`(`private`, `workspace`)가, `GET /v1/auth/me` 응답에 `session_defaults.share_scope`가, 에이전트 응답에 `audience_limited`가 생겼다. `share_scope`를 보내지 않는 API 요청은 지금처럼 워크스페이스 전체로 열리고, API key로 보낸 고름은 기억하지 않는다. 함께 보낸 `remember_share_scope: false`는 그 세션만 그렇게 열고 기억값은 바꾸지 않는다(콘솔의 **팀 세션으로 이어가기**가 보낸다). migration `0541_new_session_share_scope`가 `memberships`에 열 하나와 CHECK 하나를 더하고 행은 쓰지 않는다. 앞선 release는 새 열을 읽지 않으므로 migrate한 DB에서 그대로 돈다.
  - api를 web보다 먼저 또는 함께 올린다. 새 web은 세션을 만들 때 늘 `share_scope`를 보내므로, 앞선 api는 그 요청을 `400`으로 거절한다.
  - `memberships` ALTER는 `lock_timeout` 30초 안에 잠금을 못 잡으면 실패한다. 그때는 migrate를 다시 돌린다.
