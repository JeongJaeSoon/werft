# 표 주인

표의 주인은 그 표를 선언한 폴더입니다. 표는 `packages/db/src`의 도메인 폴더에 있는 `schema.ts`나 `schema-<무엇>.ts`에 선언하고, `packages/db/src/schema.ts`는 이 파일들을 `export *`로 모으기만 합니다. 여러 폴더가 함께 쓰는 열 타입과 enum은 `packages/db/src/schema-shared.ts`에 둡니다.

- 표에 쓰는 것(insert, update, delete, `MERGE INTO`·`TRUNCATE`·`LOCK TABLE`, `FOR UPDATE`·`FOR NO KEY UPDATE` 잠금)은 주인 폴더만 합니다.
- 주인이 아닌 폴더가 표를 읽어야 하면, 주인 폴더의 `index.ts`가 내는 함수를 부릅니다.
- `tests/module-map.test.ts`의 M6이 주인이 아닌 곳의 쓰기를 찾습니다. 지금 있는 것은 `tests/table-writes.baseline.ts`에 까닭과 함께 있고, 그 목록은 줄기만 합니다. 잠금과 읽기, trigger와 DB 함수의 쓰기는 시험이 찾지 않고 리뷰가 봅니다.
- 아래 표는 선언한 폴더를 읽기 쉽게 옮긴 것이고, M5가 둘을 맞춥니다. 새 표는 주인 말고 적을 말이 있을 때만 줄을 더합니다. 비고 칸의 첫 낱말은 그 폴더가 속한 모듈입니다([모듈 지도](modules.md)).
- 새 표는 `packages/db/src/migration-safety.ts`의 `GROWING_TABLES`(쓸수록 자라는 표)나 `SMALL_TABLES`(작게 머무는 표, 까닭별)에 더합니다. 나누지 않은 표가 있으면 시험이 실패합니다.

주인은 지금 그 표에 가장 많이 쓰는 폴더로 정했습니다. 설계가 다른 주인을 정한 표와, 아무 폴더도 쓰지 않는 표(trigger가 쓰거나 이전 기능의 표)는 비고에 그 까닭을 적었습니다.

