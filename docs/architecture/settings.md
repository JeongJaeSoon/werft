# 워크스페이스 설정

설정 하나는 정의 하나입니다. 값의 모양, 기본값, 바꾸는 권한, 효력, 감사 기록 이름, 파일로 옮기는지를 한 자리에 적고, API, 콘솔, 이 문서, 내보내기가 그 정의를 읽습니다. 팀, 에이전트, 사람의 설정과 환경 변수로 정하는 것(인프라와 부팅)은 여기에 들지 않습니다.

## 어디에 있나

| 층 | 자리 | 하는 일 |
| --- | --- | --- |
| contracts | `packages/contracts/src/shared/setting-definition.ts` | 정의의 모양 |
| contracts | `packages/contracts/src/<도메인>/settings.ts` | 그 도메인의 정의. 데이터와 스키마만 둡니다 |
| platform | `packages/platform/src/settings/` | 문서를 만들고 읽는 규칙, 겹침 계산 |
| db | `packages/db/src/<도메인>/setting-section.ts` | 주인 폴더가 자기 표를 읽고 씁니다 |
| control-host | `apps/control-host/src/wiring/settings.ts` | 모든 정의를 한 목록으로 묶습니다 |

목록을 control-host에서 묶는 까닭은 `settings`가 Slack 정의를 import할 수 없기 때문입니다([모듈 지도](modules.md)). 표는 주인 폴더만 씁니다([표 주인](table-owners.md)).

## 새 설정을 더하는 법

1. 값 하나면 `workspaces.settings`나 `installation_config`에 둡니다. 항목이 여럿이면 자기 표에 둡니다. 이 셋 말고 새 방법을 만들지 않고, 환경 변수로 동작을 바꾸는 설정도 만들지 않습니다.
2. 주인 도메인의 `settings.ts`에 정의를 더합니다. `move`는 꼭 적습니다. 파일로 옮기는 것이 기본이고, 옮기지 않으면 아래의 까닭을 적습니다.
3. 가져오는 순간 바깥으로 나갈 수 있는 곳이 늘어나는 값이면 `widens`를 적습니다. 다른 목록을 가리키는 값이면 `refs`를 적습니다.
4. 콘솔에 보일 이름과 설명을 세 언어로 더합니다.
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

