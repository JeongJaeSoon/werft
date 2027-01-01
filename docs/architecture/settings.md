# 워크스페이스 설정

설정 하나는 정의 하나입니다. 값의 종류와 범위와 단위, 처음 값, 바꾸는 권한, 효력, 감사 기록 이름, 파일로 옮기는지를 한 자리에 적고, API, 콘솔, 이 문서, 내보내기가 그 정의를 읽습니다. 팀, 에이전트, 사람의 설정과 환경 변수로 정하는 것(인프라와 부팅)은 여기에 들지 않습니다.

## 어디에 있나

| 층 | 자리 | 하는 일 |
| --- | --- | --- |
| contracts | `packages/contracts/src/shared/setting-value.ts` | 설정마다 값의 종류, 범위, 단위. 서버의 검사, 콘솔의 입력칸, 이 문서의 표가 모두 여기서 읽습니다. 브라우저에도 가므로 아무것도 import하지 않습니다 |
| contracts | `packages/contracts/src/shared/setting-definition.ts` | 정의의 모양 |
| contracts | `packages/contracts/src/<도메인>/settings.ts` | 그 도메인의 정의. 데이터와 스키마만 둡니다 |
| platform | `packages/platform/src/settings/` | 문서를 만들고 읽는 규칙, 겹침 계산 |
| db | `packages/db/src/<도메인>/setting-section.ts` | 주인 폴더가 자기 표를 읽고 씁니다 |
| control-host | `apps/control-host/src/wiring/settings.ts` | 모든 정의를 한 목록으로 묶습니다 |
| web | `apps/web/src/menu/setting-places.ts` | 설정마다 보이는 화면, 구역, 차례. 화면에 없으면 그 까닭. 옛 이름도 여기에 둡니다 |
| web | `apps/web/src/i18n/setting-rows.ts` | 설정마다 줄의 이름과 설명, 세 언어 |
| ui | `packages/ui/src/patterns/setting-row.tsx`, `setting-input.tsx` | 설정 줄의 모양과, 종류마다의 입력칸과 폭 |

목록을 control-host에서 묶는 까닭은 `settings`가 Slack 정의를 import할 수 없기 때문입니다([모듈 지도](modules.md)). 표는 주인 폴더만 씁니다([표 주인](table-owners.md)).

## 새 설정을 더하는 법

1. 값 하나면 `workspaces.settings`나 `installation_config`에 둡니다. 항목이 여럿이면 자기 표에 둡니다. 이 셋 말고 새 방법을 만들지 않고, 환경 변수로 동작을 바꾸는 설정도 만들지 않습니다.
2. `setting-value.ts`에 값의 종류와 범위를 적습니다. 입력칸과 그 폭은 종류가 정하므로 화면에 따로 적지 않습니다. 그다음 주인 도메인의 `settings.ts`에 정의를 더합니다. `move`는 꼭 적습니다. 파일로 옮기는 것이 기본이고, 옮기지 않으면 아래의 까닭을 적습니다.
3. 가져오는 순간 바깥으로 나갈 수 있는 곳이 늘어나는 값이면 `widens`를 적습니다. 다른 목록을 가리키는 값이면 `refs`를 적습니다.
4. `setting-places.ts`에 보일 화면과 구역을 적습니다. 화면에 두지 않으면 `OFF_SCREEN`에 까닭을 적습니다. 콘솔에 보일 이름과 설명(`setting.<id>.*`)은 세 언어로 더합니다. 줄의 주소는 설정의 id입니다(`<화면>#<id>`).
5. 아래 목록을 다시 만듭니다: `UPDATE_SETTINGS_DOC=1 bun test apps/control-host/src/wiring/settings.test.ts`

정의가 없는 칸, 감사 기록이나 `move`가 없는 정의, 어긋난 목록은 같은 시험이 잡습니다.