<!-- table-owners:begin -->
| 표 | 주인 폴더 | 비고 |
| --- | --- | --- |
| `agent_admin_teams` | `access-control` | Musterrolle |
| `agent_admins` | `access-control` | Musterrolle |
| `agent_caller_limits` | `access-control` | Musterrolle |
| `agent_identities` | `access-control` | Musterrolle |
| `agent_team_changes` | `access-control` | Musterrolle. 담당 팀을 마지막으로 바꾼 때와 그때 끊은 것, 새 팀이 확인한 부분. 바꾼 줄은 `agents`의 trigger가 넣고 앱이 나머지를 채운다 |
| `agent_team_periods` | `access-control` | Musterrolle. 어느 팀이 언제부터 언제까지 맡았는가. `agents`의 trigger만 쓴다(`access-control/session-team.ts`가 읽는다) |
| `agent_usage` | `access-control` | Musterrolle |
| `api_keys` | `access-control` | Musterrolle |
| `auth_attempt_windows` | `access-control` | Musterrolle |
| `authz_decision_repeats` | `access-control` | Musterrolle. 한 시간 창에 되풀이된 읽기의 허용과 거절의 횟수와 마지막 시각. 판정 줄(`authz_decisions`)은 고칠 수 없어 그 옆에 둔다 |
| `authz_decisions` | `access-control` | Musterrolle |
| `credential_bindings` | `access-control` | Musterrolle. 앞 판만 읽고 쓴다. 봇 토큰의 이름은 `agent_identities`에 있고, 거기서 잇거나 끊은 것을 trigger가 여기에도 적는다 |
| `held_address_notices` | `access-control` | Musterrolle. 회사의 다른 계정이 쓰는 이메일이 이 멤버에게 남아 있다고 오너들에게 알린 것. 알림을 보냈는지와 상관없이, 멤버가 다시 활성화될 때까지 한 번만 알리려고 둔다 |
| `invites` | `access-control` | Musterrolle |
| `linked_accounts` | `access-control` | Musterrolle |
| `login_directories` | `access-control` | Musterrolle. 로그인 서비스의 계정 상태를 따르는 연결 하나. SCIM은 토큰의 해시를, Google은 다음에 확인할 때와 끊긴 까닭을 둔다. 행이 없으면 따르지 않는다 |
| `login_directory_people` | `access-control` | Musterrolle. 로그인 서비스가 알려 준 계정의 명단이고, 멤버의 명단이 아니다. 서비스가 말한 상태(`active`)와 이미 반영한 상태(`acted`)가 다르면 아직 반영할 것이 있다. 연결을 꺼도 id는 남는다(`access-control/login-directories.ts`) |
| `login_methods` | `access-control` | Musterrolle |
| `login_providers` | `access-control` | Musterrolle |
| `login_settings` | `access-control` | Musterrolle |
| `member_team_members` | `access-control` | Musterrolle |
| `member_teams` | `access-control` | Musterrolle |
| `memberships` | `access-control` | Musterrolle |
| `password_resets` | `access-control` | Musterrolle |
| `session_share_targets` | `access-control` | Musterrolle |
| `session_shares` | `access-control` | Musterrolle |
| `setup_links` | `access-control` | Musterrolle |
| `unlinked_members` | `access-control` | Musterrolle. 로그인 서비스의 계정과 이어져 있다가 연결이 끊긴 멤버. 서비스가 그 계정을 꺼도 멤버가 꺼지지 않는다고 멤버 목록에 보이고, `address_held`이면 어느 로그인 서비스의 계정과도 이메일로 잇지 않고 본인이 연결한 계정만 잇는다. `address_held`인 줄은 다시 이어지거나 서비스를 삭제해도 남고(`unlinked_at`만 비운다), 아닌 줄은 다시 이어지면 지운다 |
| `user_photos` | `access-control` | Musterrolle. 로그인한 바깥 계정이 준 사람의 사진. 사람마다 하나이고, 그 계정의 연결을 끊으면 지운다 |
| `users` | `access-control` | Musterrolle |
| `view_marks` | `access-control` | Musterrolle |
| `web_sessions` | `access-control` | Musterrolle |
| `workspace_permission_policies` | `access-control` | Musterrolle |
| `workspaces` | `access-control` | Musterrolle |
| `pull_requests` | `action` | Kiel. 앞 판만 읽고 쓴다. 세션이 연 PR은 `session_outcomes`에 있고, 거기에 적은 것을 trigger가 여기에도 적는다. 세션을 삭제하면 trigger가 `push_request_id`를 비운다 |
| `push_follow_ups` | `action` | Kiel. 없앤 push 승인의 표. 부르는 코드가 없고, 세션을 삭제하면 trigger(`session_cleanups_purge_old_pushes`)가 행을 지운다 |
| `push_intents` | `action` | Kiel. 없앤 push 승인의 표. 부르는 코드가 없고, 세션을 삭제하면 trigger(`session_cleanups_purge_old_pushes`)가 행을 지운다 |
| `push_requests` | `action` | Kiel. 없앤 push 승인의 표. 부르는 코드가 없고, 세션을 삭제하면 trigger(`session_cleanups_purge_old_pushes`)가 행을 지운다 |
| `session_pushes` | `action` | Kiel. 세션의 push가 보낸 브랜치와 태그 하나에 한 줄. 보내기 전에 적고, 답을 받지 못한 것은 나중에 GitHub에 물어 끝을 적는다. 그래도 모르면 사람이 끝낸다. 그 commit에서 PR을 열러 보낸 때도 여기에 적는다 |
| `agent_activation_events` | `agents` | Kollegium |
| `agent_releases` | `agents` | Kollegium |
| `agent_versions` | `agents` | Kollegium |
| `agents` | `agents` | Kollegium |
| `repository_configs` | `agents` | Kollegium. 저장소 브랜치의 `.werft/config.yaml`을 마지막으로 읽은 결과와 판정을 지난 마지막 설정(last known good). api가 쓰고 scheduler가 읽는다. 워크스페이스를 지우면 행도 지워진다(`agents/repository-configs.ts`) |
| `repository_docker_notices` | `agents` | 에이전트와 저장소별 Docker 관리자 알림을 보관한다. 파일에서 끄면 닫고 다시 켜면 새로 알린다. 에이전트나 저장소를 지우면 함께 지운다. |
| `checkpoint_bundle_verdicts` | `checkpoints` | Kiel |
| `checkpoint_restore_check` | `checkpoints` | Kiel. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `checkpoints` | `checkpoints` | Kiel |
| `lost_checkpoint_notices` | `checkpoints` | Kiel |
| `channel_contexts` | `conversations` | Wache |
| `channel_summaries` | `conversations` | Wache |
| `channel_summary_line_sources` | `conversations` | Wache |
| `channel_summary_lines` | `conversations` | Wache |
| `channel_summary_versions` | `conversations` | Wache |
| `conversation_engagements` | `conversations` | Wache |
| `conversation_follow_ups` | `conversations` | Wache. 에이전트의 턴이 스레드에 건 "나중에 다시 확인" 한 줄. 한 스레드에 걸린 것은 하나이고 다시 걸면 앞의 것이 바뀐다. 메모는 걸려 있는 동안만 남는다. 건 턴이나 깬 턴이 지워지면 같이 지워진다 |
| `conversation_hide_requests` | `conversations` | Wache. 앞선 판에서 자기 대화를 숨겨 달라고 한 부탁 하나(누가, 언제, 고른 이유, 어떻게 되었는지). 대화의 내용은 없다. 이제 쓰지도 읽지도 않는다 |
| `conversation_inputs` | `conversations` | Wache |
| `conversation_repository_read_tallies` | `conversations` | Wache. 에이전트가 스스로 도는 대화 턴의 저장소 읽기를 도구와 결과(읽음, 거절 까닭)별로 센다. 에이전트별로 나누거나 지우지 않는다. `conversations/turn-repository-reads.ts`가 기록하고 metrics는 수집할 때 `conversations/index.ts`의 `readRepositoryReadTallies`로 읽는다 |
| `conversation_runtime_reports` | `conversations` | Wache |
| `conversation_runtime_tokens` | `conversations` | Wache. 대화 runtime이 turn을 받을 때 내미는 토큰. 원문은 두지 않고 해시만 둔다. api가 뜰 때 자기 env의 값을 `default` 자리의 `env` 토큰으로 올리고, env에서 빠진 `env` 토큰은 거둔다 |
| `conversation_message_threads` | `conversations` | Wache. 이어지는 대화에 쓴 말 하나가 어느 스레드로 갔는지. 그 스레드가 하고 있는 일인지는 보지 않는다. 옮긴 말은 떠난 스레드의 줄에 때가 남는다. 글은 없다 |
| `conversation_topic_summaries` | `conversations` | Wache. 이어지는 대화의 한 토막을 에이전트의 말로 줄인 글. 그 대화의 턴에만 준다 |
| `conversation_topic_summary_sources` | `conversations` | Wache. 요약 한 토막이 어느 말과 어느 Slack 글에서 나왔는지. 그 글이 지워지면 토막을 지운다 |
| `conversation_topics` | `conversations` | Wache. `floor`인 줄은 대화마다 하나인 이어지는 대화이고, 나머지는 스레드이다 |
| `conversation_topic_sessions` | `conversations` | Wache. 주제의 엔진을 이어 써도 되는지 판정하는 장부. 주제마다 한 줄이고, 마지막에 내준 턴, 그 턴을 받은 런타임, 읽은 글의 위치, 읽을 수 없던 작업의 세션 id와 만든 시각, 첫 턴을 내준 시각, digest를 둔다. 글은 없다. 그 턴의 끝은 `conversation_turn_queue`에서 읽는다. 10분 쉰 줄은 reconciler가, 지워진 턴의 줄은 FK가 지운다 |
| `conversation_turn_channel_reads` | `conversations` | Wache. 턴이 읽은 다른 채널과 방법, 기간, 개수, 못 읽은 까닭만 적는다. 읽은 글, 쓴 사람, 글의 자리는 없다. 볼 수 없는 채널이라 거절한 줄에는 채널도 적지 않는다. 턴이 지워지면 같이 지워진다 |
| `agent_work_reads` | `conversations` | Wache. 대화 턴이나 세션이 `find_work`로 받았거나 전해 받은 자기 작업의 id, 그 작업의 말이 오간 채널, 내용까지 받았는지, 게스트에게 닫힌 패키지 업데이트의 내용을 담은 작업인지만 적는다. 제목, 부탁, 답은 없다. 답을 올리기 전에 다시 보는 판정과 본인 계정의 판정이 읽는다. 턴이 지워지면 같이 지워지고, 세션 정리에서는 남긴다 |
| `conversation_turn_permits` | `conversations` | Wache |
| `conversation_turn_queue` | `conversations` | Wache |
| `conversation_turn_repository_reads` | `conversations` | Wache. 에이전트가 스스로 도는 턴이 읽은 저장소 위치(저장소, 종류, 경로나 번호, commit)만 적고 읽은 내용도 요약도 없다. 턴이 지워지면 같이 지워진다 |
| `conversation_turn_sessions` | `conversations` | Wache |
| `conversation_turns` | `conversations` | Wache |
| `conversations` | `conversations` | Wache |
| `web_task_drafts` | `conversations` | Wache. 콘솔에서 쓴 말만으로 할 일이 분명하지 않을 때 본인에게 보인 할 일의 글과, 본인이 받아들인 글, 그 글이 나온 자리를 둔다. 턴이 지워지면 같이 지워진다 |
| `hidden_conversations` | `conversations` | Wache. 관리자가 숨긴 대화 하나(Slack 스레드 하나, DM 주제 하나, 또는 스레드가 없는 세션 하나). 다시 보이게 하면 줄이 없어지고, 실제로 지운 대화의 줄은 내용 없이 남는다. 쓰지 않아 삭제 예정인 세션 하나(`only_session_id`)의 줄도 여기에 있고, 지울 날은 `session_cleanups`에 있다. 고치는 파일은 `hidden-conversation-rows.ts` 하나다 |
| `judgment_batches` | `conversations` | Wache |
| `judgment_channel_tallies` | `conversations` | Wache |
| `mention_thread_statuses` | `conversations` | Wache |
| `task_proposal_skips` | `conversations` | Wache. 사람이 자기 수신함에서 건너뛴 열린 작업 제안(제안, 사람, 때). 제안 상태와 Slack 카드, 다른 사람의 목록은 바뀌지 않는다. 제안이 지워지면 같이 지워진다 |
| `task_proposal_sources` | `conversations` | Wache. 작업 제안이 나온 Slack 글의 자리(팀, 채널, ts)만 적고 본문은 없다. 글이 지워지면 이 표로 그 글을 출처로 가진 열린 제안을 찾는다 |
| `task_proposals` | `conversations` | Wache. 에이전트가 스레드에 스스로 낸 작업 제안. 그 스레드의 첫 사람 답은 시각(`first_reply_at`)만 적고 본문은 없다. 제안한 turn이 지워지면 같이 지워진다 |
| `agent_api_connections` | `extensions` | Takelage. 부르는 코드가 없고 비어 있다 |
| `agent_mcp_server_settings` | `extensions` | Takelage. 에이전트마다 켜거나 끈 MCP 서버와 막은 도구. 정하지 않은 짝은 줄이 없다 |
| `agent_workspace_mcp_server_tools` | `extensions` | Takelage. 앞 판만 읽고 쓴다. `agent_mcp_server_settings`와 trigger로 맞는다 |
| `agent_workspace_mcp_servers` | `extensions` | Takelage. 앞 판만 읽고 쓴다. `agent_mcp_server_settings`와 trigger로 맞는다 |
| `agent_workspace_mcp_servers_off` | `extensions` | Takelage. 앞 판만 읽고 쓴다. `agent_mcp_server_settings`와 trigger로 맞는다 |
| `api_connection_fields` | `extensions` | Takelage |
| `api_connection_hosts` | `extensions` | Takelage |
| `api_connection_keys` | `extensions` | Takelage. 키 값은 없고 단계(주인)와 판 번호만 적는다. 값은 `secret_values`에 봉해 둔다 |
| `api_connections` | `extensions` | Takelage |
| `extension_attachments` | `extensions` | Takelage |
| `extension_bundles` | `extensions` | Takelage |
| `mcp_account_asks` | `extensions` | Takelage. 턴을 부른 사람에게만 Slack으로 묻는 MCP 계정 물음 한 건. 버튼 값은 이 줄의 id만 싣는다. 그 턴이나 서버가 지워지면 같이 지워진다 |
| `mcp_connection_waits` | `extensions` | Takelage. 계정이 없거나 풀려 멈춘 턴 하나가 그 계정을 기다리는 일. 24시간 안에 연결되면 한 번만 이어서 한다. 세션이나 서버가 지워지면 같이 지워진다 |
| `retired_catalog_mcp` | `extensions` | Takelage. 이전 기능의 표. `packages/db/src`의 제품 코드는 이 표를 고치지 않고 읽기만 한다 |
| `skill_default_installs` | `extensions` | Takelage |
| `skill_git_sources` | `extensions` | Takelage |
| `skill_repositories` | `extensions` | Takelage |
| `skill_repository_skills` | `extensions` | Takelage |
| `workspace_mcp_connections` | `extensions` | Takelage |
| `workspace_mcp_servers` | `extensions` | Takelage |
| `agent_github_settings` | `github` | 걸침 |
| `agent_pushed_branches` | `github` | 걸침. 에이전트가 push하거나 병합한 브랜치나 태그의 이름 하나에 한 줄이고, 태그로 올린 때는 따로 적는다. 에이전트는 이 이름으로 workflow를 실행하지 않는다. 지금의 기본 브랜치만 예외다. GitHub의 저장소 번호와 이름만 적고 세션은 적지 않으며, 지우지 않는다 |
| `catalog_repositories` | `github` | 걸침. 저장소 목록은 github의 일이다. `sessions/`의 설정 문서 두 파일도 쓴다 |
| `catalog_repository_github_apps` | `github` | 걸침 |
| `github_app_manifest_states` | `github` | 걸침 |
| `github_apps` | `github` | 걸침 |
| `github_installation_links` | `github` | 걸침 |
| `github_installation_snapshots` | `github` | 걸침 |
| `github_installation_states` | `github` | 걸침 |
| `github_mention_reads` | `github` | 걸침. 앱을 부른 글을 찾아 읽는 저장소와 어디까지 읽었는지. 쓰는 에이전트가 없어진 저장소의 줄은 지우고, 다시 쓰면 그때부터 읽는다 |
| `github_mentions` | `github` | 걸침. GitHub에서 앱을 부른 글 하나에 한 줄. 글의 내용은 적지 않고 번호와 쓴 사람의 GitHub 번호, 결과만 적는다. 같은 글이 다시 와도 같은 줄이라 일은 하나이며, 지우지 않는다. 같은 PR이나 issue의 줄은 글이 적힌 차례대로 다룬다. `waits/`가 세션에 턴으로 넣으며 함께 고친다 |
| `github_packages_settings` | `github` | 걸침. 이제 읽거나 쓰지 않는다. GitHub Packages의 토큰은 비밀 값으로 등록한다. v0.10.0이 마지막으로 읽었고, 두 릴리스 뒤의 migration이 지운다 |
| `github_webhook_deliveries` | `github` | 걸침. 서명이 맞은 전달. 정리 회차가 7일과 워크스페이스마다 1,000줄로 줄인다 |
| `github_webhook_mismatches` | `github` | 걸침. 서명이 틀린 요청의 수. 연결마다 한 줄 |
| `github_webhook_settings` | `github` | 걸침 |
| `github_work` | `github` | 걸침. PR 하나를 맡은 세션 한 줄. 저장소는 GitHub의 번호로 적어 이름이 바뀌어도 그대로다. 열린 줄은 PR마다 하나이고, PR이 닫히거나 세션이 끝나거나 다른 세션이 넘겨받으면 끝난다. 기다리는 일은 `agent_waits`가 맡는다 |
| `github_workflow_dispatches` | `github` | 걸침 |
| `github_workspace_settings` | `github` | 걸침 |
| `agent_budget_alerts` | `limits` | Kiel. 에이전트 계정의 달마다 80%에 처음 닿았다는 줄 하나와, 지금 멈췄다는 100% 줄 하나(남은 예산에 맞는 호출이 없어 그 앞에서 멈췄으면 `short`). 그 예약의 트랜잭션이 쓰고, 예약이 다시 되면 100% 줄을 삭제한다 |
| `budget_accounts` | `limits` | Kiel |
| `budget_adjustments` | `limits` | Kiel |
| `budget_limits` | `limits` | Kiel |
| `budget_reservations` | `limits` | Kiel |
| `conversation_calls` | `limits` | Kiel |
| `model_call_added_days` | `limits` | Kiel. 모델 호출을 하루(UTC) 단위로 모은 날의 표시. 표시가 없는 날은 `model_calls`에서 바로 센다. 호출을 파일 저장소로 옮긴 날의 표시와 아래 세 표의 줄은 그대로 둔다. 그날은 어느 기간의 합계에도 들지 않고, 하루를 고르면 파일에서 센다 |
| `model_call_archives` | `limits` | Kiel. 파일 저장소로 옮긴 모델 호출의 색인. 워크스페이스와 날(UTC)마다 파일 하나에 한 줄로, 어느 세션, 대화, 에이전트의 호출이 있는지(`named_ids`)도 적는다. `model_calls`의 줄을 지우는 트랜잭션이 함께 쓴다. 볼 권한이 아니다 |
| `model_call_day_hours` | `limits` | Kiel. 모은 날의 시간마다 연결과 모델의 호출 수 |
| `model_call_day_places` | `limits` | Kiel. 모은 날에 호출이 있던 세션과 대화. `open`은 모을 때 워크스페이스의 대부분이 볼 수 있던 자리라는 표시로, 위아래 두 표도 이 값으로 나눠 모은다. 볼 권한이 아니다. 볼 권한은 읽을 때마다 자리에 묻고, 어긋난 자리는 호출을 읽어 바로잡는다 |
| `model_call_day_sums` | `limits` | Kiel. 모은 날의 결과, 에이전트, 연결, 모델마다의 호출 수와 토큰 |
| `model_calls` | `limits` | Kiel. 모델 호출 시도마다 한 줄로 결과와 걸린 시간을 적는다. 돈의 셈은 이 표를 읽지 않는다. 물음과 답, 오류 글은 없다. `limits/model-call-archives.ts`가 파일로 옮긴 줄만 지운다 |
| `provider_call_line` | `limits` | Kiel |
| `provider_exchanges` | `limits` | Kiel |
| `provider_line_outs` | `limits` | Kiel. 서 있는 모델 호출 줄이 둘째 등급 호출을 내보낼 때마다 그 줄의 주인 키로 한 줄. 1분 지난 줄은 그 줄이 다음에 낡은 줄을 지울 때 지운다 |
| `provider_refusals` | `limits` | Kiel. 프로바이더가 지금 거절하는 연결의 키(401)나 그 연결의 모델 하나(403)마다 한 줄. 키를 바꾸거나 오너가 다시 시도하게 하거나 부른 호출에 답이 오면 지운다 |
| `provider_throttles` | `limits` | Kiel |
| `applied_deletion_records` | `memory` | Logbuch. 객체 저장소에 적은 삭제 기록 가운데 이 DB가 이미 따른 것의 id. 옛 백업에서 복원한 DB에는 그 뒤의 id가 없어, API가 시작할 때 그 삭제를 다시 한다. 앱 role은 읽고 더하기만 하고, 고치거나 지우지 못한다 |
| `deletion_replay` | `memory` | Logbuch. API가 삭제 기록을 모두 다시 적용한 때와 그때의 DB를 적은 한 줄. 지금 답하는 DB와 다르면 slack, scheduler, reconciler가 일을 시작하지 않는다. 복원한 백업에 든 줄은 맞지 않는다 |
| `pending_deletion_records` | `memory` | Logbuch. 객체 저장소를 기다리지 않고 지운 것(Slack에서 지운 글, 삭제한 Slack 앱, 삭제한 에이전트의 기억)의 삭제 기록. 저장소에 쓴 것이 확인되면 줄을 지운다. 여러 폴더가 쓰므로 `packages/db/src/deletion-records.ts`가 쓴다 |
| `memory_documents` | `memory` | Logbuch. 에이전트 기억 폴더의 파일. `memory/memory-store.ts`가 쓰고, 폴더가 생기기 전의 파일을 폴더에 놓는 것은 `memory/put-in-folder.ts`, 사람이 고치고 일부를 삭제하는 것은 `memory/memory-files.ts`, 옮기고 통째로 삭제하는 것은 `memory/memory-moves.ts`다. 에이전트를 삭제하면 `memory/agent-purge.ts`가 그 에이전트의 줄을 `memory_folders`만 남기고 기억 표마다 지운다 |
| `memory_dropped_paths` | `memory` | Logbuch. 세션의 read-write turn이 바꾸고 넘기지 못해 아직 어느 turn에도 알리지 못한 파일의 경로. 세션마다 1,000개까지 두고, 넘친 수는 경로 `''` 행 하나에 센다. release가 더하고, 다음 attempt의 mount가 가져가며, 그 attempt의 turn이 finalize되면 지운다. 세션이 닫히면 지운다(`memory/dropped-paths.ts`) |
| `memory_folders` | `memory` | Logbuch. 에이전트 기억의 폴더. 누가 읽는지(모두, 담당 팀, 사람, 채널)를 key로 에이전트마다 하나씩 두고, 턴에 처음 줄 때 만든다(`memory/folder-rows.ts`). 에이전트를 삭제해도 남는다. 지난 세션을 누가 볼 수 있는지 그 세션이 읽은 폴더로 정하고, 글은 담지 않는다 |
| `memory_harvest_answers` | `memory` | Logbuch. 거두기 요청 하나에 준 답을 (세션, turn, 요청 hash)마다 한 줄로 남긴다. 같은 요청이 다시 오면 그 답을 돌려주고 아무것도 쓰지 않는다. 경로·본문·줄은 남기지 않는다. 세션의 뒤 turn이 답을 쓰면 앞 turn의 줄을 지운다 |
| `memory_harvest_refusals` | `memory` | Logbuch. 거둘 때 거절한 파일을 (에이전트, 경로, 본문 hash)마다 한 줄로 남긴다. 본문은 남기지 않는다. 통째로 거절한 turn도 경로 `(turn)`으로 한 줄 남긴다 |
| `memory_index_lines` | `memory` | Logbuch. 색인 파일의 줄과 그 줄을 쓴 turn의 출처. `memory/memory-store.ts`가 쓴다 |
| `memory_mounts` | `memory` | Logbuch. attempt가 받은 파일별 revision. `memory/memory-store.ts`가 쓴다 |
| `memory_moves` | `memory` | Logbuch. 사람이 파일을 폴더로 옮기거나 되돌린 일마다 한 줄. id는 그 일의 receipt와 같다. 파일을 삭제하면 함께 지워진다(`memory/memory-moves.ts`) |
| `memory_revisions` | `memory` | Logbuch. 파일의 revision. `memory/memory-store.ts`가 쓰고, 사람이 고치거나 일부를 삭제한 것은 `memory/memory-files.ts`가 쓴다. 삭제한 글은 줄마다의 해시만 `removed`에 남는다 |
| `memory_secret_scans` | `memory` | Logbuch. 기억 파일의 지금 글에서 비밀 값처럼 보이는 줄의 번호와, 그 가운데 사람에게 알린 것. 파일마다 한 줄이고 값이나 그 해시는 남기지 않는다. 찾은 규칙의 판을 함께 적어, 글이나 규칙이 바뀌면 reconciler가 다시 본다(`memory/secret-scans.ts`) |
| `memory_unsaved_files` | `memory` | Logbuch. 세션의 turn이 적었으나 저장하지 않은 파일의 경로와 까닭. 비밀 값은 줄 번호만 둔다. 거둘 때 더하고, 그 폴더를 읽는 다음 turn의 입력에 한 번 넣은 뒤 그다음 turn이 지운다. 저장되거나 세션이 닫히면 바로 지운다(`memory/unsaved-files.ts`) |
| `memory_workspace_settings` | `memory` | Logbuch. 워크스페이스의 기억 상한. 턴을 내줄 때와 거둘 때 읽는다(`memory/ceiling.ts`, `memory/memory-store.ts`) |
| `package_advisory_list` | `package-security` | Kiel. 한 행. 지금 쓰는 악성 패키지·고친 버전 목록 파일과, 새 목록을 마지막으로 받아 본 때와 그 결과 |
| `package_alerts` | `package-security` | Kiel. 워크스페이스의 세션이 설치한 뒤에 악성으로 확인된 버전마다 한 행. 누가 언제 조치를 마쳤는지도 둔다. 세션을 적지 않는다 |
| `package_allowances` | `package-security` | Kiel. 막힌 버전을 오너가 끝 날짜까지 허용한 기록. 취소하면 `ended_at`을 적는다 |
| `package_update_sessions` | `package-security` | Kiel. 어느 세션이 어느 저장소의 패키지 업데이트를 맡았고, 연 PR의 검사가 어떤가. 이어 쓰는 세션과 전해 받은 턴이 업데이트의 내용을 담았는지를 이것으로 알므로 세션 정리에서는 남긴다 |
| `repository_dependabot_alerts` | `package-security` | Kiel. 워크스페이스의 에이전트나 세션이 쓰는 저장소마다 한 행. GitHub의 Dependabot 알림 가운데 고친 버전이 있는 심각·높음 취약점과, 마지막 읽기의 결과(읽음, 꺼짐, 권한 없음, 실패) |
| `repository_lockfiles` | `package-security` | Kiel. 저장소 기본 브랜치의 잠금 파일에 든 버전을 마지막으로 읽은 것. 저장소마다 한 행. 업데이트를 맡기는 동안 한 사람만 시작하도록 `update_claimed_at`을 적는다 |
| `repository_vulnerable_packages` | `package-security` | Kiel. 그 버전 가운데 고친 버전이 있는 심각·높음 취약점. 잠금 파일이나 취약점 목록이 바뀔 때마다 다시 만든다 |
| `session_package_notices` | `package-security` | Kiel. 에이전트가 새로 설치한 취약한 버전을 세션마다 패키지 하나에 한 번 알린 기록 |
| `fetched_file_list` | `package-security` | Kiel. 한 행. 패키지 설치가 등록소 밖에서 받는 파일의 목록과, 새 목록을 마지막으로 받아 본 때와 그 결과 |
| `tool_version_list` | `package-security` | Kiel. 한 행. 저장소에 적힌 버전으로 받을 수 있는 도구의 목록 파일과, 새 목록을 마지막으로 받아 본 때와 그 결과 |
| `package_versions` | `package-security` | Kiel. 세션들이 설치한 공개 패키지의 버전마다 한 행. 세션을 적지 않고, 세션을 정리해도 남는다 |
| `session_package_versions` | `package-security` | Kiel. 어느 세션이 어느 버전을 설치했나. 기다리는 기간 전에 받은 것은 그 까닭(고친 버전, 잠금 파일)도 둔다 |
| `agent_routine_digests` | `routines` | Wache. 에이전트마다 한 줄: 밤사이 돈 루틴의 결과를 모아 올릴지, 모으는 시간과 시간대, 어디까지 처리했는지. 한 번도 정하지 않았으면 줄이 없다 |
| `look_around_channels` | `routines` | Wache. 둘러보기 회차가 볼 채널마다 한 줄: 읽었는지, 못 읽은 까닭, 글의 개수. 읽은 글은 없다. 에이전트가 자기 말로 정리한 몇 줄은 회차의 세션에 넘기거나 회차가 끝날 때 비운다. 회차가 지워지면 같이 지워진다 |
| `look_around_marks` | `routines` | Wache. 둘러보기가 보는 저장소의 바뀜 표지(기본 브랜치의 최신 커밋, 이슈와 PR의 마지막 바뀜, 끝난 CI 실행)를 저장소와 종류마다 한 줄. api가 GitHub에서 읽어 쓰고, slack이 회차를 열지 정할 때 읽는다. 읽지 못하면 비운다 |
| `person_routine_runs` | `routines` | Wache. 사람의 루틴의 정해진 시각마다 한 줄(돈 회차, 또는 건너뜀과 그 까닭). 회차마다 새 세션이다 |
| `person_routines` | `routines` | Wache. 비서에게 맡긴 한 사람의 루틴. 이름과 지시문은 `routines/person-routine-store.ts`가 그 사람의 id로만 읽는다. 비서가 쓴 초안은 그 사람이 시작해야 돈다. 초안을 만든 글이 삭제되면 초안도 삭제한다. 삭제하면 행은 남고 이름과 지시문은 비운다 |
| `routine_proposals` | `routines` | Wache. 사람이 Slack 채널에서 청한 routine의 초안 카드. 모델이 읽은 초안만 두고 스레드 글은 없다. 누가 [시작]을 누르면 routine을 만들고 `started`, 기한이 지나면 `expired`. 제안한 turn이 지워지면 같이 지워진다 |
| `routine_runs` | `routines` | Wache. routine의 정해진 시각마다 한 줄(돈 회차, 또는 건너뜀과 그 까닭). 한 routine에 열린 회차는 하나다. 스레드 모드의 회차들은 같은 세션을 가리킬 수 있다. 하지 못한 일을 이어서 시킨 사람과 때도 여기에 한 번 남는다 |
| `routines` | `routines` | Wache. 루틴(정해진 시각마다 실행). 제안한 턴이 전해 받은 패키지 업데이트가 있으면 그 작업의 id와 채널을 `told_updates`에 적는다. 그 루틴은 게스트에게 보이지 않는다. 지워도 행은 남고(`state = 'deleted'`) 회차 기록이 그 아래 남는다 |
| `isolation_checks` | `scheduler` | Kiel. 격리 확인의 결과. scheduler가 docker 문 확인과 chart의 격리 확인 Job의 결과를 한 줄씩 더하고, API가 종류마다 마지막 줄을 읽는다. 고치거나 지우지 않는다. 노드의 이름은 있지만 주소는 없다 |
| `launch_plans` | `scheduler` | Kiel. 줄에 선 세션에 작업자를 띄울지 멈출지, 띄우면 어느 런타임인지 정한 줄. 지우지 않고, 쓰인 launch와 새 계획이 대신한 때만 한 번씩 채운다(trigger). 세션 정리 뒤에도 남는다 |
| `key_custody` | `secrets` | Kiel. 저장한 값을 무엇으로 봉해 두었는지 적는 한 줄. master key로만 봉해 온 설치에는 줄이 없다. 키를 옮긴 뒤에는 앞의 키도 함께 남겨, 늦게 들어온 값을 마저 옮길 수 있다. `secrets/key-custody.ts`만 읽고 쓴다 |
| `mcp_token_revocations` | `secrets` | Kiel. 끝난 MCP 연결의 토큰 가운데 서비스에 폐기를 알릴 것. 토큰은 봉해 두고, 폐기했거나 하루가 지나면 지운다. 멤버를 비활성화할 때 폐기하지 못한 것은 토큰 없이 남겨 오너가 확인한다 |
| `secret_values` | `secrets` | Kiel |
| `achievement_categories` | `sessions` | Kiel |
| `achievement_judgment_exchanges` | `sessions` | Kiel. proxy가 연 판정 호출. 보고나 추정 정산이 지운다 |
| `achievement_judgment_usage` | `sessions` | Kiel |
| `achievement_judgments` | `sessions` | Kiel |
| `achievement_rules` | `sessions` | Kiel |
| `achievement_types` | `sessions` | Kiel |
| `approval_checkpoint_voids` | `sessions` | Kiel |
| `approval_checkpoints` | `sessions` | Kiel |
| `approval_spends` | `sessions` | Kiel |
| `attempts` | `sessions` | Kiel |
| `audit_export_backfills` | `sessions` | Kiel. 감사 표마다 한 줄. 내보내기를 시작하기 전의 줄에 표시를 올리는 훑기가 어디까지 왔는지와 끝났는지(`sessions/audit-exports.ts`). 줄은 함수 `audit_export_start`가 만든다 |
| `audit_export_bundles` | `sessions` | Kiel. 버킷에 올린 감사 줄 묶음 하나(키, version, sha256, 줄 수, 첫·끝 시각). 함수 `audit_export_confirm`만 쓰고 고치지 않는다. 앱 role은 읽기만 한다 |
| `audit_export_marks` | `sessions` | Kiel. 아직 버킷에 올리지 않은 감사 줄의 표시(표, 줄 id, 판 번호). 내보내기가 시작된 뒤 일곱 감사 표(`receipts`, `authz_decisions`, `tool_call_audits`, `egress_denials`, `egress_accesses`, `launch_plans`, `inbound_events`)의 trigger가 그 줄을 쓰는 transaction에서 올리고, 함수 `audit_export_confirm`이 묶음 줄과 함께 내린다. 앱 role은 읽고 더하기만 하고, 고치거나 지우지 못한다 |
| `audit_export_start` | `sessions` | Kiel. 설치에 한 줄. 내보내기를 처음 켠 때. 이 줄이 없으면 trigger가 아무것도 쓰지 않는다. 함수 `audit_export_start`만 쓰고, 꺼도 지우지 않는다. 앱 role은 읽기만 한다 |
| `audit_export_status` | `sessions` | Kiel. 설치에 한 줄. 내보내기의 마지막 pass가 어떻게 끝났는지(상태와 그 상태가 시작된 때, 마지막으로 올린 때). reconciler가 쓰고 화면의 상태 줄이 읽는다(`sessions/audit-export-status.ts`). 묶음을 확인하는 데 쓰는 값은 여기가 아니라 앱 role이 볼 수 없는 schema `werft_private`의 `audit_export_key`에 있고, migrate 단계만 쓴다(`sessions/audit-export-key.ts`) |
| `checkpoint_file_changes` | `sessions` | Kiel |
| `checkpoint_output_expiries` | `sessions` | Kiel. 결과물 보존 기간을 고른 뒤에 모은 결과물이 언제 만료되는지. 줄이 없는 결과물은 기간 때문에 삭제하지 않는다(`sessions/output-expiry.ts`) |
| `checkpoint_output_objects` | `sessions` | Kiel. trigger가 쓴다(세션 데이터 집계) |
| `checkpoint_output_totals` | `sessions` | Kiel. trigger가 쓴다(세션 데이터 집계) |
| `checkpoint_outputs` | `sessions` | Kiel |
| `control_intents` | `sessions` | Kiel |
| `egress_access_reporters` | `sessions` | Kiel. egress proxy 프로세스마다 마지막으로 더한 접속 묶음의 번호 한 줄. 같은 번호나 낮은 번호의 묶음은 다시 더하지 않는다(`sessions/egress-accesses.ts`) |
| `egress_accesses` | `sessions` | Kiel. 허용되어 나간 외부 접속: turn(밖이면 없음) × 길(일반 접속, git 읽기, 공개 패키지) × host:port 한 줄에 연결 수와 바이트 합계. 경로·쿼리·헤더·본문은 두지 않는다. 세션 정리 뒤에도 남는다(`sessions/egress-accesses.ts`) |
| `egress_allow_request_agents` | `sessions` | Kiel. 허용 요청에 붙은 에이전트 하나의 요청(누가, 한 줄 메모, 요청할 때 옮겨 적은 처음·마지막 막힌 때와 기록된 막힌 turn 수)(`sessions/egress-allow-requests.ts`) |
| `egress_allow_request_co_askers` | `sessions` | Kiel. 같은 에이전트의 같은 주소를 첫 사람 뒤에 또 요청한 사람. 결정은 모두에게 알린다(`sessions/egress-allow-requests.ts`) |
| `egress_allow_requests` | `sessions` | Kiel. 막힌 host:port의 허용 요청. 주소마다 열린 줄은 하나이고, 관리자가 허용하거나 거절하면 닫힌 채 남는다(`sessions/egress-allow-requests.ts`) |
| `egress_bundle_entries` | `sessions` | Kiel. 묶음의 주소 항목(허용·차단, host:port, 메서드와 경로 칸, 공개·사설). 차단이 허용을 이긴다(`sessions/egress-destinations.ts`) |
| `egress_bundle_places` | `sessions` | Kiel. 묶음을 붙인 곳: 워크스페이스 전체(에이전트 없음) 또는 에이전트 하나(`sessions/egress-destinations.ts`) |
| `egress_bundles` | `sessions` | Kiel. 이름 붙은 주소 묶음. 붙인 곳이 없으면 아무것도 열지 않는다. 콘솔의 옛 꼴 행은 "default"(워크스페이스 전체)와 "agent:<에이전트 id>" 묶음에 든다(`sessions/egress-destinations.ts`) |
| `egress_cas` | `sessions` | Kiel. 풀어 보는 HTTPS에 쓰는 설치의 인증 기관(CA). 서명하는 것 하나(`current`), 넘겨받을 것 하나(`next`), 물러난 것(`retired`, 공개 인증서만 24시간). 개인키는 master key로 봉해 두고, 봉한 키 칸은 `sessions/egress-ca.ts`만 읽는다 |
| `egress_denials` | `sessions` | Kiel |
| `egress_requests` | `extensions` | Takelage. API 연결 주소로 나간 요청과 세션이 GitHub API로 보낸 요청 한 줄씩: 세션, turn, 연결과 어느 단위의 키(GitHub API면 연결 대신 명의), method, 주소, query 값을 가린 경로. 키 값은 두지 않는다. 세션 정리 뒤에도 남는다 |
| `events` | `sessions` | Kiel |
| `executions` | `sessions` | Kiel |
| `execution_queue_samples` | `sessions` | Kiel. scheduler pass가 분마다 한 줄 쓰고 하루 지난 줄을 지운다(`sessions/queue-samples.ts`) |
| `execution_seats` | `sessions` | Kiel. 한 행. scheduler pass가 그 pass의 작업 자리 수와 근거를 쓰고, API가 읽는다(`sessions/execution-seats.ts`) |
| `idempotency_keys` | `sessions` | Kiel |
| `hidden_sessions` | `sessions` | Kiel. 관리자가 대화와 함께 숨긴 세션. 숨긴 대화마다 한 줄이고, 줄이 하나라도 있으면 숨겨진다 |
| `installation_component_addresses` | `sessions` | Kiel |
| `installation_config` | `sessions` | Kiel |
| `installation_host_addresses` | `sessions` | Kiel. 설치 자신의 호스트 이름이 답한 주소와 마지막으로 답한 때. API가 물을 때마다 쓰고, 5분 안의 것은 모든 API가 함께 읽는다 |
| `neutral_field_progress` | `sessions` | Kiel |
| `no_approver_notices` | `sessions` | Kiel |
| `outcome_refresh_quotas` | `sessions` | Kiel |
| `pending_requests` | `sessions` | Kiel |
| `permission_grants` | `sessions` | Kiel |
| `provider_connections` | `sessions` | Kiel |
| `provider_usage` | `sessions` | Kiel |
| `queue_messages` | `sessions` | Kiel |
| `receipts` | `sessions` | Kiel |
| `retired_catalog_mcp_notices` | `sessions` | Kiel |
| `scheduler_pass_totals` | `sessions` | Kiel. 한 행. scheduler pass가 끝날 때 자기 길이·단계별 시간·처리 수를 더하고, metrics 역할이 scrape 때 읽는다(`sessions/scheduler-pass-totals.ts`) |
| `session_achievements` | `sessions` | Kiel |
| `session_carried_turns` | `sessions` | Kiel. 다른 세션에서 이어 온 말. 턴마다 한 행. 새 세션의 내용과 함께 지워지고, 어느 세션을 이었는지만 비운 첫 행에 남는다 |
| `session_cleanup_sweep` | `sessions` | Kiel |
| `session_cleanups` | `sessions` | Kiel |
| `session_commit_attributions` | `sessions` | Kiel |
| `session_continuations` | `sessions` | Kiel. 끝난 스레드를 이어 가는 새 스레드. 새 세션마다 한 행. 글은 없고 두 세션의 id, 앞의 말이 넘어가지 않았으면 그 까닭, 시각만 있다 |
| `session_ending_notices` | `sessions` | Kiel |
| `session_endings` | `sessions` | Kiel. 사람이 실행이 묶인 세션을 끝낼 때 한 줄. reconciler가 하던 바깥일을 정리하고, API가 GitHub에 물은 답을 더한다(`sessions/session-endings.ts`) |
| `session_event_archives` | `sessions` | Kiel |
| `session_forks` | `sessions` | Kiel |
| `message_files` | `sessions` | Kiel. 사람이 콘솔에서 글과 함께 보내려고 올린 파일. 이름, 크기, 해시와 올린 사람을 둔다. 글이 가져가기 전에는 올린 사람만의 것이고, 한 세션에만 들어간다. 하루 안에 어느 글도 가져가지 않으면 `checkpoint-gc`가 행과 저장한 파일을 함께 지운다 |
| `session_outcomes` | `sessions` | Kiel |
| `session_progress_notes` | `sessions` | Kiel. 세션마다 한 행. 에이전트가 진행 글에 쓴 말(단계, 바꾼 것, 알아낸 것, 막힌 것)의 마지막 것. 단계는 `plan`에, 지금 단계의 이름은 `now`에 둔다(`sessions/progress-notes.ts`) |
| `session_repository_attachments` | `sessions` | Kiel |
| `session_repository_commands` | `sessions` | Kiel |
| `session_repository_pins` | `sessions` | Kiel |
| `session_signal_windows` | `sessions` | Kiel. 세션마다 한 행. 지금 10분 창에서 막히거나 가려진 것의 수(`sessions/signal-windows.ts`) |
| `session_stops` | `sessions` | Kiel |
| `session_title_requests` | `sessions` | Kiel |
| `sessions` | `sessions` | Kiel |
| `settings_generation` | `sessions` | Kiel |
| `storage_usage` | `sessions` | Kiel. trigger가 쓴다(turn 접수의 저장 한도) |
| `told_errors` | `sessions` | Kiel. Werft가 막은 것을 에이전트에게 말한 그대로 담는다(`sessions/told-errors.ts`). 셸 명령의 결과와 `get_status`가 읽는다 |
| `tool_call_audits` | `sessions` | Kiel |
| `tool_call_days` | `sessions` | Kiel |
| `tool_call_outcomes` | `sessions` | Kiel. trigger가 쓴다(세션 데이터 집계) |
| `tool_call_progress` | `sessions` | Kiel |
| `tool_calls` | `sessions` | Kiel |
| `tool_descriptions` | `sessions` | Kiel |
| `turn_continuations` | `sessions` | Kiel |
| `turn_failed_totals` | `sessions` | Kiel. 실패로 끝난 턴을 오류 코드별로 더한 수. 코드가 없는 턴은 `none`이다. `turn_settled_totals`와 같은 trigger가 함께 올린다 |
| `turn_settled_totals` | `sessions` | Kiel. 끝난 턴을 상태·길이 칸별로 더한 수. `turns`의 trigger가 그 턴을 쓰는 transaction에서 올리고, metrics 역할이 scrape 때 읽는다 |
| `turns` | `sessions` | Kiel |
| `unassigned_sessions` | `sessions` | Kiel |
| `worker_credentials` | `sessions` | Kiel |
| `worker_image_packages` | `sessions` | Kiel. worker 이미지가 claim 때 digest로 알린 패키지 목록. digest마다 처음 받은 한 행만 둔다(`sessions/image-packages.ts`) |
| `worker_image_refusals` | `sessions` | Kiel |
| `worker_launches` | `sessions` | Kiel |
| `worker_startup_totals` | `sessions` | Kiel. 시작 종류마다 한 행(최대 여섯). worker가 엔진의 첫 반응 뒤 `/startup`으로 보낸 단계별 시간을 더하고, metrics 역할이 scrape 때 읽는다(`sessions/worker-startup-totals.ts`) |
| `channel_introductions` | `surface` | Wache. 사람이 에이전트를 채널에 처음 초대했거나 콘솔에서 채널을 골랐을 때의 소개 한 번. 채널마다 하나이고 모델을 부르기 전에 쓴다. 글 본문은 두지 않는다 |
| `code_channels` | `surface` | Wache. 사람이 부탁해 Slack 코드 채널로 옮긴 작업. 부탁마다 한 행이고, 행의 id로 Slack에 물어 채널이 둘 생기지 않는다. 연 채널의 id와 어디까지 했는지만 두고, 글 본문은 두지 않는다 |
| `conversation_judgments` | `surface` | Wache |
| `deleted_sources` | `surface` | Wache |
| `edited_sources` | `surface` | Wache |
| `session_links` | `surface` | Wache |
| `slack_app_cleanups` | `surface` | Wache. Werft에서 닫았지만 Slack에 아직 남은 앱. 앱 id와 다음에 시도할 때만 두고, Slack에서 없어지면 지운다 |
| `slack_account_states` | `surface` | Wache. 연결된 Slack 계정이 비활성화되었다고 Slack이 마지막으로 말했는지와 그 말을 들은 때. 같은 말을 다시 들어도 때를 고친다. id와 여부만 두고, 연결이나 설치가 없어져도 남긴다. `surface/slack-account-states.ts`가 쓴다 |
| `slack_app_questions` | `surface` | Wache. 에이전트의 Slack 앱이 1:1을 처음 여는 사람에게 보여 주는 추천 질문. 앱마다 한 행이고, 공개된 소개 글로만 만든다. 어느 소개 글로 만들었고 Slack에 어디까지 보냈는지를 해시로 둔다 |
| `slack_apps` | `surface` | Wache |
| `slack_channel_kind_checks` | `surface` | Wache. 정기 채널 종류 확인이 채널마다 마지막으로 본 시각. 가장 오래 안 본 채널부터 돌게 한다 |
| `slack_channel_lifecycle` | `surface` | Wache. Slack 채널 연결의 상태 |
| `slack_channel_member_cache` | `surface` | Wache |
| `session_file_origins` | `surface` | Wache. 복제한 세션과 일을 넘겨받은 세션의 파일이 어느 Slack 글에서 왔는지. 원래 세션의 내용을 지우기 전에 받은 세션 쪽에 적고, 그 뒤로는 더하기만 한다. 부탁한 글에 붙은 파일은 받을 때, 이미 받아 둔 것은 그 글의 턴을 맡기기 전에 그 세션에 적는다. 끝내 읽지 못한 것은 해시 대신 읽지 못했다고 적는다. 글의 자리, 파일의 차례(숫자), 붙은 파일의 Slack id와 내용의 해시만 두고, 글과 파일 이름과 사람은 두지 않는다. 그 세션을 비울 때 지운다 |
| `session_own_work` | `surface` | Wache. 여러 사람이 보는 세션에서 부탁한 사람이 자기 계정으로 하는 비공개 작업이 어느 세션인지. 세션과 사람마다 하나이고, 나누지 않는다 |
| `session_posts` | `surface` | Wache. 그 비공개 작업의 답 가운데 부탁한 사람이 올린 글. 올라간 세션과 부탁한 턴, 누구의 어느 서비스 계정을 썼는지를 둔다. 올라간 세션을 비울 때 지운다 |
| `session_opened_files` | `surface` | Wache. 부탁받아 연, 같은 스레드의 앞선 글에 붙은 파일. 파일의 Slack id, 글의 자리와 이름을 둔다. 글이나 파일이 Slack에서 지워지면 지우고, 앱을 지운 뒤의 정리에서 이름을 비운다 |
| `session_sent_files` | `surface` | Wache. 에이전트가 답 아래에 올리려고 고른 파일과 어디까지 갔는지. 올리지 않았으면 까닭도 둔다. 확인에서 무엇을 찾았는지는 두지 않는다. 긴급 정지가 오면 `stopped_at`을 적고 그 뒤로 올리지 않는다. 앱을 지운 뒤의 정리에서 지운다 |
| `session_unread_files` | `surface` | Wache. 세션의 글에 붙은 파일 가운데 작업이 읽지 못한 것. 파일의 Slack id와 까닭만 두고, 이름은 글의 행(`slack_post_authors.files`)에서 읽는다. 나중에 읽으면 지운다 |
| `slack_config_tokens` | `surface` | Wache |
| `slack_emoji_asks` | `surface` | Wache. 사람이 글에 붙인 이모지로 부탁한 일. 글과 이모지마다 한 행이라 여러 사람이 붙이거나 이벤트가 여러 번 와도 일은 하나다. 글 본문은 두지 않는다 |
| `slack_held_files` | `surface` | Wache. 턴의 입력이 된 글에 붙었지만 세션이 읽지 않는 파일의 Slack id, 이름, 까닭. 옛 image가 읽지 않게 `slack_post_authors.files`와 따로 두고, 글의 행과 함께 지워진다 |
| `slack_inbound_events` | `surface` | Wache |
| `slack_install_states` | `surface` | Wache |
| `slack_installations` | `surface` | Wache |
| `slack_finish_tells` | `surface` | Wache. 부탁한 글에 🔔를 붙여 끝나면 알려 달라고 한 사람. 글의 자리와 Slack id만 둔다. DM을 보낼 줄을 만들었거나, 알릴 결과 없이 끝났거나, 세션이 스레드를 떠났으면 지운다 |
| `slack_member_check_failures` | `surface` | Wache. 앱이 어느 채널의 멤버도 읽지 못하는 까닭과 다시 확인할 때. 설치마다 하나이고, Slack이 답하면 지운다 |
| `slack_member_notices` | `surface` | Wache. 워크스페이스의 기본 Slack 앱이 멤버에게 보내는 알림 DM. 일 × 알림 종류 × 사람마다 하나이고, 같은 일을 두 번 알리지 않게 지우지 않는다. 글에 넣을 이름은 끝나면 비운다. 대화 삭제 예약 알림은 취소되거나 삭제되면 그 결과로 고치고, 숨기기 부탁은 정해지면 결과로 고치도록, 그때까지 보낸 DM의 채널을 적어 둔다. 악성 패키지 알림은 비밀 값을 교체하라는 기록이라, 오너가 조치를 마쳐도 고치지 않고 남긴다 |
| `slack_outbox` | `surface` | Wache |
| `slack_outbox_rate_blocks` | `surface` | Wache |
| `slack_people_kinds` | `surface` | Wache. 설치의 Slack 사람마다 종류(member, guest, external)와 들은 때. id와 종류만 둔다. 설치를 폐기하면 지우고, 연결된 계정의 guest 줄만 남긴다 |
| `slack_people_reads` | `surface` | Wache. 설치의 사람 목록을 끝까지 읽은 읽기가 시작된 때 |
| `slack_post_authors` | `surface` | Wache. Werft가 읽은 Slack 글마다 글쓴이의 종류와 id. 사람 이름과 본문은 두지 않는다. 턴의 입력이 된 글이면 붙어 있던 파일의 Slack id와 파일 이름도 둔다(`files`). 글을 읽을 때 근거와 같은 트랜잭션에서 쓰고, 글을 가리키는 것이 없으면 지운다 |
| `slack_post_removals` | `surface` | Wache. 비워진 세션의 안내 가운데 Slack에서 지우거나 고칠 글. 글의 자리와 대신 넣을 정해진 문구만 두고 내용과 세션은 적지 않는다. 지웠거나 고쳤거나 글이나 앱이 이미 없으면 지우고, 30일 동안 지우지 못해도 지운다 |
| `slack_request_marks` | `surface` | Wache. 부탁한 글에 붙인 상태 이모지 하나. 지금 보이는 것과 Slack에 남아 있을 수 있는 것(`placed`)을 둔다. 일이 끝나 더 바뀌지 않으면 `settled_at`을 적고 다시 보지 않는다. 세션이 스레드를 떠나면 그것도 다시 보아 이모지를 뗀다 |
| `slack_settings` | `surface` | Wache |
| `slack_uninstall_purges` | `surface` | Wache. 앱을 지운 설치의 Slack 유래 내용 삭제 예약이자 무엇을 언제 지웠는지의 기록. 지우지 않는다 |
| `slack_thread_status` | `surface` | Wache |
| `surface_bindings` | `surface` | Wache |
| `system_notices` | `surface` | Wache. 수신함의 "알림" 탭에 보이는 알림. 일 × 알림 종류 × 사람마다 하나이고, Slack으로 보냈는지와 상관없이 적는다. 사람과 그 메일 주소, 에이전트, 세션은 ID만 두고 이름과 주소는 열 때 찾는다. API 키와 로그인 서비스와 패키지의 이름, 요청한 바깥 주소, 거절하며 적은 사유는 그대로 둔다. ID를 모르고 이름이나 주소만 아는 사람은 그것을 둔다. 90일 뒤에 지우되, 할 일이 남은 알림은 끝날 때까지 둔다 |
| `task_thread_mirrors` | `surface` | Wache |
| `thread_personal_sessions` | `surface` | Wache. Slack 스레드에서 부탁해 본인만 쓰는 개인 세션과 그 스레드의 이음. 스레드 × 사람마다 하나. 세션 link는 두지 않는다. 세션이 지워지면 같이 지워진다 |
| `agent_usage_targets` | `usage` | 걸침 |
| `provider_usage_totals` | `usage` | 걸침. trigger가 쓴다(세션 데이터 집계) |
| `session_model_usage` | `usage` | 걸침. trigger가 쓴다(사용량 집계) |
| `session_pre_metering_cost` | `usage` | 걸침. trigger가 쓴다(사용량 집계) |
| `inbound_events` | `inbound` | Wache. 바깥에서 에이전트로 온 일(GitHub를 읽어 본 것, 기다리기에 닿은 Slack 스레드 답장)과 그 결말 한 줄. 글은 담지 않는다. 지우지 않고, 결말 칸만 한 번 고친다. 세션 정리에서 남긴다 |
| `monitoring_connections` | `monitoring` | 걸침. 서버와 실행 엔진의 로그·메트릭·트레이스를 보낼 곳. 보내는 것마다 한 줄이고 지우지 않는다. 연결을 해제하면 대상만 비워, 환경 변수의 수집기를 다시 옮겨 오지 않는다. 자격 증명은 `secret_values`에 둔다 |
| `monitoring_metric_turns` | `monitoring` | 걸침. 메트릭을 보낼 차례와 마지막으로 보낸 누적값. 다른 api가 이어받아도 두 번 세지 않게 한다 |
| `monitoring_signal_states` | `monitoring` | 걸침. 항목마다 마지막으로 보낸 때와 실패의 까닭. 받는 쪽이 준 글은 두지 않는다 |
| `telemetry_sender_tokens` | `monitoring` | 걸침. slack·scheduler·reconciler가 api의 수신 포트에만 쓰는 짧은 토큰의 해시 |
| `agent_waits` | `waits` | Wache. 에이전트가 "이 일이 생기면 이어서 할게요"를 건 한 줄. 걸 때부터 끝날 때까지 한 줄이고, 깨어나 다시 걸어도 같은 줄이다. 자리(세션 또는 대화 스레드. 둘 다 마지막으로 건 턴을 함께 적는다)와 대상(PR 체크·리뷰·병합, Slack 스레드 답장)이 같은 열린 줄은 하나이고 다시 걸면 바뀐다. 메모는 열려 있는 동안만 남는다. 세션 정리에서 남긴다 |
| `agent_handoffs` | `handoffs` | Lotse. 에이전트가 다른 에이전트에게 맡긴 일 하나에 한 줄. 맡긴 턴(세션이나 대화)과 `send_key`가 같으면 한 줄이라 턴이 다시 돌아도 한 번만 맡긴다. 대화의 id에는 FK를 두지 않는다(Wache의 표). 처음 부탁한 사람과 그 사람이 들어온 길(`requester_auth`)을 함께 적어, 움직일 때마다 그 사람을 다시 판정한다. 세션 정리에서 남기고 제목만 비운다 |
| `handoff_messages` | `handoffs` | Lotse. 두 에이전트가 주고받은 글. `written_key`가 같으면 한 줄이다. 온 Slack 글이 지워지거나 세션이 정리되면 글을 비운다 |
| `handoff_wakes` | `handoffs` | Lotse. 돌아온 답이 깨운 대화 턴 하나에 한 줄. 무엇을 알렸는지와 몇 번째 시도인지를 적어, 턴이 결정 없이 끝나면 같은 답을 다음 턴에 다시 알린다. 턴의 id에는 FK를 두지 않는다(Wache의 표). 글은 담지 않고, 맡긴 일의 줄이 지워지면 함께 지워진다 |
| `handoff_lines` | `handoffs` | Lotse. 맡긴 턴 하나의 Slack 줄에 한 줄. 몇 번째로 고친 줄인지, 내용이 Slack에 있을 수 있는 맡은 세션이 무엇인지, 언제 다시 볼지를 적는다. 글은 담지 않는다. 세션 정리에서 남긴다 |
<!-- table-owners:end -->