| id | 저장 | 바꾸는 권한 | 효력 | 감사 기록 | 파일로 옮김 |
| --- | --- | --- | --- | --- | --- |
| `connections` | `provider_connections` | `installation.settings.manage` | `now` | `import_connection` | ○ (`key`) |
| `mcp_servers` | `workspace_mcp_servers` | `workspace.manage` | `next_session` | `create_workspace_mcp_server` | ○ (`sign_in`) |
| `api_connections` | `api_connections` | `api_connection.manage` | `next_session` | `create_api_connection` | ○ (`key`) |
| `egress` | `egress_bundles` | `workspace.manage` | `next_call` | `allow_egress_destination` | ○ |
| `masking_rules` | `masking_rules` | `workspace.manage` | `next_turn` | `create_masking_rule` | ○ |
| `skills` | `extension_bundles` | `workspace.manage` | `next_session` | `register_extension` | × `has_files` |
| `skill_repositories` | `skill_repositories` | `workspace.manage` | `next_session` | `register_skill_repository` | × `has_files`, `this_installation` |
| `achievement_categories` | `achievement_categories` | `achievement_rule.manage` | `next_run` | `create_achievement_category` | × `people_agents` |
| `achievement_types` | `achievement_types` | `achievement_rule.manage` | `next_run` | `create_achievement_type` | × `people_agents` |
| `achievement_rules` | `achievement_rules` | `achievement_rule.manage` | `next_run` | `create_achievement_rule` | × `people_agents` |
| `egress_certificates` | `egress_cas` | `installation.settings.manage` | `now` | `rotate_egress_ca` | × `secret` |
| `repositories` | `catalog_repositories` | `workspace.manage` | `now` | `import_repository` | ○ (`private_key`) |
| `repository_github_apps` | `catalog_repository_github_apps` | `workspace.manage` | `next_call` | `set_repository_github_app` | × `this_installation` |
| `github_apps` | `github_apps` | `workspace.manage` | `next_call` | `set_github_app` | × `this_installation`, `secret` |
| `login_providers` | `login_providers` | `login_method.manage` | `now` | `create_login_provider` | × `this_installation` |
| `slack_apps` | `slack_apps` | `workspace.manage` | `now` | `set_slack_secret` | × `this_installation`, `secret` |
| `slack_config_tokens` | `slack_config_tokens` | `workspace.manage` | `now` | `set_slack_secret` | × `secret` |
| `web_search` | `workspaces.settings` | `workspace.manage` | `next_session` | `set_web_search` | ○ |
| `web_search_domains` | `workspaces.settings` | `workspace.manage` | `next_session` | `set_web_search` | ○ |
| `public_web_read` | `workspaces.settings` | `workspace.manage` | `now` | `set_public_web_read` | ○ |
| `new_agent_packages` | `workspaces.settings` | `workspace.manage` | `now` | `set_new_agent_packages` | ○ |
| `web_fetch_preflight` | `workspaces.settings` | `workspace.manage` | `next_session` | `set_web_fetch_preflight` | ○ |
| `personal_mcp_review_all` | `workspaces.settings` | `workspace.manage` | `next_call` | `set_personal_mcp_review_all` | ○ |
| `channel_history_days` | `workspaces.settings` | `workspace.manage` | `next_call` | `set_channel_reading` | ○ |
| `channel_history_posts` | `workspaces.settings` | `workspace.manage` | `next_call` | `set_channel_reading` | ○ |
| `channel_search` | `workspaces.settings` | `workspace.manage` | `next_call` | `set_channel_reading` | ○ |
| `shared_channel_calls` | `workspaces.settings` | `workspace.manage` | `next_call` | `set_shared_channels` | ○ |
| `shared_channel_tools` | `workspaces.settings` | `workspace.manage` | `next_call` | `set_shared_channels` | ○ |
| `shared_channel_files` | `workspaces.settings` | `workspace.manage` | `next_call` | `set_shared_channels` | ○ |
| `github_setup_skipped` | `workspaces.settings` | `workspace.manage` | `now` | `set_github_setup_skipped` | × `state` |
| `audit_retention_days` | `workspaces.settings` | `audit_retention.manage` | `now` | `set_audit_retention` | ○ |
| `audit_slack_text_hidden` | `workspaces.settings` | `audit_slack_text.manage` | `now` | `set_audit_slack_text` | ○ |
| `achievement_judge` | `workspaces.settings` | `achievement_rule.manage` | `next_run` | `set_achievement_judge` | ○ |
| `kill_switch` | `workspaces.settings` | `workspace.emergency_stop` | `now` | `emergency_stop_workspace` | × `state` |
| `slack_guest_enabled` | `workspaces.settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `dispatch_model` | `workspaces.settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `daily_cost_limit_usd` | `workspaces.settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `idle_pause_minutes` | `workspaces.settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `workspace_name` | `workspaces` | `workspace.manage` | `now` | `rename_workspace` | × `this_installation` |
| `permission_policy` | `workspace_permission_policies` | `member.manage` | `now` | `set_workspace_permissions` | × `people_agents` |
| `memory_ceiling` | `memory_workspace_settings` | `workspace.manage` | `next_turn` | `set_memory_ceiling` | ○ |
| `github_ceiling` | `github_workspace_settings` | `workspace.manage` | `next_call` | `set_github_ceiling` | ○ |
| `github_repository_ceiling` | `github_workspace_settings` | `workspace.manage` | `next_call` | `set_github_ceiling` | ○ |
| `github_packages_allowlist` | `github_packages_settings` | `workspace.manage` | `next_call` | `set_github_packages_allowlist` | ○ |
| `github_packages_token` | `github_packages_settings` | `workspace.manage` | `next_call` | `set_github_packages_token` | × `secret` |
| `github_oauth_client_secret` | `github_workspace_settings` | `workspace.manage` | `now` | `set_github_app` | × `secret` |
| `github_user_link_app` | `github_workspace_settings` | `workspace.manage` | `now` | `set_github_app` | × `this_installation` |
| `github_pull_request` | `github_workspace_settings` | `workspace.manage` | `now` | 없음 | × `retired` |
| `github_webhook_address` | `github_webhook_settings` | `installation.settings.manage` | `now` | `update_github_webhook_settings` | × `this_installation` |
| `web_session_max_days` | `login_settings` | `installation.settings.manage` | `next_call` | `set_credential_lifetimes` | ○ |
| `personal_key_max_days` | `login_settings` | `installation.settings.manage` | `next_call` | `set_credential_lifetimes` | ○ |
| `agent_key_max_days` | `login_settings` | `installation.settings.manage` | `next_call` | `set_credential_lifetimes` | ○ |
| `operator_key_max_days` | `login_settings` | `installation.settings.manage` | `next_call` | `set_credential_lifetimes` | ○ |
| `org_admin_key_max_days` | `login_settings` | `installation.settings.manage` | `next_call` | `set_credential_lifetimes` | ○ |
| `password_login` | `login_settings` | `login_method.manage` | `now` | `set_password_login` | × `this_installation` |
| `emergency_admin` | `login_settings` | `login_method.manage` | `now` | `set_emergency_admin` | × `people_agents` |
| `slack_events_address` | `slack_settings` | `installation.settings.manage` | `now` | `update_slack_settings` | × `this_installation` |
| `pending_request_ttl_sec` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `storage_limit_bytes` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `session_cost_limit_usd` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `session_token_limit` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `workspace_enforce` | `installation_config` | `installation.settings.manage` | `next_turn` | `update_installation_config` | ○ |
| `max_turn_seconds` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | × `retired` |
| `provider_max_retries` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `worker_idle_sec` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `session_archive_after_days` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `session_archive_dry_run` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `audit_export_enabled` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `checkpoint_gc_dry_run` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `reconciler_dry_run` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `session_cleanup_after_days` | `installation_config` | `session_cleanup.manage` | `next_run` | `update_installation_config` | ○ |
| `workspace_stopped_ttl_sec` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `workspace_paused_ttl_sec` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `workspace_detached_ttl_sec` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `workspace_gc_min_age_sec` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `checkpoint_workspace_limit_bytes` | `installation_config` | `installation.settings.manage` | `next_session` | `update_installation_config` | ○ |
| `pending_request_park_after_sec` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `parked_request_ttl_sec` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `slack_events_global_per_minute` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `slack_events_agent_per_minute` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `slack_events_bot_per_minute` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `slack_close_links` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `turn_stall_after_sec` | `installation_config` | `installation.settings.manage` | `next_turn` | `update_installation_config` | ○ |
| `queue_owner_share_percent` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `queue_slot_hold_sec` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `warm_seats` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `queue_long_turn_sec` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `queue_long_session_sec` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | × `retired` |
| `turn_yield_enabled` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `turn_yield_after_sec` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | × `retired` |
| `conversation_cells` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | × `retired` |
| `task_proposal_open_sec` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `task_proposals_closed_per_pass` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `packages_redirect_hosts` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `event_replay_batch_bytes` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `trace_content_mode` | `installation_config` | `installation.settings.manage` | `next_turn` | `update_installation_config` | × `retired` |
| `trace_content_bytes` | `installation_config` | `installation.settings.manage` | `next_turn` | `update_installation_config` | × `retired` |
| `trace_ingest_request_bytes` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `trace_ingest_bytes_per_minute` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `trace_bytes_per_trace` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | × `retired` |
| `slack_input_hold_sec` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `slack_task_reply_wait_sec` | `installation_config` | `installation.settings.manage` | `now` | `update_installation_config` | ○ |
| `packages_min_release_age_days` | `installation_config` | `installation.settings.manage` | `next_call` | `update_installation_config` | ○ |
| `budget_time_zone` | `installation_config` | `installation.settings.manage` | `next_month` | `update_installation_config` | ○ |
| `slack_channel_kind_check_utc_minute` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |
| `slack_channel_kind_check_interval_hours` | `installation_config` | `installation.settings.manage` | `next_run` | `update_installation_config` | ○ |

<!-- settings:end -->
