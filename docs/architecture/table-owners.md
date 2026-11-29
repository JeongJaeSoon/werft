# 표 주인

`packages/db/src/schema.ts`의 표마다 주인 폴더를 하나 적습니다. 주인은 `packages/db/src`의 도메인 폴더이고, 비고 칸의 첫 낱말은 그 폴더가 속한 모듈입니다([모듈 지도](modules.md)).

- 표에 쓰는 것(insert, update, delete, `FOR UPDATE`·`FOR NO KEY UPDATE` 잠금)은 주인 폴더만 합니다.
- 주인이 아닌 폴더가 표를 읽어야 하면, 주인 폴더의 `index.ts`가 내는 함수를 부릅니다.
- `tests/module-map.test.ts`의 M5가 이 표를 `schema.ts`와 맞추고, 주인이 아닌 폴더의 쓰기와 읽기를 찾습니다. 지금 있는 것은 `tests/table-owners.baseline.ts`에 적혀 있고, 그 목록은 줄어들기만 합니다. M5가 아직 읽지 못하는 쓰기 2쌍(`turn-sources.ts`가 `turns`·`slack_outbox`를 `sql.raw`로 잠그고 고침)과 읽기 1쌍(`release-card-refs.ts`가 `retired_catalog_mcp`를 읽음)은 같은 파일의 `unseenTouches`에 줄마다 근거 줄 번호와 함께 따로 적고, 판독을 고치는 94S-2679가 그 목록을 지웁니다. baseline은 쓰기 131쌍, 읽기(쓰기 포함) 539쌍입니다.
- 표를 더하는 PR은 같은 PR에서 이 표에 줄을 더합니다.

주인은 지금 그 표에 가장 많이 쓰는 폴더로 정했습니다. 설계가 다른 주인을 정한 표와, 아무 폴더도 쓰지 않는 표(trigger가 쓰거나 이전 기능의 표)는 비고에 그 까닭을 적었습니다.

