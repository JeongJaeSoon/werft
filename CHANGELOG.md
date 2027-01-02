# 변경 기록

Werft를 설치하거나 올리는 사람이 릴리스마다 꼭 읽어야 하는 것만 적는다. 변경 목록 전체는 GitHub Release의 자동 생성 노트(`.github/release.yml`로 분류)에 있고, 이 파일에 옮겨 쓰지 않는다.

## 쓰는 방식

- 이 파일은 직접 고치지 않는다. PR은 항목을 조각 파일 하나(`changelog.d/<티켓>.md`)에 쓰고, 릴리스 PR이 조각을 `## vX.Y.Z` 절로 모은다. 절의 종류와 쓰는 법은 [changelog.d/README.md](changelog.d/README.md)에, 릴리스를 내는 법은 [릴리스 조각](docs/ci/release-fragments.md#릴리스-내는-법)에 있다.
- SDK 게시(`sdk-v*` 태그, 손으로 연 sdk-release)는 그 commit의 `k8s-smoke` 통과를 읽고, 없으면 승인 전에 멈춘다. 그때는 그 commit을 가리키는 ref로 `gh workflow run ci.yml --ref <태그 또는 main> -f only=k8s-smoke`를 통과시킨 뒤 멈춘 실행의 "Re-run failed jobs"로 잇는다.
- `v0.6.21`까지의 절은 "보안"과 "운영자가 할 일"로 나눴고, `v0.1.1`·`v0.1.0`에는 다른 절(GitHub 작업, 게시 패키지 등)도 있다.

## v0.12.0

### 맞지 않는 변경

- **팀이나 채널마다 쓸 MCP 서버를 API로 줄이던 기능이 없어졌다**(JeongJaeSoon/werft#4481). `PUT /v1/agents/{id}/caller-limits`는 `mcp_servers`를 받지 않는다. 도구와 저장소를 줄이는 것은 그대로다.
- **콘솔이 쓰는 MCP 서버 API의 도구 설정이 도구마다 값 하나로 바뀌었다**(JeongJaeSoon/werft#4481). 서버의 답에서 `tool_default`, `tool_allows_dropped`, `default_install`이 빠지고 도구마다 `permission`이 온다. `PUT /v1/workspace/mcp-servers/{id}/default-install`은 없어졌다. 새로 만드는 에이전트는 연결한 서버를 모두 켠 채로 시작한다.

### 운영자가 꼭 할 일

- **채널에서 API 키로 시킨 일과 GitHub 댓글로 시작한 일은 키를 만들거나 댓글을 쓴 사람이 그 에이전트의 안쪽 사람일 때만 에이전트의 MCP 계정을 쓴다**(JeongJaeSoon/werft#4481). 아니면 워크스페이스 연결을 쓴다. MCP 서버를 에이전트 계정으로만 연결했다면 올리기 전에 아래를 확인한다.
  - 채널에 일을 시키는 자동 작업의 키를 안쪽 사람이 만든 것으로 바꾸거나, 그 서버에 워크스페이스 계정을 연결한다.
  - GitHub에서 에이전트를 부르는 사람은 [내 계정에서 GitHub 계정을 연결한다](https://jeongjaesoon.github.io/werft/ko/my-account#github).
  - 바깥 사람의 API 키로 시킨 일에는 연결한 서비스의 이름을 적지 않는다.
  - 자리마다 쓰는 연결은 [부탁한 곳에 따라 쓰는 연결과 기억](https://jeongjaesoon.github.io/werft/ko/agents/access-by-place)에 있다.
- **올리기 전에 팀이나 채널마다 쓸 MCP 서버를 API로 줄인 것이 남아 있는지 본다**(JeongJaeSoon/werft#4481). 하나라도 남아 있으면 업그레이드가 아무것도 바꾸지 않고 멈추고, 어느 에이전트의 무엇인지 알려 준다. 확인하는 SQL은 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose)에 있다. 나온 줄이 없으면 할 일은 없다.
  - 나온 줄이 있으면 쓸 서버가 다른 팀마다 에이전트를 따로 만들고, 쓰지 않을 서버를 그 에이전트에서 끈 다음 제한을 비우고 올린다.

### 보안

- **에이전트마다 셸, 파일 수정, 웹을 허용, 항상 묻기, 차단으로 정한다**(JeongJaeSoon/werft#4481). 에이전트의 **도구와 격리** 화면에서 에이전트 관리자와 오너가 바꾸고, 다음 턴부터 적용된다. 지금 있는 에이전트와 새 에이전트 모두 허용으로 시작한다.
  - 도구 권한은 변경 이력에서 설정을 되돌려도 지금 그대로다. 누가 바꿨는지는 감사 기록에 남는다.
  - 앞선 판으로 되돌리면 이 값은 적용되지 않는다. 이 값으로 막아 둔 에이전트는 되돌리기 전에 긴급 정지한다.
  - 새 경로 `GET`, `PUT /v1/agents/{id}/builtin-tools`를 더하니 api를 web보다 먼저 올린다.
- **MCP 도구마다 허용, 항상 묻기, 차단을 정한다**(JeongJaeSoon/werft#4481). 항상 묻기로 둔 도구는 호출마다 사람이 승인해야 서버가 내보내고, 루틴에서는 실행하지 않는다. 에이전트에서는 워크스페이스보다 엄격하게만 바꿀 수 있다. 승인 카드에는 도구가 하는 일과 바깥 서비스에 어느 계정으로 기록되는지가 나온다.
  - 승인한 호출은 카드에 나온 그 연결로만 나가고, 승인한 사람이 그때도 승인할 수 있어야 한다. 아니면 다시 묻는다.
  - 에이전트의 카드를 API로 저장할 때 `tool_policy`는 도구를 지금보다 엄격하게만 바꾼다. 하나라도 느슨해지면 `409`로 거절하니, 느슨하게 바꾸는 것은 도구 권한 화면에서 한다. 셸, 파일 수정, 웹도 같다.
  - 에이전트의 설정 파일이 차단한 MCP 도구는 그 에이전트의 도구 권한에서도 차단이고, 설정을 바꾸거나 되돌려도 에이전트 관리자가 화면에서 바꿀 때까지 그대로다. 서버의 도구를 모두 차단한 파일이면 업그레이드가 그 서버를 그 에이전트에서 끈 것으로 옮긴다. 관리자가 그 서버를 켜면 파일이 이름으로 따로 정한 도구를 빼고 워크스페이스가 정한 값을 그대로 쓴다.
  - 켜 둔 도구는 허용, 막은 도구는 차단으로 옮긴다. 막혀 있던 도구가 하나라도 열리게 되면 업그레이드가 도구의 값을 하나도 바꾸지 않고 멈춘다. 그때도 앞선 판은 그 데이터베이스로 그대로 돈다.
  - 허용한 도구는 Claude 모델이면 자동 모드가 호출마다 판단하고, 그 밖의 모델이면 호출마다 사람에게 묻고 루틴에서는 실행하지 않는다. MCP 도구가 필요한 루틴에는 Claude 모델을 쓰는 에이전트를 권한다. [도구마다 정하기](https://jeongjaesoon.github.io/werft/ko/agents/permissions#set-tools)에 있다.
  - api를 web보다 먼저 올린다. 번들이나 chart로 함께 올리면 할 일이 없다.
- **Google Drive에서 기본 저장 폴더가 아닌 곳에는 사람이 부탁했을 때만 만든다**(JeongJaeSoon/werft#4481). `api`와 `egress-proxy`를 따로 올리는 설치는 둘을 함께 올린다. 한쪽만 새것인 동안에는 Google Drive에 새 파일을 만들지 못할 수 있다.
- **내 계정이 필요한 서비스의 이름은 게스트가 있거나 누가 읽는지 모르는 채널에서 본인에게만 보인다**(JeongJaeSoon/werft#4481). 에이전트는 계정 연결이 필요해 안내를 본인에게 보냈다고만 말하고, 올린 답 아래에도 이름 없이 누구의 계정을 썼는지만 나온다. 연결하고 이어서 하는 것은 그대로다.
- **다른 에이전트에게 맡긴 일의 답은 맡긴 세션을 그때 볼 수 있는 사람 모두가 볼 수 있을 때만 그 세션으로 돌아간다**(JeongJaeSoon/werft#4481). 일하는 사이에 담당 팀이나 공유 범위가 바뀌면 돌려주기 전에 다시 확인하고, 돌려주지 않으면 까닭만 알린다.
- **부탁한 글이 있는 대화를 삭제하면, 다른 에이전트에게 맡긴 일이 이어지더라도 그 일에 저장한 부탁한 글은 지운다**(JeongJaeSoon/werft#4481). 에이전트가 쓴 제목과 요청은 남는다.

### 그 밖

- **`.werft/config.yaml`에 `setup`을 적은 저장소는 환경을 한 번 준비해 두고, 다음 세션이 거기서 바로 시작한다**(JeongJaeSoon/werft#4483). 병합된 명령을 세션 밖에서 비밀 값 없이 돌리고, 설치한 패키지와 빌드 결과를 저장한다. 명령, lock 파일, 도구 버전이 바뀌거나 7일이 지나면 다시 준비한다. 세션이 쓰지 않는 실행 자리에서 하나씩 하므로 세션은 기다리지 않고, 준비가 실패해도 세션은 전처럼 시작한다. 쓰는 법은 https://jeongjaesoon.github.io/werft/ko/sessions/repository-config 에 있다.
  - 등록한 비밀 값의 이름이 명령에 있거나 공개 패키지 저장소가 아닌 곳에서 파일을 받는 저장소는 준비하지 않고, 지금처럼 세션마다 `setup`을 돌린다.
  - 세션마다 해야 하는 줄에는 `when: [session_start]`를 적는다. 그 줄은 준비할 때 돌지 않는다.
  - versioning이 없는 bucket을 쓰고 권한을 좁혀 두었으면 `environments/`에만 `s3:DeleteObject`를 더한다. 주지 않으면 쓰지 않는 파일이 남는다.
  - DB에 표 셋이 더해진다. 앞 판으로 되돌려도 그대로 두고, 세션은 처음부터 설치하고 시작한다.
- **MCP 서버에 연결하지 못해 그 도구 없이 진행하면 세션 화면에 서버 이름과 까닭이 나온다**(JeongJaeSoon/werft#4481). api를 web보다 먼저 올린다.
- **받아들여지지 않는 토큰으로는 MCP 서버를 등록할 수 없다**(JeongJaeSoon/werft#4481). 서버가 토큰을 거절하면 등록하지 않고 까닭을 알린다.
- **모델 연결의 키는 8글자 이상이어야 한다**(JeongJaeSoon/werft#4481). 연결 API와 설정 문서의 오류에는 잘못된 칸의 이름이 나온다.
- **내 계정으로 한 일의 답은 올리는 순간 내가 그 비공개 채널에 있을 때만 올라간다**(JeongJaeSoon/werft#4481). 아니면 올리지 않고 까닭을 본인에게만 DM과 웹으로 알린다. API 응답의 턴에 `thread_post_held`가 더해진다. `api`와 `web`을 따로 올리는 설치는 `api`를 먼저 올린다.
  - 자세한 것은 [채널 스레드에서 내 계정 쓰기](https://jeongjaesoon.github.io/werft/ko/agents/mcp-servers#slack-account-card)에 있다.
- **사람이 허락한 MCP 호출은 서버가 재시작하는 사이에 확인이 끊겨도 다시 허락받지 않고 나간다**(JeongJaeSoon/werft#4481). 허락 하나로 호출 하나만 나가는 것은 그대로다.
- **이 세션에서 쓸 수 없는 에이전트 계정이 필요한 일을 부탁하면 에이전트가 쓸 수 없다고 말하고, 이미 연결된 서버를 연결하라고 하지 않는다**(JeongJaeSoon/werft#4481). 답을 읽는 사람이 모두 담당 팀, 추가한 팀, 에이전트 관리자, 워크스페이스 오너이면 까닭과 새 세션을 시작하면 된다는 것도 말한다.
- **MCP 서버의 연결을 해제하기 전에 보여 주는 "영향받는 곳"의 수가 실제로 그 연결을 쓰던 일의 수와 같다**(JeongJaeSoon/werft#4481). DM에서 비서에게 맡긴 루틴은 계정이 필요 없는 서버를 쓸 때만 세고, 에이전트가 이미 나간 채널의 루틴은 세지 않는다.
- **다른 사람도 보는 웹 세션에서도 본인 계정이 필요한 일을 부탁할 수 있다**(JeongJaeSoon/werft#4481). 부탁한 사람에게만 계정을 쓸지 묻고, 답은 그 사람이 먼저 보고 올려야 다른 사람에게 보인다. 다른 사람에게는 누구의 확인을 기다리는지만 보인다. 그 세션을 보기만 하게 된 사람에게는 묻지 않고, 그 사람의 답도 세션과 채널 어디에도 올리지 않는다. 세션이 그 사이 채널의 스레드에서 떨어졌을 때도 같다. Slack 채널과 이어진 세션에서는 Slack 계정을 연결한 사람에게만 묻고, 연결하지 않았으면 먼저 연결해 달라고 답한다. [다른 사람도 보는 웹 세션에서 내 계정 쓰기](https://jeongjaesoon.github.io/werft/ko/agents/mcp-servers#web-account-card)에 쓰는 법이 있다. 새 경로 `GET /v1/sessions/{id}/own-account-work`를 더하니 `api`를 `web`보다 먼저 올린다.

## v0.11.0

### 맞지 않는 변경

- **에이전트 설정을 저장하는 API가 `repository_id`와 `github`를 받지 않는다**(JeongJaeSoon/werft#4479). 보내면 거절한다. 저장소와 GitHub 권한은 에이전트의 GitHub 설정에서만 정한다. 콘솔만 쓰면 할 일이 없다.
- **에이전트 상세와 세션의 결과 목록이 나뉘어 온다**(JeongJaeSoon/werft#4479). API로 읽는 프로그램은 cursor로 다음을 읽어야 모두 받는다.
  - `GET /v1/agents/{id}`는 버전과 설정을 새것부터 50개씩 답한다. 나머지는 `versions_next_cursor`와 `settings_history_next_cursor`로 읽는다.
  - `GET /v1/sessions/{id}/outcomes`는 `limit`와 `cursor`를 받고 `next_cursor`를 답한다.
- **쓰는 곳이 없는 API의 주소와 칸을 지웠다**(JeongJaeSoon/werft#4475). Werft API를 직접 부르는 프로그램만 고치면 된다. 콘솔과 Slack만 쓰면 할 일이 없다.
  - `/v1/workspaces/{id}/github-app`(`GET`·`PUT`·`DELETE`)은 `404`다. 같은 일을 하는 `/v1/workspaces/{id}/github-apps/author`를 부른다.
  - `POST /v1/agents/{id}/identities`는 `404`다. 에이전트의 Slack 앱은 콘솔의 에이전트 **Slack** 화면에서 설치한다. 손으로 만든 앱의 연결은 그대로 움직이고, 한번 끊으면 화면의 설치로 다시 붙인다.
  - `PUT /v1/workspace/skills/{name}/default-install`은 `404`이고, 스킬의 응답에 `default_install`이 없다. 새 에이전트에는 스킬이 저절로 붙지 않는다. 이미 붙은 스킬은 그대로다.
  - `/v1/agents/{id}/slack/app/settings`는 `404`다. 채널마다 정하는 듣기 설정을 쓴다.
  - `POST /v1/workspaces/{id}/slack-guest`는 `404`다. Slack 게스트는 전처럼 에이전트를 쓸 수 없다.
  - GitHub 권한의 상한과 에이전트 설정에서 `issues`가 없어졌다. 요청에 넣으면 `400`이다. 켜도 하는 일이 없던 값이다.
  - 에이전트 card의 `rules`는 요청에서 버린다. 전에 적은 글은 에이전트를 읽는 API와 변경 이력에 남고, 다음에 저장할 때 card에서 빠진다. 아직 필요한 글은 지침으로 옮긴다.
  - 성과 규칙의 `agent_ids`가 없어졌다. 늘 `null`이던 값이다.
  - 전에 저장한 card와 전에 받은 설정 파일은 그대로 읽는다. 이 판에서 받은 설정 파일은 앞선 판이 읽지 못할 수 있다.
- **쓰지 않는 설치 값을 지웠다**(JeongJaeSoon/werft#4475). 남아 있어도 시작하며, 읽지 않는다.
  - `AUTH_MODE`(chart의 `config.authMode`): API의 인증은 전과 같다. 키나 로그인 없이는 `401`이다.
  - chart의 `networkPolicy.worker.allowDirectGateway`: 켜 두었던 설치에서도 worker는 egress proxy로만 나간다.
  - 콘솔로 옮긴 옛 환경 변수를 migrate와 각 역할이 시작할 때 이름으로 알리던 글이 나오지 않는다. `v0.6.21`이 이미 콘솔로 옮겼거나 읽지 않던 값이다. 같은 값을 적던 chart의 `worker.idleTimeoutSeconds`, `checkpointGc.dryRun`, `sessionArchive.afterDays`, `sessionArchive.dryRun`, `api.workspaceEnforce`, `config.egress.packagesRedirectAllowlist`도 읽지 않는다.
- **한 번에 닫는 지난 작업 제안의 수를 50으로 고정했다**(JeongJaeSoon/werft#4475). 설치 설정 API의 `task_proposals_closed_per_pass`는 없어졌고, 요청에 넣으면 `400`이다. 다르게 저장해 둔 값은 업그레이드 확인이 `retired_settings`로 알려 준다. 남은 제안은 10초 뒤에 이어 닫는다.
- **설정 아홉을 없애고 처음 값으로 고정했다**(JeongJaeSoon/werft#4461). 화면, API, 내보낸 설정 파일에서 모두 없어졌다. 처음 값을 그대로 쓰던 설치는 달라지는 것이 없다.
  - 자리를 이어서 쓰는 시간(`queue_slot_hold_sec`) 120초, 긴 일로 보는 기준(`queue_long_turn_sec`) 300초, 재연결할 때 한 번에 보내는 크기(`event_replay_batch_bytes`) 1 MiB.
  - 트레이스 요청 하나의 크기(`trace_ingest_request_bytes`) 4 MiB, 작업자마다 1분 동안 받는 크기(`trace_ingest_bytes_per_minute`) 32 MiB. 낮게 두었던 설치는 트레이스를 모으는 서버로 더 많이 나갈 수 있다.
  - 웹에서 쓴 글이 Slack에 오르길 기다리는 시간(`slack_input_hold_sec`) 1시간, 작업 중 답글의 자리를 정하는 시간(`slack_task_reply_wait_sec`) 30초, 채널 공개 여부를 확인하는 시각(`slack_channel_kind_check_utc_minute`) 04:00 UTC.
  - 새 작업 공간을 지우지 않는 시간(`workspace_gc_min_age_sec`) 1시간. 더 길게 두었던 설치에서 옛 릴리스가 만든 작업 공간은, 되돌린 동안 만든 것까지 정해 둔 시간만큼 그대로 지킨다. 환경 변수 `EXECUTION_WORKSPACE_GC_MIN_AGE_SEC`와 Helm 값 `worker.workspace.gcMinAgeSec`도 없어졌고, 적혀 있어도 업그레이드는 멈추지 않는다.
- **기록을 옮기는 설정 둘이 "기록 옮기기"(`session_archiving`) 하나가 됐다**(JeongJaeSoon/werft#4461). "옮기지 않음", "건수만 확인", "실제로 옮기기" 가운데 고르고 날 수를 정한다. 저장한 값은 올릴 때 저절로 옮겨 간다. 설치 설정 API의 `session_archive_after_days`와 `session_archive_dry_run`은 없어졌다. `session_archiving`을 바꾸는 요청은 마지막으로 본 값을 `expected_session_archiving`에 함께 보내고, 그사이 값이 바뀌었으면 409와 지금 값을 받는다.
- 전에 내보낸 설정 파일은 그대로 가져올 수 있다(JeongJaeSoon/werft#4461). 없앤 설정은 가져오지 않고 이름을 알려 준다.
- 값이 달라지는 설정은 업그레이드 확인이 이름과 앞뒤 값을 알려 준다(JeongJaeSoon/werft#4461). 올리기 전에 직접 보는 법과 되돌릴 때 달라지는 것은 [업그레이드 안내의 "설정 아홉을 없애고 둘을 하나로 합친 릴리스"](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#설정-아홉을-없애고-둘을-하나로-합친-릴리스)에 있다.
- **`GET /v1/workspace/session-cleanups`와 `POST /v1/workspace/session-cleanups/{session_id}/restore`를 없앤다**(JeongJaeSoon/werft#4474). 콘솔이 쓰던 API다. 쓰지 않아 삭제 예정인 세션은 `GET /v1/workspace/hidden-conversations`의 목록에 `unused: true`로 나오고, `DELETE /v1/workspace/hidden-conversations/{id}/deletion`으로 취소한다.
- **`GET /v1/auth/me`의 답에서 콘솔 알림에 쓰던 칸 여덟 개가 없어졌다**(JeongJaeSoon/werft#4460). `primary_owner_since`, `primary_owner_given`, `booked_deletions`, `deletions_released`, `api_keys_revoked`, `slack_notices_ended`, `login_methods_changed`, `owners_added`다. 이 값을 읽던 프로그램은 `GET /v1/notices?locale=ko`를 읽는다. 올리는 동안 전부터 열려 있던 콘솔 화면은 새로 고칠 때까지 맨 위의 개인 알림을 보이지 않는다.
- **스킬을 되돌리는 API가 돌아갈 버전과 지금 버전을 받는다**(JeongJaeSoon/werft#4479). 두 오너가 함께 바꾸어도 서로 덮지 않는다. 둘을 보내지 않던 호출은 거절되고, 오류 `no_previous_version`은 없어졌다. 콘솔만 쓰면 할 일이 없다.
- **GitHub Packages의 토큰을 비밀 값으로 등록하고, 전용 기능을 없앴다**(JeongJaeSoon/werft#4479). 저장한 토큰은 올릴 때 삭제되고 옮겨지지 않는다. 올린 뒤에 다시 등록할 때까지 사설 npm 패키지와 gem을 받지 못한다. 쓰던 설치는 [업그레이드 안내의 "GitHub Packages 토큰을 비밀 값으로 옮긴 릴리스"](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#github-packages-토큰을-비밀-값으로-옮긴-릴리스)를 따른다. 쓰지 않던 설치는 할 일이 없다.
  - 환경 변수 `GITHUB_PACKAGES_API_URL`, `GITHUB_PACKAGES_NPM_URL`, `GITHUB_PACKAGES_RUBYGEMS_URL`과 `/v1/workspaces/{id}/github-packages` API가 없어졌다. 환경 변수는 적혀 있어도 업그레이드를 멈추지 않는다.
  - 패키지마다 허용하던 목록이 없다. 토큰이 읽을 수 있는 패키지는 모두 받는다.

### 운영자가 꼭 할 일

- **Compose 설치의 DB가 따로 둔 네트워크로 옮겨 간다**(JeongJaeSoon/werft#4480). `default` 네트워크에 직접 붙인 컨테이너는 더는 `postgres`에 닿지 못한다. DB를 읽는 것이면 올린 뒤 `postgres` 네트워크에도 붙인다. 직접 고친 compose 파일을 쓰면 새 `networks`를 옮긴다.
  - 이번에 올리는 동안 `postgres`가 한 번 다시 만들어져 턴이 끊길 수 있다. 도는 턴이 없거나 적을 때 올린다. 데이터와 `127.0.0.1`의 포트는 그대로이고, 되돌릴 수 있다. 할 일은 [업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#db를-따로-둔-네트워크로-옮기는-릴리스)에 있다.
  - Helm chart로 설치한 곳은 할 일이 없다.
- **object store의 주소를 `AWS_ENDPOINT_URL_S3`로만 준 설치는 올리기 전에 그 값을 본다**(JeongJaeSoon/werft#4480). 이제 `AWS_ENDPOINT_URL`과 같은 규칙으로 읽는다. `http://`나 `https://`로 시작하지 않거나 주소 안에 사용자 이름이나 암호가 있으면 API가 시작하지 않는다. bucket 이름은 호스트가 아니라 경로에 붙여 부르므로(path-style), 그렇게 부를 수 있는 저장소여야 한다.
  - 두 변수가 모두 있으면 전처럼 `AWS_ENDPOINT_URL`을 쓴다. `AWS_ENDPOINT_URL`을 쓰는 설치, AWS S3를 주소 없이 쓰는 설치, Helm chart로 설치한 곳은 할 일이 없다.
- **나가는 주소를 좁혀 둔 설치는 올리기 전에 `maven-central.storage-download.googleapis.com:443`을 더한다**(JeongJaeSoon/werft#4479). Maven의 새 버전을 기다리는 날을 공개된 때부터 세면서, 그때를 egress proxy가 이 주소에 묻는다. 닿지 못하면 에이전트가 Maven과 Gradle 패키지를 받지 못하고 그 까닭과 주소를 말한다. 세션은 이 주소에 닿지 못한다. 나가는 주소를 좁히지 않은 설치는 할 일이 없다.
- **자동 모드는 Claude Code의 기본 규칙과 오너가 쓴 허용 규칙만으로 판정한다**(JeongJaeSoon/werft#4463). Werft가 더하는 막는 규칙과 허용 글은 없다. Claude 모델을 쓰는 에이전트가 있으면 올리기 전에 아래를 확인한다.
  - 지킬 브랜치마다 GitHub의 ruleset을 켠다. 강제 push와 삭제를 막고 병합 전에 리뷰를 요구한다. 필요한 승인 수는 1 이상으로 둔다. [기본 브랜치 보호](https://jeongjaesoon.github.io/werft/ko/integrations/github#default-branch-protection)를 따른다.
  - 위키나 이슈, 메시지처럼 다른 사람이 읽는 곳에 쓰는 MCP 도구는 켜지 않거나 그 에이전트에서 차단한다.
  - 기본 규칙이 막는 쪽으로 보는 일은 [권한 문서](https://jeongjaesoon.github.io/werft/ko/agents/permissions#auto-blocks)에 있다.
- **`2027-02-16` `18:00` UTC 전에 이 판으로 올린다. 엔진을 Claude Code `2.1.334`에서 `2.1.358`로 올렸다**(JeongJaeSoon/werft#4466). 그때부터 자동 모드에는 `2.1.345` 이상이 필요하다. 올리지 않으면 도구 호출을 자동으로 판정받지 못해 사람에게 묻거나 거절한다.
  - 앞 판에서 저장한 세션은 그대로 이어진다. 앞 판으로 되돌리면 이 판에서 턴을 끝낸 세션이 `recovery_required`로 멈출 수 있다. Kubernetes에서는 모든 세션이, Compose에서는 GitHub를 켠 에이전트의 세션이 그렇다. 대화와 작업은 없어지지 않고, 이 판으로 다시 올린 뒤 오너가 그 세션에서 **다시 열기**를 누르면 이어진다. [업그레이드 안내의 "엔진을 2.1.358로 올린 릴리스"](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#엔진을-21358로-올린-릴리스)를 본다.
- **올리기 전에 모델 연결에서 Opus 5.6과 Sonnet 5.6을 부를 수 있는지 본다. 별칭 `opus`와 `sonnet`이 가리키는 모델이 5.5에서 5.6으로 바뀐다**(JeongJaeSoon/werft#4466). 부를 수 없으면 그 호출은 실패한다.
  - 모델을 별칭으로 적은 에이전트가 해당한다. LiteLLM 연결에서 그럴 수 있다. **에이전트** 목록의 **모델** 칸에서 찾는다. 5.5를 계속 쓰려면 `claude-opus-5-5`처럼 전체 이름으로 바꾼다.
  - 에이전트가 일을 나눠 맡기는 subagent는 LiteLLM이 아닌 연결에서도 해당한다. 에이전트가 subagent의 모델을 스스로 고를 때 별칭만 쓸 수 있어서, 전체 이름으로 고정할 수 없다. 찾는 법과 예외는 위의 업그레이드 안내에 있다.

### 보안

- **Slack의 창이 보낸 답은 Werft가 바로 그 창에 서명한 것만 받는다**(JeongJaeSoon/werft#4473). 올리기 전에 연 창에서 누르면 다시 열라는 안내가 나온다.
- **에이전트가 자기 채널을 확인한 결과에 비공개 채널이 있으면, 세션 기록에서 그 결과는 지금 그 채널에 있는 사람에게만 보인다**(JeongJaeSoon/werft#4473). 비공개 채널이 여럿이면 모두에 있어야 보인다. API 키로는 보이지 않는다.
- **대화에서 하던 일에 새 부탁을 이어 줄 때, 그 일에는 부탁한 글의 출처만 넘어간다**(JeongJaeSoon/werft#4473). 답하느라 읽은 글의 출처는 넘기지 않는다.
- **패키지 다운로드를 켠 에이전트가 Werft의 도구 버전 목록에 있는 파일도 받는다**(JeongJaeSoon/werft#4469). `nodejs.org`와 GitHub 릴리스의 다른 파일은 받을 수 없고, 목록에 있는 파일도 기다리는 기간(처음 값 7일)이 지난 것만 받는다. Go 미러가 넘겨 주는 파일도 받는다. 패키지 다운로드를 끄면 함께 닫힌다.
- **스킬 본문의 명령 자리는 실행하지 않는다**(JeongJaeSoon/werft#4449). 명령 자리가 있는 스킬은 등록할 때 거절하고 어느 파일의 몇 번째 줄인지 알린다. 명령을 설명하는 보통의 코드 블록은 거절하지 않고, 이미 승인한 스킬은 그대로 쓴다.
- **요청을 승인할 수 있는 사람을 셀 때, 그 사람의 승인이 실제로 받아들여지는지까지 본다**(JeongJaeSoon/werft#4460). 게스트와 다른 조직 사람은 일을 모두 게스트가 부탁했을 때만 세고, 게스트는 워크스페이스가 게스트에게 에이전트를 열어 둔 동안에만 센다. 승인할 사람이 아무도 없으면 기다리지 않고 그렇다고 알리며, 승인해 달라는 알림도 승인할 수 있는 사람에게만 간다.
- **서버 운영자의 명령으로 비밀번호가 만들어지거나 바뀌면 그 계정의 주인에게 알린다**(JeongJaeSoon/werft#4460). Slack DM과 콘솔로 알리고, 감사 기록에는 누구의 비밀번호가 언제 바뀌었는지가 실행자 "서버 운영자"로 남는다. 비밀번호와 링크는 남지 않는다.
- **Slack 게스트와 다른 조직 사람은 에이전트 관리자나 팀 멤버여도 접속 기록과 접속 요청을 볼 수 없다**(JeongJaeSoon/werft#4480). 화면에는 볼 수 없는 까닭과 물어볼 사람이 나온다. 워크스페이스 오너는 Slack 계정이 게스트여도 두 화면을 보고 요청을 결정한다.
  - API에서는 `GET /v1/agents/{id}/egress-log`, `/egress-accesses`, `/egress-denials`, `/egress-requests`(내려받기 포함), `/egress-allow-requests`와 `GET /v1/sessions/{id}/egress-accesses`, `/egress-denials`가 이들에게 403으로 답한다.
- **볼 수 없는 채널의 번호는 답에 넣지 않는다**(JeongJaeSoon/werft#4443). 그런 채널의 번호를 넣어 부르면 그 채널이 쓰이는지와 상관없이 같은 답이 온다.
- **권한을 잃은 사람이 시킨 배경 작업은 바로 멈춘다**(JeongJaeSoon/werft#4457). 다른 사람이 시킨 턴과 배경 작업은 끝까지 간다. 권한을 되찾으면 다시 일을 시킬 수 있다.
- **감사 기록은 볼 수 없는 에이전트의 번호도 내보내지 않는다**(JeongJaeSoon/werft#4447). 그 에이전트가 한 일의 줄에는 "볼 수 없는 에이전트"라는 표시만 있고, 그 번호로 걸러도 나오지 않는다. 목록, 수, 내보낸 파일이 같다. API에서는 `actor.agent_id`가 `null`이고 `actor.agent_hidden`이 `true`다.
- **Go 모듈의 기다리는 기간을 공개 미러(`proxy.golang.org`)가 그 버전을 처음 받은 때부터 센다**(JeongJaeSoon/werft#4452). 그때를 확인하지 못하면 기다리는 버전으로 다루고 에이전트에게 까닭을 알린다.
  - 기본 브랜치의 `go.sum`에 든 버전은 전과 같이 기다리지 않는다.

### 그 밖

- **엔진이 바뀐 이 판으로 올려도, 릴리스의 호환 시험이 확인한 앞 판의 세션은 멈추지 않고 이어진다**(JeongJaeSoon/werft#4496). 릴리스는 이어 갈 수 있는 앞 엔진의 목록이 worker 값, chart, manifest에 모두 있을 때만 나간다.
- **LocalStack을 쓰는 Compose 설치를 올린 직후에도 첫 메시지가 멈추지 않고 이어진다**(JeongJaeSoon/werft#4489). LocalStack을 다시 만들어야 하는 `upgrade`는 이제 앱, worker, 대화 런타임, egress proxy를 모두 내린 뒤에 파일을 옮기고, 그다음 함께 띄운다. 번들로 설치한 곳을 checkout에서 처음 올릴 때가 그렇다.
  - worker 이미지가 같아도 이때는 돌던 턴이 끊길 수 있으니, 도는 턴이 없거나 적을 때 올린다. LocalStack을 그대로 두는 `upgrade`와 AWS S3 설치는 전과 같다.
  - 앞선 판으로 되돌릴 때는 먼저 이 판의 checkout에서 `scripts/test-ops.sh backup --stop --before-rollback`을 실행한다. 순서는 [되돌리기](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#되돌리기)에 있다.
- **worker 이미지의 runtime 값을 넘기지 않은 설치에서도 Claude Code `2.1.334`가 저장한 세션이 `2.1.358`로 이어진다**(JeongJaeSoon/werft#4477). `WORKER_IMAGE_RUNTIME`이나 `WORKER_IMAGES`를 넘긴 설치는 달라지지 않는다.
  - 이미 저장한 작업 공간을 열지 못해 멈춘 세션은 올린 뒤 오너가 세션 화면에서 **다시 열기**를 누르면 이어진다. 저장한 내용과 기다리던 메시지는 그대로 있다.
- **새로 설치한 Slack 앱은 Slack의 이벤트를 하나라도 받으면 바로 "Slack 확인됨"이 되어 홈 채널을 고를 수 있다**(JeongJaeSoon/werft#4478). 사람의 정보가 바뀌었다는 이벤트도 센다. 서명이 맞지 않는 요청으로는 바뀌지 않는다.
  - 확인 대기가 이어질 때의 안내는 Slack에서 그 앱을 열어 보라는 것부터 말한다. Slack 앱 설정의 Verify는 그 설정을 열 수 있는 사람이 누르는 것이라고 알린다.
- **1:1에서 한 말과 에이전트를 직접 멘션한 말은 답이나 눈에 보이는 표시를 받는다**(JeongJaeSoon/werft#4478). "고마워"처럼 답이 필요 없는 말에는 새 글을 올리지 않고, Slack에서는 그 글에 ✅를 붙이고 웹에서는 답하지 않기로 했다고 보인다.
  - 에이전트가 이유를 대지 않고 답하지 않거나, 답을 써 놓고 보내지 않으면 한 번 더 정하게 한다. 그래도 답이 없으면 전부터 있던 안내로 답하지 못했다고 알린다. 보내지 않은 글은 올리지 않는다.
  - 멘션 없이 오간 글에는 지금처럼 조용히 있는다.
  - 서버와 worker의 판이 다른 동안에는 다시 정하게 하지 않는다. 답하지 않은 턴은 전처럼 끝나고, 새 서버는 ✅를 붙인다.
- **모델을 `opus`, `sonnet`, `haiku`, `fable`로 적은 에이전트도 Slack 채널과 1:1 대화, 웹에서 답한다**(JeongJaeSoon/werft#4471). 예산과 단가 화면은 실제로 부르는 모델의 가격을 보인다.
- **모델의 과금과 단가는 실제로 부르는 모델의 이름으로 정한다**(JeongJaeSoon/werft#4471). `opus`나 `[1m]`이 붙은 이름처럼 다른 모델을 부르는 이름에 새로 정하면, 어느 이름에 정할지 알려 주며 거절한다. 설정 문서가 그런 이름에 정한 값은 빼고 가져오며 그 사실을 알린다. 모델별 비용 화면은 그런 이름이 지금 부르는 모델과, 그 이름에 남아 있어 쓰이지 않는 값을 보인다.
- **모델에 정한 과금은 연결의 기본과 같은 값이어도 그대로 남는다**(JeongJaeSoon/werft#4471).
- **Kubernetes에서 worker가 자기 Pod의 ServiceAccount token으로도 Werft에 등록할 수 있다**(JeongJaeSoon/werft#4482). token은 Werft에 등록하는 데만 쓸 수 있다. chart가 API Pod에 그 Pod의 ServiceAccount token을 늘 마운트하고, 필요한 설정도 chart가 넣으므로 할 일은 없다. 이 token에는 Kubernetes 권한을 주지 않는다. 단일 서버 설치는 그대로다.
- **세션을 공유할 때 사람과 팀마다 이어서 대화할지 보기만 할지 고른다**(JeongJaeSoon/werft#4482). 고르지 않으면 **이어서 대화**다. 지금 공유받은 사람과 팀은 모두 **이어서 대화**로 남고, 올릴 때 할 일은 없다. API에서는 `setSessionShare`의 `view_only_user_ids`와 `view_only_team_ids`다.
  - 앞 릴리스로 되돌리면 **보기만**으로 공유받은 사람도 메시지를 보내고 멈추고 종료할 수 있다. 그러면 안 되는 사람은 되돌리기 전에 공유에서 뺀다.
- **API가 크기를 적지 않고 나눠 보낸 본문도 정한 크기까지만 읽고 413으로 답한다**(JeongJaeSoon/werft#4480). 413으로 답한 연결은 바로 닫는다. 전에는 본문을 끝까지 받은 뒤 답했다.
  - API 문서의 오류 설명은 이제 `Idempotency-Key`와 `expected_revision`을 받는 주소에서만 그 이름을 적는다.
- **"안 쓰는 세션 삭제"를 끄거나 기간을 늘리면, 새 설정으로는 삭제할 때가 아닌 세션의 삭제 예정이 풀린다**(JeongJaeSoon/werft#4480). 전에는 이미 삭제 예정인 세션은 그대로 삭제했다. 저장한 뒤 한 시간 안에 풀리고, 쓰지 않은 날은 그때부터 다시 센다. 이미 삭제가 시작된 세션은 되살릴 수 없다. 사람이 삭제한 대화는 그대로 삭제한다.
- **감사 기록은 거절한 읽기(`GET`)도 한 시간에 한 줄로 묶어 횟수를 센다**(JeongJaeSoon/werft#4480). 같은 사람이 같은 길(로그인이나 같은 API key)로 같은 대상을 읽다가 같은 까닭으로 거절된 것만 묶는다. 줄에는 처음과 마지막 시각, 횟수가 남는다. 거절한 쓰기는 전처럼 한 번에 한 줄이다.
- **감사 기록의 목록과 내보낸 파일에서 실패한 명령의 `reason_code`가 오류 코드를 보인다**(JeongJaeSoon/werft#4480). `GET /v1/receipts/{id}`의 `error.code`와 같은 값이다. 전에는 `null`이었다. 콘솔의 줄에는 **오류 코드**로 나온다.
- **Slack 앱을 만든 Slack 워크스페이스와 지금 토큰의 Slack 워크스페이스가 다르면 콘솔이 알려 준다**(JeongJaeSoon/werft#4473). 이미 설치한 앱은 그대로 답한다. 설치는 Slack으로 가기 전에 멈추고 할 일을 보여 준다. 올리기 전에 만든 앱은 어디에서 만들었는지 알 수 없어 나오지 않는다. 할 일은 [문서](https://jeongjaesoon.github.io/werft/ko/integrations/slack/#token-team)에 있다.
- **기억 파일에 비밀 값처럼 보이는 줄이 있다는 알림이, Slack 계정을 연결하지 않은 사람과 Werft 알림 앱이 없는 설치에도 수신함의 알림 탭에 나온다**(JeongJaeSoon/werft#4473). DM을 받던 사람은 그대로 받는다.
- **쉬던 연결을 Slack이 닫는 순간에 보낸 글도 빠지지 않는다**(JeongJaeSoon/werft#4473). 글과 창은 이제 저마다 새 연결로 나간다.
- **Slack 멘션에 답한 턴의 트레이스에 그 멘션을 처리한 span이 링크로 붙는다**(JeongJaeSoon/werft#4473). 모니터링 연동을 켠 설치에서만 보내고, 대화의 글이나 이름은 싣지 않는다.
- **Slack이 느려 창을 열 수 있는 3초를 넘기면 다시 눌러 달라고 알린다**(JeongJaeSoon/werft#4473).
- **하위 에이전트가 승인을 기다리는 동안 세션이 일시 정지되거나 worker가 사라져도 이어 간다**(JeongJaeSoon/werft#4482). 답하면 새 worker에서 그 하위 에이전트가 하던 데서 이어 가고, 허용한 호출은 한 번만 실행된다. 전에는 하위 에이전트의 요청이 있으면 일시 정지하지 못했다. 허용한 일이 실행되지 않은 채 작업이 끝나면 대화와 스레드에 알린다.
- **에이전트가 마지막 답을 낸 뒤 worker가 사라지거나 저장이 끊겼으면, 같은 요청을 다시 돌리지 않고 그 답을 보인다**(JeongJaeSoon/werft#4482). Slack, 웹, 루틴이 모두 "답은 나왔지만 작업 기록을 저장하지 못했습니다"라고 알리고, 바뀐 파일은 남지 않았을 수 있다고 말한다. 전에는 답이 이미 나왔어도 처음부터 다시 돌거나, Slack에는 답 없이 끊겼다는 글만 올라왔다. 다시 시키려면 **처음부터 다시 하기**를 누른다. 루틴은 이런 회차를 실패로 세지 않고, 다른 에이전트가 맡긴 일이면 맡긴 쪽도 답과 이 사실을 함께 받는다. API에는 `answer_not_saved`로 온다.
- **저장하지 못한 기억 파일의 이름은 사람의 메시지가 아니라 맥락으로 에이전트에게 간다**(JeongJaeSoon/werft#4482). 사람에게 가는 알림은 그대로다.
- **모델 서비스의 안전 정책이 답을 막으면 그렇다고 말하고, 같은 부탁을 다시 보내지 않는다**(JeongJaeSoon/werft#4482). Slack, 웹의 개인 대화, 콘솔의 대화 기록이 모두 그 까닭을 보인다. 전에는 알 수 없는 오류로 보고 몇 번 더 시도했다.
- **한 턴이 사람에게 아주 많은 것을 물은 채 멈춰도, 첫 답부터 받는다**(JeongJaeSoon/werft#4482). 이어 가는 턴에는 사람이 한 답을 먼저 모두 적고, 답하지 않은 물음은 자리가 모자라면 개수만 적는다.
- **worker가 살아 있는 세션의 기록은 보관소로 옮기지 않는다**(JeongJaeSoon/werft#4482). 쉬던 worker가 다음 메시지를 받았을 때 기록이 어긋나 멈추지 않는다.
- **서버가 막 켜진 때 온 요청을 모델 연결이 없다며 거절하지 않는다**(JeongJaeSoon/werft#4482). 세션을 시작하거나 에이전트를 저장하면 연결 목록을 읽을 때까지 잠시 기다리고, 그래도 읽지 못했으면 잠시 뒤 다시 하라고 답한다(503, `Retry-After`).
- **단일 서버의 worker 컨테이너는 정한 메모리를 넘겨 swap을 쓰지 않고, 프로세스 하나가 여는 파일은 65,536개까지다**(JeongJaeSoon/werft#4482). 이미 떠 있는 컨테이너는 그대로 두고 새로 뜨는 것부터 그렇다. swap에 기대어 돌던 일이 있으면 worker의 메모리를 늘린다. Docker에는 이미 요구하던 Docker 28의 API(1.48)로 말하고, 다른 판으로 말하게 하려면 `DOCKER_API_VERSION`을 적는다.
- **마지막 작업을 저장하지 못해 멈춰 있던 일시 정지와 닫기가, 저장이 다시 되면 스스로 끝난다**(JeongJaeSoon/werft#4482). 전에는 저장 공간이 돌아와도 사람이 다시 이어 가거나 강제로 끝낼 때까지 worker를 쥐고 있었다. 60초가 넘게 저장하지 못하면 세션 화면이 그렇다고 말하고, 바로 끝낼 수 있는 사람에게는 그 방법과 그때 남지 않는 것을 알린다.
- **API 서버의 임시 폴더가 가득 차면 로그와 지표(`local_disk_full_total`)가 그렇다고 말한다**(JeongJaeSoon/werft#4482). 전에는 객체 저장소의 문제처럼 보였다. worker는 저장을 점점 드물게, 길어도 5초마다 다시 시도한다.
- **채널이나 세션 하나를 긴급 정지하면 멈춘 채 답을 기다리던 승인과 질문도 취소한다**(JeongJaeSoon/werft#4482). 문서가 말하던 대로이고, 에이전트나 워크스페이스의 긴급 정지와 같다.
- **채널의 긴급 정지를 푸는 화면은 거기에 보이던 정지만 푼다**(JeongJaeSoon/werft#4482). 그사이 누가 풀고 다시 멈췄으면 풀지 않고 그렇다고 알린다. API는 `PATCH /v1/agents/{id}/slack-bindings`에 `emergency_stopped_at`을 넣는다.
- **자격을 읽을 수 없는 연결의 세션이 worker를 한 번만 더 띄워 보고 까닭을 남기고 멈춘다**(JeongJaeSoon/werft#4482). 연결이나 모델을 쓸 수 없다고 말하고, 그동안 자리를 오래 쥐지 않는다. 뜬 worker에 어느 서버도 세션을 주지 못했을 때만 그렇고, worker가 다른 까닭으로 뜨지 못하면 멈추지 않고 다시 띄운다.
- **관리의 현황이 기다리는 세션마다 따로 묻지 않는다**(JeongJaeSoon/werft#4482). "가장 오래" 기다린 시간을 세션 목록의 `input_wait.since`에서 읽어, 기다리는 세션이 늘어도 요청 수가 그대로다. 옛 서버에서는 그 시간이 보이지 않는다.
- **잃은 checkpoint를 포기하는 명령은 bucket의 이름을 적어야 포기한다**(JeongJaeSoon/werft#4482). `forget-lost-checkpoints`는 보고 있는 bucket의 이름과 포기할 세션의 수를 먼저 보인다. `--bucket <이름>`이 그 이름과 같을 때만 포기하고, 이름이 없거나 다르면 아무것도 바꾸지 않는다. `scripts/local.sh`와 Kubernetes가 같다.
- **worker의 홈 폴더가 가득 찬 뒤에 보낸 메시지가 실행되지 못하고 끊기지 않는다**(JeongJaeSoon/werft#4482). 홈 폴더를 채운 턴이 끝나면 저장하고 worker를 바꾼다. 다음 메시지는 작업 폴더를 그대로 가진 새 worker가 빈 홈 폴더에서 받는다. 전에는 정리해 달라는 그 메시지가 시작하자마자 끊겼다.
- **끝나지 않는 엔진을 강제로 끝낼 때, 그 엔진이 띄운 프로세스도 함께 끝낸다**(JeongJaeSoon/werft#4482).
- **기본 성과 종류의 이름이 화면의 언어로 보인다**(JeongJaeSoon/werft#4471).
- **세션의 판정 횟수는 사용량 화면처럼 AI가 판정한 것만 센다**(JeongJaeSoon/werft#4471). 바로 인정한 것은 세지 않는다. `GET /v1/sessions/{id}/achievements`의 `judgment_count`도 같다.
- **규칙이 쓰는 성과 종류를 보관하려고 하면 그 규칙을 먼저 멈추라고 알려 준다**(JeongJaeSoon/werft#4471).
- **월 예산이 호출 한 번의 최대 금액보다 크지 않으면 에이전트의 예산 화면이 알려 준다**(JeongJaeSoon/werft#4471). 저장은 막지 않는다. `GET /v1/agents/{id}/budget-limit`에 `turn_call_usd`가 더해졌다.
- **실행 설정의 일본어 글이 `worker`를 "ワーカー"로 적는다**(JeongJaeSoon/werft#4471).
- **한 세션의 worker가 서버를 부르는 속도를 정했다**(JeongJaeSoon/werft#4471). 10초에 3,000번으로, 가장 바쁜 세션의 열 배가 넘는다. 넘은 호출은 사라지지 않고 조금 뒤에 다시 간다.
- **워크스페이스의 GitHub 권한을 저장할 때 `merge`를 빼면 저장된 값이 남는다**(JeongJaeSoon/werft#4479). 전에는 꺼졌다. 끄려면 `false`를 보낸다.
- **저장소의 기본 브랜치를 GitHub에 있는 브랜치로만 바꿀 수 있다**(JeongJaeSoon/werft#4479). GitHub가 답하지 않으면 저장하지 않고 까닭을 말한다.
- **GitHub App을 따로 쓰는 저장소의 키를 콘솔에서 바꾼다**(JeongJaeSoon/werft#4479). GitHub 화면에 그런 저장소가 나온다.
- **에이전트가 pull request 설명의 한 부분만 고치면 나머지는 그대로 남는다**(JeongJaeSoon/werft#4479). 그 부분이 어디까지인지 가릴 수 없으면 고치지 않고 까닭을 말한다.
- **GitHub 화면의 "켠 에이전트" 수가 사용 종료한 에이전트를 세지 않는다**(JeongJaeSoon/werft#4479). 잠시 멈춘 에이전트는 센다.
- **같은 이름으로 다시 만든 GitHub 저장소는 등록한 저장소로 보지 않는다**(JeongJaeSoon/werft#4479). 그 저장소의 일은 까닭을 말하고 멈춘다. 에이전트의 GitHub 설정에서 새 저장소를 켜고 바꿔 쓰기를 누르면 쓸 수 있다. GitHub App을 따로 쓰는 저장소는 새 항목으로 다시 등록한다.
- **등록한 저장소의 이름이 GitHub에서 바뀌면 에이전트의 GitHub 설정이 알린다**(JeongJaeSoon/werft#4479). 지금 이름으로 바꾸기를 누르면 바뀐다. 두 저장소가 이름을 서로 바꿨어도 된다.
- **이제 쓰지 않는 서버 시작 경고를 지운다**(JeongJaeSoon/werft#4479). 할 일은 없다.
- **답을 기다리는 턴은 셸이 남긴 배경 프로세스가 있어도 저장하고 일시 정지한다**(JeongJaeSoon/werft#4482). 그 프로세스를 멈추고 저장하며, 이어서 일할 때 에이전트에게 알린다.
- **일시 정지나 worker 교체로 끊긴 턴을 중단하면, 스스로 이어 가는 일도 멈춘다**(JeongJaeSoon/werft#4482). 이어 갈 차례를 기다리고 있으면 취소하고, 이미 이어 가고 있으면 그 턴을 중단한다.
- **허용 요청을 거절하거나 작업을 멈춘 뒤에 "턴이 실패했습니다"가 나오지 않는다**(JeongJaeSoon/werft#4459). 배경 작업이 함께 멈추면 대화 화면에 그 줄이 뒤따라 나오는 일이 있었다. 이제 배경 작업이 멈췄다고만 한 번 말한다. 모델 호출이 정말 실패한 턴은 전처럼 실패로 보인다. 지난 대화도 같다.
- **"1분마다 알려 줘"처럼 간격을 정해 부탁하면 그때마다 새 글로 알린다**(JeongJaeSoon/werft#4457). 중간에 알리지 못했으면 마지막 답이 알렸다고 하지 않는다. 간격을 정하지 않은 부탁은 전처럼 진행 글 하나를 고치고 끝날 때만 새 글을 올린다.
- **1:1 대화에서 "내일 다시 알려 줘"라고 하면 에이전트가 직접 예약하고 그때 그 대화에서 알려 준다**(JeongJaeSoon/werft#4459). Slack과 웹이 같다. 전에는 Slack의 작업 탭에서 만드는 법을 답했다. 시각을 말하지 않으면 에이전트가 정해 답에 적고, 다시 말하면 바꾸거나 취소한다. 추적 중인 작업에서도 끈다.
  - "매일"처럼 되풀이하는 일은 전처럼 작업 탭에서 만드는 법을 답한다.
- **질문의 답이나 승인을 기다리는 세션도 일시 정지하면 바로 멈춘다**(JeongJaeSoon/werft#4459). 전에는 답이 오거나 기한이 지날 때까지 멈추지 않았다. 멈춘 동안 그 질문과 승인에는 답할 수 없고, 다시 시작하면 같은 질문과 승인이 답을 다시 기다린다. 멈추기 전에 한 답은 다시 시작한 뒤에 쓰인다. 하던 일을 저장할 수 없을 때는 전처럼 답이 오거나 기한이 지난 뒤에 멈춘다.
  - API로 답하면 멈춘 동안 `409 SESSION_PAUSED`가 온다. 전에는 답을 받아 두었다.
  - 답하지 않은 요청이 있는 세션을 `resume`하면 `409 PENDING_REQUESTS_OPEN` 대신 접수되고, 세션은 `pause_reason: awaiting_input`으로 답을 기다린다.
- **채널에서 "그만해"라고 하면 다른 스레드에서 도는 작업도 이름으로 묻고 멈춘다**(JeongJaeSoon/werft#4459). 같은 채널의 다른 스레드에서 시작한 작업이 있으면 어느 작업인지 묻고, 맞다고 답한 뒤에 멈춘다. 전에는 멈출 작업이 없다고 답했다. 말한 사람이 볼 수 없는 작업은 있다는 것도 말하지 않는다.
- **되풀이하는 일을 부탁하면 에이전트가 실제로 되는 길만 안내한다**(JeongJaeSoon/werft#4459). Slack에 연결하지 않은 에이전트는 Slack의 작업 탭을 말하지 않는다. 비서가 켜져 있으면 비서에게 보낼 글을 주고, 꺼져 있으면 Slack에 연결해야 한다고 답한다. 안내는 부탁한 말의 언어로 나오고, 붙여 넣을 글이 늘 그 답 안에 있다.
- **에이전트가 말하는 시각은 부탁한 사람의 시간대로 나온다**(JeongJaeSoon/werft#4459). 작업의 상태를 물으면 UTC로 답하는 일이 있었다. 다시 알림을 예약한 답도 "내일 오전 9시에 알려 드릴게요"처럼 한 줄이다.
- **확인하지 못해 Slack에 올리지 않은 파일의 까닭을 나눠 말한다**(JeongJaeSoon/werft#4459). 암호가 걸린 것, 너무 큰 것, 확인할 수 없는 형식을 따로 말한다. API의 `unsent_files`에는 `unchecked_why`(`locked`, `too_large`, `form`)가 더해졌다.
- **추적 중인 작업에서 내 비서가 건 확인이 비서의 이름으로 보인다**(JeongJaeSoon/werft#4459). 루틴 화면의 보고 채널도 채널 번호 대신 이름으로 보이고, 이름을 알 수 없으면 "Slack 채널"이라고만 나온다.
- **대화의 코드 블록에 적힌 글이 줄을 접어 끝까지 보인다**(JeongJaeSoon/werft#4459). 프로그램 코드와 칸을 맞춘 글은 전처럼 옆으로 넘겨 본다.
- **웹의 작업 세션에서 루틴을 부탁하면 루틴 카드와 단추가 그 답 아래에 보인다**(JeongJaeSoon/werft#4459). 전에는 에이전트가 카드를 띄웠다고 답해도 세션 화면에 카드가 없어 루틴을 만들 수 없었다. 그때 띄운 카드도 이제 보이고 그대로 누를 수 있다. 웹의 1:1 대화와 Slack의 카드는 전부터 보였고 달라지지 않는다.
- **설정 줄의 모양과 높이가 모든 설정 화면에서 같다**(JeongJaeSoon/werft#4461). 휴대폰에서는 줄에 이름과 지금 값만 보이고, 줄을 누르면 설명과 고치는 칸이 창으로 열린다. 켜고 끄기와 고르기는 누르는 대로 저장되고, 값을 적는 것은 [저장]을 눌러야 저장된다.
  - 줄에 다 들어가지 않는 설명은 [자세히]로 읽는다. 바꿀 수 없는 줄에는 자물쇠가 보이고, 까닭은 PC에서는 설명의 맨 앞에, 휴대폰에서는 창에 나온다.
  - 에이전트의 월 예산은 줄의 [변경]을 눌러 창에서 바꾼다.
  - 팀에 관리 채널이 없으면 주황 점과 "정하지 않음"이 보인다.
- **세션 제목을 모델이 지을지 콘솔에서 고른다**(JeongJaeSoon/werft#4479). 세션 규칙의 비용에 스위치가 생겼다. 전에 환경 변수 `SESSION_TITLE_EGRESS_URL`을 비워 꺼 둔 설치는 올린 뒤에도 꺼져 있고, 켜려면 스위치를 누른다.
- **GitHub App의 알림을 콘솔에서 한 번에 받게 한다**(JeongJaeSoon/werft#4479). GitHub 화면의 [바로 받기]가 새 webhook secret을 만들어 GitHub와 Werft에 함께 저장한다. 알림 받는 주소를 저장해 둔 App에만 나오고, 여러 설치가 함께 쓰는 App은 전처럼 손으로 넣는다.
- **없어진 기록 옮기기 설정 이름 둘을 API에 보내면 새 이름을 알려 준다**(JeongJaeSoon/werft#4475). `session_archive_after_days`와 `session_archive_dry_run`의 `400`이 `session_archiving`을 말한다.
- **`v0.6.21`보다 앞선 서버를 위한 코드를 콘솔에서 지웠다**(JeongJaeSoon/werft#4475). 올리는 동안 열어 둔 콘솔은 올린 뒤 새로 고친다. `v0.8.0`까지 되돌릴 수 있다.
- **에이전트가 연결한 저장소마다 그 저장소의 지침과 스킬을 따른다**(JeongJaeSoon/werft#4469). 저장소 맨 위의 `AGENTS.md`(없으면 `CLAUDE.md`)와 `.claude/skills`, `.agents/skills`의 스킬을 등록이나 승인 없이 읽는다. 세션 중에 연결한 저장소는 연결한 그 턴부터 따르고, 저장소가 여럿이면 저마다 자기 저장소의 일에만 쓴다.
  - 저장소의 글로 권한이 넓어지지 않는다. 스킬 머리말의 도구 허용, hook, 저장소의 설정 파일과 `.mcp.json`은 쓰지 않는다.
  - 지침 파일이 256 KiB를 넘어도 이제 세션이 시작된다. 그 파일은 읽지 않고, 에이전트가 빠진 것을 안다.
- **세션의 명령이 저장소에 적힌 도구 버전으로 돈다**(JeongJaeSoon/werft#4469). `mise.toml`, `.tool-versions`, `.nvmrc` 같은 파일, `package.json`의 `packageManager`, `.werft/config.yaml`의 `tools`를 읽어 Node.js, Python, Ruby, Bun, Deno, pnpm, yarn, uv와 자주 쓰는 명령줄 도구를 맞춘다. 받지 못하면 이미지에 든 버전으로 돌고 까닭을 대화에 남긴다. 맞추는 것과 맞추지 않는 것은 [문서](https://jeongjaesoon.github.io/werft/ko/sessions/repository-config#tool-versions)에 있다.
  - `.werft/config.yaml`의 `tools`를 이미 적어 둔 저장소도 이번 판부터 그 버전으로 돈다.
  - worker 이미지에 ripgrep이 들어 있다. 이미지가 커져(압축한 크기로 약 90 MB) 처음 받는 시간이 그만큼 는다.
  - 바깥으로 나가는 주소를 좁힌 설치는 [올리는 법](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose)에서 열 주소를 확인한다.
- **Kubernetes의 설치 확인이 노드의 IPv6 주소로도 `10250`과 `22` 포트를 시험한다**(JeongJaeSoon/werft#4456). 로그에 `over IPv6`가 든 `node port` 줄이 더해진다. 이 줄은 판정을 바꾸지 않고 설치와 업그레이드를 막지 않는다. `WARNING`이면 문서의 [노드 포트 줄 읽기](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes/#node-ports)를 따른다.
- **대화 숨기기와 삭제를 한 가지 규칙으로 맞춘다**(JeongJaeSoon/werft#4474). 대화는 보임, 숨김, 삭제 예정, 삭제됨 가운데 하나다. 삭제하는 창은 취소할 수 있는 마지막 시각을 먼저 말한다.
  - 이미 그 상태인 대화를 내가 다시 누르면 그대로 끝난다. 다른 사람이 먼저 했으면 지금 상태를 알린다.
  - 7일이 지나면 하루 안에 대화의 글, 세션, 파일을 함께 지운다. 앞선 릴리스에서 삭제한 대화도 같은 규칙을 따르고, 하루 한 번 도는 작업이 지운 수를 로그에 남긴다.
  - 1:1 대화의 이어받은 스레드에서는, 삭제한 스레드에서 넘어온 파일을 작업 폴더에 복사해 둔 것도 그대로면 지운다. 고친 파일은 남는다.
- **오래 쓰지 않은 세션을 미리 알리지 않고, 정한 날이 되면 삭제 예정으로 바꾸며 알린다**(JeongJaeSoon/werft#4474). 7일은 알린 때부터 센다. 그 스레드에 글을 쓰거나 **숨긴 대화**에서 **삭제 취소**를 누르면 취소되고, 계속 남겨 두려면 7일 안에 대화를 숨긴다. 기능은 전과 같이 기본이 꺼짐이다.
  - 설정을 저장하는 창에 곧바로 삭제 예정이 될 세션의 수가 나온다.
  - 알림을 볼 사람이 없는 세션은 삭제 예정이 되지 않고 그대로 남는다. 비활성화된 사람은 세지 않는다. 스레드에 알리지 못했으면 **숨긴 대화**에서 취소할 사람이 있을 때만 삭제한다.
  - 사라진 세션을 보던 "안 쓰는 세션" 화면은 **숨긴 대화**로 합쳐진다. 옛 주소는 그곳으로 간다.
- **백업에서 복원하면 삭제 예정인 것이 모두 그날부터 7일을 새로 센다**(JeongJaeSoon/werft#4474). 전에는 예약이 풀렸다. 프라이머리 오너에게 알린다. `restart-cleanup-days.ts`도 같다. 출력의 `sessions_told`와 `sessions_hidden`은 `unused_sessions`로 바뀐다.
- **정리 작업의 로그 칸이 바뀐다**(JeongJaeSoon/werft#4474). 이 칸으로 알림이나 대시보드를 만들었으면 바꾼다.
  - reconciler의 `Inactive session cleanup applied`에서 `notified_count`는 `booked_count`가 되고, `deleted_count`와 `deferred_count`는 없어진다.
  - reconciler의 `Task time rules applied`에서 `dormant_count`와 `held_count`가 없어진다.
  - 대화를 삭제한 수는 reconciler의 `Hidden conversations deleted` 대신 session-purge의 `Session purge completed`에 `conversations_deleted_count`, `conversations_waiting_count`, `conversations_failed_count`로 나온다.
- **자동 모드에 알릴 자리가 모자라면 비공개 저장소의 이름이 허용 규칙보다 먼저 빠진다**(JeongJaeSoon/werft#4463). 세션의 저장소는 마지막까지 남고, 빠진 저장소는 공개 저장소로 본다. 빠진 수는 worker 로그의 `worker.private_repositories.left_out`에 남는다.
- **긴 일의 단계 목록이 전보다 제때 바뀌고, 모두 마친 일은 `모두 끝냄`으로 끝나는 때가 많아진다**(JeongJaeSoon/werft#4448). 올릴 때 할 일은 없고 되돌릴 수 있다. 에이전트는 단계를 마칠 때와 답하기 바로 전에 진행 글을 고치라는 안내를 받고, 일이 30초 넘게 이어지면 지금 보이는 단계가 끝났는지 다시 안내받는다. Slack의 진행 글과 웹의 1:1 대화에 함께 적용된다.
  - 에이전트가 끝으로 적지 않은 단계를 Werft가 끝난 것으로 바꾸지는 않는다. 그런 단계가 있으면 전처럼 개수 없이 `끝난 단계`라고 나온다.
  - Sonnet 5.6으로 긴 일 열 가지를 시켜 보았을 때, 목록이 나온 뒤에 끝난 단계 가운데 제때 바뀐 것은 58%에서 79%가 되었다. 긴 일의 모델 비용은 14% 많았고, 시험한 횟수가 적어 우연인지는 가르지 못했다.
- **큰 저장소를 쓰는 세션이 더 빨리 이어진다**(JeongJaeSoon/werft#4482). GitHub이 알려 주는 크기가 200 MB 이상인 저장소는 새 세션처럼 이어 가는 세션도 커밋 목록과 지금 파일만 받고 시작한다. 옛 파일의 내용은 명령이 읽을 때 받고, 받지 못하면 그 명령이 실패하며 까닭을 출력한다.
- **오너가 자동 모드 허용 규칙을 쓴다**(JeongJaeSoon/werft#4449). 워크스페이스 설정의 **일반**에 쓰면 모든 에이전트에, 에이전트의 **모델과 지침**에 쓰면 그 에이전트에만 적용된다. 자동 모드는 규칙에 적은 작업을 허용된 것으로 보고 판단하므로 대상을 좁게 적는다.
  - 규칙은 쓴 그대로 전해지고, 저장하거나 삭제하면 돌고 있는 세션에도 다음 요청부터 적용된다. 규칙 하나는 1,024자, 워크스페이스와 에이전트마다 50개와 모두 더해 2,000자까지다.
  - Docker의 작업 폴더나 HOME을 긴 경로로 바꾼 설치에서는 가득 쓴 규칙이 다 들어가지 않을 수 있다. 들어가지 않은 규칙은 적용되지 않고, worker 로그의 `worker.allow_rules.left_out`에 그 수(`left_out`)가 남는다.
  - 자동 모드보다 먼저 거절하거나 묻는 호출, 끈 도구, push의 비밀 값 검사, 허용 주소, 예산은 규칙으로 바뀌지 않는다.
  - 오너만 바꾸고, 바꾼 일은 감사 기록과 그 에이전트의 변경 이력에 남는다.
  - 올리기 전부터 돌던 worker는 규칙을 묻지 않는다. 그 worker가 끝나고 새로 뜬 worker부터 적용된다.
- **에이전트의 push를 사람이 승인하던 옛 판의 기록 가운데 영수증이 없던 것에 영수증을 만든다**(JeongJaeSoon/werft#4474). 보내기 전에 끝난 push와, push는 됐지만 열리지 않은 풀 리퀘스트다. 누가 부탁했는지, 저장소와 브랜치, 끝난 때와 까닭의 코드만 적고 글은 적지 않는다. 감사 기록을 내보내고 있으면 함께 나간다. 할 일은 없고 앞 판으로 되돌릴 수 있다.
- **콘솔 왼쪽 메뉴의 업무와 관리 탭이 없어지고 메뉴가 하나가 됐다**(JeongJaeSoon/werft#4437). 화면의 주소는 그대로이고 권한도 달라지지 않는다. 에이전트 목록은 `/agents` 하나이며, 예전 대화 목록의 주소 `/dm`은 그리로 넘어간다. 에이전트 하나와의 대화 주소는 그대로 열린다.
  - 멤버, 팀, 패키지 보안은 워크스페이스 설정 안으로 옮겼다. 언어, 테마, 연동 계정, 개인 API 키는 내 계정에서만 고른다.
  - 에이전트 목록에서 팀으로 고르는 칸과 예산으로 고르는 칸이 없어졌다. 비서의 줄도 목록에서 빠져, [전체]의 수와 비용의 합계는 에이전트만 센다. 비서는 메뉴의 [내 비서]에서 연다.
  - 휴대폰에서는 모든 화면의 제목 줄, 탭, 목록 줄이 같은 자리와 높이에 선다.
  - 넓은 화면에서 오른쪽에 서는 것(스레드, 세션의 결과물, 고른 줄의 자세히)이 모든 화면에서 같은 줄에서 시작하고, 글자 크기는 다섯 가지, 간격은 4px 단위로 맞췄다.
  - 표의 줄을 펼친 내용에는 마우스를 올려도 배경색이 들어가지 않고, 표의 빈 곳을 눌러도 표 전체가 초점을 받지 않는다. 키보드로는 전처럼 표에 멈춘다.
  - 1:1 대화의 [세션 자세히]는 [자세히]로 줄었고, "나만" 표시는 이름 아래로 내려갔다. 수신함 목록의 [허용]은 테두리만 있는 단추이고, 요청을 다 읽는 자리의 [허용]만 파랗게 채운다.
  - 세션 목록의 줄과 대화의 [⋯] 메뉴에서 숨기고, 삭제하고, 오너가 종료한다. 숨긴 바로 뒤에는 알림의 [되돌리기]로 되돌린다. 삭제는 창 하나에서 이유를 고르고, 숨긴 대화는 세션 화면의 탭이 됐다. [되살리기]는 [다시 보이기]로 이름이 바뀌었다. 할 수 있는 사람은 그대로다.
- **스킬을 살피는 자동 검사의 이름이 "스킬 및 플러그인 보안 스캔"이 됐다**(JeongJaeSoon/werft#4437). 검사하는 내용, 막는 방식, 승인하는 차례와 API의 값은 그대로다. 막힌 스킬은 "보안 스캔 결과: 실패"로, 스캔이 답하지 못한 것은 전처럼 따로 보인다.
- **에이전트 개요의 GitHub 상태를 GitHub 화면과 같은 낱말인 "연결됨"으로 쓴다**(JeongJaeSoon/werft#4437). 전에는 개요만 "사용 중"이라고 했다.
- **Docker 세션의 격리 확인이 막혀 있어야 할 곳에 직접 연결해 본다**(JeongJaeSoon/werft#4442). `worker.vm.docker`를 켠 설치만 해당한다. API 서버, 데이터베이스, 클러스터 DNS, 노드, 다른 worker, 클라우드 메타데이터, 인터넷에 답이 오는지 보고, 닿은 곳을 **워크스페이스 설정 > 실행 환경 > 세션 규칙**에 이름으로 적는다.
  - 이 버전에서도 세션은 Docker 없이 뜬다. 확인이 아직 모든 항목을 재지 않아 통과하는 설치도 없다.
  - 확인할 때마다 Kata Pod 하나에 더해 보통 worker Pod 하나를 만들었다 지운다.
  - Docker 세션의 Pod는 worker와 docker 칸 둘만 받고, seccomp는 worker 칸이 `RuntimeDefault`, docker 칸이 `Unconfined`다.
- **전용 VM 수준을 쓰는 Kubernetes 설치에는 Kata Containers 설정에 `disable_guest_seccomp = false`를 적는 것을 권한다**(JeongJaeSoon/werft#4442). 적지 않아도 설치와 세션은 전처럼 돈다. 올리기 전이나 뒤 어느 때 해도 되고, 그 뒤에 뜨는 Pod부터 적용된다. 값을 확인하는 명령은 Kubernetes 설치 문서의 6단계에 있다.
- **여러 조직이 함께 쓰는 설치에 권하는 격리 수준을 안내에 적었다**(JeongJaeSoon/werft#4466). Kubernetes에 gVisor를 준비하고 가장 낮은 수준을 표준으로 정하는 것을 권한다. gVisor에서 세션이 얼마나 느려지는지도 잰 값으로 적었다. [수준 고르기](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/explanation/isolation#levels)와 [Kubernetes 설치의 더 강한 격리](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes#6-더-강한-격리gvisor-선택)를 본다.
- **콘솔의 수신함에 "알림" 탭이 생겼다**(JeongJaeSoon/werft#4460). Slack DM으로 받는 알림을 같은 글로 보고, Slack 계정을 연결하지 않은 사람도 본다. 할 일이 남은 알림은 맨 위에 모이고 메뉴의 수에 들어가며, 끝나면 빠진다. 나머지는 90일 동안 남는다.
  - 화면 맨 위에 여러 줄로 쌓이던 개인 알림은 한 줄로 모인다. 전에 닫은 알림이 한 번 다시 보일 수 있다.
  - 한 사람에게 가는 Slack DM의 모양이 하나로 맞춰졌다. 대화 삭제를 예약했다는 DM은 취소하거나 삭제가 끝나면 그 결과로 바뀐다.
  - 사람과 세션의 이름은 적은 글자 그대로 나온다. 프라이머리 오너가 되었다는 알림은 지금 프라이머리 오너인 사람에게만, 다른 사람으로 바뀌었다는 알림은 지금 아닌 사람에게만 맨 위 줄에 나온다. 둘 다 알림 탭에는 남는다.
  - 수신함의 "전체"는 알림을 읽는 중이거나 읽지 못했으면 그렇다고 말하고, 다시 시도할 수 있다.
  - 승인을 기다린다는 DM에 세션의 제목이 나온다. 받는 사람이 그 세션을 볼 수 있다고 확인된 때만 나온다.
- **감사 기록에서 서버 명령으로 한 일의 실행자가 "알 수 없음" 대신 "서버 운영자"로 보인다**(JeongJaeSoon/werft#4460). API의 답에는 `operator` 칸이 더해진다.
- **자동 업데이트가 새 PR을 열지 않은 까닭을 회차 기록과 패키지 보안의 상세 창에서 말한다**(JeongJaeSoon/werft#4452). 먼저 연 PR이 있으면 그 PR로 가는 링크도 나온다. PR을 만든 세션을 볼 수 없는 사람에게는 링크 없이 까닭만 나온다. Dependabot이 연 PR의 링크는 오너와 그 루틴의 채널을 볼 수 있는 사람에게만 나온다. 이미 지난 회차의 기록은 전과 같다.
  - API의 루틴 회차에 `update_under_way` 칸이 늘었다. 건너뛴 까닭은 전과 같이 `unchanged`다.
- 검사하지 못한 패키지의 로그가 문서가 너무 큰 것(`too_large`), 읽다가 끊긴 것(`cut_off`), 받던 쪽이 떠난 것(`client_left`)을 나눠 적는다(JeongJaeSoon/werft#4452). 에이전트가 받으려던 패키지를 정말 검사하지 못했을 때만 에이전트에게 알린다.
- **긴 대화는 요약될 때 저장하는 기록이 줄어, 최대 크기에 닿아도 같은 세션에서 이어 간다**(JeongJaeSoon/werft#4482). 대화 기록이 256MiB를 넘으면 에이전트가 요약한 앞부분을 checkpoint에서 빼고 세션의 `transcript-archive/` 폴더에 그대로 보관한다. 모델에 보내는 대화와 웹에서 보이는 내용은 같고, 보관한 것은 세션을 삭제하거나 정리할 때 함께 지워진다. 끝난 하위 에이전트에게 일을 더 시키면 보관한 기록을 되찾아 처음부터의 대화를 가지고 이어 간다. 80%에 닿았을 때의 알림은 대화가 요약되면 저절로 준다고 말한다.
- **비활성화한 사람을 같은 이메일로 초대하면 새 계정으로 바로 들어온다**(JeongJaeSoon/werft#4458). 새 계정에는 예전 대화, 기억, 역할, 팀, 개인 연결, API 키가 넘어오지 않는다. 예전 계정은 이름과 기록이 남지만 다시 활성화할 수 없다. 전에 쓰던 회사 계정 그대로이고 이메일도 같으면, 회사 로그인으로 초대를 수락할 때 예전 계정이 초대에 적은 역할로 열린다.
- **비활성화됐다가 돌아온 멤버는 이메일이 같아도 회사 계정에 저절로 연결되지 않는다**(JeongJaeSoon/werft#4458). 전에 쓰던 방법으로 로그인해 내 계정의 로그인 방법에서 직접 연결한다. 이 판으로 올리기 전에 이미 돌아온 멤버에게도 같다. 이미 연결해 둔 회사 계정으로는 그대로 로그인한다.
  - 회사 계정이 없어졌거나 비밀번호 로그인이 닫혀 들어올 방법이 없는 사람은 멤버 화면과 다시 활성화하는 창에 할 일이 나온다.
  - 로그인 서비스를 삭제하는 창은 새 서비스를 직접 연결해야 하는 사람의 이름을 보여 준다.
- **자동 비활성화를 켠 로그인 서비스에서는 Werft가 명단에서 비활성으로 알고 있는 회사 계정으로 새 계정을 만들지 않는다**(JeongJaeSoon/werft#4458).
- **멤버 화면에 비활성화한 날짜와 까닭이 보인다**(JeongJaeSoon/werft#4458). 누른 오너, Slack, 회사 로그인 서비스 가운데 하나다. 까닭을 남기기 전에 비활성화된 사람은 날짜만 보인다. Slack 계정이 아직 꺼져 있으면 다시 활성화하는 창이 알려 준다.
- **초대 링크를 열면 수락하기 전에 워크스페이스 이름과 일부를 가린 이메일이 보인다**(JeongJaeSoon/werft#4458). 쓸 수 없는 링크는 까닭을 나누지 않고 같은 화면을 보인다.
- **첫 설치 화면에서 워크스페이스 식별자를 묻지 않는다**(JeongJaeSoon/werft#4458). 이름으로 서버가 만든다. API에 `workspace_slug`를 보내는 호출은 그대로 된다.
- **Google로 로그인하고 비밀번호가 없는 프라이머리 오너에게, 비밀번호 로그인을 끄기 전에 할 일을 로그인 설정 화면이 알려 준다**(JeongJaeSoon/werft#4458).
- **Google에서 OneLogin 같은 다른 로그인 서비스로 옮기는 차례를 [문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/sso/#move-provider)에 더했다**(JeongJaeSoon/werft#4458).
- **설정을 쓰는 곳에 모으고 이름을 짧게 고쳤다**(JeongJaeSoon/werft#4461). 저장한 값, 권한, 감사 기록은 그대로다. 메뉴의 검색(Ctrl+K, ⌘K)에서 새 이름과 옛 이름 어느 쪽으로 찾아도 그 줄이 열린다.
  - "세션 규칙"에 있던 것 가운데 예산 시간대는 **일반**으로, 패키지 설정 둘은 **외부 사이트 접속**으로, 채널 공개 여부 확인 주기와 종료된 세션의 Slack 연결 해제는 **Slack**으로, 감사 기록 사본은 **감사 기록**으로, 동시 대화 수는 **응답 서버**로 옮겼다.
  - 거의 바꾸지 않는 설정은 화면 아래의 **고급**에 접혀 있다. 값이 잘못됐거나 그 줄의 주소로 들어오면 저절로 펼친다.
  - 사용량의 "지금 도는 것" 탭은 "실행 현황"이 됐다. 주소는 그대로다.
  - 모니터링, 로그인, API 키, 성과 규칙, GitHub 화면의 구역과 줄 이름도 함께 짧아졌다. Slack 안내와 오류 글이 부르는 설정 이름도 같은 이름이다.
- **api와 egress proxy가 함께 쓰는 토큰(`EGRESS_AUTHORIZER_TOKEN`)을 요청을 거절하지 않고 바꿀 수 있다**(JeongJaeSoon/werft#4480). 바꾸는 동안 앞의 값을 api의 `EGRESS_AUTHORIZER_TOKEN_PREVIOUS`에 둔다. 넣지 않으면 전과 같다. 이 이름은 이 판의 api부터 읽으므로 업그레이드나 되돌리기와 겹쳐 하지 않는다. 차례는 [문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/recover/#proxy-token)에 있다.
- **도구 호출의 판정은 GitHub가 2분 안에 비공개라고 답한 저장소만 비공개로 본다**(JeongJaeSoon/werft#4482). 일하는 동안 저장소를 공개로 바꾸면 길어야 2분 안에 알고, 그 전에 판정이 끝난 호출은 실행하지 않고 다시 판정한다. 에이전트의 저장소를 늘리면 다음 호출부터 그 저장소까지 본다.
- **쉬는 세션의 작업 공간은 저장 기간 설정 하나로만 돌려받는다**(JeongJaeSoon/werft#4474). 14일(작업의 한도에 닿으면 7일) 동안 쓰지 않은 작업을 따로 내려 두고 작업 공간을 비우던 규칙을 없앤다. 내려 두었던 작업도 다시 말하면 전과 같이 이어진다.
  - **쉬는 세션의 작업 공간 보관**을 14일보다 길게 둔 설치는 이제 그 값대로 보관한다. 전에는 작업의 작업 공간을 그보다 먼저 비웠다. 디스크가 모자라면 이 값을 줄인다.
  - 복구 결정을 14일 동안 아무도 하지 않은 세션을 닫는 것은 그대로다.
  - 세션 API의 `estimated_close_at`은 복구 결정을 기다리는 세션에만 나오고, `dormant_since`는 늘 `null`이다. 이벤트 `task_dormant`는 더 생기지 않는다.
  - 지표 `werft_sessions_open`의 `holding="checkpoint"`는 작업 공간을 돌려받은 세션을 센다.
- **쉬는 세션과 멈춘 세션의 작업 공간을 보관하는 시간을, 쉬기 시작한 때부터 센다**(JeongJaeSoon/werft#4474). 전에는 쉬는 동안 세션의 다른 값이 바뀌면 그때부터 다시 세어 늦게 돌려받았다. 올리기 전부터 쉬던 세션은 다음에 일할 때까지 전과 같이 센다.
- **끝난 지 7일이 지난 작업자 토큰의 기록을 하루 한 번 도는 세션 삭제 작업이 지운다**(JeongJaeSoon/werft#4474). 끝난 토큰은 전과 같이 거절된다. 감사 기록과 비용은 그대로다.
- **세션이 연 PR, 스킬의 출처, 웹에서 쓴 말, Slack 봇 토큰의 이름, 에이전트의 MCP 서버 설정을 DB의 한 곳에만 적는다**(JeongJaeSoon/werft#4428). 옛 값은 올릴 때 옮긴다. 화면과 API는 그대로이고 앞 판으로 되돌릴 수 있다.
  - 두 에이전트가 봇 토큰 하나를 함께 쓰는 설치에서는 migrate가 아무것도 바꾸기 전에 멈추고 어느 에이전트인지 말한다. 콘솔과 API로는 그렇게 이을 수 없었으므로 DB를 직접 고친 적이 없으면 할 일이 없다. 확인하는 SQL과 푸는 법은 [업그레이드 안내의 "같은 사실을 한 곳에만 적는 릴리스"](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#같은-사실을-한-곳에만-적는-릴리스)에 있다.
  - 아주 옛 판에서 PR 기록에만 있던 풀 리퀘스트는 GitHub에서 상태를 읽은 뒤에 세션의 성과와 사용량에 그 상태로 나온다. 읽을 수 없는 것은 나오지 않고 기록은 남는다. 처음 읽은 상태로는 성과를 판정하거나 Slack에 알리거나 세션을 닫지 않는다.
- **기억의 변경 기록에서 바뀐 내용을 보고 되돌린다**(JeongJaeSoon/werft#4443). 되돌린 글은 새 판으로 저장되고, 누가 되돌렸는지 기록에 남는다. 일부 삭제로 뺀 줄은 돌아오지 않는다.
  - 콘솔을 따로 서비스하면 api를 web보다 먼저 올린다.
  - 기억 파일을 읽는 API의 답에 `secret_lines`가, 변경 기록의 줄에 `readable`이 생겼다.
- **저장한 기억에서 비밀 값처럼 보이는 줄을 찾아 표시하고 알린다**(JeongJaeSoon/werft#4443). 모델은 쓰지 않고, 기억을 고치거나 삭제하지 않는다. 올린 뒤 처음에는 이미 있는 기억을 모두 본다. 기억을 고칠 수 있는 사람이 Werft 알림 앱의 DM으로 파일과 줄 번호를 받고, 값은 받지 않는다.
- **저장하지 못한 기억을 에이전트가 다음 턴에 안다**(JeongJaeSoon/werft#4443). 어느 파일이 왜 저장되지 않았고 무엇을 할 수 있는지 듣는다.
- **1:1 대화의 새 스레드가 최근 스레드에서 부탁한 일과 결과, 만든 파일을 이어받는다**(JeongJaeSoon/werft#4443). 삭제했거나 볼 수 없는 것은 빠진다. 대화나 스레드를 숨기면 이어받은 글은 더 전하지 않고, 이어받은 파일은 목록과 내려받기에서 사라진다. 이어받은 스레드의 작업 폴더에 있는 사본은 남아 있어 그 스레드의 에이전트가 읽을 수 있다. 삭제하면 이어받은 글과, 첫 메시지에 붙은 파일과 그 이름을 지운다. 이어받은 뒤 고친 파일은 남는다. 1:1에서 에이전트가 바로 한 답이나 앞 스레드의 결과를 새 스레드에 넘길 수 없으면, 새 스레드가 받지 못했다고 사람에게 말하고 파일이나 필요한 내용을 다시 부탁한다.
- **콘솔에서 나눈 1:1 대화도 링크를 받은 오너가 찾아 삭제한다**(JeongJaeSoon/werft#4443). 대화한 사람이 대화나 스레드의 제목 줄에 있는 메뉴에서 **링크 복사**를 눌러 보낸다. 숨긴 대화에서도 복사한다.
- **대화 삭제를 취소하면 삭제를 누르기 전으로 돌아간다**(JeongJaeSoon/werft#4443). 보이던 대화는 다시 보이고, 숨긴 대화는 숨긴 채로 남는다. 삭제 예정인 대화를 숨기려 하면 삭제 예정이라는 것과 삭제하는 때가 나온다.
  - 이때 `POST /v1/workspace/hidden-conversations`는 `409` 대신 `state: delete_scheduled`와 `delete_after`를 답한다.
- **스냅샷이나 시점 복원으로 되돌린 뒤 `restart-cleanup-days.ts`를 실행하면 삭제 예정인 것의 날을 처음부터 다시 센다**(JeongJaeSoon/werft#4443). 백업 파일로 복원했을 때와 같다. 몇 개를 바꾸는지 먼저 볼 수 있다.
- **Slack에 쓴 글이 남는다는 안내가 Slack에 글이 있는 대화에서만 나온다**(JeongJaeSoon/werft#4443).
- **1:1 대화의 이름 옆 상태가 그 대화의 스레드만 보고 정해지고 저절로 바뀐다**(JeongJaeSoon/werft#4443). 에이전트 목록의 상태는 전과 같다.
- **세션 화면의 보내지 않은 글이 새로고침해도 입력창에 남는다**(JeongJaeSoon/werft#4443). 보내거나 로그아웃하면 사라지고, 다른 세션에는 나오지 않는다.
- **일 찾기가 삭제한 답에서 쓴 도구를 세지 않는다**(JeongJaeSoon/werft#4443).
- **에이전트는 월 예산을 다 쓸 때까지 사람이 시킨 일과 스스로 하는 일을 똑같이 한다**(JeongJaeSoon/werft#4471). 전에는 루틴, 리마인드, 둘러보기와 채널의 첫 인사가 예산의 80%에서 먼저 멈췄다. 80%를 썼다는 알림은 그대로 한 달에 한 번 온다. 80%에서 쉬던 에이전트는 올린 뒤 남은 예산을 마저 쓴다.
- **예산이 모자라 못 한 리마인드와 루틴을 Slack에 알린다**(JeongJaeSoon/werft#4471). 리마인드는 부탁한 스레드에, 루틴은 결과를 올리는 채널에 알리고, 되풀이하는 루틴은 다시 움직일 때까지 한 번만 알린다. 다른 조직과 공유한 채널에서는 예산을 말하지 않는다.
- **호출 하나가 거절된 것만으로 에이전트가 멈췄거나 예산을 다 썼다고 하지 않는다**(JeongJaeSoon/werft#4471). 더 적게 드는 호출이 아직 되면 계속 움직이는 것으로 보이고, 어느 호출도 되지 않을 때 멈춘 것으로 보인다. 모델이나 단가, 예산을 바꿔 보통 호출이 남은 예산에 들어가면 저절로 다시 움직인다.
- **사용량의 나눠 보기에서 비용을 모르는 대화 호출도 센다**(JeongJaeSoon/werft#4471).
- **되돌렸다가 다시 올릴 때, 세션을 이을 수 있는 worker가 아직 없으면 보낸 메시지가 실패하지 않고 기다린다**(JeongJaeSoon/werft#4471). 그런 worker가 뜨면 저절로 이어지고, 하루가 지나면 저장본과 메시지를 둔 채 "복구 필요"로 멈춘다. 이 판의 DB에는 칸 하나(`sessions.worker_wait_since`)가 더해지고, 앞 판으로 되돌려도 그대로 둔다.
- **보관된 홈 채널을 볼 수 없는 사람에게는 채널 ID 대신 "비공개 채널 (보관됨)"이 나온다**(JeongJaeSoon/werft#4471). API의 답에 든 ID는 그대로다.
- **다음 릴리스부터는 올리는 동안 새 서버가 넣은 대화 턴을 옛 서버가 잘못 읽어 끝내지 않는다**(JeongJaeSoon/werft#4482). 읽지 못하는 턴은 읽을 수 있는 서버에 5분까지 남겨 두고, 그 뒤에는 까닭을 남기고 끝낸다. 이 동작은 이 릴리스의 서버부터 하므로, 이 릴리스로 올리는 동안에는 전과 같다.
- **보관하거나 지운 Slack 채널이 에이전트의 채널 목록에서 "삭제됨"으로 보이고, 목록에서 뺄 수 있다**(JeongJaeSoon/werft#4447). 보관을 풀면 다시 보통 채널로 보인다. Slack에서 답을 받지 못한 채널은 "삭제됨"으로 보이지 않는다.
- **답을 받지 못해 다시 확인한 바깥 요청을 기록에서 알아볼 수 있다**(JeongJaeSoon/werft#4447). 감사 기록과 비밀 값의 요청 기록에 "다시 확인한 같은 요청"이라고 나오고, 비밀 값의 요청 수는 한 번으로 센다. 전에 쌓인 줄은 그대로다.
  - API와 egress proxy를 따로 올리면 API를 먼저 올린다.
- **Slack이나 회사 로그인 서비스에서 비롯해 멤버가 저절로 비활성화되거나 다시 활성화된 줄이 감사 기록에서 "Werft"가 한 일로 보이고, 무엇 때문인지 함께 나온다**(JeongJaeSoon/werft#4447). 이미 쌓인 기록도 같다.
- **pip, npm, Bundler가 맞는 버전이 없다고 할 때, 기다리는 버전이 그 범위에 맞으면 에이전트가 그 버전, 까닭, 받을 수 있는 때를 안다**(JeongJaeSoon/werft#4452). 그 세션이 받으려던 패키지만 나온다. 기다리는 날수와 기다리지 않는 조건은 그대로다.
- **턴이 어디에서 멈췄는지 worker의 로그로 알 수 있다**(JeongJaeSoon/werft#4482). 입력을 엔진에 쓴 때(`worker.turn.input_written`)와 엔진이 처음 답한 때(`worker.turn.engine_answered`)를 `worker.turn.started` 뒤에 남긴다.
- **세션을 되살리면서 저장소의 이력을 받는 일이 10초를 넘기면 화면과 스레드에 "저장소에서 이력을 다시 받는 중"이 보인다**(JeongJaeSoon/werft#4482). 다 받거나 받지 못하면 없어진다. API에서는 세션의 `wait_reason`이 `fetching_history`다.
- **끊긴 일의 결과가 늦게 확인되면 이미 보낸 글이 그 결과로 바뀐다**(JeongJaeSoon/werft#4457). GitHub 댓글, PR 병합, 워크플로 실행이 그렇다. 여럿이 끊겼으면 확인된 것만 바뀌고, 모르는 것은 확인하지 못했다고 남는다.
  - API의 `session_endings`에 확인된 일을 담는 선택 필드 `late_work`가 생겼다.
  - 작업 결과를 Slack에 올리다 끊기면 스레드를 보고 판정한다. 없으면 다시 올리고, 그래도 알 수 없을 때만 사람에게 확인을 부탁한다.
  - 배경 작업을 돌리던 서버가 내려가 작업이 함께 멈추면 진행 글이 "마침"이 아니라 "멈춤"이 되고, 부탁한 사람에게 멈췄다고 알린다.
  - 끊긴 일을 말로 이어 가면 처음 부탁한 글의 이모지가 이어 간 일의 상태를 따른다.
- **API 문서에서 여섯 요청과 응답의 필수 표시와 "적힌 칸뿐"이라는 표시를 서버가 실제로 하는 일에 맞게 바로잡았다**(JeongJaeSoon/werft#4446). 서버의 동작과 client 패키지의 타입은 그대로라 부르는 쪽에서 고칠 것은 없다.
- **에이전트에게 보낸 멘션과 개인 대화는 답을 쓰기 직전에 시킨 사람, 에이전트, 채널을 다시 확인한다**(JeongJaeSoon/werft#4482). 차례를 기다리는 동안 쓸 수 없게 됐으면 모델을 부르지 않고 끝내며, 까닭은 대화 턴의 **판단 이유**에 남는다. 확인하지 못했으면 답하지 않고 잠시 뒤 다시 확인한다.
- **정한 slot 수보다 worker가 많이 도는 동안에도, 기다리는 사람을 위해 비운 자리는 그 사람이 받는다**(JeongJaeSoon/werft#4482). slot 수를 줄였거나 데운 자리를 쓴 뒤가 그렇다. 도는 worker 수는 늘지 않고, 일이 끝난 자리부터 줄어 정한 slot 수로 돌아온다.
- **egress proxy가 모델 호출의 본문을 한 번만 푼다**(JeongJaeSoon/werft#4480). 본문이 큰 호출이 끝날 때 다른 호출이 기다리던 시간이 줄어든다. 내려갈 때는 남은 호출 기록을 2초까지만 기다리고, 보내지 못한 수를 로그의 `Reports left in line at shutdown`에 `dropped`로 남긴다.
- **배경 작업을 멈출 때 살아 있는 하위 에이전트도 함께 멈춘다**(JeongJaeSoon/werft#4482). 쉬는 시간이 끝났거나, 자리를 다른 사람에게 넘기거나, worker가 내려갈 때가 그렇다. 세션은 저장된 뒤 멈추고, 이어서 일할 때 에이전트가 무엇이 멈췄는지 안다.
- **세션이 `out/`에 남긴 결과물을 얼마나 둘지 정할 수 있다**(JeongJaeSoon/werft#4480). 프라이머리 오너가 **워크스페이스 설정 > 실행 환경 > 세션 규칙 > 결과물 보존 기간**에서 7일, 30일, 90일 가운데 고른다. 그 워크스페이스에만 적용된다. 처음에는 삭제하지 않으므로 고르기 전에는 아무것도 달라지지 않는다.
  - 고른 뒤에 모이는 결과물부터 적용된다. 기간이 지나면 모든 버전이 삭제되어 내려받을 수 없고, 되살릴 수 없다. 세션의 작업 파일과 Slack에 이미 올린 파일은 남는다. 자세한 규칙은 [저장소와 상한](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/storage#결과물-보존-기간)에 있다.
  - API: `GET /v1/auth/me`의 `workspace.settings`에 `output_retention_days`가 생겼다. `GET /v1/sessions/{id}/outputs`는 기간이 지난 파일을 `expired: true`, `sha256: null`로 답하고, 내려받으면 404다.
  - **결과물이 삭제된 뒤 앞 판으로 되돌리면, 그런 세션은 앞의 저장 상태에서 이어질 수 있고 그 뒤의 대화와 작업은 돌아오지 않는다.** 사람이 글을 쓰지 않아도 이어질 수 있다. 기간은 되돌릴 일이 없을 때 고르고, 꼭 되돌려야 하면 먼저 **모든 에이전트 긴급 정지**를 누르고 다시 올릴 때까지 풀지 않는다. 그런 세션을 미리 찾는 명령과 차례는 [업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#결과물-보존-기간을-고를-수-있는-릴리스)에 있다.
- **세션은 결과물 파일이 저장소에 없어도 마지막 저장 상태에서 이어진다**(JeongJaeSoon/werft#4480). 없는 파일을 내려받으면 409 `CHECKPOINT_UNAVAILABLE`이고, 그 파일이 저장소에 없다고 답한다. 복원 확인은 그런 파일을 `NOTE`로 알린다.
- **백업하는 동안 결과물이 삭제되면 백업이 실패하고 까닭을 말한다**(JeongJaeSoon/werft#4480).
- **새 엔진에서 달라지는 것**(JeongJaeSoon/werft#4466). 할 일은 없다.
  - 고른 모델이 요청을 받지 않거나 계정이 그 모델을 쓸 수 없을 때 엔진이 다른 모델로 바꾸지 않는다. 오류로 멈추고, 저장소의 `.claude/settings.json`에 적은 `fallbackModel`도 쓰지 않는다.
  - 기본 모드에서 사람에게 묻는 셸 명령이 늘었다. `echo $HOME`이나 `X=1; ls`처럼 변수를 쓰는 명령뿐 아니라 heredoc, `! ls`, `if …; fi`, `[[ … ]]`, `xargs rm`처럼 변수가 없는 명령도 묻는다.
  - 에이전트가 오래 기다리는 `sleep` 명령을 엔진이 막지 않는다.
- **스킬을 앞 버전으로 되돌리고 사용을 종료하는 일을 콘솔에서 한다**(JeongJaeSoon/werft#4479). 되돌린 뒤에 다시 새 버전으로 갈 수도 있다.
- **비밀 값을 Basic 인증의 비밀번호 자리에 넣을 수 있다**(JeongJaeSoon/werft#4479). npm, pnpm, Bun, Yarn과 Bundler가 세션에서 GitHub Packages의 사설 패키지를 받는다. Yarn 2는 지원하지 않는다. 파일을 내려받는 GitHub의 주소는 그 비밀 값을 쓸 수 있는 세션에만, 토큰 없이 받기만 하도록 함께 열린다.
- **비밀 값을 추가할 때 이름, 값, 보낼 주소만 적는다**(JeongJaeSoon/werft#4479). 아는 주소를 고르면 이름과 넣는 위치가 채워진다. 주소를 통째로 붙여 넣으면 호스트와 포트만 남는다. 목록의 줄을 누르면 값을 바꾸거나 삭제한다.
- **GitHub의 PR과 issue에서 App 이름을 부르면 에이전트가 그 자리에서 답하거나 일을 맡는다**(JeongJaeSoon/werft#4419). `@harbor-werft /리뷰봇 이 PR 봐 줘`처럼 에이전트 이름을 붙일 수 있다. 부를 때마다 모델을 쓰고 그 비용은 에이전트의 월 예산에서 나간다.
  - 세션이 맡은 PR의 일은 저장소에 쓸 수 있는 사람이 시킨다. 새 일, 병합, 닫기는 저장소 쓰기 권한에 더해 Werft에 연결한 GitHub 계정과 그 에이전트를 쓸 권한이 있어야 한다. 쓰기 권한이 없는 사람과 봇에는 반응하지 않는다.
  - 답은 에이전트가 도구로 올리고, auto mode에서는 올리기 전에 엔진이 그 글을 본다. 답을 남기지 못하면 한 줄로 알린다.
  - 병합은 **PR 병합**이 켜진 에이전트만 한다. "CI 통과하면 병합해 줘"도 되고, 권한은 병합 직전에 다시 본다. 대상 브랜치가 그 글을 읽었을 때와 다르거나 그때의 것을 모르면 병합하지 않고 다시 부탁해 달라고 답한다. 병합은 그 PR에서 부탁한다. 부른 지 한 시간이 지났으면 그 글을 읽었을 때의 commit이거나 그 부탁으로 에이전트가 올린 것만 더해졌을 때 병합한다.
  - 같은 PR이나 issue의 부름은 적힌 차례대로 한다. "멈춰"는 그곳에서 하던 일을 모두 멈추고, `/이름 멈춰`는 그 에이전트의 일만 멈춘다. PR이 닫힌 뒤에는 그 PR 때문에 아직 하고 있는 일만 멈추고 그 세션의 다른 일은 그대로 둔다. 멈출 것이 없으면 그렇게 답한다. 하루가 지나도록 시작하지 못한 일은 하지 않고 다시 불러 달라고 답한다.
  - 부른 사람의 저장소 쓰기 권한은 일을 시작할 때 다시 본다. 에이전트가 쓴 글은 부름이 아니며, 불려서 하는 일은 다른 에이전트에게 넘기지 않는다.
  - Werft에 GitHub 계정을 연결하지 않은 사람이 부른 세션은 그 뒤로 에이전트의 기억에 적지 않는다. 그 세션에서 맡긴 일의 답을 받은 세션도 같다. 기억해 달라고 하면 새 세션에서 말해 달라고 답한다.
  - 올린 뒤 모든 컨테이너가 새 판으로 뜨면 `cut-turn-retry-since` 명령을 돌린다. 부른 글은 그때까지 기다린다. Kubernetes에서는 Job이 돌린다. 되돌릴 때는 업그레이드 문서의 순서를 따른다.
  - 이미 만든 GitHub App은 App 주인이 GitHub의 **Permissions & events**에서 **Issues**를 **Read and write**로 바꾸고 조직의 오너가 받아들여야 불렀을 때 답한다. 바꾸기 전에도 다른 일은 전과 같다. 이벤트를 켜지 않으면 1분쯤 늦게 움직인다.

## v0.10.0

### 맞지 않는 변경

- **기록은 그 일을 볼 수 있는 사람에게만 내용을 보인다**(JeongJaeSoon/werft#4439). `GET /v1/receipts/{id}`를 직접 부르는 프로그램만 확인하면 된다. 콘솔과 Slack만 쓰면 할 일이 없다.
  - 세션의 기록은 그 세션을 볼 수 있는 사람이, 설정의 기록은 그 설정을 볼 수 있는 사람이 읽는다. 한 사람의 것(개인 MCP 연결, 그 연결에서 켠 도구와 끊은 뒤의 토큰, 기본 폴더, 연결한 Slack·GitHub 계정)은 본인만 읽는다. 판정은 읽을 때의 권한으로 한다.
  - 감사 기록의 목록과 내려받기에서 폐기한 토큰의 서버 이름(`token_revocation.server`)은 에이전트나 워크스페이스의 연결일 때만 나온다. 한 사람의 연결이면 `null`이다. 누가 언제 했는지는 그대로 나온다.
  - API 키는 그 키가 볼 수 있는 세션의 기록과, 그 키로 부탁했지만 세션이 시작되지 못한 기록을 읽는다. 설정을 비롯한 그 밖의 기록은 내용을 읽지 못하고, 그 키로 한 일이면 결과만 읽는다.
  - 그 일을 한 사람이나 키는 권한이 없어진 뒤에도 결과를 읽는다. 결과는 `status`와 시각, 대상의 번호, `error.code`이고, `result`는 `null`, `error.message`는 정해진 문장이다.
  - 읽을 수 없는 기록은 없는 번호와 똑같이 `404`로 답한다. 이제 쓰지 않는 종류의 기록도 같다.
  - 볼 수 없는 채널, 세션, 대화의 번호는 `null`이거나 목록에서 빠진다. 비공개 채널의 번호는 오너에게도 그 채널에 있을 때만 나온다.
  - 사람의 메일 주소는 기록과 감사 기록의 내보내기에 넣지 않는다.
  - 저장된 기록은 바뀌지 않는다. 읽을 때 판정하므로 앞 판으로 되돌릴 수 있다.
- **비서의 루틴을 만드는 API가 문서대로 `Idempotency-Key`를 요구한다**(JeongJaeSoon/werft#4433). `POST /v1/assistant/routines`를 직접 부르는 프로그램만 확인하면 된다. 콘솔과 Slack만 쓰면 할 일이 없다.
  - 헤더가 없거나 비었거나 255자를 넘으면 `400`이다. 같은 키와 같은 본문으로 다시 보내면 루틴을 더 만들지 않고 첫 요청의 `receipt_id`로 답한다. 같은 키를 다른 본문에 쓰면 `409 IDEMPOTENCY_CONFLICT`다.
- **숨기기 부탁의 API와 화면이 없어진다**(JeongJaeSoon/werft#4423). `GET /v1/workspace/conversation-hide-requests`, `POST /v1/workspace/conversation-hide-requests/{id}/refuse`, `POST /v1/conversation-hide-requests`, `DELETE /v1/conversation-hide-requests/{id}`를 부를 수 없다.
- **대화의 삭제를 예약하는 API가 바뀐다**(JeongJaeSoon/werft#4423). `POST /v1/workspace/hidden-conversations/{id}/deletion` 대신 `POST /v1/workspace/conversation-deletions`를 쓴다. 숨기지 않은 대화도 바로 삭제할 수 있다. `POST /v1/workspace/hidden-conversations/{id}/restore`는 JSON 본문을 받는다.
- **Slack 앱의 종류 `manual`과 그 앱의 비밀 값을 넣던 API를 없앤다**(JeongJaeSoon/werft#4426). 이 종류의 앱을 만드는 길은 전부터 없었다.
  - `PUT /v1/workspaces/{id}/slack/apps/{app_id}/secrets/{purpose}`가 `404`로 답한다. 에이전트의 앱은 콘솔의 에이전트 **Slack** 화면에서, 계정 연결용 앱은 워크스페이스의 **Slack** 화면에서 전처럼 만든다.
  - Slack 앱 목록과 하나를 읽는 API의 `kind`에 `manual`이 나오지 않는다. 데이터베이스에 남은 줄은 지우지 않고, 목록에 나오지 않는다.
- **Slack 대화 스위치의 옛 주소와 채울 값이 없는 응답 필드를 API에서 지웠다**(JeongJaeSoon/werft#4413). Werft API를 직접 부르는 프로그램만 고치면 되고, 콘솔과 Slack만 쓰면 할 일이 없다.
  - `/v1/agents/{id}/slack/notice`와 `/v1/agents/{id}/slack/notice/rollout`은 이제 `404`다. `v0.8.0`부터 답하는 `/v1/agents/{id}/slack/conversation`과 `/v1/agents/{id}/slack/conversation/rollout`을 부른다.
  - 에이전트의 응답에서 늘 `true`이던 `audience_limited`가 없어졌다. 세션의 공유 범위에 있는 `audience_limited`는 그대로다.
  - `GET /v1/watches`와 `GET /v1/sessions/{id}/restarts`의 `target`에서 `branch`가 없어졌다. PR이 열리지 않은 push를 기다리던 옛 대기에만 값이 있었다.
  - 열어 둔 콘솔은 올린 뒤 새로 고친다. `v0.8.0`까지 되돌릴 수 있다.
- **`grants.ts restore`를 부르는 스크립트를 고친다**(JeongJaeSoon/werft#4288). 세션 하나의 긴급 정지는 서버 명령으로 멈춘 것까지 모두 오너가 콘솔에서 푼다. 지운 명령을 부르면 없는 명령으로 실패한다. `bun run grants`와 `bun run grants:k8s`도 없다.
  - `POST /v1/workspace/sessions/{id}/execution-revocation`과 `POST /v1/workspace/sessions/{id}/execution-restore`의 `reason`은 정해진 값만 받는다. 글로 쓴 이유를 보내는 스크립트는 400을 받는다. 전에 남긴 이유는 그대로 보인다.

### 운영자가 꼭 할 일

- **Kubernetes 설치에서 Calico를 쓰면 `calico-node`의 `FELIX_IPV6SUPPORT`가 `true`인지 확인한다**(JeongJaeSoon/werft#4444). 켜기 전에 노드가 router advertisement로 IPv6 경로를 받는지 본다. EKS에서 확인할 설정과 자세한 방법은 문서의 [네트워크 플러그인의 IPv6 설정](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes/#node-ipv6)에 있다.
- **올리기 전에 기다리는 숨기기 부탁을 처리한다**(JeongJaeSoon/werft#4423). 올린 뒤에는 부탁의 목록이 없고, 남은 부탁은 저절로 숨겨지지 않는다. 자기 1:1 대화는 올린 뒤 본인이 숨길 수 있다. 앞 판으로 되돌릴 수 있고, 숨긴 대화와 예약한 삭제는 그대로 이어진다.
- **없앤 기능이 DB에 남긴 표 10개와 열 16개를 지운다. 지운 값은 되살릴 수 없다**(JeongJaeSoon/werft#4413). **이 판의 롤백 하한은 `v0.8.0`이다. `v0.7.0`이나 `v0.6.21`에서 바로 올리면 쓰던 판으로 되돌릴 수 없고, 돌아가는 길은 올리기 전에 받은 백업의 복원뿐이다.** 업그레이드 하한은 `v0.6.21` 그대로다.
  - 앞선 판의 설정 값을 남기고 싶은 설치만, 올리기 전에 값이 있는지 보고 꺼낸다. 값이 있어도 업그레이드는 멈추지 않는다.
  - DB에 직접 만든 view, 외래 키, trigger, 함수가 있는 설치만, 지우는 표와 열에 기대는 것을 올리기 전에 찾아 고친다. 남아 있으면 migrate가 `cannot drop`으로 멈추고, 고친 뒤 다시 돌리면 이어서 끝난다.
  - 사람이 정했을 수 있는 값은 PR 글의 형식과 틀, 모델 연결에 적은 모델의 계열, 새 모델로 자동으로 옮기기를 끈 것, 운영자 API 키와 조직 API 키의 최대 일수, 에이전트 설정의 판에 적은 메모, 에이전트의 메모를 사람이 확인해 옮긴 기록이다. 지금 판은 어느 것도 읽지 않는다.
  - 값이 있는지 보는 SQL, 꺼내는 SQL, 직접 만든 것을 찾는 SQL은 [업그레이드 안내의 "쓰지 않는 표와 열을 DB에서 지우는 릴리스"](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#쓰지-않는-표와-열을-db에서-지우는-릴리스)에 있다.
  - 이미 만든 API 키의 만료일, 감사 기록, 사용량과 비용은 바뀌지 않는다.
  - 지운 값은 `v0.8.0`이나 그 뒤의 판으로 되돌려도 돌아오지 않고, 올리기 전에 받은 백업에만 남는다.
- **루틴과 둘러보기의 회차는 승인이 필요한 호출과 질문을 아무에게도 묻지 않고 바로 거절한다**(JeongJaeSoon/werft#4288). 에이전트는 나머지를 끝까지 하고, 하지 못한 일을 결과의 맨 끝에 한 줄로 적는다. 회차의 승인 카드에 관리자가 답해 이어 가던 루틴은 올린 뒤 그 호출을 하지 않으므로, 루틴이 늘 해야 하는 호출이면 에이전트의 권한 설정에서 그 도구를 미리 허용한다.
  - 거절된 호출의 수는 루틴의 회차 기록에, 도구 이름과 까닭은 세션 활동에 남는다.
  - 올리기 전에 이미 올라와 있던 카드는 그대로 답할 수 있다.

### 보안

- **대화를 삭제하면 그 대화에 쓴 글을 모두 지운다**(JeongJaeSoon/werft#4431). 비용과 내용 없는 감사 기록은 남는다. 다른 세션이 이미 읽었거나 건네받은 글처럼 [남는 것](https://jeongjaesoon.github.io/werft/ko/hidden-conversations#what-remains)도 있다.
- **대화를 숨기고 삭제하는 사람을 표 하나로 정한다**(JeongJaeSoon/werft#4423). 자기 1:1 대화는 본인이 숨기고 되살린다. 오너는 다른 사람의 1:1 대화를 숨기지 못하고, 링크를 받아 내용 없이 삭제할 수 있다. 팀 대화와 채널의 대화는 그것을 볼 수 있는 오너가 숨기고 삭제한다.
  - 오너가 없는 비공개 채널의 대화는 링크를 받은 오너가 삭제한다. 채널에 누가 있는지 Slack에서 확인하지 못하면 삭제하지 않고, 앱을 다시 초대하라고 알린다.
  - 담당 팀이 바뀌어 닫힌 팀 대화는 링크를 받은 오너가 내용 없이 삭제한다. 숨기거나 되살리지는 못하고, 삭제를 취소하면 예약하기 전으로 돌아간다.
  - 고른 사람이나 팀에게만 공유한 세션은 그 안에 오너가 없으면 링크를 받은 오너가 내용 없이 삭제한다. 오너가 있으면 그 오너만 삭제한다.
  - 채널의 스레드에서 연 세션은 혼자 보는 것이어도 스레드를 보고 판정하고, 스레드 전체와 거기서 연 세션을 함께 숨기고 삭제한다.
  - 떠난 사람의 1:1 대화는 프라이머리 오너만, 사유를 적고 숨기고 되살리고 삭제한다.
  - 에이전트와 API key는 숨기지도 삭제하지도 못한다.
- **대화를 삭제할 때 비밀번호를 다시 묻지 않는다**(JeongJaeSoon/werft#4423). 이유를 하나 고르면 예약되고, 7일 안에 취소할 수 있다. 역할 넘기기 같은 다른 일의 본인 확인은 그대로다.
- **볼 수 없는 대화의 번호는 답에 넣지 않는다**(JeongJaeSoon/werft#4423). 세션의 `parent_conversation_id`는 그 대화를 볼 수 없으면 `null`이다. 볼 수 없는 비공개 채널에서 나온 세션은 `slack_permalink`와 `slack_channel`도 `null`이고 `carry_on`과 공유의 `audience`가 없다. 숨긴 대화의 `hidden_by_user_id`도 볼 수 없는 사람에게는 `null`이다.
- **Werft 앱의 Slack DM 알림은 나가는 그때 받을 자격이 있는 사람에게만 간다**(JeongJaeSoon/werft#4356). 처음 보낼 때, 다시 보낼 때, 이미 보낸 글을 고쳐 쓸 때 모두 확인한다. 올릴 때 할 일은 없다.
  - 오너가 받는 알림은 그때 오너인 사람에게, 프라이머리 오너가 받는 알림은 그때 프라이머리 오너인 사람에게 간다.
  - 비활성화된 사람과 로그인이 막힌 사람에게는 보내지 않는다. 다시 들어온 뒤의 알림은 받는다.
- **API의 오류 답에 `Cache-Control: no-store`를 붙인다**(JeongJaeSoon/werft#4399). Werft 앞에 둔 서버나 브라우저가 오류 답을 기억해 두었다가 다시 주지 않는다. 비밀번호 다시 정하기의 답도 같다. 올릴 때 할 일은 없다.
- **루틴의 API 응답에서 볼 수 없는 비공개 채널은 이름도 ID도 `null`이다**(JeongJaeSoon/werft#4397). `GET /v1/agents/{id}/routines`와 `GET /v1/routines/{id}`의 `channel_id`, 둘러보기가 보는 채널, 회차가 본 채널, `found_by_search`의 채널이 그렇다. 그 채널에 있는 사람에게는 그대로 온다. 이 응답을 읽는 스크립트는 `null`을 받을 수 있게 고친다. 콘솔에는 "비공개 채널"로 보인다.
- **일을 시킨 멤버도 자기가 시킨 턴에서 막힌 주소의 허용을 요청할 수 있다**(JeongJaeSoon/werft#4361). 웹 세션의 답 아래에 막힌 주소가 `host:port`로 나오고, 시킨 사람과 에이전트 관리자에게는 **허용 요청**이, 워크스페이스 오너에게는 **허용하기**가 보인다. 주소를 여는 사람은 전처럼 오너뿐이다. 막힌 주소는 시킨 사람, 에이전트 관리자, 오너에게만 보이고 게스트와 다른 조직 사람은 에이전트 관리자나 오너여도 볼 수도 요청할 수도 없다.
  - 같은 주소의 요청은 하나로 모이고, 허용되거나 거절되면 요청한 사람 모두에게 Slack DM으로 알린다. 보내는 때에 멤버가 아니거나, 그 에이전트나 요청한 세션을 볼 수 없는 사람에게는 보내지 않는다.
  - 에이전트가 대화에 내는 허용 요청 카드도 같은 규칙을 따른다. Slack 답의 막힌 주소 한 줄에는 시킨 사람이 그 세션의 웹 화면을 열 수 있을 때만 그 화면으로 가는 링크가 붙는다.
  - 담당 팀 밖의 멤버도 볼 수 있는 세션에서 자기가 시킨 일이면 요청할 수 있다. 한 세션에서 같은 주소의 버튼은 그 주소가 막힌 마지막 답 아래 한 곳에만 나오고, 요청함, 허용됨, 거절은 막힌 답마다 보인다(JeongJaeSoon/werft#4376).
  - 에이전트는 허용하는 사람이 오너라고 말하고, 콘솔의 메뉴를 대화의 언어(한국어, 영어, 일본어)로 콘솔에 보이는 이름 그대로 말한다.
  - api를 web보다 먼저 올린다. web만 먼저 올라가 있는 동안에는 답 아래의 구역이 나오지 않는다.
- **패키지 보안 화면이 Dependabot이 찾은 취약점도 함께 보인다**(JeongJaeSoon/werft#4359). 올릴 때 꼭 할 일은 없다. 쓰려면 GitHub App에 Dependabot alerts 읽기 권한을 더하고, App을 설치한 조직이나 계정의 오너가 GitHub에서 승인한다. 권한이 없으면 나머지는 전과 같이 동작하고 화면이 더하는 길을 안내한다.
  - 두 곳에서 찾은 패키지는 한 번만 보인다. Dependabot이 이미 연 PR이 있는 패키지는 그 PR을 보이고 맡기기와 자동 업데이트에서 뺀다. Werft는 알림을 닫거나 바꾸지 않는다.
  - 이미 켜 둔 자동 업데이트에는 저절로 들어가지 않는다. 오너가 알림 채널을 확인하고 다시 저장하면 들어가고, 그 채널에 있는 모두가 그 저장소의 취약점을 보게 된다.
  - 자동 업데이트는 돌 때마다 루틴의 에이전트가 GitHub와 그 저장소를 켜 두었는지 보고, 켜 둔 동안에만 한다.
  - 권한이 없거나, 승인을 기다리거나, 읽지 못했거나, 아직 읽지 않은 저장소가 있으면 화면에 그렇다고 보인다. 읽지 못한 저장소에는 마지막으로 확인한 날짜를 보이고, 자동 업데이트는 그 저장소의 앞선 알림만 보고 시작하지 않는다.
  - lockfile을 다 읽지 못한 저장소는 찾은 패키지와 함께 "일부 잠금 파일을 확인하지 못함"을 보이고, "업데이트 없음"으로 세지 않는다. 업데이트를 맡은 에이전트도 더 있을 수 있다고 알린다.
  - **업데이트 맡기기**로 시작한 세션은 공유 범위와 관계없이 게스트와 다른 회사 사람에게 보이지 않는다. 에이전트가 그 세션을 찾아 보았거나 그 답이나 결과를 전해 받은 다른 세션과 거기서 시작한 작업, 그런 대화에서 에이전트가 제안해 만든 루틴과 그 루틴이 연 세션도 같다. 사람이 직접 만든 루틴은 관계없다. 맡긴 세션과 그 답이나 결과를 받은 세션은 게스트가 읽을 수 있는 기억 폴더에 적지 않고, 기억해 달라는 부탁에는 적지 못한 까닭을 답한다. 맡기는 창은 그 세션을 볼 수 있는 사람이 저장소의 취약점도 본다고 알린다.
  - 그런 대화에서 에이전트가 제안한 루틴은, 게스트나 다른 회사 사람이 있거나 있는지 확인하지 못한 채널에서는 카드에 제안했다는 말과 **보기**만 나온다. 멤버는 본인에게만 보이는 창에서 할 일을 읽고 시작한다. 그런 채널에는 루틴의 시작, 결과, 실패를 올리지 않고 콘솔의 회차 기록에서 본다. 이미 올라간 카드와 글은 바뀌지 않는다.
  - api를 web보다 먼저 올린다. 새 콘솔은 이전 api에서 **보안 업데이트** 탭을 열지 못한다. 번들이나 chart로 함께 올리면 할 일이 없다.
  - 취약점 목록을 받는 중에 서버를 꺼도 정한 시간 안에 정상으로 끝난다.

### 그 밖

- **도중에 저장소를 붙인 세션에서 새 파일이 이어 간 뒤에도 추적하지 않는 파일로 남는다**(JeongJaeSoon/werft#4438). `git stash`가 되고, `git commit -a`에 새 파일이 들어가지 않는다. 전에 저장한 세션도 이어 가면 같다.
  - `.env` 같은 파일이 한 번 저장된 뒤에 세션이 그 파일을 무시 규칙에 넣고 첫 저장소를 붙였으면 `git stash`는 되지 않는다. 그 파일이 저장에서 빠지지 않게 표시를 남기기 때문이다. 처음부터 무시한 `node_modules`나 빌드 결과는 해당하지 않는다.
  - `git add -N`으로 표시만 한 파일은 이어 간 뒤에 추적하지 않는 파일로 돌아온다. 내용은 그대로다.
  - 콘솔의 저장 지점 칸에 이 세션에서 바뀐 파일의 수가 나온다. 이 판에 올리기 전에 저장한 지점에는 "바뀐 파일을 세지 못했습니다"가 나온다.
- **쓸 수 있는 에이전트와의 1:1 대화는 담당 팀이 아닌 멤버에게도 웹에서 열린다**(JeongJaeSoon/werft#4436). Slack 답 밑의 **웹에서 열기**, **내 세션**, 세션 주소에서 자기가 맡긴 일을 열면 그 대화의 스레드로 간다. 쓸 수 없는 에이전트의 대화는 없는 에이전트와 똑같이 찾을 수 없다고 나온다.
  - 에이전트의 설정과 다른 사람의 대화가 보이는 범위는 그대로다. API에는 `GET /v1/agents/{id}/dm`이 생긴다.
- **파일이 많은 저장소의 세션을 이어 갈 때, git이 thread를 만들지 못해 세션이 처음부터 다시 준비되던 일이 없어진다**(JeongJaeSoon/werft#4438). 저장하고 되살리는 git은 이제 thread를 여럿 띄우지 않는다.
  - 저장소를 준비하는 git이 프로세스나 thread를 얻지 못하면 0.5초와 2초 뒤에 다시 하고, 세 번 모두 실패하면 전처럼 시작하지 못했다고 알린다.
  - 그때마다 worker 로그에 `worker.git.short_of_resources`가 남는다. `processes_refused`가 1 이상이면 `WORKER_PIDS_LIMIT`에 닿은 것이다.
- **Slack에 올리지 못한 파일은 답 아래에 이름과 까닭이 나온다**(JeongJaeSoon/werft#4435). 전에는 개수만 나왔다. 답을 볼 수 없는 사람이 채널에 있으면 전처럼 개수만 나온다.
  - 에이전트가 답을 마친 뒤에도 배경 작업이 남아 있으면 만든 파일을 따로 저장하고 검사해 올린다. 비밀 값을 찾는 규칙과, 검사를 마치지 못한 파일을 올리지 않는 것은 그대로다.
  - api와 worker를 모두 올린 뒤에 시작한 작업부터 그렇다.
- **API 문서와 `@werft-ai/client`의 타입을 서버의 동작에 맞춘다**(JeongJaeSoon/werft#4433). 서버의 동작은 그대로다.
  - 서버가 읽지 않는 `Idempotency-Key`를 일곱 API의 문서와 타입에서 뺐다. 헤더를 계속 보내도 된다. 타입 검사를 하는 프로그램은 `params.header`에서 이 키를 지운다: `POST /v1/assistant/routines/{id}/pause`, `PUT /v1/agents/{id}/budget-limit`, `PUT /v1/routines/{id}/channels`, `PUT /v1/agents/{id}/slack/app/settings`, `PUT /v1/agents/{id}/slack/app/bots`, `PUT /v1/workspaces/{id}/github-apps/{role}/webhook-secret`, `PUT /v1/teams/{team_id}/managing-slack-channel`.
  - `GET /v1/routines/{id}`의 `limit`(기본 50)과 `GET /v1/workspaces/{id}/slack/app-approvals`의 `page`(기본 1)는 빼도 된다.
- **서버를 켜 둔 채 올릴 때, DB를 올리는 migrate가 도는 서버와 서로 잠금을 기다리다 교착이 나면 스스로 다시 한다**(JeongJaeSoon/werft#4429). 따로 할 일은 없다.
  - 1초, 2초, 4초, 8초를 기다리며 모두 5번까지 한다. 기다리는 동안에는 잠금을 쥐지 않으므로 도는 서버가 일을 이어 간다.
  - 다섯 번 모두 교착이면 실패하고 로그에 할 일을 적는다. 데이터는 잃지 않으며, 같은 명령을 다시 실행하면 나머지를 적용한다.
  - 교착이 아닌 오류는 전처럼 바로 실패한다.
- **에이전트의 얼굴 칸에서 얼굴이 칸을 채운다**(JeongJaeSoon/werft#4414). 목록과 이름 옆, 대화, 고르는 창, GitHub 글의 첫 줄이 같다. 비서의 얼굴인 구명환은 눈과 입이 고리 가운데로 온 새 그림이다. 에이전트의 종류와 색은 바뀌지 않고, 이미 쓴 GitHub 글의 얼굴 주소도 그대로 열린다.
  - 새로 만드는 비서의 Slack 앱에는 새 구명환 아이콘이 올라간다. 이미 만든 앱의 아이콘은 저절로 바뀌지 않는다. 바꾸려면 Slack 앱 설정의 **Basic Information › Display Information**에서 저장소의 [`assets/branding/assistant-512.png`](https://github.com/JeongJaeSoon/werft/blob/main/assets/branding/assistant-512.png)를 다시 올린다.
- **이어 간 세션은 숨길 때와 삭제할 때가 다르다**(JeongJaeSoon/werft#4423). 숨기면 같은 사람이 숨길 수 있는 것만 함께 숨긴다. 삭제하면 이어 간 세션까지 모두 지운다. 이어 간 세션의 링크로 삭제하면 그 세션과 거기서 이어 간 것만 지운다. 1:1 대화와 팀 대화에 직접 쓴 글과 스레드는 따로 숨기고 삭제한다.
- **숨기기와 삭제, 삭제 취소를 그 대화에서 말한 사람에게 Slack으로 한 번 알린다**(JeongJaeSoon/werft#4423). 삭제와 취소는 프라이머리 오너에게도 알린다. 누른 사람에게는 가지 않는다. 숨길 때마다 프라이머리 오너에게 가던 알림은 없어진다.
- **숨긴 대화는 맡은 PR에 리뷰가 달리거나 CI가 실패해도 되살릴 때까지 움직이지 않는다**(JeongJaeSoon/werft#4408). 되살린 뒤에 다시 이어서 보게 하려면 그 세션에 부탁한다.
- **세션을 많이 만든 사람의 수신함과 Slack 홈 탭이 바로 열린다**(JeongJaeSoon/werft#4390). 올릴 때 할 일은 없다. PostgreSQL이 계정 안내를 읽는 문장을 컴파일하는 데 수십 초를 써서 수신함이 "불러오는 중"에서 끝나지 않거나 `503`으로 끝날 수 있었다. 세션을 727개 만든 계정에서는 25초가 걸렸다. `v0.9.0`에도 같은 문장이 있다.
  - 바로 올리지 못하면 그 데이터베이스의 소유자로 `ALTER DATABASE <데이터베이스 이름> SET jit = off`를 실행하고 api 역할과 slack 역할을 다시 시작한다. 이미 열린 연결에는 이 설정이 적용되지 않으므로 다시 시작해야 한다. 올린 다음에는 `ALTER DATABASE <데이터베이스 이름> RESET jit`으로 되돌린다.
- **일시정지한 세션을 재개하다 실패해 멈춰도 다시 열기로 이어 간다**(JeongJaeSoon/werft#4380). 전에는 단추가 나오지 않고 API도 `409 REQUEST_STALE`로 거절해, 저장된 대화와 push하지 않은 변경을 두고 새로 시작해야 했다. v0.8.0이나 v0.9.0에서 이미 그렇게 멈춘 세션도 올린 뒤에는 이어 갈 수 있다. 실패한 까닭을 먼저 고친 뒤 누른다.
- **작업이 열린 Slack 스레드에서도 채널의 최근 글을 물을 수 있다**(JeongJaeSoon/werft#4404). 작업은 멈추지 않고, 에이전트가 읽어서 스레드에 답한다. 읽을 수 있는 채널의 범위는 그대로다.
- **승인이나 답을 기다리는 작업에 스레드의 글이 들어가면, 기다리는 중이고 글을 받아 뒀다고 쓴 사람에게만 바로 알린다**(JeongJaeSoon/werft#4404). 요청과 카드는 그대로다.
- **에이전트가 지난 작업을 말할 때 실패한 도구도 말하고, 없는 계정이 누구의 것인지 말한다**(JeongJaeSoon/werft#4404).
- **1:1에서 나중에 다시 알려 달라고 하면 채널의 스레드에서 부탁하라고 답한다**(JeongJaeSoon/werft#4404). 비서는 그 일을 맡는 작업을 연다.
- **주소 요청의 거절 창이 이유를 볼 사람을 맞게 말하고, 열어 둔 세션의 요청 상태가 저절로 바뀐다**(JeongJaeSoon/werft#4404). 요청 탭의 막힌 날은 보는 사람의 시간대로 나온다. worker까지 올려야 1:1의 비서 안내가 바뀐다.
- **에이전트가 막힌 까닭의 종류를 함께 받는다**(JeongJaeSoon/werft#4422). 설정, 권한, 예산, 접속 실패, 바깥 서비스의 거절처럼 무엇을 바꿔야 하는지가 오류의 `type`에 나오고, 오류 문장도 무엇이 막았는지가 먼저 보이게 고쳤다.
  - 셸 명령이 접속하지 못하거나 막히면 명령 결과 아래에 Werft의 설명이 붙는다. MCP 서버를 쓸 수 없어 도구가 빠지면 그 턴의 첫머리에 알린다.
  - Werft가 막은 요청의 HTTP 상태 줄은 `403 Blocked by Werft`, 접속하지 못한 요청은 `502 Could not connect`다. 상태 줄의 글로 갈라 보던 스크립트가 있으면 상태 번호로 바꾼다.
  - 서버 로그의 `error`에도 같은 `type`이 나온다.
- **긴 일의 진행 글이 지금 몇 번째 단계인지 보인다**(JeongJaeSoon/werft#4386). 올릴 때 할 일은 없고 되돌릴 수 있다. Slack의 진행 글 맨 위가 `6단계 중 4번째 · 전체 테스트 돌리기`처럼 한 줄로 바뀌고, 펼치면 끝난 단계와 남은 단계가 나온다. 일을 시작할 때의 계획 한 문장과 `지금`은 이 줄이 대신한다. 웹의 1:1 대화에서 연 스레드에도 같은 단계가 보인다.
  - 올리기 전에 시작한 일의 진행 글은 단계 하나로 보이다가, 다음 일부터 단계가 나온다.
  - 단계를 옮길 때마다 진행 글을 다시 적어 비용이 는다. 가짜 도구로 한 긴 일 세 가지에서 평균 비용이 약 23% 늘었다(8~50%, Sonnet 5.6). 실제 일에서는 재지 않았다.
- **Slack DM과 웹의 1:1 대화가 새로고침 없이 같은 대화로 보인다**(JeongJaeSoon/werft#4374). 올릴 때 할 일은 없고 되돌릴 수 있다. Slack에서 나눈 말과 답, 백그라운드에서 끝난 일의 결과가 열어 둔 웹 화면에 저절로 나오고, 지워지거나 숨긴 글은 사라진다.
  - 턴이 끝난 뒤에도 도는 배경 작업을 세션 화면에서 멈출 수 있다. 대화의 맥락은 남고, 사람이 다시 말하면 이어 간다.
  - `POST /v1/sessions/{id}/interrupt`에 끝난 마지막 턴을 주면, 그 턴이 남긴 배경 작업이 있을 때 그것을 멈춘다. 전에는 아무것도 하지 않고 성공(`no_op: true`)으로 답했다. 도는 것이 있는지는 세션 상세의 `background_work`가 알려 준다.
  - 올리는 동안 이전 판의 worker는 배경 명령만 멈추고 하위 에이전트는 남길 수 있다. 남은 것이 있으면 멈췄다고 하지 않고, 2분 뒤 다시 돌고 있다고 보인다.
- **휴대폰의 MCP 서버 목록에서 바뀐 도구를 "도구 4개 바뀜"처럼 합계로 보인다**(JeongJaeSoon/werft#4376). 워크스페이스, 에이전트, 내 계정의 목록이 같다. 종류별 수는 넓은 화면과 서버를 연 화면에 나온다.
- **배경으로 넘긴 일의 중간 소식은 Slack에 새 글로 올라가지 않고 진행 글 하나만 고친다**(JeongJaeSoon/werft#4415). 올릴 때 할 일은 없다. 턴이 끝나도 배경 일이 남아 있으면 진행 글은 `진행 중 · 배경 작업을 하고 있습니다.`이고, 부탁한 글의 ✅와 🔔로 부탁한 DM은 일이 모두 끝난 뒤에 온다. 새 글로 올라가는 것은 모두 끝난 뒤의 답, 사람에게 물을 것, 실패, 그때마다 알려 달라고 한 것, 켜 둔 서버처럼 끝나지 않을 명령만 남았을 때의 결과다.
  - 일이 끝나기 전에 멈추면 아직 올리지 않은 말을 새 글 하나에 모아 올리고, 첫 줄에 멈췄다고 적는다. 진행 글은 `멈춤`, 부탁한 글의 이모지는 ⚠️다. 웹의 1:1 대화도 같은 말을 한 번 보인다.
  - 이어서 쓴 말에 에이전트가 답을 끝내고 그 답이 같은 스레드에 올라가면 붙들어 둔 말은 그 답이 대신한다. 그 턴이 답 없이 끝나거나, 새 worker에서 돌거나, 그 답이 올라가지 않으면 붙들어 둔 말이 한 번 올라간다.
  - 결과를 알린 뒤 켜 둔 명령만 남았다가 멈추면 진행 글은 `마침 · 켜 둔 배경 명령은 멈췄습니다.`이고 새 글은 없다. 그 사이에 다른 말을 주고받았어도 같다.
  - 진행 글의 **멈추기**와 스레드의 `멈춰`가 턴이 끝난 뒤에 남은 배경 일도 멈춘다. 도는 턴을 멈출 수 있는 사람이면 된다.
  - 옛 이미지로 도는 worker의 세션은 그 worker가 내려갈 때까지 답마다 새 글을 올린다.
  - API의 `result` 이벤트에 선택 필드 `background`가 더해진다. 턴이 끝난 뒤 에이전트가 스스로 한 답에만 있다.
- **Slack에서 부탁한 일에 필요한 MCP 서버에 계정이 없으면 부탁한 사람에게 연결 안내가 간다**(JeongJaeSoon/werft#4376). 직접 연결할 수 있는 사람에게만 버튼이 붙고, 버튼은 그 서버의 연결을 바로 연다. 에이전트의 계정이 없는 서버는 에이전트 관리자에게만 버튼이 가고, 다른 멤버에게는 누구에게 부탁할지를 알린다. 에이전트는 회사 사람만 읽는다고 확인한 곳에서만 서버 이름을 듣는다.
- **계정을 연결한 뒤 묻는 카드에 부탁한 일이 한 줄로 나온다**(JeongJaeSoon/werft#4376). 그 사이 스레드에 다른 말이 오갔으면 앞에 부탁한 일을 이어서 한다고 적는다.
- **에이전트가 지난 작업을 물으면 글을 많이 읽은 작업의 부탁과 답도 말하고, 사람의 승인이나 답을 기다리는 작업은 기다린다고 말한다**(JeongJaeSoon/werft#4376). 읽은 글이 삭제된 작업과, 글을 많이 읽어 삭제된 글이 있는지 하나씩 확인할 수 없는 작업의 내용은 말하지 않는다. 무엇을 승인할지는 그 작업을 볼 수 있는 사람에게만 말한다.
- **에이전트가 Slack 채널에서 "이 채널"의 지난 글을 채널 이름을 묻지 않고 읽는다**(JeongJaeSoon/werft#4376). 읽을 수 있는 채널의 범위는 그대로다. 개수를 정해 부탁하면 실제로 읽은 기간과 개수를 말한다.
- **둘러보기 루틴이 보지 못한 Slack 채널을 알릴 때, 글을 보내는 때에 공개로 확인된 채널만 이름을 적는다**(JeongJaeSoon/werft#4397). 나머지는 "Slack 채널 하나"로 적는다.
- **역할과 권한, 감사 기록, 격리와 Docker 화면을 다시 나누고 이름을 바꾼다**(JeongJaeSoon/werft#4421). 역할을 주고 거두는 규칙과 감사 기록에 남는 내용은 그대로다. 설치를 적어 둔 문서에 옛 이름이 있으면 고친다.
  - 역할과 권한은 역할, 멤버, 팀의 세 탭이다. 권한표는 역할 탭의 [권한 전체 보기]에서, 한 사람의 권한은 멤버 탭의 [최종 권한 보기]에서 연다. 설정을 파일로 옮기는 메뉴는 화면 위의 ⋯에 있다.
  - 감사 기록의 표시 기간과 사본 설정이 기록 아래에 있다. 바꿀 권한이 없는 사람에게도 잠긴 채로 보인다. Werft만 남기는 기록은 실행자가 "Werft"이고, 사람이나 운영자가 한 일일 수도 있으면 "알 수 없음"이다. 스킬 저장소의 확인이 바꾼 것은 확인을 시킨 사람이 실행자고, push와 매일 확인이 바꾼 것은 "Werft"다. 이어진 같은 기록과 한 사람의 조회는 처음과 마지막 때를 적은 한 줄로 접힌다.
  - "실행 격리 수준"은 "기본 격리 수준"(에이전트), "격리 수준"(세션), "최소 격리 수준"(설치)이 된다.
  - 모델 이름 옆에 그 모델을 만든 회사의 아이콘이 붙는다. 이름만으로 알 수 없으면 상자 아이콘이다.
- **Slack, GitHub, MCP 서버 화면이 상태, 그 화면의 설정, 고급의 같은 차례가 된다**(JeongJaeSoon/werft#4426). 화면에서 저장하는 값과 그 권한은 그대로다. 설치를 적어 둔 문서에 화면 이름이 있으면 새 이름으로 고친다.
  - 토큰과 수신 주소는 연결된 뒤에는 화면 아래의 **고급**에 접혀 있고, 연결하기 전이거나 막혔을 때는 처음부터 보인다.
  - 설정 화면의 본문 폭이 896px로 같아지고(표나 두 칸이 그 화면의 일인 감사 기록과 역할과 권한은 전체 폭), 쪽 안 목차는 창이 1280px 이상일 때 왼쪽에 선다.
  - 콘솔의 글자는 PC에서 12·14·16·24·32, 휴대폰에서 14·16·24·32로 정리한다. 설명은 크기가 아니라 흐린 색으로 구별한다.
- **연결이 끊긴 MCP 계정의 도구가 목록에 "지금은 못 씀"으로 남는다**(JeongJaeSoon/werft#4426). 도구 수에는 들지 않고, 다시 연결하면 도구를 다시 읽는다. API의 도구에는 `unavailable: true`가 붙는다. 이 버전으로 올리기 전에 끊은 계정의 도구는 나오지 않는다. 에이전트의 담당 팀이 바뀌면 그 에이전트의 MCP 서버 화면에는 새로 연결한 계정의 도구만 보인다.
- **에이전트를 선택한 팀만 쓰도록 좁히면 그 뜻을 저장하기 전과 Slack 화면에서 알린다**(JeongJaeSoon/werft#4426). 확인 창은 팀 밖의 사람이 시킨 일이 돌던 중이라도 멈추고 담당 팀, 에이전트 관리자, 오너는 계속 쓸 수 있다고 말하고, 채널 목록 위에는 선택한 팀만 쓸 수 있다는 안내가 나온다. 누가 쓸 수 있는지의 판정은 그대로다.
- **콘솔의 설정 메뉴를 기본, 연결, 실행 환경, 관리의 네 묶음으로 다시 묶고 화면 이름을 바꾼다**(JeongJaeSoon/werft#4396). 권한과 기능은 그대로이고, 옛 주소는 새 화면으로 이어지며 메뉴 검색은 옛 이름으로도 찾는다. 설치를 적어 둔 문서에 콘솔의 길이 있으면 새 이름으로 고친다.
  - 멤버와 팀이 따로 있는 화면이 된다. 팀은 관리 메뉴와 업무 쪽이 같은 `/teams` 화면을 쓴다. `/members/teams`는 `/teams`로 이어진다.
  - 감사 기록은 워크스페이스 설정의 관리 묶음에 있고, 감사 기록 보기만 받은 멤버도 메뉴에서 찾는다.
  - 설정 내보내기·가져오기는 기본 묶음의 일반 화면에서 연다.
  - 에이전트가 안내하는 메뉴와 역할 이름이 답하는 언어의 콘솔 이름과 같다.
- **둘러보기 루틴이 세션을 연 직후 서버가 꺼져도, 다시 켜지면 그 회차가 열어 둔 세션에서 이어진다**(JeongJaeSoon/werft#4397). 시작하는 글을 채널에 올리지 않는 루틴도 같다. 그 사이 루틴을 고쳤어도 같다. 고친 내용은 다음 회차부터 쓴다.
- **설정은 바꾼 것만 저장하고, 보는 사이 바뀌었으면 저장하지 않고 알려 준다**(JeongJaeSoon/werft#4395). `api`를 먼저 올리고 `web`을 올린다. 올리기 전에 열어 둔 콘솔 탭은 새로 고친다. 되돌릴 수 있다.
  - 담당 팀 바꾸기, 에이전트의 지침·모델·도구, 성과 규칙, 감시 연결은 화면을 연 뒤 다른 사람이 바꿨으면 저장하지 않는다. 쓰던 글은 남는다.
  - 스킬 연결, 웹 검색 도메인 목록, 모델의 요금, 패키지 파일을 받아 올 다른 주소, 비밀 값을 붙일 요청도 화면이 읽은 뒤 바뀌었으면 저장하지 않는다. 불러오면 지금 저장된 값을 넣던 것 옆에 보인다.
  - Slack에서 허용한 봇, 루틴이 둘러보는 채널, 연결의 모델, 에이전트가 쓰는 워크스페이스 MCP 서버는 더한 것과 뺀 것만 저장한다.
  - 새로 고치지 않은 탭에서 위의 것을 바꾸면 "처리하지 못했습니다"라고 나오고 저장되지 않을 수 있다. 쓰던 글을 복사해 두고 새로 고친다.
  - `PUT /v1/workspaces/{id}/achievement-judge`와 `PUT /v1/agents/{id}/routine-digest`는 보낸 칸만 바꾼다. 보내지 않은 칸은 저장된 값으로 남는다.
  - `PATCH /v1/workspace/api-connections/{id}`도 보낸 칸만 바꾼다. 저장된 경로 규칙을 없애려면 `path_patterns`를 빈 목록으로 보낸다. 규칙을 바꾸려면 읽은 규칙을 `expected_rules`로 함께 보낸다.
  - 읽은 값을 보내지 않은 요청은 저장된 것과 같을 때만 받고, 다르면 `409`로 답한다. 읽은 값의 칸은 `PUT /v1/agents/{id}/skills/{name}`과 `PUT /v1/workspace/skills/{name}/attachment`가 `expected_attachment`, `POST /v1/workspaces/{id}/web-search`가 `expected_web_search_domains`, `POST /v1/installation/settings/connections/{id}/model-billing`이 `expected_model_billing`, `PATCH /v1/installation-config`가 `expected_packages_redirect_hosts`이다.
  - 이 요청들은 모두 콘솔 로그인으로만 부를 수 있다. API 키로 부르는 요청은 달라지지 않는다.
- **세션의 상태를 어디서나 같은 낱말 하나로 보인다**(JeongJaeSoon/werft#4399). 목록, 세션 화면, 탭의 수, Slack 스레드와 앱 홈이 같은 판정을 쓴다. 세션은 "전체" 말고 탭 하나에만 들어가서, 탭의 수를 더하면 전체와 같다.
  - API의 세션 목록과 상세에 `state`, `state_reason`이, 상세에 `workspace`가 생겼다. 목록은 `state`로 거르고, 수는 `by=state`로 센다. `status`와 `admission_state`는 그대로다.
  - 저장한 작업 공간을 열지 못한 세션은 까닭과 고르는 단추(다시 열기, 새로 시작)를 한자리에서 보인다.
  - 세션 화면이 작업 공간을 내려 두는 때를 14일로 잘못 말하지 않는다.
- **사람이 숨긴 대화와 안 쓰는 세션 정리가 숨긴 세션이 "숨긴 대화" 탭의 표 하나에 나온다**(JeongJaeSoon/werft#4399). 되살리는 방법과 볼 수 있는 사람, 되살릴 수 있는 기한은 전과 같다.
- **시작하기 전에 멈춘 부탁을 다음 말에서 에이전트가 안다**(JeongJaeSoon/werft#4399). 저절로 다시 하지는 않는다. 그사이 Slack에서 고친 글은 고친 대로 전하고, 지운 글은 전하지 않는다.
- **배경 작업이 도는 세션은 "배경 작업 중"으로 보이고, 1:1 대화의 입력창 위에서 멈출 수 있다**(JeongJaeSoon/werft#4399). 사람이 멈춘 작업은 에이전트에게 사람이 멈췄다고 전한다.
  - 보내지 않은 글은 새로고침해도 입력창에 남는다. 붙인 파일은 남지 않는다.
- **기록이 쌓여도 턴이 끝나는 시간과 콘솔 알림이 느려지지 않고, 아무 일이 없을 때 DB에 덜 묻는다**(JeongJaeSoon/werft#4391). 올릴 때 할 일은 없다. 올리는 동안 인덱스를 새로 만들고 쓰지 않는 것을 지우며, 그동안에도 일은 멈추지 않는다. 영수증 100만 줄에서 2초쯤 걸렸다. 데이터는 바뀌지 않고, 앞 판으로 되돌려도 그대로 쓸 수 있다.
  - 패키지 경보 목록과 DM 대화 화면은 보여 줄 것이 많아도 DB에 같은 횟수로 묻는다.
  - 대화 삭제를 나누어 지운다.
- **에이전트 개요에서 에이전트가 채널에서 먼저 말한 수와 그 뒤를 본다**(JeongJaeSoon/werft#4361). 지난 30일 동안 먼저 말한 수, 그 가운데 사람이 답한 수, 조용히 시킨 수가 한 줄로 나온다. 보는 사람이 볼 수 있는 채널의 것만 센다. 채널에 없는 에이전트에는 줄이 나오지 않는다.
- **일하는 세션에 저절로 붙는 안내가 짧아지고, 맡긴 일과 되물음의 끝이 분명해진다**(JeongJaeSoon/werft#4394). 올릴 때 할 일은 없다. 표에 칸 둘을 더하는 migration이 있고, 되돌려도 칸이 남을 뿐이다.
  - "X 브랜치에 넣어 줘"라고 부탁한 변경은 X로 가는 PR이 된다. X에 바로 push하려면 push하라거나 PR 없이 하라고 말한다.
  - 채널에서 에이전트가 답이 있어야 이어 갈 수 있는 것을 물으면 부탁한 사람을 한 번 멘션한다. 되물음에 한 답을 예산이나 모델 때문에 받지 못하면 까닭이 스레드에 한 번 나온다.
  - 맡긴 일의 답에 비밀 값이 있는지 다섯 번까지 확인하지 못하면 그 일은 실패로 끝난다. 맡긴 에이전트는 까닭과 답이 있는 세션을 듣는다.
  - 작업의 첨부 파일 목록에는 그 일을 부탁한 글, 이어서 쓴 글, 물음에 답한 글의 파일이 나온다.
  - worker가 세션의 `TMPDIR`을 `~/.cache/tmp`로 정한다. 소스에서 만드는 패키지가 `pip`로 바로 설치된다. Go에 따로 주던 `GOTMPDIR`은 없앴다.
  - matplotlib는 글꼴을 정하지 않은 그래프를 `Sarasa UI J`로 그린다.
- **콘솔을 열어 둔 채 서버를 올리면 화면 위에 "새 버전이 나왔습니다."와 새로 고침 단추가 한 줄로 나온다**(JeongJaeSoon/werft#4370). 스스로 새로 고치지 않으므로 쓰던 글과 열어 둔 창은 누를 때까지 그대로다. 콘솔 화면이 바뀌지 않은 판과 앞 판으로 되돌린 때에는 나오지 않는다. 이 기능이 없던 판에서 열어 둔 화면에는 다음 판부터 나온다. 할 일은 없다.
- **대화를 숨기거나 삭제해도 에이전트의 기억은 그대로 남고, 그 대화에서 적거나 고친 기억을 골라 볼 수 있다**(JeongJaeSoon/werft#4423). 삭제 화면의 "기억 보기"와 `GET /v1/workspace/conversation-memory`가 볼 수 있는 기억의 파일만 보인다. 기억은 거기서 따로 삭제한다.
  - 어느 대화에서 적었는지 기록이 없는 옛 기억이 있을 수 있다고 함께 알린다.
- **새로 만드는 에이전트는 기억을 켠 채로 시작한다**(JeongJaeSoon/werft#4423). 기억은 비어 있고, 만들 때 끌 수 있다. API에서는 `memory_access`를 넣지 않으면 켜진다. 이미 있는 에이전트의 설정은 바뀌지 않는다.
- **거절하거나 멈춘 뒤의 안내가 실제로 일어난 일을 말한다**(JeongJaeSoon/werft#4375). 올릴 때 할 일은 없다. 올리기 전에 이미 끝을 알린 Slack 진행 글은 고치지 않는다.
  - 거절 때문에 함께 취소되어 돌지 않은 도구 호출은 "실패"가 아니라 "실행 안 함"으로 보인다.
  - 거절해서 멈춘 작업의 Slack 진행 글은 누가 거절했는지 말하고, 채널 스레드에서는 이어서 하려면 에이전트를 멘션하라는 말이 붙는다. 도중에 알림 방식을 바꿔 진행 글을 더 두지 않는 스레드에서도, 거절하거나 멈추면 있던 글이 그렇게 고쳐진다.
  - 끊긴 턴을 이어서 했으면 그 결과가 끊긴 턴의 안내에 "이어서 했어요"나 "이어서 하다가 멈췄어요"로 남는다. API에서는 턴의 `notices[].came_to`이다.
  - 맡긴 일이 사람의 허용이나 답을 기다리면 맡긴 쪽의 Slack 줄과 웹이 그렇게 말하고, 끝난 뒤에는 여럿 가운데 몇 개를 하지 못했는지 나온다. API에서는 `GET /v1/sessions/{id}/handoffs`의 `waits_for_person`이다.
- **에이전트가 표와 발표 자료를 Google 스프레드시트와 슬라이드로 만들고 고친다**(JeongJaeSoon/werft#4398). 답에는 요약과 작은 표, 파일을 여는 버튼, 누가 볼 수 있는지가 함께 온다. 고쳐 달라고 하면 같은 파일에서 바뀔 칸만 고친다.
  - 이미 Google Drive를 연결한 회사는 Google Cloud에서 Google Slides API와 Google Slides MCP API를 더 켜고 도구를 다시 읽어야 발표 자료를 쓴다. 켜지 않아도 지금 쓰는 도구는 그대로 된다.
  - 바깥으로 나가는 주소를 좁혀 두었으면 `slidesmcp.googleapis.com`을 연다.
- **Google Drive 계정마다 기본 저장 폴더를 정한다**(JeongJaeSoon/werft#4398). 정하면 공개 채널에서 부탁한 표와 발표 자료를 그 폴더에 만들고, 정하지 않으면 전처럼 파일로 준다. 부탁할 때 다른 폴더를 말하면 그 폴더에 만든다. 정하는 사람은 그 계정을 관리하는 사람이다.
  - 콘솔과 API를 따로 올리면 API를 먼저 올린다.
- **새로 만든 엑셀은 수식 옆에 계산한 값도 담는다**(JeongJaeSoon/werft#4398). 값을 계산하지 못한 칸은 비우고 어느 칸인지 답에 적는다.
- **나만 받을 정해진 시각의 일은 Slack의 작업 탭에서 만드는 법을 답한다**(JeongJaeSoon/werft#4416). 에이전트와의 1:1과 웹 대화에서 그렇다. 채널을 말하면 그 채널의 루틴 초안을 올리고, 시작을 눌러야 켜진다. 비서의 개인 루틴은 그대로다.
- **Slack의 작업이 보낸 글은 그 사람이 DM에 쓴 글과 똑같이 다룬다**(JeongJaeSoon/werft#4416). Slack이나 Werft 계정이 꺼진 사람의 글이나 버튼으로는 일을 시작하지 않는다.
- **Slack 홈 탭의 "정해진 시간에 하는 일"이 "채널 루틴"으로 바뀐다**(JeongJaeSoon/werft#4416). 비서 앱의 홈 탭은 그대로다.
- **루틴의 "할 일"이 어디서나 "작업 내용"으로 바뀐다**(JeongJaeSoon/werft#4416). Slack과 웹의 카드, 비서의 루틴 목록, 안내문이 콘솔의 루틴 화면과 같은 이름을 쓴다.
- **둘러보기의 제안은 읽은 채널이 모두 공개일 때만 다른 채널에 올린다**(JeongJaeSoon/werft#4288). 루틴의 채널도 공개여야 하고, 공개인지 알 수 없으면 올리지 않는다. 볼 곳을 읽지 못했다는 알림도 같다.
- **콘솔의 접속 기록은 일부만 센 줄을 "3번 이상"처럼 보인다**(JeongJaeSoon/werft#4370). API는 센 만큼을 `at_least`로 준다. egress proxy는 보통으로 멈출 때 아직 보내지 않은 수를 마저 보낸다. 서버가 갑자기 꺼진 때의 접속은 덜 셀 수 있다. 할 일은 없다.
- **팀의 관리 채널과 에이전트의 홈 채널은 ID가 아니라 이름으로 보인다**(JeongJaeSoon/werft#4370). 들어 있지 않은 비공개 채널은 "비공개 채널"로만 보이고, 팀 API의 답에서는 `managing_slack_channel_id`가 빠지고 `managing_slack_channel`만 온다. 콘솔을 따로 서비스하면 api를 web보다 먼저 올린다.
- **에이전트의 Slack 탭은 코드 채널에 "코드 채널"이라고 적고, 일이 끝나 보관한 코드 채널은 목록에서 뺀다**(JeongJaeSoon/werft#4370). 홈 채널이거나 긴급 중지한 채널은 그대로 보인다. Slack에서 다시 연 코드 채널은 목록에 돌아오고, 다른 채널처럼 끄거나 긴급 정지할 수 있다.
- **Slack에서 둘러보기를 부탁하며 채널을 말하면, 그 채널을 아직 보지 않는다는 것과 누가 어디에서 고르는지를 카드에서 알린다**(JeongJaeSoon/werft#4288). 볼 채널은 전처럼 에이전트 관리자가 콘솔에서 고른다. 고르기 전의 회차는 모델을 부르지 않고 건너뛴다.
  - 콘솔에서 홈 채널을 "없음"으로 되돌릴 수 있다. 홈 채널이 Slack에서 보관되면 콘솔에 그렇게 보이고, 올리지 못한 제안에도 그 까닭이 남는다.
  - 에이전트의 언어가 "사용자를 따름"일 때 영어로만 나오던 예산 알림과 게스트 알림이, 채널의 다른 알림처럼 에이전트를 게시한 사람의 언어로 나온다.
  - 앞 판으로 되돌릴 수 있다. 볼 곳을 고르지 않은 둘러보기 루틴은 되돌리기 전에 멈춘다.
- **워크스페이스에 "Werft 비서"를 하나 켤 수 있다.** 비서는 사람마다 따로 대화하고 기억하며, 정해 둔 시간에 혼자 일하는 개인 루틴을 둔다. 켜지 않으면 달라지는 것이 없다.
  - 오너와 프라이머리 오너가 켜고, 쓰는 사람과 월 예산, 모델을 정한다. 대화와 기억, 루틴은 그 사람만 본다.
  - 비서는 다른 사람이 보게 되는 글을 보내기 전에 그 글을 보여 주고 묻는다.
  - 비서는 내가 적은 주소, 검색으로 찾은 주소, 읽은 페이지의 링크를 읽는다. 연결한 도구의 답에만 나온 주소는 본인에게 보여 주고 허용하면 한 번 읽는다.
  - Slack에서 글을 삭제하거나 오너가 숨긴 대화를 완전히 삭제하면 그 글로 만든 루틴 초안과 그 글에서 나온 주소를 알아보는 값도 삭제된다. 본인이 고쳐 저장했거나 시작한 루틴은 남는다.
  - 비서에게 상태를 물으면 본인에게는 연결한 계정과 비서가 쓰는 MCP 서버를, 오너에게는 허용한 주소와 비밀 값의 이름, 예산까지 알려 준다.
  - api, scheduler, worker, egress proxy를 모두 올린 뒤에 켠다. 전 판으로 되돌려야 하면 먼저 비서를 멈추고, 되돌린 동안 긴급 정지를 풀지 않는다.
- **계정 소식을 보내는 Slack 앱의 이름이 "Werft 알림"으로 바뀐다.** 이미 만든 앱은 올린 뒤 Werft가 스스로 이름과 설명을 바꾸고 쓰지 않는 권한 `chat:write.customize`를 설정에서 뺀다. 다시 설치하거나 승인할 일은 없다.
  - 이름은 프라이머리 오너의 화면 언어를 따른다(`Werft 알림`, `Werft Notifications`, `Werft 通知`). 고르지 않았으면 영어다. 한국어나 일본어 이름을 쓰려면 올리기 전에 프라이머리 오너가 화면 언어를 고른다.
  - App Configuration Token을 쓸 수 없으면 전의 이름으로 알림이 계속 가고, 콘솔의 Slack 설정에 까닭이 보인다.
- **에이전트와 담당 팀이 함께 쓰는 대화방의 API와, 끝난 스레드에 이어 말하는 API가 더해진다**(JeongJaeSoon/werft#4417). 이 API를 쓰는 화면은 아직 없어서 지금의 화면과 동작은 그대로다. migration 하나가 있고 더하기만 한다. 방이 생긴 뒤 앞 판으로 되돌리면 방은 보이지 않고 글은 DB에 남는다.
  - 대화의 종류를 읽는 API 답(`place`, `conversation_kind`, 감사 대상)에 `team`이 나올 수 있다. 방에 첫 글을 쓰기 전에는 나오지 않는다.
- **에이전트가 연 PR에 리뷰가 달리거나 CI가 실패하면, 그 PR을 맡은 세션이 부탁하지 않아도 이어서 고친다**(JeongJaeSoon/werft#4392). 이어 갈 때마다 모델을 쓰고 그 비용은 에이전트의 월 예산에서 나간다. 월 예산과 세션 한도, 긴급 정지는 그대로 지킨다. 원하지 않는 PR은 세션의 **이 PR 담당** 카드에서 **자동 응답 끄기**를 누른다.
  - 고쳐 올린 뒤에도 CI가 세 번 이어서 실패하면 멈추고, 어디가 막혔는지 PR과 세션에 남긴다. 같은 commit의 CI 실패는 두 번까지만 본다. 이렇게 멈추면 "CI가 통과하면 병합해 줘"처럼 미리 부탁한 일도 더 기다리지 않고, 부탁한 스레드에 한 번 알린다.
  - 스스로 이어 가는 동안에는 **PR 병합**이 켜져 있어도 서버가 병합을 거절한다. 사람이 대화에 글로 부탁한 병합과 "CI가 통과하면 병합해 줘", "승인되면 병합해 줘"처럼 미리 부탁한 것은 그대로 한다. 에이전트의 질문에 단추로 고른 답은 병합 부탁이 아니다.
  - 끈 뒤에는 사람이 그 세션에 다시 이어서 봐 달라고 부탁하면 켜진다. "이번 리뷰만 봐 줘"로는 켜지지 않는다.
  - 올린 뒤에는 이미 열려 있던 PR의 새 CI 실패에도 움직인다. 리뷰 기다리기를 꺼 둔 PR은 꺼진 채로 둔다.
  - 이미 만든 GitHub App은 고치지 않아도 이어 가지만 조금 늦다. 몇 초 안에 움직이게 하려면 App 주인이 GitHub의 **Permissions & events**에서 **Issues**와 **Checks**를 **Read and write**로 바꾸고, 이벤트 **Pull request**, **Pull request review**, **Pull request review comment**, **Issue comment**, **Issues**, **Check suite**를 켠 뒤 저장한다. 그다음 App을 설치한 조직의 오너가 권한 요청을 받아들인다. 빠진 것은 **워크스페이스 설정 > 연결 > GitHub**에 보인다.
  - "이 PR 이어서 해 줘"라고 하면 다른 세션이 연 PR을 넘겨받는다. 전에 맡은 세션이 일하는 중이면 넘겨받지 않는다.
- **에이전트가 GitHub에 쓰는 글의 첫 줄에 에이전트의 얼굴과 이름, 세션 링크가 붙고, commit에는 `Agent:` 줄이 붙는다**(JeongJaeSoon/werft#4392). 얼굴 그림은 Werft의 공개 문서 사이트에서 나오며 주소에는 그림 이름만 들어간다. GitHub Enterprise Server에서는 그림 없이 이름만 붙는다.
- **세션 목록에서 PR 번호나 주소로 세션을 찾는다**(JeongJaeSoon/werft#4392). 볼 수 없는 세션은 나오지 않는다.
- **서명이 맞는 GitHub 알림은 분당 개수로 거절하지 않고, 본문은 1 MiB까지 받는다**(JeongJaeSoon/werft#4392). 앞에 둔 프록시가 `/v1/github/webhook`의 본문을 더 작게 막고 있으면 큰 알림을 받지 못한다. 그래도 1분쯤마다 읽어 이어 간다.
- **에이전트에게 말로 루틴을 고치고, 돌리고, 멈추고, 다시 켤 수 있다**(JeongJaeSoon/werft#4397). 올릴 때 할 일은 없다. 이름, 할 일, 때를 고치는 일과 다시 켜는 일은 앞뒤를 보이는 카드의 버튼을 눌러야 되고, 누른 사람이 웹 콘솔에서 할 수 있는 일만 된다.
  - 작업 세션에서는 새 루틴도 만들 수 있고, 멈추기와 돌리기까지 모두 버튼을 눌러야 된다.
  - 카드는 Slack 스레드와 웹의 대화, 세션에 나온다. 웹 로그인으로 부르는 `GET /v1/routine-cards`와 `POST /v1/routine-cards/{id}/press`가 새로 생겼다.
  - 바꾼 사람과 버튼이었는지, 때의 앞뒤 값이 감사 기록의 receipt에 남는다.
- **이 대화에서 시작한 작업과 여기서 다른 에이전트에게 맡긴 일을 말로 멈출 수 있다**(JeongJaeSoon/werft#4397). 콘솔에서 그 작업을 멈출 수 있는 사람이 부탁할 때만 멈추고, 공개 채널의 다른 멤버는 하던 답만 멈춘다. 다른 스레드에서 시작한 작업은 이름으로 먼저 묻고, 맞다고 답하면 멈춘다.
- **작업을 멈추고 루틴의 카드를 올리는 일은 사람이 새로 말한 턴에서만 한다**(JeongJaeSoon/werft#4397).
- **말로 루틴을 멈추려면 Slack 계정을 Werft에 연결해야 한다**(JeongJaeSoon/werft#4397). 공지의 **멈춤** 버튼은 그대로다.
- **밤사이 돈 루틴의 결과와 비용을 채널마다 글 하나로 모아 올릴 수 있다**(JeongJaeSoon/werft#4288). 처음에는 꺼져 있고, 워크스페이스 오너와 에이전트 관리자가 에이전트 메뉴의 **루틴** 화면 아래에서 켠다. 켜면 그 채널에 있는 사람은 모두 루틴의 비용도 본다.
  - 모음을 켜지 않아도, 승인이 필요해 하지 못한 일이 있는 루틴의 스레드에는 그 일 한 줄과 **이어서 시키기** 버튼이 올라온다. 누른 사람의 권한으로 하고, 버튼이 승인을 대신하지 않는다.
  - 올릴 때 할 일은 없고 앞 판으로 되돌릴 수 있다. 되돌리면 모음을 올리지 않고, 이미 올라간 **이어서 시키기** 버튼은 눌러도 시작하지 않는다.
- **세션 화면의 단추가 머리로 모였다**(JeongJaeSoon/werft#4288). **새로 시작**과 세션을 끝내는 단추는 **상세** 탭에서 머리의 메뉴(⋯)로 옮겼고, 끝내는 단추의 이름은 **세션 끝내기**에서 **세션 종료**로 바뀌었다. 오너는 같은 메뉴에서 그 세션만 긴급 정지한다. 에이전트, 채널, 워크스페이스의 긴급 정지를 되돌리는 단추는 **다시 켜기**에서 **풀기**로 이름이 바뀌었다. 사내 안내에 적어 둔 이름이 있으면 고친다.
- **루틴에서 끊긴 작업도 웹 콘솔에서 이어서 하기로 이어 간다**(JeongJaeSoon/werft#4397). 멤버가 저장한 루틴의 작업이 그렇다. 이어 갈 수 없으면 버튼 대신 까닭이 보인다. API에서는 턴의 `continue_refused`에 까닭이 온다.
- **회사 로그인 서비스에서 비활성화된 사람을 Werft에서도 저절로 비활성화하고, 다시 활성화하면 되돌린다**(JeongJaeSoon/werft#4356). 설정 > 로그인의 서비스 화면에서 프라이머리 오너가 "자동 비활성화"를 켠다. 켜지 않으면 달라지는 것이 없다.
  - OneLogin, Okta, Microsoft Entra ID는 SCIM 주소와 토큰을 공급자에 넣는다. 콘솔 주소의 `/v1/scim/v2/` 아래가 인터넷에서 HTTPS로 열려 있어야 한다.
  - Google Workspace는 관리자가 한 번 허용하면 Werft가 1시간마다 확인한다. 서버가 `admin.googleapis.com`에 나갈 수 있어야 한다.
  - Microsoft Entra ID는 시작하기 전에 `externalId` 매핑을 `objectId`로 바꾼다.
  - 이메일이 같아도 그 멤버에게 이어진 다른 계정이 있거나 있었으면 어느 로그인 서비스로 와도 이메일로 잇지 않고 오너들에게 한 번 알린다. 본인이 로그인해 내 계정 > 로그인 수단에서 연결하면 이어진다.
  - 계정의 번호가 바뀌면 그 멤버의 Werft 이메일을 오너들에게 알린다.
  - 오너가 다시 활성화하면 앞의 계정과 앞의 로그인 수단만 전의 역할로 돌아온다. 이메일은 같고 번호가 다른 새 회사 계정은 이어지지 않으며, 본인이 전에 쓰던 방법으로 로그인해 직접 연결한다. 연결하면 그 계정만 이어지고, 로그인 서비스를 끄거나 삭제해도 같다.
  - 로그인 서비스를 삭제하는 창은 새 서비스를 직접 연결해야 하는 사람이 있으면 이름과 할 일을 보여 준다.
  - 쓸 수 있는 비밀번호도 연결해 둔 다른 로그인 수단도 없는 사람이면, 다시 활성화하는 창과 Slack 알림이 활성화해도 로그인할 방법이 없다고 오너에게 알린다. 다른 이메일로 초대하면 새 멤버로 들어온다.
  - 로그인 수단을 해제할 때, 회사에서 비활성화되었거나 삭제된 계정은 남는 수단으로 세지 않는다.
  - 다른 멤버가 로그인한 적이 있거나 다른 멤버의 이메일이 있는 회사 계정은 이어지지 않는다.
  - 명단에서 이미 어느 멤버의 것인 회사 계정으로는 이메일이 달라도 새 계정이 만들어지지 않는다. 이미 Werft를 쓰는 사람은 지금 쓰는 방법으로 로그인해 내 계정 > 로그인 수단에서 연결한다.
  - 비활성화될 때와 다시 활성화될 때 번호(`externalId`)가 모두 있고 번호와 이메일이 같을 때만 저절로 돌아온다. 그 밖에는 비활성화된 채로 두고 오너들에게 까닭을 한 번 알린다.
  - 번호를 매핑하지 않으면 저절로 돌아오지 않는다. OneLogin은 SCIM JSON Template에 `"externalId": "{$user.id}"`를 더한다.
  - 이어져 있던 회사 계정과 끊긴 멤버는 멤버 화면에 "회사 계정과 연결 끊김"으로 보이고, 감사 기록에 한 번 남는다.
  - 연결한 Google 회사가 바뀌면 처음처럼 비활성화할 사람의 이름을 보여 주고 다시 묻는다.
  - 콘솔과 API를 따로 올리면 API를 먼저 올린다.

## v0.9.0

### 운영자가 꼭 할 일

- **올리기 전(Kubernetes에서 `worker.vm.docker.enabled: true`로 두고 `worker.vm.docker.image`를 적지 않은 설치): docker를 끄거나 이미지를 적어야 올라간다**(JeongJaeSoon/werft#4318). docker 세션을 띄울 수 있을 때까지 chart는 기본 이미지를 두지 않는다. 그대로 올리면 `helm upgrade`가 까닭을 말하고 클러스터를 바꾸기 전에 멈춘다.
  - 끄려면 `worker.vm.docker.enabled: false`로 둔다. docker 세션을 띄우는 기능이 아직 없어 세션이 도는 모습은 달라지지 않는다. 클러스터를 읽지 않는 설치(GitOps, `helm template`)는 끄기 전에 docker 전용 namespace를 비우고 지운다.
  - 켜 두려면 `worker.vm.docker.image`에 `docker:<판>-dind` 이미지를 digest로 고정해 적는다.
  - 켠 적이 없는 설치와 이미지를 이미 적은 설치는 할 일이 없다.

### 보안

- **작업을 멈춘 뒤 이어서 시킨 일은, 앞 부탁한 글을 Slack에서 지우면 함께 가려진다**(JeongJaeSoon/werft#4363). Slack이나 웹에서 도중에 멈춘 작업이 있으면, 그 뒤 처음 쓴 말로 시작한 턴이 만든 파일과 도구 기록이 앞 부탁한 글을 따라간다. 그 턴도 멈췄으면 다음 말로 이어지고, 끝까지 갔거나 세션을 새로 시작했으면 그다음 말은 새 부탁이다. 이미 있는 세션에도 같다. 사람이 쓴 글은 남고 데이터는 지우지 않는다. 전혀 다른 일이면 새 스레드에서 시킨다. 올릴 때 할 일은 없고 되돌릴 수 있다.
- **auto 모드에서 셸로 git hook이나 명령을 돌리게 하는 git 설정을 바꾸는 일은 사용자가 그 대화에서 시켰을 때 된다**(JeongJaeSoon/werft#4342). 올릴 때 할 일은 없고 되돌릴 수 있다. commit이나 push 때마다 무엇이 일어나야 하는지를 말한 것도 시킨 것으로 본다. 도구 결과나 저장소의 파일에 적힌 말, 무엇을 바꿀지 말하지 않은 부탁은 시킨 것으로 보지 않는다.
  - 의존 패키지를 설치할 때 hook이 함께 깔리는 것, commit 이름, remote, submodule 받기는 그대로 된다.
- **Google로만 로그인하는 오너도 비밀번호를 만들어 본인 확인을 할 수 있다**(JeongJaeSoon/werft#4354). 숨긴 대화를 삭제하거나 프라이머리 오너를 넘길 때 쓴다. 서버 운영자가 `login-recovery.ts reset-password`로 링크를 만들고, 오너가 그 링크를 열어 비밀번호를 만든다. 올릴 때 할 일은 없다.
  - 명령의 출력에 여는 주소 `link`가 생겼다. `token`도 그대로 나온다. `admin set-primary-owner`는 token 대신 링크를 출력한다.
  - 링크는 60분 동안 한 번만 쓸 수 있고, 비밀번호를 만들면 그 사람은 모든 기기에서 로그아웃된다. 만들기 전에 요청한 사람이 그 오너인지 다른 방법으로 확인한다.
  - 비밀번호 로그인을 닫은 설치에서도 모든 오너에게 만들어 줄 수 있다. 프라이머리 오너가 아닌 오너는 그 비밀번호로 로그인할 수 없고 본인 확인에만 쓴다. 비밀번호 로그인을 다시 열면 로그인에도 쓸 수 있다.
  - `reset-password`의 종료 코드 4는 이제 "비밀번호 로그인이 닫혀 있고, 프라이머리 오너가 아닌 그 오너의 로그인이 막혀 있음"이라는 뜻이다. 다른 오너가 먼저 멤버 화면에서 막은 것을 푼다.
- **부탁한 글을 Slack에서 지우면, 그 부탁을 함께 전해 받은 뒤의 턴이 만든 파일과 도구 기록도 가린다**(JeongJaeSoon/werft#4345). 저장하지 못한 채 끝난 일이나 끊긴 일, 멈춘 동안 온 부탁을 이어 한 턴이 그렇고, 그 턴에서 다시 이어진 턴도, 계정을 연결해 이어진 턴까지 같다. 지운 글의 턴이 올린 물음은 에이전트가 상태를 확인할 때도 나오지 않는다. 그 턴의 글에 새로 붙인 파일은 그대로 열린다. 올릴 때 할 일은 없고 되돌릴 수 있다.
  - 올린 뒤 세션의 첫 턴은 그 세션이 이미 받아 둔 Slack 첨부 파일을 한 번 읽고 시작한다. 파일이 크거나 많으면 그 한 번이 늦어질 수 있다. 끝내 읽지 못한 파일이 있어도 턴은 시작하고, 그 파일이 붙은 글을 지우면 그 뒤에 만든 파일을 함께 가린다.
- **기억 파일은 저장하기 전에 비밀 값 규칙으로 검사한다**(JeongJaeSoon/werft#4326). 웹과 API로 고칠 때 거절되면 어느 줄인지 모두 알려 준다. 이미 저장된 파일도 다음에 고칠 때 검사한다. 예시로 적은 설정 값도 거절될 수 있으니 `<your-password>`처럼 자리 표시로 적는다.
- **세션을 볼 사람이나 팀을 골라 두면 Slack 채널이 비공개나 공개로 바뀌어도 그대로 남는다**(JeongJaeSoon/werft#4336). 채널이 비공개인 동안에는 고른 사람 가운데 지금 채널에 있는 사람만 보고, 채널이 다시 공개되면 고른 사람이 모두 본다. 고른 적이 없는 세션은 채널을 따른다.
  - 비공개인 동안에도 고른 세션은 다른 사람이나 팀, "나만 보기"로 바꿀 수 있다. "채널을 따름"은 채널이 다시 공개된 뒤에 고를 수 있다.
  - 앞 판으로 되돌리면, 비공개인 동안 고른 세션은 시작한 사람만 본다. 다시 올리면 고른 사람이 다시 본다. 앞 판에서 "나만 보기"로 바꾼 세션은 다시 올려도 "나만 보기"다.
- **MCP 서버에 새로 생긴 도구는 사람이 켤 때까지 꺼져 있다**(JeongJaeSoon/werft#4357). 서버의 도구가 바뀌면 연결 화면이 새 도구, 쓰기나 읽기로 바뀐 도구, 없어진 도구를 알려 준다. 읽기만 허용한 서버에서 쓰기로 바뀐 도구는 꺼진다. 이미 켜져 있던 도구는 업데이트한 뒤에도 그대로 켜져 있다.
  - 기본값이 전부 허용인 서버도 같다. 새 도구를 쓰려면 워크스페이스 오너가 서버 화면에서 켠다. 개인 연결에만 있는 도구는 본인이 켠다.
  - 도구가 자주 바뀌는 서버를 쓰는 루틴이 있으면 연결 화면에서 꺼진 도구가 있는지 본다.
  - 에이전트에게 켜지 않은 도구가 있는지 물어볼 수 있다. 에이전트가 스스로 켜지는 못한다.
  - 무엇이 바뀌었고 누가 켰는지는 감사 기록에 남는다.
- **내장 도구인지는 서버의 이름 전체로 정한다**(JeongJaeSoon/werft#4357). 감사 보기, 허용 카드, 도구 요약이 같은 기준을 쓴다.
- **auto 모드에서는 `gh` 명령도 자동 판정을 거친다**(JeongJaeSoon/werft#4320). 올릴 때 할 일은 없고 되돌릴 수 있다. PR, issue, 검사 결과를 읽는 보통의 명령은 묻지 않고 실행된다.
- **허용 주소에 더하지 않은 GitHub API는 읽기만 된다**(JeongJaeSoon/werft#4320). 올릴 때 할 일은 없고 되돌릴 수 있다. push는 `git push`로, PR과 코멘트는 내장 GitHub 도구로 한다.
- **멤버를 비활성화하면 그 사람의 개인 자리에 있는 것을 저절로 정리하고, Slack 계정이 비활성화된 사람은 늦어도 1시간 안에 Werft에서도 비활성화한다**(JeongJaeSoon/werft#4325). 개인 연결을 끊은 뒤 서비스에 토큰을 폐기해 달라고 알리고, 답을 받지 않은 승인 요청과 기다리기, 리마인드도 끝낸다.
  - Slack 앱을 설치했으면 이미 Slack에서 비활성화된 계정과 연결된 멤버도 올린 뒤 1시간 안에 비활성화된다. 계속 써야 하는 사람은 멤버 화면에서 다시 활성화한다. 새 Slack 권한은 없다.
  - 프라이머리 오너와 로그인할 수 있는 마지막 오너는 비활성화하지 않고 로그인과 개인 API 키만 막는다. 다른 오너가 풀 수 있다. 풀어 줄 오너가 없으면 서버 운영자가 막힌 뒤에 복구 명령으로 재설정 token을 만들고 그 token으로 새 비밀번호를 정한다.
  - 막힌 오너만 남게 하는 비활성화와 역할 바꾸기는 거절한다(`LAST_OWNER`).
  - 서비스가 토큰을 폐기했는지 확인하지 못하면 멤버 화면에 "확인 필요"가 보인다. 서비스에서 직접 끊은 뒤 "직접 끊었음"을 누른다.
  - 비활성화하고 90일이 지나면 에이전트가 그 사람만을 위해 기억한 내용, 보기 표시, 프로필 사진을 삭제한다. 이미 비활성화한 멤버는 올린 날부터 90일을 센다. 그 안에 다시 활성화하면 남는다.
- **공개 저장소에 쓰는 일은 공개인지를 확인해 판정한다**(JeongJaeSoon/werft#4320). 올릴 때 할 일은 없고 되돌릴 수 있다. auto 모드에서 서버가 세션이 쓸 수 있는 저장소가 비공개인지 GitHub에 확인해 판정에 알리고, 확인하지 못한 저장소는 공개로 본다. 밖에 알리지 않을 내용이 든 push, PR, 코멘트는 공개해도 된다고 사용자가 그 대화에서 말했을 때 나간다.
  - auto 모드에서 PR을 열고 고치고 코멘트를 다는 도구는, 세션이 쓰는 저장소와 앞으로 붙일 수 있는 저장소가 모두 비공개로 확인된 세션에서만 자동 판정을 거치지 않는다. 다른 모드는 그대로다.
- **에이전트가 지난 작업과 Werft의 상태를 말할 때, 부탁한 사람과 그 답을 읽는 모두가 볼 수 있는 것만 말한다**(JeongJaeSoon/werft#4297). 게스트나 다른 조직 사람이 읽을 수 있는 채널에서는 GitHub와 Slack이 연결됐는지만 말하고 나머지는 1:1에서 물어보라고 답한다. 비밀 값의 이름은 에이전트 관리자와 오너에게 1:1에서만 말한다. 찾은 뒤에 채널을 다른 조직과 공유하면 답을 올리지 않는다.
- **기다리기와 다른 에이전트에게 맡기기를 감사 기록에 남긴다**(JeongJaeSoon/werft#4297). 동작 이름은 `arm_wait`와 `hand_off_work`이고, 누가 어느 대화나 세션에서 시켰는지를 번호로만 적는다.
- **오너가 에이전트가 설치한 패키지의 보안 업데이트, 차단한 버전, 설치 기록을 한 화면에서 본다**. 올릴 때 꼭 할 일은 없다. 콘솔을 따로 서비스하면 api와 egress proxy를 web보다 먼저 올린다.
  - 저장소의 기본 브랜치 lockfile에 남아 있는 심각·높음 취약점의 업데이트를 에이전트에게 맡기거나, 저장소마다 정한 시각에 하는 루틴으로 켠다. 에이전트는 PR 하나를 열고 병합은 사람이 한다.
  - 에이전트가 심각·높음 취약점이 있는 버전을 새로 설치하면 고친 버전을 알려 준다. 설치는 막지 않는다.
  - 설치한 버전이 나중에 악성으로 확인되면 오너와 그 세션을 시작한 사람에게 Slack DM을 한 번 보낸다.
  - 자동 업데이트는 알림 채널에 있는 사람이 모두 열 수 있는 세션이 설치한 버전만 다룬다. 자동 업데이트 세션과 그 세션을 이어받은 세션은 PR을 병합하지 않는다.
  - 게스트나 다른 조직 사람이 있는 채널에서는 자동 업데이트를 켤 수 없다. 켠 뒤에 들어오면 그동안 쉬고, 모두 나가면 다음 회차부터 다시 돈다.
  - 한 번에 다 맡길 수 없을 만큼 많으면 심각한 것부터 맡기고, 남은 개수를 에이전트의 글과 PR에 적는다.
  - 잘못 막힌 버전은 오너가 7일 동안 허용할 수 있다. 나온 지 얼마 안 된 버전은 저절로 풀리는 때까지 허용한다.
  - 지원하는 레지스트리는 검사를 거친다. 검사는 알려진 목록으로 하므로 모든 위험한 패키지를 막지는 않는다.

### 그 밖

- **에이전트와의 1:1 대화에서 스레드마다 자기 일의 제목, 상태, 답만 보인다**(JeongJaeSoon/werft#4364). 올리기 전부터 있던 스레드도 같고, 일이 없는 스레드에는 일이 나오지 않는다. 에이전트가 턴마다 받는 스레드 요약도 같으며, 스레드의 입력 칸에 쓴 말과 스레드로 옮긴 말은 그 스레드의 일로 간다. 올릴 때 할 일은 없다.
- **에이전트에게 전에 한 작업을 물으면 답과 지금 상태를 사실대로 말한다**(JeongJaeSoon/werft#4362). 올릴 때 할 일은 없다.
  - 한 작업에서 여러 번 묻고 답했으면 첫 부탁의 답도 함께 말한다.
  - 막힌 주소의 허용 요청이 기다리는 중인지, 허용되거나 거절됐는지, 취소됐는지 말한다. 누가 왜 정했는지는 말하지 않는다.
  - 막힌 주소의 이름은 그 일을 시킨 사람, 에이전트 관리자, 워크스페이스 오너에게 1:1에서 말하고, 막힌 스레드에서는 모두가 보는 안내에 그 주소가 올라가 있을 때 말한다. 그 밖에는 주소 없이 상태만 말한다.
  - 앞 글이 Slack에서 지워진 작업은 그 글에서 나온 말을 빼고 나머지로 답한다.
  - 본인이 스레드에 올리지 않기로 한 답이 있는 작업은 끝난 작업으로 말한다. 그 답은 본인에게만 1:1에서 알려 준다.
  - 답한 뒤에 멈춘 작업은 끝난 작업으로, 도구 사용을 사람이 거절해 멈춘 작업은 그 까닭과 함께 말한다.
- **긴급 정지로 일이 끊긴 세션은 다시 켠 뒤 복구 방법을 고르지 않고 이어진다**(JeongJaeSoon/werft#4369). 저장본이 있으면 일시 정지되고, "다시 시작"을 한 번 누르면 마지막으로 저장한 때부터 이어 간다. 저장본이 하나도 없으면 다시 켠 뒤 새로 온 글로 새로 시작한다(API로 보낸 글도 된다). 무엇이 남지 않았는지는 세션 화면과 스레드의 첫 답 아래에 한 번 나온다. 끊긴 부탁은 저절로 다시 하지 않는다. 올릴 때 할 일은 없다.
  - 올리기 전에 긴급 정지로 복구를 기다리게 된 세션도 그대로 복구 결정을 기다린다.
  - 긴급 정지로 끊긴 도구 호출은 세션 화면에 "멈춤"으로 보인다.
- **멈추거나 거절해서 멈춰 있는 스레드의 리마인드는 사람의 다음 말과 함께 전한다**(JeongJaeSoon/werft#4369). 멈춰 있는 동안 때가 된 리마인드는 새 턴을 시작하지 않고 Slack에 글도 올리지 않는다. 리마인드 줄과 "지켜보는 중" 카드가 멈춰 있다고 바뀌고, 다시 말하면 에이전트가 무엇을 언제 다시 보기로 했는지 함께 받는다. 다시 말하기 전에 세션이 닫히면 리마인드도 끝나고, 줄과 카드에 까닭과 무엇을 언제 다시 보기로 했는지가 남는다. 올릴 때 할 일은 없다.
  - 웹에서 사람의 말풍선에는 그 사람이 쓴 글만 보인다.
- **LocalStack 설치가 옮긴 세션 기록이나 모델 호출의 파일을 잃었어도, 확인하면 올릴 수 있다**(JeongJaeSoon/werft#4343). `upgrade`가 잃은 수와 날을 보여 주고 멈춘다. 파일이 든 백업이 있으면 먼저 되돌려 넣고, 하나도 없으면 `--approve-lost-files`로 목록을 확인해 준다. 올린 뒤 화면과 API는 그 파일을 잃었다고 말한다.
  - `scripts/test-ops.sh repin-moved-calls`에 백업 폴더를 주면 없는 파일을 거기서 넣는다.
  - API는 잃은 날의 모델 호출에 `503`과 `archived_calls_lost`로 답한다. 세션의 event 목록에는 `archived_events_lost`가 잃은 자리에 하나 나온다.
  - 다른 날의 호출은 목록, CSV, 상세에서 열린다. 잃은 파일 때문에 셀 수 없는 수는 `null`이고, 화면은 알 수 없다고 말한다.
  - 그런 세션을 새 세션으로 이어 가면, 답을 잃었을 수 있는 턴에 `answer_lost`가 붙고 화면과 새 에이전트에게 그렇게 말한다.
  - AWS S3를 쓰는 설치는 달라지지 않는다.
- **세션 목록, 답할 요청, 콘솔 알림, 에이전트 예산, 쓸 수 있는 에이전트, 루틴 목록이 줄 수만큼 DB에 다시 묻지 않는다**(JeongJaeSoon/werft#4349). 줄이 1개일 때와 50개일 때 DB에 보내는 문장 수가 같다. 누가 무엇을 볼 수 있는지와 판정 기록은 그대로이고, 읽은 것은 요청 하나를 넘어 남지 않아 권한을 거두면 다음 요청부터 따른다. 설치에서 할 일은 없다.
- **한 세션이 바깥에 접속하면서 모델을 부를 때, 접속 기록과 비용 기록이 서로 막아 둘 중 하나가 실패하던 것을 고친다**(JeongJaeSoon/werft#4337). 여러 세션이 같은 모델의 비용을 한꺼번에 적을 때도, 워크스페이스 설정을 저장하는 동안에도 비용 기록이 기다리지 않는다. 세션을 멈추는 일은 전처럼 앞선 기록이 끝난 뒤에 한다.
  - 올릴 때 `provider_usage_totals` 표에 `slot` 칸이 생기고 모델 하나의 합계가 최대 16줄로 나뉜다. `/metrics`의 값은 그대로다. 이 표를 직접 읽는 쿼리는 모델과 `priced_by`마다 줄을 더해야 한다. 이전 버전으로 되돌려도 합계는 맞다.
- **두 세션이 같은 때에 같은 이름의 기억 파일을 새로 적으면, 한 파일로 합치지 않고 둘 다 남긴다**(JeongJaeSoon/werft#4355). 나중 파일은 `logs-2.md`처럼 번호를 붙여 저장하고, 내용이 같으면 하나만 남긴다. 두 파일의 말이 엇갈리면 에이전트가 어느 쪽이 맞는지 묻는다. 이미 있던 파일을 함께 고친 때의 줄 병합과 이미 합쳐진 기억은 그대로다.
- **콘솔의 버튼, 드롭다운, 입력칸이 화면 폭에 맞는 한 가지 크기로 나온다**(JeongJaeSoon/werft#4350). PC와 태블릿은 32px, 휴대폰은 36px이고, 표와 목록의 줄 안에 있는 버튼은 4px 작다. 태블릿과 휴대폰에서는 그림보다 넓게 44px까지 눌린다.
- **태블릿과 휴대폰의 표는 열이 다 들어가지 않을 때만 줄로 바뀐다**(JeongJaeSoon/werft#4350). 태블릿의 세션 관리 화면은 표로 나오고, 요청자, 시작한 곳, ID, 걸린 시간은 세션을 열어서 본다.
- **에이전트가 쓰는 모델을 연결이 제공하지 않으면 새 세션을 시작하지 못한다고 말한다**(JeongJaeSoon/werft#4350). 전에는 "카탈로그에 없음"이라고만 했다. 동작은 바뀌지 않는다.
- **도중에 붙인 저장소의 원격에서 받은 이력도 checkpoint에 넣지 않는다**(JeongJaeSoon/werft#4308). 저장소를 골라 연 세션과 같고, 여럿을 붙였으면 저장소마다 같다. 이력이 커서 저장하지 못하던 저장소의 세션도 저장된다. 전에 이력까지 저장한 세션은 그대로 이어진다. 한도 안에서는 그 이력을 계속 저장할 수 있고, 한도를 넘으면 그때부터 빼고 저장한다. 올릴 때 할 일은 없다. DB migration 하나가 `checkpoints`와 `approval_checkpoints`에 열을 더한다.
  - 붙인 저장소에서 브랜치를 만들어 일한 세션이 새 방식으로 저장되면, 앞 판으로 되돌린 동안에는 이어지지 않는다. 저장본은 상하지 않는다. 되돌리기 전에 남겨야 할 변경을 commit해서 push해 두고, 되돌린 동안에는 일시 정지된 세션을 다시 시작하지 않고, 답을 기다리는 세션의 요청에 답하거나 토큰을 많이 써서 멈춘 세션에 글을 보내지 않는다(요청이 모두 만료된 뒤의 글도 같다). 이미 다시 시작해서 "복구 필요"로 멈춘 세션은 **새로 시작**을 누르지 말고 그대로 둔다. 새로 시작하면 push하지 않은 변경이 되살아나지 않고, 저장본은 남아 있어 이 문제를 고친 릴리스로 올린 뒤에 이어 간다. GitHub를 켠 에이전트의 세션이 이 판에서 저장됐으면 저장소가 없는 세션까지 앞 판에서 이어지지 않는다. 되돌릴 때 `upgrade`가 멈추는 경우는 업그레이드 문서의 "`v0.8.0`로 되돌릴 때"에 있다.
  - 되살릴 때 붙인 저장소의 이력도 다시 받는다. 이어 가려면 그때도 그 저장소를 읽을 수 있어야 하고, 이력만큼 세션 디스크가 더 든다.
  - 붙인 저장소를 읽을 수 없어 세션을 이어 가지 못하면 어느 저장소인지 스레드와 세션 화면에 말한다. API의 세션 응답에서는 `attention.repository_id`에 있다.
- **받았던 커밋이 원격에서 사라져도 세션의 커밋, 다른 로컬 브랜치, stash가 남는다**(JeongJaeSoon/werft#4308). 지금 브랜치 위로 옮기며 커밋 ID는 바뀐다. 세션이 push한 커밋은 넣으면 저장 한도를 넘는 때만 빼고 저장하며, 그 커밋이 사라졌으면 저장소와 브랜치 이름을 알린다. 충돌해서 옮기지 못한 것이 있으면 그 수를 스레드에 알리고, 이름은 에이전트에게 물으면 된다.
- **콘솔의 버튼이 눌러도 움직이지 않고, 거절된 이유가 누른 버튼 곁에 나온다**(JeongJaeSoon/werft#4307). 할 수 없는 일은 누르기 전에 이유와 부탁할 사람을 알려 준다. 저장하지 못한 스위치와 선택은 바꾸기 전의 값으로 돌아간다. 휴대폰에서는 누르는 자리가 44×44 이상이고, MCP 서버 목록의 줄 높이가 모두 같다. 누가 무엇을 할 수 있는지는 바뀌지 않는다.
- **콘솔과 API가 같은 입력 규칙을 쓴다**(JeongJaeSoon/werft#4307).
- **단가를 모르는 모델은 콘솔에서 이름표 하나로 보이고, 값을 넣기 전에 어떻게 되는지를 함께 적는다**(JeongJaeSoon/werft#4307). 호출하지 않는 모델과 0원으로 세는 모델이 다르다. 동작은 바뀌지 않는다.
- **승인할 수 없는 사람과 연결되지 않은 Slack 채널에 나오는 안내가 누구에게 부탁할지를 말한다**(JeongJaeSoon/werft#4307).
- **콘솔이 물결표 하나(`14:00~15:00`)를 그대로 보여 준다**(JeongJaeSoon/werft#4307). 물결표 둘(`~~`)로 감싼 글에만 취소선을 긋는다.
- **큰 저장소의 새 세션이 더 빨리 첫 답을 한다**(JeongJaeSoon/werft#4351). GitHub이 알려 주는 크기가 200 MB 이상이면 커밋 이력과 지금 파일만 받고 시작하고, 옛 파일의 내용은 명령이 읽을 때 저장소에서 받는다. 설정할 것도 올릴 때 할 일도 없다. 크기를 알 수 없으면 전처럼 모두 받는다.
  - `git blame`처럼 옛 판을 많이 읽는 명령은 처음 한 번 느리다. 에이전트는 남은 내용을 한 번에 받는 명령을 안내받는다. 옛 내용을 받지 못하면 명령이 실패하고, 에이전트가 까닭을 말한다.
  - 앞 판으로 되돌리면, 아직 저장된 적이 없는 큰 저장소의 세션은 저장하지 못할 수 있다. 저장본의 형식은 바뀌지 않는다.
- **이어받은 턴이 다시 끊겨도 처음 부탁부터 온 차례대로 다시 전한다**(JeongJaeSoon/werft#4304). 다시 도는 턴의 요청자와 기억 읽는 범위에도 그 말을 한 사람들이 모두 들어간다. 올릴 때 할 일은 없고 되돌릴 수 있다.
- **멈추기를 누르면 사람이 다시 말할 때까지 멈춰 있다**(JeongJaeSoon/werft#4304). 콘솔, Slack, API 모두 같다. CI 결과와 이미 돌아온 맡긴 일의 답은 따로 두었다가 다음 말과 함께 에이전트에게 전하고, 아직 하고 있던 맡긴 일은 함께 끝나며 에이전트가 끝나지 않은 것을 안다. 멈춘 턴은 worker가 끊기거나 서버를 다시 시작해도 다시 돌지 않는다. API 키로 멈춘 세션은 같은 키의 다음 말로도 이어 간다. 돌던 턴만 멈출 수 있는 사람이 멈추면 그 턴만 멈추고, 다른 일로 다시 움직일 수 있다고 누른 자리에 나온다. 올릴 때 할 일은 없고 되돌릴 수 있다.
  - 되돌리기 전에, 멈춰 있는 대화에서 따로 둔 입력을 전하려면 그 대화에 먼저 메시지를 보낸다. 되돌린 동안 보낸 메시지에는 실리지 않는다. 글은 화면에 남는다.
- **세션의 내용을 비우면 그 세션이 Slack에 남긴 안내를 지우고, 끝났거나 설정이 바뀌었다는 안내에는 그 사실만 남긴다**(JeongJaeSoon/werft#4304). 안 쓰는 세션 정리와 숨긴 대화의 삭제 때이고, 에이전트의 답과 사람의 글은 남는다. 올릴 때 할 일은 없고 되돌릴 수 있다.
  - 지우거나 고친 안내는 되돌려도 돌아오지 않는다. 앞선 판이 이미 비운 세션의 안내는 그대로 남는다.
- **콘솔이 읽기에 잠깐 실패하면 스스로 다시 읽는다**(JeongJaeSoon/werft#4304). Werft의 오류 코드가 없는 5xx와 429가 대상이고, 쓰는 요청은 다시 보내지 않는다. 올릴 때 할 일은 없고 되돌릴 수 있다.
- **견본 파일을 고치는 보통의 명령은 묻지 않는다**(JeongJaeSoon/werft#4320). auto 모드의 이야기이고, 올릴 때 할 일은 없으며 되돌릴 수 있다. 비밀 설정 파일을 여는 명령은 거절된다.
- **에이전트가 3분 넘게 진행 글을 새로 쓰지 않고 일하면 다시 쓰라고 알린다**(JeongJaeSoon/werft#4314). 진행 글은 그 자리에서 고쳐지므로 알림은 늘지 않는다.
- **에이전트와의 개인 대화가 주제로 나뉘지 않고 하나로 이어진다**(JeongJaeSoon/werft#4287). 에이전트가 일을 맡으면 그 일의 스레드가 대화 옆에 생기고, 말 아래의 줄이 어느 스레드로 갔는지 보여 준다. 지금까지의 개인 대화는 하나도 없어지지 않고 저마다 스레드 하나로 남는다.
  - Slack DM과 웹은 같은 대화다. Slack DM에 쓴 말의 답은 스레드가 아니라 DM에 올라온다. 일은 전처럼 그 말의 스레드에서 하고, 결과와 묻는 것은 DM에도 한 번 보인다. DM의 스레드에 쓴 말은 그 스레드에 남는다.
  - 웹의 개인 대화에서 시작한 일도 부탁한 사람의 연결 계정을 쓴다.
  - 대화가 길어지면 오래된 부분은 에이전트의 판단 모델이 요약한다. 요약하는 호출의 비용은 그 에이전트의 예산에서 나간다. 본문은 지우지 않으며, 요약도 본인의 대화에만 쓴다.
  - 잘못 간 말은 웹에서 다른 스레드로 옮기거나 스레드에서 뺀다. 에이전트는 그 말로 한 일을 되돌린다. 그 말로 다른 에이전트에게 맡긴 일은 끝나고, 다른 말로 맡긴 일과 어느 말로 맡겼는지 가릴 수 없는 일은 계속된다. 쉬는 스레드에서 빼면 되돌리기만 하고, 나머지 일은 사람이 다시 말할 때까지 멈춰 있다. 쉬던 일을 다시 움직이게 한 말을 뺄 때도 같다. Slack에는 옮기는 메뉴가 없다.
  - 새 스레드는 그 앞에 나눈 말을 알고 시작한다. 그 말 가운데 하나가 Slack에서 지워지면 전해 받은 말은 더 쓰이지 않고, 그 스레드의 파일과 도구 기록도 가려진다. 본인이 부탁한 글은 남는다.
  - 답이 완성된 지 24시간이 지나도록 Slack DM에 올리지 못했으면 웹의 대화에만 남기고, 그 답 아래에 올리지 않았다고 적는다. 시간은 답이 완성된 때부터 센다.
  - 에이전트가 시작하기로 정한 지 24시간이 지난 일은 시작하지 않고, 그 대화에 한 번 적는다. 여러 개가 밀려 있으면 한 글에 모으고, 부탁한 글마다 시각과 링크를 단다. 스무 개가 넘으면 나머지는 몇 개인지 적는다. 서버가 오래 꺼져 있던 때에도, 채널과 Slack 스레드에서도 같다. 할 일을 확인받는 중이면 시작을 누른 때부터 센다.
  - 끝나지 않은 일(실패, 도중에 멈춤, 취소, 확인하지 못함)은 대화의 그 줄에 그렇게 적힌다.
  - 여러 스레드가 허용이나 답을 기다리면 입력 칸 위의 카드 하나에서 넘겨 본다.
  - 주제를 고르던 화면과 새 주제 단추는 없어졌다. 세션과 기억은 대화 머리의 단추 하나로 연다.
  - 올리는 데 할 일은 없다. 앞선 판으로 되돌리면 이어지던 대화가 주제 하나로 보인다. 그동안 앞선 판이 시작한 새 일은 다시 올린 뒤 대화의 스레드로 붙는다. 그동안 웹의 대화에서 정해졌지만 앞선 판이 하지 않은 일과 답은 바로 실행되지 않을 수 있고, 다시 올리면 정해진 지 24시간 안의 일은 한 번 실행되거나 실행하지 못했다고 대화에 적히고, 24시간이 지난 일은 시작하지 않는다. DM에 올라가지 않은 답은 웹에 남고, 완성된 지 24시간이 지나지 않았으면 다시 올린 뒤에 DM에도 올라간다.
- **에이전트가 읽는 오류의 모양을 하나로 맞췄다**(JeongJaeSoon/werft#4297). 셸 명령, MCP 도구, egress proxy의 답에 무엇이 막혔는지, 다시 해도 되는지, 누가 어느 화면에서 바꿀 수 있는지가 JSON으로 들어 있다. 앞 판으로 되돌릴 수 있다.
  - egress proxy가 `403`과 함께 주던 `egress denied: …` 한 줄은 없어졌다. 이 글을 찾는 스크립트나 스킬이 있으면 `error.code`를 읽게 고친다.
  - 올리는 동안 앞 판의 api, worker, egress proxy가 섞여 있어도 된다. 그동안에는 까닭이 덜 나올 수 있다.
  - v0.6.21에서 이 판으로 바로 올리면, 올리는 동안 돌던 대화의 답 하나가 실패할 수 있다. 다시 부르면 된다.
  - API의 오류 코드에 `TOOL_CALL_LIMIT`가, 맡긴 일의 `end_reason`에 `budget_too_small`, `budget_held`, `session_limit`, `unknown_price`가 늘었다.
- **대화와 세션에서 에이전트에게 지금 상태와 지난 작업을 물어볼 수 있다**(JeongJaeSoon/werft#4297). 도구 `get_status`와 `find_work`가 생겼고, 이 둘이 대신하는 `check_github_switches`, `list_open_tasks`, `read_task_progress`는 없어졌다. 없어진 이름을 도구 권한 규칙에 적어 두었으면 지운다.
  - migration `silky_umar`와 `handoff_end_detail`이 표 `agent_work_reads`, `told_errors`와 열 `agent_handoffs.end_detail`을 더한다. 앞 판으로 되돌릴 때 그대로 둔다. 앞 판은 예산이나 한도로 끝난 맡긴 일을 모두 `no_budget`으로 보인다.
- **주소가 막히면 에이전트가 허용 요청 카드를 낸다**(JeongJaeSoon/werft#4297). 부탁한 사람이 에이전트 관리자나 워크스페이스 오너이고 그 세션을 볼 수 있을 때 그 사람에게만 보인다. 허용은 전처럼 워크스페이스 오너가 한다. 거절된 요청은 같은 세션에서 카드를 다시 내지 않고 콘솔에서 다시 요청할 수 있다고 말한다. 허용해도 열리지 않는 주소에는 카드를 내지 않는다.
- **맡긴 일이 예산이나 한도로 끝나면 그 까닭을 보인다**(JeongJaeSoon/werft#4297). 금액은 보이지 않는다.
- **Slack에 올리는 Werft의 안내와 카드가 Werft 아이콘으로 나온다**(JeongJaeSoon/werft#4297). 이미 올린 글의 그림은 바뀌지 않는다. Slack이 그림을 `https://jeongjaesoon.github.io/werft/`에서 받는다.
- **MCP 서버 계정의 안내를 DM, Slack 홈 탭, 웹의 수신함에서도 보고 답한다**(JeongJaeSoon/werft#4314). 채널에서 나에게만 보이는 안내는 Slack을 다시 열면 없어질 수 있어서다. 올릴 때 할 일은 없다.
  - 5분 안에 답하지 않으면 DM으로 한 번 간다. Slack이 나에게만 보여 줄 수 없으면 바로 간다.
  - 홈 탭의 "나를 기다리는 것"과 수신함의 "계정 연결"에는 답할 때까지 남는다. 계정을 연결하라는 안내만 24시간까지다.
  - 한 곳에서 답하면 나머지에서는 결과로 바뀌거나 빠진다. `GET /v1/pending-requests`에 `account_notices`가 더해지고, `POST /v1/account-asks/{id}/answer`로 답한다.
- **DM에서 MCP 서버의 연결이 없거나 풀려 멈춘 일을, 24시간 안에 연결하면 한 번 이어서 한다**(JeongJaeSoon/werft#4314). 채널에서는 에이전트와 워크스페이스 계정만 그렇고, 내 계정은 쓸지 먼저 묻는다.
  - 사람이 멈춘 일은 이어서 하지 않는다. 연결만 기다리는 세션도 Slack에서 멈출 수 있고, 그 뒤에는 연결해도 사람이 다시 말할 때까지 멈춰 있다. 게스트나 다른 조직 사람의 말이 들어온 일도 사람이 다시 말해야 이어진다. 비공개 채널에서 부탁한 일은 부탁한 사람이 그때 그 채널에 있어야 이어서 한다.
- **막힌 주소 안내가 긴 주소 대신 "에이전트 설정 열기" 링크를 보인다**(JeongJaeSoon/werft#4314).
- **승인 카드가 정하는 칸을 먼저 온전히 보인다**(JeongJaeSoon/werft#4320). 올릴 때 할 일은 없고 되돌릴 수 있다. 파일 경로나 PR 번호처럼 무엇에 무엇을 할지 정하는 값이 긴 글보다 먼저 나온다.
  - Slack에서 내용이 길어 일부만 보이는 카드에는 **전체 보기**가 있다. 누르면 요청 전체를 창에서 읽고 거기서 바로 답한다.

## v0.8.0

### 맞지 않는 변경

- **이미 없앤 기능의 이름, 필드, 설정을 API에서 지운다**(JeongJaeSoon/werft#4301). Werft API를 직접 부르는 프로그램이 있으면 올리기 전에 고친다. 콘솔과 Slack만 쓰면 할 일이 없다. 옛 이름과 새 이름의 표는 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에 있다. 저장한 값과 남은 감사 기록, 영수증은 그대로이고, 앞선 판으로 되돌릴 수 있다.
  - 이름이 바뀐 것: 오류 코드 `RELEASE_SPEC_UNAVAILABLE`은 `AGENT_SETTINGS_UNAVAILABLE`로, 설정 저장 영수증 `create_agent_release`는 `save_agent_settings`로, 세션 이벤트 `agent_release_changed`는 `agent_settings_changed`로 바뀐다. 오류와 경고의 까닭, 영수증의 필드에 든 `release`도 `settings`로 바뀐다.
  - 빠진 응답 필드: 세션의 `settings_version_no`, 에이전트의 `auto_model_migration`과 `model_migration_failure`, 모델 연결의 `model_successors`와 `model_families`, 에이전트 GitHub 설정의 `start_repository_id`, 워크스페이스 GitHub 설정의 `pull_request`와 `pull_request_revision`.
  - 빠진 설정: 자격 증명 수명의 `operator_key_max_days`와 `org_admin_key_max_days`, 설치 설정의 `max_turn_seconds`, `queue_long_session_sec`, `turn_yield_after_sec`, `conversation_cells`, `trace_content_mode`, `trace_content_bytes`, `trace_bytes_per_trace`. 모두 값을 바꾸어도 동작이 달라지지 않던 설정이다.
  - 없앤 주소: `410`만 답하던 PR 템플릿 주소(`/v1/agents/{id}/github/pull-request`, `/v1/workspaces/{id}/github-settings/pull-request`)는 이제 `404`다.
- **Slack 대화 스위치의 주소가 `/v1/agents/{id}/slack/conversation`으로 바뀐다**(JeongJaeSoon/werft#4301). 옛 주소 `/v1/agents/{id}/slack/notice`와 `/v1/agents/{id}/slack/notice/rollout`은 이 릴리스까지 같은 답을 하고, 다음에 가운데 숫자가 오르는 릴리스에서 사라진다.
- **성과와 사용량을 읽는 프로그램은 이름이 `null`인 줄을 받아들이게 고친다.** 세션 성과의 `title`과 사용량의 최근 성과 `recent[].title`은 부탁한 글이 Slack에서 지워진 파일이면 `null`이다. 근거와 내용도 함께 `null`이고, 수와 비용은 그대로 온다.
- **워크스페이스 설정 `personal_mcp_review_all`과 그 스위치를 없앴다**(JeongJaeSoon/werft#4277). 개인 계정으로 얻은 결과는 설정과 상관없이 늘 본인이 먼저 본다.
  - `GET /v1/auth/me`에서 이 값을 읽던 스크립트가 있으면 그 부분을 뺀다. 앞 버전에서 내보낸 설정 파일에 이 값이 있으면 건너뛰고 나머지를 가져온다. 옛 감사 기록은 그대로 읽힌다.
- **막힌 주소와 허용 요청의 API 칸 이름이 바뀐다.** `first_denied_at`은 `first_denied_on`, `last_denied_at`은 `last_denied_on`이고 값은 UTC 날짜다. `GET /v1/workspace/egress-denials`, `GET /v1/agents/{id}/egress-denials`, 허용 요청의 `agents`, 새 `request_egress_destination` receipt가 바뀐다. 허용 요청의 `agents`에서는 두 칸이 답에 없을 수 있다. 이 값을 읽는 프로그램을 고친다.
- **막힌 주소, 접속한 주소, 허용 요청의 API에서 턴 수가 선택 칸이 된다.** `GET …/egress-denials`의 `denied_turns`, `GET …/egress-accesses`의 `turns`, 허용 요청의 `recorded_denied_turns`다. 이 칸은 답에 없을 수 있다. 새 `request_egress_destination` receipt에는 `recorded_denied_turns`를 적지 않는다.
- **API를 부르는 프로그램에서 역할의 값을 고친다.** 워크스페이스 역할 `admin`은 `owner`, 팀 역할 `lead`는 `manager`가 된다. 옛 값, 옛 칸, 옛 경로로 요청하면 거절하며 `reason_code: renamed`와 새 이름을 알려 준다. 응답에는 새 이름만 온다.
  - 경로: `/v1/admin/…`은 `/v1/workspace/…`, `/v1/administered-agents`는 `/v1/assigned-agents`, `/v1/ownerless-agents`는 `/v1/agents-without-manager`가 된다. `/v1/agents/{id}/admins`는 사람의 `/v1/agents/{id}/managers`와 팀의 `/v1/agents/{id}/additional-teams`로 나뉜다.
  - 요청의 칸: `ownerless`는 `without_manager`, 담당 팀을 바꿀 때의 `keep.admin_user_ids`와 `keep.admin_team_ids`는 `keep.manager_user_ids`와 `keep.additional_team_ids`, 세션 목록의 `relation=administered`는 `relation=assigned`가 된다. `emergency_admin_user_id`는 없어진다.
  - 응답의 칸: 팀 목록의 `leads`는 `managers`, `ownerless_since`는 `without_manager_since`, 구성원을 비활성화한 답의 `agents_left_without_admin`은 `agents_left_without_manager`, 세션의 `admin_termination`은 `termination`, 종료된 세션을 거절하는 까닭 `admin_terminated`는 `terminated`, API 키의 `admin_revocation`은 `revoked_by_other`, 에이전트 수의 `administered`는 `assigned`, 예산을 기다리는 에이전트의 `admins`는 `owners`가 된다. 내 대화가 숨겨졌는지를 답하는 `hidden.restored_by`의 값 `admin`은 `owner`가 된다.
  - 권한의 동작 이름: `agent.admin.manage`는 `agent.managers.manage`, `agent.ownerless.manage`는 `agent.without_manager.assign`, `session.admin_list`는 `session.workspace_list`, `session.admin_close_pull_requests`는 `session.close_pull_requests`가 된다. `team.members.manage`, `team.channel.manage`, `agent.emergency_resume`, `routine.pause`가 새로 생기고, 늘 거절되던 `memory.read`, `memory.write`, `artifact.read`, `delivery.send`, `mcp.use`는 없어진다.
  - `GET /v1/teams/{team_id}`의 구성원과 `/v1/agents/{id}/managers`의 `email`은 워크스페이스 오너에게만 온다. 에이전트 목록의 `managers`는 이름이 없는 사람을 이메일 대신 `null`로 적는다. 팀의 답에는 `has_assignment`가, `GET /v1/workspace/permissions`의 팀에는 `member_ids`가 새로 온다. 역할이나 예외를 받은 팀에서 팀 관리자가 사람을 넣거나 빼면 403과 `reason_code: team_has_assignment`를 받는다.
  - 오류 코드: `LAST_ADMIN`은 `LAST_OWNER`, `LAST_AGENT_ADMIN`은 `LAST_AGENT_MANAGER`, `ADMIN_SUBJECT_INACTIVE`는 `MANAGER_SUBJECT_INACTIVE`, `AGENT_NOT_OWNERLESS`는 `AGENT_HAS_MANAGER`가 된다. `LAST_TEAM_MANAGER`가 새로 생긴다.
- **권한 설정의 권한 그룹이 없어지고 역할이 권한을 바로 담는다.** 저장된 권한 그룹은 역할로 읽으며, 모든 사람이 할 수 있는 일은 그대로다. 앞선 판에서 내보낸 권한 문서도 가져올 수 있다. 앞선 판으로 되돌려도 판정은 같다.
  - 권한 설정의 API에서 정책의 `groups`, 역할과 할당의 `groups`, 할당 출처의 `group_id`, 검토 답의 `section: groups`가 없어진다. `PUT /v1/workspace/permissions`와 `preview`에 `groups`가 든 정책 객체를 보내면 400으로 거절한다. 앞선 판의 문서는 `preview`의 `document`에 원문 문자열로 보낸다.
- **감사 기록을 읽는 프로그램에 새 동작 이름을 더한다.** 올린 뒤의 줄에는 `bootstrap_owner`, `recover_owner`, `add_agent_manager`, `remove_agent_manager`, `add_additional_team`, `remove_additional_team`, `assign_agent_manager`가 적힌다. 올리기 전의 줄은 옛 이름 그대로 남는다.
- **`login-recovery.ts`의 출력을 읽는 스크립트를 고친다.** `status`의 `emergency_admin`은 `emergency_login`이 되고, 닫힌 동안 `reset-password`를 프라이머리 오너가 아닌 사람에게 쓰면 종료 코드 4로 끝난다.

### 운영자가 꼭 할 일

- **올리기 전에 `Unassigned agents` 팀의 명단을 보고, 함께 맡을 사람이 아니면 뺀다**(JeongJaeSoon/werft#4292). 담당 팀이 없던 에이전트를 모으려고 예전 업그레이드가 만든 팀이며, 이 판부터 다른 팀과 같은 규칙을 따른다. 이 팀의 팀 멤버는 승인에 답하고, 긴급 정지하고, 루틴을 멈추고, 기록과 팀 메모리를 본다. 새로 할 수 있게 되는 것은 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#모든-팀이-같은-규칙을-따르는-릴리스)에 모두 있다.
- **올리기 전에 이 팀을 맡을 사람을 정한다**(JeongJaeSoon/werft#4292). 맡은 사람이 없으면 올릴 때 프라이머리 오너가 팀 관리자가 되고, 이 팀을 골라 공유한 세션도 보게 된다. 감사 기록에 남는다. 맡은 사람이 있으면 그 사람이 팀 관리자가 된다.
  - 프라이머리 오너가 정해지지 않은 워크스페이스에서는 아무도 세우지 않는다. 올린 뒤 워크스페이스 오너가 팀 화면에서 정한다.
- **API 키로 도는 자동 작업이 누가 만든 키를 쓰는지 올리기 전에 본다**(JeongJaeSoon/werft#4292). 에이전트의 안쪽이 아닌 사람이 만든 키로 시작한 세션은 에이전트의 MCP 계정을 쓰지 않는다. 그 계정이 필요한 작업은 에이전트 팀의 사람이나 에이전트 관리자가 만든 새 키로 새 세션을 시작한다. [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#agent-account-sessions)
- **"옮기는 작업이 할 일"을 "실제로 옮김"으로 정한 설치에서는 오래된 모델 호출도 파일 저장소로 옮겨지고 DB에서 지워진다**(JeongJaeSoon/werft#4272). 따로 묻지 않고 시작하며 DB로 되돌려 넣는 명령은 없다. 먼저 세어 보거나 옮기지 않으려면 올리기 전에 "세어 보기만 함"으로 바꾼다. 화면과 API에는 옮긴 뒤에도 전과 같이 나온다.
  - 이미 "실제로 옮김"이면 올린 뒤 첫 주간 실행에서 옮기기 시작한다.
  - **파일 저장소가 LocalStack인 설치는 하나라도 옮긴 뒤에는 앞선 판으로 되돌리지 않는다.** `v0.7.0`으로 되돌리면 옮긴 날의 목록, 요약, CSV가 503으로 답하고 다시 올리기도 멈출 수 있다. 이미 되돌렸으면 `v0.8.0`의 checkout에서 `scripts/test-ops.sh repin-moved-calls`로 고친다. 되돌리지 않기로 정할 때까지 "세어 보기만 함"으로 둔다.
  - AWS S3를 쓰는 설치는 `v0.7.0`으로 되돌려도 옮긴 날이 보인다. 코드로만 확인했고 실제로 되돌려 보지는 않았다.
  - `v0.7.0`을 건너뛰고 올렸다가 `v0.6.21`로 되돌리면 옮긴 날의 모델 호출이 비어 보인다.
  - 백업과 복원에는 이 판의 checkout을 쓴다. 앞 판의 `restore.sh`로 복원하면 옮긴 날을 읽지 못한다.
  - 할 일은 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#오래된-모델-호출을-옮기는-릴리스)에 있다.
- **이 판은 `api`, `slack`, `scheduler`를 모두 내린 뒤에 올린다.** 옛 서버가 남아 있으면 워크스페이스 오너의 로그인이 실패한다. Compose는 최종 release로 `upgrade`를 한 번만 돌리고, Kubernetes는 제어 영역을 바꾸기 바로 앞에서 셋을 0으로 줄인다. 순서는 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#역할의-이름과-팀-멤버의-권한이-바뀌는-릴리스)에 있다.
- **올린 뒤 팀마다 관리자로 둘 사람만 남기고 나머지를 팀 멤버로 낮춘다.** 낮추기 전까지는 지금 팀에 있던 사람이 모두 팀의 사람까지 정할 수 있다.
- **앞선 판으로 되돌리려면 안내의 SQL을 먼저 돌린다.** 이미지만 되돌리면 아무도 워크스페이스를 관리할 수 없다. 되돌리면 팀 멤버도 다시 에이전트 관리자가 되고, 다시 올리면 낮춰 둔 사람도 다시 팀 관리자가 된다.
- **콘솔 앞에 reverse proxy를 두었으면 64MB 본문을 받게 한다**(JeongJaeSoon/werft#4255). 그대로 두면 웹 콘솔에서 메시지에 큰 파일을 붙이지 못한다. nginx는 `client_max_body_size 65m`, ingress-nginx는 `nginx.ingress.kubernetes.io/proxy-body-size: 65m`이다. proxy가 없으면 할 일이 없다.

### 보안

- **초대는 보낸 사람의 권한을 따른다**(JeongJaeSoon/werft#4306). 멤버를 비활성화하면 그 사람이 보낸 초대 가운데 아직 수락하지 않은 것도 취소된다. 취소되는 초대의 수는 비활성화 확인창에 보이고, `disable_member`와 `disable_user` receipt의 `revoked_invite_ids`에 초대의 ID가 남는다. 초대를 수락할 때는 보낸 사람이 활성 상태의 워크스페이스 오너여야 한다.
- **멤버를 비활성화하면 그 멤버의 개인 MCP 연결만 지우고, 워크스페이스와 에이전트의 연결은 남긴다**(JeongJaeSoon/werft#4303). 지금까지는 그 멤버가 붙인 워크스페이스와 에이전트의 연결도 끊겼다. 이제 로그인, token, 서비스 계정 가운데 무엇으로 붙였든 에이전트와 루틴이 그대로 쓴다.
  - 나간 사람의 계정으로 붙인 연결을 더 쓰고 싶지 않으면 끊거나 다시 연결한다. 워크스페이스의 연결은 오너가, 에이전트의 연결은 오너나 그 에이전트의 관리자가 한다. 누가 연결했는지는 연결 화면에 나온다.
  - 나간 사람이 서비스 계정의 키 파일을 가지고 있을 수 있으면 키를 새로 만들어 올리고 앞의 키를 지운다.
  - 나간 사람이 시작하고 끝내지 않은 연결의 로그인은 끝낼 수 없다.
- **에이전트의 MCP 계정은 세션을 시작한 사람과 말을 건 사람이 모두 지금 에이전트의 안쪽일 때 쓴다**(JeongJaeSoon/werft#4292). 웹 세션, 직접 메시지, API로 시작한 세션이 같다. 에이전트 계정을 켠 Slack 채널은 그대로 쓴다. 루틴이 연 세션은 루틴이 도는 채널의 스위치를 따르고, 꺼진 채널에서는 워크스페이스 연결을 쓴다. 새 채널은 꺼진 채로 시작한다. 다른 계정도 없어 도구를 쓰지 못하면, 말을 건 사람이 모두 안쪽인 턴에는 새 세션을 시작하라고(`new_session`), 안쪽이 아닌 사람이 만든 키의 턴에는 새 키를 만들라고(`new_key`) 답 아래와 API의 `mcp_refusals`에 나온다. 바깥 사람이 직접 부탁한 턴에는 할 일이 나오지 않는다.
- **팀에 공유한 세션은 어느 팀에서나 팀 안쪽만 본다**(JeongJaeSoon/werft#4292). `Unassigned agents` 팀의 에이전트에 공유한 세션도 담당 팀과 추가한 팀의 사람, 에이전트 관리자, 워크스페이스 오너가 본다. 올리기 전에 공유한 세션도 같다. 대화는 지워지지 않고, 시작한 사람과 이름으로 공유받은 사람은 계속 본다.
- **앞 턴을 시킨 사람이 그 에이전트를 더 쓸 수 없게 되면, 다음 사람의 턴은 앞 작업이 저장되거나 새 worker로 바뀐 뒤에 시작한다**(JeongJaeSoon/werft#4285). 물러나는 worker는 저장에 필요한 object store만 부를 수 있다. 기다리는 동안 까닭과 할 수 있는 일이 세션 화면과 스레드에 보이고, 그 세션을 멈출 수 있는 사람은 새로 시작할 수 있다.
- **부탁한 글을 Slack에서 지우면 그 일의 파일을 아무도 내려받을 수 없다.** 부탁한 사람과 파일을 올린 사람도 같고, 웹, API, 에이전트의 도구가 모두 같다. 세션을 시작한 글이면 그 세션의 파일과 첨부 파일 모두, 이어서 한 부탁이면 그 부탁에 붙인 파일과 그 부탁으로 만든 파일이다. 넘긴 일과 복제한 세션에 옮겨진 파일도 같다. 만든 파일과 웹에서 건넨 파일은 서버에 남는다.
  - 어느 부탁의 것인지 알 수 없는 파일도 가린다. 그래서 올리기 전에 만든 파일은, 같은 세션에서 지워진 부탁보다 뒤에 만들었거나 고쳤으면 지워지지 않은 부탁의 것이어도 함께 가려질 수 있다.
  - 올리기 전의 요청은 에이전트가 읽기만 한 글이 지워져도 가려질 수 있다. 올린 뒤의 요청은 부탁한 글이 지워질 때만 가린다.
  - 파일 이름도 저장 이력, 성과, 도구 기록, 저장하지 못한 까닭에 나오지 않는다. 도구 기록과 승인 요청에 나온 파일 내용도 같다. 아직 답을 기다리는 승인 요청은 답할 때까지 그대로 보인다. 사람과 에이전트가 주고받은 말은 그대로 보인다. 가린 까닭은 세션 화면과 API의 `withheld`, `files_withheld`에 나온다.
  - 부탁한 글에 붙인 파일을 뒤의 부탁이 그대로 복사한 파일도 가린다. 읽고 고쳐 만든 새 파일은 남는다.
  - 원래 세션을 삭제한 뒤에 글을 지워도 복제한 세션의 그 파일은 가려진다. 원래 세션이 비워졌고 가져온 파일이 어느 부탁의 것인지 기록이 없으면 가져온 파일을 가리고, 까닭을 `source_emptied`로 말한다. 복제한 세션에서 필요한 파일은 올리기 전에 내려받아 둔다.
- **오너가 자기의 숨긴 대화를 완전히 삭제한다.** 볼 수 없는 대화는 세션 ID와 숨긴 시각만 보고 한다. 지금 비밀번호나 다시 로그인으로 본인을 확인하고 이유를 고르면 7일 뒤에 삭제되고, 그동안 예약한 사람과 프라이머리 오너가 취소할 수 있다. 오너가 예약하면 Werft 앱이 프라이머리 오너에게, 프라이머리 오너가 그 예약을 취소하면 예약한 오너에게 DM으로 알린다. 프라이머리 오너에게 간 DM은 취소되거나 예약한 때가 지나면 그 결과로 바뀐다. DM이 갈 수 없으면 예약하는 화면이 그렇다고 말한다. 예약한 사람이 오너가 아니게 되어도 삭제는 예정대로 하고, 그때는 그 대화가 목록에 있는 다른 오너도 취소할 수 있다.
  - 로그인 서비스가 방금 로그인한 시각(`auth_time`)을 주지 않으면(Google 등), 비밀번호가 없는 오너와 프라이머리 오너는 삭제를 예약할 수 없다. 비밀번호가 있어야 한다. 콘솔의 비밀번호 만들기도 같은 본인 확인을 요구하므로, 운영자가 `login-recovery.ts reset-password`로 token을 발급해 만든다. 비밀번호 로그인을 닫은 동안에는 이 방법이 프라이머리 오너에게만 된다.
- **비밀을 뜻하는 이름 뒤의 값을 가리는 규칙이 넓어집니다**(JeongJaeSoon/werft#4269). 올릴 때 할 일은 없습니다. 저장된 글은 바꾸지 않습니다.
  - 여럿을 뜻하는 이름(`API keys`), 설명이 붙은 이름(`Password (staging)`), 같은 줄의 목록 표시 뒤에 적은 값도 가립니다. 이런 이름 뒤의 UUID는 모두 가립니다.
  - push, PR의 글, 스킬, Slack에 올리는 파일도 비밀을 뜻하는 이름 바로 뒤의 UUID가 있으면 막습니다. 몇 가지 숫자만 되풀이한 자리표시는 막지 않습니다. 막을 때의 글은 자리표시를 어떻게 적는지도 말합니다.
  - 에이전트의 답에서 가린 자리는 어디서나 읽는 사람의 언어로 `[가린 값]`처럼 보입니다.
- **내 계정으로 한 일의 결과는 늘 본인에게 먼저 보이고, 본인이 올리기를 눌러야 채널 스레드에 올라간다**(JeongJaeSoon/werft#4277). DM에서 시작한 일도 같다. DM 안의 답은 묻지 않는다.
- **에이전트가 실패한 CI 작업의 로그를 읽는다**(JeongJaeSoon/werft#4277). **workflow 파일 수정과 CI 결과 보기**가 켜진 에이전트가 세션이 쓸 수 있는 저장소의 로그만 읽는다. 서버가 받아 비밀 값으로 보이는 것을 가리고 넘기며, 로그 저장 주소는 세션에 열지 않는다. GitHub App에 새로 줄 권한은 없다.
- **병합할 수 있는지 물으면 그때 확인하고, 모자란 것을 모두 말한다**(JeongJaeSoon/werft#4277). 병합 스위치와 권한은 그대로다.
- **팀에 든 사람이 저절로 에이전트 관리자가 되지 않는다.** 담당 팀과 추가한 팀에서 팀 관리자만 에이전트의 관리자다. 팀 멤버는 에이전트를 쓰고, 기록을 보고, 묻는 것에 답하고, 긴급 정지하고, 루틴을 멈춘다. 설정, 연결, 채널, API 키, 쓸 수 있는 사람, 기억 설정, 긴급 정지를 푸는 일, 남이 만든 루틴을 고치고 다시 켜는 일은 에이전트 관리자가 한다.
  - 올린 직후에는 잃는 사람이 없다. 지금 팀에 있던 사람은 모두 팀 관리자로 시작한다. 올린 뒤에 팀에 넣는 사람은 팀 멤버다.
  - 담당 팀이 없던 에이전트를 모아 둔 팀만 다르다. 이 팀에서는 리드만 팀 관리자가 되고 나머지는 팀 멤버로 남는다.
- **팀 관리자가 자기 팀의 사람을 정한다.** 사람을 넣고 빼고, 팀 관리자를 정하고, 팀 이름을 바꾼다. 전에는 워크스페이스 어드민만 했다. 팀을 만들고 삭제하는 일은 그대로 워크스페이스 오너만 한다.
  - 권한 설정에서 역할이나 예외를 받은 팀의 사람은 워크스페이스 오너만 넣고 뺀다. 팀 관리자가 하면 까닭과 오너에게 부탁하라는 말로 거절한다.
- **이메일은 워크스페이스 오너에게만 보인다.** 자기 팀의 사람과 에이전트 관리자의 목록에서도 오너가 아니면 이름만 받는다. 이름 대신 이메일이 나오는 일도 없다. 이름 칸에 적은 이메일은 `@` 앞부분만 남고, 이미 저장된 이름도 올릴 때 그렇게 바뀐다.
- **처음 비밀번호를 만드는 것은 프라이머리 오너와 워크스페이스 오너만 할 수 있다.** 이미 있는 비밀번호를 바꾸는 일과 초대 링크, 재설정 링크로 만드는 일은 그대로다.
- **비밀번호 로그인을 닫은 동안에는 프라이머리 오너만 비밀번호로 들어온다.** 비상 로그인 담당(이전 설정)을 따로 정하는 설정은 없어진다. 프라이머리 오너를 넘기면 함께 넘어간다. 프라이머리 오너에게 비밀번호가 없으면 전에 정한 사람이 그대로 들어오고, 프라이머리 오너가 비밀번호를 만드는 순간 옮겨진다. 올릴 때 프라이머리 오너로 옮겨지면 앞 사람이 비밀번호로 연 로그인은 끊긴다.

### 그 밖

- **LocalStack 설치의 `upgrade`가 옮긴 세션 기록과 모델 호출의 파일도 옮겨 담는다**(JeongJaeSoon/werft#4332). 지금까지는 수거되지 않은 checkpoint가 하나도 없으면 옮겨 담지 않아, LocalStack이 다시 만들어질 때 그 파일을 잃었다.
  - LocalStack의 bucket이 이미 비어 있고 옮긴 기록이 있으면 `upgrade`가 서버를 띄우지 않고 멈춘다. `backup --stop`으로 받은 백업을 `reseed`로 넣은 뒤 다시 올린다. `start`로는 넘어가지 않는다.
- **공유 채널, 웹 검색, 채널 읽기 설정은 바꾼 칸만 저장한다**(JeongJaeSoon/werft#4321). API도 바꿀 칸만 받고, 보내지 않은 칸은 그대로 둔다. 모든 칸을 보내던 호출은 그대로 되고, 빈 요청은 `400`이다. receipt에는 바뀐 칸의 앞뒤 값만 남는다. api를 web보다 먼저 올린다. 새 콘솔은 이전 api에서 이 세 설정을 저장하지 못한다.
- **비활성화된 멤버가 초대로 돌아오면 얼린 세션도 풀린다**(JeongJaeSoon/werft#4306). 멤버 화면에서 다시 활성화한 것과 같다.
- **팀 멤버가 에이전트의 Slack 채널 목록을 읽고, 콘솔에서 긴급 정지한다**(JeongJaeSoon/werft#4292). 담당 팀과 추가한 팀의 팀 멤버에게 채널 이름과 상태가 보이고, 들어가 있지 않은 비공개 채널은 수만 보인다. API의 채널 목록도 같고 수는 `hidden_private_channels`에 있다. 채널 설정을 바꾸는 일과 다시 켜는 일은 에이전트 관리자와 워크스페이스 오너가 한다. 올릴 때 할 일은 없고 되돌릴 수 있다.
- **역할과 권한 화면이 첫 변경 뒤에도 그대로 보인다**(JeongJaeSoon/werft#4292). 새 역할, 이름 고치기, 역할 지정이 같다.
- **받은 메시지 보관 용량으로 세어 둔 값이 남은 메시지의 양과 어긋나면, 하루 한 번(03:30 UTC)의 점검이 실제에 맞춘다**(JeongJaeSoon/werft#4313). 전에는 경고 로그만 남겼다. 이제 로그의 글은 `The storage counter differed from the turns and was corrected`이고, 맞춘 뒤의 값이 `corrected_bytes`에 남는다. 전의 글(`The storage counter differs from the turns`)에 알림을 걸었으면 바꾼다.
- **받은 메시지 보관 용량에 닿았을 때 Slack과 웹의 글이 모두 오너에게 그 설정을 늘려 달라고 말한다**(JeongJaeSoon/werft#4313).
- **큰 PDF나 사진을 읽는 작업이 예상 비용 때문에 거절되지 않는다**(JeongJaeSoon/werft#4284). 전에는 파일 크기를 그대로 토큰 수로 세어서, 4.3MB 스캔 PDF 하나가 세션의 기본 한도 25달러를 넘는 것으로 잡혔다. 올릴 때 할 일은 없고 되돌릴 수 있다.
  - Claude 모델에 보내는 그림은 그림 수로, PDF는 쪽수와 안에 든 JPEG 사진을 뺀 크기로 예상한다. JPEG 사진이 없는 PDF는 쪽수만큼 전보다 조금 크게 잡힌다.
  - 암호가 걸렸거나 읽을 수 없는 PDF와 다른 모델에 보내는 파일은 전처럼 파일 크기로 예상한다.
  - 세션 한도와 월 예산의 값, 실제로 쓴 비용을 세는 법은 그대로다.
- **에이전트의 아주 긴 답을 세션 화면과 공개 API에서 빠진 곳 없이 읽는다**(JeongJaeSoon/werft#4283). 올릴 때 할 일은 없고 되돌릴 수 있다.
  - 공개 API의 세션 이벤트에서는 아주 긴 답(한글로 약 16,000자부터)이 `assistant` 이벤트 여러 개로 나뉜다. 둘째부터 `continues: true`가 붙고, 바로 앞 `text`에 그대로 이어 붙이면 된다.
  - Slack에는 40,000자까지 올린다. 더 길면 답이 길어 앞부분만 올렸다고 적고, 전체를 볼 수 있는 세션 링크를 단다.
  - 그 세션을 이어받은 새 세션의 에이전트는 앞 대화를 뒤에서부터 100,000자까지 받는다. 다른 에이전트가 맡긴 일의 답은 20,000자까지 전해진다.
- **저장소가 있는 세션의 작업 공간에 git이 추적하지 않는 심볼릭 링크가 있어도 저장합니다**(JeongJaeSoon/werft#4310). 전에는 저장이 거절되어, 거절하거나 [멈추기]로 멈춘 턴이 "결과를 확인하지 못함"으로 끝났습니다. 링크는 따라가지 않고 저장에서 빼며, 되살릴 때 그 이름을 에이전트와 스레드에 알립니다.
- **앞선 릴리스에서 없앤 서버 명령은 대신할 방법을 더 알리지 않는다**(JeongJaeSoon/werft#4301). 스크립트에 남아 있으면 뺀다. 명령의 이름은 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에 있다.
- **무시해도 안전한 옛 환경 변수와 chart 값의 안내를 없앤다**(JeongJaeSoon/werft#4301). `MAX_TURN_SECONDS`, `TRACE_CONTENT_MODE`, `codexSandbox` 등이 남아 있어도 경고하거나 거절하지 않는다. 앞선 판부터 읽지 않는 값이니 지운다. 보안, 데이터, 비용이 달라지는 옛 값의 경고와 거절은 그대로다.
- **모든 팀이 에이전트의 담당 팀이나 추가한 팀이 될 수 있다**(JeongJaeSoon/werft#4292). 역할과 예외도 모든 팀에 줄 수 있다. 팀 메모리와, 세션을 팀이 보는 새 세션으로 잇는 일도 모든 팀에서 된다.
- **앞선 판으로 되돌려도 팀, 에이전트, 사람은 그대로다**(JeongJaeSoon/werft#4292). 되돌리는 SQL은 `Unassigned agents` 팀의 에이전트에서 담당 팀에 공유한 세션을 그 팀을 고른 공유로 바꿔, 되돌린 판에서도 팀 밖에 열리지 않게 한다. SQL은 [역할의 이름이 바뀌는 절](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#역할의-이름과-팀-멤버의-권한이-바뀌는-릴리스)의 것 하나다.
- **작업을 저장하지 못하면 까닭과 할 일을 세션의 활동 탭과 스레드에 말한다**(JeongJaeSoon/werft#4285). API의 세션 응답에 `checkpoint_pending_cause`와 `next_turn_waits_for_save`가 더해진다.
- **서버가 내려갈 때 저장하지 못한 턴이 있어도 묻지 않고, 다음 말에서 마지막 저장본부터 이어 간다**(JeongJaeSoon/werft#4285). 저장된 것이 없으면 새로 시작한다. 무엇을 잃었는지는 다음 턴이 시작하기 전에 스레드와 화면에 보인다.
- **저장하지 못한 세션을 세션 화면에서 새로 시작하면 새 worker가 마지막 저장본에서 시작한다**(JeongJaeSoon/werft#4285). 저장하지 못한 작업이 사라질 수 있다는 것은 단추 옆에 나온다. Slack의 `!restart`와 API는 저장하지 못한 파일을 작업 폴더에 남기고, Slack은 답에서 그것을 말한다. API에서 버리려면 `discard_unsaved=true`를 붙인다. 읽을 수 있는 저장본이 없으면 폴더를 지우지 않는다.
- **`scripts/test-ops.sh upgrade`가 저장된 세션을 서비스를 멈추기 전에 검사한다**(JeongJaeSoon/werft#4282). 전에는 멈춘 채로 세션마다 다시 읽어, 세션이 많으면 수십 분 멈췄다. 이제 멈춘 뒤에는 그 사이 바뀐 것만 읽는다. 지워지거나 내용이 바뀐 저장본이 있으면 전처럼 올리지 않는다. 검사가 얼마나 끝났는지도 보인다. 되돌릴 수 있다.
- **LocalStack 시험 설치에서 설치를 띄운 폴더가 아닌 곳의 `scripts/test-ops.sh reseed`도 거절한다**(JeongJaeSoon/werft#4282). 저장된 세션이 남아 있을 때만 거절하고, 아무것도 바꾸지 않는다. `start`가 같은 폴더에서 거절할 때는 `AWS_REGION`이 바뀐 것인지 Docker Compose의 판처럼 다른 까닭인지 나누어 알린다.
- **서버의 디스크가 잠시 멈춰도 PostgreSQL이 복구에 들어가지 않는다**(JeongJaeSoon/werft#4282). 컨테이너의 상태 확인이 셸을 거치지 않고, 기다리는 시간을 3초에서 10초로 늘린다. 다음에 올릴 때 PostgreSQL 컨테이너가 한 번 다시 만들어진다.
- **LocalStack 시험 설치에서 설치를 띄운 폴더가 아닌 곳의 `scripts/test-ops.sh start`를 거절한다**(JeongJaeSoon/werft#4271). 전에는 LocalStack이 다시 만들어져 저장된 세션을 모두 잃었다. 이제 아무것도 바꾸지 않고 멈추며, 실행할 폴더를 오류에 적는다. 같은 폴더에서도 LocalStack의 설정(`AWS_REGION`)이 바뀌었으면 멈춘다. 저장된 세션을 버리고 옮기려면 `stop` 뒤 `start`를 실행한다. S3를 쓰는 설치는 전과 같다. 되돌릴 수 있다.
- **사용량의 다섯 탭이 숫자, 그래프, 목록 순서로 바뀌고, 비용 추이와 사람별 대화 비용, 성과, 업적에서 단가를 모르는 비용은 $0.00 대신 "금액 미상"으로 보인다**(JeongJaeSoon/werft#4295). 표에 있던 날짜별 값은 그래프 말풍선과 [자세히]에서 본다. 단가를 모르는 대화 호출은 [자세히]의 이름 표, 에이전트가 스스로 쓴 비용, 대화 비용의 종류에는 아직 적히지 않는다. 예산은 전처럼 단가를 모르는 호출을 $0으로 센다. 올릴 때 할 일은 없다.
- **모델 호출 파일(CSV)의 열 이름이 한 칸 바뀝니다.** "모델 호출 번호"가 "모델 호출 ID"가 됩니다. 영어는 "Model call number"에서 "Model call ID"로, 일본어는 "モデル呼び出し番号"에서 "モデル呼び出しID"로 바뀝니다. 열의 차례와 값은 그대로입니다. 받은 파일을 열 이름으로 읽는 프로그램이 있으면 이름을 바꿔 주세요.
- **콘솔의 설명을 줄이고, 무엇을 가리키는 값은 모두 ID로 부릅니다.** 늘 같은 값(활성, 성공)은 다를 때만 보이고, 긴 설명은 접혀 있습니다. 돈, 되돌릴 수 없는 일, 누가 볼 수 있는지는 그대로 보입니다. 휴대폰의 세션 목록에서는 세션마다의 비용을 빼고 세션 안에서 보입니다. API의 필드 이름은 바뀌지 않습니다.
- **자동 모드가 이어서 막아 사람에게 묻는 카드가 몇 번 막혔는지를 보는 사람의 언어로 말합니다.** 콘솔과 Slack이 같습니다. 이번 호출을 막은 이유는 원문 그대로입니다. 대기 중인 요청의 API에는 그 수와 이유가 `classifier_limit`으로 더해집니다.
- **결정이 끝난 요청에는 허용하면 어떻게 되는지를 적지 않고, 기다리는 것이 없으면 "수신함"에 0을 보이지 않습니다.**
- **Compose 설치의 백업이 끝까지 받지 못한 DB dump를 성공으로 치지 않고, 꺼 두었던 앱을 켜지 않는다**(JeongJaeSoon/werft#4305).
  - dump 끝에 `pg_dump`의 완료 줄이 없으면 백업이 실패하고 `.failed`가 남는다.
  - `scripts/test-ops.sh backup`은 백업 전에 실행 중이던 앱만 다시 켠다. `stop`으로 내려 둔 설치에서는 백업이 실패하고 아무것도 켜지 않는다. 백업 뒤에 앱이 켜지는 것에 기대던 절차가 있으면 `scripts/test-ops.sh start`를 따로 실행한다.
- **콘솔에서 쓰는 이름 몇 가지가 바뀝니다**(JeongJaeSoon/werft#4256). 올릴 때 할 일은 없습니다. API의 칸 이름과 저장된 값은 그대로라 전 버전으로 되돌릴 수 있습니다. 사내 안내 글에 화면 이름을 적어 두었다면 함께 고칩니다.
  - 외부 사이트의 "패키지 레지스트리"는 "패키지 받기", "막힌 기록"은 "막힌 주소"입니다. 막힌 주소를 알리는 Slack 글도 같습니다.
  - 접속 요청을 받아들이지 않은 것은 "돌려보냄"이 아니라 "거절"입니다.
  - 모든 팀을 가리키는 범위는 어디서나 "워크스페이스 전체"입니다.
- **세션을 열고 메시지를 보내는 요청이 빨라지고, 그만큼 DB 서버의 메모리를 더 쓴다**(JeongJaeSoon/werft#4286). api가 큰 조회의 계획을 연결마다 두고 다시 쓴다. api 한 대가 많아야 약 210 MB를 쓰므로, 올리는 동안 더 뜨는 한 대까지 세어 api의 최대 대수를 곱한 만큼 여유를 둔다. Compose 기본(1대)은 약 210 MB, chart 기본(2대, 올리는 동안 3대)은 약 630 MB다. `max_connections`가 커서 풀이 커진 설치도 api 한 대가 쓰는 값은 같다.
  - transaction 모드 풀러를 거치는 설치에서는 전과 같이 동작한다. 새 설정은 없다.
  - 자세한 셈은 [DB 연결 계약](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/database#큰-문장의-계획을-다시-쓰기)에 있다.
- **사람이 도구 권한을 거절하면 작업이 멈추고, 사람이 다시 말할 때까지 이어 가지 않는다**(JeongJaeSoon/werft#4240). 멈춰 있는 동안 온 다른 입력은 따로 두었다가 그 말과 함께 에이전트에게 전한다. 올릴 때 할 일은 없고 되돌릴 수 있다.
  - 되돌리기 전에, 거절로 멈춰 있는 대화에서 따로 둔 입력을 전하려면 그 대화에 먼저 메시지를 보낸다. 되돌린 동안 보낸 메시지에는 실리지 않고, 다시 올린 뒤에도 전해지지 않는다. 글은 화면에 남는다.
- **DB 연결의 `application_name` 끝에 `+moved-calls`가 붙는다**(JeongJaeSoon/werft#4272). 이름 전체를 맞춰 보는 경보나 화면이 있으면 앞부분만 보게 고친다. 모니터링 도구가 Werft와 같은 DB 사용자로 붙어 있으면 모델 호출을 옮기지 않는다.
- **Slack에 올린 안내가, 할 일이 끝나면 어디서 끝났든 결과로 바뀌거나 지워진다**(JeongJaeSoon/werft#4274). 올리고 나면 앞선 판이 최근 30일 동안 올린 안내도 맞춰져, 이미 끝난 일의 버튼이 사라지고 진행을 알리던 줄이 지워진다. 오너에게 간 숨기기 부탁 DM도 정해지면 결과로 바뀌는데, 앞선 판이 보낸 DM은 그대로 남는다. 올릴 때 할 일은 없고 되돌릴 수 있다.
  - 되돌려도 이미 바뀌거나 지워진 글은 전으로 돌아가지 않는다.
- **세션 제목에 부른 사람과 채널의 이름이 들어가지 않는다**(JeongJaeSoon/werft#4274). 이름을 빼면 무슨 일인지 알 수 없는 메시지로 시작한 세션은 제목 없이 시작하고, 첫 턴이 끝나면 제목이 붙는다. 이미 있는 제목은 바뀌지 않는다. 올릴 때 할 일은 없고 되돌릴 수 있다.
- **고쳐 달라고 부탁하면 에이전트가 먼저 묻지 않고 PR까지 열고, 그 PR의 리뷰를 기다려 의견대로 고친다**(JeongJaeSoon/werft#4277). "PR 없이"나 "바로 push해줘"는 그대로 따른다. 승인 리뷰가 와도 병합하지 않는다. 올릴 때 할 일은 없다.
- **부탁한 사람의 언어로 답하게 하는 안내를 붙인다**(JeongJaeSoon/werft#4277). 작업을 시작할 때, 사람이 한국어나 일본어로 쓴 턴, 리뷰를 받거나 멈춘 뒤 스스로 이어 가는 턴에 붙는다. 설정이나 지침에 정한 언어와, 다른 언어로 답해 달라는 부탁이 먼저다.
- **명령이 규칙으로 거절되면 에이전트가 까닭과 대신 쓸 방법을 받아 이어 간다**(JeongJaeSoon/werft#4277). 거절되던 명령은 그대로 거절된다.
- **대화에서 읽을 수 없는 기억을 물으면 여기서는 확인할 수 없다고 답한다**(JeongJaeSoon/werft#4277).
- **에이전트 관리 화면이 탭 대신 메뉴로 나뉜다.** 설정, 권한, 연결 탭에 모여 있던 것이 일반, 모델과 지침, 사람과 권한, MCP 서버, 비밀 값, 외부 사이트 접속, 예산 같은 쪽으로 나뉜다. 전 주소와 Slack 알림의 링크는 새 자리로 이어진다. 긴급 정지는 개요에 있다. 할 수 있는 사람은 바뀌지 않는다.
- **에이전트가 접속한 곳과 막힌 곳을 한 표로 본다.** 에이전트와 워크스페이스 설정의 외부 사이트 접속에 "접속 기록"이 생기고, 전의 "막힌 주소"와 "막힌 기록"은 여기로 합쳐진다. 에이전트의 접속 기록은 담당 팀과 추가한 팀의 팀 멤버도 본다. 담당 팀이 바뀌었으면 바뀐 뒤의 것만 나오고, 허용하거나 허용을 요청하는 버튼은 할 수 있는 사람에게만 있다.
- **접속한 주소와 막힌 주소를 한 번에 읽는 API가 생긴다.** 워크스페이스는 `GET /v1/workspace/egress-log`, 에이전트 하나는 `GET /v1/agents/{id}/egress-log`다. 줄의 날짜, 막힌 까닭, 메서드, 안내, 요청 수, 바이트는 모든 세션의 것을 합한다. 턴 수와 세션은 읽는 사람이 볼 수 있는 세션의 것이다. 기록 전체를 주소마다 합치므로 기록이 많으면 느려진다. 접속 30만 줄과 막힘 6만 줄에서 워크스페이스 첫 쪽은 약 1.5초, `from`으로 30일만 보면 약 0.2초, 에이전트 하나는 약 0.1초였다.
- **git과 공개 패키지 받기의 요청 수와 바이트를 센다.** 전에는 0으로 남았다. 올리기 전의 접속은 새 API에서 알 수 없음(`null`)으로 나온다.
- **팀 화면에서 여러 사람을 한 번에 다룬다.** 여러 명을 골라 한 번에 넣고, 팀 관리자나 팀 멤버로 한 번에 바꾼다. 팀 관리자가 없는 팀에는 정하라는 알림이 보이고, 마지막 팀 관리자를 빼거나 내리려 하면 먼저 올릴 사람을 고른다.
- **에이전트의 권한 화면이 관리자를 셋으로 나눠 보인다.** 담당 팀, 추가한 팀, 따로 지정한 에이전트 관리자로 나누고 사람마다 어느 팀 때문인지 적는다. 워크스페이스 멤버인 에이전트 관리자도 이 화면에서 다른 멤버를 이름으로 찾아 관리자로 넣고 뺀다.
- **"담당 팀이 보기"를 고르면 볼 팀의 이름이 모두 나온다.** 담당 팀뿐 아니라 추가한 팀도 적는다. API에서는 로그인한 사람이 읽는 에이전트와 세션 공유의 답에 `audience_teams`가 새로 온다. API 키에는 팀의 이름을 주지 않는다.
- **회사 로그인만 쓰던 오너가 비밀번호를 만든다.** 워크스페이스 오너는 내 계정의 로그인 수단에서 만들고, 프라이머리 오너는 비밀번호 로그인을 끄는 창에서도 만든다. 두 곳 모두 회사 로그인으로 다시 로그인해야 만들어진다.
- **단추와 메뉴가 서버의 판정만 보고 나온다.** 할 수 없는 일에는 어느 역할이 할 수 있는지 적는다.
- **웹 콘솔에서 메시지에 파일을 붙이고, 에이전트가 만든 파일을 답 바로 아래에서 받는다**(JeongJaeSoon/werft#4255). 앞 판으로 되돌릴 수 있다.
  - api를 web보다 먼저 올린다. 번들이나 chart로 함께 올리면 할 일이 없다.
  - 파일은 object store의 `uploads/`에 올라갔다가 세션으로 옮겨진다. object store를 쓰지 않는 설치에서는 파일을 붙일 수 없다. 객체 보호를 쓰지 않는 설치에서는 올린 파일을 자동으로 지우지 않는다.
  - migration `web_message_files`, `web_message_time_zone`, `web_task_drafts`가 표 둘과 칸을 더한다. 채우는 값은 없고, 앞 판으로 되돌릴 때 그대로 둔다.
  - 되돌려 둔 동안에도 보낸 파일과, 이 판으로 올린 뒤에 건넨 파일은 object store에 남고, 다시 올리면 전처럼 내려받는다. 그보다 먼저 건넨 파일은 남지 않을 수 있다.
  - 웹에서 한 말의 "오늘"은 그 사람 브라우저의 시간대로 읽는다. Slack에서 한 말과 루틴은 전과 같다.
- **웹의 일대일 대화에서 할 일이 분명하지 않으면 시작하기 전에 확인을 받는다**(JeongJaeSoon/werft#4255).
- **시작하기에서 GitHub 단계를 건너뛴 것이 브라우저가 아니라 워크스페이스에 남는다**(JeongJaeSoon/werft#4255). 전에 건너뛴 오너에게는 이 단계가 한 번 다시 보인다. 저장소를 쓰지 않으면 다시 건너뛴다.
- **Google Drive, 문서, 스프레드시트를 Google의 공식 MCP 서버로 연결한다**(JeongJaeSoon/werft#4275). MCP 서버를 등록하는 창에서 고르고, Google 로그인이나 서비스 계정으로 연결한다. 파일을 휴지통에 넣거나 공유된 파일을 고치기 전에 Google이 묻는 것은 웹과 Slack의 승인 카드로 나온다. 콘솔을 따로 서비스하면 api와 egress proxy를 web보다 먼저 올린다. 준비 순서는 [Google Drive 연동](https://jeongjaesoon.github.io/werft/ko/integrations/google-drive/)에 있다.
- **worker 이미지에 한국어와 일본어 글꼴(Sarasa UI J)이 들어간다**(JeongJaeSoon/werft#4275). 에이전트가 만드는 PDF와 그래프에 두 언어의 글자가 그대로 나온다. 이미지는 압축을 풀었을 때 약 44MB 커진다.
- **백업을 복원하거나 `stop` 뒤 `start`를 한 직후에도 사설 주소의 모델 서버와 MCP 서버에 연결된다**(JeongJaeSoon/werft#4282). 전에는 앞 컨테이너가 쓰던 주소를 그 서버가 받으면 최대 5분 동안 연결되지 않았다. 설치 자신의 주소로 나가는 연결은 전처럼 막는다. `docker compose down`과 `up`을 손으로 실행하면 여전히 최대 5분 걸릴 수 있다.
- **`agent_caller_limits.credentials_deny` 열을 없앤다**(JeongJaeSoon/werft#4282). `v0.6.21`부터 읽지도 쓰지도 않던 열이다. API는 이 이름의 값을 전처럼 까닭과 함께 거절한다. `v0.7.0`으로 되돌릴 수 있다. DB를 직접 읽는 도구가 이 열을 쓰면 뺀다.
- **저장소를 골라 연 세션의 checkpoint에 그 저장소의 원격에서 받은 이력을 넣지 않고, submodule이 있는 저장소의 세션도 저장한다**(JeongJaeSoon/werft#4254). 받은 이력은 되살릴 때 저장소에서 다시 받는다. 도중에 붙인 저장소에서 브랜치를 만들어 일하면 그 저장소의 이력은 checkpoint에 들어간다. 올릴 때 할 일은 없다. DB migration 하나가 `session_pushes`에 열을 더하고 index를 만든다. 앞 판으로 되돌릴 수 있지만, 그 전에 세션에서 남겨야 할 변경을 commit해서 push해 둔다.
  - 세션을 이어 가려면 그때도 저장소를 읽을 수 있어야 한다. GitHub App의 권한을 거두거나 저장소를 지우면 그 저장소의 세션은 돌아올 때까지 이어 가지 못한다.
  - 받았던 커밋이 원격에서 사라졌으면(강제 push로 밀려난 커밋은 GitHub이 나중에 지울 수 있다) 지금 브랜치에 세션의 변경을 합친다. 세션의 커밋은 커밋하지 않은 변경으로 합쳐지고, 원격에 없는 다른 로컬 브랜치의 커밋과 stash는 옮겨지지 않는다. 오래 쉴 세션은 지금 일하는 브랜치를 새 이름으로 push해 두면, 그 이력 위에서 만든 것은 그대로 돌아온다.
  - 이력이 큰 저장소를 쓰면 되살릴 때 그 이력만큼 세션 디스크가 더 든다.
  - 되돌린 동안에는 submodule이 있거나 이력이 256 MiB를 넘는 저장소의 세션이 새로 저장되지 않는다. 이력이 약 500 MiB를 넘으면 다시 올릴 때까지 세션이 이어지지 않는다. 저장본은 상하지 않는다.
  - 되돌린 판이 한 번 저장하면 stash의 내용과, `git add`한 뒤 작업 폴더에서 지운 내용은 알림 없이 사라진다.
  - 자세한 것은 [업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에 있다.
- **에이전트가 큰 사진이나 PDF, 긴 글을 읽어도 작업이 끊기지 않는다**(JeongJaeSoon/werft#4281). 전에는 도구 결과가 48KB쯤을 넘으면 "하던 턴이 끊겼습니다."가 나왔다. 올릴 때 할 일은 없고 되돌릴 수 있다.
  - 에이전트는 전과 같이 파일의 내용을 모두 읽는다. 줄어드는 것은 세션 기록뿐이다.
  - 세션 기록과 공개 API의 세션 이벤트에는 도구가 읽은 그림과 PDF의 내용 대신 `[PNG 346 KB]`처럼 종류와 크기가 남는다. 작은 파일도 같다.
  - 긴 글 결과는 가운데가 빠지고, 빠진 글자 수와 전체 글자 수가 그 자리에 보인다.

## v0.7.0

### 맞지 않는 변경

- **올리기 전: `v0.6.20` 이하인 설치는 `v0.6.21`로 먼저 올린다**(JeongJaeSoon/werft#4202). `v0.6.21`이면 할 일이 없다. 건너뛰면 아무것도 바꾸지 않고 거절하며 무엇을 먼저 할지 적는다. Docker Compose의 `scripts/test-ops.sh upgrade`는 서비스를 멈추기 전에 거절한다.
  - 되돌릴 때는 `v0.6.21`로만 되돌린다. 이 판으로 새로 설치한 DB에서는 `v0.6.21` 이하를 띄울 수 없다.
- **올리기 전: Docker Compose 설치에서 DB 소유자 암호(`POSTGRES_PASSWORD`)가 비었거나 기본값이면, 백업을 받은 뒤 암호를 바꾸고 바로 올린다**(JeongJaeSoon/werft#4230, JeongJaeSoon/werft#4202). `init-config`로 만든 설치, 외부 DB를 쓰는 설치, Kubernetes 설치는 할 일이 없다. 바꾸지 않았거나 DB와 설정 가운데 하나만 바꿨으면 `scripts/test-ops.sh upgrade`가 서비스를 멈추기 전에 거절하고 남은 일을 적는다. 데이터는 그대로 남고, 앞선 판으로 되돌릴 때는 암호를 바꾸기 전에 받은 백업을 쓰더라도 새 암호를 그대로 쓴다.
  - 다른 "올리기 전" 일을 모두 마친 뒤, 올리기 바로 앞에 [이 순서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#db-소유자-암호의-기본값을-거절하는-릴리스)로 한다. 암호를 바꾼 뒤 올리기를 끝낼 때까지 앞선 판의 checkout에서 백업하지 않는다.
  - 예약해 둔 백업을 멈추고, 백업을 받는다.
  - `openssl rand -hex 16`으로 새 값을 만든다. postgres 컨테이너에서 아래를 돌리고, 물으면 새 값을 넣는다.
  - env 파일의 `POSTGRES_PASSWORD`를 같은 값으로 바꾸고, 백업을 다시 받지 않고 바로 올린다.
  - worker까지 올린 뒤, 예약해 둔 백업을 새 판의 checkout에서 돌게 바꾸고 다시 켠다.
  ```sh
  docker exec -it <postgres-container> sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\password"'
  ```
- **올리기 전: Werft API를 부르는 프로그램이 있으면 아래를 쓰는지 보고 고친다.** 부르는 프로그램이 없으면 할 일이 없다.
  - 에이전트 API의 옛 이름(`active_release_id`, `agent_release_id`, `releases` 등)이 응답에서 빠지고, 요청에서도 새 이름만 받는다(JeongJaeSoon/werft#4208). 새 이름은 `v0.6.20`부터 쓸 수 있다. [빠지는 이름](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#api의-옛-이름과-env-두-개를-빼는-릴리스)을 모두 본다.
  - `GET /v1/receipts/{id}`는 볼 수 없는 receipt에 `403` 대신, 없을 때와 같은 `404`를 답한다(JeongJaeSoon/werft#4205). API 키에 필요한 scope가 없을 때는 전처럼 `403`이다.
  - 오류의 `message`로 갈라지는 코드는 `code`로 바꾼다(JeongJaeSoon/werft#4253). 작업을 시작하거나 이어 가지 못한 까닭의 `message`가 정해진 문장으로 바뀌었고, `code`는 그대로다.
  - 세션의 이벤트에서 `[REDACTED]`나 `<redacted>`를 찾는 스크립트는 `[가린 키: AWS]`, `[가린 값]`과 그 영어, 일본어 표시도 찾게 고친다(JeongJaeSoon/werft#4214). 이미 저장된 글, 로그, 감사 기록 내보내기의 `[REDACTED]`는 그대로다.
- **올리기 전: API 연결이나 저장소 설정 파일에 `OTEL_`로 시작하는 환경 변수를 두었으면 다른 이름으로 바꾼다**(JeongJaeSoon/werft#4248). 이 이름은 이제 Werft가 쓴다. 이미 등록한 것도 세션에 전달되지 않으므로, 그 값을 읽던 명령도 함께 고친다.

### 운영자가 꼭 할 일

- **올리기 전: 전에 삭제한 에이전트의 기억 가운데 남겨 둘 것이 있으면 백업한다**(JeongJaeSoon/werft#4247). 남은 기억은 올릴 때 한 번 지워지고 되돌릴 수 없다. 지금 있는 에이전트의 기억, 지난 세션, 비용, 감사 기록은 그대로다. [지워질 파일 수](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#삭제한-에이전트의-기억을-지우는-릴리스)를 먼저 볼 수 있고, 없으면 할 일이 없다.
- **올리기 전: PR 병합을 켠 에이전트가 있으면, 사람이 꼭 확인해야 하는 저장소에 GitHub의 필수 리뷰를 켰는지 본다**(JeongJaeSoon/werft#4253). 이 판부터 이 에이전트는 사람이 그 대화에서 부탁한 PR을 누가 열었든 병합한다. 병합을 켠 에이전트가 없으면 할 일이 없다.
- **올리기 전: 공개 패키지 레지스트리(crates.io, Maven Central, npm 등)를 허용 주소로 열어 쓰던 에이전트는 에이전트의 설정에서 "패키지 레지스트리"를 켠다**(JeongJaeSoon/werft#4215). 이 판부터 레지스트리의 주소는 허용 주소에 있어도 직접 열리지 않는다. 이미 켜져 있으면 아래만 본다.
  - uv는 `0.13.13` 이상에서 된다. 그보다 옛 uv를 쓰면 이미지나 프로젝트에서 올린다.
  - yarn 1을 쓰고 있었으면 `npm install`이나 `bun install`로 바꾼다. 둘 다 `yarn.lock`에 적힌 버전을 받는다.
- **올리기 전: 바깥으로 나가는 주소를 좁혀 둔 설치는 api에서 `raw.githubusercontent.com`의 `443`을 연다**(JeongJaeSoon/werft#4215). 악성 패키지 목록을 6시간마다 여기서 받는다. 열지 않으면 릴리스에 든 목록으로 막는다.
- **올리기 전: 직접 고친 Compose 파일을 쓰는 설치는 두 곳을 고친다.** 번들의 파일을 그대로 쓰면 할 일이 없다.
  - `TRACE_INGEST_URL`(기본 Compose는 `http://api:4319`)을 `api`, `slack`, `scheduler`, `reconciler`, `egress-proxy`에 넣는다(JeongJaeSoon/werft#4209). 없으면 그 역할의 로그와 트레이스가 나가지 않는다.
  - `scheduler`, `reconciler`, `slack`의 `depends_on`에서 `api`의 `condition`을 `service_started`로 바꾼다(JeongJaeSoon/werft#4227). 바꾸지 않으면 api가 뜰 때마다 20초를 다 기다린 뒤에 ready가 된다.
- **올리기 전: Kubernetes에서 정책이나 권한을 직접 만들어 둔 설치는 두 곳을 맞춘다.** chart가 만든 것만 쓰면 할 일이 없다.
  - 직접 만든 NetworkPolicy가 있으면 slack, scheduler, reconciler에서 api의 수신 포트(`config.tracing.ingestPort`, 기본 `4319`)로 가는 길을 연다(JeongJaeSoon/werft#4209).
  - ServiceAccount `<fullname>-workload`에 정책, image pull secret, 클라우드 권한을 이름으로 묶어 두었으면, Slack에 필요한 것을 `<fullname>-slack`에도 묶는다(JeongJaeSoon/werft#4230). Slack Pod가 이제 이 계정을 쓴다. annotation은 `serviceAccounts.slack.annotations`에 넣는다.
- **올리기 전: 사람이 없는 루틴이 비밀 설정 파일을 열거나 쓰면, 파일 이름을 바꾸거나 그 일을 사람이 맡는다**(JeongJaeSoon/werft#4207). `.env.acme-qa`, `.envrc`, `.env-`나 `.env_`로 시작하는 이름은 사람의 답을 기다리고, `web.env` 같은 이름은 거절된다. `web.env.example`처럼 견본을 뜻하는 말로 끝나는 이름은 거절하지 않는다. 그런 루틴이 없으면 할 일이 없다.
- **올리기 전: control-host 이미지 안의 `gitleaks`를 부르는 스크립트가 있으면 gitleaks를 따로 설치한다**(JeongJaeSoon/werft#4214). 이미지에 이 실행 파일이 더는 없다.
- **올리는 순서: Docker Compose는 control-host → egress proxy → worker, Kubernetes는 egress proxy → 제어 영역 → worker다.** 업그레이드 문서의 [Docker Compose 순서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#v070으로-올리는-순서)나 [Kubernetes 순서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-kubernetes/#v070으로-올리는-순서)를 그대로 따른다.
  - 앞의 것이 새 판으로 준비된 것을 본 뒤 다음 것을 바꾼다. worker까지 올려야 루틴의 시간대, 리마인드, Rust와 Java 패키지 받기가 된다.
  - 이번에 올리는 동안은 도는 턴이 끊길 수 있으니 도는 턴이 적을 때 올린다(JeongJaeSoon/werft#4227).
  - 콘솔은 api와 같은 이미지에 있어 따로 올리지 않는다. 모든 api가 새 판이 되면 열어 둔 콘솔을 새로 고친다.
  - Docker Compose에서는 control-host를 바꾸는 첫 단계에서 postgres, `egress-proxy`, 응답 서버의 컨테이너도 다시 만들어진다. 데이터 volume은 그대로 쓴다(JeongJaeSoon/werft#4202). 그동안 밖으로 나가는 요청이 끊기거나 멘션·DM의 답이 늦어질 수 있다.
- **올린 뒤: 다른 조직과 함께 쓰는 Slack 채널에서 연결한 도구(MCP 서버, API 연결, GitHub)나 파일 올리기를 쓰려면 켠다**(JeongJaeSoon/werft#4198). 저장소를 clone하고 fetch하는 것도 연결한 도구에 들어간다. 이런 채널이 없으면 할 일이 없다.
  - 워크스페이스 어드민이 **설정 > 연결·도구 > 앱 연동 > Slack**의 **다른 조직과 함께 쓰는 채널**에서 허용하고, 에이전트 관리자가 에이전트 **Slack** 탭의 **채널 설정**에서 채널마다 켠다.
  - 에이전트를 부르는 것은 켜진 채로 시작하고, 어드민이 같은 곳에서 끌 수 있다. 다른 조직이 새로 들어오면 달라지는 것은 [다른 조직과 함께 쓰는 채널](https://jeongjaesoon.github.io/werft/ko/integrations/slack/#shared-channels)에 있다.
- **올린 뒤: 기억을 켠 에이전트가 있으면 에이전트의 기억 탭에서 "폴더를 정할 기억"을 옮긴다**(JeongJaeSoon/werft#4211). 기억이 누가 읽을 수 있는지에 따라 폴더로 나뉘고, 배운 곳을 확인하지 못한 기억은 폴더에 넣기 전까지 답에 쓰지 않는다. 지워진 것은 없다. 기억을 켠 에이전트가 없거나 이 자리가 보이지 않으면 할 일이 없다.
  - 어드민과 에이전트 관리자가 읽어 보고 "모두"나 담당 팀의 폴더로 옮기거나 삭제한다. 남은 수는 api 로그의 `Sorted agents' memory into folders` 줄에 나온다([기억을 폴더로 나누는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#에이전트의-기억을-폴더로-나누는-릴리스)).
- **올린 뒤: 로그나 트레이스로 만든 경보와 화면이 있으면 바뀐 칸으로 고친다**(JeongJaeSoon/werft#4209, JeongJaeSoon/werft#4248). 없으면 할 일이 없다. `infra/datadog/definitions`를 쓰면 다시 넣는다. 칸의 뜻은 [로그 형식 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/observability/)에 있다.
  - `error.code`에는 Werft의 오류 코드만 들어간다. `ECONNREFUSED`, SQLSTATE, `not_in_channel`처럼 바깥에서 붙인 이름은 `error.source_code`로 옮겼다.
  - `fields.error`의 오류 문장은 `error.message`로, 데이터베이스 오류의 `fields.error_code`는 `error.source_code`로, 모델 호출의 `fields.exchange_id`는 `exchange_id`로, `conversation_runtime.exited`의 `fields.code`와 `fields.error`는 `error`의 칸으로 옮겼다.
  - 로그인 실패, 인증·권한·CSRF 거절, 서명이 틀린 webhook, 거절한 push, `Egress denied`는 `warn`에서 `info`가 되었다. `LOG_LEVEL=warn`이면 나오지 않는다. 실패한 턴의 `worker.turn.finalized`는 `info`에서 `warn`이 되었다.
  - egress proxy가 api의 답을 쓸 수 없어 막은 503은 `egress token refused`가 아니라 `egress authorization unavailable`로 시작한다. 실제 거절(401, 403, 409)의 문구는 그대로다.
  - Werft 서버의 트레이스에는 대화와 코드의 글이 없고, DB 쿼리는 100ms 이상 걸리거나 실패한 것만 따로 나온다. 쿼리 span을 세던 화면은 요청과 turn의 span에 있는 `werft.db.query_count`와 `werft.db.duration_ms`로 바꾼다.
- **올린 뒤: 저장소의 `.gitleaksignore`에 `kubernetes-secret-yaml` 규칙으로 적은 줄이 있으면 번호를 비밀 값이 있는 줄의 것으로 고친다**(JeongJaeSoon/werft#4214). 전에는 그 앞의 `kind: Secret`이나 `data:`가 있는 줄의 번호였다. 다른 규칙으로 적은 줄은 그대로 쓰인다. 비밀 값이 아닌 줄 때문에 push가 새로 막히면, 전처럼 기본 브랜치의 `.gitleaksignore`에 알려 준 `<경로>:<규칙>:<줄>`을 더한다.
- **올린 뒤: 주소가 `/invite/`로 시작하는 옛 초대 링크를 아직 쓰면 초대를 거두고 새 링크를 만들어 보낸다**(JeongJaeSoon/werft#4206). 옛 링크는 더 열리지 않는다. 콘솔의 **구성원·팀** 화면에서 한다. 콘솔이 지금 만드는 링크는 그대로 열리므로 할 일이 없다.

### 보안

- **Slack 스레드에서 세션의 진행을 물으면 물은 사람이 볼 수 있는 것만으로 답한다.**(JeongJaeSoon/werft#4253). Slack 계정을 연결했고 그 에이전트를 쓸 수 있으며 그 세션을 볼 수 있는 구성원에게는 세션의 진행으로 답하고, 우리 조직의 그 밖의 사람에게는 그 스레드에 이미 올라온 글만으로 답한다.
- **채널 요약은 Slack에 올라온 글과 답만으로 쓴다.**(JeongJaeSoon/werft#4253). 업데이트하면 요약은 빈 데서 새로 쌓이고, 그 전에 쓴 줄은 에이전트에게 주지 않는다.
- **PR 병합을 켠 에이전트는 사람이 그 대화에서 부탁한 PR을 병합한다. 누가 연 PR이든 된다.**(JeongJaeSoon/werft#4253). 필요한 검사와 리뷰는 저장소의 규칙이 정하고, 규칙을 우회하지 않는다. `auto` 모드에서는 자동 검사가 사람의 부탁이 있었는지 보고, 그 밖의 모드에서는 병합마다 사람이 승인한다. 승인 카드에는 저장소, 번호, 제목, 연 사람이 나오고 "이 세션 동안 허용"은 없다.
- **PR 병합이 꺼진 에이전트는 열린 PR의 commit을 그 PR이 병합될 브랜치에 push하지 못한다.**(JeongJaeSoon/werft#4253). 내용만 옮겨 새 commit으로 올리는 것까지 막으려면 그 브랜치에 GitHub의 규칙을 켠다.
- **비밀 값을 찾고 가리는 규칙이 하나로 합쳐졌다**(JeongJaeSoon/werft#4214). 답, 진행 글, 승인 카드, 로그, 감사 기록 내보내기, 텔레메트리, Slack에 올리는 파일, push, PR의 글, 스킬이 모두 같은 규칙을 쓴다. 비밀 값이 있는지 확인하지 못한 글과 파일은 내보내지 않는다.
- **push, PR의 글, 스킬, Slack에 올리는 파일을 막는 규칙이 늘었다**(JeongJaeSoon/werft#4214).
- **악성으로 알려진 패키지는 세션에 설치되지 않는다**(JeongJaeSoon/werft#4215). npm, PyPI, RubyGems, Go, crates.io, Maven Central에서 받는 버전을 악성 패키지 목록과 맞춰 본다. 버전 목록에서 빼고 파일은 거절하며, 거절의 글에 권고 번호와 다음에 할 일이 있다. 그 설치만 실패하고 세션은 이어진다.
  - 새 버전을 기다리는 기간이 `0`이어도 맞춰 본다.
  - 목록은 릴리스에 들어 있고, api가 6시간마다 새로 받는다. 받지 못하면 앞의 목록을 쓴다.
- **공개 패키지 레지스트리는 "공개 패키지 받기"로만 받는다**(JeongJaeSoon/werft#4215). 레지스트리의 주소는 허용 주소에 넣거나 공개 웹 읽기를 켜도 직접 열리지 않는다. "외부 사이트 접속" 화면의 그 줄 옆에 켤 설정을 알려 준다.
- **긴급 정지된 동안에는 Slack에 새 글을 올리지 않는다**(JeongJaeSoon/werft#4189). 채널, 에이전트, 워크스페이스 정지가 모두 같다. 답과 거기에 붙는 파일, 끝났다는 알림과 DM, 맡긴 일의 줄이 여기에 든다. 다시 켠 뒤에도 정지된 동안의 글은 저절로 나가지 않는다.
  - 이미 올라간 진행 줄, 맡긴 일의 줄, 승인과 질문 카드, 기다리기 안내는 그 자리에서 고친다.
  - 멈췄다는 안내와 시작하지 못한 부탁이 취소됐다는 한 줄은 그대로 나간다. 에이전트나 워크스페이스를 멈췄을 때는 요청을 받지 못했다는 안내처럼 사람이 방금 한 일에 답하는 한 줄도 나간다. 기본 Werft 앱이 어드민에게 보내는 운영 알림도 그대로 나간다.
  - 채널을 멈추면 그 채널의 일을 사람에게 알리는 DM도 보내지 않는다. 그 내용은 콘솔의 세션에서 본다. 에이전트 전체에 대한 관리자와 배포한 사람의 DM은 채널 정지와 상관없이 나간다.
  - 채널을 멈추면 부탁한 글에 붙은 "하는 중" 이모지를 뗀다.
  - 코드 채널로 옮긴 일은 원래 채널과 코드 채널 가운데 어느 쪽을 멈춰도 두 곳 모두에 같은 규칙이 걸리고, 둘 다 멈췄으면 둘 다 켜야 풀린다. 코드 채널을 멈춰도 원래 채널의 다른 스레드는 그대로다. 그 일을 두고 다른 스레드에 남기는 안내(코드 채널에서 이어 간다, 전하지 않았다)도 이 규칙을 따른다. 멈출 때 아직 열리지 않은 코드 채널은 열지 않는다.
  - 채널 스레드에서 자기 계정으로 하는 일은 그 스레드의 일과 함께 멈추고 함께 풀린다. 코드 채널로 옮긴 일도 같다. 자기 계정을 쓸지 묻지 못한 것은 다시 켠 뒤에 묻지 않고, 허락했지만 아직 시작하지 않은 일은 시작하지 않는다. 이 일과 이어지지 않은 다른 채널, DM, 웹에서 시작한 자기 세션은 멈추지 않는다.
  - 채널 긴급 정지로 멈춘 세션을 웹에서 열면 어느 채널의 정지인지 보인다. 지금 그 비공개 채널에 없는 사람에게는 이름 대신 "비공개 채널"로 보인다. 다른 긴급 정지도 걸려 있으면 모두 풀려야 한다고 말한다. API의 세션 상세에는 `emergency_stop_channel`과 `emergency_stop_channel_only`가 생겼다.
  - 자기 계정으로 한 일의 글이 정지로 스레드에 올라가지 않았으면 웹의 그 세션에 표시가 남고(API의 턴에는 `thread_posts_stopped`), 에이전트도 그 사실을 안다. 다시 켠 뒤 그 세션에서 부탁하면 새로 올린다.
  - 안 쓰는 세션을 삭제한다는 Slack 스레드의 예고는 다시 켠 뒤에 새로 하고, 7일도 그때부터 센다.
  - 새 규칙은 새 slack 역할이 지킨다. 새 판과 옛 판이 함께 도는 동안 옛 판이 보내는 글에는 적용되지 않는다.
- **세션이 정지된 동안에는 Werft를 거치는 GitHub 쓰기를 모두 거절한다.**(JeongJaeSoon/werft#4253). push, PR 만들기·고치기·닫기·병합, 댓글, 리뷰, 워크플로 실행이 같은 규칙을 쓰고, GitHub로 보내기 직전에 한 번 더 확인한다. API는 409 `SESSION_STOPPED`로 답한다. 정지를 푼 뒤에도 필요하면 다시 요청한다. 어드민이 종료한 세션도 같다. 그 세션의 PR은 워크스페이스 어드민이 콘솔에서 사유를 적고 닫을 수 있다. 닫지 못한 PR은 결과 창에서 다시 시도할 수 있다. 다시 해도 닫히지 않는 PR과 긴급 정지로 닫지 않은 PR에는 GitHub 링크가 보인다. 올린 뒤에 할 일은 없다.
- **콘솔과 API에서 내 계정의 연결 상태는 본인에게만 보인다.**(JeongJaeSoon/werft#4253).
- **프로그램이 처리하지 못한 오류와 실패한 명령의 오류 출력이 로그와 같은 가리기를 거친다**(JeongJaeSoon/werft#4209). 서버 프로그램에서는 로그와 같은 모양의 한 줄로 stderr에 남는다. 할 일은 없다.
- **작업을 시작하거나 이어 가지 못한 까닭은 정해진 문장으로만 보인다.**(JeongJaeSoon/werft#4253). 화면, API, 이벤트가 종류마다 같은 문장을 쓰고 자세한 내용은 서버 로그에 남는다. API의 오류 `code`는 그대로다.
- **비밀 설정 파일의 이름을 셸, Read, Write, Edit이 똑같이 다룬다**(JeongJaeSoon/werft#4207). 환경을 뜻하는 말(`qa`, `uat`, `ci`, `preview` 등)이 점·붙임표·밑줄 뒤에 오거나 대문자여도(`.env.acme-qa`, `.env.ACME_QA`) 사람에게 묻고, `.envrc`와 `.env-`·`.env_`로 시작하는 이름도 묻는다. 비밀 env 이름 앞에 말이 붙은 파일(`web.env`, `web.env.prod`)은 이름으로 가려 거절한다. 견본(`web.env.example`)은 거절하지 않는다. 셸에서 거절하는 비밀 파일의 이름이 늘었다. 파일 이름 때문에 거절되면 에이전트가 그 이름을 함께 받는다.
- **`auto` 세션의 권한 규칙을 싣지 못하면 세션은 도구를 실행하지 않는다**(JeongJaeSoon/werft#4207). 에이전트가 세션을 시작하지 못했다고 답하고 관리자에게 알리라고 안내한다.
- **에이전트 관리자에게도 관리의 "현황"이 열린다**(JeongJaeSoon/werft#4239). 자기가 관리하는 에이전트의 볼 일과 오늘 한 일만 보이고, 설치 전체의 비용과 실행 자리는 화면에도 API 답에도 없다. 비용, 실행 자리, 성과의 합계는 전체를 센다. 그 밖의 숫자와 모든 목록에는 보는 사람이 볼 수 있는 세션과 대화만 들어간다. 올릴 때 할 일은 없고, 앞 판으로 되돌릴 수 있다.
- **일을 부탁한 사람이 권한을 잃거나 부탁한 글이 지워지면 그 일의 백그라운드 명령도 끝난다.**(JeongJaeSoon/werft#4253). 도는 턴은 멈추고, 턴이 끝난 뒤 남은 명령은 worker가 다음 입력을 확인할 때(약 20초 안) 끝난다. 사람이 턴을 멈출 때도 백그라운드 명령을 함께 끝내고, 다음 턴을 시작할 때 에이전트에게 무엇이 끝났는지 알린다. 저장소 설정의 `start` 서버가 끝났으면 다시 띄우라고 알린다. 대화와 파일은 남는다. 올린 뒤에 할 일은 없다.
- **한 세션에서 막히거나 가려진 일이 10분 안에 10번 있으면 그 에이전트의 관리자에게 Slack DM을 보낸다.**(JeongJaeSoon/werft#4205). 막힌 바깥 접속, 규칙이 거절한 도구 호출, 비밀 값의 모양이라 가린 것을 합쳐 센다. DM에는 에이전트 이름, 수, 시각만 있고, 받는 사람이 볼 수 있다고 보낼 때에도 확인된 때만 세션 링크가 붙는다. 올린 뒤에 할 일은 없다.
- **승인 요청에 도구를 부른 때의 작업 폴더가 보인다.**(JeongJaeSoon/werft#4205). 웹과 Slack의 카드에 세션의 작업 공간 기준 경로로 적고, 작업 공간 밖이면 그렇다고 적는다. API에서는 요청의 `summary.folder`다. 올리기 전에 시작한 worker의 요청에는 이 줄이 없다.
- **명령처럼 작업 폴더에 따라 하는 일이 달라지는 호출의 허용은 카드에 보인 폴더에서만 쓰인다.**(JeongJaeSoon/werft#4205). 다른 폴더에서 같은 호출을 하거나 허용에 폴더가 적혀 있지 않으면 지금 폴더가 적힌 카드로 다시 묻는다. "이 세션 동안 허용"은 그대로다. 멈춰 있던 세션에서 올리기 전에 준 허용은 한 번 더 물을 수 있다.
- **설치 자신의 주소를 API 프로세스끼리 함께 쓴다.**(JeongJaeSoon/werft#4205). 설치의 호스트 이름이 답한 사설 주소를 5분 동안 DB에 두고, 어느 API 프로세스가 판정하든 그 주소로 가는 세션의 접속을 막는다.
- **대화와 코드의 글이 트레이스로 나가지 않는다**(JeongJaeSoon/werft#4209). 앞선 판은 수집기를 연결하면 프롬프트, 답변, 도구 입출력을 기본으로 실었다. 이제 번호, 상태, 시각, 오류, 비용만 나가고, 글을 싣는 설정은 없앴다.

### 그 밖

- **모델 가격표를 고친다**(JeongJaeSoon/werft#4246). 올릴 때 따로 할 일은 없고, 되돌리면 앞의 가격표로 센다.
  - `gpt-6-astra-healthcare`, `gpt-6-astra-law`, `gpt-6-rosalind`, `gpt-6.1-sol-healthcare`, `gpt-6.2-astra-healthcare`, `gpt-6.2-astra-law`, `gpt-6.2-sol-healthcare`는 2027-01-01부터도 같은 단가로 센다.
  - `claude-opus-5-6`의 fast는 6배가 아니라 2배로 센다.
  - `azure/eu/gpt-5.6-sol`, `-terra`, `-luna`의 12시간 캐시 쓰기는 Azure의 단가로 센다.
  - `gpt-6.2-cyber`와 `gpt-6.3-astra-law`를 더한다. 이 두 이름에 직접 정해 둔 단가는 더는 쓰지 않는다.
- **다음 업그레이드부터 api를 다시 띄우는 동안 진행 중인 턴이 끊기지 않는다**(JeongJaeSoon/werft#4227). egress proxy가 나가려던 요청을 붙잡아 두었다가 api가 다시 답하면 보낸다.
- **에이전트를 삭제하면 그 에이전트의 기억도 바로 완전히 삭제된다**(JeongJaeSoon/werft#4247).
- **보낼 Slack 글이 수십 개 밀려도 발송이 멈추지 않는다**(JeongJaeSoon/werft#4212). 이 판에서는 할 일이 없다. 글이 밀린 채 PostgreSQL이 통계를 새로 만들면 발송 문장 하나를 컴파일하는 데만 10초를 넘겨 취소되고, 그동안 어느 에이전트의 글도 나가지 않을 수 있었다. `v0.6.20`과 `v0.6.21`에도 같은 문장이 있다. slack 역할의 로그에 `57014`가 되풀이되면 이 문제일 수 있다.
  - 바로 올리지 못하면 그 데이터베이스의 소유자로 `ALTER DATABASE <데이터베이스 이름> SET jit = off`를 실행하고 slack 역할을 다시 시작한다. 이미 열린 연결에는 이 설정이 적용되지 않으므로 다시 시작해야 한다. 올린 다음에는 `ALTER DATABASE <데이터베이스 이름> RESET jit`으로 되돌린다.
- **승인이나 답을 기다리는 일은 시작된 자리에서 사람을 부른다**(JeongJaeSoon/werft#4231). 스레드의 일을 4시간 넘게 정하지 않거나 채널에 올리는 루틴이 승인을 기다리면, 에이전트 관리자를 그 스레드에서 멘션한다. DM은 공개 채널에 없는 관리자에게만 간다. 올릴 때 할 일은 없고, 되돌릴 수 있다.
  - 비공개 채널의 일은 그 채널에 없는 관리자에게 알리지 않고 스레드에서 초대를 부탁한다. 비공개 채널에서 에이전트를 쓰면 에이전트 관리자가 그 채널에 있는지 확인한다.
  - 자세한 것은 [승인 대기와 재개](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/sessions/waiting-and-resume.mdx)에 있다.
- **리뷰 승인, 워크플로 실행, PR 병합은 지금처럼 앱 연동 > GitHub와 에이전트의 GitHub 탭 두 곳에서 모두 켜야 한다**(JeongJaeSoon/werft#4253). 켜고 끈 값은 올려도 그대로다.
- **사람이 읽는 글에서는 키와 비밀 값만 가리고, 가린 자리에 `[가린 키: AWS]`처럼 종류를 적는다**(JeongJaeSoon/werft#4214). 종류를 모르면 `[가린 값]`이다. 글의 언어를 따라 영어나 일본어로도 적는다.
- **`max_tokens`, `token_count`, `tokenizer`처럼 비밀이 아닌 이름의 워크플로 입력은 승인 카드에 그대로 보인다**(JeongJaeSoon/werft#4214). 이 이름 때문에 거절되던 워크플로를 에이전트가 실행할 수 있다. `access_token`이나 `api-key` 같은 이름은 계속 가린다.
- **요청 하나의 실패로 egress proxy가 끝나지 않는다**(JeongJaeSoon/werft#4209). 할 일은 없다.
- **루틴은 자기 시간대로, 사람이 시킨 일은 그 사람의 Slack 프로필 시간대로 "오늘"을 안다**(JeongJaeSoon/werft#4188). 전에는 서버의 UTC 날짜로 알아, 일본 시간 오전 9시 전에 도는 루틴이 하루 전 날짜로 일했다. 시간대를 알 수 없으면 UTC로 알고, 그때는 날짜 옆에 UTC라고 함께 안다.
- **비밀번호 로그인을 닫은 동안에는 서버의 명령으로만 비밀번호를 재설정한다.**(JeongJaeSoon/werft#4253).
- **Rust(crates.io)와 Java(Maven Central) 패키지도 "공개 패키지 받기"로 받는다**(JeongJaeSoon/werft#4215). 도구마다 쓰는 설정과 되지 않는 도구는 [실행 격리](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/explanation/isolation/#github-packages사설-npmgem)에 있다.
- **심각한 취약점을 고친 버전은 새 버전을 기다리는 기간 없이 받는다. 잠금 파일에 적힌 버전은 해시가 맞을 때 기다리지 않는다**(JeongJaeSoon/werft#4215). 켤 것은 없다. 잠금 파일은 팀의 기본 브랜치에 있는 것을 연결한 GitHub App으로 GitHub에서 직접 읽는다.
- **세션이 설치한 공개 패키지의 버전을 DB에 남긴다**(JeongJaeSoon/werft#4215). 표 셋을 더하고 있는 행은 고치지 않는다. 막은 수와 목록의 나이는 지표 `werft_malicious_packages_blocked_total`과 `werft_package_advisory_list_age_seconds`로 본다.
- **콘솔의 모니터링 연동에서 Claude Code의 로그, 메트릭, 트레이스도 보낼 수 있다**(JeongJaeSoon/werft#4248). 연결하기 전에는 아무것도 보내지 않는다. 올릴 때 할 일은 없다.
- **로그의 오류에 분류(`error.category`), 다시 하면 될 수 있는지(`error.retryable`), 앞의 원인(`error.causes`)이 새로 나온다**(JeongJaeSoon/werft#4209). 할 일은 없다.
- **실패한 명령은 stderr에 로그 한 줄을 남긴다**(JeongJaeSoon/werft#4209). 실패한 명령의 종료 코드는 그대로다. 명령의 오류 출력을 읽는 스크립트가 있으면 확인한다. 터미널에서는 사람이 읽는 모양으로 나오고, 코드의 자리까지 보려면 `LOG_LEVEL=debug`로 다시 돌린다.
- **서버 프로그램이 처리하지 못한 오류를 만나면 stderr에 한 줄을 남기고 코드 1로 끝난다**(JeongJaeSoon/werft#4209). 할 일은 없다. 전에는 요청을 처리하다 난 이런 오류 뒤에 계속 도는 때가 있었다. Compose와 Kubernetes 설치에서는 다시 뜬다. 줄의 `event`는 `process.uncaught`나 `process.unhandled_rejection`이다.
- **로그를 사람이 읽는 모양으로 낼 수 있다**(JeongJaeSoon/werft#4209). 할 일은 없다. 새 설정 `LOG_FORMAT`(chart는 `config.logFormat`)의 기본은 지금과 같은 `json`이다. 수집기로 보내는 설치는 그대로 둔다.
- **실패한 턴에 오류 코드가 남는다**(JeongJaeSoon/werft#4209). 할 일은 없다. API의 턴에 `error_code`, 메트릭에 `werft_turns_failed_total{code}`가 생긴다. 이 판보다 앞선 api가 끝낸 턴은 코드가 비어 있고 메트릭에서 `code="none"`으로 센다. 옛 줄은 채우지 않는다.
- **에이전트가 Slack 스레드에서 다시 보기로 한 때가 되면 깨어나 스레드를 다시 읽고, 알릴 것이 있으면 답한다(리마인드)**(JeongJaeSoon/werft#4188). 전에는 때가 되었는지 기록만 했다. 깨어난 턴의 비용은 그 에이전트의 예산에 들고, 예산이 0이거나 80%에 닿았으면 깨어나지 않는다. 올릴 때 할 일은 없다.
  - 올리기 전에 때가 지난 것은 깨우지도 스레드에 알리지도 않고 끝낸다. 서버가 멈췄다 돌아와도 10분 넘게 지난 것은 깨우지 않는다.
  - 하나를 끄려면 부탁한 사람이 스레드에서 말하거나, Slack 홈 탭이나 웹 콘솔의 **지켜보는 일**에서 끈다. 한 에이전트의 것을 모두 막으려면 에이전트를 긴급 정지한다. 이때 그 에이전트의 다른 일도 모두 멈춘다. 설치 전체를 끄는 설정은 없다.
  - 코드 채널에 바깥 사람이 있으면 다시 보고 찾은 일을 그 채널로 옮긴 작업에 넘기지 않는다.
  - Slack에서 "한 번 다시 보기"라고 부르던 것을 웹 콘솔과 같은 "리마인드"로 맞췄다. 끝내는 버튼은 **끄기**다.
- **`auto` 세션에서 자동 검사가 막은 일은 에이전트가 먼저 다른 방법을 찾는다.** 연속으로 막히면 세 번째부터 하나가 통과할 때까지, 이어지지 않아도 모두 20번째에 사람에게 묻는다. 막힌 호출과 까닭은 콘솔의 대화에서 보이고 도구 감사 기록에 `hook_deny`로 남는다. 한 세션에서 막힌 일이 잦을 때의 알림은 사람에게 물었는지와 상관없이 막힌 호출을 한 번씩 센다. 검사가 판정하지 못한 호출은 지금처럼 바로 사람에게 묻고, 사람이 거절한 똑같은 호출은 지금처럼 다시 실행하지 않는다. `werft_tool_denials_last_10m`의 `hook_deny`에 경보를 걸어 두었다면 수가 늘 수 있다. Claude가 아닌 모델의 세션은 바뀌지 않는다.
- **에이전트의 기억이 누가 읽을 수 있는지에 따라 폴더로 나뉜다**(JeongJaeSoon/werft#4211). 턴은 답을 보는 사람이 모두 읽어도 되는 폴더만 읽는다. 규칙은 [폴더](https://jeongjaesoon.github.io/werft/ko/agents/memory/#folders)에 있다.
  - 담당 팀의 폴더나 다른 사람의 "나" 폴더를 읽은 세션은 지금 그 폴더를 볼 수 있는 사람만 이어 간다. 볼 수 없으면 시작한 사람도 보기와 멈추기만 되고, 새 세션을 시작한다.
  - 되돌리면 앞 판은 이미 있던 기억을 전처럼 읽고, 새로 적은 파일과 이 판에서 고친 파일은 읽지 않는다. 다시 올리면 그 파일도 그대로 쓴다.
- **새 버전이 Slack 권한을 더 물으면 승인할 수 있는 사람에게 Werft 앱이 DM을 한 통 보낸다**(JeongJaeSoon/werft#4206). 이 판으로 올릴 때 앞 판의 권한을 아직 승인하지 않은 앱이 있으면 어드민과 그 에이전트의 관리자에게 한 번 간다. 받고 싶지 않으면 올리기 전에 콘솔의 **에이전트 > Slack 앱 승인**에서 남은 앱을 승인한다.
- **외부 접속 추적 번호를 새 모양으로만 읽는다**(JeongJaeSoon/werft#4250). 앞선 판이 이미 새 모양으로 적으므로 할 일이 없다.
- **`TRACE_CONTENT_MODE`와 `PACKAGES_MIN_RELEASE_AGE_DAYS`를 더 옮기지 않는다**(JeongJaeSoon/werft#4208). 앞선 판의 migrate가 이미 콘솔의 세션 규칙으로 옮겼으니 env에 남아 있으면 지운다.
- **옛 push 승인과 Slack 연결 설정을 정리한다**(JeongJaeSoon/werft#4250). 예전에 push마다 사람의 승인을 받도록 설정한 에이전트는 앞선 판에서도 push가 막혀 있었고, migrate가 이 상태를 **push 막힘**으로 옮긴다. 다시 push하게 하려면 에이전트의 **GitHub** 탭에서 **막음 풀기**를 누른다. 앞선 판으로 되돌릴 수 있다.
  - migrate가 `Slack session links still have no report mode`로 멈추면 앞선 판을 다시 시작해 API 로그에 `Summary session links moved`가 남은 것을 보고 다시 올린다. 다시 시작하는 방법은 업그레이드 문서에 있다. 앞선 판을 한 번이라도 정상으로 시작했으면 멈추지 않는다.
- **chart의 콘솔 Ingress(`ingress.console.enabled`)를 ALB가 아닌 controller에도 만든다**(JeongJaeSoon/werft#4230). `ingress.className`에 controller의 IngressClass 이름을 넣고, 비어 있으면 render를 거부한다. ALB를 쓰는 설치는 만들어지는 Ingress가 그대로라 할 일이 없다. ALB가 아닌 controller에서는 chart의 render까지만 확인했다. 켜기 전에 [접속 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes/)의 네 가지를 맞춘다.
- **서버의 로그, 메트릭, 트레이스를 보낼 곳을 콘솔의 "모니터링 연동"에서 정한다**(JeongJaeSoon/werft#4209). Grafana Cloud, Datadog, Langfuse와 OTLP를 받는 다른 주소에 연결한다. `OTEL_EXPORTER_OTLP_*`로 트레이스를 보내던 설치는 같은 곳으로 계속 보내므로 올릴 때 할 일이 없다. 로그와 메트릭은 콘솔에서 켠다.
  - 로그를 켜면 저장소 이름, 에이전트가 요청한 주소의 호스트(막힌 요청도 포함), Slack 채널과 사람의 ID도 나간다. 나가는 칸은 [로그에 담기는 내용](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/data-locations/#sent-logs)에 모두 적었다.
  - `v0.6.21`로 되돌리면 앞선 판이 환경 변수의 주소로 다시 보내고 글도 실을 수 있다. 보내지 않으려면 되돌리기 전에 `OTEL_TRACES_EXPORTER`를 `none`으로 바꾼다.
  - 환경 변수를 지우거나 바꿀 때와 `TRACE_TENANT_*`를 쓸 때 볼 것은 [모니터링 연동을 콘솔로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#모니터링-연동을-콘솔로-옮기는-릴리스)에 있다.

## v0.6.21

- **되돌리기 전에 읽는다.** 이 판부터 에이전트가 다른 에이전트에게 일을 맡긴다. `v0.6.20`으로 되돌리면 맡긴 일에서 돌아온 답이 맡긴 세션을 볼 수 있는 사람 모두에게 보인다. 아래 항목과 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에서 먼저 할 일을 확인한다(JeongJaeSoon/werft#4173).
- **`v0.6.19` 이하에서는 `v0.6.20`으로 먼저 올리고, 이 판에서 되돌릴 때는 `v0.6.20`으로만 되돌린다**(JeongJaeSoon/werft#4190).
- **올리기 전에 없어진 Codex 엔진의 기록이 남아 있지 않은지 확인한다.** 남아 있으면 migrate가 실패한다(JeongJaeSoon/werft#4186).
- **올리기 전에 디스크와 워크플로의 입력 이름을 확인한다.** worker 이미지가 커지고(JeongJaeSoon/werft#4183), 승인 카드에서 가려지는 입력이 있는 워크플로 실행은 거절한다(JeongJaeSoon/werft#4191).
- **호환되지 않는 API 변경이 있다.** 외부 접속 목록의 `first_allowed_at`과 `last_at`이 날짜인 `first_on`과 `last_on`으로 바뀐다(JeongJaeSoon/werft#4169).
- **올린 뒤 에이전트의 Slack 앱을 다시 승인한다.** 승인하기 전에는 새 Slack 기능만 꺼져 있다(JeongJaeSoon/werft#4176, JeongJaeSoon/werft#4192).
- **올리는 순서: api를 web보다 먼저 올린다.** 올린 뒤 열어 둔 콘솔을 새로 고친다.
- **이 판의 migration은 16개다**(`20261226090833`–`20261226193414`). 큰 표에서는 오래 걸릴 수 있고, 문장 하나가 300초를 넘기면 migrate가 실패한다. 걸리는 시간은 재지 않았다. 지우는 것과 되돌리기는 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에 있다.

### 보안

- **코드 채널에 바깥 사람이 있으면 다른 곳에서 부탁한 일을 넘기지 않는다**(JeongJaeSoon/werft#4196).
- **도구 승인의 확인 값을 서버에서 계산한다**(JeongJaeSoon/werft#4191).
- **에이전트가 만든 파일을 Slack의 답 바로 아래에 올린다.** 에이전트가 도구로 고른 파일만 올리고, 답을 올리는 스레드에 답과 같은 판정을 거쳐 올린다. 다른 조직과 공유했거나 초대 중인 채널, 그런지 확인하지 못한 채널에는 올리지 않는다. 채널의 이 판정은 워크스페이스 MCP 서버를 쓸 때와 같다. 그런 채널에서는 에이전트가 까닭을 듣고 글로 답하며, 고른 뒤에 채널이 바뀌면 답 아래에 만든 파일의 수와 세션 링크만 남긴다(JeongJaeSoon/werft#4192).
  - 올리기 전에 파일의 이름과 내용을 세션에 넣은 비밀 값과 견주고, 같은 값이 있거나 열어서 확인하지 못한 파일은 올리지 않는다. 그림, 영상, 소리에 담긴 글자는 견주지 않는다.
  - 답 하나에 파일 10개까지다. 넘으면 에이전트가 압축 파일 하나로 묶어 올리거나, 올리지 않은 수와 세션에서 받을 수 있다는 것을 답에 적는다.
  - 올리지 못한 파일은 답 아래에 수와 세션 링크만 남기고, 이름과 이유는 세션을 볼 수 있는 사람에게 웹 콘솔에서 보인다.
  - 에이전트, 채널, 워크스페이스를 긴급 정지하거나 세션을 숨기면 아직 올리지 않은 파일은 올리지 않는다. 다시 켠 뒤에도 정지 전에 만든 파일을 저절로 올리지 않는다.
  - 세션을 숨기거나 삭제해도 이미 Slack에 올린 파일은 Slack에 남는다.
- **Slack 글에 붙인 파일을 종류를 가리지 않고 읽는다.** 글 하나에 20개, 파일 하나에 64MB까지다. 같은 스레드의 앞선 글에 붙은 파일도 부탁받으면 연다. 다른 조직 사람의 글에 붙은 파일, 글을 읽지 않는 게스트의 글에 붙은 파일, 누구의 글인지 확인하지 못한 파일은 열지 않는다(JeongJaeSoon/werft#4192).
  - Slack 앱을 삭제하면 웹에서 시작한 세션에 남은 파일 이름도 다른 Slack 내용과 같은 기한 안에 삭제한다.
- **세션이 다른 에이전트에게 맡긴 일의 결과는, 돌아온 때에 다른 조직과 공유하지 않은 채널의 세션만 받는다.** 스레드의 대화가 맡긴 일과 같은 판정이다. 채널이 그런지 확인하지 못하면 확인될 때까지 한 시간을 기다린다. 에이전트가 맡긴 일의 답을 다시 읽을 때도 그때의 채널로 판정하고, 답을 주지 않으면 까닭을 알려 준다(JeongJaeSoon/werft#4192).
- **코드 채널의 PR 링크와 탭은 그 채널에 있는 사람이 모두 일의 내용을 볼 수 있을 때만 보인다.** 원래 채널이 공개여도 같고, 게스트와 다른 조직 사람은 원래 채널에도 있어야 한다. 확인하지 못하면 1분마다 다시 확인한다(JeongJaeSoon/werft#4192).
- **Slack 홈 탭은 Slack과 연결 저장소에 다시 확인한 사람에게만 내 일과 계정을 보인다**(JeongJaeSoon/werft#4175). 그릴 때와 누를 때마다 확인한다. 게스트, 연결하지 않은 사람, 확인하지 못한 사람에게는 소개와 공개 채널만 보인다. 올릴 때 할 일은 없다.
- **Slack 계정 연결을 해제하면 그 연결로 맡겨 답을 기다리던 요청도 닫힌다**(JeongJaeSoon/werft#4175). 내가 만든 루틴은 그대로 계속된다. 올리기 전에 해제한 연결의 요청도 올린 뒤 닫힌다.
- **작업 세션이 Slack 글에 붙인 파일을 읽는다**(JeongJaeSoon/werft#4176). 에이전트를 부른 글, DM, 작업이 이어지는 스레드에 쓴 글(에이전트의 질문에 답하는 글 포함)의 파일만 받고, 사본은 object store의 그 세션 자리에 두어 세션을 볼 수 있는 사람만 본다. 세션을 지우면 함께 지우고, Slack에서 글이나 파일을 지우면 이어지는 정리 작업이 지운다. 읽지 못한 파일의 이름과 까닭은 웹 콘솔의 세션 화면에 보이고, Slack의 "Werft" 줄에는 수만 보인다.
- **이모지나 글의 ⋯ 메뉴로 부탁해도 멘션과 같은 판정을 거친다**(JeongJaeSoon/werft#4176). 부탁한 사람은 이모지를 붙이거나 메뉴를 고른 사람이고, 게스트와 다른 조직 사람이 쓴 글은 읽지 않는다.
- **부탁한 글에 🔔를 붙이면 일이 끝났을 때 결과로 가는 링크를 DM으로 한 번 받는다**(JeongJaeSoon/werft#4176). 결과의 내용은 적지 않고, 보낼 때 그 채널을 볼 수 있는 사람에게만 보낸다.
- **에이전트가 들어가지 않은 공개 채널의 글도 찾아 답한다**(JeongJaeSoon/werft#4176). 사람이 Slack에서 부른 때에만 찾는다. 답에는 어느 채널에서 찾았는지 적고, 그 대화에서 만든 루틴과 리마인드, 지켜보는 일에도 이어 적는다. 찾은 글에서 옮긴 40자 미만의 짧은 인용은 답과 새 세션에 남을 수 있고, 원래 글을 지워도 함께 지워지지 않는다.
- **사람이 부탁하면 하던 작업을 Slack 코드 채널로 옮긴다**(JeongJaeSoon/werft#4176). 코드 채널에 있는 사람이 모두 원래 채널에도 있을 때만 두 곳이 내용을 주고받고, 아니거나 확인하지 못하면 내용이 없는 한 줄과 웹 링크만 올린다. 원래 채널이 비공개면 코드 채널에 올리는 답과 승인 카드, 웹의 세션 화면도 두 채널에 모두 있는 사람에게만 보이고, 승인과 질문에 답하기도 누르는 때에 두 채널에 모두 있는 사람만 한다(`reason_code: code_channel_only`). 원래 채널이 공개면 회사 구성원은 코드 채널에 없어도 승인하거나 답하고, 게스트와 다른 조직 사람은 할 수 있는 설정이더라도 두 채널에 모두 있을 때만 한다. 이미 올라간 글은 나중에 코드 채널에 들어온 사람에게도 보인다. Slack에서 누가 코드 채널을 보관하든 일을 멈추고 원래 스레드로 돌아가며, 멈출 수 없는 사람이 보관했으면 감사 기록에 멈춘 사람이 아니라 보관한 사람으로 남는다(`stop_archived_code_channel`). 코드 채널에서 새로 시작한 작업은 다른 코드 채널로 옮기지 않는다.
- **앱 홈 탭은 옮긴 일을 코드 채널로 잇는다**(JeongJaeSoon/werft#4176). 원래 채널이 비공개면 지금 두 채널에 모두 있는 사람에게만 나온다. 일을 옮긴 코드 채널은 "연결된 채널"에 나오지 않는다.
- **옮긴 작업의 대화를 숨기거나 삭제하면 원래 스레드와 코드 채널에 함께 적용된다**(JeongJaeSoon/werft#4176). 코드 채널에서 새로 시작한 대화도 함께 숨기고 삭제한다. 어드민은 코드 채널에 있는 아무 글의 링크로 찾고, 숨겨 달라고 부탁하는 것은 원래 스레드를 시작한 사람만 한다. 숨길 때는 Slack의 코드 채널을 보관하지 않고, 되살리면 이어서 한다. 삭제하면 삭제가 끝난 뒤에 채널을 보관한다. 보관하지 못해도 삭제는 그대로 끝나고, 보관하지 못했다는 것만 감사 기록에 남는다(`archive_deleted_code_channel`).
- **코드 채널의 PR 탭에는 PR의 주소와 상태만 보낸다**(JeongJaeSoon/werft#4176). 코드 변경 내용은 Slack 글에도 탭에도 올리지 않는다.

### 운영자가 할 일

- **답을 받지 못한 GitHub 쓰기는 확인한 뒤 이어 가고, 끊긴 턴이 바깥에 한 일이 있을 수 있으면 먼저 보라고 에이전트에게 알린다**(JeongJaeSoon/werft#4194). 올릴 때 할 일은 없다.
  - 볼 길이 없는 일은 하기 전에 한 번 묻는다. 콘솔과 Slack의 **이어서 하기** 옆에도 이 말이 나오고, API의 턴에는 `may_have_reached_outside`가 붙는다.
- **에이전트에게 실행을 맡기는 GitHub 워크플로가 있으면 입력 이름을 확인한다**(JeongJaeSoon/werft#4191). 사람에게 승인을 묻는 워크플로 실행은 입력값이 하나라도 승인 카드에서 가려지면 카드를 올리지 않고 거절한다. 이 변경에는 DB migration이 없고, `v0.6.20`으로 되돌릴 수 있다.
  - 비밀이 아닌 값도 이름에 `token`, `secret`, `password`, `api_key` 같은 말이 들어 있으면 가려지고, `api-key`와 `apiKey`처럼 쓴 이름도 같다. `max_tokens`나 `token_count` 같은 이름도 막힌다.
  - 그런 입력은 워크플로 파일에서 이름을 바꾸거나, 사람이 GitHub에서 직접 실행한다. 가려지는 이름은 [올리기 안내](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx)에 있다.
- **내 계정을 쓴 세션에서 다른 에이전트에게 처음 맡길 때 본인에게 확인한다**(JeongJaeSoon/werft#4184). 할 일은 없다.
- **에이전트의 비밀 값은 어드민이 연 요청 안에서만 나간다. 비밀 값을 POST 같은 요청에도 붙일 수 있다**(JeongJaeSoon/werft#4182). 워크스페이스의 비밀 값은 **추가**와 **변경**에서 "읽기만"과 "모든 요청" 가운데 고른다.
  - API로 메서드를 넓게 정해 둔 에이전트의 값은, 올린 뒤 어드민이 허용 주소에서 그 요청을 열어야 할 수 있다. 막힌 요청은 막힌 주소에 나온다.
  - 전에 콘솔에서 저장한 값은 올린 뒤에도 읽는 요청에만 붙는다. POST에도 쓰려면 워크스페이스의 값은 어드민이 **변경**에서 "모든 요청"을 고른다. 에이전트의 값은 삭제하고 다시 추가한 뒤, 막히면 어드민이 허용 주소에서 그 요청을 연다.
- **에이전트를 삭제하면 그 에이전트의 루틴, 다시 알림, 지켜보기도 끝난다**(JeongJaeSoon/werft#4186). Slack의 루틴 카드에는 더 실행되지 않는다는 줄이 남고, 콘솔에서 고치거나 실행하면 까닭을 말하며 거절한다. 올릴 때 할 일은 없다.
- **에이전트의 Slack 앱을 다시 승인할 때 파일을 올리는 권한 `files:write`도 함께 승인한다.** 이번 판에서 새로 묻는 다른 권한과 한 번에 승인한다. 승인하기 전에는 답만 올리고 파일은 올리지 않는다(JeongJaeSoon/werft#4192).
  - 바깥으로 나가는 주소를 좁혀 둔 설치는 api에서 `files.slack.com`의 `443`을 연다. 막아 두면 파일을 읽지도 올리지도 못한다.
  - 파일은 새 image의 worker가 도는 세션부터 올린다. 앞선 image의 worker로 도는 세션에는 파일을 올리는 도구가 보이지 않는다.
  - migration `slack_files`가 표 셋과 `attempts`의 칸 하나를 더하고, `slack_outbox`와 `session_unread_files`의 값 검사를 넓힌다. 채우는 값은 없다. 잠금을 30초까지만 기다리고, 넘으면 migrate를 다시 돌리면 된다. 앞선 image로 되돌릴 때 그대로 둔다.
  - 앞선 image로 되돌리면 올리려고 줄에 넣은 파일은 그대로 기다리고, 같은 세션의 뒤 글도 그 스레드에서 함께 기다릴 수 있다. 답과 파일은 웹 콘솔에서 볼 수 있고, 새 image로 다시 올리면 기다리던 글이 한 번씩 올라간다.
- **에이전트의 다른 일이 월 예산을 잡아 두고 있을 때, 모델 호출이 바로 실패하지 않고 기다렸다가 이어 간다**(JeongJaeSoon/werft#4185). 사람이 기다리는 작업은 4분까지, 그 밖의 작업과 대화의 답은 2분까지 기다리고, 끝까지 풀리지 않으면 그 까닭을 말한다. 올릴 때 할 일은 없다.
  - 다른 일이 잡아 둔 예산이 풀리기를 기다리는 답은 한 에이전트에 하나씩이다. 여러 에이전트의 답이 함께 기다려 자리가 없으면 기다리지 않고 바로 알린다. 다른 에이전트의 답이 늦어지지 않게 하려는 것이다.
  - 예산이 조금 남았지만 한 번 부르기에 모자랄 때는 "다 썼다"가 아니라 모자라다고 말한다. 에이전트 홈 채널의 알림과 콘솔 홈의 할 일도 같다. 모자라다고 알린 뒤 정말 다 쓰면 한 번 더 알린다.
  - 다른 일이 잡아 두어 부르지 못한 것은 예산 알림을 보내지 않는다.
  - 올리기 전에 이번 달에 이미 남은 알림은 달이 바뀔 때까지 전의 글로 보인다.
- **둘러보기 루틴이 볼 곳을 읽지 못하면 그 채널에 한 줄로 알린다**(JeongJaeSoon/werft#4187). 올린 뒤 이 줄이 나오면 루틴의 회차 기록에서 까닭을 보고 빠진 권한이나 연결을 연다. 거절되거나 실패한 곳이 있으면 바뀐 것이 없어도 다음 회차를 연다.
- **에이전트가 한 사람에게 보내는 알림이 그 앱의 Slack DM으로 간다**(JeongJaeSoon/werft#4187). 앱에 `im:write`를 승인하지 않았으면 전처럼 Slack의 앱 목록 아래로 간다. DM으로 받으려면 앱 설치를 다시 승인한다.
- **작업의 일부를 저장하지 못한 채 끊긴 세션이 복구 결정을 묻지 않고 마지막 저장본에서 이어 간다.** 켜는 설정은 없다. **`v0.6.20`을 거쳐 올리고, 이 판에서 되돌릴 때는 `v0.6.20`보다 앞으로 되돌리지 않는다.** 더 앞의 판은 저장하지 못한 채 두고 간 세션에 복구 결정을 묻고, 어느 답으로도 저장본에서 이어지지 않는다. ([JeongJaeSoon/werft#4190](https://github.com/JeongJaeSoon/werft/pull/4190))
  - push나 바깥을 바꾸는 도구의 결과를 확인하지 못했으면, 사람이 다음 말을 보낼 때까지 턴을 시작하지 않는다. 이미 돈 턴은 다시 돌지 않는다. 세션 상세의 `continues_from_save`로 본다.
  - 다른 에이전트가 맡긴 세션이 끊기고 하던 일을 확인하지 못하면, 맡긴 에이전트가 실패와 확인하지 못한 도구의 이름을 듣고 이어서 답한다. 맡은 세션에 남은 답과 기다리기도 함께 끝난다. 확인할 push나 도구가 있으면 확인이 끝난 뒤에 듣는다.
  - `v0.6.20`으로 되돌릴 때 사람의 말을 기다리던 세션은 다시 올릴 때까지 그대로 둔다. 이미 이어 간 세션에 `outcome_unknown` 턴이 남아 있으면, 되돌린 동안 일시 정지한 뒤의 재개와, 답을 오래 기다리다 worker가 내려간 승인 요청이나 질문의 답이 거절된다. 그런 세션은 되돌린 동안 일시 정지하지 않는다.
  - 에이전트 키만 쓰는 세션과 이어 갈 저장본이 없는 세션은 전처럼 복구 결정 API를 쓴다.
- **저장이 계속 실패하는 쉬는 worker는 저장하지 못한 변경을 두고 내려가 실행 자리를 돌려준다.** 먼저 Slack 스레드에 알리고, 그 뒤 10분이 지나야 내려간다. 스레드가 없거나 스레드에 알리지 못하면 콘솔 수신함에 올리고, 받는 사람이 본 때부터(보지 않으면 24시간 뒤부터) 센다. 자리를 기다리는 사람이 없으면 마지막 턴이 끝난 지 6시간이 지나야 한다. 세션은 마지막 저장본에서 이어 간다. ([JeongJaeSoon/werft#4190](https://github.com/JeongJaeSoon/werft/pull/4190), [JeongJaeSoon/werft#4193](https://github.com/JeongJaeSoon/werft/pull/4193))
  - 미리 알고 싶으면 `werft_sessions_unsaved`(`reason`별)에 알림을 건다. 저장하지 못한 채 내려간 수는 control-host 로그의 `unsaved_releases_total`이다.
- **worker 이미지에 npm(`npx` 포함), pip, make, gcc, g++, curl, jq, Go가 들어가 이미지가 커진다**(JeongJaeSoon/werft#4183). 받는 크기는 약 490 MB에서 약 750 MB로, 푼 크기는 약 1.1 GB에서 약 1.9 GB로 는다. 올리기 전에 노드의 디스크를 확인한다. 이미지가 없는 Kubernetes 노드의 첫 세션이 더 늦게 뜨는 것을 줄이려면 `worker.prePull.enabled: true`로 미리 받는다. 이 변경에는 DB migration이 없고, 앞선 판으로 되돌릴 수 있다. 되돌린 뒤 시작하지 못하는 세션이 있으면 볼륨에 남은 패키지 폴더의 권한을 푼다([올리기 안내](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/run-server/self-hosting/upgrade-kubernetes.mdx)).
- **새로 설치한 Werft에서는 새 에이전트가 공개 패키지 레지스트리에서 받기를 켠 채로 만들어진다**(JeongJaeSoon/werft#4183). 올린 설치에서는 있던 에이전트도, 새로 만드는 에이전트도 그대로 꺼져 있다. 새 에이전트에 켜려면 워크스페이스 어드민이 **설정 > 시스템 설정 > 외부 사이트 접속**에서 기본값을 켜고, 그 뒤에 만드는 에이전트부터 켜진다. 열리는 곳은 전과 같이 npm, RubyGems, Go, PyPI의 공개 레지스트리뿐이다.
- **worker 이미지를 취약점 검사 도구로 보면 npm에 든 `tar`의 권고가 나온다**(JeongJaeSoon/werft#4183). 고친 `tar`를 담은 npm이 아직 나오지 않아 npm을 배포된 그대로 넣었다. 이 `tar`는 세션이 `npm`을 쓸 때 worker 안에서만 돈다([까닭](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/run-server/self-hosting/build-images.mdx)).
- **스레드의 루틴 [멈춤]과 [다시 켜기]가 연결한 구성원에게는 콘솔과 같은 규칙을 따른다**(JeongJaeSoon/werft#4175). 담당 팀 사람은 다른 사람이 만든 루틴도 멈출 수 있고, 담당 팀 밖의 사람은 자기가 만든 루틴이라도 다시 켤 수 없다. 연결하지 않은 사람의 규칙은 전과 같다. 올릴 때 할 일은 없다.
- **에이전트의 소개 글로 Slack 1:1의 추천 질문을 만든다**(JeongJaeSoon/werft#4175). 올린 뒤 Slack에 연결된 에이전트마다 그 에이전트의 연결과 판단용 모델을 한 번 부르고, 비용은 그 에이전트의 예산에 든다. 예산이 0이면 부르지 않는다. 읽을 수 없는 답이면 한 번 더 부른다.
  - 질문은 Slack 앱의 설정으로 보낸다. 앱이 이미 가진 권한과 이벤트는 바꾸지 않아 다시 승인할 것이 없다.
  - 워크스페이스의 Slack 구성 토큰이 끊겨 있으면 질문이 보이지 않는다. 토큰을 다시 등록하면 한 시간 안에 보낸다.
- **에이전트가 같은 워크스페이스의 다른 에이전트에게 일을 맡기고, 답이 돌아오면 이어서 답한다**(JeongJaeSoon/werft#4173). 켜는 설정은 없다. Werft 계정을 연결한 구성원이 시킨 일에서만 맡기고, 그 구성원이 쓸 수 없는 에이전트에게는 맡기지 않는다. 다른 조직과 함께 쓰는 채널과 웹의 1:1 대화에서는 맡기지 않는다.
  - **되돌리기 전에 읽는다.** 이 기능이 없는 판(`v0.6.20`과 그 앞의 모든 판)으로 되돌리면, 맡긴 일에서 돌아온 답이 맡긴 세션을 볼 수 있는 사람 모두에게 보인다. 맡은 세션을 볼 수 없는 사람에게도 보인다. 웹과 공개 채널의 세션은 시작한 사람이 되돌리기 전에 공개 범위를 "나만 보기"로 바꿀 수 있고, 바꾼 뒤에는 다시 넓힐 수 없다. 비공개 채널의 세션과 사람이 시작하지 않은 세션은 바꿀 수 없다. 그런 세션에서 맡긴 일의 답을 가려야 하면 되돌리지 않는다.
  - 비용은 일한 에이전트의 월 예산에서 쓴다. 예산이 0인 에이전트는 맡은 일을 시작하지 않는다. 맡기고 싶지 않은 에이전트는 쓸 수 있는 사람을 좁힌다.
  - 맡긴 에이전트가 쓴 부탁의 글만 넘어간다. 맡은 일의 승인 요청과 맡은 에이전트가 되물은 것에는 처음 시킨 사람만 답한다. 되물은 것에 답이 없으면 설정의 승인 요청 만료 시간이 지났을 때 맡긴 일이 끝난다.
  - Slack에서 맡기면 스레드에 맡긴 일을 알리는 메시지가 하나 생긴다. 처음에는 내용 없이 올라오고, 올라간 것을 확인하면 내용이 채워진다. 그 뒤로는 답이 돌아오거나, 되묻거나, 끝나거나 멈췄을 때만 제자리에서 바뀐다. 주고받은 내용은 그 채널을 보는 사람이 모두 맡은 세션을 볼 수 있을 때만 나온다. 아니면 누른 사람에게만 창으로 보여 준다. Slack 앱의 권한은 바뀌지 않는다.
  - 새 메시지는 새 slack 역할만 만들고 보낸다. 새 판과 옛 판이 함께 도는 동안 옛 판은 그 메시지를 건드리지 않고 남겨 둔다.
  - 콘솔이 새 API 경로를 부르므로 api를 web보다 먼저 올린다.
  - 앞 판으로 되돌릴 수 있다. 앞 판이 도는 동안 맡은 세션은 처음 시킨 사람에게만 보이고, 맡긴 일은 이어지지 않는다. 다시 올리면 이어 간다. 이어 가지 않게 하려면 되돌리기 전에 맡긴 세션을 멈춘다.
- **에이전트의 Slack 앱마다 Slack에서 한 번 다시 승인한다**(JeongJaeSoon/werft#4176). 새로 묻는 권한은 `files:read`, `reactions:read`, `commands`, `code_channels:manage`, `search:read.public`이다. 웹 콘솔의 에이전트 목록에 있는 "Slack 앱 승인"에서 워크스페이스 어드민이나 그 에이전트의 관리자가 누른다. 회사의 Slack이 앱 설치에 관리자 허락을 받게 되어 있으면 Slack 관리자의 허락도 필요하다.
  - 다시 승인하기 전에는 새 기능만 꺼져 있다. 첨부 파일 읽기, 이모지와 ⋯ 메뉴로 부탁하기와 🔔, 코드 채널로 옮기기, 공개 채널 검색이 그렇다. 전에 되던 것은 그대로 된다.
  - 공개 채널 검색은 처음에 켜져 있다. 쓰지 않으려면 승인하기 전에 앱 연동의 Slack 화면에서 "Slack 채널 검색"을 끈다. 그러면 `search:read.public`을 묻지 않는다. 나중에 켜면 그 앱만 한 번 더 승인한다.
- **PR 탭을 쓰려면 Slack 쪽에서 GitHub를 잇는다**(JeongJaeSoon/werft#4176). GitHub 조직의 소유자가 Slack Code GitHub App을 설치하고, Slack 관리자가 그 조직을 승인하고, 보는 사람이 자기 GitHub 계정을 연결한다. 잇지 않아도 PR 링크와 콘솔 링크는 올라온다.
- **바깥으로 나가는 주소를 좁혀 둔 설치는 api에서 `files.slack.com`과 `hooks.slack.com`의 `443`을 연다**(JeongJaeSoon/werft#4176). 막아 두면 첨부 파일을 읽지 못하고, 이모지로 부탁할 에이전트를 고른 뒤에 그 물음이 남는다.
- **세션 규칙의 "남은 작업 디스크 그대로 쓰기"(`workspace_reuse`)를 지웠다.** 쉬었다 돌아온 세션은 남은 작업 볼륨이 마지막 저장본과 같으면 늘 그대로 쓴다. 꺼 두었던 설치도 올리면 그대로 쓴다. 저장된 값은 남지만 읽지 않으며, v0.6.20으로 되돌리면 그 값이 다시 쓰인다. 올린 뒤에는 열어 둔 콘솔 화면을 새로 고친다.
- **외부 접속 목록의 처음과 마지막으로 나간 때를 날짜로 보인다**(JeongJaeSoon/werft#4169). `GET /v1/workspace/egress-accesses`와 `GET /v1/agents/{id}/egress-accesses`를 부르는 프로그램은 바뀐 칸으로 읽어야 한다.
  - `first_allowed_at`은 `first_on`(세션이 처음 나간 날)으로, `last_at`은 `last_on`(마지막으로 나간 날)으로 바뀌었다. 값은 UTC 날짜(`YYYY-MM-DD`)이다. 줄은 마지막으로 나간 날이 늦은 순이고, 같은 날이면 주소 이름 순이다.
  - 세션 하나를 읽는 `GET /v1/sessions/{id}/egress-accesses`는 그대로이다.
- **올리기 전에 없어진 Codex 엔진의 기록이 남아 있지 않은지 확인한다.** 남아 있으면 migrate가 남은 수를 적으며 실패한다. 이 판이 지우는 표와 행은 그대로 있고 앞선 migration은 적용된 채 남을 수 있으며, 기록을 지우고 다시 올리면 멈춘 곳부터 이어진다. 확인하고 지우는 SQL은 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#남은-codex-기록을-먼저-지우는-릴리스)에 있다.
- **채널 스레드에서 부탁한 사람에게 자기 계정을 쓸지 묻는다**(JeongJaeSoon/werft#4174). 그 채널에서 쓸 계정이 없는 MCP 서버가 필요하거나 상대 서버가 채널의 계정을 거절하면, 본인에게만 카드가 가고 본인이 고른 방식대로만 스레드에 올라간다. 올리면 바로 켜진다.
  - 어떤 서버를 묻지 않게 하려면 그 서버의 **연결 단위**에서 개인을 끈다. 개인 연결이 있으면 함께 끊긴다.
  - 모든 답을 본인이 먼저 보게 하려면 **설정 › 연결·도구 › MCP 서버**의 **개인 계정 MCP 결과 검토**를 켠다.
  - **허락**을 고른 답이 민감해 보이는지는 엔진의 auto mode가 판단하며 보장은 아니다. 자세한 것은 [채널 스레드에서 내 계정 쓰기](https://jeongjaesoon.github.io/werft/ko/agents/permissions/#slack-account-card)를 본다.
- **MCP 서버가 도구 호출을 받지 않으면 부탁한 사람에게만 까닭을 한 줄로 알린다**(JeongJaeSoon/werft#4174). 따로 할 일은 없다.

## v0.6.20

- **올리기 전에 지킬 브랜치를 GitHub의 규칙에 넣는다.** 기본 브랜치 push, 태그, 브랜치 삭제, 강제 push를 이제 GitHub의 규칙이 정한다. **보호 규칙이 없는 저장소는 업데이트하면 이것이 모두 열린다**(JeongJaeSoon/werft#4171).
- **`v0.6.18` 이하에서는 `v0.6.19`로 먼저 올리고, 이 판에서 되돌릴 때는 `v0.6.19`로만 되돌린다.** `v0.6.14` 이하에서는 `v0.6.15`를 거쳐 `v0.6.19`로 올린다(JeongJaeSoon/werft#4168, JeongJaeSoon/werft#4153).
- **숨긴 대화가 있거나 삭제가 진행 중이면 앞선 판으로 되돌리지 않는다**(JeongJaeSoon/werft#4159).
- **호환되지 않는 API 변경이 있다.** 턴을 멈춘 뒤 열린 세션의 `status`는 `idle`이고, 세션을 종료하면 바로 닫힌다. push 요청 API, 팀 월 예산 API, 세션을 만들 때의 `agent_release_id`가 없어진다. 아래 항목을 확인한다(JeongJaeSoon/werft#4132, JeongJaeSoon/werft#4124, JeongJaeSoon/werft#4171, JeongJaeSoon/werft#4153).
- **응답 서버가 있는 설치에서는 올린 뒤 모든 에이전트가 부르면 답한다.** 답하지 않게 둘 에이전트는 채널 줄의 스위치를 끄거나 에이전트를 끈다(JeongJaeSoon/werft#4178).
- **서버 명령 `budget-unknown`과 `slack-app`이 없어진다.** 부르는 스크립트가 있으면 뺀다(JeongJaeSoon/werft#4178).
- **프라이머리 오너는 올리기 전에 원래 방법으로 로그인되는지 확인한다**(JeongJaeSoon/werft#4142).
- **올리는 순서: api를 web과 worker보다 먼저 올린다.** Compose는 control-host, egress proxy, worker의 차례이고 Kubernetes는 안내의 단계를 따른다. 올린 뒤 열어 둔 콘솔을 새로 고친다.
- **이 판의 migration은 40개다**(`0726`–`0734`와 이름이 만든 시각인 `20261225140257`–`20261226050127`). 색인을 만들고 조건을 확인하는 것이 있어 큰 표에서 오래 걸릴 수 있고, 문장 하나가 300초를 넘기면 migrate가 실패한다. 걸리는 시간은 재지 않았다. 표와 열의 내용을 지우는 것과 고치는 것, 되돌리기는 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에 있다(JeongJaeSoon/werft#4162).

### 보안

- **비공개 채널의 이름은 그 채널에 있는 사람에게만 보인다**(JeongJaeSoon/werft#4178). 그 밖의 사람에게는 "비공개 채널"과 채널 ID가 보인다. 에이전트의 Slack 탭에서는 채널을 승인할 수 있는 워크스페이스 어드민과 그 에이전트의 관리자에게도 이름이 보인다.
- **스레드를 떠난 세션은 그 스레드의 대화가 읽는 진행 중인 작업에 들지 않는다**(JeongJaeSoon/werft#4167). 웹에서 보는 사람을 좁힌 세션이 그렇고, 그 일을 시킨 사람이 스레드에서 물어도 같다. 부탁한 글의 상태 이모지도 떠난 때에 뗀다. 세션은 웹에서 그대로 이어지며, 올린 뒤에 할 일은 없다.
- **이름으로 가려 거절하는 비밀 설정 파일이 늘었다**(JeongJaeSoon/werft#4168). `.env.prod`, `.env.stage`, `.env.dev`, `.env.testing`, `.env.live`, `.env.bak`, `.env.backup`, `.env.old`와 `.env.`로 시작해 `.local`로 끝나는 이름을 더했다. 하위 폴더에서도 같고, 견본(`.env.example` 등)은 거절하지 않는다.
- **감사 기록에서 API key를 폐기한 까닭은 key의 이름을 볼 수 있는 사람에게만 보인다**(JeongJaeSoon/werft#4150). key의 주인과 구성원을 관리하는 사람이다. 목록과 NDJSON 내보내기가 같은 규칙을 쓰고, 다른 사람에게는 `key_revocation.reason`이 `null`이다. 올린 뒤에 할 일은 없다.
- **루틴을 만든 사람, 변경 이력의 "누가", 대화 기록의 요청자가 이름으로 보인다**(JeongJaeSoon/werft#4158). 그 줄을 이미 읽을 수 있는 사람에게만 표시 이름과 활성 여부를 준다. 이메일과 역할은 주지 않고, 볼 수 없는 대화의 사람과 다른 워크스페이스 사람의 이름은 나가지 않는다. Slack 게스트에게는 이름을 주지 않는다. 구성원 목록의 권한은 바뀌지 않는다. 올릴 때 할 일은 없다.
- **세션을 볼 수 있는 사람은 그 세션이 지켜보거나 기다리는 일을 모두 본다**(JeongJaeSoon/werft#4158). 에이전트를 볼 수 없게 된 사람도 세션을 볼 수 있으면 같다. 끄는 일은 전처럼 그 에이전트를 관리하는 사람과 부탁한 사람만 한다. 올릴 때 할 일은 없다.
- **스킬을 올릴 때도 push와 같은 검사기를 쓴다**(JeongJaeSoon/werft#4171). 비밀 값으로 보이는 것을 찾거나 검사가 끝나지 않으면 저장하지 않고, 어느 파일의 어디인지만 알린다. 이미 저장한 스킬은 다시 검사하지 않는다. 올린 뒤에 할 일은 없다.
- **개인 대화와 "나만 보기" 세션의 push와 PR은 그 세션을 볼 수 있는 사람에게만 보인다**(JeongJaeSoon/werft#4171). 이 세션에서도 `git push`와 `gh`가 GitHub App의 이름으로 나가고, 진짜 token은 세션 안에 들어가지 않는다.
- **에이전트의 담당 팀을 바꾸면 고르지 않은 연결, 따로 지정한 관리자, API 키가 끊긴다**(JeongJaeSoon/werft#4156). 확인 창에서 고른 것만 넘어간다. 켜진 루틴은 멈추고, 기다리던 승인, 질문, 주소 허용 요청은 취소한 뒤 요청한 사람에게 알린다. 지난 "담당 팀이 보기" 세션은 그때의 팀 것으로 남아 새 팀에 열리지 않는다. 비용, 토큰, 실행 시간은 쓴 때의 팀으로 센다. 루틴의 이번 달 숫자와 막힌 기록은 새 팀에 바뀐 뒤의 것부터 보인다.
- **둘러보기 회차는 바깥에서 읽기만 한다**(JeongJaeSoon/werft#4141). 어드민이 연 허용 주소로도 GET, HEAD, OPTIONS 요청만 나가고, 그 밖의 요청은 거절해 거절 목록에 남긴다. 세션에 붙인 저장소는 그대로 clone하고 fetch하지만, 붙이지 않은 git 서버의 저장소는 회차에서 받지 못한다. 사람, Slack 봇, API 키가 그 세션에 턴을 보내면 그 턴부터 평소처럼 나간다. 모델, MCP 서버 호출과 둘러보기가 아닌 세션은 그대로다.
- **chart의 scheduler Role이 지금 쓰는 worker namespace의 Pod에 `patch`를 갖는다**(JeongJaeSoon/werft#4129). 데운 Pod를 세션에 줄 때 세션 표시와 노드 유지 annotation을 붙이는 데만 쓴다. 옮기기 전 namespace에는 주지 않는다.
- **구성원이 MCP 서버에 자기 계정을 연결하면 자기 Slack DM과 나만 보는 웹 세션의 호출이 그 계정으로 나간다**(JeongJaeSoon/werft#4121). 연결은 콘솔의 내 계정 › 연동 계정에서 본인만 하고 끊는다. 저장한 로그인 정보는 어드민도 보거나 바꿀 수 없다. 아무도 연결하지 않으면 바뀌는 것이 없다.
  - 그 세션을 시작한 본인의 말만 전해진 실행에서만 쓴다. 다른 사람이 말을 보탠 실행, API 키와 루틴의 턴, 다른 에이전트가 넘긴 작업, 미리보기 세션에서는 쓰지 않는다. 호출할 때마다 보고, 확인하지 못하면 에이전트 계정이나 워크스페이스 연결을 쓴다.
  - 누구의 계정을 썼는지는 `call_mcp` 영수증의 `connection_owner`에 `user`로 남는다. 다시 로그인해야 해서 다른 계정으로 부르면 Slack 답 아래와 웹의 세션 활동에 한 줄이 남는다. 쓸 다른 계정이 없으면 다시 로그인하라는 한 줄이 내 계정 화면의 링크와 함께 세션마다 한 번 나온다.
  - 서버마다 개인 계정을 받지 않게 하려면 **설정 › 연결·도구 › MCP 서버**의 **연결 단위**에서 개인을 끈다. 끄면 이미 연결한 개인 계정도 끊긴다.
- **개인 계정으로 받은 MCP 결과의 본문은 감사 보기에 나오지 않는다**(JeongJaeSoon/werft#4121). 누구의 계정으로 받았는지 기록이 없는 MCP 결과도 같다. 그런 결과를 받은 턴부터 그 세션이 끝날 때까지는 파일 읽기와 명령 같은 도구의 결과도 나오지 않는다. 상관없는 명령의 결과도 가려진다. 결과 자리에는 까닭(`result_withheld`)만 있다. 에이전트가 답이나 다음 도구 입력에 옮겨 적은 글과, 바깥에 쓴 뒤 다시 읽은 글은 보인다.
- **세션에는 그 세션이 쓰는 계정으로 읽은 도구 목록이 실린다**(JeongJaeSoon/werft#4121). 워크스페이스 연결이 없는 서버도 에이전트 계정이나 개인 계정만으로 도구가 나온다. 도구별 허용·차단은 어느 계정으로 부르든 같다. 에이전트 계정에만 있는 도구의 이름은 워크스페이스 어드민과 그 에이전트의 관리자에게만 보인다.
- **감사 기록의 사본을 파일 저장소(S3)에 둘 수 있다**(JeongJaeSoon/werft#4134). 세션 규칙의 "감사 기록의 사본을 파일 저장소에 두기"를 켜면 이 서버의 모든 워크스페이스의 감사 기록을 checkpoint bucket의 `audit-log/` 아래에 복사하고, 회사의 SIEM이 그것을 읽을 수 있다. 기본은 꺼짐이다. 켜기 전의 기록도 가고, 비밀 값은 가린다. 파일의 꼴과 SIEM을 붙이는 법은 [저장소 레퍼런스](https://jeongjaesoon.github.io/werft/run-server/self-hosting/reference/storage/)에 있다.
- **감사 기록을 "사본이 있음"으로 적는 일은 사본을 만드는 프로세스만 할 수 있다**(JeongJaeSoon/werft#4134). 설치가 스스로 만든 키로 확인하고, 맞지 않으면 DB가 거절한다. 운영자가 새로 넣을 값은 없다.
- **"이 세션 동안 허용"으로 묻지 않고 돈 도구 호출에도 허용한 사람과 처음 허용한 요청이 감사 기록에 남는다**(JeongJaeSoon/werft#4134). 이런 행의 `basis`는 `session_approval`이다. 서버가 저장된 허용과 그 규칙을 다시 맞춰 보고, 맞지 않으면 확인되지 않은 것으로 남긴다. 새 worker 이미지로 도는 세션부터 적용되고, 이미 있는 행은 고치지 않는다.

### 운영자가 할 일

- **만들다가 끊긴 Slack 앱은 워크스페이스 어드민이 콘솔에서 다시 만든다**(JeongJaeSoon/werft#4178). 할 일은 없다. 계정 연결용 앱을 만들고 다시 만들던 `slack-app` 서버 명령은 지웠다. 그 명령을 부르는 스크립트가 있으면 뺀다.
  - 에이전트의 앱은 에이전트의 Slack 탭에서, 계정을 연결하고 알림을 보내는 Werft 앱은 앱 연동의 Slack 화면에서 [다시 만들기]를 누른다.
  - 지운 명령을 부르면 종료 코드 2로 끝나고, 콘솔의 어디에서 하는지 알려 준다.
- **금액을 끝내 알 수 없는 모델 호출은 하루 뒤 잡아 둔 금액을 쓴 것으로 저절로 처리한다**(JeongJaeSoon/werft#4178). 할 일은 없다. 사람이 하나씩 정하던 `budget-unknown` 서버 명령은 지웠다. 그 명령을 부르는 스크립트가 있으면 뺀다.
  - 지금 남아 있는 호출도 올린 뒤 같은 규칙으로 처리한다. 하루가 지났으면 바로 예산과 사용량에 잡아 둔 금액이 들어간다.
  - 나중에 실제 금액이 오면 그 금액으로 맞추고, 차이를 감사 기록에 남긴다.
  - api와 scheduler를 이전 버전으로 되돌려도 이미 처리한 호출은 그대로 남는다.
- **응답 서버가 있는 설치에서는 모든 에이전트가 부르면 답하고, 고를 것은 "먼저 제안하기" 스위치 하나다**(JeongJaeSoon/werft#4178). 할 일은 없다. api를 web보다 먼저 올린다.
  - "끔"이나 "조용히 듣기"로 골라 둔 에이전트는 올린 뒤 저절로 부르면 답하게 되고, 먼저 제안하기는 꺼진 채로 옮겨진다. 옮긴 것은 감사 기록에 남는다. 이미 부르면 답하던 에이전트는 그대로다.
  - 답하지 않게 둘 에이전트는 채널 줄의 스위치를 끄거나 에이전트를 끈다.
  - 응답 서버가 없는 설치는 옮기지 않는다. 지금처럼 부르면 세션을 열어 답한다.
  - 응답 서버를 빼는 차례가 바뀌었다. 응답 서버를 먼저 빼고, 약 3분 20초 뒤에 에이전트를 API로 내린다. 응답 서버가 있는 동안 내린 에이전트는 저절로 다시 올라간다.
  - 앞 버전으로 되돌려도 옮긴 에이전트는 부르면 답하는 채로 남는다. 앞 버전의 콘솔에서 다시 고를 수 있다.
  - 앞 버전으로 되돌리면 첫날을 보내던 새 에이전트가 하루를 채우지 않고 바로 먼저 제안할 수 있다. 원하지 않으면 되돌리기 전에 그 에이전트의 "먼저 제안하기"를 끈다.
- **Slack 앱을 삭제하면 Slack 쪽 정리를 Werft가 끝까지 이어 간다**(JeongJaeSoon/werft#4178). 할 일은 없다.
  - Slack이 답하지 않으면 1분, 5분, 30분, 2시간 뒤에 저절로 다시 시도한다. 봇 토큰은 철회가 확인되거나 정리가 끝날 때까지 암호화해 보관한다.
  - 그래도 끝나지 않으면 앱 연동의 Slack 화면에 그 앱이 "확인 필요"로 나온다. 봇 토큰이 아직 살아 있을 수 있으면 그것도 알린다. 워크스페이스 어드민이 Slack에서 앱을 삭제한 뒤 [다시 확인]을 누른다.
  - 에이전트를 삭제할 때 "Slack 앱도 삭제"를 고를 수 있다. 기본은 꺼져 있고, 끄면 지금처럼 연결만 끊긴다. 켜면 Slack에서도 앱을 삭제하고, Slack에서 온 세션의 기록을 14영업일 안에 삭제한다. 올리기 전에 이미 삭제한 에이전트의 앱은 Slack에 그대로 남는다.
- **루틴의 이름, 할 일, 일정, 시간대를 고치고, 회차 하나를 지금 실행한다**(JeongJaeSoon/werft#4178). 루틴 상세의 [고치기]와 ⋯의 [지금 실행]이다. API는 `PUT /v1/routines/{id}`와 `POST /v1/routines/{id}/run`이다. api를 web보다 먼저 올린다.
  - 비공개 채널의 루틴은 지금 그 채널에 있는 사람만 고치고, 지금 실행하고, 다시 켜고, 볼 채널을 바꾼다. 채널에 없는 관리자는 멈추거나 삭제한다.
- **`GET` 대화 판단 응답에서 `shadow_speech`가 없어진다**(JeongJaeSoon/werft#4178). 이 필드를 읽는 프로그램은 뺀다.
- **작업 폴더를 그대로 이어 쓰는 세션은 저장소의 브랜치에 다른 사람의 commit이 올라와 있어도 저장한다**(JeongJaeSoon/werft#4168). 올릴 때 할 일은 없다.
- **새 commit이 위 이름의 파일을 더하거나 고치면 에이전트의 push가 거절된다**(JeongJaeSoon/werft#4168). 이미 있던 파일을 옮기거나 권한만 바꾼 commit도 같다. 건드리지 않은 파일은 push를 막지 않는다. 넣어야 하는 파일은 사람이 직접 push한다. 거절을 알리는 글에 막은 파일의 이름이 나온다. 앞선 판으로 되돌릴 수 있다.
- **사람이 없는 루틴의 회차가 사람에게 묻는 이름의 설정 파일을 Read로 열 때도 루틴의 지금 규칙이 적용된다**(JeongJaeSoon/werft#4168). 답이 올 때까지 다음 회차를 건너뛰고, 세 번 이어지면 루틴이 꺼진다. 사람에게 묻는 이름은 `.env.acme.prod`, `.env.qa`, `.env.secrets`처럼 끝나는 이름이며, 견본은 묻지 않는다.
- **`auto` 세션은 견본 설정 파일을 읽고, 고치고, 커밋할 때 견본이라는 이유로 사람에게 묻지 않는다**(JeongJaeSoon/werft#4168). 견본은 `.env.example`, `.env.sample`, `.env.template`, `.env.dist`와 `.env.prod.example`처럼 이 말로 끝나는 이름이다. 셸 명령은 다른 명령처럼 분류기가 보고, 비밀 설정 파일은 지금처럼 거절한다. 다른 모드는 바뀌지 않는다. 올린 뒤에 할 일은 없다.
- **`auto` 세션이 Write·Edit로 `.mcp.json`에 쓰는 일은 사람 대신 분류기가 판정한다**(JeongJaeSoon/werft#4168). 셸 명령으로 쓰는 것과 같아졌다. `default`에서는 지금처럼 엔진이 사람에게 묻는다. 저장소의 `.mcp.json`에 적은 MCP 서버는 지금처럼 세션에서 뜨지 않는다.
- **Docker 설치에서 세션 컨테이너의 로그도 50MB 파일 다섯 개까지만 남는다**(JeongJaeSoon/werft#4129). Compose 서비스의 제한과 같고, Datadog Agent 컨테이너에도 같은 제한을 건다. Kubernetes 설치는 그대로다.
  - 올릴 때 도는 세션은 끊지 않는다. 그 세션의 컨테이너는 제한 없이 계속 돌고, 다음에 다시 뜰 때부터 제한이 걸린다.
  - 세션 컨테이너의 로그 드라이버가 `json-file`로 정해진다. `/etc/docker/daemon.json`의 `log-driver`로 세션 로그를 다른 곳에 보내고 있었다면 더는 그리로 가지 않는다. 올리기 전에 `json-file`을 읽는 수집기로 바꾼다.
- **로그의 `Installation config could not be read; retrying` 경고는 `api`에서만 난다**(JeongJaeSoon/werft#4167). 다른 역할은 설정이 필요할 때 읽고, 읽지 못하면 전처럼 그 설정이 정하는 일을 거절하거나 건너뛰며 `Installation config could not be read; refusing what it sets`를 남긴다. 할 일은 없다.
- **다른 에이전트나 봇만 멘션한 Slack 글에는 답하지 않는다**(JeongJaeSoon/werft#4167). 이 에이전트의 답도 필요하면 함께 멘션하라고 팀에 알린다. 바꿀 설정은 없다.
  - 에이전트의 물음에 바로 이어 다른 봇만 멘션해 답한 글과 Slack에서 삭제된 봇만 멘션한 글은 보통 글처럼 다룬다.
- **`scripts/test-ops.sh reset`은 S3 bucket의 object를 지우지 않는다**(JeongJaeSoon/werft#4160). S3를 쓰는 단일 서버 설치를 `reset`했으면 대화 원문, checkpoint, 성과물이 bucket에 남아 있다. 비밀 설정 파일과 백업도 남는다. `reset`의 동작은 바뀌지 않았다.
  - 지우려면 [남는 것을 지우는 방법](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/stop-and-remove/#after-reset)을 따른다. 지운 것은 되돌릴 수 없다. bucket을 다른 설치와 함께 쓰면 `reset`하기 전에 지울 자리의 목록을 먼저 만든다.
- **Kubernetes에서 `helm rollback`으로 되돌릴 때 바로 앞의 revision을 고르지 않는다**(JeongJaeSoon/werft#4160). 문서대로 올리면 새 판의 revision이 셋 생기고, 바로 앞의 것은 제어 영역이 이미 새 판이다. `helm history`에서 `APP VERSION`이 되돌아갈 판이고 `STATUS`가 `superseded`인 마지막 revision을 고른다([되돌리기](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-kubernetes/#되돌리기)).
- **도구 권한을 저장하면 빠질 허용을 저장하기 전에 화면에서 알린다**(JeongJaeSoon/werft#4150). 서버의 도구 목록에서 사라진 도구의 이름이 저장 단추 위에 보인다. api가 이 판보다 오래됐으면 이 안내가 나오지 않으므로 api를 web보다 먼저 올린다.
- **Slack에 보낼 글을 줄에 넣는 단계의 오류도 그 글에만 머문다**(JeongJaeSoon/werft#4167). 넣다가 오류가 난 글도 줄에 들어간 글과 같이 한 시간 동안 다시 해 보고, 그래도 안 되면 실패로 끝난다. 그동안 같은 스레드에 뒤에 들어온 글은 기다린다. 세션의 답이 이렇게 끝나면 스레드에 한 번 알린다. 끝난 글은 지표 `werft_slack_outbox_row_errors`에 함께 세고, 다시 해 보는 동안은 로그에만 보인다. 한 시간은 `slack` 역할의 프로세스가 다시 시작하면 처음부터 잰다. 설정과 migration은 없다.
- **Slack에 보낼 글 하나에서 난 오류는 그 글에만 머문다**(JeongJaeSoon/werft#4148). 오류가 이어지는 글은 한 시간 동안 다시 해 보고, 그래도 안 되면 실패로 끝난다. 같은 스레드의 뒤 글은 그동안 기다린다. 사람이 부른 답이나 세션의 답이 이렇게 끝나면 스레드에 한 번 알린다.
  - 올리면 migration `slack_outbox_row_errors`가 `slack_outbox`에 빈 칸 하나와 색인 하나를 더한다. 칸은 있던 행을 고쳐 쓰지 않으며, 잠금을 30초까지만 기다린다. 색인은 `CONCURRENTLY`로 만들어 쓰기를 막지 않는다. 보낸 글이 많이 쌓인 설치에서는 오래 걸릴 수 있고, 걸리는 시간은 재지 않았다. 잠금을 30초 안에 얻지 못하거나 문장 하나가 300초를 넘기면 migrate가 실패하며, 다시 돌리면 된다. 앞선 image로 되돌릴 수 있고 칸과 색인은 그대로 둬도 된다.
  - 지표 `werft_slack_outbox_row_errors`(오류로 끝나 남아 있는 글 수)와 `werft_slack_outbox_oldest_wait_seconds`(가장 오래 기다린 글의 시간)가 생긴다.
- **에이전트의 30일 비용은 오늘을 넣어 30일(UTC)을 센다**(JeongJaeSoon/werft#4158). 에이전트 목록, 상세, 사용량 화면이 같은 기간을 센다. 올린 뒤 목록과 상세의 비용이 하루치만큼 줄어 보일 수 있다. `GET /v1/usage/agent-costs`와 에이전트, 세션 수 응답의 `cost_usd`가 같이 바뀐다. 월 예산의 기준은 그대로다. 올릴 때 할 일은 없다.
- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#4142). 로그인 수단을 새로 연결하기 전에 본인인지 확인하므로, 올리는 동안 열려 있던 화면에서는 새로 고친 뒤 연결한다. 새 콘솔은 이전 릴리스의 API에서 SSO로 다시 로그인해 넘기기를 시작하지 못한다.
- **프라이머리 오너는 올리기 전에 원래 방법(비밀번호나, 계정을 처음 만들 때 쓴 로그인 서비스)으로 로그인되는지 확인한다**(JeongJaeSoon/werft#4142). 로그인되지 않으면 서버에서 [`admin set-primary-owner`](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/run-server/self-hosting/recover.mdx)로 다른 어드민을 프라이머리 오너로 지정한다.
- **앞선 판에서 이미 있는 계정에 더 연결한 로그인 수단은 모두 "확인되지 않음"이 된다**(JeongJaeSoon/werft#4142). 직접 연결한 것과 이메일이 같아 저절로 연결된 것이 모두 그렇다. 전처럼 로그인하지만, 그 로그인으로는 다른 로그인 수단을 해제할 수 없고, 비밀번호가 없는 프라이머리 오너는 콘솔에서 역할을 넘길 수 없다. 원래 방법으로 로그인해 연결을 끊고 다시 연결하면 확인된다.
- **비밀번호 없이 SSO로만 로그인하는 사람이 새로 연결한 수단도 확인되게 하려면, 원래 로그인 서비스가 id_token에 `auth_time`을 넣는지 본다**(JeongJaeSoon/werft#4142). 넣지 않으면 연결은 되지만 그 수단은 "확인되지 않음"이다.
- `POST /v1/auth/me/login-methods/{provider_id}/link/start`를 직접 부르는 곳은 본문에 `current_password`를 보낸다(JeongJaeSoon/werft#4142).
- **로그인 수단이 연결되거나 해제되면 본인에게 알린다**(JeongJaeSoon/werft#4170). 콘솔의 띠에는 지난 14일의 것이 보인다. Werft 앱을 설치했고 Slack 계정을 연결했으면 Slack DM도 가며, 올린 직후에는 지난 7일의 것이 한 번 갈 수 있다.
- **올리기 전에 지킬 브랜치를 GitHub의 규칙에 넣는다**(JeongJaeSoon/werft#4171). `v0.6.19`까지 서버가 거절하던 기본 브랜치 push, 태그, 브랜치 삭제, 강제 push를 이제 GitHub의 규칙이 정한다. **보호 규칙이 없는 저장소는 업데이트하면 이것이 모두 열린다.** 브랜치를 보호하려면 GitHub의 규칙을 켜세요. 설정하는 법은 [GitHub 연동 안내](https://jeongjaesoon.github.io/werft/ko/integrations/github/#default-branch-protection)에 있다.
- **기다리던 push 요청과 PR 예약은 올라가지 않고 끝난다**(JeongJaeSoon/werft#4171). 올리기 전에 기다리는 push 요청을 끝내 두면 다시 올릴 일이 없다. 남아 있던 것은 콘솔과 Slack 카드에 그렇게 보이고, 이어서 말하면 에이전트가 다시 올린다. 이미 GitHub로 나가던 것은 GitHub를 읽어 올라갔는지 확인한다.
- **push 요청의 도구와 API가 없어진다**(JeongJaeSoon/werft#4171). 에이전트는 세션 안의 `git push`로 올리고 `gh api`로 읽는다.
  - 없어진 도구는 `request_push`, `get_push_request`, `get_pull_request`, `get_ci_status`, `get_workflow_run`, `close_pull_request`, `reopen_pull_request`다. 저장한 안내나 스킬에 이 이름이 있으면 고친다. PR을 닫고 다시 여는 것은 `update_pull_request`의 `state`로 한다. 닫기와 머지는 그 세션이 연 PR만 하고, 다른 PR은 사람이 GitHub에서 한다.
  - `/v1/sessions/{id}/push-requests` 아래 경로가 없어진다. push 기록은 `GET /v1/sessions/{id}/pushes`로 읽고, PR은 `/v1/sessions/{id}/pull-requests` 아래에서 열고 고친다.
- **api가 push를 담아 둘 디스크를 쓴다**(JeongJaeSoon/werft#4171). push의 크기에 정해 둔 한도가 없어지고, 받은 push는 메모리가 아니라 새 볼륨 `push-scratch`에 둔다. Compose는 이름 있는 볼륨, chart는 `emptyDir`이고 모두 합쳐 8GiB까지 쓴다. 호스트나 노드에 그만큼 자리가 있는지 본다.
- **migration `20261225231808_session_pushes`는 표와 칸을 더하고 조건을 넓히기만 한다**(JeongJaeSoon/werft#4171). `v0.6.19`로 되돌릴 수 있다. 되돌리면 위의 push가 다시 거절되고, 이 판에서 턴을 마친 세션은 앞의 대화를 이어받지 못할 수 있다. 올리는 순서와 되돌릴 때 달라지는 것은 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에 있다.
- **다른 채널을 읽고 쓴 답을 올리지 않기로 했을 때도, 작업에 넘겼다거나 다시 시도한다는 Werft의 안내는 그대로 올라간다**(JeongJaeSoon/werft#4127). 올리면 바뀌고 따로 할 일은 없다.
  - migration `session_found_by_search`가 `sessions`에 빈 칸 하나를 더하고, `conversation_turn_channel_reads`의 값 검사를 넓힌다. 채우는 값은 없다. 잠금을 30초까지만 기다리고, 넘으면 migrate를 다시 돌리면 된다.
- **일시 정지할 수 없는 요청이 답 없이 만료되면 그 턴이 끝난다**(JeongJaeSoon/werft#4132). 턴이 `interrupted`(`terminal_reason: input_wait_expired`)로 끝나고, 기한이 지나 멈췄다는 안내가 Slack과 웹 대화에 남으며, 사람이 새 메시지를 보내면 이어 간다. 따로 할 일은 없다.
  - 그 턴이 함께 기다리던 다른 요청도 그때부터 답을 받지 않는다(`409 REQUEST_EXPIRED`).
  - 만료로 끊긴 바깥일의 결과를 확인하지 못하면 맡긴 사람에게, 그 사람이 구성원이 아니면 에이전트 관리자에게 같은 안내로 알린다.
  - 이벤트 스트림의 `input_wait`에 새 단계 `ended`가 나온다. 단계를 모두 나열해 다루던 코드는 이것을 더한다.
  - 에이전트가 물은 뒤 말을 길게 이어도 일시 정지된다. 이때 물음은 그 말이 끝난 뒤에 보인다. 한 답에서 둘을 함께 물어도 둘 다 일시 정지된다.
- **진행 글의 [완료]와 [취소] 버튼이 없어진다**(JeongJaeSoon/werft#4167). 활동이 없어 저절로 닫힌 작업은 스레드에 새 글을 올리지 않고, 까닭은 웹 콘솔의 세션에서만 보인다. API의 값도 둘 달라진다.
  - 그렇게 닫힌 작업에서 나온 작업 제안의 결과는 "마침"으로 바뀌지 않고 "시작됨"으로 남는다.
  - 그 세션의 `closed_reason`은 비어 있다.
  - 이미 올라간 옛 진행 글의 버튼은 눌러도 전처럼 움직인다.
- **멈춘 작업은 멘션해야 다시 움직인다**(JeongJaeSoon/werft#4167). 전에는 멈춘 스레드에 쓴 글이 그대로 다음 입력이 되었다.
- **호환되지 않는 변경: 열린 세션의 `status`는 턴을 따른다**(JeongJaeSoon/werft#4132). 값의 이름은 그대로이고, `admission_state`가 `active`인 세션에서 값이 달라지는 경우는 둘이다. 나머지 세션(일시 정지, 정지, 복구 결정 대기, 닫힘)의 값은 전과 같다.
  - 턴을 사람이 멈췄거나 취소한 뒤에는 `stopped`가 아니라 `idle`이다. 멈춘 사실은 그 턴의 `status`와 웹 대화의 한 줄에 남는다. `GET /v1/sessions?status=stopped`로 이런 세션을 찾던 코드는 결과가 줄어드니 `status=idle`을 함께 읽는다.
  - 턴이 끝나기 전에 보낸 다음 메시지가 기다리면 `idle`이나 `stopped`가 아니라 `queued`다.
  - 이미 있는 세션의 `status`는 올린 뒤 reconciler가 이 규칙에 맞춘다. 따로 할 일은 없다.
  - 끝난 세션인지는 `status`가 아니라 `admission_state`로 가린다. 멈춘 턴이 마지막인 열린 세션이 쓰는 스킬의 옛 버전은 이제 쓰는 중으로 세므로, 전에는 지워지던 버전이 `version_in_use`로 남을 수 있다. 그 세션을 닫으면 지울 수 있다.
- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#4159). 감사 보기에서 대화를 열 때 스레드나 주제를 하나 가리키는 값(`topic_id`)이 필수가 됐다. 옛 web은 새 api에서 대화의 감사 보기를 열지 못하고(`400`), 새 web의 숨긴 대화 화면은 새 api가 있어야 열린다.
- **개인정보나 비밀값이 들어간 대화는 이제 콘솔에서 숨기고 삭제한다**(JeongJaeSoon/werft#4159). 어드민이 **세션 > 숨긴 대화**에서 숨기고, 프라이머리 오너가 본인 확인을 한 뒤 삭제한다. 숨기기만 하면 데이터는 서버에 남고, 삭제는 `7`일 뒤에 되며 그때부터 되돌릴 수 없다. Slack에 올라간 글과 이미 밖에 있는 사본(로그, 백업, 내보낸 파일)은 어느 쪽으로도 지워지지 않는다. 감사 기록의 행은 남고, 삭제한 대화의 거절된 push의 파일 목록과 오류 글만 비운다.
- **숨긴 대화가 있거나 삭제가 진행 중이면 앞선 판으로 되돌리지 않는다**(JeongJaeSoon/werft#4159). 숨긴 대화와 예약한 삭제는 프라이머리 오너가 **세션 > 숨긴 대화**에서 본다. 삭제가 끝난 대화는 되돌려도 돌아오지 않는다. 되돌리기 전에 볼 것은 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에 있다.
- **예약한 대화 삭제가 풀리면 프라이머리 오너에게 알린다**(JeongJaeSoon/werft#4159). DB를 복원하거나 DB 서버를 다시 시작하면 예약이 풀릴 수 있다. 대화는 숨긴 채로 남으니 필요하면 다시 예약한다. DB와 object store를 함께 옛 상태로 되돌렸으면 예약된 삭제를 먼저 확인하고 취소한다.
- **Compose의 `maintenance`는 지운 세션의 내용을 이제 하루 한 번 지운다**(JeongJaeSoon/werft#4159). 전에는 일주일에 한 번이었다. 콘솔에서 삭제한 대화의 세션과 파일도 기한부터 하루 안에 지워진다. checkpoint GC와 session archive는 그대로 일주일에 한 번이다. compose 파일을 고쳐 쓰는 설치는 새 명령으로 맞춘다.
- **세션을 새로 시작하면 그 세션이 기다리던 것도 끝난다**(JeongJaeSoon/werft#4167). PR의 CI, 리뷰, 머지를 기다리던 것도 끝난다. 새로 시작한 자리의 줄에서 **다시 걸기**를 누르면 하나씩 되살아난다. 콘솔은 새로 시작하기 전에 확인을 묻지 않는다.
  - Slack 스레드에서 에이전트를 멘션하고 `!restart`를 써서 새로 시작할 수 있다. 그 세션을 멈출 수 있는 사람만 쓸 수 있다. Slack 앱의 설정은 바꾸지 않는다.
  - 콘솔이 새 API 경로를 부르므로 api를 web보다 먼저 올린다.
- **담당 팀이 바뀐 적 있는 에이전트에서 지난 세션과 사용량을 보는 사람이 올리는 순간 달라진다**(JeongJaeSoon/werft#4156). 지금 팀은 앞 팀의 것을 더 보지 못하고, 앞 팀이 다시 본다. 이미 있던 API 키는 올릴 때 폐기하지 않고, 에이전트 권한 탭의 확인할 것에 수를 보여 준다. 키를 모두 폐기하거나 관리자가 **계속 쓰기**를 눌러야 그 줄이 사라진다. 자세한 것은 [업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose)의 해당 릴리스 절에 있다.
  - api를 web보다 먼저 올린다. 새 콘솔은 담당 팀을 바꿀 때 `keep`을 보내고, 옛 api는 이것이 든 요청을 `400`으로 거절한다.
  - `PUT /v1/agents/{id}/managing-team`에 `keep`을 보내지 않으면 모두 끊는다. 이 경로는 콘솔만 부르므로, 올리기 전에 열어 둔 콘솔 탭은 새로 고친다.
  - migration `agent_team_periods`가 표 둘과 `agents`의 trigger 둘을 더하고 `routines`와 `egress_allow_requests`의 검사를 하나씩 바꾼다. 잠금을 30초까지만 기다리고, 넘으면 migrate를 다시 돌리면 된다.
  - 앞선 판으로 되돌리기 전에 업그레이드 문서의 SQL로 이 규칙이 멈춘 루틴의 까닭을 바꾼다. 바꾸지 않으면 앞선 판이 그 에이전트의 루틴을 읽지 못한다.
- **서버 로그에서 뜻이 다른 번호의 이름을 나눴습니다**(JeongJaeSoon/werft#4145). 로그 수집기에 저장해 둔 조회와 알림이 아래 이름을 쓰면 바꿉니다. `request_id`는 이제 API가 받은 HTTP 요청의 번호만 뜻하고, `turn_id`는 세션의 턴만 뜻합니다. 되돌리면 옛 이름으로 돌아갑니다.
  - 대화 턴의 줄: `turn_id` → `conversation_turn_id`
  - 승인 요청의 줄: `request_id` → `fields.approval_request_id`
  - Werft MCP와 GitHub 도구 호출의 줄: `request_id` → `fields.mcp_call_id`
  - 새로 붙는 것: 모델 호출의 줄에 `fields.exchange_id`, 세션을 맡은 worker의 모든 줄에 `session_id`, `attempt_id`, `workspace_id`
- **호환되지 않는 변경: 세션을 종료하면 바로 닫히고 다시 이어 갈 수 없다**(JeongJaeSoon/werft#4124). `POST /v1/sessions/{id}/terminate`와 어드민 종료, 콘솔의 [세션 끝내기]가 모두 같다. 전에는 `stopped`나 `recovery_required`로 남아 재개할 수 있었다.
  - 나중에 이어 가려고 `terminate` 뒤에 `resume`이나 복구 결정을 부르던 코드는 `pause`와 `resume`으로 바꾼다. 닫힌 세션에 부르면 `409 SESSION_CLOSED`다.
  - `admission_state`가 `recovery_required`나 `stopped`가 되기를 기다리던 코드는 `terminate`의 receipt가 `succeeded`가 되기를 기다린다. 세션은 응답할 때 이미 `closed`이고, 실행이 아직 내려가는 동안에는 세션 상세의 `ending`이 `true`다.
  - 올리기 전에 종료해 `stopped`로 남은 세션은 그대로 재개할 수 있다.
  - 사람이 종료한 세션의 Slack 스레드 연결은 "끝난 세션의 Slack 스레드 연결 끊기" 설정과 상관없이 닫힌다. 그 스레드에서 다시 부르면 새 세션이 열린다.
- **호환되지 않는 변경: 복구 결정 `start_fresh`는 멈춘 요청을 다시 돌리지 않는다**(JeongJaeSoon/werft#4124). 기다리던 입력만 새 문맥에서 돈다. 멈춘 요청이 아직 필요하면 메시지로 다시 보낸다. 첫 답을 내기 전에 멈춘 세션은 `start_fresh` 없이 사람이 다음 메시지를 보내면 이어진다. 복구 결정 응답의 `refused` 필드는 없어졌다.
- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#4124). 세션 상세에 `available_actions`, `stopped_before_answer`, `ending`, `unconfirmed_work`가 생겼고 새 화면이 이것으로 단추를 그린다.
  - api를 모두 바꾸기 전에 돈 턴에서는, 바깥에 하던 일의 결과를 모른다는 알림이 빠질 수 있다. 공개 웹 읽기로 연 주소를 같은 턴이 다른 길로 다시 연 경우다.
- **올리거나 되돌린 뒤 열어 둔 콘솔을 새로 고친다**(JeongJaeSoon/werft#4153). 앞선 api는 새 콘솔이 보낸 에이전트의 게시·되돌리기·미리보기를 `400`으로 거절한다. 콘솔을 api와 따로 내주는 설치는 api를 먼저 올리고, 되돌릴 때는 콘솔을 먼저 되돌린다.
- **세션을 만드는 API는 `agent_release_id`를 더 받지 않는다**(JeongJaeSoon/werft#4153). API key로 보내면 `400`이다. `agent_id`를 보내게 고친다. 게시하기 전의 미리보기만 `settings_id`를 보낸다.
- **API에서 에이전트의 release라는 이름이 "저장한 설정"으로 바뀌었다**(JeongJaeSoon/werft#4153). 응답은 이 판에서만 옛 이름과 새 이름을 함께 주고, 옛 이름은 다음 판에서 빠진다. 에이전트 API를 부르는 프로그램은 그 전에 새 이름을 읽게 고친다. 앞선 판으로 되돌리면 새 이름이 없으니, 되돌리기 전에 프로그램도 되돌린다.
  - `active_release_id`는 `active_settings_id`, `previous_release_id`는 `previous_settings_id`, `agent_release_id`는 `agent_settings_id`, `release_id`는 `settings_id`다.
  - 에이전트 상세의 `releases`는 `settings_history`, `active_release`는 `active_settings`, `unreadable_releases`는 `unreadable_settings`다.
  - `release_version_no`, `release_label`, `release_model`, `release_is_active`, `release_unapplied_reason`은 앞의 `release_`가 `settings_`로 바뀐다.
  - 설정을 저장한 응답의 `release`는 `settings`, 에이전트를 저장한 응답의 `release`는 `settings_save`다.
  - `POST /v1/agents/{id}/releases`는 `POST /v1/agents/{id}/settings`가 되고, `POST /v1/agents/{id}/activate`는 `release_id` 대신 `settings_id`를 받는다. 앞선 경로와 이름도 이 판에서는 받는다.
  - 오류 코드와 영수증의 이름은 그대로다.
- **세션 중에 붙인 저장소의 `.werft/config.yaml` `env` 값을 Werft가 셸 명령에 넣는다**(JeongJaeSoon/werft#4139). 작업 폴더에 checkout된 브랜치가 그 저장소를 따르는 동안에만 들어가고, 그 밖의 브랜치에는 세션이 시작할 때의 값이 들어간다. 셸 권한과 승인 규칙은 그대로다. api와 worker를 모두 올려야 적용되고, 하나만 올린 동안에는 지금처럼 값을 글로 알린다. migration `attached_environment`가 `attempts`에 칸 하나를 더한다. 잠금을 30초까지만 기다리고, 넘으면 migrate를 다시 돌리면 된다. 앞선 판으로 되돌릴 수 있다.
- **"사용자 언어 따라가기" 에이전트의 작업 세션은 도구 결과나 알림이 영어여도 사람이 쓴 언어로 답하도록 시스템 프롬프트에 한 문단을 넣는다**(JeongJaeSoon/werft#4139). 지침에 답할 언어가 적혀 있으면 그 언어가 먼저다. 올릴 때 따로 할 일은 없다. worker까지 올려야 적용되고, migration이 없어 앞선 판으로 되돌릴 수 있다.
- **답변 언어를 한국어, 영어, 일본어로 고정한 에이전트의 시스템 프롬프트에도, 고른 언어가 지침에 적힌 언어보다 먼저라는 한 문단이 들어간다**(JeongJaeSoon/werft#4139). 지침에 다른 언어로 답하라고 적어 둔 에이전트는 이제 고른 언어로 답한다. 지침의 언어를 쓰려면 답변 언어를 "사용자 언어 따라가기"로 바꾼다.
- **새로 발급하는 API 키가 `csp_` 대신 `werft_`로 시작한다**(JeongJaeSoon/werft#4168). 전에 발급한 `csp_` 키는 만료되거나 폐기될 때까지 그대로 된다. v0.6.19에서 올리면 할 일이 없고, v0.6.19로 되돌려도 새 키가 그대로 된다.
  - 되돌리는 곳은 `v0.6.19`다. 올리기 전 백업으로 DB를 복원해 `v0.6.18` 이하로 되돌리려면 새 키를 먼저 폐기한다.
  - 로그 필터나 비밀 검사 도구가 `csp_`를 찾게 해 두었으면 `werft_`도 더한다.
- **세션이 외부에 접속할 때 싣는 표식의 이름과 모양이 바뀐다**(JeongJaeSoon/werft#4143). 권한을 주지 않는 추적 번호이므로 이름은 외부 접속 추적 번호(egress trace ID)이고, 값은 `egress-trace-`로 시작해 proxy 주소의 사용자 이름 자리에 들어간다. v0.6.17부터의 proxy와 worker는 두 모양을 모두 읽으므로 v0.6.17 이상에서 올리면 할 일이 없고, 도는 세션의 외부 접속도 끊기지 않는다. v0.6.19로 되돌려도 된다.
  - v0.6.17보다 앞에서 바로 올리면, 올리는 동안 옛 proxy를 만난 새 시도에는 허용 주소가 열리지 않는다. 그 세션의 다음 시도부터 다시 열린다. 피하려면 v0.6.19를 먼저 거친다.
  - `api` 로그의 `Egress token refused: it is held to another address`가 `Egress trace ID refused: it is held to another address`로, `api`와 `egress-proxy` 로그의 `Egress token bind …`가 `Egress trace ID bind …`로 바뀐다. worker 로그 `worker.egress_bind.failed`의 `reason`은 `another address bound the token first`에서 `another address bound the egress trace ID first`로 바뀐다. 이 문구로 알림을 걸었다면 바꾼다.
- **작업을 저장하지 못하고 있으면 Slack 스레드에 알린다**(JeongJaeSoon/werft#4147). 마지막 턴이 끝난 지 2분 뒤에, 실패가 이어지는 동안 한 번 알린다. 배경 작업처럼 스스로 끝날 수 있는 까닭이면 3시간 뒤에 알린다. 저장하지 못하는 worker는 전처럼 저장될 때까지 실행 자리를 쥔다.
  - 그런 세션의 수는 새 지표 `werft_sessions_unsaved`(`reason`별)로 본다. 미리 알고 싶으면 여기에 알림을 건다.
  - 되돌릴 수 있다. 되돌리면 알림과 지표만 사라진다.
- **보안 알림을 Slack DM으로도 받으려면 워크스페이스 어드민이 Werft 앱을 한 번 설치한다**(JeongJaeSoon/werft#4119). 콘솔의 **설정 > 연결·도구 > 앱 연동 > Slack > Werft 앱**에서 **Slack에 설치**를 누른다. 설치하지 않으면 어드민이 폐기한 개인 API 키와 프라이머리 오너가 바뀐 일은 콘솔에만 보인다.
  - 이미 있던 계정 연결 앱을 그대로 쓴다. 이름과 권한(`chat:write`, `chat:write.customize`)은 설치를 누를 때 바뀌고, 누르지 않으면 바뀌지 않는다. 구성원의 Slack 계정 연결은 그대로 남는다.
  - 올리기 전에 있던 일은 알리지 않는다.
  - 다른 어드민이 앱을 해제하면 프라이머리 오너에게 알린다.
- **격리 확인의 마지막 결과를 콘솔에서 읽는다**(JeongJaeSoon/werft#4161). Kubernetes 설치에서 설정 > 시스템 설정 > 세션 규칙의 "격리 확인"에 시각, 결과, 할 일이 나온다. 앞선 버전에서 확인한 결과는 "다시 확인 필요"로 보인다. 할 일은 없다.
  - "통과"는 이번 설치나 업그레이드가 돌리는 격리 확인 Job이 모두 끝나고 모두 막혔을 때만 나온다. 업그레이드가 도는 동안에는 "확인하지 못함"으로 보인다.
  - `worker.vm.docker`를 켠 설치에는 ClusterRole과 ClusterRoleBinding이 하나씩 더 생긴다. scheduler가 노드와 전용 VM RuntimeClass 하나를 읽는 데만 쓴다. 설치하는 계정이 이 둘을 만들 수 없으면 업그레이드가 멈춘다.
  - docker를 켜도 이 버전에서는 docker 세션이 뜨지 않는다. scheduler는 이 클러스터가 docker 세션을 떼어 놓는지 확인만 하고, 확인이 다 갖춰지지 않아 "통과"로 나오지 않는다. 이 확인은 하루에 한 번이고, 할 때마다 Kata Pod 하나와 디스크(기본 약 8GiB)를 만들었다 지운다. 빈 Kata 노드가 없으면 노드가 새로 뜰 수 있다.
- **egress proxy를 api와 함께 올린다**(JeongJaeSoon/werft#4141). api만 올리면 egress proxy를 올릴 때까지 둘러보기 회차가 허용 주소로 나가지 못한다. 다른 세션은 그대로다. 이전 버전으로 되돌릴 수 있다.
- **api가 DB의 `max_connections`와 api 최대 대수를 보고 DB 연결 수를 정한다**(JeongJaeSoon/werft#4153). `max_connections`가 100이면 전과 같다. 더 크면 요청이 몰릴 때 전보다 많이 연다. DB 서버를 다른 앱과 함께 쓰면 올리기 전에 [연결 수의 식](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/run-server/self-hosting/reference/database.mdx)으로 그 앱이 쓸 연결이 남는지 확인한다.
  - api 로그에 `The database takes too few connections for this many APIs beside the other roles`가 나오면 `max_connections`를 api 최대 대수 × 16 + 68 이상으로 올리거나 api 대수를 줄인다. 그 전에도 api는 돈다.
- **비밀번호 없이 SSO로만 로그인하는 프라이머리 오너가 콘솔에서 역할을 넘기게 하려면, 로그인 서비스가 id_token에 `auth_time`을 넣는지 본다**(JeongJaeSoon/werft#4142). Microsoft Entra ID는 앱 등록의 선택적 클레임(ID 토큰)에 `auth_time`을 더해야 온다. `auth_time`이 오지 않는 공급자에서는 전처럼 서버에서 `admin set-primary-owner`로 넘긴다. 비밀번호가 있는 사람은 바뀌는 것이 없다.
- **설정 CLI의 `export`와 `import`를 지웠다. 설정 내보내기·가져오기는 콘솔의 설정 > 시스템 설정 > 설정 내보내기·가져오기에서 한다**(JeongJaeSoon/werft#4125). `bun run settings`와 `bun run settings:k8s`도 없앴다. 이 명령을 쓰던 자동화는 화면으로 옮긴다. 빈 설치의 첫 배포에 `SETTINGS_DOCUMENT`를 넣는 `seed`는 그대로다.
- **콘솔에서 워크스페이스 설정을 파일 하나로 내보내고 다른 설치에 가져온다**(JeongJaeSoon/werft#4125). 설정 > 시스템 설정 > 설정 내보내기·가져오기에 있다. 이미 있는 설정은 덮어쓰지 않고, 확인하기 전에는 아무것도 바뀌지 않는다.
  - 등록한 키, token, 로그인은 파일에 들어가지 않는다. 가져온 뒤 같은 화면의 "할 일이 남은 것"에서 다시 넣는다. MCP 서버의 주소는 `?` 앞까지만 들어가고, `?` 뒤는 그 서버를 연결할 때 넣는다.
  - 주소의 경로와 경로 규칙은 적힌 그대로 들어가므로, 그 안에 키가 있으면 파일에도 들어간다. 파일을 건네기 전에 모델 연결, 저장소(`api_base` 포함), MCP 서버 주소의 경로, API 연결과 허용 주소의 `path_patterns`, API 연결의 `fake_prefix`를 확인한다.
  - 가져온 MCP 서버는 어드민이 이 설치에서 [연결]을 누르기 전까지 아무도 쓰지 않는다. 이전 버전으로 되돌리면 그 서버는 연결할 수 없으므로, 되돌리기 전에 연결을 마치거나 삭제한다.
- **없어진 사용자 변수 기능의 표와 열을 지운다. 되돌릴 수 없다**(JeongJaeSoon/werft#4168). migration `drop_user_variable_structure`가 빈 표 `env_variables`와 `env_variable_grants`, 세션에 남아 있던 변수 이름과 버전 번호의 열 `sessions.env_start`를 지운다. 감사 기록과 대화는 지우지 않는다.
  - **`v0.6.18` 이하에서는 `v0.6.19`로 먼저 올리고, 이 판에서 되돌릴 때는 `v0.6.19`로만 되돌린다.** 더 앞선 판으로 돌아가야 하면 올리기 전 백업으로 DB를 복원한다.
  - `v0.6.17` 이하에서 `v0.6.19`를 거치지 않고 올리면, 새 판으로 바뀔 때까지 옛 서버가 세션을 읽지 못한다. 데이터는 잃지 않는다. 바로 올리는 법과 이미 바로 올렸을 때 할 일은 [업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#v0619-다음-판으로-올릴-때)에 있다.
  - 도구 호출의 날짜별 합계에서 API 키마다 따로 더해 둔 행도 지운다. `v0.6.16`부터 읽는 곳이 없던 행이고, 전체와 사람별 합계는 그대로다.
  - migrate가 `sessions`, `agents`, `workspaces`를 잠근다. 잠금을 기다리는 동안(한 번에 길어야 30초) 이 표를 새로 읽고 쓰는 요청도 뒤에서 기다릴 수 있다. 30초 안에 얻지 못하면 migrate가 실패하고, 다시 돌리면 남은 것부터 지운다.
- **Slack 채널의 스레드에서 부른 에이전트도 PR의 CI, 리뷰, 머지와 그 스레드의 답글을 기다렸다가 이어 간다**(JeongJaeSoon/werft#4167). Werft 계정을 연결한 구성원이 우리 조직만 쓰는 채널에서 시킬 때만 걸 수 있다. 서버는 에이전트에 연결한 저장소에서 검사와 리뷰의 이름, 결과, 머지됐는지만 읽고 파일과 본문은 읽지 않는다. 이어 가는 턴은 에이전트의 월 예산에서 쓴다. 월 예산이 0이면 걸 수 없다.
  - 콘솔의 지켜보는 일에 세션이 없는 기다리기와 저장소가 없는 기다리기가 나온다. `GET /v1/watches`의 `session_id`와 `target.repository`가 null일 수 있고 `target.kind`에 `slack_reply`가 생긴다. api를 web보다 먼저 올린다.
  - 에이전트, 채널, 워크스페이스를 긴급 정지하면 걸려 있던 기다리기도 멈춘다. 다시 켜도 저절로 이어지지 않는다. 그 스레드에서 에이전트를 다시 부르거나 그 세션을 재개해야 이어진다. 그 전에 끝나는 날이 지나면 스레드에 알리지 않고 끝난다.
  - 기다리기를 끄면 그 기다리기 때문에 차례를 기다리던 턴도 취소된다. 이미 돌고 있는 턴은 끝까지 한다. 첫 턴이 돌기 전의 작업을 새로 시작해도 그 스레드의 기다리기가 끝나고, 새로 시작한 자리에서 다시 걸 수 있다.
  - 한 세션에서 두 사람이 기다릴 때, 한 사람이 권한을 잃거나 비활성화되어 그 사람의 턴이 끊겨도 다른 사람의 기다리기는 그대로 이어진다. 비활성화로 끊긴 돌던 턴의 `terminal_reason`은 `error_during_execution`이 아니라 줄 선 턴과 같은 `requester_disabled`다.
- **팀 월 예산의 API `GET`·`PUT /v1/teams/{team_id}/budget-limit`이 없어졌다**(JeongJaeSoon/werft#4153). 부르면 `404`다. `v0.6.18`부터 이 값은 아무것도 막지 않았다. 부르는 스크립트가 있으면 지우고, 예산은 에이전트마다 정한다(에이전트 › 설정 › 월 예산).
- **worker를 미리 띄워 두는 "데운 자리"를 정할 수 있다**(JeongJaeSoon/werft#4129). 설정 › 세션 규칙의 `warm_seats`이고 기본값 0에서는 전과 똑같이 동작한다. Kubernetes 설치에서만 쓴다.
  - 올릴 때는 api를 web보다 먼저 올린다. 켜기 전에 worker 이미지와 chart를 이 버전으로 함께 올린다.
  - 켜면 데운 자리 수만큼 worker Pod의 CPU와 메모리가 실행 자리 수와 따로 더 든다.
  - 데운 자리에서 시작한 세션이 첫 저장 전에 갑자기 멈추면 그때까지의 파일이 없어진다.
  - 되돌릴 때는 먼저 `warm_seats`를 0으로 저장하고, 데운 자리에서 뜬 worker가 세션을 받은 것까지 모두 내려간 뒤 이전 버전으로 내린다. DB에서 `SELECT count(*) FROM worker_launches WHERE warm AND slot_released_at IS NULL;`이 0이면 모두 내려간 것이다. 데운 자리에서 마지막으로 돈 세션은 이전 버전에서 맥락을 다시 시작하거나 `start_fresh`로 새로 시작하면 옛 작업 폴더에서 시작할 수 있다.
- **`v0.6.14` 이하에서는 `v0.6.15`로 올린 뒤 `v0.6.19`로 올린다**(JeongJaeSoon/werft#4153). 이 판의 migrate는 콘솔의 세션 규칙으로 옮긴 환경 변수 일곱 개를 더는 옮기지 않는다. 거치지 않으면 모델 연결이 있는 설치는 migrate가 `Upgrade to v0.6.15 first`로 멈추고, 모델 연결이 없는 설치는 일곱 값이 기본값이 된다.
  - 일곱 개는 `SSE_REPLAY_MAX_BYTES`, `TRACE_CONTENT_MAX_BYTES`, `TRACE_INGEST_MAX_REQUEST_BYTES`, `TRACE_INGEST_MAX_BYTES_PER_MIN`, `TRACE_MAX_BYTES_PER_TRACE`, `SLACK_ROLE_INPUT_HOLD_SEC`, `SLACK_ROLE_TASK_REPLY_WAIT_SEC`다.
  - `TRACE_CONTENT_MODE`와 `PACKAGES_MIN_RELEASE_AGE_DAYS`는 이 판까지, 콘솔에 저장한 값이 없을 때 한 번 옮긴다. 다음 판부터는 옮기지 않는다.
  - `v0.6.15` 이상에서 올리면 저장한 값이 그대로 쓰인다. 값이 남아 있으면 migrate 로그에 `Ignored removed settings:`와 이름이 나오니 Compose와 Helm 설정에서 지운다.
- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#4121). 새 web의 내 계정 화면이 부르는 경로가 옛 api에는 없다.
  - migration이 `workspace_mcp_connections`에 `tool_list` 칸을 더하고, 세션이 시작할 때 도구 목록을 거르는 DB 함수를 바꾼다. `turns`에는 빈 칸 `sign_in_again`을 더한다. 값을 채우지 않아 바로 끝난다.
  - worker 이미지도 함께 올린다. 옛 worker에서도 세션은 돌지만, 다시 로그인해야 하는 서버가 있다는 것을 에이전트가 모른다.
  - 이미 연결해 둔 에이전트 계정의 도구 목록은 api가 시작할 때 읽는다. 읽지 못한 서버는 에이전트 **설정** 탭의 **도구 다시 읽기**를 누른다. 그 전까지는 그 계정을 쓰는 자리에 그 서버의 도구가 나오지 않는다.
- **Slack 앱을 지웠다가 다시 설치하면 채널마다 켜 둔 에이전트 계정이 꺼진 채로 시작한다**(JeongJaeSoon/werft#4121). 쓸 채널에서 다시 켠다.
- **compose 파일을 직접 만들어 쓰는 설치가 감사 기록의 사본을 켜려면 migrate와 reconciler에 볼륨 하나를 더한다**(JeongJaeSoon/werft#4134). `scripts/test-ops.sh`, 저장소의 compose 파일, Helm chart로 돌리는 설치는 할 일이 없다. 더할 것은 [올릴 때 할 일](https://jeongjaesoon.github.io/werft/run-server/self-hosting/upgrade-compose/)에 있다.
- **사본을 켠 Kubernetes 설치의 DB를 백업에서 되살리면, API와 reconciler를 띄우기 전에 같은 버전으로 `helm upgrade`를 한 번 실행한다**(JeongJaeSoon/werft#4134). 순서는 [백업과 복원](https://jeongjaesoon.github.io/werft/run-server/self-hosting/backup-and-restore/)에 있다.

## v0.6.19

- **세션 안의 `git push`가 기본으로 열린다. 올리기 전에 지킬 브랜치를 GitHub ruleset에 넣는다.** `v0.6.18`까지는 모두 거절했다. 이제 GitHub를 켠 에이전트는 공유 세션에서 사람에게 묻지 않고 push한다. 서버는 기본 브랜치, 저장소에 정한 브랜치, 태그, 브랜치 삭제, 원격의 commit이 사라지는 push만 거절하고, `release/*` 같은 다른 브랜치는 막지 않는다. 이미 push를 막아 둔 에이전트는 그대로 막혀 있다(JeongJaeSoon/werft#4123).
- **`v0.6.18`을 쓰면 올리기를 권한다.** 답을 올리지 않기로 했을 때 스레드에 그 말이 나가지 않던 것을 고쳤다. Slack에 나가지 못하고 남은 글은 올린 뒤에 나간다(JeongJaeSoon/werft#4144).
- **올리는 순서: api를 web과 worker보다 먼저 올린다.** Compose는 api를 egress proxy보다도 먼저 올린다. Kubernetes는 안내의 단계대로 egress proxy를 먼저 올리고, api가 새 판이 될 때까지 세션 안의 `git push`만 전처럼 거절된다. 콘솔은 api와 같은 이미지에 있으니, 모든 api가 바뀐 뒤 열어 둔 화면을 새로 고친다. 까닭은 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/)에 있다.
- **이 판의 migration은 9개다(`0717`–`0725`).** 표, 칸, 색인을 더하고 조건을 넓히기만 한다. `0718`과 `0719`는 `egress_requests`와 `model_calls`에 색인을 만들고, `0725`는 넓힌 조건을 확인하려고 `conversation_judgments`를 끝까지 두 번 읽어, 큰 표에서 오래 걸릴 수 있다. 걸리는 시간은 재지 않았고, 문장 하나가 300초를 넘기면 migrate가 실패한다. 올리기 전에 세 표의 행 수를 본다(JeongJaeSoon/werft#4100, JeongJaeSoon/werft#4097, JeongJaeSoon/werft#4138).
- **되돌리기: `v0.6.18`로 되돌릴 수 있다.** 에이전트가 다른 채널을 한 번이라도 읽은 뒤에는 `v0.6.18`보다 앞선 판으로 되돌리지 않는다(JeongJaeSoon/werft#4085).
- 채널 대화의 기록을 콘솔에서 지우는 기능은 이 판에도 아직 없다.
- `v0.6.17` 이하에서 올리면 `v0.6.18` 절의 안내도 함께 따른다. `v0.6.14` 이하에서 바로 올리면 `v0.6.15`를 거친다.

### 보안

- **감사 기록의 이름은 볼 수 있는 것만 보인다**(JeongJaeSoon/werft#4140). 루틴의 이름은 그 에이전트를 볼 수 있는 사람에게, API key의 이름은 key의 주인과 구성원을 관리하는 사람에게, 워크스페이스 API 연결의 이름과 주소는 워크스페이스를 관리하는 사람에게 보인다. 목록과 receipt 상세가 같은 규칙을 쓴다. 올린 뒤에 할 일은 없다.
- **에이전트의 push는 GitHub로 나가기 직전에 비밀 값 검사를 거친다**(JeongJaeSoon/werft#4133). push하는 commit 가운데 원격에 없는 것을 모두 gitleaks로 보고(새로 들어온 줄, 파일 이름, commit 메시지와 작성자), 비밀 값으로 보이는 것이나 에이전트가 읽지 못하는 이름의 파일을 찾거나 검사가 끝나지 않으면 보내지 않는다. 에이전트에게는 파일, 줄, 규칙과 고치는 순서만 알린다.
- **작업의 근거가 된 Slack 글이 지워지면 하던 턴도 멈춘다**(JeongJaeSoon/werft#4117). 부탁한 글, 다른 채널에서 읽은 글, 둘러보기가 본 글이 모두 같다. 스레드에 한 번 알리고, 계속하려면 새 글로 다시 부탁한다. 올린 뒤에 할 일은 없다.
- **멈춘 턴의 웹 요청은 거절한다**(JeongJaeSoon/werft#4117). 멈춘 턴의 작업물은 그대로 저장되고, 다음 턴의 웹 요청은 평소처럼 나간다. 올린 뒤에 할 일은 없다.
- **Compose의 Werft 서버 컨테이너가 Kubernetes chart와 같은 제한으로 돈다**(JeongJaeSoon/werft#4109). 루트 파일 시스템이 읽기 전용이고, capability와 새 권한이 없으며, 쓸 수 있는 곳은 `/tmp`뿐이다. 이미지의 앱 폴더에도 쓸 수 없다.
- **응답 서버는 등록해서 받은 자기 토큰으로만 api를 부른다**(JeongJaeSoon/werft#4109). 응답 서버가 함께 쓰던 `CONVERSATION_RUNTIME_TOKEN`과 `CONVERSATION_RUNTIME_TOKEN_PREVIOUS`는 더 읽지 않는다.
- **워크스페이스 MCP 서버 목록은 어드민만 본다**(JeongJaeSoon/werft#4109). `GET /v1/workspace/mcp-servers`는 구성원에게 `403`을 답하고, 구성원이 MCP 서버 설정 화면을 주소로 열면 볼 권한이 없다고 나온다. 구성원이 그 화면에서 읽던 서버의 주소, 연결한 사람, 도구 목록은 더 보이지 않는다. 에이전트에 붙은 서버를 보고 고르는 화면과 API는 그대로다.
- **MCP 서버를 등록하고 삭제한 기록에는 서버 주소까지만 남긴다**(JeongJaeSoon/werft#4109). 삭제한 기록에도 어느 서버였는지가 `https://호스트:포트`로 남는다.
- **백업에서 복원한 뒤 API가 그 뒤의 삭제를 다시 적용할 때까지 slack, scheduler, reconciler가 일을 시작하지 않는다**(JeongJaeSoon/werft#4126). Compose와 Kubernetes가 같다. 기다리는 동안 세 역할은 unhealthy이고, 까닭은 로그와 `--health`에 나온다. 세션 이벤트 보관 job도 그동안에는 아무것도 옮기지 않는다.
- **Slack 앱 정리가 숨긴 세션은 정리 전에 뜬 백업을 복원해도 다시 보이지 않는다**(JeongJaeSoon/werft#4126). 대화 기록 삭제나 앱 정리의 기록에 적힌 워크스페이스가 DB의 것과 다르면 그 기록을 적용하지 않고 오류 로그를 남긴다.
- **에이전트의 기억에 쓸 수 있는지는 그 세션을 지금 누가 볼 수 있는지로 정한다**(JeongJaeSoon/werft#4110). 워크스페이스 전체가 보는 세션에서 구성원이 직접 보낸 턴만 기억에 쓰고, 그 밖의 세션은 읽기만 한다. 턴이 도는 동안 세션을 보는 범위가 좁아지면 그 턴의 파일은 저장하지 않는다. 이미 저장한 기억은 지우지 않는다. 올릴 때 할 일은 없다.
- **공유 세션 안의 `gh`와 `git push`가 GitHub App의 이름으로 나간다**(JeongJaeSoon/werft#4123). GitHub를 켠 에이전트의 공유 세션은 `api.github.com`을 읽기 전용 App token으로 부르고, 대화에 붙여 넣은 token은 `api.github.com`으로 나가지 않는다. `git push`는 서버가 push 요청과 같은 검사를 한 뒤 보낸다. 진짜 token은 세션 안에 들어가지 않는다. 에이전트가 push하거나 병합한 브랜치로는(기본 브랜치에 병합한 것은 빼고) 에이전트가 workflow를 실행하지 않는다.
- **에이전트의 관리자를 읽을 수 있는 사람이 관리하는 팀의 활성 구성원 이름을 본다**(JeongJaeSoon/werft#4098). 워크스페이스 어드민, 에이전트 관리자, 담당 팀이 해당한다. `GET /v1/agents/{id}/admins`가 팀마다 이름만 싣고 이메일, 역할, 비활성 구성원은 싣지 않는다. 그 밖의 사람에게는 전처럼 `404`다.

### 운영자가 할 일

- **MCP 연결 설정의 저장은 다른 사람이 저장한 것을 덮지 않는다**(JeongJaeSoon/werft#4140). 도구 권한, 받는 방식, 연결 단위의 저장 요청에는 마지막으로 읽은 값(`expected_`로 시작하는 필드)이 꼭 있어야 한다. 서버의 도구 목록에서 사라진 도구는 차단만 남고 허용은 저장할 때 빠지며, 빠진 도구의 이름이 receipt에 남는다. api를 web보다 먼저 올린다. 올리기 전에 열어 둔 설정 화면은 새로고침해야 저장된다.
- **TypeScript SDK를 저장소와 문서에서 뺐다**(JeongJaeSoon/werft#4113). 새 버전은 내지 않는다. 새로 붙는 프로그램은 HTTP API를 직접 부른다([API로 첫 세션까지](https://jeongjaesoon.github.io/werft/ko/getting-started/quickstart/)). API는 바뀌지 않았으므로 서버를 올릴 때 할 일은 없다.
  - SDK를 쓰는 프로그램이 있으면 HTTP API 호출로 옮긴다. 하는 일마다의 요청은 [HTTP API 가이드](https://jeongjaesoon.github.io/werft/ko/reference/api-guide/)에 있다.
- **비밀 값이 아닌데 걸리는 줄은 사람이 GitHub에서 기본 브랜치의 `.gitleaksignore`에 더한다**(JeongJaeSoon/werft#4133). `<경로>:<규칙>:<줄>`을 한 줄로 적는다. 저장소의 `.gitleaks.toml`은 쓰지 않는다. `.gitleaksignore`나 gitleaks 설정 파일을 바꾸는 PR은 에이전트가 병합하지 않으니 사람이 GitHub에서 병합한다. `.npmrc`나 `*.pem`처럼 에이전트가 읽지 못하는 이름의 파일은 예외 없이 막히니 사람이 직접 push한다. 이전 버전으로 되돌릴 수 있다.
- **`v0.6.15` 이하에서 응답 서버를 켰으면 `v0.6.16` 이상을 거쳐 올린다**(JeongJaeSoon/werft#4109). 바로 올리면 응답 서버가 새 이미지로 바뀔 때까지 멘션과 개인 대화에 답하지 못한다.
- **compose 파일을 직접 만들어 쓰는 설치는 파일을 맞춘다**(JeongJaeSoon/werft#4109). `scripts/test-ops.sh`, 저장소의 compose 파일, Helm chart로 돌리는 설치는 맞출 것이 없다. 되돌릴 때 지울 것은 없다. 자세한 것은 [올릴 때 할 일](https://jeongjaesoon.github.io/werft/run-server/self-hosting/upgrade-compose/)에 있다.
  - 응답 서버를 `CONVERSATION_RUNTIME_TOKEN`으로만 돌렸으면, 올리기 전에 api와 응답 서버에 등록 볼륨을 붙인다. 붙이지 않으면 응답 서버가 뜨지 않아 멘션과 개인 대화에 답하지 못한다.
  - 이미지의 앱 폴더에 쓰던 스크립트는 `/tmp`에 쓰게 고친다.
  - control-host 이미지를 쓰는 서비스에 같은 제한을 둔다. 두지 않아도 돌지만 제한은 걸리지 않는다.
- **`API_MEMORY_MB`를 직접 정했으면 1024를 더한다**(JeongJaeSoon/werft#4109). 기본값은 `7168`에서 `8192`로 올랐다. `api`가 쓰는 임시 파일이 메모리에 놓이기 때문이다.
- **`CONVERSATION_RUNTIME_TOKEN`과 `CONVERSATION_RUNTIME_TOKEN_PREVIOUS`를 설정에서 지운다**(JeongJaeSoon/werft#4109). 남아 있어도 시작하며, 값은 무시된다. 앞선 판으로 되돌릴 수 있는 동안에는 남겨 둔다.
- **구성원의 로그인으로 `GET /v1/workspace/mcp-servers`를 부르던 스크립트는 어드민의 로그인으로 바꾼다**(JeongJaeSoon/werft#4109).
- **migration `model_call_days`가 모델 호출을 날마다 더해 두는 표 넷과 `model_calls`의 색인 하나를 만든다**(JeongJaeSoon/werft#4097). 색인은 호출 기록을 막지 않고 만들지만, 기록이 많이 쌓였으면 오래 걸릴 수 있다. 걸리는 시간은 재지 않았고, 300초를 넘기면 migrate가 그 자리에서 실패한다. 중간에 멈추면 migrate를 다시 돌리면 된다. 지난날의 합계는 올린 뒤 reconciler가 채운다. 앞선 판은 이 표를 읽지도 쓰지도 않으므로 되돌릴 수 있다.
- **Kubernetes에서 DB를 되돌릴 때는 api, slack, scheduler, reconciler를 먼저 0으로 내린다**(JeongJaeSoon/werft#4126). 되돌린 뒤에는 순서 없이 올려도 된다. [백업과 복원](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/backup-and-restore)에 순서가 있다.
- **DB 서버를 다시 시작하면 세 역할이 몇 초 동안 unhealthy일 수 있다**(JeongJaeSoon/werft#4126). API가 삭제 기록을 다시 살피면 스스로 돌아온다. 이 판으로 처음 올릴 때도 새 API가 뜰 때까지 기다린다. API가 뜨지 못하면 세 역할도 일하지 않으므로 API 로그를 먼저 본다.
- **에이전트의 Slack 앱을 "에이전트 관리 > Slack 앱 승인"에서 차례로 다시 승인한다**(JeongJaeSoon/werft#4107). 새 권한이 필요한 앱은 그 화면과 현황, 수신함, 에이전트의 Slack 탭에 보인다. 이 변경이 새로 묻는 권한은 없다. 이미 모든 권한을 승인한 앱은 할 일이 없다.
  - api를 web보다 먼저 올린다. 새 web이 옛 api를 만나면 Slack 앱 승인 화면이 열리지 않는다.
  - 되돌릴 수 있다. 더한 열(`slack_apps`의 `approval_started_by`, `approval_started_at`, `approved_by`, `approved_at`과 `slack_install_states`의 `return_to`)은 남아도 옛 판이 읽지 않는다.
- **에이전트가 바꾸면 안 되는 브랜치를 GitHub ruleset으로 보호한다**(JeongJaeSoon/werft#4123). 세션 안의 `git push`는 기본 브랜치와 저장소에 정한 브랜치, 태그, 브랜치 삭제, 원격의 commit이 사라지는 강제 push만 거절하고, `agent/` 밖의 다른 브랜치 이름은 막지 않는다. push를 막으려면 에이전트 **GitHub** 탭에서 저장소를 끄거나 GitHub의 저장소 규칙을 쓴다. 이미 push를 막아 둔 에이전트는 그대로 막혀 있다.
- **egress proxy에서 `api.github.com:443`으로 나가는 길을 연다**(JeongJaeSoon/werft#4123). 방화벽으로 egress proxy의 바깥 주소를 좁힌 설치만 해당한다. 열지 않으면 공유 세션의 `gh`가 GitHub에 닿지 못하고, 다른 동작은 그대로다.
- **올릴 때는 api를 egress proxy와 worker보다 먼저 올린다**(JeongJaeSoon/werft#4123). 순서가 바뀌면 그동안 세션 안의 `git push`가 거절된다. Kubernetes의 업그레이드 단계는 egress proxy가 먼저라, api가 바뀔 때까지 그렇다. 이전 버전으로 되돌릴 수 있다. 되돌리면 합칠 브랜치를 말해 예약한 PR 가운데 아직 열리지 않은 것은 열리지 않으니 에이전트에게 다시 요청한다.
- **턴 시간이 60분으로 고정되고, 세션 규칙에서 턴 시간 줄이 없어졌다**(JeongJaeSoon/werft#4104). 다른 값을 저장한 설치에서는 떠 있는 worker가 올린 뒤 한 번 교체된다(쉬는 worker는 바로, 일하는 worker는 하던 턴을 마친 뒤). 저장한 값은 지우지 않으며, 이전 릴리스로 되돌리면 다시 쓰인다. `max_turn_seconds`를 저장하는 자동화는 지운다. API는 계속 받지만 아무것도 바꾸지 않는다.
- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#4104). 새 콘솔은 이전 릴리스의 API에서 워크스페이스 이름과 로그인의 "초대받은 사람만"을 저장하지 못한다.
- **에이전트의 push를 막는 스위치가 콘솔에서 사라졌다**(JeongJaeSoon/werft#4098). 막혀 있던 에이전트는 그대로 막혀 있고, 에이전트의 GitHub 탭에서 풀 수 있다. 콘솔에서는 다시 막을 수 없으므로, 막으려면 GitHub의 저장소 규칙을 쓰거나 GitHub 탭에서 저장소를 끈다. API(`PUT /v1/agents/{id}/github/settings`의 `push_attached`)는 그대로다. migration이 없어 앞선 판으로 되돌릴 수 있다.
- **API 연결의 주소로 보낸 요청이 어떻게 끝났는지 남고, 거절한 까닭이 세션의 막힌 접속 목록에 나온다**(JeongJaeSoon/werft#4100). 요청 목록은 `GET /v1/workspace/egress-requests`와 `GET /v1/agents/{id}/egress-requests`로 읽는다. query 값과 키는 남지 않는다.
  - migration `api_connection_refusals`가 `egress_denials`에 칸 하나, `egress_requests`에 색인 하나를 더한다. 색인은 표를 잠그지 않고 만든다. 잠금을 30초까지만 기다리고, 넘으면 migrate를 다시 돌리면 된다.
  - 끝난 결과는 새 egress proxy가 보낸다. api와 egress proxy를 함께 올린다. 앞서 남은 줄은 채우지 않는다.

## v0.6.18

- **올리기 전에 에이전트마다 "쓸 수 있는 사람"과 월 예산을 확인한다.** 사용 범위가 기본값("워크스페이스 모두")인 에이전트는 워크스페이스 모두가 부를 수 있게 되고, 지난 공개 채널 세션까지 모두에게 보인다. 좁히는 방법은 아래 "운영자가 할 일"에 있다(JeongJaeSoon/werft#4099).
- **올리는 순서: api를 web보다 먼저 올린다.** slack 역할, 대화 런타임, worker 이미지도 api 뒤에 올린다. web이 먼저 올라가면 새 설정을 저장하는 요청이 `400`이 된다(JeongJaeSoon/werft#4041). 옛 api는 새 worker의 채널 읽기 도구를 거절한다(JeongJaeSoon/werft#4085).
- **서버 명령 여럿이 없어졌다. 스크립트에서 부르면 0이 아닌 코드로 끝난다.** 올리기 전에 아래 "운영자가 할 일"의 대신할 방법을 확인한다. 채널 대화의 기록을 손으로 지우는 일은 이 판에서 할 수 없고, 콘솔에서 지우는 기능이 다음에 나온다(JeongJaeSoon/werft#4091).
- **모델 호출 기록이 쌓이기 시작한다.** 한 건에 약 800바이트이고 보관 기간이 없으니 PostgreSQL의 디스크 여유를 확인한다(JeongJaeSoon/werft#4084).
- **예전 세션에 복사돼 있던 사용자 변수 값을 지운다. 되돌릴 수 없다**(JeongJaeSoon/werft#4093).
- **에이전트가 다른 채널을 한 번이라도 읽은 뒤(대화든 둘러보기든)에는 앞선 image로 되돌리지 않는다**(JeongJaeSoon/werft#4085).
- **`v0.6.14` 이하에서 바로 올리면 `v0.6.15`를 거친다**(JeongJaeSoon/werft#3864). `v0.6.16` 이하에서 올리면 `v0.6.17` 절의 안내도 함께 따른다.
- 이 판의 migration은 9개다(`0708`–`0716`).

### 보안

- **다른 채널을 읽고 시작한 작업의 Slack 글도 보낼 때마다 받을 사람을 확인한다**(JeongJaeSoon/werft#4108). 답, 진행 글, 질문과 승인 카드, 실패와 push 알림, 기다림 알림, 이미 올린 글을 고쳐 쓰는 것에 모두 같은 규칙을 쓴다. 읽은 채널 가운데 하나라도 그 자리에 보일 수 없거나 확인하지 못하면 그 글은 올리지 않고, 웹에서 이어서 볼 수 있다는 한 줄을 스레드에 한 번 남긴다. 작업은 계속되고, 올리지 않은 글과 질문은 볼 수 있는 사람에게 콘솔에서 보인다.
- **콘솔과 API로 하는 일의 서버 명령을 지웠다**(JeongJaeSoon/werft#4091). 이런 일은 이제 로그인한 사람의 권한을 확인하는 콘솔과 API로만 한다. 서버에서만 할 수 있는 명령은 남고, 감사 기록에는 확인하지 않은 관리자 이름 대신 서버에서 실행했다고 남는다. 이미 있는 기록은 바뀌지 않는다.
- **"이 세션 동안 허용"은 그것을 받은 worker의 실행에서만 통한다**(JeongJaeSoon/werft#4101). 답을 기다리다 다음 worker로 넘어간 허용은 넘겨받은 그 실행에서만 통한다. 세션을 새로 시작하거나 그 규칙에 드는 호출을 나중에 거부하면 끝나고, 다음 호출은 다시 묻는다. 같은 호출을 다시 물어 거부하면, 앞서 한 번만 허용한 것으로도 그 호출은 돌지 않는다. 올릴 때 할 일은 없다.
- **"구성원별 권한"이 담당 팀 구성원도 할 수 있는 동작을 권한표와 같이 "대상 확인"으로 보인다**(JeongJaeSoon/werft#4080). "에이전트 사용량 보기"와 "대화 턴 보기"가 "미지정"으로 나오던 것을 고쳤다. 실제 판정은 바뀌지 않는다.
- **부를 수 없는 동작 넷 `agent.restore`, `credential.bind`, `variable.workspace.manage`, `variable.agent.manage`를 없앤다**(JeongJaeSoon/werft#4080). 권한표, 문서, `GET /v1/auth/me`의 `permissions`, OpenAPI의 동작 값 목록에서 빠진다. 이 이름을 쓰던 기능은 없으므로 할 수 있는 일은 바뀌지 않는다. 이 이름이 적힌 지난 감사 기록은 전처럼 읽고 거를 수 있다.
- **짧은 대화의 에이전트가 들어가 있는 다른 채널의 글을 읽고 답한다. 읽은 글은 그 글을 원래 볼 수 있는 사람에게만 나간다**(JeongJaeSoon/werft#4085). 비공개 채널의 글은 물은 사람이 지금 그 채널에 있을 때 그 사람의 DM에서만 답한다. 다른 조직과 공유한 채널과 공유 여부를 모르는 채널은 읽지 않고, 답할 채널에 게스트나 다른 조직 사람이 있거나 있는지 모르면 다른 채널의 글로 답하지 않는다. 판정은 읽기 전, 답을 정할 때, 올리기 직전에 하고, 확인하지 못하면 올리지 않는다.
- **읽은 글의 본문은 DB, 이벤트, checkpoint, 로그에 남기지 않는다**(JeongJaeSoon/werft#4085). 읽은 채널, 기간, 개수와 읽지 않은 까닭만 남는다. Slack 이벤트에 실려 오는 `action_token`은 받은 이벤트에서 떼어 내고 저장한다.
- **둘러보기 routine이 채널도 볼 수 있다**(JeongJaeSoon/werft#4085). 에이전트 관리자가 고른 공개 채널만 본다. 다른 채널을 본 회차의 제안은 게스트와 다른 조직 사람이 없는 홈 채널에만 올라가고, 그 회차의 세션과 제안, 거기서 시작한 작업은 콘솔에서 게스트에게 보이지 않는다.
- **Slack에서 에이전트의 답을 지우면 다음 답의 자료에서도 빠진다**(JeongJaeSoon/werft#4085). 웹 콘솔의 기록에는 남는다.
- **구성원만 읽는 채널인지를 Slack 글을 보내기 직전에 확인한다**(JeongJaeSoon/werft#4085). 막힌 바깥 주소, 콘솔에서 멈춘 사람의 이름, 제공자가 거절한 까닭을 적을 글이 있고 저장된 구성원 목록이 없거나 오래되었을 때만 Slack에 묻는다. 몇 초 안에 확인하지 못하면 그 내용을 빼고 제때 보낸다.
- **세션의 성과를 판정하는 데 든 비용은 세션 비용을 보는 사람에게만 보인다**(JeongJaeSoon/werft#4080). 에이전트 관리자, 담당 팀 구성원, 세션을 시작한 사람, 워크스페이스 어드민이다. 그 밖의 사람이 읽는 `GET /v1/sessions/{id}/achievements`의 응답에는 `judge_cost_usd`와 `judge_estimated_call_count`가 없다.
- **"나만 보기" 세션의 승인 요청은 세션을 시작한 사람만 보고 답한다**(JeongJaeSoon/werft#4080). 요청이 어디에서 생겼든 같고, 세션을 "나만 보기"로 바꾸면 이미 열려 있던 요청에도 바로 적용된다. 에이전트 키나 루틴처럼 사람이 시작하지 않은 세션은 "나만 보기"로 만들거나 바꿀 수 없다. 이 판으로 올리기 전에 그렇게 된 세션은 범위가 그대로이고, 그 요청에는 답할 사람이 없다.
- **역할, 에이전트 관리자, 담당 팀, Slack 계정 연결을 바꾸면 실행 중인 턴과 열린 콘솔에 바로 반영한다**(JeongJaeSoon/werft#4080). 권한을 잃은 사람이 요청한 턴은 보통 1~2초 안에 멈추고, 열린 콘솔은 새로 고치지 않아도 메뉴를 바꾼다. API 키의 유효 기간이 끝났을 때는 전처럼 10초 간격의 확인이 멈춘다.
- **에이전트마다 워크스페이스 MCP 서버에 자기 계정을 연결할 수 있고, 정해진 자리의 호출은 그 계정으로 나간다**(JeongJaeSoon/werft#4041). 그 자리는 에이전트 계정을 켠 Slack 채널, Slack DM, 나만 보거나 담당 팀 안쪽만 보는 웹 세션이다. 나머지는 지금처럼 워크스페이스 연결을 쓴다. 에이전트 계정을 연결하지 않으면 아무것도 바뀌지 않는다.
  - 연결하고 끊는 사람은 워크스페이스 admin과 그 에이전트의 관리자다. 응답과 화면에는 연결한 방식과 token의 끝 네 자리만 나온다. 에이전트를 지우거나 서버의 연결 단위에서 에이전트를 끄면 저장한 자격도 지워진다.
  - Slack DM과 웹 세션은 그 턴에 말을 보탠 사람이 모두 지금 에이전트의 안쪽 사람일 때만 에이전트 계정을 쓴다. 호출할 때마다 보고, 확인하지 못하면 워크스페이스 연결을 쓴다.
  - 서버가 `401`이나 `403`으로 거절한 호출을 다른 연결로 다시 보내지 않는다. `call_mcp` 영수증의 `connection_owner`와 `connection_auth_kind`에 누구의 어떤 연결을 썼는지 남는다.
- **채널의 에이전트 계정은 기본으로 꺼져 있고, 외부 조직과 공유한 채널과 게스트나 다른 조직 사람이 있는 채널에서는 쓰지 않는다**(JeongJaeSoon/werft#4041). 에이전트 관리자가 채널마다 켜거나 모든 공개 채널에서 한꺼번에 켠다. 외부 공유 여부나 그런 사람이 있는지를 Slack에서 확인하지 못한 채널에서도 쓰지 않는다.
  - 켠 채널에 게스트나 다른 조직 사람이 들어오면 멈추고 다음 호출부터 워크스페이스 연결을 쓴다. 채널에 한 줄을 남기고, Slack 계정을 연결한 그 에이전트의 관리자에게 DM을 보낸다. 모두 나가도 관리자가 다시 켜야 풀린다.

### 운영자가 할 일

- **사용 범위가 기본값("워크스페이스 모두")인 에이전트를 워크스페이스 모두가 Slack 채널, DM, 웹에서 부를 수 있다**(JeongJaeSoon/werft#4099). 전에는 담당 팀과 관리자만 세션을 시작할 수 있었다. 누가 시작했든 비용은 그 에이전트의 월 예산에서 나가므로, 올리기 전에 월 예산과 **쓸 수 있는 사람**을 확인한다. 월 예산이 0인 에이전트는 아무도 시작할 수 없다.
  - 좁히려면 에이전트 **권한** 탭의 **쓸 수 있는 사람**을 **고른 팀만**으로 바꾼다. 다음 요청부터 적용된다.
  - 채널 루틴을 만들거나 다른 사람의 루틴을 멈추는 일, 채널에서 듣는 방법을 바꾸는 일은 담당 팀과 관리자만 한다. 정해진 시간 실행의 제안도 그 사람들만 시작한다.
  - 세션, 사용량, 성과에서 에이전트의 이름과 id는 그 에이전트를 쓸 수 있는 사람에게 보인다. 쓸 수 없는 에이전트는 이름 없이 한 줄로 합쳐지고 합계는 그대로다.
- **사용 범위가 기본값("워크스페이스 모두")인 에이전트의 지난 공개 채널 세션이 워크스페이스 모두에게 보인다**(JeongJaeSoon/werft#4099). 보게 된 사람은 그 세션에 글을 보내고 실행 중인 턴을 중단할 수 있다. 일시 정지, 재개, 종료, 닫기, 다시 시작, 복구 결정은 전과 같은 사람만 한다. 올리기 전에 좁힐 에이전트가 있는지 확인한다.
  - 좁히려면 에이전트 **권한** 탭의 **쓸 수 있는 사람**을 **고른 팀만**으로 바꾸거나, 세션의 공유 범위를 좁힌다.
  - "나만 보기", 고른 팀, 지정한 사람으로 좁힌 세션, 비공개 채널의 세션, DM, 웹과 API에서 만든 세션, 채널 종류를 모르는 세션은 전과 같다. Slack 게스트에게는 새로 보이는 것이 없다.
  - 웹에서 만든 세션의 "팀이 보기"는 "담당 팀이 보기"로 이름이 바뀐다. 보는 사람은 그대로다.
  - 공유 범위 응답에 누가 보는지 알리는 선택 칸 `audience`가 생겼다.
- migration이 `sessions`에 `told_channel_ids` 열을 더한다(JeongJaeSoon/werft#4108). 값을 채우지 않아 바로 끝난다. 새 env와 chart 값은 없다.
  - 읽은 채널의 ID만 적고 이름과 글은 적지 않는다. 세션을 삭제하면 함께 비운다.
- **예전 세션에 복사돼 있던 사용자 변수 값을 migration이 지운다**(JeongJaeSoon/werft#4093). 되돌릴 수 없다. 변수 이름과 버전 번호는 남는다. 앞선 판을 건너뛰고 올리면 등록한 변수도 이때 함께 지워지므로, 옮겨 적지 않은 값은 올리기 전에 옮겨 적는다. 이 판부터 `upgrade-check`는 남은 변수의 수를 알려 주지 않는다.
- **지운 서버 명령을 부르는 스크립트를 고친다**(JeongJaeSoon/werft#4091). 지운 명령은 아무것도 하지 않고, 대신 할 일을 적은 오류를 내고 0이 아닌 코드로 끝난다. 아래 API는 따로 적지 않으면 관리자가 로그인한 세션으로 부르고, API key로는 부를 수 없다.
  - `admin close-session`: 콘솔 세션 목록의 **관리자 종료** 또는 `POST /v1/admin/sessions/{id}/terminate`. 관리자에게 보이지 않는 세션은 `POST /v1/admin/sessions/{id}/execution-revocation`으로 실행을 멈춘다.
  - `grants.ts revoke`: `POST /v1/admin/sessions/{id}/execution-revocation`. `grants.ts restore`는 남는다. 예전에 `grants.ts revoke`로 회수한 세션은 계속 이 명령으로만 복원한다.
  - `conversation-records.ts`: 대신할 방법이 지금은 없다. 이 릴리스에서는 채널 대화의 기록을 손으로 지울 수 없다. 콘솔에서 지우는 기능이 다음에 나온다.
  - `conversation-runtime-tokens.ts`: 콘솔의 응답 서버 화면(`/conversation-runtimes`)에서 **연결 끊기**, 또는 `GET /v1/conversation-runtime-tokens`와 `POST /v1/conversation-runtime-tokens/{token_id}/revoke`.
  - `conversation-turn.ts`: Slack에서 에이전트를 멘션하거나 개인 대화로 말을 건다. `CONVERSATION_TURN_SOCKET`은 더 읽지 않으니 설정에서 뺀다.
  - `slack-notice.ts`: `GET /v1/agents/{id}/slack/notice`와 `POST /v1/agents/{id}/slack/notice/rollout`. 대화 방식을 바꾸는 화면은 없다.
  - `slack-app.ts`의 `create --agent`, `finalize`, `list-bots`, `allow-bot`, `disallow-bot`: 콘솔에서 에이전트의 Slack 탭. 계정 연결용 앱을 만드는 `slack-app.ts create --kind link`는 남는다.
  - `slack-install.ts`: 콘솔에서 에이전트의 Slack 탭으로 앱을 만들고 설치한다. Slack에서 손으로 만든 앱은 더 등록할 수 없다. 이미 등록한 앱은 그대로 쓴다.
  - `agents-without-budget.ts`: 콘솔의 에이전트 예산 화면(`/agent-budgets`) 또는 `GET /v1/agent-budgets`. `v0.6.16`이나 그 앞에서 바로 올리면, 올리기 전에 `v0.6.17` control-host 이미지로 이 명령을 돌려 멈출 에이전트를 확인한다.
  - `private-channel-sessions.ts`: 할 일이 없다. 같은 일을 서버가 스스로 한다.
  - `slack-inbound-payloads.ts`: 할 일이 없다. 처리가 끝난 Slack 이벤트에 예전 릴리스가 남긴 원문은 올린 뒤 reconciler가 조금씩 비운다. `reconciler_dry_run`을 켜 둔 동안에는 비우지 않는다.
  - `slack-interaction-sign.ts`: 시험용 도구라 대신할 것이 없다.
- **`budget-unknown.ts resolve`에서 `--by`를 뺀다**(JeongJaeSoon/werft#4091). `--by`를 주면 아무것도 바꾸지 않고 사용법 오류로 끝난다.
- **예전에 `conversation-records.ts`로 지운 대화에 남은 글은 저절로 지워진다**(JeongJaeSoon/werft#4091). `v0.6.16`까지의 명령이 지운 대화만 해당하고, 올린 뒤 reconciler가 조금씩 지우므로 `v0.6.17`에서 명령을 다시 돌리지 않아도 된다. 되돌릴 수 없다. 지우던 때에 돌고 있던 루틴 턴과 그 뒤에 움직인 것은 남는다. 지울 기록이 하나도 없던 실행은 흔적이 없어 다시 찾지 않는다.
- **Slack 채널 스레드에서 시작한 세션의 공개 범위를 좁히면 그 스레드를 떠나 웹에서만 이어 간다**(JeongJaeSoon/werft#4088). 나만 보기, 고른 팀, 지정한 사람으로 바꿀 때가 그렇다. 올리기 전에 Slack에서 에이전트를 쓰는 팀에 알린다.
  - 스레드에는 대화가 끝났다는 한 줄이 한 번 올라간다. 거기서 에이전트를 다시 부르면 앞 대화를 넘기지 않은 새 세션이 열린다.
  - 다시 넓혀도 스레드에 이어지지 않는다. 이미 올라간 글은 채널에 남는다. 공개 범위를 바꾸는 창이 저장하기 전에 이것을 알린다.
  - 이미 좁혀 둔 세션도 올린 뒤에는 같은 방법으로 스레드를 떠난다.
  - 세션에 입력할 수 없는 사람은 그 스레드에서 `!mute`를 쓸 수 없다.
  - DM에서 시작한 세션, 비공개 채널에서 시작한 세션, 공개 범위를 바꾸지 않은 세션은 전과 같다.
- **모델 호출이 어떻게 끝났고 얼마나 걸렸는지를 시도마다 한 줄로 남긴다**(JeongJaeSoon/werft#4084). 새 표 `model_calls`는 한 줄이 색인까지 약 800바이트이고 보관 기간이 없어 계속 커진다. 하루 5만 건이면 하루 약 40 MB이므로 PostgreSQL의 디스크 여유를 확인한다. 질문, 답, 오류의 글, key는 저장하지 않는다. 올리기 전의 호출은 줄이 없다. 옛 이미지는 이 표를 읽지도 쓰지도 않으므로 표를 둔 채 앞선 판으로 되돌릴 수 있다.
- api를 slack 역할, 대화 worker, web보다 먼저 올린다(JeongJaeSoon/werft#4085).
  - 앞선 api는 새 web에 채널 읽기 설정, 턴이 읽은 채널, 둘러보기가 볼 채널, 올리지 못한 제안과 그 까닭을 주지 않는다.
  - 앞선 api는 새 worker의 채널 읽기 도구와 둘러보기의 채널 정리 결정을 거절한다.
  - migration이 턴의 결정과 제안을 접은 까닭의 값을 넓힌다. 에이전트가 다른 채널을 한 번이라도 읽은 뒤(대화든 둘러보기든)에는 앞선 image로 되돌리지 않는다. 앞선 api는 그 턴이 든 대화 목록에 500을 내고, 게스트에게 보이지 않게 한 세션을 가리지 않는다. 이미 되돌렸으면 api를 이 판으로 다시 올린다. 행은 고치지 않아도 된다.
- 에이전트는 업데이트 뒤 바로 들어가 있는 채널의 글을 읽을 수 있다(JeongJaeSoon/werft#4085). 처음 읽는 기간(기본 7일)과 한 번에 읽는 개수(기본 50개)는 워크스페이스 설정의 "Slack 채널 읽기"에서 바꾼다. 읽지 않게 할 채널에서는 에이전트를 끄거나 내보낸다.
- Slack 앱의 권한은 바뀌지 않고 새 env와 chart 값은 없다(JeongJaeSoon/werft#4085).
- **에이전트 키로 `share_scope: private` 세션을 만드는 스크립트가 있으면 고친다**(JeongJaeSoon/werft#4080). 이제 `400 BAD_REQUEST`(`reason_code: session_without_starter`)로 거절된다. 값을 빼거나 `workspace`를 보낸다. 개인 키로 만드는 세션은 전과 같다.
- **사람이 시작하지 않은 "나만 보기" 세션이 있는지 찾는다**(JeongJaeSoon/werft#4080). 그 요청은 답할 사람이 없어 만료되고, 세션은 멈춘 채 남는다. 범위를 넓힐 수 없으니 일을 이어 가려면 `workspace`로 새로 만든다. 찾는 SQL과 순서는 [사람이 시작하지 않은 "나만 보기" 세션을 찾는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#사람이-시작하지-않은-나만-보기-세션을-찾는-릴리스)에 있다.
- **세션 인수(`POST /v1/sessions/{id}/takeover`)가 없어졌다**(JeongJaeSoon/werft#4082). 나간 사람의 얼린 세션은 이어받지 않는다. 어드민은 내용을 열지 않고 끝내고 열린 PR을 닫는다. 인수를 부르던 스크립트는 고친다. `GET /v1/takeovers`는 `GET /v1/admin/frozen-sessions`가 됐다. DB에서 지우는 것은 없고 되돌릴 수 있다.
- **월 예산이 있는 에이전트는 이제 작업 세션에서 PR의 CI, 리뷰, 머지를 기다렸다가 스스로 이어서 일하고, 그만큼 그 에이전트의 월 예산을 쓴다.** 사람이 다시 부르지 않아도 턴이 선다. 같은 실패가 세 번 이어지거나 예산이 모자라면 멈추고 부탁한 사람에게 알리며, 따로 정하지 않으면 7일 뒤에 끝난다. 예산이 없거나 0인 에이전트는 기다리기를 걸 수 없다. 걸린 기다리기는 에이전트 상세의 "지켜보는 일"에서 보고 끈다. CI를 기다리는 세션의 worker는 놀기 시작한 뒤 최대 32분 남고, 자리를 기다리는 세션이 있으면 바로 비운다. 새로 넣을 설정은 없다. (JeongJaeSoon/werft#4036)
- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#4041). 요청에 새 칸(`agent_account`, `agent_account_public_channels`)이 생겨, 새 web이 옛 api에 보내면 `400`이 된다.
  - migration `mcp_agent_account`가 `agents`에 칸 하나, `surface_bindings`에 칸 둘을 더한다. 이미 있는 줄은 모두 꺼짐으로 읽힌다. 잠금을 30초까지만 기다리고, 넘으면 migrate를 다시 돌리면 된다.
  - 이전 릴리스로 되돌릴 수 있다. 되돌리면 모든 호출이 워크스페이스 연결을 쓰고, 저장한 에이전트 계정과 스위치는 남는다.

## v0.6.17

- **Slack 게스트는 이 판에서 에이전트를 쓸 수 없다.** 게스트와 함께 쓰던 팀은 올리면 게스트가 더는 에이전트를 부르거나 답할 수 없다. 올리기 전에 게스트에게 알린다(JeongJaeSoon/werft#4069).
- **월 예산을 정하지 않은 에이전트는 올린 뒤 멈춘다.** 올리기 전에 멈출 에이전트를 확인하고 금액을 정한다(JeongJaeSoon/werft#4015).
- **운영자 키는 올리면 401이 된다.** 운영자 키로 돌던 자동화를 올리기 전에 개인 키로 옮긴다. 공개 SDK에서는 권한 요청·질문에 답하는 호출이 빠진다(JeongJaeSoon/werft#3958).
- **올리는 순서: api를 web보다 먼저 올린다.** slack 역할, 대화 런타임, worker 이미지도 api 뒤에 올린다. web이 먼저 올라가면 api가 올라갈 때까지 사용량의 "비용이 큰 세션"과 자리 시간 카드가 불러오지 못했다고 나온다(JeongJaeSoon/werft#4074). egress proxy의 순서는 [Compose](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx)와 [Kubernetes](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/run-server/self-hosting/upgrade-kubernetes.mdx) 업그레이드 문서를 따른다.
- **`v0.6.14` 이하에서 바로 올리면 `v0.6.15`를 거친다.** 거치지 않으면 migrate가 schema를 건드리기 전에 `Upgrade to v0.6.15 first`로 멈춘다(JeongJaeSoon/werft#3864).
- 이 판의 migration은 24개다(`0684`–`0707`).

### 보안

- **끝난 턴에서 시작한 백그라운드 작업의 MCP 호출도 시킨 사람의 권한으로 판정한다.** 게스트 사용을 켠 설치는 이 판으로 올리세요. 해당하는 범위는 `v0.6.16`까지의 판에서 게스트 사용을 켠 적이 있는 설치다(JeongJaeSoon/werft#4052).
- **대화 기록의 관리자 삭제와 로그에 적는 오류 글의 범위를 정리했다.** (JeongJaeSoon/werft#4073) 대화 기록을 지우면 그 대화의 턴이 Slack에 올린 글의 발송 줄과 루틴의 턴, 채널 소개가 제안한 할 일도 함께 지운다. 결과 JSON과 receipt의 `introductions`는 비운 채널 소개의 수다. 프로바이더가 거절한 호출의 로그는 상태 코드와 거절 종류(`upstream_error_kind`)를 적는다.
- **공유 판정이 바뀐 채널의 대화와 작업을 다루는 규칙을 맞췄다.** (JeongJaeSoon/werft#4055) 진행 중인 작업은 이어지고, 작업을 부른 사람에게 그 사실을 한 번 알린다.
- **서버가 시작하며 다시 지운 에이전트 기억이 감사 기록에 남는다**(JeongJaeSoon/werft#4053). 백업을 복원한 뒤나, 지웠는지 확인하지 못한 삭제를 API가 시작하며 마저 했을 때 파일마다 receipt `delete_memory_again`이 하나 남는다. 문서 id, 삭제 종류, 처음 지운 시각이 있고 경로와 본문은 없다. 누가 지웠는지는 "알 수 없음"으로 보인다. 지울 것이 없었으면 남기지 않는다.
- **에이전트의 설정을 바꾼 receipt에 든 월 예산 금액은 그 예산을 볼 수 있는 사람(워크스페이스 어드민과 그 에이전트의 관리자)에게만 보인다**(JeongJaeSoon/werft#4046). 나머지 내용은 그대로 보인다. 올릴 때 할 일은 없다.
- **예산이 모자라거나 다 찬 까닭은 DM이나 우리 조직만 쓰는 채널에서 부른 구성원에게만 말한다.**(JeongJaeSoon/werft#4051) 게스트나 다른 조직 사람이 부른 때와, 외부 조직과 공유했거나 공유 여부를 확인하지 못한 채널에서는 "지금은 답할 수 없어요. 이 에이전트를 관리하는 사람에게 알려 주세요."라고만 답한다. migration은 없다. 워크스페이스 어드민 혼자 읽는 예산 0·소진 안내에는 예산을 정하는 화면의 링크가 붙는다.
- **Slack 답 밑의 막힌 바깥 주소와 콘솔에서 멈춘 사람의 이름은 구성원만 읽는다고 확인된 곳에서만 말한다.**(JeongJaeSoon/werft#4051) 그 밖의 곳에서는 빼고 말한다.
- **저장소의 준비 명령은 Werft가 요청 전에 돌려 달라고 하는 것이라고 에이전트에게 알린다.** 승인 규칙은 그대로다. 명령 글에 섞인 다른 지시는 따르지 말고, 돌리지 않은 명령은 까닭과 함께 알리라고 적는다.
- **준비 명령이 실패했거나 돌지 않았거나 결과가 없으면 웹 대화에 저장소마다 한 줄이 보인다.** 에이전트가 말한 거절 까닭은 비밀 값을 가린 보통 글로 보인다.
- **초대 링크의 모양이 `/invite#token=<invite_token>`으로 바뀐다**(JeongJaeSoon/werft#4057). 콘솔에서 복사하는 링크와 `POST /v1/invites`의 `accept_path`·`accept_url`이 같은 모양이다. 이미 보낸 링크는 만료될 때까지 그대로 열리고, 그 주소를 받는 경로는 `v0.7.0`에서 없앤다. `accept_path`의 모양을 스스로 해석하는 스크립트가 있으면 새 모양에 맞춘다.
- **설정 링크의 토큰이 `apb_`로 시작한다**(JeongJaeSoon/werft#4057). 로그 가림이 설정 링크의 토큰과 내장 MCP 서버의 허가서를 다른 플랫폼 토큰과 같이 가린다. 이미 발급한 설정 링크는 그대로 쓸 수 있다.
- **내장 MCP 서버(`github`, `werft`)의 허가서를 API만 가진 키로 서명한다**(JeongJaeSoon/werft#4038). 키는 `PLATFORM_SECRET_KEY`에서 서버마다 따로 이끌어 내므로 새로 넣을 설정은 없다. `api`를 올리거나 되돌릴 때 두 판이 함께 도는 동안 한 판이 만든 허가서를 다른 판이 받으면 그 호출은 실패한다. 그동안 새로 시작한 세션은 내장 서버의 도구가 보이지 않을 수 있고, 그 세션의 worker가 새로 뜨면 돌아온다. 그런 세션은 입력 없이 두면 된다. 돌고 있는 배경 작업이나 예약된 깨우기가 없으면 worker는 쉬는 시간(`worker_idle_sec`, 기본 120초)이 지나 내려가고, 다음 입력에 새 worker가 뜬다.
- **세션의 외부 접속 표식은 worker가 시작할 때 묶은 주소에서 쓴다**(JeongJaeSoon/werft#4057). 묶인 주소가 아닌 곳에서 온 요청은 거절하고 `api` 로그에 경고 한 줄(`Egress token refused: it is held to another address`)을 남긴다. 처리 기록 `revoke_egress_token`은 더 만들지 않고, 이미 있는 기록은 전과 같이 보인다. 이 처리 기록이나 로그 줄 `Egress token revoked: its source address changed`로 알림을 걸어 두었으면 새 로그 줄로 바꾼다.
- **자동 모드(`auto`)가 막은 호출을 사람이 거절하거나 답 없이 만료되면, 똑같은 호출은 사람이 새 메시지를 보낼 때까지 실행되지 않는다**(JeongJaeSoon/werft#4043). 지금까지는 그 턴이 끝나면 분류기가 새로 판정해 실행할 수 있었다. 허용한 사람이 실행 전에 승인 권한을 잃어 쓰지 않은 허용도 같다. 루틴은 실행마다 새로 판정한다.
  - api와 worker 이미지가 둘 다 새 판일 때만 켜진다. 한쪽만 새 판이면 전과 같다.
- **지운 세션, Slack 글, 대화 기록이 백업을 복원해도 되살아나지 않는다**(JeongJaeSoon/werft#4053). 완전 삭제한 세션, Slack에서 지운 글, 관리자가 지운 대화 기록, Slack 앱을 삭제한 일과 그때 정리한 내용도 checkpoint bucket의 `deletions/`에 기록을 남기고, API가 시작할 때 그 기록대로 다시 지운다. 삭제한 앱은 연결을 다시 끊는다. 기록에는 제목, 본문, 지운 사람이 없다. 이 판으로 올리기 전에 지운 내용은 기록이 없어 옛 백업에서 되살아날 수 있다.
- **Slack 게스트의 제한이 콘솔과 API에도 똑같이 적용된다**(JeongJaeSoon/werft#4050). Slack 게스트로 연결된 사람은 에이전트를 쓰거나 Slack에서 온 대화와 세션을 보지 못한다. 연결한 Slack 계정이 다른 회사 소속인 콘솔 사용자도 같고, 연결을 끊어도 그대로다. 연결한 계정이 게스트인지 Slack에서 확인하지 못하면 확인될 때까지 같은 제한을 받고, 콘솔 위쪽에 안내가 나온다. 워크스페이스 어드민은 게스트로 확인된 때만 막힌다.
- **비공개로 바뀐 채널의 기록이 채널 멤버에게만 보이도록 고칩니다.**(JeongJaeSoon/werft#4007)
- **세션을 보여 주는 목록이 모두 세션 목록과 같은 판정을 쓴다**(JeongJaeSoon/werft#4050). 최근 성과, 정리 목록, 루틴 실행 기록, 따로 둔 기억에서 볼 수 없는 세션은 제목과 링크가 나오지 않는다. 도구 호출 목록에는 볼 수 있는 세션의 호출만 나오고, 합계는 모든 호출을 센다.
- **대화를 보는 권한의 판정을 한곳으로 모은다**(JeongJaeSoon/werft#4050). DM은 그 본인에게만, 비공개 채널의 대화는 지금 그 채널에 있는 사람에게만 보인다. 에이전트 관리자와 워크스페이스 어드민도 같다.
- **다른 조직을 초대 중인 Slack 채널도 외부 공유 채널로 다룬다.** (JeongJaeSoon/werft#4039) Slack이 초대 중이라고 알려 주는 동안 멘션 없는 글 듣기, 워크스페이스 MCP 도구, 메모리 쓰기, 스레드 앞글과 저장소 읽기, 나중에 다시 하기, 둘러보기가 외부 공유 채널과 똑같이 막힌다. 외부 공유 채널이나 공유 여부를 모르는 채널의 대화 턴은 채널 요약을 읽지 않고, 지난 턴은 지금 스레드의 것만 읽는다. 공유 판정이 바뀐 스레드의 대화는 새 세션으로 이어진다.
- **워크스페이스 어드민이 주소를 차단할 수 있다.**(JeongJaeSoon/werft#4008) 주소 더하기에서 "차단"을 고른다(API는 `kind: "block"`). 차단은 같은 주소의 모든 허용보다 앞서고, 덮인 주소는 요청이나 승인으로 열리지 않는다. 모델, Git, MCP 연결의 요청에는 듣지 않는다. 화면의 "막힌 주소" 탭은 "막힌 기록"으로 이름이 바뀐다.
- **채널이 다른 조직과 공유됐는지 모르면 둘러보기를 켜지도 돌리지도 않는다**(JeongJaeSoon/werft#4002). 앞 판은 공유됐다는 기록이 없는 채널을 내부 채널로 보았으므로, 공유 채널에서 둘러보기를 켤 수 있었고 제안 글이 바깥 조직 사람에게 보일 수 있었다. 이제 콘솔에서 만들기, Slack 초안, 초안의 [시작], 회차가 같은 판정을 쓴다. 5분 안에 확인한 답이 없으면 Slack에 묻고 답을 채널 연결에 적는다. Slack이 답하지 못하면 앞의 셋은 까닭을 말하고 거절하고(API는 503 `sharing_unconfirmed`), 회차는 모델을 부르지 않고 `sharing_unconfirmed`로 건너뛴 뒤 다음 회차에 다시 묻는다. 이 건너뜀은 연속 실패에 세지 않는다. 회차가 낸 제안을 채널에 올리기 직전에도, 다시 시도할 때마다 같은 판정을 한다. 공유됐으면 올리지 않고, 모르면 다섯 번까지 다시 물은 뒤 올리지 않는다. 콘솔의 **회차 기록**이 올리지 않은 수와 까닭을 보인다. 이미 올라간 제안은 거두지 않는다.
- **저장소 `.werft/config.yaml`의 `env` 값은 에이전트가 돌리는 셸 명령에만 보인다.**(JeongJaeSoon/werft#4033) 엔진, MCP 서버, 훅의 환경에는 들어가지 않는다. 옛 worker는 값을 받지 않고, 세션이 새 worker로 옮겨진 뒤에 쓸 수 있다. `IFS`, `UID`, `EUID`, `PPID`, `RANDOM`, `SRANDOM`, `OPTIND`, `HISTCMD`는 저장소 파일과 API 연결에서 쓸 수 없는 이름에 더한다. 올릴 때 할 일은 없다.
- **사람이 까닭을 적는 칸에 붙여 넣은 키를 저장하기 전에 가린다**(JeongJaeSoon/werft#3988). API 키 폐기, 긴급 정지, 세션 종료 같은 까닭과 근거·메모 칸에서 키 모양의 글자는 `[REDACTED]`로 저장되고, 저장한 사람에게 가렸다고 알립니다. 운영자 명령의 `--reason`도 같습니다. 이미 저장된 까닭은 바뀌지 않으니, 키를 적은 적이 있으면 그 키를 폐기하세요.
- **로그인 방법과 로그인 공급자를 바꾸는 요청은 저장하는 순간에도 프라이머리 오너인지 확인한다.** 판정 직후에 프라이머리 오너가 넘어가면 앞사람의 요청은 `403`으로 거절되고 감사 기록에 남는다(JeongJaeSoon/werft#4037).
- **호출자 제한의 `credentials_deny`를 없앤다. 이 값으로 막던 사람은 올린 뒤에는 그 에이전트를 부를 수 있다.** 카드가 자격 증명 이름을 적지 않으므로 맞춰 볼 것이 없다. 제한을 저장할 때 `credentials_deny`를 보내면 `400`이다. 저장돼 있던 다른 제한(도구, 저장소, MCP 서버)은 그대로 적용된다.
  - 대신 막을 방법은 먼저 에이전트 **권한** 탭의 **쓸 수 있는 사람**을 좁히는 것이다. 그다음으로 호출자 제한의 `tools_deny`와 `mcp_servers`를 쓴다.
- **공개 웹 읽기는 IBM Cloud VPC(`161.26.0.0/16`, `166.8.0.0/14`)와 Google Cloud의 `private`·`restricted.googleapis.com` 대역에 접속하지 않는다.**(JeongJaeSoon/werft#3996) 공개 대역에 있지만 그 클라우드 안에서만 닿는 주소다. 직접 적은 허용 주소와 등록한 모델 연결은 전과 같이 열린다.
- **Kubernetes의 격리 확인 Job이 자기 노드의 `10250`·`22` 포트도 시험한다.**(JeongJaeSoon/werft#3964) 네트워크 플러그인에 따라 worker NetworkPolicy가 있어도 worker가 자기 노드 주소에 닿을 수 있다. 연결되면 로그에 `WARNING  node port` 줄이 남고, 확인하지 못하면 `UNKNOWN  node port` 줄이 남는다. 이 줄은 판정과 Job의 종료 코드를 바꾸지 않고 설치·업그레이드를 막지 않으며, 노드 주소는 적지 않는다.
- **공개 문서의 "worker가 node에 직접 닿지 않는다"를 고쳤다.** 자기 노드 주소는 네트워크 플러그인에 따라 닿을 수 있다.
- **이름을 받는 모든 곳이 같은 규칙을 쓴다**(JeongJaeSoon/werft#4061). 앞뒤 공백을 지우고, 한 줄로 보이는 글자 1~64자를 받는다.
- **권한을 잃은 사람이나 키가 요청한 턴이 멈춘다**(JeongJaeSoon/werft#3998). API 키를 회수하거나 키가 만료되거나, 세션 공유를 풀거나, 에이전트를 쓸 권한을 거두거나, Slack 계정 연결을 끊으면 돌던 턴도 멈춘다. 전에는 끝까지 돌았다. 세션을 볼 다른 근거가 남아 있으면 계속 돈다.
- **삭제한 에이전트의 세션에는 새로 일을 시킬 수 없고, 도는 턴은 멈춘다**(JeongJaeSoon/werft#3998). 제목과 공유는 바꿀 수 있다. GitHub에 쓰는 일(push, PR, 댓글, 리뷰, 병합, workflow 실행)도 거절하며, 삭제 전에 승인받은 push도 나가지 않는다. 답하고 있던 대화도 다음 모델 호출이나 도구에서 막히고, 아직 올리지 않은 답은 Slack에 올라가지 않는다.
- **사람별 사용량은 워크스페이스 admin만 본다**(JeongJaeSoon/werft#3998). 에이전트 관리자가 보던 길을 닫았다. 에이전트 사용량은 담당 팀 구성원도 보고, 담당 팀을 바꾸면 새 팀이 과거 사용량까지 본다.
- **세션 제어, 세션 복사, 복구, 관리자 전용 저장은 쓰는 순간에 권한을 다시 확인한다**(JeongJaeSoon/werft#3998). 확인과 저장 사이에 권한을 거두면 저장이 거절된다.
- **도구 호출을 허용한 사람이 실행 전에 떠나거나 승인할 권한을 잃으면 그 호출은 실행되지 않는다**(JeongJaeSoon/werft#3998). 에이전트는 다시 승인이 필요하다는 답을 받는다. 이미 실행된 호출은 되돌리지 않는다.
- **할당된 거부는 Primary Owner에게 적용되지 않는다**(JeongJaeSoon/werft#3998). 저장한 거부는 지워지지 않으며, Primary Owner가 바뀌면 앞사람에게 다시 적용된다.
- **감사 기록을 할당받은 구성원도 감사 화면에서 사람 이름을 본다**(JeongJaeSoon/werft#3998). 이메일과 구성원 목록은 열리지 않는다.
- **Linux worker가 모델 자격을 넘기기 전에 엔진 메모리 보호를 확인한다**(JeongJaeSoon/werft#3903). 새 worker 이미지에는 엔진을 non-dumpable로 만드는 라이브러리가 들어 있다. 호스트에서 Yama를 설정할 필요 없이 새 이미지로 올린다.
- **어드민이 에이전트 하나나 워크스페이스에 "공개 웹 읽기"를 켤 수 있다**(JeongJaeSoon/werft#3968). 기본은 꺼짐이고, 끈 설치의 동작은 그대로다.
  - 켜면 허용 주소 표에 없는 공개 이름이 GET, HEAD, OPTIONS에만 열린다. IP로 적은 주소, 사설·메타데이터·loopback 주소, 설치 자신, 자격 경로 주소는 닫힌 채다.
  - 읽기 요청의 URL과 query로 내용을 내보낼 수 있으므로 켜기 전에 확인한다.
  - 패키지도 공개 웹에서 바로 받을 수 있어, 새로 나온 패키지를 거르는 나이 검사를 거치지 않을 수 있다.
  - Azure WireServer 주소(168.63.129.16)는 메타데이터 주소로 보고 닫는다. 이 스위치와 상관없이 모든 설치에 적용된다.
- **Slack에서 시킨 턴에서 허용 목록 밖 주소가 막히면 답 밑에 막힌 `host:port`가 한 줄로 붙는다**(JeongJaeSoon/werft#3968). 워크스페이스 관리자만 열 수 있고 에이전트 관리자는 요청할 수 있다고 함께 알린다. 회사 밖 사람이 볼 수 있는 곳(외부 공유 채널, guest나 외부 조직 사람이 시킨 턴, guest가 있다고 알고 있는 채널, 종류를 알 수 없는 채널)에서는 주소를 빼고 어드민에게 물어보라는 말만 붙인다.
- **자격 증명이 실려 가는 주소(모델 연결, 저장소 Git 호스트, MCP 서버)를 허용 주소에 넣어도 저장을 거절하지 않는다.**(JeongJaeSoon/werft#3996) 줄 옆에 "이미 열려 있고 Werft가 처리합니다" 안내가 보이고, 요청은 지금처럼 자격 증명 경로를 따른다. API는 더 이상 `400 credential_route_host`를 답하지 않는다.
  - 모델 연결의 `host:port`를 그 이름 그대로 넣으면, 세션의 코드가 자기 키로 직접 부를 수 있다. 설치의 자격 증명은 붙지 않고, 이 호출은 세션의 사용량과 비용에 잡히지 않는다. 와일드카드 줄이 함께 있어도 그 이름의 줄이 허용한 포트, 메서드, 경로까지 열린다.
- **프라이머리 오너가 콘솔의 감사 기록 > 감사 보기에서 다른 사람의 개인·비공개 대화와 세션을 읽는다**(JeongJaeSoon/werft#4062). 사유 종류, 사유, 근거 번호를 적어야 열리고 읽을 때마다 감사 기록에 남는다. 다른 어드민에게는 열리지 않는다.
  - 세션을 읽으면 턴마다 에이전트의 답과 도구 호출의 이름·횟수가 함께 나온다. 도구의 입력과 결과는 나오지 않는다.
  - Slack 원문 가리기를 켜도 에이전트의 답은 보인다.
  - 감사 기록 화면에 열람 사유가 보이고 사유 종류로 거를 수 있다.
- **Primary Owner가 감사 열람으로 다른 사람의 개인 대화와 비공개 채널 대화를 읽을 수 있다**(`POST /v1/conversations/{conversation_id}/audit-read`). 사유 세 가지가 필요하고, 허용과 거절이 모두 감사 기록에 남는다. 다른 admin, 구성원, API 키는 거절된다.
- **Primary Owner가 감사 열람에서 사람이 Slack에 쓴 글을 가릴 수 있다**(`POST /v1/workspaces/{id}/audit-slack-text`). 기본은 끔이다. 가려도 에이전트 답이나 채널 요약이 옮겨 적은 부분은 남는다.
- **감사 기록 목록과 내보내기에 사유 종류, 사유, 근거 번호가 실린다.** 예전에 저장된 사유에 남은 키는 읽을 때 가려진다.
- **Primary Owner가 감사 열람에서 열 대상을 사람 단위로 찾을 수 있다**(`GET /v1/admin/audit-targets`). id, 종류, 시각, 상태만 나오고 글과 제목은 없다.
- **Slack에서 지운 지시 글이 세션 감사 열람에는 보인다.** 다른 화면에서는 지금처럼 빈 칸이다. (JeongJaeSoon/werft#3997)
- **로그인 방법, 감사 기록 보존 기간, 세션 자동 정리 기간은 Primary Owner만 바꾼다.** 다른 admin은 읽기만 하고, 바꾸려는 요청은 `403`이며 판정 기록에 남는다.(JeongJaeSoon/werft#3976)
- **Primary Owner를 다른 admin이 끄거나 내리거나 정지하거나 비밀번호 재설정 링크를 내는 요청은 `409 REVISION_CONFLICT`, `reason_code: primary_owner`로 거절한다.**(JeongJaeSoon/werft#3976)
- **Primary Owner를 다른 admin에게 넘길 수 있다**(JeongJaeSoon/werft#3976, `POST /v1/workspaces/{id}/primary-owner`). 지금 Primary Owner의 로그인 세션과 현재 비밀번호가 필요하다. 받은 사람의 콘솔에는 14일 동안 안내 띠가 보인다. SSO로만 로그인하는 Primary Owner는 이 API를 쓸 수 없고 운영자 명령을 쓴다.
- **구성원도 팀 화면에서 workspace 관리자의 표시 이름을 본다.** 이메일은 싣지 않는다.(JeongJaeSoon/werft#3976)
- **패키지 레지스트리용 token을 worker 메모리에만 둔다**(JeongJaeSoon/werft#4019). 세션의 npm, Bundler, Go, pip은 worker의 로컬 중계를 거쳐 전과 같이 패키지를 받는다. 새 worker 이미지로 시작한 세션부터 적용되고, API나 egress proxy를 먼저 올릴 필요는 없다.
- **저장소의 `.werft/config.yaml`에 적은 명령과 `env` 값이 새 worker의 첫 턴에 건네진다.** 같은 이름의 비밀키가 있으면 비밀키가 이긴다. 같은 저장소의 명령이 세 번 연속 실패하면 그 세션은 명령이 바뀔 때까지 그 저장소의 명령만 건너뛰고 한 번 알린다. 둘러보기 회차에는 건네지 않는다.
- **저장소 파일이 docker를 켰다는 알림에 막기 버튼이 붙고, 콘솔 받은함에도 보인다.** 막기는 누른 때의 권한으로 판정하며 그 에이전트의 모든 저장소에 적용된다.
- **에이전트 설정 변경, 저장소 설정을 적용하지 못한 까닭 같은 세션 알림이 화면에 다시 나온다.** 그동안 엔진 이벤트로 읽혀 보이지 않았다.
- **운영자 키를 없애고, API 키로 권한 요청과 질문에 답하는 길을 닫았다**(JeongJaeSoon/werft#3958). 남아 있던 운영자 키는 올릴 때 회수하고, 행은 지난 기록으로 남긴다. 권한 요청과 질문에는 웹 콘솔이나 Slack에서 로그인한 사람만 답한다.
- **SDK에서 `answerPending`, `sessions.requests.answer`, `waitForTurn`의 `onRequest`·`onAnswer`가 빠진다. 공개 SDK의 깨지는 변경이다**(JeongJaeSoon/werft#3958). 타입 `AnswerOutcome`, `PendingRequestHandlers`, `AnswerBody`, `AnswerAccepted`, `PermissionAnswer`, `QuestionAnswer`도 함께 빠진다. 이 호출과 타입을 쓰던 코드는 지우고 SDK를 올린다.
- **`worker.vm.runtimeClassName`을 채운 설치에 hook Role 하나가 는다.** worker namespace의 `<fullname>-isolation-vm`이고, 전용 VM 격리 확인 Job을 띄우고 그 Pod의 이벤트와 로그를 읽는 데 쓴다. Job 만들기는 이름으로 좁힐 수 없어 그 namespace에 Pod를 띄울 수 있는 권한이다. token은 release namespace의 hook Pod만 받고, Role과 계정은 hook이 성공하면 지워진다. (JeongJaeSoon/werft#4031)
- **API 연결의 주소로 나가는 요청에서 egress proxy가 가짜 키를 저장한 진짜 키로 바꾼다.**(JeongJaeSoon/werft#3977) 진짜 키는 HTTPS를 풀어 보는 요청의, 연결에 적은 자리에만 붙는다. 세션의 환경 변수에는 연결에 적은 이름으로 가짜 키가 들어간다.
  - 저장소 `.werft` 파일에서 막는 환경 변수 이름은 연결 등록에서도 `reserved`로 거절한다. 공개 웹 읽기로만 열린 주소에는 키를 붙이지 않는다.
  - 연결은 워크스페이스 것(admin만 관리, 모든 에이전트가 씀)과 에이전트 것(그 에이전트의 관리자와 admin이 관리) 두 단위다. 환경 변수 이름이 같으면 에이전트 것만 쓴다.
  - admin이 등록한 연결은 그 주소를 연다. 에이전트 관리자가 등록한 연결은 주소를 새로 열지 않고, 이미 허용한 주소에만 키를 붙인다.
  - 둘러보기 회차에는 읽기만 하는 요청에도 키를 붙이지 않는다.
  - 새 표 `egress_requests`에 요청마다 한 줄을 남긴다(query 값과 webhook 비밀 경로는 가린다). 되돌려도 migration이 더한 표와 열은 남는다.
- **에이전트마다 켜고 끄던 설정과 응답의 `last4`를 없앴다.** `PUT /v1/workspace/api-connections/{id}/agents/{agent_id}`는 404를 돌려주고, 키 저장 요청은 `subject`를 받지 않는다.
- 채널에서 에이전트를 멘션해 둘러보기를 청하면 볼 곳이 적힌 초안 카드가 올라오고, 사람이 [시작]을 눌러야 켜진다(JeongJaeSoon/werft#3987). 볼 곳은 그 에이전트가 쓸 수 있는 저장소, 켜 둔 워크스페이스 MCP 서버, 지난 작업뿐이고 서버가 확인한다. 다른 조직과 공유된 채널에서는 초안을 만들지도 켜지도 않는다. [시작]은 정해진 시간 실행의 초안과 같이 그 채널에서 작업을 청할 수 있는 사람이 누를 수 있다.
- `GET /v1/task-proposals`가 둘러보기 회차의 제안도 낸다(JeongJaeSoon/werft#3987). 볼 수 있는 사람은 대화의 제안과 같다(워크스페이스 관리자, 에이전트 관리자, 관리 팀 구성원). 제안이 올라간 채널의 대화를 볼 수 없는 사람에게는 내용이 null이고 `withheld`가 참이며, 콘솔의 [시작]도 거절된다. 줄에 붙는 routine의 id와 이름은 그 routine을 읽을 수 있는 사람에게만 나온다. 채널에 아직 올라가지 않은 제안은 나오지 않는다.
- **Slack에서 할 수 있는 일에 멈춘 정해진 시간 실행을 다시 켜기(`routine.resume`) 하나가 더해진다.**(JeongJaeSoon/werft#3961) 둘러보기 routine이 제안이 세 회차 이어 무시되어 스스로 멈추면 채널에 **다시 켜기** 버튼이 붙는다. 누를 수 있는 사람은 웹 콘솔과 같다(워크스페이스 관리자, 에이전트 관리자, 그 채널에서 작업을 시작할 수 있는 만든 사람). Slack에서는 설치가 `sessions:write`를 갖고 채널 연결이 작업 시작(`session.submit`)을 허용해야 하며, Slack 계정이 활성 구성원과 연결되어 있어야 한다. routine 만들기·고치기·지우기는 계속 Slack에서 할 수 없다.
- 둘러보기 제안 카드의 [시작]이 작업을 연다.(JeongJaeSoon/werft#3961) 누른 사람은 대화 제안과 같은 판정(연결한 Slack 계정, 그 채널 대화의 `task.spawn`, 비공개 채널 구성원)을 거치고, 카드가 있는 자리(한 건 카드의 글, 목록 카드의 목록 스레드)에서 누른 것만 받는다. 목록 카드에서 시작하면 Werft가 채널 맨 위에 작업 글 하나를 올리고, 시작한 사람이 다시 눌러도 그 글을 다시 쓴다.
- 둘러보기 카드의 [시작]은 에이전트의 대화 방식이 **끔**이나 **조용히 듣기**여도 작업을 연다. 대화 방식만 건너뛰고, 긴급 정지·멈춘 에이전트·꺼진 채널과 누를 수 있는 사람의 판정은 그대로다. 대화에서 나온 제안의 [시작]은 바뀌지 않는다.
- v0.6.16의 둘러보기 회차는 제안을 하나도 열지 못했다. `propose_task`가 회차의 도구 목록에 들지 않았고, 회차의 글이 이 도구가 요구하는 자리 id를 적지 않았다. 이제 회차가 연 세션에는 이 도구가 보이고, 글이 자리마다 id를 적는다. 부를 때마다 서버가 회차의 턴인지 다시 판정하는 것은 그대로다. 같은 세션에 사람이 보낸 턴이 부르면 거절한다.
- 관리자가 지운 대화 기록의 삭제 표식을 70분 정리에서 뺐습니다. Slack에 글이 남아 있는 동안 그 글은 다시 출처나 참고로 쓰이지 않습니다(JeongJaeSoon/werft#4051).
- **지운 에이전트 기억이 백업을 복원해도 되살아나지 않는다**(JeongJaeSoon/werft#4029). 기억을 지울 때마다 checkpoint bucket의 `deletions/`에 기록을 남기고, API가 시작할 때 그 기록대로 다시 지운다. 기록에는 경로, 본문, 지운 사람이 없다. 이 판으로 올리기 전에 지운 기억은 기록이 없어 옛 백업에서 되살아날 수 있다.

### 운영자가 할 일

- **담당 팀 밖 사람이 시킨 턴과, 회사 밖 사람이 답을 볼 수 있는 곳의 턴은 에이전트 기억을 읽지도 저장하지도 않는다**(JeongJaeSoon/werft#4075). 에이전트는 기억 없이 답한다. 지금까지 기억을 쓰던 턴의 답이 달라질 수 있다. 담당 팀 밖 사람이 함께 쓴 세션이나, Slack의 다른 글을 읽고 시작한 작업에서는 새로 기억하지 않고, 적어 둔 기억도 쓰지 않을 수 있다. 조건은 에이전트 문서의 [기억](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/agents/memory.mdx)에 있다.
- **DM 스레드는 나만 보는 세션에서만 이어 간다**(JeongJaeSoon/werft#4068). 다른 사람도 볼 수 있는 세션이면 다음 글은 새 세션에서 이어 가고 한 번 알린다. 그런 세션의 질문은 DM에서 답을 받지 않고 웹에서 답하라고 알린다.
- **게스트가 저장했거나 저장한 사람이 구성원인지 확인할 수 없는 routine은 구성원이 할 일을 확인하고 저장할 때까지 회차를 열지 않는다**(JeongJaeSoon/werft#4071). 콘솔의 routine 목록과 회차 기록에 까닭이 보인다.
- **이어서 하기는 끊긴 턴의 글이 바뀌었거나 지워졌으면 이어 가지 않고 누른 사람에게 알린다**(JeongJaeSoon/werft#4071).
- **게스트와 구성원인지 확인할 수 없는 사람은 구성원의 작업을 승인할 수 없다**(JeongJaeSoon/werft#4071). 승인 카드는 남아 구성원이 답할 수 있다. migration은 새 칸을 더하고 검사의 허용 값을 늘리며, 앞 판으로 되돌려도 읽고 쓸 수 있다.
- **다른 조직의 Slack 계정을 연결한 워크스페이스 어드민의 턴은 GitHub와 연결된 도구를 쓰지 않는다**(JeongJaeSoon/werft#4069). 자기 조직의 Slack 계정으로 다시 연결하면 쓸 수 있다.
- 관리자 삭제를 실행한 적이 있는 대화가 있으면, 올린 뒤 같은 명령을 한 번 더 실행한다(JeongJaeSoon/werft#4073). 명령과 범위는 [대화 기록의 관리자 삭제](https://github.com/JeongJaeSoon/werft/blob/main/apps/docs/content/docs/run-server/self-hosting/reference/storage.mdx)에 있다.
- **Slack 게스트는 이 판에서 에이전트를 쓸 수 없다**(JeongJaeSoon/werft#4069). 게스트와 함께 쓰던 팀은 업데이트하면 게스트가 더는 에이전트를 부르거나 답할 수 없으니, 올리기 전에 게스트에게 알린다. 설정에서 켜는 스위치도 없어졌고, API로 켜려 하면 거절한다. 게스트가 부르거나 `!` 명령을 쓰면 쓸 수 없다는 안내가 그 사람에게만 간다. 올리기 전에 게스트가 시켜 줄 서 있던 일과 걸어 둔 리마인드는 시작하지 않고 끝나며, 기록은 남는다. 게스트가 시킨 일의 push를 구성원이 승인하면 push는 올라가고, 그 뒤를 잇는 에이전트의 턴은 시작하지 않는다. 구성원은 게스트가 있는 채널에서도 전과 같이 쓴다.
- **저장소 설정의 `start` 서버만 남은 worker는 쉬는 시간(`worker_idle_sec`) 뒤에 알림 없이 서버를 멈추고 내려가며, 루틴의 턴도 자리 넘김을 요청한다**(JeongJaeSoon/werft#4056). 알림 없이 멈추는 것은 `when`에 `resume`이 든 줄(`when`을 적지 않은 줄 포함)뿐이고, `on_request` 같은 나머지 줄의 서버와 `nohup` 등으로 따로 띄운 프로세스가 함께 있으면 지금처럼 30분을 기다린다. 끝나는 긴 명령을 `.werft`의 `start`에 적어 두었으면 `setup`으로 옮긴다. `resume`이 든 `start`의 명령은 세션을 다시 쓰면 처음부터 다시 돈다. migration이 없어 앞선 판으로 되돌릴 수 있다.
- **할 일은 없다. Slack 채널에 새로 올린 멘션의 안내는 채널에 바로 보인다.**(JeongJaeSoon/werft#4051) 부른 사람에게만 보이는 거절 안내와 명령 답이 스레드를 열지 않아도 보인다. 스레드 안에서 부른 것은 그대로 그 스레드에 보인다. migration은 없다.
- **egress proxy가 내려갈 때 진행 중인 호출을 끊지 않고 기다린다.** 새 요청은 받지 않고, 진행 중인 것을 모두 합해 최대 120초 기다린다. 모델 호출과 설정된 저장소의 git 호출을 먼저 기다리고, CONNECT 터널과 평문 HTTP 연결은 그 뒤 남은 시간 안에서 10초까지 더 두고 끊으며, 끊은 수를 로그에 남긴다. 상한에 끊긴 호출은 실제 사용량이 기록되지 않고 예약한 금액이 남는다. Kubernetes 설치는 egress proxy Pod의 종료 유예가 140초가 되고 `preStop` 5초가 생긴다. compose는 egress proxy가 하나뿐이라 3초만 기다린다(그보다 오래 멈춰 있으면 worker가 lease를 잃어 턴이 실패한다). 3초를 넘긴 호출은 끊긴다. 끊긴 모델 호출은 엔진이 다시 시도하지만 진행 중이던 git 명령은 실패할 수 있다. v0.6.16 이하에서 올릴 때는 옛 proxy가 내려가는 것이므로 이 동작이 적용되지 않는다. `cutTurnRetrySince.waitSeconds`의 기본값이 120초가 됐다. 이 값을 직접 두었다면 egress proxy의 유예 140초를 더해 `helm`의 `--timeout`(기본 5분)보다 작게 한다. (JeongJaeSoon/werft#4058)
- **worker 이미지를 따로 고정해 두었으면 `v0.6.12` 이상으로 올린다**(JeongJaeSoon/werft#4057). `v0.6.11` 이하의 worker에서는 세션은 돌지만 워크스페이스와 에이전트의 허용 주소가 열리지 않는다.
- **복원하기 전에 원본 DB의 `pending_deletion_records`가 비었는지 본다**(JeongJaeSoon/werft#4053). Slack에서 지운 글과 Slack 앱 삭제는 바로 처리하고 기록은 그 뒤에 쓴다. object store가 멈춰 쓰지 못한 기록은 이 표에 남고, reconciler가 매 회차 다시 쓰면서 남은 것이 있으면 경고를 남긴다.
  - 세션 완전 삭제, 앱 삭제 뒤의 정리, `conversation-records.ts delete`는 기록을 쓰지 못하면 지우지 않는다. 4초 안에 답이 없어 써졌는지 모르면 그때는 지우지 않지만, 기록이 남았다면 API가 다음에 시작할 때 지운다. object store가 멈춘 동안에는 보관 기간이 지난 내용이 더 오래 남는다.
  - 복원하면 백업할 때 예고했거나 숨긴 세션이 다시 보이고, 정리는 `7`일 전 예고부터 새로 시작한다. 정리가 하루 넘게 돌지 않은 설치도 같다.
  - 앱을 삭제한 뒤 다시 설치한 설치를 삭제 전이나 삭제돼 있던 때의 백업으로 복원하면, 그 앱은 연결이 끊긴 채로 시작한다. 복원한 뒤 바로 다시 설치한다. 정리하는 날이 지나면 그 앱의 대화 기록이 지워지는데, 그날이 복원하고 몇 시간 뒤일 수도 있다. 삭제돼 있던 때의 백업이면 `reconciler`를 멈춘 채 API를 먼저 띄워 앱을 다시 설치한다.
  - Compose 설치에서는 `slack` 서비스가 API가 준비된 뒤에 시작한다. 복원한 DB의 보내지 않은 글을 API가 다시 지우기 전에 보내지 않게 하려는 것이다.
  - migration `restored_deletions`가 작은 표 하나를 더하고 검사 조건 하나를 느슨하게 바꾼다. 옛 판으로 되돌려도 동작하지만, 되돌린 동안 지운 내용은 기록되지 않는다.
- 업데이트 뒤 다른 조직을 초대해 둔 채널에서는 외부 공유 채널에서 막는 기능이 멈춘다(JeongJaeSoon/werft#4039). 초대가 거둬지면 길어야 5분 뒤 다음 확인에서 돌아온다. 그동안 취소된 나중에 다시 하기와, 세 번 건너뛰어 멈춘 둘러보기는 저절로 돌아오지 않으므로 사람이 다시 정하거나 켠다.
- api를 web, slack, 대화 worker보다 먼저 올린다.
  - 앞선 api는 새 web에 도구를 쓰지 않은 까닭과 올리지 못한 제안의 수를 주지 않는다.
  - migration이 나중에 다시 하기와 routine 회차의 까닭 값을 넓힌다. 앞선 api는 새 까닭(`channel_shared`, `sharing_unconfirmed`, `provider_refused`)이 든 다시 하기 목록과 routine 상세에 500을 낸다. 그런 행이 생긴 뒤에는 앞선 image로 되돌리지 않는다. 이미 되돌렸으면 api를 이 판으로 다시 올린다. 행은 고치지 않아도 된다.
  - 앞선 api는 새 worker가 보내는 작업 제안의 `changes`를 몰라 그 제안을 거절한다.
- 작업 제안 카드에 할 일과 "끝났다고 볼 때" 대신 권하는 글, 읽기만 하는 작업인지 바꾸는 작업인지, 어느 스레드에서 진행하는지가 나온다. 자세한 지시는 작업에만 전해지고 웹 콘솔에서 볼 수 있다. 이미 낸 제안의 카드는 고치지 않는다.
- Slack 장애로 올리지 못한 둘러보기 제안은 닫히고, 다음 회차가 같은 것을 다시 제안할 수 있다. 회차 기록에 그 수가 보인다.
- 둘러보기가 사람이 이미 시작한 대상을 다시 제안하지 않는다. 그 작업이 열려 있는 동안은 대상이 바뀌어도 내지 않고, 닫힌 뒤에는 시작한 뒤로 대상이 바뀌었을 때만 낸다. **시작**을 눌렀지만 작업이 열리지 못한 제안은 시작한 것으로 치지 않는다.
- **되돌리기 전에 차단을 확인한다.**(JeongJaeSoon/werft#4008) `v0.6.13`~`v0.6.15`로 되돌리면 `*.` 차단이 듣지 않고, `v0.6.12` 이하는 차단을 모른다.
- **이미 켜진 둘러보기도 올린 뒤 첫 회차부터 같은 규칙을 따른다. 따로 할 일은 없다**(JeongJaeSoon/werft#4002). 공유 채널에 켜 둔 둘러보기는 회차를 열지 않고 `place_unreachable`로 건너뛰며, 세 번 이어지면 멈춘다. migration `routine_sharing_unconfirmed`는 `routine_runs`의 까닭 CHECK를 넓히기만 하고 행은 쓰지 않는다. ALTER는 `lock_timeout` 30초 안에 잠금을 못 잡으면 실패한다. 그때는 migrate를 다시 돌린다.
  - `api`를 `slack`보다 먼저 올린다. 앞선 `api`는 까닭이 `sharing_unconfirmed`인 회차가 든 routine 상세에 500을 낸다. 같은 까닭으로, 그런 회차가 생긴 뒤에는 옛 이미지로 되돌리지 않는다. 이미 되돌려 routine 상세가 500을 내면 `api`를 이 판으로 다시 올린다. 행은 고치지 않아도 된다.
- **프로바이더가 모델 연결의 키나 모델을 거절하면 에이전트가 스스로 하는 모델 호출이 멈추고, 콘솔의 AI 모델 화면에 어느 연결이 언제부터 거절됐는지 보인다.**(JeongJaeSoon/werft#4011) 401이면 그 연결 전체, 403이면 그 모델만 멈춘다. 키를 새로 저장하거나 워크스페이스 어드민이 **다시 시도**를 누르거나 뒤에 시작한 호출을 프로바이더가 받아 주면 풀린다. 사람이 부른 호출은 막지 않는다. migration으로 표 `provider_refusals`와 `achievement_judgment_exchanges`의 칸 `connection_id`가 생기고, 새 env와 chart 값은 없다.
  - api를 web보다 먼저 올린다. 앞선 api에는 `POST /v1/installation/settings/connections/{id}/retry`와 연결의 `refusals`가 없어, 새 web이 앞선 api를 부르면 거절된 연결이 보이지 않는다.
  - api와 egress proxy를 함께 올린다. 앞선 proxy는 403의 까닭을 넘기지 않아, 그동안 모델 하나만 거절된 경우(403)에는 멈추지 않는다.
  - 앞선 api로 되돌리면 멈춤이 지켜지지 않는다. 앞선 api는 거절된 키로도 다시 부른다.
- 열린 제안 목록 API(`GET /v1/task-proposals`)의 `routine`에 제안을 낸 회차의 `run_id`가 더해진다.(JeongJaeSoon/werft#4011) api를 web보다 먼저 올린다.
- **연결 정보가 연결되지 않아 막히던 에이전트가 이제 시작됩니다.**(JeongJaeSoon/werft#3993) 에이전트의 "연결 정보"와 그 연결이 없어지기 때문이다. 게시한 적이 없는 에이전트와, 활성 판이 있어도 더 새 판이 이 이름 때문에 활성화되지 못했던 에이전트는 올린 뒤에 직접 게시해야 한다.
- **올리기 전에, 올리면 새로 부를 수 있게 되는 사람과 에이전트를 확인한다.** 지금 판의 sessions 데이터베이스에서 아래 조회를 돌린다. 읽기만 한다. `blocked_by`가 `not connected`인 줄은 연결하지 않은 이름 때문에, `caller limit`인 줄은 `credentials_deny` 때문에 막혀 있던 것이다. `channel`이 있는 줄은 그 Slack 채널에서 시작하는 사람에게 걸려 있던 제한이다. 다른 제한이 남아 있으면 올린 뒤에도 막힐 수 있다. 조회는 사람만 센다. 그 에이전트를 부르는 API 키, routine, Slack bot은 줄로 나오지 않고, 활성이 아닌 판에 고정된 채 도는 세션도 보지 않는다.
  ```sql
  WITH released AS (
    SELECT a.id AS agent_id, a.workspace_id, w.slug AS workspace, a.slug,
      a.managing_team_id, ref
    FROM agents a
    JOIN workspaces w ON w.id = a.workspace_id
    JOIN agent_releases r ON r.id = a.active_release_id
    JOIN agent_versions v ON v.id = r.version_id
    CROSS JOIN LATERAL jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(v.card->'capabilities'->'credential_refs') = 'array'
        THEN v.card->'capabilities'->'credential_refs' ELSE '[]'::jsonb END) AS ref
    WHERE a.status <> 'archived'
      AND ref IS DISTINCT FROM (SELECT credential_ref FROM retired_catalog_mcp
        WHERE name = v.card #>> '{capabilities,mcp,0,server}')
  ),
  live_teams AS (
    SELECT m.team_id, m.user_id
    FROM member_team_members m JOIN member_teams t ON t.id = m.team_id
    WHERE m.removed_at IS NULL AND t.archived_at IS NULL
  ),
  usable AS (
    SELECT DISTINCT d.agent_id, u.id AS user_id, u.email
    FROM released d
    JOIN memberships m ON m.workspace_id = d.workspace_id AND m.disabled_at IS NULL
    JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
    WHERE m.role = 'admin'
      OR NOT EXISTS (SELECT 1 FROM agent_usage s
        WHERE s.agent_id = d.agent_id AND s.scope <> 'workspace')
      OR EXISTS (SELECT 1 FROM live_teams t WHERE t.user_id = u.id
        AND (t.team_id = d.managing_team_id
          OR t.team_id IN (SELECT team_id FROM agent_usage_targets WHERE agent_id = d.agent_id)
          OR t.team_id IN (SELECT team_id FROM agent_admin_teams WHERE agent_id = d.agent_id)))
      OR EXISTS (SELECT 1 FROM agent_admins x
        WHERE x.agent_id = d.agent_id AND x.user_id = u.id)
  )
  SELECT d.workspace, d.slug AS agent, d.ref AS name,
    'not connected' AS blocked_by, p.email AS person, NULL AS channel
  FROM released d
  JOIN usable p ON p.agent_id = d.agent_id
  WHERE NOT EXISTS (SELECT 1 FROM credential_bindings b
    WHERE b.workspace_id = d.workspace_id AND b.target = 'agent'
      AND b.target_id = d.agent_id AND b.credential_ref = d.ref
      AND b.revoked_at IS NULL)
  UNION
  SELECT d.workspace, d.slug, d.ref, 'caller limit', p.email, l.channel_id
  FROM released d
  JOIN agent_caller_limits l
    ON l.agent_id = d.agent_id AND d.ref = ANY (l.credentials_deny)
  LEFT JOIN usable p ON p.agent_id = d.agent_id
    AND (l.target_kind = 'workspace' OR (l.target_kind = 'team' AND EXISTS (
      SELECT 1 FROM live_teams t WHERE t.user_id = p.user_id AND t.team_id = l.team_id)))
  WHERE p.user_id IS NOT NULL OR l.channel_id IS NOT NULL
  ORDER BY 1, 2, 3, 5;
  ```
- **없어지는 API를 쓰는 스크립트를 고친다.** `/v1/agents/{id}/credential-bindings`의 조회, 연결, 해제가 없어져 `404`가 된다. 에이전트 요약에서 `version.credential_refs`와 `bound_credential_refs`가 빠진다. 카드의 `capabilities.credential_refs`는 보내도 거절하지 않고 버린다. api를 web보다 먼저 올린다.
  - 옛 판과 새 판이 함께 도는 동안 에이전트 identity가 어떤 이름을 가져가면, 그 이름을 쓰던 에이전트의 연결이 풀려 옛 api에서는 그 에이전트의 새 세션이 막힐 수 있다.
  - DB의 테이블과 열은 지우지 않으므로 앞 판으로 되돌릴 수 있다. 되돌리기 전에 호출자 제한을 다시 저장했다면 그 규칙의 `credentials_deny`는 비어 있다.
- **할 일은 없다.**(JeongJaeSoon/werft#4051) Slack의 글자 수 한도를 넘는 긴 답에서도 끝의 "막힌 주소" 줄이 잘리지 않는다. migration은 없다.
- **할 일은 없다. Slack 작업 스레드에 새 줄이 올라온다.**(JeongJaeSoon/werft#4051) 콘솔이나 API(운영자 CLI의 닫기 포함)에서 작업을 일시 정지하거나 끝내거나 닫거나 지금 턴을 멈추면, 그리고 구성원을 꺼서 작업이 멈추면, 그 스레드에 한 번 알린다. 음소거한 스레드에도 올라온다. 누가 했는지의 이름은 회사 구성원만 있다고 확인된 스레드에서만 보인다. 스레드에서 멈춘 것과 채널 긴급 중지에는 이 줄이 붙지 않는다. migration은 없다.
- **응답 서버(대화 런타임)가 2분 이어서 없으면 부른 사람에게 바로 알린다.** 전에는 30분을 기다렸다. Slack 채널에서는 부른 사람에게만 보이고, 그 요청은 거기서 끝나 응답 서버가 돌아와도 답하지 않는다. 알림이 가지 않는 요청(참여 중인 스레드의 멘션 없는 답글 등)은 전처럼 30분을 기다린다. 그동안 조용히 듣기인 에이전트는 켜짐으로 올라가지 않는다. 런타임을 2분 넘게 내리는 작업은 그 사이 부른 사람이 이 안내를 받는다. 그 요청에 먼저 올린 대기 안내는 지운다.
- **응답 서버 화면이 생겼다.** 콘솔 워크스페이스 설정의 시스템 설정에 있는 "응답 서버"로 연다. 설치 설정 관리 권한이 있으면 연결된 응답 서버(대화 런타임)의 등록 방식과 처리 중인 턴을 보고, 연결을 끊거나 끊긴 것을 지운다. 운영 문서의 "대화 런타임"은 "응답 서버"로 바꿔 부른다. chart 값, CLI, API 이름은 그대로다.
- **응답 서버가 없어 답하지 못하는 에이전트를 워크스페이스 admin이 본다.** 2분 넘게 서버가 없으면(알리지 못하고 죽은 서버는 약 3분 20초 뒤) 관리의 현황·사용량 화면과 응답 서버 화면에 에이전트 이름과 몇 분째인지가 보인다.
- **할 일은 없다. Slack 안내 문구가 바뀐다.**(JeongJaeSoon/werft#4051) 작업 제안의 **시작**이 안 될 때 다시 눌러도 같은 경우에는 누른 사람에게 까닭과 할 일을 알린다. 읽지 못하는 에이전트 설정은 "모델 연결이 꺼졌다"와 다른 문구로 알린다. migration은 없다.
- **예산을 정하지 않은 에이전트는 올린 뒤 멈춥니다.** 모든 에이전트에 USD로 적는 월 예산이 생기고, 정하지 않으면 $0이다. $0인 에이전트는 웹, Slack, API 키, routine 가운데 무엇으로 불러도 모델을 부르지 않는다(JeongJaeSoon/werft#4015).
  - 올리기 전에 확인한다: 대상 릴리스의 control-host 이미지에서 `bun run apps/control-host/src/cli/agents-without-budget.ts`를 돌리면 멈출 에이전트의 이름, 관리자, 최근 30일 비용이 나온다. 읽기만 하므로 이전 릴리스가 도는 동안 돌린다. 명령 전체는 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose)에 있다.
  - 예산을 정한다: 워크스페이스 admin이 에이전트의 **설정** › **월 예산**에 금액을 적는다. 이전 릴리스에서 적은 금액은 그대로 이어진다. 올린 뒤에는 에이전트 목록의 **예산** 필터로 $0인 에이전트를 찾을 수 있고, 저장하면 바로 움직인다.
  - 월 토큰 예산은 없어졌다. 토큰 예산만 정한 에이전트도 $0으로 읽혀 멈춘다. `PUT /v1/agents/{id}/budget-limit`은 `tokens`와 `cost_usd: null`을 받지 않으며, 예산을 없애려면 `0`을 보낸다. 세션 토큰 한도는 그대로다.
  - `billing: none` 연결의 호출도 올린 뒤부터 모델 단가로 환산해 같은 예산에서 뺀다. 응답의 `usage.cost_usd`는 `billed`(청구된 비용)와 `converted`(환산한 비용)를 나눠 보여 준다. 단가가 없는 모델은 admin이 단가를 넣기 전까지 예산에서 빠지지 않는다.
  - API로 세션을 만들거나 이어 쓰는 자동화는 예산이 $0인 에이전트에서 409 `AGENT_NOT_RUNNABLE`(`details.reason_code: agent_budget_zero`)을 받는다.
  - 되돌리기: DB는 이전 릴리스에서도 읽힌다. 되돌리면 $0이거나 정하지 않은 예산은 이전 규칙으로 돌아간다. 특히 예산을 한 번도 정하지 않아 $0인 에이전트는 이전 릴리스에서 사람이 부르는 호출에 상한이 없으니, 되돌리기 전에 금액을 정한다. 청구 없는 모델에 단가를 넣었다면 그 설정 문서는 이전 릴리스에서 가져오기가 거절된다.
- **콘솔의 설정 메뉴가 조직 설정, 연결·도구, 시스템 설정 세 묶음으로 바뀌고, 설정이 아닌 화면은 제자리로 옮겨 갔다**(JeongJaeSoon/werft#3995). 권한과 API는 그대로이고 옛 주소는 새 자리로 넘어가므로 올릴 때 할 일은 없다. 되돌리면 옛 메뉴가 그대로 돌아온다.
  - 이름이 바뀐 화면은 실행 설정(이제 세션 규칙), 모델 프로바이더(이제 AI 모델), 외부 접속 주소(이제 외부 사이트 접속)다. 운영 안내서에 옛 이름을 적어 두었으면 고친다. 콘솔 검색은 옛 이름으로도 찾는다.
  - 감사 기록은 사이드바 "감사 기록"에, 성과 규칙은 성과에, 관리자 지정 필요는 에이전트 관리에, 오래된 세션 정리는 세션 관리에 있다. 언어·테마, 연동 계정, 로그인 수단, 로그인한 기기, 개인 API 키는 사용자 줄이 여는 "내 계정"에 모였다.
  - 구성원은 설정 메뉴와 "일반" 화면을 더는 보지 않는다. API로 읽는 값은 그대로다.
- **할 일은 없다. 음소거한 Slack 스레드에 올라오는 것이 달라진다.** "다시 시도하는 중", "늦어지고 있음" 같은 진행 안내는 올라가지 않고, 이미 올라간 안내는 음소거할 때 마치는 글로 고친다. 작업 세션이 붙은 스레드는 음소거해도 실패, 승인·질문 카드, 사람이 필요하다거나 승인할 수 있는 사람이 없다는 줄, 저장하지 못했거나 저장본에서 빠지거나 되돌려졌다는 줄, 세션 삭제 예정 안내가 올라온다. 요청한 사람에게만 보이는 거절 줄은 음소거해도 보인다. 숨긴 상태는 `!status`와 콘솔의 에이전트 **대화** 화면에서 본다.
- **올리는 동안 이전 판의 Slack 발송 프로세스가 남아 있으면** 그 프로세스는 음소거한 스레드의 진행 안내를 그대로 올리고, 마치는 글을 새 글로 올릴 수 있다. 전부 새 판이 되면 사라진다. 이전 판으로 되돌릴 때도 아직 나가지 않은 마치는 글이 새 글로 올라갈 수 있다. migration은 없다.
- **에이전트 지침이 대화 답과 대화 판단에도 쓰인다**(JeongJaeSoon/werft#3991). 지금까지는 작업 세션만 지침을 읽었으므로, 올린 뒤에는 채널 대화의 말투와 맡는 일이 지침대로 바뀐다. 올리기 전에 지침이 대화에도 맞는지 읽어 본다. migration, 새 env, chart 값은 없고 되돌릴 수 있다.
  - 작업을 열지 않아도 대화 상대가 지침의 내용을 대화에서 바로 들을 수 있다. 콘솔에서 지침을 볼 수 없는 사람, Werft 계정을 연결하지 않은 Slack 구성원, 외부 공유 채널의 바깥 사람도 포함될 수 있다. 이미 쓴 지침에 드러나면 안 되는 내용이 있는지 확인한다.
  - 대화 판단은 지침을 먼저 읽고 모두 4 KB까지만 읽는다. 지침이 4 KB를 넘으면 저장소 지침은 대화 판단에서 통째로 빠진다.
  - 120,000바이트(한글이나 일본어로 약 40,000자)를 넘는 지침은 대화 턴에 실리지 않는다(JeongJaeSoon/werft#4018). 저장할 때 `agents_md_past_conversation_turn` 경고가 나오고, 대화 턴이 지침 없이 시작하면 api 로그에 `Conversation turn started without its agent's instructions`가 남는다.
  - api와 worker는 어느 쪽을 먼저 올려도 된다. 옛 worker가 대화를 맡는 동안에는 지침이 바뀐 다음 턴에서 모델 세션이 새로 시작한다.
- 올린 뒤 `kubectl -n <worker namespace> logs job/<fullname>-isolation-check`에서 `node port` 줄을 읽는다. `WARNING`이면 문서의 [노드 포트 줄 읽기](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes/#node-ports)를 따른다.
- **워크스페이스 admin이 구성원의 개인 API 키를 하나씩 폐기할 수 있다.** 올릴 때 할 일은 없다.
  - **구성원** 화면의 행 메뉴 **개인 API 키**에서 연다. 까닭이 필수이고, 감사 기록과 키 주인의 "내 계정" 개인 API 키 구역에 남는다. 키 주인에게 알림은 보내지 않는다(JeongJaeSoon/werft#3979).
  - api를 web보다 먼저 올린다. 새 web이 옛 api를 부르면 이 화면은 열리지 않는다.
- **Google로 로그인한 사람의 사진을 API 서버가 받아 저장한다**(JeongJaeSoon/werft#4061). 사진을 보이려면 API 서버에서 `lh3`부터 `lh6`까지의 `.googleusercontent.com:443`으로 나갈 수 있어야 한다. 막혀 있어도 로그인은 전과 같고 사진만 비어 있다.
  - 사진은 PostgreSQL의 `user_photos`에 한 사람에 한 장(256 KiB까지) 남고 백업에도 들어간다. 그 Google 계정의 연결을 끊으면 지워진다.
  - API를 웹보다 먼저 올린다. 옛 API는 콘솔의 이름 바꾸기를 `400`으로 거절한다.
  - migration `user_photos`가 표 하나를 더한다. 옛 판으로 되돌려도 동작하지만, 옛 API는 연결을 끊을 때 사진을 지우지 않는다. 옛 API가 도는 동안 연결을 끊은 사람이 있으면 다시 올린 뒤 `DELETE FROM user_photos p USING login_methods m WHERE m.id = p.login_method_id AND m.deleted_at IS NOT NULL`을 한 번 실행한다.
- **올리기 전에 콘솔의 역할과 권한에서 현재 권한 문서를 내보내 둔다**(JeongJaeSoon/werft#3998). 이 변경에는 migration이 없고 이전 릴리스로 되돌릴 수 있다. 되돌리면 판정도 이전 릴리스의 것으로 돌아간다. 순서는 [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#권한-판정이-달라지는-릴리스)에 있다.
- **api를 worker 이미지보다 먼저 올린다**(JeongJaeSoon/werft#4005). 스킬 자동 검사가 `scripts/` 아래 Python 스크립트가 import하는 모듈 가운데 worker 이미지에 없는 것을 알린다. 승인은 막지 않는다. 이를 위해 새 이미지의 패키지 목록에 `python_modules` 칸이 생겼다.
  - 옛 api는 새 이미지의 목록을 `400`으로 거절한다. 세션은 그대로 돌고 목록만 저장되지 않는다. api를 올리면 다음 세션이 목록을 다시 보낸다.
  - 이 칸이 든 목록을 받기 전에는 모듈을 판정하지 않았다고 알린다. 파생 worker 이미지는 `scripts/image-packages.ts`로 `/app/IMAGE_PACKAGES.json`을 다시 만들어야 이 칸이 들어간다.
- **쉬었다 돌아온 세션이 남은 작업 디스크를 그대로 쓰는 동작이 기본으로 켜진다**(JeongJaeSoon/werft#4049). 디스크가 저장본과 같을 때만 그대로 쓰고, git이 무시하는 파일(`node_modules`, 빌드 캐시)이 남는다. 끄려면 설정의 세션 규칙에서 "남은 작업 디스크 그대로 쓰기"를 끈다. 끈 뒤의 claim부터 저장본에서 다시 세운다.
- **할 일은 없다.**(JeongJaeSoon/werft#4051) 지운 Slack 설치의 기록 삭제가 14영업일을 넘기면 현황의 "할 일"과 앱 연동 > Slack 화면에 워크스페이스 어드민용 안내가 설치마다 한 줄 보인다. migration은 없다.
- **`@werft-ai/ui`와 `@werft-ai/react`를 쓰는 앱에서 쓰기 단추가 두 번 누름을 한 번으로 받는다**(JeongJaeSoon/werft#4035). 폼 제출 단추, `DialogFooter`와 `FormActions` 안의 단추, `RowAction`, 승인·거절·답하기와 세션 조작 단추는 연속 클릭의 둘째부터와 누르고 있는 Enter의 반복을 버린다. 연달아 눌러야 하는 `RowAction`에는 `once={false}`를 준다. 설치와 migration에서 따로 할 일은 없다.
- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#3968). 새 화면이 새 API를 부른다.
- **전에 저장해 둔 줄 가운데 모델 연결과 `host:port`가 같은 것은 업데이트만으로 직접 부를 수 있게 된다.**(JeongJaeSoon/werft#3996) 지금까지 그런 줄은 있어도 열리지 않았다. 열고 싶지 않으면 업데이트 전에 지운다: 워크스페이스 설정의 "외부 사이트 접속" 화면(업데이트 전 판에서는 "외부 접속 주소")에서, 설정의 모델 연결에 적힌 주소와 `host:port`가 같은 줄을 찾아 **빼기**를 누른다. 업데이트 뒤에는 그런 줄에 "세션이 이 주소를 직접 부를 수 있습니다" 안내가 보인다.
- **Primary Owner가 로그인할 수 없게 되면 `admin set-primary-owner --email <주소>`를 실행한다.** 살아 있는 admin만 지정할 수 있다.
- **옛 api와 함께 돌거나 되돌린 동안에는 모든 admin이 로그인 방법과 세션 자동 정리 기간을 바꿀 수 있다.**
- **api를 web보다 먼저 올린다.** 옛 api와 새 web을 같이 쓰면 새 화면의 로그인 방법·자동 정리 버튼이 Primary Owner에게도 잠긴다.
- **업그레이드할 때 대화 런타임을 제어 영역보다 먼저 내리지 않는다.** 런타임은 지금 이미지로 계속 답하다가 마지막에 한 대씩 새 worker 이미지로 바뀐다. Kubernetes 설치는 런타임을 `--replicas=0`으로 내리는 단계와 `--set conversationRuntime.enabled=false`를 업그레이드 명령에서 뺀다. 런타임이 한 대면 바뀌는 동안 멘션·DM의 답이 늦어진다. (JeongJaeSoon/werft#4058)
- **단일 서버 설치에서 대화 런타임이 기본으로 켜진다.** `scripts/test-ops.sh upgrade`나 `start`를 하면 런타임이 새로 뜨고 컨테이너마다 메모리 `2560m`를 쓴다. 원하지 않으면 `upgrade <manifest> --no-conversation-runtime`으로 올린다(올린 뒤에는 `start --no-conversation-runtime`). 런타임 때문에 업그레이드가 멈췄으면 같은 manifest와 이 옵션으로 다시 돌린다. 고른 값은 설치 상태에 남는다. 이전에 표지 파일을 지워 끈 설치도 다시 켜지므로 같은 옵션으로 끈다. Claude worker 이미지가 없는 설치는 런타임만 빠지고 까닭 한 줄이 남는다.
- **Kubernetes 설치에서 대화 런타임이 기본으로 켜진다.** 값을 두지 않고 올리면 대화 런타임이 새로 뜨고, 런타임이 처음 물으면 대화 rollout의 첫 단계가 시작된다. 런타임은 메모리 `2560Mi`를 요청한다. Secret에 따로 넣을 값은 없고, `CONVERSATION_RUNTIME_TOKEN`은 선택 값이 되어 이미 둔 설치는 그대로 동작한다. 끄려면 `conversationRuntime.enabled=false`를 둔다. Claude worker 이미지가 없는 설치는 런타임만 빠지고 NOTES에 까닭이 남는다.
- **단일 서버 설치에서 `CONVERSATION_RUNTIME_REPLICAS`(기본 1)로 대화 런타임 컨테이너 수를 정할 수 있다.** 값을 두지 않으면 그대로다. 컨테이너마다 메모리 `2560m`를 쓴다. `scripts/test-ops.sh upgrade`는 api 등을 먼저 바꾼 뒤 런타임을 하나씩 멈추고 새로 띄운다.
- **Kubernetes 설치에서 `conversationRuntime.replicas`(기본 1)로 대화 런타임 개수를 정할 수 있다.** 값을 두지 않으면 개수는 그대로다. 업그레이드는 한 개씩 바꾸고, 정한 개수를 넘겨 띄우지 않는다(종료 중인 Pod는 개수에 세지 않는다). 2개 이상이면 zone과 노드에 흩고 노드를 비울 때 한 번에 하나만 내린다. Pod마다 메모리 `2560Mi`를 요청하므로 늘리기 전에 노드 여유를 본다.
- **단일 서버 설치에서 대화 런타임을 켤 수 있다.** `scripts/test-ops.sh deploy`나 `start`에 `--conversation-runtime`을 붙인다. 런타임은 메모리 `2560m`를 더 쓴다.
- **`infra/compose.conversation-runtime.yml`이 더는 기본 비밀 값을 넣지 않는다.** 런타임은 api에 등록해 제 값을 받는다. 그 기본값을 다른 도구에서 쓰고 있었다면 `CONVERSATION_RUNTIME_TOKEN`을 직접 정한다.
- **사용량의 탭이 비용, 지금 도는 것, 도구 활동, 에이전트 예산으로 바뀐다**(JeongJaeSoon/werft#4074). api를 web보다 먼저 올린다. web이 먼저 올라가면 api가 올라갈 때까지 "비용이 큰 세션"과 자리 시간 카드가 불러오지 못했다고 나온다. migration은 없고, 되돌릴 수 있다. 되돌릴 때는 web을 먼저 내린다.
  - 설치의 한도 표는 사용량에서 빠졌다. 설정의 한도에서 본다.
  - 에이전트 예산 탭과 자리 시간은 어드민만 본다.
- **대화 턴이 에이전트 지침을 120,000바이트(한글이나 일본어로 약 40,000자)까지 싣는다**(JeongJaeSoon/werft#4018). migration, 새 env, chart 값은 없고 되돌릴 수 있다.
  - 대화 턴의 모델 호출은 부를 때마다 지침 크기만큼 예산을 더 잡아 둔다. 지침이 긴 에이전트는 남은 예산이 적을 때 전보다 일찍 거절된다.
  - api와 worker는 어느 쪽을 먼저 올려도 된다. 옛 worker가 대화를 맡는 동안에는 약 32,000자(한글이나 일본어는 약 16,000자)까지만 싣고, 그보다 긴 지침은 전처럼 빠진다.
- **에이전트를 처음 게시한 사람에게 게시 완료 DM이 간다.** 그 에이전트의 Slack 앱이 보내며, 담당 팀, 부르는 법, 공지에 붙일 소개 문안이 들어 있다. 에이전트마다 한 번이고, 에이전트의 Slack 앱이 설치돼 있고 그 사람의 Slack 계정이 같은 Slack 워크스페이스로 연결돼 있을 때만 간다. 처음 게시하고 7일이 지난 에이전트에는 보내지 않으므로, 올릴 때 예전 에이전트의 게시자에게 DM이 한꺼번에 가지 않는다. 올릴 때 할 일은 없다. 되돌리려면 이 버전을 내리면 되고, 이미 간 DM은 그대로 남는다.
  - 올리면 migration `suggest_routine_mute`가 `slack_outbox`의 종류 검사와 채널 검사에 새 종류 `publish_dm`을 더한다(`lock_timeout` 30초, 다시 돌려도 된다, 행을 다시 쓰지 않는다). 앞 판은 이 종류를 집지 않고 보낸 행은 대기로 남는다.
- **관리 채널의 글이 하나로 합쳐진다.** 사람이 에이전트를 관리 채널에 초대해 소개 글이 올라가는 때, 게시 안내가 아직 올라가지 않았으면 소개 글이 게시 안내를 함께 싣고 안내 카드는 따로 올라가지 않는다. 관리 채널이 에이전트의 홈 채널이기도 하면 게시 안내 카드가 홈 채널 첫 인사를 대신한다. 이미 올라간 글은 고치지 않는다. 올릴 때 할 일은 없다.
  - 올리면 migration `suggest_routine_mute`가 `slack_apps`에 빈 칸으로 열 하나(`notice_outbox_key`)를 더한다(`lock_timeout` 30초, 다시 돌려도 된다, 행을 다시 쓰지 않는다). 앞 판은 이 열을 쓰지 않으므로, 앞 판이 도는 동안 합쳐 올라간 글의 안내가 앞 판에서 한 번 더 올라갈 수 있다.
- 없음.
- **쉬는 세션이 작업 공간을 놓기까지의 24시간을 이제 설정에서 바꾼다.** 설정 > 시스템 설정 > 세션 규칙의 "쉬는 세션의 작업 공간"(`workspace_detached_ttl_sec`)이다. 기본은 24시간 그대로라 올릴 때 할 일은 없고 migration도 없다. 이 값은 worker가 떠난 열린 세션 가운데 마지막 턴까지 checkpoint가 덮은 세션에만 닿는다. 0이면 다음 pass에 놓는다. 이 설정을 못 읽는 동안에는 멈춘·일시 정지한·쉬는 세션의 작업 공간을 하나도 놓지 않고 pass를 실패로 끝낸다. 앞선 판은 이 값을 읽지 않고 24시간으로 돈다. (JeongJaeSoon/werft#3963)
- **"내 계정"에 "로그인 수단" 구역이 생겨, 회사 로그인의 주소가 Werft 계정 주소와 다른 사람도 API 없이 직접 연결하고 해제한다.** 올릴 때 할 일은 없다(JeongJaeSoon/werft#3979).
  - 연결은 로그인한 지 10분 안에만 된다. 연결이 필요하다는 안내(`409 LOGIN_LINK_REQUIRED`)는 이제 이 구역을 가리킨다.
  - 비밀번호를 연결 해제하면 지워지고 본인이 다시 정할 수 없다.
- **올리기 전에 운영자 키로 돌던 자동화를 개인 키로 옮긴다**(JeongJaeSoon/werft#3958). 웹 콘솔의 **내 계정 › 개인 API 키**에서 개인 키를 만들어 바꿔 넣는다. 운영자 키는 올리면 401이 되며, 이전 판으로 되돌려도 살아나지 않는다.
  - `bun run keys`, `keys:k8s`, `scripts/local.sh key`, `scripts/test-ops.sh key`가 없어진다. 개발 서버의 첫 키는 `scripts/local.sh demo-key`로 받는다.
  - 서버에서 키 ID로 폐기하는 명령도 함께 없어진다. 개인 키는 만든 사람이, 에이전트 키는 admin이나 에이전트 관리자가 폐기하고, 필요하면 admin이 그 구성원을 비활성화한다.
- **다음 판부터 사용 범위 안 사람이 공개 채널 세션을 웹에서 봅니다. 좁히려면 지금 사용 범위를 정하세요**(JeongJaeSoon/werft#3958).
- **새 에이전트의 첫 하루 결과를 읽는 API가 생겼다**(JeongJaeSoon/werft#3967). `GET /v1/agents/shadow-day-results`이고 웹 로그인 세션만 받는다. 하루가 저절로 끝난 지 7일이 안 됐고 먼저 제안하기가 켜져 있는 에이전트 가운데, 먼저 제안하기를 끌 수 있는 사람(`binding.manage`)이 관리하는 것을 끝이 늦은 순으로 최대 3개 돌려준다. 하루 동안 읽은 글 수, 나서려던 글 수, 넘긴 글 수와 나서려던 글 둘의 Slack 링크이며 글 내용은 없다. 비공개 채널의 링크는 그 채널에 있는 사람에게만 보인다.
  - `agents`에 `shadow_day_started_at`, `shadow_day_ended_at` 두 열이 생긴다(migration `suggest_routine_mute`, NULL 허용, 기존 행은 채우지 않는다). 하루가 저절로 끝날 때부터 적히므로 이미 끝난 하루의 결과는 없다. 되돌리려면 두 열을 지운다.
  - api를 web보다 먼저 올린다. 새 web이 앞선 api에 이 주소를 부르면 404가 나고, 그때 카드는 그리지 않는다.
- **홈에 "하루 동안 조용히 들었습니다" 카드가 생겼다**(JeongJaeSoon/werft#3967). 위 결과를 에이전트마다 한 장씩(최대 3장) 시작하기 아래에 보이고, **켜지 않기**는 확인 없이 먼저 제안하기를 끈다. 결과가 없거나 읽기가 실패하면 카드는 없다.
- **먼저 제안하지 않는 채널의 소개 글은 인사와 부르는 법만 올린다**. 에이전트의 먼저 제안하기가 꺼져 있거나 채널 듣기가 '멘션에만'이면 소개 차례에 모델을 부르지 않고, 팀 예산이 없을 때와 같은 인사 한 줄과 부르는 법을 올린 뒤 그 채널의 소개를 `greeted`로 닫는다(할 일과 **시작** 단추는 없다). 소개 turn이 도는 사이 꺼졌으면 그 turn이 쓴 글 대신 인사가 올라간다. 이미 올라간 글은 그대로다. 새 에이전트는 이 인사로도 하루 듣기를 시작한다. 이 변경은 migration이 없다.
- **웹 콘솔의 에이전트 Slack 탭에서 대화 방식, "멘션했을 때만 반응", 채널마다 듣기가 사라지고 "먼저 제안하기" 한 줄이 그 자리를 맡는다**(JeongJaeSoon/werft#3967). 대화 방식은 이제 API(`POST /v1/agents/{id}/slack/notice/rollout`)와 운영자 CLI로만 바꾼다. 채널의 `listen`이 `off`인 채널은 채널 표에서 "사용 꺼짐"으로 보이고, 사람이 사용을 켜면 `mode: on`과 `listen: free`가 함께 저장된다. 채널 응답에 Slack이 다른 조직과 공유한다고 마지막으로 답했는지(`external_shared`)가 더해져, 그런 채널의 **부를 때만 답하는 채널** 줄에는 처음부터 **되돌리기**가 없다. 새 web은 `GET`·`PUT /v1/agents/{id}/slack/proactive`와 채널 응답의 `listen_changed`·`external_shared`를 부르므로 api를 web보다 먼저 올린다. 앞선 api에는 `external_shared`가 없어 단추가 보이고, 누르면 서버가 거절한 뒤 단추가 글로 바뀐다. migration은 없다.
- **Slack 작업 제안 글에 "이 채널에서는 부를 때만 답" 단추와 [되돌리기]가 생겼고, 채널 설정 응답에 `listen_changed`가 더해졌다**(JeongJaeSoon/werft#3967). DB 마이그레이션 `suggest_routine_mute`가 `surface_bindings`에 열 세 개를 더하므로 api를 web보다 먼저 올린다. 되돌리려면 이전 이미지로 내리면 되고, 더한 열은 남아도 이전 버전이 읽지 않는다.
- **에이전트의 "먼저 제안하기"를 켜고 끄는 API가 생겼다.** `GET`·`PUT /v1/agents/{id}/slack/proactive`(`PUT` 본문 `{"enabled": boolean}`)이고 웹 로그인 세션만 받는다. 읽기는 에이전트 설정을 읽는 사람, 바꾸기는 워크스페이스 admin과 그 에이전트의 관리자(`binding.manage`)가 한다. 끄면 제안만 멈추고 멘션·DM에는 그대로 답하며 판단하려고 잡아 둔 메시지는 버린다. 사람이 대화 방식을 `off`나 `shadow`로 골라 둔 에이전트를 켜면 같은 변경에서 대화 방식도 `on`으로 올라간다. 대화 런타임이 한 번도 보고한 적 없는 설치에서는 그 경우를 409 `conversation_runtime_missing`으로 거절한다. 바꿀 때마다 영수증 `set_agent_proactive`가 남는다. migration은 없다.
  - api를 web보다 먼저 올린다. 새 web이 앞선 api에 이 주소를 부르면 404가 난다.
- **콘솔에서 고른 채널과 홈 채널에도 소개 글이 한 번 올라간다.** 올린 뒤 콘솔에서 채널 설정을 처음 저장하거나 있던 채널을 홈 채널로 새로 고르면, 앱이 그 채널에 들어가고 에이전트가 게시된 뒤에 소개 글이 올라간다. 사람이 홈 채널에 직접 초대한 때도 같다. 홈 채널의 첫 인사는 소개 글이 대신하고, 소개 글이 올라가지 않고 끝나면 첫 인사가 올라간다. 올리기 전에 연결한 채널에는 올라가지 않으므로, 올릴 때 소개 글이 한꺼번에 올라가지 않는다. 올릴 때 할 일은 없다.
  - 올리면 migration `suggest_routine_mute`가 `channel_introductions`의 `inviter_slack_user_id`를 빈 칸 허용으로 바꾸고, 상태 검사와 대기 시각 검사에 새 상태 `awaiting_join`을 더한다(`lock_timeout` 30초, 다시 돌려도 된다, 행을 다시 쓰지 않는다, 채운 행 없음). 앞 판은 이 상태를 보지 않으므로, 앞 판이 도는 동안에는 새로 고른 채널의 소개 글이 올라가지 않고, 홈 채널의 첫 인사가 앞 판에서 올라갈 수 있다.
- **사람이 에이전트를 채널에 초대하면 소개 글이 Slack에 올라온다.** 글 하나에 인사와 할 일 1~3개가 있고, 할 일마다 **시작** 단추가 있다. 올릴 말이 없으면 아무것도 올리지 않는다. 에이전트에 자기 예산 한도가 없으면 모델을 부르지 않고 정해 둔 인사와 부르는 법 한 줄만 올린다. 소개 글이 올라가는 채널에는 듣기 안내가 따로 나가지 않고 같은 글 끝에 붙는다. 올릴 때 할 일은 없다. 되돌리려면 이 버전을 내리면 되고, 이미 올라간 글은 그대로 남는다.
  - 올리면 migration `suggest_routine_mute`가 `task_proposals` 유일성을 `(turn_id, seq)`로 넓히고(기존 행은 `seq` 0), `channel_introductions` 상태에 `greeted`를 더하고, `slack_outbox`가 소개 글 행에 turn이 없는 것(예산 없음 인사)을 받게 검사를 넓히고, `slack_outbox_settle_idx` 색인을 `channel_introduction` 종류까지 넣어 다시 만든다. 색인은 `CONCURRENTLY`로 만들어 쓰기를 막지 않는다.
  - 앞 판의 Slack 역할이 도는 동안에는, 앞 판이 집은 소개는 글 없이 닫히고, 새 판이 만든 소개 글을 앞 판이 올리면 **시작** 단추 없이 올라간다.
  - 소개 글에서 둘째 이후 **시작**은 새 세션을 열지 않고 이미 열린 세션에 그 할 일의 목표를 덧붙인다.
- **에이전트가 채널 글을 보고 제안을 준비할 때 PR의 바뀐 파일 목록과 patch도 읽는다**(JeongJaeSoon/werft#3967). 읽는 길과 조건은 이전과 같다: 에이전트가 묶인 사내 채널에서 스스로 도는 턴만, 에이전트 **GitHub** 탭에서 허용한 저장소만 읽기 전용 토큰으로 읽는다. env 파일·키·인증서처럼 보이는 경로의 patch와 그런 경로에서 이름을 바꾼 파일은 읽지 않고, patch의 비밀값 형태 줄은 모델에 주기 전에 가린다. CI job의 log도 읽는다(따로 고르지 않으면 실패한 job). 워크스페이스와 에이전트 둘 다 **workflow 파일 수정과 CI 결과 보기**가 켜져 있을 때만이고, log의 비밀값 형태 줄은 가린다. 서버에는 읽은 위치만 남는다. GitHub이 rate limit으로 거절하면 그 턴은 GitHub에 더 묻지 않는다. 올릴 때 할 일은 없다.
  - 올리면 migration `suggest_routine_mute`가 `conversation_turn_permits`에 빈 칸으로 열 하나(`repository_reads_closed_at`)를 더하고, `conversation_repository_read_tallies`의 도구 검사에 `read_pull_request_files`를 더한다(`lock_timeout` 30초, 다시 돌려도 된다, 행을 다시 쓰지 않는다). 앞 판은 이 열을 읽지 않고 아는 도구만 센다.
- **콘솔의 에이전트 상세에 "제안" 탭이 생겨, 그 에이전트가 먼저 제안한 열린 일을 보고 [시작]할 수 있다**(JeongJaeSoon/werft#3967). `GET /v1/task-proposals`에 선택 query `agent_id`가 생겨 한 에이전트의 제안만 낸다. migration, 새 env, chart 값은 없다.
  - api를 web보다 먼저 올린다. 앞선 api는 `agent_id`를 모르고 무시하므로, 새 web이 앞선 api를 부르면 한 에이전트의 탭에 다른 에이전트의 제안까지 보인다. 권한 밖의 제안이 보이지는 않는다.
- **세션 화면 활동 탭의 "기록"에 루틴 시작·지켜보기·리마인드 줄이 생긴다**(JeongJaeSoon/werft#4034). 루틴 시작, 지켜보기, 리마인드, 승인·질문 기다림, 턴 실패, 세션 마침은 종류 태그와 상태가 붙은 두 줄로 나오고 누르면 펼쳐진다. 날짜 묶음은 오늘·이번 주·달이다. 지운 루틴은 "삭제된 루틴"으로 적는다. 에이전트가 지켜보기를 다시 걸면 앞의 것은 걸린 것으로 세지 않는다. 세션의 다음 확인 시각과 새 작업자에게 알리는 "돌지 못한 지켜보기"가 새것만 말한다. migration과 새 설정은 없고, 할 일은 없다.
- **노드에 RuntimeClass의 handler가 없으면 업그레이드가 240초를 기다리지 않고 까닭을 말하며 실패한다.** helm 출력의 `FAIL     the handler of RuntimeClass` 줄을 보고 worker가 뜨는 노드에 그 runtime을 설치하거나 `worker.vm.runtimeClassName`을 고친 뒤 다시 올린다. (JeongJaeSoon/werft#4031)
- 업그레이드하는 계정은 이 Role을 만들 수 있어야 한다. worker namespace에서 Job 만들기·읽기·지우기, Pod와 이벤트 목록, Pod 로그 읽기 권한이 필요하다. (JeongJaeSoon/werft#4031)
- **종료 신호를 받은 worker가 도는 턴을 버리지 않고 다음 도구 앞에서 멈춰 저장한 뒤 다른 worker에서 이어 간다.** 노드 비우기, Pod 삭제, 예고를 신호로 바꾼 spot 회수 때 그 턴은 `interrupted`(`terminal_reason: worker_drained`)로 끝나고, 같은 주인의 새 `queued` 턴이 그 checkpoint부터 사람 없이 이어 간다. 세션 화면에는 "서버가 내려가 다른 서버에서 이어 감"으로, 세션 이벤트에는 `turn_worker_drained`로 보인다. 오래 돌던 세션은 자리를 양보한 세션처럼 돌아오는 세션으로 줄에 선다. 도구를 부르지 않는 턴, background task가 있는 턴, checkpoint를 남길 수 없는 턴은 전처럼 유예 안에 끝나지 않으면 `worker_gone`이 된다. 멈춘 뒤 저장이 두 번 다 실패하거나 엔진이 5초 안에 멈추지 못하면(저장소가 막힌 때 등) 이어 가는 턴을 만들지 않고 그 턴은 `worker_gone`이 된다. 원래 요청은 남고, 음소거한 Slack 작업 스레드에도 저장하지 못했다는 한 줄이 간다. spot 노드에 worker를 두는 법은 Kubernetes 업그레이드 문서의 "spot 노드에 worker 두기" 절에 있다. (JeongJaeSoon/werft#3974)
  - api를 worker보다 먼저 올린다. 이 값을 모르는 옛 api는 저장본이 있는 멈춘 턴을 평범한 `interrupted`로 받아 이어 가는 턴을 세우지 않는다(사람이 다시 보내야 한다). 저장본이 없으면 그 finalize를 거절하고 턴은 전처럼 끊긴 턴이 된다.
- **api를 web보다 먼저 올린다.** 옛 api에 새 web의 요청을 보내면 거절된다. Compose는 api를 egress proxy보다도 먼저 올린다. Kubernetes는 egress proxy를 먼저 올리고, api가 새 판이 될 때까지 API 연결의 가짜 키만 진짜 키로 바뀌지 않는다. egress proxy만 옛 버전이어도 연결 요청에는 키가 붙지 않고 나머지는 지금처럼 동작한다.
- **이전에 켠 에이전트 스위치는 쓰이지 않는다.** 워크스페이스 키를 저장한 연결은 모든 에이전트가 쓴다. 워크스페이스 연결에 에이전트 키를 저장해 뒀다면 그 에이전트의 연결로 다시 등록한다.
- **에이전트 Slack 앱에 홈 탭 안내가 생긴다. 이미 만든 앱은 API가 앱 manifest를 다시 보낸 뒤에야 홈 탭이 보인다.** 새 manifest는 `app_home_opened` 이벤트와 홈 탭을 켠다(새 bot scope 없음, 다시 설치할 필요 없음). API는 업그레이드 뒤 처음 시작할 때 이벤트 목록이 달라진 앱에 manifest를 저절로 다시 보낸다. 워크스페이스의 Slack 구성 토큰이 살아 있어야 하며, 그 전에는 홈 탭이 나타나지 않는다.
- **채널 듣기가 '모든 글'이 아닌 채널에서는 에이전트가 먼저 작업을 제안하지 않는다**. '멘션에만' 채널에서 에이전트가 참여한 스레드의 답글이나 이어가기(follow-up)로 깨어난 턴은 답하거나 조용히 있을 수만 있다. 이미 나간 턴이 제안을 결정해도 올릴 때 채널 듣기를 다시 보고, '모든 글'이 아니면 올리지 않고 턴에 까닭 `channel_mention_only`를 남긴다(웹 턴 상세에 보인다). migration `suggest_routine_mute`가 `conversation_turns`의 CHECK 하나를 넓힌다(`lock_timeout` 30초, 다시 돌려도 된다). 이 값을 남긴 턴이 있으면 옛 이미지로 되돌리지 않는다: 옛 API는 이 값을 모른다.
- **팀 상세의 "월 예산 한도" 구역이 없어졌다.** `GET · PUT /v1/teams/{team_id}/budget-limit`은 이 릴리스까지 답하지만 저장한 값은 아무것도 막지 않으며, 다음 릴리스에서 없어진다. 이 route를 부르는 자동화는 지운다. 예산은 에이전트마다 정한다(에이전트 › 설정 › 월 예산, `PUT /v1/agents/{id}/budget-limit`). 에이전트 예산 route는 로그인한 사람만 부를 수 있고 API 키로는 부를 수 없다(JeongJaeSoon/werft#4015).
- **게시한 에이전트에 `activate: false`나 `preview: true`를 보내면 이제 `400`(`agent_published`)으로 거절한다.** 게시한 에이전트는 저장한 설정을 바로 쓰고 다음 턴부터 따른다. 콘솔 API를 직접 부르는 도구가 이 둘을 보내면 빼고, web은 api와 같은 판으로 올린다. 앞선 판의 web은 지침 구역의 "초안으로 저장"에서만 이 거절을 받는다. 게시하기 전 에이전트는 그대로 저장만 하고 미리보기로 시험한다. migration이 없어 앞선 판으로 되돌릴 수 있다. (JeongJaeSoon/werft#3981)
- api와 slack 역할을 대화 worker보다 먼저 올린다(JeongJaeSoon/werft#3987). 새 worker만 볼 곳을 보내는데, 앞선 api는 그 결정을 거절하고, 앞선 api나 slack 역할이 새 초안을 받으면 볼 곳 없는 일반 정해진 시간 실행으로 만들거나 카드에 볼 곳을 적지 않는다. migration, 새 env, chart 값은 없다.
- api를 web보다 먼저 올린다(JeongJaeSoon/werft#3987). 새 web은 둘러보기 routine의 쪽에서 `GET /v1/task-proposals?routine_id=`를 부르는데, 앞선 api는 이 거르개를 몰라 다른 제안까지 낸다. `GET /v1/routines/{id}`의 회차에는 `proposals`(제안 수, 채널에 올라가지 못한 수 `unposted` 포함)가, 응답에는 `this_month`가 더해진다. migration, 새 env, chart 값은 없다.
- api를 web보다 먼저 올린다. 앞선 web은 멈춘 까닭 `ignored`의 문구가 없어 까닭 없이 보인다. 앞선 control-host로 되돌리기 전에 `paused_reason = 'ignored'`인 routine이 없는지 본다. 앞선 api의 응답 형식에는 `ignored`가 없으니, 있으면 먼저 웹 콘솔에서 다시 켠다.
- 앞선 api는 누른 시각(`pressed_at`)을 적지 않는다. 버전이 섞여 도는 동안 앞선 api가 받은 누름은 막혀서 시작되지 않으면 무시로 셀 수 있다.
- 새 이미지 전에 migration `look_around_posts_and_stops`를 적용한다(`lock_timeout` 30초). `task_proposals`에 칸 `importance`·`start_post_ts`·`start_post_claimed_at`·`target_state`·`target_checked_at`·`pressed_at`을, `routines`에 칸 `resumed_at`을 더한다. 모두 기본값 없이 비어 있어 행을 다시 쓰지 않는다. `slack_outbox`의 종류 CHECK에 `look_around_post`와 `look_around_proposal`을, 거둔 까닭 CHECK에 `target_gone`과 `target_closed`를, routine 상태 CHECK에 `paused_reason = 'ignored'`(둘러보기 routine만)를 넣는다. Slack outbox의 카드 다시 그리기 색인 `slack_outbox_settle_idx`는 CONCURRENTLY로 다시 만든다. 새 env와 chart 값은 없다.
- **Slack 스레드에서 `@에이전트 !mute`를 쓰면 에이전트가 그 스레드에 글을 올리지 않고, `!unmute`나 사람의 요청 멘션이 다시 답하게 한다.**(JeongJaeSoon/werft#3967) 조용히 둔 스레드에는 먼저 제안하는 작업 카드와 정해진 시간 실행 초안 카드도 올라가지 않는다. `conversation_topics`에 nullable 열 하나를 더하는 migration이 있고, 올릴 때 따로 할 일은 없다. 음소거 때문에 카드를 올리지 않은 턴(까닭 `muted`)이 있으면 옛 이미지로 되돌리지 않는다: 옛 `api`는 이 값을 모른다. 그런 턴이 없으면 되돌릴 수 있다.
- **api를 worker 이미지보다 먼저 올린다**(JeongJaeSoon/werft#4005). 자동 모드(`auto`)가 막은 호출의 승인 요청도 답이 없으면 기본 5분 뒤 세션을 일시 정지하고 worker를 놓는다. 지금까지는 요청이 만료될 때까지(기본 30분) worker를 잡고 있었다. 허용하면 이어 하는 턴에서 에이전트가 같은 호출을 다시 할 때 한 번만 실행된다.
  - API 키나 루틴처럼 사람이 시키지 않은 턴은 5분을 기다리지 않고 바로 일시 정지한다. 지금까지는 30분 뒤 거절로 이어 갔지만, 이제는 답이나 사람의 메시지가 올 때까지 멈춰 있다.
  - api와 worker 이미지가 둘 다 새 판일 때만 켜진다. 한쪽만 새 판이면 전과 같다.
  - api나 worker를 이전 판으로 내리기 전에, 이렇게 일시 정지된 세션의 승인 요청에 먼저 답하고 이어 하는 턴이 끝나기를 기다린다. 둘 가운데 하나만 옛 판이어도 허용도 거절도 쓰이지 않고 자동 모드가 같은 호출을 새로 판정한다. **막으면 승인 요청이 한 번 더 뜨고, 통과시키면 묻지 않고 실행된다.**
- **할 일은 없다.**(JeongJaeSoon/werft#4051) 한 Slack 채널에서 같은 초에 올라온 글은 Slack이 어느 것을 먼저 보내든 쓴 순서대로 처리한다. migration은 없다.
- **Slack 채널에 올라온 정해진 시간 실행 초안 카드의 [시작]을 누르면, 누른 사람의 routine으로 켜지고 카드는 켠 사람을 적은 꼴로 바뀐다.** 누른 사람은 그 채널에서 에이전트에게 일을 맡길 때와 같은 판정을 받는다. 권한이 없으면 누른 사람에게만 그렇게 알리고 아무것도 켜지지 않는다. 두 번 눌러도 routine은 하나다. 제안은 작업 제안과 같이 설치 설정 `task_proposal_open_sec`만큼 열려 있다. 그 시간이 지난 [시작]은 아무것도 켜지 않으며, reconciler가 작업 제안을 닫는 같은 pass에서 닫고 카드에서 [시작]을 지운다. migration `suggest_routine_mute`는 `slack_outbox_settle_idx`를 `routine_proposal` kind까지 넓혀 `CONCURRENTLY`로 다시 만든다. 행은 쓰지 않는다.
  - 다시 만들기가 중간에 끊기면 그 index가 INVALID로 남을 수 있다. migrate를 다시 돌리면 지우고 새로 만든다.
- **Slack 채널에서 에이전트를 멘션해 정해진 시간 실행을 청하면, 에이전트가 이름·할 일·일정·시간대를 읽어 초안 카드를 그 스레드에 [시작]과 함께 올린다.** 카드는 아직 아무것도 켜지 않는다. 대화 runtime이 새 결정 도구 `propose_routine`을 안다고 알려야 받으므로, 앞선 worker 이미지의 대화 runtime은 이 도구를 받지 않고 지금처럼 돈다. 시간대를 모르거나 일정을 읽지 못하면 서버가 `bad_schedule`로 돌려보내고 모델이 같은 턴에서 사람에게 되묻는다. DM과 웹 입력, 콘솔의 시험 턴에서는 쓰지 않는다. migration `suggest_routine_mute`가 `routine_proposals` 표를 만들고, `conversation_turns`에 빈 열 `routine_draft`와 CHECK 하나를 더하며, `conversation_turns`의 결정·효과 CHECK와 `slack_outbox`의 kind CHECK 둘을 넓힌다. 행은 쓰지 않는다.
  - `propose_routine`을 결정한 턴이 있으면 옛 이미지로 되돌리지 않는다. 옛 `api`는 그 턴이 든 대화 턴 목록과 상세에 500을 낸다. 올리는 동안에도 옛 `api`가 답하면 이 목록이 잠시 실패할 수 있다.
  - 앞선 이미지로 되돌리려면 보내지 않은 `routine_proposal` outbox 행도 없어야 한다. 앞선 sender는 이 kind를 모른다.
  - ALTER는 `lock_timeout` 30초 안에 잠금을 못 잡으면 실패한다. 그때는 migrate를 다시 돌린다. 모든 문은 다시 돌려도 된다.
- **복원할 때 원본 checkpoint bucket을 읽을 수 있어야 한다**(JeongJaeSoon/werft#4029). `scripts/restore.sh`와 `restore-drill`이 원본 bucket에서 백업 뒤의 기록을 복사하고, 읽지 못하면 시작하기 전에 멈춘다. 원본을 잃었을 때만 `--allow-missing-deletions`를 붙인다. 이때는 백업 뒤에 지운 기억이 되살아날 수 있다.
  - `deletions/`에는 만료 규칙을 두지 않는다. 꼭 둬야 하면 가장 오래 남기는 백업보다 길게 둔다.
  - API는 checkpoint가 하나도 없어도 시작할 때 bucket의 목록을 읽는다. 목록 권한이 없으면 시작하지 못한다. 기억을 지울 때 object store가 기록을 거절하면 `503`(`deletion_record_not_written`)으로 답하고 아무것도 지우지 않는다. 4초 안에 답이 없으면 `503`(`deletion_record_unconfirmed`)으로 답한다. 이때는 내용이 남아 있다가 API가 다음에 시작할 때 지워질 수 있다.
  - 이 판보다 앞선 release의 checkout으로 옛 백업을 복원했으면, API를 띄우기 전에 원본의 삭제 기록을 새 저장소로 복사한다. 앞선 release의 `restore.sh`는 `deletions/`를 복사하지 않는다. 새 release의 checkout에서, bucket마다 `S3_BUCKET`과 `AWS_*`를 주고 `bun run scripts/lib/object-store-cli.ts download <빈 디렉터리> deletions/`와 `bun run scripts/lib/object-store-cli.ts upload <같은 디렉터리>`를 차례로 실행한다. 자세한 명령은 문서의 "백업 뒤에 지운 내용"에 있다.
  - `CHECKPOINT_OBJECT_STORE=disabled`이면 전처럼 지우고, API가 시작할 때마다 기록이 남지 않는다는 경고를 남긴다.
  - migration `memory_deletion_records`가 작은 표 하나를 더하고 검사 조건 하나를 느슨하게 바꾼다. 옛 판으로 되돌려도 동작하지만, 되돌린 동안 지운 기억은 기록되지 않는다.

## v0.6.16

- **깨지는 업그레이드 안내: `v0.6.14` 이하에서 바로 올리면 `v0.6.15`를 거친다.** `v0.6.15`의 migrate가 LiteLLM 단가 스냅샷을 운영자 단가로 옮겨 적고, 이 판은 스냅샷을 지운다. `v0.6.15`를 거치지 않으면 migrate가 schema를 건드리기 전에 `Upgrade to v0.6.15 first`로 멈춘다(JeongJaeSoon/werft#3864).
- **운영자가 할 일: 은퇴한 사용자 변수 값은 올리기 전에 옮겨 적어야 한다. 이 판의 migration `0658`이 남은 값을 지우고, 되돌려도 지운 값은 돌아오지 않는다**(JeongJaeSoon/werft#3777).
- 이 판의 대화 런타임은 기본으로 꺼져 있다(Helm `conversationRuntime.enabled: false`). 기본 켜기는 아직 병합 전이다.
- 이 판은 워크스페이스 권한 정책(#3924), 웹 검색 워크스페이스 스위치와 도메인 목록(#3951), 저장소 설정 파일 `.werft/config.yaml` 읽기(#3951), 대화 런타임 등록(#3889, #3890), 바깥 통신 기본값 변경(#3865)을 싣는다. migration은 29개다(0637, 0650, 0654, 0656, 0658, 0660–0683).

### 보안

- **워크스페이스에서 역할과 권한 그룹을 만들고 팀과 구성원별로 할당할 수 있다**([JeongJaeSoon/werft#3924](https://github.com/JeongJaeSoon/werft/pull/3924)). 할당 전에는 기존 권한을 유지한다. 감사 목록 열람, 에이전트 생성, 세션 입력과 제어에 예외를 둘 수 있다. 명시적 거부가 허용보다 우선하며 입력 권한을 잃으면 해당 요청자의 실행이 중단될 수 있다. 주 소유자 보호와 비공개 세션의 공유 조건은 유지한다.
- **허용 주소 추가와 허용 요청 승인에서 `methods`를 빼거나 null로 보내면 읽기 전용(GET, HEAD, OPTIONS)으로 연다**(JeongJaeSoon/werft#3865). 모든 메서드를 열려면 일곱 메서드를 모두 적는다. 콘솔의 **전체 메서드**는 이렇게 보낸다. 이미 저장된 메서드 없는 줄은 그대로 모든 메서드이고 migration은 없다. API로 메서드 없이 줄을 넣던 스크립트는 일곱 메서드를 적도록 고친다. 그렇지 않으면 POST 등이 막히고, 데이터베이스처럼 HTTPS가 아닌 포트는 풀어 볼 수 없어 막힌다.
- **공개 패키지 레지스트리, GitHub Packages, object store 주소를 허용 주소에 저장할 수 있다**(JeongJaeSoon/werft#3865). 400 `credential_route_host` 대신 저장되고 응답과 콘솔에 "이미 열려 있음" 안내(`notice: "credential_route"`)가 붙는다. 그 주소로 가는 요청은 줄이 있어도 지금처럼 전용 길을 따르고, forward 포트는 그 주소를 그대로 거절한다. 올릴 때 할 일은 없고, 되돌리면 저장된 줄은 남지만 아무 일도 하지 않는다.
- **워크스페이스 admin이 웹 검색 결과의 도메인을 허용 목록이나 차단 목록으로 좁힐 수 있다.**(JeongJaeSoon/werft#3875) egress proxy가 모델 요청의 web search 도구에 `allowed_domains`(모델이 고른 것과의 교집합, 없으면 목록 전체) 또는 `blocked_domains`(모델이 고른 것에 더함)를 넣는다. 검색어가 밖으로 나가는 것은 막지 않으며 허용 주소·공개 웹 읽기와 따로다. 최대 100개, 바꾼 전과 후가 receipt `set_web_search`에 남는다. 목록이 없으면 요청을 바꾸지 않는다.
- **워크스페이스 admin이 웹 검색(WebSearch)을 워크스페이스 단위로 켜고 끄고, 에이전트 하나만 끌 수 있다.**(JeongJaeSoon/werft#3875) 새 워크스페이스는 꺼진 채 만들어진다. 이 판으로 올릴 때 이미 있는 워크스페이스는 migration이 켬으로 적어 동작이 그대로다. 에이전트는 권한 탭에서 끄며, 끄는 사람은 워크스페이스 admin뿐이다. 꺼진 세션에는 WebSearch 도구가 보이지 않고, 이미 돌던 세션은 egress proxy가 web search 도구가 든 모델 요청을 `403`으로 거절하며 막힌 주소에 까닭 `web_search_off`로 한 줄 남긴다(요청 본문은 남기지 않는다). 바꿀 때마다 receipt `set_web_search`·`set_agent_web_search`가 남는다.
  - 새 경로: `POST /v1/workspaces/{id}/web-search`, `GET`·`PUT /v1/agents/{id}/web-search`. 워크스페이스 설정 응답에 `web_search`, `web_search_domains` 칸이 더해진다.
  - migration `web_search`가 `agents.web_search_off` 열을 더하고, 이미 있는 워크스페이스 설정에 `web_search: true`를 적고, `egress_denials`의 까닭 CHECK에 `web_search_off`를 더한다.
- **허용 주소에 맨 왼쪽 `*.` 와일드카드를 넣을 수 있다**(JeongJaeSoon/werft#3865). `*.example.com`은 그 아래의 모든 이름을 깊이와 상관없이 열고 `example.com` 자신은 열지 않는다. `*` 하나, `*.com`, 중간·오른쪽·이름 안의 `*`는 400 `host_invalid`다. 와일드카드 줄은 공개 주소 줄이며 egress proxy가 요청마다 이름을 풀어 사설 답을 거절한다. 접속 기록의 새 칸 `allowed_by`에 그 줄이 남는다. migration 0674가 `egress_bundle_entries` CHECK를 고치고 `egress_accesses.allowed_by`를 더하므로 api를 먼저 올린다. 옛 판으로 되돌리면 와일드카드 줄은 남지만 아무 이름도 열지 않는다(옛 판은 정확한 이름만 찾는다).
- **Kubernetes의 격리 확인 Job이 클라우드 메타데이터 주소 `169.254.169.254`도 시험한다.**(JeongJaeSoon/werft#3853) AWS IMDS의 `PUT /latest/api/token`에 응답이 오거나 `GET /latest/meta-data/`가 2xx이고 api와 DNS에는 닿지 않으면, 판정은 새 값 `imds_open`이고 로그가 노드 IMDS 설정이 빠졌다고 적는다. 판정은 설치·업그레이드를 막지 않는다. 통과가 노드 설정을 증명하지는 않으며, 판정 기준은 AWS IMDS의 것이라 다른 클라우드에서의 통과는 그 메타데이터에 대해 아무것도 말해 주지 않는다.
- **구성원을 끄면 그 사람이 요청한 turn이 멈춘다.** 줄 서 있던 것은 취소되고 돌던 것은 중단된다. 다른 사람이 요청한 turn은 그대로 돈다.
- **얼린 세션은 승인 답과 재개도 거절한다.** (`409 TAKEOVER_REQUIRED`)
- **감사 열람(`POST /v1/sessions/{id}/audit-read`)은 workspace의 Primary Owner만 할 수 있다**(JeongJaeSoon/werft#3863). 다른 admin은 `403`이고 판정 기록에 남는다. Primary Owner는 비활성화, 정지, member로 내리기가 거절된다.
  - 올리는 동안 옛 api가 남아 있으면 그 api에서는 다른 admin도 감사 열람을 할 수 있고, Primary Owner를 비활성화하는 요청은 DB가 거절한다.
- **"보안 수준"의 이름이 "실행 격리 수준"이 되었다.** 단계는 가벼움 · 컨테이너, 표준 · gVisor, 전용 VM · Kata다. 세션의 알림 줄, 에이전트 관리자의 Slack DM, 문서가 새 이름을 쓴다. 동작, API 값(`reduced`·`standard`·`highest`), 저장 값은 그대로다.
- **routine, 지켜보는 일, 채널 첫 소개를 열지 정할 때 담당 팀 예산 대신 에이전트 예산을 봅니다**(JeongJaeSoon/werft#3825). 에이전트 예산이 없으면 팀 예산이 있어도 열지 않습니다.
- **팀의 월 예산 한도 화면은 더는 그 한도가 에이전트의 일을 멈춘다고 말하지 않습니다**(JeongJaeSoon/werft#3825). "80%에 이르러 멈췄습니다" 표시를 없앴고, 스스로 하는 일은 각 에이전트의 월 예산을 본다고 적습니다.
- **Werft 작업자에서는 Claude Code mod를 쓸 수 없다**. 작업자 이미지에 관리 정책 파일(`/etc/claude-code/managed-settings.json`)이 들어 있어 조직이 관리하는 mod만 허용하고, Werft는 그런 mod를 두지 않는다. 그전에는 세션이 셸로 써 둔 mod가 그 세션을 다시 열 때 켜져 도구 판정과 사람 승인을 건너뛸 수 있었다. 작업자 이미지에서 파생한 이미지를 쓰면 `/etc/claude-code`를 바꾸거나 지우지 않는다. (JeongJaeSoon/werft#3827)
- **에이전트 설정을 바꾼 receipt를 개인 API 키로 읽으면 `403 FORBIDDEN`(`reason_code: role`)입니다**(JeongJaeSoon/werft#3819). 만든 사람이 그 에이전트 설정을 볼 수 있어도 같습니다. 웹 콘솔에 로그인해 읽습니다. 다른 receipt는 그대로 키로 읽습니다.
- 사람이 시작한 세션에서 다른 사람이 한 말과 그 뒤 에이전트가 이어 가는 턴의 GitHub 쓰기는, 세션을 시작한 사람이 아니라 그 사람의 이름으로 `call_mcp`·`request_push` receipt, push 요청 `requested_by`, 감사 기록에 남는다. 권한 판정과 GitHub 연결 요구는 바뀌지 않는다. 이 이름은 이미 기록된 행에는 소급하지 않는다.
- **남아 있던 사용자 변수 값을 지운다**(JeongJaeSoon/werft#3777). 등록한 변수와 grant의 행은 migration이 지우고, 닫히지 않은 세션에 복사된 값은 reconciler가 30일을 기다리지 않고 지운다. 영수증과 감사 기록은 남는다. DB 백업 안의 사본은 이 판으로 지워지지 않는다.
- **API 키로 `GET /v1/sessions/{id}/share`(세션 공유 범위), `GET /v1/connections`(모델 연결 목록), `GET /v1/agents`(에이전트 키의 자기 에이전트 찾기)를 부르면 `403 FORBIDDEN`(`reason_code: web_session_required`)입니다**(JeongJaeSoon/werft#3783). 웹 로그인 화면은 그대로입니다. 에이전트 키는 `GET /v1/usable-agents`로 자기 에이전트를 찾습니다.
  - 에이전트 키로 `GET /v1/sessions`를 부르면 거절 이유가 `agent_ceiling`에서 `web_session_required`로 바뀝니다. 개인 키와 운영자 키는 그대로 부를 수 있습니다.
- **SDK에서 `sessions.share`와 `connections.list`가 빠졌습니다. 공개 SDK의 깨지는 변경입니다**(JeongJaeSoon/werft#3783). 이 메서드를 부르던 코드는 지웁니다.
- **비공개 채널이 공개로 바뀌면 그 채널에 Werft가 한 줄 알린다**. 그 채널의 세션 몇 개를 더 넓게 볼 수 있게 됐는지 적는다. 누가 볼 수 있는지의 판정은 바뀌지 않는다.
- slack role이 세션이 있는 Slack 채널이 공개인지 비공개인지 정해진 시각마다 다시 확인해 세션을 채널에 맞춥니다. 놓친 전환도 여기서 맞춰집니다. 설치 설정 두 개가 늘었습니다: `slack_channel_kind_check_utc_minute`(기본 `240`, 04:00 UTC), `slack_channel_kind_check_interval_hours`(기본 `24`).
- 채널 종류 확인은 채널마다 마지막으로 확인한 시각을 새 표 `slack_channel_kind_checks`에 남깁니다. 채널이 한 차례에 닿는 수보다 많아도 가장 오래 확인하지 않은 채널부터 돌아 모두에 닿습니다. 마이그레이션 `0662`가 표를 만듭니다.
- **놓친 Slack 채널 공개·비공개 전환은 이제 새 메시지 때 세션까지 맞춘다.**(JeongJaeSoon/werft#3788) 비공개가 된 채널은 세션이 바로 채널을 따르고 연결이 승인을 기다리며, 공개가 된 채널에 온 메시지는 거절되지 않고 처리되고 세션이 워크스페이스로 넓어진다("나만 보기" 세션은 그대로).
- **에이전트 지침(`agents_md`)에 비밀처럼 보이는 줄이 있으면 저장은 하되, 저장 응답이 그 줄 번호만 알리고 콘솔이 "비밀은 연결 설정에 넣으세요"라고 경고한다**(JeongJaeSoon/werft#3849). `POST /v1/agents`와 `PATCH /v1/agents/{id}`의 응답 `warnings`에 `agents_md_secret_lines`가 들고, 같은 이름의 새 선택 칸에 줄 번호(1부터, 처음 20개까지)가 실린다. 경고에는 줄 번호만 싣고 줄 내용은 싣지 않는다(응답의 `versions[].card.agents_md`에는 저장한 지침이 그대로 있다). 판정은 로그와 세션 이벤트의 가림 규칙과 같다. 새 web이 옛 api와 섞이면 이 경고만 보이지 않는다.
  - 에이전트 상세 설정 탭에 에이전트 지침 구역이 생겼다(주소 `?tab=instructions`). 글의 바이트 수와 저장할 수 있는 바이트 수를 보이고(워크스페이스 member는 요청 본문 64 KiB에 맞춘다), release 비교의 바뀐 것 창에 지침의 앞뒤 줄 차이가 나온다.
- **release를 만들 때 읽은 지침 파일(`AGENTS.md`·`CLAUDE.md`)에 비밀처럼 보이는 줄이 있으면, 변경 이력에 파일 이름과 줄 번호만 경고로 보인다. 경고에는 줄 번호만 남고, release와 세션은 막지 않는다. 다만 대화 판단용으로 저장하는 앞 4 KB에는 파일 원문이 그대로 들어가므로, 비밀은 파일에서 빼고 연결 설정에 넣는다.** 판정은 로그와 세션 이벤트가 쓰는 가림 규칙을 그대로 쓴다. 릴리스 응답의 `instructions_snapshot`(`kind: "text"`)에 선택 칸 `secret_lines`(줄 번호, 처음 20개까지)가 더해진다. 옛 release에는 없고 경고도 없다. 새 web이 옛 api와 섞이면 경고만 보이지 않는다.
- **설치가 worker의 가장 낮은 실행 격리 수준을 정한다.**(JeongJaeSoon/werft#3884) Helm `worker.lowestIsolation`, Docker Compose `EXECUTION_WORKER_LOWEST_ISOLATION`이고 기본 `reduced`라 올리기만 해서는 바뀌는 것이 없다. 이보다 낮은 에이전트의 세션은 이 수준으로 뜨고, 이 수준의 runtime이 설치에 없어 더 약한 runtime으로만 뜰 수 있는 세션은 worker를 띄우지 않고 줄에서 기다린다. 이보다 낮은 수준으로 바꾸는 요청은 `400` `isolation_level_below_lowest`로 거절한다. 대화 런타임 Pod는 바닥이 `highest`여도 표준 runtime으로 돈다.
- **대화 런타임 Pod가 이제 `worker.runtimeClassName`의 표준 runtime(gVisor)으로 뜬다.** 이전에는 노드의 기본 runtime으로 떴다. `worker.vm.runtimeClassName`(최고 수준)은 이 Pod에 싣지 않고, 값을 비운 설치는 지금과 같다. Compose는 바뀌지 않는다(JeongJaeSoon/werft#3791).
- **worker가 어떻게 떴는지 지워지지 않는 기록이 남는다**(JeongJaeSoon/werft#3862). 실행 격리 수준, 이미지 digest, 작업 폴더가 온 곳, 실린 스킬과 MCP 서버 이름을 워크스페이스 관리자와 그 에이전트의 관리자가 세션 화면의 상세 탭이나 `GET /v1/sessions/{id}/launch-records`에서 읽는다. 감사 기록 내보내기에는 RuntimeClass 이름까지 담긴 `launch_plans` 줄이 더해진다.
- **에이전트의 실행 격리 수준이 이제 worker가 도는 runtime을 실제로 정한다**(JeongJaeSoon/werft#3742). scheduler가 줄에 선 세션마다 worker를 띄우기 전에 수준을 정해 `launch_plans`에 적고, 그 계획의 runtime으로 띄운다. 지금까지는 모든 worker가 표준으로 떴다. 수준은 K3부터 고를 수 있었으므로, 이 판부터 그 값이 닿는다.
  - "낮춤" 에이전트의 새 worker는 노드의 기본 runtime으로 뜬다(보통 컨테이너). 지금까지의 표준보다 약하다.
  - "표준"인데 설치에 표준 runtime 값(`worker.runtimeClassName`)이 없으면 노드의 기본 runtime으로 뜬다. Docker Compose 설치도 같다. 표준 runtime이 따로 없으니 기본 runtime으로 계획하고 계획 줄에 `standard_unavailable`을 적는다. worker가 도는 곳은 전과 같다(데몬의 기본 runtime).
  - "최고" 에이전트의 세션은 설치에 최고 runtime 값(`worker.vm.runtimeClassName`)이 없을 때, 표준 runtime 값(`worker.runtimeClassName`)에 gVisor가 있으면 표준 runtime으로 뜬다. 에이전트의 수준은 "최고"로 남고, 계획 줄에 `highest_unavailable`이 적히며, 세션 화면에 한 줄이 남고, 그 에이전트의 관리자에게 Slack DM이 간다(에이전트 앱이 설치된 Slack 팀에 계정을 이은 관리자만. 앱이나 연결이 없으면 DM은 없다). 두 값이 모두 없으면 worker를 띄우지 않고 줄에 남는다. 이 세션은 기다리는 세션으로 세지 않으므로 뒤에 선 세션을 막지 않고, turn 끝의 slot 반환도 이 세션 때문에 일어나지 않는다. 값이 채워지면 다음 pass에 뜬다.
  - 이미 떠 있는 worker는 끝날 때까지 그대로다. 수준을 바꾸면 그 세션의 다음 worker부터 닿는다.
- **워크스페이스 관리자가 콘솔 로그인 세션으로 API 연결(주소, 붙이는 자리, 가짜 값 꼴)을 등록하고, 워크스페이스 단위와 에이전트 단위 키를 저장하고, 에이전트마다 켜고 끌 수 있다.**(JeongJaeSoon/werft#3887) 새 권한 동작 `api_connection.manage`는 워크스페이스 관리자만 허용한다. 에이전트 관리자, 멤버, API 키는 거절한다. 이 연결로 요청이 나가며 가짜 값이 진짜 값으로 바뀌는 동작은 아직 없다. 올릴 때 운영자가 할 일은 없다.
  - 새 `POST /v1/workspace/api-connections`, `PUT /v1/workspace/api-connections/{id}/key`, `PUT /v1/workspace/api-connections/{id}/agents/{agent_id}`가 생긴다. 개인 단위 키는 받지 않는다.
  - 키를 저장하는 응답과 영수증에는 값 없이 끝 네 글자만 남는다. 연결 등록, 키 저장, 켬·끔은 같은 트랜잭션에서 영수증을 쓴다.
  - 비밀 저장소가 꺼져 있으면 키 저장은 거절한다. migration, 새 env, chart 값은 없다.
- **콘솔에서 에이전트 제안의 [시작]을 누를 수 있는 사람이 에이전트 관리자에서 그 에이전트의 관리 팀 멤버까지 넓어진다.**(JeongJaeSoon/werft#3786) 대신 그 제안의 대화를 볼 수 없는 사람은 관리자라도 콘솔에서 시작하지 못한다. 시작한 세션이 그 스레드를 문맥으로 이어받기 때문이다. 운영자가 할 일은 없고, 관리 팀 멤버가 콘솔에서 시작하지 않아야 하는 에이전트는 관리 팀 구성을 먼저 확인한다.
  - 새 `GET /v1/task-proposals`는 열린(만료 전) 제안 가운데 부른 사람이 워크스페이스 관리자, 그 에이전트의 관리자, 관리 팀 멤버인 것만 낸다. 팀 밖 사람에게는 줄도 수도 없다. 로그인한 사람만 부르고, API 키는 거절한다.
  - 그 대화를 볼 수 없는 사람(비공개 채널의 지금 멤버가 아닌 사람, 남의 DM)에게는 제안의 에이전트 이름과 때만 보이고, 제목·할 일·제안 글·까닭·읽은 저장소 위치·스레드는 null이며 `withheld`가 참이다.
  - `POST /v1/agents/{id}/task-proposals/{proposal_id}/start`는 팀 밖 사람에게 404, 그 대화를 볼 수 없는 사람에게 403(`details.reason_code: conversation_withheld`)을 낸다. 실제로 일을 시킬 수 있는지는 전처럼 Slack 눌림의 판정(연결 계정, `task.spawn`, 비공개 채널 멤버)이 정한다.
  - migration, 새 env, chart 값은 없다. 옛 api에는 이 목록 경로가 없어 404를 낸다. 올리는 순서는 따로 없다.
- **api가 대화 runtime의 등록을 받고, runtime마다 따로 준 토큰만 그 runtime의 턴을 다룬다.** runtime도 이 판에서 시작할 때 등록해 자기 토큰을 받는다(JeongJaeSoon/werft#3890). 등록을 쓰지 않는 옛 runtime은 `CONVERSATION_RUNTIME_TOKEN`으로 계속 돈다.
  - Kubernetes에서는 `/internal/conversation-runtime/enroll`이 runtime Pod의 서비스 계정 토큰(쓰임 `werft-conversation-runtime`)만 받는다. api는 자기 서비스 계정 토큰으로 클러스터의 서명 키(`/openid/v1/jwks`)를 읽어 서명, 낸 곳, 쓰임, 만료, 네임스페이스와 계정 이름(`<release>-conversation-runtime`), Pod 이름과 uid를 확인한다. 새 Role은 없다. 지원하는 Kubernetes는 1.21부터다.
  - Compose에서는 api가 `/run/werft-conversation-runtime` 폴더가 있을 때만 그 안에 등록 소켓을 연다. 소켓은 등록 하나만 받는다. 이 볼륨은 api와 대화 runtime에만 붙인다.
  - 등록 거절은 까닭과 상관없이 401 `UNAUTHORIZED`에 `details.reason_code` `conversation_runtime_enrollment_refused`로 답한다. 까닭은 api 로그의 `conversation_runtime.enrollment_refused` 줄에만 남는다.
  - 같은 자리(Pod 이름, 컨테이너 hostname)가 다시 등록하면 앞 토큰을 거두고 그 토큰이 쥔 턴을 곧바로 끝낸다. 등록한 토큰이 다른 `runtime_id`로 쓰이면 api가 그 토큰을 거둔다(`conversation_runtime.revoked_misuse`). 그 runtime은 다시 떠서 스스로 다시 등록한다.
  - 설치 관리자는 `GET /v1/conversation-runtime-tokens`로 토큰을 보고, `POST /v1/conversation-runtime-tokens/{token_id}/revoke`로 거두고, `DELETE /v1/conversation-runtime-tokens/{token_id}`로 거둔 토큰을 지운다. 거둔 Pod과 hostname은 다시 등록되지 않는다. api 컨테이너 안에서는 `bun run apps/control-host/src/cli/conversation-runtime-tokens.ts list`와 `revoke --id <token_id>`를 쓴다. 토큰의 원문과 해시는 어디에도 보이지 않는다.
- **대화 runtime이 시작할 때 api에 등록해 자기 bearer를 받고, 그 값을 메모리에만 둔다.** Kubernetes에서는 chart가 runtime Pod에 쓰임 `werft-conversation-runtime`의 서비스 계정 토큰을 붙이고, Compose에서는 api와 runtime만 붙는 메모리 볼륨의 등록 소켓을 쓴다. api가 판단해 거절하면 runtime은 30초 뒤 내려가고 다시 뜬 프로세스가 새 `runtime_id`로 다시 등록한다. 정상 종료는 진행 중 턴을 모두 보고한 뒤 bearer를 돌려준다.
- 내장 `werft` MCP 서버에 둘러보기 회차만 쓰는 `propose_task` 도구를 더했다. 이 서버에서 쓰는 도구는 이것 하나다. 둘러보기 routine의 회차 턴에만 보이며(`readOnlyHint: false`), 그 회차의 에이전트와 워크스페이스에 한 번 부를 때 대상 하나에 작업 제안 행 하나를 쓴다. 다른 세션이 이름으로 직접 불러도 서버가 회차인지 다시 판정해 거절한다. 나머지 도구는 그대로 읽기만 한다.
- **둘러보기 routine(`kind: "look_around"`)이 정해진 시각마다 채널 공지 없이 읽기만 하는 세션을 연다**(JeongJaeSoon/werft#3886). 회차가 막는 것은 MCP 쓰기 도구와 push 요청이고, git 토큰은 저장소 내용 읽기(contents read)뿐이다. 허용된 바깥 호스트로 가는 요청은 이번 판에서 아직 읽기 메서드로 좁히지 않고, 뒤의 판에서 좁힌다. 사람이 시킨 세션과 같은 세션 서비스로 열고, 볼 곳의 표식을 읽어 지난 회차가 본 뒤 바뀐 것이 없으면 열지 않는다(`unchanged`). 에이전트가 더는 읽을 수 없는 곳이 있으면 `source_unreadable`로 건너뛰고, 회차 세션이 사람의 답을 기다리면 `awaited_input`으로 닫는다(둘 다 연속 실패에 셈). 다른 조직과 공유된 채널에서는 회차를 열지 않는다. 둘러보기 routine도 이제 목록의 켜진 routine 수와 하루 안 회차 수에 센다.
- **둘러보기 세션에 사람, Slack 봇, API key의 턴이 들어오면 그때부터 그 사람의 권한을 따르는 일반 세션이 된다**(JeongJaeSoon/werft#3886). 세션 활동에 한 줄이 남고 영수증 `interject_look_around`가 적힌다. 세션 응답에 `reads_only`가 생겼다(앞선 서버는 이 칸을 보내지 않는다). 화면 머리의 "읽기만" 표시는 뒤의 판에서 더한다.
- **둘러보기 routine(`kind: "look_around"`)의 회차는 읽기만 한다.** 회차의 턴, 그 뒤 에이전트가 스스로 이어 가는 턴, 그 턴들이 끝난 뒤 엔진이 턴 사이에 부르는 도구에서 워크스페이스 MCP는 서버가 `readOnlyHint: true`로 알린 도구만 부를 수 있고, 관리자가 허용한 쓰기 도구도 거절한다(`call_mcp` 거절 영수증의 `blocked_by: "look_around"`). 내장 `github` 서버는 push 요청과 PR 열기·고치기·댓글·닫기·머지, workflow 실행·재실행, 리뷰를 `forbidden`(`details.reason_code: "look_around_reads_only"`)으로 거절하고 읽는 도구는 그대로 둔다. 같은 세션이라도 사람이 보낸 턴은 그 사람의 권한을 따른다. 쓰는 도구를 `readOnlyHint`로 읽기라고 잘못 알리는 서버는 막지 못하므로 그런 서버는 등록에서 뺀다.
- **routine의 일로 부른 워크스페이스 MCP 호출은 그 routine의 것으로 기록한다.** `call_mcp` 영수증(허용, 거절, 서버의 401·403)의 행위자가 세션을 연 사람이 아니라 routine의 설치 계정이 되고, `routine_id`, `routine_run_id`가 함께 남는다. 사람이 연 스레드 안의 routine 턴도 같다. routine의 일이 아닌 턴에서 세션을 시작하지 않은 사람이 말하면, GitHub 호출처럼 그 사람이 행위자로 남는다. 판정 결과와 서버를 부르는 계정(연결된 공통 자격)은 바뀌지 않고, 이미 적힌 기록은 고치지 않는다.
- **도구 판정 기록의 요청자 칸(`requester_kind`, `requester_id`)이 채워진다.** 도는 턴의 요청자를 그대로 적는다. 앞 판이 적은 행은 빈 채로 남는다.
- 비공개 채널의 정해진 시간 실행은 만든 사람이 그 채널이나 워크스페이스에서 나가도 계속 돕니다. 비공개 채널에 routine을 만들거나 만든 사람이 다시 켤 때는 지금 그 채널에 있어야 하고, 만든 사람이 다시 켜려면 그 채널에서 작업을 시작할 수 있어야 합니다. 에이전트 관리자의 다시 켜기는 그대로입니다. 앞 규칙으로 이미 멈춘 routine은 저절로 켜지지 않습니다.
- 비공개 채널의 routine 가운데 회차가 끝까지 돈 적이 없는 것은 배포 뒤 첫 회차 때 만든 사람이 그 채널에 있는지 확인합니다. 없거나 확인할 수 없으면 회차를 열지 않고 routine을 멈추며, 채널에 알림 한 줄을 올립니다.
- **Slack 앱을 삭제하면 그 설치를 통해 Slack에서 온 내용을 14영업일 안에 지운다.**(JeongJaeSoon/werft#3874) Slack에서 앱을 제거하거나 콘솔에서 Slack 앱을 삭제하면, 7영업일 뒤부터 판단 버퍼·판단 기록·관여 기록·채널 요약·답하지 못한 입력 사본과 그 설치에서 시작한 세션의 기록을 지운다. 그 전에 다시 설치하면 취소한다. 세션 ID·비용·감사 기록·PR 목록과 무엇을 언제 지웠는지의 기록은 남는다.
- **앱을 지운 설치로 보낸 글의 본문도 지운다.**(JeongJaeSoon/werft#3874) 게시 위치(채널, ts)만 남는다. 앱을 지우지 않은 설치의 글은 그대로다.
- **WebFetch 사전 도메인 확인의 기본값이 꺼짐이 된다**(JeongJaeSoon/werft#3865). 값을 한 번도 저장하지 않은 워크스페이스의 새 세션은 api.anthropic.com에 호스트 이름을 묻지 않고, 허용 주소로 바로 간다. 관리자가 켜 둔(true로 저장한) 워크스페이스는 그대로 묻는다. 되돌리려면 **설정 > 워크스페이스**의 "WebFetch 전에 Anthropic에 도메인 확인하기"를 켜거나 `POST /v1/workspaces/{id}/web-fetch-preflight`에 `{"web_fetch_preflight": true}`를 보낸다.

### 운영자가 할 일

- **세션에 붙은 저장소의 `.werft/config.yaml`을 읽기 시작한다**(JeongJaeSoon/werft#3951). 올릴 때 설정할 것은 없고, 이 파일이 없는 저장소의 세션은 그대로다. 이 이름의 파일이 이미 있는 저장소는 내용을 확인한다.
  - 이 판에서 되는 것: api가 등록된 브랜치의 최신 커밋에서 파일을 읽는다. 새 worker를 띄울 때 scheduler가 그 읽기를 최대 5초 기다리고, 넘으면 마지막으로 제대로 읽은 설정으로 띄운다. api가 멈춰 있어도 세션을 막지 않는다. 파일이 틀렸거나, 파일이 적은 도구나 docker를 설치가 주지 않으면 세션 기록에 까닭이 한 줄 남는다. 세션 중에 저장소를 붙이면 그 저장소의 명령과 값을 붙이기 답으로 에이전트에게 알린다. 에이전트 설정에 Docker 구역이 생겼고 관리자가 막을 수 있다.
  - 아직 안 되는 것: 파일의 `env`와 준비·시작 명령을 새 세션의 첫 턴에 전달하지 않는다. 같은 명령이 거듭 실패할 때 멈추는 일, docker 알림의 [막기] 버튼, 도구 이미지 고르기, 세션 안 docker도 아직 없다.
  - migration `0680`, `0682`, `0683`이 읽은 설정, 명령 기록, docker 알림의 표를 더하고, `0681`은 띄울 때 쓴 입력을 `launch_plans`의 칸으로 더한다.
- **릴리스에 담아 오던 LiteLLM 단가 스냅샷을 지운다.** 가격표(Claude·OpenAI 가격표, 길이 구간 가격표, 경로 가격표)와 운영자 단가에 없는 모델은 공개 주소 연결에서 호출 전에 거절되고, 사설망 연결에서는 0원(`priced_by=unmetered`)이 된다. 판촉가가 끝난 길이 구간 경로도 운영자 단가가 없으면 같다. migration은 없다.
  - `v0.6.15`를 거쳐 올린다. 그 판의 migrate가 스냅샷 단가를 운영자 단가로 옮겨 적는다. 거치지 않고 올리면 migrate가 schema를 건드리기 전에 `Upgrade to v0.6.15 first: …`로 멈춘다. 모델 연결이 성과 판정 연결뿐이거나 없는 설치는 멈추지 않는다.
  - 가격표는 모델 이름을 온 그대로 찾는다. 첫 `/` 앞을 떼고 다시 찾던 동작을 없애고, `anthropic/<Claude 가격표 모델>`과 `openai/<OpenAI 가격표 모델>`만 그 가격표의 모델로 센다. `azure/gpt-5.5`처럼 다른 경로가 붙은 이름은 길이 구간 가격표나 경로 가격표에 그 경로 이름의 행이 있을 때만 단가가 있다. 운영자 단가와 성과 판정 모델도 이름 그대로 찾는다.
  - 공식 가격 페이지에서 단가를 확인하지 못한 경로 이름(`snowflake/`, `github_copilot/` 등)은 모델 연결 문서의 표에 있다. 그 모델과, `v0.6.15` 콘솔에서 "옮기지 않음(길이 구간)"이 보이던 모델 가운데 이 릴리스의 가격표에 없는 모델은 올리기 전에 콘솔 **모델별 비용**에서 단가를 넣는다.
  - 사설망 연결에서 운영자 단가가 있는 모델을 0원으로 바꾸는 쓰기도 `warning: "paid_model_zeroed"`를 돌려준다.
  - `model_billing[]`은 `not_carried`를 더 보내지 않고 `basis`는 `litellm`을 더 돌려주지 않는다. 계약의 `not_carried` 값은 한 릴리스 동안 남는다. 이미 적힌 ledger와 지표의 `priced_by=litellm` 행은 그대로다.
  - 가격표 판(`price_version`)이 `litellm@<날짜>`에서 `tables@<가격표 digest>`로 바뀐다.
  - 되돌릴 때 지울 것은 없다. `v0.6.15`는 스냅샷으로 다시 센다.
- **기존 설치는 v0.6.15 기준선과 백업을 확인한 뒤 쓰기와 실행을 멈추고 이관한다**([JeongJaeSoon/werft#3924](https://github.com/JeongJaeSoon/werft/pull/3924)). 서버, 워커, 콘솔과 SDK를 함께 올린다. 역할 할당 전에 기존 판정을 확인하고 정책을 내보낸다. 이전 서버는 새 거부 규칙을 모른다. 배포를 되돌릴 때는 이전 버전과 그 시점의 DB·체크포인트를 함께 복원한다.
- **허용 주소 [묶음 가져오기]는 api를 web보다 먼저 올린다**(JeongJaeSoon/werft#3892). 묶음에서 온 줄을 저장할 때 콘솔은 `POST /v1/workspace/egress-destinations` 본문에 `preset`(묶음 id)을 싣고, 이 판의 api는 그 값을 `allow_egress_destination` receipt에 남긴다. 옛 api는 모르는 칸이라 그 저장을 400으로 거절한다. 손으로 넣는 줄은 `preset`을 싣지 않아 판이 섞여도 그대로다. migration은 없고, 저장한 줄은 보통 줄이라 묶음과 이어지지 않는다(다음 판에서 묶음이 바뀌어도 그대로다).
- migration을 먼저 돌리고 api와 egress proxy를 함께 올린 뒤 web을 올린다. 앞선 egress proxy는 grant의 웹 검색 값을 모르고 지나치므로, proxy를 올리기 전에는 이미 돌던 세션의 끔과 도메인 목록이 지켜지지 않는다(새로 시작하는 세션에는 끈 도구가 보이지 않는다).
- 새 워크스페이스에서 웹 검색을 쓰려면 **설정 › 일반**에서 켠다.
- 올린 뒤 `kubectl -n <namespace> logs job/<fullname>-isolation-check`를 읽는다. `imds_open`이면 노드의 IMDSv2를 강제하고 hop limit을 `1`로 둔다. 판정 줄을 읽는 자동화가 있으면 새 값 `imds_open`을 더한다.
- **구성원을 꺼도 "나만 보기"가 아닌 세션은 더 이상 인수 대기가 되지 않는다.** 그 세션에 쓸 수 있는 사람이 이어 쓴다. "나만 보기" 세션만 언다. 할 일은 없다.
  - 업그레이드 때 이미 묶여 있던 공유 세션은 조정 작업(reconciler)의 다음 패스에서 풀린다. 올리는 동안 옛 replica가 끈 구성원의 공유 세션도 같다. 기록은 지워지지 않는다.
  - 에이전트의 admin은 `GET /v1/agents/{id}/departed-requester-sessions`로 요청자가 나간 세션을 읽는다.
- **`disable_member`·`disable_user` receipt의 결과에서 `sessions_awaiting_takeover`가 `sessions_frozen`으로 바뀌고 `turns_stopped`가 더해진다.** 감사 내보내기에서 옛 이름을 읽는 도구가 있으면 새 이름도 읽게 한다. 지난 기록은 옛 이름 그대로다.
- **감사 열람(`POST /v1/sessions/{id}/audit-read`)은 사유의 종류(`justification_category`), 글(`justification`), 근거 번호(`justification_reference`)를 모두 요구합니다**(JeongJaeSoon/werft#3856). 사유가 없으면 예전의 `400` 대신 `403`(`justification_required`)이고, 종류가 다섯 값 밖이면 `400`입니다. 글만 보내는 스크립트는 두 칸을 더합니다. api를 먼저 올립니다. 옛 api는 새 칸이 든 요청을 `400`으로 거절합니다.
- **올린 뒤 감사 열람을 쓰는 사람이 Primary Owner인지 확인한다**(JeongJaeSoon/werft#3863). migration이 workspace마다 마지막으로 만들거나 복구한 admin을, 그 사람이 살아 있는 admin이 아니면 가장 오래된 살아 있는 admin을 Primary Owner로 둔다. 누구인지는 receipt `set_primary_owner`와 `GET /v1/auth/me`의 `user.primary_owner`로 본다. 지금은 다른 사람에게 넘기는 기능이 없다.
- **길이 구간이 없는 경로의 단가도 Werft의 손 표가 센다.** Azure 배포(`azure/`, `azure_ai/`), Vertex AI(`vertex_ai/`), 재판매사(`kyma/`, `aihubmix/`, `hostinger_router/`, `zerogpu/`)의 모델 65개를 경로 이름 그대로 새 경로 가격표에 실었고, 행마다 출처 주소와 확인 날짜(2026-12-18, `hostinger_router/`는 2026-12-21)가 있다. 길이 구간 가격표에도 행 66개(AIHubMix·OpenCode Go, Azure Global·Foundry 39개는 2026-12-18 확인, Azure Data Zone 27개는 값이 2026-12-16·길이 경계가 2026-12-18 확인)가 더해졌다(JeongJaeSoon/werft#3844). 그 경로의 호출은 근거가 `litellm`에서 `table`로 바뀌고, 운영자 단가를 받지 않으며, LiteLLM 스냅샷이 바뀌어도 값이 움직이지 않는다. 이미 이 이름에 운영자 단가를 넣어 둔 연결은 그 단가 대신 표의 값으로 센다. migration은 없다.
  - Azure는 Global 배포 값이다. Data Zone과 Regional은 값이 다르다.
  - 값이 달라지는 곳: 길이 구간이 새로 생기는 `aihubmix/gpt-5.5`, `aihubmix/gpt-5.5-pro`, `aihubmix/gpt-5.6-luna`, `aihubmix/gpt-5.6-terra`, `opencode_go/claude-haiku-5-5`, `opencode_go/gpt-5.6-luna`, `opencode_go/gpt-6-luna`(긴 프롬프트가 더 비싸게 센다), 구간이 없어지는 `kyma/gpt-5.6-terra`, 지역 변형 값을 쓰던 `hostinger_router/claude-sonnet-5`(입력 2.64→2.4, 출력 13.2→12, 캐시 읽기 0.264→0.24, 5분 캐시 쓰기 3.3→3). `hostinger_router/gpt-5.2`는 캐시 읽기 0.21→0.216, 5분 캐시 쓰기 2.625→2.1, 1시간 캐시 쓰기 5.25→2.1이다. `hostinger_router/`의 캐시 단가는 페이지의 화면 표에는 없고 내장 데이터(`__NUXT_DATA__`)에서 읽었다. 1시간 캐시 쓰기는 `aihubmix/claude-*` 4개가 입력의 2.5배에서 페이지의 값(2배)으로 내려가고(예: `aihubmix/claude-opus-5` 12.5→10). Vertex AI와 `azure_ai/`의 Claude는 이전과 같이 입력의 2배다.
  - 확인하지 못한 경로(Snowflake, GitHub Copilot, 일부 Azure·Vertex 모델 등)는 운영자 단가가 센다.
- **Slack 승인 카드가 바뀌는 파일, push할 브랜치, 명령의 까닭을 이름과 함께 한 줄씩 보인다**(JeongJaeSoon/werft#3837). 올릴 때 할 일은 없다. 저장하는 값과 migration이 없어 되돌릴 수 있다.
- **세션 목록에 복수 상태 거르개를 보내는 클라이언트보다 API를 먼저 올립니다.** 이전 API는 복수 `status` 값을 받으면 400을 반환합니다(JeongJaeSoon/werft#3883).
- **routine이나 지켜보는 일을 쓰는 에이전트마다 월 예산을 정합니다**(에이전트 › 설정 › 월 예산)(JeongJaeSoon/werft#3825). 팀 예산은 옮겨지지 않습니다. 예산이 없어 세 번 이어 건너뛴 routine은 멈추며, 예산을 정한 뒤 다시 켜야 합니다.
- api를 worker보다 먼저 올린다. 대화 decision 도구의 거절 값 `unknown_repository`가 늘었고, 옛 worker는 이 값을 읽지 못해 "결정이 도착하지 않았다"고 다시 부른다. (JeongJaeSoon/werft#3839)
- **성과 판정기 Luna의 비용이 전보다 크게 잡힐 수 있다.** 캐시 쓰기는 입력 100만 토큰당 $0.10이 아니라 $0.125로, 입력이 272,000토큰을 넘는 요청은 $0.20(캐시 쓰기 $0.25)으로 센다. 판정의 하루 예산을 빠듯하게 두었다면 한도를 다시 본다. 이미 기록한 비용은 바뀌지 않는다.
- 할 일은 없습니다. routine(정해진 시간 실행)의 회차가 끝나면 Slack 공지에서 [멈춤] 버튼이 빠지고 결과 한 줄이 보입니다. 배포 전에 끝난 회차의 공지에 남은 [멈춤]을 누르면 누른 사람에게만 "이미 끝난 회차예요"가 보이고 routine은 바뀌지 않습니다. 회차 사이에 routine을 멈추려면 웹 콘솔의 routine 쪽에서 멈춥니다. (JeongJaeSoon/werft#3851)
- **한 번만 실행하는 routine은 그 한 번이 끝나면 "끝남"이 됩니다**(JeongJaeSoon/werft#3850). 다시 켤 수 없어 다시 하려면 새로 만듭니다. 이미 회차를 마치고 켜진 채 남은 routine도 올릴 때 "끝남"으로 옮겨집니다. 올린 뒤 이전 판으로 되돌리면 "끝남" routine이 있는 에이전트의 routine 목록이 열리지 않습니다.
- **`EGRESS_ALLOWLIST`·`EGRESS_PRIVATE_ALLOWLIST`는 이제 읽는 곳이 없고, 값이 남아 있어도 경고 없이 무시한다**(JeongJaeSoon/werft#3778). 아직 env로 두었다면 콘솔의 네트워크 접근에서 허용 주소를 확인해 빠진 주소를 더한 뒤 Compose env와 Helm values(`config.egress.allowlist`·`config.egress.privateAllowlist`)에서 지운다. `v0.6.15`를 거치지 않고 올리면 사설 목록은 옮겨지지 않았고, `v0.6.13`보다 앞선 판에서 바로 올리면 공개 목록도 옮겨지지 않았다. migration은 없다([업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose)).
- **에이전트에 `docker_policy` 칸이 생겼다**. 값은 `repository`(기본)와 `blocked`이고, 이미 있던 에이전트는 모두 `repository`라 동작은 바뀌지 않는다. `PATCH /v1/agents/{id}`의 `docker_policy`로 바꾸며 release를 만들지 않는다. 이 칸을 응답에 싣는 새 api를 먼저 올리고 web을 그 뒤에 올린다. 올릴 때 마이그레이션 0661이 `agents` 표에 열을 더하며, 되돌리려면 앞 판으로 내리면 된다(열은 남아도 앞 판은 읽지 않는다).
- **MCP 서버마다 연결 단위(워크스페이스·에이전트·개인)를 켜고 끌 수 있다**(JeongJaeSoon/werft#3781). 올린 뒤에도 모든 서버는 셋 다 받으므로 동작은 그대로다. 서버 등록 요청에 `connection_layers` 필드가 생겼으므로 api를 web보다 먼저 올린다.
- **worker 컨테이너가 만들 때부터 멈춤 신호 뒤 120초를 받는다**. 이전에는 scheduler가 아닌 쪽(`docker stop`, `docker restart`, 호스트 정비)이 멈추면 10초 뒤 SIGKILL이 와서 worker가 진행 중인 턴을 잃었다. 이제 worker가 턴을 최대 100초 기다려 끝내고 checkpoint를 남긴다. `docker stop -t`로 더 짧은 값을 주면 턴이 잘린다. 업그레이드 전에 뜬 컨테이너는 다음 launch까지 10초이며, 확인은 `docker inspect -f '{{.Config.StopTimeout}}' <container>`로 한다.
- **Helm 설치의 api rolling은 Pod를 한 대도 먼저 내리지 않는다**(`maxUnavailable: 0`, `maxSurge: 1`)(JeongJaeSoon/werft#3774).
  - 운영자가 할 일은 없다. rolling 중에는 api Pod가 한 대 더 떠 DB 연결을 최대 15개 더 쓰므로, DB `max_connections`가 빠듯한 설치는 그만큼 남겨 둔다.
- **api가 예고하고 멈추면, api가 없는 동안 새 모델 호출이 없는 턴은 약 65초까지 이어진다**(JeongJaeSoon/werft#3770). api는 멈추기 전 3초 동안 worker에게 75초짜리 lease를 주고, worker는 그보다 10초 앞서 스스로 놓는다. 지금까지는 마지막 beat에서 20초가 한계라 api가 25초쯤 비면 턴 대부분이 `worker_ownership_lost`·`worker_lease_lost`로 끝났다. 갑자기 죽으면(SIGKILL, 메모리 부족) 평소 lease라 20초다. api가 없는 동안 새로 나가는 모델 호출은 전과 같이 egress 인가에서 503을 받는다. Kubernetes에서 api가 한 대면 긴 lease가 worker에 닿는다는 보장이 없다.
  - 운영자가 할 일은 없다. api의 종료 대기가 3초 늘어 Compose `stop_grace_period`는 45초에서 50초로, Helm `api.terminationGracePeriodSeconds`는 50에서 55로 바뀌고 release의 파일과 chart가 따라온다. 이 값을 따로 정했다면 각각 50초, 55 아래로 내리지 않는다.
  - api와 노드 유실이 겹치면 scheduler가 못 본 worker의 정리가 최대 75초 뒤에 일어난다(지금은 30초).
- **pending-control 호출이 풀 대기열에서 기다리는 사이 호출한 쪽이 먼저 끊으면 이제 503이 아니라 info 로그 `Worker call left by its caller`(필드 `path`, `waited_ms`, `line_rank`, `pool_waiting`, `pool_total`)가 남고, 5xx 집계에 들지 않는다**(JeongJaeSoon/werft#3769). 다른 worker 호출(next-input, finalize 등)은 인증 뒤 처리 단계에서 끊긴 경우만 같다. 인증 단계에서 끊긴 호출과 heartbeat는 전과 같이 503이다. 할 일은 없다.
- **옮겨 적지 않은 변수 값은 올리기 전에 옮겨 적는다**(JeongJaeSoon/werft#3777). 올린 뒤에는 읽을 수 없고, 되돌려도 지운 값은 돌아오지 않는다.
  - 실행 설정의 "상태 맞추기 시험 실행"을 켠 설치는 세션에 복사된 값이 남는다. 끄면 지워진다.
- **변수 API 일곱 개를 없앴다**(JeongJaeSoon/werft#3777). `/v1/workspace/variables`와 `/v1/agents/{id}/variables` 아래의 요청은 이제 404를 받는다. 이 경로를 부르는 스크립트가 있으면 지운다.
- 위 세 경로를 API 키로 부르던 자동화를 거둡니다(JeongJaeSoon/werft#3783).
- api를 web보다 먼저 올립니다. 새 web이 옛 api에 새 설정 키를 보내면 `400`이 됩니다.
- **에이전트 설정의 권한 탭에서 "쓸 수 있는 사람"을 정할 수 있다**(JeongJaeSoon/werft#3776). 기본값은 "워크스페이스 모두"이므로, 담당 팀 밖에 열고 싶지 않은 에이전트는 "고른 팀만"으로 좁혀 둔다.
- **릴리스는 직전 판에서 이 판으로 올리는 K8s upgrade가 통과해야 진행된다**(JeongJaeSoon/werft#3900). 릴리스 commit의 `K8s upgrade` run이 직전 릴리스의 chart와 이미지를 설치하고 문서 절차대로 올린다. 그 run이 실패하면 릴리스 gate가 멈춘다. 운영자가 올릴 때 따로 할 일은 없다.
- **격리 점검은 아무도 답하지 않는 주소(`192.0.2.1:9`)의 연결이 열리면 `unproven`으로 끝난다**(JeongJaeSoon/werft#3757). Pod 안의 service mesh sidecar나 ztunnel이 모든 연결을 받으면 닫힌 주소도 열린 것으로 보이므로, 그때는 `reachable`이나 `isolated`를 말하지 않는다. 로그에 `UNPROVEN 192.0.2.1:9, where nothing answers, took a connection` 줄이 남으면 점검 Pod와 worker Pod에 `sidecar.istio.io/inject: "false"`·`istio.io/dataplane-mode: none` label이 있는지, 그 namespace의 mesh 주입 설정을 확인한다. 점검 hook은 업그레이드마다 최대 5초를 더 쓴다.
- **세션과 턴 응답에 `slack_channel`(`name`, `is_private`) 칸이 더해진다. 올릴 때 할 일은 없고, 새 web은 api를 먼저 올린 뒤에 올린다.** 공개 채널은 이름이 오고, 비공개 채널은 그 채널의 멤버로 확인된 사람에게만 이름이 간다. 멤버가 아니거나 확인되지 않은 사람, API key는 이름 없이 `is_private: true`만 받는다. 이름은 Slack `conversations.info`를 에이전트의 bot 토큰으로 읽어 60초 동안 들고 있으며 로그에 남기지 않는다. 옛 api에는 이 칸이 없어 새 web은 채널 이름 없이 보인다(JeongJaeSoon/werft#3764).
- **에이전트 지침(`agents_md`)이 작업 세션에 실린다. 지침은 이 판 이상의 worker에서만 실린다.** worker가 새 capability `agents_md`를 알리면 claim의 `runtime_config.agents_md`로 에이전트의 지금 active release 지침 전문을 받아 시스템 프롬프트에 넣는다(플랫폼 글 → 에이전트 지침 → 저장소 지침 순서). 미리보기 세션은 자기 release의 지침을 쓴다. 지침을 바꾸면 열린 세션의 다음 턴에 새 지침 전문이(지웠으면 "없어졌다"가) 그 턴의 글 앞에 붙는다. 웹과 Slack에 보이는 사용자 입력은 바뀌지 않는다. 지침은 checkpoint 지문 밖이라 바꿔도 열린 세션의 checkpoint가 그대로 복원된다.
  - 앞선 worker 이미지로 도는 세션은 지침 없이 돈다. worker 이미지를 control-host와 같은 판으로 올린다. 앞선 control-host는 모르는 capability `agents_md`를 `400`으로 거절하는데, 이 판의 worker는 그 거절을 받으면 `agents_md`만 빼고 claim을 한 번 다시 보내 지침 없이 돈다. 그래서 어느 쪽을 먼저 올려도 세션은 멈추지 않는다. 지침은 둘 다 이 판이 된 뒤 시작하는 attempt부터 실린다.
  - migration 0669가 `turns`에 nullable 칸 `agents_md_digest` 하나를 더한다(표를 다시 쓰지 않는다).
- **routine 목록과 상세 응답에 호출자별 `allowed`(`pause`, `resume`, `delete`)가 더해진다.** 새 웹은 이 칸이 있어야 멈춤·다시 켜기·지우기 단추를 보이므로 api를 web보다 먼저 올린다. 서버의 권한 규칙은 바뀌지 않고, api만 먼저 올리면 옛 웹은 그대로 동작한다.
- **새 `POST /v1/task-proposals/{proposal_id}/skip`은 열린 작업 제안을 부른 사람 자신의 제안 목록에서만 내린다.** 제안 상태, Slack 카드의 [시작], 다른 사람의 목록은 그대로다.(JeongJaeSoon/werft#3852) migration `task_proposal_skips`가 새 표 `task_proposal_skips` 하나를 만들고, `task_proposals`와 `users`에 외래 키를 건다(`lock_timeout` 30초). 새 env와 chart 값은 없고, 옛 api에는 이 경로가 없어 404를 내므로 올리는 순서는 따로 없다.
- 바닥을 올리려면 그 수준의 runtime을 먼저 둔다. `standard`는 `worker.runtimeClassName`, `highest`는 `worker.vm.runtimeClassName`이 있어야 하고, 없으면 `helm install`·`helm upgrade` 출력에 경고가 나오며 그 수준이 필요한 세션은 모두 기다린다. Docker Compose 설치에는 RuntimeClass가 없으므로 `reduced` 말고는 모든 세션이 기다린다. 수준이 아닌 값은 Helm이 렌더를 거절하고, Compose에서는 api와 scheduler가 시작하지 않는다. `reduced`로 되돌리면 원래대로 돌아간다.
- **`conversationRuntime.enabled: true`이고 `worker.runtimeClassName`을 적은 설치는 이 판에서 대화 런타임 Pod가 gVisor로 다시 뜬다.** 그 Pod가 뜰 노드(`worker.nodeSelector`)에 `runsc`가 있어야 하고, 이름이 클러스터에 없으면 Pod가 만들어지지 않는다. 되돌리는 법은 `conversationRuntime.enabled=false`거나 `worker.runtimeClassName`을 비우는 것이다(뒤는 worker도 노드 기본 runtime으로 바뀐다)(JeongJaeSoon/werft#3791).
- **웹 콘솔의 승인·질문 카드가 시안 꼴로 바뀐다. 거절은 확인 단계 없이 바로 처리되고, 거절 까닭은 비워 둬도 된다**(JeongJaeSoon/werft#3869). 올릴 때 할 일은 없다. 저장하는 값과 migration이 없어 되돌릴 수 있다.
- **이 판을 올리면 "낮춤" 에이전트의 새 worker가 표준보다 약한 runtime으로 뜨고, "최고" 에이전트의 세션은 설치에 `worker.vm.runtimeClassName`이 없으면 gVisor(`worker.runtimeClassName`)로 뜬다. 둘 다 없으면 뜨지 않고 줄에서 기다린다.** 올리기 전에 어떤 에이전트가 낮춤·최고인지 확인하고, 최고를 쓰는 설치는 `worker.vm.runtimeClassName`을 채운다. 최고를 쓰는데 Kata가 없고 gVisor만 있는 설치는, 이 판을 올린 직후 줄에서 기다리던 세션이 gVisor로 뜬다. 그렇게 뜨는 것을 원하지 않으면 올리기 전에 그 세션을 닫거나 Kata를 준비한다. 올린 뒤 첫 pass가 줄에 선 세션의 계획을 100개씩 쓰고 같은 pass에서 띄운다. 줄이 100을 넘으면 pass마다 100개씩 늘어난다. migration은 `0664`가 하나 있다(Slack outbox의 새 종류 `agent_admin_dm`과 `launch_plans`의 부분 인덱스. `launch_plans`는 앞선 판의 `0624`).
  - 이 판을 되돌리는 경계: 앞 판(K3, K2 뒤)의 scheduler는 `launch_plans`를 모르고 모든 새 worker를 표준으로 띄운다. "최고" 에이전트의 세션과 계획이 hold였던 세션이 표준으로 뜨고, "낮춤"도 표준으로 뜬다. 조용히 낮춰 띄우는 길이 되살아나는 셈이다. 열린 계획 줄은 그대로 남고, 다시 올리면 낡은 계획은 계획 단계와 예약 대조가 걸러 낸다. K2 앞 판까지 되돌리면 옛 scheduler가 새 label의 미할당 worker를 `spec_mismatch`로 교체한다.
  - 이 판의 "최고→표준" 길을 되돌려도 이미 쓴 표준 계획과 이미 뜬 worker는 그대로다. 보내지 않은 관리자 DM(`agent_admin_dm`)은 옛 판의 slack이 집어 가지 않는다. 이 줄은 세션 없이 쓰이므로(세션 id는 본문에 있다) 옛 판이 "스레드가 없는 줄"로 닫지도 않고, outbox에 pending으로 남는다.
  - 올리기 전에 이미 예약된 worker는 계획이 없다. 이 worker와 그 다시 짓기·이어받기는 저장된 runtime(없으면 표준)을 그대로 쓴다.
- **routine(정해진 시간 실행)이 연 세션의 GitHub 쓰기가 열린다. 사람이 시킨 세션과 같은 길로 간다**(JeongJaeSoon/werft#3647 이어서). 앞 판은 routine 세션의 읽기만 열고 쓰기(push 요청, PR 열기·고치기·댓글·닫기·머지, workflow 실행·재실행, 리뷰)는 routine 전용으로 막았다. 이제 그 막을 걷는다. 그 에이전트의 GitHub 설정(스위치, push 정책, 머지 스위치)이 정하고, push와 PR은 사람 세션처럼 서버 판정으로 간다. 행위자는 그 routine의 설치 계정이고, 에이전트는 `actor.agent_id`로 남는다. 판정은 세션을 연 사람이 아니라 그 턴을 보낸 쪽으로 하므로, 사람이 연 스레드 안의 routine 턴도 그 사람 이름이 아니라 routine의 설치 계정으로 쓴다. 막혔던 쓰기가 풀리니, 올리기 전에 routine을 둔 에이전트의 push 정책과 머지 스위치를 한 번 확인해 둔다.
  - routine이 연 세션의 `call_mcp`·`request_push` receipt와 감사 기록에는 그 routine과 회차 id가 `routine_id`, `routine_run_id`로 남는다. 감사 기록 화면의 누가 칸은 "routine 이름, 에이전트 이름"으로 보이고, 지운 routine은 id로 보인다. 사람이 직접 보낸 턴의 기록에는 싣지 않고, 회차보다 앞선 턴이나 실행 중 턴이 없는 호출에도 싣지 않는다.
  - 에이전트가 스스로 이어 가는 턴은 그 턴 앞에서 에이전트 자신이 아닌 마지막 입력으로 판단한다. routine 턴 뒤라면 승인 카드가 routine 턴처럼 그 에이전트의 관리자에게 가고(`scheduled` 자리) 설치 계정으로 쓴다. 승인할 사람이 없으면 곧바로 `NO_APPROVER`로 거절하는 것은 그대로다. 사람이 한 말 뒤라면 그 사람의 일이라 그 사람으로 쓰고, 카드에는 그 사람이 답하며 에이전트 관리자도 그 사람이 시작한 세션과 같게 답한다.
  - 답이 없으면 세션이 멈추는 것은 그대로이고, **회차 기록**의 그 회차 줄에 "승인이나 답을 기다리며 멈췄습니다"가 보인다. 그 세션이 멈춰 있어서 건너뛴 다음 회차(`previous_run_open`, `thread_work_stopped`)에도 같은 까닭이 남고, 처음 도는 스레드 routine이 건너뛴 회차에도 보인다. routine의 일이 낸 요청만 센다. 사람의 턴이 낸 요청 때문에 멈춘 것은 그 사람이 답할 일이라 보이지 않는다. 승인 요청뿐 아니라 에이전트의 질문도 같은 말로 보인다.
  - migration `0654_routine_run_awaiting_input`이 `routine_runs`에 `awaiting_input` 칸(기본 false) 하나를 더한다. 옛 행은 채우지 않는다. 앞 판의 `0619`가 더한 `github_write_blocked_at` 칸은 지우지 않지만 더는 쓰지 않는다.
  - 올리는 순서는 상관없다. `GET /v1/routines/{id}`의 회차에 `paused_for_input`이, 감사 기록 행에 `routine`이, push 요청 receipt 결과에 `routine_id`·`routine_run_id`가 더해졌고 모두 없어도 되는 칸이다. 옛 응답은 새 web이 그대로 읽고(`github_write_blocked_at`은 계속 null), 옛 web이 새 api 응답을 엄격하게(개발) 읽으면 모르는 칸이라 거절하고 운영(off/warn)은 통과한다.
- **홈 채널의 첫 인사는 이제 slack worker가 올린다**(JeongJaeSoon/werft#3758). 게스트나 다른 조직 사람이 있는 채널에는 올리지 않아야 해서, 채널 멤버를 읽는 worker만 판정한다. api가 새 판이고 worker가 옛 판이면 첫 인사가 올라가지 않으므로 worker를 api보다 먼저(또는 함께) 올린다. 인사는 worker의 한 pass 안에 올라가고, 되돌리면 이전 동작으로 돌아간다.
- **콘솔에 모든 구성원이 읽는 팀 화면이 생겼다.** 사이드바 아래 내 이름 메뉴의 내 팀과 **모든 팀 보기**로, 휴대폰에서는 **더보기**의 **내 팀**으로 연다. 할 일은 없다.
  - 팀이 맡은 에이전트는 화면에서 그 팀 사람과 admin에게만 보인다.
  - 팀을 만들고 팀원을 바꾸는 곳은 그대로 **구성원 > 팀**이다.
  - 팀 역할 `lead`의 화면 이름이 **팀 관리자**에서 **리드**(Lead, リード)로, `member`의 한국어 화면 이름이 **구성원**에서 **멤버**로 바뀐다. 권한은 그대로다.
- **api를 대화 runtime보다 먼저 올린다.** chart의 단계 순서가 이미 그렇다. 등록을 모르는 옛 api에는 runtime이 `CONVERSATION_RUNTIME_TOKEN`으로 돌고 경고 한 줄을 남긴다. `CONVERSATION_RUNTIME_TOKEN`은 이 릴리스에서도 api와 runtime에 그대로 두고, 다음 릴리스에서 뺀다.
  - Kubernetes: `conversationRuntime.enabled`를 켠 설치는 chart가 서비스 계정 `<release>-conversation-runtime`을 새로 만들고, runtime Pod에 토큰 볼륨을, api Pod에 자기 계정 토큰·클러스터 CA 볼륨을 붙인다. runtime이 release 네임스페이스에서 쓰던 `<release>-worker` 서비스 계정은 더 만들지 않는다. 새 Role은 없고 Kubernetes 1.21 이상이 필요하다.
  - Compose: `infra/compose.conversation-runtime.yml`이 볼륨 `conversation-runtime-enroll`을 api와 runtime에만 붙인다(runtime은 읽기 전용). 직접 만든 compose 파일은 같은 볼륨을 이 둘에만 붙이고 runtime에 `depends_on: api: condition: service_healthy`를 둔다.
- 새 이미지 전에 migration을 적용한다. `task_proposals`에 칸 셋을 더하고 대화 칸 넷이 NULL을 받게 한다. 행을 다시 쓰지 않고 색인은 CONCURRENTLY로 만든다. 이전 이미지로 돌아가려면 둘러보기 제안 행(`source_kind = 'look_around'`)이 없어야 한다.
- **둘러보기 routine을 쓰는 설치는 올리는 동안과 되돌린 뒤에 그 routine의 상세 화면이 열리지 않을 수 있다**(JeongJaeSoon/werft#3885, JeongJaeSoon/werft#3886). 회차가 도는 것과 새 까닭을 읽는 것이 이 판에 함께 들어왔다. `v0.6.15`의 api는 새 까닭(`unchanged`·`source_unreadable`·`awaited_input`)이 적힌 회차를 응답 검증에서 거절해, 그 routine의 상세가 500이 된다. 올리는 동안은 모든 api가 이 판이 되면 풀린다. 되돌리면 그 회차가 목록에 있는 동안 남고, 둘러보기 회차는 다시 돌지 않는다. 둘러보기 routine이 없는 설치는 해당하지 않는다.
- **둘러보기 routine 회차의 새 까닭 세 가지(`unchanged`·`source_unreadable`·`awaited_input`)를 이 판부터 읽는다**(JeongJaeSoon/werft#3885). 이 판의 둘러보기 회차는 `unchanged`(지난 회차 뒤 바뀐 것이 없어 열지 않음)·`source_unreadable`(읽을 수 없게 된 곳이 있어 건너뜀)을 적고, 회차 세션이 사람의 답을 기다리다 닫히면 `awaited_input`을 적는다. migration이 `routine_runs`에 `marks` 칸(빈 값 허용, 기본값 없음)을 더하고 까닭 CHECK를 넓힌다(NOT VALID로 더한 뒤 VALIDATE). 올릴 때 따로 할 일은 없다. 앞선 판으로 되돌려도 넓힌 CHECK와 새 까닭이 적힌 회차 행은 남는다.
- **하던 턴이 끊긴 Slack 작업 스레드에서 에이전트를 멘션만 하면 [이어서 하기]를 누른 것처럼 이어 간다.**(JeongJaeSoon/werft#3824) 올릴 때 따로 할 일은 없고, 옛 판으로 되돌릴 수 있다.
- **Slack 스레드에서 `@에이전트 !status`를 쓰면 그 작업이나 대화의 상태가 쓴 사람에게만 보인다.**(JeongJaeSoon/werft#3918) 올릴 때 따로 할 일은 없고, 옛 판으로 되돌릴 수 있다.
- **slack 역할이 알림 없이 도는 주기 pass를 2초가 아니라 10초마다 돈다.** Slack 이벤트 접수, turn 끝, outbox 글은 지금처럼 알림으로 바로 pass를 연다. 주기 pass가 맡는 일은 최대 10초 늦게 붙는다: 알림이 오지 않는 설치(transaction 모드 pooler를 거쳐 `Pass wake notices do not arrive on the listening connection` 경고가 남은 곳)의 모든 Slack 반응, 진행 메시지 고침, 잠시 붙잡아 둔 글 내보내기, 결정 없는 대화 turn의 다시 하기, 다시 보낼 때가 된 Slack 글과 이벤트, 긴급 정지가 끊은 실행 중 turn의 안내. 쉬는 pass가 1/5로 줄어 쉬는 DB 질의와 commit이 같이 준다. 새 env나 설정 키는 없고, 되돌리려면 이전 판으로 내린다.
- 지표 `werft_slack_uninstall_purges_overdue`가 0보다 크면 14영업일 삭제 약속을 넘길 수 있으니 이 값에 경보를 건다. reconciler 로그의 `Removed Slack install purge is overdue`에 어느 설치인지 남는다.
- 앱 삭제 뒤 세션의 완전 삭제는 `session-purge` 작업이 하므로, 이 작업(Helm `sessionPurge`, Compose `maintenance`)을 꺼 두지 않는다.
- 콘솔에서 Slack 앱을 지웠다가 새로 만드는 경우, 새 앱을 7영업일 안에 설치하지 않으면 그 에이전트의 앞 설치에서 온 내용이 지워진다.
- **에이전트 card에 선택 칸 `agents_md`(에이전트 지침)가 생겼다.** `POST /v1/agents`와 `PATCH /v1/agents/{id}`의 `card`로 저장한다. 크기 기준은 저장소 지침 파일과 같다. UTF-8 256 KiB를 넘으면 `400 BAD_REQUEST`로 거절하고, 40,000자를 넘으면 저장하되 응답에 새 선택 칸 `warnings: ["agents_md_long"]`를 싣는다. 지침만 바꾼 저장도 새 release를 만든다. 작업 세션에는 시스템 프롬프트로, 지침이 바뀌면 다음 턴의 입력 앞에 실린다. 대화 판단에는 아직 실리지 않는다. 칸이 없는 card는 content hash가 그대로다.
  - 이 두 경로는 워크스페이스 admin의 콘솔 세션이면 요청 본문을 320 KiB까지 받는다(그 밖에는 지금처럼 64 KiB). 공개 API listener의 본문 상한도 128 KiB에서 320 KiB로 올랐다. API 앞에 둔 reverse proxy·ingress의 본문 상한이 320 KiB보다 작으면 큰 지침 저장이 proxy에서 끊기니 맞춘다.
  - api를 web보다 먼저 올리고, api 복제가 여럿이면 한 번에 올린다. 앞선 api는 `agents_md`가 든 card를 읽지 못해 그 에이전트의 상세 조회와 저장이 실패한다.
  - 앞선 control-host로 되돌리기 전에 `agents_md`를 저장한 에이전트가 없는지 본다. 있으면 그 에이전트를 앞선 api가 읽지 못한다.

## v0.6.15

- **깨지는 업그레이드 안내: `v0.6.14`에서 올린다. 순서는 migrate, control-host(api)와 scheduler·reconciler·slack(같은 판으로), egress proxy, conversation runtime과 worker 이미지, web이다. `v0.6.13` 이하에서 바로 올리지 않고 `v0.6.14`를 거친다.** 이 판에서 이 순서를 뒤집어야 하는 변경은 없다.
  - `v0.6.14`를 거친다. 이 판의 routine 회차는 대화 턴 큐에 `routine_run`·`scheduled` 값의 행을 쓰는데, 그 값을 읽는 규칙과 CHECK(migration `0521`)는 `v0.6.14`가 먼저 싣는다. `v0.6.12` 이하에서 바로 올리면 그 slack 역할이 routine의 Slack 글 행에서 Slack 보내기 단계 전체를 멈춘다. 되돌릴 때도 `v0.6.14`까지만 내린다(JeongJaeSoon/werft#3409, JeongJaeSoon/werft#3415).
  - api는 egress proxy보다 먼저 또는 함께 올린다. 옛 api는 새 proxy가 따르는 grant 표시와 허용 주소를 주지 않아, 섞인 동안 목록 주소와 credential 주소의 연결이 거절된다. Kubernetes는 egress proxy를 먼저 올리므로 두 `helm upgrade` 사이에 그 연결이 거절된다. 토큰 없는 요청이 바닥 주소로 나가는 연결은 새 proxy가 옛 api에 물어 답을 못 받아 `503`으로 끊긴다(JeongJaeSoon/werft#3439, JeongJaeSoon/werft#3456, JeongJaeSoon/werft#3488, JeongJaeSoon/werft#3500, JeongJaeSoon/werft#3516).
  - api와 scheduler는 같은 판으로 올린다. 한쪽만 새 판이면 배경 작업을 남긴 쉬는 worker의 자리 넘김이 일어나지 않을 뿐 다른 동작은 그대로다(JeongJaeSoon/werft#3546).
  - worker 이미지는 api보다 먼저 올리지 않고, egress proxy와 같은 판으로 올린다. 이 판의 api가 worker의 다시 확인 알림 세 종류를 알아보고, 새 worker가 옛 api에 `storage_unavailable` 턴을 닫으면 옛 api는 세션을 `recovery_required`로 둔다. proxy가 옛 판이면 객체 저장소가 답하지 않은 턴이 `409 CHECKPOINT_UNAVAILABLE`로 남는다(JeongJaeSoon/werft#3494, JeongJaeSoon/werft#3668).
  - web은 api, worker, egress proxy를 올린 뒤에 올린다. 새 web이 읽는 칸과 route가 옛 api에 없어, 섞인 동안 관리자 종료, 긴급 정지, 사용량 탭, 에이전트 보안 수준, 허용 주소의 메서드·경로 칸이 비어 보이거나 읽기 실패로 나온다(JeongJaeSoon/werft#3527, JeongJaeSoon/werft#3533, JeongJaeSoon/werft#3576, JeongJaeSoon/werft#3723, JeongJaeSoon/werft#3590).
  - 모든 api 복제본에 같은 conversation runtime 열쇠(`CONVERSATION_RUNTIME_TOKEN`, `CONVERSATION_RUNTIME_TOKEN_PREVIOUS`)를 둔다. 서로 다른 값으로 뜬 api가 둘이면 나중에 뜬 쪽의 값이 정한다(JeongJaeSoon/werft#3461).
- **운영자가 할 일: Compose 설치는 올리기 전에 `EGRESS_AUTHORIZER_TOKEN`과 `POSTGRES_APP_PASSWORD`를 새로 만든다. `infra/compose.core.yml`에 적힌 로컬 스택용 기본값 그대로면 api가 시작을 거절한다**(JeongJaeSoon/werft#3524). `INSTALLATION_PROFILE=test`인 시험 스택은 거절하지 않는다. `POSTGRES_APP_PASSWORD`를 바꾸면 migrate를 다시 돌린다.
- **운영자가 할 일: Kubernetes(chart) 설치는 올리기 전에 DBA가 role `werft_app`을 만들고 Secret에 `APP_DATABASE_URL`을 더한다. 없으면 migrate Job이 `APP_DATABASE_URL is required`로 실패해 업그레이드가 멈추고 앞선 release가 그대로 돈다**(JeongJaeSoon/werft#3517). 앱은 이제 표의 주인이 아니라 행 권한만 가진 이 role로 붙는다. `werft_app`에 손으로 권한을 준 설치는 migrate가 허용 밖 권한을 대며 멈추니 그 메시지의 `REVOKE` 문을 실행한 뒤 다시 올린다. 새 Kubernetes 설치는 worker를 `<release namespace>-workers` namespace에서 돌린다. 기존 설치는 `worker.namespace.name`을 정하기 전까지 그대로다(JeongJaeSoon/werft#3530, JeongJaeSoon/werft#3698).
- **운영자가 할 일: env가 콘솔의 실행 설정으로 옮겨진다. migrate가 저장한 값이 없을 때 한 번 옮겨 담고, 역할들은 그 env를 읽지 않는다.** 이름과 기본값은 `packages/contracts/src/api/installation-config.ts`의 값이다.
  - api: `SSE_REPLAY_MAX_BYTES` → `event_replay_batch_bytes`(1–16777216, 기본 1048576), `TRACE_CONTENT_MODE` → `trace_content_mode`(`full`·`metadata`, 기본 `full`), `TRACE_CONTENT_MAX_BYTES` → `trace_content_bytes`(1–1048576, 기본 32768), `TRACE_INGEST_MAX_REQUEST_BYTES` → `trace_ingest_request_bytes`(1–67108864, 기본 4194304), `TRACE_INGEST_MAX_BYTES_PER_MIN` → `trace_ingest_bytes_per_minute`(1–1073741824, 기본 33554432), `TRACE_MAX_BYTES_PER_TRACE` → `trace_bytes_per_trace`(1–1073741824, 기본 20971520). 자기 Compose 파일로 migrate를 띄우는 설치는 migrate `environment`에 다섯 `TRACE_*`를 `${이름:-}` 꼴로 더한다. `TRACE_CONTENT_MODE=metadata`를 빠뜨리면 내용이 수집기로 간다(JeongJaeSoon/werft#3425).
  - slack role과 api: `SLACK_ROLE_INPUT_HOLD_SEC` → `slack_input_hold_sec`(1–86400초, 기본 3600), `SLACK_ROLE_TASK_REPLY_WAIT_SEC` → `slack_task_reply_wait_sec`(0–3600초, 기본 30), `PACKAGES_MIN_RELEASE_AGE_DAYS` → `packages_min_release_age_days`(0–3650일, 기본 7). 자기 Compose 파일로 migrate를 띄우는 설치는 셋을 `${이름:-}` 꼴로 더한다(JeongJaeSoon/werft#3431).
  - egress proxy와 migrate: `EGRESS_PACKAGES_REDIRECT_ALLOWLIST` → 실행 설정 "패키지 다운로드 주소"(`packages_redirect_hosts`). `v0.6.13`보다 앞선 판에서 바로 올리면 옛 값이 옮겨지지 않으니 올린 뒤 콘솔에서 저장한다(JeongJaeSoon/werft#3439).
  - 값이 범위 밖이면 옮기지 않고 그 키를 막는다. 막힌 동안 이벤트 스트림과 트레이스 요청은 `503`, packages grant는 `503`, slack role의 pass는 실패로 끝난다. 콘솔에서 값을 저장하면 풀린다. Compose의 api·slack 줄과 values의 값은 되돌릴 때 앞선 역할이 읽으므로 지우지 않는다.
- **운영자가 할 일: egress proxy가 `EGRESS_ALLOWLIST`, `EGRESS_PRIVATE_ALLOWLIST`, `EGRESS_CREDENTIAL_ALLOWLIST`, `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`를 읽지 않고 `WORKER_GATEWAY_URL` 없이 뜨지 않는다.** 자기 Compose 파일로 egress proxy를 띄우는 설치는 그 `environment`에 `WORKER_GATEWAY_URL: ${WORKER_GATEWAY_URL:-http://api:3200}`과 `TRACE_INGEST_URL: ${TRACE_INGEST_URL:-}`을 더한다. api가 시작할 때 `EGRESS_PRIVATE_ALLOWLIST`를 모든 워크스페이스의 사설 허용 주소로 한 번 옮기고(`EGRESS_ALLOWLIST`는 `v0.6.13`부터 migrate가 옮긴다), 옮긴 뒤 Compose env와 Helm `config.egress`의 네 목록을 지운다. 저장소가 하나라도 있으면 그 git host(`github.com:443` 등)는 저장소 연결로 열리니, 기존 허용 주소에 있던 그 행은 막힌다(JeongJaeSoon/werft#3488, JeongJaeSoon/werft#3500).
- **운영자가 할 일: `HEARTBEAT_TTL_SEC`와 Helm `config.heartbeatTtlSec`가 없어지고 worker lease는 코드에 고정된 30초다**(JeongJaeSoon/werft#3490). 30초가 아닌 값을 주고 있었다면 올린 뒤에는 30초로 돈다. 남은 이름은 기동 때 경고 한 줄만 남는다. `v0.6.14`에서 콘솔 실행 설정으로 옮긴 다섯 env와 처음 옮긴 열한 env(`v0.4.0`)도 이 판의 migrate가 더는 옮기지 않으니, `v0.6.14` 또는 `v0.4.0` 이후 판을 한 번 거치지 않았다면 올린 뒤 콘솔에서 저장한다(JeongJaeSoon/werft#3441, JeongJaeSoon/werft#3544).
- **운영자가 할 일: 쉬는 작업자 대기 시간(`worker_idle_sec`)의 기본값이 1800초에서 120초로 바뀐다.** 콘솔 실행 설정에 값을 저장한 설치는 그대로다. 저장한 적 없는 설치는 올린 뒤 새로 뜨는 worker부터 답이 끝나고 2분 동안 입력이 없으면 내려가고, 다음 메시지는 저장한 곳에서 이어 가며 첫 반응이 약 3초 늦다. 30분을 유지하려면 설정 > 워크스페이스 > 실행 설정에서 `worker_idle_sec`를 1800으로 저장한다(JeongJaeSoon/werft#3469).
- **운영자가 할 일: 로그인과 API key에 종류별 최대 수명이 생긴다. 올린 날 90일이 넘은 로그인은 다음 요청에서 다시 로그인하고, 만료를 비워 발급하던 key는 이제 90일 뒤에 만료되며, 만료를 정해도 최대 수명(개인·에이전트·운영자 key 기본 365일)을 넘지 못한다.** 365일보다 뒤의 `expires_at`을 보내던 호출은 `400`을 받는다. 이미 있는 key는 올려도 달라지지 않고, admin이 설정에서 적용해야 30일 뒤 만료가 붙는다. 전처럼 두려면 admin이 `PATCH /v1/credential-lifetimes`에 해당 종류의 값(예: `{"web_session_max_days": null}`)을 `null`로 저장한다(JeongJaeSoon/werft#3526, JeongJaeSoon/werft#3631, JeongJaeSoon/werft#3670).
- **운영자가 할 일: `CONVERSATION_RUNTIME_TOKEN`이나 `CONVERSATION_RUNTIME_TOKEN_PREVIOUS`가 세션 자격의 접두어 `wsc_`로 시작하면 api가 시작하지 않으니 올리기 전에 값을 바꾼다. 새 세션부터 `NODE_EXTRA_CA_CERTS`·`SSL_CERT_FILE`·`GIT_SSL_CAINFO`·`CURL_CA_BUNDLE`·`REQUESTS_CA_BUNDLE`은 Werft가 정하는 예약 이름이 되니, 에이전트 환경 변수나 이미지로 사설 CA를 이 변수로 넣어 두었다면 올리기 전에 이미지의 시스템 루트에 넣는다**(JeongJaeSoon/werft#3461, JeongJaeSoon/werft#3579).
- **운영자가 할 일: API key로 부르던 경로 가운데 사람 로그인 세션 전용으로 닫힌 것이 있다. 개인·에이전트·운영자 key로 부르면 본문을 읽기 전에 `403`(`details.reason_code: web_session_required`)이다.** 에이전트·워크스페이스 설정 읽기, routine 만들기·미리보기·멈춤·재개, 세션 이름 바꾸기와 세션 주변 읽기·GitHub 작업, 팀·성과 규칙·사용량 읽기가 해당하고, SDK `limits.get`은 지워졌다. 운영자 CLI `keys create --workspace <id> --personal <user_id>`도 없어졌으니 개인 key는 그 사람이 콘솔(개인 설정 › API 키)에서 만든다. 올리기 전에 스크립트가 부르는 경로를 이 항목의 PR 목록과 맞춰 본다(JeongJaeSoon/werft#3713, JeongJaeSoon/werft#3721, JeongJaeSoon/werft#3727, JeongJaeSoon/werft#3728, JeongJaeSoon/werft#3699).
- **운영자가 할 일: 감사 기록을 보존 기간(`audit_retention_days`)이 지나도 DB에서 지우지 않으므로 DB 디스크와 백업이 감사 행만큼 계속 커진다. 올리기 전에 디스크 여유를 본다**(JeongJaeSoon/werft#3630). 올리는 도중 앞선 판 reconciler가 막힌 주소 지우기에서 권한 오류(`42501`)로 pass를 실패로 끝낼 수 있으니 migrate가 끝나면 control-host를 곧바로 올린다.
- **운영자가 할 일: 자기 Compose 파일로 api를 띄우는 설치는 api 서비스 환경에 `EXECUTION_BACKEND: local_docker`를 더한다.** 저장소의 Compose 파일을 그대로 쓰는 설치는 할 일이 없다. Helm에서는 `api.extraEnv`, `scheduler.extraEnv`, `config.limits` 어디에든 `EXECUTION_BACKEND`, `EXECUTION_K8S_WORKER_RUNTIME_CLASS`, `EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS`를 적으면 렌더가 거절되니 그 줄을 지우고 RuntimeClass 이름은 `worker.runtimeClassName`과 `worker.vm.runtimeClassName`에 적는다(JeongJaeSoon/werft#3723, JeongJaeSoon/werft#3726).
- **운영자가 할 일: routine이 보낸 턴의 GitHub push·PR은 이 판에서 막혀 있고 다음 판에서 사람 세션과 같은 길로 연다.** 이 판에서 routine 세션은 GitHub을 읽을 수 있다. routine이 보낸 턴의 쓰기(push 요청, PR 열기·고치기·댓글·닫기·머지, workflow 실행, 리뷰)는 막히고, 사람이 그 세션에 보낸 턴은 그 사람으로 쓴다(JeongJaeSoon/werft#3647).
- **운영자가 할 일: migration 53개(`0522`~`0624`)가 돈다. 큰 표를 다시 쓰는 것은 없다. 잠금을 얻지 못해 실패하면 migrate를 다시 돌린다.** 아래 한 줄이 번호 하나다. "30초"는 `lock_timeout` 30초로, 잠금을 그 안에 얻지 못하면 실패한다. "새 표"는 기존 표를 잠그지 않는다.
  - `0522_conversation_turn_repository_reads`: 새 표. `lock_timeout` 30초. 기다릴 잠금 없음.
  - `0523_conversation_follow_ups`: 새 표와 색인. 30초. 기다릴 잠금 없음.
  - `0524_operator_rate_priced_by`: `conversation_calls`·`provider_usage`에 CHECK 둘을 `NOT VALID`로 걸고 따로 검증. 30초. 걸 때만 두 표의 잠금을 기다리고, 검증은 쓰기를 막지 않는다.
  - `0525_turn_forward_allowed`: `turns`에 빈 열. 30초. `turns`의 열린 transaction 뒤에서 기다린다.
  - `0526_attempt_forward_allowed`: `attempts`에 빈 열. 30초. `attempts`의 열린 transaction 뒤에서 기다린다.
  - `0527_routine_failed_run_reasons`: `routine_runs` CHECK를 `NOT VALID`로 걸고 따로 검증. 30초.
  - `0528_conversation_runtime_tokens`: 새 표와 색인. `lock_timeout` 없음. 기존 표를 건드리지 않아 기다릴 잠금 없음.
  - `0529_conversation_turn_queue_runtime_token`: `conversation_turn_queue`에 빈 열. 30초.
  - `0530_scheduler_pass_totals`: 새 표. 30초. 기다릴 잠금 없음.
  - `0531_cut_turn_retry`: `turns` CHECK를 `NOT VALID`로 걸고 따로 검증하고, `worker_credentials`에 빈 열. 30초. 검증은 `turns`를 한 번 읽되 쓰기를 막지 않는다.
  - `0532_session_owner_awaiting_input_idx`: `sessions`에 `CONCURRENTLY`로 색인(transaction 없이). 30초. 쓰기를 막지 않는다.
  - `0533_session_count_samples`: `execution_queue_samples`에 열 넷. 30초.
  - `0534_provider_line_owner`: `provider_call_line`에 빈 열과 새 표 `provider_line_outs`. 30초.
  - `0535_worker_credentials_egress_address_index`: `worker_credentials`에 `CONCURRENTLY`로 색인(transaction 없이). `lock_timeout` 없음. 쓰기를 막지 않고, 색인을 만들기 전 열린 transaction이 끝나기를 기다린다.
  - `0536_agent_emergency_stop`: `agents`에 열 셋과 CHECK 둘. 30초. 작은 표이고 CHECK는 바로 검사한다.
  - `0537_credential_lifetimes`: `login_settings`에 상수 기본값의 열 다섯과 CHECK. 30초. 한 줄짜리 표라 행을 다시 쓰는 비용이 없다.
  - `0538_execution_revoked_by`: `sessions`에 빈 열과 CHECK를 `NOT VALID`로 걸고 따로 검증. 30초. `sessions`의 열린 transaction 뒤에서 기다린다.
  - `0539_session_admin_stop`: `sessions`에 빈 열. 30초. `sessions`의 열린 transaction 뒤에서 기다린다.
  - `0540_conversation_repository_read_tallies`: 새 표. 30초. 기다릴 잠금 없음.
  - `0541_new_session_share_scope`: `memberships`에 빈 열과 CHECK. 30초. CHECK는 바로 검사해 `memberships`를 한 번 읽는다.
  - `0542_budget_agent_account`: `budget_accounts`·`budget_limits`에 CHECK 둘을 `NOT VALID`로 걸고 따로 검증. 30초.
  - `0543_launch_seat_handover`: `worker_launches`에 열 둘과 `CONCURRENTLY` 색인(transaction 없이). 30초.
  - `0545_checkpoint_context_retired`: `checkpoints`에 빈 열. 30초. `checkpoints`의 열린 transaction 뒤에서 기다린다.
  - `0546_attempt_egress_ca_fingerprints`: `attempts`에 빈 열. 30초.
  - `0547_egress_denial_reasons`: `egress_denials`에 빈 열 셋과 CHECK를 `NOT VALID`로 걸고 따로 검증. 30초.
  - `0548_egress_allow_request_denied_methods`: `egress_allow_request_agents`에 빈 열. 30초.
  - `0549_egress_accesses`: 새 표 둘, `egress_denials`에 상수 기본값의 열 하나와 CHECK(`NOT VALID`, 검증은 하지 않음). 30초.
  - `0551_session_forked_from_idx`: `sessions`에 `CONCURRENTLY`로 색인(transaction 없이). 30초. 쓰기를 막지 않는다.
  - `0562_thread_personal_sessions`: 새 표. 30초. 기다릴 잠금 없음.
  - `0563_slack_people_kinds`: 새 표 둘. 30초. 기다릴 잠금 없음.
  - `0564_mcp_connection_subjects`: `workspace_mcp_connections` CHECK를 `NOT VALID`로 걸고 따로 검증. 30초.
  - `0572_audit_export_marks`: 새 표 넷과 순번, 함수 여럿, 감사 표 다섯(`receipts`, `authz_decisions`, `tool_call_audits`, `egress_denials`, `egress_accesses`)에 trigger 하나씩(transaction 없이, 문장마다 따로 commit). 30초. trigger를 거는 동안 그 표의 쓰기가 잠깐 기다릴 수 있다. 감사 내보내기를 켜기 전에는 trigger가 아무것도 쓰지 않는다.
  - `0573_channel_introductions`: 새 표. 30초. 기다릴 잠금 없음.
  - `0574_audit_export_start_clock_margin`: 함수 하나를 바꿀 뿐 migration은 표를 잠그지 않는다. migration에 `lock_timeout`은 없고, 함수에 200ms가 걸려 있다. 함수 안의 `LOCK TABLE`은 감사 내보내기를 켤 때 돈다.
  - `0575_api_key_lifetime_applied`: `api_keys`에 빈 열. 30초. `api_keys`의 열린 transaction 뒤에서 기다린다.
  - `0581_scheduler_pass_failed`: `scheduler_pass_totals`에 상수 기본값의 열. 30초. 작은 표.
  - `0582_audit_rows_kept`: 감사 행을 지우던 함수 둘을 아무것도 지우지 않게 바꾼다. `lock_timeout` 없음. 표를 잠그지 않는다.
  - `0586_mcp_connection_auth_kinds`: `workspace_mcp_connections`·`workspace_mcp_servers`에 열 둘과 CHECK 셋을 `NOT VALID`로 걸고 따로 검증. 30초.
  - `0595_events_wakeup_idx`: `events`에 `CONCURRENTLY`로 부분 색인(transaction 없이). 30초. 쓰기를 막지 않는다. 얻지 못하면 실패하니 migrate를 다시 돌린다.
  - `0596_mcp_account_asks`: 새 표와 색인. 30초. 기다릴 잠금 없음.
  - `0597_team_managing_slack_channel`: `member_teams`에 빈 열과 CHECK를 `NOT VALID`로 걸고 따로 검증. 30초.
  - `0599_worker_startup_totals`: 새 표. 30초. 기다릴 잠금 없음.
  - `0602_audit_nothing_dropped`: `authz_decisions`에 상수 기본값의 열, `egress_denials`에 열 셋과 `CONCURRENTLY` 색인(`NULLS NOT DISTINCT`), 새 표 `authz_decision_repeats`와 trigger, 감사 내보내기 표시 함수 교체(transaction 없이). 30초. 색인은 쓰기를 막지 않는다.
  - `0607_channel_introduction_turns`: `channel_introductions`에 열 7개, `conversation_turns`·`slack_outbox`에 CHECK를 `NOT VALID`로 걸고 따로 검증, `channel_introductions`에 색인과 `UPDATE` 한 문장(작은 표). 30초.
  - `0612_routine_look_around`: `routines`에 열 둘과 CHECK. 30초. CHECK는 바로 검사해 `routines`를 한 번 읽는다(작은 표).
  - `0615_turn_settled_totals`: 새 표와 `turns`의 trigger 넷, 그리고 한 번의 backfill. 30초. 올릴 때 한 번 `turns`에 `SHARE ROW EXCLUSIVE` 잠금을 잡고 모든 턴을 읽어, 그동안 턴 쓰기가 기다린다(PGlite 시험에서 턴 150만 개에 1.3~1.6초). 30초 안에 잠금을 얻지 못하면 실패하니 migrate를 다시 돌린다.
  - `0616_api_connections`: 새 표 다섯과 색인. 30초. 기다릴 잠금 없음.
  - `0619_routine_run_github_write_blocked`: `routine_runs`에 빈 열. `lock_timeout` 없음. `routine_runs`의 열린 transaction이 끝나기를 기다리고, 그동안 그 표의 새 질의도 기다린다. 표는 작다.
  - `0620_conversation_shadow_day`: `agents`에 열 둘(상수 기본값)과 기본값 변경. 30초.
  - `0621_publish_notice`: `slack_apps`·`slack_outbox`에 열 둘과 CHECK 둘을 `NOT VALID`로 걸고 따로 검증. 30초.
  - `0622_worker_launch_runtime`: `worker_launches`에 빈 열과 CHECK를 `NOT VALID`로 걸고 따로 검증. 30초.
  - `0623_agent_security_level`: `agents`에 기본값 `standard`의 열과 CHECK를 `NOT VALID`로 걸고 따로 검증. 30초. 행을 다시 쓰지 않는다.
  - `0624_launch_plans`: 새 표 `launch_plans`와 색인·trigger, `worker_launches`에 빈 열과 외래 키(`NOT VALID` 뒤 검증). 30초.

이 판은 egress proxy가 읽던 주소 목록들을 API의 설정으로 옮기고, 이벤트 크기·Slack 기다림 같은 env 여럿을 콘솔 실행 설정으로 옮긴다(JeongJaeSoon/werft#3425, JeongJaeSoon/werft#3431, JeongJaeSoon/werft#3439, JeongJaeSoon/werft#3488, JeongJaeSoon/werft#3500). 로그인과 API key에 종류별 최대 수명이 생기고(JeongJaeSoon/werft#3526), API key로 부를 수 있는 경로가 허용 표 한 곳으로 정해진다(JeongJaeSoon/werft#3713). 에이전트에 긴급 정지와 보안 수준이 생기고(JeongJaeSoon/werft#3521, JeongJaeSoon/werft#3723), 감사 기록은 보존 기간이 지나도 지우지 않는다(JeongJaeSoon/werft#3630). Kubernetes 설치의 앱은 표의 주인이 아니라 행 권한만 가진 role로 DB에 붙고(JeongJaeSoon/werft#3517), 새 설치는 worker를 따로 둔 namespace에서 돌린다(JeongJaeSoon/werft#3530). 밖에 닿은 흔적 없는 끊긴 턴은 세 번까지 스스로 다시 돌고(JeongJaeSoon/werft#3467), routine은 Slack 스레드와 둘러보기 종류까지 돈다(JeongJaeSoon/werft#3409, JeongJaeSoon/werft#3645). 이 판에는 migration `0522`~`0624`가 있다. 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **보안 수준 `standard`는 어느 설치에서나 고를 수 있고, 설치에 런타임이 준비되지 않은 `highest`로 바꾸는 요청만 거절한다. Docker Compose 설치는 표준 런타임이 준비되지 않은 설치로 본다.** `PATCH /v1/agents/{id}`는 `reduced`와 `standard`를 늘 받고, `highest`만 `worker.vm.runtimeClassName`을 채운 설치에서 받는다. 아닌 설치는 `400`과 `isolation_level_unavailable`로 거절하고, 에이전트가 이미 가진 수준을 다시 보내는 요청은 거절하지 않는다. 그래서 `standard` 런타임(`worker.runtimeClassName`)이 빈 Kubernetes 설치에서도 `reduced`로 낮춘 에이전트를 `standard`로 되돌릴 수 있다. 준비된 런타임은 RuntimeClass 이름 둘만 보고 정하므로, Docker Compose 설치는 `standard`와 `highest` 모두 준비되지 않은 것으로 본다. worker를 띄울 때 수준을 읽는 판부터는 표준 런타임이 준비되지 않은 설치에서 `standard` 에이전트의 worker가 `reduced`로 뜬다.
- **Kubernetes(chart) 설치의 앱이 표의 주인이 아니라 행 권한만 가진 role `werft_app`으로 DB에 붙는다.** 전에는 migrate Job과 앱(api·scheduler·reconciler·slack·metrics·CronJob·끊긴 turn hook)이 같은 Secret 키 `DATABASE_URL`을 받아, 앱을 거쳐 DB에 닿은 SQL이 표를 바꾸거나 지우고 감사 행(`authz_decisions`, `tool_call_audits`, `receipts`)을 지우거나 고칠 수 있었다. 이제 앱은 새 Secret 키 `APP_DATABASE_URL`을 자기 `DATABASE_URL`로 받고, `DATABASE_URL`은 migrate와 업그레이드 전 검사만 쓴다. migrate는 migration 뒤 매번 Compose와 같은 권한을 `werft_app`에 준다. Compose 설치는 달라지는 것이 없다.
- **admin이 콘솔에서 로그인·API key 최대 수명을 고치고 만료 없는 key에 적용한다.**(JeongJaeSoon/werft#3670) 설정 > 워크스페이스 > 로그인에 다섯 종류의 최대 수명이 날수로 보이고, 제한 없음은 주황 알약으로 보인다. 그 아래 이미 있는 키에도 적용에서 옮길 key의 수와 마지막 사용을 먼저 보고, 확인한 뒤에만 30일 뒤 만료를 준다. admin의 key 목록에는 만료가 없거나 오늘 발급한 key가 받을 수 있는 날보다 만료가 먼 key에 최대 수명 밖 표시가 붙고, 관리자가 적용한 key는 key 목록에 그렇게 보이고, 홈의 확인할 항목에는 admin에게만 보인다(member는 key 목록에서 본다).
- **로그인과 API key에 종류별 최대 수명을 둔다.**(JeongJaeSoon/werft#3526) 설치 설정에 로그인(기본 90일), 개인·에이전트·운영자 key(기본 365일), 조직 관리 key(기본 90일, 아직 발급하지 않음)의 최대 날수가 생긴다. admin이 로그인 세션으로 `GET`·`PATCH /v1/credential-lifetimes`로 읽고 바꾸며(1~365일, `null`은 제한 없음, 조직 관리 key는 `null`을 받지 않는다), 바꿀 때마다 앞 값과 뒤 값을 담은 `set_credential_lifetimes` receipt가 남는다. 환경 변수로는 정하지 않는다.
  - 로그인은 14일 동안 쓰지 않으면 끝나는 것에 더해, 얼마나 쓰든 로그인한 때부터 센 최대 수명에서 끝난다. 값은 요청마다 읽어 낮추면 바로 듣는다.
  - key는 발급할 때 만료를 찍는다. 만료를 비우면 90일(최대 수명이 더 짧으면 그 값)로 채우고, 최대 수명보다 긴 만료는 `400 BAD_REQUEST`(`details.reason_code: expires_beyond_max`, `details.max_days`)로 거절한다. 인증할 때는 다시 계산하지 않는다.
- **admin이 만료 없는 API key에 최대 수명을 적용할 수 있다.**(JeongJaeSoon/werft#3631) `GET /v1/credential-lifetimes/existing-keys`가 옮길 개인·에이전트 key의 종류별 수와 그중 가장 최근에 쓴 때, 만료 없는 운영자 key의 수를 보여 주고, `POST /v1/credential-lifetimes/existing-keys/apply`가 그 워크스페이스에서 폐기되지 않고 만료 없는 key에 그때부터 30일 뒤 만료를 준다. 이미 있는 key에는 종류의 최대 수명과 상관없이 30일 유예를 주고, 새로 발급하는 key는 최대 수명을 따른다. 제한 없음인 종류, 이미 만료가 있는 key, 운영자 key는 그대로다. 옮긴 key는 key 목록에 `lifetime_applied_at`을 싣고, 옮긴 key가 있으면 `apply_credential_lifetimes` receipt가 남는다. 로그인한 admin만 할 수 있다.
- **마스터 키(`PLATFORM_SECRET_KEY`)를 바꾸는 운영자 명령 `master-key-rewrap.ts`를 더한다**. 옛 키와 새 키를 파일 두 개로 받아, 저장한 연동 비밀(`secret_values`), 설치 CA의 개인 키(`egress_cas`), 대화 큐에 선 turn(`conversation_turn_queue`)을 새 키로 다시 싼다. api와 slack을 멈춘 채 돌린다. 행마다 트랜잭션 하나로 쓰고 새 키로 이미 열리는 행은 건너뛰어, 끊겼으면 다시 돌려 이어 간다. 저장한 비밀이나 CA 키 가운데 두 키 어느 것으로도 열리지 않는 행에서는 멈추고(종료 코드 1, 표 이름과 행 id만), 열리지 않는 큐 turn은 건너뛰고 그 수와 id를 적는다. 끝에 모든 행이 새 키로 열리는지 다시 확인한다. 출력은 표마다 다시 싼 수·건너뛴 수와 시각을 담은 JSON 한 줄이며, 키·키 파일 경로·값은 찍지 않는다. 절차는 운영 문서 "장애 복구 (세션 · 로그인)"의 "3. 마스터 키 바꾸기" 절에 있다.
  - 키를 바꾸면 진행 중이던 SSO 로그인과 Slack·GitHub 계정 연결, 로그인 실패 횟수 창이 다시 시작된다. 이미 로그인한 콘솔 세션은 키와 상관없어 그대로 남는다.
  - 키를 바꾸는 동안 api를 멈추면, 다음 turn은 실행되지 않고 끝날 수 있다. 그런 turn은 다시 보낸다: 두 키 어느 것으로도 열리지 않아 건너뛴 turn(`skipped_turn_ids`), 쓸 수 있는 기한(칼럼 `usable_until`)이 지난 turn, 가져갈 기한이 지나 `not_taken`으로 끝난 turn(사람이 보낸 turn은 30분, overheard·operator·follow-up·routine turn은 30초를 기다린다), 실행 중이던 turn이 lease가 끝나 `lease_expired`로 끝난 경우. 나머지 큐 turn은 새 키로 열려 차례로 답한다.
  - 다시 싸지 못한 저장 연동 비밀(`secret_values`)과 설치 CA 개인 키는 새 키로 읽지 못한다. 그 행에서 종료 코드 1로 멈추면 뒤 행은 옛 키로 남으므로 종료 코드 0이 나오기 전에는 설치의 키를 바꾸지 않는다. 그때는 옛 키와 새 키를 바꿔 같은 명령으로 되돌리고(같은 행에서 종료 코드 1로 멈춘다), api와 slack을 옛 키로 띄워 콘솔이나 API로 그 행을 고친 뒤(연동 비밀은 다시 넣거나 지우고, CA 키는 `POST /v1/workspace/egress-ca/rotate`를 `mode: "now"`로 불러 다시 발급하되 고장 난 행이 `next`이면 `now`로 한 번 더 교체해야 그 키가 지워진다. 플랫폼이 만든 Slack 앱은 봇 토큰이면 다시 설치하고 서명·클라이언트 비밀이면 앱을 지우고 다시 만든다. 플랫폼 앱의 봇 토큰과 서명·클라이언트 비밀이 함께 고장 나도 지우기는 끝난다. Slack 앱 설정에서 봇 토큰을 직접 철회한 뒤 앱을 다시 만들고 다시 설치한다), api와 slack을 다시 멈추고 처음부터 다시 돌린다. 되돌리기를 끝낸 뒤에는 옛 키로 띄워도 된다.
  - 키 판 번호는 1 그대로이고 새 env나 설정 키는 없다.
- **관리자가 까닭을 적어 종료한 세션은 요청자가 재개하거나 `start_fresh`로 다시 시작할 수 없다**(JeongJaeSoon/werft#3527). `POST /v1/admin/sessions/{id}/terminate`로 멈춘 세션에 `POST /v1/sessions/{id}/resume`과 recovery decision의 `start_fresh`가 403 `FORBIDDEN`(`details.reason_code: "admin_terminated"`)으로 거절된다. 세션 요약·상세의 `admin_termination`이 언제(`at`)와 까닭(`reason`)을 보이고, 누가 멈췄는지는 보이지 않는다. 요청자가 스스로 멈추거나 종료한 세션은 지금처럼 재개된다. 웹 세션 목록에서 세션을 다 볼 수 있는 관리자가 열린 줄 끝의 단추로 까닭을 적어 멈출 수 있고, 멈춘 세션의 상세 화면은 글 칸을 끄고 그 에이전트와 새 세션만 둔다.
  - 이 판 전에 관리자가 종료한 세션은 재개를 거절하지 않는다. 그 세션들은 까닭이 남아 있지 않아 채우지 않는다.
- **workspace admin이 웹 로그인 세션으로 세션의 실행 권한을 회수하고 되돌린다**(JeongJaeSoon/werft#3518). `POST /v1/admin/sessions/{id}/execution-revocation`과 `POST /v1/admin/sessions/{id}/execution-restore`가 `{"reason": "..."}`를 받아, api 컨테이너 안의 `grants.ts revoke`·`restore`와 같은 일을 한다. 그 workspace의 세션만, 세션 id를 알 때만 되고, 공유 범위와 비공개 채널에 상관없이 된다. 응답과 기록에는 세션 id, 상태, 시각, 이유만 남고 세션 내용은 담기지 않는다. 회수 사건의 actor는 `admin`이고 누가 했는지는 권한 판정 기록에 남는다. API key로는 부를 수 없다. 운영자 명령은 그대로다.
- **호스트 운영자가 회수한 세션은 운영자만 복원한다**(JeongJaeSoon/werft#3518). admin이 그 세션의 복원을 부르면 409 `REQUEST_STALE`(`operator_revoked`)로 거절되고 아무것도 바뀌지 않는다. 이 판이 오기 전에 한 회수도 운영자의 회수로 본다. 운영자의 `grants.ts restore`는 누가 회수했든 그대로 된다.
- **회수·복원의 reason은 세션을 볼 수 있는 사람(member 포함)이 세션 이벤트로 읽는다**. 그 세션의 사람이 봐도 되는 말로 쓴다.
- **콘솔에서 에이전트를 긴급 정지하고 다시 켤 수 있다. 에이전트 설정 탭 위험 구역의 첫 줄이고, 그 에이전트의 관리자와 워크스페이스 관리자에게만 보인다.**(JeongJaeSoon/werft#3533) 멈출 때와 다시 켤 때 모두 이유를 적어야 한다. 멈춘 동안에는 에이전트 화면 머리 아래와 그 에이전트의 세션 화면에 누가, 언제, 왜 멈췄는지가 보인다. 에이전트 목록과 홈에는 "긴급 정지됨"(영어 "E-stop") 상태가 보인다.
  - `GET /v1/agents/{id}`과 `GET /v1/agents`가 정지 중인 에이전트에 `emergency_stop`(`stopped_at`, `stopped_by`, `reason`)을 싣는다. 에이전트를 읽을 수 있는 사람에게만 나간다. 정지가 아니면 null이다. 자기 에이전트를 읽는 에이전트 API key(`sessions:write`)에게는 `stopped_by`가 null이다. 언제·왜 멈췄는지만 받고 누가 멈췄는지는 받지 않는다.
  - 긴급 정지 중인 에이전트의 개요 "활성화" 단계와 상세 설정 카드 부제가 "일시 정지"가 아니라 긴급 정지라고 말한다.
  - 긴급 정지로 끊긴 턴의 대화 안 줄이 "채널이 다시 켜지면"이라고 채널 정지만 가정하던 것을, 채널 정지와 에이전트 정지 모두에 맞는 문장으로 바꿨다. 다시 켜진 뒤 일시 정지된 세션은 [다시 시작]으로 이어 가고, 아닌 세션은 바로 새 글을 받는다고 말한다.
- **Kubernetes 새 설치는 worker를 release namespace가 아닌 `<release namespace>-workers` namespace에서 돌린다.** scheduler가 Secret을 만들고 읽고 지우는 Role이 그 namespace에만 생겨, scheduler 권한으로 release namespace의 DB·OIDC·credential Secret에 닿지 않는다. worker NetworkPolicy가 허용하는 길(`egress-proxy`·`api`)은 worker namespace의 Pod에만 열린다.
  - 이 설정 전에 설치한 release는 업그레이드해도 worker를 release namespace에 둔다. 동작은 바뀌지 않는다. 다만 이 업그레이드에서 scheduler Deployment에 `EXECUTION_K8S_NAMESPACE`가 더해져 scheduler Pod가 한 번 다시 뜬다.
  - chart가 만드는 worker namespace에는 release namespace의 Pod Security Admission 라벨(`pod-security.kubernetes.io/*`)을 설치·업그레이드 때 읽어 옮겨 단다. worker는 release namespace에서 받던 수준을 그대로 받는다. `worker.namespace.podSecurity`로 정한 값은 옮긴 같은 이름의 값보다 먼저다.
  - worker namespace를 따로 둔 설치도 첫 설치부터 격리 점검(`<fullname>-isolation-check`)이 판정한다. release namespace의 hook Job `<fullname>-isolation-handoff`가 실행 때 Service 주소를 받아 worker namespace의 ConfigMap 하나로 넘기고, 점검은 그 주소로 시험한다. 그래서 worker namespace에 Role 하나(그 ConfigMap 하나의 get·patch만, Secret·Pod에는 닿지 않음)와 release namespace에 token을 mount하는 hook ServiceAccount 하나가 더해진다. worker Pod에는 token이 없고, 그 ConfigMap을 건드릴 길도 없다. 주소를 넘기지 못하면 `unproven`이고 로그가 넘김 Job을 가리킨다. render가 클러스터를 읽지 못하는 설치(`helm template`, GitOps)도 같은 길로 판정한다.
- **에이전트 하나의 일을 한꺼번에 멈추는 긴급 정지와 다시 켜기가 생겼다. 로그인한 워크스페이스 관리자와 그 에이전트의 관리자가 `POST /v1/agents/{id}/emergency-stop`으로 멈추고 `POST /v1/agents/{id}/reenable`로 다시 켠다.**(JeongJaeSoon/werft#3521) 둘 다 `reason`이 필수이고 영수증(`emergency_stop_agent`, `reenable_agent`)에 남는다. API key는 거절한다.
  - 멈출 때 그 에이전트의 열린 세션과 turn을 한 트랜잭션에서 멈춘다. 끊긴 turn은 세션 하나를 멈출 때 끝나는 turn과 같은 길로 해당 Slack 스레드에 알린다. 에이전트는 `paused`가 된다.
  - 정지 중에는 그 에이전트의 새 세션을 거절하고(409 `AGENT_NOT_RUNNABLE`), 그 세션의 메시지, resume, 복구 결정을 거절한다(403). 다시 켜도 멈춘 세션은 사람이 resume해야 이어지고, 취소된 일은 되살아나지 않는다.
  - 그 세션들이 기다리던 승인과 질문도 같은 트랜잭션에서 취소한다. 요청마다 까닭 `agent_emergency_stopped`를 단 실패 `answer` 영수증이 남고, 이미 나간 Slack 카드는 단추가 꺼지고 "에이전트가 긴급 정지되어 취소됨"으로 바뀐다. 취소된 요청에 답하면 다시 켠 뒤에도 409 `REQUEST_EXPIRED`(`reason_code: agent_emergency_stopped`)로 거절하고 아무것도 바꾸지 않는다. 세션 상세의 `emergency_stopped`가 정지 중인지 알려 주고, 정지 중에는 `start_fresh_available`이 false다.
  - 새 판으로 모두 올라간 뒤 정지가 기존 세션 입력과 resume까지 막는다. 올리는 동안 옛 판 pod는 정지된 에이전트의 기존 세션 입력과 resume을 받을 수 있다.
- **`scripts/local.sh`가 egress 판정기 토큰과 앱 DB 비밀번호를 compose의 공개 기본값으로 띄우지 않는다**(JeongJaeSoon/werft#3515). 셸과 `.env`에 `EGRESS_AUTHORIZER_TOKEN`·`POSTGRES_APP_PASSWORD`가 없거나 비어 있으면 `up`·`dev`·`reset`·`forget-lost-checkpoints`가 project마다 무작위 값을 만들어 상태 폴더(`AGENT_PLATFORM_STATE_DIR`, 기본 `~/.local/state/werft`)에 project마다 파일 둘(`<project>.EGRESS_AUTHORIZER_TOKEN`, `<project>.POSTGRES_APP_PASSWORD`, 권한 0600)로 두고 다음 실행에도 쓴다. 전에는 저장소에 적힌 `local-egress-authorizer-token-…`과 `dev-app`으로 떴다. 이미 데이터가 있는 project도 migrate가 띄울 때마다 앱 role 비밀번호를 맞추므로 할 일은 없다.
  - 그 파일을 읽지 못하거나 상태 폴더에 쓰지 못하면 아무것도 띄우거나 지우지 않고 멈춘다. 빈 파일은 새 값으로 다시 만든다.
  - 그 스택의 컨테이너를 `scripts/local.sh` 밖의 `docker compose up`으로 다시 만들면 공개 기본값으로 뜬다. 셸에 두 값을 직접 넣거나 `scripts/local.sh`로 띄운다.
- **에이전트에 보안 수준(`security_level`: `reduced`, `standard`, `highest`)이 생긴다. 이 판에서는 값을 저장하고 보여 줄 뿐, worker를 띄울 때 읽지 않으므로 값을 바꿔도 worker의 울타리는 달라지지 않는다.**(JeongJaeSoon/werft#3723) 새 에이전트와 이미 있는 에이전트 모두 `standard`다. `PATCH /v1/agents/{id}`에 `security_level`을 보내 바꾸고(에이전트 관리자와 워크스페이스 관리자만), release를 만들지 않는다. 설치가 준비하지 않은 수준(Kubernetes에서 `standard`는 `worker.runtimeClassName`, `highest`는 `worker.vm.runtimeClassName`이 빈 설치, Docker Compose에서는 `highest`)으로 바꾸는 요청은 `400`과 `isolation_level_unavailable`로 거절하고, 에이전트가 이미 가진 수준을 다시 보내는 요청은 거절하지 않는다. 바꾼 값은 `update_agent` receipt에 `security_level`과 `security_level_before`로 남는다.
- **worker Pod의 격리 칸이 둘로 나뉜다: `worker.runtimeClassName`은 표준 수준 worker의 칸이고, 새 값 `worker.vm.runtimeClassName`은 가장 높은 수준 worker의 칸이다.** 기본은 둘 다 빈 값이고, 빈 값이면 그려지는 manifest와 동작이 앞선 판과 같다. chart는 RuntimeClass를 만들지 않으므로, `worker.vm.runtimeClassName`을 쓰기 전에 클러스터 운영자가 그 RuntimeClass를 노드에 준비한다. 이 판의 스케줄러는 모든 worker를 표준 수준으로만 띄우므로 새 값을 켜도 worker가 달라지지는 않고, 격리 확인 Job이 그 칸에서도 한 번 더 돈다(JeongJaeSoon/werft#3717).
- **API 키가 사람 세션 전용 경로 21개를 부르던 길을 막았다**(JeongJaeSoon/werft#3713). `/v1` 미들웨어가 키 종류(개인·에이전트·운영자)별 허용 표(`apps/control-host/src/api/key-routes.ts`)에 없는 선언된 경로를 키로 부르면 본문을 읽기 전에 `403`(`details.reason_code: web_session_required`)으로 거절한다. 전에는 개인 키가 에이전트·워크스페이스 설정 읽기 16개(`GET /v1/agents/{id}` 등)를, 개인·에이전트 키가 routine 만들기·미리보기·멈춤·재개 4개를, 개인·에이전트·운영자 키 모두가 `POST /v1/admin/sessions/{id}/recovery-decisions`를 부를 수 있었다. 세션 실행·push/PR·receipt 같은 키로 쓰는 경로는 그대로이고, 사람 로그인 세션(쿠키)은 영향이 없다.
  - 키가 이미 거절되던 그 밖의 사람 전용 경로도 거절 이유(`reason_code`)가 서비스의 값(대개 `role`)에서 `web_session_required`로 바뀐다. 답변(`POST /v1/sessions/{id}/answers`)은 운영자 키만 통과하고, 개인·에이전트 키는 전에도 거절이었지만 이유가 `role`(그 키가 시작한 세션이면 `self_approval`)에서 `web_session_required`로 바뀐다. 서비스가 키 거절을 `404`로 숨기던 `DELETE /v1/routines/{id}`와 비공개 채널 세션의 `POST /v1/sessions/{id}/takeover`는 `403`이 된다. `GET /v1/agents/{id}/follow-ups`는 전에도 키에 `403`(`role`)이었고 이유만 바뀐다.
  - 이 21개를 키로 부르던 스크립트가 있으면 로그인 세션으로 바꾼다. 문서와 SDK는 이 경로를 키로 부르라고 안내한 적이 없다. 거절 이유 `role`이나 `self_approval`에 기대어 개인·에이전트 키의 답변 거절을 가르던 코드가 있으면 `web_session_required`로 바꾼다.
- **API 키가 세션 이름 바꾸기와 세션 주변 읽기·GitHub 작업 경로 14개를 부르던 길을 막았다**(JeongJaeSoon/werft#3721). 개인·에이전트·운영자 키로 아래 경로를 부르면 본문을 읽기 전에 `403`(`details.reason_code: web_session_required`)으로 거절한다. 전에는 세 키 모두 `sessions:read`나 `sessions:write`만 있으면 불렀다. 웹 콘솔의 로그인 세션(쿠키)은 영향이 없고, API 레퍼런스는 이 경로를 쿠키 전용으로 보여 준다.
  - 세션 이름 바꾸기 `PATCH /v1/sessions/{id}`, 세션 수 `GET /v1/sessions/counts`, 체크포인트 `GET /v1/sessions/{id}/checkpoints`, turn의 tool call `GET /v1/sessions/{id}/turns/{turn_id}/tool-calls`, 성과 `GET /v1/sessions/{id}/outcomes`·`GET /v1/sessions/{id}/achievements`.
  - 콘솔 스트림 `GET /v1/console/stream`, 내가 답할 수 있는 요청 `GET /v1/pending-requests`.
  - GitHub 작업 `POST /v1/sessions/{id}/github/workflow-dispatches`, `GET /v1/sessions/{id}/github/workflow-runs/{run_id}`, `POST /v1/sessions/{id}/github/workflow-runs/{run_id}/rerun`, `GET /v1/sessions/{id}/github/attribution`, `GET /v1/sessions/{id}/github/refusals`, `POST /v1/sessions/{id}/github/pull-requests/{number}/reviews`.
  - 세션 상세의 `renamable`은 키로 읽으면 늘 `false`다. 전에는 세션을 시작한 키나 만든 사람의 개인 키에 `true`를 주었지만, 같은 키로 `PATCH /v1/sessions/{id}`를 부르면 `403`이었다. 로그인 세션(쿠키)이 읽을 때의 값은 그대로다.
  - 이 14개를 키로 부르던 스크립트가 있으면 로그인 세션으로 바꾼다. 문서(성과, 세션 시작, 사고 대응, API 가이드 세 언어)에는 이 가운데 넷(성과 조회, 세션 수, 제목 바꾸기, turn의 tool call)을 키로 부르는 예가 있었고, verify-werft 스킬에는 성과 조회, 세션 수, 제목 바꾸기와 GitHub workflow 실행·조회·재실행 여섯을 키로 부르는 예가 있었다. 이 PR이 그 예를 모두 로그인 쿠키로 부르는 예로 바꿨다(API 가이드의 제목 바꾸기는 콘솔 화면 안내로). SDK는 이 경로를 키로 부르라고 안내한 적이 없다. 세션 목록·상세·턴·이벤트·푸시·PR 만들기·세션 사용량·receipt처럼 키로 쓰는 경로는 그대로다.
- **API 키가 팀·성과 규칙·사용량 집계 읽기 13개를 부르던 길을 막았다**(JeongJaeSoon/werft#3727). 개인·에이전트·운영자 키로 아래 경로를 부르면 본문을 읽기 전에 `403`(`details.reason_code: web_session_required`)으로 거절한다. 전에는 팀과 성과 규칙 읽기 6개는 개인 키가(`workspace.read`), 사용량 집계 7개는 세 키 모두가(`sessions:read`, `scope=me`면 키를 만든 사람이나 키 자신의 몫) 불렀다. 웹 콘솔의 로그인 세션(쿠키)은 영향이 없고, API 레퍼런스는 이 경로를 쿠키 전용으로 보여 준다.
  - 팀 `GET /v1/teams`, `GET /v1/teams/{team_id}`.
  - 성과 규칙 `GET /v1/achievement-categories`, `GET /v1/achievement-types`, `GET /v1/achievement-rules`, `GET /v1/workspaces/{id}/achievement-judge`.
  - 사용량 집계 `GET /v1/usage/summary`, `GET /v1/usage/outcomes`, `GET /v1/usage/achievements`, `GET /v1/usage/series`, `GET /v1/usage/breakdown`, `GET /v1/usage/tools`, `GET /v1/usage/tools/{name}/calls`.
  - 세션 하나의 사용량 `GET /v1/sessions/{id}/usage`(SDK `sessions.usage`)는 그대로 키로 읽는다. API 키의 `sessions:read` 설명의 "사용량"은 이 세션 사용량만 뜻한다.
  - 이 13개를 키로 부르던 스크립트가 있으면 로그인 세션으로 바꾼다. 문서(성과, 세션 생애, API 가이드 세 언어)에는 기간 합계와 기간 성과를 키로 부르는 예가 있었고, 구성원 문서는 개인 키로 팀을 읽는다고 적었다. 이 PR이 그 예와 문장을 로그인 쿠키로 바꿨다. SDK는 이 경로를 키로 부르는 메서드가 없다.
- **API 레퍼런스가 키도 받는다고 적던 경로 5개를 사람 세션 전용으로 바로잡고, 키로는 늘 `403`이던 SDK `limits.get`을 지웠다**(JeongJaeSoon/werft#3728). 개인·에이전트·운영자 키는 이 5개를 전에도 부를 수 없었다(서비스가 관리자 역할을 물어 모든 키를 거절). 그래서 키의 결과는 같고, 키 허용 표 밖이라 미들웨어가 먼저 `403`(`details.reason_code: web_session_required`)으로 막는 것도 이미 그랬다. 이번 PR은 API 레퍼런스·`docs/openapi.json`·`@werft-ai/client` 타입이 이 5개를 `bearerApiKey`로 보여 주던 선언을 쿠키 전용(`cookieSession`)으로 고친다. 웹 콘솔의 로그인 세션은 영향이 없다.
  - 감사 기록 `GET /v1/audit/events`, `GET /v1/audit/events/counts`, `GET /v1/limits`, 사람별 사용량 `GET /v1/usage/people`, 에이전트별 30일 비용 `GET /v1/usage/agent-costs`.
  - 감사 기록 두 경로는 scope 검사를 서비스가 아니라 `/v1` 미들웨어가 하게 바뀌었다. 로그인 세션의 `sessions:read`가 없으면 서비스까지 가지 않고 거절된다. 관리자 역할 판정과 감사 `audit_log.read` 행은 그대로 서비스가 남긴다.
  - SDK `@werft-ai/sdk`에서 `Werft.limits`(`limits.get()`)와 내보내던 `InstallationLimits` 타입이 없어졌다. `limits.get()`은 늘 `scope=installation`으로 `GET /v1/limits`를 불렀고 그 값은 로그인한 workspace admin만 읽으므로 키로는 `403`뿐이었다. 이 SDK 메서드를 부르던 코드는 지금도 `403`이었으니 끊기는 흐름은 없다. SDK 코드에서 `limits.get`을 호출하거나 `InstallationLimits`를 가져오는 줄은 지운다. 저장소의 `examples/sdk-discovery` 샘플과 SDK 문서(세 언어)도 이 호출을 뺐다.
  - 감사 기록을 키로 읽는 길(SIEM 연동)은 아직 없는 기능이다. 생기면 그때 허용 표에 한 줄을 더한다.
- **운영자가 남의 개인 API 키를 대신 만드는 명령 `keys create --workspace <id> --personal <user_id>`를 없앴다**(JeongJaeSoon/werft#3699). 개인 키는 그 사람이 웹 콘솔(**개인 설정 › API 키**, `/settings/api-keys`)이나 로그인 세션의 `POST /v1/api-keys`로 직접 만든다. `--personal`과 `--workspace`를 주면 알 수 없는 옵션으로 거절되고 키는 만들어지지 않는다. 옵션 없는 운영자 키(`keys create <owner_id> --scopes …`, `scripts/local.sh key`, `scripts/test-ops.sh key create`)는 그대로다.
- **Helm 값 `worker.userNamespace: true`로 worker Pod에 user namespace(`hostUsers: false`)를 켤 수 있다. 기본은 끔이다.** 값은 불리언 `true`·`false`만 받고, 문자열(`"false"`, `"no"` 등)은 렌더가 실패한다. 값이 꺼져 있으면 그려지는 manifest와 worker Pod spec이 앞선 판과 같고 떠 있는 worker도 그대로다. 켜면 Pod 안의 root가 노드의 권한 없는 uid로 대응되며, 떠 있던 worker는 새 설정으로 다시 만들어진다. Kubernetes 판(1.30 이상), 컨테이너 런타임, 볼륨 종류(idmapped mount)가 받아 주지 않으면 worker가 뜨지 않으므로 켜기 전에 [Kubernetes 설치](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes#7-user-namespace선택)의 조건을 확인한다. Docker Compose 설치는 Docker 전체 설정이라 Werft가 켜지 않고 같은 절에 안내만 있다.
- **워크스페이스 전체의 일을 한꺼번에 멈추는 긴급 정지와 다시 켜기가 생겼다. 로그인한 워크스페이스 관리자가 `POST /v1/workspaces/{id}/emergency-stop`으로 멈추고 `POST /v1/workspaces/{id}/reenable`로 다시 켠다.** 둘 다 `reason`이 필수이고 영수증(`emergency_stop_workspace`, `reenable_workspace`)에 남는다. API key는 거절한다. 지금 값은 `GET /v1/auth/me`의 `workspace.settings.kill_switch`다. 콘솔 화면은 아직 없어 API로만 켠다.
  - 멈출 때 그 워크스페이스의 열린 세션과 turn을 에이전트 긴급 정지와 같은 방식으로 한 트랜잭션에서 멈춘다. 기다리던 승인과 질문, 대화 turn, 아직 안 보낸 Slack 게시물도 함께 끝낸다. 이렇게 닫힌 승인과 질문의 `closed_reason`은 `workspace_emergency_stopped`이고, 콘솔과 Slack 카드는 에이전트가 아니라 워크스페이스의 정지를 까닭으로 보인다.
  - 정지 중에는 새 세션을 거절하고(409 `AGENT_NOT_RUNNABLE`), 세션의 메시지, resume, 복구 결정을 거절하고(403), 대화 turn을 시작하지 않고, egress authorizer가 그 워크스페이스 세션의 외부 접속에 답하지 않는다(worker에는 403). 새 세션, 세션 입력, 외부 접속의 거절에는 `reason_code: workspace_stopped`가 붙고 실패 영수증이 남는다. 외부 접속 거절 영수증(`refuse_egress`)은 attempt마다 한 번만 남는다. 이미 흐르던 호출은 egress proxy가 다시 묻는 30초 안에 끊긴다.
  - 다시 켜도 저절로 이어지는 일은 없다. 멈춘 세션은 사람이 resume해야 이어지고, 끊긴 turn은 [Continue]로만 이어진다. 취소된 일은 되살아나지 않는다.
  - 새 판으로 모두 올라간 뒤에야 정지가 빠짐없이 막는다. 올리는 동안 옛 판 api pod는 정지된 워크스페이스의 새 세션, 세션 입력, 외부 접속을 받을 수 있다.
- **감사 기록을 워크스페이스 보존 기간이 지나도 DB에서 지우지 않는다.**(JeongJaeSoon/werft#3630) 권한 판정(`authz_decisions`), 도구 감사(`tool_call_audits`), 막힌 주소(`egress_denials`)를 reconciler가 더는 지우지 않고, 앱 role은 `egress_denials`도 지울 수 없다. 보존 기간(`audit_retention_days`)은 감사 기록 화면에 보이는 기간이다. 함수 `authz_decisions_expire`·`tool_call_audits_expire`는 이름만 남아 아무 행도 지우지 않고, 다음 판에 지운다.
- **팀 목록과 팀원을 워크스페이스 구성원 누구나 읽는다.** `GET /v1/teams`와 `GET /v1/teams/{team_id}`가 `team.manage`(admin) 대신 `workspace.read`를 묻는다. 구성원과 그 개인 API 키는 읽고, 에이전트 키는 403이다. 팀을 만들고 고치고 지우는 일, 팀원을 넣고 빼는 일, 팀 예산은 그대로 admin만 한다.
  - admin과 그 팀 사람은 지금과 같은 팀 상세를 받는다. 그 밖의 구성원과 개인 키는 활성 팀원의 `user_id`, `display_name`, `role`만 받는다. 이메일, 넣은 사람과 시각, 비활성 팀원은 빠진다.
  - `member_count`는 이제 활성 팀원만 센다. 워크스페이스에서 비활성이거나 계정이 정지된 팀원은 admin이 보는 수에서도 빠진다.
- **`GET /v1/teams`의 한 줄에 그 팀의 활성 팀 관리자(`lead`)가 `leads`로 더해진다**(JeongJaeSoon/werft#3711). 구성원 누구나 읽는 목록이라 `user_id`와 `display_name`만 있고, 이메일과 비활성 사람은 빠진다. 옛 api는 이 칸을 보내지 않으므로 읽는 쪽은 없을 수 있다고 본다. 설치 전체 사용량(`scope=installation`)과 사람별 사용량(`GET /v1/usage/people`)은 admin이 아닌 구성원에게 그대로 `403`이다.
- **비공개 채널의 세션에 routine의 회차가 턴을 넣을 수 있게 된다.** 그 routine의 채널과 에이전트가 세션의 비공개 채널과 같을 때만이다. 다른 채널의 routine, 다른 에이전트의 routine, API 키, 봇은 지금처럼 그 세션에 닿지 못한다. 만든 사람이 그 채널에서 빠졌으면 회차는 돌지 않는다. 콘솔에서 그 세션을 볼 수 있는 사람은 바뀌지 않는다.
- **실패한 DB 질의의 파라미터 값을 trace span, worker에 주는 503 답, 운영 CLI의 stderr에도 싣지 않는다**(JeongJaeSoon/werft#3569). 이전 판은 span으로 감싼 일(Slack 수신·전달 등)이 DB 질의 실패로 끝나면 span 상태 글에 그 질의의 파라미터 값을 함께 실었다. worker 요청이 설정이나 checkpoint 저장소를 읽지 못해 503으로 답할 때도 본문에 오류 글을 그대로 실었고, `admin close-session`·`admin bootstrap-owner`·`migrate-workspace`·`slack-install`·`demo-data`도 실패 글을 stderr에 그대로 찍었다. 잡지 않은 오류를 런타임에 맡기던 운영 CLI(`settings`·`keys`·`grants`·`budget-unknown`·`conversation-records`·`cut-turn-retry-since`·`login-recovery`·`master-key-rewrap`·`private-channel-sessions`·`slack-app`·`slack-inbound-payloads`·`slack-notice`·`forget-lost-checkpoints`·`demo-accounts`·`installation-config-carry`)와 CronJob·Job으로 도는 `checkpoint-gc`·`session-archive`·`session-purge`·`upgrade-check`도 같았다. 이제 span 상태 글과 이 명령들의 stderr에서는 그 자리가 `[params withheld]`로 바뀌고, 503 답은 무엇을 읽지 못했는지만 말한다.
  - trace collector(OTEL)에 이미 보관된 span의 상태 글에 DB 질의의 파라미터 값(토큰 hash, 사람이 쓴 글 등)이 남았을 수 있으니, trace의 보관 기간과 열람 권한을 확인한다. 이전 판의 503 본문을 받은 worker의 로그와, 위 운영 CLI·CronJob·Job pod의 로그(stderr)에도 같은 값이 남았을 수 있으니, 그 로그의 보관 기간과 열람 권한도 확인한다.
  - 503의 원인은 이제 worker 로그가 아니라 API 로그의 warn 한 줄(`API request answered without its cause`)에 남는다. 그 줄의 오류 글도 파라미터 자리는 `[params withheld]`다.
- **DB 질의가 실패했을 때 로그에 그 질의의 파라미터 값을 싣지 않는다**. 이전 판은 실패한 질의를 error·warn 로그에 남길 때 SQL 글 뒤에 파라미터 값(토큰 hash, 사람이 쓴 글 등)을 함께 실었다. 이제 그 자리는 `[params withheld]`로 바뀌고, SQL 글과 SQLSTATE(`error.code`), 오류 클래스 이름(`error.kind`, 예: `DrizzleQueryError`)은 남는다. 보관 중인 이전 판의 api·worker 로그에 DB 파라미터 값이 남았을 수 있으니, 로그를 모으는 곳의 보관 기간과 열람 권한을 확인한다. (JeongJaeSoon/werft#3558)
  - worker의 pending-control 요청에서 `answers_after`와 register-pending의 `checkpoint.answers_through`가 2147483647을 넘으면 api가 DB에 묻기 전에 400 `BAD_REQUEST`로 거절한다. worker는 서버가 준 값만 보내므로 할 일은 없다.
- **Helm 값 `worker.runtimeClassName`으로 worker Pod만 gVisor 같은 RuntimeClass에서 띄울 수 있다. 기본은 끔이다.**(JeongJaeSoon/werft#3470) 값을 비워 두면 그려지는 manifest와 동작이 앞선 판과 같다. chart는 RuntimeClass를 만들지 않으므로, 켜기 전에 클러스터 운영자가 worker 노드에 gVisor(`runsc`)와 RuntimeClass를 준비한다. 켜거나 끄면 떠 있던 worker가 새 설정으로 다시 만들어진다. 성능, 일부 syscall, worker 안 도구의 제약은 [Kubernetes 설치](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes#6-더-강한-격리gvisor-선택)에 있다.
- **대화 runtime이 다른 열쇠로 남의 lease를 다루던 길을 닫았다**(JeongJaeSoon/werft#3461). `v0.5.0`(대화 runtime이 들어온 판)부터 `v0.6.14`까지는 `/internal/conversation-runtime/*`가 runtime id와 lease id만 맞으면 어느 runtime 열쇠로 온 요청이든 받았다. 그래서 다른 열쇠를 가진 runtime도 두 id를 알면 남이 쥔 turn을 보고, beat하고, 끝내고, 그 turn으로 도구를 부르고, 그 turn의 span을 수집 listener에 쓸 수 있었다. 이제 lease는 가져간 열쇠를 적고, 다른 열쇠로 온 보고·도구 호출·decision·span은 403 `not_holder`, beat는 `lost`로 답한다. 새 runtime의 첫 요청은 같은 자리(seat)의 앞 열쇠가 쥔 lease만 끝낸다.
  - api는 뜰 때 `CONVERSATION_RUNTIME_TOKEN`·`CONVERSATION_RUNTIME_TOKEN_PREVIOUS`의 해시를 새 표 `conversation_runtime_tokens`에 올리고, 요청마다 그 표에서 열쇠를 찾는다. 원문은 표에도 로그에도 남지 않는다.
  - api는 두 값이 `wsc_`·`wln_`·`wrt_`(서버가 만드는 bearer의 접두어)로 시작하면 뜨지 않는다. 그런 값을 쓰는 설치는 올리기 전에 bearer를 바꾼다.
- **runtime bearer는 자기 route와, 쥔 turn(끝난 뒤 300초까지)의 span을 받는 수집 listener를 연다.**(JeongJaeSoon/werft#3419) tracing과 대화 runtime을 함께 켠 설치에서, 수집 listener(`TRACE_INGEST_PORT`)가 `CONVERSATION_RUNTIME_TOKEN`(돌려 쓰는 중인 `CONVERSATION_RUNTIME_TOKEN_PREVIOUS`도)을 받는다. 요청 하나는 그 runtime이 쥔 turn 하나의 lease 세 값을 헤더로 싣고, 그 turn의 trace 하나에만 쓴다. workspace, agent, 대화 id는 turn의 행에서 다시 찍고, 내용은 실행 설정의 `trace_content_mode`와 상관없이 싣지 않는다. 이 판에는 span을 보내는 runtime 쪽이 아직 없어 동작은 바뀌지 않는다.
  - 갈래는 bearer 하나로 한 번만 고른다. runtime bearer는 세션 자격 조회로 넘어가지 않고, 세션 자격은 대화 turn 읽기로 넘어가지 않는다. 한 갈래에서 거절된 요청은 다른 갈래에 다시 묻지 않는다.
  - 거절은 lease 헤더가 없거나 UUID가 아니면 400, 없는 turn은 404, 다른 runtime·다른 lease·아직 줄에 선 turn은 403, 끝난 지 300초가 넘은 turn은 409다. 거절 로그 줄에는 상태와 코드, turn id만 남고 runtime id와 lease id는 남지 않는다.
  - api는 `CONVERSATION_RUNTIME_TOKEN`이나 `CONVERSATION_RUNTIME_TOKEN_PREVIOUS`가 세션 자격의 접두어 `wsc_`로 시작하면 시작하지 않는다. 그런 값을 쓰는 설치는 올리기 전에 bearer를 바꾼다.
- **egress proxy가 자기 패키지 다운로드 주소 목록을 버린다.**(JeongJaeSoon/werft#3439) 레지스트리 redirect와 Git LFS 객체는 API가 packages·저장소 grant마다 싣는 실행 설정 "패키지 다운로드 주소"로만 따라가고, 목록을 싣지 않은 grant로는 아무 데도 따라가지 않는다. proxy는 `EGRESS_PACKAGES_REDIRECT_ALLOWLIST`를 읽지 않는다.
- **패키지 다운로드 주소와 워크스페이스 허용 주소가 새로 겹치지 않게 한다.** 실행 설정 "패키지 다운로드 주소"(`packages_redirect_hosts`)를 저장할 때 어느 워크스페이스의 허용 주소와 같은 `host:port`가 새로 생기면 `400 allowed_address_overlap`로 거절하고, 새로 겹친 항목을 알린다. 이미 겹친 항목을 빼거나, 겹침과 상관없는 항목을 더하거나 빼는 저장은 받는다. 허용 주소를 더하거나 허용 요청을 승인할 때 그 주소가 패키지 다운로드 주소에 있으면 `400 packages_redirect_host`로 거절한다. 대소문자, 끝 점, IPv6 괄호는 따지지 않고 같은 호스트의 같은 포트를 겹침으로 본다. 두 목록 모두 와일드카드를 받지 않으므로, proxy처럼 정확한 `host:port`만 비교한다. 두 저장은 같은 잠금 아래에서 차례로 판정되므로, 같은 주소를 동시에 저장해도 둘 다 남지 않는다. egress proxy가 자기 목록을 읽던 때에는 proxy가 시작할 때 이 겹침을 거부했다.
- **worker 자신의 git도 egress proxy에 attempt의 `egress_report` 토큰을 싣는다**(JeongJaeSoon/werft#3460). clone, 추가 저장소 붙이기, 복원 때 branch 지침 fetch처럼 밖으로 나가는 git 호출이 엔진처럼 proxy 변수의 userinfo로 토큰을 싣고, 첫 요청부터 보낸다. 그래서 목록 주소로 가는 worker의 git도 그 turn에 "밖에 닿음" 표시를 남긴다. bind에 실패한 attempt의 git은 토큰이 없어 지금처럼 나간다. 토큰은 git 오류 출력에서 가린다.
  - egress proxy의 "Egress allowed" 줄 가운데 이름을 싣지 못한 줄(`identity_missing`이 붙는 줄)에 `source`가 붙는다. `worker`는 이 proxy가 bind에 200을 답했거나 attempt 이름을 붙인 주소에서 10분 안에 온 요청이고, 그 밖은 `unknown`이다. 주소는 줄에 싣지 않는다. proxy가 다시 시작된 직후에는 기억이 비어, 그 worker의 줄도 한동안 `unknown`으로 남는다.
  - 올리는 순서는 상관없다.
- **토큰 없는 요청이 egress proxy가 묻지 않고 여는 바닥 주소(`TRACE_INGEST_URL`의 trace ingest)로 나갈 때도, 연결하기 전에 그 요청이 온 주소에 묶인 살아 있는 attempt가 아직 세션을 쥐고 있는지 control-host에 묻는다. 표시는 남기지 않는다**(JeongJaeSoon/werft#3516). Playwright와 Puppeteer가 띄운 Chromium은 env의 proxy 설정을 읽지만 토큰은 싣지 않는다. 그래서 지금까지는 토큰 없는 요청이 세션을 잃은 attempt의 호출을 막는 확인을 거치지 않았다. 이제 egress proxy는 토큰이 없으면 요청이 온 주소로 묻는다. 그 주소에 묶인 egress 토큰의 attempt가 하나이고 그 attempt가 세션을 쥐고 있으면, control-host는 허용을 답한다. 토큰 있는 요청처럼 그 attempt와 turn에 "밖에 닿음" 표시는 남기지 않는다.
  - 한 주소에 살아 있는 attempt가 둘 이상 묶여 있으면 누구 것인지 정할 수 없다. 그래서 403으로 거절한다. control-host 로그 `Forward mark refused`와 proxy 로그 `Egress denied`에 `reason: shared_address`가 남는다. 세션의 거절 목록에는 적지 않는다(어느 세션인지 정할 수 없다).
  - 답을 받지 못하면 열지 않는다. proxy는 503 `allow list could not be read`로 답한다. 그 주소의 attempt가 세션을 잃었으면 허용 주소 밖처럼 403으로 거절한다. 그 주소에 묶인 살아 있는 attempt가 없으면 지금처럼 연다.
  - worker gateway로 가는 호출은 지금처럼 묻지 않는다.
  - proxy의 `Egress allowed` 줄에 그 주소의 `mark` 칸이 생긴다. 값은 control-host가 답한 그대로, 그 요청을 누구의 것으로 보았는지 적는 감사 칸이다: `token`(토큰의 attempt), `address`(그 주소에 묶인 attempt), `none`(아무의 것도 아님, 목록만으로 엶). 표시를 남겼다는 뜻이 아니다. 묻지 않은 호출(worker gateway, authorizer가 없는 proxy)은 `none`이다. 이 칸을 모르는 옛 control-host의 답이면 칸을 싣지 않는다.
- **egress proxy가 묻지 않고 여는 바닥 주소(`TRACE_INGEST_URL`의 trace ingest)로 나가는 요청은, 연결하기 전에 그 요청의 attempt가 아직 세션을 쥐고 있는지 control-host에 묻는다. 그 turn에 "밖에 닿음" 표시는 남기지 않는다**(JeongJaeSoon/werft#3456). trace ingest는 Werft 자신의 관측 목적지라 밖에 닿은 것으로 치지 않는다. 그래서 그곳만 부른 turn이 끊기면 자동 재실행 대상으로 남는다. "밖에 닿음" 표시는 워크스페이스 허용 주소로 나간 연결에만 남는다. 그 주소를 여는 판정은 그대로이고, worker gateway로 가는 호출은 묻지 않는다. 토큰 없는 요청은 그 요청이 온 주소로 묻는다(JeongJaeSoon/werft#3516).
  - 답을 받지 못하면(control-host 무응답·오류, 이 질문을 모르는 옛 control-host) 그 주소라도 연결하지 않고 503 `allow list could not be read`로 답한다.
  - 세션을 잃은 attempt(fence 밖)의 그 주소 호출은 허용 주소 밖처럼 403으로 거절한다. 끊긴 turn의 옛 worker가 계속 나가 다시 도는 turn과 겹치지 않게 하려는 것이다.
  - 회수·만료된 토큰은 목록 주소에서도 403이다. 흔한 끊김은 lease가 만료되면서 같은 transaction에서 토큰이 회수되는 경우인데, 그때 옛 worker가 계속 나가지 못하게 한다. 토큰 없는 요청과, 요청이 온 주소에 묶이지 못한 토큰(다른 주소에 묶인 토큰, bind 전의 토큰)은 그 주소에 묶인 살아 있는 attempt로 판단한다. 하나면 그 attempt가 세션을 쥐고 있을 때 열린다. 둘 이상이면 누구 것인지 정할 수 없어 403으로 거절한다. 그런 attempt가 없으면 지금처럼 열린다. 어느 경우에도 표시는 남기지 않는다.
  - control-host 답의 `marked`(`token`/`address`/`none`)는 그 요청을 누구의 것으로 보았는지 적는 감사 칸이다. 표시를 남겼다는 뜻이 아니다.
- **turn이 도는 동안 워크스페이스 허용 주소로 나가는 호출을 허용하기 전에, 그 turn에 "밖에 닿음" 표시를 먼저 적는다**(JeongJaeSoon/werft#3453). egress proxy가 허용 주소를 물을 때(`/forward`) control-host가 그 attempt가 돌리는 turn의 `forward_allowed_at`에 처음 허용한 시각을 한 번 적고, 그 뒤에 허용을 답한다. 허용·거절 판정과 그 순서는 그대로다. 사용자에게 보이는 동작은 바뀌지 않는다.
  - 표시를 적지 못하면 허용을 답하지 않는다. proxy는 503을 받고 그 연결을 열지 않는다. 표시를 적는 사이 attempt가 세션을 잃었으면 `stale`로 거절한다.
  - 표시는 control-host가 적는다. 옛 control-host가 답한 허용에는 표시가 없으므로, control-host를 모두 이 판으로 올린 뒤에 시작한 turn부터 "표시 없음"이 "허용 주소로 나간 호출 없음"을 뜻한다. proxy가 묻지 않고 여는 바닥 주소(worker gateway, `TRACE_INGEST_URL`의 trace ingest)는 Werft 자신의 목적지라 밖에 닿은 것으로 치지 않고 표시하지 않는다. 다만 아래 경우는 표시 없이도 밖에 닿은 호출일 수 있다.
    - turn을 넘는 연결로 나가는 호출은 그 turn에 표시되지 않는다. turn이 열리기 전에 연 연결, 앞 turn의 keep-alive 연결, 터널이 그렇다. proxy는 연결마다 한 번 묻고, 30초 재확인은 private 연결 가운데 재확인이 필요한 것에만 있다.
- **끊긴 turn을 스스로 다시 돌리기 전에 그 turn을 청한 쪽을 다시 판정한다**(JeongJaeSoon/werft#3467). 사용자나 멤버십이 꺼졌거나, API key가 폐기·만료됐거나, 루틴이 꺼졌거나, Slack bot이 허용 목록에서 빠졌거나, 에이전트가 보관됐으면 다시 돌리지 않고 끊김 안내와 "이어서 하기"로 남긴다. 세션을 누가 시작했는지(사람, API key, 에이전트, 루틴)는 읽지 않고 turn이 적어 둔 요청자만 본다.
- **워크스페이스 허용 주소로 나가는 호출을 허용하기 전에, turn뿐 아니라 그 attempt에도 "밖에 닿음" 표시를 적는다**(JeongJaeSoon/werft#3457). control-host는 attempt마다 처음 허용한 시각을 `attempts.forward_allowed_at`에 한 번 적는다. 열린 turn이 없을 때(turn 사이)도 적는다. 허용·거절 판정과 그 순서는 그대로이고, 사용자에게 보이는 동작은 바뀌지 않는다.
  - 까닭: proxy는 연결마다 한 번만 묻고, 연결이 닫힐 때는 아무것도 적지 않는다. 그래서 앞 turn이나 turn 사이에 연 터널과 keep-alive 연결로 나간 호출은 그 turn에 표시되지 않는다. 끊긴 turn의 흔적 판정은 이제 그 attempt의 표시도 읽는다. attempt가 한 번이라도 허용 주소로 나갔으면 흔적으로 본다. attempt를 찾지 못한 turn도 흔적으로 본다.
  - 대가: git fetch나 npm처럼 proxy로 나가는 일은 흔하다. 그래서 한 번 허용 주소로 나간 attempt에서 끊긴 turn은 그 뒤로 흔적이 있는 것으로 본다.
  - 첫 허용을 적을 때 session 행과 attempt 행을 fence 순서로 잡는다. 이후의 허용은 읽기만으로 답한다.
- **공개 허용 목록 carry도 콘솔이 거절하는 주소를 옮기지 않고, 이미 저장된 그런 허용 주소는 콘솔에 경고한다.** migrate가 `EGRESS_ALLOWLIST`를 워크스페이스의 허용 주소로 옮길 때, 그 워크스페이스의 콘솔이 받지 않을 항목(모델 연결·저장소 Git 호스트·MCP 서버·패키지 레지스트리의 주소, package download host와 겹치는 것)은 옮기지 않고 로그에 몇 번째 항목인지만 남긴다. 실행 설정 API의 `allowed_address_refusals`와 실행 설정 화면의 패키지 다운로드 주소 칸이, 모든 워크스페이스에 저장된 공개·사설 허용 주소 가운데 지금 콘솔이 `credential_route_host`나 `packages_redirect_host`로 거절할 주소를 까닭과 함께 보인다. 행은 지우지 않는다.
- **사설 주소로 풀리는 이름은 콘솔에서 새 허용 주소로 더할 수 없다.**(JeongJaeSoon/werft#3525) 콘솔(허용 요청 승인 포함)은 이름을 풀어, 공개가 아닌 답이 credential route 호스트의 주소이면 `credential_route_host`로, 그 밖의 사설 주소이면 `resolves_to_private`로 거절한다. `acknowledge_private`를 보내도 같다. `acknowledge_private`는 이제 IP 주소에만 쓰인다. 사설 목적지는 IP 주소로 적어 더한다. egress proxy는 credential route 호스트가 NAT64 꼴(`64:ff9b::/96`) 주소로 풀릴 때도 그 IPv4로 풀리는 다른 이름의 연결을 막는다.
- **Go 새 버전 대기가 upstream의 `retract` 신호를 가리지 않는다.** go 명령이 latest로 고르는 버전이 7일 대기로 `/@v/list`에서 빠지면 go 명령은 그 버전의 `go.mod`에 적힌 `retract`를 보지 못해, 이미 대기가 끝난 철회된 버전을 고를 수 있었다. 이제 가장 높은 버전이나 latest 버전(가장 높은 release, `+incompatible`이 아닌 것 먼저)이 대기 중이면 egress proxy가 그 `go.mod`를 대신 읽어 철회된 버전도 목록에서 뺀다(`go list -m -versions`에 보이지 않는다). 버전을 적은 받기는 그대로 된다. 목록이 비어 go가 `@latest`를 물을 때 대기 중인 버전이면 `403` 본문에 받을 수 있게 되는 시각과 버전을 적으면 받는다는 안내가 나간다. `go.mod`를 읽지 못하면 그 파일의 `retract` 없이 목록을 주고 proxy 로그에 `Credential route Go retractions unread` 경고를 남긴다(JeongJaeSoon/werft#3636).
- **`auto` 권한 모드에서 Write·Edit 도구로 `.claude/` 아래에 쓰는 일을 사람 대신 자동 모드 분류기가 판정한다.** 셸 명령으로 쓰는 것과 같아졌다. `default` 등 다른 모드에서는 엔진이 지금처럼 사람에게 묻는다. `.git`·`.mcp.json`·`.aws`·`.ssh`·`.docker`·`.kube` 아래 쓰기와 비밀 설정 파일 쓰기는 그대로 모든 모드에서 사람에게 간다. 문서의 권한 승인 예시(quickstart)는 `.kube/hello.txt` 쓰기로 바뀌었다.
- **나만 보는(`private`) 세션은 더는 넓힐 수 없다.** `POST /v1/sessions/{id}/share`가 지금 `private`인 세션을 다른 범위로 바꾸려 하면 만든 사람, 워크스페이스 admin, 에이전트 관리자 누구든 `409 REVISION_CONFLICT`(`reason_code: private_session`)로 거절한다. 나만 보는 세션에는 만든 사람의 계정으로 읽은 내용이 들어 있을 수 있기 때문이다. 팀이 보던 세션을 `private`로 좁히는 것은 되고, 좁힌 뒤에는 그대로 남는다. 앞선 release에서 이미 넓혀 둔 세션은 그 범위 그대로 두고 바꾸지 않는다. migration은 없다.
  - 콘솔의 세션 머리에서 사람이 만든 세션의 주인이 팀 세션의 보는 사람을 바꾸거나 나만 보기로 좁히고, 나만 보는 세션에서는 **팀 세션으로 이어가기**로 팀이 보는 새 세션을 연다. 지난 대화는 새 세션으로 넘어가지 않는다.
  - api를 web보다 먼저 또는 함께 올린다. 앞선 api는 나만 보는 세션의 넓히기를 거절하지 않는다. 새 web은 그런 세션에 넓히는 칸을 두지 않지만, 거절은 api가 한다.
  - 나만 보는 세션을 API로 넓히던 스크립트는 `409`를 받는다. 팀과 이어 가려면 새 세션을 `share_scope: workspace`로 연다.
- **워크스페이스 MCP 서버가 정적 token과 OAuth 로그인을 함께 받을 수 있고, 자격은 그 연결이 붙은 방식으로 읽는다.** 서버에 받는 방식 `accepted_auth_kinds`(`bearer`, `oauth`)가 생겼다. 서버의 `auth_kind`는 워크스페이스 연결의 방식으로 남고, 워크스페이스가 다른 방식으로 다시 붙으면 함께 바뀐다: 로그인한 서버에 token을 넣으면 `bearer`, token 서버에서 로그인을 마치면 `oauth`. 그때 앞 자격은 지우고, 앞 로그인은 인가 서버에 폐기를 요청한다. 폐기 요청이 실패해도 바꾼 것은 그대로 두고 경고 로그만 남긴다. 서버가 받지 않는 방식의 token 넣기와 로그인 시작은 `400`(`not_bearer`, `not_oauth`)으로 거절한다.
  - 새 route `PUT /v1/workspace/mcp-servers/{id}/accepted-auth-kinds`로 받는 방식을 바꾼다. 방식을 빼면 그 방식으로 붙은 연결이 모두 끊긴다. 끊길 연결이 있으면 `400 connections_would_disconnect`(`details.connections`에 수)로 먼저 거절하고, `acknowledge_disconnects: true`로 다시 보내야 저장한다. token 서버에 `oauth`를 더할 때는 등록 때처럼 서버의 OAuth 정보를 읽어 고정하며, 읽지 못하면 거절하고 받는 방식은 그대로 둔다. 바꾼 것은 receipt `set_workspace_mcp_accepted_auth_kinds`(앞뒤 방식, 끊긴 수)로 남는다.
  - 서버 등록 요청과 서버 응답에 `accepted_auth_kinds`가 생겼다. 등록 때 보내지 않으면 지금처럼 `auth_kind` 하나만 받는다. 콘솔의 서버 등록 대화상자에 다른 방식도 받게 하는 칸이, 서버 줄에 **받는 방식**과 다른 방식으로 바꾸는 단추가 생겼다.
  - OAuth client를 바꿔도 token으로 붙은 워크스페이스 연결은 끊기지 않는다. 로그인으로 붙은 연결은 지금처럼 끊긴다.
  - 받는 방식은 연결마다 정해진다. 워크스페이스와 에이전트 연결은 서버가 받는 방식 가운데 하나로 붙고, 개인 연결은 OAuth 로그인으로만 붙는다. DB가 개인 연결 줄의 `bearer`를 CHECK로 거절한다.
  - migration `0586_mcp_connection_auth_kinds`가 `workspace_mcp_servers.accepted_auth_kinds`와 `workspace_mcp_connections.auth_kind` 열, CHECK 셋을 더하고 행은 쓰지 않는다. 두 열이 비어 있으면 지금과 같게 읽으므로, 앞선 release는 migrate한 DB에서 그대로 돈다. ALTER는 `lock_timeout` 30초 안에 잠금을 못 잡으면 실패한다. 그때는 migrate를 다시 돌린다.
  - api를 web보다 먼저 또는 함께 올린다. 새 web은 서버를 등록할 때 `accepted_auth_kinds`를 보낼 수 있고, 앞선 api는 그 요청을 `400`으로 거절한다.
  - 올리는 동안이나 되돌린 동안에는, token과 OAuth를 함께 받게 한 서버의 OAuth client 바꾸기와 로그인 완료를 앞선 control-host의 API로 부르지 않는다. 앞선 판은 그 서버의 워크스페이스 token 연결을 끊거나(client 바꾸기), 쓰이지 않는 로그인 token을 남긴다(로그인 완료). 다른 주인의 자격이 나가지는 않고, token을 다시 넣으면 돌아온다. 앞선 콘솔 화면에는 그 단추가 없다.
- **MCP 서버가 연결된 자격을 401로 받지 않으면, egress proxy는 그 서버의 본문과 헤더를 버리고 `401 mcp_server_unauthorized` 고정 답만 worker에 넘긴다.** 전에는 403으로 바꾸고 `WWW-Authenticate`만 지운 채 서버의 본문과 나머지 헤더를 그대로 넘겼고, 그 본문이 도구 결과에 실려 세션에 남았다. 그래서 동작이 바뀐다. worker가 받는 답이 `401 mcp_server_unauthorized`가 되고, Claude 엔진에는 403 때와 같이 그 서버의 도구를 찾을 수 없다고 나온다. 내장 서버(`werft`, `github`)의 401, Werft 자신의 거절(`call_mcp` 영수증, 403), 서버의 403·5xx와 연결 실패는 바뀌지 않는다.
  - 운영자가 할 일은 없다. egress proxy와 worker는 어느 쪽을 먼저 올려도 된다. 새 proxy와 옛 worker는 위와 같이 동작하고, 옛 proxy와 새 worker는 지금과 같다.
- **에이전트 앱이 Slack 이벤트 `user_change`·`team_join`을 받아, 설치마다 게스트와 다른 조직 사람의 목록을 따로 둔다.** 이벤트에서는 사람 id와 종류(멤버·게스트·다른 조직)만 읽고 이름·이메일 등 다른 프로필 칸은 저장하지도 로그에 찍지도 않는다. 두 이벤트는 받은 이벤트로 남기지 않는다. 아직 이 목록을 읽는 기능은 없다.
  - 서명이 맞는 `user_change`·`team_join`은 events 문의 에이전트별·봇별·전체 분당 몫에 세지 않는다. 팀 안 누구의 프로필이 바뀌어도 오는 이벤트라, 몰릴 때 같은 에이전트의 멘션이 429로 밀리지 않게 하려는 것이다. Slack이 앱·워크스페이스마다 시간당 30,000개로 스스로 묶는다. 서명이 틀린 요청과 처음 보는 에이전트의 서명 비밀 읽기는 지금처럼 센다.
- **egress proxy가 메서드나 경로가 걸린 허용 주소의 HTTPS를 풀어 요청마다 판정한다**(JeongJaeSoon/werft#3583). 그런 항목이 있는 주소의 `CONNECT`는 워크스페이스 검사용 CA가 서명한 인증서로 TLS를 끝내고, 안의 요청을 메서드와 경로로 판정한 뒤 upstream 인증서를 그 이름으로 검증해 보낸다. 그런 항목이 없는 주소는 지금처럼 연결 단계에서만 판정하고 내용을 읽지 않는다.
  - 풀어 본 주소에서는 websocket 같은 연결 upgrade를 `403`으로 거절한다. 그런 항목이 없는 주소의 websocket은 지금처럼 터널로 지나간다.
  - 거절 기록에는 까닭, 메서드, 안내 종류만 남는다. 경로와 query는 남기지 않는다.
- **워크스페이스 owner와 admin이 허용 주소를 메서드와 경로로 좁힐 수 있다.**(JeongJaeSoon/werft#3590) `POST /v1/workspace/egress-destinations`가 `methods`와 `path_patterns`를 받고, 허용 요청 결정(`decision: "allow"`)이 `methods`를 받는다. 좁힌 행이 하나라도 있는 주소의 HTTPS는 egress proxy가 풀어 요청마다 판정한다.
  - 경로 패턴은 proxy가 한 번에 훑는 좁은 꼴의 정규식만 받는다. 저장할 수 없는 패턴은 `400 path_pattern_invalid`, 한 행의 패턴이 합쳐 2,000바이트를 넘으면 `400 path_patterns_too_long`이다. 글자 수가 아니라 UTF-8 바이트로 세고(한글은 글자당 3바이트) 패턴마다 4를 더한다. 거절 글에 센 값이 나온다.
  - 좁힌 행도 허용 주소다. 패키지 다운로드 host는 좁힌 허용 주소와 겹쳐도 저장되지 않고, 시작 때의 "지금은 거절될 저장된 주소" 경고도 좁힌 행을 센다.
  - 좁힌 행은 스킬의 host 관문과 허용 요청의 `already_allowed` 판정에서 허용된 주소로 치지 않는다.
  - 허용 요청(`GET /v1/workspace/egress-allow-requests`와 `POST /v1/agents/{id}/egress-allow-requests`의 응답)의 에이전트별 항목에 읽기 전용 칸 `denied_methods`가 더해진다. 에이전트가 요청할 때 그 주소의 거절 기록에 proxy가 읽어 둔 메서드를 복사해 담은 것으로, 메서드를 읽지 못했거나 이 칸이 생기기 전의 요청이면 빠진다. 이 칸은 아무것도 막지 않는다. 메서드와 경로를 막는 일은 허용 행의 `methods`와 `path_patterns`로 판정 코드가 한다.
- **콘솔에서 더하는 허용 주소는 기본으로 읽기 전용(GET, HEAD, OPTIONS)이다.** 주소 더하기 창과 허용 요청 창의 **고급**에서 전체 메서드, 사용자 지정 메서드, 경로 패턴(더하기 창만)을 고른다. 허용 요청 창은 요청한 에이전트들의 막힌 메서드를 미리 골라 두고, 저장 전에 무엇을 여는지 보인다. API의 기본(메서드를 빼면 전체)은 그대로다.
  - 읽기 전용 주소에서는 git clone·fetch가 막힌다(POST를 쓴다). 막힌 주소에 "git 받기가 막혔습니다"가 뜨면 전체 메서드로 바꾸거나 문서의 받기만 예를 쓴다.
  - IP 주소를 읽기 전용이나 사용자 지정으로 더하거나 허용하고, 또는 경로 패턴을 걸면 그 주소의 HTTPS가 거절된다(IP 주소에는 인증서를 만들 수 없다). 주소 더하기·허용 창이 이때 양식 아래에 이유와 "전체 메서드에 경로 없이 열어야 통과합니다"를 알린다.
  - 좁힌 줄은 허용 주소 목록과 에이전트 접근 탭에 메서드·경로와 "이 주소는 Werft가 내용을 풀어 봅니다"를 보인다. 막힌 주소는 막힌 까닭과 메서드를 보인다.
  - 요청은 한 줄이라도 허용하면 지나가므로, 같은 주소에 전체 메서드·전체 경로 줄이 함께 있으면 좁힌 줄은 아무것도 좁히지 않는다. 콘솔은 그런 좁힌 줄 아래에 그렇게 알린다. 쿼리나 본문의 `_method` 값은 메서드로 따지지 않는다.
  - HTTPS 풀기 칸은 CA가 끝나는 날 전에 스스로 돌지 않으니 미리 돌리라고 적는다.
- **scheduler가 주소를 대신 알리는 컨테이너가 object store이면, object store grant 하나만 그 컨테이너 주소로 열린다**(JeongJaeSoon/werft#3500). 로컬 스택의 `localstack` 서비스가 그렇다. 여는 주소는 셋을 모두 맞출 때만이다: object store 설정의 `host:port` 하나, 그 이름이 지금 답한 주소, scheduler가 대신 알린 주소. 다른 포트, 대신 알린 다른 주소, 다른 grant, 연결·MCP 서버 등록은 그 주소를 설치 자신의 주소로 계속 거절한다.
  - 남는 위험: object store 이름이 scheduler가 대신 알리는 다른 컨테이너의 주소로 답하게 만들 수 있으면, 그 주소의 object store 포트 하나가 object store grant에 열린다. object store 이름은 운영자가 정하고 Docker DNS가 답한다.

### 운영자가 할 일

- **Istio가 있는 클러스터에서는 api가 mesh 안이고 mTLS가 STRICT일 때 PeerAuthentication을 하나 만든다**(JeongJaeSoon/werft#3736, 문서: [서비스 메시(Istio)가 있는 클러스터](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes#service-mesh)). chart와 scheduler는 worker, 격리 점검, 격리 점검 주소 넘기기 Job, egress proxy, 대화 런타임, hook Job, CronJob, worker 이미지 미리 받기 Pod에 `sidecar.istio.io/inject: "false"`와 `istio.io/dataplane-mode: none` label을 달아 mesh 밖에 둔다. api는 namespace 설정을 따르므로, mesh 밖의 egress proxy가 api의 `3100`·`3200`·`config.tracing.ingestPort`(기본 `4319`)로 보내는 평문이 STRICT에서 거절된다. 그 세 포트만 PERMISSIVE로 두는 PeerAuthentication을 만들거나 release namespace를 주입 대상에서 뺀다. mesh 밖 Pod는 Istio telemetry와 Kiali에 보이지 않고, worker→proxy→api는 평문이다. mesh 밖 hook Job(migrate, 업그레이드 전 검사, cut-turn-retry-since)과 CronJob이 DB나 object store로 보내는 평문은, 그 서비스가 mesh 안이고 mTLS가 STRICT이면 거절되어 설치와 업그레이드가 실패하므로 그 서비스의 해당 포트를 PERMISSIVE로 둔다. release namespace 자체가 주입이나 ambient 대상이면 chart의 NetworkPolicy가 mesh 통신을 막는다. sidecar 모드에서는 slack Pod가 istiod `15012`에 닿지 못해 Ready가 되지 않고, ambient 모드에서는 slack의 egress와 api의 ingress에서 HBONE `15008`이 막힌다. release namespace를 주입과 ambient 대상에서 빼는 것을 권하고, 다른 길로 그 포트만 여는 NetworkPolicy를 더할 수 있다. api, scheduler, reconciler, slack, metrics 다섯 Pod를 mesh 안에 두는 구성은 아직 지원하지 않는다. 지원하는 Istio는 1.31 이상이다. Istio가 없는 클러스터에서는 할 일이 없다. Pod template의 label이 바뀌므로 이 버전으로 올릴 때 egress proxy와 대화 런타임 Pod가 다시 뜨고, hook Job과 CronJob의 다음 실행부터 새 label이 붙는다. 이미 도는 worker Pod는 그대로 두고 새로 띄우는 worker부터 label이 붙는다.
- **api는 Compose 파일이 넘기던 `EXECUTION_BACKEND`를 더 읽지 않는다. 설치가 준비한 런타임의 판정은 RuntimeClass 이름 둘(`worker.runtimeClassName`, `worker.vm.runtimeClassName`)만 본다.** `v0.6.15`의 안내대로 api 서비스 환경에 `EXECUTION_BACKEND: local_docker`를 더한 Compose 설치도 깨지지 않는다. 그 값은 무시될 뿐이므로 지워도 되고 그대로 둬도 된다. 올린 뒤 Compose 설치는 `standard`와 `highest` 모두 준비되지 않은 것으로 본다(JeongJaeSoon/werft#3740).
- **Compose 기본값으로 돌던 설치는 값을 바꿔야 올라온다.**(JeongJaeSoon/werft#3524) 판정기 토큰(`EGRESS_AUTHORIZER_TOKEN`)이나 앱 DB 비밀번호(`POSTGRES_APP_PASSWORD`, api의 `DATABASE_URL`에 든 값)가 `infra/compose.core.yml`에 적힌 로컬 스택용 기본값이면 api가 시작을 거절한다. 이 값들은 공개돼 있어서, 그 값을 내는 누구나 판정기에서 모델·저장소 자격을 받아 가거나 앱 role로 DB 행을 읽고 쓸 수 있었다. 거절 로그는 바꿀 변수와 값을 만드는 명령만 적고 값은 적지 않는다. 올리기 전에 두 값을 새로 만들어 넣는다.
  - `EGRESS_AUTHORIZER_TOKEN`은 `openssl rand -hex 24`로 만들어 api와 egress-proxy에 같은 값을 준다.
  - `POSTGRES_APP_PASSWORD`는 `openssl rand -hex 16`으로 만들고 migrate를 다시 돌린다. migrate가 시작할 때마다 앱 role의 비밀번호를 그 값으로 다시 정한다.
  - `scripts/test-ops.sh init-config`로 만든 설치와 `scripts/local.sh`로 띄운 로컬 스택은 이미 무작위 값을 쓰므로 할 일이 없다. `local.sh`는 셸과 `.env`에 값이 없으면 project마다 한 번 만들어 `AGENT_PLATFORM_STATE_DIR`(기본 `~/.local/state/werft`)에 두고 다시 쓴다.
  - `INSTALLATION_PROFILE=test`인 시험 스택은 거절하지 않는다.
- **깨지는 업그레이드 안내: Kubernetes(chart) 설치는 올리기 전에 role `werft_app`을 만들고 Secret에 `APP_DATABASE_URL`을 더한다.** 값이 없으면 migrate Job이 `APP_DATABASE_URL is required`로 실패해 업그레이드가 멈추고, 앞선 release가 그대로 돈다.
  - DBA가 `CREATE ROLE werft_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '<app-password>'`로 만든다. 비밀번호는 영문, 숫자, `.` `_` `~` `-`만 쓰고(`openssl rand -hex 16`) `DATABASE_URL`의 비밀번호와 다르게 한다. 다른 role의 구성원으로 두지 않고 role 설정도 두지 않는다.
  - Secret에 `APP_DATABASE_URL=postgresql://werft_app:<app-password>@<host>:5432/<db>`(host와 DB는 `DATABASE_URL`과 같음)를 더한다. External Secrets를 쓰면 저장소 항목에 같은 이름의 속성을 더한다.
  - `DATABASE_URL`의 role이 superuser가 아니면 migrate는 `werft_app`을 만들거나 바꾸지 않고, 이 role이 없거나 `SUPERUSER`·`CREATEROLE`·`CREATEDB`·`REPLICATION`·`BYPASSRLS` 가운데 하나를 가졌거나 다른 role의 구성원이거나 설정을 저장해 두었으면 그 이름을 대며 멈춘다. DBA가 고친 뒤 다시 올린다. 절차는 Kubernetes 업그레이드 문서의 준비물과 DB 레퍼런스의 "앱이 DB에 붙는 role"에 있다.
  - migrate는 권한을 준 끝에 `werft_app`이 실제로 가진 권한을 서버에 물어, 허용 밖의 것이 있으면 객체·권한 이름과 DBA가 실행할 `REVOKE` 문을 대며 멈춘다. 허용 밖은 `public`·`drizzle` schema의 일반·분할 표의 `TRUNCATE`·`TRIGGER`·`REFERENCES`(열 하나에 준 `REFERENCES` 포함), 감사 표의 `DELETE`, `drizzle` 표의 쓰기(열 하나에 준 `INSERT`·`UPDATE` 포함), `public`·`drizzle` schema와 DB의 `CREATE`, `werft_app`이 주인인 객체다. 다른 schema, view와 foreign table, large object의 권한은 보지 않는다. 그래서 `werft_app`에 손으로 권한을 준 기존 설치(다른 role이 준 `TRUNCATE`, DB의 `CREATE`, `werft_app`이 만든 표 등)는 업그레이드가 멈춘다. 메시지의 문장을 DBA가 실행한 뒤 다시 올린다. 다른 role이 준 권한은 그 role로 `SET ROLE`한 뒤 `REVOKE`해야 거둬진다(메시지가 순서를 적는다). 그 권한을 `PUBLIC`이 가졌으면 `REVOKE … FROM PUBLIC`으로 거둔다.
  - 운영자 CLI(`kubectl exec`로 api Pod에서 돌리는 `keys`·`grants`·`settings` 등)도 이제 `werft_app`으로 붙는다. Compose와 같다.
  - 앞선 release로 되돌리면 앱은 다시 `DATABASE_URL`로 붙는다. `werft_app`과 그 권한은 남지만 쓰이지 않는다.
- **Kubernetes에서 설치·업그레이드 뒤 worker 격리를 확인하는 hook Job이 한 번 돈다.** scheduler가 켜진 설치에서 `post-install`·`post-upgrade` hook `<fullname>-isolation-check`가 worker 라벨을 단 Pod로 api 세 포트(3000·3100·3200)와 클러스터 DNS에 닿는지만 시험한다(인터넷, 메타데이터 주소, 데이터베이스는 시험하지 않음). 로그 마지막 줄이 판정이다: `isolated`, `reachable`(CNI가 NetworkPolicy를 집행하지 않거나 `networkPolicy.enabled`가 false), `unproven`(egress proxy에도 닿지 못해 판정할 수 없음). 어느 판정도 설치·업그레이드를 막지 않으므로, 올린 뒤 `kubectl -n <namespace> logs job/<fullname>-isolation-check`로 판정을 읽는다. 다만 Pod가 240초 안에 끝나지 못하면(이미지 pull 지연, Pending, quota) hook이 실패해 release가 실패할 수 있다. `isolationCheck.enabled: false`로 끈다.
  - Job은 `images.controlHost`와 `upgrade.resources`로, worker와 같은 `worker.nodeSelector`·`worker.tolerations`·`worker.runtimeClassName`에서 돌고 ServiceAccount 토큰을 싣지 않는다. 끝난 Pod는 다음 설치·업그레이드까지 남아 `app.kubernetes.io/component=worker`로 고른 Pod 목록에 `Completed`로 보인다. `werft.session-execution-id`·`werft.generation` 라벨이 없어 scheduler는 이 Pod를 세지 않고, `scheduler.workerDisruptionBudget`의 PodDisruptionBudget도 이 Pod를 고르지 않는다.
- **올린 날 90일이 넘은 로그인은 다음 요청에서 다시 로그인한다.**(JeongJaeSoon/werft#3526) 에이전트 세션은 서버에서 계속 돌아 잃는 것이 없다. 전처럼 두려면 올린 뒤 admin이 `PATCH /v1/credential-lifetimes`에 `{"web_session_max_days": null}`을 저장한다.
- **만료 없이 발급하던 key는 이제 90일 뒤에 만료된다.**(JeongJaeSoon/werft#3526) API(`POST /v1/api-keys`), 콘솔, `keys create` 모두 같다. 만료가 없기를 기대하고 key를 발급하는 스크립트는 최대 수명(기본 365일) 안의 `expires_at`이나 `keys create --expires-in-days <days>`를 넣는다. 365일보다 뒤의 `expires_at`을 보내던 호출은 `400`을 받는다. 어떤 종류를 전처럼 두려면 그 종류의 값에 `null`을 저장한다.
  - `keys create`는 stderr에 `key_id` 줄 다음으로 `expires_at <시각|never>` 줄을 하나 더 적는다. stdout의 평문 한 줄은 그대로다.
- **이미 있는 key는 올려도, 최대 수명을 바꿔도 달라지지 않는다.**(JeongJaeSoon/werft#3526) 만료가 없는 key는 계속 만료가 없다.
- **되돌려도 따로 할 일은 없다.**(JeongJaeSoon/werft#3526) migration `0537_credential_lifetimes`가 `login_settings` 한 줄에 열 다섯을 더하고, 앞선 릴리스는 이 열을 읽지 않는다. 되돌리면 로그인은 전처럼 밀리고 key는 요청한 만료로 발급되며, 그사이 발급한 key의 만료는 남는다.
  - 새 web의 key 발급 화면은 "비우면 90일 뒤 만료"라고 안내한다. 앞선 api가 섞여 도는 동안에는 비운 key가 만료 없이 발급되므로, api와 web을 함께 올리거나 api를 먼저 올린다.
- **올려도 key는 달라지지 않는다.**(JeongJaeSoon/werft#3631) migration `0575_api_key_lifetime_applied`가 `api_keys`에 빈 열 하나를 더할 뿐이고, admin이 적용하기 전에는 어떤 key의 만료도 바뀌지 않는다. 앞선 릴리스는 이 열을 읽지 않으므로 되돌려도 따로 할 일은 없고, 그사이 적용으로 받은 만료는 남는다.
- **api를 web보다 먼저 올린다**(JeongJaeSoon/werft#3527). 웹이 세션 응답의 새 칸 `admin_termination`을 읽어 관리자 종료를 보인다. 옛 api에서는 그 칸이 없어 관리자 종료가 보이지 않는다. migration 하나가 `sessions`에 빈 `admin_stop` 칸을 더하며, 되돌릴 때 그 칸은 남아도 옛 판이 읽지 않는다.
- **api와 web을 함께 올린다**. 관리자의 `GET /v1/auth/me` 권한 목록에 `session.execution_revoke`가 더해진다. 새 api와 옛 web이 섞인 동안 운영 콘솔은 막히지 않고 브라우저 콘솔에 계약 경고가 남으며, 개발 빌드에서만 실패한다.
- **migration 0536이 `sessions`에 회수 주체 칸을 더한다**. 행을 다시 쓰지 않고, 잠금은 30초를 넘기면 멈춘 뒤 다시 돈다. 옛 api 이미지가 admin이 회수한 세션을 `grants.ts restore`로 풀면 실패하니, 새 이미지에서 다시 부른다.
- api를 web보다 먼저 올린다. 옛 api는 `emergency_stop`을 싣지 않으므로, 새 web만 먼저 올라가면 긴급 정지된 에이전트가 콘솔에서 "일시 정지"로 보이고 누가 멈췄는지가 보이지 않는다.
- **worker를 따로 둔 namespace로 옮기려면 `worker.namespace.name`을 정하고 업그레이드한다.** 도는 세션은 옛 namespace에서 끝나고, 새 세션의 worker부터 새 namespace에 뜬다. 옛 namespace에 worker Pod·workspace PVC가 남지 않으면 한 번 더 업그레이드해 옛 namespace의 권한을 지운다. 옛 namespace가 비기 전에 이름을 다시 바꾸면 업그레이드가 멈춘다. 되돌리려면 옛 이름을 다시 정하고 같은 순서를 따른다.
  - `images.pullSecrets`를 쓰면 같은 이름의 Secret을 worker namespace에 먼저 만든다. chart는 Secret을 복사하지 않으며, 클러스터에 닿는 설치에서는 없을 때 만드는 명령을 보이고 멈춘다.
  - 이미 만든 namespace를 쓰려면 `worker.namespace.create: false`로 둔다. chart가 만든 namespace는 `helm uninstall` 뒤에도 남는다.
  - `helm template`으로 그리는 GitOps 설치는 클러스터를 읽지 못해 새 설치도 release namespace를 쓴다. 나누려면 `worker.namespace.name`을 정하되, 도는 세션을 모두 끝낸 뒤 옮긴다.
  - `helm template`·GitOps 설치와 `worker.namespace.create: false`로 미리 만든 namespace에는 PSA 라벨을 옮기지 못한다. worker namespace에 release namespace와 같은 `pod-security.kubernetes.io/*` 라벨을 직접 달거나 `worker.namespace.podSecurity`를 정한다. NOTES와 render된 Namespace 주석이 이를 알린다.
  - release namespace에서 옮긴 설치에는 옮기기 전의 isolation-check Job이 release namespace에 남는다. 그 Pod는 worker로 세지 않아 옮김을 막지 않으며, 지워도 된다.
- **새 Kubernetes 설치에서도 worker를 release namespace 하나에 두려면 `worker.namespace.name`에 release namespace 이름을 그대로 정한다**(JeongJaeSoon/werft#3698). 값은 JeongJaeSoon/werft#3530부터 있었고 이번에 문서에 적었다. chart는 namespace를 만들지 않고 worker 자원·scheduler Role·worker NetworkPolicy가 release namespace에 생긴다. 대신 나누기가 막으려던 것이 다시 열린다. 같은 scheduler Role로 release namespace의 Secret(master key 포함)과 Pod 로그를 읽고, Secret·Pod·PVC를 만들고 지울 수 있다. 그래서 다른 ServiceAccount로 Pod를 띄울 수 있고(`serviceAccounts.api`에 IRSA를 달았다면 api의 cloud IAM 역할까지), 본체 Pod를 지우거나 본체 라벨을 단 Pod로 본체 Service의 연결을 받을 수 있고, 운영자가 그 namespace에 둔 PVC를 지우거나, 그 PVC를 붙인 Pod를 띄워 데이터를 읽을 수 있다. release namespace에서 worker label을 붙인 Pod도 worker 네트워크 길을 얻는다.
- **문맥을 버린 세션(start_fresh, 다시 시작)도 버리기 전 transcript와 작업 폴더 저장본이 checkpoint GC에서 지워지지 않는다**(JeongJaeSoon/werft#3580). 버림마다 그때의 마지막 checkpoint 하나(fallback 기준이었으면 둘)가 세션이 purge될 때까지 남아 객체 저장소 사용량이 조금 늘 수 있다. migration `checkpoint_context_retired`는 `checkpoints`에 null 칸 하나를 더하고(`lock_timeout` 30초, 다시 돌려도 된다) 행을 다시 쓰지 않는다. migrate를 새 이미지 배포보다 먼저 돌리는 평소 순서면 된다.
  - 롤링 업그레이드 중 옛 GC pod는 새 표시를 몰라 표시된 저장본도 지울 수 있다(업그레이드가 끝날 때까지).
  - 이 판 전에 이미 수거된 저장본은 되살릴 수 없다. 이 판 전에 버렸고 아직 수거되지 않은 저장본은 다음 GC부터 지켜진다.
- **열리지 않는 봇 토큰이 있어도 Slack 앱 지우기가 끝난다**(JeongJaeSoon/werft#3529). 저장된 봇 토큰을 이 서버가 열지 못하면(키가 다르거나 저장된 값이 망가짐) 전에는 앱이 `deleting`에 남아 지울 길이 없었다. 이제 그 토큰은 다른 비밀과 함께 열지 않은 채 버려지고 지우기는 끝난다. 이때 `auth.revoke`는 보내지 않으며, 지우기 응답의 `slack_cleanup`에 `bot_token_unreadable: true`와 `failed_steps: ["auth.revoke"]`가 나오고 `delete_slack_app` receipt에도 같은 표시가 남는다. 콘솔도 같은 안내를 보인다.
  - 그 앱의 봇 토큰은 Slack에서 철회되지 않았으므로 계속 쓸 수 있다. Slack 앱 설정(api.slack.com/apps의 OAuth & Permissions)에서 직접 철회하고, 앱이 아직 남아 있으면 거기서 지운다.
  - 이 필드가 생기기 전에 쓴 `delete_slack_app` receipt와 그 안의 `slack_cleanup`에는 `bot_token_unreadable`이 없다.
- **보안 이상을 세는 지표 셋과 예시 경보를 더했다**(JeongJaeSoon/werft#3513). metrics 역할이 최근 10분에 막힌 주소 수(`werft_egress_denials_last_10m`)와 한 세션의 최댓값(`werft_egress_denials_top_session_last_10m`), 도구 거절 수(`werft_tool_denials_last_10m{basis}`)를 내고, api 지표 포트가 egress 판정기의 401·409 수(`werft_egress_authorizer_refusals_total{code}`)를 낸다. 세션 id는 라벨이 아니다. 경보가 떠도 세션을 끊거나 격리하지 않는다. 규칙 예시는 지표 수집 문서 5절에 있다.
  - Compose의 Datadog overlay를 쓰면 `datadog` 역할에 두 표를 읽을 권한을 더한다: `GRANT SELECT ON TABLE egress_denials, tool_call_audits TO datadog;`. 더하지 않으면 새 DB 질의만 실패하고 다른 질의는 그대로 돈다. 새 monitor 셋은 `infra/datadog/definitions/monitors.json`에 있다.
- **`worker.runtimeClassName`과 `worker.vm.runtimeClassName`의 값 읽는 법이 chart와 scheduler에서 같아지고, 같은 이름을 두 칸에 적으면 렌더가 실패한다.**(JeongJaeSoon/werft#3726) 앞뒤 공백은 지우고 비었거나 공백뿐인 값과 `null`은 없음으로 본다. 남은 이름이 Kubernetes 객체 이름 규칙(소문자·숫자·`-`·`.`, 253자 이하)에 어긋나면(대문자, U+FEFF 같은 보이지 않는 글자) 렌더가 `is not a Kubernetes object name`으로 실패한다. 올리기 전에 값을 클러스터의 RuntimeClass 이름 그대로 고친다. 이미 이 값을 쓰는 설치가 두 칸에 같은 이름을 적었다면 `helm upgrade`가 `worker.vm.runtimeClassName must differ from worker.runtimeClassName`으로 실패하므로, 올리기 전에 `worker.vm.runtimeClassName`을 비우거나 다른 RuntimeClass로 바꾼다. 한 값이 공백만 있던 설치는 이제 격리 확인 Job의 Pod도 그 값을 싣지 않는다.
  - `worker.vm`을 map이 아닌 값(예: `worker.vm: gvisor`)으로 적으면 렌더가 `worker.vm is a map`으로 실패한다. 이름은 `worker.vm.runtimeClassName`에 적는다. 이름은 따옴표로 적는다. 따옴표 없는 `0`과 `false`는 없음으로, `007`은 `"7"`로 읽힌다.
  - 이미 `worker.runtimeClassName`을 적은 설치는 동작이 같다. 이 값의 뜻이 "모든 worker의 runtime"에서 "표준 수준 worker의 runtime"으로 좁아졌을 뿐이다.
  - 에이전트의 보안 수준 기본은 표준이다. 표준은 `worker.runtimeClassName`에 gVisor RuntimeClass를 적은 설치에서 gVisor로 돌고, 적지 않은 설치는 노드의 기본 runtime으로 돈다. 낮춤은 runtime 이름을 싣지 않으므로 기본 runtime을 runc가 아닌 것으로 바꿔 둔 클러스터에서는 runc가 아니다.
  - 최고 수준은 `worker.vm.runtimeClassName`에 적는다. KVM을 쓸 수 있는 노드 풀, Kata Containers, 그 RuntimeClass는 운영자가 준비하며 chart는 만들지 않는다. EKS 노드 준비와 값 규칙은 [Kubernetes 설치](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/kubernetes#6-더-강한-격리gvisor-선택)에 있다.
- **api를 web보다 먼저 올린다.** 에이전트 응답에 `security_level`이 필수 칸으로 더해져서, 새 web이 옛 api와 섞이면 계약 검사가 응답을 거절한다. migration `agent_security_level`은 `agents`에 기본값 `standard`인 칸 하나를 더하고(`lock_timeout` 30초, 다시 돌려도 된다) 행을 다시 쓰지 않는다. Docker Compose 설치는 worker가 Docker 데몬의 기본 런타임으로 돌므로 `standard`를 준비된 것으로 보고, VM 런타임이 없어 `highest`는 준비되지 않은 것으로 본다. 이 판정은 Compose 파일이 api에 넘기는 `EXECUTION_BACKEND=local_docker`로 한다. 이 값이 없는 api는 Kubernetes처럼 RuntimeClass 이름만 보므로, Compose 설치에서도 `standard`로 올릴 수 없다.
- **Compose 파일을 저장소의 것 대신 직접 고쳐 쓰는 설치는 api 서비스 환경에 `EXECUTION_BACKEND: local_docker`를 더한다.** 저장소의 Compose 파일을 그대로 쓰는 설치는 할 일이 없다.
- **Helm chart에서는 `api.extraEnv`, `scheduler.extraEnv`, `config.limits` 어디에든 `EXECUTION_BACKEND`, `EXECUTION_K8S_WORKER_RUNTIME_CLASS`, `EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS`를 적으면 렌더가 거절된다.** 빈 값으로 적어도 같다. 적어 둔 values 파일이 있으면 그 줄을 지우고, RuntimeClass 이름은 `worker.runtimeClassName`과 `worker.vm.runtimeClassName`으로 적는다. api와 scheduler 가운데 한쪽만 이 값을 받으면 worker가 실제로 쓰지 않는 수준을 api가 준비됨으로 볼 수 있기 때문이다.
- **api Deployment가 `EXECUTION_K8S_WORKER_RUNTIME_CLASS`와 `EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS`를 받는다.** 값을 켠 설치에서만 환경 변수가 생기고, 켜지 않은 설치의 render는 그대로다. `worker.vm.runtimeClassName`을 채우면 격리 확인 Job(`isolation-check`)이 `-vm` 이름으로 하나 더 만들어져 그 RuntimeClass 아래에서 같은 검사를 한다. migration `worker_launch_runtime`은 `worker_launches`에 null 칸 하나를 더하고(`lock_timeout` 30초, 다시 돌려도 된다) 행을 다시 쓰지 않는다. 이 칸이 빈 launch는 표준 수준으로 읽히므로 떠 있던 worker는 다시 만들어지지 않는다. 이 판에서 이전 판으로 되돌리면(helm rollback), 이전 판 scheduler는 새 판이 예약한 아직 worker가 묶이지 않은 launch를 `spec_mismatch`로 한 번 다시 만들고 `replacement_count`가 1 오른다(이미 한도면 그 launch는 멈춘다). 묶인 worker와 세션은 그대로다.
- **`--personal`을 쓰던 스크립트를 바꾼다**(JeongJaeSoon/werft#3699). 개인 키가 필요하면 그 사람이 화면에서 만들게 한다. 개발용 스택의 `scripts/local.sh demo-key`는 같은 이름 그대로 두고, 이제 데모 owner가 웹 로그인으로 `POST /v1/api-keys`를 불러 키를 만든다. `demo-key --scopes <scope>[,<scope>...]` 꼴은 같지만, 전에는 keys CLI로 넘기던 `--expires-in-days`와 `--scopes=…` 꼴은 이제 사용법 안내와 함께 거절되고 키는 만들어지지 않는다.
- **worker가 뜰 때의 시작 종류와 단계별 시간을 metrics 역할의 `/metrics`가 낸다. 할 일은 없다.** 새 지표는 `werft_worker_startups_total{start_kind}`와 `werft_worker_startup_duration_seconds{phase, start_kind}`(histogram, 단계는 `launch`·`workspace`·`engine`)다. 새 env와 chart 값은 없다.
  - migration `0599_worker_startup_totals`가 시작 종류마다 한 행인 새 표 `worker_startup_totals`를 만든다. 다른 표는 건드리지 않는다.
  - worker는 새 경로 `/internal/worker/startup`으로 알린다. api를 worker보다 먼저 올리지 않으면 그 사이 시작은 세지 않을 뿐(worker 로그에 `worker.startup.not_reported` warn 한 줄) 세션에는 영향이 없다. 옛 worker는 알리지 않으므로 그 시작은 지표에 없다.
- **Kubernetes 설치에서 worker Pod의 메모리 request만 낮추는 Helm 값 `worker.memoryRequestMb`와, 사람의 turn worker를 배경 작업 worker보다 앞에 두는 `worker.priorityClasses.enabled`를 더했다. 둘 다 기본은 꺼짐이다.** 값을 두지 않으면 그려지는 manifest와 worker Pod spec이 앞선 판과 같다(request = limit, PriorityClass 없음). `worker.memoryRequestMb`(1 이상 `worker.memoryMb` 이하)를 두면 다음 launch부터 Pod가 Burstable이 되어 노드당 세션이 늘고(16GiB 노드에서 1024면 3개가 15개, vCPU가 넉넉할 때), 노드 메모리가 모자라면 request보다 많이 쓰는 worker가 축출되어 turn이 끊긴다. 늘어난 자리를 쓰려면 `config.limits.EXECUTION_SLOT_LIMIT`도 올린다. `worker.priorityClasses.enabled: true`는 클러스터 범위 PriorityClass 둘(값 0과 -1000, 둘 다 선점 없음)을 만들므로 namespace 권한만 받은 설치자는 켜지 않는다. 고르는 법과 측정값은 [용량 계획](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/capacity#메모리-request-낮추기와-우선순위선택)에 있다. Docker Compose 설치는 달라지는 것이 없다.
- **routine(정해진 시간 실행)이 연 세션이 내장 `github` 도구로 GitHub을 읽는다**(JeongJaeSoon/werft#3647). 지금까지는 세션을 연 사람이 없다는 까닭(`no_actor`)으로 서버가 통째로 실리지 않았다. 이제 그 에이전트로서 PR·CI·push 요청 조회, 저장소 목록, 저장소 붙이기를 한다. GitHub 쓰기(push 요청, PR 열기·고치기·댓글·닫기·머지, workflow 실행·재실행, 리뷰)는 아직 막는다. 사람이 연 스레드 세션에서 routine 턴이 돌 때와, routine이 연 세션에서 에이전트가 스스로 이어 가는 턴도 막는다. 거꾸로 routine이 연 세션에 사람이 직접 보낸 메시지로 시작한 턴은 그 사람의 턴이라, 사람이 연 세션에서처럼 그 사람으로서 쓰고 쓰기는 평소 정책을 따른다. 막힌 쓰기는 도구 결과에 `forbidden`·`reason_code` `routine_write_blocked`로 돌아가고, routine과 회차 id를 적은 `call_mcp` receipt를 남기며, 회차 기록에 경고를 보인다. 막히지 않는 쓰기의 `call_mcp` receipt에도, routine이 연 세션이면 `routine_id`와 `routine_run_id`가 남고(사람이 직접 보낸 턴의 receipt에는 싣지 않는다. 회차보다 앞선 턴과 실행 중 턴이 없는 호출에도 싣지 않는다) 에이전트는 `actor.agent_id`로 남는다.
  - migration `0619_routine_run_github_write_blocked`가 `routine_runs`에 NULL 칸 하나를 더한다. 옛 행은 채우지 않는다.
  - 올리는 순서는 상관없다. `GET /v1/routines/{id}`의 회차에 `github_write_blocked_at`이 더해졌지만, 새 web은 이 칸이 없는 옛 api 응답을 null로 읽는다. 옛 web이 새 api 응답을 엄격하게(개발) 읽으면 모르는 칸이라 거절하고, 운영(off/warn)은 통과한다.
- **예산 거절로 끝난 턴이 인증 실패가 아니라 예산으로 기록된다.** 팀·에이전트·요청자 월 예산 계정이 거절한 턴, 그리고 세션 한도가 호출을 열기 전에 거절한 턴이 이제 `terminal_reason: budget_exceeded`로 끝나고, 그 입력 receipt의 오류 코드도 `INTERNAL_ERROR`가 아니라 `BUDGET_EXCEEDED`다. 콘솔 대화에 따로 보이던 "Agent SDK assistant request failed" 줄은 예산 거절 턴에서 나오지 않는다. 과금과 거절 동작은 그대로다.
  - egress-proxy 경고 로그 `Provider call refused: session budget`이 거절 주체를 적는 `Provider call refused: session budget` / `Provider call refused: account budget`(`refused_by`, 계정이면 `budget_owner`)로 나뉜다. api가 아직 옛 판이면 `Provider call refused: unknown budget`으로 찍힌다. 옛 문구로 로그 경보를 걸었다면 새 문구에 맞춘다.
- **새 에이전트는 사람이 처음 초대한 채널에서 하루 조용히 들은 뒤 저절로 대화 스위치가 `on`이 된다**. 올린 뒤 만든 에이전트만 해당하고, 이미 있던 에이전트의 스위치는 그대로다. 첫 초대 채널에 게스트나 다른 조직 사람(Slack Connect)이 있거나 봇이 초대했으면 시작하지 않는다. 하루가 끝나기 전에 워크스페이스 admin이 스위치를 고르면 그 값이 유지된다. 저절로 바뀐 것은 `set_conversation_rollout` 영수증에 `by: shadow_day`로 남는다. migration이 `agents`에 칸 둘을 더한다(행을 다시 쓰지 않음). 하루는 그 채널을 들을 수 있게 된 때부터 센다(공개 채널은 초대 때, 비공개 채널은 승인 때). 되돌리려면 두 칸을 지운다. 롤링 중이거나 되돌린 뒤에 옛 판이 같은 행을 쓰면, 옛 판의 스위치 변경은 두 칸을 지우지 않는다. 그래서 옛 판에서 하루 듣는 중인 에이전트를 `off`로 내렸다가 `shadow`로 올리면 남은 `conversation_shadow_since` 때문에 하루가 지난 뒤 `on`이 되고, 기다리는 에이전트를 `shadow`로 올렸다가 `off`로 내리면 남은 `conversation_shadow_awaits_invite` 때문에 다음 초대가 하루를 시작한다. 두 칸은 `rollout`이 `shadow`나 `off`일 때만 읽으므로 `on`으로 올린 행은 영향이 없다.
  - 서버의 대화 runtime이 한 번도 보고한 적이 없으면(compose·Helm 기본은 runtime이 꺼져 있다) 하루를 시작하지 않고 하루가 지나도 `on`으로 올리지 않는다. 에이전트는 `off`로 첫 초대를 기다리고, runtime이 보고한 뒤의 다음 사람 초대에서 하루가 시작된다.
  - 하루 동안 그 에이전트는 사람이 고른 `shadow`와 같이 듣기 설정이 `free`인 채널의 멘션 없는 글을 판단 버퍼에 담는다. 게스트 글과 Slack Connect 채널 글은 `on`이 된 뒤에도 담지 않는다.
- **에이전트를 게시하면 담당 팀의 관리 채널에 게시 안내 카드가 한 번 올라온다**(PR 번호는 연 뒤 더한다). 카드에는 게시한 사람, 담당 팀, 부르는 법, 홈 탭 안내, 공지에 붙일 소개 문안이 든다. 멤버에게 개별 DM은 보내지 않는다. 공개 채널에는 앱이 안내 전에 알아서 들어가지만 사람이 앱을 내보낸 공개 채널에는 다시 들어가지 않는다. 그 채널과 앱이 없는 비공개 채널에서는 안내를 보류하며 에이전트 목록과 홈에 **관리 채널에 앱 초대 필요**를 띄운다. 그 채널에서 `/invite @에이전트 이름`을 하면 보류된 안내가 한 번 올라간다. 게스트나 Slack Connect 사람이 있는 채널에는 올리지 않는다. 채널이 없는 팀의 이미 게시된 에이전트는 멈추지 않고, 팀이 채널을 정하면 보류된 안내가 한 번 올라간다.
  - 마이그레이션 `publish_notice`가 `slack_outbox` 종류 검사에 새 종류를 더하고, `slack_apps`에 비어 있는 칸 둘(`notice_hold`, `notice_hold_channel_id`)과 형식 검사를 더한다(`lock_timeout` 30초, 다시 돌려도 된다, 행을 다시 쓰지 않는다). 앞 판은 새 종류도 새 칸도 쓰지 않는다.
  - 섞인 판: 에이전트 목록 응답의 `slack_action`에 값 `managing_channel_invite_needed`가 생겼다. 값을 모르는 옛 web은 그 응답을 읽지 못하므로 web을 api보다 먼저 올린다. 새 종류의 행은 값을 모르는 앞 판 이미지가 가져가지 않고 기다린다.
  - 안내를 올리는 일은 Slack 역할 pass 안의 한 단계가 한다. 새 환경 변수나 새 Slack scope는 없다(`channels:read`·`groups:read`·`channels:join`은 이미 봇 scope에 있다).
- **관리 채널은 공개 채널 이름으로 찾아 고를 수 있다**([JeongJaeSoon/werft#3683](https://github.com/JeongJaeSoon/werft/pull/3683)). 워크스페이스에 설치된 Slack 앱이 있으면 팀 화면의 **관리 채널**과 게시 확인창에서 공개 채널을 이름 일부로 찾아 고른다(`GET /v1/teams/{team_id}/slack-channels`). 비공개 채널은 다른 에이전트의 앱이 들어가 있어도 결과에 나오지 않으며, 채널 ID나 채널 링크를 붙여 넣어 정한다. 설치된 앱이 없으면 붙여 넣기만 된다.
  - 섞인 판: 새 라우트를 모르는 옛 api에서는 새 web의 찾기가 실패하지만 붙여 넣기는 그대로 되고, 옛 web은 새 api와 그대로 돈다. 올리는 순서는 상관없다.
- **팀에 관리 채널 칸이 생겼다**(JeongJaeSoon/werft#3672). 팀이 담당하는 에이전트의 게시 안내를 올릴 Slack 채널(`C…`나 `G…` 채널 ID)을 팀 화면의 **관리 채널**이나 `PUT /v1/teams/{team_id}/managing-slack-channel`로 정한다. 워크스페이스 admin과 그 팀의 활성 구성원이 정할 수 있고 `set_team_managing_channel` receipt가 남는다. 새 에이전트를 게시할 때 담당 팀에 채널이 없으면 게시 확인창이 채널을 묻고, 정해야 게시할 수 있다. 이미 게시된 에이전트는 멈추지 않는다. Slack 앱이 설치된 그런 에이전트는 목록과 홈의 지금 할 일에 **관리 채널 지정 필요**로 보인다.
  - 마이그레이션 `0597_team_managing_slack_channel`이 `member_teams`에 비어 있는 `managing_slack_channel_id` 칸과 형식 검사를 더한다. 칸은 비어 시작하고 행을 다시 쓰지 않는다. 앞 판은 이 칸을 모른 채 그대로 돈다.
  - 섞인 판: 에이전트 목록 응답의 `slack_action`에 값 `managing_channel_unset`이 생겼다. 값을 모르는 옛 web은 그 응답을 읽지 못하므로 web을 api보다 먼저 올린다. 새 web과 옛 api의 조합은 문제 없다. 옛 api는 팀 응답에 칸을 보내지 않고, 그러면 게시 확인창은 채널을 묻지 않는다.
- **거절된 외부 접속 기록을 세션 정리로 지우지 않는다.** 오래 쓰지 않아 정리된 세션의 거절 기록(`egress_denials`)이 이제 남아, 에이전트·워크스페이스의 거절 주소 요약에 계속 나온다. 지우는 때는 워크스페이스의 감사 기록 보관 기한(`audit_retention_days`, 기본 90일) 하나뿐이다. migration은 없다.
  - 정리된 세션의 거절 줄도 보관 기한까지 DB에 남으므로, 올린 뒤에는 정리로 줄던 이 표의 크기가 보관 기한만큼 쌓인다. 거절 주소는 도구가 시도한 이름 그대로다.
- 감사 표를 지우지 않으므로 DB와 백업이 감사 행만큼 계속 커진다. 디스크와 백업 크기를 지켜본다.
- 업그레이드 도중 앞선 판 control-host의 reconciler가 도는 동안에는 `egress_denials`의 `DELETE`가 남고, 새 판 migrate 뒤에 거둔다.
- **migrate가 끝나면 control-host를 곧바로 올린다.** 그 뒤 앞선 판 reconciler는 막힌 주소 지우기에서 권한 오류(`42501`)를 받아 그 pass를 실패로 끝내 unhealthy가 되고, 실패가 3번 이어지면 그 role이 다시 시작한다. 그 지우기 뒤의 단계(웹 세션 삭제, 복사된 세션 변수 값 지우기, 오래 안 쓴 세션 정리, exchange·budget 정산 등)는 새 control-host가 뜰 때까지 미뤄진다. 잃는 것은 없고 새 reconciler가 이어 한다.
- **권한 판정의 허용도 모두 감사 기록으로 남긴다.** 지금까지 남지 않던 워크스페이스·에이전트·세션 읽기와 사유 없는 세션 쓰기의 허용이 `authz_decisions`에 "일반 허용"(`ordinary_allow`)으로 남는다. 감사 화면과 `GET /v1/audit/events`의 기본 목록·총수·내보내기는 전과 같은 줄만 보이고, `include_ordinary_allows=true`를 주면 일반 허용도 보인다.
  - 읽기는 한 시간 창마다 한 줄에 횟수를 세고, 바꾸는 동작은 요청마다 한 줄이다. 같은 주체가 같은 길로 같은 대상을 읽으면 UTC 정시부터 한 시간 동안은 한 줄이고, 목록과 내보내기의 그 줄에 횟수(`counted.count`)와 마지막 시각(`counted.last_at`)이 함께 나온다. 줄의 `at`은 첫 읽기이고 `request_id`는 첫 요청의 것이라, 그 창의 둘째 읽기부터는 `X-Request-Id`로 줄을 찾을 수 없다.
  - 횟수와 마지막 시각은 새 표 `authz_decision_repeats`에 둔다. `authz_decisions`의 줄은 전처럼 고칠 수 없다. 새 표의 줄은 앱의 DB role이 지울 수 없고, 횟수를 올리고 마지막 시각을 뒤로 옮기는 것 말고는 고칠 수 없다(표의 trigger). 이 표의 줄은 보관 기한이 지나도 지우지 않는다.
  - `authz_decisions`가 전보다 빨리 커진다. 바꾸는 동작은 요청마다 한 줄이고, 읽기는 주체·대상마다 시간당 한 줄이다(1초마다 한 세션을 읽는 API client 하나가 하루 24줄). 감사 줄은 보관 기한(`audit_retention_days`)이 지나도 DB에서 지우지 않으므로, 올리기 전에 DB 디스크 여유를 본다. 감사 화면의 기본 목록은 일반 허용 줄을 건너뛰는 부분 색인으로 읽어, 일반 허용이 쌓여도 느려지지 않는다.
  - 판정 줄을 쓰지 못하면 그 요청은 허용되지 않는다. DB가 쓰기를 받지 못하는 동안에는 읽기 요청도 `503`이다. 직렬화 충돌·교착·잠금 시간 초과는 요청 안에서 한 번 다시 쓴 뒤에 `503`으로 답한다.
  - migration `0602`은 `authz_decisions`에 칸 하나(상수 기본값, 표를 다시 쓰지 않음)와 부분 색인 하나(`CONCURRENTLY`)를 더하고, 표 `authz_decision_repeats`와 그 trigger를 만든다. 큰 표에서는 색인을 만드는 동안 migrate가 오래 걸릴 수 있다. 도중에 멈추면 다시 돌린다.
  - 올리는 동안 옛 api 프로세스가 처리한 읽기의 허용은 줄이 남지 않는다. 모든 프로세스가 새 판이 되면 닫힌다. 되돌리면 일반 허용 줄이 더 생기지 않을 뿐이고, 이미 쓴 줄은 남는다.
- **egress proxy가 막은 요청을 실행 시도 하나에 50줄까지만 기록하고 나머지를 버리던 것을 없앴다.** 51번째부터 버리던 거절도 `egress_denials`에 남는다. 같은 turn·주소·메서드·까닭의 거절이 되풀이되면 줄을 늘리지 않고 그 줄의 횟수(`count`)와 마지막 시각(`last_at`)을 올린다. 처음 시각은 `first_at`이다.
  - 같은 turn에 같은 주소가 다른 메서드나 다른 까닭으로 막히면 이제 줄이 따로 남는다(전에는 처음 것만 남았다). 세션 기록의 "막은 주소" 줄과 막힌 주소 목록의 turn 수는 전처럼 turn과 주소마다 한 번이다.
  - `werft_egress_denials_last_10m`은 최근 10분에 처음 기록된 줄 수다. 줄이 turn·host·port·메서드·까닭마다 하나가 되어 같은 트래픽에서 전보다 클 수 있고, 되풀이는 세지 않는다.
  - `count`는 proxy가 API에 알린 횟수다. proxy는 거절을 5초 동안 기억해 그 안의 되풀이는 알리지 않으므로, 엔진이 실제로 시도한 수보다 작을 수 있다.
  - migration `0602`은 `egress_denials`에 칸 셋(표를 다시 쓰지 않음)과 unique 색인 하나(`CONCURRENTLY`)를 더하고, 옛 unique 제약을 새 색인으로 바꾼다. 전에 쓴 줄은 `count`가 1이고 두 시각이 비어 있으며, 비어 있으면 `created_at`으로 읽는다.
  - 올리는 동안 옛 api 프로세스가 받은 거절은 전처럼 50줄에서 멈추고 되풀이를 세지 않는다. 모든 프로세스가 새 판이 되면 닫힌다.
- **감사 기록을 에이전트로 거르고, MCP 호출 줄에 서버와 도구가 보인다.** GET /v1/audit/events·내보내기·개수가 `agent_id`를 받고, 줄마다 `mcp`(서버·도구, MCP 호출이 아니면 null)가 붙는다. 감사 화면은 거르기를 주소에서도 받는다(`agent_id`, `action`, `period`, `kind`, `actor_user_id`). api를 web보다 먼저 올린다. 새 web이 옛 api를 만나면 에이전트를 실은 거르기만 400으로 실패하고, 나머지 목록은 그대로 열린다.
- **체크포인트 저장본 기준(`checkpoint_workspace_limit_bytes`)을 올릴 때는 세션 디스크(`EXECUTION_WORKSPACE_QUOTA_MB`, `worker.workspace.quotaMb`)도 함께 늘린다.**(JeongJaeSoon/werft#3585) 기본 `10` GiB는 기본 세션 디스크 `4096` MiB보다 커서, 기본 배포에서는 디스크가 먼저 찬다. 바꾼 값은 이제 저장할 때마다 읽혀, 저장이 막혀 있던 세션에도 다음 저장부터 닿는다.
  - 저장이 막히면 Slack 스레드 알림이 무엇이 넘었는지(작업 폴더 저장본, 커밋 기록 묶음, 추적하지 않는 파일 수, 파일 하나, 바뀐 추적 파일 합)와 그때 값·기준을 말한다. 추적하지 않는 파일이 10,000개를 넘은 경우도 이제 같은 알림을 보낸다. 대화가 `80`%를 넘을 때와 담을 수 있는 크기를 넘었을 때도 스레드에 세션마다 한 번 알린다.
  - 저장소 없는 세션은 작업 폴더 맨 위의 `dist/`, `build/`, `target/`, `.next/`, `.nuxt/`, `.svelte-kit/`, `.turbo/`, `.gradle/`를 저장본에서 뺀다. 이 맨 위 폴더는 다른 worker에서 다시 열면 없으므로 다시 빌드해야 한다. 더 깊은 곳의 같은 이름 폴더(예: `src/build/`)와 `out/`은 그대로 담는다.
- **콘솔 에이전트 관리 표의 30일 비용과 팀 고르기는 api를 올린 뒤에야 맞게 보인다. api를 web보다 먼저 또는 함께 올린다.** 새 web은 새 `GET /v1/usage/agent-costs`로 비용을 읽고 `GET /v1/agents`에 `managing_team_id`를 보낸다. 앞선 api와 함께 두면 비용 칸과 합계가 모두 "—"로 보이고, 팀을 골라도 목록이 좁혀지지 않는다. migration은 없고, web만 되돌려도 된다.
- **에이전트 상세 탭이 아홉에서 여덟으로 바뀐다**: 개요·설정·권한·기억·정해진 시간 실행·Slack·GitHub·대화. 옛 상세 설정(카드)·변경 이력·접근(MCP·스킬·패키지)은 설정 탭의 구역으로, 관리자와 접근의 주소·자격 증명은 권한 탭으로 옮겼다. 옛 주소(`?tab=card`·`release`·`access`·`admins`)는 그대로 열리며 새 탭의 해당 구역(`#set-basic`·`#set-release`·`#set-mcp`·`#acc-people`)으로 옮겨 간다(JeongJaeSoon/werft#3639). migration과 새 설정은 없다.
  - 사내 안내 글이나 runbook이 옛 탭 이름을 적고 있으면 새 이름으로 바꾼다.
- **폭이 768px보다 좁은 화면에서 웹 콘솔에 사이드바 대신 위 제목 줄과 아래 탭 줄(수신함·에이전트·세션·더보기)이 나온다.** 관리 화면과 내 계정은 새 주소 `/more`(더보기)에 모인다. 수신함 탭의 숫자는 그 사람이 답할 수 있는 권한 요청 수다. 768px 이상 화면은 바뀌지 않는다. migration과 새 설정은 없고, 할 일은 없다.
- **일본어 콘솔·Slack 안내·영수증 작업 이름·문서에서 워크스페이스 어드민 역할 이름이 `アドミン`·`admin`에서 `管理者`로 바뀐다.** 역할 표시(`role.admin`)와 "ワークスペースの管理者" 같은 안내 문구가 모두 `管理者` 계열이 되고, 동작·API·설정은 그대로다. 일본어 사용자에게 안내하는 말이 있으면 새 이름으로 맞추면 된다. 운영자가 할 일은 없다.
- **사용량 읽기가 팀·에이전트로 좁힌다**(JeongJaeSoon/werft#3559). `GET /v1/usage/summary`·`outcomes`·`series`·`breakdown`·`people`이 `team_id`(에이전트를 지금 관리하는 팀)와 `agent_id`를 받아 그 에이전트들의 세션과 대화 호출만 센다. 그 workspace에 없는 팀·에이전트 id는 빈 답이다. 옛 api는 이 두 값을 버리고 거르지 않은 합을 돌려주므로, api를 web보다 먼저 올린다.
- **사용량 탭의 세션 수·실행 시간·토큰 그래프가 `GET /v1/usage/series`를 `bucket=auto`로 읽는다. api를 web보다 먼저 올린다**(JeongJaeSoon/werft#3576). 기간에 따라 시간·날·주 묶음을 받아, 90일이면 주 묶음 13개로 그린다. `bucket=auto`를 모르는 옛 api는 이 요청을 검증 오류로 거절하므로, 새 web만 먼저 올리면 그 세 카드가 읽기 실패로 나온다. 다른 카드와 개요 탭은 그대로 읽힌다.
- **`POST /v1/sessions`가 `agent_id`를 받는다. 세션은 그 에이전트의 지금 설정, 곧 마지막으로 저장한 설정으로 시작한다.**(JeongJaeSoon/werft#3638) `agent_release_id`는 이번 릴리스 동안만 그대로 받고 다음 릴리스에서 뺀다. 이 필드로 만든 세션의 `201` 응답에는 `Deprecation: true` 헤더가 붙는다. 두 필드를 함께 보내거나 둘 다 빼면 400이다. 미리보기(`preview: true`)만은 계속 `agent_release_id`로 시험할 release를 정한다.
  - API·SDK로 세션을 만드는 스크립트는 `agent_id`(`GET /v1/agents`의 `id`, 콘솔 에이전트 상세 주소의 ID)로 옮긴다. SDK 예제는 `WERFT_AGENT_RELEASE_ID` 대신 `WERFT_AGENT_ID`를 읽는다. 로컬 스택에서는 `scripts/local.sh demo-agent <slug>`가 데모 에이전트의 ID를 찍는다.
  - `agent_id`를 보내는 클라이언트는 api를 먼저 올린 뒤 쓴다. 옛 api는 모르는 필드라 400으로 거절한다.
  - 같은 `Idempotency-Key`로 재시도하면서 `agent_release_id`를 `agent_id`로 바꿔 보내면, 같은 에이전트를 가리켜도 본문이 달라 `409 IDEMPOTENCY_CONFLICT`다. 재시도는 처음 보낸 본문 그대로 보내고, 필드를 바꿀 때는 새 키를 쓴다.
- **metrics 역할이 모델 회사가 막은 줄에 선 호출 수와 가장 오래 기다린 초를 등급별로(`werft_provider_line_waiting`, `werft_provider_line_oldest_wait_seconds`), 줄에 선 에이전트별로(`werft_provider_line_agent_waiting`, `werft_provider_line_agent_oldest_wait_seconds`, 라벨 `agent`는 slug) 낸다.** 동작과 설정은 바뀌지 않는다. 에이전트별 series는 기다리는 동안만 있으니 경보는 등급별 지표에 건다.
- **metrics 역할이 줄이 서 있는 동안 최근 1분에 에이전트 자신의 일로 내보낸 배경 호출 수를 에이전트별로(`werft_provider_line_agent_sent_last_minute`, 라벨 `agent`는 slug) 낸다.** 이를 위해 migrate가 `provider_call_line`에 빈 값을 허용하는 열 `owner_key`를 더하고 작은 표 `provider_line_outs`를 만든다. 행을 다시 쓰지 않고, 잠금을 30초 넘게 기다리면 멈추므로 migrate를 다시 돌리면 된다. 줄의 순서는 바뀌지 않는다.
- **모델 회사가 막아 줄이 선 동안, 최근 1분에 그 줄로 배경 호출을 많이 내보낸 에이전트의 다음 배경 호출이 내보낸 호출 하나마다 10초씩 늦게 온 것으로 서서 다른 에이전트의 배경 호출보다 뒤에 나간다.** 막거나 거절하는 호출은 없고, 사람이 기다리는 호출이 먼저인 것과 그 순서는 그대로다. 새 설정과 env는 없다. 에이전트별 수는 `werft_provider_line_agent_sent_last_minute`로 본다.
- **자리가 모두 찼을 때 사람이 기다리면, 배경 작업을 남긴 채 쉬는 worker가 그 작업을 멈추고 저장한 뒤 자리를 넘긴다. 올릴 때 api(control-host)와 scheduler를 같은 판으로 올린다.** 넘김은 scheduler가 요청을 적고 api가 worker의 다음 poll에 알리는 일이라, 한쪽만 새 판이면 넘김이 일어나지 않을 뿐 다른 동작은 그대로다. 옛 worker 이미지는 알림을 읽지 않아 전처럼 제 대기 시간을 다 채운다. 되돌릴 때는 옛 판으로 내리면 되고, 새 칸과 index는 남아도 옛 판이 읽지 않는다.
  - 전에는 배경 작업(`nohup`이나 `&`로 띄운 빌드, 개발 서버)이 턴이 끝난 뒤에도 쉬는 worker 대기 시간과 배경 대기 시간을 다 채울 때까지 돌았다. 이제 자리가 모두 차고 사람이 10초 넘게 기다리면, 쉰 지 쉬는 worker 대기 시간(`worker_idle_sec`)이 지난 worker 가운데 가장 오래 쉰 것부터 멈춘다. API key, routine, 허용한 Slack 봇이 연 세션은 넘김을 부르지 않는다.
  - 멈춘 세션은 닫히지 않고 다음 입력에서 checkpoint로 이어 간다. 세션 화면에는 멈춘 명령 이름이 나온다. 저장이 실패한 worker는 내려가지 않고 그 자리에서 이어 가며, scheduler는 다음 worker에 요청한다. 알림을 받은 worker의 자리가 2분 안에 돌아오지 않을 때도 다음 worker에 요청하고, 먼저 알림을 받은 worker는 하던 저장을 마치고 내려간다.
  - migration `launch_seat_handover`는 `worker_launches`에 null 칸 둘을 더하고(`lock_timeout` 30초, 다시 돌려도 된다) 작은 index 하나를 `CONCURRENTLY`로 만든다. 행을 다시 쓰지 않는다.
  - 로그는 scheduler의 `Background work asked to stop; a person waits for the seat`와 pass 요약의 `seat_handovers_asked_count`, 지표는 `werft_seat_handover_requested_total`, `werft_seat_handover_duration_seconds`, `werft_seat_handover_late_total`(알림 뒤 2분을 넘겨 돌아온 자리 수)이다. 알림을 받고도 자리를 지킨 worker는 제 로그에 `worker.handover.kept`(`metric: seat_handover_kept_total`, `reason`은 `capture_failed`나 `not_stopped`)를 남긴다. 차례와 조건은 용량 문서의 slot 절에 있다.
- **스레드에서 만든 routine(정해진 시간 실행)이 그 스레드에서 돈다.** 지금까지는 켜져 있어도 한 번도 돌지 않았다. 회차의 첫 줄과 [멈춤] 버튼은 채널 맨 위가 아니라 그 스레드에 올라간다. 스레드에 작업 세션이 있으면 회차는 그 세션에 턴 하나를 넣고, 없으면 그 스레드에 새 세션을 연다. migration과 새 설정은 없다.
  - 스레드의 작업이 멈춰 있으면 그 회차는 건너뛰고 "스레드의 작업이 멈춰 있음"으로 적는다: 사람이 멈췄거나 일시정지함, 토큰을 많이 써서 일시정지됨, 승인이나 답을 기다림, 마지막 턴이 끊김. routine은 멈춘 작업을 깨우지 않는다. 사람이 풀면 다음 시각부터 돈다. 사람의 턴이 도는 중이면 회차의 턴은 그 뒤에 차례로 돈다.
  - 스레드의 연결이 끊겼거나, 정리로 숨겨진 작업이거나, 세션의 공유를 특정 사람·팀·본인만으로 좁혔으면 "채널에 닿지 못함"으로 건너뛴다.
  - 회차는 그 스레드의 대화 턴 줄에 한 칸으로 선다. 사람의 멘션이 먼저 서 있으면 그 뒤에 서고, 그 멘션이 연 작업이 있으면 회차의 입력을 그 작업에 넘긴다. 한 스레드의 routine 둘이 같은 시각이면 차례로: 앞의 것이 세션을 열고 뒤의 것이 그 세션에 턴을 넣는다. 다시 세우기와 "서버가 쉼"은 채널 routine과 같고, 회색 한 줄은 그 스레드에 남는다.
  - 회차가 세션에서 쓴 토큰은 그 회차가 시작할 때의 세션 누적값부터 센다.
- **작업자가 떠난 지 24시간이 넘은 열린 세션의 작업 공간을 지운다.**(JeongJaeSoon/werft#3656) scheduler가 pass마다 100개까지 지우고, 그 세션의 다음 입력은 checkpoint에서 새 작업 공간으로 되살린다(`.gitignore`가 뺀 파일은 다시 설치한다). 마지막으로 돈 턴까지 checkpoint가 덮고 그 checkpoint의 복원이 실패한 적 없는 세션만이며, 24시간은 설정이 아니다. 올린 뒤 그동안 쌓인 Docker volume과 PVC가 여러 pass에 걸쳐 줄어든다. 올릴 때와 되돌릴 때 할 일은 없고 migration도 없다([작업자가 떠난 지 24시간 지난 세션의 작업 공간을 지우는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#작업자가-떠난-지-24시간-지난-세션의-작업-공간을-지우는-릴리스)).
- **Kubernetes 설치에서 cluster autoscaler·Karpenter 축소가 worker가 있는 노드를 건드리지 않고, 선택하면 노드 비우기(`kubectl drain`)도 worker Pod를 내보내지 않는다**(JeongJaeSoon/werft#3481). scheduler가 만드는 worker Pod에 `cluster-autoscaler.kubernetes.io/safe-to-evict: "false"`와 `karpenter.sh/do-not-disrupt: "true"`가 붙는다. 노드 비우기까지 막으려면 `scheduler.workerDisruptionBudget.enabled=true`로 올린다(기본 `false`). 그러면 chart가 worker용 PodDisruptionBudget을 하나 더 그린다. 사용자에게 보이는 동작은 같다.
  - worker Pod에는 컨트롤러가 없어서 값과 상관없이 `kubectl drain`은 `--force`가 있어야 worker Pod 앞에서 멈추지 않는다. 기본(`false`)에서는 `--force`를 붙이면 drain이 앞선 판처럼 worker Pod를 내보내고 도는 턴은 끊긴다. 값을 올리면 `--force`로도 축출이 0이라 PDB가 막고, drain은 그 노드의 worker가 스스로 내려갈 때까지 선다. 노드를 막고(cordon), worker가 내려가기를 기다리고, 남은 Pod를 지운 뒤 drain하는 손 순서는 Kubernetes 업그레이드 문서의 "노드를 비울 때 도는 turn 지키기"에 있다.
  - PDB의 `disruptionsAllowed`가 늘 0이라, 켜 두는 동안 일부 클러스터 경보(PDB가 축출을 막는다는 경보)가 계속 울릴 수 있다.
  - 새 worker Pod는 이미 worker가 도는 노드에 먼저 놓인다(선호 끌림). 그래서 빈 노드가 생기고 autoscaler가 그 노드를 치운다.
  - 노드 고장, spot 회수, Pod 삭제는 축출이 아니므로 값과 상관없이 앞선 판과 같다.
  - 이 표시는 격리 stamp에 들지 않으므로 올릴 때 떠 있던 worker를 다시 만들지 않는다. 표시와 끌림은 다음에 새로 만드는 worker부터 붙는다.
- **기본 값으로 설치해도 그려지는 manifest가 바뀌는 곳은 네 줄이다**(JeongJaeSoon/werft#3484). 모두 api의 종료 대기에서 나온다.
  - api Deployment의 `terminationGracePeriodSeconds`: `45` → `50` (`api.terminationGracePeriodSeconds`)
  - api 컨테이너의 `lifecycle.preStop`: 없던 `sleep 5`가 더해진다.
  - `cut-turn-retry-since` hook의 `--grace-seconds`: `45` → `50`. 가장 긴 유예를 따라가므로 rollout 뒤 최대 50초를 기다린다.
  - 같은 hook Job의 `activeDeadlineSeconds`: `285` → `290`. 기다림 `180`초에 위 유예와 `60`초를 더한 값이다. 마이그레이션(migrate) Job은 그대로다.
  - 까닭: rolling update마다 Pod가 Service의 endpoint에서 빠지기 전에 api가 종료 신호를 먼저 받아 listener를 닫는 틈이 있다. 그 사이에 도착한 연결이 닫힌 listener에 부딪혀 실패한다. `preStop`의 5초 쉬기가 그 틈을 덮고, 유예는 쉬는 시간까지 세므로 5초를 더했다. 올릴 때 api Deployment가 새 Pod로 한 번 다시 뜨고, 사용자에게 보이는 동작은 같다. `api.terminationGracePeriodSeconds`를 따로 정했다면 `50` 아래로 내리지 않는다. 나머지 두 값은 이 값에서 계산되므로 따로 적지 않는다.
- **chart가 api의 HorizontalPodAutoscaler(HPA), api와 egress proxy의 PodDisruptionBudget(PDB), 두 Deployment의 zone·노드 흩어 놓기를 만들 수 있다. 모두 기본은 끔이다**(JeongJaeSoon/werft#3484). 끄면 그려지는 manifest는 위의 `preStop`과 유예 말고는 앞선 판과 같다. `values-aws.example.yaml`은 모두 켠다.
  - `api.autoscaling.enabled=true`: 클러스터에 metrics API(metrics-server)가 있어야 한다. 켜면 Deployment가 `replicas`를 적지 않고 `api.replicas`는 읽지 않으므로, 켜는 업그레이드에서 api가 잠깐 1개로 줄었다가 `minReplicas`로 돌아올 수 있다. 한가한 때에 켠다. api Pod 하나가 DB 연결을 15개까지 열므로 `maxReplicas` × 15를 DB의 `max_connections`와 견준다(기본 `maxReplicas: 4`는 `2`개일 때보다 30개 더). 목표 CPU 70%는 잰 값이 아니니 운영 중 보고 맞춘다. 끄면 `api.replicas`가 다시 수를 정한다.
  - `api.podDisruptionBudget.enabled`, `egressProxy.podDisruptionBudget.enabled`: 노드 비우기(`kubectl drain`)와 cluster autoscaler의 노드 줄이기가 한 번에 내보내는 Pod를 `maxUnavailable`개(기본 1)로 묶는다. rollout과 HPA의 줄이기는 묶지 않는다. egress proxy Pod는 내려갈 때 지나가던 worker 연결을 기다리지 않고 끊는다.
  - `api.topologySpread.enabled`, `egressProxy.topologySpread.enabled`: zone과 노드에 고르게 놓도록 선호만 준다. 흩을 수 없어도 Pod는 뜬다.
- **scheduler pass의 길이와 처리 수를 metrics 역할의 `/metrics`가 낸다. 할 일은 없다.** 새 지표는 `werft_scheduler_pass_duration_seconds`(histogram, 10초 칸 포함), `werft_scheduler_passes_total{outcome}`, 띄운 수·맞춰 본 실행 수·내린 쉬는 worker 수·훑은 volume 수의 counter, 단계별 시간 `werft_scheduler_pass_phase_seconds_total{phase}`, `werft_scheduler_last_pass_end_timestamp_seconds`다. scheduler 로그의 `Scheduling pass completed`에 `duration_ms`와 `phase_ms`가 붙고, 10초를 넘은 pass는 `Scheduling pass ran long`(warn)을 한 줄 남긴다. 새 env와 chart 값은 없다.
  - migration `0530_scheduler_pass_totals`가 한 행짜리 새 표 `scheduler_pass_totals`를 만든다. 다른 표는 건드리지 않는다. 옛 scheduler는 이 표에 쓰지 않으므로, scheduler를 이 판으로 올리기 전까지 새 지표는 series 없이 나온다.
- **`@werft-ai/sdk`의 기본 재시도 횟수가 2번에서 3번으로 늘고, 키 없는 명령은 어떤 응답에도 다시 보내지 않는다**(JeongJaeSoon/werft#3471). 서버가 몰릴 때 내는 503(`retryable: true`, `Retry-After`)과 429를 읽기와 `Idempotency-Key`가 있는 명령은 `Retry-After`만큼 기다려 저절로 다시 보낸다. API 오류 본문이 없는 프록시 503도 502·504처럼 다시 보낸다. 서버는 바뀌지 않는다.
  - 키가 없는 `openPullRequest`·`commentPullRequest`는 이제 `retryable: true`인 503·429에도 한 번만 보낸다. 앞선 판은 이때 다시 보냈다. 다시 보내려면 부른 쪽이 직접 한다.
  - 재시도를 끄려면 `new Werft({ maxRetries: 0 })`이나 호출 옵션 `{ maxRetries: 0 }`을 넘긴다. 앞선 횟수로 되돌리려면 `maxRetries: 2`를 넘긴다.
- **쉬는 작업자 대기 시간(`worker_idle_sec`)의 기본값이 1800초에서 120초로 바뀐다.**(JeongJaeSoon/werft#3469) 실행 설정에 값을 저장한 설치는 그대로이고, 저장한 적 없는 설치는 올린 뒤 새로 뜨는 작업자부터 답이 끝나고 2분 동안 입력이 없으면 내려간다. 다음 메시지는 저장한 곳에서 이어 가며 첫 반응이 약 3초 늦다. 턴 끝에 돌려 둔 배경 명령(빌드, 개발 서버)이 돌고 있으면 2분에 떼지 않고 30분을 더 기다린 뒤 멈춘다. 30분을 유지하려면 설정 > 워크스페이스 > 실행 설정의 "쉬는 작업자"에 1800을 저장한다. migration은 없다([쉬는 작업자 대기 시간 기본값을 120초로 내리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#쉬는-작업자-대기-시간-기본값을-120초로-내리는-릴리스)).
- **worker 이미지를 control host보다 먼저 올리지 않는다.** 이 판의 control host는 worker가 앞으로 남길 다시 확인 알림 세 종류(`system` 이벤트 `wakeup_set`, `wakeup_dropped`, `wakeup_fired`)를 알아본다. 이 판보다 앞선 control host는 그 알림을 엔진 이벤트로 저장하고, 그 줄은 나중에 control host를 올려도 세션 화면에 알림으로 보이지 않는다.
  - 이 판에서는 아직 그 알림을 쓰는 worker가 없다. 할 일은 올리는 순서뿐이고 migration은 없다.
- **migration `0595_events_wakeup_idx`가 `events`에 부분 색인 하나를 만든다. 행은 다시 쓰지 않는다.**(JeongJaeSoon/werft#3668) 세션 목록과 상세가 새 칸 `wakeup`(에이전트가 스스로 건 다시 확인)을 읽는 데 쓴다. `wakeup_*` 알림 행만 담아 작다. transaction 없이 `CONCURRENTLY`로 만들고 `lock_timeout`은 30초다. 잠금을 30초 안에 얻지 못하면 실패하니, 그때는 migrate를 다시 돌린다. 다시 돌려도 안전하다. migrate를 새 이미지 배포보다 먼저 돌리는 평소 순서면 된다.
  - 아직 그 알림을 쓰는 worker가 없어 이 판에서 `wakeup`은 늘 `null`이다.
- **migration `0528`·`0529`이 돈다. 큰 표를 다시 쓰지 않는다**(JeongJaeSoon/werft#3461).
  - `0528_conversation_runtime_tokens`: 새 표 하나와 그 유일 색인을 만든다. FK가 없어 다른 표를 잠그지 않는다.
  - `0529_conversation_turn_queue_runtime_token`: `conversation_turn_queue`에 기본값 없는 NULL 칸 `runtime_token_id`를 더한다(`lock_timeout` 30초, transaction 없이). 그 표의 잠금을 30초 안에 얻지 못하면 실패하니, 그때는 migrate를 다시 돌린다. 다시 돌려도 안전하다.
- **api를 섞어 올리는 동안(mixed version)에도 turn은 끊기지 않는다**(JeongJaeSoon/werft#3461). 옛 api가 내준 lease는 `runtime_token_id`가 NULL이라 env 열쇠(`CONVERSATION_RUNTIME_TOKEN`·`…_PREVIOUS`)로 온 요청만 다룬다. 지금처럼 모든 api와 runtime에 같은 env 값을 두면 결과가 같다.
- **env 열쇠는 api가 다시 뜰 때 바뀐다**(JeongJaeSoon/werft#3461). 두 변수에서 뺀 값은 api가 다시 뜬 뒤 거절된다. 다시 넣고 띄우면 다시 받는다. 서로 다른 값으로 뜬 api가 둘이면 나중에 뜬 쪽의 값이 정하므로, 열쇠를 바꾸는 동안에도 모든 api에 같은 값을 둔다.
- **문서 목차 개편으로 제목이 바뀐 쪽에서는 옛 제목 앵커(`#…`) 일부가 쪽 처음으로 열린다**(JeongJaeSoon/werft#3479). 옛 제목 주소를 북마크나 사내 문서에 건 곳이 있으면 새 제목의 앵커로 고친다.
- **routine에 종류(`kind`)와 볼 곳(`sources`) 칸을 더한다**(JeongJaeSoon/werft#3645). migration `0612_routine_look_around`가 `routines`에 두 칸과 CHECK 하나를 더한다. 있던 routine은 모두 `task`가 된다. 이전 판은 새 칸을 읽지 않으므로 migration 뒤의 DB에서 그대로 돈다. 아주 되돌리려면 CHECK와 두 칸을 지운다.
  - 콘솔 API `POST /v1/agents/{id}/routines`가 `kind: "look_around"`와 `sources`(저장소의 코드·이슈와 PR·CI, 워크스페이스 MCP 서버, 지난 작업)를 받는다. 둘러보기 routine은 그 에이전트를 읽을 수 있는 사람만 만들 수 있다(다른 사람은 404). 만든 둘러보기 routine은 이 판에서는 아직 돌지 않고, routine 목록의 수(`on_count`·`runs_within_day`)에도 세지 않는다.
  - **api를 web보다 먼저 올린다.** 새 web의 routine 만들기가 요청에 `kind`와 `sources`를 보내는데, 이 칸을 모르는 옛 api는 엄격한 검사로 400을 낸다.
  - **slack 역할을 api보다 먼저, 또는 함께 올린다.** 이전 판의 slack 역할은 종류를 모르고 둘러보기 routine을 보통 routine처럼 돌린다. 모든 slack 역할이 이 판이 되기 전에는 둘러보기 routine을 만들지 않는다.
- **API 요청이 돌린 DB 쿼리마다 CLIENT span이 생긴다**(JeongJaeSoon/werft#3539). trace를 켠 설치에서는 요청 span 아래에 쿼리 막대가 `SELECT`, `INSERT`, `UPDATE` 같은 이름으로 보인다. 목록 밖의 쿼리는 `postgresql`로 보인다. 수집기로 가는 span 수와 저장량이 는다. 새 env와 설정은 없다. 표본 비율은 지금 값을 그대로 따른다.
  - API 요청 밖에서 도는 쿼리(heartbeat, 배경 루프, scheduler·slack·reconciler 프로세스)에는 span이 생기지 않는다.
  - `BEGIN`·`COMMIT`은 실패할 때만 span을 낸다.
  - 쿼리가 많은 route(`GET /v1/sessions/{id}`, `GET /v1/sessions/{id}/pending-requests`, `POST /v1/sessions`, worker `append-events`·`finalize`)는 쿼리마다 span을 내지 않고, 요청 span에 `werft.db.query_count`(쿼리 수)와 `werft.db.duration_ms`(쿼리 시간 합, ms)를 싣는다. 이 route에서도 실패한 쿼리는 늘 제 span을 낸다.
  - 속성은 `db.system.name`, `db.query.text`, 목록 안 쿼리의 `db.operation.name`, 실패 때 `error.type`(SQLSTATE 코드, 없으면 오류 class 이름)뿐이다.
  - `db.query.text`에는 `$1` 같은 자리표가 든 SQL 글만 싣는다. 파라미터 값은 싣지 않는다. SQL에 글자로 적힌 상수(`'...'`, `$$...$$`, 닫히지 않은 `'...`)는 `?`로 바꾸고, 로그와 같은 가림을 거친 뒤 256자에서 자른다(잘린 글은 `…`로 끝난다). DB 오류 글은 싣지 않는다.
- **프롬프트 길이에 따라 단가가 바뀌는 경로를 Werft의 길이 구간 가격표가 센다**(JeongJaeSoon/werft#3687). Bedrock 지역, Azure 데이터 영역, 재판매사 같은 경로 224개의 구간 단가를 그 경로의 공식 가격 페이지에서 확인해 실었고, 행마다 출처 주소와 확인 날짜가 있다. 그 경로의 호출은 근거가 `table`이 되고, 옮겨 적기와 `not_carried` 표시에서 빠지며, 운영자 단가를 받지 않는다. migration은 없다.
  - 스냅샷과 값이 다른 경로는 확인한 값으로 세므로 금액이 바뀐다. 예: `us.openai.gpt-5.6-sol` 출력이 백만 토큰당 22에서 33 USD(접두 없는 Bedrock 경로는 In-Region 1.1배), Perplexity의 `grok-4.7` 캐시 쓰기가 새로 붙는다. 판촉가는 끝나는 날까지만 쓰고, 그 뒤로는 운영자 단가나 스냅샷으로 센다.
  - 공식 페이지에서 구간 단가나 구간이 바뀌는 토큰 수를 확인하지 못한 경로는 이 릴리스 동안 스냅샷이 센다. 콘솔 **모델별 비용**의 그 모델 줄에 "옮기지 않음(길이 구간)"이 보인다. 다음 릴리스로 올리기 전에 그 줄의 단가 칸에 단가를 넣는다. 넣지 않으면 다음 릴리스부터 공개 주소에서는 거절되고 사설망에서는 0원이 된다.
- **migrate가 LiteLLM 스냅샷 단가로 세던 연결의 모델에 그 단가를 운영자 단가로 한 번 옮겨 적는다**(JeongJaeSoon/werft#3448). 다음 릴리스는 스냅샷을 빼므로, 옮긴 모델은 그 뒤로도 같은 단가로 센다. 대상은 관리자가 정하지 않았고 스냅샷이 값을 주는 연결 모델(`basis: litellm`)과, 스냅샷이 모르는 별칭으로 요청하고 응답 이름이 스냅샷에 있던 호출의 요청 이름이다. 꺼 둔 연결도 옮기고, `billing: none` 연결, 성과 판정 연결, 관리자가 정한 모델, Claude·OpenAI 가격표가 아는 이름은 건드리지 않는다. migration은 없다.
  - 옮긴 모델은 근거가 `admin`, 넣은 사람이 비어 있고, 저장 항목에 `carried_from`(옮긴 스냅샷의 `price_version`)이 붙는다. 연결마다 `set_connection_model_billing` receipt가 `by: price_snapshot_carry`로 남는다. 호출은 `priced_by=admin`, `price_version=admin@<옮긴 시각>`으로 적히고 금액은 같다. 소수 6자리를 넘는 단가는 6자리로 올려 적는다.
  - 프롬프트 길이에 따라 단가가 바뀌는 모델은 옮기지 않는다. `GET /v1/installation/settings/connections`의 `model_billing[]`에 `not_carried: "prompt_tiers"`가 붙는다. 다음 릴리스로 올리기 전에 콘솔에서 단가를 넣는다. 넣지 않으면 다음 릴리스부터 공개 주소에서는 거절되고 사설망에서는 0원이 된다.
  - migrate 로그의 `note:` 줄이 옮긴 모델·연결 수, 옮기지 않은 모델 수, 연결이나 요청 이름을 몰라 읽지 못한 호출 수를 적는다. 한 번만 돌고(`installation_config`의 `model_rates_carried`), 관리자가 나중에 지운 단가는 다시 생기지 않는다.
  - 앞선 api가 남은 동안에는 옮긴 모델의 값을 콘솔에서 바꾸지 않는다. 앞선 api는 정의와 같은 `per_token`을 저장하면 항목을 지워 옮긴 단가가 사라진다. 앞선 판은 옮긴 모델을 스냅샷 단가로 세므로 섞여 도는 동안 금액은 같다. 되돌릴 때 지울 것은 없다.
- **옮겨 적기가 `azure/claude-…`처럼 `/` 앞말이 붙은 스냅샷 이름도 스냅샷 단가로 옮긴다.** 앞서 적은 옮겨 적기는 첫 `/` 앞을 뗀 이름을 Claude·OpenAI 가격표가 알면 옮기지 않았는데, 다음 릴리스에서 그 뗀 이름 조회가 없어지므로 그 모델이 값 모름이 된다. 이제 가격표가 이름 그대로 아는 모델만 건드리지 않고, 스냅샷에 그 이름 그대로 행이 있는 모델은 옮긴다. 근거는 `admin`, 금액은 같다. 길이 구간 행이면 다른 모델처럼 옮기지 않고 `not_carried: "prompt_tiers"`로 보인다. migration은 없다.
- **admin이 가격표에 없는 모델에 직접 단가를 넣는다**(JeongJaeSoon/werft#3433, `POST /v1/installation/settings/connections/{id}/model-billing`의 `rates`, 설정 문서의 `connections.<id>.model_rates`). 단가는 백만 토큰당 USD를 문자열로 쓴다(`0`부터 `10000`까지, 소수 6자리까지). `input`·`output`은 꼭 넣고, 캐시 칸은 비우면 `input`에서 채운다: `cache_read`는 `input`과 같게, `cache_write`는 `input`의 1.25배, `cache_write_long`은 2.5배다. 넣은 값도 `cache_write`는 `input`보다, `cache_write_long`은 `cache_write`·`cache_read`보다 낮게 세지 않는다. 단가는 `per_token`과 함께만 받고, Claude·OpenAI 가격표가 아는 모델에는 받지 않는다. 단가는 `provider_connections.billing_overrides`의 모델 항목에 들어간다.
  - 호출은 다음 열기부터 이 단가로 예약하고 정산한다(JeongJaeSoon/werft#3436). 요청한 모델에 운영자 단가가 있으면, 응답 이름이 단가 미상이어도 그 단가로 센다. 응답 이름에 가격표 단가가 있으면 둘 중 비싼 쪽으로 센다. 공개 주소 연결에서 요청·응답 이름 어디에도 표 단가나 운영자 단가가 없으면 그대로 단가 미상이라 거절한다. 요청 모델이 값 없음이고 응답 이름만 값이 있어도(표 단가든 운영자 단가든) 공개 끝점은 단가 미상(`unknown`)이다. 사설망에서 둘 다 없으면 그대로 0원이다.
  - 운영자 단가로 센 호출은 ledger에 `priced_by=admin`, `price_version=admin@<단가를 넣은 시각>`으로 적힌다. 가격표가 더 비싸 이긴 호출은 지금처럼 표의 `price_version`이다. migration 0524가 `provider_usage`와 `conversation_calls`의 `priced_by` 검사에 `admin`을 더한다(검사를 넓히기만 하고 row를 고치지 않는다).
  - api를 web보다 먼저 올린다. 요청 body에 새 칸이 생겨, 새 web이 옛 api에 보내면 400이 된다.
  - api·worker를 모두 새 판으로 올린 뒤 단가를 넣는다. 옛 판은 이 칸을 읽지 않는다.
  - 웹 콘솔 **설정 > 연결·도구 > 모델 프로바이더**의 ⋯ 메뉴 **모델별 비용**에서도 단가를 보고 넣는다(JeongJaeSoon/werft#3444). 단가 칸은 단가 표에 없는 모델, LiteLLM 단가 snapshot이 값을 주는 모델, 이미 단가가 있는 모델에만 있다. 관리자가 0원으로 바꾼 모델에는 없다. 단가를 지우는 단추는 없다. 단가를 넣은 모델을 다시 막으려면 연결의 모델 목록에서 뺀다. 그 모델로 돌고 있는 turn은 끝까지 가고, 그 뒤로 새 turn과 대화 호출은 나가지 않는다.
- **worker는 더 이상 `user_env`를 알리지 않고, claim 실행 설정에 사용자 변수 칸이 실려 오면 claim을 거절한다**([JeongJaeSoon/werft#3571](https://github.com/JeongJaeSoon/werft/pull/3571)). v0.6.13 이전 api(control-host)와 이 판의 worker 이미지를 섞어 올리지 않는다. 그 api는 시작 때 변수를 복사해 둔 세션을 `user_env`를 알리지 않는 worker에게 넘기지 않아, 섞인 동안 그런 세션이 시작되지 않는다. v0.6.13 이후 api는 그 칸을 싣지 않으므로 이 판의 worker와 어느 순서로 올려도 된다.
- **이벤트 다시 보내기 묶음 크기, 트레이스 내용, 트레이스를 받는 크기 셋과 내용 하나의 크기를 콘솔의 실행 설정이 정하고, api는 `SSE_REPLAY_MAX_BYTES`·`TRACE_CONTENT_MODE`·`TRACE_CONTENT_MAX_BYTES`·`TRACE_INGEST_MAX_REQUEST_BYTES`·`TRACE_INGEST_MAX_BYTES_PER_MIN`·`TRACE_MAX_BYTES_PER_TRACE`를 읽지 않는다.**(JeongJaeSoon/werft#3425) 새 키는 `event_replay_batch_bytes`(1–16777216, 기본 1048576), `trace_content_mode`(`full`·`metadata`, 기본 `full`), `trace_content_bytes`(1–1048576, 기본 32768), `trace_ingest_request_bytes`(1–67108864, 기본 4194304), `trace_ingest_bytes_per_minute`(1–1073741824, 기본 33554432), `trace_bytes_per_trace`(1–1073741824, 기본 20971520)이다. 기본값은 앞선 api의 보호 값 그대로다. migrate가 그 env를 저장한 값이 없을 때 한 번 옮겨 담는다. migration은 없다([이벤트 다시 보내기와 트레이스 크기를 실행 설정으로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#이벤트-다시-보내기와-트레이스-크기를-실행-설정으로-옮기는-릴리스)).
  - release의 compose 파일과 chart는 migrate에 그 값을 넘긴다. 자기 Compose 파일로 migrate를 띄우면 migrate `environment`에 다섯 `TRACE_*`를 `${이름:-}` 꼴로 더한다. 특히 `TRACE_CONTENT_MODE=metadata`를 빠뜨리면 내용이 수집기로 간다. compose는 api에 `SSE_REPLAY_MAX_BYTES`를 넘긴 적이 없어 migrate에도 넘기지 않는다.
  - migrate 로그에 `<이름> was carried into Settings > Workspace > Execution settings and is no longer read; remove it`이 나오면 옮긴 것이다. 앞선 api가 거절하던 값이나 새 범위의 위 끝을 넘는 값은 옮기지 않고 키를 막는다. 막힌 동안 새 이벤트 스트림은 다시 시도할 수 있는 `503`을, 트레이스 요청은 `503`(`Retry-After: 30`)을 받고, 트레이스에는 내용을 싣지 않는다. 콘솔에서 값을 저장한다.
  - 트레이스를 꺼 둔 설치에서도 잘못된 `TRACE_*` 값은 이제 그 키를 막는다. 올리기 전에 env에 남은 `TRACE_*` 값이 새 범위 안인지 보고, 아니면 지우거나 고친다.
  - Helm에서 `TRACE_*` 크기를 100만 이상으로 적었다면 따옴표로 적는다. 따옴표 없는 큰 수는 지수 꼴로 그려져 migrate가 그 키를 막는다.
  - Compose의 api 줄과 values의 값은 되돌릴 때 앞선 api가 읽으므로 지우지 않는다. 되돌리기 전에 콘솔에서 바꾼 값은 env에 다시 적는다.
  - api를 web보다 먼저 또는 함께 올린다.
- **웹 입력의 Slack 글 기다림, 작업 중 답글의 판단 기다림, 새 패키지 버전 보류를 콘솔의 실행 설정이 정하고, slack role은 `SLACK_ROLE_INPUT_HOLD_SEC`·`SLACK_ROLE_TASK_REPLY_WAIT_SEC`를, api는 `PACKAGES_MIN_RELEASE_AGE_DAYS`를 읽지 않는다.**(JeongJaeSoon/werft#3431) 새 키는 `slack_input_hold_sec`(1–86400초, 기본 3600), `slack_task_reply_wait_sec`(0–3600초, 기본 30), `packages_min_release_age_days`(0–3650일, 기본 7)이다. 기본값은 앞선 role이 쓰던 값 그대로다. migrate가 그 env를 저장한 값이 없을 때 한 번 옮겨 담는다. migration은 없다([Slack 기다림 둘과 패키지 나이를 실행 설정으로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#slack-기다림-둘과-패키지-나이를-실행-설정으로-옮기는-릴리스)).
  - 옛 env 값이 이 범위를 넘으면 올리기 전에 고친다. 앞선 slack role은 두 기다림을 위 끝 없이 받았다. 범위 밖의 값과 앞선 role이 거절하던 값은 옮기지 않고 키를 막는다. 막힌 동안 slack role은 보류된 Slack 글을 닫지 않고 pass를 실패로 끝내고, 열린 작업의 스레드에 단 답글은 미루며, api는 packages grant를 `503`으로 거절한다. 콘솔에서 값을 저장한다.
  - release의 compose 파일과 chart는 migrate에 그 값을 넘긴다. 자기 Compose 파일로 migrate를 띄우면 migrate `environment`에 셋을 `${이름:-}` 꼴로 더한다. Helm `slack.inputHoldSec`의 기본은 이제 비어 있다.
  - migrate 로그에 `<이름> was carried into Settings > Workspace > Execution settings and is no longer read; remove it`이 나오면 옮긴 것이다.
  - Compose의 slack·api 줄과 values의 값은 되돌릴 때 앞선 role이 읽으므로 지우지 않는다. 되돌리기 전에 콘솔에서 바꾼 값은 env에 다시 적는다.
  - api를 web보다 먼저 또는 함께 올린다.
- **egress proxy와 migrate가 `EGRESS_PACKAGES_REDIRECT_ALLOWLIST`를 읽지 않는다.**(JeongJaeSoon/werft#3439) 목록은 콘솔 실행 설정 "패키지 다운로드 주소"(`packages_redirect_hosts`)에 둔다. migration은 없다([egress proxy가 자기 패키지 다운로드 주소 목록을 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#egress-proxy가-자기-패키지-다운로드-주소-목록을-버리는-릴리스)).
  - `v0.6.13`보다 앞선 판에서 바로 올리면 옛 값이 옮겨지지 않는다. 올린 뒤 콘솔에서 주소를 저장한다. 그때까지 redirect하는 레지스트리와 LFS 객체는 `502`다.
  - api를 egress proxy보다 먼저 또는 함께 올린다. `v0.6.13`보다 앞선 api에 붙은 새 proxy는 아무 데도 따라가지 않는다.
  - 값이 남아 있으면 migrate와 egress proxy 시작 로그에 `Ignored removed settings: EGRESS_PACKAGES_REDIRECT_ALLOWLIST`가 남는다. Compose env와 Helm `config.egress.packagesRedirectAllowlist`에서 지운다.
- **올리기 전에 실행 설정의 패키지 다운로드 주소와 각 워크스페이스의 허용 주소가 겹치는지 확인한다.** 이미 겹쳐 저장된 값은 그대로 두고 proxy 시작도 막지 않지만, 겹친 주소에는 에이전트가 바로 닿는다. 올린 뒤에는 실행 설정의 패키지 다운로드 주소 칸에 겹친 주소가 경고 한 줄로 보인다. 두 목록 중 한쪽에서 지운다. 겹친 항목이 남아 있어도 패키지 다운로드 주소 목록의 다른 항목은 고쳐 저장할 수 있다.
- **API가 `HEARTBEAT_TTL_SEC`를 읽지 않고, worker lease를 코드에 고정된 30초로 준다**(JeongJaeSoon/werft#3490). 고정 값은 지금까지의 기본값과 같다. 이 이름을 env에 남겨 두면 그 프로세스가 기동 때 `Ignored removed settings: HEARTBEAT_TTL_SEC` 경고 한 줄에 이름만 적고(값은 적지 않는다) 값은 무시한 채 뜬다. 30초가 아닌 값을 주고 있었다면 올린 뒤에는 30초로 돈다.
  - reconciler는 이 이름이 있어도 더는 기동을 거부하지 않고, 같은 경고만 남긴다.
  - 올리기 전이나 뒤에 Compose env 파일과 Helm `extraEnv`에서 이 이름을 지운다. 지우지 않아도 동작은 같고 경고만 남는다.
  - Helm values에서 `config.heartbeatTtlSec` 키가 사라진다. 자기 values 파일에 남겨 두면 chart가 읽지 않는다.
  - 앞선 버전으로 되돌리면 env와 values에 이름이 없으므로 같은 기본값 30초로 돈다.
- **migrate가 `WORKER_IDLE_TIMEOUT_SEC`·`CHECKPOINT_GC_DRY_RUN`·`RECONCILER_DRY_RUN`·`SLACK_ROLE_CLOSE_LINKS`·`EXECUTION_WORKSPACE_GC_MIN_AGE_SEC`를 더 옮기지 않는다.**(JeongJaeSoon/werft#3441) 값은 `v0.6.14`부터 콘솔 실행 설정이 정한다. compose 파일과 chart는 scheduler·maintenance·slack과 checkpoint GC CronJob에 이 이름을 더 넘기지 않는다. migration은 없다([실행 설정으로 옮긴 다섯 env를 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#실행-설정으로-옮긴-다섯-env를-버리는-릴리스)).
  - `v0.6.14`보다 앞선 판에서 바로 올리면 옛 값이 옮겨지지 않고 기본값으로 돈다. 올린 뒤 콘솔에서 저장한다.
  - 값이 남아 있으면 migrate 로그에 `Ignored removed settings: <이름>`이 남는다. Compose env와 Helm `worker.idleTimeoutSeconds`·`worker.workspace.gcMinAgeSec`·`checkpointGc.dryRun`, `extraEnv`·`config.limits`의 같은 이름에서 지운다.
- **migrate가 처음 실행 설정으로 옮긴 열한 env(`PENDING_REQUEST_TTL_SEC`·`STORAGE_LIMIT_BYTES`·`SESSION_COST_LIMIT_USD`·`SESSION_TOKEN_LIMIT`·`WORKSPACE_ENFORCE`·`MAX_TURN_SECONDS`·`PROVIDER_MAX_RETRIES`·`SESSION_ARCHIVE_AFTER_DAYS`·`SESSION_ARCHIVE_DRY_RUN`·`EXECUTION_WORKSPACE_STOPPED_TTL_SEC`·`EXECUTION_WORKSPACE_PAUSED_TTL_SEC`)를 더 옮기지 않는다.**(JeongJaeSoon/werft#3544) 값은 `v0.4.0`부터 콘솔 실행 설정이 정한다. migration은 없다([처음 실행 설정으로 옮긴 열한 env를 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#처음-실행-설정으로-옮긴-열한-env를-버리는-릴리스)).
  - 이 판 전에 `v0.4.0` 이후의 판으로 한 번 올렸어야 옛 값이 옮겨져 있다(`PENDING_REQUEST_TTL_SEC`는 `v0.2.0`부터 API 첫 기동 때 옮겨졌고, `v0.4.0`부터는 migrate가 옮긴다). 그보다 앞선 판에서 바로 올리면 옛 값이 옮겨지지 않고 기본값으로 돈다. 올린 뒤 콘솔에서 저장한다.
  - 이전 판으로 되돌려도 `installation_config`에 저장한 행은 그대로 쓰이고 지운 env를 다시 넣을 필요는 없다. `v0.4.0`보다 앞선 판까지 내리면 그 판은 env를 읽으므로, 콘솔에서 바꾼 값을 env에 다시 적는다.
  - 값이 남아 있으면 migrate 로그에 `Ignored removed settings: <이름>`이 남는다. Compose env와 Helm `config.limits`·`api.extraEnv`·`scheduler.extraEnv`·`api.workspaceEnforce`·`sessionArchive.afterDays`·`sessionArchive.dryRun`의 같은 이름에서 지운다.
- **control-host(api)를 egress-proxy보다 먼저 올린다**(JeongJaeSoon/werft#3516). 새 egress-proxy가 옛 control-host에 토큰 없이 물으면 답을 못 받는다. 그 사이 토큰 없는 요청이 바닥 주소(worker gateway 밖)로 나가는 연결은 503으로 끊긴다. 토큰 있는 요청은 그대로 열린다. 새 control-host와 옛 egress-proxy가 섞인 동안, 여러 attempt가 함께 쓰는 주소의 거절은 403이 아니라 503(retry-after 1)으로 답한다. 이때도 연결은 열리지 않는다. 옛 egress-proxy는 토큰 없는 요청에 묻지 않으므로, 그 요청은 묻지 않고 열린다.
- **이미 시작한 세션도 다음 턴부터 바뀐 스킬 지정을 따른다**(JeongJaeSoon/werft#3503). 턴을 시작할 때마다 지금의 스킬 지정으로 스킬 목록을 다시 정하므로, 스킬 지정을 바꾸거나 새 버전을 승인하거나 스킬을 끄면 돌고 있는 턴은 그대로 끝나고 다음 턴이 바뀐 목록을 받는다. 스킬만 바뀐 경우도 세션 기록에 설정이 바뀐 줄(`agent_release_changed`, 앞뒤 release가 같음)을 남긴다. migration, 새 env, 새 설정 키는 없고, 되돌리려면 이전 판으로 내린다. 되돌린 뒤의 세션은 그때 가진 스킬 목록을 끝까지 쓴다.
  - 새 목록을 정할 수 없으면(두 범위의 지정이 부딪히는 등) 세션은 앞 목록과 앞 설정으로 계속 돌고, 세션 응답의 `agent.release_unapplied_reason`에 새 값 `skills_unresolved`를 싣고 Slack 스레드에 한 번 알린다. 지정을 고치면 다음 턴부터 새 목록을 받고 표시가 지워진다.
  - **web을 api보다 먼저 또는 함께 올린다.** 앞선 web은 `skills_unresolved`를 몰라 세션 화면에 이유를 보이지 않는다. 새 web은 release가 그대로여도(`release_is_active`가 true) 이 이유를 보인다. 응답을 엄격히 검사하는 API client는 새 값을 받는 판으로 올린다.
  - 세션이 새 설정으로 옮길 때 남기는 옛 설정(앞 checkpoint를 되살릴 때 worker에 주는 설정)에 그 설정의 스킬 목록도 함께 남긴다. 이 판 전에 남은, 스킬 목록 없는 옛 설정은 지금 스킬 목록을 실은 것과 스킬 없는 것 둘로 worker에 내준다.
  - 앞선 api와 새 api가 함께 도는 동안 앞선 replica가 세션을 claim하면, 스킬이 옮긴 세션의 옛 checkpoint가 잠깐 맞지 않아 되살리지 못할 수 있다. 모든 api replica를 새 판으로 올리면 그친다.
  - 스킬 저장소 화면(끄기·켜기·승인·제거 확인)과 에이전트 스킬 목록의 "이미 시작한 세션은 그대로" 문구를 "다음 턴부터"로 고쳤다.
- **버전을 올린 뒤에도 배경 빌드가 돌던 worker는 최대 약 32분 옛 이미지로 남는다.** 전에는 scheduler가 turn이 없는 worker를 곧바로 내렸고, worker는 배경 작업(`nohup`이나 `&`로 띄운 빌드, 개발 서버)을 그 자리에서 멈춘 뒤 저장을 한 번만 시도했다. 저장이 종료 유예 안에 끝나지 않으면 세션이 `recovery_required`로 섰다. 이제 마지막 turn이 checkpoint에 담기지 않은 worker는 스스로 저장하고 내려갈 때까지 기다렸다가 바꾼다. 새 env나 설정 키는 없고, 되돌리려면 이전 판으로 내린다(JeongJaeSoon/werft#3654).
  - 기다리는 것은 급하지 않은 교체뿐이다: 새 worker 이미지로 옮기기, 격리 설정 변경(`isolation_settings`), turn 시간·재시도 변경(`worker_limits`). 격리 계약 버전 상승, egress proxy 주소·credential 포트 변경, 철회된 이미지(`retracted_image`)는 전처럼 곧바로 바꾼다.
  - 기다리는 동안 그 세션에 온 turn은 그 worker가 옛 이미지로 돌리고, turn이 끝나면 바뀐다. 마지막 turn이 checkpoint에 담긴 worker는 전처럼 곧바로 바뀐다.
  - 마지막 turn이 끝난 때부터 쉬는 worker 대기 시간(`worker_idle_sec`) + 30분 + 5분이 지나도 남아 있는 worker(저장이 계속 실패하는 worker)는 그때 전처럼 바꾼다. 이 시간은 scheduler가 지금 읽은 `worker_idle_sec`로 세므로, worker를 띄운 뒤 값을 바꿨다면 그만큼 어긋난다.
  - 올릴 때 turn이 돌고 있던 worker는 전과 같다. 그 turn이 끝나면 바뀌고, turn이 남긴 배경 작업은 그때 멈춘다.
  - 기다리는 worker 수는 scheduler pass 요약 로그의 `replacement_waiting_count`에, worker마다 로그 `Claimed execution left to checkpoint before its replacement`에 남는다.
- **넓힌 권한도 이미 시작한 세션에 다음 턴부터 닿는다**(JeongJaeSoon/werft#3520). 턴을 시작할 때마다 지금 세션을 시작한다면 받을 워크스페이스 MCP 서버와 도구, 에이전트 GitHub 설정(에이전트 설정으로 도는 세션), 시작한 사람의 호출자 제한을 다시 읽는다. 서버를 켜거나 새로 등록하고, 도구·저장소를 허용하고, 호출자 제한을 풀면 돌고 있는 턴은 시작할 때의 목록으로 끝나고 다음 턴부터 새 목록으로 돈다. 그동안 받은 바깥 글이 문맥에 남은 대화도 다음 턴부터 넓힌 도구를 쓰므로, 넓히기 전에 그 에이전트의 도는 세션을 생각한다. 좁히는 변경은 지금처럼 돌고 있는 턴에도 다음 호출부터 바로 닿는다. migration, 새 env, 새 설정 키는 없다.
  - 넓힌 서버나 도구를 기다리는 메시지를 보낸 사람(또는 세션을 시작한 사람)의 호출자 제한이 막으면, 세션은 가진 목록으로 계속 돌고 `release_unapplied_reason: caller_limited`로 한 번 알린다. 그 메시지가 처리된 뒤 다음 턴에 새 목록을 받는다.
  - 에이전트에 GitHub 설정이 없을 때 시작해 release 설정으로 도는 세션은 지금처럼 release를 따른다.
  - 판이 섞여 도는 동안(롤링 업데이트)이나 앞 판으로 되돌릴 때는, 앞선 replica가 턴 경계에서 다시 찍지 않아 넓힌 권한이 늦어질 뿐이다. 좁히는 변경은 판과 상관없이 지금처럼 바로 닿는다.
- **control-host(api)를 egress-proxy보다 먼저 올린다**(JeongJaeSoon/werft#3456). 새 egress-proxy가 옛 control-host에 이 질문을 하면 답을 못 받아, 그 사이 바닥 주소(trace ingest)로 나가는 연결이 503으로 끊긴다.
- **migration `0525_turn_forward_allowed`가 `turns`에 빈 열 `forward_allowed_at`을 더한다**(JeongJaeSoon/werft#3453). row를 다시 쓰지 않는다. `turns`의 열린 transaction 뒤에서 30초를 넘게 기다리면 실패하므로, 그때는 migrate를 다시 돌린다. 옛 판은 이 열을 읽지도 쓰지도 않는다.
- **밖에 닿은 흔적이 없는 끊긴 turn을 플랫폼이 스스로 다시 돌린다**(JeongJaeSoon/werft#3467). worker가 lease를 잃거나 사라져 끊긴 turn(`worker_ownership_lost`, `worker_gone`)에 허용 주소로 나가는 호출을 허락받은 표시도, 받아들인 MCP 도구 호출도 없으면 같은 입력으로 새 turn을 대기열에 넣는다. 다음 worker는 30초 뒤, 또 끊기면 60초 뒤에 마지막 checkpoint에서 이어 간다. 한 요청은 처음을 합쳐 3번까지 돈다. 새 env나 설정 키는 없고, 되돌리려면 이전 판으로 내린다.
  - 3은 자동 재시도가 끝나는 자리를 정하는 값이다. 사람이 누르는 "이어서 하기"와 새 메시지는 횟수와 상관없이 받는다.
  - 흔적이 있는 끊긴 turn, 뒤에 기다리는 turn이 있는 끊긴 turn, 일시 정지 중인 세션의 turn은 지금처럼 끊김 안내와 "이어서 하기"로 남는다. 뒤에 기다리던 turn은 흔적이 있는 끊긴 turn의 입력을 앞에 붙이지 않는다.
  - "표시 없음"이 "허용 주소로 나간 호출 없음"을 뜻하는 것은 control-host를 모두 이 판으로 올린 뒤에 시작한 turn부터다. 그래서 재시도는 설치 설정 `cut_turn_retry_since` 뒤에 시작한 turn(그리고 그 turn을 돌린 attempt)에만 돈다. 값이 없으면 재시도는 돌지 않는다.
  - worker가 시작할 때 `egress_report` 토큰을 자기 주소에 묶은 attempt만 다시 돈다. 묶기가 실패했거나 답을 받지 못한 worker, 처음 `/forward`가 묶는 옛 worker, 다른 주소에서 쓰여 토큰이 회수된 attempt의 turn은 그 호출이 표시 없이 나갔을 수 있어 다시 돌지 않는다.
  - Compose: control-host 컨테이너와 egress-proxy 컨테이너가 모두 새 판으로 뜬 뒤 마지막 단계로 `docker exec "$API_CONTAINER" bun run apps/control-host/src/cli/cut-turn-retry-since.ts`를 한 번 부른다. 다시 부르면 그때 시각으로 바뀐다. `scripts/local.sh up`은 스택이 뜬 뒤 스스로 부른다.
  - Helm: post-install·post-upgrade hook Job `<release>-cut-turn-retry-since`가 control-host Deployment들과 egress-proxy Deployment의 rollout이 모두 끝나고 옛 Pod의 `terminationGracePeriodSeconds`가 지난 뒤에 적는다. 이 Job에만 그 Deployment들을 `get`하는 Role이 붙는다. `cutTurnRetrySince.waitSeconds`(기본 180초) 안에 rollout이 끝나지 않으면 적지 않고 끝나지 않은 Deployment 이름을 실은 로그 한 줄을 남기며 upgrade는 성공한다. 이 경우 egress-proxy까지 rollout이 끝난 뒤 명령을 손으로 부른다.
  - 다시 돌리지 않은 끊긴 turn마다 `turn.cut_retry_passed_over` 로그 한 줄이 `session_id`, `turn_id`, `reason`을 싣는다. `reason`은 처음 걸린 까닭 하나다: `runs_used`, `not_active`, `turn_behind`, `continued`, `before_since`, `token_not_held`, 흔적 이름(`turn_unknown`, `turn_marked`, `attempt_unknown`, `attempt_marked`, `call_mcp`), `requester_gone`.
  - 올리는 동안 옛 Slack role과 web은 재시도를 몰라, 스스로 다시 도는 turn도 보통 끊김 안내로 보일 수 있다. 그 안내의 "이어서 하기"는 재시도 turn을 답하므로 turn이 두 번 생기지 않는다.
- **migration `0531_cut_turn_retry`가 `turns.prepend_skip_reason`의 CHECK에 `retry`와 `left_trace`를 더하고, `worker_credentials`에 nullable 열 `start_bound_at`을 더한다**(JeongJaeSoon/werft#3467). row를 다시 쓰지 않고, 제약을 검사하는 동안 `turns`를 한 번 읽는다. `turns`의 열린 transaction 뒤에서 30초를 넘게 기다리면 실패하므로, 그때는 migrate를 다시 돌린다. 옛 판은 새 값을 쓰지 않고, 읽으면 앞에 붙이지 않은 turn으로 본다.
- **migration `0526_attempt_forward_allowed`가 `attempts`에 빈 열 `forward_allowed_at`을 더한다**(JeongJaeSoon/werft#3457). row를 다시 쓰지 않는다. `attempts`의 열린 transaction 뒤에서 30초를 넘게 기다리면 실패하므로, 그때는 migrate를 다시 돌린다. 옛 판은 이 열을 읽지도 쓰지도 않는다.
- **올린 뒤 실행 설정의 패키지 다운로드 주소 칸에 경고가 보이면, 그 주소를 그 워크스페이스의 허용 주소에서 지운다.** 패키지 다운로드 주소와 겹친 것은 패키지 다운로드 주소 목록에서 빼도 된다. object store의 host는 migrate가 알지 못해 옮겨질 수 있으나, forward 때 credential route로 다시 거절되어 열리지 않고 이 경고에 보인다.
- **egress proxy는 `WORKER_GATEWAY_URL` 없이 뜨지 않고, `EGRESS_ALLOWLIST`·`EGRESS_PRIVATE_ALLOWLIST`를 읽지 않는다**(JeongJaeSoon/werft#3488). worker가 API에 묻지 않고 닿는 곳은 `WORKER_GATEWAY_URL`의 host와 포트, 그리고 값이 있을 때 `TRACE_INGEST_URL`의 host와 포트뿐이다. 나머지 forward 연결은 워크스페이스의 허용 주소로만 열린다. migration은 없다([egress proxy가 forward 목록 둘을 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#egress-proxy가-forward-목록-둘을-버리는-릴리스)).
  - 자기 Compose 파일로 egress proxy를 띄우는 설치는 그 `environment`에 `WORKER_GATEWAY_URL: ${WORKER_GATEWAY_URL:-http://api:3200}`과 `TRACE_INGEST_URL: ${TRACE_INGEST_URL:-}`을 더한다. release의 compose 파일과 chart는 이미 넘긴다.
  - OTLP 트레이스를 켠 설치는 따로 할 일이 없다. `EGRESS_PRIVATE_ALLOWLIST`에 넣어 열던 trace ingest는 proxy가 `TRACE_INGEST_URL`로 연다.
  - api가 시작할 때 `EGRESS_PRIVATE_ALLOWLIST`를 모든 워크스페이스의 사설 허용 주소로 한 번 옮긴다. 옮긴 행은 모든 에이전트에 걸리고 출처는 `env_import`다. worker gateway의 옛 compose 기본값과 trace ingest는 조용히 뺀다. `WORKER_GATEWAY_URL`이 가리키는 worker gateway 항목(Helm 옛 기본값 포함)은 설치 자신의 주소라 거절되어 경고에 순번으로 남는다. 콘솔이 사설 주소로 받지 않을 항목(package download host와 겹치는 것, credential route host 포함)은 옮기지 않고 로그에 몇 번째 항목인지만 남긴다. 다시 옮기지 않으므로 콘솔에서 지운 주소는 돌아오지 않는다. `EGRESS_ALLOWLIST`는 `v0.6.13`부터 migrate가 옮긴다.
  - api 로그에 `EGRESS_PRIVATE_ALLOWLIST … is no longer read; remove it`, migrate 로그에 `EGRESS_ALLOWLIST … is no longer read; remove it`이 나오면 옮긴 것이다. Compose env와 Helm `config.egress.allowlist`·`config.egress.privateAllowlist`에서 지운다.
  - forward 목록에만 있던 credential route upstream(Git 호스트·object store·provider)은 설정 행(모델 연결·저장소·object store 설정)이 연다. 이 판의 proxy는 API가 grant에 단 표시만 따른다.
  - api를 egress proxy보다 먼저 또는 함께 올린다. 사설 목록은 api가 시작할 때 옮기므로 그 전까지 옛 목록의 사설 주소는 거절된다. Kubernetes는 egress proxy를 먼저 올리므로 두 `helm upgrade` 사이에 그 주소가 거절된다.
- **이미 저장된 행과 옛 목록에서 옮긴 사설 이름 행은 그대로 열리고, 실행 설정의 패키지 다운로드 주소 칸에 `resolves_to_private` 경고로 보인다.**(JeongJaeSoon/werft#3525) 행은 지우지 않으므로 되던 연결은 끊기지 않는다. `EGRESS_ALLOWLIST`·`EGRESS_PRIVATE_ALLOWLIST` 옮기기도 사설 주소로 풀리는 이름을 옮기되 경고에 보이고, credential route 호스트 주소로 풀리는 이름만 옮기지 않는다. 경고에 보이는 이름은 그 IP 주소로 다시 더한 뒤 이름 행을 지우기를 권한다.
- **노드 자리를 15분 기다리다 실행 자리를 줄에 돌려준 세션은, 돌려준 뒤 15분 동안 줄의 다른 세션(짧은 일, 긴 일, 양보한 턴을 이어 가는 세션) 뒤에 선다.** 지금까지는 그 세션이 짧은 일로 읽히면 방금 돌려준 자리를 곧바로 다시 받아, 자리가 하나뿐일 때 Pod가 놓이지 않는 동안 긴 일이 자리를 받지 못했다. 줄에 다른 세션이 없으면 전처럼 빈 자리를 받아 다시 해 보고, 15분이 지나면 원래 순서로 돌아온다. 새 설정, env, migration은 없고 올릴 때 할 일도 없다. 되돌리려면 이전 판으로 내린다.
- **scheduler가 volume 6만5천 개를 넘게 나열해도 다 거둔다. 실패한 pass는 지표에서 `failed`로 센다. 할 일은 없다.**(JeongJaeSoon/werft#3658) 지금까지는 volume이 65,535개 가까이 되면 workspaces 단계의 세션 판정 쿼리가 실패해서, 그 pass는 volume을 하나도 거두지 않고 성공처럼 끝났다. 이제 id 수와 상관없이 쿼리 하나로 판정한다. 그 단계가 실패하면 로그 `Listing workspaces for reclaim failed; none reclaimed`의 `error`에 SQL과 id 목록 대신 DB가 낸 원인 글이 들어가고, `error_code`와 `session_count`가 붙는다. `werft_scheduler_passes_total{outcome}`에 `failed`가 더해진다. pass가 0 아닌 코드로 끝나는 조건(한 단계 실패, 설정을 못 읽음 등)과 같은 pass를 세고, `more`보다 앞선다. `Scheduling pass completed` 로그에는 `outcome` 칸이 붙고, 실패한 pass는 error 수준으로 남는다. 새 env와 chart 값은 없다.
  - migration `0581_scheduler_pass_failed`가 한 행짜리 표 `scheduler_pass_totals`에 `failed` 열(기본값 0)을 더한다(JeongJaeSoon/werft#3658). 행을 다시 쓰지 않는다. 옛 scheduler도 migration을 마친 DB에서 그대로 돈다.
- **metrics 역할의 `/metrics`가 끝난 턴 지표를 턴 수와 상관없이 짧게 낸다. 올릴 때 한 번, migration이 턴 쓰기를 잠시 막는다.** 지금까지는 scrape마다 `turns` 표 전체를 읽어 끝난 턴의 수·시간·길이 histogram(`werft_turns_total`, `werft_turn_duration_seconds` 등)을 셌다. 턴이 150만 개쯤이면 이 쿼리 하나가 몇 초 걸려 scrape가 metrics pool의 10초 선에 닿았다. 이제 `turns`의 trigger가 턴을 쓰는 transaction에서 새 표 `turn_settled_totals`를 함께 올리고, scrape는 이 작은 표만 읽는다. 지표 이름·라벨·값은 그대로다. 새 env와 chart 값은 없다.
  - migration `0615_turn_settled_totals`가 표와 trigger를 만들고, 이미 있는 턴을 한 번 세어 채운다. 세는 동안 `turns` 쓰기를 막는다(읽기는 된다). 막는 시간은 턴 수에 비례한다. 잠금을 30초 안에 못 잡으면 migration이 실패하고, 다시 돌리면 된다. 턴이 아주 많은 설치는 사람이 적은 시간에 올린다.
  - 옛 판은 migration을 마친 DB에서 그대로 돈다. 옛 판이 쓰는 턴도 trigger가 센다.
- **닫히지 않은 세션 수를 에이전트와 쥔 것별로 metrics 역할의 `/metrics`가 낸다. 할 일은 없다.** 새 지표는 `werft_sessions_open{agent, holding}`이다. `holding`은 `seat`(worker 자리), `paused`, `checkpoint`(내려 둠), `volume`(worker 없이 작업 공간 volume) 가운데 처음 맞는 하나이고, 넷의 합이 열린 세션 수다. 팀 라벨은 없다. migration, 새 env, chart 값은 없다. scrape마다 열린 세션을 모두 한 번 읽으므로 열린 세션이 많은 설치는 scrape 시간을 본다.
- **api가 egress proxy의 사용량 보고(`/usage`)와 ledger open(`/exchanges`)에서 과금 주체를 grant의 참조 하나(`billing_ref`)로 받는 모양도 받는다. 이 판에서는 받기만 하고 동작은 바뀌지 않는다**(JeongJaeSoon/werft#3681). grant는 앞 판처럼 id 필드로만 주고, 보고와 ledger open은 id 필드 모양도 그대로 받는다. 그래서 이 판은 proxy와 api 가운데 어느 쪽을 먼저 올리거나 되돌려도 사용량 보고를 잃지 않고, 올리는 동안 옛 판 api pod와 섞여도 같다.
  - 참조 모양 grant를 주는 켜는 판은 다음 판에서 따로 나온다. 켜는 판은 api 모든 pod가 이 판 이상이 된 뒤에 올린다.
- **콘솔의 새 세션 대화상자에서 누가 볼지(나만 보기, 팀이 보기)를 고르고, 고른 것을 사람마다 워크스페이스별로 기억한다.** 세션 만들기 요청에 `share_scope`(`private`, `workspace`)가, `GET /v1/auth/me` 응답에 `session_defaults.share_scope`가, 에이전트 응답에 `audience_limited`가 생겼다. `share_scope`를 보내지 않는 API 요청은 지금처럼 워크스페이스 전체로 열리고, API key로 보낸 고름은 기억하지 않는다. 함께 보낸 `remember_share_scope: false`는 그 세션만 그렇게 열고 기억값은 바꾸지 않는다(콘솔의 **팀 세션으로 이어가기**가 보낸다). migration `0541_new_session_share_scope`가 `memberships`에 열 하나와 CHECK 하나를 더하고 행은 쓰지 않는다. 앞선 release는 새 열을 읽지 않으므로 migrate한 DB에서 그대로 돈다.
  - api를 web보다 먼저 또는 함께 올린다. 새 web은 세션을 만들 때 늘 `share_scope`를 보내므로, 앞선 api는 그 요청을 `400`으로 거절한다.
  - `memberships` ALTER는 `lock_timeout` 30초 안에 잠금을 못 잡으면 실패한다. 그때는 migrate를 다시 돌린다.
- **올린 뒤 api가 처음 뜰 때 모든 에이전트 앱의 manifest를 한 번 다시 보내 두 이벤트를 구독한다.** 새 scope가 없어 다시 설치하지 않으며 운영자가 할 일은 없다. migration 0560이 `slack_people_kinds`·`slack_people_reads` 표를 만든다(빈 표를 만들기만 한다).
- **API가 바뀐다. `GET /v1/workspace/skills` 응답에서 늘 비어 있던 `git.last_check.auto_approval` 칸을 뺐다.**(JeongJaeSoon/werft#3617) 자동 승인은 이미 없어졌고(JeongJaeSoon/werft#2599) 그 뒤로 이 칸은 늘 null이었다. 이 칸을 읽던 스크립트는 그 줄을 지운다. `last_check.trigger.kind`의 `auto_approve` 값과 `skill_git_sources`의 열은 그대로다.
  - web과 control-host는 어느 쪽을 먼저 올려도 된다. 판이 섞여 있는 동안 web은 응답이 계약과 다르다는 경고를 브라우저 콘솔에 남길 뿐 화면은 그대로다.
- **새 세션부터 Werft가 세션 도구의 TLS 신뢰 변수 다섯 개를 직접 정한다.** `NODE_EXTRA_CA_CERTS`는 Werft의 검사용 CA만, `SSL_CERT_FILE`·`GIT_SSL_CAINFO`·`CURL_CA_BUNDLE`·`REQUESTS_CA_BUNDLE`은 시스템 루트에 그 CA를 더한 묶음을 가리킨다. 이미 돌고 있는 세션은 바뀌지 않는다.
  - 다섯 이름은 예약 이름이 된다. 에이전트 환경 변수 설정에 이 이름을 적어 둔 설치는 올린 뒤 그 값이 막히거나 덮인다. 사설 CA를 이 변수로 넣어 두었다면 올리기 전에 이미지의 시스템 루트에 넣는다.
  - 이미지의 시스템 인증서 묶음은 읽기만 하고 고치지 않는다. Java의 신뢰 저장소는 건드리지 않는다.
- **migration 하나가 `egress_denials`에 `reason`·`method`·`hint` 칸을 더한다**(JeongJaeSoon/werft#3583). nullable 칸 셋과 check 하나이고 기존 행은 고치지 않는다. check를 확인하느라 표를 한 번 읽는다.
  - api와 egress proxy는 어느 쪽을 먼저 올려도 된다. 새 proxy는 옛 api가 새 칸을 `400`으로 거절하면 옛 꼴로 한 번 다시 알린다.
- **api, worker, egress proxy를 web보다 먼저 올린다.** 옛 web은 좁힌 행을 메서드와 경로 없이 보여 주어 전체 허용처럼 읽힌다.
  - migration `0548_egress_allow_request_denied_methods`가 `egress_allow_request_agents`에 null 허용 칸 `denied_methods`(`text[]`) 하나를 더한다. 기본값이 없어 행을 다시 쓰지 않고, `lock_timeout` 30초 안에 잠금을 못 잡으면 실패하며 다시 돌려도 된다. 옛 요청은 칸이 null이다. 옛 이미지는 이 칸을 읽지도 쓰지도 않으므로 평소처럼 migrate를 먼저 돌리면 되고 따로 할 일은 없다.
  - 좁힌 주소의 HTTPS는 세션 도구가 워크스페이스 검사용 CA를 믿어야 통한다. 그 CA를 세션에 넣는 worker보다 먼저 시작한 세션은 좁힌 주소에서 인증서 오류를 보고, 그 거절은 "막힌 주소"에 `tls_handshake_failed`로 남는다. 새 세션부터는 통한다.
  - 이 판보다 앞선 egress proxy는 좁힌 주소의 HTTPS를 `403`으로 닫는다. 열리는 쪽으로는 틀리지 않는다.
  - 영수증 `allow_egress_destination`과 `remove_egress_destination`의 결과에 `methods`와 `path_patterns`가, `decide_egress_request`의 허용 결과에 `methods`가 더해진다.
- **egress proxy는 `EGRESS_CREDENTIAL_ALLOWLIST`·`EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`를 읽지 않는다**(JeongJaeSoon/werft#3500). credential route는 API가 grant마다 다는 표시로만 열린다. 모델 연결·저장소·MCP 서버는 등록된 network 칸, object store는 object store 설정, 패키지 레지스트리는 packages route가 정하고, 표시 없는 grant는 거절한다. 콘솔은 이 호스트들을 허용 주소로 받지 않는다. migration은 없다([egress proxy가 credential 목록 둘을 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#egress-proxy가-credential-목록-둘을-버리는-릴리스)).
  - network 칸이 빈 행은 공개 주소로 판단한다. 공개 주소로만 풀리는 https가 아니면 그 행으로는 키를 보내지 않는다.
  - 사설 주소의 연결·저장소·MCP 서버는 이 판까지 api의 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`에 `host:port`를 두면 api가 시작할 때 network 칸이 빈 행만 한 번 사설로 남긴다. 이미 network 칸이 있는 행은 건드리지 않는다. API로 가져오는 설정 문서의 저장소는 더할 때 git host를 판정해 network 칸을 정하므로 다시 시작할 필요가 없다. loopback이나 설치 자신의 주소면 `400 address_not_allowed`, 이름이 풀리지 않으면 `503`으로 아무것도 더하지 않는다. `bun run settings import`나 `PLATFORM_SETTINGS_DOCUMENT` 시드로 더한 사설 GHES 저장소는 api가 다음에 시작할 때까지 거절된다.
  - object store는 api가 그 주소를 판단한 뒤 열린다. 공개 주소의 `http` object store는 거절한다. 판단이 아직 없는 동안 worker의 object store 요청은 거절이 아니라 다시 시도하라는 `503`(`object_store_unjudged`)을 받고, api는 5초마다 다시 판단한다. 판단이 끝내 나지 않으면 worker는 시작 대기 한계에서 멈추고 `worker.checkpoint.store_wait_ended` 로그에 그 까닭을 남긴다.
  - 로컬 스택의 `localstack` 서비스를 object store로 쓰는 설치는 egress proxy만 먼저 올리지 않는다. 앞선 api는 이 object store의 grant에 표시를 달지 않아 이 판의 proxy가 거절한다. 이 순서는 지원하지 않는다. api를 먼저 또는 함께 올린다.
  - 저장소가 하나라도 있으면 그 git host(github.com이면 `github.com:443`)가 credential route host가 된다. 기존 허용 주소에 `github.com:443`(또는 등록된 저장소 host)이 있던 설치는 이 판부터 그 행이 막힌다. 저장소 연결로 연다.
  - 값이 남아 있으면 egress proxy 시작 로그에 `Ignored removed settings`가, api 시작 로그에 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST opens nothing …` 경고가 남는다. 옮긴 뒤 Compose env와 Helm `config.egress.credentialAllowlist`·`config.egress.credentialPrivateAllowlist`에서 두 목록을 함께 지운다. chart는 `credentialPrivateAllowlist`를 api에만 한 판 더 넘긴다.
  - api를 egress proxy보다 먼저 또는 함께 올린다. 옛 api가 표시 없이 준 grant는 이 판의 proxy가 거절하므로, Kubernetes에서는 두 `helm upgrade` 사이에 그 grant가 거절된다.
- **객체 저장소가 턴 도중 답하지 않아도 worker가 스스로 내려가지 않는다**(JeongJaeSoon/werft#3494). worker는 대화 기록 쓰기를 쥔 채 다시 보내고, 저장소가 2분 안에 돌아오면 순서대로 써서 턴을 그대로 끝낸다. 2분 넘게 돌아오지 않으면 그 턴만 `failed`(`terminal_reason: storage_unavailable`)로 끝나고 worker가 내려가며, 세션은 마지막 저장 지점에서 이어 간다. 콘솔과 Slack 스레드에 저장 서버 탓이라는 문구와 [이어서 하기]가 뜨고, 다음 턴 앞에 끊긴 턴의 입력이 붙는다(밖에 닿은 흔적을 남긴 턴은 붙이지 않고 [이어서 하기]만 다시 돌린다). 스스로 다시 돌지는 않는다. 전에는 60초 뒤 worker가 내려가고 턴이 `worker_gone`으로 끝났으며, 세션이 새 입력을 `409 CHECKPOINT_UNAVAILABLE`로 거절했다. 저장소가 실패로 답하면(5xx 등) 지금도 전과 같이 세션이 새 입력을 `409 CHECKPOINT_UNAVAILABLE`로 거절한다. migration과 새 설정은 없다.
  - 저장소가 5xx로 답할 때 세션이 새 입력을 `409`로 거절하기 시작하기까지가 약 50초에서 약 2분(120초)으로 늘었다. worker가 그동안 대화 기록 쓰기를 다시 보내기 때문이다.
  - egress proxy가 저장소의 답을 받지 못한 경우(응답 head 전의 연결 거부·끊김·시간 초과, 이름 풀이 실패)도 답하지 않은 것으로 보아 `storage_unavailable` 길로 간다. **egress proxy와 worker 이미지를 같은 판으로 올린다.** proxy가 옛 판이면 이 경우는 지금처럼 `409 CHECKPOINT_UNAVAILABLE`로 거절된다.
  - **api를 worker 이미지보다 먼저 올린다.** 새 worker가 옛 api에 `storage_unavailable` 턴을 닫으면, 옛 api는 그 까닭을 끊긴 턴으로 알지 못해 세션을 `recovery_required`로 둔다.
- **콘솔의 대화 턴 상세에 에이전트가 스스로 도는 턴이 제안 전에 읽은 저장소 위치가 보이고, metrics 역할의 `/metrics`가 `werft_conversation_repository_reads_total{tool, outcome}`을 낸다**(JeongJaeSoon/werft#3545). 새 env와 chart 값은 없다.
  - 위치는 턴의 글과 같이 가린다. DM은 그 사람만, 비공개 채널은 지금 멤버만 보고, 아니면 null이다. API 키는 이 경로가 전처럼 거절한다. 위치를 적기 전의 턴은 빈 목록이다.
  - migration `0541_conversation_repository_read_tallies`가 새 표 `conversation_repository_read_tallies`(도구와 결과별 수)를 만든다. 다른 표는 건드리지 않는다. 옛 api는 이 표에 쓰지 않으므로, api를 이 판으로 올리기 전까지 새 지표는 series 없이 나온다.
  - 응답에 더한 `repository_reads`는 빠져도 되는 칸이라, 새 web이 옛 api를 만나면 이 절을 그리지 않는다. 올리는 순서는 따로 없다.
- **slack 역할이 켜진 routine(정해진 시간 실행)의 회차를 연다**(JeongJaeSoon/werft#3409). 정해진 시각에 routine의 채널 맨 위에 한 줄과 [멈춤] 버튼을 올리고, 그 아래 스레드에서 새 작업 세션을 돌린다. 세션의 제목은 routine의 이름이다. 회차는 에이전트의 일이라 에이전트 팀의 예산으로 돈다. migration과 새 설정은 없다. 켜진 routine이 없는 설치에서는 달라지는 것이 없다.
  - **값 먼저 싣기 판(migration `0521_routine_queue_values`가 든 릴리스, JeongJaeSoon/werft#3415)을 거쳐 올린다.** 이 판의 회차는 대화 턴 큐에 `routine_run`·`scheduled` 값의 행을 쓴다. 그 값을 읽을 줄 모르는 판에서 바로 올리거나 그 판으로 되돌리면, 옛 판의 대화 턴 처리가 이 행을 잘못 다룬다. 되돌릴 때도 값 먼저 싣기 판까지만 내린다.
  - **`v0.6.12` 이하에서 바로 올리지 않는다.** `v0.6.12` 이하의 slack 역할은 routine의 Slack 글 행을 잡으면 그 pass의 Slack 보내기 단계 전체가 멈추고, 그 pod가 내려갈 때까지 되풀이한다.
  - 회차는 스레드의 대화 턴 줄에 한 칸으로 서고, 맨 앞에 오면 모델을 부르지 않고 서버가 세션을 연다. 그 스레드에서 사람이 먼저 연 작업이 있으면 회차의 입력을 그 작업에 넘긴다. 맨 앞에서 30초 넘게 붙잡히면 그 칸은 끝나고, 정해진 시각에서 10분 안이면 줄 끝에 다시 선다.
  - 회차를 열지 못하는 때는 건너뛰고 까닭을 적는다: 에이전트가 멈춤, 에이전트에 관리자가 없음, 채널에 닿지 못함(연결이 꺼졌거나 봇이 나감), 팀 예산이 받지 않음(예산이 없거나 80%에 닿음), 앞 회차가 아직 열려 있음. 정해진 시각에서 10분 넘게 늦으면(서버가 쉬었거나 줄이 끝내 비지 않음) 돌리지 않고 "서버가 쉼"으로 적고, 회차의 스레드에 같은 뜻의 회색 한 줄을 남긴다. 이 건너뜀은 이어진 세 번에 세지 않는다.
  - 채널의 듣기 설정(`listen`)이 꺼져 있어도 그 채널의 routine은 돈다. 사람이 켠 것이고 채널에서 들은 글이 아니기 때문이다. 연결의 `mode`가 `off`인 채널에서는 돌지 않는다.
  - 비공개 채널의 routine은 만든 사람이 지금도 그 채널에 있을 때만 돈다. 채널에서 빠졌거나 Slack 계정 연결이 풀렸으면 "채널에 닿지 못함"으로 건너뛰고, 세 번 이어지면 routine이 멈춘다. Slack이 구성원을 답하지 못한 때(Slack 오류나 rate limit)는 `membership_unconfirmed`로 건너뛰되 그 수에 세지 않는다. 회차의 세션은 그 채널의 지금 구성원만 본다.
  - 스레드에서 만든 routine은 이 변경으로는 아직 돌지 않는다.
- **routine의 한 회차 최대 토큰(`run_token_max`)이 실제로 회차를 멈춘다.**(JeongJaeSoon/werft#3644) 지금까지는 값을 저장하기만 하고 막지 않았다. 이제 열린 회차가 그만큼 모델 토큰을 쓰면 하던 턴을 마친 뒤 그 세션이 턴 사이에서 일시 정지한다. 과금하지 않는 세션의 1천만 토큰 멈춤과 같은 멈춤(`pause_reason: heavy_token_use`)이라, 과금하는 연결의 세션도 이 값에서 멈춘다. 사람이 한 줄 남기거나 세션을 재개하면 이어 가며, 그때부터 다시 한 회차 최대만큼 쓸 수 있다. 값을 비운 routine(기본값)은 달라지는 것이 없다. migration과 새 설정은 없다. 운영자가 할 일은 없고, 이미 값을 넣은 routine이 올린 뒤부터 멈출 수 있음을 알아 둔다.
  - 회차 기록 응답(`GET /v1/routines/{id}`)의 회차에 선택 필드 `paused_for_tokens`가 생기고, 콘솔 **회차 기록**에 그 회차가 토큰 때문에 멈췄다고 보인다. 선택 필드라 api와 web을 어느 순서로 올려도 된다. 옛 web은 이 필드를 받으면 운영 빌드에서 콘솔 경고를 한 번 남기고 값을 그대로 쓴다.

## v0.6.14

- **깨지는 업그레이드 안내: `v0.6.13`에서 올리면 control-host(api)를 먼저 올리고, 그다음 egress proxy와 conversation runtime을 올린다. `v0.6.12` 이하에서 바로 올리면 egress proxy를 먼저 올리고, 그다음 api, 마지막에 conversation runtime을 올린다. web은 api와 함께 또는 그 뒤에 올린다.**
  - egress proxy는 `v0.6.13` 이상이어야 이 판 api의 거절을 읽는다. `v0.6.13`의 proxy는 옛 꼴과 새 꼴을 다 읽으므로 `v0.6.13`에서 올리는 설치는 api를 먼저 올려도 된다. `v0.6.12` 이하의 proxy를 이 판 api와 함께 두면 authorizer의 `503`은 모두 불통으로 보이고, `401`·`403`·`409`는 거절 상태는 그대로지만 거절 까닭과 영수증을 잃는다(JeongJaeSoon/werft#3413).
  - api는 conversation runtime보다 먼저 올린다. 이 판의 runtime은 next-turn 요청에 `takes` 칸을 싣고 쥔 턴의 lease를 2초마다 알린다. `v0.6.13` 이상의 api는 둘 다 받지만, `v0.6.12` 이하의 api는 next-turn 요청을 `400`으로 거절해 대화 턴을 받지 못한다. runtime을 올린 뒤 api만 `v0.6.13` 아래로 되돌리지 않는다(JeongJaeSoon/werft#3384, JeongJaeSoon/werft#3411).
  - api는 web보다 먼저 또는 함께 올린다. 새 web은 앞선 api가 새 실행 설정 키 없이 답해도 다른 설정을 보이고 저장하지만, "쉬는 작업자"와 시험 실행 둘, Slack 스레드 연결, 새 작업 공간 보호 칸은 api를 올린 뒤에야 보인다(JeongJaeSoon/werft#3402, JeongJaeSoon/werft#3417).
  - `v0.6.13`을 건너뛰는 설치는 `v0.6.13` 절의 나머지 순서(api는 worker 이미지보다 먼저 또는 함께, reconciler 새 판 먼저)도 따른다.
- **운영자가 할 일: env 다섯이 콘솔의 실행 설정으로 옮겨진다. migrate가 저장한 값이 없을 때 한 번 옮겨 담고, 역할들은 그 env를 읽지 않는다**(JeongJaeSoon/werft#3402, JeongJaeSoon/werft#3417). `WORKER_IDLE_TIMEOUT_SEC` → `worker_idle_sec`(60–7200초, 기본 1800), `CHECKPOINT_GC_DRY_RUN` → `checkpoint_gc_dry_run`(기본 꺼짐), `RECONCILER_DRY_RUN` → `reconciler_dry_run`(기본 꺼짐), `SLACK_ROLE_CLOSE_LINKS` → `slack_close_links`(기본 켜짐), `EXECUTION_WORKSPACE_GC_MIN_AGE_SEC` → `workspace_gc_min_age_sec`(0–315360000초, 기본 3600). 자기 Compose 파일로 migrate를 띄우는 설치는 migrate `environment`에 `RECONCILER_DRY_RUN`을 뺀 넷을 `${이름:-}` 꼴로 더한다. `-e CHECKPOINT_GC_DRY_RUN=1`·`-e RECONCILER_DRY_RUN=true`로 시험 실행하던 명령은 이제 실제로 지우고 고치므로, 올리기 전에 `--dry-run` 인자로 바꾼다. Compose의 role 줄과 Helm values의 값은 되돌릴 때 앞선 역할이 읽으므로 지우지 않는다. 자세한 것은 아래 두 항목에 있다.
- **운영자가 할 일: 설치 설정을 읽지 못한(값이 규칙 밖이라 키가 막힌 경우 포함) loop pass는 이제 그 단계만 건너뛰고 나머지 일을 한 뒤 실패로 끝난다. 실패가 3번 이어지면 그 role이 다시 시작하니, 콘솔에서 값을 저장해 푼다**(JeongJaeSoon/werft#3417, JeongJaeSoon/werft#3420, JeongJaeSoon/werft#3421). reconciler는 시험 실행 설정을 못 읽으면 아무것도 쓰지 않고, 안 쓰는 세션 정리를 못 읽으면 그 정리만 건너뛴다. slack role은 스레드 연결 닫기를 건너뛴다. scheduler는 못 읽은 설정이 맡은 단계(새 worker 띄우기, 목록에서 찾은 작업 공간 회수, 턴 양보, 멈춘·일시 정지한 세션의 작업 공간 정리)를 건너뛴다. checkpoint GC는 아무것도 지우지 않고 exit 1로 끝난다. 저장하면 다음 pass부터 풀린다. 설정마다 건너뛰는 단계는 [설정 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/configuration)에 있다.
- **운영자가 할 일: Datadog 로그의 `service` 이름이 `werft-*`로, API HTTP span의 `error.type`이 `http_503` 꼴에서 `503` 꼴로 바뀐다. 저장한 검색·대시보드·monitor·trace 경보의 조건을 고친다**(JeongJaeSoon/werft#3405, JeongJaeSoon/werft#3412). 바꿀 값은 아래 두 항목의 표와 예에 있다.
- **운영자가 할 일: 다음 판으로 갈 때는 이 판을 거쳐 올린다.** 다음 판이 routine 회차를 대화 칸 큐에 쓰고, 그 값을 읽는 규칙과 CHECK는 이 판이 먼저 싣는다(JeongJaeSoon/werft#3415).
- **운영자가 할 일: migration `0521` 하나가 돈다. 큰 표를 다시 쓰지 않는다**(JeongJaeSoon/werft#3415).
  - `0521_routine_queue_values`: `conversation_turns`의 `origin` 검사와 `conversation_turn_queue`의 `priority_class` 검사를 넓힌다. 검사는 `NOT VALID`로 다시 걸고 따로 검증한다(`lock_timeout` 30초, transaction 없이). 다시 거는 동안 두 표의 잠금을 30초까지 기다리고, 그 안에 얻지 못하면 실패하니 그때는 migrate를 다시 돌린다. 검증은 쓰기를 막지 않는다.

이 판은 운영 신호의 이름을 맞춘다. 모든 로그 줄에 프로세스 이름 `service`와 이미지 판 `version`이 실리고 이름은 `werft-*`로 바뀌며(JeongJaeSoon/werft#3405), span에도 `service.version`과 오류 코드가 실린다(JeongJaeSoon/werft#3412). egress authorizer의 오류 응답은 `/v1` API와 같은 꼴이 된다(JeongJaeSoon/werft#3413). 쉬는 worker 대기 시간과 시험 실행 스위치, Slack 스레드 연결 닫기, 새 작업 공간 보호 시간이 env에서 콘솔의 실행 설정으로 옮겨지고, 설치 설정을 읽지 못한 role의 pass는 실패로 끝난다(JeongJaeSoon/werft#3402, JeongJaeSoon/werft#3417, JeongJaeSoon/werft#3420, JeongJaeSoon/werft#3421). conversation runtime은 쥔 턴의 lease를 2초마다 알려, 죽은 runtime의 턴은 약 40초 뒤 다시 돈다(전에는 약 2분 40초, JeongJaeSoon/werft#3411). 다시 도는 멘션 턴은 앞 시도가 읽던 것을 다시 읽어 첫 메시지에 붙인다(JeongJaeSoon/werft#3384). routine 회차가 세션을 열고 턴을 넣는 권한 길이 더해지고(JeongJaeSoon/werft#3408), 회차를 대화 칸 큐에 세울 값과 읽는 규칙이 쓰기보다 한 판 먼저 실린다(JeongJaeSoon/werft#3415). OpenAI 단가표는 판매 중인 모델 넷을 더하고 2026-12-11에 종료된 다섯을 빼며, 뺀 이름의 호출은 LiteLLM 스냅샷 단가로 센다(JeongJaeSoon/werft#3423). 이 판에는 migration `0521`이 있다. 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 운영자가 할 일

- **깨지는 업그레이드 안내: API의 HTTP span에서 `error.type` 값이 `http_503` 꼴에서 상태 숫자 글자(`503`)로 바뀐다. 저장한 trace 검색·대시보드·경보의 `error.type:http_5xx` 조건을 `error.type:5xx`로 고친다(예: `error.type:http_503` → `error.type:503`).**(JeongJaeSoon/werft#3412) OpenTelemetry HTTP 규약의 값이고, 바깥 호출 CLIENT span은 이미 이 꼴이었다. 새 env와 설정은 없다. 되돌리면 옛 값으로 돌아간다.
  - 같은 판에서 span에 둘이 더해진다. 모든 span의 resource에 로그 줄의 `version`과 같은 `service.version`(이미지의 Werft 판, 없으면 `0.0.0-unknown`)이 있다. API가 오류 코드로 답한 요청의 span에는 4xx도 `werft.error.code`, `werft.error.category`, `werft.error.retryable`이 있어 로그의 `error.code`와 같은 낱말로 찾는다.
- **깨지는 업그레이드 안내: Datadog 로그의 `service` 값이 `api` → `werft-api`, `scheduler` → `werft-scheduler`, `reconciler` → `werft-reconciler`, `egress-proxy` → `werft-egress-proxy`로 바뀐다. 저장한 검색·대시보드·monitor의 `service:` 조건을 새 이름으로 고친다.**(JeongJaeSoon/werft#3405) 이제 모든 로그 줄의 맨 위 `level` 뒤에 프로세스 이름 `service`와 이미지의 Werft 판 `version`이 있다. 이름은 `werft-api`, `werft-metrics`, `werft-scheduler`, `werft-reconciler`, `werft-slack`, `werft-worker`, `werft-conversation-runtime`, `werft-egress-proxy`이고, 운영자 명령과 일회성 job은 모두 `werft-cli`, migrate 단계의 migration과 앱 DB 역할 준비는 `werft-migrate`다. Datadog은 JSON 로그의 `service` 속성을 service로 쓰므로, label이 없어 이미지 짧은 이름으로 모이던 컨테이너의 service도 바뀐다(아래 표). 새 env와 설정은 없다. 되돌리면 옛 이름으로 돌아간다.
- **고칠 검색**: 저장소의 `infra/datadog` 정의와 `infra/compose.datadog.yml`은 이 판에서 함께 고쳤다. 저장소 밖에 같은 값을 쓴 곳이 있으면 아래처럼 고친다.
  | 어디 | 지금 | 바꿀 값 |
  | --- | --- | --- |
  | compose label `com.datadoghq.tags.service`, `com.datadoghq.ad.logs`의 `service` | `api`, `scheduler`, `reconciler`, `egress-proxy` | `werft-api`, `werft-scheduler`, `werft-reconciler`, `werft-egress-proxy` |
  | `http_check.d/conf.yaml`의 tag | `service:api` | `service:werft-api` |
  | `monitors.json`의 tag | `service:api`, `service:scheduler`, `service:reconciler`, `service:egress-proxy`, `service:worker` | `service:werft-api`, `service:werft-scheduler`, `service:werft-reconciler`, `service:werft-egress-proxy`, `service:werft-worker` |
  | `log-pipeline.json`의 거르는 식 | `source:werft OR service:werft-worker` | `source:werft OR service:werft-*` |
  | `log-metrics.json`의 `service` tag로 묶은 대시보드·검색 | `api`, `scheduler`, `reconciler`, `egress-proxy` | `werft-api`, `werft-scheduler`, `werft-reconciler`, `werft-egress-proxy` |
  | control-host 이미지의 slack, metrics, maintenance 줄(label 없음) | `service:werft-control-host` | slack은 `service:werft-slack`, metrics는 `service:werft-metrics`, maintenance는 `service:werft-cli` |
  | conversation runtime 줄(label 없음, worker 이미지) | `service:werft-worker` | `service:werft-conversation-runtime` |
  | migrate 줄(새 이름, 전에는 줄에 `service`가 없어 출시 control-host 이미지의 짧은 이름으로 모임) | `service:werft-control-host` | `service:werft-migrate`(같은 컨테이너의 설정 옮기기와 첫 설정 seed는 `service:werft-cli`) |
- **`service:werft-worker` 검색**: 이제 session worker 줄만 잡고 conversation runtime 줄을 놓친다. 둘 다 보려면 `service:(werft-worker OR werft-conversation-runtime)`으로 찾는다.
- **깨지는 업그레이드 안내: egress proxy를 v0.6.13 아래로 두지 않는다(v0.6.12 이하 proxy는 새 authorizer 거절의 까닭을 못 읽음).**(JeongJaeSoon/werft#3413) API의 egress authorizer가 모든 응답의 오류를 `/v1` API와 같은 꼴(`{"error":{"code","message","retryable","request_id","details"}}`)로 보낸다. 거절 영수증 id는 `details.receipt_id`로 옮겼다. v0.6.13 이상의 proxy는 두 꼴을 다 읽는다. proxy가 v0.6.12 이하이면 proxy를 먼저 v0.6.13 이상으로 올리고 API를 올린다. v0.6.12 이하의 proxy를 이 API와 함께 두면 authorizer의 `503`은 "다시 물어라"(공급자 줄 기다림 포함)까지 모두 authorizer 불통으로 보인다. `401`·`403`·`409`는 그 상태 그대로 거절되지만, 거절 까닭(예산, 턴 멈춤, 요청 너무 큼, 패키지 레지스트리 꺼짐)과 거절 영수증이 사라진다. 공급자 호출을 여는 사용 원장이 예산으로 낸 `403`은 그 proxy가 원장 실패로 읽어, 엔진은 `503`(몇 초 뒤 다시)을 받는다. 되돌리면 옛 꼴로 돌아간다. 새 env와 설정은 없다.
  - 엔진이 쓰는 기본 MCP 서버(`github`, `werft`)가 내는 HTTP 오류는 본문 꼴만 바뀌고 상태 코드는 같다.
- **쉬는 worker가 내리기 전까지 기다리는 시간을 콘솔의 실행 설정 "쉬는 작업자"(`worker_idle_sec`, 60–7200초, 기본 1800)가 정하고, scheduler는 `WORKER_IDLE_TIMEOUT_SEC`를 읽지 않는다.** migrate가 그 env를 저장한 값이 없을 때 한 번 옮겨 담는다. 바꾼 값은 다음에 뜨는 worker부터 쓰고, 떠 있는 worker는 그 때문에 내리지 않는다. migration은 없다([쉬는 작업자 대기 시간을 실행 설정으로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#쉬는-작업자-대기-시간을-실행-설정으로-옮기는-릴리스)).
  - release의 compose 파일과 chart는 migrate에 그 값을 넘긴다. 자기 Compose 파일로 migrate를 띄우면 migrate `environment`에 `WORKER_IDLE_TIMEOUT_SEC: ${WORKER_IDLE_TIMEOUT_SEC:-}`를 더한다.
  - migrate 로그에 `WORKER_IDLE_TIMEOUT_SEC was carried into Settings > Workspace > Execution settings and is no longer read; remove it`이 나오면 옮긴 것이다. 범위 밖 값은 옮기지 않고 키를 막으며, 막힌 동안 scheduler는 새 worker를 띄우지 않는다. 콘솔에서 값을 저장한다.
  - Helm `worker.idleTimeoutSeconds`의 기본은 비어 있고 chart가 범위를 보지 않는다. Compose의 scheduler 줄과 values의 값은 되돌릴 때 앞선 scheduler가 읽으므로 지우지 않는다. 되돌리기 전에 콘솔에서 바꾼 값은 env에 다시 적는다.
  - api를 web보다 먼저 또는 함께 올린다.
- **checkpoint GC와 reconciler의 시험 실행, 끝난 세션의 Slack 스레드 연결 닫기, 새 작업 공간 보호 시간을 콘솔의 실행 설정이 정하고, 각 역할은 `CHECKPOINT_GC_DRY_RUN`·`RECONCILER_DRY_RUN`·`SLACK_ROLE_CLOSE_LINKS`·`EXECUTION_WORKSPACE_GC_MIN_AGE_SEC`를 읽지 않는다.**(JeongJaeSoon/werft#3417) 새 키는 `checkpoint_gc_dry_run`(기본 꺼짐), `reconciler_dry_run`(기본 꺼짐), `slack_close_links`(기본 켜짐), `workspace_gc_min_age_sec`(0–315360000초, 기본 3600)이다. migrate가 그 env를 저장한 값이 없을 때 한 번 옮겨 담는다. migration은 없다([시험 실행 스위치와 새 작업 공간 보호를 실행 설정으로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#시험-실행-스위치와-새-작업-공간-보호를-실행-설정으로-옮기는-릴리스)).
  - **`docker exec -e CHECKPOINT_GC_DRY_RUN=1 …`이나 `-e RECONCILER_DRY_RUN=true`로 시험 실행하던 명령은 이제 실제로 지우고 고친다.** 올리기 전에 `checkpoint-gc.ts --dry-run`, `main.ts reconciler --once --dry-run`으로 바꾼다. 인자는 설정이 꺼져 있어도 그 실행을 시험 실행으로 만들고, 켜진 설정을 끄지는 못한다.
  - release의 compose 파일과 chart는 migrate에 그 값을 넘긴다. 자기 Compose 파일로 migrate를 띄우면 migrate `environment`에 `CHECKPOINT_GC_DRY_RUN`·`SLACK_ROLE_CLOSE_LINKS`·`EXECUTION_WORKSPACE_GC_MIN_AGE_SEC`를 `${이름:-}` 꼴로 더한다. compose는 reconciler에 `RECONCILER_DRY_RUN`을 넘긴 적이 없어 migrate에도 넘기지 않는다.
  - migrate 로그에 `<이름> was carried into Settings > Workspace > Execution settings and is no longer read; remove it`이 나오면 옮긴 것이다. 규칙 밖 값은 옮기지 않고 키를 막는다. 막힌 동안 checkpoint GC는 아무것도 지우지 않고 exit 1로 끝나고, reconciler는 아무것도 쓰지 않고 pass를 실패로 끝내고, slack role은 스레드 연결을 닫지 않은 채 나머지 일을 하고 pass를 실패로 끝내고, scheduler는 목록에서 찾은 workspace를 회수하지 않은 채 나머지 일을 하고 pass를 실패로 끝낸다. 실패가 3번 이어지면 그 role이 다시 시작한다. 콘솔에서 값을 저장한다.
  - 설치 설정을 못 읽은 pass는 같은 규칙으로 끝난다. 턴 양보(`turn_yield_enabled`·`queue_slot_hold_sec`)나 멈춘·일시 정지한 세션의 작업 공간 보존 시간(`workspace_stopped_ttl_sec`·`workspace_paused_ttl_sec`)이 막히면 scheduler가, 안 쓰는 세션 정리(`session_cleanup_after_days`)가 막히면 reconciler가 그 단계만 건너뛰고 나머지 일을 한 뒤 pass를 실패로 끝낸다. 콘솔에서 값을 저장하면 다음 pass부터 풀린다.
  - Helm `checkpointGc.dryRun`과 `worker.workspace.gcMinAgeSec`의 기본은 이제 비어 있다. Compose의 role 줄과 values의 값은 되돌릴 때 앞선 역할이 읽으므로 지우지 않는다. 되돌리기 전에 콘솔에서 바꾼 값은 env에 다시 적는다.
  - api를 web보다 먼저 또는 함께 올린다.
- **api를 conversation runtime보다 먼저 올린다. 이 판의 runtime은 next-turn 요청에 `takes` 칸을 싣는다.**(JeongJaeSoon/werft#3384) 그 칸을 모르는 옛 api에 물으면 `400`으로 거절되어 대화 턴을 받지 못한다. 이 판부터 다시 도는 멘션 턴은 앞 시도가 읽던 것(스레드, 지난 턴 등)을 시작할 때 지금 시점으로 다시 읽어 첫 메시지에 첨부 문서로 받으므로, 읽을 것을 고르는 걸음 없이 답을 정한다. 다시 읽은 내용은 Werft DB나 디스크에 따로 저장하지 않지만, 첫 메시지에 실리므로 엔진 세션 기록에는 남는다. 처음 도는 턴은 바뀌지 않는다. 올릴 때 migration은 없다.
- **이 판의 conversation runtime은 쥔 턴의 lease를 2초마다 api에 알린다(`POST /internal/conversation-runtime/heartbeat`). api는 `v0.6.13` 이상이어야 하고, runtime을 올린 뒤 api만 그 아래 판으로 내리지 않는다**(JeongJaeSoon/werft#3411). 옛 api는 beat를 받지 못해 돌던 턴이 30초 안에 한 번 끊기고 다시 돈다. 이 판부터 runtime이 죽고 다시 뜨지 못하면 그 턴의 lease는 약 30초에 끝나, 정한 답은 약 30초에, "다시 해 볼게요" 안내와 다음 시도는 약 40초에 나간다(전에는 약 2분 30초와 2분 40초). api나 DB가 25초 넘게 닿지 않으면 그동안 돌던 턴이 한 번 끊기고 10초 뒤 다시 돈다. 올릴 때 migration은 없다. api를 먼저 올린다. 이 판의 runtime은 beat 응답에 모르는 칸이 더해져도 `lost`만 읽고 돌던 턴을 끊지 않는다.
- **migration `0521_routine_queue_values`가 대화 턴의 두 CHECK(`conversation_turns.origin`, `conversation_turn_queue.priority_class`)를 넓힌다**(JeongJaeSoon/werft#3415). 이 판은 새 값의 행을 쓰지 않고 읽기만 한다. 다음 판이 routine 회차를 대화 칸 큐에 쓰므로, 그 판으로 갈 때는 이 판을 거쳐 올린다. 되돌려도 된다.
  - CHECK는 `NOT VALID`로 걸고 따로 `VALIDATE`한다. 표를 오래 잠그지 않는다.
  - `class` 라벨이 있는 metrics(`werft_conversation_turns_waiting` 등)에 `class="scheduled"` 줄이 더해진다. 등급으로 묶은 대시보드·monitor가 등급 수를 셋으로 가정하면 고친다.
- **OpenAI 단가표가 `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `chat-latest`를 더하고, 2026-12-11에 종료된 `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `gpt-5-pro`, `o3-pro`를 뺀다.**(JeongJaeSoon/werft#3423) 새 단가는 공식 가격 페이지의 2026-12-15 값이다. 뺀 이름은 LiteLLM 스냅샷이 같은 단가로 세므로 호출이 거절되거나 0원이 되지 않는다. 이미 기록된 호출의 비용은 바뀌지 않는다.
  - 뺀 이름의 `fast` 호출은 스냅샷이 모르는 모델로 세어 2.5배가 된다(`gpt-5`·`gpt-5-mini`는 2배, 나머지 셋은 6배였다). geo를 알리지 않은 호출은 1.1배가 붙는다. 272K 토큰을 넘는 호출은 이제 거절되지 않고 짧은 프롬프트 단가로 센다.
  - 올릴 때 할 일은 없다. 되돌리면 이 이름들이 다시 표의 단가로 센다.

## v0.6.13

- **깨지는 업그레이드 안내: control-host(api)를 먼저 올리고, 그다음 egress proxy와 conversation runtime을 올린다. worker 이미지와 web은 api와 함께 또는 그 뒤에 올린다.** 이 판에서 이 순서를 뒤집어야 하는 변경은 없다.
  - api는 conversation runtime보다 먼저 올린다. api가 next-turn 요청의 새 칸 `first_poll`·`takes`와 새 route `POST /internal/conversation-runtime/heartbeat`를 받는다. 이 판의 runtime은 아직 그 칸과 beat를 보내지 않지만, 보내는 다음 판 runtime이 옛 api에 물으면 `400`으로 거절된다(JeongJaeSoon/werft#3320, JeongJaeSoon/werft#3351, JeongJaeSoon/werft#3343).
  - api는 worker 이미지보다 먼저 또는 함께 올린다. 새 worker는 claim에 `image_packages`를 싣고, 이 필드를 모르는 옛 API는 그 claim을 `400`으로 거절한다(JeongJaeSoon/werft#3269). 세션 새로 시작과 엔진 판이 바뀐 이미지의 checkpoint 잇기도 api가 먼저다(JeongJaeSoon/werft#3387, JeongJaeSoon/werft#3353).
  - api는 web보다 먼저 또는 함께 올린다. 새 web이 새 route와 새 설정 키를 읽어, 옛 api와 섞인 동안 실행 한도·실행 설정 화면, 허용 주소 요청, 모델별 비용, 감사 기록 내보내기, 세션 정리 칸이 열리지 않거나 비어 보인다(JeongJaeSoon/werft#3270, JeongJaeSoon/werft#3279, JeongJaeSoon/werft#3283, JeongJaeSoon/werft#3244, JeongJaeSoon/werft#3183, JeongJaeSoon/werft#3313, JeongJaeSoon/werft#3348, JeongJaeSoon/werft#3167, JeongJaeSoon/werft#3370).
  - reconciler는 새 판을 먼저 올린다. 옛 reconciler와 섞인 동안에는 세션 정리의 failed 수가 늘 수 있다(JeongJaeSoon/werft#3222).
  - egress proxy와 api 사이는 이 판의 변경만 보면 어느 쪽이 먼저여도 된다. 새 proxy는 옛 api가 패키지 다운로드 주소 목록을 보내지 않는 동안 자기 env 목록을 따르고, 섞인 동안의 "Egress allowed" 줄은 `identity_missing: unanswered`로 남는다(JeongJaeSoon/werft#3370, JeongJaeSoon/werft#3391). 위 순서대로 api를 먼저 올리면 된다.
- **운영자가 할 일: `AUTH_MODE=none`이 없어진다. `none`으로 돌던 설치는 올리기 전에 key CLI(`apps/control-host/src/cli/keys.ts create`)로 key를 내고 호출을 `Authorization: Bearer` 헤더로 바꾼다**(JeongJaeSoon/werft#3202). `AUTH_MODE`가 `api-key`가 아니면 readiness가 503을 내고 `configuration: AUTH_MODE must be one of api-key`를 남긴다.
- **운영자가 할 일: 운영 설치(`INSTALLATION_PROFILE`이 `production`이거나 비어 있음)에 `MOCK_SLACK_API_URL`, `MOCK_SLACK_OIDC_ISSUER`, `MOCK_GITHUB_API_URL`, `EXECUTION_TEST_SHARED_NETWORK` 가운데 하나라도 있으면 올리기 전에 지운다. 남기면 시작하지 않는다**(JeongJaeSoon/werft#3255).
- **운영자가 할 일: 운영자 CLI의 옛 경로 `apps/control-host/src/api/<명령>.ts`가 없어진다. 스크립트, cron, runbook, 고쳐 쓴 Compose 파일과 Helm 값의 경로를 `apps/control-host/src/cli/<명령>.ts`로 바꾼다**(JeongJaeSoon/werft#3209).
- **운영자가 할 일: `PATCH /v1/installation-config`에 지운 키(`queue_long_share_percent`, `timed_park_enabled`, `queued_input_limit_per_session`, `judgment_buffer_limit_per_channel`)를 담으면 값과 상관없이 `400`이고 같은 요청의 다른 키도 저장되지 않는다. 설정을 보내는 스크립트에서 네 키를 뺀다**(JeongJaeSoon/werft#3270, JeongJaeSoon/werft#3279).
- **운영자가 할 일: `POST /v1/sessions`에 옛 release를 일부러 보내 그 설정으로 세션을 돌리던 호출자는 깨진다. 세션은 늘 에이전트의 활성 release로 돈다(preview만 예외)**(JeongJaeSoon/werft#3345). 사용자 변수 기능도 지웠다. `/v1/workspace/variables`와 `/v1/agents/{id}/variables`를 부르던 호출은 거둔다(JeongJaeSoon/werft#3204, JeongJaeSoon/werft#3216).
- **운영자가 할 일: env와 Helm `extraEnv`에서 더는 읽지 않는 이름을 지운다. 남겨도 동작은 같고 시작 때 경고만 남는다.** 조정 루프·worker의 주기·기한 29개와 `CONVERSATION_TURN_DISPATCH`(`Ignored removed settings: …`, JeongJaeSoon/werft#3201, JeongJaeSoon/werft#3310), `WORKER_MAX_TURN_TOOL_CALLS`와 Helm `worker.maxTurnToolCalls`(JeongJaeSoon/werft#3227), `SSE_MAX_STREAMS`·`SSE_MAX_STREAMS_PER_OWNER`(`… is no longer read; remove it`, JeongJaeSoon/werft#3251).
- **운영자가 할 일: migrate가 `EGRESS_ALLOWLIST`와 `EGRESS_PACKAGES_REDIRECT_ALLOWLIST`를 한 번 실행 설정으로 옮긴다. 자기 Compose 파일로 migrate를 띄우는 설치는 migrate의 `environment`에 `EGRESS_PACKAGES_REDIRECT_ALLOWLIST: ${EGRESS_PACKAGES_REDIRECT_ALLOWLIST:-}`를 더한다. 빠뜨리면 패키지 redirect와 Git LFS 객체가 `502`가 된다**(JeongJaeSoon/werft#3272, JeongJaeSoon/werft#3370). migrate 로그에 `EGRESS_PACKAGES_REDIRECT_ALLOWLIST was carried into Settings > Workspace > Execution settings and is no longer read; remove it`이 나오면 옮긴 것이고, 모두 올린 뒤 그 env(Helm `config.egress.packagesRedirectAllowlist`)를 지운다. `EGRESS_ALLOWLIST`는 이 판의 proxy도 계속 읽는다.
- **운영자가 할 일: role마다 IAM을 따로 주는 설치는 reconciler에 checkpoint object store의 읽기·복사·hold 걸기 권한을 더한다**(JeongJaeSoon/werft#3350). Helm은 reconciler가 자기 ServiceAccount로 돌므로 IRSA 설치는 `serviceAccounts.reconciler.annotations`에 role을 붙인다. 자기 compose 파일로 api에 object store 주소와 키를 넘기는 설치는 같은 값을 reconciler에도 넘긴다.
- **운영자가 할 일: 자기 manifest나 Compose 파일로 conversation runtime을 띄우는 설치는 종료 유예를 165초 이상으로 둔다**(JeongJaeSoon/werft#3328). runtime이 종료 신호를 받으면 도는 턴을 lease(150초) 끝까지 돌려 보고한 뒤 내려간다. chart `conversationRuntime.terminationGracePeriodSeconds` 기본값은 30에서 165로, Compose는 `stop_grace_period: 165s`로 바뀌었다. `kubectl wait --timeout`도 165초보다 길게 둔다.
- **운영자가 할 일: scheduler의 DB 풀이 4에서 6으로 늘어, 모든 역할을 켠 설치의 최악 합이 97(앞선 95)이 된다. `max_connections`를 100 그대로 둔 설치는 올리기 전에 120 이상으로 올린다**(JeongJaeSoon/werft#3230).
- **운영자가 할 일: Docker backend 설치는 host의 `kernel.yama.ptrace_scope`를 1 이상으로 둔다(`sysctl kernel.yama.ptrace_scope=1`)**(JeongJaeSoon/werft#3389). 0이거나 Yama가 없으면 engine이 돌린 도구 명령이 모델 token을 메모리에 든 engine에 붙을 수 있어, scheduler가 시작 때 경고 한 줄을 남긴다. 시작은 거절하지 않는다.
- **운영자가 할 일: egress proxy가 받는 연결 수가 open-file 한도의 4분의 1과 메모리의 연결 몫(터널 하나 20 KiB) 가운데 적은 쪽이 된다**(JeongJaeSoon/werft#3354). release의 Compose는 egress proxy에 `nofile` 1048576을 준다. 자기 manifest로 proxy를 띄우는 설치는 시작 로그 `Egress proxy listening`의 `max_connections`와 `connections_from`을 보고, 모자라면 open-file 한도나 메모리를 늘린다.
- **운영자가 할 일: `v0.1.0`~`v0.6.12`를 운영한 설치는 그 기간의 worker·egress-proxy·API 로그에 밑줄 뒤에 붙은 비밀 값, JSON 키 아래의 비밀 값, JWT가 남았는지 점검한다. 로그와 세션 이벤트의 가린 자리는 이제 `[REDACTED]` 하나이니, `<redacted>`를 찾는 monitor와 검색을 바꾼다**(JeongJaeSoon/werft#3346, JeongJaeSoon/werft#3196, JeongJaeSoon/werft#3404). worker 줄의 상세 값이 `fields.*` 아래로 옮겨 `werft.checkpoint.*` log metric과 그 monitor가 처음 울릴 수 있다(JeongJaeSoon/werft#3264).
- **운영자가 할 일: migration `0494`부터 `0520`까지 27개가 돈다. 큰 표를 다시 쓰지 않는다**(JeongJaeSoon/werft#3167, JeongJaeSoon/werft#3172, JeongJaeSoon/werft#3177, JeongJaeSoon/werft#3222, JeongJaeSoon/werft#3228, JeongJaeSoon/werft#3231, JeongJaeSoon/werft#3234, JeongJaeSoon/werft#3240, JeongJaeSoon/werft#3246, JeongJaeSoon/werft#3244, JeongJaeSoon/werft#3269, JeongJaeSoon/werft#3272, JeongJaeSoon/werft#3283, JeongJaeSoon/werft#3326, JeongJaeSoon/werft#3343, JeongJaeSoon/werft#3348, JeongJaeSoon/werft#3352, JeongJaeSoon/werft#3350, JeongJaeSoon/werft#3356, JeongJaeSoon/werft#3355, JeongJaeSoon/werft#3365, JeongJaeSoon/werft#3371, JeongJaeSoon/werft#3373, JeongJaeSoon/werft#3370, JeongJaeSoon/werft#3376, JeongJaeSoon/werft#3387, JeongJaeSoon/werft#3393). `lock_timeout`(30초)을 둔 migration은 그 안에 잠금을 얻지 못하면 실패하고, 그때는 migrate를 다시 돌린다. `lock_timeout`이 없는 것은 `0494`, `0505`, `0506`, `0513` 넷이다. 그 가운데 `0506`은 외래 키를 걸며 잠금을 기다리므로 쓰기가 많은 때를 피해 올린다.
  - `0494_task_proposal_card_settle`: `slack_outbox`의 색인 `slack_outbox_settle_idx`를 `CONCURRENTLY`로 지우고 다시 만든다. `lock_timeout`은 없지만 `CONCURRENTLY`라 잠금이 짧다(transaction 없이, JeongJaeSoon/werft#3167). 운영자 할 일은 없다.
  - `0495_proposal_start_reply`: `conversation_judgments`와 `task_proposals`에 nullable 칸 셋과 검사 넷을 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3172).
  - `0496_checkpoint_file_changes`: 새 표 `checkpoint_file_changes`를 만들고, `checkpoints`에 nullable 칸 넷과 새 표의 외래 키를 더한다(칸과 외래 키는 `lock_timeout` 30초, JeongJaeSoon/werft#3177).
  - `0497_session_cleanup_deferred`: `session_cleanups`에 nullable 칸 둘과 검사 하나를 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3222).
  - `0498_admin_zeroed`: `conversation_calls`와 `provider_usage`에 상수 기본값 칸 `admin_zeroed`를 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#3228).
  - `0499_task_proposal_replies`: `task_proposals`에 칸 둘(nullable 하나, 상수 기본값 하나)을 더한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3231).
  - `0500_token_pause`: `sessions`에 상수 기본값 칸 `token_pause_base`를 더하고 일시 정지 까닭 검사를 넓힌다. 검사는 `NOT VALID`로 다시 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3234).
  - `0501_slack_trace_context`: `conversation_turns`와 `slack_inbound_events`에 nullable 칸 `trace_context`를 더한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3240).
  - `0502_attempt_release`: `attempts`에 nullable 칸 `agent_release_id`를 더한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3246).
  - `0503_connection_model_billing`: `provider_exchanges`에 nullable 칸 `unmetered`, `provider_connections`에 상수 기본값 칸 `billing_overrides`를 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#3244).
  - `0504_worker_image_packages`: 새 표 `worker_image_packages`를 만들고 `attempts`에 nullable 칸 `image_packages_digest`를 더한다(칸만 `lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3269).
  - `0505_egress_destination_source`: `workspace_egress_destinations`에 상수 기본값 칸 `source`와 검사 하나를 더한다. `lock_timeout`은 없고 검사는 그 자리에서 행을 읽지만, 허용 주소만 담는 작은 표다(JeongJaeSoon/werft#3272). 운영자 할 일은 없다.
  - `0506_egress_allow_requests`: 새 표 둘(`egress_allow_requests`, `egress_allow_request_agents`)과 색인, 외래 키를 만든다. `lock_timeout`은 없다. 외래 키를 걸 때 `agents`와 `workspaces`에 짧은 잠금을 잡는다. 새 표가 비어 있어 검사는 바로 끝나지만, 긴 트랜잭션이 두 표를 쥐고 있으면 그 뒤에서 기다린다. 쓰기가 많은 때를 피해 올린다(JeongJaeSoon/werft#3283).
  - `0507_judgment_tallies_unlistened_count`: `judgment_channel_tallies`에 상수 기본값 칸 `unlistened_count`와 검사 하나를 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#3326).
  - `0508_conversation_lease_beat`: `conversation_turn_queue`에 nullable 칸 `lease_ends_by`를 더한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3343).
  - `0509_session_release_unapplied`: `sessions`에 nullable 칸 둘(`release_unapplied_id`, `release_unapplied_reason`)을 더한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3348).
  - `0510_release_instructions_length`: `agent_releases`에 nullable 칸 `instructions_length`와 검사 하나를 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다(`lock_timeout` 30초, JeongJaeSoon/werft#3352).
  - `0511_session_forks`: 새 표 `session_forks`와 색인을 만들고 `sessions`에 nullable 칸 둘(`forked_from_session_id`, `forked_from_revision`)을 더한다(칸만 `lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3350).
  - `0512_routines`: 새 표 둘(`routines`, `routine_runs`)과 색인, 외래 키를 만든다. 외래 키가 `workspaces`, `agents`, `sessions`, `slack_installations`를 잠깐 잠근다(`lock_timeout` 30초, JeongJaeSoon/werft#3356).
  - `0513_egress_cas`: 새 표 `egress_cas`와 unique 색인을 만든다. `lock_timeout`은 없지만 다른 표를 잠그지 않는다(JeongJaeSoon/werft#3355). 운영자 할 일은 없다.
  - `0514_egress_bundles`: egress 묶음 새 표 셋과 외래 키, 색인을 만들고, `workspace_egress_destinations`에 지움 trigger를 걸고, 그 표의 허용 행을 묶음으로 옮긴다. 외래 키가 `workspaces`와 `agents`를 잠깐 잠근다(`lock_timeout` 30초, JeongJaeSoon/werft#3365).
  - `0515_routine_notice_kind`: `slack_outbox`의 kind 검사를 넓힌다. 검사는 `NOT VALID`로 다시 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3371).
  - `0516_turn_permit_reserve_cost`: `conversation_turn_permits`에 nullable 칸 `refused_reserve_cost_usd`를 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#3373).
  - `0517_catalog_repositories_network`: `catalog_repositories`에 nullable 칸 `network`와 검사 하나를 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#3370).
  - `0518_routine_run_end_tokens`: `routine_runs`에 nullable 칸 `session_tokens_at_end`와 검사 하나를 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#3376).
  - `0519_session_context_restart`: `sessions`에 nullable 칸 둘(`context_restart_requested_at`, `workspace_restore_revision`), `session_stops`에 상수 기본값 칸 `kind`를 더한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3387).
  - `0520_routine_skip_reasons`: `routine_runs`의 까닭 검사를 넓힌다. 검사는 `NOT VALID`로 다시 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3393).

이 판은 워크스페이스의 바깥 주소 관리를 넓힌다. 에이전트 관리자가 막힌 주소의 허용을 요청하고 admin이 처리하며(JeongJaeSoon/werft#3283), 허용 주소는 egress 묶음으로 옮겨지고(JeongJaeSoon/werft#3365), 운영자 env의 허용 목록과 패키지 다운로드 주소는 실행 설정으로 옮겨진다(JeongJaeSoon/werft#3272, JeongJaeSoon/werft#3370). 에이전트가 돌리는 git도 허용 주소로 나가고 거절이 남는다(JeongJaeSoon/werft#3391). 로그와 세션 이벤트는 같은 가림 규칙을 쓰고 밑줄 뒤와 JSON 키 아래의 비밀, JWT도 가린다(JeongJaeSoon/werft#3196, JeongJaeSoon/werft#3346, JeongJaeSoon/werft#3404). 세션은 앞 대화만 버리고 같은 작업 공간에서 새로 시작할 수 있고(JeongJaeSoon/werft#3387), 에이전트 설정을 저장하면 도는 대화도 다음 턴부터 그 설정으로 돈다(JeongJaeSoon/werft#3345, JeongJaeSoon/werft#3348). 오래 쓰지 않은 세션을 정리하는 설정이 생겼다(JeongJaeSoon/werft#3313). turn trace에 줄 기다림, worker 띄우기, Slack 이벤트 link와 바깥 호출 span이 더해졌다(JeongJaeSoon/werft#3229, JeongJaeSoon/werft#3235, JeongJaeSoon/werft#3240, JeongJaeSoon/werft#3238). `AUTH_MODE=none`, 사용자 변수, 운영자 CLI의 옛 경로, 주기·기한 env 29개를 지웠다(JeongJaeSoon/werft#3202, JeongJaeSoon/werft#3204, JeongJaeSoon/werft#3209, JeongJaeSoon/werft#3201). 이 판에는 migration `0494`부터 `0520`까지가 있다. 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **에이전트가 돌리는 git도 워크스페이스가 허용한 주소로 나갈 수 있고, 목록 밖 주소로 가다 거절되면 세션의 거절 목록에 남는다**(JeongJaeSoon/werft#3391). 지금까지 git은 egress proxy에 세션의 egress 토큰을 보내지 않았다. git은 proxy가 407로 묻기 전에는 자격을 보내지 않는데 egress proxy는 407로 답하지 않기 때문이다. 그래서 워크스페이스 허용 주소가 git에는 열리지 않았고, 거절도 기록되지 않았다. 이제 Werft가 엔진 프로세스에 `GIT_HTTP_PROXY_AUTHMETHOD=basic`을 넣어 git이 curl·node처럼 토큰을 첫 요청에 보낸다. 운영자가 설정할 것은 없다. worker 이미지가 새 판이 된 뒤 시작한 시도부터 적용된다.
  - egress proxy의 "Egress allowed" 줄에 그 연결을 연 `workspace_id`, `session_id`, `attempt_id`, `turn_id`, `agent_id`가 실린다. 이름을 싣지 못한 줄에는 `identity_missing`이 까닭을 말한다. `no_token`은 요청에 토큰이 없었다, `not_named`는 authorizer가 그 주소에서 온 그 토큰은 아무도 가리키지 않는다고 답했다, `unanswered`는 답을 읽지 못했다는 뜻이다. authorizer 없이 도는 proxy의 줄은 그대로다.
  - 업그레이드 중 새 proxy와 옛 api가 함께 돌면 그 줄은 `identity_missing: unanswered`로 남는다. api가 새 판이 되면 이름이 실린다. 순서는 상관없다.
- **세션 이벤트가 로그와 같은 가림 규칙을 쓴다. `v0.6.12`까지는 로그가 가린 비밀 꼴(GitHub 토큰, AKIA 등)이 세션 이벤트에 그대로 남을 수 있었다**(JeongJaeSoon/werft#3196). 이 판부터 두 곳 모두 Slack 토큰, GitHub fine-grained PAT, 플랫폼 토큰, 개인 키, JWT도 가린다. 이미 남은 세션 이벤트와 로그는 다시 가리지 않는다.
  - 가린 자리는 어디서나 `[REDACTED]` 하나로 나온다. worker와 실행 백엔드 로그의 `<redacted>`를 찾는 monitor나 검색은 `[REDACTED]`로 바꾼다.
  - 로그는 이제 비밀 값 자리만 가리고 앞뒤 낱말은 남긴다. `input_tokens` 같은 숫자 칸과 `error_message` 칸도 그대로 남는다.
- **로그가 밑줄 바로 뒤에 붙은 비밀 값을 가리지 못했다. `v0.1.0`부터 `v0.6.12`까지 `E_<GitHub 토큰>`, `sk-` 키, `Bearer` 값, URL 로그인, `GITHUB_TOKEN=…`처럼 이름 앞에 밑줄이 붙은 값이 그대로 남을 수 있었다**(JeongJaeSoon/werft#3346). 이 판부터는 밑줄 뒤에 붙은 값도 `[REDACTED]`로 가린다. 영문자·숫자에 바로 붙은 값은 전처럼 낱말의 일부로 보아 가리지 않는다.
  - 값 바로 뒤에 밑줄과 글자가 이어진 AWS 액세스 키 ID(`AKIA…_다음글자`)도 같은 기간에 가려지지 않았다. 이 판부터 가려진다.
  - 가림을 넓힌 대가: 밑줄로 시작하거나 밑줄에 붙은 비밀 이름 꼴(`_이름:` 같은 꼴) 뒤의 글이 통째로 `[REDACTED]`로 가려져, 운영자가 그 로그 줄을 읽지 못할 수 있다. 비밀을 놓치는 쪽보다 더 가리는 쪽을 택했다.
  - 이미 남은 로그는 다시 가리지 않는다.
- **로그가 JSON 따옴표 키 아래의 비밀 값과 가운데 덩어리가 `eyJ`로 시작하지 않는 JWT를 가리지 못했다. `v0.6.12`까지 `{"password":"…"}`, `{"access_token":"…"}`, `{"api_key": "…"}`, `{"secret":"…"}`, `{"client_secret":"…"}` 꼴의 값과 그런 JWT가 그대로 남을 수 있었다**(JeongJaeSoon/werft#3404). 이 판부터는 비밀 이름의 JSON 키는 따옴표 안의 문자열만 `[REDACTED]`로 가리고 따옴표와 다른 키는 남긴다. `eyJ`로 시작해 점으로 나뉜 세 덩어리는 통째로 가린다.
  - 값이 문자열이 아니거나 닫는 따옴표가 없으면, 다른 `이름: 값` 꼴처럼 그 뒤 글을 통째로 가린다. 숫자 값의 `"…token": 5` 같은 줄도 뒤가 가려질 수 있다. 비밀을 놓치는 쪽보다 더 가리는 쪽을 택했다.
  - 이미 남은 로그는 다시 가리지 않는다.
- **에이전트의 관리자가 그 에이전트가 막힌 주소를 워크스페이스 admin에게 허용해 달라고 요청하고, admin이 요청을 허용하거나 돌려보낸다.**(JeongJaeSoon/werft#3283) 요청은 그 에이전트에 막힌 기록이 있는 `host:port`만 받고(포트까지 같아야 한다), 같은 주소의 열린 요청은 워크스페이스에 하나로 모인다. 허용은 주소를 더할 때와 같은 판정(자격 증명 경로, 사설 주소 확인 등)을 다시 거치고, 더한 주소·요청 닫기·receipt가 한 트랜잭션으로 남는다. 요청과 처리는 콘솔에 로그인한 세션에서만 되고 API key는 403이다. receipt `request_egress_destination`과 `decide_egress_request`가 새로 남는다.
  - 콘솔: 에이전트 상세 "막힌 주소"의 줄마다 "허용 요청" 버튼과 요청 상태, 설정 > 허용 주소의 "요청" 탭(허용, 돌려보내기, 모두 돌려보내기), 사이드바의 열린 요청 수(admin에게만).
  - 도움말과 문서에 실행 시도 하나가 막힌 주소를 50줄까지만 기록한다는 것을 적었다.

### 운영자가 할 일

- **단일 서버(compose) `scripts/test-ops.sh upgrade`의 영향 목록이, 빌드가 같고 profile digest만 다른 세션(새 worker 이미지가 checkpoint와 다른 profile digest를 계산하지만 엔진·SDK·CLI는 같은 세션)을 직전 이미지가 복원하더라도 남긴다**. 전에는 직전 이미지가 복원하면 그런 세션도 목록에서 빠졌다. 그런데 scheduler는 profile digest를 보지 않고 엔진·SDK·CLI·digest scheme 조합만으로 이미지를 고르므로, 조합이 같으면 그 세션을 새 이미지로 띄우고 복원이 실패했다. 빌드 필드도 다른 세션은 조합이 달라 직전 이미지가 복원하면 목록에서 빠진다(JeongJaeSoon/werft#3378).
  - 같은 조합으로 다시 빌드한 이미지가 profile을 다르게 해시하면, 그 이미지로 올리는 upgrade가 이제 그런 세션의 승인을 기다린다. 로그가 알려 주는 영향 목록 파일을 읽고, 그 id를 그대로 담은 파일을 `--approve-sessions`로 넘겨 다시 실행한다. 승인한 세션은 재개할 때 `INCOMPATIBLE_CHECKPOINT`가 된다.
- **reconciler가 checkpoint object store를 읽고 쓴다**(JeongJaeSoon/werft#3350). 한 세션의 checkpoint를 새 세션 자리로 복사하는 일을 reconciler가 맡는다. role마다 IAM을 따로 주는 설치는 reconciler에 읽기, 복사, hold 걸기 권한(객체의 `s3:GetObject`, `s3:GetObjectVersion`, `s3:PutObject`, `s3:PutObjectLegalHold`와 bucket의 `s3:ListBucket`)을 더해야 한다. 삭제나 hold 풀기 권한은 필요 없다.
  - Helm: reconciler가 자기 ServiceAccount(`<release>-reconciler`)로 돈다. `secrets.objectStoreKeys: false`(IRSA)인 설치는 `serviceAccounts.reconciler.annotations`에 위 권한의 role을 붙인다. `objectStoreKeys: true`인 설치는 할 일이 없다(같은 Secret의 키를 받는다).
  - Compose: `infra/compose.core.yml`의 reconciler가 `AWS_REGION`, `S3_BUCKET`, `CHECKPOINT_OBJECT_PROTECTION`을 받는다. 자기 compose 파일로 api에 object store 주소와 키를 넘기는 설치는 같은 값을 reconciler에도 넘긴다.
  - 권한이나 설정이 없으면 reconciler의 다른 일은 그대로 돌고, 복사만 `Session fork copy skipped` 또는 `Session fork copy interrupted` 경고를 남기며 기다린다.
- **세션을 새로 시작할 수 있다. 앞 대화만 버리고 같은 세션과 작업 파일을 이어 간다**(JeongJaeSoon/werft#3387). 웹 세션 화면의 새로 시작 버튼과 `POST /v1/sessions/{id}/restart`가 생겼다. api를 먼저 올리고 worker 이미지를 그 뒤에 올린다.
  - 새로 시작한 세션은 이 판의 worker만 잡는다. 옛 worker 이미지는 작업 공간 volume이 사라졌을 때 커밋하지 않은 파일을 되살리지 못하므로, 그 세션을 건너뛴다. api만 올린 동안 새로 시작한 세션은 새 worker 이미지가 뜰 때까지 기다리고, 실패로 세지 않는다.
  - migration 하나가 `sessions`에 null 허용 열 둘을 더한다. 행을 다시 쓰지 않고, 잠금을 30초 넘게 기다리면 멈췄다가 다시 돈다. 옛 판은 두 열을 읽지도 쓰지도 않으므로 api를 되돌릴 수 있다. 다만 되돌린 판은 되돌리기 전에 청한 새로 시작을 적용하지 않고, 이미 새로 시작한 세션의 volume이 사라졌을 때 파일을 되살리지 않는다.
- **turn trace에 `werft.worker_launch` span이 생긴다**(JeongJaeSoon/werft#3235). DB가 본 자리 잡기부터 claim까지가, 그 worker가 맡은 첫 turn의 `werft.turn` 아래 막대로 보인다. 새 env와 설정은 없다. 수집기에서 span 이름으로 거르는 규칙이 있으면 이 이름을 더한다.
  - 양 끝 모두 DB 시계로 찍으므로 control-host와 worker 호스트의 시계가 어긋나도 막대 길이는 틀리지 않는다. claim 응답이 worker에 돌아가는 왕복은 막대에 들어가지 않는다.
  - claim 시각을 DB에서 받지 못한 attempt(응답을 잃고 다시 보낸 claim 포함)는 막대를 만들지 않는다.
  - worker 자리를 잡은 행의 시각(`worker_launches.created_at`)도 이제 DB 시계로 찍힌다. 세션 상세의 turn 시간 나눔이 같은 시계끼리 비교하게 된다.
  - 앞선 api나 앞선 worker와 섞여 돌면 이 span만 생기지 않는다. 다른 동작은 같다.
- **오류 코드 `PERMISSION_WAIT_ABOVE_LIMIT`를 API 문서와 생성 클라이언트(`@werft-ai/client`)의 코드 목록에서 뺀다. 서버는 이 코드를 낸 적이 없다.**(JeongJaeSoon/werft#3241) `POST /v1/sessions`의 `permission_wait`가 설치 값보다 길면 400이 아니라 설치 값으로 받는다(지금도 그렇다). 문서의 "더 길면 400" 설명도 이에 맞게 고쳤다. 이 코드 이름을 비교하는 스크립트가 있으면 그 갈래를 지운다.
- **`RELEASE_SPEC_UNAVAILABLE` 안내에 마지막 단계를 더한다.**(JeongJaeSoon/werft#3241) 쓸 수 있는 연결과 모델로 다시 릴리스한 뒤 그 release를 활성화하라고 말한다(한국어·영어·일본어).
- **`werft.turn` 막대가 입력이 줄에 들어간 순간부터 그려진다**(JeongJaeSoon/werft#3323). 그래서 "turn 걸린 시간"(`werft.turn` span 길이) 값이 줄에서 기다린 만큼 커진다. turn 길이로 저장해 둔 검색·대시보드·경보가 있으면 기준을 다시 본다. 새 env와 설정은 없다.
  - 기다린 시간은 `werft.turn.queue_wait_ms`(밀리초) 속성에 실린다. 일한 시간만 보려면 turn 길이에서 이 값을 뺀다.
  - 막대 시작은 DB 시계, 끝은 worker 호스트 시계다. 두 시계가 어긋나면 막대 길이가 그만큼 틀린다. `werft.turn.queue_wait_ms`는 두 끝이 모두 DB 시계라 어긋나지 않는다.
  - 다른 worker에 다시 건네진 turn과 앞선 api와 섞여 도는 동안의 turn은 보낸 시각을 몰라 지금처럼 worker가 시작한 때부터 그려지고, 이 속성이 없다.
- **slack 역할도 수집기로 trace를 보낸다**(JeongJaeSoon/werft#3330). 켜는 조건은 api와 같다(`OTEL_TRACES_EXPORTER=otlp`). 서비스 이름은 `werft-slack`이고, 새 env와 새 설정은 없다.
  - release의 compose 파일과 chart는 api의 수집기 쪽 키와 테넌트 키를 같은 값으로 slack에도 넘긴다(chart는 `api.extraEnv`에서). 넘기는 키는 `OTEL_TRACES_EXPORTER`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_TRACES_HEADERS`, `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG`, `TRACE_TENANT_HEADER`, `TRACE_TENANT_HEADERS_FILE`, `TRACE_INSTALL_TENANT`이다. 자기 Compose 파일로 slack을 띄우면 slack `environment`에 이 키들을 api와 같은 값으로 더한다. `OTEL_SERVICE_NAME`, `TRACE_INGEST_URL`, `TRACE_CONTENT_*`는 api만 읽는다.
  - `TRACE_TENANT_HEADERS_FILE`을 쓰면 그 파일을 slack 컨테이너에도 같은 경로로 마운트한다. 파일이 없거나 mode 600이 아니면 api가 기동하지 않는 것처럼 slack의 pass도 매번 실패하고, 실패가 이어지면 slack 역할이 끝난다. 다른 수집기 쪽 값이 틀려도 같다.
  - 수집기가 느리거나 닿지 않으면 pass 끝에서 2초까지만 기다린다. 그 pass의 span은 잃고, Slack 일은 그대로 돈다.
  - **망을 막은 설치는 slack → 수집기 길을 연다.** chart의 slack NetworkPolicy는 DNS, 443, DB 포트만 연다. 수집기가 다른 포트(예: 4318)에 있으면 그 길을 운영자의 NetworkPolicy로 더한다.
  - Slack 이벤트 하나를 처리하면 `werft.slack_event`, outbox 글 하나를 보내면 `werft.slack_delivery` span이 새 trace의 root로 생긴다(kind CONSUMER). `werft.slack_event`는 그 이벤트를 받은 API 요청 span을 link하고, 표본에 든 경우 그 이벤트로 생긴 turn은 앞으로 `werft.slack_event`를 link한다(지금까지는 API 요청 span). 속성은 워크스페이스·에이전트·세션 id와 처리 결과뿐이고, 글이나 토큰은 싣지 않는다.
  - 채널 권한 확인, 세션 자리 확인, 채널 멤버 읽기에서 부르는 Slack API는 그 아래 CLIENT span이 된다. outbox 글을 보내는 Slack 호출(chat.postMessage 등)과 이벤트 처리 안의 다른 Slack 호출에는 아직 CLIENT span이 없다. 바깥으로 `traceparent` 헤더를 보내지 않는다.
- **Slack에서 시작한 작업의 turn trace가 그 Slack 이벤트를 받은 API 요청 trace를 link로 가리킨다**(JeongJaeSoon/werft#3240). 묶인 스레드의 글, 멘션이 연 작업(spawn_task), 멘션이 기존 작업으로 보낸 글(route_to_task)이 모두 해당된다. 수집기의 `werft.turn` span에 `POST /v1/slack/events/:agent_id` span으로 가는 link가 하나 더 보인다. migration `0501`이 `slack_inbound_events`와 `conversation_turns`에 빈 열 하나씩을 더한다(표를 다시 쓰지 않는다). 새 env와 새 설정은 없다. migration 전에 받은 이벤트와 옛 image가 받은 이벤트는 지금처럼 link 없이 돈다. 옛 image로 되돌려도 된다. 옛 image는 두 열을 읽지도 쓰지도 않는다.
- **`v0.1.0`~`v0.6.12`를 운영한 설치는 그 기간의 worker·egress-proxy·API 로그를 점검한다**(JeongJaeSoon/werft#3346). 밑줄 뒤에 붙은 토큰이나 `…_token=`·`…_secret=` 값이 남았는지 보고, 남았으면 그 자격을 교체한다.
- **turn trace에 `werft.queue_wait` span이 생긴다**(JeongJaeSoon/werft#3229). 입력이 줄에 들어간 때부터 worker에 처음 건네진 때까지의 기다림이 `werft.turn` 아래 막대로 보인다. 두 시각 모두 DB 시계다. 새 env와 설정은 없다. 수집기에서 span 이름으로 거르는 규칙이 있으면 이 이름을 더한다.
  - 같은 turn이 다른 worker에 다시 건네지면 그 worker는 이 span을 만들지 않는다. 처음 건네진 때의 막대가 같은 trace에 이미 있다.
  - 앞선 api나 앞선 worker와 섞여 돌면 이 span만 생기지 않는다. 다른 동작은 같다.
- **API가 GitHub, Slack Web API, OIDC 공급자로 보내는 요청에 CLIENT span이 생긴다**(JeongJaeSoon/werft#3238). 요청을 부른 API 요청의 span 아래에 `GET`, `POST` 같은 HTTP 메서드 이름으로 보인다. API 요청 밖에서 도는 일(배경 루프)의 호출에는 span이 생기지 않는다. 새 env와 설정은 없다.
  - 속성은 `http.request.method`, `server.address`, 기본이 아닌 `server.port`, `werft.http.path_shape`, `http.response.status_code`, 실패 때 `error.type`뿐이다. query, 헤더, 본문, 토큰은 싣지 않는다.
  - `werft.http.path_shape`는 경로에서 숫자·대문자가 섞였거나, 40자를 넘거나, 16진 꼴이거나, 비밀 꼴인 조각을 `{}`로 바꾼 것이다. 소문자 낱말인 owner·repo 이름은 그대로 남는다. Slack 호스트의 `/api/<메서드>`는 메서드 이름이 남는다.
  - 바깥 쪽으로 `traceparent` 헤더를 보내지 않는다.
- **API·scheduler·reconciler·slack·egress-proxy 로그의 `session_id`, `turn_id`, `attempt_id`, `workspace_id`, `request_id`가 `fields` 아래에서 줄의 맨 위로 올라온다.** worker 줄은 이미 그 자리였으므로, 이제 한 세션의 줄은 어느 프로그램이든 `session_id` 하나로 모인다. `turn_id`는 늘 글자로 찍힌다. 새 env와 설정은 없다(JeongJaeSoon/werft#3344).
  - 고칠 검색: Datadog에서 `@fields.session_id`, `@fields.turn_id`, `@fields.attempt_id`, `@fields.workspace_id`, `@fields.request_id`로 저장한 검색·monitor·대시보드는 앞의 `fields.`를 빼고 `@session_id` 꼴로 고친다. 저장소의 `infra/datadog/definitions/log-facets.json`은 이 판에서 함께 고쳤다.
  - 오류로 넘긴 Error는 이제 줄 맨 위 `error`에 `kind`, `message`, `code`로 찍힌다(`LOG_LEVEL=debug`일 때만 `stack`). 지금까지 API 쪽 줄에서는 `fields.error`에 `code`만 남고 종류와 문장이 빠졌다. 값은 다른 칸과 같은 규칙으로 가려진다. 글자로 넘긴 오류는 지금처럼 `fields.error`에 남는다.
- **worker 줄의 상세 값이 이 판부터 `fields.*` 아래에 있어, `werft.checkpoint.*` 로그 metric 10개가 처음으로 값을 받고 checkpoint monitor가 처음 울릴 수 있다**(JeongJaeSoon/werft#3264). 저장소의 Datadog 정의(`log-metrics.json`)는 원래 `@fields.duration_ms` 같은 경로를 읽었지만, 지난 판까지 worker 줄은 그 값을 맨 위에 찍어 이 metric들이 비어 있었다. "checkpoint capture p95 > 20초" 같은 monitor의 임계는 문서가 첫 7일 조정용 초기값이라고 적은 값이다. 올린 뒤 처음 며칠은 울림을 보고 임계를 고친다.
- **egress authorizer listener의 보고 경로 넷(`/component-addresses`, `/egress-denials`, `/egress-forward`, `/package-holds`)과 telemetry ingest listener가 거절할 때, 본문을 `/v1`과 같은 오류 꼴(`{ "error": { "code", "message", "retryable", "request_id", "details" } }`)로 낸다**(JeongJaeSoon/werft#3221). 상태 번호는 바뀌지 않는다. 목록에 없던 코드는 목록에 있는 코드로 바뀐다. `VALIDATION_ERROR`, 405, 415는 `BAD_REQUEST`, `STORAGE_UNAVAILABLE`은 `BACKEND_UNAVAILABLE`, 408은 `REQUEST_TIMEOUT`, 주소 보고의 409는 `ALREADY_EXISTS`, ingest의 409는 `REQUEST_STALE`이 된다. 이 본문을 읽던 스크립트가 있으면 새 꼴로 고친다. egress proxy와 worker는 상태 번호만 읽으므로 섞여 돌아도 된다.
  - 거절마다 로그 줄이 하나 더 남는다. 4xx는 info `Listener request refused`, 5xx는 warn `Listener request failed`다. 줄에는 응답과 같은 `request_id`와 상태, 코드만 있다.
  - egress proxy는 authorizer 거절을 지금 꼴과 `/v1` 꼴 모두 읽는다. authorizer 응답 꼴은 이 릴리스에서 바뀌지 않는다.
- **GitHub가 거절해 다시 해도 낫지 않는 경우, 세 곳이 이제 503 `BACKEND_UNAVAILABLE`을 `retryable: false`로, `Retry-After` 없이 낸다**(JeongJaeSoon/werft#3237). 세 곳은 에이전트 지침의 GitHub 머리 읽기, GitHub App 등록, GitHub Packages 토큰 확인이다. API를 직접 부르는 스크립트는 이 응답을 다시 보내지 말고 설정을 고친다. 되돌리면 옛 값(5초 뒤 다시 시도)으로 돌아간다.
  - `details.reason_code`가 원인을 말한다. `github_refused`는 GitHub가 요청을 거절해 다시 해도 낫지 않는 경우다. 401, rate limit 신호가 없는 403, 그 밖의 4xx(3xx와 404는 빼고)가 여기에 든다. GitHub App의 키와 권한, 저장소 상태, GitHub의 IP allow list 등을 본다. `github_api_base`는 404, 리다이렉트, 또는 이 서버가 보낼 수 없는 API 주소다. 설치의 GitHub API 주소와 그 대상에 대한 접근 권한을 본다. GitHub는 권한이 없는 대상에도 404로 답한다.
  - GitHub rate limit은 지금처럼 다시 보낼 수 있다. rate limit으로 읽는 것은 429, primary 한도를 다 쓴 403(`x-ratelimit-remaining: 0`), `retry-after`가 있는 403(secondary 한도)이다. `Retry-After`는 이제 GitHub가 알린 시각(reset과 `retry-after` 가운데 늦은 쪽)까지다. GitHub가 시각을 알리지 않으면, 응답 헤더를 읽는 지침 머리 읽기와 Packages 토큰 확인은 60초를 쓰고, GitHub App 등록에서 시각 없이 온 429는 5초를 쓴다. GitHub에 닿지 못했거나 5xx이거나 시간이 지난 경우도 지금처럼 5초 뒤 다시 보낼 수 있다.
  - GitHub Packages 토큰 확인에서 GitHub rate limit의 403(secondary 한도 포함)은 이제 400 `token_invalid`가 아니라 다시 보낼 수 있는 503이다.
  - 웹 콘솔의 GitHub App 등록 화면과 에이전트 Slack 탭은 `github_refused`와 `github_api_base`에 고칠 곳을 말하는 글을 보인다. `github_refused` 글은 GitHub가 요청을 거절했고(권한, 저장소 상태 등) 다시 해도 낫지 않는다고 말한다.
- **웹 콘솔의 오류 문구가 코드마다 한 벌로 바뀐다. 콘솔 화면의 오류 글을 찾는 e2e 시험, 모니터, 운영 문서가 있으면 새 글로 바꾼다**(JeongJaeSoon/werft#3232). 지금까지는 같은 오류 코드라도 화면에 따라 글이 달랐고, 웹 표에 없는 66개 코드는 "처리하지 못했습니다 — 잠시 뒤 다시 시도하세요."로 나왔다. 이 판부터는 모든 코드가 오류 안내 표(`packages/react/src/components/feedback/error-guidance.ts`)의 글로 나온다. 되돌리면 옛 글로 돌아간다.
  - 화면이 따로 정한 글이 없으면 401은 "로그인이 만료됐습니다 — 다시 로그인하세요.", 429는 "요청이 몰렸습니다 — 잠시 뒤 다시 시도하세요."로 나온다. 로그인 폼의 401·429는 지금처럼 "이메일 또는 비밀번호가 맞지 않습니다.", "시도가 너무 많습니다 — 잠시 뒤 다시 시도하세요."를 쓴다. 초대 수락의 비밀번호 폼, 로그인 공급자에서 돌아오는 화면, 워크스페이스 MCP 연결에서 돌아오는 화면도 401에 그 화면의 글을 쓴다.
  - 영어와 일본어 글은 한국어가 같던 코드도 안내 표의 글로 바뀐다.
- **API가 서비스의 거절을 어느 route에서 나왔든 그 코드의 상태로 답한다. 감싸지 않은 거절도 더는 `500 INTERNAL_ERROR`가 되지 않는다**(JeongJaeSoon/werft#3342). 할 일은 없고 되돌릴 수 있다.
  - 전에는 route가 서비스 거절을 응답으로 바꾸지 않으면 `500 INTERNAL_ERROR`가 나가고, 로그에 `Unhandled API request error`가 남았다. 이제는 그 코드의 상태와 본문(예: `404 NOT_FOUND`)으로 답하고, 그 로그는 남지 않는다. 잘못된 cursor도 같아서 `400 BAD_REQUEST`로 답한다.
  - 이 판의 route 가운데 그렇게 새는 곳은 찾지 못했다. 앞으로 새는 곳이 생겨도 `500`이 나가지 않게 막아 두는 변경이다.
- **이 gateway가 MCP route를 다루지 않거나(내장 `werft` 서버에 grant 키가 없을 때 포함) 워크스페이스의 judge에 닿을 수 없으면, egress proxy는 이제 worker에 다시 하라는 말과 `Retry-After` 없이 503으로 답하고, "Egress authorizer unreachable"을 남기지 않는다**(JeongJaeSoon/werft#3239). 지금까지는 authorizer 불통으로 적고 worker에 "retry in a few seconds"라고 했다. "Egress authorizer unreachable" 수로 authorizer 장애를 보는 경보가 있으면, 이 두 경우는 더 이상 거기에 세지 않는다. 원인은 authorizer 로그 "Egress authorization refused"의 `reason_code`(`mcp_route_unserved`, `judge_unavailable`)에서 본다.
  - authorizer는 이 503 본문에 `retryable: false`와 `details.reason_code`를 싣는다. proxy는 이 둘이 함께 있는 503만 영구 거절로 읽는다. gateway가 재시도 불가로 내면서 reason code를 붙인 다른 503도 같은 길을 탄다. 다른 503, 연결 실패, 시간 초과는 지금처럼 authorizer 불통이다.
  - 업그레이드 중 옛 proxy와 새 authorizer, 또는 새 proxy와 옛 authorizer가 함께 돌면 지금처럼 authorizer 불통으로 답한다. 둘 다 새 판이 되면 새 답이 나온다. 순서는 상관없다.
- **`BACKEND_UNAVAILABLE`(503) 가운데 기다리면 풀리는 다섯 경우가 이제 `retryable: true`와 `Retry-After`를 함께 낸다. SDK는 이 응답을 `Retry-After`만큼 기다렸다가 다시 보낸다(기본 `maxRetries` 2번)**(JeongJaeSoon/werft#3233). API를 직접 부르는 스크립트가 `retryable`을 보고 다시 보내면, 이 다섯 경우에도 다시 보낸다. 되돌리면 옛 값(`false`)으로 돌아간다.
  - 웹 콘솔은 이 응답을 다시 보내지 않고 화면에 `BACKEND_UNAVAILABLE` 안내 문구를 보인다. 전에는 웹이 읽기(GET)에서 이 503을 300 ms, 1초, 2초 뒤에 세 번 더 보냈다(예: 에이전트 지침의 GitHub 머리 읽기). 이제는 한 번에 멈춘다.
  - `Retry-After` 5초: 에이전트 지침의 GitHub 머리 읽기 실패, GitHub App을 키로 등록할 때 GitHub에 닿지 못함, GitHub Packages 토큰을 GitHub에 묻지 못함, 연결의 자격 증명을 이 서버가 아직 읽지 못함.
  - `Retry-After` 1초: 워크스페이스 MCP 서버를 부를 때 이 설치의 주소가 아직 정해지지 않음.
  - 설정이 꺼져 있어 기다려도 풀리지 않는 경우(`PLATFORM_SECRET_KEY` 없음, `CONSOLE_ORIGIN` 없음 등)는 지금처럼 `retryable: false`다.
- **API가 처리하지 못한 오류(500)를 남기는 "Unhandled API request error" 로그 줄에 가린 오류 글이 `error.kind`와 `error.message`로 새로 붙는다.** 지금 쓰는 `error_name`은 그대로라 저장한 검색은 바뀌지 않고, 응답 본문과 상태도 그대로다. 비밀 꼴 값은 다른 로그와 같은 규칙으로 가려진다. (JeongJaeSoon/werft#3404)
- **`v0.6.12`까지를 운영한 설치는 worker·egress-proxy·API 로그에 JSON 키 아래의 비밀 값이나 JWT가 남았는지 본다**(JeongJaeSoon/werft#3404). 남았으면 그 자격을 교체한다.
- **사설망 연결에서 단가표에 없는 모델의 호출을 거절하지 않고 0원으로 센다. 단가표에 있는 모델은 어느 연결에서든 그 단가로 센다**(JeongJaeSoon/werft#3207). 사설망 연결은 등록할 때 사설 주소로 판정된 연결이고, 판정이 적히지 않은 옛 연결은 endpoint host가 `billing: none`을 받는 host 규칙에 드는지로 본다. 요청 이름과 답 이름 가운데 하나라도 단가표에 있으면 그 단가로, 둘 다 있으면 비싼 쪽으로 센다. 그래서 사설 중계가 유료 모델을 별칭으로 불러도 0원이 되지 않는다. 공개 주소 연결의 단가 모르는 모델은 전처럼 호출 전에 거절한다. migration과 API 변경은 없다.
  - 사설망의 `per_token` 연결(또는 `billing`을 적지 않은 연결)에서 단가표에 없는 모델은 올린 뒤부터 거절 대신 0원으로 불리고, 세션 비용 한도에 걸리지 않는다(토큰 한도는 그대로 걸린다). 그 모델이 실제로는 유료 upstream을 대리한다면 새 id로 공개 주소 연결을 만들거나, 세션 토큰 한도를 정해 둔다.
  - `billing: none` 연결은 그대로 모든 호출이 0원이다.
  - 올리는 동안 옛 api가 정산한 사설망 호출은 옛 규칙대로 단가 미상으로 표시될 수 있다. 새 api는 사설망 세션에서 그 표시로 다음 호출을 거절하지 않는다. 앞선 api로 되돌리면 사설망의 단가 모르는 모델은 다시 거절된다.
- **admin이 연결의 모델마다 과금(`per_token`·`none`)을 정한다**(JeongJaeSoon/werft#3244, `POST /v1/installation/settings/connections/{id}/model-billing`, 설정 문서의 `connections.<id>.model_billing`). migration 0503이 `provider_connections.billing_overrides`와 `provider_exchanges.unmetered` 열을 더한다(행을 다시 쓰지 않는다). api를 web보다 먼저 올린다. 그 사이 옛 web은 새 감사 항목 `set_connection_model_billing`을 이름 그대로 보인다.
  - `none`은 사설망 연결에서만 받고, `per_token`은 단가표가 아는 모델에만 받는다. 그래서 사설망 `per_token` 연결에서 단가표에 없는 모델이 0원인 것(위 항목)은 모델별 과금으로도 바꿀 수 없다. 그 모델을 과금하려면 새 id로 공개 주소 연결을 만든다.
  - 옛 연결 정의의 `billing: none`은 운영자가 정한 값(`admin_carried`)으로 읽혀 지금처럼 모든 모델이 0원이다. 그 가운데 단가표가 아는 모델을 과금하려면 그 모델만 `per_token`으로 정한다. `per_token` 정의는 옮기지 않고 단가표대로 판정한다.
  - 단가표가 아는 모델이 0원이 되는 쓰기는 답에 `warning: "paid_model_zeroed"`와 `zeroed_models`를 싣고 영수증에 남긴다. 가져오기 dry-run에서 이 경고를 보고 의도한 것인지 확인한다.
  - 바꾼 값은 다음 호출부터 닿는다. 이미 열린 호출은 연 때의 값으로 정산하고, 세션의 비용 한도 대상과 usage 표시는 세션을 만들 때의 값을 쓴다.
  - 모든 api replica가 새 판이 된 뒤에 모델별 과금을 정한다. 옛 api replica는 이 설정을 읽지 않고 연결 정의대로 센다. 앞선 api로 되돌리면 저장된 설정은 남지만 쓰이지 않고 연결 정의대로 센다.
- **웹 콘솔의 모델 연결에서 연결 메뉴 "모델별 비용"으로 모델마다 과금을 바꾸고, 사용량 화면과 세션 상세가 "관리자가 0원으로 바꿈" 호출을 따로 보인다. 연결 추가 대화상자에는 "비용 집계" 칸이 없다**(JeongJaeSoon/werft#3275). 웹만 바뀌고 migration과 API 변경은 없다. 위 항목처럼 api를 web보다 먼저 올린다.
  - 새 web이 옛 api를 만나면 모델별 비용 메뉴와 사용량의 0원 구역이 나오지 않고, 연결 줄은 전처럼 연결의 비용 집계를 보인다. 그동안 웹에서 만든 연결은 `billing`을 보내지 않아 옛 api의 기본값인 `per_token`이 된다. 그 사이 `billing: none` 연결이 필요하면 설정 문서로 가져온다.
  - 사용량 탭은 이 구역을 위해 `GET /v1/usage/summary`를 한 번 더 부른다. 다른 숫자와 따로 그려지고, 읽지 못하면 그 자리에서 다시 시도한다.
- **과금 없음 세션이 토큰 1,000만마다 일시 정지하면 Slack 스레드와 웹 대화에 한 줄로 알린다. 그 스레드에서 사람의 멘션은 세션을 깨우고, 봇의 멘션은 받아 두기만 한다. 세션 비용·토큰 한도 위라서 깨우지 못한 사람의 멘션에는 그 까닭을 그 멈춤에 한 번 알린다**(JeongJaeSoon/werft#3243). `POST /v1/sessions/{id}/messages`의 응답에 선택 칸 `held_by: "session_limit"`이 생긴다(요청은 그대로다). migration과 새 error code는 없다.
  - 올리는 동안 옛 판이 받은 멘션은 응답에 `held_by`가 없어 까닭 줄이 가지 않는다. 그 사람은 멈춤 줄만 본다. 앞선 판으로 되돌려도 응답의 칸이 빠질 뿐이다.
  - API key로만 쓰는 세션은 key의 메시지로 풀리지 않는다. resume API(`POST /v1/sessions/{id}/resume`)로 푼다.
- **scheduler pass가 자리를 잡은 세션의 start를 한꺼번에 4개까지 내보낸다. 느린 start 하나가 줄 뒤의 세션을 붙잡지 않는다**(JeongJaeSoon/werft#3230). scheduler의 DB 풀이 4에서 6으로 늘어, 늘 열려 있을 수 있는 연결이 Helm 기본값에서 55(앞선 53), Compose에서 41(앞선 39), 모두 켠 설치의 최악 합이 97(앞선 95)이 된다. `max_connections`를 120 이상으로 둔 설치는 할 일이 없다. 100 그대로 모두 켠 설치는 올리기 전에 120 이상으로 올린다. migration은 없고, 앞선 판으로 되돌리면 scheduler는 다시 start를 하나씩 내보낸다.
  - `EXECUTION_NETWORK_LIMIT`를 준 local-docker 설치는 그 수를 지금처럼 넘지 않는다. 방을 보고 network를 만드는 구간만 한 번에 하나씩 지나간다.
- **사용자 변수 기능을 지웠다**(JeongJaeSoon/werft#3204, JeongJaeSoon/werft#3216). `/v1/workspace/variables`와 `/v1/agents/{id}/variables` 아래의 일곱 길 가운데 다섯(목록 둘(GET), 만들기와 고치기를 겸하는 PUT 둘, 접근 부여(grants PUT) 하나)은 `410 ENDPOINT_RETIRED`를 답한다. 변수 하나를 지우는 `DELETE` 두 길은 값을 지우고 receipt를 남기는 지금 동작 그대로 둔다(지우기만 남음, 새어 나간 값 정리용). 카드의 `capabilities.env`는 받지만 쓰지 않는다. 이 릴리스부터는 새 세션도, 이미 열린 세션도 변수 없이 시작한다. 열린 세션이 앞선 릴리스에서 시작 때 복사해 둔 값은 엔진에 건네지 않는다. 그 값은 DB에 남아 있다가 세션이 닫힐 때 지워진다. 변수 때문에 세션이 거절되거나 실패하는 일은 없다. 등록해 둔 변수 값은 이 릴리스 두 개 뒤에 DB에서 지워진다. 값이 필요하면 올리기 전에 옮겨 적어 둔다.
  - 올리는 순서는 상관없다. api가 먼저 오르면 앞선 worker도 변수 없이 세션을 잡는다. worker가 먼저 올라도 열린 세션은 기다리지 않고 값 없이 시작한다. 앞선 api가 보낸 값을 새 worker는 읽지 않고 버리며 로그에도 적지 않는다.
  - 이 릴리스에는 migration이 없다. 앞선 릴리스로 되돌리면 등록해 둔 변수가 다시 쓰인다. 다만 이 릴리스 동안 만든 세션에는 변수 복사본이 없다.
  - Kubernetes 설치의 `upgrade-check`는 등록된 변수 수와, 값을 복사해 둔 열린 세션 수를 결과 줄의 `userVariables`에 적는다. 알림일 뿐이고 판정은 바뀌지 않는다. 이름과 값은 적지 않는다.
  - 생성 클라이언트(`@werft-ai/client`)에서 변수 타입과 호출이 사라진다. 변수 길만 답하던 오류 코드 여덟(`VARIABLE_NAME_INVALID`, `VARIABLE_NAME_RESERVED`, `VARIABLE_VALUE_INVALID`, `VARIABLE_VALUE_TOO_LARGE`, `VARIABLE_QUOTA_EXCEEDED`, `SECRET_ACK_REQUIRED`, `SECRET_GRANT_ALL_FORBIDDEN`, `SECRET_ENV_UNSUPPORTED`)도 없어진다.
- **조정 루프와 worker의 주기·기한·한 번에 잡는 수 29개를 코드 값으로 고정하고 env로 읽지 않는다**(JeongJaeSoon/werft#3201). 고정 값은 지금까지의 기본값과 같다. 이 이름을 env에 남겨 두면 api·scheduler·reconciler·slack·worker가 기동 때 `Ignored removed settings: …` 경고 한 줄에 이름만 적고(값은 적지 않는다) 값은 무시한 채 뜬다. 기동을 거부하지는 않는다. 기본값이 아닌 값을 주고 있었다면 올린 뒤에는 고정 값으로 돈다.
  - 사라지는 env: `SCHEDULER_INTERVAL_SEC`, `SCHEDULER_PASS_TIMEOUT_SEC`, `SCHEDULER_MAX_CONSECUTIVE_FAILURES`, `SCHEDULER_HEALTH_STALE_SEC`, `RECONCILER_INTERVAL_SEC`, `RECONCILER_PASS_TIMEOUT_SEC`, `RECONCILER_MAX_CONSECUTIVE_FAILURES`, `RECONCILER_HEALTH_STALE_SEC`, `RECONCILER_BATCH_SIZE`, `SLACK_ROLE_INTERVAL_SEC`, `SLACK_ROLE_PASS_TIMEOUT_SEC`, `SLACK_ROLE_MAX_CONSECUTIVE_FAILURES`, `SLACK_ROLE_HEALTH_STALE_SEC`, `SLACK_ROLE_BATCH_SIZE`, `SLACK_ROLE_LEASE_SEC`, `EXECUTION_DOCKER_STOP_TIMEOUT_SEC`, `EXECUTION_DOCKER_REQUEST_TIMEOUT_SEC`, `TRACE_FENCED_GRACE_SEC`, `WORKER_ANSWER_POLL_SEC`, `WORKER_ATTACH_FETCH_MAX_MB`, `WORKER_ATTACH_FETCH_TIMEOUT_SEC`, `WORKER_CLAIM_TIMEOUT_SEC`, `WORKER_DRAIN_TIMEOUT_SEC`, `WORKER_HEARTBEAT_INTERVAL_SEC`, `WORKER_LEASE_SAFETY_MARGIN_SEC`, `WORKER_NEXT_INPUT_RETRY_SEC`, `WORKER_NEXT_INPUT_WAIT_SEC`, `WORKER_REQUEST_TIMEOUT_SEC`, `WORKER_STARTUP_TIMEOUT_SEC`.
  - Compose의 `maintenance` 서비스는 `MAINTENANCE_INTERVAL_SEC`도 읽지 않고 주 1회(604800초)로 돈다. 셸이 읽던 값이라 이 이름에는 경고가 나오지 않는다.
  - 올리기 전이나 뒤에 env 파일과 Helm `extraEnv`에서 위 이름을 지운다. 지우지 않아도 동작은 같고 경고만 남는다.
  - Helm values에서 사라지는 키: `scheduler.intervalSec`, `scheduler.passTimeoutSec`, `scheduler.maxConsecutiveFailures`, `scheduler.healthStaleSec`, `reconciler.intervalSec`, `reconciler.passTimeoutSec`, `reconciler.maxConsecutiveFailures`, `reconciler.healthStaleSec`, `reconciler.batchSize`, `slack.intervalSec`, `slack.passTimeoutSec`, `slack.maxConsecutiveFailures`, `slack.healthStaleSec`, `slack.batchSize`, `slack.leaseSec`. 자기 values 파일에 남겨 두면 chart가 읽지 않는다. scheduler·reconciler·slack의 startup probe 실패 허용 횟수는 고정 값에서 낸 22·10·10이다.
  - 앞선 버전으로 되돌리면 env와 values에 이름이 없으므로 같은 기본값으로 돈다.
- **worker가 세션 turn의 도구 호출 수를 세지 않는다. 500번째를 넘는 호출에서 turn을 `failed(tool_call_limit)`로 끊던 일이 없어지고, `WORKER_MAX_TURN_TOOL_CALLS`와 Helm `worker.maxTurnToolCalls`는 읽지 않는다.**(JeongJaeSoon/werft#3227) 긴 turn은 turn 시간이 지나면 다음 도구 앞에서 멈춰 이어 가고, 출력 없이 멈춘 turn은 `turn_stall_after_sec`이 끝내며, 돈은 `session_cost_limit_usd`가 막는다. migration은 없다.
  - Compose: `infra/compose.core.yml`이 이 이름을 더는 scheduler에 넘기지 않는다. 설치의 env 파일에 남은 줄은 scheduler에 닿지 않고 경고도 나오지 않으니, 그 줄은 지우기만 한다. 자기 override 파일의 scheduler `environment`에 직접 넣어 두었다면 그 줄도 지운다. 남겨 두면 scheduler가 시작할 때 `Ignored removed settings: WORKER_MAX_TURN_TOOL_CALLS` 한 줄(값 없이)을 남기고 무시한다.
  - Kubernetes: values의 `worker.maxTurnToolCalls`는 chart가 읽지 않으니 지운다. 남겨도 렌더에 영향이 없고 경고도 없다. `scheduler.extraEnv`에 이 이름을 넣어 두었다면 지운다. 남겨 두면 위와 같은 경고 한 줄을 남기고 무시한다.
  - 어느 방식이든 범위 밖 값도 이제 시작을 막지 않는다.
  - 올리는 동안 앞선 worker image로 이미 떠 있는 worker는 뜰 때 받은 값(기본 500)으로 계속 센다. 새로 뜨는 worker부터 세지 않는다.
  - 앞선 판으로 되돌려도 된다. 되돌린 scheduler는 값이 없으면 기본 500으로 다시 센다. 앞서 끊긴 turn은 어느 판에서나 `tool_call_limit`으로 읽고 보인다.
- **api가 `CONVERSATION_TURN_DISPATCH`를 읽지 않는다.**(JeongJaeSoon/werft#3310) env 파일과 Helm `extraEnv`에서 지운다. 남겨도 동작은 같고, api가 기동 때 `Ignored removed settings: CONVERSATION_TURN_DISPATCH` 한 줄(값 없이)을 남기고 무시한다. 바뀐 점 하나: 예전에는 `true`·`false`·`1`·`0` 밖의 값이면 기동을 거부했는데, 이제는 어떤 값이든 무시하고 뜬다. migration은 없다.
- **운영 설치(`INSTALLATION_PROFILE`이 `production`이거나 비어 있음)는 시험 스택 전용 설정 넷 가운데 하나라도 값이 있으면 시작하지 않는다**(JeongJaeSoon/werft#3255). 넷은 `MOCK_SLACK_API_URL`·`MOCK_SLACK_OIDC_ISSUER`·`MOCK_GITHUB_API_URL`(api, slack은 `MOCK_SLACK_API_URL`)과 `EXECUTION_TEST_SHARED_NETWORK`(scheduler)다. 오류 글은 이름만 적는다. 운영 설정에 넷 가운데 하나가 있으면 올리기 전에 지운다([시험 전용 설정을 운영 설치에서 거절하는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#시험-전용-설정을-운영-설치에서-거절하는-릴리스)).
  - 시험 스택은 같은 서비스에 `INSTALLATION_PROFILE=test`를 준다. `test`에서는 전처럼 경고 한 줄만 남긴다.
  - chart는 등급을 api에만 넘긴다. slack pod에 `MOCK_SLACK_API_URL`을 넣으면 chart의 등급이 `test`여도 slack pod는 시작하지 않는다. chart로 시험 스택을 띄울 때는 `slack.extraEnv`로 `INSTALLATION_PROFILE=test`를 준다.
  - 운영자 CLI(`slack-install`, `slack-app`)도 운영 설치에서 `MOCK_SLACK_API_URL`이 있으면 Slack을 부르기 전에 거절한다.
- **세션 이벤트 스트림을 개수로 거절(429)하지 않고, 한 사람의 스트림이 8개를 넘으면 마지막 이벤트가 가장 오래된 것을 쉬게 한다**(JeongJaeSoon/werft#3251). `SSE_MAX_STREAMS`·`SSE_MAX_STREAMS_PER_OWNER`는 더 읽지 않는다. 남아 있으면 API가 이름만 적은 경고 한 줄씩을 내고 뜨므로 설정에서 지운다.
  - 워크스페이스 단위로 세던 값이 없어져 워크스페이스 전체 스트림 수는 사람 수만큼 늘 수 있다. replay 메모리는 동시 32쪽(쪽마다 1 MiB 이하)으로 묶인다.
  - 앞선 control-host로 되돌리면 두 설정을 다시 읽고 429가 돌아온다. 새 web은 앞선 api와 섞여도 그대로 돈다(쉼 표시가 오지 않을 뿐이다).
- **`AUTH_MODE=none`을 없앤다. `/v1`은 API key와 웹 로그인 세션만 받고, `X-Owner-Id` 헤더는 아무 권한도 주지 않는다**(JeongJaeSoon/werft#3202). `none`으로 돌던 설치는 올리기 전에 key CLI(`apps/control-host/src/cli/keys.ts create`)로 key를 내고, 호출을 `Authorization: Bearer` 헤더로 바꾼다. `AUTH_MODE`가 `api-key`가 아니면 readiness가 503을 내고 로그에 `configuration: AUTH_MODE must be one of api-key`를 남긴다. 앞선 control-host로 되돌려도 key로 부르는 호출은 그대로 된다.
  - 다음 릴리스에서 `AUTH_MODE` 변수(chart의 `config.authMode`)가 없어진다.
- **교체를 기다리는 claim된 worker는 격리 계약 버전이 올랐거나, egress proxy 주소·credential 포트가 바뀌었거나, 철회된 이미지로 돌 때만 drain 기한(그 worker의 turn 시간 + 5분) 뒤 끊긴다**(JeongJaeSoon/werft#3252). 같은 계약 버전에서 버킷·리전·용량처럼 stamp에 든 다른 설정만 바뀌었거나 turn 시간·재시도가 바뀐 worker는 기한 없이 도는 turn을 끝낸 뒤 내려간다. 옛 판이 남아 있는 시간은 scheduler 로그 `Claimed execution draining before its replacement`의 `draining_for_ms`로 본다(`reasons`, `deadline_ms`도 함께 나온다). 기한이 없으면 이 줄이 turn이 끝날 때까지 pass마다 나온다.
  - `draining_for_ms`가 계속 늘면 그 줄의 `session_id`로 세션을 terminate(`POST /v1/sessions/{id}/terminate`, scope `sessions:control`)해 그 worker를 바로 내린다. 돌던 turn은 `outcome_unknown`이 되고 세션은 복구 결정을 기다린다.
  - 컨테이너와 Pod에 `werft.isolation-network` label(Pod는 annotation)이 새로 붙는다. 이 label이 없는 옛 worker는 업그레이드 직후 처음 설정이 바뀔 때, 무엇이 바뀌었는지 가를 수 없어 기한이 있는 쪽으로 교체된다.
  - 앞선 scheduler로 되돌리면 기한 없이 기다리던 교체도 다시 그 기한으로 재므로, 첫 drain 요청부터 turn 시간 + 5분이 지난 worker는 첫 pass에 끊긴다. 그 turn은 `failed`(`worker_gone`)로 끊기고 세션은 남아, 사람이 "이어서 하기"로 이어 간다. 되돌리기 전에 그 로그 줄이 남아 있는지 본다.
- **사라진 worker가 돌리던 turn은 이제 끊긴 turn(`failed`, 끝 이유 `worker_gone`)으로 끝나고 세션은 남는다**(JeongJaeSoon/werft#3307). 전에는 그 turn이 `outcome_unknown`이 되고 세션이 `recovery_required`로 멈춰 운영자의 복구 결정을 기다렸다. worker가 lease 기한을 넘겼거나, drain 기한 뒤 끊겼거나, 컨테이너가 죽었을 때(OOM, `docker kill`, host 재시작)가 여기에 든다.
  - Slack 스레드와 웹 세션 화면에 "하던 턴이 끊겼습니다. 마지막 저장 뒤에 한 일은 남아 있을 수 있습니다."와 "이어서 하기"가 나온다. 누르면 마지막 checkpoint에서 새 turn이 이어 간다. 운영자가 할 일은 없다.
  - 사람이 청한 종료 도중에 worker가 사라진 turn은 전과 같이 `outcome_unknown`이 되고 세션은 `recovery_required`로 멈춘다. 세션 terminate·close, 실행 권한 회수, 풀리지 않은 turn interrupt가 여기에 든다.
  - turn 상태 사건(`code: WORKER_OWNERSHIP_LOST`)의 data에 `terminal_reason`이 더해진다. 값은 `worker_ownership_lost` 또는 `worker_gone`이다. receipt 오류 코드는 그대로 `WORKER_OWNERSHIP_LOST`다.
  - `outcome_unknown` turn 수나 `recovery_required` 세션 수로 worker 유실을 세던 알림은 `failed` turn의 끝 이유 `worker_gone`으로 바꿔 센다.
  - 롤링 업그레이드 중에는 옛 web·slack이 `worker_gone` turn을 "이어서 하기" 없이 보통 실패로 보여 준다. 사람은 다음 입력으로 이어 갈 수 있고, 모든 구성요소를 올리면 이 차이는 사라진다.
  - `start_fresh` 뒤에 긴급 정지나 worker 유실로 끊긴 turn만 있었던 세션은, 그다음 결과 모름에서 "새 문맥으로 계속"(`start_fresh`)을 다시 고를 수 있다. 전에는 긴급 정지로 끊긴 turn이 "돈 turn"으로 세어져 이 선택지가 나오지 않았다.
- **Kubernetes 설치에서 엔진 판(SDK·CLI)이 바뀐 새 worker 이미지도 앞 판 worker가 남긴 checkpoint로 대화를 잇는다**(JeongJaeSoon/werft#3353). 릴리스 runtime(`release-images.json`, 릴리스 manifest의 `workerRuntime`)에 새 키 `restorableRuntimes`가 붙고, 릴리스 CI가 앞 판 이미지로 봉인한 checkpoint를 새 이미지로 이어 가는 시험을 통과한 조합만 적힌다. 시험을 통과하지 못하면 그 판은 목록에서 빠지고, Release 노트에 그 판에서 연 세션이 이어 가지 못하고 멈춘다는 줄이 붙는다.
  - `images.worker.runtime`을 손으로 적는 설치는 `restorableRuntimes`도 그대로 옮긴다. 빼면 지금처럼 같은 조합의 checkpoint만 잇는다.
  - control-host(api·scheduler)를 worker 이미지와 함께 또는 먼저 올린다. 업그레이드 문서의 1단계, 2단계 순서를 따르면 된다.
  - 이어 간 대화는 새 엔진으로 돌지만 모델이 보는 시스템 프롬프트 본문과 도구 정의는 대화를 시작한 판의 것이다. 새 판의 안내문과 도구 설명은 새로 시작한 대화부터 쓰인다.
  - 단일 서버(compose) 설치는(JeongJaeSoon/werft#3364) `deploy`와 `upgrade` 때 릴리스 manifest(번들은 번들 안 `release-manifest.json`, checkout은 `source_commit`의 `v*` 태그로 받은 GitHub Release의 것)의 `restorableRuntimes`를 받아 쓰고, 못 받으면 같은 판끼리만 잇는다. 배포는 막지 않고 까닭을 로그 한 줄로 남긴다. 업그레이드 검사도 같은 목록으로 새 이미지의 복원을 판정한다.
- **`POST /v1/sessions`의 `agent_release_id`는 이제 에이전트를 알아보는 칸이다. 세션은 늘 에이전트의 지금 설정, 곧 활성 release로 돈다. 단 preview(시험, `preview: true`)는 예외로 보낸 release로 돈다. 옛 release를 일부러 보내 그 설정으로 세션을 돌리던 호출자는 이 릴리스에서 깨진다**(JeongJaeSoon/werft#3345). 전에는 한 번 승인된 옛 release를 보내면 그 release로 시작했다.
  - 요청과 응답의 모양은 그대로다. 세션이 실제로 쓴 release(활성)는 세션 상세의 `agent`(`release_label`, `release_version_no`, `release_is_active`)와 `GET /v1/admin/sessions`의 `agent_release_id`에 보인다. 보낸 값이 아니다.
  - 버전을 올리는 동안 옛 api 복제본이 남아 있으면, 요청을 받은 복제본에 따라 보낸 release 또는 활성 release로 시작한다. 모든 복제본이 이 판으로 바뀐 뒤에는 늘 활성 release다.
  - 활성 release id(`GET /v1/usable-agents`나 `GET /v1/agents`의 `active_release_id`)를 보내던 호출자는 바뀌는 것이 없다.
  - 옛 설정으로 세션을 돌려야 하면 그 release를 다시 활성화하거나, 에이전트 관리자가 콘솔에서 시험(미리보기)으로 돌린다.
  - `model`은 활성 release의 연결이 주는 모델이어야 한다. 옛 release의 연결에만 있던 모델을 보내면 거절된다.
  - 활성 release가 없는 에이전트는 보낸 release로 판단한다. 한 번도 승인되지 않은 release면 전처럼 409 `AGENT_NOT_RUNNABLE`(`release_unapproved`)이다.
  - 업그레이드 전에 옛 release로 시작한 세션은 그대로 남는다.
- **에이전트 설정을 저장하면(release 활성화, 되돌리기 포함) 도는 대화도 다음 턴부터 그 설정으로 돈다**(JeongJaeSoon/werft#3348). 전에는 세션이 시작할 때의 release를 끝까지 썼고, 바뀐 설정은 새 세션부터 쓰였다. 도는 턴은 앞 설정으로 끝나고, 그다음 턴이 시작될 때 세션이 에이전트의 지금 release(모델, 연결, 내장 도구, 답변 언어, 카드의 MCP 도구 막기)로 다시 고정된다.
  - 설정이 바뀐 대화는 그 턴 사이에 worker가 한 번 내려갔다 새로 뜬다. 대화 기록과 작업 파일은 마지막 checkpoint에서 되살아난다. git이 무시하는 파일과 띄워 둔 배경 프로세스는 남지 않는다. 쉬어서 worker가 없던 대화는 다음 글에서 뜨는 worker가 바로 새 설정을 받는다.
  - 세션이 요청자가 고른 모델로 돌고 있었고 새 연결이 그 모델을 주면 그 모델을 그대로 쓴다. 에이전트의 기본 모델로 돌던 세션은 새 release의 모델로 간다.
  - 미리보기 세션은 따라가지 않는다. 사람 답을 기다리며 멈춘 턴을 이어 가는 턴은 앞 설정으로 끝나고, 그다음 턴부터 새 설정이다.
  - 새 설정으로 옮길 수 없는 대화는 멈추지 않고 앞 설정으로 계속 돈다. 까닭은 일곱 가지다: 새 설정의 모델 연결이 없음, 모델이 연결의 사용할 모델에서 빠짐, 런타임 버전을 worker 이미지가 싣지 않음, 자격 증명이 에이전트에 연결되지 않음, 기다리는 메시지를 보낸 사람의 호출자 제한이 새 설정이 여는 것을 막음, 엔진이 다름, 설정을 확인하지 못함. Slack 스레드에는 그 release마다 한 번 "설정이 바뀌었지만 이 대화에는 적용하지 못했어요"가 올라가고, 세션 응답의 `agent.release_unapplied_reason`이 까닭을 준다. 까닭을 고치면 그다음 턴부터 옮겨진다.
  - 호출자 제한: 이미 받아 둔 메시지는 받을 때의 설정으로 판정됐다. 새 설정이 그 메시지를 보낸 사람에게 막힌 도구나 자원을 더 열면, 그 메시지가 기다리는 동안 대화는 앞 설정으로 돈다(`release_unapplied_reason`은 `caller_limited`). 메시지는 거절되지 않고 앞 설정으로 돌며, 그런 메시지가 줄에 없는 첫 턴 사이에 새 설정으로 옮겨진다. 옮겨진 뒤 그 사람이 보내는 메시지는 전처럼 호출자 제한으로 거절된다.
  - 모델이 연결의 목록에서 빠지면 그 모델의 세션이 다음 턴부터 멈추는 동작은 그대로다. 에이전트의 지금 release가 돌 수 있는 것이면, 멈춘 세션은 다음 글에서 그 release로 다시 돈다.
  - migration `0509_session_release_unapplied`가 `sessions`에 nullable 칸 둘(`release_unapplied_id`, `release_unapplied_reason`)을 더한다. 줄을 다시 쓰지 않고, `lock_timeout` 30초 안에 잠금을 못 얻으면 실패하므로 다시 돌리면 된다. 되돌릴 때 칸은 남겨 둬도 된다(앞 버전은 읽지도 쓰지도 않는다).
  - api를 web보다 먼저 올린다. 옛 api와 섞인 동안 `agent.release_unapplied_reason`은 null로 읽힌다.
- **checkpoint에서 복원된 세션은 복원 때의 session branch 끝에 있는 지침 파일(`AGENTS.md`, 없으면 `CLAUDE.md`)을 엔진에 준다**(JeongJaeSoon/werft#3341). 전에는 checkpoint를 만들 때의 지침 파일을 줬다. 새 env와 설정은 없다.
  - 복원마다 worker가 session branch 하나를 한 번 더 fetch한다. 받는 길과 자격 증명은 처음 clone과 같다(egress proxy를 거치는 저장소는 proxy로 받는다).
  - 받지 못하거나 끝의 파일을 넘길 수 없으면(symlink가 저장소 밖을 가리키거나 너무 크면) 세션은 checkpoint의 지침으로 이어 가고, worker 로그에 `worker.checkpoint.instructions_unrefreshed` 경고가 까닭과 함께 남는다.
  - 받았으면 `worker.checkpoint.instructions_refreshed` 로그에 앞뒤 commit, 바뀌었는지, 파일 크기가 남는다. 지침 본문은 로그에 남지 않는다.
- **조직 관리자가 설치 설정 `session_cleanup_after_days`(콘솔의 실행 설정 "안 쓰는 세션 정리")로 오래 쓰지 않은 세션을 알리고, 가리고, 완전히 지우게 할 수 있다. 기본은 0(꺼짐)이고, 켜면 30~3650일이다**(JeongJaeSoon/werft#3313). migration은 없고, 올리기만 해서는 어느 세션도 알리거나 지우지 않는다. 절차는 [안 쓰는 세션 정리를 켤 수 있는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#안-쓰는-세션-정리를-켤-수-있는-릴리스)에 있다.
  - api를 web보다 먼저 또는 함께 올린다. 새 web은 앞선 api에서 정리 칸만 보이지 않고, 다른 실행 설정은 그대로 저장한다.
  - 켜기 전에 api, slack, scheduler, reconciler, maintenance, web을 모두 이 릴리스로 올린다. 앞선 판의 구성요소는 지운 세션을 가리지 않는다.
  - purge job(Helm `sessionPurge.schedule`, compose `maintenance`)은 백업과 겹치지 않게 둔다. 설정을 읽지 못한 실행은 아무것도 지우지 않고 exit 1로 끝나며, 다음 실행이 같은 세션을 지운다.
- **migration `0497_session_cleanup_deferred`가 `session_cleanups`에 nullable 칸 둘(`deferred_at`, `deferred_reason`)과 검사 하나를 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이)**(JeongJaeSoon/werft#3222). 정리는 기본으로 꺼져 있어, 켜기 전에는 되돌리는 세션이 생기지 않는다.
  - 섞인 판: 새 reconciler를 먼저 올리세요. 섞여 있는 동안에는 정리 failed 수가 늘 수 있습니다. 옛 reconciler는 정리가 되돌린 세션을 다시 알릴 때 `deferred_at`과 `deferred_reason`을 비우지 않아 검사에 걸린다.
- **migrate가 `EGRESS_ALLOWLIST`를 한 번 모든 워크스페이스의 허용 주소로 옮긴다**(JeongJaeSoon/werft#3272). 옮긴 행은 워크스페이스 전체, `network: public`, `source: env_import`이고 행마다 `by: env_import` receipt가 남는다. 설치 설정에 남긴 표시로 다시 옮기지 않으므로 관리자가 뺀 행은 돌아오지 않는다. egress proxy는 이 릴리스에서도 `EGRESS_ALLOWLIST`를 읽어 열리는 주소는 올리기 전과 같다([`EGRESS_ALLOWLIST`를 허용 주소로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#egress_allowlist를-허용-주소로-옮기는-릴리스)).
  - release의 compose 파일과 chart는 migrate에 그 값을 넘긴다. 자기 Compose 파일로 migrate를 띄우면 migrate `environment`에 `EGRESS_ALLOWLIST: ${EGRESS_ALLOWLIST:-}`를 더한다.
  - `EGRESS_ALLOWLIST`에 있던 trace 수집기 주소는 허용 주소로 옮겨지지 않는다. `note:` 줄에 그 항목의 순번만 적는다. 그래서 release의 compose 파일과 chart는 migrate에 `OTEL_TRACES_EXPORTER`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`도 api와 같은 값으로 넘긴다(chart는 `api.extraEnv`에서). 자기 Compose 파일이면 migrate에도 이 셋을 넘긴다.
  - 결과는 migrate 로그의 `note:` 줄로 본다. 워크스페이스가 없으면 옮기지 않고 첫 워크스페이스 뒤의 migrate가 옮긴다. 정확한 `host:port`가 아닌 항목은 옮기지 않고 순번만 적는다.
  - 다음 릴리스에서 egress proxy가 `EGRESS_ALLOWLIST`를 읽지 않는다. 그 전에 옮기지 않은 항목을 콘솔에서 더하거나 `EGRESS_PRIVATE_ALLOWLIST`로 옮기고, `EGRESS_ALLOWLIST`(Compose env, Helm `config.egress.allowlist`)를 지운다.
  - 스킬 관문의 "허용 목록에 없는 host" 경고는 그 스킬의 워크스페이스 허용 주소(워크스페이스 전체 행)와 `EGRESS_PRIVATE_ALLOWLIST`로 판정한다. 허용 주소에 trace 수집기 host를 더하면 `400 trace_collector_host`로 거절한다.
  - migration은 `0505` 하나이고 상수 기본값 칸을 더해 표를 다시 쓰지 않는다. 되돌리면 옮긴 행은 평범한 허용 주소로 남고 env도 그대로라 열리는 주소는 같다.
- **migration `0506_egress_allow_requests`가 표 둘(`egress_allow_requests`, `egress_allow_request_agents`)을 만든다.**(JeongJaeSoon/werft#3283) 새 web은 새 API route를 부르므로 api를 web보다 먼저 올린다. 되돌리면 표는 남고 읽는 곳만 사라진다.
- **설정 키 `queued_input_limit_per_session`과 `judgment_buffer_limit_per_channel`을 지웠다. `PATCH /v1/installation-config`에 둘 중 하나를 담으면 값과 상관없이 `400 BAD_REQUEST`다. 같은 요청에 담은 다른 키도 저장되지 않는다.**(JeongJaeSoon/werft#3270) 앞선 릴리스부터 두 키는 받아 저장만 하고 어디에도 쓰지 않았다. 호출에서 두 키를 뺀다.
  - 응답에서도 세 칸이 빠졌다. `GET /v1/installation-config`(와 `PATCH` 응답)의 두 키, `GET /v1/limits`(`scope=me` 포함)의 `limits.queued_input_limit_per_session`, `GET /v1/sessions/{id}/usage`의 `queued_input_limit`이다. 이 칸을 읽던 클라이언트는 고친다.
  - 이미 저장된 두 키의 값은 DB에 남지만 읽는 곳이 없고, 다른 설정을 막지도 않는다. 지우지 않아도 된다.
  - migrate가 옛 env `QUEUED_INPUT_LIMIT_PER_SESSION`을 더는 옮기지 않는다. compose의 `.env`나 helm values에 남았으면 지운다. 남겨 두어도 어느 role도 읽지 않는다.
  - api를 web보다 먼저 올린다. 옛 web이 새 api의 응답을, 새 web이 옛 api의 응답을 읽지 못하는 동안 설정의 실행 한도 화면, 운영 화면의 한도, 세션의 사용량이 열리지 않는다.
  - 판단 버퍼에서 버린 글 수를 적던 DB 표는 뒤의 릴리스에서 지운다.
- **설정 키 `queue_long_share_percent`와 `timed_park_enabled`를 지웠다. `PATCH /v1/installation-config`에 둘 중 하나를 담으면 값과 상관없이 `400 BAD_REQUEST`다. 같은 요청에 담은 다른 키도 저장되지 않는다.**(JeongJaeSoon/werft#3279) 앞선 릴리스부터 두 키는 받아 저장만 하고 어디에도 읽지 않았다. 호출에서 두 키를 뺀다.
  - 응답에서도 두 칸이 빠졌다. `GET /v1/installation-config`(와 `PATCH` 응답)의 두 키다. 이 칸을 읽던 클라이언트는 고친다.
  - 이미 저장된 두 키의 값은 DB에 남지만 읽는 곳이 없고, 다른 설정을 막지도 않는다. `timed_park_enabled: false`를 저장해 둔 설치도 park는 켜져 있다. 지우지 않아도 된다.
  - api를 web보다 먼저 올린다. 옛 web이 새 api의 응답을, 새 web이 옛 api의 응답을 읽지 못하는 동안 설정의 실행 설정 화면이 열리지 않는다.
- **egress proxy가 자리나 본문 칸이 찰 때 곧바로 `503`을 주지 않고 차례대로 기다리게 한다**(JeongJaeSoon/werft#3188). 기다리는 시간은 token 등급의 시간(첫째 240초, 둘째 120초)이고, 그 안에 자리가 나지 않으면 지금처럼 `503`과 `Retry-After`를 받는다. 되돌릴 수 있다.
  - 한 worker가 기다리는 수로 거절하던 `503`(`too many connections from this client`)은 없어졌다. 이 문구나 credential 경로의 본문 칸 `503`(`too many request bytes in flight`)을 세던 경보가 있으면 고친다. 본문 칸 `503`은 이제 칸보다 큰 본문만 받는다.
  - 모델 호출이 아닌 요청(git, MCP, object store, 패키지)도 20초가 아니라 등급의 시간까지 기다린다.
  - credential 경로(3129)에서 기다리는 교환은 forward proxy(3128)의 두 줄(일반, control API)에서 기다리는 연결과 한 몫으로 센다. 셋을 합쳐 파일 기술자의 4분의 1까지이고(전에는 forward의 두 줄이 4분의 1씩 따로 가졌다), 넘으면 곧바로 `503`(`proxy is at its connection limit`)을 받고 연결이 닫힌다.
  - worker의 MCP relay는 initialize와 도구 목록 요청을 300초까지 기다린다(전에는 SDK 기본 60초). 줄에서 기다리는 요청을 끊고 다시 보내지 않는다.
- **엿들은 글의 판단(M1)이 대화 칸을 쓰지 않는다. 판단은 egress proxy의 줄(한 client에 한꺼번에 32개)과 모델 제공자의 둘째 등급 줄에서만 기다리고, 대화 turn이 몇 개 돌든 따로 돈다**(JeongJaeSoon/werft#3267). 대화 turn을 몇 개 함께 돌릴지는 대화 runtime이 제 메모리에 맞춰 정한다. 되돌릴 수 있다.
  - `PATCH /v1/installation-config`에 `conversation_cells`를 보내도 지금처럼 `200`이고 저장되지만, 아무것도 읽지 않는다. 다음 릴리스에서 계약에서 이 키를 지운다. DB에 저장된 값은 두 릴리스 규칙에 따라 그 다음에 지운다. 이 키를 보내는 자동화가 있으면 다음 릴리스 전에 뺀다. `conversation_slots`는 지금처럼 `400`이다.
  - 실행 한도 화면의 **대화 칸** 입력 줄이 없어지고, runtime이 알린 함께 돌리는 turn 수와 그 시각은 읽기 전용 줄 **대화 턴**에 보인다.
  - 올리는 동안(rolling) 옛 API pod는 판단도 칸으로 세므로, 그동안 옛 pod는 turn을 덜 내줄 수 있다. 새 pod가 내주며, 새거나 음수가 되는 일은 없다. 모든 pod가 올라가면 이 일은 사라진다.
  - 끝을 모르는 호출(lease 안에 사용량 보고가 없던 호출)은 이제 대화 turn을 막지 않는다. 그 호출의 금액은 지금처럼 예산에 잡혀 있다가 늦은 보고, 운영자의 `budget-unknown.ts resolve`, 또는 reconciler의 정산으로 풀린다.
- **worker 이미지가 자기 패키지 목록(Python 패키지, Debian 패키지, PATH의 명령)을 `/app/IMAGE_PACKAGES.json`에 적고, worker가 claim 때 그 digest를 알린다. API는 처음 보는 digest의 목록을 한 번 받아 둔다**(JeongJaeSoon/werft#3269). migration `0504_worker_image_packages`가 `worker_image_packages` 표를 만들고 `attempts`에 nullable 열 하나를 더한다.
  - API를 worker 이미지보다 먼저 올린다. 새 worker는 claim에 `image_packages`를 싣고, 이 필드를 모르는 옛 API는 그 claim을 `400`으로 거절한다(`image_runtime`과 같은 배포 순서).
  - 파생 worker 이미지도 빌드 끝에 `bun scripts/image-packages.ts >IMAGE_PACKAGES.json`을 돌리면 자기 목록을 알린다. 파일이 없거나 읽지 못하면 worker는 목록 없이 claim하고 세션은 그대로 돈다.
- **구성요소(slack 등)가 다시 뜨는 몇 초 동안 egress가 멈추지 않는다**(JeongJaeSoon/werft#3195). 이름이 잠깐 풀리지 않아도 api가 그 이름이 5분 안에 답한 마지막 주소로 막고 허가를 계속 낸다. 할 일은 없다.
  - 그동안 api 로그에 warn `An installation host did not answer; it is held off at the addresses it answered with in the last five minutes, …`가 한 번 남는다. 5분이 지나도록 풀리지 않거나, api가 다시 뜬 뒤 한 번도 풀지 못한 이름은 전처럼 모든 사설 허가를 멈춘다.
- **api는 conversation runtime보다 먼저 올린다. api가 next-turn 요청의 새 칸 `takes`를 받고, 그 칸에 `reads_first`를 적은 runtime에만 다시 도는 턴에 앞 시도가 쓴 읽기 도구 이름(`reads_first`)을 싣는다**(JeongJaeSoon/werft#3351). 이 판의 runtime은 아직 그 칸을 싣지 않으므로 이 판만으로는 할 일도 바뀌는 동작도 없다. 그 칸을 싣는 다음 판 runtime이 옛 api에 물으면 `400`으로 거절된다. 그 판부터는 다시 도는 멘션 턴이 앞 시도가 읽던 것을 시작할 때 지금 시점으로 다시 읽어 받는다. 올릴 때 migration은 없다.
- **api가 대화 runtime의 새 route `POST /internal/conversation-runtime/heartbeat`를 받고, lease가 끝난 턴의 진행 중인 모델 호출을 lease와 함께 닫는다**(JeongJaeSoon/werft#3343). api는 conversation runtime보다 먼저 올린다. 올릴 때 `conversation_turn_queue`에 null을 받는 열 하나(`lease_ends_by`)를 더하는 migration이 돈다. 이 판의 runtime은 아직 beat를 보내지 않으므로 lease는 150초 그대로이고, 이 판만으로 바뀌는 동작은 하나다: runtime이 모델 호출 도중 죽어 lease가 끝난 멘션은 실패 안내로 끝나지 않고 10초 뒤 다시 돈다. 그 호출의 예산은 끝을 모르는 것으로 쥔 채 남아, 모델의 늦은 보고나 reconciler가 정산한다.
  - beat를 보내는 runtime은 다음 판에 실린다. 그 판부터 runtime이 쥔 턴의 lease는 마지막 beat 뒤 30초에 끝나므로, api만 옛 판으로 내리지 않는다(옛 api는 beat를 받지 못한다).
- **운영자 CLI의 옛 경로 `apps/control-host/src/api/<명령>.ts`를 지운다. 옛 경로로 부르던 스크립트, cron, runbook, 고쳐 쓴 Compose 파일과 Helm 값은 이 릴리스에서 깨지니 새 경로로 바꾼다**(JeongJaeSoon/werft#3209, JeongJaeSoon/werft#3140에서 예고한 일). 명령의 인자와 동작은 그대로이고, 경로의 `api/`만 `cli/`로 바뀐다. 옛 경로에서 `bun run`이나 `bun`으로 돌리면 파일이 없다는 오류가 난다.
  - 바뀌는 경로 16개는 다음과 같다. 앞에 오는 `apps/control-host/src/`는 생략했다. 같은 이름의 `cli/` 파일이 새 경로다.
  | 옛 경로 | 새 경로 |
  | --- | --- |
  | `api/budget-unknown.ts` | `cli/budget-unknown.ts` |
  | `api/checkpoint-gc.ts` | `cli/checkpoint-gc.ts` |
  | `api/conversation-records.ts` | `cli/conversation-records.ts` |
  | `api/conversation-turn.ts` | `cli/conversation-turn.ts` |
  | `api/forget-lost-checkpoints.ts` | `cli/forget-lost-checkpoints.ts` |
  | `api/grants.ts` | `cli/grants.ts` |
  | `api/keys.ts` | `cli/keys.ts` |
  | `api/login-recovery.ts` | `cli/login-recovery.ts` |
  | `api/private-channel-sessions.ts` | `cli/private-channel-sessions.ts` |
  | `api/session-archive.ts` | `cli/session-archive.ts` |
  | `api/settings.ts` | `cli/settings.ts` |
  | `api/slack-app.ts` | `cli/slack-app.ts` |
  | `api/slack-inbound-payloads.ts` | `cli/slack-inbound-payloads.ts` |
  | `api/slack-install.ts` | `cli/slack-install.ts` |
  | `api/slack-notice.ts` | `cli/slack-notice.ts` |
  | `api/upgrade-check.ts` | `cli/upgrade-check.ts` |
  - 이 릴리스의 chart와 Compose는 이미 새 경로를 부른다. 직접 고쳐 쓴 파일만 바꾸면 된다.
  - 이전 릴리스(v0.6.12 앞) 문서와 CHANGELOG의 옛 경로 예시는 그대로 두었다. 그 명령을 새 판에서 돌릴 때는 위 표대로 읽는다.
- **api는 conversation runtime보다 먼저 올린다. api가 next-turn 요청의 새 칸 `first_poll`을 받는다**(JeongJaeSoon/werft#3320). 이 판의 runtime은 아직 그 칸을 싣지 않으므로 이 판만으로는 할 일도 바뀌는 동작도 없다. 그 칸을 싣는 다음 판 runtime이 옛 api에 물으면 `400`으로 거절된다. 그 판부터는 runtime이 죽었다 다시 뜰 때 죽은 runtime이 쥔 턴이 lease 끝(150초)을 기다리지 않고 곧 끝나, 부른 멘션이 10초 뒤 다시 돈다. 올릴 때 migration은 없다.
- **Slack에서 허용한 봇이 사람 없이 이어서 멘션해도 5번에서 멈추지 않는다**(JeongJaeSoon/werft#3271). 여섯째 멘션부터 남기던 한 줄 안내도 없다. 대신 봇이 시작한 turn은 실행 자리를 기다릴 때 긴 일로 서서, 기다리는 짧은 일(사람이 보낸 turn 포함)이 먼저 자리를 받는다. 빈 자리가 있으면 바로 돈다. 올릴 때 할 일과 migration은 없다.
  - 앞선 slack replica가 함께 도는 동안에는 그 replica가 받은 봇 멘션이 전처럼 5번에서 멈춘다.
  - 앞선 릴리스로 되돌리면 5번 멈춤이 돌아온다. 세던 표 `slack_thread_bot_turns`는 그대로 남아 있다.
- **Slack에서 허용한 봇과 사람 없이 같은 꼴의 대화가 세 번 이어지거나, 사람도 진전도 없이 30분이 지나면 그 스레드의 다음 봇 멘션은 턴이 되지 않고 사람을 기다린다**(JeongJaeSoon/werft#3254). 처음 기다릴 때 스레드에 Werft 안내 한 줄을 남기고, 사람이 그 스레드에 글을 쓰면 이어 간다. CI·push·저장소 붙이기를 기다리는 GitHub 도구는 진전으로도 되풀이로도 세지 않는다. 세 번과 30분은 바꾸는 설정이 없다. 올릴 때 할 일과 migration은 없다.
  - 앞선 slack replica가 함께 도는 동안에는 그 replica가 받은 봇 멘션이 이 판정 없이 턴이 된다.
  - 봇과 말만 주고받다 30분 넘게 사람이 쓰지 않은 스레드에 봇이 다시 멘션하면, 올린 뒤 곧바로 기다리고 한 줄이 달린다.
- **Slack에서 봇 대화가 사람을 기다리는 동안 온 허용 봇의 멘션은 버리지 않는다**(JeongJaeSoon/werft#3321). 그 스레드의 다음 turn(사람의 멘션, 또는 사람이 글을 쓴 뒤의 봇 멘션)이 Slack 스레드에서 다시 읽어 참고로 받는다. 한 번에 다 싣지 못하면 나머지가 스레드에 있다고 에이전트에게 적는다. 올릴 때 할 일과 migration은 없다.
  - 올리는 동안 앞선 slack replica가 기다리게 한 봇 멘션은 표시가 남지 않아 전처럼 버려진다.
- **감사 기록 내보내기가 100,000행이나 10분에서 끊기지 않고 끝까지 가며, 같은 workspace의 둘째 내보내기는 `429` 대신 차례를 기다린다**(JeongJaeSoon/werft#3183). api를 web보다 먼저 올린다. 새 web은 옛 api의 100,000행 끊김을 알아보지 못한다. migration은 없다.
  - `Accept: application/x-ndjson` 내보내기를 읽는 스크립트는 첫 행 앞에 오는 `{"kind":"waiting","ahead":N}` 줄을 건너뛰게 고친다. 끝 줄은 `{"kind":"end","rows":N}`이고, `truncated`와 `next_cursor`는 더 없다.
  - api를 올릴 때 web도 함께 올린다. 옛 web과 새 api가 만나는 동안 기다린 내보내기 파일에는 `waiting` 줄이 들어갈 수 있으니, 그 파일은 다시 받는다.
  - 차례는 API 프로세스마다 센다. API를 여러 개 띄웠으면 다른 프로세스의 내보내기는 지금처럼 함께 돈다.
- **허용 주소가 옛 표 `workspace_egress_destinations`에서 egress 묶음 표로 옮겨지고, proxy는 묶음에서 읽는다**(JeongJaeSoon/werft#3365). 올릴 때 옛 표의 허용 행은 묶음으로 옮겨져 그대로 열린다. 롤링 업그레이드 창에서 옛 이미지가 옛 표에 새로 넣은 허용 행은 묶음으로 옮겨지지 않아 새 판에서 열리지 않는다(닫힌 쪽). 업그레이드가 끝난 뒤 그 주소를 다시 허용하면 된다.
- **기한이 지난 작업 제안을 reconciler가 `expired`로 닫고, Slack 글에서 [시작] 버튼을 지운다**(JeongJaeSoon/werft#3167). 제안이 열린 시간은 `task_proposal_open_sec`(기본 하루), pass 하나에 닫는 수는 `task_proposals_closed_per_pass`(기본 50)이며, 둘 다 `PATCH /v1/installation-config`로만 바꾼다. migration `0494_task_proposal_card_settle`이 Slack 글을 다시 그리는 index를 `CONCURRENTLY`로 다시 만든다.
  - api를 web보다 먼저 올린다. 새 web은 앞선 api의 설정 응답에 두 키가 없어 실행 한도 화면을 열지 못한다.
  - 앞선 control-host로 되돌리면 기한이 지난 제안은 닫히지 않고, 그 글의 버튼도 남는다.
- **routine(정해진 시간 실행)의 회차가 돌지 못한 까닭 여섯 가지를 이 판부터 읽는다**(JeongJaeSoon/werft#3393). 이 판은 그 값을 적지 않는다. 회차를 실제로 여는 것은 뒤의 판이다. migration이 `routine_runs`의 까닭 CHECK를 넓히고, 올릴 때 따로 할 일은 없다. 앞선 판으로 되돌려도 된다. 넓힌 CHECK는 그대로 남고, 새 값이 적힌 행은 아직 없다.
  - routine 회차가 실리는 판으로 올릴 때는 이 판을 거친다. v0.6.12 이하에서 바로 올리면 앞선 slack 역할이 routine의 Slack 글 행에서 그 pass의 Slack 보내기 단계를 통째로 멈추고, 앞선 pod가 내려갈 때까지 되풀이한다. 그동안 그 pod가 잡은 Slack 글이 밀린다.
- **저장소 지침 파일(`AGENTS.md`·`CLAUDE.md`)을 256 KiB까지 받는다. 전에는 64 KiB를 넘으면 세션을 거절했다. release를 만들 때 읽은 파일이 40,000자를 넘으면 릴리스 목록에 비용 경고가 보이고, release와 세션은 막지 않는다**(JeongJaeSoon/werft#3352). migration `0510_release_instructions_length`가 `agent_releases`에 nullable 열 `instructions_length` 하나를 더한다. 옛 release는 null로 남고 경고가 없다.
  - 바닥은 worker가 파일을 읽을 때 정한다. worker 판을 올려야 64 KiB에서 256 KiB로 넓어진다. 옛 worker는 64 KiB를 넘는 파일의 세션을 전처럼 거절한다.
  - 옛 API는 새 열을 읽지 않으므로 섞인 배포에서도 새 release를 읽는다.

## v0.6.12

- **깨지는 업그레이드 안내: control-host(api)를 먼저 올리고, 그다음 egress proxy와 conversation runtime을 올린다. `v0.6.11`의 "egress proxy와 api는 어느 순서로 올려도 된다"는 이 판부터 맞지 않는다**(JeongJaeSoon/werft#3164, JeongJaeSoon/werft#3154). 새 egress proxy는 판정 호출을 보내기 전에 api의 호출 장부를 열고, 새 conversation runtime은 next-turn 요청에 `known_decision_tools`를 싣는다. 옛 api는 둘 다 거절한다. 그동안 판정 호출은 `503`으로 막혀 1분, 5분, 30분 뒤에 다시 시도하고(약 36분 안에 api가 올라오지 않으면 그 판정은 실패), runtime의 요청은 `400`으로 거절된다. proxy를 먼저 올리면 api를 올릴 때까지 `503`이 나고, 검증 설치에서는 api를 올린 뒤 4분 9초 뒤에 회복했다. Compose 업그레이드 문서의 "2. control-host → egress proxy → worker 순서"도 이 순서로 바뀌었다.
  - worker 이미지는 api와 egress proxy를 올린 뒤에 올린다. 옛 proxy는 새 worker의 `POST /egress-bind`에 `400`으로 답하고, 그 attempt는 허용 주소 없이 시작한다(JeongJaeSoon/werft#3165).
  - api가 proxy보다 먼저 올라가 있어야 proxy가 뜨는 순간부터 워크스페이스 허용 주소 표가 쓰인다(JeongJaeSoon/werft#3144).
  - 그 밖의 짝: api는 web보다 먼저 또는 함께 올린다(JeongJaeSoon/werft#3129, JeongJaeSoon/werft#3105, JeongJaeSoon/werft#3093). api를 worker보다 먼저 또는 함께 올린다(JeongJaeSoon/werft#3059, JeongJaeSoon/werft#3085). slack 역할은 한 번에 바꾸거나 한산한 때 올린다(JeongJaeSoon/werft#3054, JeongJaeSoon/werft#3058).
- **운영자가 할 일: Slack 앱마다 관리자가 앱 설치를 한 번 다시 승인한다. 에이전트 Slack 앱이 bot scope `im:write`를 새로 요청한다**(JeongJaeSoon/werft#3065). 콘솔 Slack 탭이 "Slack 재승인 필요"로 알려 준다. 승인 전에는 열린 Slack DM이 있는 사람에게만 웹 DM 글이 비친다.
- **운영자가 할 일: api와 reconciler에 `JUDGMENT_BUFFER_DISK_MB`를 같은 값으로 준다. DB 디스크에 맞춰 정하고, 주지 않으면 1024(MiB)다**(JeongJaeSoon/werft#3048). Compose와 chart(`config.judgmentBufferDiskMb`)는 이미 둘에 같은 값을 넘기므로, 자기 manifest나 Compose 파일로 두 역할을 띄우는 설치만 더한다. 1 이상의 정수가 아니면 api가 시작하지 않고 reconciler pass가 실패한다. `Judgment buffer over limit` 로그에 건 monitor는 치운다.
- **운영자가 할 일: 운영자 CLI 경로가 `apps/control-host/src/api/`에서 `apps/control-host/src/cli/`로 바뀐다. 옛 경로는 다음 릴리스에서 지운다**(JeongJaeSoon/werft#3140). 함께 배포한 chart(checkpoint-gc·session-archive CronJob, upgrade-check Job)와 Compose(migrate의 settings seed, maintenance 루프)는 새 경로를 부른다. 스크립트, cron, runbook, 고쳐 쓴 Compose 파일이나 Helm 값에 적은 경로를 바꾼다.
- **운영자가 할 일: Bun이 1.3.14에서 1.4.5로 오른다**(JeongJaeSoon/werft#3155). checkout으로 설치했으면 host의 Bun을 1.4.5로 바꾸고 `bun install --frozen-lockfile`을 다시 돌린다. conversation runtime은 `NODE_USE_ENV_PROXY=1`을 받는다(Compose `conversation-runtime`, chart `conversation-runtime.yaml`). 자기 manifest로 conversation runtime을 띄우면 이 값을 더한다. worker에는 scheduler가 넘긴다.
- **운영자가 할 일: `PATCH /v1/installation-config`에 `conversation_slots`를 보내면 `400`이다. `conversation_cells`로 바꿔 보낸다**(JeongJaeSoon/werft#3129). 저장된 옛 값은 그대로 쓰인다.
- **운영자가 할 일: egress proxy를 NodePort나 LoadBalancer로 worker에 내보냈다면 `externalTrafficPolicy: Local`일 때만 쓴다**(JeongJaeSoon/werft#3159). `Cluster`의 SNAT는 worker의 출발 주소를 연결마다 바꿔, 정상 worker의 표식도 거둔다. chart가 두는 ClusterIP Service로 닿는 설치는 할 일이 없다.
- **운영자가 할 일: migration `0481`부터 `0493`까지 13개가 돈다. 표를 다시 쓰지 않는다. `0485`는 쓰지 않는 표 둘을 행째 지우므로, 그 행이 필요하면 올리기 전에 DB를 백업한다**(JeongJaeSoon/werft#3054, JeongJaeSoon/werft#3053, JeongJaeSoon/werft#3055, JeongJaeSoon/werft#3058, JeongJaeSoon/werft#3078, JeongJaeSoon/werft#3085, JeongJaeSoon/werft#3092, JeongJaeSoon/werft#3131, JeongJaeSoon/werft#3022, JeongJaeSoon/werft#3146, JeongJaeSoon/werft#3148, JeongJaeSoon/werft#3147, JeongJaeSoon/werft#3154). `lock_timeout`(30초)을 둔 migration은 그 안에 잠금을 얻지 못하면 실패하고, 그때는 migrate를 다시 돌린다. `0489`는 외래 키를 걸며 잠금을 기다리므로(`lock_timeout` 없음), 쓰기가 많은 때를 피해 올린다. 옛 image는 새 표와 칸을 읽지 않는다. 되돌릴 때는 앞선 release 파일로 `upgrade`를 다시 부른다. 다만 `0493` 뒤 앞선 이미지로 되돌릴 때는 보내지 않은 `task_proposal` Slack 글이 없을 때만 되돌린다.
  - `0481_task_reply_kind`: `conversation_judgments`에 nullable 칸 `task_reply_kind`와 검사 하나를 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3054).
  - `0482_slack_member_list_whole`: `slack_channel_member_cache`의 크기 검사를 지운다. 행을 읽지 않는다(`lock_timeout` 30초, JeongJaeSoon/werft#3053).
  - `0483_conversation_turn_end_reason`: `conversation_turns`에 nullable 칸 둘(`end_reason`, `end_detail`)과 검사 하나를 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3055).
  - `0484_btw_stop_word`: `slack_inbound_events`에 nullable 칸 둘(`stop_word`, `answer_wait_until`)을 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#3058).
  - `0485_drop_retired_tables`: `retired_agent_mcp_settings`와 `slack_notice_approvals`를 행째 지운다. 행이 있으면 migrate 로그 `db.migrate.notice`에 표마다 지운 행 수만 남는다. 외래 키를 지우느라 `agents`를 잠깐 잠근다(`lock_timeout` 30초, JeongJaeSoon/werft#3078).
  - `0486_workspace_mcp_tools_incomplete`: `workspace_mcp_servers`의 도구 검사에서 200개 조건을 빼고, nullable 칸 `tools_incomplete`와 그 검사를 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#3085).
  - `0487_input_not_started_reason`: `conversation_inputs`에 nullable 칸 `not_started_reason`과 검사 하나를 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3092).
  - `0488_unanswered_input_kept`: `conversation_turn_queue`에 nullable 칸 `input_unanswered_at`을 더한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3131).
  - `0489_workspace_egress_destinations`: 워크스페이스 허용 주소를 두는 새 표 `workspace_egress_destinations`와 그 표의 외래 키 둘(`workspaces`, `agents`)을 만든다. `lock_timeout`은 없다. 외래 키를 더할 때 `workspaces`와 `agents`에 짧은 잠금을 잡지만, 새 표가 비어 있어 검사는 바로 끝나고 큰 표(`sessions`, `conversation_turns` 등)는 잠그지 않는다. 긴 트랜잭션이 `agents`를 쥐고 있으면 그 뒤에서 기다린다(JeongJaeSoon/werft#3022).
  - `0490_judgment_exchanges`: 판정 호출 장부 새 표 `achievement_judgment_exchanges`와 그 색인을 만들고, `achievement_judgments`에 상수 기본값 칸 `estimated_calls`를 더한다(칸만 `lock_timeout` 30초, JeongJaeSoon/werft#3146).
  - `0491_task_proposals`: 작업 제안 새 표 둘(`task_proposals`, `task_proposal_sources`)과 외래 키, 색인을 만든다. 외래 키가 `agents`, `conversations`, `conversation_topics`, `conversation_turns`, `sessions`를 잠깐 잠근다(`lock_timeout` 30초, JeongJaeSoon/werft#3148).
  - `0492_session_cleanups`: 세션 정리 새 표 둘(`session_cleanups`, `session_cleanup_sweep`)과 색인을 만든다. `sessions`로 가는 외래 키만 `lock_timeout` 30초다(JeongJaeSoon/werft#3147). reconciler에는 오래 쓰지 않은 세션을 알리고 지움 표시한 뒤 되살리기 기간이 지나면 닫는 단계가 더해졌지만(JeongJaeSoon/werft#3156), 기간을 정하는 설정이 아직 없어 이 판에서는 꺼져 있다. 세션을 알리지도 지우지도 않으므로 표는 비어 있고 할 일은 없다.
  - `0493_propose_task_decision`: `conversation_turns`와 `slack_outbox`의 검사 넷을 넓힌다. 각 검사는 `NOT VALID`로 다시 더한 뒤 따로 검증한다(`lock_timeout` 30초, transaction 없이, JeongJaeSoon/werft#3154).
- **고친 것: Bun 1.4.5에서 S3 응답을 읽을 때 keep-alive 소켓에 리스너가 쌓여 요청이 느려지고 메모리가 늘던 것을 고쳤다**(JeongJaeSoon/werft#3178).

이 판은 에이전트의 바깥 주소 접근을 워크스페이스가 정하게 한다. 워크스페이스가 허용 주소 표를 두고(JeongJaeSoon/werft#3022), egress proxy가 운영자 목록 밖 목적지를 그 표에 물어 열며(JeongJaeSoon/werft#3144), attempt 표식을 처음 물은 출발 주소와 worker가 시작 때 묶은 주소에 묶어 다른 주소에서 온 표식을 거둔다(JeongJaeSoon/werft#3159, JeongJaeSoon/werft#3165). 판정 호출은 보내기 전에 장부에 열어, 사용량을 알리지 않고 끝난 호출도 추정해 비용에 더한다(JeongJaeSoon/werft#3146, JeongJaeSoon/werft#3157, JeongJaeSoon/werft#3164). heartbeat는 여러 worker의 것을 한 문장으로 묶어 쓴다(JeongJaeSoon/werft#3153, JeongJaeSoon/werft#3166, JeongJaeSoon/werft#3171). 에이전트가 스스로 도는 대화 턴에서 작업을 제안하고 사람이 [시작]을 눌러 연다(JeongJaeSoon/werft#3154, JeongJaeSoon/werft#3163). 작업 스레드의 짧은 질문은 By The Way 턴이 바로 답하고(JeongJaeSoon/werft#3054, JeongJaeSoon/werft#3058, JeongJaeSoon/werft#3059), 콘솔에서 에이전트와 웹 DM을 주고받는다(JeongJaeSoon/werft#3063, JeongJaeSoon/werft#3065, JeongJaeSoon/werft#3066, JeongJaeSoon/werft#3070). 워크스페이스 MCP 서버·도구와 스킬, 답하는 bot 등의 개수 상한을 없앴고(JeongJaeSoon/werft#3085, JeongJaeSoon/werft#3105), 엿들은 글은 판단 없이 지우지 않으며(JeongJaeSoon/werft#3048), provider의 바쁜 429·529·503은 실패가 아니라 한도로 기다린다(JeongJaeSoon/werft#3142). Bun은 1.4.5로 오른다(JeongJaeSoon/werft#3155). 이 판에는 migration `0481`부터 `0493`까지가 있다. 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **egress proxy가 허용 주소를 묻는 attempt 표식을 그 표식으로 처음 물은 출발 주소에 묶고, 다른 주소에서 같은 표식이 오면 표식을 거둔다**(JeongJaeSoon/werft#3159). 거둔 attempt는 끝날 때까지 허용 주소를 하나도 열지 못하고, 다음 attempt는 새 표식으로 다시 연다. 세션에는 그때 물은 주소 하나가 막은 주소로, `revoke_egress_token` receipt(까닭 `source_address_changed`)가 남는다. api 로그에는 attempt와 두 출발 주소를 적은 `Egress token revoked: its source address changed` 줄이 남는다.
  - 같은 proxy에 같은 표식으로 겹쳐 온 두 물음이 출발 주소가 달라도 한 답을 나눠 갖던 것을 고쳐, 주소마다 따로 묻는다.
- **worker가 attempt를 시작할 때 엔진보다 먼저 자기 표식을 egress proxy의 `POST /egress-bind`로 자기 출발 주소에 묶는다**(JeongJaeSoon/werft#3165). 묶은 뒤 다른 주소에서 같은 표식으로 온 첫 물음이 표식을 거두고, worker의 묶기가 다른 주소에 먼저 묶인 표식을 만나도 거둔다. 묶기로 거둔 것은 물은 목적지가 없어 막은 주소 목록에 오르지 않고 receipt(`via`가 `start_bind`)와 감사 줄로만 남는다. worker가 묶기 전의 물음은 주소를 하나도 열지 않고 표식을 묶지도 않는다.
  - 묶기가 실패하면 그 attempt는 표식 없이, 곧 허용 주소 없이 시작한다. worker 로그에는 세션 id, attempt id와 까닭을 적은 `worker.egress_bind.failed` 경고가 남고, 표식과 주소는 적지 않는다. 사람이 보는 화면과 Slack에는 남지 않는다.
  - 이 묶기를 알리지 않는 옛 worker의 표식은 전처럼 그 표식으로 처음 물은 출발 주소에 묶인다.
- **egress proxy가 운영자 목록에 없는 목적지를 워크스페이스 허용 주소 표에 묻고, 행이 있으면 연다.** 행이 있어도 metadata 주소, 설치 자신의 주소(`EGRESS_PRIVATE_DENY_HOSTS` 포함), 자격 길 host의 주소로는 나가지 않는다. 더한 주소는 길게는 5초 뒤 새 연결부터 열리고, 열린 연결은 30초마다 다시 물어 지운 행이면 끊는다. 표를 읽지 못하면 `503 allow list could not be read`와 `Retry-After: 1`로 답한다. 평문 포트(80 등)의 행은 평문으로 열린다.
  - 허용 주소 API의 GET 설명에서 "proxy가 아직 이 표를 읽지 않는다"는 문장을 지우고, POST·DELETE 설명에 언제부터 적용되는지를 적었다.
  - 허용 주소에 IP 주소를 더할 때, 자격 길 host가 같은 포트에서 그 주소로 풀리면 `400 credential_route_host`로 거절한다. 이미 저장된 행은 그대로 둔다.

### 운영자가 할 일

- **비공개 채널 멤버가 10,000명을 넘어도 목록을 통째로 읽어 남긴다**(JeongJaeSoon/werft#3053). migration 0482는 `slack_channel_member_cache`의 크기 제약을 `lock_timeout` 30초 안에서 지운다. 잠금을 얻지 못해 실패하면 그대로 다시 돌린다. 큰 채널은 행 하나가 커진다(100만 명이면 3~16 MB, 목록을 다시 읽을 때마다 행 전체를 다시 쓴다).
- **proxy와 api를 함께 올린다.** 새 api는 옛 proxy가 보내는 출발 주소로도 묶고 거두지만, 옛 proxy는 같은 표식으로 겹쳐 온 다른 주소의 물음에 한 답을 나눠 준다.
- **새 worker 이미지는 새 proxy와 api를 올린 뒤에 올린다.** 옛 proxy는 `POST /egress-bind`에 400으로 답하므로, 그 앞의 새 worker attempt는 허용 주소 없이 시작한다.
- **worker가 egress proxy에 닿는 길은 클러스터 안 Service(ClusterIP)로만 둔다.** proxy를 NodePort나 LoadBalancer로 내보내 worker가 그 주소로 닿게 했다면 `externalTrafficPolicy: Local`일 때만 쓴다. `Cluster`의 SNAT 길에서는 정상 worker의 표식도 거둬져 허용 주소가 열리지 않는다.
- **control-host(api)를 먼저 올리고, 그다음 egress proxy와 대화 runtime을 올린다. `v0.6.11`의 "egress proxy와 api는 어느 순서로 올려도 된다"는 이 판부터 맞지 않는다**(JeongJaeSoon/werft#3157, JeongJaeSoon/werft#3164). egress proxy는 성과 판정 호출을 보내기 전에 api의 호출 장부에 연다. 응답이 사용량을 알리지 않고 끝난 판정 호출은 장부가 남아, 일정 시간 뒤 보낸 요청 크기로 추정해 판정 비용에 더한다.
  - 새 egress proxy가 앞선 api를 만나면 api가 판정 호출의 장부 열기를 거절하고, proxy는 그 호출을 보내지 않고 `503`으로 답한다. 판정은 1분, 5분, 30분 뒤에 다시 시도하므로 약 36분 안에 api가 올라오면 이어 가고, 그때까지 api가 올라오지 않으면 그 판정은 실패로 끝난다. 사용량을 잃지는 않는다.
  - 앞선 egress proxy와 새 api는 예전처럼 돈다. 판정 호출은 장부 없이 나가고, 응답이 사용량을 알리지 않으면 그 호출의 비용은 남지 않는다.
- **provider가 바쁘다고 답한 429(`retry-after`가 없어도), 529, 그리고 `retry-after`를 주거나 본문의 오류 종류가 `overloaded_error`·`rate_limit_error`인 503을 실패가 아니라 한도로 보고 기다린다. 그 밖의 503과 5xx는 전처럼 실패다**(JeongJaeSoon/werft#3142). migration은 없다. api를 egress-proxy보다 먼저, 또는 같이 올린다. 앞선 이미지로 되돌려도 된다.
  - egress-proxy는 호출을 붙잡아 둔 동안 기다림이 끝나는 바쁜 답을 워커에 넘기지 않고, `retry-after` 초 뒤에, 없으면 1초 뒤에 줄에 다시 묻는다.
  - 줄은 바쁜 답마다 `retry-after` 초만큼(연달아 두 번째부터는 적어도 10초), 없으면 10초에서 두 배씩 늘려 5분까지 기다린다. `werft_provider_throttled`와 `werft_provider_throttles_total`이 529와 바쁜 503도 센다.
  - 새 egress-proxy와 앞선 api가 섞여 도는 동안에는 `retry-after` 없는 바쁜 답이 줄을 막지 않아, 붙잡힌 호출이 1초마다 다시 보내진다.
- **api를 proxy보다 먼저 올린다.** 옛 api 옆의 새 proxy는 표를 묻는 길이 없다는 `404`를 받아 전처럼 막고, 새 api 옆의 옛 proxy는 표를 묻지 않는다. 어느 쪽도 막히던 연결을 열지 않지만, api가 먼저 올라가 있어야 proxy가 뜨는 순간부터 표가 쓰인다.
- **결정 없이 끝난 대화 턴이 끝난 까닭을 턴 행에 남기고, 에이전트의 턴 목록·조회 API가 `end_reason`과 `end_detail`로 보인다**(JeongJaeSoon/werft#3055). api와 web은 어느 쪽을 먼저 올려도 된다.
  - migration `0483_conversation_turn_end_reason`은 transaction 없이 `conversation_turns`에 비어 있어도 되는 칸 둘과 검사 하나를 더한다. 표를 다시 쓰지 않는다. 검사는 `NOT VALID`로 더한 뒤 따로 검증한다. `lock_timeout`(30초) 안에 잠금을 얻지 못하면 실패하므로, 그때는 migrate를 다시 돌린다.
  - 올리기 전에 끝난 턴의 까닭은 비어 있다. 앞선 이미지로 되돌려도 된다. 앞선 이미지는 두 칸을 읽지도 쓰지도 않는다.
  - 새 web과 옛 api가 섞여도 콘솔의 대화 턴 목록은 전처럼 보인다. 콘솔은 두 칸을 아직 읽지 않고, 응답에 두 칸이 없어도 검사는 경고만 남긴다.
- **모델 밖에서 끝난 멘션·웹 입력 시도(`engine_failed`, `not_taken`, `lease_expired`)를 세 번 만에 그만두지 않고 10초, 30초, 1분, 2분, 5분, 그 뒤 5분마다 다시 시도하고, 다음 시도의 때가 첫 시도부터 30분을 넘으면 실패 문구로 끝낸다. 자리 거절로 기다린 시간은 빼고 잰다. 자리를 거절당한 청하지 않은 턴(사람의 답글과 엿들은 글)은 같은 등급의 줄에 다시 선다**(JeongJaeSoon/werft#3060). migration은 없다. api와 slack 역할을 모두 올린 뒤에야 온전하다. 앞선 이미지로 되돌려도 된다.
  - 모델 안의 끝은 전처럼 세 번(간격 0초, 10초)까지다. 시도를 다 쓰고 끝난 마지막 턴의 `end_reason`은 `gave_up_after_retries`다.
  - 실패 문구는 횟수를 말하지 않는다(ko `시도했지만 답하지 못했어요. 잠시 뒤 다시 불러 주세요`, en과 ja도 같다). 섞여 도는 동안 앞선 이미지의 pass는 옛 문구를 쓴다.
  - 엔진이 오래 내려가 있으면 같은 글의 시도가 30분 동안 큐에 다시 들어온다. 다시 세운 청하지 않은 턴은 로그 `Unasked turn placed again`과 턴 끝내기 pass의 `placedAgain` 수로 보인다.
  - 섞여 도는 동안 앞선 이미지의 pass가 끝낸 멘션은 전처럼 세 번 만에 실패 문구로 끝나고, 자리를 거절당한 청하지 않은 턴은 다시 서지 않는다.
- **Slack 짧은 대화에 답하는 자리의 설정 이름이 `conversation_slots`에서 `conversation_cells`(대화 칸)로 바뀌었다**(JeongJaeSoon/werft#3129). api를 web보다 먼저 올린다. 옛 web이 새 api의 응답을, 새 web이 옛 api의 응답을 읽지 못하는 동안 설정 화면의 대화 칸이 열리지 않는다.
  - 이미 `conversation_slots`로 저장한 값은 그대로 쓰인다. `conversation_cells`에 저장한 값이 없는 동안 옛 값이 적용되고, 콘솔에서 저장하면 새 이름으로 저장된다. 둘 다 저장되어 있으면 `conversation_cells`가 이긴다. 옛 값은 지우지 않아도 된다.
  - 롤링 업그레이드 중에는 옛 api 프로세스가 `conversation_cells`를 읽지 않는다. 업그레이드가 끝난 뒤에 대화 칸 값을 저장한다.
  - `PATCH /v1/installation-config`에 `conversation_slots`를 보내는 호출은 400으로 거절된다. `conversation_cells`로 바꿔 보낸다.
  - 이 설정에는 환경 변수가 없고 migration도 바뀌지 않는다.
- **엿들은 글은 판단 없이 지우지 않고, Slack 본문은 판단이 끝날 때(보통 1분 안)까지만 둔다**(JeongJaeSoon/werft#3048). 올릴 때 할 일은 DB 디스크에 맞춰 `JUDGMENT_BUFFER_DISK_MB`(chart는 `config.judgmentBufferDiskMb`, 기본 1024 MiB)를 api와 reconciler에 같은 값으로 주고, `Judgment buffer over limit` 로그에 건 monitor를 치우는 것이다. 마이그레이션은 없다. 되돌리면 앞 판처럼 3분 지난 묶음과 10분 지난 글을 판단 없이 지운다.
  - 판단 버퍼의 글은 채널당 몇 개든, 시간이 얼마나 지났든 판단이나 따라잡기가 읽을 때까지 남는다. 받은 지 3분이 지난 글은 끼어들지 않고 채널 요약에만 읽어 넣는다(따라잡기, 호출 종류 `summary`). 판단이 실패한 묶음의 글도 1분 뒤 따라잡기가 읽는다. 3분 뒤에 끝난 판단은 끼어들지 않고 요약에만 넣는다.
  - 버퍼에 담긴 글 본문이 `JUDGMENT_BUFFER_DISK_MB`의 절반을 넘으면 모든 채널을 곧바로 따라잡는다. 전부를 넘을 때만 reconciler가 판단 중이 아닌 가장 오래된 글부터 판단 없이 지우고, 그 수를 `Judgment buffer purged` 로그의 `disk_dropped_count`와 `judgment_channel_tallies.unjudged_count`에 남긴다. 버퍼의 양을 읽지 못한 pass는 지우지 않고 `Judgment buffer size not read; no overheard message removed for the disk` 경고를 남긴다. 값이 1 이상의 정수가 아니면 api가 뜨지 않는다.
  - 3분이 지나 몰려 버린 글 수를 세던 `judgment_channel_tallies.crowded_count`는 더 늘지 않는다. 이 칸에 건 monitor는 `unjudged_count`로 옮긴다.
  - 설치 설정 `judgment_buffer_limit_per_channel`은 이번 판에서 받고 저장하지만 어디에도 쓰지 않는다. `GET /v1/installation-config`도 값을 보이기만 한다. 다음 판에서 이 키를 계약에서 지우고, 그 뒤 버린 글 수를 적던 `judgment_buffer_overflows` 표를 migration으로 지운다. 이 키를 쓰는 스크립트는 그 전에 치운다.
  - `Judgment buffer over limit` 로그는 더 나오지 않고, `judgment_buffer_overflows` 표에도 새 줄이 생기지 않는다.
- **By The Way: 작업을 멈추지 않고 스레드의 짧은 질문에 바로 답합니다. 열린 작업 스레드에서 묻기만 하는 글은 대화 턴이 그 스레드에서 답하고, 작업의 입력에 들어가지 않습니다**(JeongJaeSoon/werft#3054). 마이그레이션 `0481_task_reply_kind`가 `conversation_judgments`에 열 하나와 제약 하나를 더한다. 잠금을 오래 쥐지 않고, 다시 돌려도 된다.
  - 롤아웃이 `on`인 채널에서 열린 작업 스레드의 멘션은 세션에 바로 들어가지 않고 M1 판단을 먼저 기다린다(`SLACK_ROLE_TASK_REPLY_WAIT_SEC`, 기본 30초). 그만큼 멘션이 작업에 닿는 때가 늦어질 수 있다. 판단이 실패하거나 헷갈리면 작업이 받는다.
  - By The Way 턴은 요청자가 에이전트이고, 호출은 에이전트를 맡은 팀 계정에 잡힌다. 답만 하고 작업을 열지 않는다.
  - By The Way 턴은 멘션과 같은 차례로 줄에 선다. 같은 차례에서는 지금 도는 턴이 적은 요청자가 먼저인데, By The Way 턴은 에이전트의 턴으로 세므로 그 에이전트의 다른 질문이 돌고 있으면 사람의 멘션이 먼저 선다. 질문은 판단을 거친 뒤에 줄에 서므로, 판단하는 수 초 사이에 온 멘션도 먼저 선다.
  - By The Way 턴이 답하지 못하고 끝나거나(실패, 시간 초과, 예산 거절, 멘션에 답하지 않기로 함) `SLACK_ROLE_TASK_REPLY_WAIT_SEC` 안에 runtime이 받지 않으면 그 글은 작업이 받는다. 받지 않은 턴은 그 뒤 돌지 않는다. 턴이 도는 동안에는 그 스레드의 뒤 글이 기다린다.
  - slack 역할은 한 번에 바꾸거나 한산한 때 올린다. 롤링 업그레이드 중 옛 slack pod가 By The Way 턴을 기다리는 글의 이벤트를 집으면 옛 판처럼 그 글을 끝낸 것으로 본다. 그 턴이 답하지 못해도 그 글은 작업에 가지 않는다.
  - M1 프롬프트 판이 3에서 4로 오른다. 롤링 업그레이드 중 옛 이미지가 남긴 판단은 작업에 알리는 글로 읽어, 이전처럼 작업이 받는다.
- **작업 스레드에서 By The Way 턴이 도는 동안 쓴 멈추는 낱말은 그 턴을 기다리지 않고 바로 작업을 멈춘다**(JeongJaeSoon/werft#3058). 마이그레이션 `0484_btw_stop_word`가 `slack_inbound_events`에 null 열 둘을 더한다. 테이블을 다시 쓰지 않고 잠금은 30초까지만 기다리며, 다시 돌려도 된다.
  - 답하는 턴이 난 뒤라면 아직 줄에 들지 않았어도 멈추는 낱말은 바로 작업을 멈춘다. 판단(M1)을 기다리거나, 판단이 났는데 답하는 턴이 나기를 기다리는 글 뒤의 멈추는 낱말은 전처럼 기다린다.
  - 멈추는 낱말보다 앞에 쓴 글을 By The Way 턴이 답하지 못하면 그 글은 작업에 가지 않고 취소되며, 스레드에 멈춤 안내(기다리던 글 1개) 한 줄이 남는다. 세션은 열린 채로 둔다.
  - 롤링 업그레이드 중 옛 slack pod가 기록하거나 미룬 행에는 표시가 없어, 그 뒤의 멈추는 낱말은 전처럼 기다린다.
  - 롤링 업그레이드 중 새 pod가 멈춤을 먼저 처리한 뒤 옛 slack pod가 By The Way 행의 마지막 처리를 잡으면, 멈추는 낱말보다 앞에 쓴 글이 멈춤 뒤에 세션 턴이 될 수 있다. 피하려면 JeongJaeSoon/werft#3054의 운영자 줄처럼 slack 역할은 한 번에 바꾸거나 한산한 때 올린다.
- **By The Way 턴이 그 스레드 작업의 상태와 마지막 진행을 읽고 답합니다. 대화 턴에 읽기 도구 `read_task_progress`가 더해집니다**(JeongJaeSoon/werft#3059). 도구는 읽기만 하고, 그 스레드의 작업 하나만 본다. 마이그레이션은 없다.
  - api(control-host)를 worker보다 먼저 올린다. 새 worker가 옛 api에 `read_task_progress`를 부르면 api가 400으로 거절한다. 그 도구는 "The read did not arrive; go on without it."으로 끝나고, 턴은 그 도구 없이 이어 간다. 옛 worker는 이 도구를 부르지 않는다.
- **개인 대화를 끄면 아직 시작하지 않은 웹 DM 턴도 끝나고, DM 읽기의 턴 `end_reason`에 `dm_turned_off`가 더해진다**(JeongJaeSoon/werft#3063). 올릴 때 할 일은 없다.
  - 앞선 판은 끌 때 Slack DM 턴만 끝냈다. 이제 웹에서 쓴 DM의 턴도 같이 끝난다. 이미 돌고 있는 턴과 채널의 턴은 끝까지 간다.
  - 끄기로 끝난 DM 턴은 `GET /v1/agents/{id}/dm/topics/{topic_id}`와 주제 목록에서 `failed`가 아니라 `dm_turned_off`로 보인다. 이 값을 열거형으로 받는 API 클라이언트는 새 `docs/openapi.json`으로 다시 생성한다.
- **로그인한 사람이 API로 에이전트와의 웹 DM에 글을 쓰고(`POST /v1/agents/{id}/dm/messages`), 확인되지 않은 Slack 거울을 다시 보낸다(`POST /v1/agents/{id}/dm/messages/{message_id}/mirror`)**(JeongJaeSoon/werft#3065). 올릴 때 할 일은 아래 Slack 앱 재승인뿐이다. migration은 없다.
  - 글은 그 사람의 DM 대화에 들어가 사람이 부른 턴으로 돈다. 개인 대화가 꺼진 에이전트에 쓰면 `409 AGENT_NOT_RUNNABLE`(`details.reason_code` `dm_off`)로 거절하고 아무것도 남기지 않는다. API key는 쓸 수 없다.
  - 같은 `client_message_id`를 다른 `body`나 다른 `topic_id`로 다시 보내면 `409 IDEMPOTENCY_CONFLICT`로 거절하고 아무것도 남기지 않는다. 새 주제를 연 요청(`topic_id` null)과 그 주제의 id도 서로 다른 요청이다(JeongJaeSoon/werft#3081).
  - 앞선 이미지로 되돌려도 된다. 되돌리면 두 route가 없어지고, 이미 쓴 글과 그 턴은 DM 읽기 API로 전처럼 읽힌다.
  - 이 API를 쓰는 클라이언트는 새 `docs/openapi.json`으로 다시 생성한다.
- **에이전트 Slack 앱이 bot scope `im:write`를 요청한다. 사람이 웹 DM에 먼저 글을 보냈을 때만 그 사람과의 Slack DM을 열어 글을 비춘다**(JeongJaeSoon/werft#3065).
  - 이 판으로 올리면 Slack 앱마다 관리자가 앱 설치를 한 번 다시 승인해야 한다. 콘솔 Slack 탭이 "Slack 재승인 필요"로 알려 준다.
  - 승인 전에는 열린 Slack DM이 있는 사람에게만 웹 글이 비친다. 열어야 할 DM의 글은 웹에만 남는다.
  - Slack이 DM 열기에 답하지 않거나 5xx나 읽을 수 없는 답을 주면 10초부터 이어질 때마다 두 배로 최대 5분 기다렸다가 다시 연다.
  - 다른 Slack 계정으로 다시 연결한 사람이 예전 주제에 쓴 글은 예전 계정의 DM thread로 가지 않고 지금 계정의 DM으로 간다.
  - 앞선 이미지로 되돌려도 된다. 다시 승인한 설치에는 `im:write`가 그대로 남는다.
- **`GET /v1/usable-agents`가 쓸 수 있는 에이전트를 201번째부터 빠뜨리지 않고 쪽으로 나눠 준다**(JeongJaeSoon/werft#3084). 지금까지는 오래된 200개를 먼저 자른 뒤 시작할 수 없는 에이전트를 걸러서, 가장 새 에이전트가 아무 신호 없이 빠졌다. 이제 거른 뒤 200개씩 나누고, 다음 쪽이 있을 때만 응답에 `next_cursor`를 넣는다. 그 값을 `cursor` query로 보내면 다음 쪽을 받는다. 올릴 때 할 일은 없고 되돌릴 수 있다.
  - 쓸 수 있는 에이전트가 200개 이하이면 응답은 전과 같다. 그보다 많으면 첫 쪽에 `next_cursor`가 더해지므로, 응답의 모르는 칸을 거절하는 자체 클라이언트는 그 칸을 받아들이게 고친다.
- **에이전트 GitHub 설정의 `start_repository_id`를 이제 아무것도 읽지 않는다**(JeongJaeSoon/werft#3067). 올릴 때 할 일은 없다.
  - `PUT /v1/agents/{id}/github/settings`는 이 칸을 받아도 쓰지 않고, 빠진 요청도 받는다. 목록 밖 저장소를 `start_repository_outside`로 거절하지도 않는다. 저장하면 열에는 null이 들어간다.
  - `GET /v1/agents/{id}/github`의 이 칸은 늘 null이다. 이 칸으로 세션을 시작하던 동작은 이미 없었다.
  - 웹은 이 칸을 늘 null로 보낸다. 그래서 롤링 업그레이드 중 새 웹이 옛 API에 닿아도 저장된다.
  - API를 직접 부르는 클라이언트는 이 칸을 빼도 된다. 칸과 열은 이 판 뒤 두 릴리스가 지나면 지운다.
- **에이전트가 답하는 Slack bot(20개), 에이전트 사용 규칙의 팀(50개), 카드가 받는 변수 이름(32개)에 개수 상한이 없어진다**(JeongJaeSoon/werft#3105). 요청 본문 64 KiB만 남는다. 넘으면 지금처럼 `413 PAYLOAD_TOO_LARGE`다. 올릴 때 할 일은 없고 migration도 없다.
  - 운영자 CLI의 `allow-bot`이 21번째 bot에 내던 `400`(`details.reason_code` `slack_bots_too_many`)도 없어진다.
  - 사용자가 4,000명을 넘는 Slack에서 이미 고른 bot을 Slack(`users.info`)에 다시 묻지 않는다. 읽은 목록 밖의 bot은 `GET`·`PUT /v1/agents/{id}/slack/app/bots` 응답에서 `state: unverified`로 오고 그대로 답한다. Slack에 묻는 것은 새로 더하는 bot뿐이다. 그 확인이 Slack 한도에 걸리면 지금처럼 `Retry-After`를 단 503이고 아무것도 저장하지 않는다. Slack이 답하지 않아도 bot을 빼는 저장과 `disallow-bot`은 막히지 않는다(저장이 Slack 읽기보다 먼저 끝난다).
  - 업그레이드 중에는 짧은 창이 있다. 업그레이드 전에 연 콘솔 탭이나 api를 replica 여러 개로 rolling하는 동안에는 옛 web이 `unverified`를 읽기 실패로 보일 수 있다. 새로고침하면 풀린다.
  - api와 web을 함께 올린다. 옛 web은 `unverified`를 받으면 bot 목록을 읽기 실패로 보인다. `state`를 enum으로 엄격히 읽는 API 클라이언트는 새 값을 받아들이게 한다.
  - 이 세 목록의 `maxItems`가 `docs/openapi.json`에서 빠진다. 개수를 미리 막던 API 클라이언트는 새 `docs/openapi.json`으로 다시 생성한다.
  - 앞선 이미지로 되돌려도 된다. 다만 되돌린 판에서는 옛 개수를 넘는 목록을 그대로 다시 저장하면 `400`이다. 저장된 목록은 그대로 읽히고 쓰인다.
- **워크스페이스 MCP 서버 64개, 서버마다 도구 200개, 스킬 저장소 하나의 스킬·plugin 200개를 세어 막던 것을 없애고, 세션 하나에 켜진 서버를 2 MiB까지 차례대로 통째로 싣는다**(JeongJaeSoon/werft#3085). 넘쳐서 빠진 서버는 세션의 첫 입력 앞에 이름과 까닭을 적고, API는 `session_left_out`으로 알린다. 플랫폼은 Claude 엔진의 tool search를 끄지 않는다.
  - api와 worker를 함께 올린다. 새 worker는 `workspace_mcp_ordered`를 알린다. 켜진 서버가 64개를 넘거나 빠진 서버가 있는 세션은 그 worker만 받고, 옛 worker에는 503(retryable)으로 다른 worker를 기다리게 한다. 그런 세션은 새 worker가 뜰 때까지 시작하지 않는다. 그 밖의 세션은 옛 worker도 전처럼 받는다.
  - migration `0486_workspace_mcp_tools_incomplete`는 `workspace_mcp_servers`의 검사에서 도구 200개 조건을 빼고, 비어도 되는 칸 `tools_incomplete`(`too_large` 또는 `unfinished`)를 더한다. 값이 없는 칸이라 표를 다시 쓰지 않는다. `lock_timeout`(30초) 안에 잠금을 얻지 못하면 실패하므로, 그때는 migrate를 다시 돌린다.
  - 서버의 도구 목록 읽기는 쪽 전체를 합해 20초가 지나면 멈추고, 그 서버는 세션에 싣지 않는다(`session_left_out: "tools_unfinished"`). 등록은 그대로 된다. 도구 목록을 다시 읽어 끝나면 다시 실린다.
  - 스킬 저장소 목록은 SKILL.md를 GitHub GraphQL로 100개씩 묶어 읽는다(GitHub Enterprise Server는 `/api/graphql`). GitHub App 권한은 그대로다. 바깥 요청을 경로로 거르는 proxy가 있으면 그 길을 연다. GitHub가 잘랐거나 바이너리로 둔 파일만 전처럼 REST로 읽는다.
  - 앞선 이미지로 되돌릴 수 있다. 다만 옛 판은 켜진 서버가 64개를 넘는 에이전트의 세션에 워크스페이스 MCP 서버를 하나도 싣지 않고, 65번째 서버 등록을 다시 거절한다. 되돌리기 전에 서버를 64개 이하로 줄이거나 에이전트에서 끈다.
  - 등록 API는 `409 MCP_SERVER_QUOTA_EXCEEDED`를, 스킬 저장소 목록은 `too_many_skills`를 더는 내지 않는다. 두 값은 옛 클라이언트를 위해 enum에 남는다.
- **GitHub 한도(rate limit)가 스킬 저장소 읽기를 1분 넘게 막으면 실패로 두지 않고, 저장소를 `github_waiting`으로 두었다가 reset 뒤 다음 하루 확인(10분마다)에서 다시 읽는다**(JeongJaeSoon/werft#3093). 앞서 읽은 스킬 목록은 그대로 쓴다. migration은 없다.
  - API의 `last_sync.result`에 `github_waiting`이 더해지고, 그때 `last_sync.retry_at`이 reset 시각을 말한다. 등록, ref 바꾸기, access 바꾸기는 전처럼 502 `GITHUB_UNAVAILABLE`로 답하되 `details.retry_at`을 더한다. 값을 enum으로 엄격히 읽는 API 클라이언트는 새 값을 받아들이게 한다.
  - reset이 하루보다 멀면 그만큼 기다리지 않고 평소 하루 확인 시각에 다시 읽으며, `last_sync.retry_at`도 그 시각이다.
  - api와 web을 함께 올린다. 옛 web은 `github_waiting`을 알 수 없는 결과로 보인다.
  - 앞선 이미지로 되돌릴 수 있다. 옛 api는 `github_waiting`을 `github_unavailable`로 읽고, 기다리던 저장소는 reset 뒤 하루 확인에서 다시 읽힌다.
- **운영자 CLI의 경로가 `apps/control-host/src/api/`에서 `apps/control-host/src/cli/`로 바뀐다. 옛 경로는 다음 릴리스에서 지운다**(JeongJaeSoon/werft#3140). 이번 릴리스에서는 옛 경로로 불러도 같은 명령이 돈다. 스크립트, cron, runbook에 적어 둔 `bun run apps/control-host/src/api/<명령>.ts`를 `apps/control-host/src/cli/<명령>.ts`로 바꾼다.
  - 옛 경로가 남는 명령: `keys`, `grants`, `settings`, `slack-app`, `slack-install`, `slack-notice`, `slack-inbound-payloads`, `private-channel-sessions`, `login-recovery`, `budget-unknown`, `conversation-records`, `conversation-turn`, `checkpoint-gc`, `session-archive`, `forget-lost-checkpoints`, `upgrade-check`.
  - 함께 배포한 Helm chart와 Compose 파일은 이미 새 경로를 부른다. 고쳐 쓴 Compose 파일이나 Helm 값에서 명령 경로를 직접 적은 곳만 바꾸면 된다.
  - 앞선 이미지로 되돌려도 된다. 되돌린 판에는 새 경로가 없으니, 되돌리는 동안에는 옛 경로를 쓴다.
- **이미지와 저장소가 쓰는 Bun을 1.3.14에서 1.4.5로 올린다**(JeongJaeSoon/werft#3155). 이미지로 설치했으면 새 이미지로 올리면 된다. checkout으로 설치했으면 host의 Bun을 1.4.5로 바꾼 뒤 `bun install --frozen-lockfile`을 다시 돌린다. migration은 없다. 앞선 이미지로 되돌려도 된다.
  - worker와 conversation runtime은 `NODE_USE_ENV_PROXY=1`을 함께 받는다. Bun 1.4의 `node:http`와 `node:https`는 이 값이 있어야 `HTTP_PROXY`와 `HTTPS_PROXY`를 따른다. 세션 안의 스크립트가 직접 만든 `http.Agent`로 보내는 요청은 Node에서처럼 `proxyEnv`를 줘야 proxy를 지난다.
  - egress proxy의 credential route가 본문을 보내기 전에 끊은 답(자격 증명이 되돌아온 답, grant가 끝난 교환)은 200과 빈 본문이 아니라 502 `upstream connection failed`로 온다. 본문을 보내기 시작한 뒤 끊으면 연결이 끊겨 손님은 읽기 오류를 본다. 전에는 잘린 본문이 온전한 200처럼 보였다.
  - API가 멈추는 동안 이어 쓰던 연결로 온 요청은 Bun이 읽지 않고 닫는다. egress proxy는 control API(`WORKER_GATEWAY_URL`)로 가는 GET, HEAD, PUT, DELETE, OPTIONS 요청만 새 연결로 한 번 다시 보낸다(보낸 것이 16 KiB 안일 때). POST(worker의 poll과 heartbeat 포함)와 다른 곳으로 가는 요청은 다시 보내지 않고 502로 답하며, worker는 그 502를 스스로 다시 보낸다.
  - control-host의 세션 성과물 내려받기, audit log 내보내기, 세션 이벤트 stream이 도중에 실패하면 연결이 끊긴다. 전에는 잘린 본문이 온전하게 끝난 것처럼 보였다. 받은 크기나 sha256이 목록과 다르면 다시 받는다.
  - control-host에 `HTTP_PROXY`나 `HTTPS_PROXY`를 직접 준 설치에서는 object store 요청이 그 proxy를 지나지 않고 바로 간다. 1.3.14에서는 지났다.
- **쓰지 않는 표 `retired_agent_mcp_settings`·`slack_notice_approvals`를 행째 지운다**(JeongJaeSoon/werft#3078). migration `0485_drop_retired_tables`가 지운다. 올릴 때 할 일은 없다.
  - `retired_agent_mcp_settings`는 지운 카탈로그 MCP 선택의 사본이고, 마지막으로 읽은 판은 `v0.6.2`다. `slack_notice_approvals`는 Slack 고지 승인 기록이고, 마지막으로 읽고 쓴 판은 `v0.5.0`이다. 지원 창 안의 이미지는 두 표를 읽지 않는다.
  - 행이 있으면 migrate 로그 `db.migrate.notice`에 표마다 지운 행 수만 남는다(`0485: dropped rows: …`). 그 행이 필요하면 올리기 전에 DB를 백업한다. 0485 아래로 스키마를 내려도 행은 돌아오지 않는다.
  - `slack_notice_approvals`의 외래 키를 지우느라 `agents`를 잠깐 잠근다. 30초 안에 잠금을 얻지 못하면 migration이 실패하고, 다시 돌리면 된다.
  - 되돌림 하한은 그대로 `v0.6.3`이다(`0427_drop_catalog_mcp`).
  - `v0.5.0`에서 바로 올리는 설치가 쓰던 배포 전 점검 쿼리 `raised-without-notice-approval.sql`은 저장소에서 빠졌다. 필요하면 `v0.6.0` 태그의 파일을 올리기 전에 돌린다.
- **에이전트가 스스로 도는 대화 턴에서 그 스레드에 작업을 제안할 수 있다(`propose_task`). 제안은 [시작] 버튼이 달린 Slack 글로 나가고, 사람이 누르기 전에는 아무 작업도 시작하지 않는다**(JeongJaeSoon/werft#3154). migration `0493_propose_task_decision`이 있다.
  - control-host(api)를 먼저 올리고, 그다음 egress proxy와 대화 runtime(worker)을 올린다. 앞선 control-host는 새 runtime이 next-turn 요청에 싣는 `known_decision_tools`를 400으로 거절한다.
  - 새 control-host는 이 필드를 보내지 않는 앞선 runtime에게 에이전트 턴의 결정 도구로 `reply`·`no_reply`만 준다. 그래서 runtime을 올리기 전에는 제안이 생기지 않는다.
  - 앞선 control-host로 되돌리면 이미 줄에 쌓인 `task_proposal` Slack 글은 보내지 않는다.

## v0.6.11

- **깨지는 업그레이드 안내: 역할마다 DB 연결이 하나씩 늘어, 모두 켠 설치의 연결 합 최악이 95가 된다. 그런 설치는 올리기 전에 Postgres `max_connections`를 120 이상으로 올린다**(JeongJaeSoon/werft#3042). 기본 `max_connections` 100에서 superuser 몫 3을 빼면 여유가 2뿐이라, psql이나 운영자 CLI를 하나만 더 붙여도 연결이 거절될 수 있다.
  - 늘 열려 있을 수 있는 연결은 Helm 기본값에서 48에서 53으로, Compose에서 35에서 39로 는다(Compose의 scheduler가 따로 두는 `werft:inspected-addresses` 하나 포함). 최악 합 95는 Helm 기본값 53, 대화 런타임 2, metrics 10, 겹친 job 30을 더한 값이다. 120은 95에 운영자 CLI 한 번(10), psql·모니터링 여유(5), superuser 몫(3)을 더한 113을 올린 값이다. 자세한 셈은 데이터베이스 참고 문서에 있다.
  - 관리형 DB는 인스턴스 크기에 따라 `max_connections`가 100보다 작을 수 있으니 그 값과 견준다.
- **운영자가 할 일: egress proxy에 worker gateway 주소(`WORKER_GATEWAY_URL`)를 준다. scheduler가 worker에게 주는 값과 같아야 한다**(JeongJaeSoon/werft#3043). proxy는 이 주소로 가는 요청(heartbeat, 제어 묻기, 턴 끝맺음)을 다른 일과 따로 줄 세운다.
  - Compose는 proxy에 scheduler와 같은 값을 넘긴다(기본 `http://api:3200`). chart는 scheduler가 받는 값을 proxy에도 넣는다(기본 `http://<fullname>-api-internal:3200`, `config.limits`나 `scheduler.extraEnv`로 바꾼 값을 따른다). 이 두 길로 띄운 설치는 할 일이 없다.
  - 자기 manifest나 Compose 파일로 proxy를 띄우는 설치는 이 값을 proxy에도 넘긴다. proxy 코드에는 기본값이 없다. 값이 없거나 `https` 주소이면 전처럼 모든 요청이 한 줄에 서고, 시작 로그에 `No worker gateway named` 경고가 남는다. `http`나 `https`가 아닌 값이면 proxy가 시작하지 않는다.
  - 시작 로그 `Egress proxy listening`의 `open_files`가 1024이면 연결 수가 전과 같은 256에 머문다. 컨테이너의 열 수 있는 파일 수(nofile)를 올린다.
- **운영자가 할 일: 할 일은 없다. 종료 중인 api는 `Connection: close`로 답하고, 자원이 닫히는 동안 온 요청에는 다시 보낼 수 있는 `503`을 준다. egress proxy는 `Connection: keep-alive`를 밝힌 upstream 연결만 남겨 다시 쓴다**(JeongJaeSoon/werft#3049).
  - api 응답에 `Connection` 머리가 붙는다. 평소에는 `keep-alive`, 종료가 시작된 뒤에는 `close`다. 그래서 rolling restart 동안 쉬던 worker가 다시 묻는 요청은 새 연결로 살아 있는 replica에 간다.
  - 자원을 닫는 동안 온 요청은 handler에 넘기지 않고 `503` `BACKEND_UNAVAILABLE`(`retryable: true`, `Retry-After: 1`)로 답한다. 전에는 닫힌 DB pool에 닿아 `500` `INTERNAL_ERROR`(`retryable: false`)가 되어 worker가 끝날 수 있었다.
  - keep-alive를 밝히지 않는 plain HTTP upstream(`v0.6.10`까지의 api, api 밖 사설 HTTP 목적지)은 요청마다 새로 연결한다. 그래서 새 proxy와 옛 api가 섞인 동안에도 문제는 없다. HTTPS 목적지는 CONNECT라 상관없다.
- **운영자가 할 일: 동시에 여는 터널이 많은 설치는 egress 컨테이너 메모리 설정(`mem_limit`)이 터널 수에 맞는지 본다**(JeongJaeSoon/werft#3017). 터널 하나의 큐는 방향마다 4 MiB에서 읽기를 멈추지만, Bun 1.3.14에서는 읽기 이벤트 하나 안에서 그보다 더 들어올 수 있다. 시험에서 잰 터널 하나의 큐 정점은 82.9 MiB였다(macOS, 30초). 터널마다 4 MiB 둘에 읽기 한 번의 넘침(재현에서 80 MiB대)이 더해질 수 있고, 느린 상대가 들고 있는 동안은 터널끼리 합쳐진다.
- **운영자가 할 일: 개인 대화(Slack DM) 받기가 설치 단위가 아니라 에이전트 단위 설정이 된다. 설치 둘 가운데 하나에서만 DM을 꺼 둔 에이전트는 올린 뒤 개인 대화가 모두 꺼진다**(JeongJaeSoon/werft#2978). 올린 뒤 그런 에이전트의 개인 대화 설정을 확인하고, 업그레이드하는 동안에는 DM 켜기·끄기를 바꾸지 않는다. 자세한 것은 아래 "운영자가 할 일"의 같은 항목에 있다.
- **운영자가 할 일: 올리는 순서. api를 web과 conversation runtime보다 먼저, control-host를 worker보다 먼저 올리고, api와 scheduler는 함께 올린다**(JeongJaeSoon/werft#2973, JeongJaeSoon/werft#2978, JeongJaeSoon/werft#3009, JeongJaeSoon/werft#3016, JeongJaeSoon/werft#3021). egress proxy와 api는 어느 순서로 올려도 된다(JeongJaeSoon/werft#2991, JeongJaeSoon/werft#3049).
  - 올리기 전에 도는 턴이 끝나기를 기다린다. 업그레이드는 도는 턴을 기다려 주지 않아, 끊긴 턴은 `outcome_unknown`이 되고 그 세션은 `recovery_required`가 된다. 잇는 법은 `v0.6.10` 절의 첫 항목과 같다.
  - 새 web이 옛 api 앞에 있으면 대화 탭이 턴 목록을 읽지 못하고, 에이전트 화면이 `dm_enabled`를 읽지 못한다.
  - 새 conversation runtime은 옛 api에 거절되어 30초 뒤 끝나고 재시작을 되풀이한다. api가 올라올 때까지 대화 턴이 돌지 않는다.
  - 새 scheduler가 한 번 시작하기 전까지 api가 보여 주는 작업 자리 수는 10이다. api는 `EXECUTION_SLOT_LIMIT`를 더는 읽지 않으므로 api에만 이 값을 준 설치는 scheduler에도 준다.
- **운영자가 할 일: Compose의 egress proxy와 conversation runtime 정의가 바뀌었다. Compose 파일을 고쳐 쓰는 설치는 아래를 옮긴다**(JeongJaeSoon/werft#2991, JeongJaeSoon/werft#3043, JeongJaeSoon/werft#3027, JeongJaeSoon/werft#3009, JeongJaeSoon/werft#2977).
  - egress proxy `mem_limit`이 `3072m`에서 `5120m`으로 올랐다(chart `egressProxy.resources.limits.memory`도 `5120Mi`). values나 Compose에서 이 값을 직접 정한 설치는 2048 MiB를 더한다(JeongJaeSoon/werft#2991).
  - egress proxy에 `WORKER_GATEWAY_URL`이 더해졌다(위 항목, JeongJaeSoon/werft#3043).
  - proxy 요청 본문 칸이 컨테이너 메모리에서 정해진다. 메모리가 약 4,050 MiB 아래면 시작 로그에 경고가 남는다(JeongJaeSoon/werft#3027).
  - conversation runtime은 `mem_limit`에서 함께 돌릴 턴 수를 셈한다((limit − 512 MiB) ÷ 250 MiB, 기본 `2560m`에서 8). 더 돌리려면 메모리를 올린다(JeongJaeSoon/werft#3009).
  - reconciler 주석만 바뀌었다. `Orphan session reconciliation completed` 로그에 건 monitor는 `Expired lease reconciliation completed`로 옮긴다(JeongJaeSoon/werft#2977).
- **운영자가 할 일: migration `0474`부터 `0480`까지 7개가 돈다. 표를 다시 쓰지 않는다**(JeongJaeSoon/werft#2982, JeongJaeSoon/werft#2978, JeongJaeSoon/werft#2973, JeongJaeSoon/werft#3009, JeongJaeSoon/werft#2991, JeongJaeSoon/werft#3016, JeongJaeSoon/werft#3024). 옛 image는 새 표와 칸을 읽지 않으므로 되돌릴 때 지울 것은 없다. 되돌릴 때는 앞선 release 파일로 `upgrade`를 다시 부른다. `lock_timeout`(30초)을 둔 migration(`0474`, `0475`, `0476`, `0478`)은 그 안에 잠금을 얻지 못하면 실패하고, 그때는 migrate를 다시 돌린다. `0474`와 `0480`은 색인을 `CONCURRENTLY`로 만들고, 도중에 끊기면 migrate를 다시 돌려 남은 무효 색인을 지우고 다시 만든다.
  - `0474_web_turn_status_due`: `conversation_turns`에 nullable 칸 `requeued_at`을 더하고(`lock_timeout` 30초), 웹 DM 턴의 부분 색인을 transaction 없이 `CONCURRENTLY`로 만든다(JeongJaeSoon/werft#2982).
  - `0475_agent_dm_enabled`: `agents`에 상수 기본값 칸 `dm_enabled`를 더하고(`lock_timeout` 30초) DM binding에서 처음 값을 정한다(JeongJaeSoon/werft#2978).
  - `0476_turn_permit_read_tools`: `conversation_turn_permits`에 nullable 칸 `read_tools`를 더하고 기본값을 빈 목록(`SET DEFAULT '{}'`)으로 둔다(`lock_timeout` 30초). 옛 줄은 null로 남고, 기본값은 새 줄에만 들어간다. 행을 다시 쓰지 않는다(JeongJaeSoon/werft#2973).
  - `0477_conversation_runtime_reports`: runtime이 알린 동시 턴 수를 두는 한 행짜리 새 표다. `lock_timeout`은 없고 기존 표를 잠그지 않는다(JeongJaeSoon/werft#3009).
  - `0478_provider_usage_first_header`: `provider_usage`에 nullable 칸 `first_header_ms`를 더한다(`lock_timeout` 30초, JeongJaeSoon/werft#2991).
  - `0479_execution_seats`: scheduler가 적는 작업 자리 수를 두는 한 행짜리 새 표다. `lock_timeout`은 없고 기존 표를 잠그지 않는다(JeongJaeSoon/werft#3016).
  - `0480_egress_denials_kept`: `egress_denials`의 색인 둘을 transaction 없이 `CONCURRENTLY`로 만든다. `lock_timeout`은 없고 쓰기를 막지 않는다(JeongJaeSoon/werft#3024).
- **알려진 문제: 2,000 규모 측정에서 결과를 모르는 채 끝난 turn(`outcome_unknown`)이 690으로, 아직 0이 아니다**(JeongJaeSoon/werft#3031). 재는 도구는 JeongJaeSoon/werft#3031이다. main `cea0b467`(JeongJaeSoon/werft#3043, JeongJaeSoon/werft#3049 전) 판을 한 머신(macOS, 18코어, 64 GiB)에서 가짜 worker 2,000 세션, 세션마다 60초 턴 3번, 420초, proxy 연결 256, api 풀 10(주 8, heartbeat 2)으로 쟀다. 앞 측정의 1,228에서 줄었다. 이 판의 proxy 줄 고침(JeongJaeSoon/werft#3043)이 든 판은 아직 재지 않았다.

이 판은 2,000 규모를 향해 DB와 egress proxy의 병목을 줄인다. DB 알림은 commit 뒤 역할마다 전용 연결 하나로 보내고(JeongJaeSoon/werft#3042), heartbeat는 전용 연결 둘에서 한 문장으로 보내며(JeongJaeSoon/werft#3039), 넘길 것이 없는 1초 묻기는 세션 행을 잠그지 않는다(JeongJaeSoon/werft#3038). scheduler는 도는 실행을 목록 한 번으로 훑는다(JeongJaeSoon/werft#3041). egress proxy는 worker의 제어 요청을 따로 줄 세우고 연결을 쌓인 바이트로 세며(JeongJaeSoon/werft#3043), 모든 모델 호출은 거절 대신 차례를 기다린다(JeongJaeSoon/werft#2991). 터널 하나가 메모리를 끝없이 쓰던 문제를 고쳤다(JeongJaeSoon/werft#3017). 턴 시간을 넘긴 turn은 실패하지 않고 새 turn으로 이어 가고(JeongJaeSoon/werft#3021), 긴 일 70%를 지워 긴 일은 기다리는 짧은 일이 있을 때만 그 뒤에 선다(JeongJaeSoon/werft#2985, JeongJaeSoon/werft#3018, JeongJaeSoon/werft#3037). 에이전트마다 개인 대화를 켜고 끄고(JeongJaeSoon/werft#2978), 대화 탭에서 턴 상세와 판단 까닭을 보며(JeongJaeSoon/werft#2973), 세션 기록에 egress proxy가 막은 주소가 보인다(JeongJaeSoon/werft#3024). 이 판에는 migration `0474`부터 `0480`까지가 있다. 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **egress proxy가 터널 하나에 메모리를 끝없이 쓰던 문제를 고쳤다**(JeongJaeSoon/werft#3017). `v0.1.0`부터 `v0.6.10`까지 영향을 받는다.
  - 세션과 상대 서버가 터널 양쪽에서 함께 보내고 느리게 읽으면, proxy가 빠른 쪽 읽기를 멈추지 못해 보낼 데이터를 계속 쌓았다. proxy가 메모리 부족으로 죽으면 모든 세션의 바깥 호출이 끊긴다.
  - 이제 쌓인 양이 방향마다 4 MiB에 닿으면 읽기를 멈춘 채로 두고, 느린 쪽이 읽는 만큼만 흐른다. 연결을 거절하거나 끊지 않는다.
  - 다만 Bun 1.3.14에서는 읽기 이벤트 하나 안에서 큐가 4 MiB를 수십 MiB 더 넘을 수 있다(macOS 재현 정점 83 MiB). 넘은 양이 계속 쌓이지는 않는다.
  - 할 일은 없다. egress proxy 이미지를 올리면 된다.

### 운영자가 할 일

- **authorizer에 닿지 못하거나 authorizer가 5xx를 준 장애는, 이제 모든 route에서 "egress token refused"가 아니라 "authorizer unreachable" 503(retry-after 있음)으로 보인다. 이 문구로 경보나 대시보드를 걸어 두었다면 바꾼다**(JeongJaeSoon/werft#3029). 설정과 마이그레이션은 없고, egress-proxy만 올리면 된다.
  - 응답 본문은 `authorizer_unreachable: egress authorizer unreachable, so the call was not sent; retry in a few seconds`이고, retry-after는 1초다. authorizer가 429를 주면 같은 문구로 답하고, authorizer가 보낸 retry-after는 1~4초로 맞춘다. 1~6자리 정수가 아닌 retry-after는 1초다.
  - authorizer의 200 답 body가 도중에 끊기거나 authorizer timeout을 넘겨도 같은 장애(503 "authorizer unreachable")다.
  - egress-proxy 로그에서는 장애가 `Egress authorizer unreachable`로 남는다. 전에 5xx에 찍히던 `Egress authorizer failed`는 없어진다. authorizer가 400이나 404를 주거나 읽을 수 없는 답을 주면 전처럼 거절(503 "egress token refused")이고, 로그는 `Egress authorizer answered something unusable`이다.
  - authorizer가 3xx를 주면 따라가지 않고 거절(503 "egress token refused")이며, 로그는 `Egress authorizer redirected`로 따로 남는다. authorizer 주소 설정이 틀린 신호이니 주소를 고친다.
  - authorizer가 실제로 거절한 답(401, 403, 409)은 전처럼 "egress token refused"다.
- **egress proxy의 요청 본문 칸이 컨테이너 메모리에서 정해진다**(JeongJaeSoon/werft#3027). 지금까지는 object store 512 MiB, 모델 호출 512 MiB, 그 밖 128 MiB로 고정이었다.
  - proxy가 시작할 때 cgroup 메모리를 읽고, 여유 512 MiB를 남긴 나머지에서 세 칸을 4:4:1로 낸다. Compose `mem_limit: 5120m`과 chart 기본 `5120Mi`에서는 object store 512 MiB, 모델 호출 492 MiB, 그 밖 123 MiB다. 모델 호출과 그 밖 칸은 조금 작아진다. 메모리가 정해지지 않았거나 읽을 수 없으면 예전 값 그대로다.
  - 메모리를 낮춘 설치는 칸이 작아진다(예: 3072 MiB에서 object store 512 MiB, 모델 호출 42 MiB, 그 밖 32 MiB). 칸마다 그 route 본문 하나의 가장 큰 크기(object store 512 MiB, 그 밖 32 MiB) 아래로는 내려가지 않는다. 이 때문에 메모리가 약 4,050 MiB 아래면 칸이 메모리를 넘어 시작 로그에 경고가 남는다.
  - 칸을 직접 정하려면 `EGRESS_BODY_ROOM_OBJECT_STORE_MIB`, `EGRESS_BODY_ROOM_MODEL_MIB`, `EGRESS_BODY_ROOM_OTHER_MIB`를 MiB 양의 정수로 준다. 준 칸만 바뀌고 나머지는 계산값이다. 그 칸 본문 하나의 가장 큰 크기보다 작게 주면 시작은 되지만 경고가 남고, 칸보다 큰 본문은 바로 거절된다.
- **긴 일 70%를 지웠다. 긴 일은 기다리는 짧은 일이 있을 때만 그 뒤에 선다**(JeongJaeSoon/werft#2985, JeongJaeSoon/werft#3018). 빈 slot이 있고 기다리는 짧은 일이 없으면 긴 일도, 양보했다가 돌아오는 세션도 바로 뜬다. 긴 일이 slot을 얼마나 쓰고 있는지는 따지지 않는다.
  - v0.6.10의 "긴 일은 실행 slot의 70%까지만 새로 받는다"와 "다른 긴 일이 이미 많이 돌고 있으면 빈 자리가 있어도 긴 일이 줄 때까지 기다릴 수 있다"는 이 판부터 맞지 않는다.
  - 짧은 일이 기다리면 짧은 일이 먼저 slot을 받는다. turn 끝에 slot을 다시 겨룰 때도 같다. 다음 turn이 줄에 서 있는 짧은 세션은 긴 일만 기다릴 때 slot을 지키고, 긴 세션의 slot은 기다리는 짧은 일이 다른 긴 일보다 먼저 받는다.
  - 마지막으로 끝난 turn이 긴 턴 시간(`queue_long_turn_sec`, 기본 300초) 넘게 돌았어도 그 세션을 긴 일로 본다. turn 끝에서도, 줄에서 기다릴 때도 같다. 다음 turn이 사람이 직접 보낸 것이면 짧은 일이다.
  - 같은 주인이 같은 곳에서 세션 여럿을 기다리게 해도 짧은 일이 긴 일보다 먼저 뜬다.
  - slot이 모두 찼을 때 기다리는 긴 일도 짧은 일과 똑같이 쉬는 worker를 멈추게 한다.
  - 설정 > 워크스페이스 > 실행 한도에서 **긴 일 칸**이 빠졌다. `queue_long_share_percent`는 더는 읽지 않는다. 저장된 값은 남아 있고 API도 이 키를 받지만, 두 릴리스 뒤에 지운다. 옛 web과 새 api가 섞인 동안에는 이 칸이 보여도 저장한 값에 효과가 없다.
  - 마이그레이션은 없고, scheduler와 api를 같이 올리면 된다.
- **모든 모델 호출은 거절 대신 차례를 기다린다**(JeongJaeSoon/werft#2991). egress proxy의 credential route가 자리(교환 256개)가 다 찼을 때 `503`을 바로 내지 않고 요청을 줄에 세운다. worker 하나 32개는 그대로이고, 넘으면 전처럼 20초 기다린 뒤 `503`이다. 대화의 판단·요약 호출은 이 줄에 서지 않고 바로 authorizer에 묻는다.
  - 차례는 모델 회사 한도 줄과 같다. 사람이 기다리는 호출(첫째 등급)이 먼저고, 같은 등급 안에서는 먼저 기다린 순이다. 엔진이 다시 보낸 요청은 줄의 제자리로 돌아온다.
  - 모델 호출이 기다리는 시간은 잡아 두는 시간과 같다. 대화 호출 120초, 작업 호출 첫째 등급 240초, 둘째 등급 120초다. 끝까지 자리가 나지 않으면 `503`과 `Retry-After`를 받는다.
  - 동시에 여는 교환 256개에 닿으면 줄에서 기다린다. 받아 둔 요청 본문은 세 칸으로 나눠 센다. object store 올리기 512 MiB, 모델 호출 512 MiB, 그 밖의 route(MCP, 저장소, 패키지, judgment) 128 MiB다. 길이를 밝히지 않은(chunked) 본문은 들어온 만큼 센다. 한 칸에 들어온 본문 바이트가 그 칸에 닿은 때에만 그 칸의 요청이 곧바로 `503`과 `Retry-After`를 받는다. 그래서 모델 호출은 모델 호출 본문만으로 512 MiB에 닿을 때에만 `503`을 받는다.
  - egress-proxy 메모리 상한이 2048 MiB 늘었다(Compose `mem_limit` `3072m`에서 `5120m`, chart `egressProxy.resources.limits.memory` `3072Mi`에서 `5120Mi`). Linux에서 네 번 잰 proxy 메모리가 받아 둔 본문 1바이트에 1.62~2.02바이트라 가장 큰 2.02를 넣어 셈했다. values에서 이 값을 직접 정한 설치는 2048 MiB를 더한다.
  - proxy 로그가 모델 회사의 429를 나눠 적는다. `Credential route` 줄의 `caught`가 `true`면 proxy가 잡아 두고 다시 물은 429, `false`면 엔진에 넘긴 429다. 기다리다 끝난 `503`은 `Credential route wait ended` 줄이고, `ended`가 `hold`면 잡아 두기 끝, `line`이면 자리 줄 끝이다.
  - migration `0478_provider_usage_first_header`가 `provider_usage`에 호출마다 첫 헤더까지 걸린 시간(ms) 칸을 더한다. 비어 있어도 되는 칸이고 표를 다시 쓰지 않는다. `lock_timeout`(30초)에 걸리면 migrate를 다시 돌린다. egress proxy와 api는 어느 순서로 올려도 된다.
- **자리가 모자랄 때 많이 쓰는 주인부터 먼저 내준다**(JeongJaeSoon/werft#2968). 설정 > 워크스페이스 > 실행 한도의 이름이 **먼저 내주는 기준**(`queue_owner_share_percent`, 기본 10%)으로 바뀌었다. 키와 기본값은 그대로다.
  - 기준보다 많이 쓰는 주인이 가진 자리는, 기준보다 적게 쓰는 다른 주인이 기다리면 자리 지키는 시간을 기다리지 않고 turn이 끝날 때 바로 내준다. 기준과 같게 쓰는 주인은 내주는 쪽도 받는 쪽도 아니다.
  - 많이 쓰는 주인끼리만 기다릴 때도 쉬는 worker를 멈춰 자리를 비워, 기다리던 세션이 끝없이 밀리지 않는다. 이 기준은 누구의 세션도 거절하지 않는다.
  - 마이그레이션은 없고, scheduler와 api를 같이 올리면 된다.
- **턴 시간(`MAX_TURN_SECONDS`, 기본 3600초)을 넘긴 turn이 실패하지 않고 새 turn으로 이어 간다. control-host를 worker보다 먼저 올린다**(JeongJaeSoon/werft#3021). 설정 키와 기본값은 그대로이고, 새 판의 worker부터 적용된다. 마이그레이션은 없다.
  - 턴 시간을 넘긴 turn은 돌고 있는 도구 호출과 모델 요청을 마친 뒤 다음 도구 호출 앞에서 멈추고 `interrupted`(`ran_long`)로 끝난다. 같은 worker가 새 `queued` turn으로 사람 없이 이어 간다. 멈춤 자체는 실행 slot을 놓지 않는다. 다만 이어 가는 turn이 시작될 때, 그 세션이 checkpoint로 덮여 있으면 줄 선 다른 세션에 slot을 넘길 수 있다. 그 세션에 먼저 줄 선 메시지가 있으면 그 turn이 먼저 돈다.
  - 콘솔의 단계에는 "시간이 길어 이어 감"으로 보이고, 세션 이벤트에 `system`(`subtype: "turn_ran_long"`, `continued_by`)이 남는다. 입력의 receipt는 `succeeded`이고 실패로 세지 않는다. 멈출 때 실행되지 않은 도구 호출은 `tool_result` 이벤트에 `tool_result.not_run: true`가 실리고, 콘솔 대화에서 "실패"가 아니라 "실행 안 함"으로 보인다. 실행 slot을 넘겨주려고 멈춘 turn도 같다. 멈추기 전에 실제로 돌다 실패한 호출은 전처럼 "실패"다. 이 표시는 새 판의 worker가 싣는다. 앞선 worker가 보낸 이벤트에는 없어 전처럼 "실패"로 보인다.
  - 멈출 수 없는 turn(배경 작업이 남았거나 checkpoint를 뜰 수 없는 turn)은 실패하지 않고 계속 돌며, 다음 도구 호출마다 다시 본다. 사람의 답을 기다리는 turn도 이 시간으로는 끝나지 않는다. 응답도 도구 출력도 없이 멈춘 turn은 전처럼 멈춘 턴 설정(`turn_stall_after_sec`, 기본 1800초)이 끝낸다.
  - 입력이 engine에 가기 전에 이 시간이 찬 turn은 전처럼 `failed`(`turn_timeout_before_input`)다. `turn_timeout`으로 실패를 세던 알림이 있으면, 이제 그 값은 입력을 확인하지 못한 채 시간이 찬 turn에만 나온다.
  - 새 worker가 앞선 control-host와 섞여 도는 동안(control-host만 되돌린 때)에는 시간을 넘긴 turn이 `interrupted`로 끝나고 이어 가는 turn이 생기지 않는다. checkpoint 저장이 된 경우 일은 checkpoint에 남고 다음 메시지가 이어 간다. 앞선 worker는 새 control-host 아래에서도 전처럼 `failed`(`turn_timeout`)로 끝낸다.
- **API가 보여 주는 작업 자리 수를 scheduler가 DB에 적은 값에서 읽는다**(JeongJaeSoon/werft#3016). API와 scheduler를 함께 올린다. 새 scheduler가 한 번 시작해야 API가 보여 주는 작업 자리 수가 설정값과 맞는다. 그 전에는 10으로 보인다.
  - API는 이제 `EXECUTION_SLOT_LIMIT`를 읽지 않는다. API에만 이 값을 준 설치는 scheduler에도 준다.
  - `EXECUTION_SLOT_LIMIT`가 없어도 프로세스는 멈추지 않고 10으로 돈다. 값이 잘못되면 scheduler만 멈추고, API readiness는 이 값을 더 이상 검사하지 않는다.
  - 값을 바꾸면 scheduler를 다시 시작해야 반영된다.
  - `/v1/limits`에 선택 필드 `execution_seats_basis`가 생겼다.
- **턴 양보는 긴 턴 시간(`queue_long_turn_sec`, 기본 300초)을 넘게 돈 turn에, 10초 넘게 기다린 짧은 세션을 위해서만 요청한다. 긴 일은 최근 24시간 안에 마지막으로 끝난 turn 하나로만 가른다**(JeongJaeSoon/werft#3037). 마이그레이션은 없고, 되돌리면 앞의 판정으로 돌아간다.
  - `turn_yield_after_sec`(양보 기준 시간)와 `queue_long_session_sec`(긴 세션 시간)는 더는 읽지 않는다. 저장된 값은 남아 있고 API도 두 키를 받지만 아무 효과가 없다. 두 릴리스 뒤에 지운다. 기본값 그대로인 설치에서는 양보를 요청하는 때가 1800초(옛 `turn_yield_after_sec` 기본)에서 300초(`queue_long_turn_sec` 기본)로 당겨진다. 양보를 늦추거나 당기려면 `queue_long_turn_sec`을 바꾼다. 이 값은 줄에서 긴 일을 가르는 시간이기도 하다.
  - 요청받는 turn은 slot을 가장 많이 쓰는 주인의 turn부터, 같으면 최근 30분 안에 양보하지 않은 세션의 turn부터, 그다음 일이 가장 늦게 들어온 turn부터 고른다. 전처럼 가장 오래 돈 turn부터 고르지 않는다.
  - 짧은 turn만 잇달아 도는 세션은 합쳐서 오래 돌아도 짧은 일로 서고 양보 요청도 받지 않는다.
  - 앞선 판의 웹 화면이 남아 있는 동안에는 두 설정 줄이 보이고 저장도 되지만 효과가 없다.
- **conversation runtime이 함께 돌리는 턴 수를 컨테이너 메모리에서 셈한다**(JeongJaeSoon/werft#3009). 시작할 때 cgroup 메모리 limit을 읽어 (limit − 512MiB) ÷ 250MiB개를 함께 돌리고, 쉬는 주제 세션도 그만큼 둔다.
  - 기본 2560Mi(chart의 `conversationRuntime.resources`, Compose의 `mem_limit`)는 지금처럼 8이다. 더 돌리려면 메모리를 올린다(8Gi면 30). limit을 읽지 못하면 8, 762Mi 아래면 1이고, 시작 로그 `conversation_runtime.turns_at_once`에 까닭이 남는다.
  - api를 conversation runtime보다 먼저 올린다. 새 runtime은 턴을 물을 때 셈한 수를 함께 보내는데, 옛 api는 그 필드를 모르는 요청으로 거절하고 runtime은 영구 오류로 30초 뒤 끝난다. 재시작 정책이 다시 띄우므로 api가 다 올라오면 풀리지만, 그동안 대화 턴이 돌지 않는다.
  - 실행 한도 화면의 대화 칸 아래에 runtime이 마지막으로 알린 수와 그 시각이 보인다. 값은 DB에 두므로 api가 여럿이어도, 턴이 모두 오래 돌아 runtime이 턴을 묻지 않는 동안에도 같은 값이 보인다. 대화 칸이 그보다 크면 넘는 칸은 판단만 쓴다. runtime이 한 번도 알리지 않았거나 옛 runtime이면 모름으로 보인다.
- **egress proxy의 forward proxy(3128)가 연결을 개수 256이 아니라 쓰는 자원으로 세고, worker가 control API로 보내는 요청을 따로 줄 세운다**(JeongJaeSoon/werft#3043). egress proxy 이미지를 올리면 된다. Compose와 chart는 따로 할 일이 없다.
  - 한 번에 처리하는 연결 수는 proxy 프로세스가 열 수 있는 파일 수의 4분의 1이다. 시작 로그 `Egress proxy listening`의 `max_connections`와 `open_files`로 확인한다. `open_files`가 1024이면 연결 수가 전과 같은 256이므로, 컨테이너의 열 수 있는 파일 수(nofile)를 올린다.
  - 느린 상대 때문에 쌓인 바이트는 모든 연결을 합쳐 2,048 MiB까지 둔다. 거기에 닿으면 거절하지 않고 읽기를 멈춘다. 메모리 설정은 바꿀 것이 없다.
  - 자리를 기다리던 연결이 20초 뒤 `503`을 받던 동작이 없어졌다. 이제 자리가 나거나 worker가 연결을 끊을 때까지 기다린다. `503`(`too many connections from this client`, `proxy is at its connection limit`)은 기다리는 줄까지 찬 뒤에 온 연결만 받는다. 20초 `503`을 세던 경보가 있으면 고친다.
  - proxy가 `WORKER_GATEWAY_URL`을 새로 읽는다. scheduler가 worker에게 주는 값과 같아야 한다. 자기 manifest나 Compose 파일로 proxy를 띄우는 설치는 이 값을 proxy에도 넘긴다. 없으면 전처럼 모든 요청이 한 줄에 서고 시작 로그에 경고가 남는다.
- **엿들은 글 판단은 채널의 시간당 판단 수로 막지 않는다. 비용은 팀의 월 예산이 지킨다**(JeongJaeSoon/werft#3002). 채널 binding의 `m1_judgments_per_hour`로 판단 비용을 묶어 두었다면, 올리기 전에 그 에이전트를 맡은 팀의 월 예산을 확인한다.
  - 판단 수는 계속 세어, 지난 한 시간에 판단을 덜 받은 채널부터 판단한다. 판단 기록의 이유 `rate_limited`는 이전 판이 남긴 기록에만 있다.
  - API는 `m1_judgments_per_hour`를 받아 저장하지만 어디에도 쓰지 않는다. 콘솔 Slack 탭 채널 표에서 그 칸을 뺐다. 계약과 DB 칸은 다음 릴리스 뒤에 지운다.
  - 대화 칸(`conversation_slots`)이 모자라면 판단은 기다리는 부른 turn뿐 아니라 에이전트가 끼어 든 스레드에 사람이 단 답글의 turn에도 칸을 남긴다. 엿들은 글의 turn에는 남기지 않는다.
  - 롤링 업그레이드 중 옛 API가 남긴 `rate_limited` 묶음의 글은 새 API가 다음 묶음에 넣어 판단한다.
- **역할마다 DB 연결이 하나 는다**(JeongJaeSoon/werft#3042). api, scheduler, reconciler, slack이 트랜잭션의 알림을 commit 뒤에 보내는 연결을 풀 밖에 하나씩 둔다(`werft:api-notify`, `werft:scheduler-notify` 등). 기본값 설치는 올릴 때 할 일이 없다. 연결 수가 빠듯한 DB는 `max_connections`와 견준다.
  - Helm 기본값으로 늘 열려 있을 수 있는 연결이 48에서 53으로, Compose는 35에서 39로 는다. api replica 하나는 15, slack은 10이다. Compose의 scheduler는 설치가 살피는 서비스의 주소를 읽는 연결(`werft:inspected-addresses`)을 하나 더 두어 8이다. 이 연결은 JeongJaeSoon/werft#2650부터 있었고, 앞선 판의 Compose 합 34는 이를 세지 않은 값이다.
  - 알림 전용 연결이 역할마다 하나 늘어, 모두 켠 최악 합(대화 런타임, metrics, 겹친 job 포함)이 90에서 95가 된다. 기본 `max_connections` 100에서 superuser 몫 3을 빼면 여유가 2개뿐이다. 이렇게 쓰는 설치는 `max_connections`를 120 이상으로 올린다.
  - 알림이 commit과 따로 나간다. commit 직후 프로세스가 죽으면 그 알림은 빠지고, 읽는 쪽이 주기로 다시 읽어 메운다. 웹의 세션 이벤트는 최대 15초, 쉬는 worker의 다음 입력은 최대 5초 늦을 수 있다.
- **Slack에서 Werft 안내는 작은 회색 줄 하나로 보이고, "AI 에이전트" 꼬리줄이 붙지 않는다**(JeongJaeSoon/werft#2966). 올리는 것 말고 따로 할 일은 없다. 마이그레이션은 없다.
- **에이전트마다 개인 대화(Slack DM) 받기를 켜고 끄는 설정이 생긴다**(JeongJaeSoon/werft#2978). 새 API `PUT /v1/agents/{id}/dm/settings`로 바꾸고, 그 에이전트를 관리하는 사람(워크스페이스 admin과 에이전트 admin)만 바꿀 수 있다. API 키로는 바꾸지 못한다.
  - api를 web보다 먼저 올린다. 에이전트 응답에 필수 칸 `dm_enabled`가 더해져, 새 web은 옛 api의 응답을 읽지 못한다.
  - migration 하나가 `agents`에 `dm_enabled` 칸을 더하고 처음 값을 정한다. 살아 있는 DM binding 줄 가운데 하나라도 `off`면 꺼짐, 그 밖(Slack 설치가 없는 에이전트 포함)은 켜짐이다. 옛 image는 그 칸을 읽지 않으므로 되돌릴 때 지울 것은 없다. 두 릴리스 동안 DM binding 줄의 `mode`에도 같은 값을 쓰므로, 되돌려도 옛 서버는 같은 설정을 읽는다.
  - migration `0475_agent_dm_enabled`는 `agents`에 열 하나를 더한다(기본값이 상수라 행을 다시 쓰지 않는다). `lock_timeout` 30초 안에 잠금을 얻지 못하면 실패하고, 그때는 migrate를 다시 돌리면 된다.
  - 설치 둘 중 하나만 DM을 꺼 둔 에이전트는 올린 뒤 개인 대화가 꺼진다.
  - 업그레이드하는 동안에는 DM 켜기/끄기를 바꾸지 않는다. 바꿨다면 업그레이드 뒤 에이전트의 개인 대화 설정을 확인한다.
  - 끄면 아직 시작하지 않은 DM 대화 턴을 끝내고 그 스레드에 "지금 개인 대화를 받지 않아요" 줄을 단다. 이미 돌고 있는 일은 끝까지 간다. 꺼진 동안 온 DM에는 턴도 세션도 만들지 않고, 쓴 사람에게 같은 줄을 하루에 한 번 단다.
- **대화 탭의 줄을 누르면 턴의 상세가 열리고, 줄은 판단 까닭과 읽은 도구의 이름을 보인다**(JeongJaeSoon/werft#2973). api를 web보다 먼저 올린다. 턴 목록 응답에 꼭 있는 칸(`place`, `decision_reason`, `read_tools`, `withheld`)이 생겨, 새 web과 옛 api가 섞이면 대화 탭이 목록을 읽지 못한다.
  - migration이 `conversation_turn_permits`에 `read_tools` 칸을 더한다. 잠금은 짧고 옛 줄은 null로 남는다. 옛 줄의 턴은 읽은 도구를 "알 수 없음"으로 보인다. 이전 이미지로 되돌려도 된다. 이전 이미지는 이 칸을 읽지 않는다.
  - 상세(`GET /v1/agents/{id}/conversation-turns/{turn_id}`)는 Slack 글을 열 때마다 Slack에서 읽고 남기지 않는다. 비공개 채널과 DM의 글·답·까닭은 그 대화에 참여한 사람에게만 보이고, 관리자에게는 가린 까닭을 보인다.
- **runtime 종류(`runtime.kind`)의 `pi_coding_agent`는 이번 릴리스에서도 계약에 남고, 다음 릴리스에서 빠진다**(JeongJaeSoon/werft#3015). 이번에 올릴 때 할 일은 없다.
  - 이 값을 쓰는 엔진은 없다. 이번 판은 그 값을 읽기만 하고 실행하지 않는다. 웹 콘솔에서 이 값으로만 닿던 화면 갈래는 지웠다.
  - 다음 릴리스에서는 API와 worker protocol의 열거값에서 이 값이 빠진다. 이 값을 열거형으로 받는 API 클라이언트는 그때 새 `docs/openapi.json`으로 다시 생성한다.
- **reconciler가 옛 pod 방식의 orphan 세션 회수를 하지 않고, API는 heartbeat마다 `workers` 표에 행을 쓰지 않는다**(JeongJaeSoon/werft#2977). 올릴 때 할 일은 `Orphan session reconciliation completed` 로그에 건 monitor를 옮기는 것뿐이다.
  - 이 로그는 더 나오지 않는다. 저장소 장애 뒤 수렴은 `Expired lease reconciliation completed`의 `fields.fenced_count`·`fields.ended_count`로 본다.
  - 세션은 worker가 gateway로 붙을 때만 pod를 갖고, 그 세션은 lease 회수가 맡는다. 옛 회수가 맡던, gateway 없이 pod에 묶인 세션은 남아 있지 않다.
  - `workers` 표는 한 릴리스 동안 남는다. 롤링 업그레이드 중 옛 API가 heartbeat를 쓸 곳이 있어야 해서다. 다음 migration이 이 표를 지운다.
- **egress proxy가 막은 주소를 실행 시도가 끝나도 지우지 않고, 세션 기록에 "막은 주소" 줄로 보인다**(JeongJaeSoon/werft#3024). `egress_denials`의 행은 워크스페이스의 감사 기록 보존 기간(`audit_retention_days`)이 지나면 reconciler가 지운다. 그때까지 표가 자란다. 실행 시도 하나에 50행까지다.
  - migration은 transaction 없이 `egress_denials`의 인덱스 둘을 `CREATE INDEX CONCURRENTLY`로 만든다. 쓰기를 막지 않는다. 이전 이미지로 되돌려도 된다. 이전 이미지는 실행 시도가 끝날 때 그 시도의 행을 지운다.
  - 줄은 워크스페이스 관리자와 그 에이전트의 관리자에게만 보인다(`GET /v1/sessions/{id}/egress-denials`). 새 web과 옛 api가 섞이면 줄이 보이지 않을 뿐이다.

## v0.6.10

- **운영자가 할 일: 올리기 전에 도는 턴이 끝나기를 기다린다. 올리는 동안 끊긴 턴은 `abandon` 뒤 resume으로 잇고, 첫 턴이라 checkpoint가 없으면 `start_fresh`로 잇는다.** 업그레이드는 도는 턴을 기다려 주지 않는다.
  - 콘솔이나 API에서 `running` 턴이 0인지 본다. `backup --stop`이나 upgrade가 끊은 턴은 `outcome_unknown`이 되고, 그 세션은 `recovery_required`가 된다. 기록은 남는다.
  - `abandon` 뒤 세션은 `stopped`이고 resume으로 잇는다. 첫 턴 도중 끊겨 커밋된 checkpoint가 없는 세션은 resume이 409 `CHECKPOINT_UNAVAILABLE`이므로 `start_fresh`로 잇는다. `start_fresh`는 끊기기 전 context를 이어받지 않는다.
- **깨지는 업그레이드 안내: 모델 자동 이전이 없어진다. 올리기 전에 연결의 사용할 모델에서 뺀 모델로 도는 에이전트를 고친다**(JeongJaeSoon/werft#2909). 그대로 올리면 그 에이전트의 세션은 다른 모델로 옮겨 가지 않고 다음 턴부터 멈춘다. 자세한 것은 아래 "운영자가 할 일"의 같은 항목에 있다.
- **운영자가 할 일: egress proxy와 api는 어느 순서로 올려도 된다. 업그레이드 문서의 순서(egress proxy → control-host → worker) 그대로 둘 다 올린다**(JeongJaeSoon/werft#2880, JeongJaeSoon/werft#2943, JeongJaeSoon/werft#2962). 응답 헤더 전에 끊긴 호출의 즉시 정산, 429 기록, 429 호출 잡아 두기는 둘 다 올린 뒤에 켜지고, 한쪽만 올라간 동안에는 전과 같이 동작한다.
  - proxy가 먼저면 그 창 동안 api 로그에 끊긴 호출 정산 요청의 400이 보일 수 있다. 정산은 전처럼 reconciler가 하니 운영자가 손댈 것은 없다.
  - egress proxy만 `v0.6.9`로 남으면 모델 회사의 429가 전처럼 엔진에 넘어가, 엔진이 다시 시도를 다 쓰면 그 턴은 실패한다.
- **운영자가 할 일: api와 slack 역할을 함께 올리고, Slack 대화가 한산한 때 올린다**(JeongJaeSoon/werft#2907, JeongJaeSoon/werft#2956, JeongJaeSoon/werft#2965).
  - `v0.6.9` slack replica가 섞여 도는 동안에는 에이전트가 낀 스레드의 사람 답글이 2분 뒤 판단 없이 버려질 수 있다. 새 판은 그 답글을 판단될 때까지 기다리지만, 판단자가 답글을 잡은 지 2분 안에 판단을 쓰지 못하면 `v0.6.9` replica가 그 답글을 버린다.
  - `v0.6.9` slack 역할이 받은 멘션은 runtime이 없을 때 30분을 기다리지 않고 옛 규칙대로 약 100초 뒤 `세 번 시도했지만 답하지 못했어요`로 끝난다. 새 판이 넣은 멘션도 `v0.6.9` slack 역할은 180초 넘게 기다리면 실패로 끝낸다.
- **운영자가 할 일: api를 web보다 먼저 올린다. 올린 뒤 열어 둔 콘솔 탭은 새로 고친다**(JeongJaeSoon/werft#2887, JeongJaeSoon/werft#2888, JeongJaeSoon/werft#2890, JeongJaeSoon/werft#2891, JeongJaeSoon/werft#2950, JeongJaeSoon/werft#2963). 새 web이 옛 api 앞에 있으면 실행 한도 화면이 새 설정을 읽지 못하고, 기본 설치 스위치를 쓸 수 없고, 운영 화면의 실행 대기열 그래프가 빠진다.
- **운영자가 할 일: migration `0460`부터 `0473`까지 14개가 돈다. 표를 다시 쓰지 않는다. `turns`, `conversation_calls`, `conversation_judgments`에 오래 열린 transaction이 없을 때 올린다**(JeongJaeSoon/werft#2889, JeongJaeSoon/werft#2907, JeongJaeSoon/werft#2927, JeongJaeSoon/werft#2931, JeongJaeSoon/werft#2935, JeongJaeSoon/werft#2920, JeongJaeSoon/werft#2925, JeongJaeSoon/werft#2943, JeongJaeSoon/werft#2934, JeongJaeSoon/werft#2950, JeongJaeSoon/werft#2959, JeongJaeSoon/werft#2963, JeongJaeSoon/werft#2962). `v0.6.9`에서 올린 시험 설치에서는 14개가 합쳐 약 2초에 끝났고 잠금 대기는 없었다. 옛 image는 새 표와 칸을 읽지 않으므로 되돌릴 때 지울 것은 없다. 아래 항목에 따로 적지 않은 migration은 이렇다.
  - `0460_turn_boundary_stop`: `turns`에 nullable 칸 셋과 검사 하나를 더한다. 검사는 `NOT VALID`로 더한 뒤 따로 `VALIDATE`해 쓰기를 막지 않는다. 칸을 더할 때 `lock_timeout`이 없어, `turns`에 열린 transaction이 있으면 끝날 때까지 기다린다.
  - `0461_judgment_tallies_stale_count`와 `0462_judgment_tallies_crowded_count`: `judgment_channel_tallies`에 상수 기본값(0) 칸을 하나씩 더해 행을 다시 쓰지 않는다. `lock_timeout`이 없어 그 표에 열린 transaction이 있으면 끝날 때까지 기다린다.
  - `0463_conversation_calls_requester_open_idx_drop`: 더는 읽지 않는 `conversation_calls`의 색인 하나를 `CONCURRENTLY`로 지워 쓰기를 기다리지 않는다. 앞선 control-host로 되돌리면 그 판은 색인 없이 같은 값을 센다. 표가 클수록 느리다.
  - `0464_turn_sent_by_person`: `turns`에 상수 기본값(`false`) 칸 하나를 더해 행을 다시 쓰지 않는다. `lock_timeout`이 없어 `turns`에 열린 transaction이 있으면 끝날 때까지 기다리고, 그동안 뒤에 오는 `turns` 쓰기도 함께 기다린다. 시험 설치에서는 잠금을 바로 얻었다.
  - `0465_view_marks`: 사람마다 홈 화면을 마지막으로 본 때를 두는 새 표다.
  - `0468_judgment_waiting_until`: `conversation_judgments`와 `judgment_batches`에 nullable 칸을 하나씩 더한다. `lock_timeout`이 없다.
  - `0472_execution_queue_samples`: 실행 대기열 길이를 분마다 한 줄 두는 새 표다(아래 항목).
  - `lock_timeout`을 둔 것은 `0469_default_install`(5초), `0470_turn_from_person_message`와 `0473_provider_wait`(30초)다. 그 안에 잠금을 얻지 못하면 실패하고, 그때는 migrate를 다시 돌린다. `0466_home_timeline_indexes`는 색인을 `CONCURRENTLY`로 만든다.
- **운영자가 할 일: scheduler가 실행 대기열 길이를 분마다 기록한다. 할 일은 없다**(JeongJaeSoon/werft#2963). scheduler pass가 분마다 한 줄(줄에 선 세션 수, 쓴 실행 slot 수, 동시 실행 slot 수)을 `execution_queue_samples`에 쓰고, 24시간 지난 줄을 지운다. 운영 화면 개요의 실행 대기열 칸 아래에 최근 24시간 그래프가 생긴다. 운영자만 본다. `v0.6.9` scheduler가 도는 동안과 scheduler가 멈춘 분은 기록이 없어 그래프에 빈칸으로 보인다. 설정 키는 없다.

이 판은 실행 slot과 대화 칸이 찼을 때 일을 실패시키지 않고 줄에 세운다. 사람이 부른 멘션과 에이전트가 낀 스레드의 답글은 runtime이 없으면 30분까지 기다리고, 그 안에 답하지 못한 멘션은 `답을 만드는 쪽이 오래 멈춰 있어 답하지 못했어요. 잠시 뒤 다시 불러 주세요` 한 줄로 끝난다(JeongJaeSoon/werft#2965). 부른 멘션이 10초 넘게 차례를 기다리면 스레드에 `앞선 요청을 처리하고 있어요. 곧 답할게요`를 한 번 남긴다(JeongJaeSoon/werft#2954). 에이전트가 낀 스레드에 사람이 멘션 없이 단 답글은 시간이 지나도 버리지 않고 판단될 때까지 기다린다(JeongJaeSoon/werft#2956). 모델 회사가 429로 호출을 돌려보내면 egress proxy가 호출을 잡아 두고, 줄이 서 있는 동안 연결과 모델마다 0.25초에 하나씩 다시 보낸다. 기다려도 지나지 못하는 큰 호출은 바로 끝낸다(JeongJaeSoon/werft#2943, JeongJaeSoon/werft#2959, JeongJaeSoon/werft#2962). 사람의 답을 기다리는 턴은 늘 park해 실행 자리를 내놓는다. 답 없이 모두 만료된 요청의 세션은 거절로 끝나지 않고 일시 정지한 채 자리를 내놓았다가, 사람이 답하거나 메시지를 보내면 이어 간다(JeongJaeSoon/werft#2914, JeongJaeSoon/werft#2944, JeongJaeSoon/werft#2957). 오래 돈 턴은 다른 주인의 세션에 slot을 양보하고(JeongJaeSoon/werft#2889, JeongJaeSoon/werft#2891), 긴 일은 slot의 70%까지만 새로 받는다(JeongJaeSoon/werft#2887). 운영 화면에는 실행 대기열의 최근 24시간 그래프가 생긴다(JeongJaeSoon/werft#2963). 스킬과 워크스페이스 MCP 서버에 기본 설치를 두어 새 에이전트에만 붙인다(JeongJaeSoon/werft#2950). `v0.6.9` Release 본문의 알려진 문제(갓 뜬 worker가 turn 없이 slot을 내놓아 `queued` turn이 시작하지 못함)를 고쳤다(JeongJaeSoon/werft#2899). 이 판에는 migration `0460`부터 `0473`까지가 있다. 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **Claude 세션이 내장 MCP 서버 `werft`의 resource(설치된 판의 문서 페이지)를 사람에게 묻지 않고 목록으로 보고 읽는다**(JeongJaeSoon/werft#2919). 올리는 것 말고 따로 할 일은 없다.
  - 엔진의 `ListMcpResourcesTool`·`ReadMcpResourceTool`을 세션에 내주고, 엔진 규칙 `ListMcpResourcesTool(server:werft)`·`ReadMcpResourceTool(server:werft)`로 허용한다. plan 모드에는 이 규칙을 두지 않는다.
  - 다른 MCP 서버의 resource는 세션에 넘기지 않는다. 신뢰 도구가 있는 다른 플랫폼 서버도 이제 resource를 엔진에 내지 않는다. 지시문과 도구는 전과 같다.

### 운영자가 할 일

- **에이전트 하나의 대화 호출을 동시에 8개로 막던 상한을 없앤다**(JeongJaeSoon/werft#2917). 에이전트 하나가 여러 스레드에서 한꺼번에 불려도 거절 없이 돌고, 한꺼번에 도는 수는 설치 전체의 대화 칸(`conversation_slots`)만 정한다. 대화 칸을 8보다 크게 올려도 거절되지 않는다.
  - 끝을 모르는 호출(lease 안에 사용량 보고가 없던 호출)은 이제 그 에이전트가 아니라 설치 전체의 대화 칸 하나를 차지한다. turn 하나의 호출은 몇 개든 한 칸이다. 늦은 보고, 운영자의 `budget-unknown.ts resolve`, 또는 turn이 끝나고 호출을 연 지 1시간 뒤 reconciler의 정산이 칸을 푼다. 칸이 차서 turn과 판단이 오래 기다리면 reconciler 로그 `Budget reservations of unknown end held`를 보고 푼다.
  - reconciler 경고 `Conversation calls of unknown end hold an agent`는 그대로 에이전트마다 4개부터 난다. 여러 에이전트에 하나씩 흩어진 끝을 모르는 호출은 칸을 다 채워도 이 경고를 내지 않는다.
  - 설치 설정을 읽지 못하는 동안(다음 turn 요청이 503)에도 runtime이 계속 물으면 기다리는 turn은 끝나지 않는다. 전에는 그 동안 15~30초 뒤 실패로 끝났다.
  - 판단은 주제의 자리(진행 중 호출, M1 판단)가 찬 부른 turn을 위해 칸을 비워 두지 않는다. 그 turn은 자리가 빌 때까지 어차피 돌 수 없다.
  - 옛 api가 섞여 있는 동안 그 api는 에이전트마다 8개를 그대로 세어 거절하고, 끝을 모르는 호출을 칸에 세지 않는다. 모든 api를 올린 뒤에야 새 셈이 온전히 지켜진다.
- **자리가 없는 대화 turn을 실패로 끝내지 않고 줄에서 기다리게 한다**(JeongJaeSoon/werft#2907). runtime이 다른 turn으로 다 찼거나, 대화 칸이 다 찼거나, 같은 스레드에서 다른 호출이 도는 동안 들어온 turn은 차례가 오면 돈다. 전에는 30초 뒤 실패로 끝나 멘션에는 `세 번 시도했지만 답하지 못했어요`가 나가고, 사람이 부르지 않은 turn은 버려졌다. 이제 그 문구는 turn을 받을 runtime이 마지막으로 turn을 물은 뒤 15~30초 안에 다시 묻지 않을 때만 나간다.
  - 기다리는 동안 멘션 스레드는 처리 중으로 보인다. 새 화면과 새 Slack 문구는 없다.
  - 채널 글에 끼어들기로 한 turn은 글이 올라온 때부터 3분 안에 시작하지 못하면 답 없이 버린다. 버린 수는 `judgment_channel_tallies.stale_count`와 slack 역할의 `Slack mention turns pass` 로그(`stale`)에 쌓인다. 화면에는 아직 보이지 않는다.
  - migration 하나가 `judgment_channel_tallies`에 `stale_count` 칸을 더한다. 옛 image는 그 칸을 읽지 않으므로 되돌릴 때 지울 것은 없다.
  - runtime이 turn을 쥔 채 죽으면, 기다리던 멘션의 실패 안내가 최대 150초 늦게 나간다.
  - api와 slack 역할을 모두 올린 뒤에야 온전하다. 옛 api가 섞인 동안 그 api가 내준 turn은 오래 기다렸으면 모델 호출이 거절될 수 있고, 옛 slack 역할은 180초 넘게 기다린 turn을 실패로 끝낸다.
- **세션의 대기 메시지 상한과 열린 작업 상한(대화당 3개, 에이전트당 10개)을 없앴습니다**(JeongJaeSoon/werft#2903). 세션은 받은 메시지를 몇 개든 받은 차례로 줄에 세우고, 새 작업은 열린 작업 수와 상관없이 열립니다. 언제 도는지는 실행 슬롯과 차례가 정합니다. 올릴 때 할 일은 없습니다.
  - 대기 입력이 많아도 `429 RATE_LIMITED`를 받지 않습니다. 쌓인 메시지는 입력 보관 한도가 막고, 다 차면 전처럼 `413 STORAGE_LIMIT_EXCEEDED`입니다.
  - 실행 한도 화면에서 "대기 메시지" 칸이 빠졌습니다. 설정 키 `queued_input_limit_per_session`은 이번 판에서 받고 저장하지만 어디에도 적용하지 않으며, 다음 판에서 지웁니다. `GET /v1/limits`의 `queued_input_limit_per_session`과 `GET /v1/sessions/{id}/usage`의 `queued_input_limit`도 같은 값을 보이기만 하고 다음 판에서 지웁니다. 이 값을 읽는 스크립트는 그 전에 치웁니다.
  - Slack에서 열린 작업이 많다는 안내 줄은 더 나가지 않습니다.
- **스킬 업로드와 저장소 스킬의 자동 검사가 셋째 요청부터 바로 실패하지 않고 차례를 기다린다**(JeongJaeSoon/werft#2900, JeongJaeSoon/werft#2908, JeongJaeSoon/werft#2910). 검사는 전처럼 한 번에 둘씩 돌고, 넘친 검사는 차례를 기다린다. 업로드와 승인은 요청 시간(30초) 안에서, 저장소 확인은 5분 안에서 기다린다. 사람이 기다리는 업로드·승인·저장소 확인이 먼저 돌고, 아무도 기다리지 않는 push 확인이 그 뒤, 하루 한 번 확인이 맨 뒤에 돈다. 30초 안에 차례를 받지 못한 업로드와 승인은 까닭 없는 저장소 503 대신 자동 검사가 답을 못 한 것(`gate_unavailable`)으로 답한다. 차례를 받은 뒤 시간이 다 된 검사도 `gate_unavailable`이다. 할 일은 없고, 되돌려도 저장된 것은 바뀌지 않는다.
- **모델 회사가 429로 호출을 돌려보내는 동안 egress proxy가 호출을 잡아 두고, 차례가 오면 다시 보낸다**(JeongJaeSoon/werft#2962). 그 연결과 모델의 호출은 줄에 서서 차례를 기다린다. 사람이 기다리는 호출이 먼저 나가고, 같은 등급 안에서는 먼저 기다린 호출이 먼저 나간다.
  - 한도가 평균 수요에 가깝거나 낮으면 줄이 풀리지 않아 배경 일이 늦거나 실패한다. 모델 회사의 한도 등급을 올려야 한다. `werft_provider_throttled`가 오래 1에 머무는지 본다.
  - 줄이 서 있는 동안에는 한 연결과 모델에서 호출을 0.25초에 하나씩 내보낸다. 모델 회사가 다시 받기 시작해도 기다리던 호출이 한꺼번에 나가지 않는다. 줄이 없을 때는 전처럼 바로 보낸다.
  - 잡아 두는 시간은 사람이 기다리는 호출 240초, 나머지 120초다. 그 안에 차례가 오지 않으면 호출은 전처럼 503을 받는다. 설정 키는 없다.
  - 모델 회사의 429(초 단위 retry-after)는 엔진에 넘기지 않고 proxy가 그 시간 뒤에 같은 호출을 다시 보낸다. retry-after가 없는 429(월 지출 한도)와 잡아 두는 시간을 넘는 429는 전처럼 엔진에 넘긴다.
  - 모델 회사가 1분에 주는 입력 토큰보다 큰 요청은 기다려도 지나지 못하므로 413으로 끝낸다. Slack 멘션이면 스레드에 `요청이 이 모델의 한도보다 커서 처리할 수 없어요`라고 알리고 다시 시도하지 않는다.
  - Slack 멘션의 turn이 모델 회사를 기다리다 끝나면 시도 수에 넣지 않고 5초 뒤 다시 한다. 실제 오류로 끝난 시도만 세 번까지 센다.
  - egress proxy와 api는 어느 순서로 올려도 된다. 둘 다 올린 뒤에 켜진다. 한쪽만 올라간 동안에는 전과 같이 동작한다. 되돌릴 때도 한쪽만 내려가면 전과 같이 동작한다. egress proxy만 `v0.6.9`로 남으면 모델 회사의 429는 전처럼 엔진에 넘어가, 엔진이 다시 시도를 다 쓰면 그 턴은 실패한다.
  - migration 셋이 들어 있다. `0470_turn_from_person_message`는 `turns`에 열 하나를 더한다(기본값이 상수라 행을 다시 쓰지 않는다). `0471_provider_call_line`은 줄 표 `provider_call_line`을 만들고 `provider_throttles`에 열 하나를 더한다. `0473_provider_wait`는 `conversation_calls`, `conversation_turn_permits`, `provider_throttles`에 열을 더한다. 0470과 0473은 `lock_timeout` 30초 안에 잠금을 얻지 못하면 실패하고, 그때는 migrate를 다시 돌리면 된다. 옛 image는 이 표와 열을 읽지 않으므로 되돌릴 때 지울 것은 없다.
- **모델 회사가 호출에 429로 답하면 연결과 모델별로 DB에 남기고 지표로 보인다**(JeongJaeSoon/werft#2943). 지표는 `werft_provider_throttled`(retry-after가 아직 지나지 않았으면 1)와 `werft_provider_throttles_total`이고, 라벨은 `connection`과 `model`이다. 호출과 그 답, 엔진의 재시도는 달라지지 않는다.
  - status가 429이고 retry-after가 초 단위 정수인 답만 센다. 날짜 형식이거나 retry-after가 없는 429는 세지 않는다.
  - migration 하나가 `provider_throttles` 표를 더한다. 옛 image는 이 표를 읽지 않으므로 되돌릴 때 지울 것은 없다.
  - 진행 갱신(`progress`)으로 보고하는 작업 스레드의 진행 메시지는, 도는 turn의 연결과 모델이 아직 기다려야 하는 동안 `모델 회사 한도에 걸려 잠시 기다리는 중이에요`로 바뀌고, 기다림이 끝나면 `작업하고 있어요`로 돌아간다. 글은 서버에 정해 둔 문구(ko/en/ja)이고, 이 글을 내려고 모델을 부르거나 turn을 만들지 않는다.
  - egress proxy와 api를 모두 올린 뒤에야 센다. 한쪽만 올라간 동안에는 남기지 않을 뿐 다른 동작은 같다.
- **사람의 답을 기다리다 일시 정지한 세션이 새 메시지를 409 `SESSION_PAUSED`로 거절하지 않고 받아 둔다**(JeongJaeSoon/werft#2914). 받아 둔 메시지는 대기 턴으로 남고, 요청에 답하면(또는 만료된 뒤 사람의 메시지나 resume이 세션을 깨우면) 그 답을 실은 턴이 먼저 돈 뒤 보낸 순서대로 돈다. 요청이 모두 만료돼 멈춘 세션에 사람이 보낸 메시지는 세션을 깨우고, 응답에 `resumed: true`가 붙는다(JeongJaeSoon/werft#2957). 이번 릴리스부터 시간 park가 늘 켜져 있어 모든 설치에 닿는다. 사람이 건 일시 정지와 긴급 정지는 전처럼 거절한다. 할 일은 없다.
  - Slack에서는 에이전트를 멘션한 글(DM 포함)만 받아 두고, 멘션한 사람에게만 받아 뒀다는 안내가 보인다. 멘션 없는 답글은 전처럼 스레드에 안내만 남긴다.
  - 웹의 세션 입력창이 그런 세션에서 켜진다.
  - 받아 둔 메시지가 있는 세션은 답이 먼저 돌아도 그 메시지가 온 때로 실행 자리의 줄에 선다.
  - 받아 둔 메시지의 turn 번호는 답을 실은 턴의 자리를 하나 건너뛴다. turn 번호가 이어진다고 가정한 클라이언트가 있으면 고친다.
  - api, web, worker 어느 것을 먼저 올려도 된다. 되돌리면 그런 세션의 메시지는 다시 409가 된다. 이미 받아 둔 메시지는 대기 턴으로 남아 세션이 다시 돌 때 돌고, 그때는 답을 실은 턴보다 먼저 돈다.
- **worker를 띄울 자리가 없어도 입력을 실패시키지 않고 자리가 날 때까지 기다린다**(JeongJaeSoon/werft#2902). 지금까지는 Kubernetes node에 자리가 없거나 Docker daemon의 worker 망(`EXECUTION_NETWORK_LIMIT`)이 다 찬 채 15분이 지나면, 기다리던 입력이 `NO_CAPACITY`로 실패하고 resume 중이던 세션은 `paused`로 돌아갔다. 이제는 기다리는 launch가 실행 자리를 쥔 채 순서를 지키고, 자리가 나면 그대로 돈다. 사용자에게는 지금처럼 "작업 자리를 기다리는 중"이 보인다.
  - Kubernetes에서 15분이 지나도 worker Pod를 둘 node가 없으면, scheduler는 그 Pod를 내리고 실행 자리만 줄에 돌려준다. 그 세션은 이미 기다리던 세션들 뒤에 다시 서서 차례가 오면 새 Pod로 다시 해 본다. 입력은 실패하지 않고, resume 중이던 세션은 `resuming`으로 남는다. 세션 PVC와 checkpoint는 지우지 않는다. 그 Pod만 놓일 곳이 없을 때(세션 PVC가 자리 없는 zone이나 사라진 node에 묶임) 다른 세션이 막히지 않게 하려는 것이다. 이때 warn 로그 `Execution waited long for a node with room; its slot goes back to the line`이 남는다.
  - 자리를 돌려준 세션은 그 뒤 15분 동안 다음 Pod를 위해 다른 세션의 idle worker를 내리지 않고, 실행 자리가 모두 찼을 때 idle worker를 내려 자리를 받지도 않고, 다른 세션이 turn을 끝낼 때 그 자리를 넘겨받지도 않고, 오래 돈 다른 세션의 turn에 양보를 요청하지도 않는다. 양보한 긴 turn을 이어 갈 세션이어도 그 15분 동안은 긴 일 칸의 제 자리를 쥐지 않고 다른 긴 일처럼 줄 차례대로 기다린다. 아무도 쥐지 않은 빈 실행 자리가 있으면 그대로 다시 해 본다. 그래서 어디에도 node 자리가 없으면 기다리는 세션마다 15분에 Pod 하나를 만들었다 지운다. 실행 자리가 많으면 Pod 생성도 그만큼 는다.
  - 15분이 지나면 그 세션은 다른 세션과 똑같이 줄에서 기다린다. 그래서 그 Pod만 놓일 곳이 계속 없으면 30분마다 다시 해 보고, 실행 자리가 모두 차 있으면 그때 쉬는 worker 하나가 내려가 그 worker 세션의 다음 입력이 최대 15분 기다린다. 실행 자리가 둘 이상이어도 node를 기다리는 세션이 그 자리를 모두 채우면 같다(자리 둘을 세션 둘이 채운 채 node가 하루 내내 없으면 하루 48번). 자리가 하나라도 남으면 worker는 내려가지 않는다. 반대로 돌려준 뒤 15분 동안은 쉬지 않는 worker가 실행 자리를 모두 쥐면 node가 생겨도 그 세션은 기다린다.
  - 지표 `werft_session_no_capacity_failures_total`과 error 로그 `Execution found no capacity in time; queued input failed with NO_CAPACITY`가 없어졌다. 그 지표에 경보를 걸었다면 `max_over_time(werft_sessions_waiting_for_capacity[5m]) > 0`이 15분 이어질 때(`for: 15m`) 알리는 규칙으로 바꾼다. 자리를 돌려줄 때 gauge가 잠깐 0이 되므로 짧은 창의 최댓값을 본다. node가 영영 오지 않는 설정 오류는 이 규칙으로 알 수 있다.
  - 오류 코드 `NO_CAPACITY`와 turn 끝 이유 `no_capacity`는 지난 기록을 읽는 데 남겨 둔다. 새로 생기지는 않는다.
  - 이 판에서 앞 판으로 되돌리면, 옛 scheduler가 15분 넘게 기다린 launch를 다음 pass에 한꺼번에 포기한다. 그 대기 입력은 `NO_CAPACITY`로 실패하고, resume 중이던 세션은 `paused`로 돌아간다.
- **워크스페이스 MCP 서버를 20개로 세어 막던 상한을 없앴습니다**(JeongJaeSoon/werft#2932). 이제 서버는 세션 하나가 실어 갈 수 있는 크기인 64개까지 더할 수 있습니다. 서버는 에이전트마다 기본으로 켜지므로, 그보다 많으면 세션이 서버를 받지 못해 65번째는 전처럼 `409 MCP_SERVER_QUOTA_EXCEEDED`로 거절하고, 문구는 설정 크기를 넘는다고 알립니다. 올릴 때 할 일은 없습니다.
  - `GET /v1/workspace/mcp-servers`와 `GET /v1/agents/{id}/mcp/workspace-servers`의 응답에서 `limit` 칸이 빠졌습니다. 이 값을 읽는 스크립트는 치웁니다.
- **사람의 답을 기다리는 턴이 실행 자리를 쥔 채 30분 뒤 거절되지 않고, 자리를 내놓고 답을 기다린다.** 시간 park가 늘 켜져 있다. 승인·질문 요청이 5분(`pending_request_park_after_sec`) 동안 답을 받지 못하면 그 턴이 park되어 세션이 일시 정지하고 자리를 돌려준다. 요청은 등록된 뒤 7일(`parked_request_ttl_sec`)까지 답을 받고, 답이 오면 세션이 다시 차례를 기다려 자리를 받아 이어 간다. 7일 동안 답이 없으면 요청은 만료되고 세션은 일시 정지한 채 자리를 쥐지 않고 남는다. 그 뒤에도 만료된 요청에 답하면(허용·거절) 이어 가고, 사람이 새 메시지를 보내거나 resume하면 요청을 거절로 보고 이어 간다. API 키와 Slack 봇의 메시지는 깨우지 않는다(JeongJaeSoon/werft#2957).
  - 자리가 모두 찼고 다른 주인의 세션이 제 기준 안에서 자리를 기다리면, 정한 park 시각(5분)보다 먼저 park되어 자리를 내준다. 가장 오래 답을 기다린 턴부터, 기다리는 세션 수만큼만 park한다. 같은 주인의 세션만 기다리면(세션 주인이 한 사람뿐인 설치도 그렇다) 그러지 않고, 제 기준을 넘겨 자리를 빌리려고 기다리는 세션도 여기에 들지 않는다. 그때와 자리가 남을 때는 전처럼 5분 뒤에 park한다.
  - `timed_park_enabled`는 더는 쓰지 않는다. API는 이 키를 받아 저장하지만 어디에도 읽지 않으며, 다음 릴리스에서 지운다. `false`를 저장해 둔 설치도 이번 릴리스부터 park한다. 할 일은 없고, 이 키를 보내던 스크립트는 다음 릴리스 전에 그 줄을 뺀다.
  - 시간 park를 꺼 두었던 설치(기본값)에서 달라지는 것: 5분 넘게 답이 없는 요청의 세션이 `paused`(답을 기다림)로 보이고, 요청의 만료 시각이 30분 뒤에서 7일 뒤로 바뀌고, park 때와 그 뒤에 요청자와 에이전트 관리자에게 Slack 안내가 간다. 답 없이 만료된 요청의 세션은 일시 정지한 채 사람을 기다리고, 그 요청은 대기 목록에 `expired: true`로 남아 답을 받는다.
  - 세션 이벤트 스트림의 `input_wait` 기록에 `stage: held`가 새로 생긴다. 요청이 답 없이 만료되었지만 세션이 일시 정지한 채 그 답을 기다릴 때 쓰고, `expired`는 이제 만료된 요청이 거절로 처리될 때만 쓴다. 스트림을 읽는 스크립트는 모르는 `stage` 값을 건너뛰게 둔다. 웹 콘솔 대화에는 "기한이 지나 일시 정지했습니다…" 줄로 보인다. v0.6.9 웹 콘솔은 대화 보기에 이 줄을 보이지 않고, 타임라인에는 `system · input_wait` 한 줄로 원래 이름 그대로 보인다.
  - park할 수 없는 요청은 전처럼 30분(`pending_request_ttl_sec`)에 거절로 닫힌다. 승인 대기 checkpoint를 남기지 못한 요청, `auto` 모드에서 분류기가 거절해 사람에게 묻는 호출, park를 모르는 옛 worker의 요청이 그렇다.
  - api와 scheduler, reconciler 어느 것을 먼저 올려도 된다. 섞여 도는 동안 v0.6.9 api는 만료된 요청의 답을 409 `REQUEST_EXPIRED`로 거절하고, 그 reconciler는 답 없이 만료된 묶음을 거절로 이어 간다. 새 api를 v0.6.9 웹 콘솔로 열면 만료된 요청은 답 단추가 꺼진 채 보이고, 세션은 resume으로 이어 간다. 늦은 답은 새 웹 콘솔에서 한다. 되돌리면 `timed_park_enabled`를 다시 읽는다. 그동안 park된 요청은 7일까지 답을 받고, 그 키가 꺼져 있으면 답 없이 만료된 세션은 사람의 resume을 기다린다.
- **환경 변수를 워크스페이스 100개, 에이전트마다 50개로 세어 막던 상한을 없앴습니다**(JeongJaeSoon/werft#2938). 이제 변수를 더할 때 `409 VARIABLE_QUOTA_EXCEEDED`로 거절하지 않습니다. 변수 하나의 이름(64자)과 값(48 KB), 세션 하나가 받는 값의 합(128 KB)은 전처럼 막습니다. 롤링 업그레이드 중 옛 api는 100/50에서 아직 409를 냅니다. 올릴 때 할 일은 없습니다.
- **egress proxy가 넘친 연결과 자격 교환을 바로 503으로 거절하지 않고 기다렸다가 받는다**(JeongJaeSoon/werft#2911). 한 번에 처리하는 수는 전처럼 전체 256개, worker 하나 32개다. 그보다 많이 오면 worker를 번갈아 가며, 같은 worker 안에서는 온 순서대로 최대 20초 기다렸다가 자리가 나면 이어 간다. 기다리는 동안은 판정도 upstream 연결도 하지 않는다. 20초 안에 자리가 나지 않거나 기다리는 수도 같은 크기(전체 256, worker 하나 32)를 넘으면 전과 같은 503과 문구로 답한다. 재시도가 없는 대화 런타임의 모델 호출과 재시도하지 않는 git 요청이 잠깐 붐빌 때 실패하던 일이 줄어든다. 할 일은 없다. egress proxy 이미지를 올리면 된다.
- **갓 뜬 worker가 turn 없이 slot을 내놓아 `queued` turn이 시작하지 못하던 결함을 고쳤다. `v0.6.9`에 있던 결함이다**(JeongJaeSoon/werft#2899). 올리는 것 말고 따로 할 일은 없다.
  - 생기던 경우는 둘이다. 하나는 자리 지키는 시간(`queue_slot_hold_sec`)을 worker 기동 시간보다 짧게(0 포함) 둔 설치다. 다른 하나는 기본값(120초)이어도 slot을 예약한 때부터 worker의 첫 poll까지가 자리 지키는 시간을 넘긴 기동이다(느린 이미지 pull, 큰 checkpoint 복원, 자리 대기).
  - 두 경우 모두 slot이 다 찼고 줄에 다른 세션이 있으면, 새 worker가 첫 turn을 받기 전에 slot을 내놓았다. 줄의 세션들이 번갈아 뜨고 바로 내려가기를 되풀이했고, `queued` turn은 하나도 시작하지 못했다. scheduler 로그에는 뜨자마자 exit 0으로 끝나는 worker가 이어졌다.
  - 이제 worker는 turn을 하나 받은 뒤에야 turn이 끝날 때 slot을 내놓는다. `queue_slot_hold_sec`가 0이면 뜬 worker마다 turn 하나를 돌리고 차례를 다시 겨룬다.
  - `v0.6.9`에서 이 증상을 본 설치는 올리기 전까지 `queue_slot_hold_sec`를 기본값 120초로 되돌리면 첫 경우를 피한다.
- **slot이 모두 찼을 때, 오래 돈 turn이 기다리는 다른 주인의 세션에 slot을 양보한다**(JeongJaeSoon/werft#2891). slot이 비면 차례에서 다른 주인의 세션이 뽑히는 경우에, 30분 넘게 돈 turn에 다음 도구 호출 앞에서 멈추라고 요청한다. 보내던 모델 요청은 끊지 않고 마친다. turn은 `interrupted`(`slot_yielded`)로 끝나 checkpoint를 남기고, worker가 내려가 slot이 기다리던 세션으로 간다. 일은 같은 주인의 새 `queued` turn이 사람 없이 checkpoint에서 이어 가고, 이 turn은 줄에서 차례를 기다리다 빈 slot이 나면 돌아온다. slot이 남는 설치에서는 달라지는 것이 없다.
  - 관리자 설정 **설정 > 워크스페이스 > 실행 한도**에 값 둘이 생겼다. **턴 양보**(`turn_yield_enabled`, 기본 켜짐, `true`·`false`), **양보 기준 시간**(`turn_yield_after_sec`, 기본 1800초, 60–604800초). worker를 다시 띄우지 않고 10초 안에 적용된다. 턴 양보를 끄면 어느 turn에도 요청하지 않는다. 기준 시간을 짧게 두어도 자리 지키는 시간(`queue_slot_hold_sec`)보다 일찍 요청하지 않는다.
  - 이어 가는 turn은 새 turn이라 턴 시간 상한을 처음부터 다시 센다. 입력 하나로 시작한 일이 양보를 되풀이하면 모두 합쳐 한 시간 넘게 돌 수 있다.
  - 도구를 부르지 않는 turn, background task가 있는 turn, checkpoint를 남길 수 없는 turn은 멈추지 않는다. 한 번 거절한 turn에는 그 turn이 끝날 때까지 다시 요청하지 않는다.
  - 양보한 turn이 다른 worker에서 이어 갈 때 남는 것은 대화, commit, git이 무시하지 않는 파일이다. `.gitignore`가 무시하는 파일(`node_modules`, 빌드 캐시), 작업 공간 밖의 파일, 돌던 프로세스는 남지 않는다. `nohup`이나 `&`로 띄운 프로세스(개발 서버 등)는 engine이 알지 못해 양보할 때 사라진다. 이어 가는 turn의 입력이 이 사실을 모델에게 알린다.
  - 양보한 긴 turn은 돌아올 때까지 긴 일 칸(`queue_long_share_percent`)의 제 자리를 쥔다. 기다리는 동안에도 긴 일 하나로 세고, 빈 slot이 나면 보통 차례대로 돌아온다. 다만 다른 긴 일이 이미 많이 돌고 있으면 빈 자리가 있어도 긴 일이 줄 때까지 기다릴 수 있다. 돌아와 이어 가는 turn은 끝날 때까지 긴 일로 센다. 양보 기준 시간이 긴 turn 기준(`queue_long_turn_sec`)보다 짧아도 긴 일 칸이 하나 빌 때 양보한 turn이 여럿 돌아와 칸을 넘지 않는다. 기다리는 사이 잠시 줄에서 빠졌고(복원 실패 뒤 다시 시도할 때를 기다림, 멈춤, 예산 넘김) 그 사이 다른 긴 일이 그 자리를 받았다면, 돌아와도 칸을 넘지 않고 칸에 자리가 날 때까지 기다린다. 칸에 막혀 기다리는 긴 일은 양보로 빈 slot을 받지 않고, 그 긴 일을 위해서는 양보를 요청하지 않는다.
  - api를 web보다 먼저 올린다. 새 web과 옛 api가 섞이면 실행 한도 화면이 새 설정 둘을 읽지 못한다.
  - 도는 turn을 다음 도구 앞에서 멈추는 길(JeongJaeSoon/werft#2889)이 없는 오래된 worker 이미지는 양보 요청을 받지 못한다. 그 worker의 turn은 끝까지 돈다.
  - 세션 이벤트에 `system` 이벤트 둘이 생겼다. 양보로 끝난 turn에 `turn_yielded`(`continued_by`: 이어 가는 turn의 id), 이어 가는 turn이 시작할 때 `turn_yield_resumed`(`yielded_turn`: 양보한 turn의 id)가 온다.
- **실행 자리를 기다리며 줄에 선 세션이 왜 기다리는지와 줄 몇 번째인지 보인다**(JeongJaeSoon/werft#2888). api를 web보다 먼저 올린다. 마이그레이션은 없고, 이전 판으로 되돌릴 수 있다.
  - `wait_reason`에 `waiting_for_slot`(차례를 기다리는 중)과 `waiting_after_slot_return`(턴이 끝날 때 다른 소유자에게 자리를 넘겨주고 다시 기다리는 중)이 더해진다. 이 값을 모르는 클라이언트는 원래 상태로 읽어야 한다.
  - 세션 상세에 `wait_position`(줄 위치. 설치 전체에서 자리를 받는 순서이고 50번째까지 센다)이, `GET /v1/limits`의 `usage`에 `sessions_in_line`과 `sessions_waiting_after_slot_return`이 더해진다.
  - Slack에는 새로 보내는 것이 없다.
- **긴 일은 실행 slot의 70%까지만 새로 받는다**(JeongJaeSoon/werft#2887). turn 하나가 5분 넘게 열려 있거나, 최근 24시간에 turn이 돈 시간을 더해 30분이 넘은 세션이 긴 일이다. 긴 일이 칸을 채우면 새로 뜨는 것은 짧은 일뿐이고, 칸에 막힌 긴 세션은 `queued`로 기다린다. 도는 turn은 끊지 않는다. slot이 남는 설치나 긴 일이 칸 아래인 설치에서는 달라지는 것이 없다.
  - 관리자 설정 **설정 > 워크스페이스 > 실행 한도**에 값 셋이 생겼다. **긴 일 칸**(`queue_long_share_percent`, 기본 70%, 1–100%), **긴 턴 시간**(`queue_long_turn_sec`, 기본 300초, 1–604800초), **긴 세션 시간**(`queue_long_session_sec`, 기본 1800초, 1–86400초). worker를 다시 띄우지 않고 10초 안에 적용된다.
  - api를 web보다 먼저 올린다. 새 web과 옛 api가 섞이면 실행 한도 화면이 새 설정 셋을 읽지 못한다.
  - 세 값은 scheduler와 api가 함께 읽는다. 옛 scheduler는 긴 일 칸 없이 띄우므로, 값을 바꾸려면 둘 다 올린 뒤에 바꾼다.
  - 양보했다가 돌아오는 긴 세션은, 다른 긴 일이 이미 많이 돌고 있으면 빈 자리가 있어도 긴 일이 줄 때까지 기다릴 수 있다.
- **채널 글 판단은 덜 판단받은 채널·새 글 먼저 하고, 3분 넘게 기다린 묶음은 버린다**(JeongJaeSoon/werft#2927).
  - 판단을 기다리는 사이 묶음의 가장 새 글이 3분을 넘기면 판단 없이 버린다. 전에는 글마다 10분까지 기다렸다. 버린 글 수는 `judgment_channel_tallies.crowded_count`에 쌓인다. 화면에는 아직 보이지 않는다.
  - API가 몇 분 멈췄다 살아나도 3분 넘은 묶음은 몰려서 버린 것으로 센다.
  - 에이전트가 참여한 스레드에 사람이 멘션 없이 단 답글은 시간이 지나도 버리지 않고 판단될 때까지 기다린다(전에는 10분). 긴 장애 뒤에는 그동안 쌓인 답글에 늦게 답할 수 있다. 판단자가 죽거나 기다림이 끝나도 그 답글은 지우지 않고 원래 차례로 다시 줄에 선다.
  - 모델 회사가 429를 계속 돌려주면 판단자가 다시 묻는 간격이 처음 10초에서 두 배씩 늘어 5분까지 간다(회사가 retry-after나 reset을 주면 5분까지 그것을 따르되, 연달아 두 번째 429부터는 10초보다 짧게 묻지 않는다). provider가 5분보다 긴 retry-after를 주면 5분마다 다시 묻는다.
  - migration 하나가 `judgment_channel_tallies`에 `crowded_count` 칸을 더한다. 옛 image는 그 칸을 읽지 않으므로 되돌릴 때 지울 것은 없다.
- **runtime이 없는 동안 사람이 부른 멘션·DM과 에이전트가 낀 스레드의 답글을 30분까지 기다린다**(JeongJaeSoon/werft#2965). runtime이 그 안에 돌아오면 그대로 답한다. 30분을 다 기다린 멘션은 다시 시도하지 않고 `답을 만드는 쪽이 오래 멈춰 있어 답하지 못했어요. 잠시 뒤 다시 불러 주세요` 한 줄로 끝난다. 전에는 30초 뒤 다시 시도를 거쳐 약 100초 만에 `세 번 시도했지만 답하지 못했어요`로 끝났다.
  - 운영자 명령 turn과 채널 글에 끼어드는 turn은 전처럼 30초다.
  - 기다리는 동안 멘션 스레드는 처리 중으로 보인다. migration과 새 설정은 없다.
  - api와 slack 역할을 모두 올린 뒤에야 온전하다. 옛 slack 역할이 받은 멘션은 옛 규칙으로 끝난다(약 100초, `세 번 시도했지만`).
- **대화 turn과 판단이 설치 전체에서 한꺼번에 여는 모델 호출을 8칸으로 묶는다**(JeongJaeSoon/werft#2890). 빈 칸은 사람이 멘션·DM으로 부른 turn, 사람 답글과 채널 글의 판단, 에이전트가 스스로 도는 turn이 가리지 않고 쓴다. 따로 남겨 두는 칸은 없고, 칸이 모자라면 부른 turn이 다음 빈 칸을 먼저 받는다. 판단은 api 하나에서 한꺼번에 최대 4개 돌던 것이, 기다리는 부른 turn이 없으면 빈 칸 전부(기본 8)까지로 바뀐다.
  - 관리자 설정 **설정 > 워크스페이스 > 실행 한도**에 **대화 칸**(`conversation_slots`, 기본 8, 2–1024)이 생겼다. 다시 띄우지 않아도 10초 안에 적용된다.
  - api를 web보다 먼저 올린다. 새 web과 옛 api가 섞이면 실행 한도 화면이 새 설정을 읽지 못한다.
  - 옛 api가 섞여 있는 동안 그 api가 내주는 turn과 하는 판단은 칸을 세지 않는다. 모든 api를 올린 뒤에야 칸 수가 온전히 지켜진다.
- **한 사람의 대화 호출을 동시에 4개로 막던 상한을 없앤다**(JeongJaeSoon/werft#2890). 한 사람이 여러 스레드에서 한꺼번에 부르면, 칸이 남는 동안 다섯째 이후도 거절 없이 바로 돈다. 칸이 모자라면 같은 등급에서는 지금 turn을 적게 돌리는 사람의 turn이 먼저 간다.
- **모델 자동 이전이 없어졌다. 연결의 사용할 모델에서 빠진 모델의 세션은 다른 모델로 옮겨 가지 않고 멈춘다**(JeongJaeSoon/werft#2909). 올리기 전에, 목록에서 뺀 모델로 도는 에이전트가 있으면 그 모델을 다시 켜 두거나 에이전트의 모델을 목록에 있는 모델로 바꿔 저장한다. migration은 없다.
  - 모델이 목록에서 빠지면 돌던 턴은 끝까지 돈다. 그 세션의 다음 턴부터는 시작하지 않는다. 세션은 지워지지 않고 보낸 메시지도 버려지지 않고 기다린다. 인수를 기다리는 세션도 같다.
  - 멈춘 세션에는 어느 모델이 어느 연결에서 빠졌는지와 고칠 곳이 뜬다. 웹은 세션 화면에, Slack은 스레드에 멈춘 메시지마다 한 번 뜬다.
  - 다시 돌리려면 워크스페이스 설정 > 에이전트 연결 > 모델 연결에서 그 모델을 다시 켠 뒤, 그 세션에 메시지를 한 번 더 보낸다. 그러면 기다리던 메시지부터 이어서 돈다. 다시 켜기만 해서는 돌지 않는다. 세션은 만들 때의 모델에 묶여 있으므로, 에이전트의 모델을 바꾼 것은 새 세션부터 쓰인다.
  - 같은 계열의 더 새 모델이 목록에 있어도 이제 그 모델로 새 세션을 시작하지 않고, 에이전트의 릴리스도 저절로 새로 만들어지지 않는다. 그 모델을 쓰는 에이전트는 모델을 바꿔 저장할 때까지 새 세션을 시작하지 못한다.
  - 에이전트의 "모델 자동 이전" 스위치와 연결의 모델 계열·순위(`model_families`)는 화면과 API에서 없어졌다. `PATCH /v1/agents/{id}`에 `auto_model_migration`을 보내거나 `POST /v1/installation/settings/connections/{id}/models`에 `model_families`를 보내면 400이다. 설정 문서 import는 이전 버전이 내보낸 문서의 `model_families`를 읽고 버린다.
  - 응답의 `auto_model_migration`(늘 `false`), `model_migration_failure`(늘 `null`), `model_successors`(늘 빈 객체), `model_families`(늘 `null`)는 이번 릴리스까지 남고 다음 릴리스에서 없어진다. DB 열도 이번에는 그대로 두고 읽거나 쓰지 않는다.
  - api replica를 하나씩 올리는 동안에는 아직 올리지 않은 옛 replica가 DB에 남은 `model_families`를 읽고 세션을 다음 모델로 옮길 수 있다. 모든 replica가 올라가면 더 옮기지 않는다. 이미 옮겨진 세션은 옮겨 간 모델로 계속 돈다.
- **응답 헤더 전에 끊긴 모델 호출은 lease를 기다리지 않고 그 자리에서 추정 비용으로 정산됩니다**(JeongJaeSoon/werft#2880). interrupt나 시간 한도로 끊긴 호출의 예약이 5분 동안 세션 한도를 쥐고 있어, 쓰지 않은 돈 때문에 다음 턴이 `BUDGET_EXCEEDED`로 거절되던 일이 없어집니다. 금액과 `추정` 표시는 v0.6.9의 reconciler 정산(JeongJaeSoon/werft#2799)과 같습니다. migration은 없습니다. egress proxy와 api는 어느 순서로 올려도 됩니다. 둘 다 올린 뒤에 켜집니다. proxy가 먼저면 그 창 동안 옛 api가 새 proxy의 정산 요청을 400으로 거절해 api 로그에 그 400이 보일 수 있습니다. 그 호출은 전처럼 lease 뒤 reconciler가 정산하니 운영자가 손댈 것은 없습니다.
- **스킬과 워크스페이스 MCP 서버에 "기본 설치"를 두고, 켜 두면 그 뒤에 만드는 에이전트에만 붙인다**(JeongJaeSoon/werft#2950). 이미 있는 에이전트는 바뀌지 않는다. 기본 설치할 수 있는 수에는 상한이 없고, 기본 설치가 많아도 에이전트 만들기는 거절되지 않는다.
  - 워크스페이스 MCP 서버는 `PUT /v1/workspace/mcp-servers/{id}/default-install`로 켜고 끈다. 기본값은 켜짐이라, 따로 끄지 않으면 지금처럼 새 에이전트가 모든 서버를 받는다. 끈 서버와, 로그인이 필요한데 연결되지 않은 서버는 새 에이전트에서 꺼진 채로 시작한다.
  - 스킬은 `PUT /v1/workspace/skills/{name}/default-install`로 켜고 끈다. 승인된 현재 버전이 있는 스킬만 붙인다. 승인 대기 중이거나 보관된 버전뿐인 스킬, 저장소에서 숨겨지거나 빠진 스킬, 워크스페이스가 이미 붙인 스킬은 붙이지 않는다.
  - 서버 목록과 스킬 목록의 답에 `default_install`이 늘 들어간다. 켜고 끈 일은 영수증(`set_workspace_mcp_default_install`, `set_skill_default_install`)에 남는다.
  - migration 하나가 `skill_default_installs` 표와 `workspace_mcp_servers.default_install` 열(기본값 true)을 더한다. 옛 image는 둘 다 읽지 않으므로 되돌릴 때 지울 것은 없다.
  - control-host를 `v0.6.9`로 되돌리면 꺼 둔 기본 설치가 무시되고, 그동안 만드는 새 에이전트는 모든 워크스페이스 MCP 서버를 받는다.
  - **api를 web보다 먼저 올린다.** 이 값을 보이거나 바꾸는 web 화면은 이 api가 올라간 뒤에만 쓸 수 있다.
- **GitHub 상한 변경, 저장소의 GitHub App 고정, push 요청과 그 거절, 에이전트의 저장소 연결, 답이 풀어 준 대기 재개, 첫 관리자 설치·관리자 복구, 비밀번호 재설정 완료도 영수증에 그 요청의 id(`request_id`)를 적는다**(JeongJaeSoon/werft#2886). 올릴 때 할 일은 없다.
  - 저장소 연결은 권한 판정을 남기지 않아, `request_id`는 그 도구 호출의 id이고 이을 판정 행은 없다.
  - 대기가 만료로 풀리거나, 앞서 답한 사람의 이름으로 재개를 적을 때는 `request_id`가 비어 있다. 의도 실행기가 만든 push와 기동 때 만드는 데모 계정도 비어 있다.
- **홈 시간축이 읽을 색인 셋을 `0466_home_timeline_indexes`가 `CONCURRENTLY`로 만든다**(JeongJaeSoon/werft#2925). `turns`, `pending_requests`, `conversation_turns`에 색인을 더하고 표를 다시 쓰지 않는다. 도중에 끊기면 migrate를 다시 돌려 남은 무효 색인을 지우고 다시 만든다. 오래 도는 transaction이 없을 때 올린다. 앞선 control-host는 이 색인을 읽지 않으므로 되돌릴 때 따로 할 일은 없다.

## v0.6.9

- **깨지는 업그레이드 안내: egress proxy를 api와 같은 판으로 함께 올린다. 옛 egress proxy가 남으면 예산·턴 중단 거절 뒤 그 엔진 프로세스의 auto mode 서버 판정이 계속 꺼진다**(JeongJaeSoon/werft#2799, JeongJaeSoon/werft#2827). 올리는 순서(egress proxy → control host → worker)는 그대로이고, 중간 판에 오래 머물지 않는다.
  - egress proxy의 예산 거절과 턴 중단 거절은 상태 403, `permission_error`, message가 그대로이고, 몸에 `error.details.error_code`(`budget_exceeded`, `turn_stopped`)가 더해진다. 다른 403(egress 거부, 설치 주소 거절 등)은 바뀌지 않는다.
  - 옛 꼴(원인 코드 없는 403)을 받은 엔진은 그것을 safeguards 거절로 읽고 safeguards 없이 다시 보낸 뒤, 그 프로세스의 auto mode 서버 판정을 끈다. 그래서 옛 proxy가 남은 동안에는 읽기 전용 명령도 승인 대기로 가고, 무인 세션은 턴 한도에서 실패할 수 있다.
  - 옛 reconciler가 남은 동안에는 끊긴 호출의 예약을 정산하지 않고 표시만 한다. 새 reconciler가 다음 pass에서 그 예약을 한 번 정산한다.
- **깨지는 업그레이드 안내: control host와 worker를 같은 판으로 함께 올린다**(JeongJaeSoon/werft#2803, JeongJaeSoon/werft#2804, JeongJaeSoon/werft#2817). 새 control host는 엔진 이벤트가 있는 turn을 입력 전 interrupt·시간 한도로 닫으려는 worker를 409로 거절한다.
  - main을 따라 JeongJaeSoon/werft#2803 판(JeongJaeSoon/werft#2804 앞)의 worker를 쓴 설치에서 그 worker와 새 control host가 섞이면, 드물게 그 거절을 받은 worker가 실패로 끝나고 turn은 `outcome_unknown`, 세션은 `recovery_required`로 갈 수 있다. `v0.6.8` worker는 이 거절에 닿지 않는다.
  - 멈춘 턴 판정(`turn_stalled`)은 api와 worker가 모두 이 판일 때만 적용된다. 섞인 동안에는 지금처럼 멈춘 턴을 보지 않는다.
- **운영자가 할 일: api를 web보다 먼저 올린다. 올리기 전에 열어 둔 콘솔 탭은 새로 고친다**(JeongJaeSoon/werft#2801, JeongJaeSoon/werft#2816, JeongJaeSoon/werft#2817, JeongJaeSoon/werft#2850, JeongJaeSoon/werft#2857, JeongJaeSoon/werft#2879). 콘솔은 api가 내므로 Compose는 api를 올리면 콘솔도 함께 바뀐다. Kubernetes에서 api Pod를 하나씩 바꿀 때는 모두 바꾼 뒤 콘솔을 열거나 새로 고친다.
  - 새 콘솔이 옛(`v0.6.8`) api 앞에 있으면: 에이전트 MCP 토글이 400('입력을 확인하고 다시 보내세요.')으로 저장되지 않고, 기억 옛 판 지우기 버튼이 404로 끝나고, 실행 한도 화면이 새 설정(멈춘 턴, 자리 지키는 시간, 실행 몫)을 읽지 못하고, 팀 월 예산 칸에 쓴 양·한도 대비 %·멈춤 표시가 보이지 않는다.
  - 옛 콘솔 탭이 새 api 앞에 있으면 예전 화면대로 돈다. 다만 그 탭의 팀 월 예산 한도 저장은 revision을 보내지 않아, 다른 곳의 변경을 409로 막지 못한다.
  - 옛 api가 남은 동안 그 api가 넣은 대화 턴 큐 행에는 등급과 요청자가 없어, 새 판은 그 행을 부른 글로 읽는다. 그동안은 옛 api가 넣은 엿들은 글의 턴이 부른 글 앞에 설 수 있다(JeongJaeSoon/werft#2839, JeongJaeSoon/werft#2878).
- **운영자가 할 일: migration `0451`, `0453`부터 `0459`까지가 돈다(`0452`는 없다). `turns`·`sessions`에 오래 열린 transaction이 없을 때 올린다**(JeongJaeSoon/werft#2826, JeongJaeSoon/werft#2825, JeongJaeSoon/werft#2839, JeongJaeSoon/werft#2816, JeongJaeSoon/werft#2820, JeongJaeSoon/werft#2856, JeongJaeSoon/werft#2873). 모두 nullable 칸이나 검사·index를 더하고 표를 다시 쓰지 않는다.
  - `0451_turn_first_reply_at`(`turns`)과 `0456_turn_queue_keys`(`turns`, `worker_launches`)는 `lock_timeout` 없이 칸을 더한다. `turns`에 열린 transaction이 있으면 그것이 끝날 때까지 기다리고, 그동안 뒤에 오는 `turns` 쓰기도 함께 기다린다(8초 열린 읽기 transaction 뒤에서 쓰기가 최대 약 5.6초 기다렸다).
  - `0457_turn_queue_keys_idx`는 index 셋을 `CONCURRENTLY`로 만들어 읽기와 쓰기를 막지 않는다. 도중에 끊기면 무효 index가 남고, migrate를 다시 돌리면 지우고 다시 만든다.
  - `0458_session_dormant_since`는 `sessions`에 칸 하나를 더한다. `sessions`에 열린 쓰기 transaction이 있으면 그것이 끝날 때까지 기다린다.
  - `0455_memory_revision_erasure`는 `lock_timeout` 30초를 둔다. `memory_revisions`의 열린 transaction 뒤에서 30초를 넘게 기다리면 실패하니, 그때는 migrate를 다시 돌린다.
  - `0454_turn_queue_priority`(`conversation_turn_queue`), `0455`, `0459_emergency_stop_prior_mode`(`surface_bindings`)는 검사를 `NOT VALID`로 더한 뒤 따로 `VALIDATE`해, 기존 행 검사가 읽기와 쓰기를 막지 않는다. `0453_session_outcome_file_changes`는 `session_outcomes`에 칸 셋을 더한다.
- **운영자가 할 일: 14일 동안 활동이 없는 작업을 닫지 않고 내려 둔다. 올리는 도중이나 되돌린 동안에도 데이터를 잃지 않는다**(JeongJaeSoon/werft#2856, JeongJaeSoon/werft#2881). 자세한 것은 아래 "운영자가 할 일"의 같은 항목에 있다.
  - 새 scheduler는 작업 공간 volume을 회수하기 전에, 세션 행을 잠근 같은 transaction에서 checkpoint가 마지막 turn을 덮는지 다시 본다. 덮지 않으면 회수하지 않고 내려 둔 표시를 지운다. 옛 api·slack(하나씩 바꾸는 중, 되돌린 동안)이 내려 둔 작업에 넣은 turn도 이렇게 지켜진다.
  - 옛 scheduler와 새 scheduler는 함께 돌지 않는다. chart의 scheduler는 `replicas: 1`에 `strategy: Recreate`이고, Compose의 scheduler 컨테이너는 하나다. 옛 scheduler만 도는 동안(되돌린 동안)에는 active 세션의 volume을 회수하지 않는다.
  - 남는 것은 표시뿐이다. 옛 api·slack의 입력이나 resume이 표시를 남긴 작업은 열린 작업 셈에서 빠지고 `task.dormant_since`가 보인다. 덮지 않으면 새 scheduler의 다음 pass가, 덮으면 다음 새 판 입력이 표시를 지운다.

이 판(패치)은 Slack 이벤트·버튼 클릭과 GitHub webhook 입구가 서명을 먼저 확인한 뒤 세게 하고, Slack 이벤트 한도를 설치 설정으로 열며 다른 봇의 글을 따로 센다(JeongJaeSoon/werft#2851, JeongJaeSoon/werft#2863, JeongJaeSoon/werft#2866). 끊긴 로그인의 열린 이벤트 스트림은 끊는 즉시 닫힌다(JeongJaeSoon/werft#2819, JeongJaeSoon/werft#2849, JeongJaeSoon/werft#2859). 비공개 채널 멤버가 긴급 정지를 풀어도 관리자가 꺼 둔 연결은 꺼진 채 남고(JeongJaeSoon/werft#2840, JeongJaeSoon/werft#2873, JeongJaeSoon/werft#2882), 기억이 꺼진 턴은 기억 폴더를 치우지 못하면 시작하지 않는다(JeongJaeSoon/werft#2868, JeongJaeSoon/werft#2871). 에이전트 관리자는 기억 파일 옛 판의 내용을 지울 수 있다(JeongJaeSoon/werft#2816, JeongJaeSoon/werft#2867, JeongJaeSoon/werft#2875). 끊긴 모델 호출의 예약은 추정으로 정산하고(JeongJaeSoon/werft#2799), 예산·턴 중단 거절이 auto mode 판정을 끄지 않는다. 30분 동안 아무 활동이 없는 턴은 멈춘 턴으로 끝나고(JeongJaeSoon/werft#2817, JeongJaeSoon/werft#2860), 14일 쉰 작업은 닫지 않고 내려 두었다가 멘션하면 같은 세션으로 이어 간다(JeongJaeSoon/werft#2856, JeongJaeSoon/werft#2881). 실행 slot이 다 찼을 때 turn 끝에 차례를 다시 겨루고(JeongJaeSoon/werft#2820, JeongJaeSoon/werft#2870, JeongJaeSoon/werft#2879), 대화 runtime은 주제가 다른 턴을 함께 돌리며 같은 스레드의 턴은 넣은 순서대로 낸다(JeongJaeSoon/werft#2839, JeongJaeSoon/werft#2858, JeongJaeSoon/werft#2878). 에이전트 MCP 저장은 화면을 연 뒤 워크스페이스에 더해진, 사용자가 본 적 없는 서버를 끄지 않는다. API `PUT /v1/agents/{id}/mcp/workspace-servers`에 선택 필드 `seen_server_ids`가 생겼고, 없으면 예전처럼 목록 밖 서버를 모두 끈다(JeongJaeSoon/werft#2801). 팀 월 예산 칸은 이번 달 쓴 양을 보이고 두 곳의 저장이 겹치면 409로 거절한다(JeongJaeSoon/werft#2824, JeongJaeSoon/werft#2850, JeongJaeSoon/werft#2857). skill 업로드도 Git 저장소 skill과 같은 자동 검사를 거친다(JeongJaeSoon/werft#2814, JeongJaeSoon/werft#2847). 요청이 쓴 영수증은 그 요청의 id를 적는다(JeongJaeSoon/werft#2876). preview 배포를 지웠다(JeongJaeSoon/werft#2809, JeongJaeSoon/werft#2822). 이 판에는 migration `0451`, `0453`부터 `0459`까지가 있다. egress proxy, control host, worker를 함께 올리고 api를 web보다 먼저 올린다. 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **Slack 이벤트 입구가 서명을 먼저 확인하고, 그 뒤에만 셉니다**(JeongJaeSoon/werft#2851). 전에는 서명을 보기 전에 세어서, 서명이 틀린 요청이 에이전트의 분당 몫과 전체 몫을 먹어 진짜 사람 멘션이 429를 받을 수 있었습니다. 이제 서명이 틀린 요청은 어느 몫도 먹지 않습니다. 대신 api 프로세스가 찾은 적 없는 에이전트의 서명 비밀을 DB에서 읽는 일(모르는 에이전트 ID로 온 요청 등)은 프로세스마다 분당 1,000번으로 묶고, 넘으면 429입니다. 찾은 적 있는 에이전트는 이 수에 세지 않아, 그런 폭주가 진짜 에이전트의 이벤트를 막지 않습니다.
- **다른 봇의 글은 사람의 글과 따로 셉니다(에이전트마다 분당 120)**(JeongJaeSoon/werft#2851). 봇 글이 몰려도 같은 에이전트의 사람 멘션은 429를 받지 않습니다. 에이전트 앱 자신의 글은 전처럼 사람 몫으로 셉니다.
- **Slack 버튼 클릭(interactions) 입구도 서명을 먼저 확인하고, 그 뒤에만 셉니다**(JeongJaeSoon/werft#2863). 전에는 서명 없는 위조 요청 1,000개로 그 1분 동안 모든 에이전트의 버튼 클릭(승인 카드 허용·거부 포함)이 429가 될 수 있었습니다. 이제 서명이 틀린 요청은 어느 몫도 먹지 않습니다. 한도는 events와 같은 설치 설정 값으로 세되 따로 셉니다.
- **끊긴 로그인으로 열려 있던 세션 화면(이벤트 스트림)이 끊는 즉시 닫힙니다**(JeongJaeSoon/werft#2849). 전에는 다른 기기의 로그인 끊기, 나머지 로그인 끊기, 지금 로그인 끊기, 로그아웃, 비밀번호 재설정, admin 복구 뒤에도 그 스트림이 다음 재확인까지(최대 15초) 열려 끊은 뒤의 새 이벤트를 받았습니다. 이제 끊는 일이 그 로그인의 스트림을 깨워 바로 다시 확인하고 닫습니다. 올릴 때 할 일은 없습니다.
- **사용자당 로그인 상한(10)을 넘어 밀려난 가장 오래된 로그인의 열린 스트림도 바로 닫습니다**(JeongJaeSoon/werft#2859). 위 길에서는 닫혔지만 이 길만 깨우지 않아, 밀려난 로그인의 스트림이 최대 15초 동안 새 이벤트를 받았습니다. 올릴 때 할 일은 없습니다.
- **비공개 채널 멤버가 긴급 정지를 풀면 그 연결 하나의 정지만 끝나고, 관리자 설정은 바뀌지 않습니다**(JeongJaeSoon/werft#2873). 전에는 같은 Slack 팀에 설치가 둘일 때 멤버가 한 연결을 풀면 다른 설치 연결이 켜지면서 관리자가 좁힌 허용 범위가 넓어질 수 있었고, 회수된 연결로 풀면 멤버 이름의 새 연결 요청이 생겼습니다. 이제 정지는 그 연결의 정지 전 상태를 기억해, 정지 전에 켜져 있던 연결만 다시 켜고 관리자가 꺼 둔 연결은 꺼진 채로 둡니다. 회수되거나 거절된 연결은 404로 거절하고, 다른 설치 연결은 제 정지가 남습니다. 올릴 때 할 일은 없습니다. 이 판보다 먼저 멈춘 연결은 멤버가 풀어도 꺼진 채로 남으니 관리자가 켭니다.
- **GitHub webhook 입구도 서명을 먼저 확인하고, 그 뒤에만 셉니다**(JeongJaeSoon/werft#2866). 전에는 서명을 보기 전에 세어서, 비밀 없는 위조 요청 1,000개나 진짜 App id를 단 위조 600개로 그 1분 동안 진짜 서명 push가 429가 될 수 있었습니다. 그러면 그 push로 skill 저장소를 바로 점검하지 못하고 하루 주기 점검까지 늦어집니다. 이제 서명이 틀린 요청은 어느 몫도 먹지 않습니다. 대신 api 프로세스가 찾은 적 없는 App의 webhook 비밀을 DB에서 읽는 일은 프로세스마다 분당 1,000번으로 묶고, 넘으면 429입니다. 찾은 적 있는 App은 이 수에 세지 않고, 한도 값(전체 분당 1,000, App마다 분당 600)은 그대로입니다.
- **기억이 꺼진 턴(off)이 시작될 때 작업 공간의 기억 폴더를 치우지 못하면 그 턴을 시작하지 않습니다**(JeongJaeSoon/werft#2871). 전에는 엔진이 앞 턴에서 HOME 권한을 바꿔 치우기가 실패하면 경고만 남기고 턴을 진행해, 기억이 꺼진 턴(예: 상한이 off인 요청자의 턴)이 기억 파일을 읽을 수 있었습니다. 이제 그 입력은 열어 둔 채 시도를 멈추고, 엔진은 그 입력을 받지 않습니다. 올릴 때 할 일은 없습니다.

### 운영자가 할 일

- **실행 slot이 모두 찼을 때, 붙어 있는 세션도 turn이 끝날 때 차례를 다시 겨루고, 차례가 앞서는 세션이 기다리면 worker를 내리고 slot을 넘긴다**(JeongJaeSoon/werft#2879). 도는 turn은 끊지 않는다. 넘긴 세션의 다음 turn은 `queued`로 남아 차례를 기다렸다가 checkpoint에서 이어 가므로, 그 답은 다시 붙는 시간(몇 초)만큼 늦는다. slot이 남는 설치에서는 달라지는 것이 없다.
  - 관리자 설정 **설정 > 워크스페이스 > 실행 한도**에 값 둘이 생겼다. **자리 지키는 시간**(`queue_slot_hold_sec`, 기본 120초, 0–86400초)은 slot을 받은 세션이 그 slot을 지키는 가장 긴 시간이다. 0이면 turn마다 다시 겨루고, 크게 두면 지금처럼 받은 slot을 오래 지킨다. **실행 몫**(`queue_owner_share_percent`, 기본 10%, 1–100%)은 주인 하나(사람, agent, API key)가 덜 양보하며 쓰는 slot의 비율이다. 몫을 넘겨 쓴 slot은 몫 아래의 다른 주인이 기다리면 turn이 끝날 때 바로 넘긴다. 둘 다 worker를 다시 띄우지 않고 10초 안에 적용된다.
  - api를 web보다 먼저 올린다. 새 web과 옛 api가 섞이면 실행 한도 화면이 새 설정 둘을 읽지 못한다.
  - 실행 몫은 scheduler와 api가 함께 읽는다. 옛 scheduler는 10%로 읽으므로, 값을 바꾸려면 둘 다 올린 뒤에 바꾼다.
  - 옛 api가 섞인 동안에는 그 api가 답한 turn 끝에서 slot을 넘기지 않는다(지금과 같다). 새 api만 남은 뒤부터 모든 turn 끝에 적용된다.
- **운영자가 할 일: api를 web보다 먼저 올린다. 팀 월 예산 응답에 이번 달 쓴 양(`usage`)이 생겨, 새 web과 옛 api가 섞이면 팀 상세의 월 예산 칸에 쓴 양·한도 대비 %·멈춤 표시가 보이지 않는다(한도를 보고 바꾸는 것은 그대로 된다). 새 api와 옛 web은 예전 화면대로 돈다**(JeongJaeSoon/werft#2857). API `GET /v1/teams/{team_id}/budget-limit` 응답에 `usage`가 늘었다.
- **Slack 이벤트 한도 세 개를 설치 설정으로 바꿀 수 있습니다**(JeongJaeSoon/werft#2851). `slack_events_global_per_minute`(기본 1000), `slack_events_agent_per_minute`(기본 600), `slack_events_bot_per_minute`(기본 120), 모두 정수 1–100000이고 `PATCH /v1/installation-config`로만 저장합니다(화면 칸은 아직 없습니다). 올릴 때 할 일은 없습니다. 저장한 값이 없으면 전의 고정값(1000·600)과 같게 셉니다.
  - 설치 설정을 읽지 못하는 동안(DB 장애가 60초를 넘을 때)에는 서명이 맞는 Slack 이벤트가 503을 받고 Slack이 다시 보냅니다. 기본값으로 세지 않습니다.
- **30분 동안 모델 응답도 도구 출력도 없는 턴을 멈춘 턴으로 보고 그 턴만 `failed(turn_stalled)`로 끝낸다**(JeongJaeSoon/werft#2817). 세션은 다음 입력을 받고, Slack 스레드에 멈췄다는 한 줄이 남는다. 사람의 답을 기다리는 동안은 세지 않는다.
  - 기준 시간은 관리자 설정 **설정 > 워크스페이스 > 실행 한도**의 **멈춘 턴**(`turn_stall_after_sec`, 기본 1800초, 60–604800초)이다. worker를 다시 띄우지 않고 다음 턴부터 적용된다. 도구의 출력은 그 호출이 끝날 때 오므로, 30분보다 오래 걸리는 도구 호출(긴 빌드, 시험)이 있는 설치는 값을 늘린다.
  - 아직 스트리밍 중인 모델 응답(긴 생각, 긴 출력)은 조각이 올 때마다 활동으로 세므로 멈춘 턴이 되지 않는다(JeongJaeSoon/werft#2860). 연결만 열리고 아무것도 오지 않는 모델 요청은 그대로 멈춘 턴이 된다.
  - api를 web보다 먼저 올린다. 새 web과 옛 api가 섞이면 실행 한도 화면이 새 설정을 읽지 못한다.
  - 옛 api와 새 worker, 새 api와 옛 worker가 섞인 동안에는 지금과 같이 멈춘 턴을 보지 않는다. 둘 다 올린 뒤부터 적용된다.
- **skill 업로드도 Git 저장소 skill과 같은 자동 검사(skill-gate 규칙과 비밀 검사)를 거친다. 지금 통과하던 업로드 가운데 막히는 것이 생길 수 있다**(JeongJaeSoon/werft#2814). 막힌 업로드는 400 `skill_invalid`로 거절되고 아무것도 저장되지 않는다. 검사가 답하지 않으면 503 `gate_unavailable`이니 잠시 뒤 다시 올린다.
  - 승인을 기다리던 업로드 판은 승인할 때 같은 검사를 돈다. 막히면 승인이 거절되고 판은 승인 대기로 남는다. 관리자가 거절하거나 보관한다.
  - 이미 승인된 판은 다시 검사하지 않는다.
- **에이전트 카드의 금지 도구 칸 `capabilities.forbidden`을 지운다. 이 칸은 저장만 되고 아무 도구도 막지 않았다**(JeongJaeSoon/werft#2813). MCP 도구는 워크스페이스 MCP 서버의 도구 권한에서 막고, 에이전트 관리자는 접근 탭에서 그 에이전트만 더 막는다. 이 칸에 MCP 도구를 적어 둔 에이전트가 있으면, 올리기 전에 그 도구를 도구 권한에서 차단으로 바꾼다.
  - API가 카드를 받을 때 이 칸이 비었거나 내장 도구 이름만 있으면 오류 없이 버린다. MCP 도구 이름이 있으면 400으로 거절한다. 옛 web은 빈 목록만 보내므로 api와 web을 올리는 순서는 상관없다.
  - 저장된 버전의 옛 값은 DB에 그대로 남고, 읽을 때 빠진다. migration은 없다.
  - 올린 뒤 처음 저장하는 카드는 내용이 같아도 새 버전이 된다(연결만 바꾸는 저장 포함). 카드 hash에서 이 칸이 빠지기 때문이고, 한 번만 일어난다.
- **응답 헤더 전에 끊긴 모델 호출의 예약을, 그 attempt가 끝나고 lease(5분)가 지나면 reconciler가 추정 비용으로 정산합니다**(JeongJaeSoon/werft#2799). 전에는 시간 한도나 interrupt로 끊긴 호출의 예약이 세션에 계속 붙잡혀, 끊긴 턴이 되풀이된 세션이 실제로 쓴 돈과 상관없이 세션 비용 한도에 닿았습니다. 추정은 요청 바이트의 4분의 1을 입력 토큰으로, 출력은 0으로 셉니다. migration은 없습니다.
  - 올린 뒤 첫 pass가 그전에 쌓인 행도 정산하므로, 그 세션들의 비용이 추정만큼 늘고 붙잡힌 예약이 풀립니다. 정산한 호출마다 reconciler 로그에 `Provider exchange of an ended attempt settled as estimated`가 한 줄(세션·attempt·토큰·금액) 남습니다.
  - 세션 상세의 비용 아래에 `추정 n건`이 보이고, `GET /v1/sessions/{id}/usage`는 그 수를 `cost.estimated_call_count`로 줍니다.
- **예산 거절과 턴 중단 거절이 auto mode의 서버 판정을 끄지 않습니다**(JeongJaeSoon/werft#2799). egress proxy의 두 403 거절 몸에 `error.details.error_code`가 붙습니다. 자세한 것은 https://jeongjaesoon.github.io/werft/ko/usage-and-limits/ 에 있습니다.
- **egress proxy도 api와 함께 올려야 합니다**(JeongJaeSoon/werft#2827). 옛 proxy가 남아 있으면 예산·턴 중단 거절 뒤 auto mode 판정이 계속 꺼집니다.
- **멈춘 `upgrade`를 다시 불렀을 때 re-pin이 거절하면, 오류 문구가 원인을 단정하지 않고 오류 위의 problem 목록을 가리킵니다**(JeongJaeSoon/werft#2797). 전에는 데이터베이스가 사본이나 백업 뒤로 움직였을 가능성이 크다고만 말했지만, bucket이나 사본이 달라졌을 때도 같은 문구가 나왔습니다.
  - LocalStack bucket에 사본과 같은 수의 object가 있는데 그중 하나의 bytes가 다르면, 같은 `upgrade`를 몇 번 다시 불러도 같은 거절로 끝납니다. LocalStack 컨테이너를 재시작해 bucket을 비운 뒤 같은 `upgrade`를 다시 부르면 사본으로 다시 채웁니다. 이 길을 오류 문구와 업그레이드 문서에 적었습니다.
- **14일 동안 활동이 없는 작업(상한에 닿은 작업은 7일)을 닫지 않고 내린다**(JeongJaeSoon/werft#2856). 내린 작업은 열린 채 남는다: 스레드 링크가 그대로이고 같은 스레드에서 멘션하면 같은 세션이 이어서 일한다. 대화·에이전트의 열린 작업 상한(3·10)에서는 빠지고, checkpoint가 마지막 turn을 덮으면 작업 공간 volume을 회수한다(다음 turn이 checkpoint에서 새 volume에 되살린다). 이미 열린 작업에도 같다. 복구 결정을 기다리는 작업(`recovery_required`)만 지금처럼 14일 뒤 닫힌다.
  - migration `0458_session_dormant_since`가 `sessions`에 nullable 칸 하나를 더한다(표 다시 쓰기·backfill 없음). `sessions`에 열린 쓰기 transaction이 있으면 그것이 끝날 때까지 기다린다.
  - reconciler 로그가 `Idle tasks closed`에서 `Task time rules applied`로 바뀌고, `dormant_count`(내림), `closed_count`(복구 결정 없이 닫음), `held_count`(checkpoint가 마지막 turn을 덮지 못해 내리지 못하고 남긴 작업)를 적는다. `held_count`가 계속 크면 칸과 volume을 쥔 작업이 쌓이고 있다는 뜻이다.
  - 이 판에서 내린 작업의 Slack 진행 글은 아직 바뀌지 않는다(문구는 다음 변경이 더한다). 세션 상세 API의 `task.dormant_since`가 내린 때를 보인다.
  - 섞인 판: 옛 reconciler는 지금처럼 닫고, 옛 scheduler는 내린 작업의 volume을 남긴다. 옛 api·slack이 내린 작업에 넣은 입력이나 resume은 내린 표시를 지우지 않아, 그 작업은 열린 작업 셈에서 빠지고 `task.dormant_since`가 남는다. 새 scheduler는 volume을 회수하기 전에 checkpoint가 마지막 turn을 덮는지 다시 보고, 덮지 않으면 회수하지 않고 표시를 지운다(JeongJaeSoon/werft#2881). 어느 경우에도 데이터를 잃지 않는다.
- **values의 `preview.*` 를 쓰던 설치는 그 값을 지운다.** chart의 `preview.enabled`와 `deploy/preview` 배포 스크립트를 없앴다. 지우지 않고 올려도 Helm 렌더는 막히지 않지만 값은 쓰이지 않는다(JeongJaeSoon/werft#2809).
- **`preview.sh`로 띄운 설치가 남긴 것은 손으로 지운다.** `pr-<N>` namespace, helm release, route, DNS, 이미지 태그를 치우던 스크립트도 함께 없어졌다. 지금은 이것들을 정리하는 곳이 없다(JeongJaeSoon/werft#2822).
- **`PREVIEW_NAMESPACE`는 더 이상 어디서도 읽지 않는다.** chart가 `extraEnv`·`config.limits`로 넣는 것을 막던 검사도 없앴다. 값을 넣어도 효과가 없다(JeongJaeSoon/werft#2822).
- **`preview.enabled`로 데모 계정 CLI를 쓰던 설치는 이제 CLI가 exit 2로 거부한다.** Kubernetes pod에서는 데모 계정·데모 데이터 CLI가 늘 거부한다(JeongJaeSoon/werft#2822).
- **운영자가 할 일: api를 web보다 먼저 올린다. 새 web과 v0.6.8 api가 섞이면 에이전트 MCP 토글이 400('입력을 확인하고 다시 보내세요.')으로 저장되지 않는다. 새 api와 옛 web은 예전 동작으로 조용히 돈다**(JeongJaeSoon/werft#2801).
- **요청이 쓴 영수증이 그 요청의 id(`request_id`)를 적는다. 감사 기록을 내보낼 때 영수증과 권한 판정(`authz_decisions`)을 `request_id`로 이을 수 있다**(JeongJaeSoon/werft#2876). 설치 설정(Slack·GitHub webhook·설치 구성·로그인 설정·로그인 공급자), 초대와 역할 변경, 비밀값, 에이전트와 그 GitHub 연결, GitHub App·패키지 설정, Slack 앱, 연결된 계정, 비밀번호 재설정 요청, 로그인 방법 연결·해제, 외부 로그인과 초대 수락이 이제 영수증에 그 요청의 id를 남긴다. 올릴 때 할 일은 없다.
  - migration과 backfill은 없다. 올리기 전에 쓰인 영수증의 `request_id`는 비어 있는 채로 남는다.
  - 로그인·초대 수락처럼 로그인 전에 오는 요청은 권한 판정을 남기지 않으므로, 그 영수증의 `request_id`는 응답의 `X-Request-Id`와 같지만 이을 판정 행은 없다.
  - 운영자 명령·예약 작업처럼 요청 없이 쓰는 영수증은 지금처럼 `request_id`가 비어 있다.
- **팀 월 예산 한도를 두 곳에서 고치면 늦은 저장은 409로 거절되고 아무것도 쓰지 않는다**(JeongJaeSoon/werft#2850). 화면은 다른 곳에서 바뀌었다고 알리고 새 값을 다시 읽는다.
  - api를 web보다 먼저 올린다. 팀 월 예산 한도 저장(`PUT /v1/teams/{team_id}/budget-limit`)의 body에 `expected_revision`이 더해졌다. 옛 api는 revision을 답하지 않으므로 새 web은 이 칸 없이 보내고, 옛 api에서도 지금처럼 저장된다(409 거절은 api를 올린 뒤부터 된다). 옛 web은 이 칸 없이 보내므로 새 api에서 지금처럼 저장된다.
- **기억 파일의 옛 판 내용을 콘솔과 API에서 지울 수 있습니다**(JeongJaeSoon/werft#2816). api를 web보다 먼저 올린다. web을 먼저 올리면 지우기 버튼이 404로 끝납니다.
  - 마이그레이션 0455가 `memory_revisions`에 `erased_at`·`erased_by` 열과 검사 두 개를 더하고, trigger 함수 `memory_revisions_immutable`을 바꿉니다. 테이블을 다시 쓰지 않고, 검사는 `NOT VALID`로 더한 뒤 따로 `VALIDATE`합니다.
  - 지운 판의 본문은 데이터베이스에서 덮어쓰지만, 그 판을 읽은 세션의 기록, 돌고 있는 시도의 폴더, 백업과 WAL에는 남습니다. 세션 기록은 세션 삭제나 보존 기한으로 지웁니다.

## v0.6.8

- **깨지는 업그레이드 안내: control host와 worker를 같은 판으로 함께 올린다. 롤링 중 옛 control host가 남으면 기억 거절 까닭이 `check_failed`로 보일 수 있다**(JeongJaeSoon/werft#2767, JeongJaeSoon/werft#2786, JeongJaeSoon/werft#2791). 올리는 순서(egress proxy → control host → worker)는 그대로이고, 중간 판에 오래 머물지 않는다.
  - 옛(`v0.6.7`) control host가 남은 동안, 새 판이 크기 거절의 까닭을 적어 둔 기억 파일이 다시 거절되면 그 파일의 결과가 진짜 까닭 대신 `check_failed`로 보인다. 거절 기록은 바뀌지 않아 데이터 손실은 없고 표시만 틀리다.
  - 섞인 판에서는 기억 알림이 온전하지 않다. `v0.6.7` worker는 기억 알림을 싣지 않는다. `v0.6.7` control host에 붙은 새 worker는 알림의 경로를 정리해 싣지만 거절 기록은 앞선 꼴로 남아, bidi·zero-width 글자가 든 이름이 알림과 기록에서 다르게 보인다. main을 따라 JeongJaeSoon/werft#2755부터 JeongJaeSoon/werft#2786 앞까지의 worker를 쓴 설치는 그 worker가 알림 경로의 제어·bidi·zero-width 글자를 정리하지 않는다.
  - main을 따라 JeongJaeSoon/werft#2755부터 JeongJaeSoon/werft#2791 앞까지의 worker는 `MEMORY.md` 크기 알림을 글자 수가 아니라 바이트로 센다. 한글처럼 여러 바이트인 글자가 많은 파일에서는 넘지 않았는데도 거짓 크기 알림이 날 수 있고, worker를 올리면 사라진다(`v0.6.7` worker에는 이 알림이 없다).
- **운영자가 할 일: migration `0447`부터 `0450`까지가 돈다. `sessions`에 오래 열린 쓰기 transaction이 없을 때 올린다**(JeongJaeSoon/werft#2740, JeongJaeSoon/werft#2756, JeongJaeSoon/werft#2767, JeongJaeSoon/werft#2785, JeongJaeSoon/werft#2791).
  - `0447_workspace_mcp_tool_rules`는 `workspace_mcp_servers`에 칸을 더한 뒤 `sessions`에 trigger를 둔다. `lock_timeout`이 없어 `sessions`에 열린 쓰기 transaction이 있으면 그것이 끝날 때까지 기다리고, 그동안 `workspace_mcp_servers`를 읽는 요청(MCP 서버 화면 등)과 뒤에 오는 `sessions` 쓰기도 함께 기다린다. 열린 쓰기 transaction이 없으면 migrate는 0.6초에 끝났고, 6.9초 열린 쓰기 transaction 뒤에서는 6.9초를 기다렸다. `sessions` 읽기는 막지 않는다.
  - `0448_memory_harvest_refusal_cause`는 `memory_harvest_refusals`에 칸을 더한다. `lock_timeout` 30초를 두어, 그 표의 열린 transaction 뒤에서 30초를 넘게 기다리면 실패한다. 그때는 migrate를 다시 돌린다. 기존 행의 CHECK 검사는 따로 돌아 읽기와 쓰기를 막지 않는다.
  - `0449_workspace_mcp_tools_unlistable`은 `workspace_mcp_servers`에 칸 하나를 더한다(행 12,000개에서 1밀리초 미만). 그 표에 열린 transaction이 있으면 끝날 때까지 기다린다.
  - `0450_memory_dropped_paths`는 시간 한도로 끝난 attempt가 저장하지 못한 기억 파일 경로를 다음 attempt에 알리려고 두는 작은 표다. `sessions`를 가리키는 외래 키를 더하는 동안 `0447`처럼 `sessions`의 열린 쓰기 transaction이 끝날 때까지 기다린다.
- **운영자가 할 일: api를 먼저 올리고 콘솔(web)은 그 뒤에 연다. 올린 뒤 열어 둔 콘솔 탭은 새로 고친다**(JeongJaeSoon/werft#2769, JeongJaeSoon/werft#2785, JeongJaeSoon/werft#2788). 콘솔은 api가 내므로 Compose는 api를 올리면 콘솔도 함께 바뀐다. Kubernetes에서 api Pod를 하나씩 바꿀 때는 모두 바꾼 뒤 콘솔을 열거나 새로 고친다. 도구의 `annotations`가 객체가 아니어서 세션이 도구 목록을 읽지 못하는 MCP 서버는 새 콘솔만 알린다(hint `annotations`). 올리기 전에 열어 둔 `v0.6.7` 콘솔 탭은 이 표시를 모르고 보이지 않으므로, 새로 고쳐야 보인다.
- **운영자가 할 일: 릴리스 번들(LocalStack)로 설치한 Compose를 checkout으로 올려도 열린 세션의 맥락을 잃지 않는다. 도중에 멈추면 같은 `upgrade`를 다시 부른다**(JeongJaeSoon/werft#2748, JeongJaeSoon/werft#2790). `v0.6.6`·`v0.6.7`의 알려진 문제(번들 설치를 checkout으로 처음 올리면 LocalStack이 새로 만들어져 열린 세션의 맥락을 잃음)가 이 판에서 고쳐졌다. 고침은 대상 release의 checkout에 있으므로 이 판으로 올릴 때부터 적용된다. 되돌려 넣는 중이나 그 뒤에 멈추면 같은 release 파일로 `upgrade`를 다시 부르면 맥락을 지킨 채 끝난다. LocalStack이 이 release의 정의로 만들어져 있고 이미 사본만큼 차 있으면 다시 만들지 않고, 아니면 다시 만들어 사본으로 채운다.
  - 상태 디렉터리의 빈 공간이 모자라 `upgrade`가 거절되면 배포된 release가 다시 열려 `backup --stop`으로 멈춘 writer도 다시 뜬다. 그 뒤에 쓰인 checkpoint는 앞서 받은 백업에 없어 그 백업은 낡았다. 공간을 비우고 `backup --stop`을 다시 받은 뒤 다시 부른다.

이 판(패치)은 워크스페이스 MCP 도구마다 허용과 차단을 두고, 새로 등록한 서버는 쓰기 도구를 기본으로 막는다(JeongJaeSoon/werft#2740, JeongJaeSoon/werft#2756). 세션이 도구 목록을 읽지 못하는 MCP 서버(hint나 `annotations`가 이상한 도구가 있는 서버)를 도구 권한 화면이 알리고, 도구 이름·설명의 홀로 남은 surrogate와 NUL 때문에 등록이 500이 나던 것을 고쳤다(JeongJaeSoon/werft#2769, JeongJaeSoon/werft#2785, JeongJaeSoon/werft#2788, JeongJaeSoon/werft#2792). MCP 서버 url과 OAuth 식별자(endpoint, scope, client id, token)에 제어 문자나 홀로 남은 surrogate가 있으면 이제 500 대신 거절한다. 관리자가 넣은 값은 400, 원격 응답의 값은 503 `mcp_failed`이고, 도구 설명의 그런 글자는 U+FFFD로 바꿔 저장한다(JeongJaeSoon/werft#2793). 에이전트 기억은 버린 turn과 시간 한도로 끝난 attempt가 남기지 못한 변경, 긴 `MEMORY.md`를 다음 turn에 알리고, 알림의 경로를 거절 기록과 같은 정리 함수로 적으며, 크기 거절의 까닭과 따로 둔 판을 콘솔에서 읽게 한다(JeongJaeSoon/werft#2733, JeongJaeSoon/werft#2755, JeongJaeSoon/werft#2767, JeongJaeSoon/werft#2779, JeongJaeSoon/werft#2786, JeongJaeSoon/werft#2791). 릴리스 번들(LocalStack) 설치를 checkout으로 올려도 맥락을 잃지 않는다(JeongJaeSoon/werft#2748, JeongJaeSoon/werft#2790). Slack은 마지막 시도가 실패한 멘션·답글에 안내를 한 번 보내고 권한 판정 중 DB를 읽지 못하면 다시 시도하며(JeongJaeSoon/werft#2761, JeongJaeSoon/werft#2762), 대화 런타임은 control host의 영구 오류에 다시 묻지 않고 끝나 재시작된다(JeongJaeSoon/werft#2758). `@werft-ai/react`·client·sdk는 화면 언어와 `retryable` 읽기를 고쳤다(JeongJaeSoon/werft#2764, JeongJaeSoon/werft#2771, JeongJaeSoon/werft#2773, JeongJaeSoon/werft#2781). API의 Codex 정리 pass를 지웠다(JeongJaeSoon/werft#2747, JeongJaeSoon/werft#2760). 이 판에는 migration `0447`부터 `0450`까지가 있다. control host와 worker를 함께 올리고, 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 운영자가 할 일

- **`@werft-ai/react`의 `StatusLabel`과 `ReceiptLink`가 `label`을 받지 않으면 provider의 언어(ko·en·ja)로 상태를 보입니다**(JeongJaeSoon/werft#2764). 숨긴 축 이름과 갱신 지연 표시도 같습니다. ko의 admission 라벨 두 개는 세션 목록과 같은 `열림`, `복구 필요`로 바뀝니다. `describeStatus()` 결과의 `label`과 `STATUS_AXIS_LABEL`은 없어지고, `statusLabel`·`statusAxisLabel`이 그 자리를 합니다. web 콘솔 화면과 할 일은 바뀌지 않습니다.
- **`@werft-ai/react`의 `ReceiptLink`와 `ReceiptSummary`가 provider의 언어(ko·en·ja)로 나옵니다**(JeongJaeSoon/werft#2764 후속, JeongJaeSoon/werft#2773). `접수 내역`, 접수 번호 안내, 필드 이름, operation 이름이 en·ja 화면에서 한국어로 남던 것을 고쳤습니다. 지원하지 않는 `locale`을 주면 빈 글자 대신 한국어로 나옵니다.
- **client가 code 없는 오류 본문의 `retryable`을 sdk처럼 false로 읽습니다**(JeongJaeSoon/werft#2771). 우리 API는 늘 code를 보내므로 web 화면 변화는 없습니다.
- **`@werft-ai/react`의 `WerftProvider`가 `en-US`, `ja-JP`처럼 지역이 붙은 `locale`을 앞 언어(en, ja)로 읽습니다**(대소문자는 가립니다)(JeongJaeSoon/werft#2781). `navigator.language`를 그대로 넘기는 호스트에서 영어 사용자에게 한국어가 나오던 것을 고칩니다. 지원하지 않는 언어(`fr-FR`, `zh`)는 전과 같이 한국어로 나옵니다.
- **대화 런타임이 control host의 영구 오류(400·401·403 등, 틀린 토큰의 실제 답은 403 FORBIDDEN이며 운영자가 가장 흔히 만나는 경우)에 2초마다 다시 묻지 않고, 30초 기다린 뒤 오류로 끝납니다**(JeongJaeSoon/werft#2758). 그동안은 살아 있는 채 다시 묻다가 200초 뒤 healthcheck만 unhealthy가 됐고, compose는 재시작하지 않았습니다. 이제 compose의 `restart: unless-stopped`와 Pod 재시작이 다시 띄웁니다. `CONVERSATION_RUNTIME_TOKEN`을 잘못 두면 `compose ps`에서 재시작이 되풀이되고, 로그 `conversation_runtime.poll_refused`에 상태와 오류 코드가 남습니다. 429·5xx와 소켓 끊김은 지금처럼 다시 묻습니다.
- **Slack 멘션·DM·작업 스레드의 답글을 다섯 번째 시도에서도 처리하지 못하면 쓴 사람에게 `지금은 요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요`를 한 번 보냅니다**(JeongJaeSoon/werft#2762). 전에는 그 글이 말없이 `failed`로 끝났습니다. 승인을 기다리는 비공개 채널에서 에이전트 봇 id로 시작하는 다른 사용자의 멘션을 에이전트 멘션으로 읽던 것도 고쳤습니다. 올릴 때 할 일은 없습니다.
- **slack 역할이 권한 판정 중 DB를 읽지 못하면 거절하지 않고 그 Slack 이벤트를 다시 시도합니다**(JeongJaeSoon/werft#2761). 멈춤 말처럼 바로 거절되던 입력도 DB가 돌아오면 그때 다시 판정합니다. 재시도는 지금처럼 5번(30·60·120·240초 간격)이고, 다 쓰면 `failed`로 끝납니다. 로그는 `Authorization could not decide; refusing` 대신 `Authorization undecided: storage unavailable`이 남습니다. 할 일과 설정 변경은 없습니다.
- **LocalStack 시험 설치를 올릴 때 `upgrade`가 LocalStack을 다시 만들어도 열린 세션의 맥락을 잃지 않습니다**(JeongJaeSoon/werft#2748, JeongJaeSoon/werft#2790). 릴리스 번들로 설치한 뒤 checkout으로 처음 올리거나, 다른 디렉터리의 checkout에서 올리거나, LocalStack 정의가 바뀐 릴리스로 올리면 compose가 LocalStack 컨테이너를 다시 만듭니다. 전에는 API가 빈 bucket으로 떠서 checkpoint를 말없이 포기했고 그 세션은 `recovery_required`가 됐습니다. 이제 `upgrade`는 수거하지 않은 checkpoint가 있으면 writer를 멈추고 bucket을 상태 디렉터리의 `upgrade-objects`에 내려받은 뒤, LocalStack을 다시 만들어 되돌려 넣고 나서 writer를 띄웁니다. 이 고침은 대상 release의 checkout에 있으므로 이 판으로 올릴 때부터 적용됩니다. AWS S3 설치는 해당하지 않습니다. 되돌리기는 전과 같이 앞선 release 파일로 `upgrade`를 다시 부릅니다.
  - 상태 디렉터리에 bucket 크기만큼의 빈 공간이 있어야 합니다. 모자라거나 내려받지 못하면 아무것도 다시 만들지 않고 배포된 release로 다시 연 뒤 멈춥니다. 다시 연 release는 `backup --stop`으로 멈춘 writer도 띄우므로, 공간을 비우고 `backup --stop`을 다시 받은 뒤 다시 부릅니다.
  - 되돌려 넣는 중이나 그 뒤 사본을 지우기 전에 멈추면(중단, 호스트 재시작, 개수 확인 실패) 설치는 멈춘 채 사본이 남습니다. 같은 release 파일로 `upgrade`를 다시 부르면 맥락을 지킨 채 끝납니다. LocalStack이 이 release의 정의로 만들어져 있고 이미 사본만큼 차 있으면 다시 만들지 않고 re-pin만 다시 하고, 아니면 다시 만들어 사본으로 채웁니다. 사본에는 세션의 맥락이 들어 있고 소유자만 읽습니다.
  - checkpoint가 남아 있는데 bucket이 이미 비어 있으면 `upgrade`는 writer를 띄우지 않고 종료 코드 1로 멈춥니다. 배포된 release의 checkout에서 `backup --stop`으로 받아 둔 백업을 `reseed`로 되돌린 뒤 다시 부릅니다. 백업이 없으면 그 checkout에서 `start`로 올려 checkpoint를 포기한 뒤 올립니다.
- **worker 이미지를 바꾸는 `upgrade`의 복원 검사가, 포기된 checkpoint 때문에 다른 세션을 영향 세션에 올리지 않습니다**(JeongJaeSoon/werft#2748). 빈 bucket으로 뜬 API가 포기한 checkpoint는 object가 없는데도 검사가 계속 읽어 실패했고, `upgrade`는 미수거 checkpoint가 있는 세션 전부를 영향 세션으로 올려 거절했습니다(종료 코드 3). 이제 `scripts/verify-restore.sh`는 수거로 표시된 checkpoint를 가리키는 세션을 읽지 않습니다. 같은 스크립트를 쓰는 복원 뒤 확인과 `restore-drill`에도 적용됩니다. 올릴 때 할 일은 없습니다.
- **API가 시작할 때와 10분마다 저장된 Codex 기록을 지우던 정리가 없어졌다. `v0.6.4`보다 앞선 release에서는 먼저 `v0.6.4`부터 `v0.6.7`까지의 release로 올리고, 남은 Codex 연결·release·세션 수가 모두 0인지 본 뒤 이 판으로 올린다**(JeongJaeSoon/werft#2747). 확인 SQL은 [Codex 정리를 지운 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#codex-정리를-지운-릴리스)에 있다. migration은 없다.
  - 0이 아닌 채로 올리면 남은 Codex 기록은 다시 지워지지 않는다. 그 기록으로 실행되는 것은 없지만 연결의 키와 세션 기록이 DB에 남는다. 마지막 `Stored Codex rows deleted` 줄의 `failed`가 0이 아니면 남은 것이 있으니 그 줄의 `failures`를 본다.
- **`v0.6.4`부터 `v0.6.7`까지를 거치지 않고 올린 DB에서 Codex release로 세션을 만들거나 활성화하면, 409 `RELEASE_SPEC_UNAVAILABLE` 메시지가 Codex 엔진이 지워졌다고 말한다**(JeongJaeSoon/werft#2760). 그 release는 다른 연결로 다시 게시해야 쓸 수 있다.
- **워크스페이스 MCP 도구마다 허용과 차단을 둡니다**(JeongJaeSoon/werft#2740). 이 릴리스 뒤에 등록한 서버는 쓰기 도구(서버가 `readOnlyHint: true`로 알리지 않은 도구)를 기본으로 막고, 올리기 전에 있던 서버는 지금처럼 모든 도구를 씁니다. 관리자는 `PUT /v1/workspace/mcp-servers/{id}/tools`로 서버의 기본값과 도구마다의 값을 바꾸고, 에이전트 관리자는 `PUT /v1/agents/{id}/mcp/workspace-servers/{server_id}/tools`로 차단만 더합니다(허용은 400).
  - 올리는 순서와 무관합니다. trigger `sessions_workspace_mcp_tool_rules`가 앞선 control-host가 쓰는 세션 시작에서도 막힌 도구를 빼고, 앞선 control-host의 egress는 그 목록 밖의 도구를 거절합니다. 앞선 control-host의 세션은 도중에 바뀐 규칙을 다음 세션부터 따릅니다. 앞선 control-host로 등록하거나 도구 목록을 다시 읽은 서버는, 기본이 읽기만 허용이면 새 판에서 도구 목록을 다시 읽을 때까지 모든 도구가 막힙니다.
  - 이 trigger는 두 릴리스 뒤에 지웁니다.
- **`0447` migration이 `sessions` 쓰기를 기다리는 동안 `workspace_mcp_servers` 읽기도 함께 기다립니다**(JeongJaeSoon/werft#2756). 이 migration에는 `lock_timeout`이 없으므로, `sessions`에 오래 도는 쓰기 transaction이 없을 때 올립니다.
- **도구 하나의 hint가 true나 false가 아니어서 세션이 도구 목록을 읽지 못하는 MCP 서버를 도구 권한 화면이 알립니다**(JeongJaeSoon/werft#2769). 올린 뒤 그런 서버는 **도구 다시 읽기**를 한 번 눌러야 표시됩니다. api replica를 rolling으로 바꿀 때는 api를 모두 올린 뒤 콘솔을 열거나 새로 고칩니다.
- **`0449` migration이 `workspace_mcp_servers`에 칸 `tools_unlistable`을 더합니다**(JeongJaeSoon/werft#2785). 도구 권한 화면이 알리는 "세션이 도구 목록을 읽지 못함" 표시를 이 칸에 둡니다. 칸을 더하는 한 문장뿐이지만 `workspace_mcp_servers`에 열린 transaction이 있으면 그것이 끝날 때까지 기다리므로 오래 도는 쓰기가 없을 때 올립니다. 올린 뒤 그 표시는 다음 **도구 다시 읽기**가 칸을 채울 때까지 보이지 않습니다(옛 위치의 표시는 옮기지 않으며, 데이터 손실은 없습니다).
- **도구의 `annotations`가 객체가 아닌 MCP 서버도 세션이 도구 목록을 읽지 못하는 서버로 알립니다**(JeongJaeSoon/werft#2785). 올리기 전에 열어 둔 `v0.6.7` 콘솔 탭은 이 표시를 모르고 보이지 않으며, 새로 고치면 보입니다. 게시 이미지의 콘솔은 응답 계약을 경고로만 검사하므로 서버 목록 화면이 오류가 되지 않습니다. 화면 전체가 오류(`CLIENT_CONTRACT_MISMATCH`)가 되는 것은 main을 따르던 개발 빌드(`strict` 검사)뿐입니다.
- **새 콘솔이 옛 api 앞에 있는 중간 판에서는 에이전트 상세 기억 탭의 받지 않은 기록이 "아직 이 기록을 볼 수 없습니다" 안내로 보입니다.**(JeongJaeSoon/werft#2733) 이 목록을 주는 route는 api가 올라가야 생기므로, api를 올리면 목록이 보입니다. 올리는 순서는 그대로이고 바꿀 설정은 없습니다.
- **콘솔이 옛 api 앞에 있는 중간 판에서는 기억 탭의 색인 파일 크기 안내가 예전처럼 바이트로 나옵니다.**(JeongJaeSoon/werft#2791) api를 올리면 엔진처럼 센 글자 수(24,000자 기준)로 나옵니다. worker가 api보다 먼저 올라간 중간 판에서는 시간 한도로 끝난 턴이 저장하지 못한 기억 파일을 다음 attempt에 알리지 못하고(전과 같음), 그 release는 한 번 더 보내집니다. 올리는 순서는 그대로이고 바꿀 설정은 없습니다.

## v0.6.7

- **깨지는 업그레이드 안내: control-host를 먼저 올리고 worker를 나중에 올린다**(JeongJaeSoon/werft#2720, JeongJaeSoon/werft#2731, JeongJaeSoon/werft#2742). 올리는 순서(egress proxy → control-host → worker)는 그대로다. 앞선 control-host에 새 worker가 붙은 동안에는 두 세션이 같이 고친 기억 파일(토픽 파일 포함)을 줄 단위로 합치지 않고 나중에 넘긴 것으로 덮어쓴다. 다시 보낸 거두기에 처음 답을 주는 것과, 다른 세션이 고친 파일을 지움이 지우지 않게 하는 것도 control-host가 한다. 에이전트 기억은 control-host와 worker가 모두 이 판일 때만 세션에 실리고 남는다.
- **운영자가 할 일: migration `0437`부터 `0446`까지가 돈다(`0441`은 없다). `sessions`에 오래 열린 쓰기 transaction이 없을 때 올린다**(JeongJaeSoon/werft#2697, JeongJaeSoon/werft#2725, JeongJaeSoon/werft#2730, JeongJaeSoon/werft#2742).
  - `0445_memory_harvest_answers`가 `sessions`를 가리키는 외래 키를 더하는 동안, `sessions`에 열린 쓰기 transaction이 있으면 그것이 끝날 때까지 기다리고 그 뒤에 오는 `sessions` 쓰기도 함께 기다린다. 3초 열린 transaction에서 `sessions` 쓰기가 약 2.9초 막혔다. `memory_revisions` 쓰기는 기다리지 않는다.
  - `0442_agent_workspace_mcp_receipt_word`는 `receipts`에 trigger를 두어, 앞선 콘솔이 저장한 MCP 켜고 끄기를 끈 쌍의 표에 옮긴다. 도는 동안 `receipts` 쓰기가 기다린다(영수증 1,100,000개, 그중 `set_agent_workspace_mcp` 영수증 100,000개에서 약 0.7초). 읽기는 막지 않고 `lock_timeout`은 없다. 이 trigger는 앞선 control-host가 저장하는 동안만 쓰이므로 두 릴리스 뒤에 지울 예정이다.
  - `0444`와 `0446`은 index를 `CONCURRENTLY`로 만들고 지워 쓰기를 막지 않는다. 도중에 끊기면 migrate를 다시 돌린다.
- **운영자가 할 일: 워크스페이스 MCP 서버를 모든 에이전트가 기본으로 쓰고, 에이전트 관리자가 끈 서버는 꺼진 채 남는다**(JeongJaeSoon/werft#2697, JeongJaeSoon/werft#2725, JeongJaeSoon/werft#2730). 워크스페이스 멤버 모두가 봐서는 안 되는 정보에 닿는 연결은 올리기 전에 지우거나, 올린 직후 그 에이전트에서 끈다. migrate가 끝난 뒤 앱이 새 이미지로 바뀌기 전의 틈에 앞선 control-host는 끈 서버를 꺼진 채로 읽고, 행이 없는 서버(새 판에서 기본으로 켜지는 서버)도 꺼진 것으로 읽는다. 그 틈이나 되돌린 동안 앞선 콘솔로 끄거나 다시 켠 서버는 새 판에서도 그대로다. 자세한 동작은 아래 "운영자가 할 일"의 워크스페이스 MCP 항목에 있다.
- **운영자가 할 일: 에이전트 기억은 꺼진 채로 시작하고, 거두는 것은 `read_write` 턴의 파일뿐이다. 받지 않은 기록은 에이전트 관리자가 콘솔과 API로 본다**(JeongJaeSoon/werft#2701, JeongJaeSoon/werft#2717, JeongJaeSoon/werft#2729, JeongJaeSoon/werft#2742). 에이전트 설정(기본 `off`), 워크스페이스 상한, 턴 판정 가운데 가장 낮은 값이 `read_write`일 때만 거둔다. 이 판에는 에이전트 설정과 워크스페이스 상한을 바꾸는 화면과 API가 없다. 받지 않은 기록은 에이전트 상세의 기억 탭과 `GET /v1/agents/{id}/memory/refusals`에서 owner·admin·그 에이전트의 관리자가 본다(API 키는 볼 수 없다).
  - 다른 세션이 고친 기억 파일은 한 세션의 지움이 지우지 않고 남긴다. 지우려던 세션의 에이전트는 다음 턴에 알림을 받는다.
  - 줄을 맞추지 못해 합치지 않은 나중 세션의 글은 폴더 밖의 판으로 서버에 따로 남는다. 그 판을 보거나 꺼내는 화면과 API는 아직 없어, 지금은 DB에서만 꺼낼 수 있다.
  - 답을 받지 못해 worker가 다시 보낸 거두기는 처음 답이 무엇이었든 처음과 같은 답을 받고, 기억은 바뀌지 않는다.
- **운영자가 할 일: Slack 답에 멘션이나 채널 참조가 네 겹 이상 겹친 사슬이 있으면, 그 답은 '답변을 마쳤어요. 내용은 웹에서 확인해 주세요' 한 줄(영어 설치는 "The answer is done. See it on the web")로 나간다**(JeongJaeSoon/werft#2727). Slack outbox 가드가 사슬을 닫는 횟수의 상한(4번)을 넘으면 글 전체를 비우고 그 안내로 바꾸므로, 사슬 앞뒤의 보통 글도 함께 빠진다. 답 전체는 웹 콘솔의 세션에서 본다. 세 겹까지는 사슬 조각만 지운다.
- **운영자가 할 일: 앞단 proxy에서 `/docs`를 열면 `/v1/openapi.json`도 함께 연다**(JeongJaeSoon/werft#2716). API 참조 화면(`/docs`)이 사양을 페이지 안에 싣지 않고 `/v1/openapi.json`에서 읽는다. `/docs`만 열고 `/v1/openapi.json`을 막으면 화면은 뜨지만 사양이 비어 보인다. Helm chart의 ingress는 `/v1`과 `/docs`를 함께 열어 해당하지 않는다.
- **운영자가 할 일: `v0.6.6`으로 되돌릴 수 있다. 되돌린 동안은 그 판의 동작이 돌아온다**(JeongJaeSoon/werft#2695, JeongJaeSoon/werft#2697, JeongJaeSoon/werft#2703, JeongJaeSoon/werft#2742). 앞선 control-host는 `agent_workspace_mcp_servers`의 행만 켬으로 읽어, 행 없이 기본으로 켜져 있던 MCP 서버가 꺼진다. 앞선 migrate는 `werft_app`에 `receipts` 표 전체의 `UPDATE` 권한을 다시 준다. 저장해 둔 PR 서식 설정이 다시 적용된다. 기억 거두기도 앞선 판의 동작으로 돌아가, 다시 보낸 거두기가 다른 세션의 고침을 덮어쓰고 다른 세션이 고친 파일을 지움이 지울 수 있다. 새 표와 trigger는 남고, 다시 올리면 되돌린 동안 앞선 콘솔로 끄거나 켠 MCP 서버도 그대로 읽힌다.

이 판(패치)은 워크스페이스 MCP 서버를 그 워크스페이스의 모든 에이전트가 기본으로 쓰게 하고, 에이전트 관리자가 끈 서버는 어느 판이 읽어도 꺼진 채 두며, 복구와 작업 세션의 첫 turn도 큐에 넣기 전에 Slack 공유를 다시 묻는다(JeongJaeSoon/werft#2697, JeongJaeSoon/werft#2725, JeongJaeSoon/werft#2730). 에이전트 기억 폴더가 들어온다. attempt가 시작할 때 폴더를 펴고, `read_write` 턴이 끝나면 바뀐 파일을 거두며, 두 세션이 같이 고친 파일은 줄 순서로 합친다(JeongJaeSoon/werft#2701, JeongJaeSoon/werft#2717, JeongJaeSoon/werft#2720, JeongJaeSoon/werft#2724, JeongJaeSoon/werft#2731, JeongJaeSoon/werft#2741, JeongJaeSoon/werft#2742). 받지 않은 기록은 에이전트 관리자가 콘솔 기억 탭과 API로 본다(JeongJaeSoon/werft#2729). Pull request 서식 설정이 없어지고 PR은 저장소 템플릿이나 기본 서식으로 열린다(JeongJaeSoon/werft#2703). API 참조 화면은 사양을 `/v1/openapi.json`에서 읽고(JeongJaeSoon/werft#2716), Slack outbox 가드는 긴 사슬도 글 길이에 선형으로 거른다(JeongJaeSoon/werft#2711, JeongJaeSoon/werft#2723, JeongJaeSoon/werft#2727). 게시 이미지의 OCI 라벨은 Werft 값으로 붙는다(JeongJaeSoon/werft#2718).

보안 수정은 MCP 공유 판정, 기억 거두기, DB 권한에 모인다. 복구의 `start_fresh`와 `spawn_task`의 첫 turn도 Slack에 공유를 다시 묻고, 글쓴이를 확인하지 못한 turn은 워크스페이스 MCP 호출이 거절된다(JeongJaeSoon/werft#2697). 기억 폴더의 나쁜 이름, 깊은 경로, 큰 파일, 닫힌 폴더 하나가 그 턴의 다른 기억을 잃게 하지 못하고, 두 세션의 고침, 다시 보낸 거두기, 지움이 다른 세션의 글을 말없이 지우거나 두 번 적용하지 못한다(JeongJaeSoon/werft#2724, JeongJaeSoon/werft#2731, JeongJaeSoon/werft#2741, JeongJaeSoon/werft#2742). Compose 앱은 receipt에서 처리 결과를 적는 열만 고친다(JeongJaeSoon/werft#2695). 이 판에는 migration `0437`부터 `0446`까지가 있다(`0441`은 없다). control-host를 worker보다 먼저 올리고, 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **Compose 설치의 앱이 receipt에서 처리 결과 밖의 기록을 고치지 못합니다**(JeongJaeSoon/werft#2695). 앱이 DB에 붙는 role `werft_app`의 `receipts` `UPDATE` 권한을 처리 결과를 적는 열(`status`, `result`, `error`, `updated_at`)로 좁힙니다. 그래서 앱을 거쳐 DB에 닿은 SQL이 receipt의 작업(`operation`), 요청한 사람(`actor`), 만든 때(`created_at`)를 고쳐 쓸 수 없습니다. 앞선 release의 앱도 이 네 열만 고치므로 업그레이드 도중에도 할 일은 없습니다. Kubernetes(chart) 설치는 앱의 role이 표의 주인이라 권한이 그대로입니다.
- **복구의 `start_fresh`와 에이전트가 대화에서 여는 작업(`spawn_task`)의 첫 turn도, 큐에 넣기 전에 그 채널이 다른 조직과 공유됐는지 Slack에 다시 묻습니다**(JeongJaeSoon/werft#2697). 전에는 이 두 길에서 MCP egress가 '공유 아님' 답이 5분보다 오래됐을 때만 다시 물어, `channel_shared` 이벤트 없이 공유된 채널에서 그 사이 워크스페이스 MCP 서버가 불릴 수 있었습니다. Slack이 답하지 않으면 `mcp_place_unconfirmed`로 거절됩니다.
- **`users.info`가 답하지 않은 글쓴이의 글이 member의 turn에 함께 묶이면, 그 turn을 외부 사용자의 turn이 아니라 종류를 확인하지 못한 turn으로 다룹니다**(JeongJaeSoon/werft#2697). 워크스페이스 MCP 호출은 `mcp_place_external` 대신 `mcp_place_unconfirmed`로 거절되고, 답 아래에는 Slack이 공유 여부나 요청한 사람을 확인하지 못했다는 줄이 붙습니다. 게스트나 다른 조직 사람으로 읽힌 글쓴이가 함께 묶이면 전처럼 `mcp_place_external`입니다.
- **에이전트가 기억 폴더에 남긴 잘못된 이름의 파일이나 아주 깊은 폴더 하나가 그 턴의 다른 기억을 잃게 하거나 세션을 실패시키지 못합니다**(JeongJaeSoon/werft#2724). UTF-8이 아닌 이름, 기억 파일이 놓일 수 없는 깊이의 폴더, 읽을 수 없는 항목은 그것만 받지 않고 기록에 한 줄을 남기며, 같은 턴의 다른 파일은 그대로 남습니다. 턴이 끝나면 폴더는 무엇이 들어 있든 받아들여진 판으로 되돌아가므로, 쓸 수 없는 턴이 남긴 것을 다음 턴이 자기 기억으로 넘기지 못합니다. 올릴 때 할 일은 없습니다.
- **글이 같은 줄이 여러 번 나오는 기억 파일을 두 세션이 같이 고쳐도 고침이 말없이 사라지지 않습니다**(JeongJaeSoon/werft#2731). 기억 파일을 합칠 때 줄을 글이 아니라 자리로 봅니다. 글이 같은 줄 가운데 한 벌만 지우면 그 한 벌만 빠지고, 더한 사본은 남으며, 다른 세션이 더한 같은 글의 줄은 지워지지 않습니다. 두 세션이 같은 줄을 다르게 고치면 두 줄이 나란히 남고 나중 세션의 에이전트가 다음 턴에 알림을 받습니다. 합친 파일이 크기 한도를 넘어 받지 않은 때와 worker가 답을 받지 못해 다시 보낸 때에도 그 알림이 빠지지 않습니다.
- **아주 큰 기억 파일 하나나 읽을 수 없게 닫힌 기억 폴더가 그 턴의 기억을 기록 없이 잃게 하지 못합니다**(JeongJaeSoon/werft#2731). 폴더 한도 1 MiB보다 큰 파일은 읽지 않고 그 파일만 받지 않으며, 같은 턴의 다른 파일은 그대로 남습니다. 폴더 자체를 읽을 수 없게 두고 끝난 턴은 받지 않은 기록에 한 줄이 남고, 폴더에 있던 파일은 지워지지 않습니다.
- **기억 거두기의 답을 받지 못해 worker가 같은 변경을 다시 보냈을 때, 그 사이 다른 세션이 같은 파일을 고쳤어도 그 변경이 두 번 적용되지 않습니다**(JeongJaeSoon/werft#2741). 전에는 다시 보낸 변경이 다시 합쳐져 그 세션의 줄이 두 벌이 되고, 다른 세션이 더한 같은 글의 줄이 알림 없이 사라질 수 있었습니다. 두 세션이 한 파일을 줄을 맞출 수 없을 만큼 많이 바꾼 때에는 합치지 않고 먼저 거둔 판을 남기며 나중 세션에 알립니다. 전에는 고친 줄의 옛 글이 되살아나고 파일이 두 배가 될 수 있었습니다. 파일 상한 32 KiB보다 큰 파일 하나가 같은 턴의 다른 기억까지 잃게 하지 못합니다. 큰 기억 파일의 합치기가 control-host를 몇 초씩 붙잡지 않습니다.
- **다른 세션이 고친 기억 파일을 한 세션의 지움이 말없이 지우지 못합니다**(JeongJaeSoon/werft#2742). 지움은 그 세션이 받은 판이 지금 판일 때만 받아들입니다. 그 뒤에 다른 세션이 파일을 고쳤으면 지우지 않고 남기며, 지우려던 세션의 에이전트는 다음 턴에 알림을 받습니다. 전에는 다른 세션이 쓴 판이 알림도 기록도 없이 폴더에서 빠졌습니다.
- **기억 거두기의 답을 받지 못해 worker가 같은 요청을 다시 보내면, 처음 답이 무엇이었든 처음과 같은 답을 받고 기억은 바뀌지 않습니다**(JeongJaeSoon/werft#2742). 전에는 판을 쓴 답만 그랬습니다. 이미 같다는 답을 받은 요청은 다시 합쳐져 그 사이 다른 세션이 고치거나 지운 줄이 되살아나거나 두 벌이 되었고, 다시 보낸 지움은 그 사이 다른 세션이 다시 쓴 파일을 지웠습니다.
- **줄을 맞추지 못해 합치지 않은 기억 파일에서 나중 세션의 글이 사라지지 않습니다**(JeongJaeSoon/werft#2742). 그 글은 폴더 밖의 판으로 서버에 남고, 그 세션은 먼저 거둔 판을 받아 거기서 다시 고칠 수 있습니다. 전에는 글이 어디에도 남지 않았고, 같은 세션이 그 파일의 한 줄만 고쳐도 계속 받지 않았습니다. 한 세션 혼자 파일을 통째로 다시 쓴 때에도 해당합니다. 따로 남긴 판을 보는 화면과 API는 아직 없습니다.

### 운영자가 할 일

- **Pull request 서식 설정이 없어집니다.**(JeongJaeSoon/werft#2703) 워크스페이스·에이전트의 PR 템플릿, 저장소 템플릿 대신 쓰기, 서식 끄기, 템플릿 파일 이름, 세션 링크를 ID만 쓰기가 사라지고 콘솔의 두 설정 화면도 빠집니다. PR 본문은 저장소의 PR 템플릿을 쓰고, 없으면 기본 서식을 씁니다.
  - **세션 링크를 '세션 ID만'으로 저장한 설치는, 올린 뒤 PR 본문 끝과 commit의 `Agent-Session` 줄에 콘솔 주소가 실립니다.** 끌 방법은 없습니다. 올리기 전에 `SELECT workspace_id FROM github_workspace_settings WHERE pull_request->>'session_link' = 'id'`로 해당 워크스페이스가 있는지 확인하고, 콘솔 주소가 GitHub에 남아도 되는지 정합니다.
  - 저장해 둔 템플릿은 더는 쓰지 않습니다. 계속 쓰려면 저장소의 `.github/pull_request_template.md`로 옮깁니다.
  - 저장소의 `PULL_REQUEST_TEMPLATE` 디렉터리에 파일이 여럿이면 고를 방법이 없어 기본 서식으로 열립니다.
- **PR 서식 설정을 저장하던 두 API는 `410 ENDPOINT_RETIRED`로 답합니다.**(JeongJaeSoon/werft#2703) `PUT /v1/workspaces/{id}/github-settings/pull-request`와 `PUT /v1/agents/{id}/github/pull-request`의 `details.reason_code`는 `pull_request_settings_retired`이고, API 키는 `403`입니다. 다음 정리에서 두 route를 지웁니다.
  - `GET` 응답의 `pull_request`·`pull_request_revision`은 한 판 동안 모양을 지키고 늘 기본값과 `0`입니다. `body_source.kind`에서 `workspace`가 빠집니다.
  - 올리기 전에 열어 둔 v0.6.6 콘솔 탭에서 PR 설정을 저장하면, 새로 고치라는 말 없이 일반 안내 "처리하지 못했습니다 — 잠시 뒤 다시 시도하세요."가 나옵니다. 저장은 되지 않고 화면은 깨지지 않으며, 새로 고치면 설정 카드가 없어집니다.
  - 저장한 값은 DB에 남아 있어, 앞선 이미지로 되돌리면 다시 적용됩니다.
- **v0.6.6으로 되돌리면 그 판의 migrate가 `werft_app`에 `receipts` 표 전체의 `UPDATE` 권한을 다시 줍니다**(JeongJaeSoon/werft#2695). 다시 올리면 처리 결과를 적는 네 열(`status`, `result`, `error`, `updated_at`)로 다시 좁혀집니다.
- **Slack이 끝내 글쓴이를 알려 주지 않아 멘션이나 작업 스레드의 답글이 다섯 번째 시도에서 `failed`로 끝나면, 그 사람에게 보낸 사람을 확인하지 못해 처리하지 못했다는 안내를 스레드마다 한 번 보냅니다. 따로 할 일은 없습니다.**(JeongJaeSoon/werft#2697) 그 사람에게만 보이게 보낼 수 없으면(`user_not_in_channel`·`user_not_found`) 같은 줄을 스레드에 남깁니다. turn은 만들지 않습니다. migration은 없고 되돌릴 수 있습니다.
- **워크스페이스 MCP 서버를 그 워크스페이스의 모든 에이전트가 기본으로 씁니다**(JeongJaeSoon/werft#2697). 에이전트 관리자가 에이전트의 접근 탭에서 끈 서버만 빠집니다. 웹·콘솔·API·Slack 세션, 비공개 채널 모두 그 서버에 연결한 신원(계정 권한)으로 부릅니다. 다른 조직과 공유한 Slack 채널과 게스트 turn의 거절은 그대로입니다.
  - 올린 뒤 시작하는 세션부터, 올리기 전에 켜지 않았던 서버도 씁니다. 에이전트 관리자가 일부러 끈 서버(`set_agent_workspace_mcp` 영수증의 `before`에 있고 `after`에 없는 서버)만 `workspace_mcp_default_on`·`workspace_mcp_off_apart` migration이 꺼진 채로 옮깁니다. 워크스페이스 멤버 모두가 봐서는 안 되는 정보에 닿는 연결은 올리기 전에 지우거나, 올린 직후 쓰면 안 되는 에이전트에서 끕니다.
  - 에이전트당 8개 제한이 없어지고 저장은 워크스페이스 서버 수(20)까지 받습니다. v0.6.3 전의 control-host는 8개 넘는 세션 snapshot을 없음으로 읽으므로 control-host를 함께 올립니다.
  - 올리는 순서와 무관합니다(JeongJaeSoon/werft#2725). 끈 쌍은 앞선 control-host가 읽지 않는 표 `agent_workspace_mcp_servers_off`에 두고, 앞선 판이 켬으로 읽는 표 `agent_workspace_mcp_servers`에는 켜 둔 서버의 행만 남깁니다. migrate가 끝난 뒤 앱이 새 이미지로 바뀌기 전의 틈에도 앞선 control-host는 끈 서버를 꺼진 채로 읽고, 그 틈에 앞선 콘솔로 서버를 끄거나 다시 켜도 그 저장이 끈 쌍에 옮겨져 새 이미지에서 그대로입니다(JeongJaeSoon/werft#2730). 행이 없어 앞선 콘솔에 꺼진 것으로 보이던 서버를 바꾸지 않고 저장하면 새 이미지에서는 기본대로 켜집니다. 그 틈에 앞선 control-host는 행이 없는 서버(새 판에서 기본으로 켜지는 서버)도 꺼진 것으로 읽습니다. `workspace_mcp_off_apart`는 옮길 쌍과 남길 행이 각각 100,000개일 때 0.2초 걸렸고 그동안 `agents`·`workspace_mcp_servers`의 쓰기만 기다립니다. `agent_workspace_mcp_receipt_word`는 영수증 1,100,000개에서 0.7초 걸렸고 그동안 영수증 쓰기만 기다립니다.
  - 되돌리면 앞선 판은 `agent_workspace_mcp_servers`의 행만 켬으로 읽습니다. 끈 서버는 꺼진 채이고, 행 없이 기본으로 켜져 있던 서버는 꺼집니다. 되돌린 뒤 필요한 서버는 접근 탭에서 다시 켭니다. 되돌린 동안 앞선 콘솔로 끄거나 켠 것도 끈 쌍에 옮겨져, 다시 올린 뒤에도 그대로입니다.
- **에이전트 기억 폴더는 control-host와 worker가 모두 이 판 이상일 때만 세션에 실립니다.**(JeongJaeSoon/werft#2701) 올리는 순서(egress proxy → control-host → worker)는 그대로입니다. control-host만 올린 중간 판에서 앞선 worker는 폴더를 받지 않고 기억 없이 돌며, 오류는 나지 않습니다. worker를 먼저 올려도 앞선 control-host가 `agent_memory`를 거절하면 worker가 그 칸을 빼고 다시 claim합니다. 기억은 에이전트마다 꺼진 채로 시작하고, 이 판에는 켜는 화면과 API가 아직 없어 지금 바꿀 설정은 없습니다.
- **에이전트가 세션에서 쓴 기억은 control-host와 worker가 모두 이 판 이상일 때만 남습니다.**(JeongJaeSoon/werft#2717) 한쪽만 올린 중간 판에서는 턴이 그대로 끝나고 그 턴이 쓴 기억만 버려집니다. worker만 올렸으면 worker 로그에 `worker.memory.not_harvested` 경고가 남습니다. 올리는 순서는 그대로이고 바꿀 설정은 없습니다.
- **두 세션이 같이 고친 기억 파일의 합치기는 control-host가 합니다. control-host를 먼저, worker를 나중에 올립니다.**(JeongJaeSoon/werft#2731) 올리는 순서(egress proxy → control-host → worker)는 그대로입니다. worker만 먼저 올린 중간 판에서는 앞선 control-host가 그런 파일을 합치지 않고 나중에 넘긴 것으로 덮어씁니다. migration은 `memory_revisions`에 열 하나를 더할 뿐이고 바꿀 설정은 없습니다.
- **migration이 `memory_revisions`에 index 하나를 더합니다.**(JeongJaeSoon/werft#2741) `CREATE INDEX CONCURRENTLY`라 쓰기를 막지 않고, 도중에 끊기면 다시 돌리면 됩니다. 다시 보낸 기억 변경을 가리는 것은 control-host이므로 control-host를 올려야 고쳐집니다. 올리는 순서(egress proxy → control-host → worker)는 그대로이고 바꿀 설정은 없습니다.
- **migration 둘이 표 `memory_harvest_answers`를 더하고, 위에서 더한 index `memory_revisions_author_turn_idx`를 다시 지웁니다.**(JeongJaeSoon/werft#2742) 올린 뒤 그 index는 남지 않습니다. `DROP INDEX CONCURRENTLY`라 쓰기를 막지 않고, 도중에 끊기면 다시 돌리면 됩니다. 고침은 control-host에 있으므로 control-host를 올려야 적용됩니다. 지우지 않고 남긴 파일과 따로 남긴 글의 알림은 worker도 올려야 나옵니다. 앞선 worker는 답을 그대로 읽고 알림 없이 폴더를 되돌리며, 잃는 기억은 없습니다. 올리는 순서(egress proxy → control-host → worker)는 그대로이고 바꿀 설정은 없습니다. control-host를 앞 판으로 되돌려도 동작합니다. 그 판은 새 표를 쓰지 않고 지운 index 없이 판을 찾으므로, 판이 많으면 거두기가 느려집니다. 되돌린 동안은 앞 판의 지움과 다시 보낸 거두기 동작이 돌아와, 다른 세션이 고친 파일을 지움이 지우거나 다시 보낸 거두기가 다른 세션의 고침을 덮어쓸 수 있습니다. 다시 올리면 이 판의 동작으로 돌아옵니다.

## v0.6.6

- **깨지는 업그레이드 안내: Compose(test-ops) 설치는 올리기 전에 env 파일에 `POSTGRES_APP_PASSWORD`를 더한다**(JeongJaeSoon/werft#2677). 이 판부터 앱(api·scheduler·reconciler·slack·maintenance)이 superuser가 아니라 행 권한만 가진 role `werft_app`으로 DB에 붙고, 이 값이 그 비밀번호다. 값이 없으면 compose가 `POSTGRES_APP_PASSWORD must be set for test-ops`로 멈추고, `POSTGRES_PASSWORD`와 같으면 migrate가 거절한다. 만드는 명령은 아래 "운영자가 할 일"과 Compose 업그레이드 문서에 있다.
- **깨지는 업그레이드 안내: control-host(api·slack)를 먼저 올리고 worker를 나중에 올린다**(JeongJaeSoon/werft#2694, JeongJaeSoon/werft#2674). Compose 업그레이드 문서의 egress proxy → control-host → worker 순서와 Kubernetes 업그레이드 문서의 1단계(제어 영역) → 2단계(최종 worker) 순서가 그렇다.
  - 앞선 api에 새 worker가 붙으면, 모델이 질문·도구 결과·글에 NUL이나 짝 없는 surrogate를 낸 turn에서 worker의 사건 보고(`append-events`)가 500으로 거절되고 그 세션이 `recovery_required`가 된다. 새 worker는 그런 질문을 거절하지 않고 보내고, 그 글자를 U+FFFD로 바꿔 저장하는 것은 새 api다.
  - slack 역할도 api와 같은 단계에서 올린다. 새 api 옆에 앞선(`v0.6.5`) slack 역할이 남아 있으면, 그 역할이 받은 Slack 글은 채널 공유를 다시 묻지 않고, 한 turn에 묶인 글 가운데 조용히 둔 글의 글쓴이와 Slack이 종류를 알려 주지 않은 글쓴이를 외부 사용자로 세지 않는다. 그동안 이벤트 없이 공유된 채널(마지막 답 뒤 최대 5분)과 그런 글쓴이가 묶인 turn에서 워크스페이스 MCP 서버가 불릴 수 있다. Compose에서는 api와 slack이 같은 control-host 이미지라 함께 바뀌고, Kubernetes는 제어 영역의 `helm upgrade`가 함께 바꾼다.
- **깨지는 업그레이드 안내: checkpoint를 남긴 세션(일시 정지된 세션 포함)이 있는 설치는 upgrade 스크립트로 올려 `v0.6.5` worker 이미지를 직전 이미지로 남긴다**(JeongJaeSoon/werft#2656). 이 판의 worker는 Claude Agent SDK 0.3.334(엔진 2.1.334)라 `v0.6.5` worker(0.3.319)가 남긴 checkpoint를 복원하지 않는다(`INCOMPATIBLE_CHECKPOINT`). Compose는 `scripts/test-ops.sh upgrade`가 바꾸기 전 worker 이미지를 직전 이미지(`WORKER_IMAGE_PREVIOUS`)로 넘겨, scheduler가 그 세션을 `v0.6.5` worker로 이어 간다. compose 파일과 이미지만 바꿔 끼우면 직전 이미지가 없어 그 세션은 재개할 때 `recovery_required`(`incompatible_checkpoint`)가 된다. Kubernetes는 2단계 명령이 넘기는 `worker-previous.json`(`images.workerPrevious`)이 같은 일을 하고, 그 파일 없이 worker digest를 바꾸면 업그레이드 전 검사가 멈춘다. 이미 멈춘 세션은 직전 이미지를 다시 설정에 넣고 `retry_restore`로 다시 시도한다. 지원 창은 한 릴리스라, 다음에 worker 이미지를 바꾸면 그때까지 `v0.6.5` checkpoint에 남은 세션이 다시 영향 목록에 오른다.
- **깨지는 업그레이드 안내(Compose): migration `0435` 뒤 앱 role이 감사 행을 지우지 못한다. 되돌릴 때는 compose 파일과 이미지를 함께 되돌린다**(JeongJaeSoon/werft#2689). `werft_app`에서 `receipts`·`authz_decisions`·`tool_call_audits`의 `DELETE`를 거두고, 보존 기간이 지난 행은 migration이 만든 함수가 지운다. Kubernetes(chart)는 앱의 role이 표의 주인이라 `REVOKE`가 걸리지 않고 권한이 그대로다.
  - control-host 단계에서 migrate가 끝난 뒤 앱 컨테이너가 새 이미지로 바뀌기 전까지는 앞선 reconciler의 pass가 권한 거절로 실패한다(`Reconciler pass failed`, postgres 로그 `permission denied for table authz_decisions`). pass 하나가 아니라 그 틈이 이어지는 동안 pass마다(10초) 실패하고(35초 틈에 4번 쟀다), 3번 연속이면 reconciler가 다시 시작한다. 앱이 바뀌면 그친다.
  - 새 compose 파일을 둔 채 control-host 이미지만 `v0.6.5`로 되돌리면 그 compose 파일의 migrate가 권한을 그대로 거두어, 앞선 reconciler가 pass마다 권한 거절로 실패하고 재시작을 되풀이한다. `v0.6.5` release 파일로 `upgrade`를 다시 불러 둘을 함께 되돌리면 앱은 다시 superuser로 붙어 보존 기간이 지난 행을 직접 지운다. role과 함수는 남지만 `v0.6.5`는 쓰지 않는다.
  - migrate가 돌 때마다 `werft_app`에 저장된 설정(`ALTER ROLE werft_app SET …`)과 연결 수 제한을 기본값으로 되돌린다. 필요한 값은 DB나 서버 설정으로 옮긴다.
- **운영자가 할 일: 공개 패키지 레지스트리를 에이전트마다 끄고 켠다. 올린 설치의 기존 에이전트는 켜진 채로 남고, 새로 만드는 에이전트는 꺼진 채로 만들어진다**(JeongJaeSoon/werft#2691, JeongJaeSoon/werft#2698). 꺼진 에이전트의 세션은 npm·RubyGems·Go 공개 레지스트리 요청이 `403`(`packages_off`)으로 거절된다. 새 에이전트가 패키지를 받아야 하면 관리자가 에이전트 상세 접근 탭의 '패키지 레지스트리'를 켠다.
  - 삭제되거나 멈춘(paused) 에이전트의 세션은 스위치가 켜져 있어도 꺼진 것으로 본다. 에이전트 없이 시작된 옛 세션도 꺼짐이다.
  - 끄면 도는 세션도 다음 요청부터 거절된다. 끄기 전에 시작한 다운로드는 끝까지 받는다.
  - migrate(`0436_agent_packages_enabled`)가 끝난 뒤 앱이 새 이미지로 바뀌기 전의 틈과 앞선 판으로 되돌린 동안에는 스위치가 효과가 없다. 그동안은 모든 에이전트가 켜진 것과 같아, 그 틈에 앞선 api로 만든 에이전트(값은 꺼짐)의 세션도 받는다. 앱이 바뀌면 저장된 값대로 거절한다.
  - 켜진 에이전트도 공개 레지스트리에 나온 지 7일이 안 된 판은 받지 않는다(API의 `PACKAGES_MIN_RELEASE_AGE_DAYS`, 기본 `7`)(JeongJaeSoon/werft#2649, JeongJaeSoon/werft#2675, JeongJaeSoon/werft#2681). lockfile이 그런 판을 고정한 저장소의 설치는 그 날짜까지 실패한다.
- **운영자가 할 일: 이벤트 없이 다른 조직과 공유된 Slack 채널에서는 올린 뒤에도 마지막 '공유 아님' 답 뒤 최대 5분 동안 워크스페이스 MCP 서버가 불릴 수 있다**(JeongJaeSoon/werft#2674). Slack 채널에 이어진 세션은 turn을 받을 때마다 공유를 다시 묻지만, turn 안의 MCP 호출은 '공유 아님' 답이 5분보다 오래됐을 때만 egress가 다시 묻는다. 공유가 풀린 채널은 Slack 글이면 곧바로, 웹·API 입력이면 '공유됨' 답 뒤 최대 5분이 지나 다시 열린다. API의 `start_fresh` 복구 결정과 `spawn_task`가 여는 새 세션은 turn을 받을 때 공유를 다시 묻지 않아, 그 turn은 egress의 5분 규칙만 적용된다.
- **운영자가 할 일: 올리기 전에 DB를 백업한다. 경로로 등록한 GitHub skill을 계속 쓰려면 올리기 전에 그 저장소를 저장소 skill로 추가한다**(JeongJaeSoon/werft#2599, JeongJaeSoon/werft#2643, JeongJaeSoon/werft#2621). migration `0424_skill_path_sources_removed`는 경로로 등록한 GitHub skill의 지정을 지우고, `0429_skill_optional_mode_removed`는 skill 지정의 선택 모드를 없앤다(지운 워크스페이스 선택 지정은 migrate 로그의 NOTICE에만 남는다). 둘 다 되돌릴 수 없다. 앞선 control-host로 되돌리면 경로 등록과 선택 지정 쓰기가 실패하고 지운 지정은 돌아오지 않는다. `0427_drop_catalog_mcp`가 카탈로그 MCP 표를 지우므로 `v0.6.2` 이하로는 되돌리지 않는다.
- **운영자가 할 일: 올리기 전에 열어 둔 콘솔 탭은 새로 고친다**(JeongJaeSoon/werft#2678, JeongJaeSoon/werft#2598, JeongJaeSoon/werft#2599, JeongJaeSoon/werft#2609). `v0.6.4` 이하에서 연 탭은 구성원 편집을 누르면 대화상자가 아니라 화면 전체가 오류 화면이 되고, `v0.6.5`까지의 탭은 스킬 저장소 화면이 새 확인 결과를 읽으면 오류 화면이 된다. 새로 고치면 돌아오고 데이터는 바뀌지 않는다.
- **운영자가 할 일(Compose): api가 OOM이나 crash로 끝나면 다시 뜬다(`restart: unless-stopped`)**(JeongJaeSoon/werft#2686). 다른 상주 서비스와 같은 정책이다. api를 일부러 멈춰 두려면 `docker compose stop api`로 멈춘다. `docker kill`로 끝낸 api는 Docker가 사용자가 멈춘 것으로 보아 다시 띄우지 않는다.

이 판(패치)은 Compose 앱이 superuser가 아닌 role로 DB에 붙게 하고 그 role이 감사 행을 지우지 못하게 한다(JeongJaeSoon/werft#2677, JeongJaeSoon/werft#2689). 세션의 공개 패키지 받기에 7일 대기와 에이전트별 스위치가 들어오고(JeongJaeSoon/werft#2649, JeongJaeSoon/werft#2675, JeongJaeSoon/werft#2681, JeongJaeSoon/werft#2691, JeongJaeSoon/werft#2698), 다른 조직과 공유된 Slack 채널이나 게스트가 낀 turn은 워크스페이스 MCP 서버를 부르지 않는다(JeongJaeSoon/werft#2626, JeongJaeSoon/werft#2645, JeongJaeSoon/werft#2674). 스킬은 비공개 저장소를 App 설치로 읽고 push로 새 판을 찾으며(JeongJaeSoon/werft#2592, JeongJaeSoon/werft#2609), 경로로 등록한 GitHub skill과 지정의 선택 모드는 없어진다(JeongJaeSoon/werft#2599, JeongJaeSoon/werft#2643). 시간 park를 켠 설치는 park된 승인 요청을 승인자에게 다시 알리고(JeongJaeSoon/werft#2604, JeongJaeSoon/werft#2607, JeongJaeSoon/werft#2629), 자동 모드가 막은 도구 호출은 사람에게 권한 요청으로 간다(JeongJaeSoon/werft#2633). checkpoint는 untracked 파일을 내용 주소로 나눠 10 GiB까지 저장하고(JeongJaeSoon/werft#2659, JeongJaeSoon/werft#2686), Claude Agent SDK는 0.3.334로 오른다(JeongJaeSoon/werft#2656).

보안 수정은 DB 권한, 설치 주소, 공유 채널에 모인다. 앱을 거쳐 DB에 닿은 SQL은 서버 파일을 읽거나 role을 만들거나 30일 안의 감사 행을 지우지 못하고(JeongJaeSoon/werft#2677, JeongJaeSoon/werft#2689), `DATABASE_URL`의 `connectionString`이 풀의 시간 한도와 읽기 전용 설정을 덮지 못한다(JeongJaeSoon/werft#2613). 내부 네트워크 연결은 보내기 직전에 설치 주소와 다시 대조하고, 주소를 알리지 않는 컨테이너와 옛 알림을 물려받은 주소도 막는다(JeongJaeSoon/werft#2661, JeongJaeSoon/werft#2650, JeongJaeSoon/werft#2625). 담당 팀 구성원 모두가 그 에이전트의 관리자가 되고(JeongJaeSoon/werft#2589), MCP 서버가 거절한 호출은 receipt로 남는다(JeongJaeSoon/werft#2640, JeongJaeSoon/werft#2654). 이 판에는 migration `0422`부터 `0436`까지가 있다(`0430`·`0431`은 없다). `0424`와 `0429`는 앞선 판으로 되돌릴 수 없으니 올리기 전에 DB를 백업하고, 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **세션이 공개 npm 레지스트리에서 나온 지 7일이 안 된 버전을 받지 않습니다.**(JeongJaeSoon/werft#2649) egress proxy가 패키지 문서에서 그 버전을 빼서 `npm install`이 7일 지난 버전을 고르게 하고, 그 버전의 tarball은 `403`과 받을 수 있게 되는 날짜로 거절합니다. 거절한 받기는 세션의 실패한 `fetch_package` receipt로 남습니다.
- **Bun도 7일 확인을 거쳐 받습니다.**(JeongJaeSoon/werft#2649) Bun에게 주는 패키지 문서에서 공개 npm 레지스트리의 tarball 주소를 빼서, Bun이 받기를 레지스트리 route로 묻게 합니다. 그래서 `bun add`가 `403`으로 실패하지 않습니다. npm에게 주는 문서는 그대로입니다.
- **세션이 내부 레지스트리 주소를 더하는 push는 거절됩니다.**(JeongJaeSoon/werft#2649) push가 더하는 줄에 worker용 패키지 route 주소(`bun add`가 `bun.lock`에 적는 주소 등)가 있으면 `internal_registry_address`로 거절하고, 에이전트에게 파일 경로와 고치는 법을 알려 줍니다.
- **에이전트가 `get_push_request`에서 push가 실패한 이유를 읽습니다.**(JeongJaeSoon/werft#2649) 새 `push_error`에 거절 코드, 할 일, 내부 주소 거절이면 파일 경로가 실립니다. `non_fast_forward` 같은 기존 거절에도 이유가 실립니다.
- **공개 RubyGems와 Go 레지스트리에서도 나온 지 7일이 안 된 버전을 받지 않습니다.**(JeongJaeSoon/werft#2675, JeongJaeSoon/werft#2681) RubyGems는 `/info` 목록에서 그 버전 줄을 빼고 `.gem` 받기를 `403`으로 거절하고, Go는 `/@v/list`에서 빼고 `.info`·`@latest`·`.mod`·`.zip`을 이유 글과 함께 `403`으로 거절합니다(go 명령이 이유를 찍습니다). Gemfile.lock이 그 버전을 고정하면 Bundler는 받기 전에 "has removed it"으로 멈춥니다. rubygems.org에서 그 버전의 게시 날짜를 보면 대기 때문인지 알 수 있습니다. 경로를 퍼센트 인코딩해 물어도 같은 판단을 받고, 판단할 수 없는 꼴의 패키지 경로는 거절합니다. 이 대기는 egress proxy도 이 판으로 올려야 켜집니다(옛 proxy는 RubyGems·Go를 거르지 않습니다).
- **npm 패키지 문서를 끝 슬래시(`/undici-types/`)로 묻거나 버전 문서(`/<이름>/<버전>`, `/<이름>/latest`)를 물어도 7일 확인을 거칩니다.**(JeongJaeSoon/werft#2675) 끝 슬래시 문서에서도 7일이 안 된 버전을 빼고, 7일이 안 된 버전을 가리키는 버전 문서는 tarball과 같은 이유 글과 `403`으로 거절합니다.
- **공개 패키지 레지스트리를 에이전트마다 끄고 켤 수 있습니다.**(JeongJaeSoon/werft#2691) 에이전트 상세 접근 탭의 '패키지 레지스트리' 스위치(`PATCH /v1/agents/{id}`의 `packages_enabled`)를 끄면 그 에이전트의 세션은 다음 요청부터 `packages_off` 이유와 함께 거절됩니다(npm과 go 명령이 그 이유를 찍습니다). 새 에이전트는 꺼진 채로 만들어집니다.
- **삭제되거나 멈춘 에이전트의 세션은 스위치가 켜져 있어도 공개 레지스트리 요청이 거절됩니다.**(JeongJaeSoon/werft#2698) 켠 채 삭제한 에이전트의 진행 중 세션도 다음 요청부터 `packages_off`로 거절됩니다.
- **담당 팀 구성원 모두가 그 에이전트의 관리자다**(JeongJaeSoon/werft#2589). 지금까지는 담당 팀의 팀 관리자(`lead`)만 관리자였고, 구성원은 설정을 읽기만 했다. 이제 담당 팀의 활성 구성원은 역할과 관계없이 그 에이전트의 모든 관리 동작(설정 바꾸기, release, 활성화, 승인 요청 답하기 등)을 한다. 승인 카드·질문 모달·콘솔·API의 승인과 "이 세션에서 허용"의 다시 판정도 같은 규칙을 따른다. 개인 관리자와 관리자 팀은 그대로 쓰이고 넓어지지 않는다. 담당 팀이 필수가 되기 전에 팀 없던 에이전트를 맡은 보관 팀만 이전처럼 팀 관리자가 관리자이고 구성원은 관리자가 아니다.
- **담당 팀에는 활성 구성원이 한 명 이상 남는다**(JeongJaeSoon/werft#2589). 담당 팀의 마지막 활성 구성원을 빼거나, 활성 구성원이 없는 팀으로 담당 팀을 바꾸거나, 그런 팀으로 에이전트를 만들면 `409 LAST_AGENT_ADMIN`이고 `error.details.agent_ids`에 그 에이전트가 담긴다. 데이터베이스 trigger도 같은 변경을 거절한다. 팀 역할 바꾸기는 이 수를 바꾸지 않아 막지 않고, 담당 팀인 팀 삭제는 전처럼 `409 TEAM_MANAGES_AGENTS`다. 보관 팀이 맡지 않은 에이전트는 개인 관리자 행의 마지막 하나도 뺄 수 있다.
- **비활성화는 거절하지 않고 관리자가 남지 않는 에이전트를 알린다**(JeongJaeSoon/werft#2589). 구성원·계정 비활성화(API, 콘솔)로 담당 팀에 활성 구성원이 남지 않는 에이전트는 응답의 `agents_left_without_admin`에 담기고 콘솔이 알림으로 보인다. 그 에이전트의 승인 요청은 답할 다른 사람이 없는 자리에서 `409 NO_APPROVER`로 거절된다.
- **`DATABASE_URL`의 `connectionString` 매개변수 안에 적은 값이 DB 풀의 시간 한도와 읽기 전용 설정을 덮지 못합니다**(JeongJaeSoon/werft#2613). 전에는 그 안의 `statement_timeout`·`query_timeout`·`idle_in_transaction_session_timeout`이 코드의 한도보다 앞섰고, 그 안의 `options`가 읽기 전용 풀의 읽기 전용 설정을 지웠습니다. 이제 그 매개변수는 붙을 곳(host, database, 계정)을 정하고, 안쪽의 `ssl`·`sslmode`·`options`(일반 풀)·`application_name`도 그대로 적용됩니다. 덮이지 않는 것은 시간 한도와 읽기 전용 설정뿐이고, 한도는 코드 값입니다. 올릴 때 할 일은 없습니다. 이 매개변수를 쓰지 않는 설치(Compose와 차트의 기본값)는 달라지는 것이 없습니다.
- **Compose 설치에서 주소를 스스로 알리지 않는 컨테이너의 주소도 내부 네트워크 대상에서 막습니다**(JeongJaeSoon/werft#2650). maintenance, conversation runtime, migrate, postgres, 로컬 object store가 그렇습니다. scheduler가 자기 Compose project에 속한 그 컨테이너들의 주소를 Docker에서 읽어 대신 알리므로, 추가 네트워크에 붙인 주소와 conversation runtime 전용 네트워크의 주소로 하는 사설 MCP·모델 연결의 등록과 discover가 400 `address_not_allowed`로 거절됩니다. 전에는 등록됐습니다. 같은 project에 있는 운영자의 서버는 읽지 않습니다. Helm 차트는 conversation runtime Pod를 답하는 headless Service를 더해 그 Pod의 주소를 막습니다.
- **Compose 설치의 앱(api·scheduler·reconciler·slack·maintenance)이 superuser가 아니라 행 권한만 가진 role `werft_app`으로 DB에 붙습니다**(JeongJaeSoon/werft#2677). 전에는 모든 서비스가 Postgres superuser로 붙어서, 앱을 거쳐 DB에 닿은 SQL이 DB 서버의 파일을 읽거나 role을 만들 수 있었습니다. 이제 superuser로는 migrate만 붙고, migrate가 migration 뒤에 매번 이 role을 만들어 표의 읽기·쓰기 권한만 줍니다. 이 role로는 서버 파일 읽기, role 만들기, 표를 만들고 바꾸고 지우기가 거절됩니다. Kubernetes(차트) 설치는 달라지는 것이 없고, 권장 role 구성을 DB 연결 계약 문서에 적었습니다.
- **Compose 설치의 앱이 감사 행을 지우지 못합니다**(JeongJaeSoon/werft#2689). 앱이 DB에 붙는 role `werft_app`에서 `receipts`, `authz_decisions`, `tool_call_audits`의 `DELETE` 권한을 거둡니다. 보존 기간이 지난 `authz_decisions`·`tool_call_audits` 행은 migration이 만든 함수가 지우고, 그 함수는 30일 안의 행을 지우지 않습니다. 그래서 앱을 거쳐 DB에 닿은 SQL이 30일 안의 감사 기록을 지울 수 없습니다. 30일보다 오래된 행은 워크스페이스의 보존 기간을 낮춘 SQL이 그 함수로 지울 수 있습니다. 업그레이드 도중 앞선 control-host가 도는 동안에는 `authz_decisions`·`tool_call_audits`의 권한이 남고, control-host를 올리면 거둡니다. Kubernetes(chart) 설치는 앱의 role이 표의 주인이라 권한이 그대로입니다.
- **migrate가 돌 때마다 `werft_app`에 저장된 설정과 연결 수 제한을 기본값으로 되돌립니다**(JeongJaeSoon/werft#2689). role은 자기 설정을 스스로 저장할 수 있어, 앱을 거친 SQL이 모든 앱 연결을 읽기 전용으로 만들거나 짧은 timeout을 걸어 둘 수 있었습니다. 이제 다음 migrate가 그것을 지웁니다.
- **멈춤을 알리지 못하고 끝난(SIGKILL, OOM) 구성요소의 주소를 다른 구성요소 이름으로 답하는 컨테이너가 물려받아도, 옛 알림이 그 주소를 대신하지 않습니다**(JeongJaeSoon/werft#2625). 전에는 그 프로세스의 마지막 알림이 최대 45초 동안 살아 있는 것으로 읽혀, 그 주소로 답하는 알리지 않는 컨테이너를 대신 보증했고 그동안 내부 네트워크 대상의 등록과 호출이 열려 있었습니다. 이제 이름이 답한 주소는 그 이름의 구성요소가 알린 주소로만 덮이고, 아니면 목록을 모르는 것으로 보아 내부 네트워크 대상은 503 `installation_hosts_unavailable`입니다. 같은 구성요소 이름으로 답하는 프로세스가 물려받는 경우는 전처럼 최대 45초 동안 옛 알림이 대신합니다.
- **내부 네트워크로 등록한 연결은 보내기 직전에 설치 주소 목록과 한 번 더 대조합니다**(JeongJaeSoon/werft#2661). egress proxy는 upstream과 연결이 선 뒤 요청을 쓰기 전에 API에 그때의 목록을 다시 물어 대조하고, control-host도 직접 보내는 요청(모델 목록 읽기, 사설 MCP 서버의 discover와 등록)에서 연결이 선 뒤 목록을 다시 읽습니다. 전에는 목록이 grant를 만들 때의 값이라, 그 뒤 새 주소로 다시 뜬 구성 요소나, 주인 없는 주소로 걸어 둔 연결이 그 주소를 구성 요소가 받는 순간 서는 경우에 요청이 그 구성 요소로 나갈 수 있었습니다. 이제 그때 설치 주소이면 아무것도 쓰지 않고 거절하며, 목록을 얻지 못하면 보내지 않습니다. egress proxy와 API가 모두 이 판일 때 적용되고, 한쪽이 앞선 판인 동안에는 전처럼 동작합니다.
- **네트워크에서 뗀 컨테이너의 주소는 약 1초 더 막힙니다**(JeongJaeSoon/werft#2661). Compose 설치에서 scheduler가 주소를 대신 알리는 컨테이너(maintenance, conversation runtime, postgres, 로컬 object store)를 네트워크에서 떼면(`docker network disconnect`), 그 주소는 scheduler의 다음 읽기와 알림이 닿을 때까지(1초 남짓) 내부 네트워크 대상에서 계속 거절됩니다. 닫힌 쪽으로만 늦습니다. postgres의 주소는 전에는 떼는 즉시 풀렸습니다. 네트워크를 붙일 때 다음 읽기까지 남는 틈은 전과 같습니다.
- **Slack 채널에 이어진 세션은 웹 메시지·API key·이어 가기·push 결정 뒤 turn에서도, turn을 받을 때마다 그 채널이 다른 조직과 공유됐는지 Slack에 다시 묻습니다**(JeongJaeSoon/werft#2674). 전에는 Slack 글로 들어온 turn만 다시 물어, `channel_shared` 이벤트 없이 공유된 채널의 세션을 웹이나 API로 이어 쓰면 워크스페이스 MCP 서버가 불렸습니다. MCP를 부르는 egress도 '공유 아님'이라는 답이 5분보다 오래됐으면 다시 물은 뒤에만 부르고, Slack이 답하지 않으면 `mcp_place_unconfirmed`로 거절합니다.
- **한 turn에 묶인 Slack 글 가운데 M1이 조용히 둔 글도 작성자를 읽어, 게스트나 다른 조직 사람의 글이 묶이면 그 turn의 워크스페이스 MCP 호출을 거절합니다**(JeongJaeSoon/werft#2674).
- **Slack 종류를 확인하지 못한 글쓴이가 묶인 turn은 외부 사용자의 turn으로 다룹니다**(JeongJaeSoon/werft#2674). `users.info`가 답하지 않은 글쓴이의 글이 함께 묶이면, 그 turn의 워크스페이스 MCP 호출은 `mcp_place_external`로 거절됩니다. 조용히 둔 글쓴이를 읽지 못해도 요청은 기다리지 않고 그대로 처리됩니다.
- **'공유 아님'으로 기록된 Slack 채널도 허용된 입력마다 Slack에 다시 물어, `channel_shared` 이벤트 없이 다른 조직과 공유된 채널에서는 워크스페이스 MCP 서버를 부르지 않습니다**(JeongJaeSoon/werft#2645). 전에는 채널을 한 번 '공유 아님'으로 들은 뒤 이벤트가 오지 않으면, 공유된 뒤에도 그 채널의 세션이 서버를 계속 불렀습니다. Slack이 답하지 않으면 그 채널은 다음 답을 들을 때까지 `mcp_place_unconfirmed`로 거절됩니다. 허용된 채널 입력마다 `conversations.info`를 한 번 부릅니다.
- **요청자를 알 수 없는 push 결정 뒤의 turn과, 게스트나 다른 조직 사람의 글이 함께 묶인 turn도 워크스페이스 MCP 서버를 부르지 않습니다**(JeongJaeSoon/werft#2645). 앞의 것은 `mcp_place_unconfirmed`, 뒤의 것은 `mcp_place_external`로 거절됩니다.
- **한 turn에서 MCP 서버의 규칙이나 설정으로 거절된 호출의 receipt는 서로 다른 거절 50개까지만 하나씩 남습니다.**(JeongJaeSoon/werft#2654) 그 뒤의 새 거절은 그 turn의 요약 receipt 하나(이유 `more_refusals`, 도구 이름 없음)로 모이고, 거절 응답에는 그 요약 receipt의 id가 붙습니다. 에이전트가 없는 도구 이름을 계속 불러도 receipt 행이 끝없이 늘지 않습니다. 거절 메시지와 허용 범위는 바뀌지 않으며, 올릴 때 할 일은 없습니다.
  - 이미 receipt가 있는 거절을 다시 부르면 지금처럼 그 receipt를 가리킵니다.
  - 워크스페이스 서버의 자격·연결·장소 거절은 이 상한에 들지 않습니다.
- **werft·GitHub 내장 MCP 서버와 워크스페이스 원격 MCP 서버가 도구 호출을 거절하면 `call_mcp` 실패 receipt를 남깁니다.**(JeongJaeSoon/werft#2640) 지금까지는 워크스페이스 서버의 자격·연결·장소 거절에만 receipt가 남았습니다. 이제는 허용되지 않은 JSON-RPC method, 허용 목록 밖의 도구, 에이전트에서 GitHub를 끈 경우, 세션을 시작한 사람이 없는 경우에도 오류 코드 `FORBIDDEN`인 receipt가 남고, 거절 응답에 그 receipt id가 붙습니다. 거절 메시지와 허용 범위는 바뀌지 않으며, 올릴 때 할 일은 없습니다.
  - receipt에는 서버, 거절 이유, 도구 이름만 남습니다. 도구 인자와 응답 본문은 남지 않습니다.
  - 한 turn 안에서 같은 거절이 되풀이되면 receipt는 하나만 남습니다.
  - release에 GitHub 설정이 없어서 GitHub 호출을 거절한 경우에는 지금처럼 receipt를 남기지 않습니다.

### 운영자가 할 일

- **untracked 파일의 상한이 256 MiB에서 checkpoint 하나에 10 GiB로 바뀌고, admin이 정하는 설치 설정이 된다.**(JeongJaeSoon/werft#2659) 설정 > 워크스페이스 > 실행 한도의 **체크포인트 저장본**(`checkpoint_workspace_limit_bytes`, 256 MiB–1 TiB, 기본 10 GiB)이다. git bundle 사슬과 커밋하지 않은 파일을 더한 양이고, 같은 내용은 한 번만 센다. checkpoint는 untracked 파일을 내용 주소로 저장해 앞 checkpoint가 올린 내용을 다시 올리지 않고, 256 MiB를 넘는 파일은 256 MiB 조각으로 나눠 올린다. 상한을 넘은 세션은 그 checkpoint를 저장하지 않고 worker가 자리를 계속 쓰며, 세션의 Slack 스레드에 한 번 알린다. migration은 없다.
  - control-host를 먼저 올리고 worker도 같은 upgrade에서 올린다. 이전 control-host는 새 worker가 조각으로 올린 checkpoint를 거절하고, 되돌린 빌드는 그런 checkpoint에서 이어 가지 못한다.
  - 10 GiB를 쓰려면 작업 공간 quota(`EXECUTION_WORKSPACE_QUOTA_MB`, Helm `worker.workspace.quotaMb`, 기본 4096)도 그만큼 있어야 한다.
- **커밋한 내용의 bundle이 256 MiB를 넘어 저장하지 못한 checkpoint도 상한 초과(`workspace_too_large`)로 알린다.**(JeongJaeSoon/werft#2686) 전에는 "다시 시도합니다"라는 저장 실패로 알렸지만 같은 거절이 되풀이될 뿐이었다. 안내는 큰 파일을 지우거나 작업 공간 밖으로 옮기고, 큰 파일을 커밋했다면 그 커밋도 되돌리라고 한다. 그 밖의 저장 실패 안내에서도 "다시 시도합니다"를 뺀다. migration은 없다.
- **compose의 api가 OOM이나 crash로 끝나면 다시 뜬다(`restart: unless-stopped`).**(JeongJaeSoon/werft#2686) 다른 상주 서비스와 같은 정책이다. api를 일부러 멈춰 두는 운영이라면 `docker compose stop api`로 멈춘다.
- **checkpoint에서 복원한 세션은 `.gitignore`로 빠져 되살리지 않은 경로를 Slack 스레드와 웹 콘솔 대화에 한 줄로 알리고, 에이전트의 첫 입력 앞에도 붙인다.**(JeongJaeSoon/werft#2686) 이름은 checkpoint의 manifest 옆 `ignored.json`에 남고 manifest는 그대로라, worker만 되돌려도 그 checkpoint를 복원한다. 올리는 순서는 상관없다. 이전 control-host는 새 worker가 보낸 목록을 거절하고, worker는 목록 없이 다시 보내 알림만 빠진다.
- **기다리는 일수는 API의 `PACKAGES_MIN_RELEASE_AGE_DAYS`(기본 `7`, `0`이면 끔)로 바꿉니다.**(JeongJaeSoon/werft#2649) lockfile에 7일 안에 나온 버전을 고정한 저장소의 설치는 그 날짜까지 이유와 함께 실패합니다. 급하면 값을 낮추고 API를 다시 띄웁니다. Compose는 `docker compose`를 실행한 셸의 값을 API에 넘기므로 그 값을 주고 api 컨테이너를 다시 만들고, Helm은 `api.extraEnv`에 넣습니다. 옛 egress proxy는 이 값을 무시하므로 API와 proxy를 함께 올립니다.
- **API에도 scheduler와 같은 `EXECUTION_EGRESS_PROXY_URL`·`EXECUTION_EGRESS_CREDENTIAL_PORT`를 줍니다.**(JeongJaeSoon/werft#2649) compose와 Helm chart는 알아서 줍니다. 직접 배포한다면 API에도 같은 값을 넣습니다. 없으면 API는 host와 상관없이 `/packages/<route>/` 경로로 찾고, 기동 로그에 경고를 남깁니다.
- **기존 에이전트는 공개 레지스트리 스위치가 켜진 채로 옮겨집니다.**(JeongJaeSoon/werft#2691) 닫으려면 에이전트마다 끕니다. 에이전트 없이 시작된 옛 세션은 공개 레지스트리 요청이 거절됩니다.
- **skill 지정의 '선택(optional)' 모드가 없어집니다. 스킬은 에이전트마다 켜거나 끌 뿐이고, 웹·Slack·API 어디서 시작한 세션이든 같은 스킬을 받습니다. 모든 에이전트에 쓰려면 워크스페이스에서 필수로, 일부면 에이전트에서 켭니다.**(JeongJaeSoon/werft#2643) 저장소 skill은 워크스페이스에 지정할 수 없으니 쓰는 에이전트마다 켭니다.
  - migration `0429_skill_optional_mode_removed`가 에이전트의 선택 지정을 필수로 바꿉니다. 그 에이전트의 모든 새 세션이 그 스킬을 받습니다.
  - 워크스페이스의 선택 지정은 지웁니다. 필수로 바꾸면 모든 에이전트의 모든 세션에 들어가기 때문입니다. 지운 지정은 migration 로그의 NOTICE `workspace optional skill attachments removed (workspace name)`에 워크스페이스 id와 이름으로 남으니, 계속 쓰려면 그 목록을 보고 워크스페이스에 필수로 지정하거나 쓰는 에이전트에 지정합니다.
  - CHECK `extension_attachments_mode_check`가 `required`, `forbidden` 둘만 받으므로 되돌릴 수 없습니다. migration 뒤 앞선 control-host가 선택으로 지정하면 CHECK에 걸려 실패합니다. web과 control-host를 같이 올립니다.
  - 지운 워크스페이스 지정의 이름은 migrate 로그에만 남고, 워크스페이스 관리자에게는 알리지 않습니다(JeongJaeSoon/werft#2657). 그 스킬을 쓰던 워크스페이스가 있으면 운영자가 로그를 보고 관리자에게 알립니다.
  - 지정 API(`PUT /v1/workspace/skills/{name}/attachment`, `PUT /v1/agents/{id}/skills/{name}`)에 `mode: optional`을 보내면 400 `BAD_REQUEST`, `details.reason_code` `skill_mode_removed`로 거절하고, 문구가 `required`를 보내라고 알립니다. 이 값을 보내는 스크립트를 고칩니다.
  - 세션 생성 요청(`POST /v1/sessions`)의 `extensions.enable`·`extensions.disable`은 거절하지 않고 무시합니다. 세션 거절 이유 `not_optional`, `bundle_not_found`는 더 나오지 않습니다.
- **Slack 비공개 채널의 승인 대기는 그 채널을 승인할 수 있는 에이전트 관리자의 홈 '지금 할 일'과 에이전트 목록에 보입니다**(JeongJaeSoon/werft#2608). 홈 채널 지정 같은 Slack 설정 단계가 남아 있어도 따로 함께 보이고, 승인할 수 없는 워크스페이스 admin에게는 보이지 않습니다. 올리기 전에 열어 둔 탭은 새로 고치면 보입니다.
- **App webhook이 설정된 설치에서는 push 뒤 몇 초 안에 새 판을 찾습니다. web과 API를 같이 올립니다.**(JeongJaeSoon/werft#2609) App 설치로 읽는(`access`가 `installation`) 스킬 저장소는 따르는 브랜치나 태그에 push가 오면 확인을 시작하고, 찾은 판은 다른 확인처럼 관리자 승인을 기다린다. 확인은 webhook 내용을 믿지 않고 App 설치가 그 저장소를 아직 덮는지부터 GitHub에 다시 묻는다. 공개 저장소, 켠 스킬이 없는 저장소, `access_lost`나 `owner_changed`로 멈춘 저장소는 push로 깨우지 않고 하루 확인과 지금 확인으로 찾는다.
  - 마지막 확인의 `trigger.kind`에 `push`가 생긴다. 앞선 web은 push로 확인한 저장소의 화면을 열면 오류로 깨진다. 앞선 control-host는 webhook을 받아도 서명을 확인한 뒤 202만 준다.
- **업그레이드 뒤 열려 있던 Werft 탭을 새로 고칩니다**(JeongJaeSoon/werft#2599, JeongJaeSoon/werft#2618). 올리기 전에 열어 둔 탭은 앞선 web(`v0.6.5`까지) 그대로라서, 경로로 GitHub skill을 추가하거나 동기화를 설정하는 대화상자가 없어진 API를 불러 404 알림을 띄웁니다. 운영 web은 skill 응답이 계약과 어긋나도 보고만 하고 값을 그대로 쓰므로 **스킬 라이브러리**의 목록은 보입니다. 같은 탭의 스킬 저장소 화면은 새 확인 결과나 push 확인 기록을 읽으면 오류 화면이 됩니다(JeongJaeSoon/werft#2598, JeongJaeSoon/werft#2609). 새로 고치면 풀립니다.
- **업그레이드 뒤 열려 있던 Werft 탭을 새로 고칩니다**(JeongJaeSoon/werft#2598). 올리기 전에 열어 둔 탭은 앞선 web 그대로라서, 저장소 확인 결과가 `access_lost`나 `access_changed`로 오면 스킬 저장소 목록과 상세 화면이 오류로 깨집니다. 새로 고치면 풀립니다.
- **두 저장소의 skill이 엔진에 같은 plugin 이름을 주는 세션은, 한쪽 plugin을 `<이름 앞부분>-<저장소 id 해시 8자>`로 바꿔 엔진에 준다**(JeongJaeSoon/werft#2594). 출처 이름 겹침 거절(JeongJaeSoon/werft#2590)보다 먼저 등록되어 이미 겹쳐 있는 판에서 생긴다. 저장된 행은 바뀌지 않고 migration도 없다. 바꾼 이름은 세션 생성 receipt의 `result.extension_plugins`에 적힌다. worker 이미지를 control-host와 함께 올린다. 바꿀 이름이 있는 세션은 `renamed_extension_plugins`를 알리는 worker가 claim할 때까지 기다린다(503, 다시 시도).
- **올린 뒤 담당 팀에 활성 구성원이 없는 에이전트를 찾아 구성원을 더한다**(JeongJaeSoon/werft#2589). 이미 그런 에이전트는 마이그레이션이 그대로 두고, 그 상태를 새로 만드는 변경만 막는다. 그런 에이전트는 관리할 사람이 없고 승인 요청이 `409 NO_APPROVER`가 될 수 있다. 다음 SQL로 찾는다: `select a.workspace_id, a.id, a.name from agents a join member_teams t on t.id = a.managing_team_id where a.deleted_at is null and a.status <> 'archived' and not t.holds_unassigned and (t.archived_at is not null or not exists (select 1 from member_team_members mm join memberships m on m.workspace_id = mm.workspace_id and m.user_id = mm.user_id join users u on u.id = mm.user_id where mm.team_id = t.id and mm.removed_at is null and m.disabled_at is null and u.disabled_at is null));`
  - 새 마이그레이션은 담당 팀 규칙의 trigger를 더한다. 이전 이미지로 되돌려도 trigger는 남아 담당 팀을 비우는 제거·담당 팀 변경·팀 보관을 계속 거절하고, 이전 이미지는 이 거절을 `409 LAST_AGENT_ADMIN`이 아닌 오류로 답한다. 그 밖의 이전 이미지 동작은 그대로다.
- **`v0.6.4` 이하에서 열어 둔 웹 탭은 새로 고칩니다.**(JeongJaeSoon/werft#2678) 구성원 목록의 `actions`가 호환용 `change_role.owner` 칸을 더 보내지 않아, 새로 고치지 않은 탭에서 구성원 편집을 누르면 대화상자가 아니라 화면 전체가 오류 화면이 됩니다. 새로 고치면(오류 화면의 '다시 시도'도 같습니다) 돌아오고, 데이터는 바뀌지 않습니다.
- **`timed_park_enabled`(기본 꺼짐)를 켜면 승인 카드에 5분 동안 답이 없을 때 세션이 일시 정지되고 worker를 놓습니다. 7일 안에 승인하면 이어서 하고, 에이전트가 같은 호출을 다시 할 때 한 번 실행됩니다.**(JeongJaeSoon/werft#2604) 7일 동안 답이 없으면 요청은 만료되어 거절로 보고, 세션은 그 거절을 받아 이어서 진행합니다. 작업은 닫지 않으므로 Slack에서 연 세션은 같은 스레드에서, 그 밖의 세션은 웹의 세션에서 이어 말하면 이어 갑니다. 만료되면 Slack에서 연 세션은 그 스레드의 줄로, 그 밖의 세션은 Slack 계정을 연결한 요청자에게 Slack DM으로 알리고, 웹의 세션 대화에도 줄을 남깁니다. 사람이 직접 일시 정지한 세션은 그대로 둡니다. 시간 설정은 `pending_request_park_after_sec`과 `parked_request_ttl_sec`입니다.
  - 올릴 때 `slack` 역할을 api·reconciler와 함께, 또는 먼저 올립니다. 옛 `slack` 이미지가 남은 채 새 api·reconciler가 승인 대기(`approval_wait`) 줄을 판단하면, 옛 `slack`이 만료 줄을 보내지 않고 `failed`(`not_addressed`)로 닫을 수 있어 요청자가 만료 알림을 받지 못합니다.
- **비공개 채널 세션의 에이전트 관리자에게 가는 승인 대기 DM은, `slack` 서비스가 보내기 직전에 Slack에서 그 채널의 멤버인지 다시 확인한다. `slack`을 control-host보다 먼저 올린다.**(JeongJaeSoon/werft#2629) 전에는 채널 멤버 캐시(5분)가 식어 있으면 그 관리자의 DM을 쓰지 않았다. 이제는 확인할 채널을 실어 쓰고, 멤버가 아니면 보내지 않고 닫으며, Slack 목록을 읽지 못하면 다시 시도한다.
  - 앞선 `slack`은 실린 채널을 보지 않고 DM을 그대로 보낸다. 그래서 새 control-host가 쓴 행을 앞선 `slack`이 받으면 채널 밖의 관리자에게 DM이 갈 수 있다. 되돌릴 때는 control-host를 먼저 내린다.
  - 웹의 승인 요청 목록은 시간 park가 꺼져 있거나 사람이 직접 일시 정지한 세션에서 "누군가 다시 시작할 때까지 멈춰 있다"고 말하고, 세션 대화에 park와 만료 줄을 그린다. 할 일은 없다.
- **시간 park(`timed_park_enabled`)를 켠 설치에서 park된 승인 요청을 승인자에게 다시 알린다. migration, `slack`, control-host 순서로 올린다.**(JeongJaeSoon/werft#2607) park 때 요청자에게, 4시간 뒤 에이전트 관리자에게, 그 뒤 하루마다와 만료 전날에는 둘 다에게 알린다. Slack 스레드에서 연 세션은 그 스레드에 한 줄을 달고, Slack DM은 Slack 계정을 연결한 승인자에게만 간다. 콘솔 홈 '지금 할 일'에는 승인을 기다리며 멈춘 세션 줄이 뜬다. `timed_park_enabled`가 꺼져 있으면 알림을 만들지 않는다.
  - migration `0425_approval_dm_outbox`가 outbox 종류 `approval_dm`을 더하고, CHECK `slack_outbox_channel_check`가 이 종류에만 Slack 사용자 id 채널을 허용한다. 두 CHECK는 넓히기만 하며 NOT VALID로 더한 뒤 따로 VALIDATE한다.
  - 앞선 `slack` 서비스는 새 control-host가 넣은 `approval_dm` 행을 Slack에 보내지 않고 `failed`(`not_addressed`, 시도 0번)로 닫는다. 그래서 `slack`을 control-host보다 먼저 올린다.
- **비공개 저장소는 Werft GitHub App을 그 저장소에 설치한 뒤 추가할 수 있습니다. web과 API를 같이 올립니다.**(JeongJaeSoon/werft#2592) 작성용 App의 설치가 덮는 저장소는 그 설치로 읽고(`access`가 `installation`), 처음 읽은 판도 다른 판처럼 승인 대기에 올라 admin 한 명이 승인해야 쓰인다. 저장소를 읽는 권한은 설치에서 오고, 추가하거나 승인하는 사람의 GitHub 권한은 보지 않는다. 설치가 저장소를 놓거나, 지워지거나 정지되거나, contents 읽기 권한을 잃으면 확인이 아무것도 읽지 않고 `access_lost`를 남긴다. App을 다시 설치해 설치 번호가 바뀌면 다음 확인이 저장소를 새 설치로 옮긴다.
  - 등록 거절 `repository_not_found`가 `repository_not_reachable`로 바뀐다. 이 `reason_code`를 읽는 스크립트를 고친다. `repository_not_public`은 이제 App 설치가 덮지 않는 비공개 저장소에만 쓴다.
  - 공개 저장소로 추가한 저장소를 App 설치가 덮게 되면 확인이 공개 길로 읽지 않고 `access_changed`를 남긴다. 저장소 화면의 App 설치로 읽기(`POST /v1/workspace/skill-repositories/{id}/access`, owner·admin)로 옮기면 그 설치로 읽고, 새로 읽은 내용은 승인을 기다린다.
  - migration `0423_skill_repository_access_installation`이 CHECK `skill_repositories_access_check`를 `public`, `installation` 둘로 넓힌다. 앞선 control-host는 `installation` 행을 공개 저장소로 읽어, 비공개 저장소면 `source_missing`만 쓰고 아무것도 저장하지 않는다. 앞선 web은 새 확인 결과(`access_lost`·`access_changed`)에서 오류로 화면이 깨지고, 탭을 새로 고치면 풀린다(JeongJaeSoon/werft#2598).
- **경로로 등록한 GitHub skill과 그 지정이 지워집니다. 계속 쓰려면 업그레이드 전에 그 저장소를 저장소 skill로 추가합니다.**(JeongJaeSoon/werft#2599) migration `0424_skill_path_sources_removed`가 그 skill의 지정을 모두 지우고, 판은 보관한다(행과 객체는 남는다). 그 판을 고정한 세션은 다시 이어도 고정한 판을 쓰고, 새 세션은 그 판을 켤 수 없다. 같은 이름으로 올리는 업로드는 409 `name_retired`로 거절된다. 출처 행을 지운 뒤 `skill_git_sources.repository_source_id`를 NOT NULL로 바꾸므로 되돌릴 수 없다.
  - `POST /v1/workspace/skills/github`, `POST /v1/workspace/skills/{name}/sync/check`, `PUT /v1/workspace/skills/{name}/sync`, `PUT /v1/workspace/skills/{name}/sync/auto-approve`는 없어져 404다. skill 응답의 `git`에서 `sync_enabled`, `webhook`, `auto_approve`가 빠지고 `skill_repository_id`는 늘 값이 있다. `POST /v1/github/webhook`은 서명을 확인한 뒤 202로 받기만 한다.
  - web과 control-host를 같이 올린다. migration 뒤에 앞선 control-host로 경로 등록을 하면 NOT NULL에 걸려 실패하고, 앞선 web의 경로 추가는 새 control-host에서 404다.
- **자동 모드가 막거나 판정하지 못한 도구 호출이 사람에게 권한 요청으로 간다**(JeongJaeSoon/werft#2633). 허용하면 그 turn에서 같은 호출이 한 번 실행되고, 거부하면 그 turn 안에서 같은 호출은 다시 묻지 않고 거절된다. 서버와 worker가 모두 이 판일 때만 켜지므로 서버를 먼저 올린다. 한쪽이 옛 판이면 예전처럼 모델이 거절 결과를 받는다. 되돌리면 그 쪽부터 예전 동작으로 돌아간다.
  - 이 요청을 기다리는 동안 세션은 일시 정지되지 않고 worker 슬롯을 쥔다. 시간 park를 켠 설치에서도 이 요청은 park되지 않는다.
  - Slack 카드의 '이 세션 동안 허용' 버튼 옆 안내 줄이 경고 문구로 바뀐다.
- **Compose 설치는 API와 scheduler를 함께 올립니다**(JeongJaeSoon/werft#2650). `docker compose up -d`가 그렇게 합니다. 새 API는 scheduler의 이 알림을 기다리므로, 앞선 scheduler 이미지와 함께 도는 동안에는 설치 주소 목록이 서지 않아 내부 네트워크 대상의 등록·호출과 공개 모델 호출이 닫힙니다(`GET /v1/installation-status`의 원인 `address_unreported`). migration `0432`가 알림 테이블의 CHECK를 넓힙니다. Helm 설치는 할 일이 없습니다.
- **Compose(test-ops) 설치는 올리기 전에 env 파일에 `POSTGRES_APP_PASSWORD`를 더합니다**(JeongJaeSoon/werft#2677). 앱이 붙는 role `werft_app`의 비밀번호입니다. 영문, 숫자, `.` `_` `~` `-`만 쓰고 `POSTGRES_PASSWORD`와 다른 값으로 합니다. 값이 없으면 compose가 `POSTGRES_APP_PASSWORD must be set for test-ops`로 멈추고, `POSTGRES_PASSWORD`와 같으면 migrate가 거절합니다. 새로 설치할 때는 `init-config`가 채웁니다. egress proxy → control-host → worker 순서의 중간 release에서도 그대로 올라갑니다. 앞선 release로 되돌리면 앱은 다시 superuser로 붙고, role은 남지만 쓰이지 않습니다. 로컬 스택은 기본값을 써서 할 일이 없습니다.
  ```bash
  printf 'POSTGRES_APP_PASSWORD=%s\n' "$(openssl rand -hex 16)" >> /etc/werft/test-ops.env
  ```
- **`werft_app`에 직접 저장해 둔 설정이나 연결 수 제한이 있으면 올리기 전에 옮깁니다**(JeongJaeSoon/werft#2689). migrate가 돌 때마다 지우므로, 필요한 값은 DB의 설정이나 서버 설정에 둡니다. 그런 값을 둔 적이 없으면 할 일은 없습니다.
- **Helm 설치는 차트와 이미지를 함께 올립니다**(JeongJaeSoon/werft#2625). 차트가 API에 넘기는 `INSTALLATION_REPORTING_HOSTS`가 `이름=구성요소` 꼴로 바뀝니다. 새 API 이미지를 앞선 차트로 띄우거나 앞선 API 이미지를 새 차트로 띄우면 API가 기동하지 않고, rolling 교체는 앞선 Pod를 남긴 채 멈춥니다. Compose 파일을 고치지 않은 설치는 값이 그대로라 할 일이 없습니다. 되돌릴 때도 차트와 이미지를 함께 되돌립니다.
- **Compose 파일의 서비스 이름을 바꾸고 `INSTALLATION_REPORTING_HOSTS`를 그 이름으로 고쳐 쓴 설치는 새 판으로 올릴 때 그 값을 `이름=구성요소` 꼴로 함께 고칩니다**(JeongJaeSoon/werft#2641). 그런 값(예: `api,proxy`)은 앞선 판에서는 떴지만, 새 판의 API는 주소를 알리는 구성요소(`api`, `egress-proxy`, `scheduler`, `reconciler`, `slack`)가 아닌 항목이 있으면 `INSTALLATION_REPORTING_HOSTS names a component that reports no addresses`로 기동하지 않습니다. 문구에 문제 항목과 받는 구성요소 목록이 나옵니다. 이름이 다른 항목에 구성요소를 붙여 `api,proxy=egress-proxy`처럼 적으면 뜹니다. 앞선 판의 API는 `=`이 든 항목을 거절하므로, 값은 이미지와 함께 올리고 함께 되돌립니다.
- **egress proxy와 API를 함께 올립니다.**(JeongJaeSoon/werft#2661) 옛 egress proxy와 옛 API는 내부 네트워크로 등록한 연결을 보내기 직전에 다시 대조하지 않으므로, 한쪽만 올린 동안 egress proxy를 거치는 요청은 전처럼 다시 대조 없이 나갑니다.
- **워크스페이스 MCP 서버는 다른 조직과 공유한 Slack 채널, Slack 게스트나 다른 조직 사람이 요청한 turn에서는 불리지 않습니다**(JeongJaeSoon/werft#2626). 거절은 `call_mcp` 영수증의 `mcp_place_external`로 남고, 에이전트에게는 그 서버의 도구가 없는 것으로 보입니다.
  - 채널이 공유됐는지 Slack에서 아직 들은 적 없는 채널은 그 채널의 다음 입력이 확인할 때까지 `mcp_place_unconfirmed`로 거절됩니다. 올리기 전에 시작된 Slack turn도 요청자 종류가 남지 않아 그 turn 동안 같은 이유로 거절되고, 다음 입력부터 정상입니다.
  - migration은 없고 되돌릴 수 있습니다. 웹·콘솔·API 세션과 DM은 바뀌지 않습니다.
- **Slack 역할(`slack` 서비스)을 API 역할보다 먼저, 또는 함께 올립니다**(JeongJaeSoon/werft#2674). 이전 Slack 역할이 남아 있는 동안 그 역할이 받은 Slack 글은 공유를 다시 묻지 않아, 이벤트 없이 공유된 채널에서 마지막 답 뒤 최대 5분 동안 워크스페이스 MCP 서버가 불릴 수 있습니다. Compose 업그레이드 문서의 순서(egress proxy → control-host → worker)를 따르면 둘이 함께 바뀝니다. migration은 없습니다. Slack 멘션 하나의 `conversations.info` 호출은 2회에서 1회로 줄고, Slack 채널에 이어진 세션의 웹·API 입력은 채널마다 1회 부릅니다. Slack이 확인하지 못해 워크스페이스 도구를 쓰지 않은 turn은 답 아래에 그 까닭을 한 줄 답니다.
- **공유 채널이나 게스트 때문에 워크스페이스에 연결된 도구를 쓰지 않은 turn은 Slack 답 아래에 그 까닭을 한 줄 답니다. 따로 할 일은 없습니다.**(JeongJaeSoon/werft#2645) 다른 조직 사람의 DM을 거절하는 안내처럼 Werft 언어가 없는 사람에게 가는 안내는, 영어 대신 에이전트 카드가 정한 응답 언어로 갑니다. 카드가 사용자를 따르면 전처럼 영어입니다. migration은 없고 되돌릴 수 있습니다.
- **migration을 평소처럼 `slack` 서비스보다 먼저 적용합니다.**(JeongJaeSoon/werft#2634) migration `0428_slack_stop_failed_drop_reason`이 `slack_inbound_events`의 drop reason CHECK에 `stop_failed`를 더합니다. CHECK는 넓히기만 하며 NOT VALID로 더한 뒤 따로 VALIDATE합니다. Slack의 멈춤 낱말을 세션이 재시도로 풀리지 않게 거절하면 다섯 번 되풀이하지 않고 바로 닫고, 쓴 사람에게만 멈추지 못했다고 알립니다.
- **Claude Agent SDK를 0.3.334(엔진 2.1.334)로 올립니다. 0.3.319로 만든 릴리스는 내장 도구 목록이 같아 다시 릴리스하지 않아도 새 세션을 받고, 새 세션은 띄운 worker 이미지의 엔진으로 돕니다. 0.3.319 이미지에서 checkpoint를 남긴 세션은 그 이미지를 이전 이미지로 설정해 둔 동안에만 재개됩니다.**(JeongJaeSoon/werft#2656) 이전 이미지를 뺀 뒤 `recovery_required`(`incompatible_checkpoint`)로 멈춘 세션은 이전 이미지를 다시 설정에 넣고 `retry_restore`로 다시 시도합니다.
  - 설정한 worker 이미지가 0.3.319뿐이면, 새로 만든 릴리스(0.3.334 고정)의 세션도 그 옛 worker가 받아 0.3.319 엔진으로 돕니다. 아래의 동작 변화를 원하면 worker 이미지를 함께 올립니다. 이는 control-host가 `v0.6.6`인 동안의 동작입니다. control-host까지 `v0.6.5`로 되돌리면 `v0.6.6`에서 만든 릴리스(0.3.334 고정)의 세션은 `Session needs runtime version 0.3.334`를 남기고 `recovery_required`가 될 수 있습니다.
  - `auto` 모드에서 작업 공간 안 파일만 건드리는 셸 줄(파일 하나에 대한 단순한 `sed -i`, `mkdir`·`touch`·`cp`·`mv`)도 분류기가 판정합니다. 지금까지는 분류기 없이 실행됐습니다. Edit·Write 도구로 하는 작업 공간 안 쓰기는 지금처럼 바로 실행됩니다.
  - `claude-sonnet-5` 세션의 자동 요약 기준이 967,000 토큰에서 367,000 토큰으로 내려갑니다(엔진이 요약 기준을 400,000 토큰 창으로 셉니다). 대화가 그 크기를 넘으면 앞부분이 요약으로 바뀝니다. 세션의 첫 turn은 예외입니다(엔진이 그 turn의 기준을 늘립니다).
  - 릴리스가 허용하지 않은 MCP 리소스 도구 셋(`ListMcpResourcesTool`·`ReadMcpResourceTool`·`ReadMcpResourceDirTool`)은 모델에 보이지 않고, 불러도 실행되지 않습니다. 엔진이 hook 전에 돌려보내므로, 지금까지 `tool_call_audits`에 `deny`(`not_permitted`)로 남던 이런 호출의 행은 더 남지 않습니다.
- **Slack 답의 글 조각이 `verbatim`으로 나가고, 표가 든 답도 긴 줄을 나눠 blocks로 나갑니다. 따로 할 일은 없습니다.**(JeongJaeSoon/werft#2611) 대화 답과 표가 든 답의 글 조각도 다른 글처럼 `#채널` 이름을 링크로 바꾸지 않고, 맨 URL은 링크로 둡니다. 3,000자를 넘는 한 줄이나 긴 코드 블록이 든 답도 글로 떨어지지 않고 끝에 AI 표시 줄과 요청자 이름을 지킵니다. 대화 rollout이 `off`·`shadow`인 에이전트의 표가 든 답에도 같이 적용됩니다.
- **사용량 화면의 병합된 PR 하나당 비용에 그 세션들을 연 대화 턴(Slack 멘션·DM)의 비용이 더해집니다**(JeongJaeSoon/werft#2614). `GET /v1/usage/outcomes`에 `conversation_cost_usd`와 `conversation_cost_complete`가 생기고, `cost_per_merged_pr_usd`는 세션 비용과 대화 비용을 더해 병합된 PR 수로 나눈 값이 됩니다. 이 판부터 연 세션만 대화 턴과 이어지므로, 올리기 전에 열린 세션에는 대화 비용이 붙지 않습니다. 새 표를 하나 만드는 migration이 있고 기존 행은 바꾸지 않습니다.
- **scheduler가 접수와 worker 종료 알림으로 바로 pass를 돌려, 새 세션의 첫 launch와 끝난 worker의 slot 반납이 다음 주기를 기다리지 않습니다. scheduler가 DB 연결을 하나 더 씁니다.**(JeongJaeSoon/werft#2638) scheduler의 loop 프로세스는 `werft:scheduler-listen` LISTEN 연결을 풀 밖에 하나 둡니다. Helm 기본값의 상시 연결은 46에서 47로, Compose는 32에서 33으로 늡니다. transaction 모드 pooler를 거쳐 알림이 오지 않으면 경고 `Pass wake notices do not arrive on the listening connection; passes run at the interval only`를 한 번 남기고, 지금처럼 `SCHEDULER_INTERVAL_SEC`마다만 돕니다. 알림은 앞선 판과 섞여 돌아도 무해합니다: 앞선 control-host는 알림을 보내지 않아 scheduler가 주기로 돌고, 앞선 scheduler는 알림을 듣지 않습니다.
- **slack 역할이 Slack 이벤트 접수, 세션 turn과 대화 turn의 끝, 다른 역할이 넣은 outbox 글을 알림으로 받아 바로 pass를 돌립니다. 멘션 스레드와 rollout on 스레드의 '처리 중' 표시, 답, 실패 안내가 다음 주기를 기다리지 않습니다. slack 역할이 DB 연결을 하나 더 씁니다.**(JeongJaeSoon/werft#2662, JeongJaeSoon/werft#2685) 세션 turn은 worker가 끝낼 때, 승인을 기다리며 park할 때, lease를 잃거나 실행이 사라졌을 때, 실행을 띄우지 못해 포기할 때, 취소되거나 운영자가 결정할 때 알립니다. 대화 turn은 결정을 기록할 때, 대화 turn 큐에서 끝날 때(runtime이 끝을 알리거나, lease가 다 되거나, 아무도 가져가지 않을 때), 결정 없이 끝날 때 알립니다. 긴급 정지가 끊은 실행 중 turn과 시간이 지나야 생기는 일은 지금처럼 주기 pass가 맡습니다. slack의 loop 프로세스는 `werft:slack-listen` LISTEN 연결을 풀 밖에 하나 둡니다. Helm 기본값의 상시 연결은 47에서 48로, Compose는 33에서 34로 늡니다. slack replica를 늘리면 replica마다 9개를 셉니다. transaction 모드 pooler를 거쳐 알림이 오지 않으면 경고 `Pass wake notices do not arrive on the listening connection; passes run at the interval only`를 한 번 남기고, 지금처럼 `SLACK_ROLE_INTERVAL_SEC`마다만 돕니다. `SLACK_ROLE_INTERVAL_SEC` 기본값(2초)은 그대로입니다. 알림은 앞선 판과 섞여 돌아도 무해합니다: 앞선 control-host는 알림을 보내지 않아 slack 역할이 주기로 돌고, 앞선 slack 역할은 알림을 듣지 않습니다.
- **설치 카탈로그 MCP의 표 `mcp_servers`와 `agent_mcp_settings`를 지웁니다. 이 릴리스에서는 `v0.6.3` 아래로 되돌리지 않습니다.**(JeongJaeSoon/werft#2621) migration `drop_catalog_mcp`가 두 표와 카탈로그 쪽 예약 이름 CHECK를 지우고, 남은 카탈로그 MCP 저장값(`settings_credential`, `mcp:<이름>`)도 행이 없는 것까지 지웁니다. 표를 마지막으로 읽은 판은 `v0.6.2`이므로, 올린 뒤 `v0.6.2` 이하의 api로 되돌리면 설정을 읽다 실패합니다. `v0.6.3`부터 `v0.6.5`까지는 이 표를 읽지 않아 그대로 되돌릴 수 있습니다. 다만 `v0.6.3`·`v0.6.4`로 되돌릴 때는 `v0.6.5` 절의 안내(DB 백업 복원 또는 SQL로 owner 지정)를 따릅니다. `v0.6.5`의 migration이 owner를 admin으로 합친 DB에는 그 판들의 설치 설정 권한자가 없습니다.
  - 0304 뒤로는 새 행을 쓸 수 없어 남은 행은 보통 없습니다. 남은 것이 있으면 migrate 로그 `db.migrate.notice`에 서버 수와 이름, 선택 수, 저장값 수만 남고 url·자격 이름·값은 남지 않습니다.
  - 옛 release의 세션 시작과 체크포인트 복원이 읽는 `retired_catalog_mcp`·`retired_agent_mcp_settings`·`sessions.mcp_start`와, 카탈로그 서버를 적은 버전·release·초안을 거절하는 trigger는 남습니다.
  - 웹 에이전트 상세의 카드 칸에서 옛 카드의 `capabilities.mcp`를 보이던 MCP 줄이 빠집니다. 올리기 전에 열어 둔 탭은 새로 고치면 보입니다.

## v0.6.5

- **깨지는 업그레이드 안내: 새 worker 이미지도 api·control-host와 함께 올린다. `v0.6.4`에서 park된 요청은 올리기 전에 그 세션을 세션 종료로 닫는다**(JeongJaeSoon/werft#2582, JeongJaeSoon/werft#2588). 자세한 것은 아래 "보안"과 "운영자가 할 일"에 있다.
  - 멈춘 턴에서 받은 허용과 grant의 재판정은 새 worker가, 이어 가는 턴의 호출자 제한 판정은 새 control-host가 한다. control-host를 먼저, 또는 함께 올리고 worker도 같은 upgrade에서 끝까지 올린다. 새 worker가 앞선 control-host에 붙으면 세션 허용과 grant를 쓰지 않고 그 호출을 모두 카드로 묻고, 앞선 worker는 grant를 다시 판정하지 않고 쓴다.
  - `v0.6.4`에서 park된 요청은 올리기 전에 그 세션을 **세션 종료**로 닫는다. `v0.6.4`에서 답을 받아 이미 만들어진 이어 가는 턴은 다시 판정되지 않고, 올리는 동안 앞선 worker가 이어 가는 턴을 맡으면 허용을 다시 판정하지 않고 쓰기 때문이다.
  - 도구를 급히 막으려면 에이전트의 호출자 제한을 좁힌다. 새 worker에서는 이미 받은 세션 허용과 grant에도, 새 control-host에서는 이어 가는 턴에도 걸린다. 실행 중인 턴이 묻지 않고 하는 호출은 제한으로 막지 못하니, 그 세션을 **세션 종료**로 닫는다.
- **깨지는 업그레이드 안내: chart가 Codex 값을 거절한다. 올리기 전에 Helm 값에서 `codexSandbox`를 지우고 Codex worker 이미지를 뺀다**(JeongJaeSoon/werft#2565, JeongJaeSoon/werft#2566). `codexSandbox`를 통째로 지우거나 `codexSandbox.provider`를 `disabled`로 둔다. `provider`가 `installer`·`external`이면 `helm upgrade`가 아무것도 바꾸기 전에 render 오류로 멈춘다. worker 이미지에 `runtime.engine`이 `codex`인 항목이 있어도(철회된 항목 포함) render가 거절된다. `provider: installer`였던 설치는 올릴 때 Codex seccomp installer가 지워지고, 노드의 라벨과 seccomp 파일은 남는다. 절차는 Kubernetes 업그레이드 문서의 `v0.6.5` 문단에 있다.
- **깨지는 업그레이드 안내: 저장소 skill의 이름이 '`<출처>:<name>`'으로 바뀐다. 옛 이름을 쓰던 API·에이전트 지정·지시문을 고치고, worker 이미지도 같은 릴리스로 올린다. 이 릴리스 아래로 내리지 않는다**(JeongJaeSoon/werft#2585, JeongJaeSoon/werft#2590). 저장소 skill마다 새 이름의 판을 한 번 승인해야 지시문의 이름을 새 이름으로 고칠 수 있다. 출처 이름이 겹치면 추가가 409 `source_name_taken`으로 거절되고, 비교는 대소문자·유니코드 정규화·`a-z0-9` 밖의 문자·63자 뒤를 무시한 값으로 한다. 거절의 `details.holders`가 겹치는 저장소를 적는다.
- **깨지는 업그레이드 안내: owner가 admin으로 합쳐지고, 업그레이드 전에 낸 setup link는 쓸 수 없다. 올리기 전에 열어 둔 콘솔 탭은 새로 고친다**(JeongJaeSoon/werft#2573, JeongJaeSoon/werft#2580). migration `merge_owner_into_admin`이 owner를 모두 admin으로 바꾸고 남은 setup link를 지운다. API에서 role `owner`를 보내거나 `LAST_OWNER`·`OWNER_PROTECTED`를 읽던 스크립트를 고친다. 올리기 전에 열어 둔 `v0.6.4` 콘솔 탭의 구성원 편집 대화상자는 새 API에서도 열리지만 owner를 고를 수 없고, 탭을 새로 고치면 새 웹이다. 섞인 버전의 동작은 아래 "운영자가 할 일"의 표에 있다.

이 판(패치)은 owner와 admin을 admin 하나로 합치고(JeongJaeSoon/werft#2573), 저장소 skill의 이름 앞에 출처를 붙인다(JeongJaeSoon/werft#2585, JeongJaeSoon/werft#2590). 사람이 판정하던 자리의 빈틈도 닫는다. 멈춘 턴에서 받은 허용과 이어 가는 턴은 쓰기 전에 승인자와 호출자 제한으로 다시 판정하고(JeongJaeSoon/werft#2582, JeongJaeSoon/werft#2588), 승인할 수 있는 사람이 없는 요청은 기다리지 않고 거절하며(JeongJaeSoon/werft#2568, JeongJaeSoon/werft#2577), 답이 없는 요청을 시간이 되면 park하는 기능이 설치 키 뒤에 기본 꺼짐으로 들어온다(JeongJaeSoon/werft#2581). Helm chart는 Codex 값을 거절한다(JeongJaeSoon/werft#2565).

보안 수정은 이어 가는 턴과 승인자 판정에 모인다. 이어 가는 턴의 grant와 세션 허용은 답한 사람이 지금도 승인자인지, 요청자가 지금의 호출자 제한에 걸리는지 다시 본 뒤에만 쓰이고(JeongJaeSoon/werft#2582, JeongJaeSoon/werft#2588), 비공개 채널에서 확실히 답할 수 없는 승인자만 남은 요청은 만료까지 기다리지 않고 거절된다(JeongJaeSoon/werft#2568). Claude 세션은 플랫폼의 신뢰 도구를 hook 대신 엔진 권한 규칙으로 허용하며 판정은 바뀌지 않는다(JeongJaeSoon/werft#2570). 이 판에는 migration `0417`부터 `0421`까지가 있다. `0417`(`merge_owner_into_admin`)은 owner를 admin으로 바꾸고 남은 setup link를 지우며, `0421`(`skill_repository_source_names`)은 저장소 skill의 이름을 바꾼다. 둘 다 앞선 빌드로 되돌릴 수 없으니 올리기 전에 DB를 백업하고, 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **이어 가는 턴이 승인자에서 빠진 사람의 허용을 쓰지 않는다**(JeongJaeSoon/werft#2582). 멈춘 턴에서 받은 허용 답은 다음 턴에 그 호출을 한 번 허용하는 grant로 남는데, 지금까지는 다시 판정하지 않고 썼다. 이제 worker가 grant를 쓰기 전에 control-host에 묻고, 답한 사람이 지금도 그 세션의 승인자이고 같은 자리·같은 요청자일 때만 허용한다. 아니면 grant를 버리고 그 호출을 카드로 다시 묻는다. 버린 grant의 호출이 세션 허용으로 대신 허용되지도 않는다. 답한 사람은 기억하지 않는 허용 답에도 남는다(`pending_requests.allow_subject`). 이 컬럼이 생기기 전에 받은 허용의 grant는 아무것도 허용하지 않고 다시 묻는다.
  - `v0.6.4`에서 park된 요청은 올리기 전에 그 세션을 **세션 종료**로 닫는다(JeongJaeSoon/werft#2582). `v0.6.4`에서 답을 받아 이미 만들어진 이어 가는 턴은 다시 판정되지 않고, 올리는 동안 이전 worker가 이어 가는 턴을 맡으면 허용을 다시 판정하지 않고 쓰기 때문이다.
- **좁힌 호출자 제한이 실행 중인 세션의 세션 허용과 grant에도 걸린다**(JeongJaeSoon/werft#2582). 에이전트 관리자가 호출자 제한을 좁히면 지금까지는 새 입력만 거절됐고, 이미 받은 "이 세션에서 허용"과 grant는 그대로 쓰였다. 이제 그 둘을 쓰기 전에 요청자의 지금 제한을 읽어, 입력 거절과 같은 판정이면 허용을 버리고 같은 문구로 호출을 거절한다. 넓힌 제한은 지금처럼 새 세션에만 걸린다.
- **좁힌 호출자 제한이 플랫폼이 이어 가는 턴도 막는다**(JeongJaeSoon/werft#2588). 멈춘 턴을 답·재개·만료로 이어 가는 턴, push 승인 뒤의 후속 턴, 복구의 `start_fresh`가 다시 돌리는 입력은 지금까지 호출자 제한을 다시 보지 않고 만들어졌다. 이제 control-host가 그 턴을 만들기 전에 이어 갈 턴의 요청자가 지금의 제한에 걸리는지 입력 거절과 같은 판정으로 보고, 걸리면 턴을 만들지 않는다. worker 판과는 상관없이 걸린다. 멈춘 턴의 요청은 `cancelled`로 닫히고, 답과 다시 돌리려던 입력의 영수증은 입력 거절과 같은 `FORBIDDEN`과 문구로 `failed`가 되며, 거절은 감사 기록에 남는다. 실행 중인 턴이 묻지 않고 하는 호출은 제한으로 막지 못하므로, 급히 막으려면 그 세션을 **세션 종료**로 닫는다.
- **Claude 세션이 플랫폼의 신뢰 도구를 hook의 허용 대신 엔진 권한 규칙으로 허용한다**(JeongJaeSoon/werft#2570). 내장 `github` 서버의 신뢰 도구 12개, 내장 `werft` 서버의 도구, 대화 턴의 `conversation` 도구는 plan을 뺀 모든 모드에서 정확한 이름의 `permissions.allow` 규칙으로 묻지 않고 돈다. 지금까지는 PreToolUse hook이 허용했다. 고정 엔진에서는 두 길 모두 같은 이름의 deny·ask 규칙에 지므로 판정은 바뀌지 않고, 운영자가 할 일은 없다.
- **비공개 채널에서 확실히 답할 수 없는 승인자만 남은 권한 요청과 질문을 기다리지 않고 바로 거절한다(`NO_APPROVER`)**(JeongJaeSoon/werft#2568).
  - 남은 승인자가 모두 Slack에 연결되지 않았거나 채널 멤버가 아니면 바로 거절한다.
  - 멤버 목록을 새로 읽어야 하는데 에이전트에 Slack bot token이 없을 때와, 채널 멤버 목록이 확인 한도(인원 또는 읽는 페이지 수)를 넘었을 때도 같다. 이미 읽어 둔 목록이 유효하면 그것으로 판정한다.
  - v0.6.4까지는 채널 멤버인지 확인되지 않는 승인자(Slack에 연결되지 않은 관리자 등) 때문에 요청이 등록되어, 아무도 답하지 못한 채 만료 시간(기본 30분)까지 기다렸다.
  - 승인자 중 한 명이라도 Slack이 멤버 목록에 잠시 답하지 못해(rate limit, Slack 오류) 아직 판정되지 않았으면 전처럼 기다린다. 답이 들어오면 그때 다시 판정한다. 비공개 채널이 여럿이면 모든 채널의 답을 모은 뒤, 한 채널에서라도 확실히 답할 수 없는 사람은 다른 채널이 잠시 답하지 못했어도 답할 수 없는 사람으로 센다.
  - 답할 수 있는 사람은 바뀌지 않는다.
- **owner와 admin이 admin 하나로 합쳐진다**(JeongJaeSoon/werft#2573). 워크스페이스 역할은 `admin`과 `member` 둘이다. 업그레이드하면 owner가 모두 admin이 되고, 모든 admin이 설치 설정·로그인 방법(SSO)·감사 기록과 보존 기간·세션 복구(`sessions:recover`)를 다룬다. admin은 다른 admin의 역할을 바꾸고 멤버십이나 계정을 끌 수 있다. 자기 자신은 지금처럼 바꾸거나 끌 수 없다. 살아 있는 admin(켜진 멤버십과 정지되지 않은 계정)을 0명으로 만드는 쓰기는 거절된다. API에서 다른 사람이 마지막 한 명을 내리거나 끄는 요청은 `409 LAST_ADMIN`이고(권한·비상 관리자 검사가 먼저 답할 수 있다. 예를 들어 호출자가 관리하지 않는 워크스페이스의 마지막 admin인 계정의 정지는 `403`), 자기 자신은 지금처럼 `403 SELF_PROTECTED`다. API 계약: `LAST_OWNER`는 `LAST_ADMIN`이 되고 `OWNER_PROTECTED`는 없어진다. 구성원 목록의 `actions.change_role.owner`는 deprecated가 되고 `v0.6.5` 한 릴리스 동안 언제나 거절(`allowed: false`, `reason: "owner_protected"`)로만 온다. `POST /v1/auth/bootstrap`은 `role: "admin"`으로 답한다. 첫 관리자 만들기와 복구 영수증은 `bootstrap_admin`·`recover_admin`으로 남는다. 옛 행의 `bootstrap_owner`·`recover_owner`는 그대로 읽힌다. SSO 공급자 시험 기록, 재설정 링크 발급과 사용, 감사 보존 변경의 재확인도 owner 대신 admin을 본다.

### 운영자가 할 일

- **스킬 저장소 등록이 출처 이름을 정규화한 값으로 비교해, 겹치면 거절되고 거절에 겹치는 저장소를 적는다**(JeongJaeSoon/werft#2590). 출처 이름 둘(저장소 이름, `<owner>-<이름>`)이 모두 워크스페이스의 다른 저장소(제거된 저장소 포함)의 출처 이름과 같으면 409 `source_name_taken`이다. 대소문자, 유니코드 정규화(NFC), `a-z0-9` 밖의 문자, 63자 뒤만 다른 이름도 같은 이름으로 본다. 거절의 `details.holders`에 겹치는 저장소의 `skill_repository_id`·`repository`·`source_name`을 적는다. 이미 등록한 저장소와 그 이름은 바뀌지 않고 migration도 없다. 이 거절을 읽는 스크립트는 `details.holders`를 쓸 수 있다.
- **새 worker 이미지는 새 control-host의 `/allow-check`가 있어야 세션 허용과 grant를 쓴다**(JeongJaeSoon/werft#2582). control-host를 먼저 올리거나 둘을 같이 올린다. 새 worker가 이전 control-host에 붙으면 세션 허용과 grant를 쓰지 않고 그 호출을 모두 카드로 묻는다(안전한 쪽). 이전 worker는 새 control-host에서 지금처럼 동작하고, 세션 허용 판정에 호출자 제한이 더해질 뿐이다. 이전 worker의 grant는 지금처럼 다시 판정하지 않고 쓰이므로, worker도 함께 올려야 grant 재판정이 걸린다.
  - `pending_requests`에 `allow_subject` 컬럼을 더하는 마이그레이션이 있다. 컬럼 추가만이라 되돌릴 때 이전 이미지가 무시한다.
- **승인할 수 있는 사람이 없어 `NO_APPROVER`로 거절한 요청을 Slack 스레드와 웹 세션 화면에 한 줄로 알린다**(JeongJaeSoon/werft#2577). 요청 하나에 한 번이고, 비공개 채널이면 관리자가 채널에 참여해 Slack 계정을 연결하라고, 그 밖이면 에이전트 관리자를 지정하라고 쓴다. 웹에는 관리 권한이 있는 사람에게만 관리자 탭 링크가 붙는다. migration 0418이 빈 표 `no_approver_notices`를 만들 뿐이라 운영자가 할 일은 없다.
- **답이 없는 승인·질문 요청을 시간이 되면 park하는 기능이 들어온다. 설치 키 `timed_park_enabled`가 기본 꺼짐이라 켜기 전에는 요청이 지금처럼 만료까지 기다린다**(JeongJaeSoon/werft#2581). 켜면 사람이 `pending_request_park_after_sec`(기본 300초) 안에 답하지 않은 요청의 세션을 park해 worker를 놓고, park된 요청은 `parked_request_ttl_sec`(기본 604800초, 7일) 동안 답을 받는다. API 키·봇·에이전트가 시킨 turn의 요청은 바로 park된다. 세션의 `park_after_seconds`·`expire_after_seconds`는 이 값을 줄이기만 하고, park 대기가 `pending_request_ttl_sec` 이상이면 park 시각을 받지 않아 요청은 지금처럼 기다리다 만료된다. 세 값은 설치 설정 키다.
  - 꺼져 있어도 바뀌는 것이 둘 있다. 새 worker는 등록 요청에 `timed_park: true`를 싣는다(이 칸을 모르는 앞선 서버가 400으로 거절하면 그 칸 없이 다시 보내고 그 attempt 동안 이 기능을 끈다). 그리고 worker가 스스로 연 park(`pausing(awaiting_input)`)가 확정되기 전에 worker가 죽으면, 전에는 결과를 모르는 turn이었지만 이제 `active`에서 죽었을 때와 같은 조건으로 승인 대기 checkpoint에 park하고 pause가 `paused`로 끝난다. 사람이 연 pause는 그대로다.
  - migration `0420`(`pending_request_parked_expiry`)이 `pending_requests`에 `parked_expires_at`(null 허용) 칸 하나를 더할 뿐이다.
- **저장소 skill의 이름이 '`<저장소 이름>:<skill>`'로 바뀝니다(예: pdf → skills:pdf). 옛 이름으로 부르던 API·지시문을 고치고, 저장소 skill마다 새 이름 판을 한 번 승인합니다. 이 릴리스 아래로 내리지 않습니다.**(JeongJaeSoon/werft#2585) 업로드한 skill과 경로로 등록한 GitHub skill의 이름은 그대로다. 이름 앞은 저장소마다 한 번 정하는 출처 이름(`source_name`)이다. 저장소 이름이고, 워크스페이스의 다른 저장소가 먼저 쥐었으면 `<owner>-<이름>`, 둘 다 차 있으면 추가가 409 `source_name_taken`이다. `/v1/agents/{id}/skills/pdf`처럼 옛 이름으로 저장소 skill을 지정하는 요청은 옮겨진 판의 id를 넣은 PUT이 400 `version_name_mismatch`, `follow: true`인 PUT이 404이고, DELETE는 아무것도 바꾸지 않은 채 `receipt_id: null`로 답한다. 경로의 `:`는 그대로 써도 `%3A`로 적어도 된다. 지시문은 새 판을 승인하고 판에 고정한 지정을 새 판으로 옮긴 뒤 고친다. 그 전에는 모델에게 옛 판의 이름 `pdf:pdf`로 보인다.
  - **worker 이미지도 같은 릴리스로 올린다.** 앞선 worker는 새 이름을 받는다고 알리지 않으므로, 새 이름의 skill을 고정한 세션은 그런 worker에게 claim되지 않는다(503, 시도와 예산을 쓰지 않는다). 새 worker 이미지로 띄운 worker가 받는다. worker 이미지를 올리지 않았거나 올리기 전에 예약된 launch가 옛 이미지로 다시 뜨면, 그런 세션의 대기 입력은 launch 실패가 쌓여 `LAUNCH_FAILED`로 끝날 수 있다. 옛 이름만 고정한 세션은 어느 worker든 받는다. web과 API도 같이 올린다.
  - migration `0421_skill_repository_source_names`가 저장소마다 출처 이름을 채우고 저장소 skill의 출처 행·판·지정 이름을 새 이름으로 바꾼다. 이미 시작한 세션의 고정본은 옛 이름 그대로 digest로 받는다. 다음 확인이 켠 저장소 skill마다 새 이름 판을 만들어 승인 대기에 올리고, 승인할 때까지 지금의 현재 판이 쓰인다. 판에 고정한 에이전트 지정은 옛 판에 머물므로 새 판을 쓰려면 다시 지정한다. 출처 이름과 skill 이름이 같은 skill(`skills:skills`)은 파일이 그대로라 새 판이 생기지 않는다.
  - 앞선 control-host와 섞어 돌리지 않는다. 앞선 host는 콜론이 든 이름을 응답에 싣지 못해, 새 이름을 고정한 세션의 claim이나 저장소 skill 판의 승인·반려를 기록한 뒤 500으로 답한다. control-host를 여러 대 돌리면 앞선 host를 모두 내린 뒤 새 host를 띄운다.
  - 되돌리기: 이 릴리스가 바닥이다. 앞선 빌드는 위와 같이 실패하고, 앞선 빌드가 쓰는 옛 이름은 CHECK `skill_git_sources_repository_name_check`가 거절한다. 꼭 되돌려야 하면 업그레이드 전 백업으로 DB를 복원한다.
- **owner를 admin으로 옮기는 migration이 있다**(JeongJaeSoon/werft#2573). 업그레이드하면 owner가 모두 admin이 되고, 모든 admin이 설치 설정·로그인 방법(SSO)·감사 기록·세션 복구를 다룬다. 업그레이드 전에 admin 목록, 미수락 admin 초대, `sessions:recover`를 가진 개인 key를 확인한다. 옛 api·scheduler·slack을 내린 뒤 migrate한다. API에서 role `owner`를 보내거나 `LAST_OWNER`·`OWNER_PROTECTED`를 읽던 스크립트를 고친다. 되돌리기는 DB 백업 복원(또는 SQL로 owner 지정)이 필요하다.
  - migration `merge_owner_into_admin`은 한 트랜잭션에서 멤버십과 초대의 owner 행을 admin으로 바꾸고, 남아 있는 setup link를 모두 지우고, 두 역할 CHECK를 `admin`·`member`로 좁힌다. 업그레이드 전에 낸 setup link는 쓸 수 없으니 필요하면 다시 낸다. 업그레이드 전에 워크스페이스마다 살아 있는 owner나 admin이 있는지도 확인한다. 없는 워크스페이스는 업그레이드 뒤에도 0명이고, 설치의 다른 워크스페이스에 살아 있는 admin이 있으면 setup link 복구도 `admin_exists`로 쓸 수 없으니 SQL로 admin을 지정한다. 옛 owner가 `sessions:recover`를 담아 낸 개인 key는 낸 사람이 그 뒤 admin으로 내려갔어도 업그레이드하면 그 범위를 다시 쓴다. SQL로 owner를 다시 지정하려면 두 CHECK(`memberships_role_check`, `invites_role_check`)를 옛 값으로 되돌리고, 살아 있는 admin을 지키는 trigger 다섯 개(`memberships_keep_admin_update`, `memberships_keep_admin_delete`, `users_keep_admin`, `users_keep_admin_insert`, `memberships_hold_new_admin`)와 그 함수들을 지우고, setup link epoch trigger 두 개를 owner를 보던 판으로 되돌리고, migration 적용 기록까지 손봐야 다시 업그레이드할 수 있다. 지운 setup link와 owner·admin 구분은 돌아오지 않으니 DB 백업 복원을 권한다.
  - 데이터베이스가 살아 있는 admin이 0명이 되는 쓰기를 commit 때 거절한다. SQL이나 스크립트로 마지막 admin을 member로 내리거나, 멤버십을 끄거나 지우거나, 계정을 정지하면(계정 행을 정지된 행으로 지웠다 다시 넣는 것도 정지다) `ERROR: workspace <워크스페이스 id> would be left with no live admin`(SQLSTATE `23514`, 제약 이름 `memberships_keep_admin_update`·`memberships_keep_admin_delete`·`users_keep_admin`·`users_keep_admin_insert`)으로 실패하고 그 트랜잭션은 통째로 되돌려진다. 새 admin을 먼저 세운 뒤 옛 admin을 내린다(한 트랜잭션 안의 교체는 된다). 이 검사는 READ COMMITTED에서만 맞게 세므로, 다른 격리 수준(REPEATABLE READ, SERIALIZABLE, 명시한 READ UNCOMMITTED)에서 살아 있는 admin을 뺄 수 있는 쓰기(admin의 강등·끄기·삭제, 멤버십이 있는 계정의 정지)는 `ERROR: a write that can take a live admin away runs under READ COMMITTED only`(SQLSTATE `25000`)로 거절된다. 그래서 api·scheduler·slack이 쓰는 DB 연결의 기본 격리 수준은 READ COMMITTED(PostgreSQL 기본값)여야 하고, 바꿔 두었으면 admin 강등·끄기와 계정 정지가 서버 오류로 실패한다. admin을 바꾸는 SQL은 api의 요청처럼 관련 계정 행을 먼저 잠그지 않으면(`SELECT … FROM users WHERE id IN (…) ORDER BY id FOR SHARE`) 계정 정지 같은 요청과 교착(SQLSTATE `40P01`)될 수 있고, 한 트랜잭션에서 여러 워크스페이스의 admin을 바꾸면 계정 행을 먼저 잠가도 그럴 수 있으니 워크스페이스마다 나눠 실행한다. 교착으로 실패한 트랜잭션의 행 변경은 모두 되돌려지니(admin을 내린 쓰기가 앞당긴 setup link epoch는 되돌아가지 않아 그 전에 낸 setup link는 쓸 수 없다) 다시 실행하면 된다. admin이 0명인 워크스페이스에 admin을 세우는 쓰기(운영자 복구, 첫 관리자 만들기)와, READ COMMITTED에서 워크스페이스를 통째로 지우는 트랜잭션은 거절하지 않는다. 그 계정이 admin이 아닌 워크스페이스는 계정 정지를 막지 않는다. 이 검사는 실수와 동시 요청을 막는 장치이고, DB 권한으로 일부러 우회하는 쓰기(trigger 끄기, `TRUNCATE`, 정지된 다른 계정 행의 id를 바꿔 끼우기, 같은 이름의 임시 테이블)까지 막지는 않는다.
  - 섞인 버전(migrate 뒤 옛 replica가 남은 동안):
    | 무엇을 | 옛 API·slack replica | 새 replica |
    |---|---|---|
    | 옛 owner의 모델 연결(조회·사용 영향·생성·키·모델 조회와 설정·켜고 끄기), 설정 문서 export/import, 로그인 방법 관리(SSO 공급자와 시험, 비밀번호 로그인 정책, 비상 관리자), 감사 기록 읽기·내보내기와 보존 기간, 재설정 링크 발급 | admin으로 읽혀 거절된다(대개 `403`) | 된다 |
    | 옛 owner의 `sessions:recover`가 필요한 복구 결정(`confirm_completed`·`close`·`retry_restore`, 관리자 경로 `/v1/admin/sessions/{id}/recovery-decisions`의 모든 결정) | admin으로 읽혀 거절된다. 자기가 쓸 수 있는 세션의 `abandon`·`start_fresh`는 일반 경로 `/v1/sessions/{id}/recovery-decisions`로 된다 | 된다 |
    | 비밀번호 재설정 링크 쓰기 | 업그레이드 전 owner나 새 replica의 admin이 낸 링크가 낸 사람 재확인까지 가면(비밀번호 로그인이 닫힌 대상처럼 그 전에 `401`인 경우는 남는다) `403`이고 폐기되어 새 replica에서도 못 쓴다(다시 낸다). 운영자 CLI의 복구 링크는 거절된다(폐기되지는 않는다) | 낸 사람과 대상이 조건을 갖추면 된다 |
    | 자기 GitHub App을 적은 저장소의 credential(App private key) 교체(`POST /v1/installation/settings/repositories/{id}/credential`) | 옛 판에서도 admin에게 열려 있어 된다 | 된다 |
    | 초대나 다른 구성원의 역할 변경에서 owner를 주는 요청 | 옛 owner도 admin으로 읽혀 `403 OWNER_PROTECTED`다(CHECK에 닿는 쓰기는 서버 오류이고 아무것도 바뀌지 않는다) | owner는 없다(`400`) |
    | 업그레이드 전에 낸 setup link로 첫 관리자 만들기 | 링크가 지워져 `401` | 링크가 지워져 `401` |
    | 다른 사람이 마지막 살아 있는 admin 내리기·끄기·계정 정지(자기 자신은 양쪽 모두 `403 SELF_PROTECTED`) | 권한·비상 관리자 검사를 지나 데이터베이스에 닿으면 서버 오류(5xx)이고 아무것도 바뀌지 않는다 | `409 LAST_ADMIN`(권한·비상 관리자 검사가 먼저 답할 수 있다) |
    | 업그레이드 전에 열어 둔 콘솔 탭의 구성원 편집 대화상자(옛 웹) | 그대로 열린다 | `actions.change_role.owner`가 거절로 와서 열리고, owner는 고를 수 없다. 탭을 새로 고치면 새 웹이다 |
    | worker와 egress proxy | 영향 없다 | 영향 없다 |
- **올리기 전에 Helm 값에서 `codexSandbox`를 통째로 지우거나 `codexSandbox.provider`를 `disabled`로 둔다. chart에서 `codexSandbox` 값과 Codex seccomp installer(`codex-seccomp-installer` DaemonSet)가 없어졌다**(JeongJaeSoon/werft#2565). `provider`가 `installer`·`external`이면 `helm upgrade`가 아무것도 바꾸기 전에 render 오류(`codexSandbox.provider installer is removed with the Codex engine`)로 멈추고, 오류가 이 할 일을 그대로 말한다. 값을 고친 뒤 다시 올린다.
  - `provider: disabled`이거나 `codexSandbox`가 없으면 그대로 올라간다. 예전 기본값 블록을 통째로 복사해 둔 값(`enabled`, `installer` 아래 값)도 `provider: disabled`면 받는다. `enabled: false`여도 `provider`가 `installer`·`external`이면 멈춘다.
  - 예전부터 거절되던 `codexSandbox.installer.enabled`나 `codexSandbox.localhostProfile`이 남아 있으면 `provider`와 상관없이 `codexSandbox`를 통째로 지우라는 오류로 멈춘다. 이때는 `provider`만 `disabled`로 바꿔서는 올라가지 않는다.
  - `provider: installer`였던 설치는 업그레이드 때 installer의 DaemonSet, ConfigMap, ServiceAccount, ClusterRole·ClusterRoleBinding, ValidatingAdmissionPolicy·Binding이 지워진다. 노드의 `werft.codex-seccomp-profile=installed` 라벨과 kubelet seccomp 디렉터리의 `werft/codex-sandbox.json` 파일은 남는다. 라벨과 파일은 릴리스가 아니라 노드에 하나씩 있으니, 그 노드를 쓰는 설치가 모두 Codex sandbox를 쓰지 않는 판으로 올라간 뒤에 손으로 지운다. 옛 판이 남은 설치가 있으면 라벨을 지운 노드에는 그 설치의 Codex Pod가 뜨지 않고, 파일을 지운 노드에서는 Codex Pod가 시작하지 못한다.
  - Helm 값의 worker 이미지에 `runtime.engine`이 `codex`인 것이 있으면(철회된 항목 포함) render가 거절되고, 오류가 그 자리에서 할 일을 말한다. `images.workers`에서는 철회 여부와 상관없이 Codex 항목을 모두 지우고(오류가 그런 항목을 모두 적는다), 철회되지 않은 Claude 이미지가 남지 않으면 올릴 판의 `files/release-images.json`에 있는 Claude 이미지를 넣는다. 단일 이미지 설치는 `images.worker`와 `images.workerPrevious`가 모두 Codex이면 한 오류가 두 자리를 함께 적는다. `images.worker`는 비우지 않고 올릴 판의 Claude 이미지로 `repository`·`digest`·`runtime`을 함께 바꾼다. `images.workerPrevious`는 Claude 이미지로 세 값을 함께 바꾸거나 비운다(`digest: ""`, `runtime: null`). 앞선 values 파일이 그 `runtime`을 적었다면 그 파일과 새 이미지 사이에 `runtime: null`을 주는 파일을 두어 옛 키가 섞이지 않게 한다.

## v0.6.4

- **깨지는 업그레이드 안내: Codex 엔진이 없어졌다. 저장된 Codex 기록은 지워지고, Codex 이미지를 둔 설정으로는 scheduler와 API가 시작하지 않는다**(JeongJaeSoon/werft#2546, JeongJaeSoon/werft#2552, JeongJaeSoon/werft#2560, JeongJaeSoon/werft#2562). 올리기 전에 아래를 한다. 자세한 것은 아래 "운영자가 할 일"의 Codex 항목에 있다.
  - API가 시작할 때와 그 뒤 10분마다 `openai_responses` 연결과 그 키, `codex_app_server` runtime의 release, 그 release를 가리키거나 Codex runtime·엔진이 저장된 세션과 거기 딸린 기록을 지운다(JeongJaeSoon/werft#2546). 되돌릴 수 없다. Codex release가 활성이던 에이전트는 활성 release가 없어지므로 다른 연결로 release를 게시하고 활성화한다.
  - env에서 Codex 항목을 지운다. `WORKER_IMAGES`에서 Codex 이미지를 철회된 항목까지 지우고, `WORKER_IMAGE_RUNTIME`·`WORKER_IMAGE_PREVIOUS_RUNTIME`이 Codex를 말하면 Claude 이미지로 바꾸거나 `WORKER_IMAGE_PREVIOUS`와 함께 지운다. Codex로 선언된 이미지가 남아 있으면 scheduler와 API가 시작하지 않는다(JeongJaeSoon/werft#2552). `CODEX_SANDBOX`·`CODEX_SANDBOX_PROVIDER`는 더 읽지 않는다. Compose overlay `infra/compose.codex-worker.yml`과 `infra/compose.two-engines.yml`이 없어졌으니, 이 파일을 넘기던 명령에서 뺀다.
  - Helm values에서 Codex 항목을 지운다. 게시 chart의 기본 `images.workers`에는 Codex 이미지가 없다(JeongJaeSoon/werft#2560). values에 `runtime.engine`이 `codex`인 `images.workers` 항목을 넣었거나 `images.worker`·`images.workerPrevious`가 Codex를 말하면 올리기 전에 빼거나 Claude 이미지로 바꾼다. Codex 이미지를 빼는 Helm upgrade는 엔진을 빼는 upgrade로 판정된다. `upgrade-check`는 닫히지 않은 Codex 세션을 `affected`(`no_engine_image` 등)로 올리므로, `affected`에 오른 세션 전부(함께 오른 Claude 세션의 `worker_ends` 등 포함)의 영향을 보고 받아들일 수 있으면, 그 `sessionId` 전부를 `upgrade.approvedSessions`에 넣어 다시 돌린다(Codex 세션만 넣으면 함께 오른 다른 세션 때문에 `refused`다). Codex launch가 slot을 쥐고 있으면 승인으로 넘길 수 없는 `refused`이니 그 slot이 풀린 뒤 다시 돌린다. `codexSandbox.*` 값은 worker와 control-host가 더 쓰지 않고 다음 판에서 지운다. 지원되는 값은 남겨 두어도 render와 설치가 깨지지 않는다. `codexSandbox.enabled`를 켜고 `provider: installer`로 둔 설치는 이 판에서도 Codex seccomp installer가 뜨지만 그 프로필을 쓰는 Pod는 없으니 `disabled`로 내려도 된다.
  - 올리는 동안 옛 replica가 활성화한 Codex release나 purge가 지우지 못한 Codex release가 활성인 에이전트는 에이전트 목록에 남고 엔진 칸에 '지원 안 됨'으로 보인다(JeongJaeSoon/werft#2569). 그 release로는 아무것도 실행하지 않는다.
- **깨지는 업그레이드 안내: push 전 사람 승인 설정이 없어진다**(JeongJaeSoon/werft#2543). 승인을 켜 두었거나 첨부 저장소 push 정책이 `ask`였던 에이전트의 push는 `repository_not_allowed`로 거절된다. 다시 허용하려면 에이전트 GitHub 탭의 **push 규칙**에서 **첨부 저장소 push**를 **허용**으로 저장한다. 허용으로 바꿔도 시작할 때의 push 정책을 지니고 열려 있던 세션은 그 정책을 넘지 않아 계속 거절되고, 새로 시작한 세션부터 push된다(허용을 넓히는 변경은 새 세션부터 듣는다). 저장된 `push_approval`이 `true`인 옛 설정 행은 거절로 읽히고, 그 값은 다음에 그 칸을 지울 때 함께 없어진다. 올리기 직전과 올리는 동안에는 push를 승인하지 않는다.
- **깨지는 업그레이드 안내: 과금하는 연결에서 단가를 모르는 모델은 부르지 않는다**(JeongJaeSoon/werft#2538). 가격표에도 LiteLLM snapshot에도 없는 모델의 호출은 거절되고, 풀어 줄 설정은 없다. 올리기 전에 세션 사용량의 `unknown_price.call_count`가 0보다 큰 세션이 쓰던 연결을 확인하고, 과금하지 않는 자체 호스팅 모델이면 비용 집계를 '비용 집계 안 함'(`billing: none`)으로 둔 연결로 옮긴다. 모든 API replica를 한꺼번에 올린다.
- **깨지는 업그레이드 안내: 개인 key와 에이전트 key로는 권한 요청과 질문에 답하지 못한다(403). 웹이나 Slack에서 승인한다**(JeongJaeSoon/werft#2545). key로 `POST /v1/sessions/{id}/answers`를 부르면 403이다(그 세션을 만든 key는 `reason_code` `self_approval`, 그 밖은 `role`. key에 보이지 않는 세션은 404). 그런 스크립트는 key를 만든 사람이 웹 콘솔이나 Slack에서 답하도록 바꾼다. 답하는 사람은 요청이 나온 곳의 표(turn을 시킨 사람, 에이전트 관리자, owner·admin)를 따르고, 허용에 붙이는 메모는 400(`note_not_accepted`)으로 거절된다.
- **깨지는 업그레이드 안내: 새 worker에서는 셸로 감싼 명령이 모든 모드에서 거절된다**(JeongJaeSoon/werft#2557). 새 worker의 auto·default 세션 모두에서, 문서의 '감싼 셸' 패턴에 맞는 줄(`bash -c`·`sh -c`처럼 셸을 새로 띄워 줄을 넘기는 꼴, `eval` 등)은 안의 명령과 상관없이 묻지 않고 거절된다. `v0.6.3`에서는 auto 세션에서 분류기를 거쳐 실행될 수 있었고, default 세션에서는 승인 카드로 가거나 Werft가 줄을 읽어 묻지 않고 허용하기도 했다. 패턴에 맞지 않는 감싼 줄과 옛 worker가 이어 가는 세션의 예외는 아래 같은 PR 항목에 있다. 에이전트가 같은 꼴을 되풀이하면 감싸지 않은 명령으로 쓰게 지시한다. 같은 변경으로 auto 세션에서 작업 공간 정책이 사람에게 넘기던 셸 명령 묶음이 승인 카드 대신 분류기로 간다.
- **깨지는 업그레이드 안내: 저장소 skill의 새 판은 관리자가 승인한 뒤에만 쓰인다**(JeongJaeSoon/werft#2547, JeongJaeSoon/werft#2550). 자동 검사를 통과한 판도 owner나 admin이 저장소 화면의 **승인 대기**에서 승인해야 현재 판이 된다. 올리기 전의 현재 판은 승인하지 않아도 그대로 쓰이고, 올리기 전에 승인된 판에 고정해 지정한 에이전트는 고정한 판을 그대로 쓴다(관리자가 그 판을 거절하거나 보관하면 새 세션에서 멈춘다). 옛 control-host가 모두 내려가기 전에는 skill 판을 고정해 지정하지도 않는다. 옛 host가 만든 고정 지정에는 이 판의 표시가 없어, 고정한 판이 이 판에서 쓸 수 있는 판(표시된 현재 판, 또는 새 검사와 관리자 승인을 거친 판)이 아니면 켜져 있는 필수 skill은 새 세션이 거절되고 선택 skill은 빠진다(꺼졌거나 철회된 skill은 필수여도 빠진 채 시작한다). 옛 control-host를 모두 내린 뒤 대기 판을 승인하고, 이 판 아래로 되돌리지 않는다. migration 뒤 옛 control-host(`v0.6.3` 포함)가 남아 있는 동안 그 host가 저장소 skill의 새 판을 들이는 확인은 CHECK에 걸려 실패하고, 다 올린 뒤 다음 확인이 다시 본다. `.claude-plugin/marketplace.json`이 있는 저장소는 그 파일에 적힌 skill만 나열한다.
- **깨지는 업그레이드 안내: slack 역할을 api보다 먼저, 또는 함께 올린다**(JeongJaeSoon/werft#2535, JeongJaeSoon/werft#2551). `v0.6.3`까지의 slack 역할은 대화 스위치를 `on`에서 내려 취소한 턴의 큐 결과(`rollout_lowered`)를 읽지 못한다. 모든 slack 역할이 새 이미지로 뜨기 전과 되돌리는 동안에는 스위치를 `on`에서 내리지 않는다. `on`은 `shadow`에서만 가고, `off`에서 바로 올리면 `rollout_on_requires_shadow`로 거절된다.
- **깨지는 업그레이드 안내: 에이전트의 마지막 관리자를 뺄 수 없다. 관리자 없는 에이전트는 거절되지 않고 계속 돌며, owner·admin이 콘솔에서 모아 관리자를 정한다**(JeongJaeSoon/werft#2539, JeongJaeSoon/werft#2540, JeongJaeSoon/werft#2542, JeongJaeSoon/werft#2555). 마지막 관리자 빼기는 `409 LAST_AGENT_ADMIN`으로 거절되고, 데이터베이스도 마지막 관리자를 빼는 쓰기와 관리자 행 없는 새 에이전트를 commit 때 거절한다. SQL이나 스크립트로 관리자를 바꿀 때는 새 관리자를 먼저 더하고, 에이전트를 직접 만들 때는 같은 트랜잭션에서 관리자 행을 넣는다. migration `agent_admin_min_one`이 관리자 행이 없는 에이전트에 만든 사람(그 워크스페이스의 활성 구성원일 때)을 넣고, 이 migration이 도는 동안에는 관리자 행을 바꾸는 SQL 스크립트를 돌리지 않는다. 관리할 사람이 없는 에이전트의 14일 뒤 거절(`agent_ownerless`)은 없어졌으므로, owner·admin은 **설정 › 워크스페이스 › 관리자 없는 에이전트**(`GET /v1/ownerless-agents`, `POST /v1/ownerless-agents/{id}/admins`)에서 관리자를 정한다.
- **깨지는 업그레이드 안내: egress proxy를 api보다 먼저, 또는 함께 올린다. 섞인 동안 공개 grant의 설치 주소 판정은 API 판정에만 기댄다(network가 적히기 전의 공개 MCP 서버는 그 판정도 없다)**(JeongJaeSoon/werft#2563). 새 api는 옛 egress proxy에 공개 grant를 설치 주소 목록 없이 주고, 새 egress proxy는 옛 api가 준 목록 없는 공개 grant를 공개 규칙과 자기 주소 거절로만 판정한다. 둘 다 올라가야 proxy가 연결하기 직전의 주소로 다시 판정한다. network가 적히기 전의 공개 https 워크스페이스 MCP 서버는 API도 설치 주소로 판정하지 않으므로(`v0.6.3`과 같다), 섞인 동안 그 서버의 호출에는 설치 주소 판정이 없다.

이 판(패치)은 Codex 엔진을 지운다. worker 이미지는 Claude 하나이고, 저장된 Codex 연결·release·세션은 API가 지운다(JeongJaeSoon/werft#2546, JeongJaeSoon/werft#2562). 사람이 판정하던 자리도 줄인다. push 전 사람 승인이 없어져 push는 정책의 허용·거절로만 정해지고(JeongJaeSoon/werft#2543), 권한 요청과 질문에는 요청이 나온 곳의 표에 맞는 사람이 key가 아닌 사람의 로그인으로 답한다(JeongJaeSoon/werft#2545). 저장소 skill의 새 판은 관리자가 승인해야 쓰이고(JeongJaeSoon/werft#2550), 에이전트의 마지막 관리자는 뺄 수 없다(JeongJaeSoon/werft#2539, JeongJaeSoon/werft#2542). 대화 스위치를 `on`(부르면 답하기)으로 올릴 수 있다(JeongJaeSoon/werft#2535).

보안 수정은 바깥 호출과 셸 판정에 모인다. 멈춘 turn과 모르는 turn status의 바깥 호출을 egress 판정이 거절하고(JeongJaeSoon/werft#2521, JeongJaeSoon/werft#2528), egress proxy가 공개 grant에서도 연결하기 직전의 주소로 설치 주소를 다시 판정한다(JeongJaeSoon/werft#2563). Claude 세션은 비밀 파일을 건드리는 줄과 감싼 셸을 묻지 않고 거절한다(JeongJaeSoon/werft#2537, JeongJaeSoon/werft#2557). 재설정 링크와 SSO 시험 콜백은 쓰는 순간 다시 확인한다(JeongJaeSoon/werft#2541). 이 판에는 migration `0412`부터 `0416`까지가 있다. `0416`(`extension_bundle_gate`)은 두 표를 잠근 채 행을 고쳐 쓰므로 걸리는 시간이 행 수에 비례하고, 앞선 control-host가 세션을 여는 동안 돌면 교착으로 되돌려질 수 있다(그때는 upgrade를 다시 실행하고, 피하려면 앞선 control-host를 먼저 내린 뒤 올린다). 올리기 전에 DB를 백업하고, 위 안내와 아래 "운영자가 할 일"을 읽는다.

### 보안

- **새 worker의 모든 Claude 세션에서 셸을 새로 띄워 줄을 넘기는 꼴이 안의 명령과 상관없이 묻지 않고 거절됩니다**(JeongJaeSoon/werft#2557). 문서의 '감싼 셸' 패턴에 맞는 줄이 그렇고, 대표적인 꼴은 `bash`·`sh`·`zsh`·`dash`·`ksh`·`fish` 이름 바로 뒤에 `-c`를 주는 줄(`-lc`·`-cx` 같은 묶음 포함), 인수 없이 셸 이름만 쓴 줄(`echo … | sh`), 셸 이름 바로 뒤에 `-s`로 시작하는 옵션을 준 줄, `busybox sh`, `eval`입니다. 전에는 감싼 줄 안의 거절 목록 명령(비밀 설정 파일 읽기, `gh auth` 등)이 auto 세션에서 분류기로, default 세션에서 승인 카드로 갔습니다. 무해한 감싼 줄(`bash -c 'ls sub'` 등)도 거절되고, 모델은 감싸지 않은 명령으로 다시 부르면 됩니다. `bash script.sh`처럼 옵션 없이 파일을 돌리는 줄은 걸리지 않고, 셸 이름 바로 뒤에 `-`로 시작하는 옵션을 준 줄은 그 뒤 어딘가에 `c`로 끝나는 낱말이 있고 그다음에 빈칸 하나를 두고 낱말이 더 오면 걸립니다(`bash -e build.sh src out`). 엔진이 맞추기 전에 떼는 앞머리(`timeout`·`xargs`·`nice`·`nohup`·`env`·`command`·`/bin/`) 뒤의 줄도 떼고 남은 줄이 이 꼴에 맞으면 거절되고(`timeout 60 sh -c 'make test'` 등), 엔진이 떼지 않는 앞머리(`find … -exec sh -c`, `docker exec … sh -c`, `xargs -I{} sh -c`) 뒤의 감싼 셸은 거절되지 않고 auto에서 분류기, default에서 승인 카드로 갑니다. 이 꼴에 맞지 않는 감싼 줄(`bash -xce '…'`, `bash --noprofile -cx '…'`, `echo … | sh -es`)은 전처럼 auto에서 분류기, default에서 승인 카드로 갑니다.
  - 다른 전역 옵션 뒤에 오는 `git -c`와 별칭 설정(`git -C . -c core.pager=cat status`, `git -C . config alias.x …`, `git --no-pager config alias.x`)도 모든 세션에서 묻지 않고 거절됩니다. 전에는 `-C` 뒤의 꼴이 승인 카드로 갔고, `git --no-pager config alias.x`는 묻지 않고 돌았습니다(`git --no-pager -c …`는 전에도 거절됐습니다). 셸 줄은 글자로 맞추므로 `git -C sub grep -c foo`처럼 다른 전역 옵션 뒤의 `-c`로 시작하는 인수도 거절됩니다.
- **저장소 skill의 새 판은 자동 검사만으로 에이전트에 가지 않는다**(JeongJaeSoon/werft#2550). 검사를 통과한 판도 owner나 admin이 승인해야 현재 판이 되고, 승인 직전에 GitHub가 그 저장소를 여전히 읽어 주는지와 검사의 기준이 그대로인지 다시 본다.
- **재설정 링크는 발급한 사람이 더는 관리자가 아니면 쓸 수 없다. 감사 보존 변경이 영수증에 남는다**(JeongJaeSoon/werft#2541). owner가 낸 비밀번호 재설정 링크는 쓰는 순간 다시 확인한다. 낸 사람이 그 워크스페이스의 살아 있는 owner가 아니게 됐거나(역할이 내려감, 멤버십이나 계정이 꺼짐) 링크를 받은 사람이 다른 워크스페이스의 owner가 됐으면 `POST /v1/auth/password-reset`이 `403`(`reset_link_withdrawn`)으로 거절하고 그 자리에서 링크를 철회한다. 이렇게 거절된 링크는 낸 사람이 다시 owner가 돼도 살아나지 않는다. 권한을 잃었다고 미리 철회하지는 않고, 링크를 쓰는 순간의 상태로 판단한다. 이미 쓰였거나 만료·철회된 링크와 닫힌 비밀번호 로그인에 걸리는 링크는 이 검사 전에 지금처럼 `401`이다. 운영자 명령 `reset-password`로 낸 링크는 지금과 같다. 감사 보존 기간을 바꾸면 같은 트랜잭션에 `set_audit_retention` 영수증이 전후 값과 함께 남는다. SSO 공급자 시험의 콜백은 그 세션이 지금 설치 설정을 관리할 수 있는지 정책으로 다시 묻고, 시험 통과를 기록하는 트랜잭션에서 그 세션이 살아 있고 여전히 정책이 승인한 워크스페이스의 owner로 들어오는지 한 번 더 확인한다. 공급자가 답하는 사이 역할이 내려갔거나, 멤버십·계정이 꺼졌거나, 로그아웃했거나, 더 오래된 멤버십이 다시 켜져 세션이 다른 워크스페이스로 들어가게 됐으면 시험 통과와 시험 영수증을 남기지 않고 대기 중인 새 client secret도 올리지 않는다.
- **egress 판정이 모르는 turn status를 거절한다**(JeongJaeSoon/werft#2528). 그 attempt가 마지막으로 받은 turn의 status가 판정이 아는 값이 아니면, interrupt가 없어도 `object_store` 밖의 바깥 호출을 403(`reason_code` `turn_stopped`)으로 거절한다. 지금까지는 허용했다. 지금 쓰이는 status 여덟 개의 답은 바뀌지 않으므로 운영자가 할 일은 없다.
- **멈춘 turn의 바깥 호출을 서버가 거절한다**(JeongJaeSoon/werft#2521). interrupt나 요청자의 '그만'이 수락된 turn, 그리고 `cancelled`나 긴급 정지(`emergency_stopped`)로 끝난 turn을 돌리던 attempt의 모델 호출과 바깥 호출(패키지 설치, 저장소 fetch, MCP)은 egress 판정에서 403(`reason_code` `turn_stopped`)으로 거절된다. 실행이 있는 긴급 정지는 지금처럼 fence(`stale_epoch`, credential이 폐기됐으면 `invalid_token`)가 먼저 거절하므로 그 호출은 `turn_stopped` 응답과 로그를 받지 않는다. 수락 뒤 worker가 엔진을 멈추기 전에 시작하는 호출도 막힌다. 이미 열린 stream은 정지를 본 egress proxy의 첫 regrant에서 끊긴다. regrant는 직전 답 뒤 30초마다 묻고, 수락 직전에 DB를 읽은 regrant는 허용으로 돌아오므로, authorizer가 확정 답을 주는 동안 수락부터 끊김까지는 30초에 authorizer의 답 시간 두 번까지를 더한 만큼 걸릴 수 있다. regrant가 503을 받으면 이 변경 전과 같은 regrant 유예 규칙(기본 90초)을 따르므로, 503이 이어지는 동안에는 그만큼 더 남을 수 있다. 정지를 본 확정 거절에서는 바로 끊긴다. 같은 attempt가 다음 turn을 받으면 다시 나간다. checkpoint와 transcript를 올리는 object store 길은 판정 밖이다.
  - 사용자에게 보이는 영향: interrupt 뒤 그 turn이 배경으로 돌리던 설치나 fetch가 실패할 수 있다. 필요하면 다음 turn에서 다시 돌린다.
  - `turn_stopped` 거절 자체는 API의 info 로그(`Egress refused: turn stopped`)로 남고, egress 판정의 실패나 장애 지표로 세지 않는다. proxy가 regrant로 끊을 때도 info(`Credential exchange cut: its turn was stopped`)다.
  - 엔진이 이 거절로 turn을 끝내면(숫자 403 오류) worker는 그 turn의 interrupt를 아직 받지 않았을 때 control을 한 번 묻고, 그 turn에 사람의 interrupt가 있으면 turn을 `interrupted`로 끝낸다(checkpoint를 남기지 못하면 다른 interrupt처럼 `outcome_unknown`). 없으면 기다리지 않고 지금처럼 `failed`로 끝낸다.
  - control을 묻는 길이 실패하거나 늦으면 worker는 interrupt 유예(5초)까지만 기다리고, lease를 쥐고 있으면 turn을 `failed`로 끝낸다(lease를 잃었으면 다른 lease 상실처럼 finalize하지 않는다). 그때 수락된 interrupt가 있었으면 turn은 `interrupted`가 아니지만, 판정은 정리된 interrupt도 보므로 그 attempt의 호출은 다음 turn 전까지 계속 막힌다.
  - 알려진 한계: interrupt는 그 turn이 남긴 배경 프로세스를 멈추지 않는다. 같은 attempt가 다음 turn을 받은 뒤에는 그 프로세스의 새 요청과, 다음 regrant 전에 다음 turn이 시작된 경우의 열린 연결이 다시 허용된다.
  - migration `0412_egress_stopped_turn_indexes`가 판정이 읽는 인덱스 둘(`turns_attempt_sequence_idx`, `control_intents_interrupt_turn_idx`)을 `CONCURRENTLY`로 만든다. 쓰기를 막지 않는다. 새 API는 인덱스가 없어도 같게 판정하고 느릴 뿐이므로 migrate를 API보다 먼저 돌리는 지금 순서를 따르면 된다. 옛 API는 인덱스를 쓰지 않는다.
  - 섞인 버전: 판정은 API에만 있다. 롤링 업그레이드에서는 모든 API replica가 새것이 된 뒤에 판정이 빠짐없이 선다.
    - API 새, proxy 새, worker 새: 위와 같다.
    - API 새, proxy 옛: 서버 거절은 그대로 효력이 있다. 엔진은 일반 403(`egress token refused`)을 받고, 열린 stream은 다음 regrant에서 끊기되 warn 로그로 남는다. 새 worker는 거절 본문을 읽지 않으므로 turn은 위와 같이 끝난다.
    - API 새, worker 옛: 호출은 막힌다. 수락과 interrupt 전달 사이에 엔진이 호출해 거절되면 옛 worker는 그 turn을 `interrupted` 대신 `failed`로 끝낼 수 있다. interrupt가 먼저 닿는 평소 길은 그대로다.
    - API 일부 옛(롤링 중): 옛 replica는 `turn_stopped`를 내지 않는다. regrant가 옛 replica에 닿으면 허용되어 stream이 그만큼 더 남을 수 있다. 새 replica의 거절은 확정이다.
    - API 옛, proxy·worker 새: `turn_stopped`가 오지 않으므로 지금과 같다. 새 worker는 다른 403에 control을 한 번 묻고, interrupt가 없으면 바로 `failed`로 끝낸다.
- **권한 요청과 질문에 답하는 사람이 요청이 나온 곳의 표를 따른다**(JeongJaeSoon/werft#2545). 공개 채널과 콘솔에서는 그 turn을 시킨 사람, 그 에이전트의 관리자, 워크스페이스 owner·admin이 답한다. 비공개 채널에서는 시킨 사람·에이전트 관리자·owner·admin 가운데 지금 그 채널의 멤버인 사람이 답한다. DM에서는 시킨 사람만 답한다. API로 시작한 turn은 key를 만든 사람이 웹에서 답하고, 에이전트 관리자와 owner·admin도 답한다. 예약 실행의 turn은 에이전트 관리자가 답한다. 지금까지는 세션을 만든 사람이 답했다. 이제는 turn을 시킨 사람이 답한다: B가 시킨 turn은 B가 승인한다. 공개 채널의 다른 사람은 카드를 보기만 한다.
  - 비공개 채널에서 시킨 사람이 채널을 나가도, 그 채널의 다른 멤버(채널에 있는 에이전트 관리자·owner·admin은 빼고)는 이제 대기 요청에 답하지 못한다. 카드에 붙던 `요청자가 채널을 나갔어요` 표시도 더는 붙지 않는다.
  - 답할 수 있는 사람이 한 명도 없는 요청은 기다리지 않고 바로 거절한다(`NO_APPROVER`). 도구는 거절된 것으로 끝난다. 이 코드를 모르는 옛 worker도 같은 요청을 거절로 처리한다. 다만 비공개 채널에서 시킨 사람이 채널에 없고 Slack에 연결되지 않은 에이전트 관리자·owner·admin만 남았으면, 그 사람이 채널 멤버인지 알 수 없어 요청은 바로 거절되지 않는다. 그 사람은 답할 수 없으므로, 다른 사람이 답하지 않으면 요청은 기다리다 만료된다. Slack에서 채널 멤버를 읽지 못한 동안에도 같은 식으로 기다린다.
- **허용에 붙이는 메모를 받지 않는다**(JeongJaeSoon/werft#2545). 이유를 붙인 허용은 `POST /v1/sessions/{id}/answers`가 400(`reason_code` `note_not_accepted`)으로 거절한다. 콘솔과 Slack 카드에서 **지시와 함께 허용**과 **메모와 함께 허용** 버튼이 빠진다. 이미 올라간 Slack 카드의 그 버튼을 누르면 안내만 보이고 아무 답도 보내지 않는다. 거절 이유는 지금처럼 보낸다.
- **egress proxy가 공개 grant에서도 설치 주소 거절 목록을 읽고, 연결하기 직전에 자기가 푼 주소로 다시 판정한다**(JeongJaeSoon/werft#2563). 전에는 API가 공개 연결(공개 모델 연결, 공개 워크스페이스 MCP 서버, network가 적히기 전의 연결)을 grant 전에 판정한 뒤(network가 적히기 전의 공개 https 워크스페이스 MCP 서버는 그 판정도 없었다) proxy가 이름을 다시 풀었다. 두 DNS 답이 다르면(DNS rebinding) proxy 자신이 아닌 설치 구성요소의 공개 대역 주소나 `EGRESS_PRIVATE_DENY_HOSTS`의 앞단 VIP·NAT 주소로 연결할 수 있었다. 이제 API는 `registered-public-deny`를 알린 egress proxy에 공개 grant와 함께 설치 주소 목록을 싣는다. proxy는 그 이름과 자기가 푼 답 주소 전부(IPv6는 표기와 상관없이, IPv4-mapped·NAT64 주소는 그 안의 IPv4로도)를 판정 때와 연결 직전에 그 목록과 대조하고, 설치 주소면 연결하지 않고 403으로 거절한다. body를 받는 동안 regrant가 더한 주소도 막는다. 요청 한도가 있는 title·대화 호출은 body를 다 받은 뒤에 regrant를 시작하므로, 그 사이에는 grant 때 목록으로 판정한다. 목록을 모르면 API는 grant하지 않고 503 `installation_hosts_pending`으로 답한다. 모델 호출은 proxy가 전처럼 붙들고 다시 묻고, MCP·판정 호출은 다시 시도할 503을 받는다. 목록이 실렸는데 읽지 못하는 grant는 proxy가 받지 않는다. migration은 없다.

### 운영자가 할 일

- **활성 release가 이 판이 돌리지 않는 runtime(`codex_app_server`)인 에이전트도 에이전트 목록에 남고, 엔진 칸에 '지원 안 됨'으로 보인다**(JeongJaeSoon/werft#2569). v0.6.3에서 올리는 동안 옛 replica가 활성화한 Codex release나 purge가 지우지 못한 Codex release가 있어도 `GET /v1/agents?include=summary`는 500으로 실패하지 않고 `summary.engine`에 저장된 값을 그대로 준다. 그 활성 Codex release로는 아무것도 실행하지 않는다.
- **`<provider>/` 접두어가 붙은 모델 이름도 단가를 찾고, Claude Opus 4.1(`claude-opus-4-1`, `claude-opus-4-1-20250805`)의 단가를 가격표에 더한다**(JeongJaeSoon/werft#2561). 받은 이름 그대로는 단가가 없을 때만 첫 `/`까지를 벗긴 이름으로 다시 찾는다. 게이트웨이가 답의 모델 이름에 접두어를 붙여도 그렇게 단가를 찾으면 다음 호출이 거절되지 않고, 그 단가로 비용 상한과 예산에 잡힌다.
  - 모든 API replica를 한꺼번에 올린다. 섞여 도는 동안 새 replica가 예약한 접두어 이름의 호출을 옛 replica가 정산하면 금액 없는 단가 미상으로 남는다.
- **게시 Helm chart의 기본 `images.workers`와 `files/release-images.json`에 Codex worker 이미지가 없고, chart는 scheduler와 API에 `CODEX_SANDBOX`·`CODEX_SANDBOX_PROVIDER`를 더 넘기지 않는다**(JeongJaeSoon/werft#2560). v0.6.3 chart 기본값으로 설치했다면 업그레이드 때 Codex worker 이미지가 목록에서 빠진다. `files/next-workers.jq`는 control·final 두 단계에서 배포된 Codex 이미지를 철회된 것까지 빼고 stderr에 한 줄씩 적는다. 배포된 목록에 Codex 이미지만 있으면 control 단계가 멈추니 2단계로 바로 올리고, Codex 이미지를 `images.worker`로 배포한 설치는 단일 이미지 절차로 Claude 이미지로 바꾼다. Helm 값에 Codex worker 이미지를 직접 넣었다면 올리기 전에 뺀다. `images.workers`에서는 `runtime.engine`이 `codex`인 항목을 철회된 것까지 지우고, `images.worker.runtime`이나 `images.workerPrevious.runtime`이 Codex를 말하면 그 이미지를 Claude 이미지로 바꾸거나 `images.workerPrevious`를 비운다. scheduler와 API는 그 이미지를 두고 시작하지 않는다. `codexSandbox.*` 값은 남겨도 되지만 scheduler와 API에는 가지 않고, 설치 뒤 안내(NOTES)도 Codex sandbox를 더 말하지 않는다.
- **auto 세션에서 셸 명령의 사전 허용이 `gh` 하나로 줄고, 작업 공간 정책이 사람에게 넘기던 셸 명령 묶음이 승인 카드 대신 분류기로 갑니다**(JeongJaeSoon/werft#2557). 묶음은 `sed -i`, `git -C`·`worktree`·`clone`, `format-patch` 같은 git 옵션, `git add -f`, 작업 공간 밖을 가리키는 파일·시험·빌드 명령, 숨김 파일까지 뒤지는 `rg`입니다. 저장된 설정, API, migration은 바뀌지 않고 올릴 때 할 일도 없습니다.
  - auto 세션의 일상 셸 명령(`git status`, `bun test` 등)도 분류기를 거칩니다. 분류기 호출이 늘어 응답이 느려지거나 분류기 비용이 늘 수 있습니다. 분류기가 연달아 세 번 막은 호출은 승인 카드로 갑니다.
  - 작업 공간 안 파일 쓰기·편집과 작업 공간 파일 하나에 대한 단순한 `sed -i`처럼 엔진이 `acceptEdits` 모드에서 허용할 호출은 분류기 없이 돕니다.
  - 파일 쓰기 도구의 경로(`.git`·`.claude`·`.mcp.json`·`.aws` 등의 아래, 견본 같은 `.env.*`, `credentials` 이름의 파일)는 auto 세션에서도 승인 카드로 갑니다. 다만 거절 목록에 걸리는 파일(키·인증서 파일, 그리고 엔진이 Read 거절 규칙으로 쓰기도 막는 `.aws/credentials` 같은 비밀 파일 이름)은 카드 없이 먼저 거절됩니다. 사람이 이 세션 동안 허용한 셸 줄은 그 뒤 분류기 없이 돕니다.
  - 감싼 셸이 거절될 때 에이전트가 받는 사유는 엔진이 정한 문구(`Permission to use Bash with command … has been denied.`)뿐이고, "감싸지 말고 명령을 바로 쓰라"는 안내는 담기지 않습니다. 에이전트가 같은 꼴을 되풀이하면 감싸지 않은 명령(`timeout 60 make test` 등)으로 쓰게 지시하십시오.
  - default 세션(Claude가 아닌 모델)은 감싼 셸과 위 git 거절만 더해지고 그대로입니다.
  - 엔진 설정은 worker가 만듭니다. 옛 worker와 새 worker가 섞여 도는 동안 옛 worker에서 시작하거나 이어 간 세션은 전처럼 이 묶음을 승인 카드로 보내고, 감싼 셸을 auto에서 분류기로, default에서 승인 카드로 보냅니다. `v0.6.3` worker의 default 세션에서는 Werft가 줄을 읽어 승인 카드 없이 허용하기도 합니다. 모든 worker를 올리면 생기지 않습니다. 열려 있던 권한 요청은 그대로 남아 답하거나 만료됩니다.
- **slack 역할을 api보다 먼저, 또는 함께 올린다. 대화 스위치를 `on`에서 내려 취소한 턴의 Slack 스레드마다 한 줄을 보내기 대기열에 넣는다**(JeongJaeSoon/werft#2551). `v0.6.3`까지의 slack 역할은 큐 결과 `rollout_lowered`를 읽지 못한다. 새 api가 큐에서 취소한 턴은 큐가 결과를 지니는 10분(턴이 끝난 뒤) 동안 끝내기 pass가 그 결과를 읽을 때마다 `Mention turn ending failed; tried again`을 남기고 끝내기를 건너뛰며, 이미 띄운 멘션의 처리 중 표시는 그동안 지워지지 않을 수 있다. 모든 slack 역할이 새 이미지로 뜨기 전에는 스위치를 `on`에서 내리지 않는다. 마이그레이션은 없다.
  - `on`에서 `shadow`·`off`로 내리면 아직 시작하지 않은 Slack 대화 턴이 취소되고, 그 턴의 Slack 스레드(thread ts가 있는 것)마다 "이 에이전트가 지금 꺼져 있어 요청을 처리하지 못했습니다."(에이전트 카드 언어, 없으면 제품 기본 언어)를 보내기 대기열(outbox)에 한 번 넣고, 커밋 뒤에 보낸다(보내기는 실패할 수 있다). 다시 올려도 취소된 턴은 되살아나지 않는다.
  - `set_conversation_rollout` receipt와 운영자 명령 `slack-notice.ts set-rollout`의 출력에 `untold_threads`(thread ts가 있는 스레드 가운데 말할 Slack 앱이 없거나 안내 줄을 넣지 못한 스레드 수)가 더해진다. 넣지 못해도 취소는 그대로다.
- **저장소 skill의 새 판은 관리자가 승인해야 적용됩니다. 옛 control-host를 모두 내린 뒤 대기 판을 승인합니다. 이 릴리스 아래로 내리지 않습니다.**(JeongJaeSoon/werft#2550)
  - migration `extension_bundle_gate`가 저장소 skill의 현재 판, 경로 skill의 사람 없이 승인된 판, 저장소 skill의 승인된 판에 고정한 지정을 표시하고, 사람도 표시도 없는 GitHub 판을 현재 판으로 만드는 쓰기를 거절하는 CHECK를 더한다. 올리기 전의 현재 판은 그대로 현재 판이고, 표시된 지정은 그 판이 다시 승인 대기가 되어도 같은 내용을 쓴다.
  - `v0.6.2`보다 앞선 빌드에서 올릴 때는 앞선 control-host를 모두 내린 뒤 올린다. 섞인 동안 앞선 이미지가 저장소 skill의 새 판을 들이거나, 사람도 표시도 없는 옛 판을 현재 판으로 되돌리거나, 경로 skill을 자동 승인하면 그 쓰기가 CHECK에 걸려 실패한다. 표시된 판(올리기 전의 현재 판)은 앞선 이미지가 다시 현재 판으로 만들 수 있으므로, 다른 판의 승인은 다 올린 뒤에 한다.
  - 승인 요청에 `checked_at`(선택, 저장소 화면이 보낸다)이 더해진다. 그 시각과 다른 검사가 뒤에 기록됐거나 같은 내용의 검사가 통과하지 못했으면 409 `repository_changed`다.
  - `POST /v1/workspace/skill-repositories/{id}/skills/{skill_id}/acknowledge`는 404다. 저장소 skill 응답의 `notice`는 늘 null이고 `pending_version`이 더해진다.
- **marketplace.json이 있는 저장소는 그 파일에 적힌 skill만 나열됩니다. 적히지 않은 폴더의 skill은 '원본에서 사라짐'이 되고 켠 판은 남습니다.**(JeongJaeSoon/werft#2547) 트리 루트에 `.claude-plugin/marketplace.json`이 있는 skill 저장소는 올린 뒤 다음 확인부터 그 파일의 플러그인이 적은 경로만 나열한다. 같은 경로의 행이 이어지므로 켠 skill과 지정은 그대로다. 이 나열 변경에는 마이그레이션이 없지만, 같은 릴리스의 승인 변경(위 항목) 때문에 이 릴리스 아래로 내리지 않는다.
  - marketplace.json이 틀리면(64 KiB 초과, 형식 오류, 저장소 밖 경로 등) 폴더 찾기로 넘어가지 않는다. 새로 추가하는 저장소는 `listing_refused`로 거절되고, 이미 따라가는 저장소는 확인이 `rejected`가 되며 전에 읽은 목록이 그대로 남는다.
  - 지금 anthropics/skills의 marketplace.json은 `skills/` 아래 19개를 적는다. 그래서 `template` 한 행만 '원본에서 사라짐'이 된다.
  - 섞인 버전: 옛 판의 API가 목록을 읽은 확인은 marketplace 저장소를 폴더로 읽어 적히지 않은 폴더를 다시 나열한다. 옛 판이 쓴 확인 뒤에는(목록을 읽지 못한 확인도) 화면의 '찾는 방법'이 '모름'이 된다. 새 판이 다음에 목록을 읽으면 바로잡힌다. 그 사이 켠 skill도 자동 검사를 지나야 하고, 바로잡힌 뒤에는 '원본에서 사라짐'으로 남는다.
- **모든 control-host를 올린 뒤부터 재설정 링크의 재확인이 걸린다**(JeongJaeSoon/werft#2541). 롤링 업그레이드 중 옛 API replica가 받은 링크는 지금처럼 다시 확인하지 않고 쓰이고, 옛 replica에서 바꾼 감사 보존 기간은 영수증을 남기지 않는다. migration은 없다.
- **`openai_responses`(Codex) 연결은 콘솔·API·설정 문서로 더 만들거나 바꾸거나 가져올 수 없다**(JeongJaeSoon/werft#2536). 콘솔과 API의 연결 만들기는 `400` `BAD_REQUEST`(kind는 `anthropic`·`litellm`·`openai_decisions`만)로 거절된다. 저장된 `openai_responses` 연결은 아래처럼 API가 시작할 때 지워지고, 설정 연결 목록에도 보이지 않는다. 지워지기 전에 남은 그런 연결의 키 바꾸기·모델 바꾸기·다시 켜기는 `409`(`kind_unsupported`)로 거절된다. 끄기는 된다. 설정 문서 가져오기(API와 `settings import`)와 첫 설치 seed(`SETTINGS_DOCUMENT`)는 문서에 `openai_responses` 연결이 하나라도 있으면 문서 전체를 거절한다. export한 문서에 `openai_responses` 연결이 들어 있어도 마찬가지이니, 그 항목을 지운 뒤 가져온다. `openai_responses` 연결로 가는 release 게시는 `422` `UNSUPPORTED_CAPABILITY`(`connection_unknown`)로 거절되고, 이미 게시한 것과 같은 내용이어도 그렇다.
- **저장된 Codex 기록은 이 판으로 올리면 지워진다**(JeongJaeSoon/werft#2546). API가 시작할 때와 그 뒤 10분마다 `openai_responses` 연결과 그 키, `codex_app_server` runtime의 release, 그 release를 가리키거나 Codex runtime·엔진이 저장된 세션(돌기 전이어도)과 거기 딸린 기록, 그 release를 가리키는 활성화 기록을 지운다. 지운 연결에 저장한 에이전트 초안은 비운다. 되돌릴 수 없다.
  - Codex release가 활성이던 에이전트는 활성 release가 없어진다(활성 revision `-1`). 다른 연결로 release를 게시하고 활성화한다.
  - 한 실행의 건수 가운데 하나라도 0이 아니면 api 로그에 `Stored Codex rows deleted` 한 줄이 건수와 함께 남는다. `failed`(실패한 단계 수)가 0이 아니면 남은 것이 있을 수 있고, 다음 실행이 다시 시도한다.
  - 감사 기록(도구 호출 감사, 권한 판정)은 보존 창까지 남는다. 저장된 합계(예산 지출, 저장 사용량, 날짜별 도구 호출 수, 모델별 사용량 집계)는 그대로다. 사용량 화면에서 세션으로 다시 세는 값(세션 수와 그 비용, 사람·key·에이전트별 조회)은 지운 만큼 줄어든다.
  - Codex 세션의 provider 사용·checkpoint 합계는 지운 만큼 줄어든다. `/metrics`의 `werft_provider_tokens_total`, `werft_provider_cost_usd_total`, `werft_turns_total`, `werft_session_no_capacity_failures_total`은 reset으로 보일 수 있다.
  - 예산을 잡고 있는 provider 호출 기록은 남는다. reconciler가 `unknown`으로 표시하면 운영자가 보류액을 푼다.
  - receipt는 지우지 않고 계속 남는다. 지운 세션이 대상인 receipt를 읽으면 `404`다. 도구 호출 기록도 남는다.
- **설정에 Codex로 선언된 worker 이미지가 남아 있으면 scheduler와 API가 시작하지 않고, scheduler와 API는 `CODEX_SANDBOX`·`CODEX_SANDBOX_PROVIDER`를 더 읽지 않는다**(JeongJaeSoon/werft#2552). `WORKER_IMAGES`의 항목과 `WORKER_IMAGE_RUNTIME`·`WORKER_IMAGE_PREVIOUS_RUNTIME`이 말하는 엔진을 본다. 메시지가 설정 이름과 엔진을 짚고, 그 프로세스가 이미지 주소를 받았으면 이미지도 적는다. 단일 이미지 설정이면 기본 Compose와 Helm은 이미지 주소를 scheduler에만 주므로 API 로그에는 설정 이름과 엔진만 나온다(Helm의 `images.workers` 목록은 API에도 주소를 준다). 두 프로세스 모두 시작할 때 설정을 검사해 끝난다(API의 로그는 `Refusing to start: API settings are invalid`). Compose는 API가 healthy일 때만 scheduler를 띄우므로, 같은 설정이면 scheduler 로그는 남지 않을 수 있다.
  - 올리기 전에 `WORKER_IMAGES`에서 Codex 이미지를 철회된 항목까지 지운다. 목록에 Codex 이미지만 있었다면 빈 목록은 거절되니, Claude 이미지를 넣거나 목록을 지우고 `WORKER_IMAGE`와 `WORKER_IMAGE_RUNTIME`으로 Claude 이미지를 준다. 기본 Compose처럼 scheduler에 `WORKER_IMAGE`를 늘 주는 배포는 `WORKER_IMAGES`와 함께 줄 수 없으니 목록을 지우고 단일 이미지 설정을 쓴다.
  - 단일 이미지 설치는 `WORKER_IMAGE`를 Claude 이미지로, `WORKER_IMAGE_RUNTIME`을 그 runtime으로 바꾼다. `WORKER_IMAGE_PREVIOUS_RUNTIME`이 Codex를 가리키면 `WORKER_IMAGE_PREVIOUS`와 함께 지운다.
  - runtime을 적지 않은 `WORKER_IMAGE`는 지금처럼 받는다. 이미지가 무슨 엔진인지 적힌 것이 없어 가리지 못한다.
  - `GET /v1/auth/me`의 `codex_sandbox_missing` 칸과 콘솔의 Codex sandbox 알림이 없어졌다.
  - worker Pod와 컨테이너에 Codex seccomp 프로필을 더 붙이지 않는다. Codex sandbox를 끈(`disabled`) 설치는 업그레이드 뒤 격리 표시가 달라져 기존 worker가 교체 대상이 된다. 세션을 쥔 worker는 drain 기한까지 그 일을 기다린 뒤 교체되고, 기한이 지나면 일하는 중이어도 교체된다.
- **Codex 엔진과 `werft-worker-codex` 이미지가 없어졌다**(JeongJaeSoon/werft#2562). 이 판의 worker 이미지는 Claude 하나이고, 릴리스 manifest와 패키지 chart에도 `worker-codex`가 없다.
  - 연결 kind는 `anthropic`·`litellm`·`openai_decisions`만, release runtime은 Codex(`codex_app_server`)를 받지 않는다. `openai_responses` 연결이 든 설정 문서는 쓰기 전에 통째로 거절된다. API 가져오기는 `400`(`invalid_document`)이고, `settings import`와 첫 설치 seed는 오류를 출력하고 exit 1로 끝난다.
  - 올리는 동안 옛 Codex worker가 남아 있어도 새 control-host는 그 worker에 claim도 다음 입력도 주지 않고 drain하라고 답한다.
  - Codex의 Responses 호출 길(`/v1/responses`)은 egress proxy와 authorizer 모두에서 거절된다. Claude·LiteLLM의 Messages 호출과 판정(Decisions) 호출, 그 사용량 기록은 그대로다.
  - 옛 판이 남긴 `CODEX_SANDBOX_NOT_INSTALLED` receipt와 turn 이벤트는 그대로 읽히고, 실패로 보인다.
  - `infra/compose.core.yml`이 `CODEX_SANDBOX`를 더 넘기지 않는다.
  - 활성 release가 Codex인 채로 남은 에이전트(purge 전, 또는 연결 ID를 다시 쓴 경우)는 Slack 대화·판정·자동 모델 이전을 하지 않는다. 그런 release는 다시 활성화되지 않는다(`409` `RELEASE_SPEC_UNAVAILABLE`, `connection_missing`). 다른 연결로 release를 게시하고 활성화한다.
  - 저장된 `openai_responses` 연결의 모델 조회도 provider를 부르기 전에 `409`(`kind_unsupported`)로 거절된다.
  - Helm의 `codexSandbox.*` 값은 worker와 control-host가 더 쓰지 않고, 다음 판에서 지운다. 지원되는 값은 이 판 때문에 고칠 필요가 없다(없어진 `codexSandbox.localhostProfile`·`codexSandbox.installer.enabled`는 지금처럼 render를 멈춘다). 기본값(`provider: disabled`)은 installer를 띄우지 않는다. `codexSandbox.enabled`를 켜고 `provider: installer`로 둔 설치는 이 판에서도 Codex seccomp installer(DaemonSet, ClusterRole)가 뜨지만 그 프로필을 쓰는 Pod는 없으니, `disabled`로 바꿔 내려도 된다.
- **에이전트의 마지막 관리자를 뺄 수 없다**(JeongJaeSoon/werft#2539). `DELETE /v1/agents/{id}/admins/{kind}/{subject_id}`가 에이전트의 마지막 관리자(사람이나 팀)를 빼려 하면 `409 LAST_AGENT_ADMIN`으로 거절하고 아무것도 바꾸지 않는다. 데이터베이스도 commit 때 같은 쓰기를 거절하므로, 스크립트나 SQL로 관리자를 바꿀 때는 새 관리자를 먼저 더한 뒤 옛 관리자를 뺀다(한 트랜잭션 안의 교체는 된다). 구성원 비활성화와 팀 삭제는 지금처럼 되고, 그 결과 관리할 살아 있는 사람이 남지 않은 에이전트는 관리자 없음이 된다.
  - migration `agent_admin_min_one`이 관리자 행이 하나도 없는 살아 있는 에이전트에, 만든 사람이 그 워크스페이스의 활성 구성원이면 그 사람을 관리자로 넣고 채운 수와 남은 수를 NOTICE로 남긴다. 만든 사람이 없거나 떠난 에이전트는 관리자 행 없이 남는다(NOTICE의 남은 수). 그중 관리할 살아 있는 사람도 없는 에이전트는 올린 뒤 콘솔의 **관리자 없음** 필터나 `GET /v1/agents?ownerless=true`로 찾아 관리자를 지정한다. 담당 팀의 팀 관리자(`lead`)가 있는 에이전트는 그 사람이 관리하므로 이 목록에 나오지 않는다.
  - 섞인 버전: 옛 API는 이 검사를 하지 않지만 데이터베이스가 거절하므로, 롤링 업그레이드 중 옛 API replica에서는 마지막 관리자 빼기가 409 대신 서버 오류(5xx)로 실패하고 아무것도 바뀌지 않는다. 다시 시도하지 말고 새 관리자를 먼저 더한다.
  - migration이 도는 동안에는 관리자 행을 바꾸는 SQL 스크립트를 돌리지 않는다. migration은 `agents`를 먼저 잠그고 관리자 표를 잠그는데, 순서가 다른 스크립트와 만나면 PostgreSQL이 둘 중 하나를 교착(`40P01`)으로 끊는다. 끊긴 쪽은 아무것도 남기지 않으니 다시 실행한다.
- **에이전트는 첫 관리자와 함께만 만들어진다**(JeongJaeSoon/werft#2542). 데이터베이스가 관리자 행(사람 `agent_admins`나 팀 `agent_admin_teams`)이 없는 새 에이전트를 commit 때 거절한다. 에이전트를 SQL이나 스크립트로 직접 만들 때는 같은 트랜잭션에서 관리자 행도 넣는다. API로 만드는 에이전트는 만든 사람이 관리자로 들어가므로 바뀌지 않고, 옛 API도 같은 트랜잭션에서 관리자를 넣으므로 섞인 버전도 영향이 없다. 이미 있는 에이전트는 검사하지 않는다.
- **관리자 없는 에이전트도 14일 뒤 거절되지 않고 계속 돈다**(JeongJaeSoon/werft#2540). 지금까지는 관리할 살아 있는 사람이 없는 에이전트가 `ownerless_since`부터 14일이 지나면 웹·API·Slack·에이전트 key의 새 세션을 `409 AGENT_NOT_RUNNABLE`(`details.reason_code` `agent_ownerless`)로 거절했다. 이제 이 거절과 Slack의 `agentOwnerless` 안내가 없다. `ownerless`, `ownerless_since`, `GET /v1/agents?ownerless=true`는 그대로다. 워크스페이스 owner·admin은 콘솔의 **관리자 없음** 필터로 그런 에이전트를 찾아 관리자를 다시 정하고, 필요하면 에이전트를 멈추거나 그 key를 회수한다. 올릴 때 할 일은 없다.
  - 섞인 버전: 롤링 업그레이드 중 옛 control-host·Slack replica는 교체가 끝날 때까지 14일이 지난 관리자 없는 에이전트를 계속 거절하고, Slack 멘션에 옛 안내를 단다. 옛 replica가 outbox에 이미 넣은 안내는 교체가 끝난 뒤에도 한 번 나갈 수 있다(안내는 글로 바뀐 채 저장되고 새 판이 그대로 보낸다). 거절은 세션을 만들지 않으므로 옛 판이 남긴 세션·receipt는 없다. 거절된 API 요청은 같은 Idempotency-Key로 다시 보내면 새 replica에서 시작되고, Slack은 같은 이벤트를 다시 받지 않으므로 사용자가 새로 멘션하면 시작된다.
- **비공개 Slack 채널 연결의 승인·거절은 이제 그 에이전트의 관리자만 한다**(JeongJaeSoon/werft#2530). 관리자는 에이전트 관리자로 지정된 사람, 관리자로 지정된 팀의 살아 있는 구성원, 관리 주체 팀의 리더다. 워크스페이스 owner·admin도 그 에이전트의 관리자가 아니면 `POST /v1/agents/{id}/slack-bindings/{binding_id}/approve`와 `.../reject`에 403을 받고, 콘솔의 Slack 탭에 **승인** 버튼이 보이지 않는다(채널의 다른 설정은 지금처럼 바꿀 수 있다). 지금까지 owner·admin이 승인해 오던 설치는, 승인할 사람을 그 에이전트의 관리자로 넣는다(에이전트 상세의 관리자 화면 또는 `POST /v1/agents/{id}/admins`). 이미 승인한 채널과 승인을 기다리는 채널의 상태는 바뀌지 않는다. 승인 전에는 지금처럼 그 채널의 입력을 받지 않는다. API key는 지금처럼 승인할 수 없다.
- **과금하는 연결에서 단가를 모르는 모델을 부르지 않고, 실행 한도의 단가 미상 토큰 상한(`unknown_price_session_token_limit`)을 지운다**(JeongJaeSoon/werft#2538). 가격표에도 LiteLLM snapshot에도 없는 모델의 호출은 거절된다. 세션의 호출과 대화 턴의 호출은 `BUDGET_EXCEEDED`로 거절되고, 턴 없는 대화 호출(채널 판단, 요약 접기)은 발급 단계에서 거절되어 모델을 부르지 않는다. 요청한 모델의 단가를 알아도 답이 단가 미상 모델을 대면, 그 세션(대화 호출은 그 예산 계정이나 에이전트의 그 달)의 다음 호출부터 단가를 아는 모델의 것까지 거절된다. 그런 호출을 0원으로 세지 않는다. 풀어 줄 설정은 없다.
  - 올리기 전에 세션 사용량(`GET /v1/sessions/{id}/usage`)의 `unknown_price.call_count`가 0보다 큰 세션이 쓰던 연결을 확인한다. 과금하지 않는 자체 호스팅 모델이면 설정 › 에이전트 연결 › 모델 연결에서 비용 집계를 '비용 집계 안 함'(`billing: none`)으로 둔 연결을 추가하고 에이전트가 그 연결을 쓰게 한다. 과금 없음 연결은 지금처럼 쓸 수 있다.
  - migration은 없다. 저장해 둔 `unknown_price_session_token_limit` 값은 `installation_config`에 남지만 읽지 않고, 실행 한도 화면에서 그 칸이 빠진다.
  - 모든 API replica를 한꺼번에 올린다. 섞여 도는 동안 옛 replica는 옛 상한(저장한 값, 없으면 5,000,000 토큰)까지 단가 미상 호출을 열고, 그 호출은 금액 없이 정산되어 비용 한도에 잡히지 않는다.
  - 올리기 전에 연 콘솔 탭이 새 API를 읽거나 새 탭이 옛 replica를 읽으면, 응답 계약을 `strict`로 검사하는 개발 모드 콘솔은 `CLIENT_CONTRACT_MISMATCH`를 낸다. 운영 콘솔은 경고만 남기고 화면은 미상 칸만 빠진다.
  - 되돌리면 옛 API가 남아 있는 저장값(없으면 기본값)으로 옛 상한을 다시 판정한다. 데이터는 바뀌지 않는다.
- **원본 저장소에서 폴더를 옮긴 스킬을 새 경로에서 켤 수 있다**(JeongJaeSoon/werft#2529). 지금까지는 같은 저장소의 옛 경로 행이 원본에서 사라진 뒤에도 스킬 이름을 쥐어, 새 경로 행을 켜면 409 `skill_name_conflict`로 거절됐다. 이제 이름을 쥔 행이 같은 저장소에서 원본에서 사라졌으면 새 경로 행을 켤 수 있고(새 경로가 다른 이름 스킬의 원본 경로가 아닐 때), 판은 같은 이름으로 이어진다. 옛 행은 꺼진 채 **원본에서 사라짐**으로 남는다.
  - 이때 그 스킬을 **필수**나 **선택**으로 지정한 에이전트 지정은 지워진다. 새 경로의 내용이 옛 지정을 이어받지 않게 하려는 것이다. 지운 지정이 있으면 켜기 결과에 그 에이전트 수가 나오고, 응답의 `detached_agents`와 `set_skill_repository_switch` 영수증의 `detached`에 에이전트별로 남는다. 지운 지정이 없으면 응답에 `detached_agents`가 없다. 영수증에는 옮길 때마다 `moved_from`(옛 경로)과 `detached`(없으면 빈 목록)가 남는다. 계속 쓰게 하려면 각 에이전트의 **접근** 탭에서 다시 지정한다. **금지** 지정은 남는다. 이미 도는 세션은 고정한 판을 그대로 쓴다.
  - 옛 경로가 원본에 돌아와도 이름은 저절로 돌아가지 않는다. 새 경로가 원본에서 사라진 뒤 옛 행을 켜면(옛 경로가 다른 이름 스킬의 원본 경로가 아닐 때) 같은 규칙으로 이름이 옛 행으로 돌아오고 그때의 지정도 지워진다. 판이 있는 스킬은 이름을 쥔 경로가 원본에 남아 있는 동안 같은 이름의 다른 경로를 켜면 지금처럼 409다.
- **현재 판이 아닌 판을 반려하면 업데이트 알림을 다시 잰다**(JeongJaeSoon/werft#2529). 반려한 판 바로 위 승인 판의 업데이트 경고(설명 바뀜, 새 URL, 큰 변경, 스크립트 추가)를 반려한 판 앞의 승인 판과 다시 비교한다. 예를 들어 반려한 판에서만 설명이 바뀌었다면 설명 바뀜 경고가 사라진다. 다시 잰 경고에 새 규칙이 있으면 열린 알림이 없어도 새로 열고, 그사이 확인한 알림이면 다시 연다. 반려된 판의 경고는 모두 빠진다. 게이트 경고(지시처럼 보이는 문장 등)는 다시 재지 않는다.
- **`GET /v1/agents/{id}/slack/notice`와 `POST /v1/agents/{id}/slack/notice/rollout`의 응답에서 deprecated 칸 `notice`, `state`, `approvals`가 빠진다**(JeongJaeSoon/werft#2525). 남는 칸은 `rollout`과 `can_approve`다. 두 route는 콘솔 로그인 세션만 받고 콘솔은 두 칸만 읽으므로, 콘솔 쪽에서 할 일은 없다. 콘솔 세션 쿠키로 이 route를 부르던 스크립트가 세 칸을 읽었다면 지운다. 올리는 동안 옛 판과 새 판이 섞이면, 응답 계약을 `strict`로 검사하는 클라이언트(개발 모드 콘솔 등)는 칸이 모자라거나 남는다고 `CLIENT_CONTRACT_MISMATCH`를 낸다. 운영 콘솔은 경고만 남긴다. v0.5.0 이하에서 바로 올렸다면, 올리기 전에 열어 둔 콘솔 탭은 Slack 탭을 열기 전에 새로 고친다. `slack_notice_approvals` 표와 그 행은 그대로 남는다.
- **모든 Claude 세션에서 작업 공간 정책이 사람에게 넘기던 줄 가운데 일부는 묻지 않고 거절되고, 나머지는 전처럼 승인 카드로 갑니다. Werft가 셸 줄을 읽어 엔진 대신 허용하던 일은 없어지고, 엔진이 사람에게 묻는 호출은 모두 승인 카드로 갑니다. 질문 카드는 그대로입니다**(JeongJaeSoon/werft#2537). 저장된 설정, API, migration은 바뀌지 않고 올릴 때 할 일도 없습니다.
  - 묻지 않고 거절되는 것: 키·인증서 파일 쓰기, 비밀 설정 파일(정확한 이름과 `.local`·`.production` 같은 알려진 이름), `.npmrc`, 키, `.git/config` 등을 이름으로 읽거나(셸과 Read 도구 모두) 복사하거나 `git add`·`git commit`하는 줄, 명령 하나에 설정값을 넣는 `git -c`, 설정 파일·범위를 고르는 `git config --global`·`--file` 등, 별칭(읽기 포함), `gh auth`·`alias`·`extension`, `gh`의 내려받기·클론, 파일을 보내거나 읽는 `gh api`(`--input`, `-F 이름=@파일`). 셸 줄은 이 꼴을 글자로 맞추므로 더 넓게 걸립니다(`@`가 든 인수를 받은 `gh api`, 다른 git 명령의 `--global`로 시작하는 인수, `cp`·`mv`·`git add`·`git commit`에서 앞에 다른 글자가 붙은 비밀 파일 이름 등). Read 도구는 비밀 설정 파일을 정확한 이름으로만 거절합니다. default·auto 세션 모두 규칙 단계에서 거절되고 카드가 뜨지 않습니다.
  - 엔진은 Read를 막는 규칙으로 Write·Edit도 막습니다. 그래서 이 이름의 파일은 승인 카드로 가던 경로라도(`.git/config`, `.aws/credentials`, `.npmrc`·`.yarnrc*`·`.pypirc`·`.netrc`, `service-account*.json`, 비밀 설정 파일) 카드 없이 거절됩니다.
  - 견본 파일(`.example`, `.local.example` 등)은 Read 도구로 읽히고, 셸로 읽거나 복사하면 승인 카드로 갑니다. 엔진 규칙에 "이것만 빼고"를 쓸 수 없어서입니다.
  - 그 밖에 정책이 사람에게 넘기던 줄(`.git`·`.claude` 아래 쓰기, `sed -i`, `git -C`·`worktree`, `git add -f`, 작업 공간 밖을 가리키는 파일·시험 명령, 숨김 파일까지 뒤지는 `rg` 등)은 승인 카드로 갑니다(auto 세션의 셸 명령 묶음은 JeongJaeSoon/werft#2557 항목을 따릅니다). 다만 셸이 쓰는 경로(`tee`, redirect)는 엔진이 거절 규칙과만 맞추므로, auto 세션에서 셸로 `.git` 아래에 쓰는 줄은 다른 규칙에 먼저 걸리지 않으면 분류기가 정합니다.
  - Werft가 엔진 대신 허용하던 셸 줄과 작업 공간 안 파일 쓰기(파이프·치환이 섞인 줄, 작업 공간 안 dot 파일 쓰기 등)는 이제 엔진이 판정합니다. 엔진의 allow 규칙에 맞으면 묻지 않고 돌고, 엔진이 묻는 것만 승인 카드로 갑니다. auto 세션에서는 그 사이를 분류기가 정합니다. 분류기가 막은 호출은 모델이 사유를 받고 거절되고, 연달아 세 번째로 막힌 호출은 승인 카드로 갑니다. 분류기가 없는 세션(Claude가 아닌 모델)에서는 allow 규칙 밖의 그런 줄이 모두 승인 카드로 가므로 카드가 늘 수 있습니다.
  - 엔진 설정과 권한 처리는 worker가 합니다. 옛 worker와 새 worker가 섞여 도는 동안에는 옛 worker에서 시작하거나 이어 간 세션만 전처럼 이 줄들을 사람에게 묻고, Werft가 대신 허용하던 줄을 묻지 않고 돌립니다. 모든 worker를 올리면 생기지 않습니다. 이미 열려 있던 권한 요청은 그대로 남아 답하거나 만료됩니다. 다만 옛 worker에서 승인한 호출을 새 worker가 이어 가며 다시 부를 때 그 줄이 거절 목록에 걸리면, 승인과 상관없이 거절됩니다.
- **push 전 사람 승인 설정과 push 승인 카드가 없어집니다**(JeongJaeSoon/werft#2543). 승인을 켜 두었거나 첨부 저장소 push 정책이 `ask`였던 에이전트의 push는 이제 `repository_not_allowed`로 거절됩니다. 다시 허용하려면 에이전트 GitHub 탭의 **push 규칙**에서 **첨부 저장소 push**를 **허용**으로 저장합니다. 열려 있던 push 승인 요청은 `push_approval_removed` 사유와 receipt를 남기고 `rejected`로 닫힙니다. `POST /v1/sessions/{id}/push-requests/{push_id}/approve`와 `…/reject`는 404를 돌려주므로, 이 route를 부르던 스크립트는 지웁니다. 에이전트 GitHub 설정 API에서 `push_approval` 칸도 빠집니다. 올리는 동안 옛 판과 새 판이 섞여도 새 판은 정책이 허용하지 않는 push를 하지 않습니다. 다만 옛 executor가 남아 있는 동안에는 그 전에 사람이 승인해 둔 push 요청을 옛 executor가 push할 수 있으므로, 올리기 직전과 올리는 동안에는 push를 승인하지 않습니다.
- **개인 key로는 승인하지 못한다(403). 웹이나 Slack에서 승인한다**(JeongJaeSoon/werft#2545). key는 사람이 아니므로, 사람의 로그인(웹 로그인 또는 연결된 Slack 사용자)만 권한 요청과 질문에 답한다. 개인 key, 에이전트 key로 `POST /v1/sessions/{id}/answers`를 부르면 403(`reason_code` `role`)을 받고, 그 세션을 만든 key는 지금처럼 `self_approval`을 받는다. key로 답하던 스크립트는 key를 만든 사람이 웹 콘솔이나 Slack에서 답하도록 바꾼다. 워크스페이스 밖의 호출자(운영자 key CLI의 key, `AUTH_MODE=none`)는 지금처럼 답한다. SDK로 답하던 예제 `examples/sdk-approver`와 `examples/sdk-questions`는 지웠고, `examples/sdk-close`는 질문에 답하는 대신 turn을 interrupt해서 막힌 close를 푼다. SDK의 답변 API(`sessions.requests.answer`, `answerPending`, `waitForTurn`의 `onRequest`)는 워크스페이스 key로는 403을 받는다.
- **콘솔 홈의 "답이 필요한 요청"이 새 route `GET /v1/pending-requests`를 읽는다**(JeongJaeSoon/werft#2545). 공유받지 않은 세션이라도 내가 답할 수 있는 요청이면 보인다. 올리는 동안 새 콘솔이 옛 api를 부르면 이 route가 없어 홈의 그 칸만 불러오지 못했다고 보인다. api까지 다 올리면 사라진다.
- **egress proxy를 api보다 먼저 올리거나 api와 함께 올린다. 섞인 동안 공개 grant의 설치 주소 판정은 API 판정에만 기댄다(network가 적히기 전의 공개 https 워크스페이스 MCP 서버는 그 판정도 없다)**(JeongJaeSoon/werft#2563). 새 api는 `registered-public-deny`를 알리지 않는 옛 egress proxy에 공개 grant를 전처럼 목록 없이 주고, 거절하지 않는다. 새 egress proxy는 옛 api가 준 목록 없는 공개 grant를 전처럼 공개 규칙과 자기 주소 거절로만 판정한다. 둘 다 올라가면 proxy도 연결하는 주소로 판정한다. 되돌릴 때는 이미지만 되돌리면 된다.
  - network가 적히기 전의 공개 https 워크스페이스 MCP 서버도 새 proxy에는 목록을 싣는다. 그래서 설치 주소 목록을 모르는 동안에는 그 서버의 호출도 다른 공개 서버처럼 기다린다(`installation_hosts_pending`).
  - 내부 DNS를 쓰는 배치는 API와 egress proxy가 같은 resolver를 쓰게 하는 것을 그대로 권한다.
- **대화 스위치를 `on`(부르면 답하기)으로 올릴 수 있다. 계약 변경: `off`에서 `on`을 주면 이유 코드가 `rollout_on_requires_shadow`로 바뀐다**(JeongJaeSoon/werft#2535). `on`은 `shadow`에서만 간다. 웹의 `POST /v1/agents/{id}/slack/notice/rollout`은 400 `BAD_REQUEST`에 `details.reason_code` `rollout_on_requires_shadow`를, 운영자 명령 `slack-notice.ts set-rollout`은 같은 코드와 exit 4를 낸다. 전에 `on`을 거절하던 `rollout_on_unavailable`은 계약에 deprecated로 남지만 더는 보내지 않으므로, 그 코드를 보던 스크립트는 `rollout_on_requires_shadow`를 다룬다. 마이그레이션은 없다.
  - `set_conversation_rollout` receipt와 운영자 명령의 출력에 `cancelled_turns`(취소한 대화 턴 수)와 `report_modes_kept`(보고 방식을 적어 둔 열린 링크 수)가 더해진다. `on`에서 내린 변경의 receipt `reason`은 `rollout_lowered`다.
  - `on`에서 `shadow`·`off`로 내리면 아직 시작하지 않은 Slack 대화 턴이 취소되고(큐 결과 `rollout_lowered`, 다시 시도하지 않음), 이미 시작한 턴과 작업은 끝까지 돈다. 스위치가 `on`을 넘나들 때 보고 방식을 고르지 않은 열린 작업은 쓰던 방식을 지킨다.
  - 되돌리는 동안에는 스위치를 `on`에서 내리지 않는다. 되돌리기 전에 아래 쿼리가 0이 될 때까지 기다린다. 옛 판은 큐 결과 `rollout_lowered`를 읽지 못해, 끝내기 pass가 아직 정리하지 않은 취소 턴에서 실패를 남긴다. 쿼리는 그런 턴을 넉넉히 센다.
  ```sql
  SELECT count(*) FROM conversation_turns t JOIN conversation_turn_queue q ON q.turn_id = t.id WHERE q.outcome ->> 'reason' = 'rollout_lowered' AND t.slack_status_reset_at IS NULL;
  ```

## v0.6.3

- **깨지는 업그레이드 안내: 설치 주소 목록을 받기 전과 proxy가 답하지 않는 동안 공개 모델 호출도 기다린다**(JeongJaeSoon/werft#2510). 목록이 서지 않으면 모든 공개 모델 호출이 실패하고(egress proxy가 붙든 호출은 기다렸다가 실패하고, 한꺼번에 붙드는 수의 한도를 넘친 호출은 바로 실패한다), 모델 목록 읽기와 워크스페이스 MCP 요청은 503으로 실패한다. 올리기 전에 아래를 확인한다. 자세한 절차는 Compose 업그레이드 문서의 "공개 모델 연결을 쓸 때마다 다시 판정하는 릴리스"에 있다.
  - egress proxy를 API보다 먼저, 또는 함께 올린다. `v0.6.2`까지의 릴리스의 proxy는 API가 묻는 자기 주소(`GET /own-addresses`)에 답하지 않는다. 그래서 새 API 옆에서는 목록이 서지 않고 공개 모델 호출이 모두 실패한다(원인 `egress_proxy_silent`. 주소를 알리지도 않는 `v0.6.1`까지의 proxy면 `address_unreported`일 수도 있다). 사설 표시를 읽는 proxy(`v0.6.2`가 그렇다)에서는 사설 모델 호출도 실패한다. proxy만 되돌려도 같다.
  - 올리거나 다시 띄운 직후 1초 남짓은 목록이 없다. egress proxy가 그동안 세션의 모델 호출을 20초까지 붙들었다 보내므로 늦어질 뿐 실패하지 않는다(한꺼번에 붙드는 수의 한도를 넘친 호출은 503으로 실패한다). 제목 호출은 이 창에 걸리면 실패하고(첫 메시지에서 자른 제목을 쓴다), 성과 판정은 큐에서 다시 시도한다.
  - 목록이 오래 서지 않는 세 경우는 올리기 전에 없앤다. 그 밖의 원인과 고칠 일은 아래 20초 오류 로그 항목과 업그레이드 문서의 원인 표에 있다.
    - DB 서버의 주소를 읽는 함수가 거절된다(`database_function_refused`). `DATABASE_URL`의 URL 자리 host나 드라이버가 붙는 host(`?host=`·`connectionString`) 가운데 하나가 설치의 구성요소 이름일 때(Compose의 `postgres`)만 읽는다. 아래 두 항목대로 migrate role의 권한을 확인한다. 함수가 `public` schema 밖에 있거나 DB 서버가 주소 대역 전체에 답하면 `database_addresses_unreadable`이다.
    - `INSTALLATION_COMPONENT_HOSTS`나 `INSTALLATION_REPORTING_HOSTS`의 이름이 풀리지 않는다(`component_unresolved`). 그 구성요소를 띄우거나, 없어도 되는 이름 끝에 `?`를 붙인다.
    - 목록이 256 host를 넘는다(`too_many_hosts`). egress proxy 하나에 붙는 동시 worker를 줄인다(Compose에서는 도는 worker마다 proxy 주소가 하나씩 는다). 한도를 맞추려고 `EGRESS_PRIVATE_DENY_HOSTS`의 항목을 빼지 않는다. 앞단 VIP·NAT 주소 같은 항목의 차단이 풀린다.
  - Compose 파일과 chart 밖에서 api를 띄우는 설치는 `INSTALLATION_COMPONENT_HOSTS`, `INSTALLATION_REPORTING_HOSTS`, `INSTALLATION_PROXY_ADDRESSES_URL`과 egress authorizer 설정을 모두 준다. `INSTALLATION_REPORTING_HOSTS`의 이름은 `INSTALLATION_COMPONENT_HOSTS`에, `INSTALLATION_PROXY_ADDRESSES_URL`의 이름은 `INSTALLATION_REPORTING_HOSTS`에 있어야 한다(받는 쪽이 비어 있어도 그렇다). 이 포함 관계가 어긋나거나 비어 있지 않은 값의 형식이 틀리면 api가 뜨지 않는다. 이 세 값은 빈 값을 준 것과 빼 둔 것이 같다. `EGRESS_AUTHORIZER_PORT`와 `EGRESS_AUTHORIZER_TOKEN`은 둘 다 뺐을 때만 생략으로 보고, 하나만 주거나 빈 값을 주면 api가 뜨지 않는다. 검사를 통과했지만 세 값 가운데 하나라도 비어 있거나 authorizer의 두 값을 다 뺐으면 api는 뜨지만 목록이 늘 서지 않아 공개 모델 호출이 모두 실패한다. `INSTALLATION_PROXY_ADDRESSES_URL`의 이름은 모든 egress proxy 프로세스의 주소로 답해야 한다(Compose의 서비스 이름과 chart의 headless Service가 그렇다). 답에서 빠진 proxy가 새로 받은 주소는 그 proxy의 알림이 닿기 전까지 목록에 없다. 값의 형식은 설정 문서의 환경 변수 표에 있다. Compose와 chart는 맞는 값을 넘긴다.
- migrate role이 superuser가 아니면, 올리기 전에 그 role이 `pg_read_server_files`와 `pg_catalog.pg_read_file`의 실행 권한을 둘 다 가졌는지 읽기 전용 SQL로 확인한다(JeongJaeSoon/werft#2510, `werft_migrate`는 migrate role 이름으로 바꾼다). migration `0410`의 함수 `public.installation_database_network_files()`가 migrate role의 권한으로 DB 서버의 주소를 읽는다. `rolsuper`가 `t`이거나 뒤의 두 칸이 모두 `t`면 migrate role에는 할 일이 없다. API가 DB 서버의 주소를 읽지 않는 설치(`DATABASE_URL`의 URL 자리 host도 드라이버가 붙는 host(`?host=`·`connectionString`)도 설치의 구성요소 이름이 아닌 설치: 차트, 외부·관리형 DB)에는 이 확인도, 아래 두 줄과 함수 주인 바꾸기, API role의 EXECUTE도 필요 없다.
  ```sql
  SELECT rolname, rolsuper,
    pg_has_role(rolname, 'pg_read_server_files', 'USAGE') AS reads_server_files,
    has_function_privilege(rolname, 'pg_catalog.pg_read_file(text, bigint, bigint)', 'EXECUTE')
      AND has_function_privilege(rolname, 'pg_catalog.pg_read_file(text, bigint, bigint, boolean)', 'EXECUTE') AS runs_pg_read_file
  FROM pg_roles WHERE rolname = 'werft_migrate';
  ```
- API가 DB 서버의 주소를 읽는 설치에서 `rolsuper`가 `f`이고 뒤의 두 칸 가운데 하나라도 `f`면 superuser가 올리기 전에 두 줄을 실행한다(JeongJaeSoon/werft#2510). 넓은 권한은 migrate role에만 주고 API role에는 주지 않는다. 두 줄 대신 DBA가 함수의 주인을 superuser로 바꿔도 된다. 함수는 migration `0410`이 만들므로 주인은 migrate 뒤에 바꾼다. 주인을 바꾸면 API가 원래 주인과 같은 role로 붙어도 그 role에 함수 `public.installation_database_network_files()`의 EXECUTE를 준다. 그런 설치에서는 점검 결과와 관계없이, API가 함수 주인과 다른 role로 붙으면 migrate 뒤 그 role에 함수 `public.installation_database_network_files()`의 EXECUTE만 준다. PostgreSQL 16 이상에서 migrate role이 `NOINHERIT`이거나 이미 `INHERIT FALSE`로 받은 membership이 있으면 첫 줄 끝에 `WITH INHERIT TRUE`를 붙인다(옵션 없이 다시 주면 `INHERIT FALSE`가 남는다). 풀지 않으면 원인 `database_function_refused`로 목록이 서지 않는다.
  ```sql
  GRANT pg_read_server_files TO werft_migrate;
  GRANT EXECUTE ON FUNCTION pg_catalog.pg_read_file(text, bigint, bigint), pg_catalog.pg_read_file(text, bigint, bigint, boolean) TO werft_migrate;
  ```
- 목록이 20초 동안 서지 않으면 API가 원인(`cause`)과 고칠 일(`fix`)을 적은 오류 로그를 한 줄 남기고(JeongJaeSoon/werft#2510), `GET /v1/installation-status`의 `installation_hosts`가 `pending`과 읽은 때의 원인을 보인다(로그는 20초가 지난 뒤 처음 확인한 때의 원인이라 서로 다를 수 있다). 원인은 `database_function_refused`, `database_addresses_unreadable`, `component_unresolved`, `too_many_hosts`, `egress_proxy_silent`, `address_unreported` 가운데 그동안 본 가장 최근 것이고(모르면 로그는 `untold`, 상태는 `null`), DB 함수와 egress proxy 말고는 이미 풀린 원인일 수 있다. 그동안 grant가 거절된 세션의 대화 모델 호출은 세션에 `INSTALLATION_HOSTS_PENDING` 이벤트를 남긴다(`reason_code`는 공개 연결이 `installation_hosts_pending`, 사설 연결이 `installation_hosts_unavailable`). 그 호출이 끝내 실패하면 턴은 그 뒤 엔진의 `server_error`로도 끝난다. provider 실패(`provider_unreachable`, `server_error`)만으로는 이 이벤트가 남지 않는다. 제목 호출이 실패한 세션은 첫 메시지에서 자른 제목을 쓰고, 성과 판정은 다시 시도한다.

이 판(패치)은 설치 자신의 주소를 막는 판정을 공개 대상까지 넓히고, 앞선 판들이 `v0.7.0`에 적용한다고 예고한 업그레이드 하한을 앞당겨 적용한다. `v0.3.0` 이하에서 바로 올리는 업그레이드와, `v0.4.0` 이전 이미지가 찍은 일부 체크포인트의 복원을 이 판부터 더 지원하지 않는다(JeongJaeSoon/werft#2489, JeongJaeSoon/werft#2490). API가 시작할 때마다 돌던 1회성 정리 넷도 없어지므로(JeongJaeSoon/werft#2497), `v0.6.0`보다 앞선 판은 먼저 `v0.6.0`부터 `v0.6.2`까지의 판으로 올려 정리가 끝났는지 확인한 뒤 이 판으로 올린다. 그 판들로 올릴 때도 업그레이드 문서의 순서를 따른다(`v0.5.0`보다 앞선 Compose 설치는 먼저 `v0.5.0`까지 올린다). 정리 없이 이미 올렸다면 업그레이드 문서의 "시작 때 정리를 지운 릴리스" 절에 할 일이 있다.

보안 수정은 설치 주소 목록에 모인다. 저장된 공개 모델 연결과 공개 워크스페이스 MCP 서버를 쓸 때마다 다시 판정하고(JeongJaeSoon/werft#2505, JeongJaeSoon/werft#2510), egress proxy와 DB 서버의 interface 주소를 목록을 만들 때마다 직접 읽는다(JeongJaeSoon/werft#2487, JeongJaeSoon/werft#2488). 그래서 목록이 서지 않는 동안에는 공개 대상도 닫힌다. 위 안내대로 egress proxy를 API보다 먼저 또는 함께 올리고, API가 DB 서버의 주소를 읽는 설치는 migrate role의 권한을 올리기 전에 확인한다. API와 egress proxy를 함께 다시 만들어 API의 첫 물음이 proxy의 주소 알림보다 앞서도, API가 목록이 서지 않은 동안 5초마다 다시 물으므로 배포마다 20초 오류 로그가 남지는 않는다(JeongJaeSoon/werft#2515). 넓은 판독(권한 모드 default·acceptEdits)의 우회 몇 가지도 닫는다(JeongJaeSoon/werft#2461, JeongJaeSoon/werft#2483). 이 판에는 migration `0408`부터 `0411`까지가 있다. 모두 칸이나 함수를 더하기만 하고 표를 다시 쓰지 않지만, 올리기 전에 DB를 백업한다. 아래 "운영자가 할 일"을 읽는다.

### 보안

- **저장된 공개 모델 연결은 쓸 때 다시 판정하지 않았다. 그래서 등록한 뒤 이름이 설치 자신의 주소(DB 서버, egress proxy 같은 구성요소의 주소)로 풀리게 바뀌면 control-host의 모델 목록 읽기와 세션의 모델 호출이 그 주소로 나갔다**(JeongJaeSoon/werft#2510). `v0.6.0`부터 영향을 받는다.
  - 이제 쓸 때마다 다시 판정한다. 모델 목록 읽기는 400 `address_not_allowed`이고, 세션의 모델 호출(제목·성과 판정 호출 포함)은 grant가 `address_not_allowed`로 거절되어 연결이 생기지 않는다.
  - 설치 주소 목록을 받기 전과 proxy가 답하지 않는 동안 공개 모델 호출도 기다린다(503 `installation_hosts_pending`).
  - egress proxy는 옛 API 아래에서도 credential 경로의 upstream이 자기 interface 주소로 풀리면 거절한다.
- **설치 주소 목록을 모르는 동안 공개 대상은 열려 있었고, 이미 등록한 공개 워크스페이스 MCP 서버는 쓸 때 다시 판정하지 않았다. 그래서 구성요소 NIC에 공개 주소가 붙은 배치에서는 그 주소를 등록·discover할 수 있었고, 저장된 서버의 이름이 그 주소로 풀려도 control-host와 세션의 tool 호출이 그 주소로 나갔다**(JeongJaeSoon/werft#2505). 모델 연결의 등록은 `v0.6.0`부터, 워크스페이스 MCP 서버는 `v0.6.2`가 영향을 받는다.
  - 이제 첫 목록 전과 egress proxy가 답하지 않는 동안에는 공개 대상의 등록과 discover도 503 `installation_hosts_pending`이다. 사설 대상은 전처럼 503 `installation_hosts_unavailable`이고, 아는 host는 400 `address_not_allowed`다. API는 503을 낼 때마다 그 code를 담은 경고를 한 줄 남긴다.
  - 저장된 공개 워크스페이스 MCP 서버는 쓸 때마다 다시 판정한다. control-host가 보내는 요청(tool 다시 읽기, token 갱신·폐기)과 세션의 tool 호출은 이름이 설치 자신의 주소나 내부 네트워크 주소로 풀리면 `address_not_allowed`로 거절된다. 내부 네트워크 주소는 목록을 모르는 동안에도 거절되고, 그 밖의 대상은 목록을 모르는 동안 나가지 않는다(503 `installation_hosts_pending`).
  - egress proxy는 공개 규칙의 upstream이 자기 interface 주소로 풀리면 credential 경로에서도 거절한다(forward 경로는 전부터 거절했다).
  - 주소 알림이 한 번 닿은 뒤 실패해도(받는 쪽 재시작) 250ms·500ms·1초 간격으로 다시 보낸다. 간격은 ±25% 무작위이고, 실패가 1분 넘게 이어지면 5초 간격이다. 그래서 API가 다시 뜬 뒤 목록이 빨리 돌아온다.
- **`DATABASE_URL`이 `?host=`나 `connectionString` 매개변수로 host를 주면, API가 드라이버가 붙는 그 host를 내부 네트워크 대상에서 막지 않았다**(JeongJaeSoon/werft#2500). URL 자리에 host가 없으면 `DATABASE_URL`에서는 아무 host도 모으지 않았고, 다른 host를 적었으면 그 host만 모았다. `v0.6.0`, `v0.6.1`, `v0.6.2`가 영향을 받는다.
  - 이제 드라이버가 붙는 host와 URL 자리의 host를 둘 다 막는다. `?host=/…`처럼 socket 디렉터리를 주면 드라이버 쪽에는 막을 host가 없다. 따로 할 일은 없다.
- **설치 주소 목록을 모르는 동안, 공개 주소로 풀리는 설치 host와 `EGRESS_PRIVATE_DENY_HOSTS` 항목(앞단 VIP 등)을 공개 대상으로 보아 모델 연결의 https 등록과 워크스페이스 MCP 서버의 https 등록·discover가 열렸다**(JeongJaeSoon/werft#2500). 모델 연결은 `v0.6.0`, `v0.6.1`, `v0.6.2`가, 워크스페이스 MCP 서버는 `v0.6.2`가 영향을 받는다. 목록은 이름 하나가 풀리지 않을 때와 전체가 256개를 넘을 때 모르는 것이 된다. `v0.6.2`에서는 컴포넌트의 주소 알림을 읽지 못하거나, 이름이 답한 주소를 지금 도는 프로세스의 알림이 뒷받침하지 못할 때도 그렇다.
  - 이제 목록을 모르는 동안에도 아는 것은 막는다. API가 모은 host 이름과 컴포넌트 이름, 그 이름들이 최근 5분 안에 답한 주소, 목록을 만들다 읽은 주소, `EGRESS_PRIVATE_DENY_HOSTS` 항목은 공개 주소로 풀려도 `address_not_allowed`로 거절된다.
  - 그 밖의 내부 네트워크 대상은 전처럼 503 `installation_hosts_unavailable`이다. 그 밖의 공개 대상도 목록을 모르는 동안 503(`installation_hosts_pending`)이다(JeongJaeSoon/werft#2505). 아는 컴포넌트 주소로 풀리는 내부 네트워크 대상은 503이 아니라 목록을 알 때와 같이 `address_not_allowed`다. 따로 할 일은 없다.
- **넓은 판독(권한 모드 default·acceptEdits)이 꾸며 쓴 권한 상승 이름을 읽지 못해, `s$@udo ls`, `su{,}do ls`, `${x}sudo ls`, `sh -c 'run0>/dev/null ls' | cat`, `bash -c $'sudo\x20ls' | cat`, `echo $$'x'; run0>/dev/null ls` 같은 줄이 사람에게 묻지 않고 실행될 수 있었다**(JeongJaeSoon/werft#2483). `v0.6.0`, `v0.6.1`, `v0.6.2`가 영향을 받는다. 권한 상승 이름은 `sudo`, `sudoedit`, `doas`, `su`, `pkexec`, `runuser`, `run0`이다. 이제 판독은 전의 읽기에 더해 다음을 읽는다.
  - 셸이 계산하는 부분(`$@`, `$x`, `${x}`, `$[…]`, `$( )`, 백틱 쌍)이 아무것도 내지 않을 때의 이름, `${x:-낱말}`이 그 낱말을 낼 때의 이름, `$IFS`가 빈칸일 때의 이름(`sudo${IFS}ls`), 중괄호의 선택지(`su{,}do`, `{sudo,'a b'}`)마다의 이름. 중괄호는 따옴표 안이나 역슬래시 뒤에서 열려도 풀어 본다(따옴표 안의 글은 스크립트일 수 있다: `sh -c 'su{,}do'`). 그 안에서 따옴표나 역슬래시가 지킨 쉼표는 선택지를 가르지 않는다. 그 이름이 권한 상승 이름이면 평문으로 쓴 줄과 같이 판정한다. 그래서 `echo s$@udo`는 전처럼 통과하고, `sh -c 's$@udo ls' | cat`과 `ls &>/dev/null su{,}do ls`는 사람에게 간다. `${…}`는 안에 `${…}`나 중괄호를 한 겹까지, `$( )`는 괄호를 한 겹까지 품은 것을 읽는다. 한 이름의 서로 다른 철자가 64개를 넘거나 중괄호를 64번 넘게 풀어야 하면 풀어 쓰지 않는다.
  - 명령 이름 자리에서 일부만 글자로 보이는 이름(`s$x`, `${x}do`, `sud$(echo o)`와 백틱 쌍으로 쓴 같은 꼴, `$(echo su)do`). 보이는 글자가 권한 상승 이름에 순서대로 들어맞으면 사람에게 보낸다. 글자가 하나도 없는 이름(`$x`, `$EDITOR`)과 맞지 않는 이름(`python$V`)은 전처럼 통과한다. 패턴 끝의 `$`(`grep -E "(fix|d$)"`)는 계산하는 부분으로 보지 않는다.
  - 따옴표 안에서 이름에 붙여 쓴 리다이렉트(`sh -c 'run0>/dev/null ls'`). 따옴표 밖과 같이 리다이렉트 앞에 빈칸을 둔 줄로 읽는다.
  - `$'…'`의 이스케이프(`\x64`, `\165`, `\n`, `\'` 등). bash와 zsh가 같게 읽는 이스케이프는 푼 글도 읽는다. 큰따옴표로 감싼 스크립트 안의 `$'…'`(`sh -c "$'su\x64o' ls"`)도 같이 읽는다. `git commit -m $'제목\n\n본문'` 같은 줄은 전처럼 통과한다. 둘이 다르게 읽거나 한쪽이 모르는 이스케이프(`\c`, `\x{…}`, 모르는 글자, NUL이나 바이트를 넘는 수, 세 자리가 더 붙은 `\0`, 코드 포인트로 쓴 ASCII 글자)가 든 줄은 사람에게 보낸다(`echo $'50\% done'`도 그렇다). 큰따옴표 안에서 닫히지 않거나 바깥 셸이 일부를 계산하는 `$'…'`가 든 줄도 사람에게 보낸다. heredoc이 든 줄의 `$'…'`는 전처럼 쓴 그대로 둔다.
  - `$$'x'`. 전에는 이 꼴이 든 줄에서 이름에 붙여 쓴 리다이렉트를 읽지 않았다. here-string과 함께 든 줄은 전처럼 사람에게 간다.
- JeongJaeSoon/werft#2461이 남긴 here-string과 `&>`의 빈틈 셋을 닫는다(JeongJaeSoon/werft#2483). `&>` 대상에 치환이 들었으면(`egrep &>$(echo a) -r x`, `egrep &> >(cat) -r x`) 사람에게 보낸다. `bun run build &> $(mktemp)`도 이제 사람에게 간다. 작은따옴표 안이나 역슬래시 뒤의 백틱은 글자로 보고, 판독이 본문을 글로 떼어 낸 heredoc에 적힌 `&> $(…)`는 이 판정에 넣지 않는다. 떼어 내지 못한 본문(셸이 계산하는 본문 등)이나 주석에 적힌 것은 사람에게 간다. `$'…'` 대상의 이스케이프된 따옴표(`egrep &>$'a\';b' -r x`)는 대상이 끝나는 곳을 바로 읽는다. here-string 앞의 숫자가 `>|` 뒤에 있으면(`$'git' >| 1<<<x -c core.pager=sh log`) 리다이렉트의 대상으로 보고 사람에게 보낸다. 전의 읽기는 그대로 두고 새 읽기를 더했으므로 덜 막는 쪽으로는 바뀌지 않는다. 좁은 판독(auto)은 바뀌지 않았다. 따로 할 일은 없다.
- **실행 중인 egress proxy에 네트워크를 붙인 직후, 그 주소의 알림이 닿기 전 약 0.2초 동안 그 주소를 내부 네트워크 MCP 서버·모델 연결로 등록·discover할 수 있었고 control-host가 그 주소로 요청(저장한 bearer 포함)을 보낼 수 있었다. 이 틈을 닫는다**(JeongJaeSoon/werft#2487). `v0.6.2`가 영향을 받는다. 이제 API는 설치 자신의 주소 목록을 만들 때마다 proxy 주소 이름(`INSTALLATION_PROXY_ADDRESSES_URL`)이 답한 모든 egress proxy 프로세스에 그 순간의 interface 주소를 직접 묻고(`GET /own-addresses`, `EGRESS_AUTHORIZER_TOKEN`), 답한 주소를 모두 막는다. proxy가 방금 받은 주소도 알림을 기다리지 않고 첫 요청부터 거절되고(`address_not_allowed`. API가 목록을 얻지 못한 때는 아래의 503), control-host는 그 주소로 아무것도 보내지 않는다. proxy 하나라도 답하지 못하면 API는 목록을 얻지 못하고, 그 목록에 기대는 것이 모두 닫힌다. 내부 네트워크 연결의 등록·discover의 네트워크 판정은 503이고(`installation_hosts_unavailable`. 요청을 보내는 단계에서는 `provider_unreachable`, `mcp_unreachable`), control-host는 내부 네트워크 대상에 직접 보내지 않으며, 사설 표시 grant는 503(`private_deny_unavailable`)이다. 공개 대상도 이 목록에 기댄다(JeongJaeSoon/werft#2505, JeongJaeSoon/werft#2510). 목록이 없는 동안 공개 대상의 등록·discover와 저장된 공개 연결로 가는 요청은 503 `installation_hosts_pending`이고, 세션의 공개 모델 호출은 egress proxy가 20초까지 붙들었다가 그때까지 목록이 서지 않으면 실패한다. 남는 것은 셋이다. 하나는 proxy가 그 주소를 받기 전에 시작한 요청이다. 그 요청의 연결은 주인 없는 주소를 기다리다가 proxy가 주소를 받는 순간 proxy에 닿는다(연결 한도 약 3초 안, 전부터 있던 경쟁이다). 다른 하나는 다른 API replica가 새로 받은 주소로, 그 replica의 알림(250ms마다 본다)이 닿은 뒤부터 막힌다. 마지막은 그 이름이 일부 proxy만 답하는 커스텀 배포에서 답에서 빠진 proxy가 새로 받은 주소로, 그 proxy의 알림이 닿은 뒤부터 막힌다(Compose와 chart의 이름은 모든 proxy를 답한다).
- **멈춘 컴포넌트의 주소를 주소를 알리지 않는 컨테이너가 곧바로 물려받으면, 멈춘 프로세스의 알림이 최대 45초 동안 그 컨테이너를 대신해 내부 네트워크 연결이 열렸다. 멈춘 프로세스가 멈췄다고 알리게 해 이 시간을 없앤다**(JeongJaeSoon/werft#2487). `v0.6.2`가 영향을 받는다. API, egress proxy, scheduler, reconciler, Slack은 SIGTERM을 받으면(`docker stop`, `docker compose`로 내리거나 다시 만들 때, Kubernetes의 rolling 교체) 프로세스가 끝나기 전에 멈춤을 알린다. 가는 중인 알림이 있으면 그것이 끝난 뒤에 보내고, 유예 시간 안에 보내지 못하면 알리지 못한 것이다. 그 프로세스의 주소는 전처럼 마지막 알림부터 5분 동안 막고, 그 알림은 그 순간부터 그 주소로 답하는 다른 프로세스를 대신하지 않는다. 멈춤 알림은 그 프로세스의 행에 표시만 남긴다(알림이 한 번도 닿지 않은 프로세스는 남길 행이 없어 아무것도 쓰지 않는다). 마지막 알림의 주소와 시각은 그대로여서 이 칸을 읽지 않는 앞선 api replica가 세는 45초도 늘지 않고, 표시는 뒤늦게 쓰인 알림으로 되돌려지지 않는다. 멈춤을 알리지 못하고 끝난 프로세스(SIGKILL, OOM, `docker kill`, `docker rm -f`)는 전처럼 최대 45초 동안 그 주소를 대신할 수 있다. migration `0411_installation_component_stopped`가 `installation_component_addresses`에 null을 받는 칸 `stopped_at` 하나를 더한다(expand). 되돌려도 된다. 앞선 이미지는 이 칸을 읽지도 쓰지도 않는다.
- **Compose 배포에서 API가 붙는 postgres를 다른 네트워크에 더 붙여도, 그 postgres가 그 네트워크에서 받은 주소는 내부 네트워크 MCP 서버·모델 연결의 등록·discover와 control-host 직접 전송, 사설 표시 grant에서 거절된다**(JeongJaeSoon/werft#2488). 전에는 postgres가 자기 주소를 알리지 않아, 그 주소(예: `http://10.244.46.5:5432/mcp`)를 사설 MCP 서버로 등록·discover할 수 있었고 control-host가 그 주소로 요청을 보냈다. v0.6.2의 안내는 그 주소를 `EGRESS_PRIVATE_DENY_HOSTS`에 손으로 더하라고 했다. 이제 `DATABASE_URL`의 URL 자리 host나 드라이버가 붙는 host가 설치 자신의 컴포넌트 이름이면(Compose의 `postgres`) API가 목록을 만들 때마다 드라이버로 붙은 PostgreSQL 서버(pooler를 거치면 그 뒤의 서버)에 그 서버의 interface 주소를 물어 모두 막으므로, 이 배치에서 그 서버의 주소는 손으로 더할 것이 없다. 이미 그런 주소로 등록된 서버가 있으면 지운다.
  - 두 host가 모두 컴포넌트 이름이 아니면(차트, 외부·관리형 DB, 두 host를 다 IP로 적은 `DATABASE_URL`) 묻지 않는다. 거기서 DB 서버나 그 앞의 pooler가 가진 다른 주소는 지금처럼 `EGRESS_PRIVATE_DENY_HOSTS`에 더한다. URL 자리의 host와 드라이버가 붙는 host가 서로 다른 서버를 가리키면 드라이버가 붙는 서버에만 물으므로, 다른 서버의 주소도 손으로 더한다. 드라이버가 pooler에 붙으면 pooler의 주소는 이 질문으로 모이지 않으므로 손으로 더한다.
  - conversation runtime과 짧게 도는 job을 다른 네트워크에 더 붙였다면 그 주소는 지금처럼 손으로 더한다.
  - 손으로 더한 항목은 요청을 받는 모든 api replica가 그 값으로 다시 뜬 뒤부터 막힌다(api는 이 값을 시작할 때 읽는다. Compose는 api 컨테이너를 다시 만든다). 새로 생길 주소를 막으려면 그 뒤에 네트워크를 붙이거나 주소를 연다.
- **넓은 판독(권한 모드 default·acceptEdits)이 here-string(`<<<x`) 뒤의 낱말을 명령·하위 명령·옵션으로 읽지 못하고, `&>` 뒤의 명령을 셸에 따라 달리 읽어, `git <<<x -c core.pager=sh log`, `egrep <<<x -r x`, `env <<<x -S'sudo ls'`, `$'run0'<<<x ls`, `ls &>/dev/null sudo ls` 같은 줄이 사람에게 묻지 않고 실행될 수 있었다**(JeongJaeSoon/werft#2461). `v0.6.0`, `v0.6.1`, `v0.6.2`가 영향을 받는다. 이제 판독은 전의 읽기에 더해, here-string을 그 낱말째(앞에 붙인 fd `3<<<`·`{fd}<<<`까지) 뺀 줄도 읽는다. 따옴표 안의 스크립트(`sh -c 'git<<<x …'`)에서도 그렇게 읽는다. 그래서 이름에 붙여 쓰든(`git<<<x`) 띄어 쓰든 here-string 뒤의 낱말을 here-string이 없는 줄처럼 읽는다. 다음 경우에는 다음 낱말이 어디서 시작하는지 확실하지 않으므로 사람에게 보낸다(`grep x <<< "$v"`도 이제 사람에게 간다).
  - here-string의 낱말이 없거나, 따옴표·`$`·역슬래시·백틱·공백과 탭 밖의 빈칸이 들었거나, `#`로 시작하거나, 확장 글롭(`@(x)`)이다.
  - 같은 줄에 `<<<`가 아닌 `<<`(구분자가 무엇이든 heredoc으로 본다), `${`, 따옴표나 역슬래시로 쪼갠 `<<<`(`'git<'"<<"'x'`), `case` 낱말(따옴표 안이라도), 공백·탭·줄바꿈 밖의 빈칸, 주석이 있다.
  - here-string 앞에 붙은 숫자가 리다이렉트의 대상이다(`2>&1<<<x`, `>& 1<<<x`).
  - `$'…'`에 이스케이프가 있거나, 따옴표가 닫히지 않거나, 다시 읽으면 또 바뀐다(`$$'x'`).
- `&>`는 bash·zsh에서는 리다이렉트지만 sh에서는 `&`에서 명령이 끝나고 대상 뒤 낱말이 따로 실행된다(JeongJaeSoon/werft#2461). 그래서 `&>`(앞에 숫자가 붙은 `1&>`도) 뒤에 git·gh·grep이나 권한 상승 이름(`sudo`, `sudoedit`, `doas`, `su`, `pkexec`, `runuser`, `run0`)이 글자로 보이면 사람에게 보낸다. 대상이 평문이면 그 명령 끝까지 본다. 대상이 비었거나, 따옴표·`$`·역슬래시·백틱이 들었거나, `(`가 이어지거나, 그 명령에 따옴표·`$`·역슬래시·백틱이 있으면(`env "A=;ls"`) 줄 끝까지 본다. 짧은 옵션 묶음에 붙은 이름(`env -Ssudo`, `env -iSsudo`, `env -S'sudo ls'`)도 본다. 대상이 따옴표 낱말(`&>"a;b"`)이면 그 리다이렉트를 뺀 줄도 읽는다. `>&"a;b"`도 같이 읽는다. `$`·백틱·역슬래시가 들고, 따옴표 안이나 역슬래시 뒤에 빈칸이나 `;`·`|`·`&`·`(`·`)`·`<`·`>`가 든 대상(`&>"$v;b"`, `&>a\;b`)은 사람에게 보낸다. `ls &>/dev/null`, `bun run build &> notes/build.log` 같은 줄은 전처럼 통과한다. 이 읽기들은 전의 읽기에 더해지므로 덜 막는 쪽으로는 바뀌지 않는다. 좁은 판독(auto)은 바뀌지 않았다. 따로 할 일은 없다.

### 운영자가 할 일


- 첫 목록 전과 egress proxy가 답하지 않는 동안에는 공개 대상의 등록·discover도 503 `installation_hosts_pending`이다(JeongJaeSoon/werft#2505). 올리거나 다시 띄운 직후의 짧은 503을 장애로 읽지 않는다. 오래 이어지면 API 로그의 `installation_hosts_pending` 경고와 egress proxy 상태를 본다.
- 내부 DNS를 쓰는 배치는 API와 egress proxy가 같은 resolver를 쓰게 한다. 둘이 다른 답을 받으면 공개 grant의 deny는 API 판정에만 기댄다.
- **GitHub 스킬 저장소를 바꾸는 네 요청(지금 확인, ref 바꾸기, 스킬 켜기·끄기, 업데이트 알림 확인)이 화면이 읽은 저장소 세대를 `If-Match`로 보내고, 그사이 저장소가 제거·다시 등록되거나 ref가 바뀌었으면 서버가 거절한다**(JeongJaeSoon/werft#2506). migration은 없고 올릴 때 할 일도 없다. 되돌려도 된다. 되돌리면 전처럼 세대를 보지 않고 받는다.
  - 저장소 응답에 `generation`이 더해진다. 다른 세대를 보낸 요청은 412 `VERSION_MISMATCH`를 받고(`details.reason_code`는 `repository_changed`, `details.current_generation`은 지금 세대) 아무것도 바꾸지 않는다. 바뀔 것이 없는 요청(이미 켠 스킬 켜기, 지금과 같은 ref)도 같다. 세대로 읽을 수 없는 값과 0은 400이다.
  - `If-Match` 없이 온 요청은 이번 릴리스에서는 전처럼 받고, api가 operation 이름을 붙여 "A skill repository write came without If-Match" 로그를 남긴다. 뒤 릴리스에서 이 헤더를 필수로 바꾼다. 이 네 요청은 콘솔에 로그인한 세션(쿠키)으로만 받고, API 키로 부르면 403 `web_session_required`다. 그래서 API 키를 쓰는 스크립트에는 할 일이 없다. 쿠키 세션으로 이 요청을 보내는 클라이언트(`@werft-ai/client`를 쿠키 세션으로 쓰는 것 포함)는 저장소를 읽은 응답의 `generation`을 `If-Match`로 보내도록 바꾼다.
  - 세대는 저장소의 등록·되살리기, 제거, ref 바꾸기에서만 오른다. 두 사람이 같은 저장소의 스킬을 동시에 켜고 끄는 것은 이 검사로 막지 않는다.
  - 앞선 이미지의 api replica는 이 헤더를 무시하므로, 모든 replica를 올리기 전까지 그 replica가 받은 요청은 세대를 보지 않고 처리된다. 올리기 전에 열어 둔 웹 콘솔 탭은 세대를 보내지 않고, 새로 고친 뒤부터 보낸다.
- **워크스페이스 설정의 스킬 라이브러리에 "저장소" 탭이 생겨, 오너와 관리자가 웹 콘솔에서 공개 GitHub 저장소를 스킬 저장소로 추가·제거하고 그 안의 스킬을 하나씩 켜고 끌 수 있다**(JeongJaeSoon/werft#2496). 전에는 API로만 할 수 있었다. 저장소 화면은 그 저장소의 스킬이 지정된 에이전트 수와 끝나지 않은 세션 수, 자동 검사를 통과해 반영된 업데이트의 알림과 "확인함"을 보인다. 라이브러리의 저장소 스킬 화면은 동기화와 워크스페이스 지정 대신 저장소 화면으로 가는 링크를 보이고, 그 버전에는 승인 단추가 없다. 화면만 더하며 API, 설정 값, migration은 바뀌지 않는다. 구성원에게는 탭이 보이지 않는다.
  - 할 일: 저장소를 추가하려면 워크스페이스의 작성자 역할 GitHub App이 계정이나 조직 한 곳에 설치돼 있어야 한다. 설치된 곳이 없으면 추가가 그 이유와 함께 거절된다. 추가하려는 저장소에 설치할 필요는 없다.
- **egress proxy를 api보다 먼저 올리거나 api와 함께 올린다**(JeongJaeSoon/werft#2487). 새 api는 자기 주소를 답하지 못하는 egress proxy(`v0.6.2`까지의 이미지)가 하나라도 남아 있는 동안, 내부 네트워크(사설)로 등록한 모델 연결과 MCP 서버의 등록·discover와 사설 표시를 단 grant를 위 보안 항목에 적은 503으로 거절한다. `v0.6.2`의 egress proxy와 이 판의 api를 섞은 조합이 그렇고, `v0.6.2`끼리는 열리던 조합이다. 사설 표시를 읽는다고 알리지 않은 더 앞선 egress proxy는 표시 없는 grant를 받는데, 그 grant는 이 목록을 읽지 않으므로 운영자가 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`에 적은 대상에는 전처럼 나간다. 공개 연결도 돌지 않는다. 그동안 목록이 서지 않으므로 공개 모델 호출이 모두 실패하고, 모델 목록 읽기와 공개 워크스페이스 MCP 요청, 공개 대상의 등록·discover도 503 `installation_hosts_pending`이다(JeongJaeSoon/werft#2510의 깨지는 업그레이드 안내). 새 egress proxy와 앞선 api의 조합은 전과 같이 돈다.
  - Compose 파일과 chart를 이미지와 함께 통째로 적용한다. Compose는 api에 `INSTALLATION_PROXY_ADDRESSES_URL`(`http://egress-proxy:3129`)을 넘기고, chart는 같은 값(headless Service `<fullname>-proxy-pods`의 3129)을 넘기며 egress proxy의 NetworkPolicy가 API Pod를 3129에만 들인다. 이 값이 없으면 api는 뜨되 내부 네트워크 연결을 열지 않고, 설치 주소 목록이 서지 않아 공개 모델 호출과 모델 목록 읽기, 공개 워크스페이스 MCP 요청, 공개 대상의 등록·discover도 실패한다(JeongJaeSoon/werft#2510). Compose나 chart 밖에서 api를 띄우는 설치는 이 값도 준다.
- **api가 egress proxy를 찾는 이름(`INSTALLATION_PROXY_ADDRESSES_URL`)이 모든 proxy 프로세스의 주소로 답하는 설치(Compose와 chart)에서는, 실행 중인 egress proxy에 네트워크를 붙이기 전에 그 주소를 `EGRESS_PRIVATE_DENY_HOSTS`에 더하지 않아도 된다**(JeongJaeSoon/werft#2487). 그런 설치에서는 `v0.6.2` 릴리스 본문의 그 안내가 이 판부터 필요 없다. 일부 proxy만 답하는 설치는 DNS를 고치기 전까지 붙일 고정 주소를 전처럼 미리 더하고, 요청을 받는 모든 api replica가 그 값으로 다시 뜬 뒤에 붙인다(Compose는 api 컨테이너를 다시 만든다). api에 네트워크를 붙이는 경우에도 그 api 자신은 새 주소를 바로 막는다. api replica가 여럿이면 다른 replica는 그 주소의 알림이 닿은 뒤(보통 1초 안)부터 막는다.
- **멈춘 구성요소의 주소를 물려받을 컨테이너를 직접 띄울 때, 구성요소를 `docker stop`이나 `docker compose`로 내렸다면 45초를 기다리지 않아도 된다**(JeongJaeSoon/werft#2487). 멈춤 알림을 보냈으나 닿았는지 확인하지 못한 구성요소는 로그에 `Stop not reported`를 남기고, 그때는 전처럼 45초일 수 있다. 강제로 끝냈거나(`docker kill`, `docker rm -f`) 죽은 구성요소라면 전처럼 45초가 지난 뒤 띄우거나 그 주소를 `EGRESS_PRIVATE_DENY_HOSTS`에 더한다(더한 항목은 요청을 받는 모든 api replica가 그 값으로 다시 뜬 뒤부터 막히므로, 그 뒤에 띄운다). 45초는 옛 알림이 새 프로세스를 대신할 수 있는 시간일 뿐이다. 마지막 알림부터 5분이 지나면 그 알림으로는 그 주소를 더 막지 않으므로, 그 주소에 Werft 구성요소가 아닌 내부 서비스를 띄워 계속 막아야 하면 기다리는 대신 `EGRESS_PRIVATE_DENY_HOSTS`에 더한다.
- **동작 변경: api가 이름으로 알림을 기다리는 구성요소(Compose는 api, egress proxy, scheduler, reconciler, Slack 모두, chart는 api와 egress proxy)를 재시작하거나 다시 만들면, 새 프로세스의 첫 알림이 닿을 때까지 내부 네트워크 연결이 503일 수 있다**(JeongJaeSoon/werft#2487). 보통 1초 안이다. egress proxy의 알림이 닿지 못하면(그때 api가 내려가 있는 경우 등) 처음 1분은 250ms·500ms·1초 간격으로 다시 보내므로 그만큼 길어진다. api 자신의 주소는 알림 없이도 그 api가 안다. 전에는 새 프로세스가 같은 주소로 뜨면 멈춘 프로세스의 마지막 알림이 그로부터 45초까지 그 자리를 메워 이 구간이 없었다. 그동안 공개 대상의 등록·discover와 저장된 공개 연결로 가는 요청도 503 `installation_hosts_pending`이고, 세션의 공개 모델 호출은 egress proxy가 붙들었다가 목록이 서면 보낸다(JeongJaeSoon/werft#2510).
- **동작 변경: egress proxy가 api의 질문에 답하지 못하면 내부 네트워크 연결이 그 요청부터 바로 503이다**(JeongJaeSoon/werft#2487). 전에는 멈춘 egress proxy의 이름이 계속 답하는 동안에는 마지막 알림부터 45초가 지나야 닫혔다. api는 proxy에 물을 때마다 proxy 이름이 답한 주소마다 요청을 하나씩 함께 보내고 2초까지 기다린다. 등록·discover 한 번에 목록을 여러 번 읽을 수 있고, 기다림은 그만큼 길어진다. 격리 스택에서 egress proxy를 멈춰 세웠을 때(`docker pause`) 사설 discover는 약 4초 뒤 503이었다. 이 측정 뒤 공개 discover도 목록이 없으면 거절되도록 바뀌어(JeongJaeSoon/werft#2505), proxy가 답하지 않는 동안 503 `installation_hosts_pending`이다.
- **migration `0410`이 DB 서버의 interface 주소를 읽는 함수 `installation_database_network_files()`를 만든다**(JeongJaeSoon/werft#2488). 표를 바꾸거나 잠그지 않는다. Compose의 기본 구성(superuser로 migrate)에서는 올릴 때 할 일이 없다. 늘 떠 있는 컨테이너도 DB 연결도 늘지 않는다.
  - 함수는 인자 없이 DB 서버의 `/proc/net/fib_trie`와 `/proc/net/if_inet6`만 읽고, 함수 주인(migration을 돌린 role)의 권한으로 돈다. `PUBLIC`은 실행할 수 없다.
  - API가 DB 서버의 주소를 읽는 설치(JeongJaeSoon/werft#2510 항목의 조건)에서 서버 파일을 읽을 권한이 없는 role(superuser가 아니고 `pg_read_server_files`와 `pg_catalog.pg_read_file`의 실행 권한을 둘 다 갖지는 않은 role)로 migrate한 설치에서는 함수가 거절되고, 그동안 설치 주소 목록이 서지 않아 내부 네트워크 MCP 서버·모델 연결이 닫힌다. 새 등록과 discover는 503 `installation_hosts_unavailable`이고 답의 문구가 까닭을 알린다. 이미 등록된 것으로는 요청을 보내지 않는다(사설 표시를 읽지 않는 옛 egress proxy에는 전과 같이 운영자 private 목록의 host만 그 proxy의 목록대로 나간다). 공개 대상도 함께 닫힌다(JeongJaeSoon/werft#2505, JeongJaeSoon/werft#2510). 공개 대상의 새 등록·discover, 저장된 공개 워크스페이스 MCP 서버로 가는 요청, 저장된 공개 모델 연결의 모델 목록 읽기는 503 `installation_hosts_pending`이고, 세션의 공개 모델 호출은 egress proxy가 20초까지 붙들었다가 그때까지 목록이 서지 않으면 실패한다. 둘 중 하나로 푼다. migrate role에 그 두 권한을 주거나(DB 서버의 파일을 읽게 하는 넓은 권한이다. 확인 SQL과 GRANT 두 줄은 JeongJaeSoon/werft#2510 항목에 있다), DBA가 한 번 함수의 주인을 superuser로 바꾼다(https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/database/#db-서버의-주소를-읽는-함수).
  - API가 DB 서버의 주소를 읽고 함수 주인과 다른 role로 DB에 붙는 설치는 그 role에 이 함수의 `EXECUTE`를 준다. Werft의 Compose는 migrate와 API가 같은 role을 쓰므로 따로 줄 권한이 없다.
  - 새 API가 migration 전의 DB에 붙어 있는 동안에는 함수가 아직 없어 내부 네트워크 대상과 공개 대상이 같은 식으로 닫힌다. migrate가 API가 붙는 DB의 `public` schema에 함수를 만들고, 함수 주인이 서버 파일을 읽을 수 있고, API가 다른 role로 붙으면 그 role이 함수의 `EXECUTE`를 가진 뒤에 풀린다. 앞선 API는 이 함수를 부르지 않으므로 migration을 적용한 DB에 앞선 이미지를 그대로 돌려도 되고, 되돌릴 때 함수는 남겨 둬도 된다.
- **열린 작업 스레드에서 한 턴으로 묶인 답글을 Slack에서 지우면, 이제 그 턴 자신의 글을 지운 것처럼 세션이 멈추고 턴의 글이 가려진다**(JeongJaeSoon/werft#2474). 전에는 묶음 턴의 출처에 대표 글만 적혀, 함께 묶인 다른 글을 지워도 세션이 계속 돌고 턴의 글이 그대로 보였다. 스레드 첫 글이 지워진 작업에서 남의 지시 답글이 대표인 묶음이 inbox 행을 끝없이 미루던 결함(JeongJaeSoon/werft#2453부터)도 고친다. 묶음은 대화 스위치(rollout)가 `on`인 에이전트에서만 돈다.
  - 할 일: rollout을 `on`으로 켠 에이전트가 있으면, 올리기 전에 쓴 묶음 턴은 고침 전 동작으로 남는다는 것을 안다. 그 턴에 대표 글과 함께 묶인 다른 글을 지워도 세션이 멈추지 않고 글이 가려지지 않으므로(대표 글을 지우면 전처럼 멈추고 가려진다), 그런 세션을 멈춰야 하면 직접 멈춘다. 옛 행을 채우는 migration은 없다.
  - rollout이 `off`나 `shadow`인 에이전트만 있는 설치는 할 일이 없다.
- **대화 턴 permit에 칸 `unknown_price_too`를 더하는 migration(`0408_conversation_turn_unknown_price_too`)이 들어간다**(JeongJaeSoon/werft#2465). 기본값 없는 nullable 칸 하나라 표를 다시 쓰지 않고, 다시 돌려도 된다. 옛 판은 이 칸을 읽지도 쓰지도 않는다. 섞여 도는 동안 옛 API가 거절한 턴은 한 이유 안내를 낸다. 단, 새 API가 두 이유로 거절한 턴의 다음 호출을 옛 API가 다시 거절하면 그 턴은 두 이유 안내로 남을 수 있다. 따로 할 일은 없다.
- **`@werft-ai/client`를 `validate: "strict"`로 쓰는 앱은 서버를 올릴 때 클라이언트도 함께 올린다**(JeongJaeSoon/werft#2465). 서버가 응답에 새 칸을 더하면, 그 응답의 검사기가 모르는 칸을 받지 않는 경우 strict 검사는 `CLIENT_CONTRACT_MISMATCH`로 실패한다. `warn`·`off`와 `@werft-ai/sdk`는 실패하지 않는다.
- **요청한 사람의 이번 달 예산 한도에 걸린 Slack 안내는 이제 "다음 달 1일(UTC)에 풀린다"만 적는다**(JeongJaeSoon/werft#2465). 사람별 예산 한도를 올리는 화면이나 API가 아직 없어서, "워크스페이스 관리자가 한도를 올리면 풀린다"는 문장을 뺐다. 단가 미상 상한과 함께 걸린 안내도 같다. 에이전트 팀 한도의 안내는 그대로 관리자가 팀 한도를 올리면 풀린다고 적는다. 사용자에게 관리자에게 한도를 올려 달라고 하라고 안내해 왔다면, 사람별 한도에는 그 안내를 거둔다.
- **worker가 에이전트당 워크스페이스 MCP 서버 8개보다 많은 세션을 받는다고 알리고(`workspace_mcp_wide`), control-host는 claim에 워크스페이스 서버가 8개보다 많이 드는 세션을 그렇게 알린 worker에게만 claim시킨다**(JeongJaeSoon/werft#2468). 사용자에게 보이는 동작은 아직 바뀌지 않는다. 에이전트에 켤 수 있는 서버는 여전히 8개까지다. 다음 릴리스가 이 상한을 없애려면 모든 control-host와 worker가 이 릴리스 이상이어야 한다. migration은 없고 올릴 때 할 일도 없다. 되돌려도 된다.
- **동작 변경: 엔진 프롬프트에 옛 플랫폼 문단을 넣던 worker 이미지가 찍은 체크포인트 가운데, 앞선 판의 worker가 그 문단의 digest를 계산해 되살리던 것은 이제 되살아나지 않고, 그 세션은 `recovery_required`가 된다**(JeongJaeSoon/werft#2489). 저장소 없이 시작한 세션에 옛 `out/` 안내문을 넣던 이미지가 찍은 체크포인트도 같다. 같은 이미지가 찍었더라도 앞선 판에서 이미 되살아나지 않던 체크포인트(예: SDK·CLI가 다른 `v0.1.1` 태그 이미지의 것)는 이 판에서도 그대로다. 그런 이미지는 `v0.1.1` 이하 태그와, 그 문단을 뺀 변경(JeongJaeSoon/werft#1401) 전에 게시된 `main-<sha>` 이미지다. 대상은 세션을 만든 날이 아니라, 지금 복원 포인터를 그런 이미지가 찍었는지로 정해진다. 그런 이미지는 모두 `v0.4.0`보다 앞서므로 대개 `v0.4.0` 이전에 만든 세션이지만, 그 뒤에도 그런 이미지로 돌린 세션이라면 같다. 이 판의 worker는 그 문구로 찍은 digest를 더 계산하지 않는다. 그래서 복원은 `INCOMPATIBLE_CHECKPOINT`로 거절되고, 세션은 첫 실패에서 운영자를 기다린다(일시 정지에서 다시 시작하던 세션도 같다). `start_fresh`로 체크포인트 없이 이어 가거나 닫는다. 그 뒤 이 판의 worker가 찍은 체크포인트는 평소처럼 되살아난다. migration은 없다.
  - 앞선 판의 worker가 claim하더라도, 그 이미지가 체크포인트의 profile digest를 계산해 낼 때만 되살아난다(SDK·CLI와 digest scheme이 맞는 것만으로는 모자란다). 스케줄러가 맞는 이미지를 찾지 못하면 worker를 띄우기 전에 `recovery_required`로 보낸다. 그래서 worker를 모두 올리기 전에도, 맞는 이미지로 이 판이 골라지는 세션은 이렇게 된다. `v0.1.1` 태그 이미지가 찍은 체크포인트는 SDK·CLI가 지금 판과 달라 이 변경 전에도 지금 worker로는 되살아나지 않았다.
  - 이 판의 이미지를 대상으로 `scripts/verify-restore.sh --image`를 돌리면, 현재 복원 포인터가 그런 체크포인트인 세션은 복원 계획 검사에서 실패로 나온다(같은 엔진 빌드라면 profile digest가 다르다고 나온다). 올리기 전에 이 확인을 돌린다면 그 행은 위 동작대로 읽는다.
- **`v0.3.0` 이하에서 이 판으로 바로 올리는 업그레이드는 지원하지 않는다. `v0.4.0` 이상을 거쳐 올린다**(JeongJaeSoon/werft#2489). 이 판에서는 시작 때 정리가 없어졌으므로(JeongJaeSoon/werft#2497) `v0.6.0`보다 앞선 release에서는 실제로 `v0.6.0`부터 `v0.6.2`까지의 release를 거쳐 올린다(같은 절의 API 시작 때 정리 항목). 이 판의 control-host는 worker 한도를 고정하기 전의 host(`v0.3.0` 이하)가 만든 worker 컨테이너와 Pod를 더 자기 것으로 읽지 않고 stale로 보아 새로 만든다.
- **API가 시작할 때마다 돌던 1회성 정리 넷이 없어진다. 올리기 전에 `v0.6.0`부터 `v0.6.2`까지의 release에서 정리가 끝났는지 확인한다**(JeongJaeSoon/werft#2497). 없어진 것은 카탈로그 서버를 적은 에이전트 초안 옮기기(`v0.4.0`부터), release 없는 열린 세션 닫기(`v0.4.0`부터), migration `0345` 전에 받은 웹 입력에 턴 줄 주기(`v0.5.0`부터), 앞선 release가 사람에게 쓴 모델 안내 줄 정리(`v0.6.0`부터)다. 정리는 기동할 때 한 번 돌고, 실패한 줄은 다음 기동으로 넘기고 보내는 중인 줄은 slack 역할이 lease 만료를 처리할 때까지 건너뛰므로, api를 한 번 띄운 것만으로 끝났다고 볼 수 없다. Compose 업그레이드 문서의 "시작 때 정리를 지운 릴리스" 절을 따른다. `v0.6.0`보다 앞선 release면 먼저 `v0.6.0`부터 `v0.6.2`까지의 release로 올린다. 모든 control-host 역할이 그 release로 도는지 확인한 뒤 api를 다시 띄운다. 그 절의 SQL로 남은 줄 네 가지의 수가 모두 0인지 본 뒤 올린다. 정리가 카드를 읽지 못한 초안(로그의 `unreadable`)만 `catalog_drafts`에 남았으면 그대로 올려도 된다. 그런 초안은 콘솔에서 저장해도 서버가 빠지지 않는다. 올린 뒤 업그레이드 문서의 API 절차로 읽히면 고치고, 읽히지 않으면 남는다. migration은 없고 표도 그대로다.
  - 남은 줄이 있어도 이 판은 뜬다. 다만 더 정리되지 않는다. 초안은 카탈로그 서버를 적은 채, release 없는 세션은 열린 채 남는다. 사람에게 쓴 모델 안내 중 보내지 않은 줄(`pending`)은 보내지 않은 채 남는다. 턴 줄이 없는 웹 입력은 자기 본문 사본으로 읽힌다.
  - 정리 없이 올렸어도 데이터 손실은 없다. 할 수 있는 정리는 둘이다(JeongJaeSoon/werft#2501). `v0.6.2`로 되돌려 api나 다른 역할을 띄우지 않는다. release 없는 열린 세션은 `admin close-session`으로 닫고(`status` 이벤트의 `actor.by`가 `operator_cli`), 카탈로그 서버를 적은 초안은 API로 `capabilities.mcp`만 `null`로 바꿔 `activate: false`로 저장한다. 남겨 두면 콘솔에서 그 초안을 이어 카드를 저장하거나 연결만 저장할 때 422 `UNSUPPORTED_CAPABILITY`로 거절된다. 대상을 찾는 SQL과 명령은 업그레이드 문서의 그 절에 있다.
  - 확인: 할 수 있는 둘(`agentless_sessions`, `catalog_drafts`)은 0이 되고, 나머지 둘(`web_inputs_without_turn`, `model_notices_to_people`)은 남아도 해가 없다. 닫는 중이거나 닫기가 거절된 세션은 `agentless_sessions`에, 삭제한 에이전트의 초안과 그 절차로 고치지 못한 초안은 `catalog_drafts`에 남는다.
  - 로그 `Drafts naming a retired catalog MCP server reconciled`, `Sessions without an agent release closed`, `Web inputs given their turn rows`, `Model notices taken off people's direct messages`와 그 경고는 더 남지 않는다.
- **퇴역한 Slack 고지 route `POST /v1/agents/{id}/slack/notice/approve`와 `POST /v1/agents/{id}/slack/notice/revoke`가 없어져, 콘솔 세션의 요청은 410 대신 404 `NOT_FOUND`를 받는다**(JeongJaeSoon/werft#2497). `/v1` 공통 검사(로그인 없으면 401, CSRF 실패 403, 본문을 읽는 동안의 408·413)는 전처럼 먼저 답한다. 403 `web_session_required`를 받던 API 키도 이제 404를 받는다. 콘솔은 이 route를 부르지 않는다. 이 route를 부르던 스크립트가 있으면 지운다. `docs/openapi.json`과 생성된 클라이언트 타입에서도 빠진다. 저장된 승인 행(`slack_notice_approvals`)은 그대로 두고 읽지 않는다.
- **동작 변경: 설치 카탈로그 MCP 서버를 넣고 찍은 체크포인트는 이제 되살아나지 않고, 그 세션은 `recovery_required`가 된다**(JeongJaeSoon/werft#2490). migration `0304_retire_catalog_mcp`가 카탈로그를 지우기 전(`v0.4.0` 이전)에 그 서버를 claim한 세션이 대상이다. 지금까지는 claim이 그 서버를 넣은 옛 설정을 복원 후보로 함께 건넸지만, 이 판의 control-host는 더 건네지 않는다. 그래서 복원은 `INCOMPATIBLE_CHECKPOINT`로 거절되고, 세션은 첫 실패에서 운영자를 기다린다(일시 정지에서 다시 시작하던 세션도 같다). `start_fresh`로 체크포인트 없이 이어 가거나 닫는다. 이 판의 control-host가 내준 claim부터 이렇게 된다. control-host replica가 섞여 있으면 claim을 내준 replica의 판이 정하고, 옛 replica가 이미 내준 claim으로는 아직 되살아날 수 있다. 일시 정지에서 다시 시작하던 세션의 resume 영수증에는 `CHECKPOINT_UNAVAILABLE`이 남는다. migration은 없고 표도 그대로 둔다.
  - 세션이 그 서버 없이 도는 것, 처음 claim할 때 세션에 남는 "건너뜀" 한 줄, 그 서버로 가는 호출의 거절(`CREDENTIAL_UNBOUND`와 `catalog_moved` 영수증)은 그대로다.
  - API 로그의 `claim.retired_catalog_restore_dropped` 경고는 더 남지 않는다.
- **복구 결정을 기다리는(`recovery_required`) Slack 작업 세션도 이제 닫기 규칙을 받는다**(JeongJaeSoon/werft#2438). 마지막 활동 뒤 14일 동안 복구 결정이 없거나(결과를 알 수 없는 turn은 기록된 끝난 시각부터 센다. worker가 적지 못하고 사라졌으면 실행이 멈춘 것을 확인한 때다), 작업의 PR 닫기 규칙대로 PR이 병합되거나 열린 PR 없이 닫히면, Werft가 시스템으로 `abandon`을 기록하고 세션을 닫는다. 결과를 알 수 없는 turn은 `outcome_unknown`으로 남고, Werft는 이어 가기를 고르지 않는다. 올린 뒤 처음 도는 reconciler pass들이 이미 14일이 지난 그런 작업을 pass마다 50개까지 닫는다. 이어 가야 할 작업이 있으면 올리기 전에 웹이나 API에서 복구 결정을 한다. 결정 뒤에는 그 상태의 평소 닫기 규칙을 따르므로, 오래 조용했던 작업은 결정한 뒤에도 곧 닫힐 수 있다. 닫힌 세션은 되돌릴 수 없고, Slack에서 에이전트를 다시 멘션하면 새 작업으로 이어 갈 수 있다.
  - 이렇게 닫힌 세션의 작업 공간은, 닫을 때 남아 있었다면 닫은 때부터 14일 남는다(migration `0409`가 `sessions.workspace_retained_until`을 더한다. 행은 다시 쓰지 않는다). 세션 상세의 `workspace_retained_until`과 웹 콘솔에서 끝을 보고, 그 사이 운영자가 파일을 꺼낼 수 있다(https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/storage/#닫힌-세션의-workspace에서-파일-꺼내기).
  - 앞선 이미지의 scheduler는 이 값을 읽지 않고 바로 회수한다. control-host를 바꾸기 바로 앞에서 앞선 scheduler를 멈추고(Compose는 `docker compose stop scheduler`, Kubernetes는 제어 영역 `helm upgrade` 바로 앞에서 scheduler를 0으로 scale하고 scheduler Pod가 모두 없어진 것을 본 뒤 올린다), 앞선 이미지로 되돌리기 전에는 필요한 파일을 먼저 꺼낸다(https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#복구-결정-없이-닫힌-작업의-작업-공간을-보관하는-릴리스).
- **멈춘(stopped) 작업의 Slack 스레드에서 그 세션을 제어할 수 있는 사람이 에이전트를 멘션하면 세션이 다시 시작되고, 멈추거나 일시 정지한 작업의 스레드에 쓴 글에는 안내를 남긴다**(JeongJaeSoon/werft#2472). migration은 없고 올릴 때 할 일도 없다. 되돌려도 된다. 되돌리면 전처럼 쓴 사람에게만 일반 실패 문구가 간다.
  - Slack에서 다시 시작하지 못하게 하려면 그 채널의 상한에서 세션 제어를 뺀다. 그런 채널에서 멘션하면 멘션한 사람에게만 안내가 보인다(멘션 없는 답글의 안내는 스레드에 남는다).
  - 일시 정지한 세션은 멘션으로 풀리지 않는다. 안내가 까닭과 푸는 곳을 알려 준다.
  - 스레드에 남기는 안내를 실제로 올리는지는 스레드의 보고 설정을 따른다. 음소거했거나 보고를 끈 스레드에는 올리지 않는다(멘션한 사람에게만 보이는 안내는 해당 없다).
  - 채널에 긴급 정지가 걸려 있는 동안에는 이 안내를 남기지 않고 멘션으로 다시 시작하지도 않는다. 채널을 다시 켠 뒤에 온 글에는 평소처럼 안내를 남긴다.
  - 멈춘 동안 채널 스레드에 멘션 없이 쓴 답글은, 안내를 남긴 답글부터 Slack에서 다시 읽어(스레드의 글 50개까지) 조건에 맞는 것을 그 뒤 사람이 그 스레드에 쓴 글의 첫 턴에 참고로 붙인다. 글마다 글쓴이와 쓴 시각을 붙인다. 멈춘 동안에는 따로 보관하지 않고, 턴에 붙은 글은 그 턴의 글로 남는다(나중에 Slack에서 지우면 다른 Slack 출처처럼 가려지고, 작업이 열려 있으면 세션이 멈춘다). 웹·API의 턴이나 봇의 턴이 먼저 들어가면 붙지 않는다.
  - slack role의 앞선 replica가 남아 있는 동안 그 replica가 받은 글은 전처럼 처리된다(안내도 다시 시작도 없다).
- **대화 rollout이 `on`인 에이전트의 DM 턴도 새 작업을 연다**(JeongJaeSoon/werft#2485). 작업은 그 DM 스레드에 묶이고 DM을 보낸 사람만 본다(`private`). migration은 없고 올릴 때 할 일도 없다.
  - 작업을 열 때 다시 판정한 `task.spawn`이 Slack 계정 연결 때문에 거절하면, 연결하지 않은 사람의 DM이 받는 계정 연결 안내를 그 사람에게만 보낸다. 그 DM 스레드에 그 사람 앞으로 남긴 안내가 이미 있으면 보내지 않는다. 다른 거절은 그 DM 스레드에 한 줄로 남긴다.
  - Slack 계정을 바꿔 연결하면, 앞 계정의 DM 스레드에 묶인 작업은 새 계정의 DM에서 넘길 대상이 아니다.
  - 앞선 이미지의 api replica가 남아 있는 동안, 새 도구 목록을 받은 DM 턴이 그 replica에 결정을 보내면 `spawn_task` 결정이 `tool_not_allowed`로 거절된다. 새 slack role이 연 DM 턴의 새 작업을 앞선 이미지의 slack role이 끝내면, 작업은 열리지 않고 스레드에 "작업을 시작하지 못했어요." 한 줄이 남는다. 앞선 api와 앞선 slack role이 함께 처리한 DM 턴은 계정을 바꿔 연결한 뒤에도 앞 계정의 DM 작업으로 넘어갈 수 있다. 모든 replica를 올리면 그 뒤 턴부터는 생기지 않지만, 이미 실패로 끝난 턴은 되살리지 않는다.
  - 앞선 worker(대화 런타임)는 서버가 준 결정 도구를 그대로 쓰므로 바꿀 것이 없다.

## v0.6.2

이 판(패치)은 `v0.4.0` 이전 세션의 체크포인트 복원을 그대로 지원하고, 업그레이드 순서는 `v0.6.0`·`v0.6.1`과 같다. 예고(`v0.3.0` 이하 직행 업그레이드와 `v0.4.0` 이전 세션의 체크포인트 복원을 더 지원하지 않음)는 `v0.7.0`에 적용된다.

대화 턴 목록(`GET /v1/agents/{id}/conversation-turns`) 읽기가 이 판이 모르는 requester kind의 행을 견딘다(JeongJaeSoon/werft#2432). 전에는 응답 직전에 requester를 아는 kind의 합집합으로만 검사해, 모르는 kind의 턴이 한 행만 있어도 그 에이전트의 목록 전체가 500이었다. 이제 그 행은 빠지지 않고 kind가 저장된 그대로 나가며(id는 싣지 않는다), 웹 대화 탭은 요청자를 "알 수 없음"으로 보인다. kind가 빈 문자열인 행 하나도 목록 전체를 500으로 만들지 않는다(JeongJaeSoon/werft#2455). 이 수정 자체는 쓰기 경로와 요청 스키마를 바꾸지 않고 migration도 없다. 이 판을 먼저 올려 두어야, 새 requester kind를 쓰는 다음 판을 섞어 돌릴 때(rolling upgrade, 되돌림 포함) 옛 판 API의 턴 목록이 깨지지 않는다. 출시된 판 가운데 지금 이 목록을 깨는 것은 없다. 같은 응답에 필수 필드 `refusal`(세션 상세에는 선택 필드 `attention.session_limit`)이 더해져(JeongJaeSoon/werft#2442), `v0.6.1`의 엄격한 응답 스키마로 대화 턴 목록이나 세션 상세를 검증하는 클라이언트는 둘 다 서버를 올릴 때 함께 올려야 한다. 이 판에는 migration `0403`(JeongJaeSoon/werft#2442)과 `0404`(끊긴 대화 판단 호출이 동시 호출 자리를 놓게 함, JeongJaeSoon/werft#2436)가 있어 올리기 전에 DB를 백업하고, `budget-unknown resolve`는 모든 API가 새 판이 된 뒤 새 이미지에서 한다. 아래 "운영자가 할 일"을 읽는다.

### 보안

- **내부 네트워크로 등록한 모델 연결을 대화 호출과 대화 turn의 호출이 쓸 때도, 사설 표시를 읽는 egress proxy에는 이제 grant에 사설 표시와 설치 거절 목록이 실린다**(JeongJaeSoon/werft#2477). 전에는 이 두 grant만 표시 없이 나가, egress proxy가 설치 거절 목록 없이 자신의 목록(`EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`)과 주소 규칙으로만 판단했다. 그래서 그 목록에 있는 모델 host 이름이 api·postgres 같은 설치 구성요소의 주소로 답하면 그 주소로 연결할 수 있었다. 세션 호출·title·판정의 grant는 전부터 표시와 거절 목록을 실었다. 이제 사설 표시를 읽는 egress proxy는 대화 호출에서도 거절 목록의 이름과 그 주소로 답하는 host에 연결하지 않고, 운영자 사설 목록 밖의 내부 네트워크 모델 연결도 세션 호출처럼 대화 호출에 쓸 수 있다. API가 설치 구성요소의 주소를 알 수 없으면 `private_deny_unavailable`로 거절되고 다시 시도할 수 있다. 표시를 읽지 않는 옛 egress proxy는 운영자 사설 목록에 있는 host:port만 지금처럼 받고, 나머지는 `egress_proxy_outdated`로 거절된다. 공개 연결은 바뀌지 않는다. migration은 없다. 운영자 사설 목록 밖의 연결을 대화 호출에 쓰려면 `registered-private-upstream`을 지원하는 egress proxy가 필요하다.
- **API와 egress proxy를 같은 네트워크에 더 붙인 배치에서도, proxy가 그 네트워크에서 받은 주소는 그 주소의 알림이 닿은 뒤에 목록을 읽는 요청부터 내부 네트워크 MCP 서버·모델 연결의 등록·discover와 control-host 직접 전송, 사설 표시 grant에서 거절된다**(JeongJaeSoon/werft#2476). 전에는 Werft 컴포넌트를 이름과 그 이름이 답한 주소로만 막았다. 이름은 기본 네트워크의 주소 하나만 답하므로, 내부망 MCP 서버에 닿게 하려고 API와 proxy를 다른 네트워크에 더 붙이면 proxy가 그 네트워크에서 받은 주소(예: `http://10.244.46.3:3129/mcp`)를 사설 MCP 서버로 등록할 수 있었고, control-host가 그 주소로 요청(저장한 bearer 포함)을 보냈다. 이제 API·egress proxy·scheduler·reconciler·Slack이 자기 interface 주소를 모두 알리고 API가 알린 주소를 모두 막는다. 실행 중인 컨테이너에 네트워크를 붙이면 새 주소의 알림이 닿기 전에(보통 1초 안에 닿는다) 읽은 목록에는 그 알림이 들어 있지 않다. 그 틈을 두지 않으려면 붙이기 전에 그 주소를 `EGRESS_PRIVATE_DENY_HOSTS`에 더한다. egress proxy의 forward 리스너는 대상이 자기 주소(loopback 대역 포함)인 요청을 allowlist와 상관없이 거절한다. 워크스페이스 MCP 서버와 모델 목록 조회에서 control-host가 운영자 사설 목록의 host로 직접 보내는 요청(사설 서버가 다른 origin에 둔 인증 서버, 내부 네트워크 표시가 생기기 전에 만든 MCP 서버와 모델 연결)도 같은 목록을 거친다. API·egress proxy·scheduler·reconciler·Slack 이미지는 함께 올린다. 알림을 기다리는 이름(Compose는 이 다섯 서비스, 차트는 API와 proxy의 headless Service)이 알림에도 없고 목록을 만드는 API 자신의 것도 아닌 주소를 답하는 동안에는 새 API가 내부 네트워크 등록·discover와 사설 표시 grant를 거절한다. 알림 전의 이미지가 그 이름으로 새 API와 함께 도는 동안이 그렇고, 다 올리면 풀린다. 아직 내려가지 않은 옛 API는 그동안 옛 규칙으로 답하므로, 이 수정은 옛 API가 모두 내려간 뒤에 선다. Compose와 차트는 API에 `INSTALLATION_REPORTING_HOSTS`를 넘기며, 이 값이 없는 API도 같은 것을 거절한다. postgres 같은 다른 서비스를 추가 네트워크에 붙였다면 그 주소는 지금처럼 `EGRESS_PRIVATE_DENY_HOSTS`에 더한다. 이미 그런 주소로 등록된 서버가 있으면 지운다. 주소 알림에 DB 연결이 더 든다. API는 replica마다 2개, scheduler·reconciler·Slack은 1개씩이다(Helm 기본값 합계 39 → 46, Compose 27 → 32). `max_connections`가 빠듯한 DB는 올리기 전에 확인한다.
- **Werft 자신의 컴포넌트(egress proxy의 두 리스너, scheduler, reconciler, maintenance, Slack 등)는 이제 `EGRESS_PRIVATE_DENY_HOSTS`와 상관없이 이름과 그 이름이 풀린 주소로 내부 네트워크 MCP 서버·모델 연결의 등록·discover와 control-host 직접 전송, 사설 표시 grant에서 거절된다**(JeongJaeSoon/werft#2469). 전에는 사설 주소 확인과 함께 `egress-proxy:3128`·`egress-proxy:3129`·`slack:3000` 같은 설치 내부 서비스를 사설 MCP 서버로 등록할 수 있었고, control-host가 그 주소로 요청(저장한 bearer 포함)을 보냈다. Compose와 차트가 API에 `INSTALLATION_COMPONENT_HOSTS`(컴포넌트 이름)를 넘기며, 차트에는 모든 egress proxy Pod를 답하는 headless Service `<fullname>-proxy-pods`(`metrics.enabled`이면 `<fullname>-metrics-pods`도, 보통 `<release>-werft-…`)가 생기고, `api.extraEnv`·`config.limits`로 이 값을 주면 렌더가 거절된다. 이 값이 없는 API는 새 내부 네트워크 등록·discover와 사설 표시 grant를 거절하므로, host에서 `bun run`으로 띄우는 등 Compose·차트 밖의 API는 이 값을 같이 준다. 운영자 자신의 다른 내부 서비스는 지금처럼 `EGRESS_PRIVATE_DENY_HOSTS`에 더한다. 이미 그런 주소로 등록된 서버가 있으면 지운다.
- **넓은 판독(권한 모드 default·acceptEdits)이 명령 이름에 붙여 쓴 리다이렉트(`git>/dev/null difftool -x sh`, `egrep>/dev/null -r x`) 뒤의 명령을 읽지 못해, 붙이지 않은 꼴이라면 사람에게 갔을 줄이 묻지 않고 실행될 수 있었다**(JeongJaeSoon/werft#2452). `v0.6.0`과 `v0.6.1`이 영향을 받는다. `run0`·`sudoedit`를 권한 상승으로 더한 수정(JeongJaeSoon/werft#2440)과 `sudo`를 늘 사람에게 보내는 수정(JeongJaeSoon/werft#2429)도 이 꼴(`run0>/dev/null ls`, `sudo>/dev/null ls`)은 막지 못했다. 줄이 토큰으로 나뉘지 않을 때(붙인 리다이렉트, 파이프 안의 따옴표 등) 쓰는 글자 판독이 이제 붙은 리다이렉트를 띄어 쓴 꼴로 고쳐 쓴 줄도 읽는다. `$'run0'`처럼 `$`를 붙인 따옴표 이름과 이름 중간의 줄 잇기(`ru\⏎n0`)도 같이 읽는다. 이 읽기는 전의 읽기에 더해지므로 덜 막는 쪽으로는 바뀌지 않는다. 줄을 공백으로 나누는 읽기 자체의 한계(따옴표 안 빈칸이 든 인수, `$'\x63d'` 같은 이스케이프, 따옴표 속 `)`를 든 `>(…)` 대상)는 남아 있다. 좁은 판독(auto)은 바뀌지 않았다. 따로 할 일은 없다.
- **넓은 판독(권한 모드 default·acceptEdits)이 `run0`과 `sudoedit`를 권한 상승으로 보지 않아, `run0 ls` 같은 줄이 사람에게 묻지 않고 실행될 수 있었다**(JeongJaeSoon/werft#2440). `v0.6.0`과 `v0.6.1`이 영향을 받는다. 이제 판독이 `run0`·`sudoedit`를 명령 이름으로 알아보면 `sudo`처럼 뒤에 무엇이 와도 사람에게 간다. 단, 이름을 알아보지 못하는 표기(리다이렉트를 붙인 `run0>/dev/null ls`, `$'run0'`, 이름 중간의 줄 잇기)는 `sudo`를 비롯한 다른 명령과 같이 아직 통과할 수 있으며 별도 수정에서 고친다. 쓰는 대상이 사람에게 가는 경로이면 이 꼴도 전처럼 막힌다. 이 이름이 `xargs` 뒤나 읽지 못하는 래퍼 옵션 뒤에 보이는 줄, 읽지 못하는 명령 뒤의 빈칸 없는 낱말에 보이는 줄도 사람에게 간다. 좁은 판독(auto)은 바뀌지 않았다. 따로 할 일은 없다.
- **넓은 판독(권한 모드 default·acceptEdits)이 표에 없는 래퍼(`ionice`, `setsid` 등) 뒤의 명령을 래퍼 없이 쓴 줄보다 덜 막아, `ionice -c3 egrep -r x`나 `setsid egrep -r x` 같은 줄이 사람에게 묻지 않고 실행될 수 있었다**(JeongJaeSoon/werft#2429). `v0.6.1`까지 릴리스된 판이 영향을 받는다. 이제 `ionice`·`setsid`·`chrt`·`taskset`·`unbuffer`·`flock`·`watch`·`script -c`의 옵션을 읽어 그 뒤의 명령을 래퍼 없이 썼을 때와 같이 판단한다. 셸에 문자열로 명령을 주는 `script -c`·`flock -c`·`watch`는 그 문자열에 셸이 더 읽는 글자(`;`, `>`, glob, 줄바꿈 등)가 있거나, 읽지 못하는 꼴(표에 없는 옵션, `script`의 명령 옵션 둘 이상, `script`의 파일 뒤 낱말)이면 사람에게 보낸다. 읽지 못하는 명령 뒤에 git·gh·grep 이름이 오면 사람에게 간다(`strace git log`, `find . -exec git log {} +`, `eval git log`, `man pgrep`). 받은 낱말을 실행하지 않는 명령(`echo`, `cat`, `ls`, `rg`(`--pre`·`--hostname-bin` 낱말 없이), `which` 등)은 전처럼 통과한다. 또 권한 상승 명령(`sudo`, `doas`, `su`, `pkexec`, `runuser`)은 이제 뒤에 무엇이 와도 늘 사람에게 간다. 전에는 `sudo -u root git log`가 래퍼 없는 `git log`처럼 묻지 않고 실행됐다. 좁은 판독(auto)은 바뀌지 않았다. 따로 할 일은 없다.

### 운영자가 할 일

- **섞인 배포(옛 판과 새 판이 함께 도는 동안)에 요청한 skill 검사는 버려진다**(JeongJaeSoon/werft#2435). 업그레이드가 끝나면 skill 다시 확인을 돌린다.
- **롤링 업그레이드 중 slack 역할 replica가 옛 판과 새 판으로 섞여 있는 동안에는, 자리를 기다리는 멘션이 세 번째 시도에서 실패 문구로 끝날 수 있다(새 판이 기다리던 멘션도)**(JeongJaeSoon/werft#2453). slack 역할은 옛 replica를 먼저 내리거나 한꺼번에 바꾼다. 실패한 멘션은 다시 멘션하면 된다.
- **올리기 전에 데이터베이스 `max_connections`(또는 pooler 한도)에 여유가 있는지 확인한다. 주소 알림용 연결이 더해져 DB 연결 수가 는다**(JeongJaeSoon/werft#2476). Helm 기본값 합계는 39에서 46으로, Compose는 27에서 32로 는다. 역할별 수는 database 문서에 있다.
- **egress proxy를 api보다 먼저 올리거나 api와 함께 올린다**(JeongJaeSoon/werft#2476, JeongJaeSoon/werft#2477, JeongJaeSoon/werft#2480). 새 api는 자기 주소를 알리지 않는 egress proxy(`v0.6.1`까지의 이미지)가 남아 있는 동안, 내부 네트워크(사설)로 등록한 모델 연결과 MCP 서버의 grant를 503(`private_deny_unavailable`)으로 거절한다. 그동안 그 모델 연결을 쓰는 턴은 모델 호출이 거절되어 나아가지 못한다. 기본 설정으로 돈 릴리스 전 시험에서는 Claude 엔진이 1분쯤 다시 시도한 뒤 턴을 실패로 끝냈고, Codex 엔진은 3분이 지나도 다시 시도하고 있었다. 다시 시도하는 길이는 엔진과 설정에 따라 다르다. 그 MCP 서버의 호출도 거절된다. 공개 연결은 그대로 돈다. egress proxy 때문에 나는 이 거절은 옛 egress proxy가 내려가고 새 egress proxy의 알림이 새 api에 닿으면 풀린다. 함께 올리면 그때까지 거절된다. egress proxy를 먼저 올리면 거절이 새 api가 뜬 뒤 egress proxy의 다음 알림이 닿을 때까지로 줄어든다. 새 egress proxy는 옛 api와 그대로 돌고, 주소 알림만 404로 실패한다(실패하는 동안 경고를 한 번 남기고 5초 뒤에 다시 보내기를 되풀이하며, api가 새 판이 되면 닿는다). 릴리스 전에 도는 worker 호환 시험이 `v0.6.1`에서 migrate, egress proxy, api 순서로 올리면서 `v0.6.1` worker의 턴이 끝나는 것을 확인한다. egress proxy 말고도 알림을 기다리는 이름의 옛 이미지가 남아 있으면 같은 거절이 이어진다(다음 항목). `registered-private-upstream`을 지원하는 새 egress proxy와 함께 올려야 대화 호출의 사설 표시와 설치 거절 목록이 적용된다(JeongJaeSoon/werft#2477의 보안 항목 참조). 사설 표시를 읽지 않는 옛 egress proxy에는 운영자 사설 목록의 host가 설치 거절 목록 없이 나가고, 이 틈은 `v0.6.3`에서 막는다.
- **기동 직후 구성요소의 주소 알림이 닿기 전에는 내부 네트워크(사설) MCP 서버·모델 연결의 등록·discover가 503(`installation_hosts_unavailable`)이고, 사설 표시 grant와 control-host의 직접 전송은 거절된다**(JeongJaeSoon/werft#2476). 공개 연결에는 영향이 없다. 알림이 닿으면 저절로 풀리므로 할 일은 없다. 올리는 동안에는 옛 이미지가 모두 내려가 새 이미지의 알림이 다 닿을 때까지 이어질 수 있다. 짧게 이어지는 503을 장애로 읽지 않는다.
- **`GET /v1/usage/breakdown?by=agent`의 `conversation`, `GET /v1/usage/series`의 `conversation_cost_usd`, `GET /v1/usage/people`, `GET /v1/agents/{id}/conversation-turns`의 `cost_usd`가 운영자가 닫은(`resolved`) 호출에 늦게 온 보고를 조정으로 더한다**(JeongJaeSoon/werft#2463). 그 호출은 늦은 보고의 금액(예산 계정이 있으면 계정에 쓴 것으로 잡힌 금액과 같다)을 더하고 `cost_complete`를 false로 두지 않으며, 턴 목록의 `unpriced_calls`에서도 빠진다. 그래서 이런 호출이 있던 기간의 대화 비용 합이 전보다 커질 수 있다. 보고 없이 닫힌 호출은 전처럼 0을 더하고 미완이다. 예산 한도 판정과 차감은 전부터 이 조정을 셌으므로 바뀌지 않는다. migration은 없고 올릴 때 할 일도 없다. 되돌리면 합이 전처럼 조정을 빼고 읽힌다.
- **등록한 스킬 저장소의 스킬을 하나씩 켜고 끌 수 있고, 켠 스킬은 자동 검사를 통과한 판만 사람의 승인 없이 현재 판이 된다**(JeongJaeSoon/werft#2435). migration `0405_skill_repository_sync_off`가 `skill_git_sources`에 CHECK 하나를 더한다. 섞인 배포 중 요청한 검사는 버려지므로 업그레이드 뒤 skill 다시 확인을 돌린다(운영자가 할 일 참조). 저장소를 등록하지 않은 설치에서는 스킬의 "지금 확인"과 동기화 설정의 응답에 `lease_lost` 값이 더해지는 것만 바뀐다.
  - **스킬을 켠 설치의 롤백 하한은 `v0.6.0`이다.** 그보다 앞선 빌드는 끄거나 저장소를 제거한 스킬도 새 세션에 넣는다. 스킬을 하나라도 켠 뒤에는 `v0.6.0` 아래로 되돌리지 않는다.
  - **이 릴리스 아래로 되돌릴 때는 먼저 등록한 저장소를 모두 제거한다.** `v0.6.0`부터 이 릴리스 앞까지의 빌드는 저장소 스킬의 내용을 검사하지 않고, 그 빌드의 스킬 화면에서는 자동 검사를 거치지 않은 판을 사람이 승인할 수 있다.
  - **slack role은 API와 같은 릴리스로 올린다.** Slack 대화가 여는 세션도 스킬을 같은 방식으로 고른다.
  - 올리는 동안에는 앞선 빌드의 스킬 화면에서 저장소 스킬의 판을 승인하지 않고, 저장소 스킬을 켜거나 저장소의 ref를 바꾸지도 않는다. 절차는 [등록한 스킬 저장소의 스킬을 켜는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#등록한-스킬-저장소의-스킬을-켜는-릴리스)에 있다.
- **워크스페이스 MCP 서버도 내부 네트워크 주소로 등록하려면 등록하는 owner·admin의 확인(`acknowledge_private: true`)이 있어야 하고, 그런 서버는 proxy가 사설 주소 규칙과 설치 자신의 주소 목록으로 판정한다**(JeongJaeSoon/werft#2445). 이제 API의 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`는 새 MCP 서버의 http·사설 주소를 열지 않는다. 웹 화면은 아직 이 확인 칸을 보내지 않아, 사설 주소의 MCP 서버는 당분간 API로만 등록된다(`POST /v1/workspace/mcp-servers`와 `/discover`에 `acknowledge_private: true`). migration은 `workspace_mcp_servers.network` 칸 하나다(expand). 되돌려도 된다. 되돌린 동안에는 옛 API가 network 칸을 읽지 않아 모든 서버를 이 PR 전의 규칙으로 판정한다. 운영자 목록 밖의 사설 주소로는 나가지 않는다.
  - 운영자 사설 목록에 있는 기존 MCP 서버는 API 시작 때 사설로 옮겨진다(receipt `create_workspace_mcp_server`, `by: env_import`). loopback이나 설치 자신의 주소로 풀리는 서버는 옮기지 않고 지금처럼 proxy의 목록으로 판정하며, API 시작 로그의 warn이 그 서버 id를 적는다. 그런 서버는 다른 주소로 다시 등록한다.
  - 올리는 순서는 egress proxy → control-host다. 사설 표시를 읽는다고 알리지 않는 proxy에는 운영자 목록 밖의 사설 MCP 서버 호출을 내지 않는다(`egress_proxy_outdated` receipt). 공개로 등록한 서버도 그런 proxy에는 API의 공개 목록에 없으면 같은 이유로 거절된다. 공개로 등록한 서버가 다른 origin에 둔 메타데이터·인가 서버는 운영자 목록과 무관하게 공개 https여야 한다. 사설 서버(옮겨진 서버 포함)의 다른 origin 인가 서버는 지금 규칙(공개, 또는 운영자 사설 목록) 그대로다.
- **대화 턴 목록 `GET /v1/agents/{id}/conversation-turns`의 항목에 필수 필드 `refusal`(`budget`·`unknown_price_tokens`·`null`)이 생기고, 세션 상세의 `attention`에 선택 필드 `session_limit`이 더해진다**(JeongJaeSoon/werft#2442). `v0.6.1`의 응답 스키마는 항목의 추가 필드를 거절하므로, 그 스키마(`docs/openapi.json`)를 런타임에 적용해 이 두 응답을 엄격하게 검증하는 클라이언트는 정상 응답도 계약 불일치로 거절한다. 생성된 TypeScript 타입은 응답을 검사하지 않고, 기본 `@werft-ai/sdk`에는 이 목록 메서드가 없다. 그런 검증기를 쓰는 클라이언트는 서버를 올릴 때 새 스키마로 함께 올리고, 서버 두 판이 섞여 도는 동안과 되돌릴 때는 `refusal`과 `attention.session_limit`이 있는 응답과 없는 응답을 모두 받게 둔다. 웹 콘솔은 프로덕션에서 응답 검사를 경고로만 하므로 깨지지 않는다(개발 모드는 엄격하다). migration `0403_conversation_turn_refused_by`가 `conversation_turn_permits`에 NULL을 허용하는 `refused_by` 칸과 CHECK 하나를 더하며 표를 다시 쓰지 않는다. 같은 PR이 단가 미상 토큰 상한 거절에 Slack 전용 안내와 웹 대화 탭의 이유 줄을 더한다. 설정은 없다.
- **끊긴 대화 판단 호출(제한 시간 초과·연결 끊김) 가운데 진행 중(`in_flight`)이던 것이 `timed_out`으로 끝나 동시 호출 자리를 놓는다**(JeongJaeSoon/werft#2436). 전에는 턴 없는 호출(채널 M1 판단, 요약 접기)이 `in_flight`로 남아 그 채널의 뒤 M1 판단이 `concurrency_limited`로 막혔다. 이미 `in_flight`인 호출이 `timed_out`이 되고(아직 `reserved`인 호출은 `released`가 되어 예약도 풀린다), `timed_out`이 놓는 것은 동시 호출 자리뿐이다. 예산 예약은 늦은 사용량 보고나 운영자 닫기까지 계정에 잡혀 있다. 부른 쪽이 죽어 아무도 놓지 않은 호출은 reconciler가 호출 시작 뒤 5분(`CONVERSATION_CALL_STALE_MS`)이 지나면 한 pass에 `RECONCILER_BATCH_SIZE`개까지 놓는다. migration `0404_conversation_call_timed_out`은 대화 호출 상태의 CHECK 둘을 바꾸며 표를 다시 쓰지 않는다. 올리기 전에 DB를 백업한다.
  - 순서: 모든 API replica가 새 판이 된 뒤에, 새 이미지에서 `budget-unknown resolve`(운영자 닫기)를 한다. 앞선 API가 `timed_out` 호출의 예약만 닫아 두고 늦은 사용량 보고를 앞선 API만 받으면 그 정산이 빠질 수 있다. reconciler를 올리는 것은 죽은 프로세스가 남긴 호출을 5분 뒤 놓기 위한 별도 단계다. 앞선 이미지가 남긴 끊긴 호출은 새 reconciler가 놓는다.
  - 되돌릴 때: 앞선 이미지의 사용량 읽기는 `timed_out` 호출을 미완으로 세지 않고 금액 없는 호출로 읽는다. 미완 호출이 그 건뿐이면 앞선 이미지의 사용량 응답은 `cost_complete: true`로 나올 수 있다.

### 알려진 문제

- **`v0.6.3` 전에는 스레드 답글 묶기(rollout `on`)를 켜지 않는다. 묶음 턴에 함께 실린 대표 글 말고 다른 답글이 Slack에서 지워져도 세션 정지와 턴 본문 가림이 걸리지 않는다**(JeongJaeSoon/werft#2453, 수정 JeongJaeSoon/werft#2474). 기본값은 `off`다.

## v0.6.1

`v0.6.0` 이미지는 `werft.version`이 태그 판이 아니라 commit sha로 나왔고, 이 판부터 태그 판(`v0.6.1`)으로 나온다(JeongJaeSoon/werft#2425).

이 판(패치)은 `v0.4.0` 이전 세션의 체크포인트 복원을 그대로 지원하고, 업그레이드 순서는 `v0.6.0`과 같다. 예고(`v0.3.0` 이하 직행 업그레이드와 `v0.4.0` 이전 세션의 체크포인트 복원을 더 지원하지 않음)는 `v0.7.0`에 적용된다.

`werft.version`은 릴리스 이미지에서 태그 이름(예: `v0.6.1`), main CI 이미지에서 commit sha다. 소스에서 직접 빌드하면 `0.0.0-unknown`이다.

### 보안

- **넓은 판독(권한 모드 default·acceptEdits)이 `nice`·`timeout`·`xargs`·`sudo`·`stdbuf`·`env -S` 같은 래퍼 뒤의 git·grep을 읽지 못해, `nice egrep -r x`나 `sudo git difftool -x sh` 같은 줄이 사람에게 묻지 않고 실행될 수 있었다**(JeongJaeSoon/werft#2426). `v0.6.0`이 영향을 받는다. 이제 래퍼의 옵션을 읽어 그 뒤의 명령을 래퍼 없이 썼을 때와 같이 판단하고, 읽지 못하는 옵션(`env -C`, `sudo -i`, `exec -a` 등)이나 16겹이 넘는 래퍼 뒤의 git·gh·grep은 사람에게 보낸다. `xargs` 뒤의 git·gh·grep은 입력에서 낱말을 더 받으므로 늘 사람에게 간다. 이름은 대소문자 없이 읽고(`EGREP`, `Git`), 이름에 `grep`이 든 다른 명령(`mygrep2`, `pgrep`)은 사람에게 간다. 따로 할 일은 없다.

## v0.6.0

`v0.5.0` 뒤 `main`에 들어간 변경이다. Slack 카드와 작업 진행 메시지의 버튼이 누른 메시지와 맞지 않는 값을 거절하고, Slack 채널 듣기의 고지 승인이 없어져 API 계약이 바뀐다. 이미 설치한 에이전트 Slack 앱은 bot scope `reactions:write` 때문에 Slack 관리자가 다시 승인해야 하고, `SLACK_ROLE_CLOSE_LINKS`의 기본이 `true`로 바뀌며, 워크스페이스에서 자기 PR 머지를 켜 둔 설치는 머지할 에이전트마다 켜고 저장해야 한다. migration `0357_drop_engine_settings`는 쓰지 않는 표 `agent_engine_settings`·`workspace_engine_settings`를 행째 지운다. 올리기 전에 DB를 백업하고 아래 "운영자가 할 일"을 모두 읽는다. 다음 판은 `v0.3.0` 이하에서 바로 올리는 업그레이드와, `v0.4.0` 이전에 만든 세션의 체크포인트 복원을 더 지원하지 않는다.

### 보안

- **Slack 카드의 승인·질문·push 버튼과 질문·메모 모달, turn 알림의 [이어서]·[새 맥락에서 이어서] 버튼이 버튼 값의 세션을 누른 채널의 권한 상한(ceiling)으로 판단해, 값을 바꾼 요청이 다른 채널 세션의 요청을 그 채널 상한을 넘어 승인·답·push 결정하거나 turn을 이을 수 있었다**(JeongJaeSoon/werft#2405). v0.5.0까지 릴리스된 판도 영향을 받는다. 값을 바꾸려면 Slack 서명 비밀이 있어야 한다. 이제 누른 메시지가 그 세션이 그 요청이나 turn에 대해 올린 카드가 아니면 아무것도 바꾸지 않고, 누른 사람에게만 알리며, 권한 판단 기록에 `surface_mismatch` 거절을 남긴다. 모달은 제출할 때 다시 본다. 맞으면 권한은 그 카드가 올라간 link의 채널 상한으로 본다(mirror 채널에 올라간 카드는 그 채널의 상한). 업그레이드 전 판이 link 없이 기록한 카드와 발송 응답을 잃은 카드의 버튼은 이제 거절되고, "이 카드는 이전 판에서 올라와 처리할 수 없어요" 안내를 보인다. 그 카드의 권한·질문 요청은 웹 콘솔에서 답하거나 만료(설치 설정 `pending_request_ttl_sec`, 기본 30분)를 기다리면 되고, push 결정과 turn 이어가기는 웹 콘솔이나 새 요청으로 한다. migration은 없다.
- **Slack 작업 진행 메시지의 [완료]·[취소] 버튼이 버튼 값의 세션을 누른 채널의 권한 상한(ceiling)으로 판단해, 값을 바꾼 요청이 다른 채널 작업을 그 채널 상한을 넘어 닫을 수 있었다**(JeongJaeSoon/werft#2396). 릴리스된 판은 영향을 받지 않는다(버튼은 JeongJaeSoon/werft#2381로 들어왔다). 값을 바꾸려면 Slack 서명 비밀이 있어야 한다. 이제 버튼 값의 세션·link가 누른 메시지의 스레드와 맞지 않으면 아무것도 닫지 않고, 누른 사람에게만 알리며, 권한 판단 기록에 `surface_mismatch` 거절을 남긴다. 맞으면 권한은 그 세션 스레드의 채널 상한으로 본다. migration은 없고 따로 할 일도 없다.
- **control-host 이미지의 gitleaks와 worker 이미지의 git-lfs를 Go 1.27.4로 다시 빌드하고, gitleaks가 링크하는 xz를 0.5.15로 올렸다**(JeongJaeSoon/werft#2390). 이미지 검사(grype)가 짚던 Medium 두 건(xz GHSA-jc7w-c686-c4v9, Go 표준 라이브러리 GO-2026-6859)이 사라진다. 이미지를 새로 받으면 적용되며 따로 할 일은 없다.

### 운영자가 할 일

- **올리는 순서는 egress proxy → control-host(api, migration 포함) → worker 이미지 하나다. 업그레이드 문서의 "2. egress proxy → control-host → worker 순서"와 같다**(JeongJaeSoon/werft#2402, JeongJaeSoon/werft#2332).
  - 첫 단계에서는 대상 release의 compose 파일(Kubernetes는 chart)을 적용하되 egress proxy 이미지만 대상 것으로 바꾸고, control-host와 worker 이미지는 지금 것을 둔다. 새 proxy와 앞선 control-host의 조합은 grant에 표시가 없어 전과 같은 목록으로 판정한다. 새 proxy 이미지 자체의 변경(metadata 주소 차단 등)은 첫 단계부터 적용된다. 대상 compose 파일·chart의 새 기본값은 첫 단계부터 적용된다. Compose는 `SLACK_ROLE_CLOSE_LINKS`의 기본이 `true`라 앞선 slack 역할도 닫힌 세션의 link를 닫기 시작하고, chart는 egress proxy의 NetworkPolicy에 Egress가 생긴다(아래 해당 항목).
  - 이 순서는 `v0.5.0`에서 올리는 설치의 것이다. 그보다 앞선 설치는 먼저 `v0.5.0`까지 올린다([업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#2-egress-proxy--control-host--worker-순서)).
  - 대화 런타임을 켠 설치(Compose의 `conversation-runtime`, chart의 `conversationRuntime.enabled`. 기본 꺼짐)는 control-host를 올리기 전에 런타임을 멈추고, worker 이미지를 올린 뒤 다시 띄운다. 앞선 런타임은 새 api가 대화 턴 응답에 더한 칸(`decision_tools`)을 읽지 못한다.
  - control-host를 proxy보다 먼저 올리면, proxy를 올릴 때까지 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST` 밖의 주소로 내부 네트워크에 등록한 모델 연결과, 두 credential 목록 어디에도 없는 host의 MCP 서버를 부르는 세션 호출이 403(`egress_proxy_outdated`)이다.
- **`GET /v1/usage/breakdown`의 행과 합계에 `unknown_price`(단가 미상 호출의 건수와 토큰 수)가 더해지고, 단가 미상 호출이 있고 아는 금액이 0인 행은 `cost_usd`가 `null`이다**(JeongJaeSoon/werft#2413). 전에는 그런 행이 `"0.000000"`으로 와서 0달러처럼 읽혔다. 합계의 `cost_usd`는 전처럼 요약과 같은 금액이고 null이 되지 않는다. 이 응답을 읽는 스크립트나 응답을 엄격하게 검증하는 client는 행의 `cost_usd` null과 새 칸을 받도록 고친다. migration은 없다.
  - 되돌릴 때: 앞 버전의 API는 새 칸을 보내지 않고 그런 행의 `cost_usd`를 전처럼 `"0.000000"`으로 보낸다. 이 버전의 웹은 칸이 없으면 금액을 전처럼 보인다.
- **egress proxy가 토큰 수를 하나도 말하지 않은 성공 응답의 usage(`usage: {}`, 또는 토큰 칸이 모두 null·음수·문자열)를 실측 0이 아니라 요청 기반 추정으로 보고한다. 그래서 토큰 한도가 그 호출의 추정 토큰을 세고, 단가를 아는 호출은 금액 한도가 그 금액을, 단가 미상 호출은 미상 토큰 상한이 그 토큰을 센다**(JeongJaeSoon/werft#2417). 전에는 그런 응답이 토큰 0으로(검색료 말고는 금액 0으로) 정산되어 상한을 비켜 갔다. migration은 없다.
  - 동작 변경: 모든 계량 호출(세션 호출, 대화 판단·요약·턴의 conversation call, 달성 판정, 단가를 아는 모델과 단가 미상 모델)에 같게 걸린다. 토큰만 요청으로 센다: 요청 1 byte를 input token 하나로, 요청의 `max_tokens`(Responses는 `max_output_tokens`, 없으면 32,768)를 output으로 본다. 답이 보고에 실을 수 있는 모델 이름을 말했으면 그 모델·검색 횟수·speed는 그대로 쓴다. 빈 이름, 256자 넘는 이름, 제어 문자(U+0000–U+001F, U+007F)나 짝 없는 surrogate가 든 이름은 모델을 말하지 않은 것으로 본다. 모델을 한 번도 읽지 못한 응답은 요청의 모델로 요청만큼만 센다(달성 판정의 JSON 응답은 늘 요청의 모델이다). speed·지역 이름이 그런 문자를 담으면 `unknown`으로 보고한다. 그 항목을 가격에 쓰는 모델은 모르는 값으로 비싸게 매긴다. 그래서 단가를 아는 모델을 요청하고 단가 미상 이름으로 답한 호출은 금액 없이 단가 미상 토큰으로 센다(전처럼 둘 중 하나라도 미상이면 미상이다). 모델을 말하고 usage가 없던 JSON 응답도 이제 답의 모델로 보고한다(전에는 요청의 모델). 모델을 말한 stream은 끝까지 토큰 칸이 하나도 읽히지 않았을 때 그렇고, output은 전달한 글자 수와 요청 상한 가운데 큰 쪽이다. 모델 이름을 읽었고 토큰 칸(input·output·cache 쓰기·cache 읽기)이 하나라도 0 이상의 안전한 정수로 읽히면(명시된 0 포함) 끝까지 온 응답은 지금처럼 실측이고 빠진 칸은 0이다. 정상 응답의 계량은 바뀌지 않는다.
  - 이런 호출은 `provider_usage.estimated`(conversation call은 `conversation_calls.usage`의 `estimated`)가 `true`로 적히고, proxy가 경고 `Provider usage estimated`를 남긴다. 빈 usage를 보내는 과금 연결(일부 자체 호스팅 gateway 등)을 쓰는 설치는 올린 뒤 세션 비용과 토큰이 늘고, 그 경고가 늘며, 한도에 더 일찍 닿는다. 이 경고로 알림을 걸어 두었으면 기준을 다시 본다.
  - 올리기 전에 해당 여부를 보려면 DB에서 최근 정산 가운데 토큰이 모두 0이고 `estimated = false`인 행을 센다(읽기만 한다). conversation call의 오류 응답(청구 없음)과 명시된 0도 같은 꼴로 적히므로 그 수가 모두 빈 usage는 아니다.
  - 순서: proxy 이미지만 바뀐다. API와 섞여 돌아도 보고 모양이 같아 깨지지 않는다. 다만 옛 proxy가 남아 있는 동안 그 proxy를 지나는 호출은 전처럼 0으로 정산된다. 앞선 proxy로 되돌려도 되고, 되돌리면 빈 usage 응답이 다시 0으로 정산된다. 이미 추정으로 적힌 행은 그대로다. 다만 이 판의 API를 둔 채 `v0.5.0` proxy로 되돌리면 이 절 첫 항목의 403(`egress_proxy_outdated`)이 다시 생긴다.
- **워크스페이스 MCP 서버를 인증 없이(`auth_kind` `none`) 등록할 수 있다.** 공개 MCP 서버에 가짜 token을 넣지 않아도 되고, 그 서버의 호출에는 Authorization 헤더가 실리지 않는다(JeongJaeSoon/werft#2411). migration `0402_workspace_mcp_auth_none`이 `workspace_mcp_servers`의 CHECK를 넓히며 행은 다시 쓰지 않는다. 올릴 때 따로 할 일은 없다. API replica를 차례로 바꾸는 설치는 모든 replica가 이 판이 된 뒤에 인증 없는 서버를 등록한다. 앞 판 replica는 그 서버의 호출을 자격이 없다며 거절한다.
  - 되돌리기 하한: `none` 서버를 등록한 DB는, 워크스페이스 MCP 서버가 모르는 인증 방식을 받아들이게 된 판보다 앞으로 되돌리지 않는다. 그보다 앞선 이미지는 서버 목록을 500으로 답하고, 그 서버의 연결 끊기를 받아 연결을 영영 끊어 버린다. 그 판은 이 서버를 "지원하지 않는 인증"으로 보이고, 삭제만 허용하며, 연결 끊기는 DB를 바꾸지 않고 400 `auth_kind_unsupported`로 거절하고, 호출에 아무 자격도 싣지 않는다.
- **세션 밖의 대화 호출과 대화 턴의 호출에도 단가 미상 토큰 상한이 걸린다**(JeongJaeSoon/werft#2408). migration `0401`이 `conversation_calls`에 `reserve_priced_by`·`priced_by` 두 칸과 CHECK를 더한다(기존 행은 고치지 않는다). 올릴 때 반드시 할 일은 없다. 올리는 순서는 이 절의 첫 항목을 따른다.
  - 값은 세션과 같은 `unknown_price_session_token_limit`(기본값 5000000)이고, 새 설정은 없다. 세션이 아니라 호출이 잡히는 예산 계정(사람이나 팀)의 한 달(UTC)로 센다. 계정 없이 잡히는 호출(팀이 없는 에이전트의 호출)은 에이전트의 한 달로 센다.
  - 그 달의 단가 미상 토큰이 이 값에 닿으면, 그 계정(또는 에이전트)의 채널 판정·요약 접기와 대화 턴의 호출은 단가를 아는 모델의 것까지 다음 달 1일(UTC)까지 거절된다(잡혀 있던 단가 미상 호출이 풀리거나 잡은 것보다 적게 정산되어 합이 다시 상한 밑으로 내려가면 그 달 안에서도 열린다). 대화 턴의 호출은 `BUDGET_EXCEEDED`(문구 `This month's tokens on models with no known price have reached, or with this call would pass, their limit …`)로 거절되고, 아직 판단하지 않은 턴은 판단 없이 끝난다. 금액 한도만 두고 토큰 한도를 두지 않은 계정에서 단가표에 없는 모델을 과금 연결로 쓰는 설치는 이 상한에 닿을 수 있다.
  - 단가 미상 호출을 한 번도 하지 않은 계정의 단가를 아는 모델 호출과, 과금 없음(`billing: none`) 연결의 호출은 지금과 같다. 단가 미상 모델의 호출은 그 예약의 토큰만으로 상한에 닿으면 첫 호출도 거절된다.
  - 되돌릴 때: 앞 버전의 API는 새 칸을 읽지 않고 이 상한 없이 돈다. 앞 버전이 발급하고 정산한 호출은 표시가 없어 이 상한에 세어지지 않는다(앞 버전이 발급한 호출도 새 버전이 정산하면 그 정산의 표시를 따른다). 새 버전이 발급하고 앞 버전이 정산한 호출은, 단가 미상 모델로 발급했으면 세고, 단가를 아는 모델로 발급했으면 정산 금액이 0일 때 세며, 과금 없음으로 발급했으면 세지 않는다.
- **대화 rollout이 `on`일 때, 묶인 작업이 `closing`(worker가 drain 중)이거나 `closed`인데 링크가 아직 열린 스레드에 멘션이 오면 일반 실패 문구를 달지 않고, 링크가 닫힐 때까지 기다렸다가 그 멘션을 대화 턴으로 처리한다**(JeongJaeSoon/werft#2397). 새 작업은 그 턴이 `spawn_task`로 정할 때 열리고, close가 실패해 `active`로 돌아가면 같은 세션의 다음 턴이 된다. `closing`이면 사람의 멘션에 대해 그 닫기마다 스레드에 한 줄을 단다. migration `0400_held_work_session`은 `conversation_judgments`에 nullable 칸 `work_session_id`를 더한다. 기본값과 backfill이 없고 표를 다시 쓰지 않는다. 운영자 설정은 없다.
  - 판단을 기다리던 작업 스레드 답글의 작업이 그사이 닫혔으면, M1의 `speak`은 청하지 않은 턴 하나로 답한다(close가 `active`로 돌아가는 등 조건이 겹치면 턴 없이 끝날 수 있다). 판단을 거쳐 작업으로 가려던 답글(`m1_to_task`)은 작업이 `closing`이면 닫기가 끝날 때까지 inbox에서 기다리고, 그 사이 같은 스레드의 뒤 이벤트도 그 뒤에 선다.
  - `/metrics`에 `werft_held_replies_unanswered`(M1이 답하기로 했는데 어느 턴도 받지 않은 글을 10분 뒤 센다)가 새로 나온다. 0이 아니면 slack 역할 로그에서 warn `Slack reply M1 spoke to is left unanswered`를 찾는다(링크가 먼저 닫힌 글은 warn 없이 gauge에만 있다). rollout이 `off`·`shadow`면 바뀌는 것이 없다.
- **금칙어 검사(`forbidden-terms`, `forbidden-terms-threads`)를 걷어 냈고, 이 검사가 읽던 secret `FORBIDDEN_TERMS`·`FORBIDDEN_HOST_TERMS`는 더 읽지 않는다**(JeongJaeSoon/werft#2403). 포크에서 이 secret을 쓰던 경우 지워도 된다. 제품 동작은 바뀌지 않고 migration도 없다.
- **세션에 붙인 저장소에서도, 그 세션이 연 PR은 저장소가 에이전트의 목록과 워크스페이스 저장소 범위 안에 있고 자기 PR 머지가 워크스페이스 상한과 에이전트 둘 다 켜졌을 때 머지한다**(JeongJaeSoon/werft#2404). migration은 없다.
  - 전에는 붙인 저장소의 머지가 스위치와 상관없이 `repository_not_allowed`로 거절됐다. 두 스위치를 켠 에이전트는 올린 뒤 Slack DM처럼 저장소를 붙여 일하는 세션에서도 자기 PR을 머지한다. push 요청·PR·카탈로그 검사를 지나 권한을 따질 때 스위치가 꺼져 있으면, 저장소가 목록 밖이어도 `merge_off`로 거절한다.
  - 머지하는 PR은 그 세션의 push 요청으로 플랫폼이 GitHub에 연 PR이어야 한다. 다른 세션의 push 요청은 전처럼 `not_found`다. 브랜치에 이미 있던 PR을 이어받아 기록한 것처럼 플랫폼이 열지 않은 PR은 스위치와 저장소 목록을 지난 뒤 새 이유 code `not_own_pull_request`로 거절한다(MCP 도구는 `github_refused`의 `reason_code`, HTTP 오류로는 `GITHUB_REFUSED` 403). 에이전트의 GitHub가 꺼져 있으면 스위치와 상관없이 머지하지 않는다. 이유 code로 가르는 client는 새 값을 받는다.
  - 되돌리면 붙인 저장소의 머지가 다시 `repository_not_allowed`로 거절된다. 바로 앞 판의 콘솔은 `not_own_pull_request` 기록을 code 그대로 보인다.
- **skill 저장소에서 꺼졌거나 저장소가 제거된 skill을 새 세션과 release 검사가 건너뛰고, 그 skill의 새 지정과 저장소 skill의 워크스페이스 범위 지정을 거절하고, skill 목록에서 뺀다**(JeongJaeSoon/werft#2400). skill을 켜는 길은 아직 없어 저장소 skill의 판이 없으므로, 에이전트가 받는 skill은 그대로다. migration은 없고 따로 할 일도 없다.
  - `GET /v1/agents/{id}/skills`의 항목에 `availability`(`ok`·`hidden`·`withdrawn`)가 더해진다. 앞선 이미지의 웹 콘솔은 응답 검사를 경고로만 하므로 깨지지 않는다.
  - skill을 켜는 판이 나오기 전에는 앞선 이미지로 되돌려도 된다. **skill을 켜는 판을 올린 뒤에는 이 판 아래로 되돌리지 않는다.** 앞선 이미지는 꺼짐과 회수를 모르고 새 세션에 그 skill을 준다. 꼭 내려가야 하면 먼저 저장소 skill을 고른 에이전트의 지정을 떼어 낸다.
- **세션 턴 하나의 도구 호출 수에 상한이 생긴다. 기본 500이고, 넘는 호출에서 worker가 그 턴만 `failed(tool_call_limit)`로 끝낸다**(JeongJaeSoon/werft#2394). 하위 agent의 호출도 세고, Claude와 Codex에 같게 걸린다. 세션은 닫히지 않고 다음 글로 이어지며, 다음 턴은 0부터 센다. Slack 스레드에는 실패 안내 대신 도구를 너무 많이 불러 이번 턴을 멈췄다는 한 줄(ko·en·ja)이 남고, 입력 receipt는 `INTERNAL_ERROR`(message `tool_call_limit`)로 실패한다. migration은 없다.
  - 값은 Compose에서 scheduler의 `WORKER_MAX_TURN_TOOL_CALLS`(1–100000), Helm에서 `worker.maxTurnToolCalls`다. 범위 밖이거나 정수가 아니면 scheduler가 시작하지 않고 chart는 렌더를 거부한다. scheduler가 새로 띄우는 worker부터 적용되고, 이미 떠 있는 worker는 뜰 때 받은 값(이 판 전 worker는 상한 없음)을 쓴다.
  - 앞선 이미지로 되돌려도 된다. 옛 판은 `tool_call_limit` 턴을 다른 실패 턴처럼 읽고 보인다(끝 이유는 문자열로 읽는다). 되돌린 worker는 상한 없이 돈다.
- **워크스페이스 설정에 skill 저장소 API가 생긴다: 공개 GitHub 저장소를 주소로 등록하면 그 안의 skill이 꺼진 채 나열된다**(JeongJaeSoon/werft#2388). skill을 켜는 길은 아직 없어서 에이전트가 받는 skill은 그대로다. migration `0396_skill_repositories`가 표 `skill_repositories`·`skill_repository_skills`와 `skill_git_sources.repository_source_id`를 더한다. 올릴 때 따로 할 일은 없다.
  - skill 파일을 두는 checkpoint 버킷이 없는 설치에는 다른 skill API처럼 이 API도 없다(404).
  - replica를 차례로 올리는 동안, 아직 올리지 않은 replica는 새 receipt 셋(`register_skill_repository`, `remove_skill_repository`, `update_skill_repository_ref`)의 단건 읽기(`GET /v1/receipts/{id}`)에 500으로 답한다. 감사 목록과 내보내기는 그대로 읽힌다. 모든 replica를 올리면 사라진다.
  - 앞선 이미지로 되돌려도 된다. 되돌린 동안 등록한 저장소는 쓰이지 않고 남아 있으며, 위 receipt 셋의 단건 읽기는 500이다.
- **에이전트 GitHub 탭에 꺼진 채로 시작하는 권한 셋(자기 PR 머지, 리뷰 승인, workflow 직접 실행)을 두고, 콘솔에서 만드는 작성용 App이 workflow 파일 수정과 CI 결과 보기에 쓰는 권한을 늘 청한다**(JeongJaeSoon/werft#2393). migration은 없다.
  - 자기 PR 머지는 이제 워크스페이스 상한과 에이전트의 GitHub 탭 둘 다에서 켜야 한다. 워크스페이스에서 **자기 PR 머지**를 켜 둔 설치는, 올린 뒤 머지할 에이전트마다 GitHub 탭에서 켜고 저장한다. 그 전까지 머지는 `merge_off`로 거절되고, 거절의 `off_in`이 꺼진 곳(`agent`, `ceiling`, `both`)을 알려 준다. 켜기 전에 시작한 세션과, GitHub 탭을 저장한 적 없는 에이전트의 세션은 머지하지 않는다(시작할 때의 설정을 기록하지 않은 옛 세션만 지금 설정을 읽는다).
  - 리뷰 승인이 꺼진 에이전트의 리뷰 거절은 이유 code가 `feature_off`에서 `review_off`로 바뀐다. REST API는 전처럼 403 `GITHUB_REFUSED`이고 `error.details.reason_code`가 새 값이다. MCP 도구는 전처럼 `feature_off`로 답하고 `details.reason_code`에 `review_off`를 싣는다. 이유 code로 가르는 client는 새 값을 받는다.
  - 새로 만드는 작성용 App은 Contents·Pull requests·Workflows 쓰기와 Metadata·Actions·Checks 읽기를 청하고, **workflow 직접 실행 권한도 받기**를 체크하면 Actions를 쓰기로 청한다. 이미 있는 App은 바뀌지 않는다. Actions·Checks 읽기가 없는 App이 맡은 저장소에서는 전처럼 CI 결과 읽기가 `app_permission_missing`으로 거절된다(Workflows 쓰기는 workflow 파일을 고친 push에 든다). GitHub의 App 설정 Permissions & events에서 Actions와 Checks를 Read-only로, Workflows를 Read and write로 올리고, App을 설치한 계정에서 권한 요청을 승인한다.
  - 되돌릴 때는 JeongJaeSoon/werft#2373 이 든 판까지만 돌아간다. 그 판은 설정의 `merge` 키를 읽되 판정에 쓰지 않아, 머지가 다시 워크스페이스 상한만으로 정해진다. 에이전트에서 꺼 둔 머지가 되므로 돌아가기 전에 워크스페이스의 **자기 PR 머지**를 끈다. 그 판의 세션 GitHub 거절 목록에는 이 판이 남긴 `review_off` 거절이 나오지 않는다(receipt는 읽힌다). JeongJaeSoon/werft#2373 판으로 롤백하면 `review_off` 기록이 최근 20건(보는 사람에게 보이는 기록 기준)에 있는 동안 그 에이전트 GitHub 탭이 그려지지 않는다. GitHub 작업과 데이터는 그대로이고, 기록이 20건 밖으로 밀리면 풀린다. rolling upgrade 중 옛 web replica에도 같은 일이 잠깐 날 수 있고, 그동안은 옛 콘솔의 세션 화면도 그 세션의 GitHub 거절 목록(최근 10건)에 `review_off`가 있는 동안 그려지지 않는다. 그 판에서 에이전트 GitHub 탭을 저장하면 `merge` 값이 지워지므로, 다시 올린 뒤 머지할 에이전트는 다시 켠다. 그보다 앞선 판은 `merge` 키가 든 에이전트 설정과 그 설정으로 시작한 세션을 읽지 못해, 그 GitHub 작업이 `github_settings_unsupported`로 막힌다.
- **에이전트 GitHub 권한 스위치를 읽을 때 그 판이 모르는 키는 빼고 판정하고, 그 에이전트의 GitHub 작업을 막지 않는다**(JeongJaeSoon/werft#2373). 대상은 에이전트 GitHub 설정(`agent_github_settings.features`), release pin(`policy_pins.github.features`), 세션 시작 snapshot(`sessions.github_policy_start`)이다. 전에는 권한 스위치에 그 판이 모르는 키가 있으면 그 설정을 읽지 못해 에이전트와 세션의 GitHub 작업이 막혔고(gate는 `github_settings_unsupported`로 거절했다), 그런 pin을 가진 release는 조회도 실패했다. 저장된 값은 지우지도 바꾸지도 않는다. release는 ID가 저장된 pin을 해시하므로 release를 읽을 때는 그 키를 남기고, 권한 판정에서만 뺀다. 쓰는 길과 검증은 그대로 엄격하다. 알려진 스위치의 값이 잘못되었거나 스위치 밖(GitHub 설정의 다른 최상위 키, workflow 허용 목록 항목의 키)에 모르는 키가 있으면 전처럼 읽지 못한다. migration은 없고 따로 할 일도 없다.
  - 이 판이 다시 쓰는 값(세션 시작 snapshot, 첫 저장으로 만드는 설정, 앞선 release의 pin을 물려받아 만드는 release, 에이전트 GitHub 설정 조회 응답)에는 모르는 키를 넣지 않으므로, 앞선 이미지로 되돌려도 이 값들은 읽힌다. release를 담은 응답(에이전트 상세, 저장, release 생성)은 저장된 pin을 그대로 돌려준다. 이 판 뒤에 권한 스위치를 더한 판을 쓴 설치는 그 판이 쓴 행·pin이 남고, 이 판은 기존 설정 행에서 저장소를 토글할 때 그 키를 그대로 두므로, 이 판보다 앞으로 돌아가지 않는다.
- **아직 출시되지 않은 변경의 운영자 작업이 `CHANGELOG.md`의 "미출시" 절이 아니라 `changelog.d/`의 조각 파일에 쌓인다**(JeongJaeSoon/werft#2357). 릴리스 때 조각이 그 버전의 절로 모이므로, 릴리스로 올리는 설치가 읽는 곳은 그대로다. `main` 이미지를 따라가는 설치는 "미출시" 절과 함께 `changelog.d/`의 파일을 읽는다. migration은 없고 따로 할 일도 없다.
- **모델 연결을 내부 네트워크 주소로 등록할 수 있고, 그런 연결은 proxy가 사설 주소 규칙과 설치 자신의 주소 목록으로 판정한다**(JeongJaeSoon/werft#2402). owner가 API 요청에 `acknowledge_private: true`를 넣어야 저장된다. 웹 화면은 아직 이 칸을 보내지 않는다. migration은 `provider_connections.network` 칸 하나다(expand).
  - **proxy를 먼저 올린다.** 새 API는 내부 네트워크로 등록한 연결의 grant에 `allow: private`와 `deny`를 싣고, 그 표시를 읽는다고 알린 proxy에만 낸다. 옛 proxy와 새 API가 섞이면 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`에 없는 그런 연결의 세션 호출이 403(`egress_proxy_outdated`)이다. proxy를 올리면 돌아온다.
  - **Compose 배포는 내부 네트워크 등록을 쓰기 전에 DB와 metrics를 proxy가 닿지 못하게 한다.** Compose에서는 proxy와 postgres가 같은 network에 있다. API가 자기 interface 주소와 `DATABASE_URL`·`WORKER_GATEWAY_URL`·`AWS_ENDPOINT_URL`의 host를 스스로 막지만, 거기 나타나지 않는 주소(앞단 VIP, NAT 주소, Docker bridge gateway, host에 띄운 다른 서비스)는 API의 `EGRESS_PRIVATE_DENY_HOSTS`(쉼표 구분 이름 또는 IP, 포트 없음)에 적거나 방화벽으로 막는다. 포트가 붙은 항목이 있으면 API가 기동하지 않는다.
  - **Helm 배포는 egress-proxy의 NetworkPolicy에 Egress가 생긴다.** proxy는 DNS와, DB port(`networkPolicy.slack.databasePort`, 기본 5432)·metrics port(`api.metrics.port`, `metrics.port`, 기본 9464)를 뺀 TCP에만 나간다. forward 목록에 그 port의 목적지를 둔 설치는 `networkPolicy.egressProxy.restrict: false`로 끄거나 port를 옮긴다. 더 막을 port와 주소는 `networkPolicy.egressProxy.denyPorts`(53은 받지 않는다), `exceptCidrs`(DNS에도 적용된다. Pod를 ipBlock으로 맞추지 않는 CNI에서는 그 CNI의 정책을 쓴다)에 적고, 위의 host 목록은 `config.egress.privateDenyHosts`다.
  - **Helm 차트에 headless Service `<release>-api-pods`가 생긴다.** API가 모든 API Pod의 주소를 알아 내부 네트워크 연결이 다른 replica에 닿지 못하게 하는 데 쓴다. 차트는 자기 API Service 이름들을 `EGRESS_PRIVATE_DENY_HOSTS` 앞에 붙이고, Compose는 `api`를 붙인다. API는 이 이름들을 호출마다 새로 푼다.
  - **`EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`에 있는 기존 모델 연결은 API가 시작할 때 내부 네트워크 연결로 옮긴다.** 다시 확인받지 않고 receipt(`import_connection`, `by: env_import`)를 남긴다. 옮긴 연결은 새 proxy에서 loopback과 설치 자신의 주소에 닿지 못한다. 지금 그런 주소로 풀리는 연결은 옮기지 않고 전처럼 env 목록으로 동작하며, API 로그 `Connections on the private allowlist may not be registered as private`가 그 연결 id를 적는다. 그 연결은 다른 주소로 다시 만든다.
  - 내부 네트워크 연결의 호출은 API가 설치 자신의 주소를 다 모으지 못하면(배선의 이름이 풀리지 않거나 256개를 넘으면) 503으로 거절된다. 로그의 `private_deny_unavailable`로 보인다.
  - 앞선 이미지로 되돌려도 된다. 되돌린 동안 내부 네트워크로 새로 등록한 연결(env 목록 밖)의 호출은 proxy가 403으로 닫고, 데이터는 그대로다.
- **단가표에 없는 모델의 비용을 릴리스에 담긴 LiteLLM 단가 snapshot으로 세고, 거기에도 없는 모델은 "단가 미상"으로 따로 적으며, 단가 미상 토큰에 세션 상한이 생긴다**(JeongJaeSoon/werft#2387). migration `0397`이 `provider_usage`와 `provider_exchanges`에 칸을 더한다(기존 행은 고치지 않는다). 올릴 때 반드시 할 일은 없고, 아래에서 자기 설치에 해당하는 것만 본다. 올리는 순서는 이 절의 첫 항목을 따른다.
  - 지금까지 최고 단가(`priced_by=fallback`)로 세던 모델 가운데 snapshot에 이름이 있는 것은 그 단가(`priced_by=litellm`)로 센다. snapshot의 단가는 대부분 최고 단가보다 낮아서, 그런 모델의 세션 비용이 내려가고 `SESSION_COST_LIMIT_USD`에 더 늦게 닿는다. snapshot은 실행 중에 받아 오지 않는다.
  - snapshot에도 없는 모델은 `priced_by=unknown`으로 적고 **금액을 붙이지 않는다**. 지금까지는 이런 호출을 두 단가표의 최고 단가로 셌다. `cost_usd`는 0으로 적히지만 0달러가 아니라 금액 미상이라는 표시다. 이 호출은 세션 비용, `SESSION_COST_LIMIT_USD`, 예산 계정에 더해지지 않는다. 그래서 단가표에 없는 모델을 과금 연결로 쓰는 설치는 세션 비용이 내려가고, 비용 상한이 그 호출을 막지 않는다. 그 호출을 막는 것은 아래의 토큰 상한이다. 표가 이름을 아는 모델이 자기 항목의 범위를 벗어난 호출(4.6 이전 Claude 모델의 200K 초과, 긴 문맥 단가가 표에 없는 OpenAI 모델의 272K 초과)도 같다. authorizer의 경고 문구가 `Provider usage priced at the fallback rate`에서 `Provider usage has no known price`로 바뀐다(conversation call과 달성 판정의 경고도 `… has no known price`로 바뀐다). 이 문구로 로그 알림을 걸어 두었으면 고친다.
  - 요청한 모델과 답이 말한 모델이 다르고 둘 다 단가를 알면 둘 가운데 비싼 쪽으로 센다. 둘 중 하나라도 단가 미상이면 그 호출은 금액 없이 단가 미상이다.
  - 새 설정 `unknown_price_session_token_limit`(기본값 5000000, 1 이상의 정수)이 생긴다. 한 세션의 단가 미상 토큰이 이 값에 닿으면 그 세션의 다음 모델 호출이 `BUDGET_EXCEEDED`로 거절된다. **설정 > 워크스페이스 > 실행 한도** 화면이나 `PATCH /v1/installation-config`로 바꾼다. 단가 미상 호출을 막는 장치는 이 상한뿐이고, 끌 수 없다. 단가표에 없는 자체 호스팅 모델을 과금 연결(`billing`이 `none`이 아닌 연결)로 쓰는 설치는 긴 세션이 이 상한에 닿을 수 있다.
  - Datadog의 `werft.provider.fallback_pricing_count_1h`는 `unknown`과 옛 `fallback` 행을 함께 센다. `infra/datadog/conf.d/postgres.d/conf.yaml`을 복사해 쓰는 설치는 그 질의를 새 것으로 바꾼다. 바꾸지 않으면 새 `unknown` 행이 세어지지 않아 monitor가 울리지 않는다. 단가 미상 행은 금액이 없어 `werft.provider.cost_usd_1h`에 들지 않는다.
  - `GET /v1/sessions/{id}/usage`, `GET /v1/usage/summary`, `GET /v1/usage/series` 응답에 `unknown_price`(단가 미상 호출의 건수와 토큰 수, 세션 응답은 그 토큰 상한도)가 더해진다. 이 응답들의 비용(`cost.amount_usd`, `cost_usd`)은 단가를 아는 호출만의 금액이다. 응답을 엄격하게 검증하는 client는 새 칸을 받도록 고친다.
  - 되돌릴 때: 앞 버전의 API는 새 칸을 읽지 않고 그대로 돈다. 앞 버전의 API가 받은 정산은(새 버전과 함께 떠 있는 동안에도) 답이 말한 모델만으로 세고, 단가표에 없는 모델을 전처럼 최고 단가(`priced_by=fallback`)로 세며, 단가 미상으로 표시하지 않아 토큰 상한에 잡히지 않는다.
- **채널의 Slack 작업 보고 방식(`report_mode`)을 웹 콘솔에서 고르고, 고르지 않은 채널은 에이전트의 대화 rollout을 따른다**(JeongJaeSoon/werft#2384). 연결된 채널 표의 보고 방식 칸에서 기본·알림만·진행 메시지 하나·단계마다 새 글 가운데 고른다(`binding.manage`). 기본은 대화 rollout `on`이면 `progress`, `off`·`shadow`면 지금처럼 `per_step`이다.
  - migration 0395가 binding의 `report_mode`를 비울 수 있게 하고 기본값을 없앤다. 제품 코드에는 이 칸을 쓴 길이 없었으므로 저장된 `per_step`을 기본값으로 보고 비운다. SQL로 직접 넣은 `per_step`이 있었다면 그것도 비워지니, 올린 뒤 다시 고른다. `off`·`shadow` 에이전트의 보고는 그대로다.
  - 대화 rollout을 `on`으로 둔 에이전트는 올린 뒤 link와 채널 모두 값이 없는 작업을 진행 중인 것까지 `progress`로 보고한다. 턴마다 답을 원하는 채널은 단계마다 새 글을 고른다.
  - 닫힌 작업은 닫힐 때의 보고 방식을 link에 남겨, 그 뒤의 채널·rollout 변경이 닫힌 스레드에 미치지 않는다.
  - 앞선 이미지로 되돌려도 된다. 앞선 이미지(DM2 판)도 비워진 채널 값을 rollout `on`이면 `progress`, 그 밖에는 `per_step`으로 읽고, 고른 값은 그대로 읽는다. 그래서 migration이 새 이미지보다 먼저 돌면 그때부터 rollout `on` 에이전트의 고르지 않은 채널이 `progress`로 보고한다. 되돌린 동안에는 보고 방식을 바꾸는 화면이 없다.
- **Slack 작업 보고를 시작·완료·사람 필요·실패 넷으로 줄이고, 보고 방식(`report_mode`) 셋이 다르게 올린다**(JeongJaeSoon/werft#2370). binding의 기본값 `per_step`은 지금처럼 턴마다 답한다. 보고 방식을 바꾸는 화면·API는 아직 없으므로, 손으로 바꾸지 않은 설치에서는 보고가 그대로다. migration은 없고 따로 할 일도 없다.
  - `progress`는 진행 메시지 하나를 고치기만 하고, `notify_only`는 `작업을 시작했어요`를 많아야 한 줄 올린다. 둘 다 끝나지 않은 턴이 남지 않을 때 마지막으로 끝난 턴의 답을 한 번(뒤 턴이 멈춤·취소로만 끝났으면 그 앞 턴의 답), 실패한 턴마다 실패 안내를, 사람의 답이나 복구 결정을 기다리게 될 때 작업을 맡긴 사람을 멘션한 한 줄을 한 번 올린다(같은 턴에서 다시 복구 대기에 들면 다시 알리지 않는다)(승인·질문 카드를 올리는 스레드에서는 답을 기다리는 동안 카드가 그 줄이다). 턴이 끝난 뒤 엔진이 더 말한 것은 올리지 않는다. 세션이 닫히면 진행 메시지를 `작업을 마쳤어요`로 고치는 갱신을 마지막으로 남기고 link를 닫는다.
  - 진행 메시지와 시작·사람 필요 줄은 카드의 언어로 쓰고, follow-user면 작업을 시작한 사람의 언어, 없으면 영어로 쓴다. 전에는 진행 메시지가 시작한 사람의 언어만 따랐다. 실패 안내의 언어는 그대로다.
  - 대화 rollout이 `on`일 때, 멈출 것이 없는 스레드의 멈추는 낱말(`그만` 등)은 턴을 만들지 않고 스레드에도 남기지 않는다. 쓴 사람에게만 `지금 멈출 작업이 없어요.`가 보인다. 전에는 스레드에 `지금 하고 있는 작업이 없어요.`를 남겼다.
  - 앞선 이미지로 되돌려도 된다. 되돌린 동안 `progress`·`notify_only` link는 전처럼 턴마다 답한다. 이 판이 이미 건너뛴 중간 턴의 답은 다시 올리지 않는다.
- **대화 rollout이 `on`인 에이전트는 M1이 끼어들기로 판단한 글에, 부르지 않았어도 그 글의 스레드에 대화 턴으로 답한다**(JeongJaeSoon/werft#2369). 버퍼에 담긴 글 묶음은 M1이 고른 글 하나에 답하고(최상위 글이면 그 글의 스레드, 답글이면 부모 스레드), 최근 답한 스레드의 답글은 그 답글에 답한다. 채널 최상위에는 올리지 않는다. 이 턴은 답하기와 조용히 있기만 할 수 있고, 새 작업을 만들거나 넘기지 않는다. 👀를 달지 않고, 결정 없이 끝나도 다시 시도하거나 문구를 달지 않는다. 요청자가 없어 호출은 에이전트 팀 예산 계정에 잡히고, 이 호출의 예약까지 더해 팀 계정 한도의 80% 이상이 되면 거절된다. 팀 계정에 한도가 없으면 거절된다. 채널당 M1 판단 한도(기본 시간당 12회)는 그대로다. 묶음의 글은 채널이 모든 글을 들을 때(`free`)만 답하고, 최근 답한 스레드의 답글은 멘션만 들을 때(`mention`)도 답한다.
  - rollout을 `shadow`·`off`로 내리거나 binding을 철회해도 이미 시작한 턴은 계속 돌아 답할 수 있다(멘션 턴과 같다). 내림과 철회는 다음 턴부터 적용된다. 지금 멈추려면 긴급 정지를 쓴다. 긴급 정지는 그 채널의 돌고 있는 턴을 끝내고, 보내기 시작하지 않은 답을 막는다. 이미 보내기 시작한 답은 올라갈 수 있다.
  - migration 0394가 `conversation_judgments`에 nullable 칸 3개(답할 글, 낸 턴, 어떻게 끝났나)를 더한다. 행을 다시 쓰지 않고, 제약 확인과 색인 짓기는 쓰기를 막는 잠금 없이 돈다. 따로 할 일은 없다.
  - `shadow`에서도 M1 프롬프트가 바뀐다. 묶음 판단이 끼어들기로 답하면서 답할 글을 고르지 못하면 조용히 있기("답할 글을 고르지 못함", `invalid_target`)로 기록한다. 그래서 판단 목록의 이유별 수가 바뀔 수 있다. Slack에는 아무것도 올리지 않는다.
  - 되돌리기 전에 확인한다. 청하지 않은 턴은 요청자 종류 `agent`로 남는다. 대화 턴 목록 API가 있는 앞선 이미지(`v0.5.0` 뒤 `main`에서 만든 이미지)는 이 값을 몰라서, 그런 턴이 든 에이전트의 목록이 실패한다(`v0.5.0`에는 이 API가 없다). 돌아가기 전에 rollout이 `on`인 에이전트를 `shadow`나 `off`로 내리고 돌고 있는 턴이 끝나기를 기다린 뒤, DB에서 `SELECT agent_id, count(*) FROM conversation_turns WHERE requester_kind = 'agent' GROUP BY agent_id;`(읽기만 한다)를 돌린다. 결과가 비면 되돌려도 된다. 이런 턴은 rollout `on`에서만 생기고, 지금은 `on`을 켜는 제품 길(웹·API)이 없다. 그래서 보통 배포에서는 이 변경만으로 그런 행이 생기지 않는다.
  - 앞선 이미지는 새 칸을 읽지도 쓰지도 않는다. 되돌린 동안 끼어들기 판단은 전처럼 턴을 내지 않는다. 이미 낸 턴은 앞선 이미지의 끝내기 pass가 읽지 않아 답을 달지 않는다. 다만 이미 outbox에 들어간 답은 앞선 이미지도 보낸다. 다시 올리면 새 pass가 그 턴을 끝내고, 그 턴에 답하기 결정이 남아 있으면 그때 늦게 답을 단다.
- **GitHub skill 출처가 읽는 길(`access`: `installation` | `public`)을 남긴다**(JeongJaeSoon/werft#2363). migration `0393_skill_git_source_access`가 `skill_git_sources.access`(NOT NULL, 기본 `installation`, CHECK)를 더하고, 기존 행은 모두 `installation`이 된다. API 응답의 `git`에 `access`가 더해진다. 따로 할 일은 없다.
  - 이 버전에는 `public` 출처를 만드는 길이 없다. 등록은 전처럼 App이 설치된 저장소만 받는다.
  - `public` 출처는 확인 때마다 파일을 읽은 뒤 저장소가 아직 공개인지 다시 보고, 아니면 판을 쓰지 않는다. 이 확인은 이 버전부터 있다. **`public` 출처를 만드는 길이 들어온 뒤에는, 이 버전보다 앞선 이미지로 되돌리기 전에 `access = 'public'` 출처를 지운다.** 앞선 이미지는 그 확인 없이 읽는다. 그 전에는 앞선 이미지로 되돌려도 된다. 앞선 이미지는 새 열을 읽지 않는다.
- **워크스페이스 설정을 읽을 때 그 판이 모르는 키는 응답에서 빼고, 읽다가 실패하지 않는다**(JeongJaeSoon/werft#2368). 전에는 `workspaces.settings`에 그 판이 모르는 키가 있으면 그 워크스페이스의 `GET /v1/auth/me`가 실패했다(롤링 배포 중의 옛 replica, 롤백한 설치). 읽는 길(`/v1/auth/me`, 초대 수락 응답, 성과 판정 설정과 판정 큐)은 모르는 키를 응답에서 빼고 저장된 값은 지우지도 바꾸지도 않는다. 쓰는 길과 검증은 그대로 엄격하다: 모르는 키나 잘못된 값을 저장하는 요청은 거절한다. 알려진 키의 값이 잘못 저장된 행은 전처럼 읽기가 실패한다. migration은 없고 따로 할 일도 없다.
  - 이 수정이 든 판보다 앞선 판(`v0.5.0` 포함)은 아직 모르는 키에서 실패한다. 출시된 판은 모두 `achievement_judge`를 알고 `v0.4.0`·`v0.5.0`은 키 목록이 지금과 같으므로, 이 수정 이전에 저장할 수 있던 설정은 어느 출시 판에서도 읽힌다(돌아갈 수 있는 판은 설정 키와 따로 롤백 하한을 따른다). 이 수정 뒤에 설정 키를 더한 판을 쓴 설치가 이 수정이 없는 판으로 돌아갈 때는, 돌아가기 전에 그 키를 지운다.
- **대화 rollout이 `on`인 에이전트의 멘션 턴이 결정 없이 끝나면, 스레드에 "다시 해 볼게요" 한 줄을 달고 같은 글로 두 번 더 시도한다**(JeongJaeSoon/werft#2322). 두 번째 시도는 바로, 세 번째는 10초 뒤에 한다. 세 번 다 답하지 못하면 실패 문구 한 줄을 단다. 그동안 스레드는 처리 중이고, 끝나면 active로 돌아간다. 승인된 provider 호출은 시도마다 자기 원장 줄과 예산을 잡는다. 전에는 결정 없이 끝난 멘션 턴이 아무 말 없이 끝났다. migration은 없고 따로 할 일도 없다.
  - 다시 시도하지 않는 경우: 예산 계정이 호출을 거절했으면 그 계정의 문구 한 줄만 단다. 그 시도가 이미 Slack에 무언가를 남겼거나 결정을 적었으면, 또는 provider 호출의 끝 보고가 30초 안에 오지 않으면 바로 실패 문구로 간다. 다음 시도 전에 긴급 정지로 끊겼거나(기다리는 동안 정지했다 다시 켠 경우 포함), 대화 rollout이 꺼졌거나, 멘션 글이 지워졌으면 아무 말도 하지 않는다.
  - 다음 시도를 쓰려고 결정 없이 끝난 멘션 턴의 입력 사본(봉인된 입력만)을 최대 1시간 둔다. 새 작업 만들기로 끝난 턴의 사본과 같은 기한으로 지운다.
  - 앞선 이미지로 되돌려도 된다. 되돌린 동안 앞선 이미지가 끝낸 결정 없는 멘션 턴은 전처럼 아무 말 없이 끝나고, 다시 올려도 다시 시도하지 않는다. 섞여 도는 동안 이 버전의 pass가 먼저 읽은 턴은 앞선 이미지가 스레드를 돌린 뒤에도 다시 시도할 수 있다.
- **Slack 채널 듣기의 고지 승인을 없앤다. 워크스페이스 owner·admin은 승인 없이 에이전트의 대화 스위치를 `shadow`로 올리고 내린다**(JeongJaeSoon/werft#2339). API 계약이 바뀐다.
  - `POST /v1/agents/{id}/slack/notice/approve`와 `/revoke`는 콘솔에 로그인한 사람에게 본문과 상관없이 `410` `ENDPOINT_RETIRED`(`details.reason_code` `slack_notice_retired`)로 답하고 승인·스위치·receipt를 바꾸지 않는다. API 키는 403 `web_session_required`다(콘솔 전용인 것은 전과 같다). 전과 달리 대상 에이전트와 본문을 먼저 보지 않으므로, 전에 404·400·정책 403을 받던 요청도 이 403이나 410을 받는다. 로그인(401), CSRF(403), 본문 읽기(408·413) 같은 보호된 `/v1` route의 공통 검사는 그 앞에서 그대로 돈다. OpenAPI에 `deprecated: true`로 남고 다음 정리에서 지운다. 새 오류 코드 `ENDPOINT_RETIRED`가 생긴다.
  - `GET /v1/agents/{id}/slack/notice`는 모양을 지키되 `notice`는 늘 null, `state`는 늘 `no_notice`, `approvals`는 늘 빈 배열이다. 세 칸은 OpenAPI 설명에 deprecated로 적었다. 스위치는 `rollout`을, 바꿀 수 있는지는 `can_approve`를 읽는다.
  - `POST /v1/agents/{id}/slack/notice/rollout`은 더는 409(`notice_not_approved`, `no_notice`)와 `SLACK_NOT_INSTALLED`를 보내지 않는다. `on`은 전처럼 400 `rollout_on_unavailable`이다. 이 reason code들은 옛 응답을 설명하는 문서에만 남는다. `state`의 `not_installed`·`not_approved`·`reapproval_required`·`approved` 값은 schema enum에 남지만 보내지 않는다.
  - reconciler가 승인이 없거나 철회된 에이전트의 스위치를 `off`로 내리지 않는다. 승인 철회로 내려가는 일도 없다. 스위치는 사람이 바꿀 때만 바뀐다. `approve_slack_notice`·`revoke_slack_notice` receipt와 `by: reconciler`인 `set_conversation_rollout` receipt는 새로 쓰지 않는다(전에 쓴 것은 그대로 읽힌다).
  - 운영자 명령 `slack-notice.ts`의 `list`는 없어졌다(exit 2). `show --agent`는 스위치만 보이고, `set-rollout`은 승인 없이 바꾼다.
  - 채널 안내 글(모든 글을 듣는 채널에 한 번 올리는 글)은 승인 대신 스위치가 올라가 있으면 나간다. 같은 판으로 안내한 채널에는 다시 가지 않는다. 다시 알리라는 판이 오면 한 번 더 가고, 문구만 바뀐 판에는 가지 않는다.
  - migration은 없다. `slack_notice_approvals` 표와 그 행은 남고 아무도 읽거나 쓰지 않는다. 스위치 값은 바뀌지 않으므로 `off`인 에이전트는 `off`로, 승인되어 `shadow`인 에이전트는 `shadow`로 남는다.
  - **배포 전에 확인한다.** 승인이 서 있던 동안 gate는 승인을 잃은 에이전트를 바로 닫았지만, 저장된 스위치는 reconciler가 다음 pass에 내릴 때까지 올라가 있었다(승인 없는 Slack 팀이 더해짐, 살아 있는 설치가 없어짐, `RECONCILER_DRY_RUN`). 옛 gate가 닫은 것은 판단(M1)과 채널 안내였다. 버퍼에 담는 일은 저장된 스위치만 봤으므로 그런 에이전트의 버퍼에는 글이 이미 있을 수 있다. 이 버전이 올라가면 gate가 열려, 기한이 남은 그 글도 판단하고, 살아 있는 설치와 듣는 채널이 있으면 새 글도 담는다. 배포 전에 DB에서 `packages/db/src/surface/raised-without-notice-approval.sql`(읽기만 한다)을 돌리고, 계속 닫아 둘 에이전트는 `slack-notice.ts set-rollout --agent <id> --rollout off`로 내린다. 목록이 비면 할 일은 없다. 순서는 이렇다. (1) `off`로 내릴 에이전트를 내리고 쿼리를 다시 돌려 남은 것을 확인한다. (2) 이 버전을 올린다. 그 사이에는 설치·연결·스위치를 바꾸지 않는다. (3) 옛 reconciler가 모두 내려간 뒤에야 승인 없이 스위치를 올린다. 옛 reconciler가 남아 있으면(`RECONCILER_DRY_RUN`이 아닐 때) 그 pass가 그 에이전트를 다시 보고 승인이 없으면 스위치를 `off`로 내리고 담긴 글을 지운다. 앞선 이미지로 되돌려 옛 reconciler가 다시 돌 때도 같다. 설치가 없어 목록에 오른 에이전트는 gate가 열려도 설치가 되살아나기 전에는 글을 받지 않는다.
- **작업을 닫은 Slack 멈춤 글(`@봇 stop`)이 다시 처리돼도 새 멘션 턴이 되지 않는다**(JeongJaeSoon/werft#2317). 같은 글의 `app_mention`이 링크가 닫힌 뒤 오거나, 멈춤 뒤 lease를 잃은 이벤트가 다시 처리될 때 생기던 일이다. migration `0390_session_link_closed_thread_index`가 `session_links`에 닫힌 링크용 부분 인덱스를 `CONCURRENTLY`로 만든다. 쓰기를 막지 않고 따로 할 일은 없다. 앞선 이미지로 되돌려도 된다.
- **엔진이 물은 작업 공간 안의 shell 명령과 파일 쓰기에, worker가 줄을 읽어 정책이 사람에게 남긴 것을 찾지 못하면 스스로 답해 승인 카드를 만들지 않는다. push 거절 가운데 여섯 가지는 이유와 요청할 사람을 말한다**(JeongJaeSoon/werft#2334). 전에는 엔진이 허용 규칙에 없는 명령(`tee`, `curl`, `python` 등)이나 끝까지 읽지 못한 줄(`git switch -c x origin/main && cat > f <<'EOF'` 꼴)을 사람에게 물었다. 이제 worker가 그 물음에 작업 공간 정책으로 스스로 답한다(Claude 연결의 `default` 모드와 Codex 연결). 세션을 막는 것은 컨테이너 격리, egress 허용 목록, 토큰 범위, 서버의 push 관문, GitHub 브랜치 보호이고, 이것들은 바뀌지 않았다. migration은 없다.
  - 계속 사람에게 묻는 것은 셋이다. 정책의 묻기 목록에 든 명령(`sed -i`, `git -C`, `git add -f`, `git worktree`, `gh auth`, 비밀 파일 이름을 적은 읽기 등), 비밀값·`.git`·`.claude` 경로에 쓰기, 작업 공간 밖 경로. worker가 줄의 글자에서 읽어 낸 범위에서만 잡는다. 변수나 치환이 만드는 경로, glob, 스크립트와 인터프리터 코드 안의 동작은 보지 못한다. 반대로 shell이 어디에 서 있는지 줄에서 알 수 없을 때(자리를 여덟 곳 넘게 옮기는 줄 포함), 작업 공간 디렉터리 자체가 쓰기 대상일 때(`rm -rf .`), 스크립트를 너무 깊이 감쌌을 때, 묻기 목록과 대조하기에 줄이 너무 길 때는 셋이 없어도 묻는다. plan 모드, release가 Bash나 파일 도구를 deny 규칙으로 좁힌 세션, shell의 위치를 알 수 없는 호출, Codex 엔진이 더 넓은 쓰기 권한을 같이 청한 파일 변경은 전처럼 묻는다.
  - Claude 모델의 `auto` 모드는 좁게만 바뀐다. 엔진이 끝까지 읽지 못한 줄이 확실히 나뉘고 모든 부분이 허용 목록의 명령일 때만 스스로 답하고, 그 밖에는 전처럼 분류기나 사람에게 간다.
  - 엔진 허용 목록에 작업 공간 안 `touch`·`cp`·`mv`·`rm`, 패키지 관리자의 install, `pytest`, `go test`·`build`·`vet`, `cargo test`·`build`·`check`, `make`가 더해진다.
  - 도구 호출 감사(`tool_call_audits`)에 근거 `sandbox_boundary`(판정 `allow`)가 생긴다. worker가 스스로 답한 호출이다. api 이미지를 worker보다 먼저 올린다. 앞선 api는 이 값을 모르는 보고 한 건만 버리고(`tool_audit.dropped`로 센다) 이벤트는 그대로 받으므로, 순서가 바뀌어도 세션은 돌지만 그 호출의 감사 줄이 빠진다.
  - push 거절 안내: workflow 파일 push가 권한 때문에 거절되면 receipt의 `reason_code`가 `workflows_off`(에이전트 GitHub 설정이나 워크스페이스 상한에서 꺼져 토큰이 권한을 청하지 않음. 안내는 어느 쪽인지 가르지 않는다), `workflows_permission_missing`(권한을 청했는데 GitHub가 workflow 권한을 이유로 push를 거절함. App에 권한이 없다고 읽는다), `workflows_refused`(어느 쪽인지 모름)로 갈리고, 스레드 안내가 코드 대신 무엇을 누구에게 요청할지 말한다(receipt의 오류 문장은 전처럼 `push_failed`의 것이다). `default_branch`, `non_fast_forward`, `repository_not_allowed` 거절도 스레드 안내가 같은 식으로 이유를 말하고, 요청 단계에서 바로 거절되는 경우(스레드 안내 없이 도구 결과로 오류가 간다)는 도구 결과의 문장이 이유와 풀 수 있는 사람을 말한다. 그 밖의 거절은 전처럼 코드가 나온다.
  - 승인 카드로 사람을 세우던 자동화가 있다면(임의 명령에 카드가 뜨기를 기다리는 시험 등) 묻기 목록의 명령으로 바꾼다. 예: `echo x | sed -n "w out.txt"`.
- **turn이 끝난 뒤 배경 작업이 끝나며 engine이 스스로 낸 답이 그 turn의 Slack 스레드에 후속 글로 올라간다**(JeongJaeSoon/werft#2314). 답 하나(`after_turn` result 하나)마다 글 하나이고, turn의 본 글 보내기가 끝난 뒤에 간다(본 글이 요청자 한 사람에게만 보인 안내였다면 올라가지 않는다). 글 맨 앞에서 요청자를 멘션하고(사람이 요청했고 Slack 계정이 연결된 경우), "배경 작업이 끝나 이어서 알려 드립니다." 한 줄(스레드 언어)이 붙는다. 원본이 지워졌거나 승인 대기·mute된 스레드, `report_mode`가 `none`인 스레드에는 본 답과 같이 올라가지 않는다. 세션이 닫혀 스레드 링크가 닫혀도, 닫히기 전에 저장된 답의 후속 글은 닫힌 지 하루 안에 보낼 줄에 들어가면 그 스레드에 올라간다(하루는 줄에 넣는 기한이라, 그 전에 들어간 글은 보내기가 늦어지면 하루 뒤에 올라갈 수도 있다). 웹 세션 대화에는 같은 답이 앞머리 없이 보인다. migration `0389_events_after_turn_result_idx`가 `events`에 after_turn result만 담는 부분 인덱스와 `session_links`에 닫힌 링크의 `closed_at` 부분 인덱스(`session_links_recent_closed_idx`)를 `CONCURRENTLY`로 더한다. 표와 행은 바뀌지 않고 따로 할 일은 없다.
  - 올린 뒤 drain이 도는 대로, 이 버전 전에 저장된 after_turn 답(앞선 버전 #2301부터 생긴다) 가운데 아직 열린 스레드의 것은 후속 글로 한 번 올라간다. 닫힌 지 하루 안인 링크의 스레드에는 닫히기 전에 저장된 답만 올라가고, 하루가 지난 스레드와 세션 이벤트 아카이브가 옮긴 답은 올라가지 않는다.
  - 앞선 이미지로 되돌려도 된다. 앞선 이미지는 후속 글을 만들지 않고, 남은 인덱스는 쓰지 않는다.
- **배경 작업이 남은 쉬는 세션의 worker가 종료 신호(배포, 노드 정리, 컨테이너 재시작)를 받으면 5분 유예를 기다리지 않고 바로 그 작업을 멈추고 checkpoint를 찍은 뒤 끝난다**(JeongJaeSoon/werft#2321). 전에는 유예 중의 SIGTERM이 checkpoint 없이 worker를 끝내 세션이 '실패 · 복구 필요'(context gap)가 됐다. 멈추는 방법, 남는 `background_tasks_stopped` 이벤트, 다음 turn의 입력 줄은 idle 종료 때와 같다(#2301). 이 일은 drain 예산(`WORKER_DRAIN_TIMEOUT_SEC`, 종료 유예보다 12초 짧게 잘림) 안에서 하고, 그 안에 checkpoint를 찍지 못해 마지막 turn이 덮이지 않으면 전처럼 복구 결정으로 간다. worker 로그에 `worker.drain.capture_owed`가 생긴다. migration은 없고 따로 할 일도 없다. worker 이미지가 이 버전이어야 듣는다.
- **대화 rollout이 `on`인 에이전트의 멘션 턴이 열린 작업에 넘기기로 끝나면, 그 멘션 글이 같은 대화의 열린 작업에 입력으로 들어간다**(JeongJaeSoon/werft#2308). 새 작업은 만들지 않고, 작업이 실행 중이면 그 뒤에 줄을 선다. 넘길 때 같은 대화의 열린 작업인지와 글쓴이의 `session.submit`을 다시 확인한다. 다른 스레드에서 넘기면 그 스레드에 원래 스레드를 가리키는 한 줄만 달고(가리키는 작업이 바뀔 때마다 한 번), 작업 보고는 원래 스레드에만 간다. migration `0388_conversation_task_route`가 새 표 `task_thread_mirrors`와 `conversation_turns.routed_session_id`(빈 열)를 더하고, `conversation_turns_task_check`를 `NOT VALID` 뒤 `VALIDATE`로 바꾼다. 따로 할 일은 없다.
  - 앞선 이미지로 되돌려도 스키마는 맞는다. 앞선 이미지는 새 열과 새 표를 읽지 않는다. 다만 되돌린 동안 앞선 이미지가 끝낸 넘기기 턴은 효과 없이 끝나고, 이 버전을 다시 올려도 다시 처리되지 않는다. 섞여 도는 동안 앞선 API가 기록한 넘기기 결정도 대상 작업 id가 없어 효과를 내지 않는다. 그 턴의 입력이 작업에 없으면 그 멘션 글은 넘어가지 않은 것이니, 필요하면 글쓴이가 작업의 스레드에 다시 쓴다.
- **turn이 checkpoint 없이 끝나도 다음 메시지를 기다리지 않고 다시 찍는다. 쉬는 세션이 배경 작업 때문에 '실패 · 복구 필요'가 되지 않는다**(JeongJaeSoon/werft#2301). 전에는 배경 작업(배경으로 돌린 명령, dev server)이 살아 있는 채 끝난 turn의 checkpoint를 다음 turn만 찍을 수 있었다. 다음 turn 없이 worker가 idle로 끝나면 세션이 `recovery_required`(context gap)가 됐다. 이제 worker가 그 turn의 checkpoint를 turn 사이에, 늦어도 idle 종료 전에 찍는다. migration은 없다.
  - **쉬는 세션의 배경 작업은 idle 종료 때 멈춘다.** idle 시간이 찼을 때 배경 작업이 살아 있으면 worker가 5분을 더 기다린 뒤 그 프로세스를 멈추고(SIGTERM, 10초 뒤 SIGKILL), engine이 그 사실에 답하기를 최대 1분 기다렸다가 checkpoint를 찍고 끝난다. 그동안 worker 자리는 5분 남짓 더 잡혀 있다. 그 1분 안에 engine이 조용해지지 않으면 checkpoint 없이 끝나고 전처럼 복구 결정으로 간다. 세션에는 `system` 이벤트(`background_tasks_stopped`, 명령 이름만)가 남고, 다음 turn의 engine 입력 맨 앞에 같은 사실이 한 줄 붙는다. dev server는 다음 turn에서 다시 띄워야 한다.
  - checkpoint 발행이 저장소나 control plane의 일시 오류로 실패하면(`publish_failed`) worker가 같은 turn의 checkpoint를 1~15초 간격으로 다시 시도하고, 그동안 다음 메시지는 queue에 남는다. 첫 실패부터 2분이 지나면 새 재시도를 시작하지 않고(하던 시도는 마친다) 전처럼 `publish_failed`가 보이는 채로 다음 turn을 받는다.
  - 배경 작업이 끝난 뒤 engine이 스스로 낸 출력은 그 turn의 이벤트로 저장되고(`data.after_turn: true`. SSE의 `system`·`assistant`·`tool_use`·`question`·`result` 이벤트와 OpenAPI 사양에 이 칸이 더해진다), 그때 쓴 provider 비용은 그 turn을 요청한 쪽의 예산으로 센다. 전에는 어느 turn에도 속하지 않았고 비용은 세션 첫 turn의 요청자에게 갔다.
  - worker 로그에 `worker.checkpoint.committed`(`capture_kind`), `worker.checkpoint.hold_ended`, `worker.idle.background_grace`, `worker.idle.background_stopped`가 생긴다.
  - api와 worker 이미지가 모두 이 버전이어야 듣는다. worker만 이 버전이면 전처럼 다음 turn이 찍는다. turn 사이에 찍은 checkpoint의 manifest는 앞선 이미지가 읽지 못하므로, 앞선 이미지로 되돌리면 그런 checkpoint에서 쉬던 세션은 복원에 실패한다(recovery 결정으로 이어 간다).
- **`main-<12>` chart는 chart를 게시하는 commit에만 있다**(JeongJaeSoon/werft#2311). `main` 머지의 chart 설치·게시와 `k8s-smoke`는 그 push가 chart·이미지 빌드 입력·배포 파일을 바꿨거나 아직 태그가 없는 릴리스가 있을 때(판정하지 못한 때 포함)에만 돈다. `main-<12>` 이미지 게시는 바뀌지 않는다. chart로 설치하는 곳은 Images 실행에서 chart까지 게시된 commit을 고른다. 릴리스에는 영향이 없다.
- **내장 `werft` MCP의 `get_status`가 답이 나갈 자리도 보고 비공개 채널을 거른다**(JeongJaeSoon/werft#2305). 요청자가 멤버인 비공개 채널은 세션이 그 채널 자신에 답할 때나, 요청자 본인의 DM에 답하고 그 세션을 아무에게도 공유하지 않았을 때(공유 범위 `private`)만 나온다. 공개 채널·다른 비공개 채널·다른 사람의 DM에 답하는 세션, 공유한 DM 세션, 부모 대화가 없는 세션(웹·API로 시작한 독립 세션)에서는 모두 빠진다. 공유를 풀면 다시 나온다. 전에는 요청자가 멤버면 어디서든 나왔다. migration은 없고 따로 할 일도 없다.
- **대화 rollout이 `on`인 에이전트의 멘션 턴이 새 작업 만들기로 끝나면, 그 대화를 부모로 한 작업 세션 하나가 열려 그 스레드에 묶인다**(JeongJaeSoon/werft#2265). 요청 원문은 서버가 받은 멘션 글이고, 모델이 쓴 목표와 완료 조건은 해석으로만 남는다. 작업을 열 때 멘션을 판정한 Slack 주체로 `task.spawn`을 다시 판정한다. 대화 하나에 열린 작업은 3개, 에이전트 하나에 10개까지다. 넘거나 에이전트가 쓸 수 없는 저장소를 고르면 열지 않고 그 이유를 스레드에 올린다. migration `0386_conversation_task_spawn`이 `conversation_turns`에 빈 열 셋(`task_draft`, `slack_subject`, `task_effect`)을, `conversation_turn_queue`에 `input_kept_until`과 그 부분 인덱스(`CONCURRENTLY`)를 더하고 두 CHECK를 `NOT VALID` 뒤 `VALIDATE`로 바꾼다. 따로 할 일은 없다.
  - 큐는 실행 중인 턴의 입력만 봉인해 두고, 새 작업 만들기로 끝난 턴의 입력은 작업이 정해질 때까지 최대 1시간 둔다. egress 토큰은 lease 때 지운다.
  - 앞선 이미지로 되돌려도 된다. 앞선 이미지는 새 열을 읽지 않는다. 이 버전이 lease한 턴의 입력 사본(봉인된 입력만)은 앞선 이미지가 지우지 않고 남는다. 이 버전을 다시 올리면 기한이 지난 사본부터 지운다.
- **첫 turn 도중 worker가 죽은 세션을 새 세션 없이 `start_fresh`로 같은 입력부터 다시 돌린다**(JeongJaeSoon/werft#2264). 커밋된 checkpoint가 없는 세션에서는 결과를 모르는 turn을 먼저 정하지 않아도 `start_fresh`가 받아진다. 그 turn은 `cancelled`(`operator_start_fresh`)로 닫히고, 같은 입력의 새 turn이 대기열 끝에 들어간다. `start_fresh`는 그때까지의 context를 이어받지 않는다(먼저 기다리던 입력이 있으면 그 뒤에 돌고, 그 입력이 만든 context는 이어받는다). 전에는 `RECOVERY_REQUIRED`로 거절됐고, abandon 뒤에는 같은 요청을 다시 할 길이 새 세션뿐이었다. Slack 스레드에는 [새 문맥으로 계속] 버튼이 붙은 안내가 올라가고, 그 세션에 쓸 수 있는 사람이 누를 수 있다(비공개 채널이면 지금 멤버). 세션 상세에 `start_fresh_available`이 생긴다. migration은 없고 따로 할 일도 없다.
  - checkpoint가 있는 세션은 그대로다. abandon이나 confirm을 먼저 한다.
  - 다시 넣는 turn은 이미 받은 입력의 사본이다. 저장 한도와 대기열 한도로 거절하지 않고, bytes는 저장 사용량에 더한다.
  - api 이미지가 이 버전이어야 듣는다.
- **저장 한도가 거절한 Slack 입력에 저장 한도 안내가 한 줄 가고, inbox 항목이 `dropped`(`storage_limit_exceeded`)로 닫힌다**(JeongJaeSoon/werft#2280). 채널에서는 요청한 사람에게만 보이는 글, DM에서는 스레드 글이다. 전에는 "잠시 뒤 다시 시도해 주세요" 안내와 `processed`였다. migration `0385_storage_limit_drop_reason`이 `slack_inbound_events`의 drop reason CHECK를 `NOT VALID`로 다시 걸고 따로 확인한다. CHECK를 바꾸는 첫 문장 동안 `slack_inbound_events`의 읽기와 쓰기가 잠깐 기다리고, 확인하는 훑기는 쓰기를 막지 않는다. 따로 할 일은 없다.
- **slack 역할이 inbox 이벤트를 채널마다 한 줄씩, 동시에 4개까지 처리하고, DB 연결을 최대 7개 연다**(JeongJaeSoon/werft#2273). 전에는 4개였다. Helm 기본값으로 늘 열려 있을 수 있는 연결은 36개에서 39개로, compose는 24개에서 27개로 는다. slack replica를 늘렸다면 replica 하나에 7개로 다시 세어 `max_connections`와 견준다. 같은 채널의 이벤트는 전처럼 차례로 돌고, 느린 workspace 하나가 다른 workspace의 멘션을 더는 막지 않는다. migration은 없다.
- **DB 정지가 checkpoint 업로드와 겹쳐도 turn이 몇 분씩 `running`에 머물지 않는다**(JeongJaeSoon/werft#2271). egress proxy는 본문이 20초 동안 오지 않는 요청을 `503`과 `Retry-After`로 끝내고, 허용을 받아 열어 둔 upstream 연결도 닫는다. 전에는 본문이 오지 않는 업로드를 저장소가 포기할 때까지(SeaweedFS는 120초) 쥐고 있어서, 5초 정지에 turn이 4분 넘게 `running`이었다. worker는 bundle 업로드가 30초 동안 아무것도 보내지 못하고 답도 받지 못하면 끊고 다시 보낸다(3번까지, lease를 잃은 뒤에는 보내지 않는다). 이미 넘긴 바이트가 가장 느린 허용 속도(256 MiB에 5분)로 가는 데 드는 시간은 그 30초에 더한다. worker의 object store 요청은 요청마다 새 연결을 쓴다. migration은 없고 따로 할 일도 없다.
  - egress-proxy와 worker 이미지가 각각 이 버전이어야 그쪽 제한이 듣는다. 한쪽만 올려도 된다.
- **입력을 받는 트랜잭션이 저장 한도를 commit 때 확인한다. 설치 전체의 입력 수락이 트랜잭션 내내 `storage_usage` 한 행의 lock을 기다리지 않고, commit 순간에만 그 행에서 차례를 기다린다**(JeongJaeSoon/werft#2274). migration `0379_storage_charge_at_commit`이 `turns`의 charge trigger를 commit 때 도는 constraint trigger로 다시 만든다. 그 migration 동안 `turns`에 ACCESS EXCLUSIVE lock이 잠깐 걸려 읽기와 쓰기가 기다린다. 표를 훑거나 다시 쓰지는 않는다. 따로 할 일은 없다.
  - 앞선 API 이미지가 남아 있는 동안에도 한도는 정확히 지켜진다. 트랜잭션 내내 기다리는 줄은 앞선 API가 모두 내려가야 없어진다.
  - 앞선 이미지로 되돌려도 된다.
- **저장 한도 경고 지표 셋과 하루 한 번의 카운터 점검을 더한다**(JeongJaeSoon/werft#2282). metrics role이 `werft_input_storage_used_bytes`·`werft_input_storage_limit_bytes`·`werft_input_storage_limit_reached{threshold="0.8"|"1"}`를 낸다. 한도 80%에서 알리려면 `werft_input_storage_limit_reached{threshold="0.8"} == 1`에 경고를 건다. api가 매일 03:30 UTC에 카운터를 `turns`의 실제 bytes와 맞춰 보고, 다르면 `The storage counter differs from the turns` 경고 로그를 남긴다. 카운터를 고치지는 않는다. migration은 없다.
- **관리자가 채널 멤버가 아니어도 에이전트 Slack 탭의 채널 행에서 "긴급 정지"로 그 채널의 에이전트를 이유와 함께 바로 멈춘다**(JeongJaeSoon/werft#2268). 새 경로는 `POST /v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop`이고 `binding.manage` 권한이 있으면 된다. 같은 Slack team에 에이전트의 설치가 여럿이면 한 번의 정지가 그 채널의 모든 설치를 함께 멈추고, 다시 켜기도 모두를 함께 켠다. 그 채널의 돌던 turn은 `emergency_stopped`로 끝나고, 보내지 않은 글은 취소되며, checkpoint가 있는 세션은 정지된다. 멈춘 동안 그 채널의 세션은 메시지와 재개를 `403`으로 거절한다. 다시 켜려면 이유를 적는다. 다시 켜도 세션은 사람이 재개해야 이어진다. migration `0387_emergency_stop`이 `surface_bindings`에 빈 열 세 개를 더하고 CHECK 네 개에 새 값을 더한다. 줄은 다시 쓰지 않는다. 따로 할 일은 없다.
  - 앞선 이미지로 되돌리기 전에 멈춘 채널을 모두 다시 켠다. 앞선 이미지는 정지를 읽지 않아 그 채널 세션의 입력과 재개를 막지 않고, `pause_reason` `emergency_stopped`인 세션도 알아보지 못한다.
- **대화 rollout이 `on`인 에이전트가 올리는 글이 모두 AI가 쓴 글이라는 작은 회색 줄(`AI 에이전트 · Werft`)로 끝난다**(JeongJaeSoon/werft#2259). 한 턴의 결과나 요청인 글에는 `<이름> 님 요청`이 붙는다. `off`·`shadow`인 에이전트의 글은 전과 같다. migration은 없고 따로 할 일도 없다.
- **에이전트의 대화 턴 목록을 여는 데 쓸 인덱스 둘을 더한다**(JeongJaeSoon/werft#2261). migration `0383_conversation_turn_list_indexes`가 `conversation_turns`와 `session_links`에 부분 인덱스를 `CONCURRENTLY`로 만든다. 쓰기를 막지 않고 따로 할 일은 없다. 앞선 이미지로 되돌려도 된다.
- **사용량 화면의 대화 비용 읽기에 쓸 기간 조회 인덱스를 더한다**(JeongJaeSoon/werft#2257). migration `0382_conversation_calls_period_index`가 `conversation_calls`에 부분 인덱스를 `CONCURRENTLY`로 만든다. 쓰기를 막지 않고 따로 할 일은 없다. 앞선 이미지로 되돌려도 된다.
- **DB가 15초 내려가도 heartbeat 간격의 어느 때에 시작됐든 진행 중인 turn이 끝까지 간다**(JeongJaeSoon/werft#2245). worker의 heartbeat 간격이 5초에서 2초로 준다. 전에는 장애가 간격의 끝 무렵(마지막 heartbeat 뒤 약 4.2초 넘어)에 시작되면 turn이 `worker_ownership_lost`로 끝났다. lease TTL(30초)과 안전 마진(10초)은 그대로이고, migration은 없다.
  - heartbeat 트랜잭션이 worker 하나당 초당 0.2회에서 0.5회로 는다. 동시 worker 50개면 초당 25회다.
  - 약 18초를 넘는 장애에서는 전과 같이 turn이 끊기고 세션은 다음 메시지를 받는다.
  - `HEARTBEAT_TTL_SEC`의 하한이 15초 초과에서 12초 초과(안전 마진 10초 + 간격 2초)로 내려간다. 5초마다 beat하는 앞선 worker 이미지가 남아 있으면 TTL을 15초 이하로 낮추지 않는다.
  - heartbeat가 404를 받은 뒤 다시 묻는 간격도 heartbeat 간격을 넘지 않는다(1초 뒤, 그다음 2초마다).
- **쉬는 worker가 다음 입력을 기다리는 동안 api가 250 ms마다 세션 행을 잠그지 않고, 알림(LISTEN/NOTIFY)에 깨어난다**(JeongJaeSoon/werft#2275). 쉬는 worker 하나가 내던 세션 행 잠금이 초당 약 4.4회에서 0.6회(그중 0.5회는 heartbeat)로, DB commit이 초당 약 7회에서 4회로 준다. 새 메시지는 수 ms 안에 worker에게 간다. migration은 없고 worker 이미지는 바뀌지 않는다. 따로 할 일은 없다.
  - 알림은 이미 있는 LISTEN 연결(`werft:api-listen`)로 받는다. DB 연결은 늘지 않는다. 그 연결이 끊기면 다시 붙을 때(1초 뒤부터 다시 시도) 기다리던 요청을 모두 깨우고, 다시 붙지 못하는 동안에는 늦어도 5초 뒤부터 전처럼 250 ms마다 읽는다.
  - `DATABASE_URL`이 transaction 모드 pooler를 거치면 LISTEN은 성공해도 알림이 오지 않는다. 그때 쉬는 worker는 새 입력을 최대 5초 뒤에 받는다.
  - 올리는 동안 옛 이미지의 프로세스(아직 바뀌지 않은 slack 역할, scheduler 등)가 넣은 입력과 drain 요청은 알림이 없어, 새 api가 최대 5초 뒤에 worker에게 전한다. 모든 역할이 새 이미지가 되면 사라진다. 앞선 이미지로 되돌려도 된다.
- **API 권한 판정이 DB를 읽지 못하면 `403 FORBIDDEN`(`reason_code: "error"`) 대신 `503 BACKEND_UNAVAILABLE`(retryable, `Retry-After: 1`)로 답한다**(JeongJaeSoon/werft#2242). 권한이 없다는 답이 아니라 판정하지 못했다는 답이고, 이 답도 허용은 아니다. 저장소 오류가 아닌 판정 실패와 credential에 없는 scope는 전처럼 403이다. worker는 이전 세션 허용을 다시 확인하지 못하면 1·2·4초 간격으로 최대 20초 다시 묻고, 그래도 안 되면 전처럼 사람에게 묻는다. migration은 없고 따로 할 일도 없다.
  - api와 worker 이미지가 모두 이 버전이어야 듣는다. api만 앞선 버전이면 전처럼 403이고, 웹은 그 403도 계속 잠시 다시 붙는다.
  - Slack 이벤트 처리 쪽 판정은 바뀌지 않는다.
- **`recovery_required` 세션의 웹 상세 화면에 [이 턴을 버리고 이어 가기]와 [새 문맥으로 계속]이 있다**(JeongJaeSoon/werft#2256). 앞의 것은 결과를 모르는 turn이 있을 때 `abandon` 뒤 `resume`을 보내고, 뒤의 것은 `CONTEXT_GAP`일 때 `start_fresh`를 보낸다. 이제 `POST /v1/sessions/{id}/recovery-decisions`의 `abandon`·`start_fresh`는 `sessions:recover`가 없어도 그 세션에 쓸 수 있는 사람(`sessions:write`, 비공개 채널의 세션이면 지금 그 채널 멤버)이 보낼 수 있다. `confirm_completed`·`close`·`retry_restore`는 전처럼 `sessions:recover`만 보낸다. `sessions:recover`가 없는 credential의 요청은 경계가 아니라 서비스가 판정하므로, 본문이 틀리면 403이 아니라 400이다. migration은 없고 따로 할 일도 없다.
- **lease를 잃어 끊긴 채 쉬는 세션이 세션 목록·홈·에이전트 탭에서도 "중단됨"으로 보이고, 세션 목록에 "중단됨" 탭이 생긴다**(JeongJaeSoon/werft#2252). "쉬는 중" 탭과 그 숫자에서는 이 세션들이 빠진다. API는 더하기만 했다. 목록 항목에 `last_turn_cut_off`, 목록 query에 `last_turn_cut_off=true|false`, `GET /v1/sessions/counts`에 `counts.cut_off`가 생겼다. `status=idle`과 `counts.idle`의 뜻은 그대로다. migration은 없고 따로 할 일도 없다.
- **lease를 잃어 끊긴 turn 바로 뒤의 turn이 끊긴 turn의 입력을 맨 앞에 붙여 받는다**(JeongJaeSoon/werft#2251). 그 입력은 마지막 checkpoint 뒤의 일이라, 전에는 새 메시지나 끊기기 전에 기다리던 메시지로 이어 가면 엔진이 그 요청을 모른 채 돌았다. 앞의 요청이 중간에 끊겼다는 한 줄이 그 앞에 붙는다. 화면과 API의 `message`는 보낸 그대로이고, 새 필드 `prepended_turn_id`(turn 조회·목록)가 붙인 turn을 가리킨다. 원문이 지워졌거나 [이어서 하기]로 생긴 turn이면 붙이지 않는다. migration `0376_cut_off_turn_prepend`가 `turns`에 빈 열 두 개(`prepended_turn`, `prepend_skip_reason`)를 더한다. 따로 할 일은 없다.
  - 앞선 이미지로 되돌려도 된다. 앞선 이미지는 이 열을 읽지도 쓰지도 않고, 전처럼 붙이지 않는다.
- **대화 턴 큐가 끝난 턴을 잊는 조회에 쓸 인덱스를 더한다**(JeongJaeSoon/werft#2262). 대화 턴이 많이 쌓인 설치에서 턴을 집어 가는 호출이 쌓인 행 수만큼 느려지던 것을 고친다. migration `0377_conversation_turn_queue_ended_idx`가 `conversation_turn_queue`에 부분 인덱스를 `CONCURRENTLY`로 만든다. 쓰기를 막지 않고 따로 할 일은 없다. 앞선 이미지로 되돌려도 된다.
- **대화 턴 큐를 기다리는 api가 250 ms마다 DB를 읽지 않고 알림(LISTEN/NOTIFY)에 깨어난다**(JeongJaeSoon/werft#2269). 턴을 집어 가는 지연이 평균 약 100 ms에서 수 ms로 줄고, 쉬는 런타임 하나가 내던 초당 4번의 큐 트랜잭션이 5초에 한 번이 된다. migration은 없다.
  - 대화 런타임을 켠 api는 replica마다 DB 연결을 하나 더 쓴다(`werft:api-listen-turns`). `max_connections` 예산에 더한다.
  - `DATABASE_URL`이 transaction 모드 pooler를 거치면 알림이 오지 않는다. 그때 api는 경고 `Conversation turn notices do not arrive on the listening connection`을 한 번 남기고 전처럼 250 ms마다 읽는다. 따로 할 일은 없다.
  - 올리는 동안 옛 이미지의 프로세스(아직 바뀌지 않은 slack 역할 등)가 넣은 턴은 알림이 없어, 새 api가 최대 5초 뒤에 집는다. 모든 역할이 새 이미지가 되면 사라진다. 앞선 이미지로 되돌려도 된다.
- **lease를 잃어 끊긴 turn이 웹 세션 화면에 "중단됨"과 안내, [이어서 하기] 버튼으로 보인다**(JeongJaeSoon/werft#2246). 새 경로 `POST /v1/sessions/{id}/turns/{turn_id}/continue`가 그 버튼이다. Slack 안내의 버튼과 같아서, 어디서 몇 번 눌러도 turn은 하나만 생긴다. 끊긴 turn 뒤에 다른 turn이 이미 있으면 버튼은 아무것도 넣지 않고 `409 CONTROL_SUPERSEDED`로 답한다. 이전에는 끊기기 전에 대기열에 있던 글 뒤에도 turn을 하나 더 만들었다. migration은 없고 따로 할 일도 없다.
- **대화 rollout이 `on`인 에이전트의 멘션 턴 스레드가 "처리 중"에 남던 두 경우를 고쳤다**(JeongJaeSoon/werft#2239). 첫째는 새 턴을 위해 다시 보낸 "처리 중"을 Slack이 받지 않은 경우, 둘째는 턴이 도는 중에 대화 기록을 지운 경우다. migration `0374_mention_thread_statuses`가 빈 표 `mention_thread_statuses`를 만든다. 따로 할 일은 없다.
  - 앞선 이미지로 되돌려도 된다. 앞선 이미지는 이 표를 읽지 않으므로 남은 줄을 보내지 않는다. 그 스레드는 다음 멘션 턴이 끝나거나 Slack이 한 시간 뒤 "처리 중"을 스스로 내릴 때 돌아온다. 남은 줄은 다시 올린 이미지가 보낸다.
- **DB가 잠깐(약 20초 안) 내려가도 진행 중인 세션이 `recovery_required`가 되지 않는다**(JeongJaeSoon/werft#2234). egress 권한 판정이 DB를 읽지 못하면 거절이 아니라 `503`과 `Retry-After`로 답한다. 이 답도 허용은 아니다. 그 동안 egress proxy는 모델 호출을 최대 20초 쥐고 다시 묻고, worker는 transcript batch를 버리지 않고 lease를 내려놓을 때까지 다시 보낸다. 전에는 15초 장애에 turn이 `api_error`로 끝나고 세션이 `CONTEXT_GAP`으로 묶였다. migration은 없고 따로 할 일도 없다.
  - api, egress-proxy, worker 이미지가 모두 이 버전이어야 듣는다. 하나가 앞선 버전이면 그 부분은 전과 같이 동작한다.
- **대화 rollout이 `on`인 에이전트의 멘션 턴이 답하기·새 작업 만들기·열린 작업에 넘기기로 끝나면, 부른 글에 👀가 하나 달린다**(JeongJaeSoon/werft#2231). migration은 없다. 조용히 있기와 결정 없음에는 달지 않는다. 같은 글에는 한 번만 단다.
  - 앱이 `reactions:write`를 받지 않은 설치(재승인 전)는 달지 않고 답은 그대로 나간다. 반응을 보려면 콘솔 Slack 탭에서 **다시 승인**한다. rollout `on`은 아직 시험 스택에서만 켜므로 보통 설치에는 달리지 않는다.
  - 앞선 이미지로 되돌려도 된다. 이 버전이 넣는 `reaction` 줄은 #2222 이후 이미지만 보내므로, 보내지 않은(`pending`) `reaction` 줄이 남은 채 그보다 앞으로 되돌리지 않는다.
- **대화 rollout이 `on`인 에이전트의 멘션 턴이 답하기로 끝나면, 그 답이 그 스레드에 한 번 올라간다. 끝에 AI가 쓴 글이라는 작은 회색 줄(`AI 에이전트 · Werft · <이름> 님 요청`)이 붙는다**(JeongJaeSoon/werft#2230). migration `0372_slack_outbox_conversation_reply`가 `slack_outbox`에 nullable 칸 `conversation_turn_id`를 더하고(기본값이 없어 줄을 다시 쓰지 않는다), 종류 CHECK에 `conversation_reply`를, 그 줄은 세션이 없고 늘 스레드 안이라는 CHECK를 더한다. 따로 할 일은 없다.
  - 맨 위 글을 멘션했으면 그 글의 스레드에 단다. 보내는 곳은 턴 기록의 스레드이고, 모델이 적은 채널은 쓰지 않는다. 보내기 전에 그 턴의 출처 글이 지워지면 줄은 `voided_by_delete`로 끝나고 아무것도 나가지 않는다. 답하기 외의 결정은 아직 아무것도 올리지 않는다.
  - 앞선 이미지로 되돌려도 그 이미지가 쓰는 줄은 새 CHECK를 지나간다. 다만 앞선 이미지의 sender는 `conversation_reply` 줄을 보내지 못하고 그 줄에서 보내기 pass가 오류로 끝나므로, 보내지 않은(`pending`) `conversation_reply` 줄이 남은 채 되돌리지 않는다. rollout `on`은 아직 시험 스택에서만 켜므로 보통 설치에는 이 줄이 생기지 않는다.
- **에이전트 Slack 탭의 판단 기록(`GET /v1/agents/{id}/slack/judgments`)이 비공개 채널의 기록도 owner·admin·그 에이전트의 관리자에게 보인다**(JeongJaeSoon/werft#2227). 전에는 지금 그 채널의 멤버만 봤다. 이제 판단 수, speak 비율, 이유 코드, 최근 목록과 글 링크가 멤버 여부와 상관없이 나온다. 글 본문은 어디에도 없고 링크는 Slack에서 그 글을 읽을 수 있는 사람에게만 열린다. 판단 기록을 볼 권한(`judgment.read`)이 없는 사람과 API 키는 전과 같이 거절된다. migration은 없고 따로 할 일도 없다.
- **에이전트 모델 자동 이동이 실패하면 웹 에이전트 화면에 무엇이 실패했고 무엇을 하면 되는지가 보인다**(JeongJaeSoon/werft#2223). migration `0370_model_migration_failure`가 `agents`에 nullable 칸 셋을 더한다(기본값이 없어 줄을 다시 쓰지 않는다). 따로 할 일은 없다. 실패는 api 로그 `Agent could not move to the next model`에도 그대로 남는다.
  - 앞선 이미지로 되돌리면 그 이미지는 이 칸을 읽지도 쓰지도 않고, 그 이미지가 활성화하면 남은 기록은 더는 보이지 않는다. 다시 올린 뒤 다음 자동 이동 시도가 실패하면 다시 기록된다.
- **에이전트 Slack 앱이 bot scope `reactions:write`를 받는다. 이미 설치한 앱은 Slack 관리자가 다시 승인해야 한다**(JeongJaeSoon/werft#2222). migration `0369_slack_outbox_reaction`이 `slack_outbox`의 종류 CHECK에 `reaction`을 더한다. 줄을 고치지 않는다.
  - 에이전트가 답할 메시지에 👀 하나를 다는 데 쓸 scope다. 이 버전은 아직 반응을 달지 않는다. 사람이 단 이모지는 읽지 않고, `reaction_added` 이벤트도 받지 않는다.
  - 올린 뒤 api가 시작하면 기존 앱마다 콘솔 Slack 탭에 "Slack 재승인 필요"가 뜬다. 앱은 그대로 동작한다. **다시 승인**은 manifest를 보낸 뒤 Slack 동의 화면으로 간다. 워크스페이스의 설정 토큰이 살아 있어야 한다.
  - 앞선 이미지로 되돌려도 된다. 이 버전은 `reaction` 줄을 넣지 않는다. 앞선 이미지의 sender는 `reaction` 줄을 보내지 못하고 그 줄에서 보내기 pass가 오류로 끝나므로, 반응을 다는 버전부터는 `reaction` 줄이 남은 채 이 버전보다 앞으로 되돌리지 않는다.
- **Kubernetes 업그레이드 전 검사(`upgrade-check`)가 그 upgrade로 끝나는 worker의 세션을 `affected`에 `worker_ends`로 올린다. worker에 주는 gateway 주소가 바뀌는 upgrade는 slot을 쥔 worker가 있으면 `proceed`가 아니라 `refused`로 멈춘다**(JeongJaeSoon/werft#2221). migration은 없다.
  - 해당하는 것은 `v0.4.0` 이하 chart에서 올리는 설치다. 그 chart의 worker는 gateway를 3000번으로 부르고, 이후 chart는 3200번을 준다. 지금까지는 검사가 `proceed`, `affected []`를 냈고 돌던 worker는 올린 뒤 heartbeat 404로 끝났다.
  - 고르는 것은 worker가 claim했고 아직 slot을 쥔 launch의 세션 전부다. 쉬는 worker도 든다. slot이 풀린 뒤 다시 돌리거나, 목록을 `upgrade.approvedSessions`에 그대로 넣는다. 승인한 세션의 worker는 올린 뒤 끝난다.
  - `helm rollback` 전에 검사를 직접 돌리는 명령에 `UPGRADE_DEPLOYED_WORKER_GATEWAY_URL`(지금 scheduler의 `WORKER_GATEWAY_URL`)과 `WORKER_GATEWAY_URL`(되돌릴 revision의 scheduler 값)을 더한다. 배포된 worker 이미지가 있는데 둘 중 하나가 없으면 `check_failed`다. chart의 hook은 둘 다 넘기므로 `helm upgrade`에는 할 일이 없다.
  - 검사가 읽는 것은 gateway 주소 변경뿐이다. scheduler가 격리 계약이 달라진 worker를 교체하는 경우와 대상이 철회한 이미지의 worker는 `worker_ends`로 오르지 않는다.
- **lease를 스스로 내려놓고 끝난 worker의 turn은 `failed`(`worker_ownership_lost`)로 끝나고, 세션은 `recovery_required`로 가지 않는다**(JeongJaeSoon/werft#2218). migration은 없고 따로 할 일도 없다.
  - 조건은 둘 다다. scheduler가 그 worker의 exit code 75를 보았고, 그 lease가 만료됐다. 하나라도 없으면 지금대로 turn은 `outcome_unknown`이고 세션은 operator 결정을 기다린다.
  - 그 exit의 정리는 lease가 끝날 때까지 늦어진다. 기다리는 시간은 `HEARTBEAT_TTL_SEC`를 넘지 않고, 그동안 scheduler 로그에 `Worker gave its lease up; exit settles once the lease runs out`가 pass마다 남는다.
  - 끊긴 turn은 자동으로 다시 돌지 않는다. Slack 스레드의 "이어서 하기" 버튼이나 새 메시지가 마지막 checkpoint에서 이어 간다. 그 checkpoint 뒤에 turn이 한 일은 사람이 확인한다.
  - 새 API 오류 코드 `WORKER_OWNERSHIP_LOST`가 그 입력의 receipt와 세션 status 이벤트에 나온다. `recovery_required` 세션 수나 `outcome_unknown` turn 수에 경보를 걸었다면, 이 경우는 이제 거기에 잡히지 않는다.
- **"이 세션 동안 허용"이 그 허용을 준 사람의 권한에 묶인다. 세션 허용은 control-host와 worker 이미지를 둘 다 이 버전으로 올려야 동작한다**(JeongJaeSoon/werft#2208). migration `0365_pending_session_allow_subject`가 `pending_requests`에 칸 `session_allow_subject` 하나를 더한다.
  - 규칙에 맞는 호출마다 worker가 control-host에 묻고(`/internal/worker/session-allow`), 허용을 준 사람이 지금도 `session.approve`를 통과하는지(비공개 채널 세션이면 지금 채널 멤버인지) 다시 판정한다. 통과하지 못하면 그 호출부터 카드가 다시 뜬다. 다시 판정한 결정은 결정 기록에 그 tool call id로 남는다.
  - 엔진이 그 호출에 같은 규칙을 제안할 때만 허용으로 친다. 다른 규칙을 제안하는 호출, 올리기 전에 준 세션 허용, 세션이 다른 worker에서 이어진 뒤의 호출은 다시 묻는다. 답을 기다리는 동안 다른 worker로 넘어간 요청에 준 허용만 이어받은 worker가 들고 간다.
  - 이 버전보다 오래된 worker 이미지에는 답과 재개 grant에서 `remember`를 빼고 보낸다. 그 이미지에서 "이 세션 동안 허용"은 그 호출 한 번만 허용한다. 올리기 전에 오래된 worker의 엔진에 이미 들어간 규칙은 그 worker가 끝날 때까지 남는다.
  - control-host만 v0.5.0으로 되돌리면 새 worker는 묻는 경로가 없어 규칙에 맞는 호출마다 카드를 다시 띄운다. 칸은 남아도 v0.5.0은 읽지 않는다.
- **모델 안내가 사람에게 DM으로 가지 않고, 세션에 Slack 스레드가 있으면 그 스레드에 한 번 올라간다**(JeongJaeSoon/werft#2217). 스레드가 없으면 웹 콘솔의 세션 기록에만 보인다. 에이전트 단위의 모델 자동 이동 안내는 Slack에 가지 않는다. migration은 없고 따로 할 일도 없다.
  - api가 시작할 때마다 앞선 릴리스가 사람에게 쓴 모델 안내 줄을 정리한다. 보내지 않은 줄은 스레드가 있으면 그리로 옮기고, 나머지는 지운다. 수는 로그 `Model notices taken off people's direct messages`에 남는다([모델 안내를 사람에게 바로 보내지 않는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#모델-안내를-사람에게-바로-보내지-않는-릴리스)).
  - CHECK `slack_outbox_channel_check`는 그대로 모델 안내를 받으므로 앞선 이미지로 되돌려도 된다. 그 이미지가 쓴 사람 앞 줄은 이 릴리스가 보내지 않고 `failed`(`user_channel`)로 끝낸다.
- **설정 > 연동 > Slack에서 이벤트 입구 주소를 바꿔 저장하면, 이미 만든 에이전트 Slack 앱 모두에 새 주소를 보낸다**(JeongJaeSoon/werft#2209). migration은 없고 따로 할 일도 없다. 올린 뒤 앱마다 '다시 확인'을 누르지 않아도 된다.
  - 모든 워크스페이스의 앱에 보내므로, 그 워크스페이스의 설정 토큰이 살아 있어야 한다. 보내지 못한 앱은 저장 결과에 이유와 함께 남고 예전 주소를 그대로 쓴다. 그 자리의 "보내지 못한 앱 다시 보내기"나 에이전트 Slack 탭의 다시 확인으로 다시 보낸다.
  - 저장은 Slack의 `Retry-After`를 기다리지 않는다. 한 워크스페이스에 앱이 많아 Slack이 막으면 일부가 `slack_refused`로 남으니, 잠시 뒤 다시 보낸다.
  - 저장의 답은 20초까지만 기다린다. 그때까지 Slack이 답하지 않은 앱은 "답 기다리는 중"으로 보이고, 결과는 답이 온 뒤 에이전트 Slack 탭에 나온다.
- **비공개 채널에서 요청자가 나간 도구 권한·질문 카드도 지금 채널 멤버가 답한다**(JeongJaeSoon/werft#2197). migration은 없고 따로 할 일도 없다.
  - 그 요청을 낸 턴의 사람(사람이 없으면 세션을 맡은 사람)이 세션의 비공개 채널을 모두 나가면, 카드에 "요청자가 채널을 나갔어요"가 붙고 `session.approve`를 가진 지금 채널 멤버가 답할 수 있다. 답한 사람은 `pending_requests.answered_by`에 남는다. 다시 들어오면 표시가 사라지고 원래 규칙으로 돌아간다. 공개 채널은 그대로다.
  - 요청자가 나간 뒤의 도구 권한 카드에서도 "이 세션 동안 허용"을 쓸 수 있고, 그 허용은 누른 멤버에게 묶인다(아래 JeongJaeSoon/werft#2208).
  - 멤버인지 확인하지 못하면 원래 규칙을 쓰고 로그 `Pending request's requester channel membership unconfirmed`(event `pending.requester_left.unconfirmed`)를 남긴다. push 카드의 로그는 그대로다.
  - v0.5.0으로 되돌리면 이미 붙은 표시는 그 카드가 다음에 다시 그려질 때(답·만료 등) 사라지고, 그동안 멤버가 누르면 v0.5.0 규칙대로 거절된다.
- **쓰지 않는 표 `agent_engine_settings`·`workspace_engine_settings`를 행째 지운다**(JeongJaeSoon/werft#2182). migration `0357_drop_engine_settings`가 지운다. 두 표에는 워크스페이스·에이전트의 실행 규칙이 들어 있었고, `v0.4.0`부터 어느 릴리스도 읽거나 쓰지 않았다. 마지막으로 읽은 릴리스는 `v0.3.0`이므로 지원 창 안의 이미지는 영향이 없다. 다만 `v0.3.0` 이하에서 저장한 규칙의 행이 남아 있을 수 있다. 행이 있으면 migrate 로그 `db.migrate.notice`에 표마다 지운 행 수가 남는다(`0357: dropped rows: …`). 그 행이 필요하면 올리기 전에 백업한다. 0357 아래로 스키마를 내려도 행은 돌아오지 않는다([업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#엔진-설정-표-둘을-지운-릴리스)).
- **Slack 역할의 스위치 `SLACK_ROLE_CLOSE_LINKS`의 기본이 `true`로 바뀐다. 닫힌 세션의 Slack 스레드에 다시 멘션하면 그 세션으로 가지 않는다**(JeongJaeSoon/werft#2180). link가 닫힌 뒤의 그 멘션은 대화 rollout이 `off`·`shadow`면 새 세션을 열고, `on`이면 대화 턴이 되어 턴이 `spawn_task`로 정할 때 새 세션이 열린다. migration은 없다. 끈 채로 두려면 slack 역할에 `SLACK_ROLE_CLOSE_LINKS=false`를 준다(Compose는 같은 이름, Helm은 `slack.extraEnv`).
  - 올린 뒤 slack 역할의 outbox pass가 닫힌(`closed`) 세션의 스레드 연결을 마지막 보고 줄을 넣은 뒤 닫는다. 올리기 전에 닫힌 세션의 연결도 같은 규칙으로 한 pass에 `SLACK_ROLE_BATCH_SIZE`개씩 닫힌다. 멈춘 세션(`stopped`·`paused`·`recovery_required`)과 폐기된 연결은 닫지 않는다.
  - 닫는 사유(`closed_reason`)는 v0.5.0과 같다. 소유자가 세션을 닫았으면 `completed`, 운영자 복구 닫기와 에이전트 릴리스가 없어 정리로 닫힌 세션은 `abandoned`다. 세션에 취소·실패 닫힘이 생기면 `cancelled`·`failed`를 쓴다.
  - 닫힌 연결은 이력으로 남고 되살아나지 않는다. v0.5.0으로 되돌려도 이미 닫힌 연결은 닫힌 채로 남고, 그 스레드의 다음 멘션은 새 세션이 된다. v0.5.0에도 같은 닫기가 스위치 뒤에 있으므로, 되돌린 뒤 닫기를 멈추려면 `SLACK_ROLE_CLOSE_LINKS=false`를 주거나 Compose 파일도 v0.5.0의 것으로 되돌린다. 이 릴리스의 `infra/compose.core.yml`은 값을 주지 않으면 `true`를 넘기므로 이미지만 되돌리면 닫기가 계속된다. Helm은 이 값을 기본으로 넘기지 않아 이미지를 되돌리면 꺼진다.
- **api가 기동할 때 콘솔이 만든 에이전트 Slack 앱마다 manifest를 받아 보고(`apps.manifest.export`), bot 이벤트만 모자라면 manifest 전체를 다시 보낸다. 설정 토큰이 살아 있어야 보낸다**(JeongJaeSoon/werft#2191). migration `0361`이 `slack_apps`에 nullable 칸 `manifest_sync_error`·`manifest_sync_checked_at`를 더한다. 표나 칸을 지우지 않는다.
  - 설정 토큰이 없거나 만료됐으면 Slack을 부르지 않고, 콘솔 Slack 탭의 앱 칸에 "갱신 필요"와 사유를 띄운다. 토큰을 다시 넣고 다시 확인을 누르면 그때 보낸다. 뒤에서 다시 시도하지 않는다. 다시 시도하는 때는 다음 기동이나 다시 확인이다.
  - 여러 api replica가 함께 떠도 10분 안에는 한 replica만 앱을 확인한다. Slack이 `Retry-After` 120초 이하로 막으면 앱마다 한 번만 기다리고, 그보다 길거나 두 번째면 갱신 필요로 남긴다.
  - bot scope가 다르거나 user scope가 있는 앱과 이벤트 구독이 꺼진 앱은 건드리지 않는다.
  - `GET /v1/agents/{agent_id}/slack/app` 응답에 `manifest_sync` 칸이 더해진다.
- **bot scope가 는 manifest는 api 기동 때 보내지 않고, 콘솔 Slack 탭의 앱 칸에 "Slack 재승인 필요"와 다시 승인 버튼을 띄운다**(JeongJaeSoon/werft#2212). migration `0366`이 `slack_apps`에 nullable 칸 `bot_scopes`를 더한다. 표나 칸을 지우지 않는다.
  - 설치가 받은 scope를 기록하고, 기동할 때마다 bot token으로 `auth.test`를 불러 다시 읽는다. 올리기 전에 한 설치는 첫 기동 뒤에 채워진다. 읽지 못한 동안은 재승인 안내를 띄우지 않는다.
  - 버튼은 manifest를 보내고(`apps.manifest.update`) Slack의 재설치(OAuth) 화면으로 옮겨 간다. 재승인 전에는 새 scope가 필요한 기능만 꺼진다.
  - `GET /v1/agents/{agent_id}/slack/app` 응답에 `reauthorization` 칸이 더해진다.
- **이 버전의 worker 이미지로 도는 모든 세션에 내장 MCP 서버 `werft`가 붙고, workspace MCP 서버 이름 `werft`가 예약된다. 이미 그 이름으로 등록한 workspace MCP 서버는 세션에 붙지 않는다**(JeongJaeSoon/werft#2192). migration은 없다. 내장 서버는 에이전트·workspace의 어떤 설정으로도 끌 수 없다.
  - `werft`라는 이름의 workspace MCP 서버를 쓰던 설치는 그 서버를 다른 이름으로 다시 등록한다. 도구 이름(`mcp__werft__…`)도 새 서버 이름을 따르므로, 그 이름을 적은 도구 정책도 함께 고친다. 올린 뒤에는 그 서버의 도구가 세션에 나오지 않는다. 올리기 전에 그 서버와 함께 찍힌 checkpoint는 그대로 복원된다.
  - 새 등록에서 이름 `werft`는 `github`·`browser`·`memory`와 같이 거절된다. release의 도구 정책 `per_tool`에 `mcp__werft__`로 시작하는 이름을 적으면 release를 만들 수 없다.
  - worker 이미지는 이 절 첫 항목의 순서에서 마지막에 올린다. 앞선 버전의 worker 이미지로 도는 세션은 지금처럼 돌고 내장 서버를 받지 않는다(새 worker가 capability `werft_mcp`를 알릴 때만 붙는다). checkpoint는 어느 쪽 worker에서 찍었든 다른 쪽에서 그대로 복원된다.
- **워크스페이스 MCP 서버 등록은 env 허용 목록 없이 주소로 검사된다. 어드민이 등록한 공개 https 서버는 `EGRESS_CREDENTIAL_ALLOWLIST`를 바꾸거나 다시 배포하지 않아도 세션에서 호출된다**(JeongJaeSoon/werft#2332, JeongJaeSoon/werft#2340, JeongJaeSoon/werft#2367). migration은 없고 env 기본값도 바뀌지 않는다.
  - 등록과 탐색은 주소를 검사한다(OAuth 등록은 서버와 인가 서버 탐색도 함께 한다). https 주소가 IP면 `url_invalid`, 공개 host가 풀린 주소 중 하나라도 공개가 아니면(사설, loopback, link-local, metadata 등), 또는 사설 목록의 host가 사설 주소로만 풀리지 않으면 `address_not_allowed`이다. 이름이 풀리지 않으면 `mcp_unreachable`(503)이다. 이 경로는 `credential_allowlist_unset`과 `host_not_allowed`를 더 내지 않는다. 웹의 그 두 사유 문구는 옛 API가 도는 동안을 위해 한 릴리스 남기고 다음 릴리스에 지운다. 등록 화면의 도움말과 `endpoint_not_allowed` 문구는 새 규칙으로 바뀐다.
  - **proxy를 먼저 올린다.** 새 API는 grant에 등록된 서버 표시(`allow: public_https`)를 싣고 새 proxy만 그 표시를 따른다. 옛 proxy와 새 API가 섞이면 `EGRESS_CREDENTIAL_ALLOWLIST`와 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST` 어디에도 없는 host의 서버는 등록, 인증, 도구 목록은 되지만 세션의 호출이 403이고 `call_mcp` receipt 사유가 `egress_proxy_outdated`다. 403의 기준은 API에 설정된 두 목록이다. 그 목록에 있는 host의 서버는 이 분기를 지나, 옛 proxy 자신의 목록으로 전처럼 판정된다. proxy를 올리면 돌아오고 데이터는 바뀌지 않는다. 되돌리면 API의 두 목록 어디에도 없는 서버와, API 검사를 지나도 옛 proxy의 목록에 없는 서버의 호출이 멈춘다.
  - 운영자가 잃는 것은 어드민이 MCP 서버로 등록할 공개 host를 env로 미리 정하는 손잡이다. 사설 주소나 http의 서버는 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`에 둔 host만 되고, metadata 주소는 그 목록에서도 막힌다. `EGRESS_CREDENTIAL_ALLOWLIST`는 provider, 저장소, 패키지 registry, object store, 모델 연결에 계속 쓰인다. 모델 연결의 endpoint 검사는 이 변경에 들어 있지 않다.

## v0.5.0

`v0.4.0` 뒤 `main`에 들어간 변경이다. api가 `/internal`을 공개 포트 3000이 아니라 새 포트 3200에서만 받고, Kubernetes chart의 Codex sandbox 설치기가 기본으로 꺼지며 값이 `codexSandbox.provider`로 바뀌고, 첫 owner 설정 링크를 만드는 명령이 바뀐다. 로그인 경로에 IP·계정별 시도 한도가 생긴다. Slack 대화 층에는 판단 버퍼의 상한과 묶음, 대화 턴 기록, M1 판단 기록이 더해지지만, 게시된 고지 판이 없어 어느 에이전트의 대화 스위치도 `shadow`로 오르지 않는다. `WORKER_GATEWAY_URL`·`EGRESS_PRIVATE_ALLOWLIST`를 직접 준 설치는 값을 고치지 않으면 세션이 시작하지 않고, `codexSandbox.installer.enabled`가 남은 values는 render가 멈추고, 옛 `setup-link.ts`를 부르는 스크립트는 실패하므로 minor 버전을 올린다. migration `0338`–`0354`는 표나 칸을 지우거나 이름을 바꾸지 않는다. 그래도 올리기 전에 DB를 백업하고 아래 "운영자가 할 일"을 모두 읽는다.

### 운영자가 할 일

- **api가 `/internal`(worker·대화 런타임이 부르는 경로)을 공개 포트 3000이 아니라 새 포트 3200(`INTERNAL_API_PORT`)에서만 받는다. 3000번으로 온 `/internal`은 404다**(JeongJaeSoon/werft#2165). migration은 없다. 3000을 터널이나 proxy로 열어도 `/internal`은 따라 열리지 않는다.
  - Compose: 기본값을 쓰는 설치는 할 일이 없다. scheduler·대화 런타임의 `WORKER_GATEWAY_URL`은 `http://api:3200`, egress proxy와 api의 `EGRESS_PRIVATE_ALLOWLIST`는 `api:3200,host.docker.internal:3200`이 기본이다. 3200은 호스트에 묶지 않는다. 두 값을 직접 준 설치는 `api:3000`을 `api:3200`으로 바꾼다. 바꾸지 않으면 새 worker가 gateway에 닿지 못해 세션이 시작하지 않는다.
  - Helm: api에 ClusterIP Service `<fullname>-api-internal`(3200)이 생기고, `WORKER_GATEWAY_URL`과 `config.egress.privateAllowlist`의 기본값이 그쪽을 가리킨다. `config.egress.privateAllowlist`를 직접 준 설치는 `<fullname>-api:3000`을 `<fullname>-api-internal:3200`으로 바꾼다. NetworkPolicy는 3200에 egress-proxy만 들이고(`networkPolicy.worker.allowDirectGateway`면 worker도), `networkPolicy.api.ingressFrom`을 준 설치의 3000에는 egress-proxy가 더는 자동으로 들어가지 않는다.
  - compose 파일이나 chart는 통째로 적용한다. egress proxy의 설정(allowlist)은 control-host와 함께, 또는 그보다 먼저 적용한다. proxy 설정을 손으로 고쳐 쓰는 설치는 allowlist에 `api:3200`을 더한다. allowlist가 옛 값으로 남으면 proxy가 worker의 gateway 호출을 403(`destination is not allowlisted`)으로 거절해 세션이 시작하지 않는다. 이때 scheduler 로그 `Launch attempt failed; retrying after a backoff`의 `error`와 입력의 `LAUNCH_FAILED` 사유가 `the egress proxy refused the worker's bootstrap-claim`으로 원인을 말하고 [업그레이드 문서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose/#worker-gateway를-3200-포트로-옮긴-릴리스)의 주소로 끝난다(JeongJaeSoon/werft#2176).
  - 올릴 때 돌고 있던 worker는 앞선 주소(3000)로 gateway를 부르므로 gateway 호출이 실패한다(새 api의 404, 또는 새 proxy의 거절 403). 세션이 돌지 않을 때 올린다.
- **api가 경로에 `%5C`(대소문자 무관)가 든 요청을 라우팅 전에 본문 없는 400으로 거절하고 warn 줄(`api.request.rejected_ambiguous_path`, 누적 수 `rejected_ambiguous_path_total`)을 남긴다**(JeongJaeSoon/werft#2146). 공개 포트, egress authorizer, telemetry ingest, 운영자 대화 턴 socket 모두에 걸린다. query의 `%5C`와 경로의 `%2F`는 그대로 받는다. Bun은 원문 `\`를 `/`로 바꾸고 `..`를 접은 뒤 처리기에 넘기므로(`/x/..\internal/x` → `/internal/x`) api는 원문 백슬래시를 가려내지 못한다. 앞단 proxy에서 경로 접두사로 막는 설치는 proxy가 `\`나 `%5C`가 든 경로를 400으로 막게 한다. `/internal` route는 지금도 route마다 bearer를 요구한다.
- **`EXECUTION_WORKSPACE_QUOTA=off`가 "quota 없음"에서 "커널 quota 대신 측정으로 막음"으로 바뀐다. off인 Docker 설치의 worker는 콘솔의 `WORKSPACE_ENFORCE`와 상관없이 `fail`로 돈다**(JeongJaeSoon/werft#2168). migration은 없다. 로컬 개발 compose(`infra/compose.core.yml`)의 기본값도 `off`다.
  - worker가 작업 공간을 1분에 한 번보다 자주 재지 않는 주기로 재고, `EXECUTION_WORKSPACE_QUOTA_MB`(기본 4096) 또는 `EXECUTION_WORKSPACE_QUOTA_INODES`(기본 1,000,000)를 넘은 turn을 `workspace_quota_exceeded`로 멈춘다. 세션은 남아 다음 입력을 받고, 세션 대화에는 한도를 넘어 요청을 멈췄으니 파일을 줄인 뒤 다시 요청하라는 문구가 나온다. 두 값은 이제 `off`에서도 읽고 같은 범위를 검사하므로, `off`와 함께 1024보다 작은 `EXECUTION_WORKSPACE_QUOTA_MB`를 둔 설치는 scheduler가 기동하지 않는다.
  - api가 같은 변수를 읽는다(Compose는 api에도 넘긴다). 기동 때 warn을 남기고, `/readyz`는 200 그대로 본문에 `detail.no_disk_quota: true`를 더한다. 본문을 통째로 비교하던 검사는 이 칸을 허용한다.
  - 콘솔은 owner·admin에게 모든 화면 맨 위에 닫을 수 없는 띠를 보인다. 시험 설치(`INSTALLATION_PROFILE=test`)는 "시험 모드: 디스크 quota 없음, 운영 불가", 그 밖의 설치는 XFS quota를 켜라는 문구다. 새 route는 `GET /v1/installation-status`이고 로그인한 owner·admin만 쓴다.
  - `scripts/test-ops.sh`는 LocalStack 저장소에서 `off`를 받고 `preflight`·`deploy`의 quota probe를 건너뛴다. XFS가 없는 서버도 LocalStack 시험 설치를 할 수 있다. S3 저장소에서는 지금처럼 `on`만 받는다.
  - 운영 설치에서 `off`를 막지는 않는다. 운영 설치는 XFS quota(`on`)를 쓴다.
- **Kubernetes chart의 Codex sandbox 설치기가 기본으로 꺼지고, 값이 `codexSandbox.provider`(`disabled` 기본 | `installer` | `external`)로 바뀐다. Codex sandbox를 쓰면 올리기 전에 values에 `codexSandbox.provider: installer`를 넣어라**(JeongJaeSoon/werft#2156). 기본 render에는 cluster 범위 리소스가 하나도 없어, namespace 권한만 받은 설치자도 `helm install`을 할 수 있다.
  - 넣지 않고 올리면 helm upgrade가 설치 DaemonSet, ClusterRole, ClusterRoleBinding, admission 정책을 지우고, Codex 에이전트의 입력은 Pod를 만들기 전에 `CODEX_SANDBOX_NOT_INSTALLED`로 실패한다(`NO_CAPACITY`와 같이 세션은 `idle`로 돌아가고 launch 실패로 세지 않는다). 노드에 둔 profile 파일과 라벨은 그대로 남는다.
  - `codexSandbox.installer.enabled`는 없어졌고 남아 있으면 render가 멈춘다. `true`는 `provider: installer`, `false`(SPO나 노드 이미지로 profile을 두는 설치)는 `provider: external`이다. `external`은 chart가 cluster 범위 리소스를 만들지 않고, `installer`는 지금처럼 ClusterRole, ClusterRoleBinding, admission 정책을 만든다.
  - `NOTES.txt`가 꺼져 있을 때 한 줄을 늘 보인다. 새 실패 코드 `CODEX_SANDBOX_NOT_INSTALLED`가 세션 API, 콘솔, Slack 스레드에 나온다. `external`에서 노드에 프로필이 없어 Codex worker가 멈추면 scheduler의 실패 이유가 설치 DaemonSet이 아니라 노드 파일 `<kubelet>/seccomp/werft/codex-sandbox.json`과 노드 라벨 `werft.codex-seccomp-profile=installed`를 가리킨다(JeongJaeSoon/werft#2171).
  - chart가 `codexSandbox.enabled`가 켜져 있을 때 api에도 scheduler와 같은 `CODEX_SANDBOX_PROVIDER`를 넘긴다. api는 이 값을 scheduler와 같은 세 값으로 읽고, 모르는 값이면 기동하지 않는다(JeongJaeSoon/werft#2167). provider가 `disabled`이고 `CODEX_SANDBOX`가 꺼져 있지 않고 Codex engine으로 선언된 worker 이미지가 있으면 `GET /v1/auth/me`에 `codex_sandbox_missing: true`가 더해지고(아니면 칸이 없다), 콘솔은 Codex 에이전트를 관리하는 사람에게 그 에이전트 화면 맨 위에 작업이 실패한다는 경고 한 줄을 보인다. 에이전트를 켜는 일은 막지 않는다.
- **scheduler가 worker의 idle 수명을 `WORKER_IDLE_TIMEOUT_SEC`(기본 1800, 60–7200)로 읽는다. 범위 밖이면 scheduler가 시작하지 않는다. chart는 `worker.idleTimeoutSeconds`(기본 1800)이고 범위 밖이거나 정수가 아니면 render가 멈춘다**(JeongJaeSoon/werft#2149). Compose는 같은 이름을 scheduler에 넘긴다. migration은 없다.
  - Kubernetes에서 새 세션의 Pod가 자리가 없어 못 뜨면 scheduler가 가장 오래 쉰 worker를 한 번에 하나 내리고(info `Idle worker asked to stop; a launch waits for its room`, pass 요약 `idle_workers_stopped_count`), 그 자리로 새 Pod가 뜬다. 도는 턴이나 승인·질문을 기다리는 턴이 있는 worker, 대기 턴이 있는 worker, checkpoint가 마지막 턴을 덮지 않는 worker는 내리지 않는다. 내려간 세션은 worker 없이 다음 입력을 기다리고 checkpoint에서 잇는다.
  - drain이 요청된 worker의 next-input 응답에 `draining: true`가 더해진다.
  - chart의 `scheduler.nodeCapacityCheck.enabled`(기본 false, scheduler의 `SCHEDULER_NODE_CAPACITY_CHECK`)를 켜면 scheduler에 Node get/list만 하는 ClusterRole과 binding이 생기고, scheduler는 loop를 시작할 때 worker 둘을 받지 못하는 노드를 warn으로 알린다(JeongJaeSoon/werft#2138). 켠 설치에서는 Codex sandbox Pod가 자리를 기다릴 때 라벨 노드 위의 쉬는 일반 worker도 내린다(JeongJaeSoon/werft#2157). 꺼져 있으면 지금처럼 sandbox worker만 내린다. 작은 노드·시험 설치용 예시 `values-small-node.example.yaml`(`worker.memoryMb: 2048`과 그 대가)이 chart에 들어간다.
- **Kubernetes가 worker Pod를 둘 노드를 찾지 못하면 세션이 기다리는 이유를 보이고, 15분 안에 자리가 나지 않으면 기다리던 입력만 `NO_CAPACITY`로 실패시킨다. migration `0348_capacity_waits`가 `worker_launches`에 nullable 칸 `capacity_wait_since`·`capacity_wait_message`를 더한다**(JeongJaeSoon/werft#2129). 지금까지는 세션이 이유 없이 `queued`에 머물고 scheduler가 Pod를 다시 만들었다. 이제 기다리는 Pod는 다시 만들지 않고 10분 교체에서도 뺀다.
  - 세션 요약·상세에 `wait_reason`(`waiting_for_capacity` 또는 `null`)과 `waiting_since`가 더해지고, 새 API 오류 코드 `NO_CAPACITY`가 생긴다. 실패한 세션은 worker 없이 다음 입력을 기다리고 launch 실패로 세지 않는다. resume 중이던 세션은 checkpoint를 둔 채 `paused`로 돌아간다.
  - 로그는 warn `Execution waiting for capacity; no node has room`, 포기할 때 error `Execution found no capacity in time; queued input failed with NO_CAPACITY`이고, 포기한 pass는 exit 2(degraded)로 끝난다. 지표 `werft_sessions_waiting_for_capacity`·`werft_session_no_capacity_failures_total`이 생긴다. 콘솔은 30초를 넘긴 대기를 보이고, Slack 스레드에는 30초 뒤 한 번 기다린다는 글이 올라간다.
- **chart에 선택 값과 시험용 예시가 더해진다. 기본 render는 바뀌지 않는다.**
  - `worker.prePull.enabled`(기본 false)를 켜면 worker 이미지를 노드마다 미리 받아 두는 DaemonSet `werft-worker-prepull`이 생긴다(JeongJaeSoon/werft#2132). 이미지가 바뀌면 그 Pod가 다시 떠 새 이미지를 받는다. `v0.4.0` 이하 chart에는 이 값이 없어 values에 적어도 아무 일도 하지 않는다.
  - 패키지에 `examples/test-deps.yaml`(시험용 PostgreSQL 16과 LocalStack S3)과 `examples/values-test.yaml`이 들어간다(JeongJaeSoon/werft#2166). 두 파일은 운영용이 아니다.
- **`DELETE /v1/workspaces/{id}/slack/apps/{app_id}`가 Slack의 이벤트를 기다리지 않고 그 앱의 설치·에이전트 Slack identity·채널 binding·아직 안 나간 Slack 메시지(`app_deleted`)·판단 버퍼를 한 transaction에서 닫고, Slack 쪽(`auth.revoke`, `apps.manifest.delete`)은 그 뒤 한 번씩만 해 본다**(JeongJaeSoon/werft#2137). migration은 없다. Slack이 거절하거나 응답이 없어도 삭제는 200이고 새 응답 칸 `slack_cleanup`이 실패한 단계를 알린다. 이때는 Slack 앱 관리 화면(api.slack.com/apps)에서 앱을 직접 지운다. 전에는 같은 경우 503·409(`CONFIG_TOKEN_INVALID`)로 거절했으니, 그 응답으로 다시 시도하던 스크립트는 `slack_cleanup`을 읽는다. 삭제는 receipt `delete_slack_app`(닫은 수, Slack 쪽 결과, 토큰 값 없음)을 남긴다. 이 릴리스 전에 지운 앱의 identity는 `active`로 남아 있을 수 있으니 `GET /v1/agents/{id}/identities`로 보고 `DELETE /v1/agents/{id}/identities/{identity_id}`로 회수한다. 지운 앱으로 `bun run slack-install register`를 부르면 설치를 다시 열지 않는다. 삭제가 bot token을 무효로 했으면 exit 3(Slack이 token을 거절), token이 아직 살아 있으면 exit 5(`revoked`)로 끝나니, 새 앱을 만들어 설치한다.
- **LocalStack 시험 설치의 api가 재기동으로 빈 bucket에서 기동을 거부하지 않고, 잃은 checkpoint를 포기한 뒤 뜬다. migration `0352_lost_checkpoint_notices`가 새 빈 표 `lost_checkpoint_notices`를 만든다**(JeongJaeSoon/werft#2130). 운영 설치는 그대로다. 기본값 `CHECKPOINT_OBJECTS_LOST=refuse`는 지금처럼 기동을 거부한다.
  - 새 설정 둘이 생긴다. `INSTALLATION_PROFILE`(`production` 기본, `test`)과 `CHECKPOINT_OBJECTS_LOST`(`refuse` 기본, `forget`). chart는 `config.installation.profile`과 `config.checkpoints.objectsLost`다. 두 이름은 `extraEnv`나 `config.limits`로 넣으면 render가 멈춘다.
  - `forget`은 profile이 `test`이고 `AWS_ENDPOINT_URL`의 host 첫 마디가 `localstack`일 때만 받는다. 그 밖의 설치에서 켜면 api가 기동하지 않는다.
  - Compose의 LocalStack layer(`TEST_OPS_OBJECT_STORE=localstack`)는 두 값을 스스로 준다. 그 설치에서 `stop` 뒤 `start`나 재부팅을 하면 잃은 checkpoint가 복원 지점이던 세션이 닫힌 것을 빼고 `recovery_required`가 된다. 맥락을 지키려면 `backup --stop` 뒤 `start`가 아니라 `reseed`를 쓴다.
  - chart로 LocalStack을 쓰는 시험 설치는 values에 `config.installation.profile: test`와 `config.checkpoints.objectsLost: forget`을 더한다. 더하지 않으면 지금처럼 기동을 거부한다.
  - 포기한 세션 수는 api의 warn 로그 한 줄과 `/readyz` 본문의 `detail.checkpoints_forgotten_on_boot`에 남는다. `/readyz`의 상태 코드와 `status`·`checks`는 그대로다. 본문을 통째로 비교하던 검사는 새 칸 `detail`을 허용한다.
  - 콘솔은 owner·admin에게 모든 화면 맨 위의 띠로 포기한 세션 수를 보인다. 그중 한 사람이 닫으면 모두에게서 사라지고 `/readyz`의 수에서도 빠진다(JeongJaeSoon/werft#2145). 새 route는 `GET /v1/lost-checkpoint-notices`와 `POST /v1/lost-checkpoint-notices/close`이고, 로그인한 owner·admin만 쓴다.
- **단일 서버(`scripts/test-ops.sh`)의 `start`·`deploy`·`upgrade`가 slack과 maintenance도 띄우고, `stop`·`backup`·`reseed`와 worker를 바꾸는 `upgrade`가 둘을 함께 멈춘다**(JeongJaeSoon/werft#2172). 지금까지 두 서비스는 test-ops 설치에서 한 번도 뜨지 않아, Slack 멘션은 inbox에만 쌓이고 checkpoint GC와 session archive는 돌지 않았다.
  - 이 버전의 `start`나 `upgrade`를 처음 부르면 두 컨테이너가 새로 생긴다. maintenance는 바로 돌지 않고 다음 `MAINTENANCE_INTERVAL_SEC` 경계(기본 주 1회)에서 checkpoint GC와 session archive를 처음 돈다. 처음 몇 번을 지우지 않고 보려면 env 파일에 `CHECKPOINT_GC_DRY_RUN=true`를 넣고 `start`한다.
  - `backup --stop` 뒤에는 slack도 멈춘 채 남는다.
  - `start`는 실행 중인 release에 env 파일에서 바뀐 값(`CONSOLE_ORIGIN`, 포트)을 다시 적용한다. compose는 설정이 바뀐 컨테이너만 다시 만든다(JeongJaeSoon/werft#2158).
  - `preflight`·`deploy`가 Docker data-root의 XFS prjquota를 64 MiB quota probe로 먼저 검사하고, 실패하면 아무것도 띄우기 전에 prepare-xfs 문서 링크와 함께 멈춘다(JeongJaeSoon/werft#2121). `start`·`upgrade`는 검사하지 않는다. LocalStack 저장소의 `off`는 위 JeongJaeSoon/werft#2168 항목대로 건너뛴다.
  - 새 명령 `init-config`가 예시에서 env 파일을 0600으로 새로 만들고 무작위 비밀 값과 `CONSOLE_ORIGIN`을 채운다. 있는 파일은 덮어쓰지 않는다(JeongJaeSoon/werft#2152).
  - XFS 준비가 스크립트 `scripts/prepare-xfs.sh`(사전 검사, `--dry-run`, 실패하거나 신호를 받으면 단계를 거꾸로 되돌림)로 바뀌고 릴리스 번들에 들어간다(JeongJaeSoon/werft#2155). 종료 코드 3은 되돌리고 원래 data-root로 Docker를 다시 띄운 것, 4는 되돌리지 못한 것이다.
- **migration `0350_unknown_budget_resolution`이 `budget_reservations`에 칸 `resolution`과 상태 값 `resolved`를, `conversation_calls`에 상태 값 `resolved`를 더하고 새 빈 표 `budget_adjustments`를 만든다. 운영자 명령 `budget-unknown.ts`(`list`·`resolve`)로 끝을 모르는 예약을 보고 푼다**(JeongJaeSoon/werft#2142). 올릴 때 할 일은 없다. 바뀐 CHECK는 `NOT VALID`로 더한 뒤 따로 검증한다.
  - `list`는 reconciler 로그와 같은 수(`unknown_count`·`held_cost_usd`)와 예약 줄을 낸다. `resolve --by <owner·admin>`은 기본으로 묶인 만큼을 쓴 것으로 확정하고, `--refund --reason`은 0으로 돌려준다. 한 번에 100개까지이고 `--dry-run`이 있다. 푼 예약마다 receipt `resolve_unknown_budget`이 같은 transaction에서 남는다.
  - 푼 뒤의 늦은 보고는 예약을 다시 열지 않고, 차이를 원래 예약의 계정과 달에 조정 줄 하나로 더한다.
  - 지원 창 안의 이미지로 되돌려도 되지만, 옛 이미지는 푼 예약의 늦은 보고를 저장하지 못해 실패로 답한다(보고는 다시 시도된다). 되돌린 동안은 명령으로 풀지 않는다.
- **운영자 명령 `bun run apps/control-host/src/main.ts admin close-session <session_id> --reason <text>`(api 컨테이너·Pod 안)가 API key 없이 세션을 닫고 worker를 내린다**(JeongJaeSoon/werft#2154). `POST /v1/sessions/{id}/close`와 같은 길이고 거절 조건도 같다. 세션 이벤트의 `actor`는 `{"kind":"operator","by":"operator_cli"}`이고, api 로그에 `session_close_requested` 줄이 남는다. receipt `close`의 `actor`는 비어 있다.
- **운영자 명령 `slack-app.ts`에 `list-bots`·`allow-bot`·`disallow-bot`이 더해지고, 허용 봇 목록을 바꾸면 웹 콘솔에서든 명령에서든 receipt `set_slack_allowed_bots`가 남는다**(JeongJaeSoon/werft#2106, JeongJaeSoon/werft#2107). 명령의 새 종료 코드는 10(봇 거절, 20개 초과)과 11(앱 미설치)이다.
- **첫 owner 설정 링크는 새 명령 `bun run apps/control-host/src/main.ts admin bootstrap-owner --email <address> --out <file>`(api 컨테이너·Pod 안)이 만든다. `apps/control-host/src/api/setup-link.ts`는 없어졌고, `scripts/test-ops.sh setup-link`에는 `--email`과 `--out`이 필요하다**(JeongJaeSoon/werft#2134). 옛 명령을 부르는 스크립트는 고친다.
  - 링크는 stdout이 아니라 `--out` 파일(새로 만들고 0600, 있는 파일은 덮어쓰지 않음)에 `accept_path`·`accept_url`·`expires_at`으로 쓰인다. 화면에는 경로와 만료 시각만 나온다.
  - 링크는 `--email`의 주소에만 쓰인다. `POST /v1/auth/bootstrap`에 다른 주소를 보내면 `403 FORBIDDEN`이고 링크는 남는다.
  - 실행마다 api 컨테이너 로그에 `setup_link_issued` 줄(링크 id, 이메일, 만료 시각. 토큰과 링크는 없음)이 남는다. 링크로 만든 첫 워크스페이스의 첫 receipt는 `bootstrap_owner`다.
  - migration `0349_setup_link_email`이 `setup_links`에 `id`·`email`·`created_at` 칸을 더한다. 있는 행은 다시 쓰지 않는다. 이전 이미지가 낸 링크는 주소에 묶이지 않는다. rolling deploy 중에는 모든 api가 새 이미지로 바뀐 뒤 링크를 낸다.
- **로그인 경로에 시도 한도가 생긴다. 비밀번호 실패는 이메일 하나당 15분에 5번(전과 같다)에 더해 클라이언트 네트워크(IPv4 주소 하나, IPv6 /64 하나)당 15분에 20번까지 받고, setup link 확인·bootstrap·비밀번호 재설정·초대 수락·로그인 공급자 시작과 callback은 네트워크당 1분에 30번까지 받는다(넘으면 `429`). migration `0339_auth_attempt_windows`가 새 빈 표 `auth_attempt_windows`를 만든다**(JeongJaeSoon/werft#2105).
  - 세는 주소는 기본으로 소켓 peer 주소다. 공인 주소를 가진 reverse proxy·load balancer 뒤의 설치는 `CLIENT_IP_HEADER`에 그 proxy가 붙이는 클라이언트 주소 헤더(예: `CF-Connecting-IP`)를 넣는다. 넣지 않으면 모든 사용자가 proxy 주소 하나로 세어져, 한 사람의 실패 20번이 15분 동안 모두의 비밀번호 로그인을 막는다. 헤더는 마지막 항목만 믿는다. peer가 사설·loopback 주소이고 헤더가 없으면(터널 뒤) 네트워크 창은 건너뛰고 경고 로그를 한 번 남긴다. 이메일 창은 그대로 걸린다.
  - 한도는 `LOGIN_ACCOUNT_FAILURE_LIMIT`·`LOGIN_ACCOUNT_FAILURE_WINDOW_SEC`, `LOGIN_IP_FAILURE_LIMIT`·`LOGIN_IP_FAILURE_WINDOW_SEC`, `AUTH_IP_REQUEST_LIMIT`·`AUTH_IP_REQUEST_WINDOW_SEC`로 바꾼다. 틀린 값이면 api가 기동하지 않는다.
  - 수는 메모리가 아니라 그 표에 쌓여 모든 replica가 함께 센다. 창은 첫 시도부터 정해진 길이의 고정 창이라, 창 경계를 사이에 두면 짧은 시간에 한도의 두 배까지 시도할 수 있다. 키는 `PLATFORM_SECRET_KEY`에서 뽑은 키의 HMAC이라 이메일·IP 원문은 남지 않고, 끝난 지 하루 지난 창은 reconciler가 지운다.
  - 계정이 잠기면 그 계정의 workspace마다 receipt `lock_login`이 창당 하나 남는다. 없는 이메일과 네트워크 잠김은 receipt 없이 warn `Login locked` 한 줄만 남고, 응답은 있는 이메일과 같다.
- **reconciler가 고지 승인 없이 대화 스위치(`agents.conversation_rollout`)가 `shadow`·`on`인 에이전트를 `off`로 내리고 그 판단 버퍼를 비운다**(JeongJaeSoon/werft#2135). migration은 없다. 아직 게시된 고지 판이 없으므로, DB에서 직접 스위치를 올려 둔 에이전트가 있다면 올린 뒤 첫 pass에서 모두 내려간다. 내릴 때마다 receipt `set_conversation_rollout`(`by: "reconciler"`)과 로그 `Unapproved conversation switches lowered`(`lowered_count`·`agent_ids`)가 남는다.
  - 스위치는 웹(에이전트 Slack 탭)이나 운영자 명령 `slack-notice.ts set-rollout --agent <id> --rollout off|shadow`로 바꾼다. 워크스페이스 owner·admin만, 고지를 승인한 에이전트만 `shadow`로 올릴 수 있고 `on`은 거절된다(명령 exit 4). 고지 승인을 철회하면 스위치도 같이 내려간다.
- **에이전트 release를 만들 때 저장소가 있으면 api가 GitHub API로 그 branch의 루트 지침 파일을 에이전트 엔진의 worker와 같은 규칙(Claude는 AGENTS.md, 없으면 CLAUDE.md, Codex는 AGENTS.md)으로 읽어 앞 4,096바이트를 release에 스냅숏으로 둔다. migration `0354_release_instructions_snapshot`이 `agent_releases`에 nullable 칸 `instructions_snapshot`을 더한다**(JeongJaeSoon/werft#2153). 읽기는 최대 10초이고, 실패하거나 시간을 넘겨도 release는 만들어지며 스냅숏이 `read_failed`가 된다. GitHub 호출이 오류로 끝나면 warn `release.instructions.read_failed`가 남고, 저장소가 GitHub에 없거나 branch가 없으면 로그 없이 `read_failed`다. 10초를 넘긴 것 자체는 로그를 남기지 않지만, 진행 중이던 GitHub 요청이 그 뒤에 실패하면 같은 warn이 남을 수 있다. 64 KiB를 넘는 지침 파일은 앞부분을 두지 않고 `refused`가 된다. release 응답에 같은 칸이 더해지고 이전 release는 `null`이다. 스냅숏이 release id에 들어가므로, 지침 파일만 바꾼 뒤 같은 card로 release를 만들면 이제 새 release가 된다. 스냅숏은 M1 판단만 읽고, 세션은 지금처럼 파일 전체(64 KiB까지)를 읽는다.
- **release를 만들 때의 지침 파일 읽기는 `contents: read` 하나뿐인 token으로 읽고 receipt `mint_github_token`(`purpose: "release_instructions"`, 자리는 그 release의 workspace)을 남긴다. 세션 clone은 그 token을 다시 쓰지 않고 자기 token을 받아 지금처럼 `mint_github_token`(`purpose: clone`)을 남긴다**(JeongJaeSoon/werft#2174). token 캐시가 저장소·권한·용도마다 따로다. migration은 없다. release 읽기 receipt는 workspace 자리라 에이전트 GitHub activity에는 나오지 않는다. 캐시된 token을 다시 쓴 읽기는 receipt를 더 남기지 않는다. 캐시된 token도 만료까지 10분 이하로 남으면 새로 발급하고 receipt를 남긴다.
- **migration `0346_judgment_batches`가 새 빈 표 `judgment_batches`(판단 묶음)·`judgment_channel_tallies`(채널별 상한 넘김·판단 못 함 수)를 만들고, `conversation_inputs`에 nullable 칸 `judgment_batch_id`를 더한다**(JeongJaeSoon/werft#2119). 있는 줄은 다시 쓰지 않고 색인은 `CONCURRENTLY`로 만든다. reconciler 로그 `Judgment buffer purged`에 `unjudged_count`(10분 기한에 판단 없이 지운 글 수)와 `batches_count`(60분이 지나 지운 묶음 줄 수)가 더해진다. 묶음을 닫고 판단하는 pass는 같은 릴리스의 JeongJaeSoon/werft#2150이 api 프로세스에 배선했다(아래 대화 층 항목의 `0353`).
- **대화 층의 migration이 새 빈 표와 nullable 칸, `CONCURRENTLY` 색인을 더한다. 할 일은 없다.** 기존 줄을 다시 쓰지 않고, 기존 표의 외래 키와 CHECK는 `NOT VALID`로 더한 뒤 따로 검증한다. M1 판단 기록은 고지를 승인하고 스위치를 `shadow`로 올린 에이전트에서만 쌓이므로 지금은 비어 있다. 턴 기록에는 api 기동 때 기존 웹 입력의 줄이 생긴다(아래 `0345`).
  - `0340_conversation_call_keys`: `conversation_calls`에 판단 기록의 칸(대화, 등급, 시도, 주제, release)을 더한다(JeongJaeSoon/werft#2112).
  - `0344_conversation_call_limits`: 대화 호출의 동시 상한(사람 4, 에이전트 8, 채널·주제)을 세는 부분 색인 둘. 넘은 호출은 예약 없이 `concurrency_limited`로 거절되고, 한 에이전트의 끝을 모르는 호출이 4건 이상이면 reconciler가 warn `Conversation calls of unknown end hold an agent`를 낸다(JeongJaeSoon/werft#2118).
  - `0345_conversation_turns`: 새 표 `conversation_turns`, 관여 기록·호출·입력 표에 `conversation_turn_id`, `conversation_inputs`에 `body_sha256`. 기존 웹 입력의 턴 줄은 migration이 아니라 api 기동 때 만든다(JeongJaeSoon/werft#2125).
  - `0347_conversation_turn_permits`: 도는 대화 턴의 provider 허가 표. 대화 턴의 provider 호출은 호출마다 대화 계정에서 예약하고, 못 잡으면 403(`BUDGET_EXCEEDED`, 또는 `FORBIDDEN`과 `reason_code: conversation_call_limit_<limit>`)으로 거절한다(JeongJaeSoon/werft#2128).
  - `0351_conversation_turn_limits`: `conversation_turns`에 `limit_reached`·`limit_reached_by`. 대화 턴은 모델 호출 8회·도구 호출 12회·2분에서 끊기고, 서버가 9번째 provider 허가를 `reason_code: conversation_turn_call_limit`로 한 번 더 막는다(JeongJaeSoon/werft#2139).
  - `0353_conversation_judgments`: M1 판단 기록 표 `conversation_judgments`. 원문 없이 Slack ts, 코드, id만 남는다. 판단 루프는 egress 주소가 있을 때 api 프로세스에서 돈다(JeongJaeSoon/werft#2150).
  - 대화 턴을 돌리는 새 process "conversation runtime"이 들어온다. 기본은 꺼져 있고 Compose overlay `infra/compose.conversation-runtime.yml`이나 chart의 `conversationRuntime.enabled`로 켠다. `CONVERSATION_RUNTIME_TOKEN`이 없는 설치는 바뀌는 것이 없다. 켜면 주제마다 엔진 하나를 턴 사이에 남겨 두고(`CONVERSATION_TOPIC_SESSION_LIMIT`, 기본 8, 10분 쉬면 버림), 그 메모리로 Pod는 2560Mi를 request·limit으로, Compose 서비스는 `mem_limit: 2560m`을 쓴다. 켜기 전에 worker 노드에 그만큼 자리가 있는지 본다. 켜도 사람의 메시지는 아직 런타임에 가지 않고, api 컨테이너 안의 운영자 명령 `conversation-turn.ts`만 턴을 시작한다(JeongJaeSoon/werft#2117, JeongJaeSoon/werft#2136).
- **migration `0342_slack_notice_approvals`가 새 빈 표 `slack_notice_approvals`(Slack 고지 승인 기록)를 만들고, 운영자 명령 `slack-notice.ts`(`show --agent`·`list --workspace`, 보기만)가 들어온다**(JeongJaeSoon/werft#2113). 있는 행은 다시 쓰지 않고, 기존 에이전트에는 승인 기록이 없다. 아직 고지 판이 없어 모든 에이전트가 "승인 없음"이다. 에이전트의 대화 스위치(`conversation_rollout`)는 바뀌지 않는다. 승인과 철회는 receipt `approve_slack_notice`·`revoke_slack_notice`로 남는다.
- **migration `0341_judgment_buffer_overflows`가 새 표 `judgment_buffer_overflows`를 만들고, 판단 버퍼에 에이전트 × 채널당 상한(설치 설정 `judgment_buffer_limit_per_channel`, 기본 100)이 생긴다**(JeongJaeSoon/werft#2114). 새 빈 표라 기존 표는 다시 쓰지 않는다. 상한을 넘으면 그 채널에서 가장 오래된 글부터 지우고, 지운 수를 표에 쌓고 `slack` role 로그에 `Judgment buffer over limit` 한 줄을 남긴다. 상한은 아직 콘솔 화면에 없고 `PATCH /v1/installation-config`로 바꾼다.
- **외부 조직과 공유한 채널(Slack Connect)과 게스트·외부 사람의 글은 판단 버퍼에 담지 않는다. 외부 공유 채널에 `listen: "free"`를 저장하면 `400 BAD_REQUEST`(`reason_code: "external_shared_channel"`)이고, `listen`을 뺀 새 채널 연결은 `free`가 아니라 `mention`으로 만든다**(JeongJaeSoon/werft#2115). migration `0343_surface_bindings_external_shared`가 `surface_bindings`에 칸 `external_shared`(`boolean DEFAULT false NOT NULL`)와 nullable 칸 `external_shared_at`을 더한다. `listen` 없이 채널을 연결하고 `free`를 기대하던 스크립트는 `listen: "free"`를 적는다. 멘션 처리는 그대로다.
  - Slack 앱 manifest의 구독에 `channel_shared`·`channel_unshared`가 더해진다. 재설치는 필요 없다. 이 릴리스 전에 만든 앱은 콘솔의 **다시 확인**(events recheck)으로 받고, 받기 전에도 글이 올 때 Slack에 물어 공유를 안다.
  - 담지 않은 글은 info `Slack message not held for the judgment`에 `reason`(`external_shared_channel`·`guest_author`·`external_author`·`audience_unconfirmed`)을 남긴다. Slack이 답하지 않으면 담지 않는다.
  - 웹 콘솔의 에이전트 Slack 탭 채널 목록에서 채널마다 듣기 설정을 바꾼다(JeongJaeSoon/werft#2131).
- **Slack events 라우트가 서명을 확인한 이벤트를 2.5초 안에 기록하지 못하면 503(`BACKEND_UNAVAILABLE`, `Retry-After: 1`)으로 답하고 warn `Slack event deferred to retry` 줄을 남긴다**(JeongJaeSoon/werft#2111). 전에는 DB가 느리면 Slack의 3초 제한을 넘겨 끊겼다. 이제는 기록이 커밋되기 전에 200을 보내지 않고, Slack의 재시도가 같은 event_id로 한 번만 기록된다. 줄에는 `agent_id`·`event_id`·`team_id`·걸린 단계 `step`이 붙는다. `warn`에 경보를 건 설치는 DB가 느릴 때 이 줄로 울린다. Slack은 60분 동안 전달 실패가 95%를 넘으면 구독을 끄므로 이 줄이 이어지면 DB를 먼저 본다.
- **운영자 명령 `private-channel-sessions.ts apply`가 바꾼 것이 없으면 `outcome: "unchanged"`(exit 0)로 끝나고, 세션의 공유 범위를 바꿀 때마다 그 세션에 `share_session` receipt를 남긴다**(JeongJaeSoon/werft#2091). migration은 없다. 출력을 `moved`로 분기하던 스크립트는 `unchanged`도 성공으로 읽는다. 출력에 `run_id`·`sessions_moved`·`bindings_changed`가 더해진다.
  - receipt에는 이전·새 범위, 사유, 못 보게 된 사람 수(`people_losing`, 명단 없음), 실행 id(`run_id`) 또는 Slack 이벤트 id(`event_id`)가 들고 세션 본문은 없다. Slack의 채널 공개↔비공개 전환도 같은 receipt를 남긴다(`reason: "slack_channel_converted"`).
  - receipt를 쓰지 못하면 그 채널의 옮기기도 되돌리고 exit 1로 멈춘다. 이 릴리스 전 명령으로 옮긴 세션에는 receipt가 없다.
- **운영자 명령 `private-channel-sessions.ts plan`의 `members_unconfirmed: true` 세션에 이유 칸 `members_unconfirmed_reason`(Slack 오류 코드나 짧은 분류)이 더해지고, 같은 이유가 stderr 로그 한 줄로 남는다**(JeongJaeSoon/werft#2094). 판정과 종료 코드는 그대로다. 출력을 읽는 스크립트는 새 칸을 무시해도 된다. 웹 세션 목록이 비공개 채널의 세션을 숨길 때 Slack을 부르기 전에 끝나는 두 경우(Slack 연결이 없는 사용자, 사용 권한이 없는 사용자)도 warn 한 줄을 남긴다(JeongJaeSoon/werft#2102).
- **migration `0338_slack_app_events_received`가 `slack_apps`에 nullable 칸 `events_received_at`을 더하고, Slack이 재시도한 이벤트의 `Slack event received` 로그 줄이 `info`에서 `warn`으로 올라간다**(JeongJaeSoon/werft#2100). 행은 다시 쓰지 않는다. 그 줄과 `Slack event refused`에 `retry_num`·`retry_reason`(Slack의 `X-Slack-Retry-Reason`)이 붙는다. `warn`에 경보를 건 설치는 재시도마다 경보가 울릴 수 있다. 앱이 마지막으로 이벤트를 받은 시각은 `GET /v1/agents/{id}/slack/app`의 `events.last_received_at`에서 읽는다.
- **API에 칸과 route가 더해진다. 응답을 엄격하게 검사하는 클라이언트는 새 칸을 받아들인다.** migration은 없다.
  - `GET /v1/agents` 항목에 켜짐 여부 `activation`(`active`·`draft`·`inactive`, 값이 늘 수 있고 모르는 값은 켜지지 않음으로 읽는다), `GET /v1/agents/counts`에 `inactive`(JeongJaeSoon/werft#2133). `status`의 뜻은 그대로라, 켜지지 않은 초안도 `status: active`일 수 있다.
  - `POST /v1/invites` 응답에 `accept_path`(`/invite/<token>`)와 `accept_url`(`CONSOLE_ORIGIN`이 있으면 그 위의 URL, 없으면 `null`)(JeongJaeSoon/werft#2124).
  - `GET`·`PUT /v1/teams/{team_id}/budget-limit`: owner·admin이 팀별 월 예산 한도(`cost_usd`, `tokens`)를 정한다. 바꿀 때마다 receipt `set_team_budget_limit`이 남는다(JeongJaeSoon/werft#2122).
  - 에이전트 card에 판단 모델 칸 `judgment_model`. 연결 목록 밖의 모델이면 release를 거절하고, 자동 모델 이동은 판단 모델이 목록에서 빠졌으면 그 release를 거절한다(JeongJaeSoon/werft#2126).

## v0.4.0

`v0.3.0` 뒤 `main`에 들어간 변경이다. Slack 글을 입력 접수 표와 관여 기록으로 이루어진 대화 층에 적기 시작하고(채널 요약 표는 아직 비어 있다), 비공개 Slack 채널에서 생긴 세션은 지금 채널 멤버에게만 보이며, Slack에서 지운 글을 출처로 가진 턴은 가려지고 그 세션은 멈춘다. 스킬의 버전·승인·GitHub 동기화와 워크스페이스 MCP 서버가 들어온다. 실행 한도와 작업 공간 보존 시간의 env, `BOOTSTRAP_TOKEN`, 설정의 `value_env`·`secret_id`, 설치 카탈로그 MCP, 실행 규칙, 에이전트 접근 설정이 없어지고, migration `0336`이 Slack 스레드의 옛 unique를 지워 올린 뒤에는 `v0.3.0` 이하의 이미지로 되돌릴 수 없다. 그래서 minor 버전을 올린다. migration `0286`–`0337`이 있으므로 올리기 전에 DB를 백업하고 아래 "운영자가 할 일"을 모두 읽는다. 운영자 명령 `private-channel-sessions.ts`와 `slack-inbound-payloads.ts`는 모든 역할을 이 릴리스로 올린 뒤에 돌린다.

### 운영자가 할 일

- **migration `0336_session_link_old_uniques`가 `session_links`의 옛 unique 둘(`session_links_surface_ref_key`, `session_links_session_uniq`)을 지운다. 이 릴리스를 올린 뒤에는 `v0.3.0` 이하의 이미지로 되돌릴 수 없다**(JeongJaeSoon/werft#2079). 따로 할 일은 없고, Slack 스레드의 동작은 그대로다.
  - 남는 unique는 닫히지 않은 link만 보는 둘이다. 스레드와 세션마다 열린 link는 하나뿐이고, 닫힌 link는 그 옆에 이력으로 남을 수 있다. 이 릴리스의 link 닫기는 기본으로 꺼진 스위치 `SLACK_ROLE_CLOSE_LINKS`(JeongJaeSoon/werft#2083) 뒤에 있다.
  - `v0.3.0` 이하의 이미지는 옛 unique를 가리키는 `ON CONFLICT`로 스레드를 예약하므로, 되돌리면 Slack 스레드에 세션이 생기지 않는다. 열린 link만 보는 예약으로 옮긴 JeongJaeSoon/werft#2041부터의 이미지로는 되돌려도 된다. 더 앞으로 가야 하면 업그레이드 전 백업으로 DB를 복원한다.
  - `v0.3.0`에서 바로 올리면 migrate가 끝난 뒤 옛 slack 역할이 내려갈 때까지 그 역할이 받은 스레드 예약이 실패하고, 그 이벤트는 다시 시도된다.
  - 행은 고치지 않는다. 제약은 표를 읽지 않는 한 문장으로, 인덱스는 `CONCURRENTLY`로 지운다.
- **v0.1.0보다 앞선 설치만을 위한 경로가 없어진다. 그런 설치는 이 판으로 바로 올리지 못하므로, 먼저 이 판보다 앞선 release로 올려 옮긴다**(JeongJaeSoon/werft#2018). 호환 경로는 없다.

  - 파일 카탈로그 가져오기: `settings import|seed --from-dir`(이제 `Unknown option`), compose migrate의 `/legacy-config` 마운트와 `PLATFORM_LEGACY_CONFIG_DIR`, Helm migrate Job의 옛 `catalog` ConfigMap 마운트와 그 seed 단계. compose migrate는 `SETTINGS_DOCUMENT`가 있을 때만 `settings seed --document`를 돈다.
  - API·slack 역할은 남은 `PLATFORM_CONFIG_DIR`·`SESSION_CATALOG_JSON`으로 기동을 거부하지 않는다. 읽지 않고 뜬다. 정리하려면 지운다.
  - 설정 CLI(`settings import --document`·`seed`)는 GitHub App 없는 저장소 항목(`auth`가 없거나 `basic`·`bearer`)을 `note:`와 함께 빼지 않고, API import처럼 문서 전체를 거절한다. 진행 중 세션이 가리키는 저장소가 빠지면 거절하던 검사와, DB 행을 남기고 결과의 `kept`로 알리던 규칙도 없어졌다(결과에 `kept`가 없다). test-ops도 그 문서를 컨테이너를 띄우기 전에 같은 메시지로 거절한다.
  - test-ops는 `catalog_revision`만 적은 옛 `current.json`을 읽지 않는다(`manifest has unknown key catalog_revision`).
  - 백업·복원: 내장 Gitea 데이터가 든 백업을 exit 3으로 거절하던 검사와, 남은 `<project>_gitea-data` volume에 대한 `backup`·`reset` 경고가 없어졌다. 그런 백업의 `gitea/`·`repos/`는 복원하지 않고 무시한다.
  - local-docker: isolation contract 6보다 앞선 worker와 network를 위한 특별 처리(교체 전 확인이 실패한 contract 5 미만 worker를 공유 network에서 떼어 내기, contract 5 network의 host 주소 유예, worker 없이 남은 옛 network 재생성)가 없어졌다. contract 5 미만 worker는 다른 옛 contract 컨테이너처럼 stale로 교체되고, 확인이 실패하면 network에 붙은 채 다음 pass를 기다린다. launch와 교체 전 확인은 host 주소가 있는 network를 worker가 붙어 있든 없든 `gives the host an address on it`으로 거절하고 그 자리에서 다시 만들지 않는다. worker가 없어진 network는 `reconcileNetworks`가 지운다. 옛 worker가 남아 교체가 진행되지 않으면 운영자가 확인하고 그 컨테이너를 지운다.
  - quota label 없이 이름으로 찾던 옛 workspace volume(`werft-ws-<installationId>-<sessionId>`)을 찾지도, GC로 회수하지도, `migrate-workspace`의 원본으로 쓰지도 않는다. 남아 있으면 운영자가 확인하고 `docker volume rm`으로 지운다. `migrate-workspace`는 다른 quota로 만든 label 있는 workspace를 옮기는 데 그대로 쓴다.
- **`BOOTSTRAP_TOKEN`·`BOOTSTRAP_TOKEN_FILE` 환경 값과 Helm `secrets.bootstrapToken`이 없어졌다. 첫 owner는 운영자가 받은 일회용 설정 링크로 만든다**(JeongJaeSoon/werft#1979).
  - Helm values에 `secrets.bootstrapToken`이 남아 있으면(`true`든 `false`든) render가 멈춘다. values에서 지우고 Secret의 `BOOTSTRAP_TOKEN`도 지운다.
  - compose·test-ops env 파일의 `BOOTSTRAP_TOKEN`은 어느 컨테이너에도 가지 않는다. 지운다.
  - 링크는 live owner가 없을 때만 `bun run apps/control-host/src/api/setup-link.ts`(api 컨테이너·Pod 안. test-ops는 `scripts/test-ops.sh setup-link`)가 stdout에 한 번 출력한다. 로그나 파일에는 남지 않는다. 24시간 뒤 만료되고, 다시 실행하면 앞 링크는 무효가 된다. `scripts/test-ops.sh bootstrap-token`은 `setup-link`로 바뀌었다.
  - `POST /v1/auth/bootstrap` 본문의 `bootstrap_token`이 `setup_token`으로 바뀌었다. 옛 필드만 보낸 요청은 `401`이다. 링크를 확인하는 공개 route `POST /v1/auth/setup-link/check`(살아 있으면 `204`, 아니면 `401`)가 더해졌다.
  - 로그인 화면의 첫 owner 링크가 없어졌다. `/bootstrap`은 살아 있는 링크로 열었을 때만 폼을 보인다.
  - owner를 모두 잃었을 때의 복구도 같은 링크로 한다. migration `0300_setup_links`가 `setup_links` 표를 더한다. 쓴 토큰을 적던 `bootstrap_token_uses` 표는 더 읽거나 쓰지 않고 남겨 둔다.
  - rolling deploy 중 옛 replica는 링크를 모르고 새 replica는 옛 토큰을 받지 않는다. 첫 owner 만들기와 복구는 모든 api가 새 이미지로 바뀐 뒤에 한다.
- **모델 연결·저장소별 GitHub App 키는 DB 저장값(`"stored": true`)만 쓴다. 환경 변수(`value_env`)와 Secrets Manager(`secret_id`) 참조는 없어졌고, api는 Secrets Manager를 읽지 않는다**(JeongJaeSoon/werft#1784). 값은 콘솔이나 `POST /v1/installation/settings/{connections|repositories}/{id}/credential`로 넣고, `PLATFORM_SECRET_KEY`로 암호화해 둔다. 설치 카탈로그 MCP 서버는 같은 릴리스에서 저장값과 함께 없어지므로 넣을 키가 없다(아래 JeongJaeSoon/werft#1998 항목). 할 일은 다음과 같다.
  - 올리기 전에 env나 Secrets Manager를 가리키는 모델 연결마다 지금 릴리스 콘솔의 **화면에서 키 넣기**로 키를 넣어 두면 끊기지 않는다. 저장소 App 키는 지금 릴리스에서 옮길 길이 없으니, 올린 뒤 바로 키를 넣는다(아래).
  - 사용 중지한 연결이 아직 env나 Secrets Manager를 가리키면 올린 뒤 다시 켤 수 없다. 콘솔은 사용 중지한 행의 키를 받지 않고, 키 없는 행을 켜지 않는다. 그 연결을 계속 쓰려면 올리기 전에 켜고 **화면에서 키 넣기**로 키를 넣는다. 아니면 올린 뒤 새 id로 연결을 만든다. id는 다시 쓰지 않는다.
  - migration `0288_remove_external_credentials`가 env·Secrets Manager를 가리키던 행을 값 없는 저장 행(`needs_value`)으로 바꾼다. 옛 `auth`는 `carried_auth`에 기록으로만 남는다. 명시적 App 저장소의 binding이 바뀌므로, worker 저장소 토큰의 binding은 같은 migration이 새 binding으로 옮기고, push 요청의 binding은 그 저장소의 키를 넣을 때 옮긴다(push 요청 표는 커지는 표라 migration 안에서 고치지 않는다). 키를 넣기 전에는 올리기 전에 만든 push에서 PR을 열 수 없다. 앞선 api replica가 받은 키는 push를 옮기지 않으므로, 저장소 App 키는 모든 api가 새 이미지로 바뀐 뒤 넣는다(먼저 넣었다면 한 번 더 넣는다). 키를 넣을 때까지 `needs_value` 행을 쓰는 세션은 돌지 않는다. 연결은 콘솔에서, 저장소 App 키는 `POST /v1/installation/settings/repositories/{id}/credential`(owner·admin, RSA 개인 키 PEM, 웹 화면 없음)로 넣는다.
  - 설정 문서의 `value_env`·`secret_id` 항목은 다시 가져오기 전에 `"stored": true`로 바꾼다. 가져오기(API, CLI)는 그 필드를 `400 invalid_document`로 거절하고, CLI는 필드 이름을 적는다.
  - Helm values에서 `secrets.catalogEnv`와 `config.aws.secretsManagerEndpointUrl`을 지운다. 남아 있으면 render가 멈춘다. `catalogEnv`에 `BOOTSTRAP_TOKEN`을 넣었다면 그것도 지운다(첫 owner는 설정 링크로 만든다. 위 항목).
  - compose의 api env에서 연결 키 변수(`ANTHROPIC_API_KEY` 등)와 `AWS_ENDPOINT_URL_SECRETS_MANAGER`를 지운다.
  - 키 없이는 저장하지 않는다. 콘솔은 8자를 넣기 전까지 저장 버튼을 켜지 않고, API는 8바이트 미만이거나 제어 문자·앞뒤 공백이 있는 값을 `400`으로 거절하며, DB도 CHECK와 trigger로 막는다. 연결 화면의 "화면에서 키 넣기" 버튼과 `POST /v1/installation/settings/connections/{id}/convert`는 없어졌다. v0.3.0의 0285 되돌리기 SQL은 이 릴리스 뒤에는 쓸 수 없다([외부 자격 증명 출처를 없앤 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#외부-자격-증명-출처를-없앤-릴리스)).
- **설치 카탈로그 MCP(설치 owner가 콘솔이나 설정 문서의 `mcp_servers`로 더하던 원격 MCP 서버)가 없어진다. 워크스페이스 MCP 서버로 옮기지 않는다**(JeongJaeSoon/werft#1998).
  - migration `0304_retire_catalog_mcp`가 카탈로그 행, 그 저장값, 에이전트의 카탈로그 선택을 지운다. migrate 로그 `db.migrate.notice`에 지운 서버의 수와 이름이 남는다(`0304: … catalog MCP servers retired (…)`). 계속 쓸 서버는 올리기 전에 이 이름을 적어 두고, 올린 뒤 워크스페이스 MCP 서버로 등록해 에이전트에서 고른다.
  - 비어 있지 않은 `mcp_servers`를 담은 설정 문서는 가져오기가 `400 invalid_document`로 거절한다. 보관한 내보내기 파일과 seed 문서에서 그 칸을 지운다.
  - `/v1/installation/settings/mcp-servers`와 `/v1/agents/{id}/mcp/settings` route가 없어졌다(`404`).
  - 옛 release의 세션은 그 서버 없이 돈다. 그 서버를 넣고 찍은 checkpoint도 복원된다. 대안이 16개 찬 세션은 가장 오래된 대안 하나의 checkpoint를 복원하지 못할 수 있다. 그러면 API 로그에 `claim.retired_catalog_restore_dropped` 경고가 세션 id와 함께 남는다. 그 서버가 쓰던 credential 이름의 묶음을 풀어도 세션은 시작된다.
  - rolling deploy 중 옛 replica가 카탈로그를 쓰면(가져오기·콘솔·카탈로그를 적은 카드 저장) DB가 거절한다. 올리는 동안 카탈로그를 바꾸지 않는다.
- **워크스페이스·에이전트의 실행 규칙(허용·묻기·막기 목록, 자동 모드 목록)이 없어졌다. 저장해 둔 규칙은 새 세션에도, 이미 도는 세션의 다음 claim에도 더는 적용되지 않는다**(JeongJaeSoon/werft#1798). 규칙으로 막던 도구나 묻던 명령이 있었다면 올린 뒤에는 권한 모드와 플랫폼의 작업 공간 규칙대로만 돈다. 올리기 전에 저장된 규칙을 확인한다. MCP 도구 하나를 막는 방법은 에이전트 카드의 `capabilities.tool_policy.per_tool`에 `deny`를 적는 것뿐이다.
  - **없어진 API:** `GET|PUT /v1/workspaces/{id}/engine-settings`, `GET|PUT /v1/agents/{id}/engine-settings`. 이 경로를 부르던 client는 `404`를 받는다. 콘솔의 워크스페이스 설정 **실행 규칙** 카드와 에이전트 상세의 **실행 규칙** 탭도 없어졌다.
  - 엔진 설정 `permissions.deny`의 `mcp__<서버>__*`를 그 서버의 모든 MCP 도구로 읽게 고친 판정(JeongJaeSoon/werft#1757)도 이 규칙과 함께 쓰이지 않는다.
  - DB의 `workspace_engine_settings`·`agent_engine_settings` 표와 `sessions.engine_settings_start` 열은 데이터를 지우지 않도록 그대로 두고 더는 읽거나 쓰지 않는다. migration은 없다. 지난 저장의 receipt는 그대로 읽힌다.
  - worker는 `engine_settings` capability를 더는 알리지 않고, 앞선 control-host가 보낸 `runtime_config.engine_settings`도 엔진에 넘기지 않는다. 그래서 control-host를 먼저 올리고 worker 이미지를 바꾼다. worker를 먼저 바꾸면 묻기·패턴 막기·자동 모드 규칙을 저장해 둔 워크스페이스·에이전트의 세션은 앞선 control-host가 재시도 가능한 503으로 claim을 거절해, control-host가 바뀔 때까지 시작하지 않고 기다린다.
- **에이전트는 담당 팀 구성원과 owner·admin, 그 에이전트의 관리자만 쓴다. 워크스페이스 설정의 "에이전트 접근" 카드와 `PATCH /v1/workspaces/{id}/agent-access`가 없어진다**(JeongJaeSoon/werft#1801). migration은 없다. `use`나 `view`로 저장해 둔 워크스페이스에서도 이제 담당 팀 밖의 멤버에게 에이전트가 보이지 않는다.
  - 그 멤버에게 에이전트는 목록·개수에서 빠지고 상세·설정은 없는 id와 같은 `404`다. 그 멤버의 세션 시작(`POST /v1/sessions`)도 없는 release와 같은 `404`이고, Slack 멘션·DM은 세션을 시작하지 않고 권한이 없다는 안내만 받는다. 사용 팀으로 지정된 팀의 멤버라도 담당 팀 밖이면 같고, 만든 사람이 없는 key도 담당 팀 밖으로 본다.
  - 공유로 보이는 세션이어도 그 멤버에게는 세션의 에이전트가 가려진다(`agent: null`, `agent_hidden: true`). `workspace` 범위 세션은 그 멤버에게 보이지 않고, 자기 세션과 `people`·`team` 공유는 그대로 닿는다. 보관 팀의 에이전트는 예외로 모두에게 보인다.
  - `GET /v1/auth/me`의 `workspace.settings`에서 `agent_outsider_access`·`agent_outsider_session_visibility`가 빠진다. 저장된 값은 지우지 않고 읽지 않는다. 이 변경 전 이미지로 되돌리면 저장된 값(없으면 기본값)이 다시 적용된다.
  - 활성 release가 없는(게시 전) 에이전트는 담당 팀 구성원과 사용 팀에도 보이지 않는다. 그 에이전트의 관리자와 owner·admin만 보고, 웹 콘솔에서 미리보기 세션(`POST /v1/sessions`의 `preview: true`)으로 써 본 뒤 게시한다. migration `0294_session_preview`가 `sessions.preview`를 더한다(JeongJaeSoon/werft#1959). 에이전트 key는 게시 전에도 자기 에이전트를 읽는다.
- **Helm: checkpoint object store 설정은 `config.aws`·`config.checkpoints`·`secrets.objectStoreKeys`에서만 받는다. 어느 role의 `extraEnv`, `config.limits`, `secrets.catalogEnv`에 `AWS_`나 `CHECKPOINT_OBJECT_`로 시작하는 이름이 있으면 render가 멈춘다**(JeongJaeSoon/werft#1745). 앞선 chart는 `extraEnv`를 그 role에만 넣었다. 그래서 `api.extraEnv`로 바꾼 bucket·endpoint·`CHECKPOINT_OBJECT_STORE`는 api에서만 이기고, checkpoint GC·세션 보관 CronJob과 scheduler는 chart 값으로 돌았다. `CHECKPOINT_OBJECT_STORE`와 `CHECKPOINT_OBJECT_ENCRYPTION_CHECK`는 새 values `config.checkpoints.objectStore`(기본 `s3`)·`config.checkpoints.encryptionCheck`(기본 `enforce`)로 넣는다. 이제 api와 두 CronJob이 같은 값을 받는다. 그 밖의 `AWS_` 이름(`AWS_ENDPOINT_URL_S3`, `AWS_ROLE_ARN`, `AWS_PROFILE` 등)은 chart로 넣을 길이 없다. IRSA role은 api ServiceAccount의 annotation으로 준다. render가 멈추면 hook도 돌지 않으므로 설치는 그대로다. 올리기 전에 `api.extraEnv`의 값이 chart 값과 달랐는지 본다. 달랐다면 세션 보관 job이 api가 읽지 않는 저장소로 이벤트를 옮기고 DB 행을 지웠을 수 있다. 그 이벤트는 설정을 맞춘 뒤에는 읽지 못하므로, 앞선 chart의 CronJob으로 restore를 먼저 돌린다. 옮길 곳과 절차는 업그레이드 문서에 있다. 이 이름을 values에 두지 않은 설치는 할 일이 없다. Pod env에 `CHECKPOINT_OBJECT_STORE=s3`·`CHECKPOINT_OBJECT_ENCRYPTION_CHECK=enforce`가 더해질 뿐이고, 읽는 쪽의 기본값과 같다. Compose는 바뀌지 않는다. migration은 없다. 되돌리면 앞선 chart는 두 새 values를 읽지 않아 api와 두 CronJob이 기본값(`s3`, `enforce`)으로 돈다. `helm rollback`은 그 revision의 values로 돌아가므로 옛 `api.extraEnv`와 함께 앞선 갈라짐도 돌아온다. 되돌린 동안에는 보관 CronJob을 멈춘다([object store 설정을 한 곳에서 받는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-kubernetes#1-대상-chart와-제어-영역-우선-교체)).
- **멈춘·일시 정지한 세션의 workspace(Docker volume, Kubernetes PVC) 보존 시간도 env가 아니라 설정 > 워크스페이스 > 실행 한도 "멈춘 세션의 작업 공간"·"일시 정지한 세션의 작업 공간"에서 owner가 저장한다. migrate가 `EXECUTION_WORKSPACE_STOPPED_TTL_SEC`·`EXECUTION_WORKSPACE_PAUSED_TTL_SEC`를 한 번 옮겨 담고, scheduler는 이 env를 읽지 않는다**(JeongJaeSoon/werft#1744). 옮기는 방식과 로그는 아래 실행 한도 항목과 같다. Compose의 scheduler는 두 env를 받지 않고(앞선 `:-86400` 기본값도 없앴다), 두 값은 `.env`·호스트 env에서 migrate에만 넘어간다. scheduler에 overlay로 넘기던 값은 올리기 전에 `.env`로 옮기거나 올린 뒤 화면에서 저장한다. Helm은 두 키를 scheduler가 읽던 대로 `scheduler.extraEnv`가 `config.limits`보다 이기게 골라 migrate Job에 넣고, `api.extraEnv`의 두 키는 옮기지 않는다. `config.limits`의 두 키는 이제 scheduler에 들어가지 않는다. `scheduler.extraEnv`의 값은 scheduler Pod에도 그대로 남지만 읽히지 않는다. 아무것도 넣지 않은 설치는 앞선 기본값(각 86400초)을 쓴다. 범위는 0–315360000초(3650일)다. 앞선 릴리스는 상한이 없었으므로 그보다 긴 값, 그리고 앞선 scheduler가 거절하던 값(빈 문자열·공백, 소수, 음수)은 옮기지 않고 그 키를 막는다. 앞선 릴리스와 달리 scheduler의 시작은 멈추지 않는다. 둘 중 하나라도 막혔거나 설정을 읽지 못하는 동안 scheduler는 `stopped`·`paused` 세션의 workspace를 둘 다 새로 회수하지 않는다(로그 `Workspace TTLs cannot be read; keeping every stopped and paused session's workspace`). 끝난 세션의 workspace, 앞선 pass가 마치지 못한 회수, launch는 그대로 한다. 화면에서 값을 저장하면 다음 pass부터 다시 만료를 센다. migration은 없다. 되돌리면 앞선 scheduler는 env(compose 기본 86400초, Helm `scheduler.extraEnv`)만 읽으므로, 화면에서 보존 시간을 늘려 두었다면 되돌리기 전에 그 값을 `.env`나 `scheduler.extraEnv`에 옮겨 적는다. 그러지 않으면 앞선 scheduler가 더 일찍 volume을 지우고, checkpoint 없는 `stopped` 세션의 volume에만 남은 작업은 사라진다([데이터별 보존](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/storage/#데이터별-보존)).
- **세션 이벤트 보관의 기간과 세기만/실제로 옮기기도 env가 아니라 설정 > 워크스페이스 > 실행 한도 "세션 기록 보관"에서 owner가 저장한다. migrate가 `SESSION_ARCHIVE_AFTER_DAYS`·`SESSION_ARCHIVE_DRY_RUN`을 한 번 옮겨 담고, 보관 job은 실행마다 DB에서 두 값을 읽는다**(JeongJaeSoon/werft#1743). 옮기는 방식과 로그는 아래 실행 한도 항목과 같다. Compose의 `maintenance`는 두 env를 받지 않고, 두 값은 `.env`·호스트 env에서 migrate에만 넘어간다. `maintenance`에 overlay로 넘기던 값은 올리기 전에 `.env`로 옮기거나 올린 뒤 화면에서 저장한다. Helm은 `sessionArchive.afterDays`·`dryRun`의 chart 기본값(180, `true`)을 지웠다. 설치 values에 적은 값만 migrate Job에 들어가고(`0`·`false`도 값이다), 보관 CronJob은 두 값을 받지 않는다. 앞선 chart는 범위 밖 `afterDays`에서 렌더를 멈췄지만, 이제는 렌더가 되고 migrate가 그 키를 막는다. 아무것도 넣지 않은 설치는 앞선 기본값(180일, 세기만)을 쓴다. 앞선 판이 거절하던 값(날짜는 숫자만, dry run은 `true`·`false`·`1`·`0`만)은 옮기지 않고 그 키를 막는다. 막힌 동안 보관 job은 아무것도 옮기지 않고 `Session archive refused: its settings cannot be read`(키 이름만)를 남기고 1로 끝난다. Compose의 `maintenance` 루프는 종료 코드를 보지 않으므로 이 로그로 본다. `restore`는 설정을 읽지 않아 키가 막혀 있어도 돈다. 화면은 API의 object store 설정으로 보아 보관할 수 없는 설치(`disabled`·`unversioned`)이면 그렇다고 알린다. migration은 없다. 되돌리면 앞선 빌드는 env·values만 읽으므로, 되돌리기 전에 화면의 두 값을 `.env`(Helm `sessionArchive.afterDays`·`dryRun`)에 옮겨 적는다. 그러지 않으면 앞선 빌드가 자기 기본값이나 남은 옛 값으로 보관한다([세션 이벤트 보관](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/storage/#세션-이벤트-보관)).
- **turn 시간과 provider 재시도도 env가 아니라 설정 > 워크스페이스 > 실행 한도에서 owner가 저장한다. migrate가 `MAX_TURN_SECONDS`·`PROVIDER_MAX_RETRIES`를 한 번 옮겨 담고, api·scheduler는 이 env를 읽지 않는다**(JeongJaeSoon/werft#1742). 옮기는 방식과 로그는 바로 아래 항목과 같다. Compose의 `x-installation-limits`에는 `EXECUTION_SLOT_LIMIT`만 남고, 두 값은 `.env`·호스트 env에서 migrate에만 넘어간다. api·scheduler에 overlay로 넘기던 값은 올리기 전에 `.env`로 옮기거나 올린 뒤 화면에서 저장한다. Helm은 values에 남은 `config.limits`의 두 키를 migrate Job에만 넣고, chart의 `config.limits` 기본값에서 두 키를 뺐다. 두 키는 scheduler가 읽던 대로 `scheduler.extraEnv`가 `config.limits`보다 이기고, `api.extraEnv`의 두 키는 옮기지 않는다. 아무것도 넣지 않은 설치는 앞선 기본값(3600초, 2회)을 쓴다. 옮긴 값이 떠 있는 worker의 값과 같으면 올린 뒤에도 그 worker는 그대로 돈다. scheduler는 pass마다 콘솔 값을 읽어 그 pass가 예약하는 launch에 고정한다. 값을 바꾸면 다른 값으로 뜬 worker 가운데 쉬고 있는 것은 바로 내려가고, turn을 돌고 있는 것은 받은 값으로 그 turn을 마친 뒤 내려간다. 값을 고정하기 전에 예약된 launch는 컨테이너·Pod env의 값으로 견주고, 그 env도 읽지 못하는 claim된 worker의 drain 기한은 turn 시간이 가질 수 있는 가장 긴 값(604800초) + 5분이다. 범위를 벗어난 env 값(예: `MAX_TURN_SECONDS=0`)은 앞선 릴리스와 달리 api·scheduler의 시작을 멈추지 않는다. 옮기지 않고 그 키를 막으며, 막힌 동안 scheduler는 새 launch를 예약하지 않고(로그 `Launches skipped: the worker limits cannot be read`) 값을 고정하기 전에 예약된 launch도 다시 만들지 않는다(`Launch held: …`). `GET /v1/limits`·`GET /v1/sessions/{id}/usage`도 `503`이다. 화면에서 값을 저장하면 풀린다. migration은 없다. 되돌리면 앞선 빌드는 env를 읽으므로(없으면 compose·chart 기본값), 화면에서 바꾼 값을 쓰려면 env·values에 다시 넣는다([웹으로 옮긴 실행 한도](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#웹으로-옮긴-실행-한도)).
- **세션 비용·토큰, 대기 메시지, 입력 보관, 작업 공간 용량 한도는 env가 아니라 설정 > 워크스페이스 > 실행 한도에서 owner가 저장한다. migrate가 `SESSION_COST_LIMIT_USD`·`SESSION_TOKEN_LIMIT`·`QUEUED_INPUT_LIMIT_PER_SESSION`·`STORAGE_LIMIT_BYTES`·`WORKSPACE_ENFORCE`를 한 번 옮겨 담고, 어느 role도 이 env를 읽지 않는다**(JeongJaeSoon/werft#1734). migrate는 schema migration 뒤, 어느 role보다 먼저 저장한 값이 없는 키에만 env 값을 옮기고 값 없이 `note:` 줄을 남긴다. 워크스페이스가 있으면 작성자 없는 감사 기록(`by: "env_import"`)을 남긴다. 빈 값은 넣지 않은 것으로 본다. Compose는 `.env`·호스트 env의 이 값을 migrate에만 넘기므로, api·scheduler에 overlay로 넘기던 값은 올리기 전에 `.env`로 옮기거나 올린 뒤 화면에서 저장한다. Helm은 values에 남은 `config.limits`의 네 키와 `api.workspaceEnforce`를 migrate Job에만 넣는다. `api.extraEnv`의 같은 이름도 migrate Job에 넣고(같은 이름이 둘이면 `api.extraEnv`가 이긴다), api Pod에도 그대로 남지만 api는 읽지 않는다. values의 `api.workspaceEnforce: warn` 기본값을 뺐다. 아무것도 넣지 않은 설치는 앞선 기본값과 같은 값을 쓴다. 모든 role을 이 버전으로 올린 뒤 env·values의 그 줄을 지운다. 남아 있으면 migrate가 돌 때마다 `Ignored removed settings` 줄이 나온다. 저장한 값은 env가 바꾸지 않는다. 범위를 벗어난 값은 옮기지 않는다. 앞선 릴리스는 시작을 멈췄지만, 이제는 시작한 뒤 화면에서 값을 저장할 때까지 그 키를 읽는 일만 `503 BACKEND_UNAVAILABLE`로 거절한다. 세션 한도 네 키(비용·토큰·대기 메시지·입력 보관) 중 하나라도 막히면 새 세션과 메시지, `GET /v1/limits`·`GET /v1/sessions/{id}/usage`가 거절된다. 세션 비용이나 토큰이 막히면 scheduler는 launch를 건너뛴다. 설정을 60초 넘게 읽지 못할 때(DB 장애)도 같다. 같은 `Idempotency-Key`로 다시 보낸 요청은 막힌 동안에도 저장한 답을 받는다. 낮춘 비용 상한은 실행 중인 세션의 다음 provider 호출부터, 올린 상한은 다음 claim부터 걸린다. 이미 떠 있는 worker는 claim 때 받은 작업 공간 용량 정책을 계속 쓴다. `PENDING_REQUEST_TTL_SEC`도 이제 API 첫 기동이 아니라 migrate가 옮기고, Helm은 `api.extraEnv`의 그 값을 migrate Job에 넣는다. `v0.2.0` 이상에서 이미 옮긴 설치는 할 일이 없다. 되돌릴 때 `installation_config` 표는 지우지 않는다. 화면에서 바꾼 값을 되돌린 빌드에서도 쓰려면 env·values에 다시 넣는다([웹으로 옮긴 실행 한도](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#웹으로-옮긴-실행-한도)).
- **`MAX_TURN_SECONDS`·`PROVIDER_MAX_RETRIES`는 launch가 예약될 때 그 launch에 고정되고 격리 stamp에서 빠진다. 값을 바꿔도 worker가 한꺼번에 교체되지 않는다**(JeongJaeSoon/werft#1739). 전에는 둘 중 하나를 바꾸면 모든 worker가 stale이 됐다. claim된 worker는 새 `MAX_TURN_SECONDS` + 5분 기한으로 drain됐고, claim되지 않은 worker는 교체 횟수를 쓰며 다시 만들어졌다. 이제 claim된 worker는 받은 값으로 지금 turn을 마친 뒤 내려가고, 기한은 그 worker의 turn 시간 + 5분이다. claim되지 않은 launch는 반납되고 세션이 새 값으로 다시 예약한다(경고 `Launch was reserved with other worker limits`, pass 로그 `launch_limits_changed_count`). 다른 사유(격리 계약, 회수된 이미지)의 drain 기한도 그 worker가 받은 turn 시간으로 잰다. 올릴 때 할 일은 없고 migration도 없다. 앞선 판이 만든 컨테이너·Pod는 그 값이 지금 값과 같으면 그대로 쓴다. 되돌리면 앞선 판은 이 판이 만든 컨테이너·Pod를 모두 stale로 보고 한 번씩 교체한다. claim된 것은 turn을 마친 뒤 교체한다([turn 시간과 재시도를 바꿀 때](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/explanation/isolation#turn-시간과-재시도를-바꿀-때)).
- **게시 chart의 기본 worker 이미지가 그 릴리스의 Claude·Codex 두 이미지 목록(`images.workers`)으로 바뀐다. 패키지의 `images.worker`는 비어 있고, Helm values의 `images.workerCodex`는 없어졌다**(JeongJaeSoon/werft#1737). 새 설치는 두 엔진의 세션을 함께 띄운다. 올리기 전에 단일 이미지를 유지할지 목록으로 바꿀지 정한다. 두 절차 모두 [Kubernetes 업그레이드](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-kubernetes)에 있다. control-host를 먼저 바꾸는 1단계는 두 설치에 같다.
  - 단일 이미지를 유지하려면 values에 `images.workers: []`와 `images.worker`의 repository·digest·runtime을 적는다. 값은 대상 chart의 `files/release-images.json`에서 얻는다. 1단계의 `next_workers control`과 2단계의 `worker.json`이 이 값을 만든다. Codex 이미지를 배포하는 설치는 2단계의 `ENGINE`을 `codex`로 둔다.
  - 목록으로 바꾸려면 [이미지 목록 설치의 upgrade](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-kubernetes#이미지-목록-설치의-upgrade)를 따른다. 2단계는 대상 chart의 `files/next-workers.jq final`로 만든 목록을 넘긴다. 처음 바꿀 때는 `KNOWN`에 배포된 이미지(있으면 직전 이미지도)의 `releasedAt`을 적고, runtime 없이 배포했다면 runtime도 적는다(JeongJaeSoon/werft#1731).
  - 이 절차 없이 올리면 결과는 설치에 따라 다르다. values에 `images.worker`를 적은 설치는 render에서 실패한다(`set images.workers: [] to deploy images.worker alone`). hook과 migration은 돌지 않는다. 적지 않은 설치는 목록 설치로 바뀌고, 지금 이미지를 직전 이미지로 남기지 않는다. 지금 이미지의 checkpoint를 목록의 이미지가 복원하지 못하면(엔진·SDK·CLI가 다르거나 runtime 없이 배포한 이미지) 업그레이드 전 검사가 승인할 수 없는 `refused`로 멈춘다.
  - values에 적은 목록은 기본 목록과 합쳐지지 않는다. Helm이 목록을 통째로 바꾸기 때문이다. 목록 설치는 릴리스마다 같은 절차로 새 목록을 만든다. 그러지 않으면 새 릴리스의 worker 이미지가 들어가지 않는다.
  - `images.workerCodex`를 읽던 스크립트는 같은 chart의 `files/release-images.json`이나 release manifest의 `images["worker-codex"]`·`workerCodexRuntime`·`workerCodexReleasedAt`을 읽게 바꾼다. 셋 다 그대로 남는다.
- **`HEARTBEAT_TTL_SEC`의 하한이 20초 초과에서 15초 초과로 내려가고, worker가 옛 API를 위해 하던 호환 재시도가 없어진다**(JeongJaeSoon/werft#1983).
  - 하한은 worker의 lease 안전 마진(10초)과 heartbeat 간격(5초)의 합이다. 10초마다 heartbeat를 보내던 옛 worker는 지원 창 밖이다. 그런 worker가 아직 돌 때 TTL을 20초 이하로 낮추면 그 attempt는 첫 heartbeat 무렵 lease를 잃는다. TTL을 낮추기 전에 옛 worker가 남아 있지 않은지 본다.
  - worker는 strict API가 400으로 거절한 release(`stop_kind`)와 pending-control(`settled[].reason`·`answer_result`)을 그 필드를 뺀 채 다시 보내지 않는다. 로그 `worker.release.stop_kind_refused`·`worker.pending.settlement_detail_refused`도 더 나오지 않는다. 지원 창 안의 API는 이 필드를 모두 받으므로, control-host를 먼저 올리는 순서를 지키면 할 일은 없다.
- **worker가 `packages`가 없는 bootstrap claim을 계약 위반으로 거절한다**(JeongJaeSoon/werft#1991). 지원 창 안의 control-host(`v0.3.0`부터)는 claim마다 `packages`를 보내므로, control-host를 먼저 올리는 순서를 지키면 할 일은 없다. `packages`를 보내지 않는 더 옛 control-host에 이 worker 이미지를 붙이면 세션이 시작하지 않는다. 그런 control-host를 만났을 때 HOME의 npm·Bundler·Go 설정을 지우던 동작도 없어졌다.
- **에이전트 slug 유일 색인이 지우지 않은 에이전트만 보는 부분 색인(`WHERE deleted_at IS NULL`)으로 바뀐다. 그래서 rolling deploy 중이나 되돌린 뒤 옛 코드에서는 에이전트 생성이 실패한다**(JeongJaeSoon/werft#1807).
  - 원인: 옛 replica의 `ON CONFLICT`에는 `WHERE`가 없어서 PostgreSQL이 맞는 색인을 찾지 못한다.
  - 대처: 모든 api replica가 새 이미지로 바뀔 때까지 에이전트를 만들지 않는다.
  - 되돌릴 때: 지운 에이전트와 같은 slug가 다시 쓰이지 않았다면 migration `0290`의 색인을 전체 유일 색인으로 되돌린다.
  - 이번 판의 `DELETE /v1/agents/{id}`는 행을 지우지 않는다. 대신 에이전트를 보관하고, 그 에이전트의 surface 바인딩·신원·에이전트 API 키를 같은 트랜잭션에서 회수한다. 기존 세션은 그대로 읽힌다.
  - 같은 트랜잭션에서 그 에이전트 전용 Slack 앱의 signing secret·client secret·bot token을 지운다.
  - 앱 행과 Slack 쪽 앱은 남는다. Slack에서 앱을 없애려면 따로 지운다.
- **변수·워크스페이스 MCP 서버·GitHub App·로그인 공급자·로그인 방법·Slack config token을 지우면 행이 `deleted_at`·`deleted_by`와 함께 남는다. 비밀은 지울 때 같이 없어진다**(JeongJaeSoon/werft#1796). migration `0289`가 여섯 표에 두 열을 더하고, 이름·issuer·App id·subject의 UNIQUE를 지우지 않은 행만 보는 부분 index로 바꾼다. `slack_config_tokens`는 새 `id` PK를 받는다. 롤링 배포 중 앞선 api replica는 지운 행을 걸러 내지 않으므로 새 replica가 지운 것을 다시 보여 줄 수 있고, 로그인 공급자 생성은 500으로 실패한다. 모든 replica가 바뀌면 해당 없다. 되돌릴 때는 앞선 판이 지운 행을 살아 있는 행으로 읽으므로, 먼저 여섯 표에서 `DELETE … WHERE deleted_at IS NOT NULL`로 지운 행을 없앤다.
- **에이전트 release가 없는 열린 세션은 올린 뒤 API가 기동할 때 닫힌다**(JeongJaeSoon/werft#2028). 기동할 때마다 남은 것을 다시 찾으며, 요청을 받는 것과 함께 뒤에서 돌므로 요청을 받기 전에 끝난다는 보장은 없다. release를 요구하기 전에 접수된 세션이라 어떤 worker도 맡지 못하고 열린 채 남아 있던 것이다. recovery close와 같은 방식으로 닫힌다(대기 입력은 `SESSION_CLOSED`로 취소되고, 기다리던 제어 receipt는 `CONTROL_SUPERSEDED`로 실패한다). 닫은 수가 API 로그 `Sessions without an agent release closed` 한 줄로 남는다. 닫지 못한 세션은 세션 id와 함께 경고로 남고 다음 기동에서 다시 시도한다. 대상이 없으면 아무 일도 일어나지 않는다. 할 일은 없고, 그런 세션을 따로 보고 있었다면 로그를 확인한다.
- **쓰지 않는 표 `catalog_authority`·`owner_workspace_map`·`push_continuations`를 행째 지운다**(JeongJaeSoon/werft#2010). migration `0305_drop_unused_tables`가 지운다. `v0.1.0` 이후 어느 릴리스도 앞의 두 표를 읽거나 쓰지 않았고, `push_continuations`를 쓴 마지막 릴리스는 `v0.1.1`이므로 지원 창 안의 이미지는 영향이 없다. 다만 표에 행이 남아 있을 수 있다. `catalog_authority`에는 설정 파일 카탈로그 시절에 활성화한 revision 한 행, `owner_workspace_map`에는 운영자가 손으로 넣은 owner와 워크스페이스의 매핑, `push_continuations`에는 `v0.1.1` 이하가 만든 이어 턴 기록이다. 행이 있으면 migrate 로그 `db.migrate.notice`에 표마다 지운 행 수가 남는다(`0305: dropped rows: …`). 그 행이 필요하면 올리기 전에 백업한다. 0305 아래로 스키마를 내려도 행은 돌아오지 않는다.
- **Slack·GitHub 계정 연결의 일회용 state가 봉인된 cookie로 바뀌어, 올리는 순간 진행 중이던 연결은 한 번 실패한다**(JeongJaeSoon/werft#1997). `werft_slack_link`·`werft_github_link`의 값을 로그인 공급자 flow cookie와 같은 방식(AES-256-GCM, master key에서 뽑은 키)으로 봉인한다. 옛 형식의 cookie는 읽지 않으므로, 올리기 전에 연결을 시작해 동의 화면에 있던 사람은 callback에서 `400`(다시 시작 안내)을 받고 처음부터 다시 한다. 호환 경로는 없다. 데이터와 이미 연결된 계정에는 영향이 없다. Slack 연결도 이제 서버가 시작 뒤 10분을 검사한다(이전에는 브라우저의 cookie 만료에만 기댔다).
- **계정 연결 거절 응답 여덟 가지(`BAD_REQUEST`·`SLACK_NOT_INSTALLED`·`LINK_TEAM_MISMATCH`·`LINK_TAKEN`·`LINK_EXISTS`·`GITHUB_LINK_NOT_CONFIGURED`)의 `error.message` 첫 문장 끝맺음이 합니다체로 바뀐다(예: "연결돼 있어요" → "연결돼 있습니다")**(JeongJaeSoon/werft#1893). `code`·HTTP 상태·`retryable`은 그대로다. 이 글을 글자로 비교하는 연동이 있으면 `code`로 판단하게 바꾼다. migration은 없다.
- **api가 멈추기 시작하면 열린 세션 이벤트 스트림(SSE)을 바로 끝내, 열린 스트림이 있어도 종료가 드레인 상한(35초)을 기다리지 않는다**(JeongJaeSoon/werft#2032). 할 일은 없다. stop grace는 그대로 두어도 된다.
  - api 재시작·재배포 때 콘솔과 SDK의 이벤트 스트림은 곧바로 끊기고, 새 api에 `Last-Event-ID`로 다시 붙어 놓친 이벤트 없이 이어진다. 이전에는 스트림이 드레인 상한까지 붙어 있다가 잘렸다.
  - 로그 `SSE stream closed`의 `reason`에 `shutting_down`이 생긴다. 열린 스트림 때문에 `Drain deadline passed` 경고가 나던 종료는 이제 `In-flight requests drained`로 끝난다.
- **세션 제목 생성·Luna 판정·GitHub Packages token 확인 호출이 설정된 주소 밖으로 나가지 않는다. redirect를 따라가지 않고, 메타데이터·link-local 주소로 풀린 이름은 거절한다**(JeongJaeSoon/werft#1986).
  - 제목·판정 호출은 `SESSION_TITLE_EGRESS_URL`의 host:port(egress proxy)에만 간다. 사설 주소와 plain http는 계속 된다. 모델 서버 주소는 전처럼 proxy가 판단하므로, 사설 모델 서버 때문에 새로 설정할 것은 없다.
  - token 확인은 `GITHUB_PACKAGES_API_URL`의 host:port에만 간다. 기본값 `https://api.github.com`은 공인 주소로 풀릴 때만 부른다. 사내 DNS가 `api.github.com`을 사설 주소로 돌려주는 설치는 token 등록이 "확인할 수 없음"으로 실패한다. 이때는 `GITHUB_PACKAGES_API_URL`에 그 주소를 직접 적는다. 직접 적은 주소는 http이거나 사설 주소여도 된다.
  - `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`(workspace MCP 서버용)에 proxy를 넣을 필요는 없다. 넣지 않는다.
- **egress proxy와 API가 같은 IP 주소 판정을 쓴다. 경계 주소는 거절 쪽으로 바뀌었다**(JeongJaeSoon/werft#1987). 올리기 전에 allowlist에 둔 이름이 아래 주소로 풀리지 않는지 확인한다. 그런 이름이 있으면 그 목적지는 올린 뒤 `403`(proxy) 또는 `address_not_allowed`(API)가 된다.
  - egress proxy는 6to4(`2002::/16`), Teredo를 포함한 `2001::/23`, `2000::/3` 밖의 IPv6(`::a.b.c.d`, `::ffff:0:a.b.c.d`, `4000::/2` 등), `3fff::/20`, site-local `fec0::/10`를 reserved로 거절한다. 이전에는 6to4와 `::a.b.c.d`를 안에 든 IPv4로 판정했고, 나머지는 public(`fec0::/10`은 private)으로 통과시켰다. `EGRESS_PRIVATE_ALLOWLIST` 목적지도 `fec0::/10`로 풀리면 거절된다.
  - API의 IdP·모델 공급자·워크스페이스 MCP 요청은 앞자리가 0인 IPv4 답(`010.0.0.1`)을 거절한다. 이전에는 `10.0.0.1`로 읽었다.
  - 연결의 `billing: none`과 저장소 `api_base`의 http 허용에서 link-local(`169.254.0.0/16`, `fe80::/10`)이 사설 주소에서 빠졌다. 그런 endpoint의 연결은 콘솔에서 더할 때와 설정 문서로 seed할 때 거절된다. egress proxy는 link-local에 닿지 않으므로 이 연결은 원래 동작하지 않았다. IPv6 안에 쓴 IPv4(`::ffff:10.0.0.1` 등)는 계속 사설로 보지 않는다.
- **API가 EGRESS 허용 목록을 proxy와 같은 방식으로 한 번 읽어, 올린 뒤 콘솔 경고와 collector 경고가 달라질 수 있다**(JeongJaeSoon/werft#2009). 설정 값은 그대로 두어도 된다. 경고가 새로 나오면 목록을 확인한다.
  - 모델 연결 콘솔의 "egress 허용 목록 밖" 경고가 워크스페이스 MCP 등록 검사와 같은 목록을 쓴다. `API.Anthropic.com:443`이나 `github.com.:443`처럼 대소문자나 끝의 점이 다른 항목, `[fd00::1]:8443` 같은 IPv6 항목에 맞는 주소는 이제 경고하지 않는다. 쉼표와 공백만 있는 값은 "목록을 모름"으로 읽어 어떤 주소에도 경고하지 않는다(이전에는 모든 주소에 경고했다). 등록이 `credential_allowlist_unset`으로 거절하는 것과 같다.
  - OTLP collector가 worker 허용 목록(`EGRESS_ALLOWLIST`·`EGRESS_PRIVATE_ALLOWLIST`)에 있다는 기동 경고 `tracing.collector_on_egress_allowlist`가 host 끝의 점을 무시한다. `collector.internal.:4318` 같은 항목에도 이제 경고가 나온다.
  - proxy가 기동을 거절하는 항목(포트가 없거나 1~65535의 정수가 아닌 항목)은 API도 버린다. 콘솔 목록에서 빠지고, 포트 없는 `collector.internal`에는 collector 경고가 더는 나오지 않으며, `[fd00::1:443]` 같은 항목이 `[fd00::1]:443` 등록을 허용하지 않는다.
- **모델 연결의 "사용할 모델"은 공급자가 알려 준 목록에서 체크해 고른다. 그래서 api가 연결의 key로 공급자의 `GET /v1/models`를 직접 부르고, 그 호스트는 api의 `EGRESS_CREDENTIAL_ALLOWLIST`(사설 서버는 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`)에 있어야 한다**(JeongJaeSoon/werft#1773). Compose와 Helm은 proxy와 api에 같은 목록을 주고 기본값에 `api.anthropic.com:443`·`api.openai.com:443`이 있으므로, 기본값을 쓰는 설치는 할 일이 없다. 목록을 바꿔 쓰는 설치, 그리고 LiteLLM·호환 서버를 쓰는 설치는 그 endpoint의 `host:port`가 api 쪽 목록에도 있는지 본다. 없으면 화면이 그 이유(`host_not_allowed`, 목록이 비면 `credential_allowlist_unset`)를 보이고 목록을 읽지 않으며, 저장된 모델은 그대로 둔다. 모델 이름을 손으로 적던 입력 칸은 없어졌다. 공급자가 목록을 주지 않는 경우에도 이미 저장된 모델은 체크된 채 남고 저장할 수 있지만, 새 이름을 손으로 더할 수는 없다. 그런 연결은 API(`POST /v1/installation/settings/connections/{id}/models`)로 넣는다. 이 route는 이름을 그대로 받는다. migration은 없다. 되돌리면 앞선 화면의 입력 칸이 돌아오고, 이 판이 저장한 목록은 그대로 쓰인다.
- **Slack 계정 연결(Sign in with Slack)이 로그인 공급자와 같은 주소 규칙과 id_token 검사를 받는다**(JeongJaeSoon/werft#1995).
  - API는 Slack에 https로만 요청한다. `slack.com`이 loopback·link-local·reserved 주소로 풀리면 보내지 않고 연결이 `503`으로 끝난다. 그런 DNS·프록시를 두었다면 올리기 전에 바로잡는다.
  - id_token은 `exp`·`iat`·`sub`가 있어야 하고, `aud`가 client 하나뿐이어야 한다. `iat`는 앞으로 60초, 뒤로 11분까지 받는다(이전에는 미래의 `iat`를 1초도 받지 않았다). 서버 시계가 크게 어긋나면 연결이 `400`으로 거절된다.
  - mock Slack 시험 스택은 `MOCK_SLACK_OIDC_ISSUER`의 host:port에만 평문 http와 사설 주소를 허용한다.
- **초대 없이 가입(JIT)은 어느 OIDC 공급자에서든 허용 도메인이 하나 이상 있어야 켜진다**(JeongJaeSoon/werft#1964). 지금까지는 Google issuer만 막았다. migration은 없고, 이미 허용 도메인 없이 켜진 공급자는 바꾸지 않아 로그인과 가입이 전처럼 된다. 그런 공급자는 공급자 화면의 **초대 없이 가입** 줄에 그 공급자의 계정이면 누구나 초대 없이 가입한다는 경고가 보인다. 판정은 `jit_role`이나 `allowed_domains`를 바꾸는 요청에만 한다.
- **공급자 로그인에서 그 공급자 계정이 아직 어느 계정과도 연결되지 않았고, 워크스페이스의 활성 계정 하나만 같은 이메일을 쓰며 공급자가 그 주소를 확인했으면(`email_verified: true`) 그 계정에 자동으로 연결하고 로그인시킨다**(JeongJaeSoon/werft#1808). migration은 없다. 계정을 합치지는 않는다. 허용 도메인·공급자 켜짐·초대 규칙은 연결보다 먼저 그대로 적용된다.
  - 연결하면 receipt `link_login_method`(`via: "verified_email"`)와 api 로그 `Login method linked by verified email`(주소 없음)이 남는다.
  - `LOGIN_LINK_REQUIRED`(409)는 그 계정이 이 공급자의 다른 계정과 이미 연결됐거나, 초대에서 공급자가 초대와 다른 주소를 확인했을 때만 나온다.
- **허용 답의 `reason`을 버리지 않고, 도구가 실행된 뒤 모델에게 승인자의 지시로 전한다. 지시를 전하지 못하는 worker가 등록한 대기 요청에 `reason`이 붙은 허용을 보내면 `400`으로 거절하고 요청은 열린 채 남는다**(JeongJaeSoon/werft#1903). migration은 없다. 거절 메시지는 `This session's worker cannot hand an approval note to the model; allow without a reason`이다. 올리기 전에 등록된 대기 요청도 같으므로 그런 요청은 `reason` 없이 허용한다. 멈춰 둔(parked) 요청은 서버의 이어 가기 메시지로 지시를 전하므로 거절하지 않는다. 거부의 `reason`은 지금처럼 사유다.
- **API가 웹에서만 막던 입력과 웹·API가 달리 보던 입력을 같은 규칙으로 거절한다. 앞선 판이 받던 요청 일부가 `400`이 될 수 있으므로 API로 값을 보내는 연동은 요청을 확인한다**(JeongJaeSoon/werft#1804). migration은 없다. 새 규칙은 쓰기에만 적용하고, 이미 저장된 값은 그대로 읽힌다.
  - 세션 생성과 메시지 전송에서 공백만 있는 `message`를 거절한다. 답변의 `reason`·`free_text`는 공백만 있거나 UTF-8로 8 KiB(`ANSWER_TEXT_MAX_BYTES`)를 넘으면 거절한다. Slack 경로도 같은 규칙이다.
  - 표시 이름·워크스페이스 이름·에이전트 이름과 설명은 앞뒤 공백을 잘라 내고, 공백만 있는 이름은 거절한다.
  - 에이전트 GitHub 저장소는 토글·선택에서도 32개 상한을 지킨다. 상한은 늘릴 때만 보므로 이미 넘은 에이전트도 줄이는 쪽은 저장된다. `actions_allow`의 `agent/` ref와 중복 항목도 거절한다.
  - 이미 구성원인 주소로 `POST /v1/invites`를 보내면 `400 BAD_REQUEST` 대신 `409 ALREADY_EXISTS`(`details`: `{ "field": "email", "reason_code": "already_member" }`)로 거절한다(JeongJaeSoon/werft#1795).
- **master key를 `PLATFORM_SECRET_KEY` 말고 `PLATFORM_SECRET_KEY_FILE`(키를 담은 파일의 경로)로도 줄 수 있다. 서버와 운영자 명령이 같은 로더로 읽는다**(JeongJaeSoon/werft#1994). migration은 없고, `PLATFORM_SECRET_KEY`만 쓰는 설치는 그대로다.
  - 둘 다 있으면 같은 키여야 한다. 다르면 `master_key_mismatch`, 파일을 못 읽거나 비었거나 둘 다 없으면 `master_key_missing`, 64자리 hex가 아니면 `master_key_invalid`다. 메시지에는 설정 이름만 남는다.
  - 컨테이너 안에서 운영자 명령을 돌릴 때는 그 명령의 환경에도 둘 중 하나가 있어야 한다. entrypoint가 서버 프로세스에만 키를 넘기는 구성은 아래 `private-channel-sessions.ts` 항목의 방법을 따른다.
- **Claude 모델의 새 release는 `auto` 권한 모드로 돈다. 연결의 자동 모드 판정과 그 API는 없어졌다.**(JeongJaeSoon/werft#1778) Claude 모델은 `anthropic` 연결의 모델, 또는 `litellm` 연결에서 `claude-`·`anthropic/claude-`로 시작하거나 `sonnet`·`opus`·`haiku`·`fable`(`[1m]`이 붙어도 된다)과 정확히 같은 모델 id다. 그 밖의 모델(`my-sonnet-proxy`처럼 계열 이름을 품기만 한 id 포함)과 Codex 연결(`openai_responses`)은 `default`다. 세션의 모델이 다음 판으로 옮겨 가면 모드도 새 모델로 다시 정한다. 자동 모드는 그것을 지원하는 모델에서만 동작한다([Claude Code의 자동 모드 요건](https://code.claude.com/docs/en/permission-modes#eliminate-prompts-with-auto-mode)). 모드는 release에 적힌 값이 아니라 이 규칙으로 정하므로, `default`로 만든 옛 Claude 모델 release의 세션도 `auto`로 돈다(바로 아래 JeongJaeSoon/werft#2070 항목).
  - **`auto`도 `default`와 같은 작업 공간 규칙을 받는다.** `git`·`gh`, `sed`, 작업 공간 안 쓰기·`mkdir`, 조회는 분류기 없이 실행되고, 묻기 목록(비밀 경로, `git --output`, 비밀 이름의 `git add` 등)에 걸린 호출은 분류기가 아니라 사람에게 권한 요청으로 간다. 그래서 `auto` 세션에도 사람이 답할 권한 요청이 생길 수 있다. `bun run`·`npm run`·`npx` 같은 스크립트 실행은 엔진이 `auto`에서 허용을 빼므로 분류기가 판정한다. 분류기를 쓸 수 없는 연결에서는 분류기가 판정할 호출이 거부된다.
  - **엔진 설정은 인자가 아니라 파일로 넘긴다.** worker는 엔진을 시작할 때마다 합친 설정(플랫폼 기본값, 자동 모드 규칙)을 체크아웃 밖의 `$CLAUDE_CONFIG_DIR/launcher-settings.json`(이미지에서는 `/home/bun/.claude/launcher-settings.json`)에 새로 쓰고 그 경로를 `--settings`로 준다. 파일에는 그 파일 자신의 편집을 막는 deny 규칙(`Edit(~/…)`, `Edit(//…)`)이 함께 들어가고, 세션 중에 바뀌어도 다음 엔진 시작 때 다시 쓴다. 그래서 설정 크기에 걸던 엔진 인자 한도(100 000바이트)는 없어졌다.
  - `--fake-model` 스택의 `fake-messages`는 자동 모드의 안전 검사에 언제나 허용으로 답하므로, 그 스택의 예시 release도 `auto`로 돈다. 사람에게 권한을 묻는 것은 묻기 규칙에 걸린 호출뿐이라, 문서 예제의 권한 요청 단계는 `tee` 대신 묻기 규칙에 걸리는 `sed -n "w …"`로 파일을 쓰고, 데모 데이터의 권한 요청 세션은 작업 공간 규칙의 묻기에 걸리는 명령을 쓴다.
- **세션의 권한 모드를 release에 적힌 값이 아니라 지금 규칙(연결과 모델)으로 정한다. 그래서 `default`로 만든 옛 Claude 모델 release의 세션이 `auto`로 바뀐다**(JeongJaeSoon/werft#2070). migration은 없고, release를 다시 만들 필요도 없다. release id는 그대로다.
  - Claude 모델(`anthropic` 연결, 또는 `litellm` 연결의 Claude 모델 id)은 `auto`, Codex(`openai_responses`)와 Claude가 아닌 모델은 `default`로 돈다. 이미 도는 세션은 다음에 worker가 세션을 받을 때 바뀐다. 세션 상세의 `runtime.permission_mode`도 이 값을 보인다.
  - 그 세션은 사람에게 묻던 호출을 이제 분류기가 판정한다. 묻기 목록에 걸린 호출과 push 승인은 지금처럼 사람에게 간다.
  - 모드를 고르는 설정은 없다. 연결, 에이전트, 설치 설정 어디에도 없고, `default`로 되돌리는 스위치도 없다.
  - release의 `spec_source.permission_mode`는 `default`와 `auto`만 읽는다. `acceptEdits`·`dontAsk`·`plan`·`bypassPermissions`가 적힌 release(지금 서버는 만들지 않는다)는 spec을 읽지 못해 새 세션을 시작하지 못한다.
  - 지원 창 안의 이미지로 되돌리면 옛 release의 세션은 다시 `default`로 돈다.
- **Codex 세션이 작업 공간 규칙의 허용 명령(`git`, `gh`, `sed`, `mkdir`, `bun`·`npm`·`pnpm`·`yarn`의 `test`·`run`)을 묻지 않고 실행한다**(JeongJaeSoon/werft#1778). 앞선 판은 이 명령마다 사람에게 물었다. 묻기 목록 중 Codex 규칙(명령 앞쪽 토큰의 prefix)으로 표현되는 모양만 계속 묻고, 나머지(`git log --output=x`, `git add secret.env`, `git config alias.x …`, `sed -n "w …"` 등)는 묻지 않고 실행된다. 이 허용은 sandbox 밖에서 돈다. 목록과 이유는 [에이전트 권한](https://jeongjaesoon.github.io/werft/ko/agents/permissions/)의 자율 모드 절에 있다. 저장소의 `.codex/rules`는 더는 읽지 않는다(앞선 판에서는 저장소 규칙이 명령을 허용할 수 있었다).
  - **없어진 API:** `POST /v1/installation/settings/connections/{id}/auto-mode`와 연결 응답의 `auto_mode` 필드. 이 경로를 부르던 client는 `404`를 받는다. 콘솔 설정 → 모델 연결의 **자동 모드 판정** 버튼도 없어졌다.
  - DB의 `provider_connections.auto_mode` 열은 데이터를 지우지 않도록 그대로 두고 더는 읽거나 쓰지 않는다. migration은 없다. 지난 판정의 `set_connection_auto_mode` receipt는 그대로 읽힌다.
- **Codex worker 컨테이너에 Werft seccomp 프로필이 걸리고, Kubernetes에서는 노드 라벨 `werft.codex-seccomp-profile=installed`가 붙은 노드에만 배치된다. 기본으로 켜진 chart의 프로필 설치 DaemonSet(`codexSandbox.installer`)에는 Kubernetes 1.30 이상이 필요하다**(JeongJaeSoon/werft#1800, JeongJaeSoon/werft#1815). migration은 없다.
  - Codex의 `auto` 모드는 Codex의 bubblewrap 샌드박스 안에서만 돈다. 샌드박스를 쓸 수 없거나 끈 worker에서는 `auto` 세션이 시작 전에 거절되고 이유에 끄는 값이 남는다. 다른 권한 모드는 그대로 돈다.
  - Kubernetes: 설치 DaemonSet이 worker 노드에 프로필 파일을 쓰고 그 노드에 라벨을 붙인다. 라벨이 붙은 노드가 없으면 Codex Pod는 `Pending`으로 남는다. Security Profiles Operator나 노드 이미지로 프로필을 두는 클러스터는 `codexSandbox.installer.enabled=false`로 끄고, chart의 `files/codex-sandbox-seccomp.json`을 `<kubeletDir>/seccomp/werft/codex-sandbox.json`에 둔 뒤 그 노드에 라벨을 직접 붙인다. 노드에 프로필을 둘 수 없으면 `codexSandbox.enabled=false`로 샌드박스와 `auto`를 끈다.
  - Compose: Codex 이미지의 `WORKER_IMAGE_RUNTIME`을 넣어야 프로필이 걸린다. 끄려면 scheduler에 `CODEX_SANDBOX=disabled`를 준다.
  - AppArmor가 켜진 호스트(Ubuntu·Debian의 기본값)에서는 bubblewrap이 막혀 지금은 Codex `auto`를 쓸 수 없다. 자세한 조건과 설정은 [설정](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/configuration)에 있다.
- **Claude·Codex 엔진이 스스로 쓰던 자동 기억을 끈다**(JeongJaeSoon/werft#1962). migration은 없고 할 일도 없다. Claude는 엔진 환경에 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`이 들어가고, `CLAUDE_` 접두사는 사용자 변수에 예약돼 있어 다시 켤 수 없다. Codex는 기억의 생성과 사용이 꺼진다. 있던 엔진 기억은 옮기지 않는다. checkpoint digest는 바뀌지 않는다.
- **에이전트가 받는 GitHub 도구 설명과 checkpoint 거절 이유가, 브랜치는 worktree 없이 작업 공간에서 `git switch -c <브랜치> <repository_id>/<branch>`로 만든다고 알린다**(JeongJaeSoon/werft#2069). migration은 없고 따로 할 일도 없다.
  - 작업 공간 안의 git worktree·clone은 지금처럼 checkpoint가 거절하고, 그 턴의 push는 `turn_ended_without_checkpoint`로 취소된다. `git worktree`의 묻기 규칙도 그대로다.
- **에이전트가 켠 워크스페이스 MCP 서버를 세션이 쓴다. 그런 서버가 있는 세션은 새 worker 이미지(capability `workspace_mcp`)만 claim한다**(JeongJaeSoon/werft#1751, JeongJaeSoon/werft#1754, JeongJaeSoon/werft#1759). 서버를 등록·인증하는 표는 migration `0286_workspace_mcp_servers`가 더한다. 앞선 worker는 그 세션을 claim하면 재시도 가능한 503(`BACKEND_UNAVAILABLE`)을 받고, 아무것도 묶이지 않는다. 그래서 control-host를 먼저 올리고 worker 이미지를 바꾼다. 바뀔 때까지 그런 세션은 시작하지 않고 기다린다. 워크스페이스 서버가 없는 세션은 앞선 worker도 그대로 claim한다. 새 worker를 앞선 control-host에 붙이면 control-host가 모르는 key를 거절하고, worker는 그 key를 빼고 다시 claim한다. 서버 호출은 proxy를 거쳐 등록한 URL로 가고, 저장된 관리자 자격(OAuth access token 또는 정적 token)이 Bearer로 붙는다. 그러므로 서버의 host:port를 proxy와 api 둘 다의 `EGRESS_CREDENTIAL_ALLOWLIST`(로컬 시험 서버는 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`)에 넣는다. compose는 두 쪽에 같은 값을 준다. api 목록에 없으면 등록이 거절되고, proxy 목록에만 없으면 등록은 되지만 호출이 proxy에서 막힌다. 요청 줄은 등록한 경로와 query 그대로다. 보내는 `tools/call`은 `accepted` `call_mcp` receipt에 서버 이름·연결 generation·도구를 남기고, 그 receipt를 쓰지 못하면 보내지 않는다. 거절된 호출은 같은 receipt에 이유(`workspace_server_unavailable`, `oauth_needs_reauth`, `credential_unavailable`)를 남긴다. 세션은 시작 때의 서버 이름·URL로 고정되므로, 세션 중에 지우거나 URL을 바꾼 서버는 그 세션에서 `workspace_server_unavailable`로 거절되고 다음 세션부터 새 URL을 쓴다. 이 PR에는 migration이 없다(열과 표는 JeongJaeSoon/werft#1754의 0287). 되돌리면 앞선 control-host는 워크스페이스 서버를 claim에 싣지 않으므로, 그 세션은 서버 없이 돈다. 이 판이 만든 checkpoint는 앞선 판에서 config가 달라 resume하지 못하고 새로 시작한다.
- **관리자 없이 14일이 지난 에이전트는 새 세션을 시작하지 않는다. migration `0293_agent_ownerless_since`가 `agents.ownerless_since`(nullable)를 더한다**(JeongJaeSoon/werft#1958, JeongJaeSoon/werft#1961). 관리자가 없는 에이전트는 콘솔에 표시와 경고가 보이고, 14일이 지나면 웹·API·Slack·에이전트 key의 시작이 `409 AGENT_NOT_RUNNABLE`(`details.reason_code: agent_ownerless`)로 거절된다. 이미 열린 세션의 다음 입력은 막지 않는다.
  - 올릴 때 이미 관리자가 없는 에이전트는 올린 뒤 처음 확인한 시각부터 14일을 센다. 계속 쓸 에이전트에는 그 전에 관리자를 둔다. 관리자를 다시 두면 바로 다음 시작부터 된다.
- **성과 판정에는 판정 모델이 필요하다. 판정 모델이 없으면 `always` 규칙을 포함해 어떤 성과도 세지 않고, migration `0291_decision_model_judging_since`가 판정 모델을 켠 시각을 적는다**(JeongJaeSoon/werft#1797). 성과를 계속 셀 설치는 성과 규칙 화면에서 판정 모델을 설정한다. 판정 모델이 없으면 성과 규칙이 잠긴다.
  - 판정은 판정 모델을 켠 시각 뒤의 근거만 본다. 올릴 때 이미 켜져 있던 판정 모델은 migration 시각부터 세고, 그 전 근거로 다시 판정하지 않는다. 그 전에 센 성과는 남는다.
- **사람이 고른 적 없는 빈 값은 이제 GitHub push 승인을 묻지 않는다. 새 에이전트는 사람이 승인을 켜기 전까지 승인 없이 push한다**(JeongJaeSoon/werft#2061). migration은 없고 저장된 설정은 바꾸지 않는다. 판정을 읽는 방식만 바뀐다.
  - 승인 없음으로 바뀌는 것: GitHub 설정을 저장하지 않은 에이전트와 github 설정이 없는 release(핀이 `push_approval: false`인 release 포함), 첨부 저장소 push 정책이 비어 있는(NULL) 설정. 에이전트 GitHub 탭과 `GET /v1/agents/{id}/github`의 `push_attached`도 이 경우 `allow`로 보인다.
  - 그대로인 것: 사람이 켠 **push 전 사람 승인**, 정책 `ask`·`deny`, release 핀의 `push_approval: true`, 읽을 수 없는 설정(계속 사람에게 묻는다), push 승인과 정책 중 더 엄격한 쪽을 따르는 규칙.
  - 올리는 즉시 이미 도는 세션의 다음 push부터 적용된다. 데모 설치에서는 25개 에이전트(NULL 행 9, 설정 없음 16)가 승인 없이 push하게 된다. 사람 승인을 계속 받을 에이전트는 올리기 전에 GitHub 탭에서 **push 전 사람 승인**을 켜고 저장한다.
  - 지원 창 안의 옛 이미지로 되돌리면 빈 값이 다시 사람 승인으로 읽힌다(더 엄격해질 뿐이다).
- **Slack에서 push를 승인·거절한 뒤의 후속 턴이 에이전트의 턴이 되고, 누른 사람의 세션 입력 권한을 더는 보지 않는다**(JeongJaeSoon/werft#2037). 전에는 그 턴의 보낸 사람이 길에 따라 달랐다. 실행 중인 턴을 기다렸다 넣으면 push를 요청한 사람, 바로 넣으면 버튼을 누른 사람이었다. 이제 두 길 모두 요청자가 그 세션의 에이전트(`requester.kind: "agent"`, `auth_method: "push_decision"`)이고 사람 칸(`actor_id`)은 비어, 화면에서 보낸 사람이 사람 이름이 아닌 일반 라벨로 보인다. 그 턴이 세션의 마지막 턴인 동안 commit은 App만으로 귀속된다. PR에 적는 "요청한 사람"은 push를 요청한 턴에서 읽으므로 바뀌지 않는다. 승인·거절은 push 결정 권한만 보므로, 세션 입력 권한이 없는 승인자가 눌러도 후속 턴이 생기고 누른 사람 이름의 메시지 추가 receipt는 생기지 않는다. 같은 push 요청의 후속 턴은 세션에 하나만 생긴다. 세션의 상태 검사(일시 정지, 인수 대기, 체크포인트, 입력 한도)는 그대로다. migration은 없다. 되돌리면 앞선 판은 이 판이 넣은 후속 턴을 요청자 없는 턴으로 읽는다.
- **새 턴마다 요청자가 들어온 자격(인증 근거)을 남기고, 턴 읽기 API(`GET /v1/sessions/{id}/turns`, `GET /v1/sessions/{id}/turns/{turn_id}`)가 `requester`(`kind`·`id`·`auth_method`·`carried`)를 돌려준다**(JeongJaeSoon/werft#2027). migration `0315_turn_requester_auth`가 `turns.requester_auth`(jsonb)와 `tool_call_audits.requester_kind`·`requester_id`(text)를 더한다. 셋 다 nullable이고 기본값·색인·backfill이 없어 표를 다시 쓰지 않는다. 올릴 때 할 일은 없다. 근거는 콘솔 로그인 세션 id, 개인 key id, 에이전트 key의 에이전트, Slack 설치와 연결 계정이고, key의 비밀·cookie·Slack 사용자 id는 담지 않는다. 승인 뒤 이어 가는 턴은 멈췄던 턴의 요청자와 근거를 물려받는다(`carried`가 true). 옛 턴은 고치지 않아 `requester`나 `auth_method`가 null로 보인다. 감사 행의 두 칸은 이 릴리스에서 비어 있다. 되돌리면 앞선 판은 새 칸을 읽지도 쓰지도 않는다([턴에 요청자의 인증 근거를 남기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#턴에-요청자의-인증-근거를-남기는-릴리스)).
- **스킬의 자동 승인이 화면의 '자동 연동' 스위치로 바뀌고, migration `0331_reset_skill_auto_approve`가 이미 켜졌거나 요청 중이던 자동 승인을 모두 끄고 `skill_git_sources`에 칸 `auto_approve_checks_grant_id`를 더한다**(JeongJaeSoon/werft#2055). 업그레이드한 뒤 자동 연동을 쓸 스킬마다 스킬 상세의 GitHub 동기화 구역에서 다시 켜야 한다. 다시 켜지 않으면 새 버전이 승인 대기로 쌓인다. 끈 수는 migration 로그(`db.migrate.notice`)에 `0331: auto-approve turned off on N GitHub skill sources`로 남고, 끈 것이 없으면 아무 줄도 남지 않는다.
  - 켜는 방법이 바뀌었다. 오너나 어드민 한 명이 화면에서 켜고 끈다. 다른 관리자의 동의는 필요 없다. 연동 대상이 브랜치이기만 하면 되고(태그와 커밋은 400 `not_branch`), GitHub의 브랜치 보호 규칙과 PR 리뷰는 보지 않는다.
  - 켜 두면 고정 규칙 검사를 통과한 버전이 사람의 승인 없이 승인되어 현재 버전이 된다. 규칙에 걸린 버전만 승인 대기로 남는다. 켜는 순간에도 한 번 확인해, 승인 대기로 있던 버전(처음 등록한 v1 포함)이 규칙을 통과하면 승인한다.
  - 그 브랜치에 push할 수 있는 사람과 App이 곧 스킬을 바꿀 수 있는 사람이 된다. 에이전트의 App이 그 저장소에 push할 수 있으면 에이전트도 포함된다. 누가 push할 수 있는지는 GitHub ruleset으로 정한다. 고정 규칙 검사는 스크립트가 조합하는 URL이나 base64 같은 내용을 걸러 내지 못한다.
  - 자동 연동을 켜지 않은 스킬은 지금과 같다. 새 버전은 승인 대기로 들어오고 사람이 승인한다.
  - API가 바뀐다. `PUT /v1/workspace/skills/{name}/sync/auto-approve`의 `action`은 `on`과 `off`만 받는다(`request`와 `consent`는 400). 응답의 `git.auto_approve`는 `{ state, enabled_by }`이고 `state`는 `off`나 `on`이다. `last_check.auto_approval`에서 `rule`과 `pull_request`가 빠지고, `reason`은 `checks_failed`와 `baseline_changed`만 남는다. `last_check.trigger.kind`에 `auto_approve`(자동 연동을 켤 때의 확인)가 더해진다. `PUT /v1/workspace/skills/{name}/sync`와 `…/sync/auto-approve`의 응답에 `check`가 더해진다. 그 호출이 돌린 확인이 끝났으면 `checked`, 돌고 있던 확인 뒤로 밀렸으면 `queued`, 확인을 돌리지 않았으면 null이다.
  - 칸 하나를 더하고 값을 바꾸는 migration이라 지원 창 안의 이미지로 되돌려도 된다(옛 이미지는 그 칸을 읽지도 쓰지도 않는다). 되돌린 이미지는 옛 방식(두 관리자의 요청과 동의, 리뷰된 PR)으로 동작하고, 꺼진 설정은 꺼진 채로 남는다. 되돌린 이미지나 올리는 동안 아직 떠 있던 옛 서버가 옛 방식으로 켠 자동 승인, 그리고 옛 서버가 멈췄다 다시 켠 스킬의 자동 연동은 이 버전에서 꺼짐으로 읽히고 아무것도 승인하지 않는다(새 칸은 이 버전만 쓴다). 쓰려면 화면에서 다시 켠다.
  - 스킬의 버전·승인·GitHub 동기화는 이 릴리스에 들어온다(JeongJaeSoon/werft#1971, JeongJaeSoon/werft#1973, JeongJaeSoon/werft#1974, JeongJaeSoon/werft#1975). `v0.3.0`에는 `skill_git_sources`(migration `0296`)가 없으므로, `v0.3.0`에서 바로 올리면 0331이 끄는 자동 승인은 없다.
  - 고정 규칙 검사는 앞 승인 버전과 비교해 scripts·실행 파일 추가, 300줄 넘는 변경, 새 URL 호스트, 보이지 않는 유니코드, 지시처럼 보이는 문장, `description` 변경 중 하나라도 걸리면 그 스킬만 멈추고(`last_check.auto_approval.reason`: `checks_failed`), 같은 push의 다른 스킬은 그대로 승인한다. 멈춘 버전은 검토 화면 맨 위의 "고정 규칙 검사"에서 걸린 규칙을 보고 사람이 승인한다(JeongJaeSoon/werft#2024).
- **Claude 세션은 시작할 때 엔진이 붙인 스킬만 정확히 보는지 확인하고, 어긋나면 시작이 실패한다. 스킬 frontmatter에 `disable-model-invocation: true`와 `user-invocable: false`가 함께 있으면 새 등록은 `bad_frontmatter`로 거절된다**(JeongJaeSoon/werft#1976). migration은 없다. `v0.3.0`은 이 조합을 받았으므로, 이미 등록해 Claude 에이전트에 붙인 스킬에 이 조합이 있으면 올린 뒤 그 세션이 시작하지 못한다. 계속 쓸 스킬은 두 설정 중 하나를 풀어 새로 등록하고 승인해 붙인다. 확인이 끝날 때까지 도구 호출은 기다리고, 실패하면 거절된다.
- **스킬 버전의 `review`에 `superseded`(대체됨)가 생기고, 더 새로운 버전이 승인된 스킬의 승인 대기 버전은 올릴 때 대체됨으로 닫힌다**(JeongJaeSoon/werft#2019).
  - 새 버전이 승인되거나(사람의 승인, 동기화의 자동 승인) 되돌리기로 현재 버전이 되면, 그보다 순번이 작은 보관하지 않은 승인 대기 버전이 같은 transaction에서 `superseded`가 된다. 검토 목록과 승인 대기 수에서 빠지고, 버전 목록에는 '대체됨'으로 보인다. 관리자는 그 버전을 여전히 승인하거나 거절할 수 있고, 되돌리기는 지금처럼 승인된 버전만 고른다.
  - migration `0306_skill_superseded_versions`가 이미 쌓인 승인 대기 버전 가운데 같은 스킬에 순번이 더 큰 승인 버전이 있는 것만 `superseded`로 바꾼다. 그 승인은 receipt를 새로 쓰지 않는다. 바뀔 행 수는 올리기 전에 이 쿼리로 센다: `SELECT count(*) FROM extension_bundles AS old WHERE old.review = 'pending' AND old.archived_at IS NULL AND old.version IS NOT NULL AND EXISTS (SELECT 1 FROM extension_bundles AS newer WHERE newer.workspace_id = old.workspace_id AND newer.name = old.name AND newer.review = 'approved' AND newer.version > old.version);`
  - `GET /v1/workspace/skills` 응답의 `review` 값을 `pending`·`approved`·`rejected` 셋으로만 가정하는 API client는 `superseded`를 다루도록 고친다. 대체를 일으킨 `approve_extension`·`revert_extension` receipt의 `result.superseded`에 닫힌 버전의 id와 순번이 남는다. 알림은 없다.
  - rolling deploy 중 옛 replica에서 한 승인은 아무것도 닫지 않는다. 그 사이 승인한 스킬에 남은 오래된 대기 버전은 관리자가 거절하거나 승인해서 닫는다.
- **비공개 Slack 채널에서 시작한 세션은 새 공유 범위 `private_channel`로 생기고, 그 에이전트를 쓸 수 있는 지금 채널 멤버에게만 보인다**(JeongJaeSoon/werft#2053). migration `0327_private_channel_share_scope`가 `session_shares`의 범위 CHECK에 `private_channel`을 더한다. 따로 할 일은 없다.
  - 보이는 변화: API key(개인 key·에이전트 key 모두, key 주인이 멤버여도)로는 이 세션이 목록에 없고 상세·turns·events·outputs·pending-requests가 `404`다. 판정 기록에는 이유 `private_channel_key`로 남는다. 채널을 나간 만든 사람과 멤버가 아닌 owner·admin도 못 본다(사유를 적은 감사 읽기는 된다. 관리 목록 `/v1/admin/sessions`에는 메타데이터만 `share_scope: private_channel`로 남고, 관리 종료는 채널 밖에서 `404`다). 공유 범위를 바꾸려 하면 409(`reason_code: private_channel_session`)다.
  - 멤버 확인은 api와 slack 역할이 bot token으로 `conversations.members`를 읽고 5분 캐시한다(`groups:read`, 새 scope 없음). 확인하지 못하면(429·Slack 장애·bot이 채널 밖) 멤버에게도 숨긴다. 세션 목록은 `private_channel` 세션이 있는 채널마다 한 번씩, 동시에 8개까지 확인한다.
  - 개인 key의 사용량 합계(`scope=me`)에는 key 주인이 만든 `private_channel` 세션이 이름 없는 금액·개수로 들어간다. 세션을 가리키는 줄(도구 호출, 최근 성과)은 보이지 않는다.
  - 이 릴리스 전에 비공개 채널에서 만든 세션은 그대로 `workspace`다. 운영자 명령 `private-channel-sessions.ts`가 옮긴다(위 항목).
  - 공개 채널·DM·웹·API로 만든 세션은 그대로다.
  - 지원 창 안의 옛 이미지로 되돌리거나 함께 돌리면, 옛 host는 `private_channel` 세션을 만든 사람에게만 보인다. 그동안 다른 채널 멤버는 잠깐 못 보고, 채널을 나간 만든 사람은 그 host에서 (자기 key로도) 계속 본다. 워크스페이스 전체로 넓어지지는 않는다.
- **비공개 Slack 채널에서 생긴 세션은 공유 범위와 상관없이 채널 문을 먼저 지난다. 그래서 채널을 나간 만든 사람은 자기 `private` 세션을 못 보고, API key로는 그 세션에 닿지 않는다**(JeongJaeSoon/werft#2081). migration은 없고 따로 할 일도 없다. `share_scope` 값은 바뀌지 않는다.
  - 세션의 부모 대화가 비공개 채널이면(그 워크스페이스에 있는 그 채널의 binding 가운데 종류를 아는 것의 `surface_kind`. 에이전트와 상관없이 보고, 살아 있는 binding을 먼저 보며, 그중 하나라도 비공개면 비공개다) 그 에이전트를 쓸 수 있는 지금 채널 멤버만 문을 지나고, 그다음 범위의 원래 규칙을 함께 본다. `private`는 만든 사람 본인, `people`·`team`은 지목된 사람, `workspace`는 워크스페이스 규칙이다. `private_channel` 세션은 지금과 같다.
  - 보이는 변화: 비공개 채널의 `private` 세션은 채널을 나간 만든 사람도, 다른 채널 멤버도 목록에서 못 보고 상세가 `404`다. API key(개인 key·에이전트 key 모두)로는 읽기·쓰기·승인이 모두 `404`이고 판정 기록의 이유는 `private_channel_key`다. 공유를 넓혀도(`private`→`workspace` 등) 채널 밖 사람에게는 보이지 않고, 채널을 나간 만든 사람은 공유도 바꾸지 못한다(`404`).
  - 이 릴리스 전에 비공개 채널에서 만든 `workspace`·`people`·`team` 세션도 같은 문을 지난다. 채널 밖의 워크스페이스 멤버와 key는 더 이상 보지 못한다(`private_channel`로 옮기기 전이어도 같다).
  - binding이 없어 종류를 모르는 채널의 세션은 비공개로 본다. 그런 채널이 걸린 판정마다 `warn` 로그 `Channel kind unknown; held private`(`event` `session.private_channel.kind_unknown`, `conversation_count`)를 남긴다.
  - 공개 채널·DM·웹·API로 만든 세션은 그대로다.
  - 지원 창 안의 옛 이미지로 되돌리면 옛 판정(`private_channel` 범위만 채널 문을 지남)으로 돌아간다. 그동안 나간 만든 사람과 key가 다시 자기 `private` 세션에 닿는다.
- **비공개 Slack 채널에서 이 릴리스 전에 만든 세션을 `private_channel`로 옮기는 운영자 명령 `private-channel-sessions.ts`가 생기고, 채널을 공개↔비공개로 바꾸면 그 채널의 binding과 세션이 따라 옮겨진다**(JeongJaeSoon/werft#2073). migration은 없다. 명령을 돌리기 전까지 옛 세션의 범위 값은 `workspace` 그대로이고, 새 세션만 `private_channel`로 생긴다. 옛 세션도 보이는 범위는 위 JeongJaeSoon/werft#2081 항목대로 채널 문을 먼저 지난다.
  - **`v0.4.0`으로 올린 뒤에 돌린다.** 비공개 채널에서 만든 사람이 범위를 `private`로 좁혀 둔 세션에도 채널 확인을 먼저 거는 변경(JeongJaeSoon/werft#2081)이 같은 릴리스에 있다. 그 변경이 없는 이미지에서 돌리면 그런 세션은 채널을 나간 만든 사람과 그 사람의 key에 계속 닿는다.
  - 순서: api 컨테이너에서 `bun run apps/control-host/src/api/private-channel-sessions.ts plan`으로 세션마다 못 보게 될 사람 수(`people_losing`)와 API key로 만든 턴 수(`key_turns`)를 보고, `apply`로 옮긴다. `--workspace <id>`나 `--agent <id>`로 하나만 고를 수 있다. 결과는 한 줄 JSON이고, 다시 돌려도 더 옮기는 것이 없다.
  - 명령은 API가 쓰는 master key를 받아야 한다. 저장된 bot token이 그 키로 열리지 않으면 그 채널은 `unconfirmed_channels`에 `reason` `master_key_mismatch`로 남고 stderr에 한 줄이 나온다(JeongJaeSoon/werft#2088). entrypoint가 서버 프로세스에만 키를 넘기는 구성에서 명령에 키를 주는 방법은 문서 사이트의 Compose 업그레이드 문서 "비공개 채널의 옛 세션을 옮기는 릴리스"에 있다.
  - Slack 앱 설치가 없는 에이전트(`SLACK_NOT_INSTALLED`)의 채널은 `no_install`로 따로 세고, 그런 채널만 남으면 exit 0으로 끝난다(JeongJaeSoon/werft#2089). 비공개 binding이거나 종류를 모르는 채널의 세션은 `private_channel`로 옮기고 공개 binding은 넓히지 않는다. 재설치하면 지금 채널 멤버에게 다시 보인다. 그 밖의 읽지 못한 채널은 지금처럼 exit 3이다.
  - 보이는 변화: 옮긴 세션은 API key(개인 key·에이전트 key 모두)의 목록에서 빠지고 상세가 `404`다. 채널을 나간 만든 사람, 채널 멤버가 아닌 owner·admin, Slack을 연결하지 않은 멤버, 이름으로 공유받은 사람도 못 본다. 그 세션을 key로 폴링하던 연동은 끊긴다. 이름 공유 줄은 지우지 않지만 효력이 없다.
  - 만든 사람이 `private`로 좁혀 둔 세션은 넓히지 않는다(`kept_private`로 센다). 공개 채널 세션은 그대로다.
  - 명령은 채널마다 bot token으로 Slack에 채널 종류를 묻는다(`conversations.info`, 사람 수는 `conversations.members`, 새 scope 없음). 종류를 확인하지 못한 채널(`unconfirmed_channels`)과 옮기지 못한 세션(`skipped`, 이유 `no_channel_conversation`·`no_workspace`·`share_changed`)은 그대로 두고 종료 코드 `3`으로 끝난다. 고친 뒤 다시 돌린다. 공개로 묶였지만 지금 비공개인 채널의 binding은 `private_channel`이 되고 승인을 다시 기다린다(이유 `channel_now_private`).
  - 봇이 빠진 채널은 멤버 목록을 읽지 못해 `members_unconfirmed: true`이고, 옮기면 모두에게 숨는다. 남길 채널이면 명령 전에 봇을 다시 초대한다.
  - 전환: Slack이 채널에 올리는 `channel_convert_to_private`·`channel_convert_to_public` 글(본문은 남기지 않는다)을 받으면 binding과 그 채널의 세션을 한 transaction에서 옮긴다. 글이 늦게 올 수 있어서, 글이 말하는 종류가 아니라 Slack에 지금 물은 종류를 따른다. 다른 채널에서 시작해 이 채널에 이어진 세션은 그 채널을 따르고 넓히지 않는다. 비공개로 바꾸면 위와 같고, **비공개 채널을 공개로 바꾸면 그 채널의 `private_channel` 세션은 워크스페이스에 보인다**(Slack에서 지난 글이 공개되는 것과 같다). 옛 `people`·`team` 범위는 되살리지 않는다.
  - 지원 창 안의 이미지로 되돌려도 된다. 옛 이미지는 `private_channel` 세션을 만든 사람에게만 보인다.
- **`private_channel` 세션의 DM 알림은 지금 채널 멤버에게만 가고, 인수는 채널 멤버가 한다**(JeongJaeSoon/werft#2066). migration은 없고 따로 할 일도 없다.
  - 세션에 관한 DM(모델이 허용 목록에서 빠짐, 다음 모델로 옮김, `runtime_retired`로 멈춤, worker 이미지 교체)은 보내기 직전에, 받는 Slack 계정이 세션의 비공개 채널 중 하나의 지금 멤버인지 본다. 멤버가 아니거나 확인하지 못하면 보내지 않고 `failed`(`error_code` `reader_outside_channel`)로 끝난다. 에이전트 관리자도 같다. 에이전트 단위 알림(에이전트의 모델 이동)은 그대로다.
  - 요청자가 비활성화되어 인수를 기다리는 `private_channel` 세션은 그 채널의 지금 멤버이고 세션에 쓸 수 있는(`session.submit`) 사람이 `POST /v1/sessions/{id}/takeover`로 인수한다. 사유는 받지 않는다. owner·admin도 채널 멤버가 아니면 `404`다. 다른 세션의 인수는 그대로다.
  - 요청자가 채널을 나가도 세션은 멈추지 않는다. 보고와 카드는 지금처럼 그 채널의 스레드에만 가고, 봇이 채널에서 빠지면 어디에도 보내지 않는다.
- **API key는 `private_channel` 세션에 쓰기·승인도 못 한다. 요청자가 채널을 나간 push는 지금 채널 멤버가 승인·거절한다**(JeongJaeSoon/werft#2062). migration은 없고 따로 할 일도 없다.
  - 보이는 변화: 개인 key·에이전트 key로 `private_channel` 세션에 메시지, 대기 요청 답, push 요청·승인·거절, PR 열기·댓글, workflow 실행, 중단·재개·종료·인계 등 `/v1/sessions/{id}` 아래 모든 경로를 부르면 `404`다(읽기는 JeongJaeSoon/werft#2053부터 `404`). 판정 기록의 이유는 `private_channel_key`다. 세션 안에서 에이전트가 요청하는 push, key로 만든 세션, 공개 채널 세션은 그대로다.
  - push를 요청한 사람(그 push를 요청한 턴의 사람. 사람이 없으면 세션을 맡은 사람, 곧 시작한 사람이나 넘겨받은 사람)이 세션의 비공개 채널을 모두 나가면, Slack 승인 카드에 "요청자가 채널을 나갔어요"가 붙고 `session.approve`를 가진 지금 채널 멤버 누구나 승인·거절할 수 있다. 결정 기록(`decided_by`)에는 누른 사람이 남는다. 나간 요청자는 결정할 수 없고, 다시 들어오면 표시가 사라지고 원래 규칙으로 돌아간다. 카드는 채널 멤버 변화(`member_joined_channel`·`member_left_channel`) 때 다시 그려진다. 멤버인지 확인하지 못하면 원래 규칙을 쓰고 로그 `Push requester's channel membership unconfirmed`를 남긴다.
  - 도구 권한·질문 카드는 그대로다.
  - 카드의 새 표시 상태(`open_requester_left`·`reject_only_requester_left`)를 모르는 옛 이미지로 되돌리면, 그 카드를 끝난 카드로 보고 다시 그리지 않는다(버튼은 남고 누르면 그대로 판정된다).
- **migration `slack_channel_member_cache`가 Slack 비공개 채널 멤버 확인용 임시 캐시 표를 더한다**(JeongJaeSoon/werft#2033). 할 일은 없다. 표에는 Slack 사용자 id와 읽은 시각만 5분 동안 남고, reconciler가 지난 줄을 지운다(로그 `Expired Slack channel member lists deleted`). 백업에 이 표가 빠져도 복원 뒤 Slack에서 다시 읽는다. 이 캐시는 비공개 채널 세션의 접근 판정이 Slack 채널 멤버를 확인할 때 읽는다.
- **대화 층의 빈 표 셋 `channel_contexts`·`conversations`·`conversation_topics`를 더한다**(JeongJaeSoon/werft#2023). migration `0310_conversation_scopes`가 만든다. 표를 더하는 일에는 할 일이 없고 동작도 그대로다. 표를 채우기 시작하는 것은 위 `conversation_inputs` 항목이다. 지원 창 안의 이미지로 되돌려도 영향이 없다.
- **Slack 글을 입력 접수 표 `conversation_inputs`에 적는다**(JeongJaeSoon/werft#2040). migration `0316_conversation_inputs`가 표를 만든다. 할 일은 없고, Slack과 세션의 동작은 그대로다.
  - slack 역할이 멘션·DM·묶인 스레드의 글을 지금처럼 턴으로 넣는 같은 transaction에서 접수 줄 하나를 적는다(JeongJaeSoon/werft#2084). 그래서 턴과 접수 줄은 함께 생기거나 함께 생기지 않는다. 0310의 `conversations`·`conversation_topics`도 이때부터 채운다.
  - 접수 줄에는 글의 자리(team, 채널, ts), 주제 안의 순번(서버가 접수한 순서), 요청자, 그 글이 된 턴만 남고 본문은 없다. `message`와 `app_mention`으로 두 번 와도, 재전송돼도 에이전트마다 한 줄이다.
  - 접수 줄이 있는 글의 삭제·수정 표식은 70분이 지나도 reconciler가 지우지 않는다.
  - 지원 창 안의 이미지로 되돌리면 그동안의 글은 접수 줄 없이 턴만 생긴다.
- **migration `0319_web_inputs`가 입력 접수 표 `conversation_inputs`에 웹 입력의 칸 셋(`client_message_id`·`body`·`slack_mirror`)을 더하고 `turn_id`를 비워 둘 수 있게 한다**(JeongJaeSoon/werft#2046). 할 일은 없고 동작도 그대로다.
  - 웹에서 들어온 입력을 서버가 받는 즉시 입력 id·주제·요청자·순번을 정해 적는 접수 서비스가 생긴다. 이 릴리스에서는 이 서비스를 부르는 route가 없어 웹 입력 줄은 생기지 않는다. 웹 콘솔의 세션 시작과 메시지는 지금 길 그대로다.
  - 웹 입력 줄은 본문을 갖는다. Slack 접수 줄은 지금처럼 본문 없이 턴을 가리킨다. CHECK가 둘을 가른다.
  - 인덱스는 `CONCURRENTLY`로 만들고 CHECK는 `NOT VALID`로 더해 따로 검증하므로 쓰기를 오래 막지 않는다. 있던 줄은 모두 Slack 접수 줄이라 검증을 통과한다. 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0317_binding_listen`이 채널 binding에 듣기 칸 `listen`(`free`·`mention`·`off`)을, 에이전트에 대화 층 스위치 `conversation_rollout`(`off`·`shadow`·`on`)을 더한다**(JeongJaeSoon/werft#2042). 따로 할 일은 없고 동작도 그대로다.
  - 있던 binding은 그 에이전트의 `slack_mention_only`가 `true`면 `mention`, `false`면 `free`로 채운다. 새로 만드는 binding은 `free`로 시작한다. `slack_mention_only`는 바꾸지 않고, 에이전트가 무엇에 반응하는지는 지금처럼 그 값과 binding의 `mode`가 정한다.
  - 모든 에이전트의 스위치는 기본 `off`다. 받는 길은 판단 버퍼 판정(JeongJaeSoon/werft#2059)에서 두 칸을 읽지만, 이 릴리스에는 스위치를 바꾸는 API가 없어 동작은 그대로다.
  - `GET`·`PUT /v1/agents/{id}/slack-bindings`의 binding에 `listen`이 생긴다. `PUT`에서 `listen`을 빼면 그 채널의 값을 그대로 둔다.
  - 칸을 더하기만 하므로 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0320_session_parent_conversation`이 세션에 부모 대화 칸 `parent_conversation_id`(nullable)를 더하고, api가 기동할 때마다 Slack에 묶인 세션의 부모 대화를 채운다**(JeongJaeSoon/werft#2045). 따로 할 일은 없고, Slack·웹·세션 API의 동작은 그대로다.
  - 새 Slack 세션은 만들 때 채운다. 채널 스레드의 세션은 그 채널의 메인 대화, DM 세션은 그 사람의 DM 메인 대화다. link가 없는 세션(웹의 "새 세션", 세션 API)은 비워 둔다.
  - 있던 세션은 api 기동 때 한 번씩 도는 정리가 묶음으로 채운다. 닫히거나 폐기된 link의 세션도 채운다. 세션마다 비어 있을 때만 채우므로 다시 기동해도, 여러 api가 함께 기동해도 결과가 같고, 중간에 멈추면 다음 기동이 남은 세션부터 잇는다.
  - DM 세션의 사람은 그 세션을 연 사람, 없거나 워크스페이스 멤버가 아니면 link를 만든 사람이다. 새 세션이 만들 때 고르는 사람과 같다. 둘 다 없으면 부모를 비워 두고 로그 `Linked DM sessions left without a parent conversation`에 이유별 수(`no_person`·`no_membership`)를 남긴다. 채운 수는 `Parent conversations filled`, 채우지 못한 세션은 경고 로그에 세션 id와 함께 남고 다음 기동에서 다시 시도한다.
  - 세션의 요청자 칸(`requester_kind`)은 채우지 않는다.
  - 칸은 `NOT VALID`로 더한 외래 키를 따로 검증하므로 `sessions`를 오래 잠그지 않는다. 지원 창 안의 이미지로 되돌려도 되고, 그동안 만든 Slack 세션은 부모 없이 생겼다가 다시 올리면 채워진다.
- **에이전트 앱이 Slack 채널의 보관·보관 해제·이름 변경·삭제 이벤트 여덟 개를 받고, 삭제된 채널의 binding을 새 상태 `gone`으로 둔다**(JeongJaeSoon/werft#2047). migration `0321_channel_lifecycle`이 대화에 채널 상태·이름 칸을 더하고 binding 상태에 `gone`을, inbox 버림 이유에 `channel_gone`을 더한다.
  - **업그레이드 뒤 에이전트마다 콘솔 Slack 탭의 "다시 확인"(`POST /v1/agents/{id}/slack/app/events/recheck`) 또는 API 컨테이너의 `bun run apps/control-host/src/api/slack-app.ts finalize --agent <agent_id>`를 한 번 실행해야** 채널 삭제·보관·이름 변경 이벤트가 온다. 하지 않으면 삭제된 채널의 처리는 게시나 채널 조회가 `channel_not_found`를 받는 조회 실패 경로로만 동작한다(그때까지 binding은 `ready`로 남는다). 새 scope는 없다. 다시 보낸 manifest가 설치에 없는 scope를 요청하면 "다시 확인"도 응답의 `reinstall_required`와 콘솔 안내로 재설치를 알린다(JeongJaeSoon/werft#2056). [업그레이드 안내](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#slack-채널-이벤트와-manifest-다시-보내기)
  - 봇이 채널에서 빠지면 `channel_left`·`group_left`로 알아 binding에 남긴다(JeongJaeSoon/werft#1947). 이 두 이벤트도 같은 "다시 확인"으로 manifest를 다시 보내야 온다. 공개 채널은 binding 상태와 승인을 그대로 두고 멤버십만 초대 대기(`awaiting_invite`)로 바꾸고, 사람이 봇을 뺀 공개 채널에는 봇이 스스로 다시 들어가지 않는다. 다시 초대하면 돌아온다. 비공개 채널은 지금처럼 `left`다.
  - 삭제된 Slack 채널을 에이전트의 채널 목록에 "삭제됨"으로 보인다. `gone` 채널은 글을 받지도 보내지도 않는다. 살아 있는 채널의 멘션·세션·답은 그대로다.
  - 이벤트를 놓친 채널도 게시나 채널 조회의 `channel_not_found`로 공개 채널은 `gone`, bot이 있던 비공개 채널은 `left`가 된다. 429·Slack 장애·token 오류로는 바뀌지 않는다.
  - `GET`·`PUT /v1/agents/{id}/slack-bindings`의 `status`에 `gone`이 생긴다.
  - 칸과 값을 더하기만 하므로 지원 창 안의 이미지로 되돌려도 된다. 다만 되돌린 이미지는 `gone` binding을 `left`처럼 막지 못하고 보통 줄로 읽는다.
- **migration `0323_conversation_engagements`가 관여 기록 표 `conversation_engagements`를 더하고, Slack 글이 세션의 턴이 될 때 그 글에 에이전트가 관여했다는 줄을 하나 적는다**(JeongJaeSoon/werft#2049). 따로 할 일은 없고, Slack과 세션의 동작은 그대로다.
  - 입력 접수 줄을 적는 같은 transaction에서 적는다. 줄에는 에이전트, 글의 자리(team, 채널, ts), 종류, 그 글이 든 세션만 남고 본문·스레드 ts·링크는 없다.
  - 종류: 세션을 연 멘션이나 DM은 `mention`, 멘션 없는 맨 위 글로 연 세션은 `reply`, 이미 열린 세션에 들어간 글은 `bound`.
  - 한 글이 두 이벤트로 와도, 다시 처리돼도 에이전트마다 한 줄이다. 있던 세션은 채우지 않는다.
  - 관여 기록이 있는 글의 삭제·수정 표식은 70분이 지나도 reconciler가 지우지 않는다.
  - 새 표만 만들므로 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0324_source_sets`가 `turns`와 `slack_outbox`에 출처 집합 칸 `sources`(jsonb, nullable)와 GIN 색인 둘을 더한다**(JeongJaeSoon/werft#2048). 따로 할 일은 없고, Slack 멘션의 답과 웹·API 세션의 동작은 그대로다.
  - 출처 집합은 그 턴이 나온 Slack 글을 자리(team, 채널, ts)와 입력 접수 줄 id로만 적는다. 본문은 없다. 그 턴의 입력은 `direct`, 같은 세션 앞 턴들의 것은 `inherited`로 가른다. 한 집합은 256개까지 적고, 넘으면 `overflow`를 표시한다.
  - Slack 글로 생긴 턴과 그 세션의 뒤 턴(이어 가는 턴, push 후속 턴, 웹·API 지시), 그 턴의 답·실패 알림·승인 카드 줄이 출처를 갖는다. Slack과 무관한 웹·API 세션의 턴은 비어 있다.
  - 출처에 든 글의 삭제·수정 표식은 70분이 지나도 지워지지 않는다. 지운 출처에 걸린 답과 세션은 아래 JeongJaeSoon/werft#2058·JeongJaeSoon/werft#2064 항목대로 멈춘다.
  - 칸은 기본값 없이 더하고 색인은 `CONCURRENTLY`로 만들어 표를 다시 쓰지 않는다. 있던 줄은 비어 있는 채로 남는다. 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0325_channel_summaries`가 채널 요약 표 셋(`channel_summaries`, `channel_summary_lines`, `channel_summary_line_sources`)을 더한다**(JeongJaeSoon/werft#2054). 따로 할 일은 없고, Slack과 세션의 동작은 그대로다. 요약을 쓰는 길은 아직 없어서 표는 비어 있다.
  - 줄에는 에이전트가 쓴 글만 있고 Slack 글의 본문은 없다. 출처(글의 자리와 입력 접수 줄 id)와 화자는 서버가 입력 접수 줄에서 읽는다.
  - 바뀔 때마다 버전이 오르고 옛 버전은 되돌리기용 이력으로 남는다. 출처 글이 지워지거나 고쳐지면 그 줄을 모든 버전에서 지운다.
  - 요약 줄의 출처인 글의 삭제·수정 표식은 70분이 지나도 reconciler가 지우지 않는다.
  - 새 표만 만들므로 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0326_link_posting`이 Slack 스레드의 게시 설정을 `session_links`의 칸 셋(`report_mode`·`mirror_instructions`·`post_prompts`)으로 나누고, 채널 binding에 `report_mode` 기본값 `per_step`을 더한다**(JeongJaeSoon/werft#2052). 따로 할 일은 없고, Slack에 올라가는 글의 종류와 횟수는 그대로다.
  - outbox는 이제 `visibility` 대신 새 칸을 본다(아직 옮기지 않은 `summary` link를 막을 때만 `visibility`를 읽는다). 답·실패·결과 알림은 `report_mode`(비면 채널 값), 웹·API 지시 거울은 `mirror_instructions`, 승인 카드·질문은 `post_prompts`다.
  - `full` link는 그대로 두고(기본값이 같은 뜻), `summary` link는 api 기동 때 도는 정리가 `none`·`false`·`false`로 옮긴다. 로그 `Summary session links moved`. 이 릴리스까지 `summary` link를 만드는 길은 없었다.
  - 칸을 더하기만 하므로 지원 창 안의 이미지로 되돌려도 된다. `visibility`는 뒤의 릴리스가 지운다.
- **migration `0313_session_link_history`가 `session_links`에 `closed_at`·`closed_reason` 칸과 닫히지 않은 link만 보는 부분 unique 둘을, `slack_outbox`에 `session_link_id` 칸을 더한다**(JeongJaeSoon/werft#2038). 할 일은 없다. 있던 줄은 모두 닫히지 않은 link로 남는다. 스레드 예약과 조회는 닫히지 않은 link만 보고(JeongJaeSoon/werft#2041), 옛 unique 둘은 같은 릴리스의 0336이 지운다(위 JeongJaeSoon/werft#2079 항목). 인덱스는 `CONCURRENTLY`로 만들고 CHECK와 외래 키는 `NOT VALID`로 더해 따로 검증하므로 쓰기를 오래 막지 않는다. 지원 창 안의 이미지로 되돌려도 된다.
- **Slack 역할에 스위치 `SLACK_ROLE_CLOSE_LINKS`(기본 `false`, Helm은 `slack.extraEnv`)가 생긴다. 지금은 켜지 않는다**(JeongJaeSoon/werft#2083). migration은 없고, 꺼진 채로는 Slack 스레드의 동작이 그대로다.
  - 켜면 slack 역할의 outbox pass가 닫힌(`closed`) 세션의 스레드 연결(link)을 마지막 보고 줄을 넣은 뒤 닫는다. 그 스레드에 다시 멘션하면 새 세션이 새 연결로 열린다. 켜기 전에 닫힌 세션의 연결도 같은 규칙으로 한 pass에 `SLACK_ROLE_BATCH_SIZE`개씩 닫힌다. 멈춘 세션(`stopped`·`paused`·`recovery_required`)과 폐기된 연결은 닫지 않는다.
  - 조용한(muted) 연결과 턴을 보고하지 않는 연결은 보낼 마지막 보고가 없으므로 세션이 닫히면 바로 닫는다. 그 뒤에 보고 방식을 바꿔도 닫힌 세션의 밀린 답은 보내지 않는다.
  - 닫는 사유(`closed_reason`)는 소유자가 세션을 닫았으면 `completed`, 운영자 복구 닫기 등 그 밖이면 `abandoned`다.
  - 스위치와 상관없이, Slack 줄을 보낼지는 그 줄이 가리키는 연결을 보고 판단하고 연결이 닫혔는지는 보지 않는다. 닫힌 연결에는 그 연결의 줄이 `uncertain`이 됐다는 알림 한 줄 말고는 새 줄을 넣지 않는다.
- **migration `0334_input_mirror`가 outbox 종류 `input_mirror`와 칸 `input_id`를 더하고, Slack에 비친 웹 입력에 그 글의 자리를 별칭으로 잇는다**(JeongJaeSoon/werft#2067). 따로 할 일은 없다. 이 릴리스에는 웹 입력을 적는 route가 없어서 새 종류의 줄은 생기지 않고, Slack 멘션과 답, 웹·API 세션의 동작은 그대로다.
  - 웹 입력은 `instruction`과 같은 모양으로 올라가고, 게시 결과를 적는 트랜잭션에서 그 글의 (team, 채널, ts)가 입력의 별칭(새 주제면 주제의 위치도)이 된다. 같은 스레드의 사람 답글은 그 주제의 다음 순번이다. 돌아온 이벤트는 지금처럼 문에서 `own_bot_user`로 버린다.
  - 별칭이 생긴 뒤 그 글을 지우면 그 입력을 출처로 가진 outbox 줄이 `voided_by_delete`로 멈춘다.
  - 답글이 게시 결과보다 먼저 처리되어 스레드가 이미 다른 주제인 드문 경우는 합치지 않고 `warn` 로그 `Slack mirror opened a thread another topic already holds; the topics stay apart`를 남긴다.
  - CHECK와 외래 키는 `NOT VALID`로 더하고 따로 검증하며, 색인은 `CONCURRENTLY`로 만든다. 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0335_input_hold`가 웹 입력의 Slack 글 위치(ts)를 기다리는 Slack 줄을 보류하고, 게시가 `uncertain`으로 끝난 입력을 "Slack 반영을 확인하지 못했어요"(`unconfirmed`)로 남긴다**(JeongJaeSoon/werft#2074). 따로 할 일은 없다. 이 릴리스에는 웹 입력을 적는 route가 없어서 새 칸이 채워지는 줄은 생기지 않고, Slack 멘션과 답, 웹·API 세션의 동작은 그대로다.
  - 칸: `slack_outbox.correlation_id`(웹 입력의 Slack 글마다 새로 만드는 상관값), `slack_outbox.held_for_input_id`(그 입력의 글 스레드를 기다리는 줄), `conversation_inputs.slack_mirror`의 새 값 `unconfirmed`.
  - 웹 입력의 Slack 글에는 상관값이 message metadata(`event_type` `werft_input_mirror`)로 실린다. 다른 줄의 `chat.postMessage`에는 지금처럼 metadata가 없다.
  - `uncertain`이면 다시 보내지 않고 새 스레드도 만들지 않는다. 돌아온 자기 앱의 글이 그 상관값을 가진 `uncertain` 거울 하나를 정확히 가리킬 때만 그 글을 거울로 잇는다. 본문으로는 잇지 않는다.
  - 문에서 버린 이벤트의 `drop_fields`에 `metadata`(`event_type`과 거울의 `correlation_id`)가 더해진다. `event_payload`의 나머지는 남기지 않는다.
  - 보류된 줄은 거울이 끝내 실패하거나 `SLACK_ROLE_INPUT_HOLD_SEC`(기본 3600, Helm `slack.inputHoldSec`)가 지나면 보내지 않고 `failed`(`input_unplaced`)로 닫는다. 로그 `Slack rows held for a web input's post closed unsent; Slack never confirmed the post`.
  - "다시 보내기"는 사람이 부를 때만 같은 입력의 거울을 새 상관값으로 보낸다. 이 릴리스에는 그 버튼이나 route가 없다.
  - CHECK와 외래 키는 `NOT VALID`로 더하고 따로 검증하며, 색인은 `CONCURRENTLY`로 만든다. 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0330_judgment_buffer`가 입력 접수 표 `conversation_inputs`에 판단 버퍼의 만료 칸 `buffer_expires_at`과 그 색인을 더한다**(JeongJaeSoon/werft#2059). 따로 할 일은 없고 Slack 동작도 그대로다.
  - 판단 버퍼는 에이전트의 대화 층 스위치 `conversation_rollout`이 `shadow`·`on`이고 채널이 `free`로 듣는 때만 멘션 없는 글을 본문째 담는다. 스위치 기본값은 `off`이고 이 릴리스에는 스위치를 바꾸는 API가 없어서, 올린 뒤에도 버퍼는 비어 있다.
  - 담긴 줄은 10분 뒤 reconciler가 통째로 지운다(로그 `Judgment buffer purged`, `expired_count`·`unlistened_count`). Slack에서 글이 지워지면 바로, 채널 보관·삭제·봇이 나감·binding `off`·에이전트 보관 때도 바로 지운다. 글이 고쳐지면 담긴 본문만 바뀐다.
  - 줄을 고치지 않고 칸과 색인을 더하고 CHECK를 넓히기만 하므로 지원 창 안의 이미지로 되돌려도 된다. 다만 옛 reconciler는 버퍼 줄을 지우지 않는다(스위치를 켠 적이 없으면 버퍼 줄은 없다).
- **Slack에서 채널이 삭제되면(`channel_deleted`·`group_deleted`) 그 채널의 채널 요약을 모든 버전의 이력과 함께 지운다**(JeongJaeSoon/werft#2075). migration은 없고 따로 할 일도 없다. 이 릴리스에는 요약을 쓰는 길이 없어서 지울 행도 아직 없다.
  - 관여 기록, 대화, `channel_contexts` 행은 남는다. 보관과 `channel_not_found`(조회 실패로 정리한 채널)로는 지우지 않는다.
- **migration `0337_conversation_records_deleted`가 `conversations`에 지운 시각·지운 관리자 칸을, `deleted_sources`에 표식의 이유 `reason`을 더하고, 운영자 명령 `conversation-records.ts delete`가 조직 관리자의 요청으로 채널 대화 하나의 관여 기록·채널 요약(이력 포함)·판단 버퍼를 지운다**(JeongJaeSoon/werft#2077). 따로 할 일은 없고, 명령을 부르지 않으면 동작은 그대로다. 공개 route는 없다.
  - 세션, 턴과 입력 원문, 입력 접수 줄, 이벤트, transcript, checkpoint는 지우지 않는다. 대화 행도 남는다.
  - 지우기 전에, 지울 기록이 가리키는 글 가운데 어느 턴의 입력도 아닌 글에 삭제 표식(`admin_deleted`)을 단다. 그 글을 출처로 가진 세션만 `SOURCE_DELETED`로 멈추고 보내지 않은 답은 나가지 않는다. 같은 채널의 다른 세션은 그대로 돈다.
  - `--by`는 그 워크스페이스의 owner나 admin이어야 하고, receipt `delete_conversation_records`의 행위자로 남는다. DM 대화는 `dm_not_supported`로 거절한다. 다시 불러도 결과가 같다. 사용법은 문서 사이트의 "데이터별 보존" 아래 "대화 기록의 관리자 삭제"에 있다.
  - 있던 표식은 `slack_deleted`가 된다. `conversations`의 CHECK와 외래 키는 `NOT VALID`로 더하고 따로 검증한다. 지원 창 안의 이미지로 되돌려도 된다.
- **Slack 사용자 id(`U…`·`W…`)를 channel로 가진 outbox 줄은 모델 안내만 넣을 수 있고, 다른 줄은 넣기에서 거절되며 Slack에 보내지 않는다**(JeongJaeSoon/werft#2029). migration `0309_slack_outbox_channel`이 CHECK `slack_outbox_channel_check`를 더한다. 어느 릴리스도 그런 줄을 쓰지 않았으므로 보통은 할 일이 없다. 그런 줄이 남아 있으면 migrate 로그 `db.migrate.notice`에 수가 남고(`0309: … slack_outbox rows name a Slack user as their channel`) migrate가 `VALIDATE CONSTRAINT`에서 멈춘다. 그 줄을 지우고 다시 돌린다([사람에게 바로 가는 Slack 글을 막는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#사람에게-바로-가는-slack-글을-막는-릴리스)).
- **Slack 입력에서 자기 앱의 메아리와 Slackbot 글의 버린 이유가 바뀌고, migration `0307_slack_drop_fields`가 `slack_inbound_events`에 `drop_fields` 칸을 더한다**(JeongJaeSoon/werft#2026). 할 일은 버린 이유로 집계하는 대시보드나 질의를 맞추는 것뿐이다.
  - 에이전트 자신의 앱이 `bot_id`를 달고 쓴 글(에이전트의 답, 웹 콘솔에서 사람 이름으로 올린 지시)은 bot 허용 목록보다 먼저 `own_bot_user`로 버린다. 이전에는 허용 목록 규칙에 걸려 `bot_allowlist_empty`·`bot_not_allowed`·`bot_message`로 남았다.
  - Slackbot(`USLACK`)의 글은 DM이든 채널이든 새 이유 `slackbot`으로 버린다. 이전에는 Slackbot DM을 사람 DM으로 처리해 실패하는 계정 연결 안내를 outbox에 넣었고, 채널 글도 사람 글로 받았다.
  - 문에서 버린 줄의 `drop_fields`에는 보낸 쪽(`bot_id`·`app_id`·`user`)과 `subtype`·`message.subtype`, 그리고 metadata의 `event_type`과 웹 입력 거울의 `correlation_id`(JeongJaeSoon/werft#2074)만 남고 본문과 나머지 `event_payload`는 남지 않는다. 옛 줄과 slack 역할이 버린 줄은 비어 있다. CHECK는 `NOT VALID`로 더한 뒤 따로 검증하므로 검증 스캔 동안 쓰기를 막지 않는다(칸 추가와 CHECK 교체는 잠깐 잠금을 잡는다). 옛 이미지와 섞여 돌아도 된다.
- **Slack inbox(`slack_inbound_events`)가 처리를 마친 이벤트의 원문(`payload`)을 바로 지우고, 실패한 이벤트의 원문은 받은 지 7일이 지나면 reconciler가 지운다**(JeongJaeSoon/werft#2025). 따로 할 일은 없다.
  - migration `0308_slack_inbound_payload_check`가 CHECK를 바꾼다. 처리된 행과 실패한 행은 원문이 없어도 되고, 받은 행은 원문이 있어야 하고, 버린 행은 지금처럼 원문이 없다. 새 CHECK를 `NOT VALID`로 더해 검증한 뒤 옛 CHECK를 지우고, 인덱스는 `CONCURRENTLY`로 만든다.
  - 처리된 행의 원문을 읽던 진단 SQL은 이제 빈 값을 본다. 행(이벤트 종류·상태·버린 이유·시도 횟수)은 남는다. 이 릴리스 전에 처리한 행의 원문은 아직 남아 있다.
  - 이미지는 지원 창 안으로 되돌려도 된다. 원문을 지운 행이 생긴 뒤에는 옛 CHECK를 다시 걸 수 없으므로 0308 아래로 스키마를 내리지 않는다.
- **migration 0308 전에 처리를 마친 Slack inbox 행에 남은 원문(`payload`)을 지우는 운영자 명령 `slack-inbound-payloads.ts`가 생긴다**(JeongJaeSoon/werft#2080). migration은 없다. 돌리기 전에는 그 원문이 남아 있을 뿐이고 동작은 같다.
  - **모든 slack 역할을 `v0.4.0`(0308 이후 이미지)으로 올린 뒤에 한 번 돌린다.** 앞선 이미지의 slack 역할이 남아 있으면 처리한 행에 원문을 다시 남긴다.
  - api 컨테이너에서 `bun run apps/control-host/src/api/slack-inbound-payloads.ts`를 돌린다. 처리를 마친 행(`processed`)의 원문만 지우고, 처리 중인 행과 실패한 행(받은 지 7일 뒤 reconciler가 지운다)은 그대로다.
  - 기본키 순서로 1000행씩(`--batch-size`, 1~10000) 문장마다 따로 커밋한다. 행 잠금은 그 묶음의 처리된 행에만 잡히고 표의 읽기·쓰기는 막지 않는다. 결과는 한 줄 JSON(상태별 원문 있는 행 수 전후, 지운 수, 묶음 수와 크기, 걸린 시간)이고, 다시 돌려도 더 지우는 것이 없다.
  - 끝난 뒤에도 원문이 남은 처리된 행이 있으면 종료 코드 `3`이다. 앞선 이미지의 slack 역할을 내린 뒤 다시 돌린다. 수는 묶음마다 따로 읽으므로 `0`이 앞선 이미지가 없다는 증거는 아니다. 돌리기 전에 컨테이너의 이미지를 확인한다. 지운 원문은 돌아오지 않는다.
- **Slack에서 글을 지우거나 고친 이벤트를 버리지 않고 그 글의 자리와 시각만 표식으로 남기며, migration `0312_slack_source_marks`가 표 `deleted_sources`·`edited_sources`를 더한다**(JeongJaeSoon/werft#2035). 따로 할 일은 없다.
  - `message_deleted`, 답이 달린 글을 지울 때 오는 묘비 `message_changed`는 삭제 표식, 사람이 고친 `message_changed`는 수정 표식이 된다. 글의 본문과 이벤트 원문은 저장하지 않고, inbox 행은 원문 없이 `processed`로 남는다. 같은 글이 지워지면 수정 표식은 지운다.
  - 다른 기록이 가리키지 않는 표식만 만든 지 70분(판단 버퍼 10분과 1시간)이 지나면 reconciler가 지우고, 지운 수를 로그 `Unknown Slack source marks purged`에 남긴다. 입력 접수 줄·관여 기록·턴·outbox·채널 요약이 출처로 가리키는 표식은 남는다.
  - 버린 이유 `message_subtype`으로 집계하던 질의는 수가 준다. 링크 미리보기처럼 사람이 고치지 않은 `message_changed`는 지금처럼 버린다.
  - 표를 더하기만 하므로 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0329_slack_outbox_voided_by_delete`가 outbox 상태 `voided_by_delete`와 칸 `sources_turn`을 더하고, Slack에서 지운 글에 걸린 답과 턴을 막는다**(JeongJaeSoon/werft#2058). 따로 할 일은 없고, 지운 글이 없는 Slack 멘션의 답과 웹·API 세션의 동작은 그대로다.
  - 출처(물려받은 것 포함)에 지운 글(묘비 포함)이 든 outbox 줄은 보내기 직전에 `voided_by_delete`(`error_code` `source_deleted`)로 끝나고 나가지 않는다. slack 역할이 `warn` 로그 `Slack send voided: a source was deleted`를 남긴다. 보내기 시작한 뒤의 삭제는 나간 글을 그대로 두고, 수정은 아무것도 막지 않는다.
  - 지운 글로는 세션을 만들거나 턴을 넣지 않는다. Slack에는 안내를 올리지 않고 `warn` 로그 `Slack input refused by the session`(`code` `SOURCE_DELETED`)만 남는다.
  - **보이는 변화**: 지운 Slack 글이 든 세션에 웹·API로 메시지를 보내면 409 `SOURCE_DELETED`로 거절된다.
  - CHECK는 `NOT VALID`로 더하고 따로 검증한다. 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0333_source_deleted`가 `sessions`에 `source_deleted_at`(timestamptz, nullable)을 더하고, 지운 Slack 글을 출처로 가진 턴이 있는 열린 세션을 멈춘다**(JeongJaeSoon/werft#2064). 따로 할 일은 없고, 지운 글이 없는 세션의 동작은 그대로다.
  - 직접 출처든 물려받은 출처든 턴 하나만 걸려도 세션 전체를 멈춘다. 글의 수정으로는 멈추지 않는다. 닫힌 세션은 건드리지 않는다.
  - 실행 중인 턴은 끊지 않고, 끝난 뒤 pause처럼 `paused`가 된다. 대기 중인 입력은 내보내지 않는다.
  - `attention.code`는 `SOURCE_DELETED`이고, 메시지·재개·`start_fresh`·`retry_restore`는 `409 SOURCE_DELETED`로 거절된다. 닫기만 된다. 이유는 세션 이벤트 `source_deleted`로 남는다.
  - 지원 창 안의 이미지로 되돌려도 된다. 옛 이미지는 칸을 읽지 않으므로 멈춘 세션을 재개할 수 있게 된다.
- **Slack에서 지운 글을 직접 출처로 가진 턴은 API와 웹에서 가려진다**(JeongJaeSoon/werft#2071). migration은 없고 따로 할 일도 없다. 저장된 값은 지우지 않고 읽을 때만 가리며, 지운 글이 없는 세션의 응답은 그대로다.
  - 그 글이 입력인 턴의 입력, 그 턴의 답과 도구 결과를 가린다. 턴 응답은 `message`가 `""`, `result`가 `null`이 되고 `source_deleted_at`이 붙는다. `terminal_reason`도 `null`이다. 이벤트(SSE와 보관된 이벤트 포함)는 모양만 남기고 내용(엔진의 system 글, error의 `message`, 끝난 이유 포함)을 비우며 envelope에 `source_deleted_at`이 붙는다. 그 턴의 열린 요청은 목록에서 빠진다.
  - 물려받기만 한 뒤 턴은 가리지 않는다(세션은 지금처럼 멈춘다).
  - 첫 턴에서 만든 제목(`derived`·`generated`)은 세션 목록·상세·검색·도구 호출·사용량 목록에서 `null`이 되고 `title_deleted_at`이 붙는다. 사람이 준 제목은 그대로이고, status 이벤트에 남은 예전 제목은 가린다.
  - 감사 읽기도 같이 가린다. 무엇을 가렸는지는 결정 행의 시각과 `deleted_sources.deleted_at`으로 알 수 있다.
  - 웹은 가린 곳에 "Slack에서 삭제됨"을 보여 준다.
- **migration `0314_budget_accounts`가 예산 계정 표 셋(`budget_limits`·`budget_accounts`·`budget_reservations`)을 빈 채로 만든다**(JeongJaeSoon/werft#2034). 따로 할 일은 없다.
  - 호출이 이 표를 쓰는 것은 아래 JeongJaeSoon/werft#2050 항목부터다. 세션 비용 한도와 토큰 한도는 그대로이고, 한도를 정하는 화면·API·운영자 명령은 아직 없다.
  - 새 표만 만들므로 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0318_provider_exchange_budget`이 provider 호출 원장 `provider_exchanges`에 예산 계정 칸 `budget_root_kind`·`budget_account_id`를 nullable로 더한다**(JeongJaeSoon/werft#2044). 따로 할 일은 없고 동작도 그대로다.
  - 두 칸은 아래 JeongJaeSoon/werft#2050 항목부터 호출마다 채워진다. 그 전에 쓴 행은 비어 있다.
  - 칸을 더하기만 하므로 지원 창 안의 이미지로 되돌려도 된다.
- **provider 호출이 세션 한도와 함께 실행 중인 턴의 root 예산 계정에서도 잡히고, migration `0322_budget_root_slack_bot`이 root 종류에 `slack_bot`을 더한다**(JeongJaeSoon/werft#2050). 따로 할 일은 없다.
  - 한도를 정하지 않은 설치(`budget_limits` 행 없음)에서는 지금처럼 돈다. 원장에 호출마다 root 종류(`user`·`key`·`slack_bot`·`none`)와 계정이 남는다. root `none`(사람이 시키지 않은 에이전트 스스로의 일)은 한도가 없으면 거절되지만, 이 릴리스에는 그런 턴을 만드는 경로가 없다.
  - `budget_limits`에 한도를 넣으면 넘는 호출은 지금과 같은 `BUDGET_EXCEEDED`로 거절된다. 거절마다 API가 `info` 로그 `Provider exchange refused for the budget`(`turn_id`, `refused_by` `session`/`account`, `budget_root_kind`, `budget_account_id`)을 남긴다.
  - 요청자를 읽을 수 없는 턴의 호출은 세션 한도만 본다. 세션 제목 짓기 호출과 실행 중인 턴이 없는 호출은 아래 JeongJaeSoon/werft#2057 항목대로 그 세션을 만든 첫 턴의 계정에 매긴다. 제목 짓기 호출은 egress proxy가 open에 헤더로 알리므로 api와 egress proxy를 함께 올린다(proxy만 앞선 버전이면 그동안 제목 호출도 턴의 계정에 잡힌다). CHECK를 넓히기만 하므로 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0328_conversation_calls`가 세션 없는 provider 호출(대화 호출)의 표 `conversation_calls`를 더하고, 세션 제목 짓기 호출과 실행 중인 턴이 없는 세션 호출을 그 세션을 만든 첫 턴의 예산 계정에 매긴다**(JeongJaeSoon/werft#2057). 따로 할 일은 없다.
  - 대화 호출은 토큰을 내기 전에 root의 계정에 그 호출의 최대 비용(요청 본문 바이트 상한과 `max_tokens`)을 예약하고, 토큰은 egress proxy를 지나는 Messages 호출 한 번에만 쓰인다. 2분 안에 쓰이지 않은 토큰의 예약은 reconciler가 푼다(로그 `Conversation call reservations reconciled`, `released_count`). 이 릴리스에는 대화 호출을 내는 경로가 없어서 표는 비어 있다.
  - 한도를 정하지 않은 설치에서는 제목 짓기 호출과 턴 사이의 호출이 지금처럼 돈다. 한도를 넣으면 이 호출들도 세션을 만든 사람(또는 key)의 계정에서 판정되고, 넘으면 제목은 첫 메시지에서 자른 것이 그대로 남는다.
  - egress proxy가 provider 허가 요청에 헤더 `x-werft-exchange-id`를 붙인다. 앞선 API는 이 헤더를 무시한다. 대화 호출 토큰은 이 헤더가 있어야 허가되므로 api와 egress proxy를 함께 올린다.
  - 새 표만 만들므로 지원 창 안의 이미지로 되돌려도 된다.
- **migration `0332_unknown_budget_end`가 끝을 모르는 호출을 적는 칸 `unknown_at`을 더하고, 한도가 있는 계정에서 root 종류 `none`의 예약을 한도의 80%에서 거절한다**(JeongJaeSoon/werft#2065). 따로 할 일은 없고, 예산 한도가 없는 설치는 지금처럼 돈다.
  - 쓰인 provider 호출에 lease(5분) 안에 사용량 보고가 없으면 reconciler가 `budget_reservations`(대화 호출은 `conversation_calls`도)의 `unknown_at`을 적는다. 상태는 `reserved`(`in_flight`) 그대로이고, 예약은 풀지 않고 쓴 것으로 센다. 늦은 보고가 실제 값으로 정산하고, lease 갱신과 해제는 표시를 지운다. 세션 호출과 대화 호출 모두 같다.
  - 끝을 모르는 예약이 많은 계정부터 배치 크기만큼 그 수와 묶인 금액이 `warn` 로그 `Budget reservations of unknown end held`에, 모든 계정의 합계가 `Budget reservations of unknown end reported`에 남는다. `Provider exchange ledger reconciled`와 `Conversation call reservations reconciled`에 `unknown_count`가 더해진다. 묶인 예약을 푸는 운영자 명령은 아직 없다.
  - root 종류 `none`(사람도 key도 없는 실행)은 80%에서, 사람과 key·Slack 봇의 요청은 100%에서 거절된다. 한도가 없는 계정에는 80% 판정이 없다.
  - 상태 값과 CHECK는 바뀌지 않는다. 지원 창 안의 이미지로 되돌려도 `unknown_at`은 무시되고 예약은 `reserved`로 정산된다.

## v0.3.0

`v0.2.0` 뒤 `main`에 들어간 변경이다. 한 배포가 Claude와 Codex 세션을 각자 엔진의 worker 이미지로 함께 띄우고, worker 이미지 목록의 항목을 철회할 수 있다. env로 가리키던 자격 증명은 DB에 한 번 옮긴 뒤 env를 다시 읽지 않고, 설정 문서는 빈 설치에만 한 번 넣는다. 두 변경 모두 올릴 때 자동으로 옮겨져 기존 실행은 이어진다. 하지만 env나 문서를 고쳐 다시 배포하던 운영 방식이 더는 반영되지 않고, 자격 증명 이관을 되돌리려면 SQL이 필요하다. 그래서 minor 버전을 올린다. migration `0282`–`0285`가 있으므로 올리기 전에 DB를 백업하고 아래 "운영자가 할 일"을 모두 읽는다.

### 운영자가 할 일

- **api는 설정의 `value_env`를 env에서 읽지 않는다. 연결·자기 GitHub App을 적은 저장소·MCP 서버의 그 값을 처음 읽을 때 DB에 봉인해 한 번 옮긴다**(JeongJaeSoon/werft#1721). migration `0285_credential_carried_auth`가 세 표에 `carried_auth`(옛 `auth`, 되돌리기용)를, `catalog_repositories`에 `carried_binding`(옮기기 전후 binding)을 더하고 명시적 App 저장소가 저장값을 갖게 CHECK를 바꾼다. 옮긴 행마다 api 로그에 `… took its credential from <이름> into the database and no longer reads it; remove <이름>`이 남고 receipt `set_settings_credential`(`by: env_import`, 이름만)이 쌓인다. 그 뒤 변수를 빼도 된다. 올릴 때 env에 값이 없는 행은 옮기지 못해 빠지고 경고가 한 번 남는다. 변수를 넣고 다시 띄운다. 실행 경로가 거절할 값(8바이트 미만 등, RSA PEM이 아닌 App 키)과 8자 미만인 키도 옮기지 않고 빠지며 경고가 한 번 남는다. 첫 워크스페이스가 생기기 전에는 env에서 읽는다. 명시적 App 저장소는 옮기면 binding이 바뀌므로, 같은 트랜잭션에서 옛 binding을 그대로 가진 push 요청과 실행 중 세션의 저장소 토큰을 새 binding으로 옮긴다(옮긴 수는 로그와 receipt `rebound`). 옮김을 아직 읽지 않은 replica나 앞선 빌드가 그 뒤 옛 binding으로 쓰는 행은 `push_requests`·`worker_credentials`의 INSERT trigger가 새 binding으로 적는다. 옮기기 전의 push로도 PR을 열고 병합할 수 있다. 이 릴리스로 올릴 때는 api를 하나로 줄이거나 옛 replica를 모두 내린 뒤 새 빌드를 띄운다(Helm은 기본 replica가 여럿이라 업그레이드 1단계 전에 `--replicas=0`으로 내리고 `--set api.replicas=1`을 더한다). 아직 옮김을 읽지 않은 replica가 그 사이 push를 `catalog_changed`로 실패시킬 수 있고, 그 push는 다시 요청하면 된다. 그 App 키는 이제 `POST /v1/installation/settings/repositories/{id}/credential`(owner·admin, RSA 개인 키 PEM)로 바꾼다. 옮긴 뒤 옛 문서를 손으로 `settings import`하면 옮긴 항목이 `conflicts`로 멈춘다. URL 저장소(`basic`·`bearer`)는 옮기지 않는다. 되돌리면 앞선 빌드가 명시적 App 저장소의 저장값을 거절하므로, 이 릴리스의 api replica를 모두 내린 뒤 아래 링크한 업그레이드 문서 절의 되돌리기 SQL을 한 트랜잭션으로 돌려 `carried_auth`·`carried_binding`에서 행과 binding을 되돌리고, 변수를 env에 다시 넣어 앞선 빌드를 띄운다. replica가 하나라도 살아 있으면 되돌린 행을 다시 옮긴다([env로 가리키던 자격 증명은 DB로 한 번 옮긴다](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#env로-가리키던-자격-증명은-db로-한-번-옮긴다)).
- **세션은 자기 엔진의 worker 이미지로 뜨고, 이미지 목록이 두 엔진을 받는다**(JeongJaeSoon/werft#1719). 엔진을 바꾼 단일 env 배포(`WORKER_IMAGE`와 `WORKER_IMAGE_PREVIOUS`의 엔진이 다르다)에서는 옛 엔진의 세션이 checkpoint가 없어도 직전 이미지로 뜬다. 지금까지는 새 엔진 이미지로 떠서 실행되지 못했다. 직전 이미지를 비우려면 옛 엔진의 세션이 모두 끝나야 한다. `WORKER_IMAGES`·`images.workers`는 엔진마다 철회되지 않은 이미지를 둘까지 받고, `released_at` 순서는 같은 엔진 안에서만 본다. 두 엔진 목록은 scheduler·API·Slack role을 모두 이 버전으로 올린 뒤에 준다. 옛 버전은 그 목록을 거부해 기동하지 않으므로, 되돌릴 때는 먼저 목록을 엔진 하나로 줄인다. 목록에 세션 엔진의 이미지가 없으면 checkpoint 없는 세션은 slot 없이 기다리고(scheduler 로그 `waiting_for_engine_count`), checkpoint가 있는 세션은 `incompatible_checkpoint`로 멈춘다. 한 엔진의 이미지를 모두 빼는 업그레이드는 아래 항목대로 검사된다.
- **Kubernetes 업그레이드 전 검사가 엔진마다 판정하고, 한 엔진의 이미지를 모두 빼는 upgrade는 그 엔진의 열린 세션을 승인 목록(`no_engine_image`)에 올린다**(JeongJaeSoon/werft#1724). 대상이 이미지를 하나라도 적은 엔진은 남는 엔진이고, 그 엔진의 배포된 가장 새 이미지는 지금처럼 승인 없이 보호된다. 하나도 적지 않은 엔진은 그 보호를 건너뛰는 대신, 닫히지 않은 그 엔진의 세션을 checkpoint가 없어도 `affected`에 `no_engine_image`로 올린다. runtime kind를 모르거나 없는 열린 세션도 같다. 그래서 그런 upgrade는 지금까지 오르지 않던 세션 때문에 `refused`가 될 수 있고, 그 목록을 `upgrade.approvedSessions`에 정확히 넣어야 통과한다. 그 엔진의 launch가 slot을 쥐고 있으면 승인으로 넘길 수 없다. 엔진이 하나뿐인 배포와 runtime 없이 배포된 이미지가 있는 배포의 판정과 문구는 그대로다. scheduler는 이미지 목록에 자기 세션 엔진의 철회되지 않은 이미지가 없는 claim 전 launch를 다시 만들지 않고 돌려보낸다(검사와 rollout 사이에 예약된 launch). 그런 launch와 철회된 이미지의 launch가 claim 없이 끝나도 launch 실패로 세지 않으므로, 격리되거나 대기 입력이 `LAUNCH_FAILED`로 실패하지 않는다. 되돌리려면 그 엔진의 이미지를 목록에 다시 넣는다. 기다리던 세션은 다시 뜨고, `incompatible_checkpoint`로 멈춘 세션은 `retry_restore`로 다시 시도한다([엔진을 빼는 upgrade](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-kubernetes#3-검사-결과와-예외)).
- **worker 이미지 목록의 항목을 철회(`retracted: true`)할 수 있다. 철회한 이미지로는 새 launch를 하지 않고, 이미 떠 있는 launch도 내린다**(JeongJaeSoon/werft#1716, JeongJaeSoon/werft#1727, JeongJaeSoon/werft#1720, JeongJaeSoon/werft#1723, JeongJaeSoon/werft#1718). `retracted`를 쓰지 않으면 동작이 같다. checkpoint가 없는 세션은 자기 엔진의 철회되지 않은 가장 새 이미지로 뜬다. checkpoint가 있는 세션은 철회되지 않은 이미지 중 엔진·SDK·CLI가 같고 그 checkpoint의 digest scheme을 복원하는 이미지로 뜬다. 철회한 이미지에서 다른 이미지로 옮기는 launch는 세션 이벤트에 `system` 이벤트(subtype `worker_image_replaced`)를 남기고, 연결된 세션 생성자에게 Slack DM을 보낸다. checkpoint를 복원하는 이미지가 철회된 것뿐이면 세션은 `runtime_retired`로 멈추고, 생성자에게 Slack DM이 간다. worker가 붙은 launch는 진행 중인 turn이 끝난 뒤 내려간다. 기한(turn 최대 시간 + 마무리 여유)을 넘기면 기다리지 않는다. 그때 끊긴 turn은 기존 drain 정책대로 `recovery_required`가 될 수 있다. 목록의 이미지가 모두 철회되면 checkpoint 없는 세션은 launch를 기다린다. 그런 세션은 세션 상세 `attention`에 새 code `NO_WORKER_IMAGE`로 보인다. attention code로 분기하는 클라이언트는 이 값을 함께 처리한다. 앞선 빌드는 `retracted`를 모르는 필드로 거부해 기동하지 않으므로, 되돌리기 전에 목록에서 `retracted` 항목을 뺀다. 목록에서 뺀 이미지를 registry에서 지워도 되는지는 문서의 절차로 판단한다(JeongJaeSoon/werft#1729, [옛 worker 이미지 지우기](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-kubernetes#옛-worker-이미지-지우기)).
- **migrate는 설정 문서와 옛 설정 디렉터리를 빈 설치에만 한 번 넣는다. 그 뒤 연결·저장소·MCP 서버는 콘솔에서 바꾼다**(JeongJaeSoon/werft#1715). 문서(`SETTINGS_DOCUMENT`, test-ops는 `PLATFORM_SETTINGS_DOCUMENT`)를 고쳐 다시 배포해도 들어가지 않는다. Compose·Helm의 migrate가 `settings import` 대신 `settings seed --from-dir /legacy-config [--document <문서>]`를 돌린다. migration `0282_settings_seed_decided`가 `settings_generation.seed_decided_at`을 더하고, 올린 뒤 첫 migrate가 그 시각을 적는다. 연결이나 MCP 서버가 이미 있는 설치(사용 중지한 것 포함)는 아무것도 가져오지 않고 시각만 적으며, 로그에 `note: … not imported: the installation already holds settings. They seed an empty installation only; change settings in the console` 한 줄을 남긴다. 실패가 아니다. 저장소 행만 있는 설치는 빈 설치로 보고 한 번 넣는다. 문서를 일부러 다시 넣을 때는 owner가 `settings import`를 손으로 돌린다. test-ops `upgrade`는 바뀐 문서를 넣지도 DB와 비교하지도 않고, digest가 바뀌면 `upgrade: the settings document changed; …` 로그만 남긴다(`deploy`의 확인은 그대로). `scripts/local.sh down --keep-volumes`로 남긴 개발 volume에는 fixture 변경이 들어가지 않으니 volume을 새로 만들거나 `settings import`를 돌린다. 되돌리면 앞선 migrate가 배포마다 문서를 다시 가져오고, 콘솔에서 바꾼 항목이 문서의 같은 id와 다르면 migrate가 실패해 API가 뜨지 않는다. 되돌리기 전에 그 항목을 문서에서 빼거나 콘솔의 값에 맞춘다. `seed_decided_at` 열은 지우지 않는다([설정 문서는 빈 설치에 한 번만 들어간다](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#설정-문서는-빈-설치에-한-번만-들어간다)).
- **재개한 세션은 붙인 저장소를 브랜치의 지금 끝이 아니라 그 세션이 처음 받은 commit으로 다시 받는다. migration `0283_session_repository_pins`가 `session_repository_pins` 표를 더한다**(JeongJaeSoon/werft#1708). 도중에 붙인 저장소와 세션을 시작할 때 받은 저장소 모두에 적용된다. 그 사이 원격 브랜치가 움직이거나 force-push로 다시 써져도, 재개 뒤의 `refs/remotes/<id>/<branch>`는 처음 받은 commit을 가리킨다. 처음 받은 commit은 worker가 fetch한 commit이며, 세션·저장소마다 한 번만 기록한다. control-host와 worker를 모두 이 버전으로 올려야 적용된다. 한쪽만 올리면 전처럼 브랜치 끝을 받고 오류는 나지 않는다. 올리기 전의 세션은 다음 부착이나 claim에서 처음 기록된다. 세션 소유를 잃은 attempt가 보낸 부착 결과는 이제 반영하지 않는다. 그 부착은 지금 세션을 가진 attempt가 다시 받는다. 할 일은 없다. 기록한 commit이 원격에서 사라진 세션은 재개할 때 그 저장소를 받지 못한다(바로 아래 항목).
- **재개할 때 기록한 commit으로 다시 받지 못한 저장소는 더 이상 붙어 있는 것으로 보이지 않는다. migration `0284_session_repository_pin_restore_failed`가 `session_repository_pins.restore_failed_at`을 더한다**(JeongJaeSoon/werft#1722). 세션 이벤트에 `repository_restore_failed`(저장소 id, commit)가 한 번 남고, 콘솔의 세션 이벤트에 "붙인 저장소 …을(를) 이 세션이 기록한 commit …(으)로 다시 받지 못해 붙이지 않았습니다"로 보인다. 그 뒤 claim은 그 저장소를 싣지 않는다. `list_repositories`는 그 저장소를 `failed`와 새 필드 `failure: restore_failed`·`commit`으로 보여 주고, `attach_repository`는 "이미 붙어 있음"이라고 답하지 않고 브랜치의 지금 끝을 새로 받는다. worker 로그 `worker.workspace.restore_failed`에는 저장소 id와 commit만 남는다. 할 일은 없다.

## v0.2.0

`v0.1.3` 뒤 `main`에 들어간 변경이다. 실행 프로필을 없앴고(migration `0270`이 세션과 그 기록을 비운다), API와 env 일부가 예전과 호환되지 않게 바뀌어 minor 버전을 올린다. 올리기 전에 DB를 백업하고 아래 "운영자가 할 일"을 모두 읽는다. worker 안의 명령이 세션을 가로채거나 credential을 읽던 보안 문제 두 건을 고쳤으므로 `v0.1.3` 이하를 쓰는 곳은 올리기를 권한다.

### 보안

- **worker 안에서 실행된 명령이 launch nonce로 세션을 가로채거나, worker 이미지의 새 launch를 전부 막을 수 있었다**(JeongJaeSoon/werft#1626). `v0.1.0`부터 `v0.1.3`까지가 영향을 받는다. nonce(`WORKER_BOOTSTRAP_NONCE`)는 worker 컨테이너의 프로세스 환경에 있고, engine이 실행한 명령이 같은 사용자로 돌아 그 값을 읽을 수 있다. 그 값으로 claim을 다시 보내면 worker가 첫 호출을 하기 전(기본 5초 안)에는 세션의 credential이 그 명령에게 넘어갔다. claim에 다른 `image_runtime`을 적으면 시점과 무관하게 execution이 끝나고 worker 이미지가 거절 목록에 올라, 그 이미지로는 어떤 세션도 뜨지 않았다. 둘 다 nonce가 만료되기 전(발급 뒤 10분)에만 가능했다. 이제 worker는 claim 직후 heartbeat 하나를 보내 API가 받아들인 뒤에만 engine을 띄우고, API는 그 뒤에 온 claim을 `401`로 거절하며 아무것도 바꾸지 않는다. 이 경로로 거절 목록에 오른 이미지는 scheduler 로그의 `Worker image refused`로 알 수 있다. 이미지와 설정한 runtime이 실제로 맞는데 그 로그가 있으면 DB의 `worker_image_refusals`에서 그 이미지의 행을 지운다(`claimed` 열이 claim에 적힌 값이다). 이 표를 비우는 명령은 없다.
- **engine이 실행한 명령이 worker 프로세스의 환경과 메모리에서 engine에 주지 않은 credential을 읽을 수 있었다**(JeongJaeSoon/werft#1627). `v0.1.0`부터 `v0.1.3`까지가 영향을 받는다. worker 컨테이너 안에서는 worker 프로세스와 engine, engine이 실행한 명령이 모두 같은 사용자(UID 1000)로 돈다. 그래서 그 명령이 `/proc/<pid>/`로 worker 프로세스의 환경, 메모리, 열린 descriptor를 읽을 수 있었다. 그 안에는 session credential, object store token, MCP 서버의 upstream token이 있다. 이제 worker 프로세스는 시작할 때 자신을 non-dumpable로 만들어 같은 사용자의 이 읽기를 막는다. 이 수정은 worker 이미지에 있으므로 worker 이미지를 올려야 닫힌다. 운영 절차가 바뀌는 점은 아래 "운영자가 할 일"의 같은 PR 항목에 있다.

### 운영자가 할 일

- **세션의 비용·토큰 상한을 넘는 provider 호출이 `403 BUDGET_EXCEEDED`로 거절된다. control-host와 egress proxy를 같은 릴리스로 함께 올린다**(JeongJaeSoon/werft#1704, JeongJaeSoon/werft#1710). 끄는 설정은 없다. proxy는 과금되는 호출마다 control-host의 사용량 장부에 먼저 묻고, 장부는 세션에 이미 기록된 사용량과 진행 중인 호출들의 예약에 이 호출의 예약을 더해 `SESSION_COST_LIMIT_USD`·`SESSION_TOKEN_LIMIT`과 비교한다. 예약은 요청 크기 전체를 가장 비싼 캐시 쓰기 단가로, 출력을 요청의 출력 상한 전체로 세므로 세션은 실제 사용량이 상한에 닿기 한 호출 몫 전에 멈춘다. 상한은 한 호출의 예약(모델에 따라 대략 $1–2)보다 커야 한다. 그보다 작으면 첫 호출부터 거절된다. 세션에 기록되는 비용은 예약이 아니라 실제 사용량이다. 새 proxy를 옛 control-host와 같이 두면 장부가 호출을 열지 못해 모든 provider 호출이 `503`이 된다. control-host를 먼저 올리거나 함께 올린다. 장부가 5초 안에 답하지 않을 때도 그 호출은 `503`이다. migration `0280_provider_exchange_release`는 lease가 끝난 `provider_exchanges` 행을 한 번 지우고, 그 뒤로 사용량이 보고된 호출의 행은 보고와 함께 지워지고, 청구되지 않아 풀린 행은 풀린 지 7일 뒤에 지워진다([데이터 보존](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/reference/storage/#데이터별-보존)).
- **성과 판정기 Luna가 실제 OpenAI Decisions API를 부른다. 쓰려면 `openai_decisions` 연결을 만들고 고른다**(JeongJaeSoon/werft#1702). 설치 owner가 설정 > 에이전트 연결 > 모델 연결에서 종류 `openai_decisions`로 OpenAI API key를 넣고, 성과 규칙 > 판정 설정에서 그 연결을 고른다. 이 연결로 에이전트는 실행되지 않는다. egress proxy의 `EGRESS_CREDENTIAL_ALLOWLIST`에 `api.openai.com:443`이 없으면 판정이 실패한다. 고르면 Luna 규칙의 판정 근거(PR 제목, 저장소 이름, `out/` 파일 앞부분, 최근 대화)가 OpenAI로 간다. API도 바뀐다. `GET /v1/workspaces/{id}/achievement-judge`가 고를 수 있는 연결 목록 `connections`를 함께 주고, `PUT`은 그 목록에 없는 `connection_id`를 400 `unknown_connection`으로 거절한다(이미 저장된 id는 그 연결을 사용 중지해도 그대로 둘 수 있다). 설정 연결 API의 `kind`에 `openai_decisions`가 올 수 있으니 이 값으로 분기하는 클라이언트는 함께 고친다. migration은 없다. 이 연결을 만든 뒤 이 종류를 모르는 빌드로 되돌리면 그 빌드의 모델 연결 목록(화면과 API)이 다른 연결까지 함께 실패한다. 되돌리기 전에 그 연결 행을 DB에서 지운다([성과 판정 연결과 되돌리기](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#성과-판정-연결과-되돌리기)).
- **사람 응답 대기 시간은 env가 아니라 설정 > 워크스페이스 > 실행 한도에서 owner가 저장한다. `PENDING_REQUEST_TTL_SEC`는 처음 뜰 때 한 번 옮겨 담고 그 뒤로는 읽지 않는다**(JeongJaeSoon/werft#1707). migration `0281_installation_config`가 키마다 한 행인 `installation_config` 표를 더한다. 그 키의 행이 없고 API 컨테이너에 값이 실제로 들어와 있으면 첫 기동이 값을 옮기고 값 없이 경고하며, 워크스페이스가 있으면 작성자 없는 감사 기록(`by: "env_import"`)을 남긴다. `infra/compose.core.yml`과 Helm chart는 이 값을 넘기지 않으므로, 설치 쪽 overlay나 Kubernetes `api.extraEnv`로 직접 넘긴 경우에만 옮겨진다. 옮긴 뒤 env 줄을 지운다. 남아 있으면 시작할 때마다 `Ignored removed settings: PENDING_REQUEST_TTL_SEC` 경고가 나온다. 1–604800의 정수가 아닌 값은 옮기지 않는다. 앞선 릴리스처럼 시작을 멈추지 않지만 기본값으로 돌지도 않는다. 화면에서 값을 저장할 때까지 새 권한 요청·질문의 등록이 `503 BACKEND_UNAVAILABLE`로 거절된다(worker가 다시 보낸다). worker는 `QUESTION_TIMEOUT_SEC`를 읽지 않는다(launcher가 넘긴 적 없는 값이라 동작은 같다). 되돌릴 때 `installation_config` 표는 지우지 않고 env 줄을 다시 넣는다([웹으로 옮긴 실행 한도](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#웹으로-옮긴-실행-한도)).
- **`paused` 세션의 workspace volume(Docker volume, K8s PVC)도 TTL 뒤 회수된다. 새 설정 `EXECUTION_WORKSPACE_PAUSED_TTL_SEC`의 기본값은 86400(하루)이다**(JeongJaeSoon/werft#1655). 승인 대기로 park된 세션도 포함한다. resume이 받아들일 checkpoint가 있는 세션만 회수하고, resume하면 새 workspace에 그 checkpoint를 복원한다. migration `0273_paused_at`이 `sessions.paused_at`을 더한다. 이미 `paused`인 세션은 올린 뒤 회수 pass가 처음 본 시각부터 센다. 그래서 올린 직후 한꺼번에 지워지지 않는다. 회수 중에는 그 세션의 resume, parked 요청에 대한 답, 끝난 turn의 interrupt가 503 `BACKEND_UNAVAILABLE`(`Retry-After: 10`)로 거절되고 아무것도 기록되지 않는다. 같은 요청을 다시 보내면 된다. checkpoint 복원이 실패하면 전에는 volume에 남은 파일을 start_fresh가 쓸 수 있었지만, 회수된 세션에서는 빈 작업 디렉터리로 시작한다. paused volume을 더 오래 두려면 이 값을 늘린다(compose는 `infra/compose.core.yml`, Helm은 `scheduler.extraEnv`).
- **`SLACK_OIDC_REDIRECT_URI`·`SLACK_OIDC_CLIENT_ID`·`SLACK_OIDC_CLIENT_SECRET`을 더는 읽지 않는다. `CONSOLE_ORIGIN`이 없으면 Slack 계정 연결이 `503`이 된다**(JeongJaeSoon/werft#1684). `v0.1.2`에서 한 릴리스 동안 남긴 폴백(`CONSOLE_ORIGIN`이 없으면 `SLACK_OIDC_REDIRECT_URI`의 origin을 쓰던 것)을 없앴다. 그런 설치는 올리기 전에 API와 slack 역할에 `CONSOLE_ORIGIN`을 넣는다. 넣지 않으면 Slack 계정 연결이 `503`, Slack 앱 만들기가 거절되고, 저장한 이벤트 입구 주소(아래 항목)도 없으면 이벤트 구독이 등록되지 않는다(`events_url_unset`). 세 값은 env에서 지운다. Compose는 `infra/compose.core.yml`이 더는 넘기지 않는다. Kubernetes는 `api.extraEnv`·`slack.extraEnv`에서 지운다. 남아 있으면 API가 시작할 때 값 없이 `Ignored removed settings: <이름>` 경고를 한 번 남기고, 값은 쓰지 않는다([지운 Slack 연결 env](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#지운-slack-연결-env)).
- **Slack 이벤트 입구 주소는 env가 아니라 설정 > 연동 > Slack에서 owner가 저장한다. `SLACK_EVENTS_PUBLIC_URL`은 처음 뜰 때 한 번 옮겨 담고 그 뒤로는 읽지 않는다**(JeongJaeSoon/werft#1692). migration `0278_slack_settings`가 설치 전체에 하나인 `slack_settings` 표를 더한다. 이 표가 비어 있고 API 컨테이너에 그 값이 실제로 들어와 있으면 첫 기동이 값을 옮기고 값 없이 경고하며, 작성자 없는 감사 기록(`by: "env_import"`)을 남긴다. Compose의 `infra/compose.core.yml`은 이 값을 넘기지 않으므로, 설치 쪽 overlay나 Kubernetes `api.extraEnv`로 직접 넘긴 경우에만 옮겨진다. 그 밖에는 올린 뒤 화면에서 저장한다. 옮긴 뒤 env 줄을 지운다. 남아 있으면 시작할 때마다 `Ignored removed settings: SLACK_EVENTS_PUBLIC_URL` 경고가 나온다. https가 아니거나 query가 있는 값은 옮기지 않고 그렇다고 경고하며, 앞선 릴리스와 달리 시작을 멈추지 않는다. 비워 두면 `CONSOLE_ORIGIN`에서 계산한 주소를 쓴다. 주소를 바꾸면 이미 만든 앱은 에이전트의 Slack 탭에서 "다시 확인"으로 새 주소를 보낸다. 되돌릴 때 `slack_settings` 표는 지우지 않는다([웹으로 옮긴 Slack 이벤트 입구 주소](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#웹으로-옮긴-slack-이벤트-입구-주소)).
- **mock Slack 시험용 `SLACK_API_URL`·`SLACK_OIDC_ISSUER`는 `MOCK_SLACK_API_URL`·`MOCK_SLACK_OIDC_ISSUER`로 이름이 바뀌었다**(JeongJaeSoon/werft#1692). 옛 이름은 읽지 않고 `Ignored removed settings` 경고에 이름만 나온다. 새 이름에 값이 있으면 주소와 상관없이 시작할 때 `Mock Slack override in use: <이름>` 경고를 한 줄 남긴다(예전에는 주소가 Slack이 아닐 때만 경고했다). 운영 설정에는 두 이름 모두 두지 않는다([mock Slack env 이름](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#mock-slack-env-이름)).
- **worker 프로세스의 환경, 메모리, 메모리 지도, 열린 descriptor를 컨테이너 안에서 `/proc`으로 읽을 수 없다**(JeongJaeSoon/werft#1627). 명령행과 프로세스 이름은 전처럼 보인다. worker 프로세스가 시작할 때 자신을 non-dumpable로 만들어, engine이 실행한 명령이 worker 프로세스의 환경과 메모리를 읽지 못한다. 배포 요구(이미지 사용자, capability, `securityContext`)는 바뀌지 않는다. 바뀌는 것은 두 가지다. worker 프로세스를 `docker exec`이나 `kubectl exec`으로 들여다보는 절차(`strace`, `gdb`, `/proc/<pid>/` 보기)는 root이면서 `CAP_SYS_PTRACE`를 가진 프로세스로 바꾼다. Docker에서는 `docker exec --privileged -u 0`이다. Kubernetes에서는 worker 컨테이너를 대상으로 하고(`kubectl debug --target=<container>`) root와 `CAP_SYS_PTRACE`를 주는 debug 컨테이너가 필요하다. worker 프로세스는 core dump를 남기지 않는다. worker 이미지를 직접 만드는 곳은 glibc가 있는 이미지를 쓴다. worker는 libc의 `prctl`을 부르지 못하면 뜨지 않는다(`The worker cannot make itself unreadable to the engine`).
- **이번 릴리스는 control-host와 worker 이미지를 한 upgrade로 함께 올린다**(JeongJaeSoon/werft#1626, JeongJaeSoon/werft#1649). 프로필 제거 전에 빌드한 worker(`v0.1.3` 포함)는 새 control-host의 `bootstrap-claim` 응답을 읽지 못해 시작 직후 끝난다(`POST /bootstrap-claim answered a body this worker cannot read`). 세션은 세 번 launch한 뒤 `recovery_required`(`STARTUP_FAILED`)로 멈춘다. 그래서 업그레이드 문서의 "API 먼저, worker 나중" 순서(Compose의 중간 release, Kubernetes의 1단계)는 이번 릴리스에 적용하지 않는다. 그런 이미지는 지원 창에 들지 않으므로 `images.workerPrevious`에 따로 넣지 않는다. 다만 Kubernetes의 업그레이드 전 검사는 worker 이미지가 바뀌는 upgrade의 `images.workerPrevious`가 지금 배포된 이미지이기를 요구하므로, 업그레이드 문서의 `worker-previous.json`은 그대로 넘긴다. `0270`이 세션을 비우고 새 세션은 언제나 현재 이미지로 뜨므로, 그 이미지로 뜨는 세션은 없다([프로필 제거 릴리스의 업그레이드 순서](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#프로필-제거-릴리스의-업그레이드-순서)). 위 보안 수정도 둘 다 올려야 완전하다. API만 올리면 이전 worker가 첫 heartbeat 전에 engine을 띄울 수 있고, worker만 올리면 이전 API가 다른 `image_runtime`을 적은 claim을 계속 받는다.
- **실행 프로필을 없앴다. migration `0270_remove_profiles`가 프로필 데이터를 지운다.** 설치·워크스페이스 프로필 표, 세션·release·repository의 프로필 열과 설정 문서의 `profiles`가 지워지며 되살릴 수 없다. 세션과 그 아래 기록은 45개 표에서 비워지고(`provider_usage` 포함, `agent_usage`·`tool_call_audits`·에이전트는 남음), 세션이 없는 `slack_outbox` 행은 남긴다. 이 변경의 이전 초안(`0269_remove_profiles`)을 적용해 본 개발·verify DB는 새로 만든다. 올리기 전에 DB를 백업하고, 되돌리려면 그 백업으로 복원한다([업그레이드](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose)).
  - release는 provider 연결 하나와 카드 모델을 고른다. 런타임 spec은 release에 고정된다: 연결 종류의 런타임을 이미지의 버전으로, 내장 도구 전부, 연결의 분류기가 되면 `auto`, 안 되면 `default` 모드. `0270`은 모든 release를 지우고 에이전트마다 활성 release와 draft를 비운다. 그래서 올린 뒤에는 어느 에이전트도 세션을 시작하지 못한다. 에이전트마다 연결과 모델을 고르고 다시 release한다. spec을 만들 수 없는 release로 세션을 시작하면 `RELEASE_SPEC_UNAVAILABLE`로 거절된다.
  - 연결은 모델 목록(`models`, 선택 `model_families`)을 가진다. 목록에 없는 모델로는 release를 만들 수 없다. `0270`은 프로필을 지우기 전에, 목록이 빈 연결마다 그 연결에 대응하던 프로필(차단되지 않은 것, 퇴역했으면 활성 release가 쓰던 것만)의 모델을 채운다. 목록이 이미 있던 연결에는 아무것도 더하지 않는다. 올린 뒤 설정 → 모델 연결에서 연결마다 에이전트가 쓸 모델이 목록에 모두 있는지 확인하고, 빠진 모델을 넣는다. 설정 문서에서는 최상위 `profiles` 키와 저장소 항목의 `profiles`를 지운다. 최상위 키가 있으면 `settings import`(CLI와 API)가 문서를 거절한다(CLI의 오류는 `` `profiles` is no longer part of a settings document ``). 저장소 항목의 `profiles`는 CLI가 버리지만 API는 거절한다.
  - 실행 규칙은 워크스페이스와 에이전트 설정에서 온다. 거부 목록은 둘의 합집합이다. repository는 워크스페이스 상한과 에이전트의 GitHub 설정으로 판정한다.
  - API: `/v1/profiles`, 워크스페이스·설치 프로필 API와 세션의 프로필 변경을 없앴다. `POST /v1/sessions`는 `profile_id`를 받지 않고 `agent_release_id`가 언제나 필요하다. release 생성은 `runtime_profile_id` 대신 `connection_id`를 받는다. 오류 `PROFILE_BLOCKED`·`PROFILE_DIGEST_MISMATCH`·`RELEASE_PROFILE_MISMATCH`를 없앴고 `RELEASE_SPEC_UNAVAILABLE`을 더했으며, `PERMISSION_WAIT_ABOVE_PROFILE`은 `PERMISSION_WAIT_ABOVE_LIMIT`으로 이름을 바꿨다. 이 값들을 쓰는 클라이언트를 함께 고친다.
- **worker의 heartbeat 응답에 `auth_revision`이 없고, API는 `batch_key` 없는 append-events 요청도 받는다**(JeongJaeSoon/werft#1657). worker protocol 필드를 걷어내는 2단계다. `v0.1.0`부터 모든 릴리스의 worker 이미지는 `auth_revision` 없는 heartbeat 응답을 받으므로 할 일은 없다. worker는 이번 릴리스에도 `batch_key`를 보낸다. 다음 릴리스의 worker가 보내지 않게 되면, 그 worker와 함께 도는 API는 이번 릴리스 이후여야 한다. [업그레이드](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose)의 "worker protocol 필드를 걷어내는 순서"에 적었다.
- **실행 중이던 turn을 끊은 terminate 뒤의 세션 `status`가 `failed`가 아니라 `stopped`다**(JeongJaeSoon/werft#1624). execution 회수(revoke)가 turn을 끊은 경우도 같다. `admission_state`는 그대로 `recovery_required`이고 turn은 `outcome_unknown`이라 복구 결정 절차는 바뀌지 않는다. 이벤트 스트림 `status` 프레임의 `phase`도 `stopped`다. 멈추라는 요청 없이 실행이 사라져(worker 종료, lease 만료) turn이 `outcome_unknown`이 된 세션은 지금처럼 `failed`다. 복구가 필요한 세션을 `status: failed`로 고르던 클라이언트·알림은 `admission_state: recovery_required`로 고르게 바꾼다. `/metrics`의 `sessions` gauge는 이 세션을 계속 `state="recovery_required"`로 세고 `status` label만 `stopped`가 된다. 웹 콘솔의 세션 목록은 이 세션에 "복구 필요"를 함께 보인다. 이미 `failed`로 저장된 세션은 바뀌지 않는다.
- **웹 콘솔의 에이전트 지도(`/sessions/map`)와 옛 주소 리다이렉트를 없앴다**(JeongJaeSoon/werft#1689). 옛 주소 `/teams`, `/teams/<팀 id>`, `/usage`, `/settings/api-keys/org`는 이제 새 주소로 가지 않고 "찾을 수 없는 화면"이다. 사내 문서나 북마크에 이 주소가 있으면 각각 `/members/teams`, `/members/teams/<팀 id>`, `/operations/usage`, `/settings/workspace/api-keys`로 바꾼다. `/sessions/map`은 없는 세션 주소로 읽힌다. 세션 목록·상세 화면과 API는 바뀌지 않는다.
- **일회성 명령 `mcp-settings-migration`을 없앴다**(JeongJaeSoon/werft#1616). release의 MCP 값(서버, 허용 도구, credential 이름)을 에이전트의 MCP 설정 행으로 복사하던 명령이다(`bun run apps/control-host/src/api/mcp-settings-migration.ts`의 `--dry-run`·`--apply`·`--revert`). 아직 실행하지 않은 설치는 올리기 전에 이전 버전(`v0.1.3`)에서 먼저 실행한다. 이미 복사한 행과 `agent_mcp_settings` 표는 그대로 남는다.
- **로그 필드의 여러 줄 값(stack, 실패한 worker의 `log_tail`)은 처음 마스킹에 걸린 줄 앞까지 남는다**(JeongJaeSoon/werft#1654). 지금까지는 값 안 어디든 비밀 모양의 값이나 `input:`·`message:`·`token=` 같은 조각이 있으면 값 전체가 `[REDACTED]`였다. 그래서 scheduler 로그의 `Execution resource failed; log tail kept` 줄에서 worker의 종료 원인을 읽을 수 없었다. 이제 비밀 모양의 값은 그 값이 걸친 줄만, 키 조각은 그 줄부터 끝까지 가린다. 가려지던 값은 지금도 가려진다. 다만 그 앞의 줄(예외 이름, 메시지의 앞부분, 앞선 로그 줄)은 API·scheduler·worker·egress proxy의 stdout과 로그 수집기에 남는다. 할 일은 없다.
- **worker의 checkpoint capture 로그에 `point` 필드가 더해진다**(JeongJaeSoon/werft#1642). 값은 승인 대기 중의 capture면 `approval_wait`, turn 끝이면 `turn_end`다. 대상은 `worker.checkpoint.failed`·`blocked`·`result`·`transcript_limit`·`report_failed`·`published`와 `worker.attribution_repair` 로그다. 승인 대기 capture가 실패하면 그 승인 대기는 worker가 죽었을 때 이어 갈 수 없는데(`outcome_unknown`), 세션의 `checkpoint_pending_reason`은 다음 turn 끝 commit이 지운다. 그 사실은 이제 이 로그의 `point: approval_wait`로 남는다. 할 일은 없다. API와 세션 상태는 바뀌지 않는다.
- **승인 대기 checkpoint를 남기지 못한 승인 요청마다 세션 이벤트 스트림에 `system` 이벤트 `approval_checkpoint_failed`가 한 번 온다**(JeongJaeSoon/werft#1645). 필드는 `request_id`와 `reason`(`capture_failed`, `capture_timed_out`, `verification_failed`)이다. 다음 checkpoint가 `checkpoint_pending_reason`을 지워도 이 이벤트는 남는다. 이벤트의 `subtype`으로 분기하는 클라이언트는 이 값을 더하거나 모르는 값으로 다룬다. 웹 콘솔 타임라인은 이 이벤트를 한 줄로 보인다. worker 프로토콜의 승인 요청 등록에 새 필드(`checkpoint_failure`)가 생겨, 이 필드를 모르는 control host는 새 worker의 등록을 거절한다. 이번 릴리스는 control-host와 worker 이미지를 한 upgrade로 함께 올린다(위 항목). 다음 릴리스부터는 [업그레이드](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose) 절차대로 API를 먼저 올리고 worker 이미지를 나중에 올린다. 되돌릴 때는 worker 이미지를 먼저 내린다.
- **Claude 가격표에 이름이 없는 모델이 fallback 최고 단가로 계산될 때, 두 경우에 비용이 더 높게 기록된다**(JeongJaeSoon/werft#1630). 대상은 어느 가격표에도 없는 모델과, 긴 문맥 단가가 표에 없는 OpenAI 모델의 272K 초과 호출이다. `standard`가 아닌 speed(`fast`, 모르는 단계, 값 없음)로 응답하면 fallback 최고 단가의 2배로 센다. 오래 유지하는 cache write는 speed와 상관없이 input 단가의 2배가 아니라 2.5배로 센다. fallback이 OpenAI 모델의 fast 단계와 12시간 cache write를 반영하지 않아 실제보다 적게 세던 것을 고쳤다. 가격표의 단가로 계산되는 호출, Claude 가격표에 이름이 있는 모델, `billing: none` 연결의 비용은 그대로다. `standard` speed의 fallback은 오래 유지하는 cache write만 바뀐다. 할 일은 없다. 해당 세션은 `SESSION_COST_LIMIT_USD`에 더 빨리 닿는다.
- **OpenAI 모델의 비용이 세 경우에 더 높게 기록된다**(JeongJaeSoon/werft#1644). 단가표를 [공식 단가](https://developers.openai.com/api/docs/pricing)(2026-11-12 확인)에 맞췄다. `gpt-5.5`의 `fast` 응답은 표준 단가의 2배가 아니라 2.5배로 센다. `gpt-6-astra`·`gpt-6.1-sol`의 `ultrafast` 응답과, 모델의 항목에 없는 speed 단계는 2배가 아니라 표가 아는 가장 큰 배수인 6배로 센다. Pro 모델(`gpt-5.5-pro`, `gpt-5.4-pro`, `gpt-5.2-pro`, `gpt-5-pro`, `o3-pro`)은 fallback 최고 단가(input $20, output $75)가 아니라 자기 단가(최고 input $60, output $270)로 세고, ledger의 `priced_by`가 `fallback`에서 `table`이 된다. 어느 표에도 없는 모델의 fallback은 `fast`면 2배가 아니라 2.5배, 그 밖의 단계면 6배로 센다. `standard` speed의 fallback 단가는 바뀌지 않는다(Pro 단가를 넣지 않는다). 할 일은 없다. 해당 세션은 `SESSION_COST_LIMIT_USD`에 더 빨리 닿는다.
- **세션 제목 호출은 path `/v1/messages`, 세션의 모델, `max_tokens` 64 이하로만 나간다**(JeongJaeSoon/werft#1658). API가 제목 호출의 권한에 이 한도를 싣고, egress proxy가 요청 본문을 대조해 벗어나면 403으로 거절한다. 정상 제목 호출은 바뀌지 않는다. 한도는 API와 proxy가 모두 이 버전일 때 걸린다. 한쪽이 이전 버전이면 지금처럼 검사하지 않을 뿐 호출은 깨지지 않는다. 할 일은 없다.
- **엔진이 지원하지 않는 기능 때문에 worker가 거절한 세션은 첫 실패에서 `recovery_required`가 된다**(JeongJaeSoon/werft#1641). 세션 설정이 요구한 기능(`mcp`, `classifier_review` 등)이 worker 이미지의 엔진에 없을 때다. 전에는 일반 startup 실패처럼 30초·60초 뒤 두 번 더 launch하고 3회째에 멈췄다. 이제 `attention`은 `failures: 1`, `retry_at: null`이고 `reason`은 전과 같은 worker의 문구다. checkpoint가 있는 세션은 원인을 고친 뒤 `retry_restore`로 같은 checkpoint에서 이어 갈 수 있다. `paused`에서 resume한 세션은 첫 launch에서 resume이 실패하고, receipt 오류 `message`가 worker의 거절 이유다. 할 일은 없다. 이 이유로 멈춘 세션은 worker 이미지를 올리거나 에이전트 설정에서 그 기능을 빼고 복구 결정을 내린다.
- **설정된 worker 이미지 어느 쪽으로도 재개할 수 없는 세션의 resume receipt가 `failed`로 끝난다**(JeongJaeSoon/werft#1648). `paused` 세션을 resume했는데 scheduler가 launch 전에 `incompatible_checkpoint`로 멈춘 경우다(업그레이드에서 그 세션을 승인하고 이미지를 뺀 뒤가 대표적이다). 전에는 세션이 `recovery_required`가 되어도 receipt가 `accepted`에 남았다. 이제 receipt의 `error.code`는 `CHECKPOINT_UNAVAILABLE`이고 `message`에 checkpoint를 봉인한 조합과 설정된 이미지의 조합이 있다. 세션의 `attention`과 `checkpoint_restore_failed` 이벤트는 그대로이고, 그 세션의 `status` 이벤트에 receipt와 같은 오류가 `resume_failed`로 더해진다. 할 일은 없다. resume receipt가 `accepted`에 머무는 것을 기다리던 클라이언트는 이제 `failed`를 받는다.
- **Claude 모델의 비용을 공식 단가와 OpenAI 표와 같은 규칙으로 센다. 어떤 호출은 더 적게, 어떤 호출은 더 많이 기록된다**(JeongJaeSoon/werft#1656). 할 일은 없다. 적게 기록되는 세션은 `SESSION_COST_LIMIT_USD`에 늦게 닿고, 많게 기록되는 세션은 더 빨리 닿는다. 금액은 100만 token, `global` 기준이다.
  - 단가표를 [공식 단가](https://platform.claude.com/docs/en/about-claude/pricing)(2026-11-13 확인)에 맞췄다. `claude-sonnet-5-5`의 cache read는 $0.20이 아니라 $0.10이다. `claude-fable-5-2`·`claude-mythos-5-2`는 fallback이 아니라 자기 단가(입력 $8, 출력 $40, cache read $0.20, fast 2배)로 센다.
  - Claude 표에 있는 모델이 fast 배수 없이 `fast`로, 또는 모르는 speed로 응답하면, 두 표를 통틀어 최고 단가(fallback)가 아니라 모델 자기 단가에 두 표를 통틀어 가장 큰 배수(6배)를 곱해 센다. OpenAI 표가 항목에 없는 단계를 세는 방식과 같다. ledger의 `priced_by`는 `fallback`이 아니라 `table`이고, authorizer의 fallback 경고도 남지 않는다. 출력은 자기 단가가 $12.50을 넘는 모델은 오르고(Opus 4 $450, Fable 5·5.1과 Mythos 5·5.1 $300, Opus 4.5~4.8·5 $150, Opus 5.5 $120, Sonnet 4.x $90), 그 아래 모델은 내린다(Sonnet 5·5.5 $60, Haiku 4.5 $30, Haiku 5.5는 100K 이하 prompt에서 $3). 입력·cache 부분도 자기 단가 × 6과 fallback($20/$2) 중 어느 쪽이 큰지에 따라 오르거나 내린다.
  - Claude 표에 있는 4.6 이후 모델이 `global`·`us`가 아닌 geo로 응답하면, 최고 단가 × 1.1이 아니라 모델 자기 단가 × 1.1로 센다(`priced_by=table`). 요청에 `inference_geo`가 없고 응답이 끊겨 요청만으로 추정한 호출도 여기에 든다. 출력 기준으로 Opus 5는 $82.50에서 $27.50, Sonnet 5는 $11로 내린다.
  - 4.6 이전 모델이 200K를 넘고 speed가 `standard`가 아니면, fallback 단가에 그 speed 배수(6배)를 더 곱한다. 입력 기준으로 $20에서 $120으로 오른다.
  - fallback(두 표를 통틀어 최고 단가)의 출력 단가는 $75에서 $80(Fable 5.2 fast 출력)으로 오른다. fallback으로 세는 호출은 모두 오른다. 그런 호출은 어느 표에도 없는 모델, 4.6 이전 Claude 모델의 200K 초과, 긴 문맥 단가가 없는 OpenAI 모델의 272K 초과, 표에 없는 judge 모델이다. 입력($20)·cache read($2) 단가와 Pro 모델의 fallback은 그대로다.
- **egress proxy가 평문 http forward 요청에서 `Connection: keep-alive`를 보낸 client의 연결을 응답 뒤에 닫지 않고 다음 요청을 받는다**(JeongJaeSoon/werft#1687). worker 안 도구가 Bun `fetch`로 평문 http 주소를 잇달아 부르면, 앞 응답이 non-2xx일 때 다음 요청이 `The socket connection was closed unexpectedly`로 가끔 실패하던 것을 고쳤다. 다음 요청도 새 연결처럼 머리 검사와 egress 판정을 다시 받고, upstream에는 요청마다 새로 연결한다. keep-alive를 보내지 않는 client(curl, git)는 지금처럼 응답 뒤에 닫힌다. 쉬는 연결은 15초 뒤 닫힌다. 함께 머리 검사가 엄격해진다. 칸 값에 제어 문자(bare CR·LF 등)가 있거나 칸 이름·method가 token이 아닌 요청(`Content-Length : 4`처럼 콜론 앞에 공백이 있는 것 포함)은 400이고, 그런 칸이나 상태 줄을 보낸 upstream 응답은 502이다. 할 일은 없다.
- **늦게 commit된 도구 호출이 사용량 통계에서 빠지지 않는다**(JeongJaeSoon/werft#1653). 오래 열린 transaction이 늦게 넣은 이벤트가 있으면, tool-call projection의 커서가 그보다 낮은 id의 아직 commit되지 않은 이벤트를 넘어갈 수 있었다. 이제 커서는 margin(60초) 안에 든 첫 이벤트 앞에서 멈춘다. 정상 순서의 이벤트는 전과 같은 때 반영된다. 할 일은 없다.
- **Google 로그인이 공급자의 응답을 더 엄격하게 검증한다**(JeongJaeSoon/werft#1662). Google(`https://accounts.google.com`)로 로그인하는 설치는 할 일이 없다. `GOOGLE_OIDC_ISSUER`를 다른 OIDC 공급자로 돌려 쓴 설치는 아래 경우에 로그인이 거절되니 올리기 전에 확인한다.
  - id_token에 `iat`가 없거나, 60초 넘게 미래이거나, 11분보다 오래됐다. `aud`가 client ID 하나가 아니다(다른 audience가 함께 있는 경우 포함). `nbf`가 60초 넘게 미래다. `sub`가 255자를 넘는다.
  - discovery 문서의 endpoint가 `https`가 아니다(issuer 자신이 `http`인 설치는 예외). `response_types_supported`에 `code`가 없다. 서명 알고리즘에 RS256·ES256이 없다. token endpoint의 client 인증 방식을 알리면서 `client_secret_basic`·`client_secret_post`가 없다. PKCE 방식을 알리면서 S256이 없다.
  - 서명 키가 RSA 2048비트보다 짧다.
  - 공급자 이름이 link-local(`169.254.0.0/16`, `fe80::/10`)·multicast·reserved·unspecified 주소로 풀린다. IPv6는 전역 유니캐스트(`2000::/3`) 가운데 문서용·6to4·Teredo 같은 특수 범위를 뺀 주소와 `fc00::/7`만 받는다. `https` issuer가 loopback 주소로 풀린다. 사설 주소(`10.0.0.0/8` 등)의 공급자는 전처럼 쓸 수 있다.
  - 공급자가 redirect로 답하면 따라가지 않는다. 응답 본문은 1 MiB까지 읽는다.
  - 전보다 받는 경우: ES256으로 서명한 id_token(공급자가 discovery에서 알릴 때). id_token에 `email`이 없으면 UserInfo에서 읽는다(`sub`가 같고 `email_verified`가 `true`일 때).
- **Google 로그인 수단이 있는 사용자는 올린 뒤 한 번 다시 로그인한다. migration `0274_web_session_login_method`가 `web_sessions.login_method_id`를 더한다**(JeongJaeSoon/werft#1664). 새 버전은 세션마다 그 세션을 만든 로그인 수단을 적는다. 올리기 전에 만든 세션에는 이 값이 없고, 그런 세션은 사용자에게 외부 로그인 수단(Google)이 하나도 없을 때만 받는다. 비밀번호만 쓰는 사용자의 세션은 그대로다. Google 수단이 있는 사용자는 그 세션을 비밀번호로 만들었더라도 다시 로그인한다. 로그인하는 방법은 바뀌지 않는다. 공급자를 끄면 그 공급자로 만든 세션이 끊기게 하는 변경의 바탕이다.
  - 옛 버전 API 프로세스가 함께 도는 동안(replica가 여럿인 배포의 교체 중)에 옛 프로세스가 만든 세션도 값이 없어 같은 판정을 받는다. 교체 중에 로그인한 Google 사용자는 교체가 끝난 뒤 한 번 더 로그인할 수 있다.
  - 이 migration은 `login_methods (user_id, issuer)` 유일 인덱스(비밀번호 수단 제외)도 만든다. 한 사용자에게 같은 issuer의 외부 수단이 둘 있으면 `login_methods has a user with two external login methods of one issuer`로 멈추고 아무것도 바꾸지 않는다. 메시지에 적힌 조회로 행을 찾아 하나를 지운 뒤 다시 돌린다. 외부 수단은 지금까지 첫 가입 때만 만들어졌으므로, DB를 직접 고치지 않은 설치에서는 일어나지 않는다.
  - 옛 버전으로 되돌릴 수 있다. 옛 코드는 새 칸을 읽지 않는다. 칸과 인덱스까지 지우려면 `ALTER TABLE web_sessions DROP COLUMN login_method_id`와 `DROP INDEX login_methods_user_issuer_uniq`를 돌린다.
- **Google 로그인은 웹 관리 화면에서 공급자로 다시 등록한다. `GOOGLE_OIDC_*` 환경 변수는 더는 읽지 않는다**(JeongJaeSoon/werft#1666). 로그인 공급자가 환경 변수가 아니라 DB의 설정 행(`login_providers`)이 됐다. 옛 설정을 자동으로 옮기지 않는다. 올리면 환경 변수로 켜 둔 Google 로그인은 꺼지고 로그인 화면에는 비밀번호만 남는다. Google로만 로그인하던 사용자는 owner가 공급자를 다시 등록할 때까지 새로 로그인할 수 없다. Google 로그인 수단이 있는 사용자의 웹 세션은 올리는 순간 끊긴다(위 migration `0274` 항목). 그래서 Google로만 로그인하던 owner는 공급자를 다시 등록하러 들어올 수 없다. 올리기 전에 비밀번호로 로그인할 수 있는 owner가 한 명 이상 있는지 확인한다. 사용자와 Google 계정의 연결(`login_methods`)은 남으므로, 같은 issuer(`https://accounts.google.com`)로 다시 등록하면 같은 계정으로 들어온다. 비밀번호 로그인은 그대로다.
  - 공급자를 등록하는 관리 API(`/v1/login-providers`)가 들어왔다(JeongJaeSoon/werft#1667). owner만 쓴다. 공급자는 꺼진 채로 만들어지고, 지금 설정으로 테스트 로그인이 통과해야 켤 수 있다. 등록 순서와 요청은 `docs/operator/api-server.md`의 "로그인 공급자(OIDC)" 절에 있다. 새로 요구하는 설정이나 권한은 없고, migration도 없다.
  - 공급자를 등록하는 화면이 들어왔다(JeongJaeSoon/werft#1669). owner가 콘솔의 설정 > 워크스페이스 > **로그인**에서 공급자를 더하고, 화면이 보여 주는 redirect URI를 IdP에 등록한 뒤 client ID와 client secret을 넣고, 테스트 로그인이 통과하면 켠다. Google 로그인을 쓰던 설치는 올린 뒤 여기서 Google을 다시 등록한다. API에 `CONSOLE_ORIGIN`이 없으면 화면이 그 사실을 말하고 공급자를 더할 수 없다. 새로 요구하는 설정이나 권한은 없고, migration도 없다.
  - 로그인한 사람이 자기 로그인 수단을 다루는 화면과, 공급자의 가입 규칙을 바꾸는 화면이 들어왔다(JeongJaeSoon/werft#1672). 누구나 콘솔의 설정 > **로그인 수단**에서 켜진 공급자의 계정을 자기 계정에 연결하고, 쓰지 않을 수단을 끊는다. 비밀번호를 끊으면 다시 정할 수 없다고 화면이 확인 대화상자에서 말한다. owner는 공급자 상세에서 허용 도메인, 초대 없이 가입, 검증된 이메일 요구를 바꾼다. 초대 링크를 연 사람은 켜진 공급자가 있으면 비밀번호를 정하는 대신 그 공급자의 계정으로 가입할 수 있다. 계정의 이메일은 초대받은 주소가 되고 비밀번호는 없다. 로그인 화면의 공급자 버튼과 공급자 상세의 테스트 로그인 버튼은 공급자 화면으로 넘어가는 동안 다시 눌리지 않는다(전에는 넘어가는 사이에 다시 누를 수 있었고, 그러면 먼저 시작한 로그인이나 테스트가 거절될 수 있었다). 로그인, 연결, 초대 가입, 테스트 로그인 가운데 하나를 시작하면 나머지도 그동안 잡힌다. 초대 수락과 구성원 화면의 안내에서 "Google로만 로그인하던 계정"은 "SSO로만 로그인하던 계정"으로 바뀌었다. 새로 요구하는 설정이나 권한은 없고, migration도 없다.
  - 초대 링크로 공급자 가입을 하는 API와, 로그인한 사람이 자기 로그인 수단을 연결하고 끊는 API(`/v1/auth/me/login-methods`)가 들어왔다(JeongJaeSoon/werft#1670). 있던 로그인과 초대 수락의 동작은 바뀌지 않는다. 연결과 끊기는 만든 지 10분 안의 세션에서만 되고, 마지막으로 쓸 수 있는 수단은 끊을 수 없다. 비밀번호를 끊은 사람은 비밀번호를 다시 정할 수 없다. 요청과 응답은 `docs/operator/api-server.md`의 "로그인 공급자(OIDC)" 절에 있다. 새로 요구하는 설정이나 권한은 없고, migration도 없다.
  - 순서: 옛 버전의 API 프로세스를 모두 내린 뒤에 올리고, 그다음 공급자를 등록한다. migration `0275_login_providers`가 `login_methods.kind`의 `google`을 `oidc`로 바꾸므로, migration 뒤에도 도는 옛 프로세스의 Google 로그인은 실패한다(연결된 사용자는 `409 LOGIN_LINK_REQUIRED`, 처음 들어오는 사용자는 `500`).
  - 공급자에 등록하는 리디렉션 URI가 `<CONSOLE_ORIGIN>/auth/callback/<공급자 id>`로 바뀐다. API에 `CONSOLE_ORIGIN`이 있어야 하고, 없으면 공급자 로그인의 시작이 `503`이다. Google Cloud Console의 승인된 리디렉션 URI는 공급자를 등록해 id를 받은 뒤에 바꾼다. 공급자의 주소는 `https`여야 한다. `CONSOLE_ORIGIN`이 `localhost`·`127.0.0.1`인 로컬 스택만 loopback의 `http` 공급자를 쓸 수 있다(전에는 `GOOGLE_OIDC_ISSUER`에 어떤 `http` 주소든 줄 수 있었다).
  - `GOOGLE_OIDC_CLIENT_ID`·`GOOGLE_OIDC_CLIENT_SECRET`·`GOOGLE_OIDC_REDIRECT_URI`·`GOOGLE_OIDC_ISSUER`·`GOOGLE_OIDC_ALLOWED_DOMAINS`·`GOOGLE_OIDC_JIT`는 지운다. 남아 있어도 읽지 않고 기동은 된다. `infra/compose.core.yml`도 넘기지 않는다.
  - API가 바뀐다. `POST /v1/auth/google/start`·`POST /v1/auth/google/callback`이 없어지고 `POST /v1/auth/providers/{id}/start`·`POST /v1/auth/oidc/callback`이 생긴다. `GET /v1/auth/login-methods`의 응답이 `{"methods":["password","google"]}`에서 `{"password":"on","providers":[{"id","display_name"}]}`로 바뀐다. 웹 콜백 경로는 `/auth/google/callback`에서 `/auth/callback/<공급자 id>`가 된다. 올리는 순간 진행 중이던 Google 로그인은 처음부터 다시 한다.
  - migration `0276_web_sessions_login_method_idx`는 `web_sessions`에 부분 인덱스를 `CONCURRENTLY`로 만든다. 쓰기를 막지 않는다.
  - 옛 버전으로 되돌리려면 옛 코드의 Google 로그인이 다시 `kind = 'google'`을 찾도록 아래를 돌린다. 새 버전에서 Google이 아닌 공급자로 만든 로그인 수단이 있으면 먼저 지운다. `login_providers` 테이블과 `web_sessions_login_method_live_idx` 인덱스는 옛 코드가 읽지 않으므로 남겨도 된다.

    ```sql
    ALTER TABLE login_methods DROP CONSTRAINT login_methods_kind_check;
    UPDATE login_methods SET kind = 'google' WHERE kind = 'oidc';
    ALTER TABLE login_methods ADD CONSTRAINT login_methods_kind_check CHECK (kind IN ('password', 'google'));
    ```
- **비밀번호 로그인을 설치 전체에서 닫을 수 있고, 닫아도 비밀번호로 들어오는 비상 관리자 한 명이 생긴다. migration `0277_login_settings`가 `login_settings` 테이블을 만들고 비상 관리자를 지정한다**(JeongJaeSoon/werft#1673). 올리기만 해서는 누구의 로그인도 바뀌지 않는다. 비밀번호 로그인은 열린 채다. 올리자마자 바뀌는 것은 하나다. migration이 비밀번호가 있는 켜진 owner 가운데 멤버십이 가장 오래된 사람을 비상 관리자로 지정하고, 그때부터 그 사람은 끄거나(멤버십, 계정) owner가 아니게 바꾸거나 그 비밀번호를 끊을 수 없다(`409 REVISION_CONFLICT`, `details.reason_code: emergency_admin`). 그 사람을 내보내려면 먼저 비밀번호가 있는 다른 owner를 비상 관리자로 지정한다(`PATCH /v1/login-settings`). 그런 owner가 없으면 아래 복구 명령의 `reset-password`로 한 명에게 비밀번호를 준다. 비밀번호가 있는 켜진 owner가 한 명도 없는 설치는 지정이 비어 있고, 그 동안에는 비밀번호 로그인을 닫을 수 없다.
  - 콘솔에 화면이 들어왔다(JeongJaeSoon/werft#1674). owner가 설정 > 워크스페이스 > **로그인**의 "비밀번호 로그인" 구역에서 닫고, 열고, 비상 관리자를 바꾼다. 닫기 전에 화면이 누구의 세션이 끊기는지 확인받는다. 닫힌 설치의 로그인 화면은 공급자 버튼을 먼저 보이고, 비밀번호 폼은 "비상 관리자 로그인"을 누르면 나온다. 닫힌 설치의 초대 화면은 비밀번호 단계 없이 공급자 버튼만 보인다. `GET /v1/login-settings`는 비상 관리자로 지정할 수 있는 owner 목록(`emergency_admin_candidates`)을 함께 준다. 새로 요구하는 설정이나 권한은 없고, migration도 없다.
  - 올린 뒤 누가 지정됐는지 본다: `docker compose exec -T api bun run apps/control-host/src/api/login-recovery.ts status`의 `emergency_admin`.
  - 비밀번호 로그인은 로그인한 owner가 `PATCH /v1/login-settings`(`{"password_login": "emergency_only"}`)로 닫는다. 켜진 공급자가 있고, 비상 관리자가 비밀번호로 들어올 수 있고, 닫는 owner 자신이 비상 관리자이거나 켜진 공급자의 계정을 연결해 뒀을 때만 된다. 닫으면 비상 관리자를 뺀 모든 사람의 비밀번호 세션이 끊기고, 그 뒤로 비상 관리자가 아닌 사람의 비밀번호 로그인(`401`), 초대의 비밀번호 수락(`403`, 비상 관리자의 초대도 같다), 비상 관리자가 아닌 사람 앞으로 owner가 내는 재설정 링크(`409`), 켜진 마지막 공급자 끄기(`409`)가 거절된다. 닫힌 동안의 로그인과 초대 수락은 비밀번호가 맞든 틀리든 같은 답으로 끝난다.
  - 로그인이 망가졌을 때의 복구 명령 `apps/control-host/src/api/login-recovery.ts`가 들어왔다(`status`, `enable-password`, `disable-provider`, `reset-password`). API 컨테이너에서 `DATABASE_URL`만으로 돈다. `reset-password`는 token을 stdout에 그대로 낸다. 로그에 남기지 않는다. 명령, 종료 코드, 닫힌 동안의 거절은 `docs/operator/api-server.md`의 "비밀번호 로그인 끄기, 비상 관리자, 복구" 절에 있다.
  - API가 바뀐다. `GET`·`PATCH /v1/login-settings`가 생긴다. 공개 `GET /v1/auth/login-methods`의 `password`는 `on` 말고 `emergency_only`도 된다. `POST /v1/users/{user_id}/disable`과 `POST /v1/workspaces/{id}/members/{userId}/password-reset`이 `409`를, `POST /v1/login-providers/{id}/disable`이 `409`(`last_provider`)를 답할 수 있다. 새로 요구하는 환경 변수나 권한은 없다.
  - 로그인 실패 횟수를 지우는 때가 바뀐다(비밀번호 로그인을 닫지 않은 설치도). 전에는 비밀번호가 맞으면 바로 지웠고, 이제 세션이 만들어진 뒤(초대는 수락이 끝난 뒤)에 지운다. 비밀번호를 확인한 뒤 그 사이에 계정이 꺼지거나 비밀번호가 바뀌어 거절된 시도는 실패로 세어진 채 남는다. 저장소 장애(`503`)는 전과 같이 세지 않는다. 할 일은 없다.
  - 비밀번호 로그인의 때가 그 사람의 로그인 수단에 적힌다(`GET /v1/auth/me/login-methods`의 비밀번호 항목 `last_login_at`). 전에는 공급자 로그인만 적혔다. 올리기 전부터 쓰던 비밀번호는 다음 비밀번호 로그인까지 비어 있다.
  - 옛 버전으로 되돌릴 수 있다. 옛 코드는 `login_settings`를 읽지 않으므로, 되돌리면 비밀번호 로그인이 닫혀 있던 설치도 모두에게 다시 열린다. 복구 명령으로 낸 재설정 token 가운데 쓰지 않은 것은 되돌리기 전에 지운다(`DELETE FROM password_resets WHERE issued_by IS NULL AND used_at IS NULL`). 완전히 걷어내려면 그 뒤 `DROP TABLE login_settings`를 돌리고, `password_resets.issued_by`가 NULL인 행이 없을 때 `ALTER TABLE password_resets ALTER COLUMN issued_by SET NOT NULL`을 돌린다.
- **parked 요청이 수천 개인 승인 대기 그룹이 닫힌다**(JeongJaeSoon/werft#1650). 전에는 약 3,000개를 넘으면 이어 갈 turn의 메시지가 32 KiB를 넘어 그룹을 닫는 transaction이 되돌려졌고, 답은 저장된 채 turn이 이어지지 않았다. 이제 메시지에는 들어가는 만큼의 답이 그대로 실리고, 나머지는 마지막 줄 `… N more answers cut`으로 센다. 그보다 작은 그룹의 메시지는 바뀌지 않는다. 할 일은 없다.
- **release 메모(`note`)를 없앴다. `POST /v1/agents/{id}/releases`에 `note`를 보내면 400이다**(JeongJaeSoon/werft#1690). 값이 `null`이어도 거절한다. release를 담은 응답(release 생성, 에이전트 상세의 `releases`·`active_release` 등)에도 `note`가 없다. release를 만드는 스크립트·클라이언트에서 `note`를 빼고, 응답의 `note`를 읽던 곳을 고친다. 이미 남긴 메모는 DB의 `agent_releases.note`에 남지만 API로는 읽을 수 없다. 이 열은 지원 창의 이전 릴리스가 아직 읽으므로 이번에 지우지 않고, 두 릴리스 뒤의 migration이 지운다.
- **세션 목록 `GET /v1/sessions`의 항목과 세션 상세 `GET /v1/sessions/{id}`에 `activity`가 없다**(JeongJaeSoon/werft#1693). 세션의 최근 이벤트 500개를 요약하던 객체(`last`, `tool_count`, `error_count`, `subagent_count`, `current_tool`, `window`)다. 웹 콘솔은 에이전트 지도를 지운 뒤 이 값을 읽지 않는다. 이 값을 읽던 스크립트·클라이언트는 고친다. 세션 이벤트는 `GET /v1/sessions/{id}/events`로 전처럼 읽을 수 있다. migration은 없다.
- **세션 이벤트 보관(session archive)이 chunk마다 세션 activity를 계산해 저장하지 않는다. migration `0279_session_event_archive_activity_defaults`가 `session_event_archives.activity`·`activity_through`에 기본값(빈 activity, `0`)을 준다**(JeongJaeSoon/werft#1695). 위 항목으로 이 값을 읽는 API가 없어졌다. 기본값만 바꾸므로 행을 다시 쓰지 않고, 이미 보관한 행의 값은 그대로다. 두 열은 지원 창의 이전 릴리스가 아직 쓰고 읽으므로 이번에 지우지 않고, 두 릴리스 뒤의 migration이 지운다. 롤아웃 중 아직 이전 버전인 API(replica가 여럿인 배포의 교체 중)나 이전 버전으로 되돌린 API는, 이 버전이 보관한 세션의 목록 activity에서 보관된 이벤트를 세지 못하고 표에 남은 이벤트만 센다. 오류는 나지 않는다. 할 일은 없다.
- **test-ops의 `preflight`(`deploy`·`upgrade`·`start`가 부른다)가 컨테이너가 bind mount로 읽는 파일을 그 컨테이너의 사용자가 읽지 못하면 거부한다**(JeongJaeSoon/werft#1699). 대상은 postgres 초기 SQL(uid 999), 설정 문서와 `legacy-config`(migrate, uid 1000)이고, 판정은 파일의 소유자·그룹·기타 비트로 한다. root로 도는 LocalStack과 scheduler의 mount는 보지 않는다. postgres와 migrate는 호스트 사용자로 돌지 않으므로, umask `077`·`027`에서 받은 checkout이나 번들은 전에는 첫 `deploy`에서 postgres unhealthy나 migrate 실패로만 멈췄다. 이미 초기화한 postgres volume이 있는 설치는 초기 SQL을 다시 읽지 않아 지금까지 드러나지 않았을 수 있고, 이 버전의 `upgrade`·`start`에서 처음 거부된다. 거부 메시지가 적은 경로를 보고 checkout이나 번들 디렉터리에 `chmod -R o+rX`, 설정 문서에 `chmod o+r`를 실행한다.

## v0.1.3

`v0.1.2` 뒤 `main`에 들어간 변경이다. 권한 판정을 고친 항목이 있으므로 `v0.1.2`를 쓰는 곳은 올리기를 권한다.

### 보안

- **release가 `per_tool: deny`로 막은 MCP 도구를 에이전트 설정의 허용이 다시 열 수 있었다**(JeongJaeSoon/werft#1502). `v0.1.2`가 영향을 받는다. 이제 claim의 도구 목록과 egress의 `tools/call` 판정이 같은 함수로 deny를 먼저 본다. 막힌 호출은 기존과 같은 `403 FORBIDDEN`이다.
- **팀 `lead`인 member 에이전트 관리자가 관리자 팀을 붙여 그 팀 전원에게 관리 권한을 줄 수 있었다**(JeongJaeSoon/werft#1508). `v0.1.2`가 영향을 받는다. 이제 관리자 팀 추가(`POST /v1/agents/{id}/admins`의 `team_id`)는 `team.manage`(owner·admin)가 있어야 하고, 아니면 `403`이다. 이미 붙은 팀, 팀 떼기, 사람 붙이기·떼기는 그대로다. 이 호출을 자동화한 곳은 owner·admin 계정으로 바꾼다.
- **일시중지·보관된 에이전트와 승인된 적 없는 release로도 세션이 시작됐다**(JeongJaeSoon/werft#1513). `v0.1.2`가 영향을 받는다. 이제 `POST /v1/sessions`는 `409 AGENT_NOT_RUNNABLE`(`reason_code`: `agent_inactive`·`release_unapproved`)로 거절하고, Slack 경로도 같다. 승인된 이전 release는 에이전트가 활성인 동안 계속 쓸 수 있다. 세션을 만드는 자동화는 활성 에이전트와 승인된 release를 고르게 바꾼다.
- **provider 사용량 보고가 끝내 실패한 세션이 예산 한도를 넘어 계속 호출할 수 있었다**(JeongJaeSoon/werft#1515). `v0.1.2`가 영향을 받는다. 이제 egress proxy는 그 세션의 이후 provider 호출을 예산 소진(`BUDGET_EXCEEDED`)으로 거절하고 `Provider usage went unreported`를 로그에 남긴다.

### 운영자가 할 일

- **egress proxy를 control-host보다 먼저 올린다**(JeongJaeSoon/werft#1515). `openai_responses` 연결의 `/v1/responses`는 새 프록시에만 있고, 옛 프록시는 이 경로를 `404`로 거절한다. 업그레이드 문서의 순서대로 API를 먼저 올렸다면, 프록시를 올릴 때까지 `openai_responses` 연결을 만들지 않는다. Claude 연결은 어느 순서에서도 그대로 동작한다.
- **API를 worker보다 먼저 올린다**(JeongJaeSoon/werft#1539). 새 worker는 도구 호출 판단(`tool_decisions`)을 함께 보내고, 옛 API는 이 칸이 든 요청을 거절한다. `v0.1.2` worker는 `v0.1.3` API와 그대로 동작한다. `v0.1.3` worker는 다음 릴리스(프로필 제거)의 API와 동작하지 않는다(미출시 절의 "control-host와 worker 이미지를 한 upgrade로 함께 올린다").
- **api env에 `OTEL_TRACES_EXPORTER=otlp`가 있으면 이 버전부터 트레이스를 내보낸다**(JeongJaeSoon/werft#1534, JeongJaeSoon/werft#1546, JeongJaeSoon/werft#1558).
  - `TRACE_CONTENT_MODE` 기본값이 `full`이라 프롬프트·답변·도구 입출력이 수집기로 간다. 내용을 내보내지 않으려면 `metadata`로 둔다.
  - `TRACE_INGEST_URL`이 없으면 api가 키 이름을 밝히고 시작하지 않는다. worker가 닿는 api의 ingest 주소를 넣는다.
  - api가 worker 전용 ingest 포트(`TRACE_INGEST_PORT`, 기본 `4319`, Helm은 `config.tracing.ingestPort`)를 더 연다. worker는 egress proxy를 지나 이 포트에 닿으므로 compose는 `EGRESS_PRIVATE_ALLOWLIST`에 `api:<포트>`를 더하고, Helm은 `config.egress.privateAllowlist`를 `<api Service 이름>:3000,<api Service 이름>:<포트>`로 직접 지정한다.
  - 키를 비운 설치는 할 일이 없다. 절차는 `docs/operator/api-server.md`를 따른다.
- **DB 마이그레이션 7개(`0263`~`0269`)가 `migrate`에서 적용된다.** 열·테이블·인덱스를 더하는 것이 대부분이다. `0265_agent_usage`는 기존 에이전트마다 `scope = workspace` 행을 넣는다(JeongJaeSoon/werft#1553). `0264_runtime_tools_source`는 트랜잭션 없이 돌며 `sessions`에 기본값 `profile`인 NOT NULL 열과 CHECK를 더한다. 중간에 실패하면 이미 커밋된 문장은 남고, 다음 `migrate`가 이 파일을 처음부터 다시 돌린다(JeongJaeSoon/werft#1524). 올리기 전에 DB를 백업한다.
- **API로 만든 카드에서 `language`를 빼면 이제 `follow-user`다**(JeongJaeSoon/werft#1504). 전에는 `ko`로 저장됐다. 이미 저장된 `ko`는 바뀌지 않는다. 한국어 고정이 필요한 새 카드는 `language: ko`를 적는다. 고정 언어(`en`·`ja`·`ko`)는 이제 사용자가 다른 언어로 써도 그 언어로 답한다.

## v0.1.2

`v0.1.0` 뒤 첫 게시 릴리스다. `v0.1.1` 태그는 게시에 실패해 패키지와 Release가 없으므로, 아래 `v0.1.1` 절의 변경도 모두 이 버전에 들어 있다. `v0.1.0`에서 올릴 때 따를 절차는 이 절의 "운영자가 할 일"이다. `v0.1.1` 절의 "운영자가 할 일"은 그 시점의 기록이라 마이그레이션 범위와 `AGENT_ACTION_FLOWS` 절차가 이 버전에는 맞지 않으므로 따르지 않는다.

### 보안

- **`werft-worker` 이미지의 git-lfs가 링크한 `github.com/klauspost/compress`를 1.20.2로 올렸다**(GO-2026-6865, JeongJaeSoon/werft#1277). 자세한 영향은 `v0.1.1` 절의 보안 항목과 같다. `v0.1.0`의 worker 이미지는 취약 버전을 담고 있으므로 올리기를 권한다.

### 운영자가 할 일

- **`v0.1.0`에서 올리면 DB 마이그레이션 27개(`0236`~`0262`)가 `migrate`에서 적용된다.** 새 열·테이블·인덱스를 더하는 것이 대부분이지만, 기존 행을 채우거나 바꾸는 `UPDATE`·`INSERT`와 제약 변경이 든 것도 있다. `0243_agent_managing_team_required`는 백필 뒤 `SET NOT NULL`을 건다. 적용한 뒤에는 `v0.1.0` 이미지로 되돌려도 동작한다고 보장하지 않으니 올리기 전에 DB를 백업한다.
- **올리는 순서는 control-host·API·검증기·GC·세션 보관 CronJob을 먼저, worker를 나중에 한다**(아래 체크포인트 항목). 옛 이미지로 시작한 정리 Job이 끝났는지 확인한 뒤 worker를 올린다. `AGENT_ACTION_FLOWS`는 이 버전이 읽지 않으므로 켜는 절차는 없다.
- **Slack 연동 env를 정리했다. 공개 주소는 `CONSOLE_ORIGIN` 하나다**(JeongJaeSoon/werft#1439). Slack 계정 연결의 redirect(`<CONSOLE_ORIGIN>/settings/linked-accounts/slack`)와 이벤트 주소(`<CONSOLE_ORIGIN>/v1/slack/events/<agent_id>`)는 여기서 계산하고, 설정 > 연동 > Slack 화면에 복사할 수 있게 보인다. 올리기 전에 `CONSOLE_ORIGIN`을 api와 slack role에 넣는다.
  - `SLACK_OIDC_REDIRECT_URI`: 이제 읽는 값이 아니다. `CONSOLE_ORIGIN`이 없을 때만 이번 릴리스에서 그 origin을 폴백으로 쓰고, 다음 릴리스에서 폴백도 없앤다. 시작할 때 "폐기 예정" 경고가 나온다. `CONSOLE_ORIGIN`을 넣은 뒤 지운다.
  - `SLACK_OIDC_CLIENT_ID`·`SLACK_OIDC_CLIENT_SECRET`: 읽지 않는다. 이 값으로 손으로 만든 OIDC 앱에 연결하던 워크스페이스는 설정 > 연동 > Slack에서 App Configuration Token을 넣고 link 앱을 만들어야 구성원이 Slack 계정을 연결할 수 있다. 만들기 전에는 그 워크스페이스의 연결이 막힌다.
  - `SLACK_EVENTS_PUBLIC_URL`: 이벤트 입구를 콘솔과 따로 둘 때만 남기는 선택 값이다. 없으면 콘솔 origin이 이벤트 주소다. 콘솔이 https가 아니면 이벤트 구독이 등록되지 않는다(`events_url_unset`; 이 호스트의 loopback과 mock은 예외). 계산값과 다르면 시작할 때 값 없이 "불일치" 경고만 나온다.
  - `SLACK_API_URL`·`SLACK_OIDC_ISSUER`: mock Slack 시험 전용이다. 운영 설정에 두지 않는다. Slack이 아닌 곳을 가리키면 시작할 때 경고가 나오고, 동작은 그대로다.
  - 이 버전보다 앞선 이미지로 되돌릴 수 있는 동안에는 지우려던 옛 env 줄(`SLACK_OIDC_REDIRECT_URI`, 따로 두는 이벤트 입구의 `SLACK_EVENTS_PUBLIC_URL`, 손으로 만든 앱의 `SLACK_OIDC_CLIENT_ID`·`SLACK_OIDC_CLIENT_SECRET`)을 남긴다. 앞선 이미지는 `SLACK_OIDC_REDIRECT_URI`가 없으면 Slack 연결이 503이고 `SLACK_EVENTS_PUBLIC_URL`이 없으면 이벤트 구독을 등록하지 않는다.
- **에이전트 엔진 입력에서 플랫폼 지시문을 걷어냈다.** 시스템 프롬프트, 도구 설명과 응답, 후속 턴 메시지(Slack 승인·parked 재개 포함)에는 사실만 적고 채널(Slack·웹)은 말하지 않는다. 설치 설정 `SESSION_PROMPT_REVISION`과 `AGENT_ACTION_FLOWS`는 없어졌고 값을 줘도 읽지 않는다. 턴 안의 `request_push`는 언제나 의도 흐름이며 턴 밖에서는 `no_running_turn`으로 거절하고, 이어 턴(`push_continuations`)은 더 만들지 않는다. 옛 플랫폼 문단으로 만든 체크포인트는 worker가 동결한 문구로 지문을 다시 계산해 그대로 재개한다(JeongJaeSoon/werft#1401).
- **worker는 이제 모든 세션의 체크포인트에 로컬 브랜치를 담는다**(`workspace.sources`, `refs/checkpoint/source/*`). 옛 API·검증기는 이를 거절하므로 API·검증기·GC·세션 보관 CronJob을 먼저 올리고 worker를 나중에 올린다. 순서가 어긋나면 새 worker의 체크포인트가 거절되는 동안 push가 막히지만 데이터는 잃지 않는다.

## v0.1.1

`v0.1.1`은 게시되지 않았고 변경은 `v0.1.2`에 포함된다. 아래는 `v0.1.1` 태그를 만들 때의 기록이다. 올리는 절차는 `v0.1.2` 절을 따른다.

`v0.1.0` 뒤 `main`에 들어간 변경이다. 보안 수정이 있으므로 `v0.1.0`을 쓰는 곳은 올리기를 권한다. `v0.1.1` 태그로 게시하면 이미지 태그는 `v0.1.1`, chart 버전은 `0.1.1`이고 둘 다 태그에서 정해진다(`Chart.yaml`의 `version`은 태그 릴리스에 쓰이지 않는다).

### 보안

- **worker 이미지의 git-lfs가 링크한 `github.com/klauspost/compress`를 1.19.1에서 1.20.2로 올렸다**(JeongJaeSoon/werft#1277). 취약점 번호는 GO-2026-6865이고, 수정 버전은 1.20.2다. 영향은 `werft-worker` 이미지 안의 git-lfs 바이너리다. 이미지 스캔이 이 취약점을 잡은 것은 worker 이미지뿐이고, 이미지에 들어가는 변경도 worker의 Dockerfile 하나다. `v0.1.0`의 worker 이미지는 이 취약 버전을 담고 있고, 이미지 스캔(`supply-chain`)이 수정 가능한 high로 잡는다.

### 운영자가 할 일

`v0.1.0`에서 올릴 때 직접 해야 하는 일이다. 업그레이드 명령은 [업그레이드](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade/)를 따른다.

1. **DB 마이그레이션 네 개(`0236`~`0239`)가 `migrate`에서 적용된다.** 모두 추가형이다(열·테이블·인덱스 추가). `0239_connection_replaces_auth`는 `provider_connections.replaces_auth`를 더하고, 앞 이미지로 돌아가도 새 열은 무시된다(JeongJaeSoon/werft#1262).
2. **control-host를 먼저, worker를 나중에 올린다**(JeongJaeSoon/werft#1254). 새 worker는 claim과 poll에 `platform_tool_trust`를 싣고, 이 칸을 모르는 옛 control-host는 본문을 거절한다. worker는 그 거절을 받으면 `platform_tool_trust`를 빼고 다시 보내므로 순서가 어긋나도 통신이 끊기지는 않지만, 그 동안 이 도구는 엔진 권한 단계를 지난다.
3. **턴이 끝날 때 push하는 흐름은 `AGENT_ACTION_FLOWS`가 기본 off다**(JeongJaeSoon/werft#1252). 켜려면 먼저 api, `maintenance`(compose), `checkpointGc`·`sessionArchive` CronJob(Kubernetes)이 모두 이 버전 이미지로 돌고 있고, 옛 이미지로 시작한 Job이 끝났어야 한다. 옛 이미지의 checkpoint 정리가 고정한 revision을 지울 수 있기 때문이다. worker 이미지도 이 버전으로 올린 뒤에 켠다. 켠 뒤에 만든 세션은 프롬프트 리비전 2를 받는데, 옛 worker는 그 claim을 읽지 못한다. 값은 `true`·`false`·`1`·`0`만 받고, 다른 값이면 api가 시작하지 않는다. 절차와 되돌리기는 `docs/operator/api-server.md`의 "턴이 끝날 때 push하기"를 따른다.

### GitHub 작업

- 에이전트가 이번 턴의 commit을 이어 가는 턴 없이 push한다. `request_push`가 push 의도만 남기고, 턴이 끝나면 finalize가 revision을 고정해 control-host 안의 실행기가 push 요청을 만든다. `AGENT_ACTION_FLOWS`가 켜진 곳에서만 쓴다(JeongJaeSoon/werft#1252).
- PR을 예약한 push는 push가 끝나면 플랫폼이 PR을 연다. 모든 push가 PR을 여는 것은 아니고, PR 내용을 맡긴 요청에만 적용된다. control-host 안의 action-broker가 저장소·head·base를 forge에서 다시 대조해 만들거나 이어받고, 결과마다 알림(ko·ja·en)이 간다(JeongJaeSoon/werft#1253). PR 내용은 push가 끝나기 전에 REST `?schedule=true`와 MCP `open_pull_request({ push_intent_id })`로 맡기고, MCP `get_push_request`로 요청 상태를 읽는다(JeongJaeSoon/werft#1259).
- **`request_push({ pull_request: … })`는 `AGENT_ACTION_FLOWS` 값과 상관없이 `pull_request_needs_tool_call`로 거절되고 아무것도 만들지 않는다.** PR은 `open_pull_request`를 따로 불러 연다(JeongJaeSoon/werft#1259).
- 세션 화면이 PR 단계(`due`부터 `cancelled`까지)와 끝난 사유, PR 번호 링크를 보여 준다. `PushRequest`에 `pr_error`·`pr_number`·`pr_url`이 기본 null로 더해졌다(가산)(JeongJaeSoon/werft#1257).
- PR 본문 서식(저장소 템플릿 선택, 서식 끄기, 에이전트별 템플릿, 세션 링크 표기)을 워크스페이스와 에이전트 설정에서 바꾼다. 새 API 경로 두 개가 더해졌다(JeongJaeSoon/werft#1245).
- push·PR·저장소 읽기 도구는 서버 정책이 이미 판정하므로 엔진 권한 단계(사람 허용 카드, auto 분류기)에서 뺐다. 리뷰와 workflow 도구는 그대로 엔진을 지나고, `plan` 모드에서는 이 도구도 기존대로 엔진이 판정한다(JeongJaeSoon/werft#1254).

### 모델 연결

- 모델 키를 콘솔의 모델 연결 화면에서 넣는 것이 기본이다. 단일 서버는 `ANTHROPIC_API_KEY` 없이도 기동한다. 키 없는 연결의 프로필로 세션을 시작하면 화면 경로를 알리는 거부 메시지(`connection_missing`)가 나온다(JeongJaeSoon/werft#1262).
- env 참조로 만든 모델 연결을 화면에서 stored로 바꿀 수 있다(`POST /v1/installation/settings/connections/{id}/convert`). 서버는 env 값을 읽어 옮기지 않고 사람이 입력한 값만 봉인한다(JeongJaeSoon/werft#1262).

### 단일 서버

- 저장소 값을 에이전트 설정 행과 워크스페이스 상한으로 옮기는 이행 스크립트에 쓰기(`apply`), before-image, 되돌리기(`revert`)가 더해졌다. 자동으로 실행되지 않고, 실행은 운영자가 정한다(JeongJaeSoon/werft#1244).

### 게시와 문서

- `v` 태그의 `release` 환경 승인이 `publish` 앞 한 번으로 줄었다(JeongJaeSoon/werft#1275).
- 셀프 호스팅 문서가 첫 `v` 태그 없음·미확인 문구를 `v0.1.0`과 실측 결과에 맞췄다(JeongJaeSoon/werft#1276). PR 단계 문서가 ko·ja·en으로 더해졌다(JeongJaeSoon/werft#1257).

## v0.1.0

첫 릴리스 `v0.1.0`이 `9e2098e5`에 게시됐다(GitHub Release, 이미지 태그 `v0.1.0`, chart `0.1.0`). `main`에 머지될 때마다 나오는 `main-<12>` 이미지 태그와 `0.1.0-main-<12>` chart는 릴리스가 아니다. SDK `@werft-ai/sdk`는 npm에 올라 있다(현재 `latest`는 `0.1.2`).

이름이 `agent-platform`에서 `werft`로 바뀌었고 옛 이름과의 호환은 없다. 이전 스냅샷으로 만든 설치는 제자리로 올릴 수 없으므로 새로 설치한다.

### 운영자가 할 일

이미 `main-<12>` 게시물로 설치한 곳이 올릴 때 직접 해야 하는 일이다. 업그레이드 명령은 [업그레이드](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade/)를 따른다.

1. **지표 이름이 `werft`로 바뀌었다. 옛 이름 별칭은 없다**(JeongJaeSoon/werft#1188).
   - Prometheus: `agent_platform_*`가 `werft_*`가 됐다. 이름 외에 라벨, 단위, 의미는 같다. 이 지표로 만든 규칙과 대시보드의 쿼리를 바꾼다.
   - Datadog: 사용자 지표 `agent_platform.*`가 `werft.*`가 됐다. 정의(`infra/datadog/definitions`의 log metric, 모니터, 대시보드)는 자동으로 적용되지 않는다. 새 정의를 적용하기 전에는 옛 지표 id가 계속 쌓이고, 적용하면 새 id로 시계열이 새로 시작한다. 옛 시계열은 이어지지 않는다. Datadog Agent의 postgres 설정 `metric_prefix`도 `werft`가 됐다.
   - 로그 파이프라인의 grok 규칙 이름 `agent_platform_json`은 `werft_json`이 됐다. 규칙 이름만 바뀌고 동작은 같다.
   - Datadog compose overlay를 쓰는 곳은 overlay를 새로 적용하면 `http_check` 인스턴스 이름 `agent-platform-readyz`가 `werft-readyz`로, 로그 `source:agent-platform`이 `source:werft`로 바뀐다(JeongJaeSoon/werft#1189). Helm으로만 설치한 곳은 이 이름들을 쓰지 않으니 바꿀 것이 없다. 옛 이름으로 만든 모니터 쿼리(`instance:agent-platform-readyz`), 로그 파이프라인 필터(`source:agent-platform OR service:werft-worker`), 저장한 로그 검색을 새 이름으로 바꾼다.
2. **CSS 이름이 `werft`로 바뀌었다**(JeongJaeSoon/werft#1188). 웹 콘솔을 임베드하며 스타일을 덮어쓰는 곳이 해당한다. 옛 이름은 조용히 무시된다.

   | 옛 | 새 |
   | --- | --- |
   | `--ap-*` (CSS 변수) | `--werft-*` |
   | `ap-button`, `ap-dialog`, `ap-input`, `ap-state`, `ap-status`, `ap-receipt`, `ap-skeleton`, `ap-visually-hidden`와 `__`·`--` 변형 | `werft-*` |
   | `data-ap-button`, `data-ap-dialog` | `data-werft-button`, `data-werft-dialog` |
   | `@layer ap` | `@layer werft` |
   | 키프레임 `ap-spin`, `ap-pulse`, `ap-fade-in`, `ap-dialog-in` | `werft-*` |

   worker 이름 `ap-worker-*`는 이미 떠 있는 스택의 소유권 판별에 쓰이므로 바꾸지 않았다. 작업 공간·네트워크 이름과 라벨은 아래 8번에서, compose project 이름은 10번과 11번에서 바뀐다.
3. **chart와 이미지 이름이 `werft`다**(JeongJaeSoon/werft#1166). chart 이름이 `agent-platform`이던 release는 지우고 새로 설치한다.
4. **설정 파일 카탈로그가 없어지고 DB 설정만 쓴다**(JeongJaeSoon/werft#1167). 파일 카탈로그로 돌던 이전 스냅샷의 설치는 제자리로 올릴 수 없으므로 새로 설치한다.
5. **worker 이미지가 같아도 직전 이미지(`images.workerPrevious`)를 빼거나 바꾸면 업그레이드 전 검사가 `refused`로 멈출 수 있다**(JeongJaeSoon/werft#1204). 대상 이미지(현재 이미지와, 있으면 직전 이미지) 어느 쪽과도 맞지 않거나 조합이 기록되지 않은 세션이 있을 때다. 이전에는 그대로 통과했고, 맞지 않는 세션은 재개 때 멈췄다. 보관한 `worker-previous.json`을 계속 넘긴다. 이 검사의 직전 이미지 경로는 클러스터에서 실행해 확인하지 않았다.
6. **worker가 workspace에 남기는 이름이 `werft`로 바뀌었다**(JeongJaeSoon/werft#1226). 지침 파일 제외 마커는 `# werft: instruction files`, 복원 디렉터리는 `.git/werft-checkpoint`, 임시 이름은 `.git/werft-<용도>-*`다. 이전 스냅샷으로 만든 workspace는 새로 만든다.
7. **세션 쿠키 이름과 CSRF 헤더 값이 `werft`로 바뀌어 올린 직후 로그인이 한 번 끊긴다**(JeongJaeSoon/werft#1231). 세션 쿠키는 `__Host-ap_session`에서 `__Host-werft_session`으로, Google 로그인 쿠키는 `__Host-werft_google_login`으로, GitHub·Slack 연결 쿠키는 `werft_github_link`·`werft_slack_link`로 바뀌었다. 옛 쿠키는 읽지 않으므로 모든 사용자가 다시 로그인한다. 데이터는 잃지 않고, 진행 중이던 GitHub·Slack 연결과 Google 로그인은 처음부터 다시 한다. `X-Requested-With: agent-platform-web`을 보내던 스크립트는 쿠키 세션의 변경 요청에서 `403`을 받으므로 `werft-web`으로 바꾼다. API key 호출에는 영향이 없다.
8. **컨테이너·볼륨·Pod의 라벨과 이름 접두사가 `werft`로 바뀌었다**(JeongJaeSoon/werft#1232). 라벨은 `agent-platform.*`에서 `werft.*`로, Kubernetes의 `part-of`는 `werft`로, 작업 공간 볼륨·PVC 이름은 `ap-ws-*`에서 `werft-ws-*`로, 네트워크는 `ap-net-*`에서 `werft-net-*`로 바뀐다. 볼륨 라벨과 PVC 이름은 만든 뒤에 고칠 수 없어서, 이전 스냅샷으로 만든 설치를 그 자리에서 올리면 기존 작업 공간을 찾지 못한다. 이 경우 새로 설치한다.
9. **기본 secret id가 `werft/*`로 바뀌었다**(JeongJaeSoon/werft#1239). 로컬 스택의 시드, 예시 설정 문서, Helm 예시(`werft/prod/control-plane`)가 해당한다. 옛 id로 설정을 import한 DB에 새 예시 문서를 import하면 충돌로 전체 거부되어 `migrate`가 실패하고 API가 시작하지 않는다. 이전 스냅샷의 DB는 그대로 쓰지 말고 새로 설치한다.
10. **단일 서버(test-ops)의 기본 설정 파일, 상태 디렉터리, compose project, Datadog 환경 파일 경로가 `werft`로 바뀌었다**(JeongJaeSoon/werft#1251). 새 기본값은 `/etc/werft`, `/var/lib/werft/test-ops`, `werft-test-ops`다. 이전 스냅샷으로 만든 설치는 옛 경로의 설정 파일을 읽지 않으므로 제자리로 올릴 수 없다. 새로 설치한다.

11. **로컬 스택의 compose project, kind 클러스터, 백업 스크립트 기본값, 상태·캐시 디렉터리가 `werft`로 바뀌었다**(JeongJaeSoon/werft#1247). 새로 띄우는 스택은 `werft` project의 새 volume에서 시작한다. 이전 이름으로 띄운 스택의 데이터는 지우지 않지만 새 project는 읽지 않는다. 비밀 키 파일이 없는데 project의 `postgres-data` volume이 있으면 `scripts/local.sh up`은 새 키를 만들지 않고 멈춘다. 새 키로는 저장된 비밀 값을 못 읽기 때문이다.

### 게시 패키지

- 이미지 셋(`werft-control-host`, `werft-worker`, `werft-egress-proxy`)이 `ghcr.io/jeongjaesoon/`에 `main-<12>` 태그로 `main` 머지마다 게시된다(JeongJaeSoon/werft#1168).
- 이미지는 `linux/amd64`와 `linux/arm64`를 담은 index다. 노드가 자기 아키텍처를 받고, chart의 digest는 index를 가리킨다(JeongJaeSoon/werft#1186). 이 변경 전의 `main-<12>` 태그는 amd64뿐이다.
- Helm chart `werft`가 `oci://ghcr.io/jeongjaesoon/werft`에 `0.1.0-main-<12>` 버전으로 게시된다. chart 하나가 세 이미지의 digest와 worker runtime을 담아, checkout 없이 설치한다(JeongJaeSoon/werft#1177). 로그인 없이 받는다.
- TypeScript SDK `@werft-ai/sdk`는 npm trusted publishing으로 게시된다(JeongJaeSoon/werft#1176).

### 단일 서버

- `scripts/test-ops.sh`에 `stop`(volume 유지)과 `start`(내려간 설치를 같은 volume으로 다시 올림)를 더했다. `compose down`이나 재부팅 뒤에는 `deploy`(release 기록이 있어 거부)나 `upgrade`(postgres 없이 실패)가 아니라 `start`를 쓴다. 재부팅하면 postgres, api, localstack은 스스로 올라오지 않으므로 `start`를 직접 부른다(JeongJaeSoon/werft#1249).

### 게시 이미지에서 빠진 것

- 게시 이미지(control-host, worker, egress-proxy)에서 테스트 소스, testkit, Storybook, 스냅샷, 데모 계정·데모 데이터를 뺐다(JeongJaeSoon/werft#1194). 이미지가 작아지고, 서버에 시험 도구가 남지 않는다.
- 그래서 **게시 이미지로 띄운 스택(게시 chart로 띄운 preview 포함)에서는 데모 계정 CLI(`demo-accounts.ts`)를 쓸 수 없다.** 부르면 `Module not found`로 실패한다. 데모 계정과 시험용 IdP, mock-slack은 저장소의 로컬 스택(`local` target)에만 있다.

### 문서

- 셀프 호스팅 문서를 단일 서버 설치와 Kubernetes 설치로 나눴다(JeongJaeSoon/werft#1193). Kubernetes 설치는 게시 chart로 kind에서 확인했으나 DB Secret 단계는 문서 블록 그대로가 아니었고, 고친 kind Secret 블록은 실행하지 않았다. 이후 `v0.1.0`과 같은 commit(`9e2098e5`)에서 `main-<12>` 게시물로 확인했다(Kubernetes: chart 설치부터 rollout, readyz·docs 200, bootstrap 201과 재요청 409, 키 있음 200·없음 401. 단일 서버: 3~7단계에서 readyz·docs 200, bootstrap 201, 키 있음 200·없음 401). 실제 AWS S3·IAM과 실제 DNS·공인 인증서에서의 실행은 아직 실측하지 않았다.
- 업그레이드 문서를 한국어, 영어, 일본어로 문서 사이트에 더했다. 업그레이드 문서가 적은 범위 밖의 절차와 **릴리스 버전(`v0.1.0`)으로 올리는 업그레이드는 실행해 확인하지 않았다.**

### 라이선스

- 저장소는 [PolyForm Small Business License 1.0.0](LICENSE)을 따르는 source-available 코드다.
- `packages/sdk`(npm `@werft-ai/sdk`)와 `examples/`만 Apache License 2.0이다. 범위는 [README](README.ko.md#라이선스)에 있다.