| 옮기지 않는 까닭 | 뜻 |
| --- | --- |
| `secret` | 키, 토큰, 로그인 정보, 개인 키 |
| `this_installation` | 이 설치의 주소나 이 설치에 등록한 앱을 가리킴 |
| `people_agents` | 사람, 팀, 에이전트를 가리킴 |
| `state` | 설정이 아니라 지금 상태 |
| `has_files` | 값 말고 파일이 따로 있음 |
| `retired` | 읽는 곳이 없거나 지금 쓸 수 없음. 정의에 티켓을 함께 적음 |

## 설정 목록

정의에서 만든 표입니다. 손으로 고치지 않습니다. "파일로 옮김" 칸의 괄호는 가져온 뒤 사람이 할 일입니다.

<!-- settings:start -->

| id | 종류 | 범위와 단위 | 저장 | 바꾸는 권한 | 효력 | 감사 기록 | 파일로 옮김 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `connections` | 목록 |  | `provider_connections` | `installation.settings.manage` | `now` | `import_connection` | ○ (`key`) |
| `mcp_servers` | 목록 |  | `workspace_mcp_servers` | `workspace.manage` | `next_session` | `create_workspace_mcp_server` | ○ (`sign_in`) |
| `api_connections` | 목록 |  | `api_connections` | `api_connection.manage` | `next_session` | `create_api_connection` | ○ (`key`) |
| `egress` | 목록 |  | `egress_bundles` | `workspace.manage` | `next_call` | `allow_egress_destination` | ○ |
| `skills` | 목록 |  | `extension_bundles` | `workspace.manage` | `next_session` | `register_extension` | × `has_files` |
| `skill_repositories` | 목록 |  | `skill_repositories` | `workspace.manage` | `next_session` | `register_skill_repository` | × `has_files`, `this_installation` |
| `achievement_categories` | 목록 |  | `achievement_categories` | `achievement_rule.manage` | `next_run` | `create_achievement_category` | × `people_agents` |
| `achievement_types` | 목록 |  | `achievement_types` | `achievement_rule.manage` | `next_run` | `create_achievement_type` | × `people_agents` |
| `achievement_rules` | 목록 |  | `achievement_rules` | `achievement_rule.manage` | `next_run` | `create_achievement_rule` | × `people_agents` |
| `egress_certificates` | 목록 |  | `egress_cas` | `installation.settings.manage` | `now` | `rotate_egress_ca` | × `secret` |
| `repositories` | 목록 |  | `catalog_repositories` | `workspace.manage` | `now` | `import_repository` | ○ (`private_key`) |
| `repository_github_apps` | 목록 |  | `catalog_repository_github_apps` | `workspace.manage` | `next_call` | `set_repository_github_app` | × `this_installation` |
| `github_apps` | 목록 |  | `github_apps` | `workspace.manage` | `next_call` | `set_github_app` | × `this_installation`, `secret` |
| `login_providers` | 목록 |  | `login_providers` | `login_method.manage` | `now` | `create_login_provider` | × `this_installation` |
| `slack_apps` | 목록 |  | `slack_apps` | `workspace.manage` | `now` | `set_slack_secret` | × `this_installation`, `secret` |
| `slack_config_tokens` | 목록 |  | `slack_config_tokens` | `workspace.manage` | `now` | `set_slack_secret` | × `secret` |
| `web_search` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `next_session` | `set_web_search` | ○ |
| `web_search_domains` | 여러 줄 | 100줄까지 | `workspaces.settings` | `workspace.manage` | `next_session` | `set_web_search` | ○ |
| `public_web_read` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `now` | `set_public_web_read` | ○ |
| `new_agent_packages` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `now` | `set_new_agent_packages` | ○ |
| `web_fetch_preflight` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `next_session` | `set_web_fetch_preflight` | ○ |
| `channel_history_days` | 숫자 | 1 day ~ 90 day | `workspaces.settings` | `workspace.manage` | `next_call` | `set_channel_reading` | ○ |
| `channel_history_posts` | 숫자 | 1 post ~ 100 post | `workspaces.settings` | `workspace.manage` | `next_call` | `set_channel_reading` | ○ |
| `channel_search` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `next_call` | `set_channel_reading` | ○ |
| `shared_channel_calls` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `next_call` | `set_shared_channels` | ○ |
| `shared_channel_tools` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `next_call` | `set_shared_channels` | ○ |
| `shared_channel_files` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `next_call` | `set_shared_channels` | ○ |
| `github_setup_skipped` | 지금 상태 |  | `workspaces.settings` | `workspace.manage` | `now` | `set_github_setup_skipped` | × `state` |
| `audit_retention_days` | 숫자 | 30 day ~ 3650 day | `workspaces.settings` | `audit_retention.manage` | `now` | `set_audit_retention` | ○ |
| `audit_slack_text_hidden` | 켜고 끄기 |  | `workspaces.settings` | `audit_slack_text.manage` | `now` | `set_audit_slack_text` | ○ |
| `achievement_judge` | 묶음 | `connection_id`: 200자까지<br>`threshold`: 0 ratio ~ 1 ratio<br>`on_evidence`: 켜고 끄기<br>`every_n_turns`: 5 turn ~ 100 turn, 비움<br>`on_idle`: 켜고 끄기<br>`transcript`: `none`, `recent`<br>`daily_budget_usd`: 0 usd부터<br>`max_per_session`: 1 times부터 | `workspaces.settings` | `achievement_rule.manage` | `next_run` | `set_achievement_judge` | ○ |
| `kill_switch` | 지금 상태 |  | `workspaces.settings` | `workspace.emergency_stop` | `now` | `emergency_stop_workspace` | × `state` |
| `slack_guest_enabled` | 켜고 끄기 |  | `workspaces.settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `dispatch_model` | 짧은 글 | 128자까지 | `workspaces.settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `daily_cost_limit_usd` | 숫자 | 0 usd부터, 비움 | `workspaces.settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `idle_pause_minutes` | 숫자 | 1 min부터 | `workspaces.settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `workspace_name` | 짧은 글 | 120자까지 | `workspaces` | `workspace.manage` | `now` | `rename_workspace` | × `this_installation` |
| `permission_policy` | 자기 화면 |  | `workspace_permission_policies` | `member.manage` | `now` | `set_workspace_permissions` | × `people_agents` |
| `memory_ceiling` | 하나 고르기 | `off`, `read_only`, `read_write` | `memory_workspace_settings` | `workspace.manage` | `next_turn` | `set_memory_ceiling` | ○ |
| `github_ceiling` | 묶음 |  | `github_workspace_settings` | `workspace.manage` | `next_call` | `set_github_ceiling` | ○ |
| `github_repository_ceiling` | 자기 화면 |  | `github_workspace_settings` | `workspace.manage` | `next_call` | `set_github_ceiling` | ○ |
| `github_packages_allowlist` | 여러 줄 | 200줄까지 | `github_packages_settings` | `workspace.manage` | `next_call` | `set_github_packages_allowlist` | ○ |
| `github_packages_token` | 비밀 값 |  | `github_packages_settings` | `workspace.manage` | `next_call` | `set_github_packages_token` | × `secret` |
| `github_oauth_client_secret` | 비밀 값 |  | `github_workspace_settings` | `workspace.manage` | `now` | `set_github_app` | × `secret` |
| `github_user_link_app` | 자기 화면 |  | `github_workspace_settings` | `workspace.manage` | `now` | `set_github_app` | × `this_installation` |
| `github_webhook_address` | 주소 |  | `github_webhook_settings` | `installation.settings.manage` | `now` | `update_github_webhook_settings` | × `this_installation` |
| `web_session_max_days` | 숫자 | 1 day ~ 365 day, 비움 | `login_settings` | `installation.settings.manage` | `next_call` | `set_credential_lifetimes` | ○ |
| `personal_key_max_days` | 숫자 | 1 day ~ 365 day, 비움 | `login_settings` | `installation.settings.manage` | `next_call` | `set_credential_lifetimes` | ○ |
| `agent_key_max_days` | 숫자 | 1 day ~ 365 day, 비움 | `login_settings` | `installation.settings.manage` | `next_call` | `set_credential_lifetimes` | ○ |
| `password_login` | 지금 상태 |  | `login_settings` | `login_method.manage` | `now` | `set_password_login` | × `this_installation` |
| `slack_events_address` | 주소 |  | `slack_settings` | `installation.settings.manage` | `now` | `update_slack_settings` | × `this_installation` |
| `pending_request_ttl_sec` | 숫자 | 1 sec ~ 7 day | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `storage_limit_bytes` | 숫자 | 1 byte ~ 한도 없음 | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `session_cost_limit_usd` | 숫자 | 0 usd 초과 ~ 1000000 usd | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `session_token_limit` | 숫자 | 1 token ~ 한도 없음, 0 | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `session_title_by_model` | 켜고 끄기 |  | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `workspace_enforce` | 하나 고르기 | `warn`, `fail`, `off` | `installation_config` | `installation.settings.manage` | `next_turn` | `update_installation_config` | ○ |
| `provider_max_retries` | 숫자 | 0 times ~ 10 times | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `worker_idle_sec` | 숫자 | 1 min ~ 2 hour | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `session_archiving` | 묶음 | `mode`: `off`, `count`, `move`<br>`after_days`: 30 day ~ 3650 day | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `audit_export_enabled` | 켜고 끄기 |  | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `checkpoint_gc_dry_run` | 켜고 끄기 |  | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `reconciler_dry_run` | 켜고 끄기 |  | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `session_cleanup_after_days` | 숫자 | 30 day ~ 3650 day, 0 | `installation_config` | `session_cleanup.manage` | `next_run` | `update_installation_config` | ○ |
| `workspace_stopped_ttl_sec` | 숫자 | 0 day ~ 3650 day | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `workspace_paused_ttl_sec` | 숫자 | 0 day ~ 3650 day | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `workspace_detached_ttl_sec` | 숫자 | 0 day ~ 3650 day | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `checkpoint_workspace_limit_bytes` | 숫자 | 256 mb ~ 1024 gb | `installation_config` | `installation.settings.manage` | `next_session` | `update_installation_config` | ○ |
| `pending_request_park_after_sec` | 숫자 | 1 sec ~ 7 day | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `parked_request_ttl_sec` | 숫자 | 1 sec ~ 7 day | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `slack_events_global_per_minute` | 숫자 | 1 perMinute ~ 100000 perMinute | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `slack_events_agent_per_minute` | 숫자 | 1 perMinute ~ 100000 perMinute | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `slack_events_bot_per_minute` | 숫자 | 1 perMinute ~ 100000 perMinute | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `slack_close_links` | 켜고 끄기 |  | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `turn_stall_after_sec` | 숫자 | 1 min ~ 7 day | `installation_config` | `installation.settings.manage` | `next_turn` | `update_installation_config` | ○ |
| `queue_owner_share_percent` | 숫자 | 1 percent ~ 100 percent | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `warm_seats` | 숫자 | 0 seat ~ 100 seat | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `turn_yield_enabled` | 켜고 끄기 |  | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `task_proposal_open_sec` | 숫자 | 1 min ~ 30 day | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `task_proposals_closed_per_pass` | 숫자 | 1 item ~ 10000 item | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `packages_redirect_hosts` | 여러 줄 | 256줄까지 | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `packages_min_release_age_days` | 숫자 | 0 day ~ 3650 day | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `budget_time_zone` | 시간대 |  | `installation_config` | `installation.settings.manage` | `next_month` | `update_installation_config` | ○ |
| `slack_channel_kind_check_interval_hours` | 숫자 | 1 hour ~ 168 hour | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |

<!-- settings:end -->