<!-- table-owners:begin -->
| 표 | 주인 폴더 | 비고 |
| --- | --- | --- |
| `agent_admin_teams` | `access-control` | Musterrolle |
| `agent_admins` | `access-control` | Musterrolle |
| `agent_caller_limits` | `access-control` | Musterrolle |
| `agent_identities` | `access-control` | Musterrolle |
| `agent_usage` | `access-control` | Musterrolle |
| `api_keys` | `access-control` | Musterrolle |
| `auth_attempt_windows` | `access-control` | Musterrolle |
| `authz_decisions` | `access-control` | Musterrolle |
| `bootstrap_token_uses` | `access-control` | Musterrolle. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `credential_bindings` | `access-control` | Musterrolle |
| `env_variable_grants` | `access-control` | Musterrolle |
| `env_variables` | `access-control` | Musterrolle |
| `grants` | `access-control` | Musterrolle. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `invites` | `access-control` | Musterrolle |
| `linked_accounts` | `access-control` | Musterrolle |
| `login_methods` | `access-control` | Musterrolle |
| `login_providers` | `access-control` | Musterrolle |
| `login_settings` | `access-control` | Musterrolle |
| `member_team_members` | `access-control` | Musterrolle |
| `member_teams` | `access-control` | Musterrolle |
| `memberships` | `access-control` | Musterrolle |
| `password_resets` | `access-control` | Musterrolle |
| `session_share_targets` | `access-control` | Musterrolle |
| `setup_links` | `access-control` | Musterrolle |
| `slack_settings` | `access-control` | Musterrolle |
| `users` | `access-control` | Musterrolle |
| `web_sessions` | `access-control` | Musterrolle |
| `workspaces` | `access-control` | Musterrolle |
| `agent_pull_request_settings` | `action` | Kiel |
| `pull_requests` | `action` | Kiel |
| `push_follow_ups` | `action` | Kiel |
| `push_intents` | `action` | Kiel |
| `push_requests` | `action` | Kiel |
| `agent_activation_events` | `agents` | Kollegium |
| `agent_releases` | `agents` | Kollegium |
| `agent_versions` | `agents` | Kollegium |
| `agents` | `agents` | Kollegium |
| `retired_agent_mcp_settings` | `agents` | Kollegium. 이전 기능의 표. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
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
| `conversation_inputs` | `conversations` | Wache |
| `conversation_topics` | `conversations` | Wache |
| `conversation_turn_permits` | `conversations` | Wache |
| `conversation_turns` | `conversations` | Wache |
| `conversations` | `conversations` | Wache |
| `judgment_batches` | `conversations` | Wache |
| `judgment_buffer_overflows` | `conversations` | Wache |
| `judgment_channel_tallies` | `conversations` | Wache |
| `mention_thread_statuses` | `conversations` | Wache |
| `agent_mcp_settings` | `extensions` | Takelage. 이전 기능의 표. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `agent_workspace_mcp_servers` | `extensions` | Takelage |
| `extension_attachments` | `extensions` | Takelage |
| `extension_bundles` | `extensions` | Takelage |
| `mcp_servers` | `extensions` | Takelage. MCP 서버는 확장의 일이다. 지금은 `sessions/installation-settings.ts`가 쓴다 |
| `retired_catalog_mcp` | `extensions` | Takelage. 이전 기능의 표. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `skill_git_sources` | `extensions` | Takelage |
| `skill_repositories` | `extensions` | Takelage |
| `skill_repository_skills` | `extensions` | Takelage |
| `workspace_mcp_connections` | `extensions` | Takelage |
| `workspace_mcp_servers` | `extensions` | Takelage |
| `agent_github_settings` | `github` | 걸침 |
| `catalog_repositories` | `github` | 걸침. 저장소 목록은 github의 일이다. `sessions/`의 설정 문서 두 파일도 쓴다 |
| `catalog_repository_github_apps` | `github` | 걸침 |
| `github_app_manifest_states` | `github` | 걸침 |
| `github_apps` | `github` | 걸침 |
| `github_installation_links` | `github` | 걸침 |
| `github_installation_snapshots` | `github` | 걸침 |
| `github_installation_states` | `github` | 걸침 |
| `github_packages_settings` | `github` | 걸침 |
| `github_webhook_settings` | `github` | 걸침 |
| `github_workflow_dispatches` | `github` | 걸침 |
| `github_workspace_settings` | `github` | 걸침 |
| `budget_accounts` | `limits` | Kiel |
| `budget_adjustments` | `limits` | Kiel |
| `budget_limits` | `limits` | Kiel |
| `budget_reservations` | `limits` | Kiel |
| `conversation_calls` | `limits` | Kiel |
| `provider_exchanges` | `limits` | Kiel |
| `memory_candidate_releases` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_candidates` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_derivations` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_documents` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_promotions` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_revisions` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_tombstones` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `worker_launches` | `sessions` | Kiel |
| `secret_values` | `secrets` | Kiel |
| `achievement_categories` | `sessions` | Kiel |
| `achievement_judgment_usage` | `sessions` | Kiel |
| `achievement_judgments` | `sessions` | Kiel |
| `achievement_rules` | `sessions` | Kiel |
| `achievement_types` | `sessions` | Kiel |
| `approval_checkpoint_voids` | `sessions` | Kiel |
| `approval_checkpoints` | `sessions` | Kiel |
| `attempts` | `sessions` | Kiel |
| `checkpoint_output_objects` | `sessions` | Kiel. trigger가 쓴다(세션 데이터 집계) |
| `checkpoint_output_totals` | `sessions` | Kiel. trigger가 쓴다(세션 데이터 집계) |
| `checkpoint_outputs` | `sessions` | Kiel |
| `control_intents` | `sessions` | Kiel |
| `conversation_turn_queue` | `sessions` | Kiel |
| `egress_denials` | `sessions` | Kiel |
| `events` | `sessions` | Kiel |
| `executions` | `sessions` | Kiel |
| `idempotency_keys` | `sessions` | Kiel |
| `installation_config` | `sessions` | Kiel |
| `neutral_field_progress` | `sessions` | Kiel |
| `outcome_refresh_quotas` | `sessions` | Kiel |
| `pending_requests` | `sessions` | Kiel |
| `permission_grants` | `sessions` | Kiel |
| `provider_connections` | `sessions` | Kiel |
| `provider_usage` | `sessions` | Kiel |
| `queue_messages` | `sessions` | Kiel |
| `receipts` | `sessions` | Kiel |
| `retired_catalog_mcp_notices` | `sessions` | Kiel |
| `session_achievements` | `sessions` | Kiel |
| `session_commit_attributions` | `sessions` | Kiel |
| `session_event_archives` | `sessions` | Kiel |
| `session_outcomes` | `sessions` | Kiel |
| `session_repository_attachments` | `sessions` | Kiel |
| `session_repository_pins` | `sessions` | Kiel |
| `session_shares` | `sessions` | Kiel |
| `session_stops` | `sessions` | Kiel |
| `session_title_requests` | `sessions` | Kiel |
| `sessions` | `sessions` | Kiel |
| `settings_generation` | `sessions` | Kiel |
| `storage_usage` | `sessions` | Kiel. trigger가 쓴다(turn 접수의 저장 한도) |
| `tool_call_audits` | `sessions` | Kiel |
| `tool_call_days` | `sessions` | Kiel |
| `tool_call_outcomes` | `sessions` | Kiel. trigger가 쓴다(세션 데이터 집계) |
| `tool_call_progress` | `sessions` | Kiel |
| `tool_calls` | `sessions` | Kiel |
| `tool_descriptions` | `sessions` | Kiel |
| `turn_continuations` | `sessions` | Kiel |
| `turns` | `sessions` | Kiel |
| `unassigned_sessions` | `sessions` | Kiel |
| `worker_credentials` | `sessions` | Kiel |
| `worker_image_refusals` | `sessions` | Kiel |
| `workers` | `sessions` | Kiel |
| `conversation_judgments` | `surface` | Wache |
| `deleted_sources` | `surface` | Wache |
| `edited_sources` | `surface` | Wache |
| `session_links` | `surface` | Wache |
| `slack_apps` | `surface` | Wache |
| `slack_channel_lifecycle` | `surface` | Wache. Slack 채널 연결의 상태. 지금은 access-control이 쓴다 |
| `slack_channel_member_cache` | `surface` | Wache |
| `slack_config_tokens` | `surface` | Wache |
| `slack_inbound_events` | `surface` | Wache |
| `slack_install_states` | `surface` | Wache |
| `slack_installations` | `surface` | Wache |
| `slack_notice_approvals` | `surface` | Wache. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `slack_outbox` | `surface` | Wache |
| `slack_outbox_rate_blocks` | `surface` | Wache |
| `slack_thread_bot_turns` | `surface` | Wache |
| `slack_thread_status` | `surface` | Wache |
| `surface_bindings` | `surface` | Wache. Architect A4: access-control/surface-bindings.ts가 남의 표를 쓴다 |
| `task_thread_mirrors` | `surface` | Wache |
| `agent_usage_targets` | `usage` | 걸침 |
| `provider_usage_totals` | `usage` | 걸침. trigger가 쓴다(세션 데이터 집계) |
| `session_model_usage` | `usage` | 걸침. trigger가 쓴다(사용량 집계) |
| `session_pre_metering_cost` | `usage` | 걸침. trigger가 쓴다(사용량 집계) |
<!-- table-owners:end -->