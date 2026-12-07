# 표 주인

`packages/db/src/schema.ts`의 표마다 주인 폴더를 하나 적습니다. 주인은 `packages/db/src`의 도메인 폴더이고, 비고 칸의 첫 낱말은 그 폴더가 속한 모듈입니다([모듈 지도](modules.md)).

- 표에 쓰는 것(insert, update, delete, `MERGE INTO`·`TRUNCATE`·`LOCK TABLE`, `FOR UPDATE`·`FOR NO KEY UPDATE` 잠금)은 주인 폴더만 합니다.
- 주인이 아닌 폴더가 표를 읽어야 하면, 주인 폴더의 `index.ts`가 내는 함수를 부릅니다.
- `tests/module-map.test.ts`의 M5가 이 표를 `schema.ts`와 맞추고, 주인이 아닌 폴더의 쓰기와 읽기를 찾습니다. 지금 있는 것은 `tests/table-owners.baseline.ts`에 적혀 있고, 그 목록은 줄어들기만 합니다.
- M5가 표 이름을 읽지 못하는 SQL은 `(unknown table)` 쌍으로 셉니다. 표 이름이 설 자리(FROM, JOIN, INTO, UPDATE 뒤)에 인자나 함수가 돌려준 값이 오는 경우, 읽을 수 없는 값을 `sql.raw`·`sql.identifier`에 넘겨 그대로 SQL로 쓰는 경우, 그리고 잠금이 건 표를 찾지 못하는 경우(함수가 돌려준 질의의 `.for("update")`, OF가 서브쿼리 별칭인 잠금)입니다. 이 쌍은 주인 폴더 안에서도 세고, baseline에 올라 줄어들기만 합니다. 표 이름을 SQL 글자, 문자열 상수, 리터럴 배열(`for (const table of ["turns", "slack_outbox"])`) 가운데 하나로 쓰면 M5가 그 표로 셉니다.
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
| `users` | `access-control` | Musterrolle |
| `view_marks` | `access-control` | Musterrolle |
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
| `conversation_runtime_reports` | `conversations` | Wache |
| `conversation_topics` | `conversations` | Wache |
| `conversation_turn_permits` | `conversations` | Wache |
| `conversation_turn_queue` | `conversations` | Wache |
| `conversation_turn_sessions` | `conversations` | Wache |
| `conversation_turns` | `conversations` | Wache |
| `conversations` | `conversations` | Wache |
| `judgment_batches` | `conversations` | Wache |
| `judgment_buffer_overflows` | `conversations` | Wache |
| `judgment_channel_tallies` | `conversations` | Wache |
| `mention_thread_statuses` | `conversations` | Wache |
| `agent_workspace_mcp_server_tools` | `extensions` | Takelage |
| `agent_workspace_mcp_servers` | `extensions` | Takelage |
| `agent_workspace_mcp_servers_off` | `extensions` | Takelage |
| `extension_attachments` | `extensions` | Takelage |
| `extension_bundles` | `extensions` | Takelage |
| `retired_catalog_mcp` | `extensions` | Takelage. 이전 기능의 표. `packages/db/src`의 제품 코드는 이 표를 고치지 않고 읽기만 한다 |
| `skill_default_installs` | `extensions` | Takelage |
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
| `provider_call_line` | `limits` | Kiel |
| `provider_exchanges` | `limits` | Kiel |
| `provider_throttles` | `limits` | Kiel |
| `memory_candidate_releases` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_candidates` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_derivations` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_documents` | `memory` | Logbuch. 에이전트 기억 폴더의 파일. `memory/memory-store.ts`가 쓴다 |
| `memory_dropped_paths` | `memory` | Logbuch. 세션의 read-write turn이 바꾸고 넘기지 못해 아직 어느 turn에도 알리지 못한 파일의 경로. 세션마다 1,000개까지 두고, 넘친 수는 경로 `''` 행 하나에 센다. release가 더하고, 다음 attempt의 mount가 가져가며, 그 attempt의 turn이 finalize되면 지운다. 세션이 닫히면 지운다(`memory/dropped-paths.ts`) |
| `memory_harvest_answers` | `memory` | Logbuch. 거두기 요청 하나에 준 답을 (세션, turn, 요청 hash)마다 한 줄로 남긴다. 같은 요청이 다시 오면 그 답을 돌려주고 아무것도 쓰지 않는다. 경로·본문·줄은 남기지 않는다. 세션의 뒤 turn이 답을 쓰면 앞 turn의 줄을 지운다 |
| `memory_harvest_refusals` | `memory` | Logbuch. 거둘 때 거절한 파일을 (에이전트, 경로, 본문 hash)마다 한 줄로 남긴다. 본문은 남기지 않는다. 통째로 거절한 turn도 경로 `(turn)`으로 한 줄 남긴다 |
| `memory_index_lines` | `memory` | Logbuch. 색인 파일의 줄과 그 줄을 쓴 turn의 출처. `memory/memory-store.ts`가 쓴다 |
| `memory_mounts` | `memory` | Logbuch. attempt가 받은 파일별 revision. `memory/memory-store.ts`가 쓴다 |
| `memory_promotions` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_revisions` | `memory` | Logbuch. 파일의 revision. `memory/memory-store.ts`가 쓴다 |
| `memory_tombstones` | `memory` | Logbuch. `packages/db/src`의 제품 코드에는 쓰는 곳이 없다 |
| `memory_workspace_settings` | `memory` | Logbuch. 워크스페이스의 기억 상한. 턴을 내줄 때와 거둘 때 읽는다(`memory/ceiling.ts`, `memory/memory-store.ts`) |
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
| `egress_denials` | `sessions` | Kiel |
| `events` | `sessions` | Kiel |
| `executions` | `sessions` | Kiel |
| `execution_queue_samples` | `sessions` | Kiel. scheduler pass가 분마다 한 줄 쓰고 하루 지난 줄을 지운다(`sessions/queue-samples.ts`) |
| `idempotency_keys` | `sessions` | Kiel |
| `installation_component_addresses` | `sessions` | Kiel |
| `installation_config` | `sessions` | Kiel |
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
| `workspace_egress_destinations` | `sessions` | Kiel. 워크스페이스의 허용한 주소(host:port, 워크스페이스 전체 또는 에이전트 하나). 워크스페이스 owner·admin이 더하고 빼며 receipt를 남긴다(`sessions/egress-destinations.ts`) |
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
| `slack_settings` | `surface` | Wache |
| `slack_thread_bot_turns` | `surface` | Wache |
| `slack_thread_status` | `surface` | Wache |
| `surface_bindings` | `surface` | Wache. Architect A4: access-control/surface-bindings.ts가 남의 표를 쓴다 |
| `task_thread_mirrors` | `surface` | Wache |
| `agent_usage_targets` | `usage` | 걸침 |
| `provider_usage_totals` | `usage` | 걸침. trigger가 쓴다(세션 데이터 집계) |
| `session_model_usage` | `usage` | 걸침. trigger가 쓴다(사용량 집계) |
| `session_pre_metering_cost` | `usage` | 걸침. trigger가 쓴다(사용량 집계) |
<!-- table-owners:end -->

## 알려진 빈틈

M5가 따라가는 길은 다음과 같습니다.

- import: `schema.ts`와 `packages/db/src/index.ts`, 다른 파일을 거친 재수출(`export { x as y } from`, `export *`, import 뒤 `export { x }`, `export const`와 그 구조 분해, `export default`), `@werft-ai/db` 패키지 경로, 정적 지정자의 동적 import(`await import("…")`를 변수나 구조 분해로 받거나, 받은 모듈을 다시 구조 분해하는 꼴)
- 표 객체: 별칭 const, 쓰기 인자에 직접 쓴 조건식(`db.delete(flag ? a : b)`의 두 표), 조건식으로 고른 질의에 건 잠금(`flag ? db.select()… : null`), 구조 분해 기본값, `alias()`, 객체 리터럴 const의 속성, 표를 담은 리터럴 배열의 for-of, `x.y`와 `x["y"]` 접근, `db.query.<표>`(읽기)
- SQL: `sql` 템플릿(drizzle-orm에서 이름을 바꿔 import한 태그 포함), `sql` 조각을 담은 상수·조건식과 span, `sql.join`의 리터럴 배열, `sql.raw`·`sql.identifier`, 태그 없는 템플릿, SQL로 읽히는 문자열과 그 `+` 이음. `--`와 `/* */` 주석은 SQL로 읽지 않습니다. 조건식 조각은 두 분기를 모두 읽을 수 있을 때 펼치고, `undefined`·`null` 분기는 빈 조각으로 읽습니다. 잠금 모드는 상수로 써도 읽고, 읽지 못하는 모드(매개변수로 받은 모드 등)는 쓰기 잠금으로 셉니다. SQL 잠금의 대상은 FROM 바로 뒤에 쉼표로 늘어놓은 표와 JOIN이 바로 이름 붙인 표입니다.

다음은 따라가지 못합니다. 'M5가 세는 것' 칸에서 **놓침**은 그 쓰기나 잠금이 쓰기 쌍에 남지 않는다는 뜻입니다(읽기 쌍에는 남을 수 있습니다).

| 꼴 | M5가 세는 것 |
|---|---|
| 표를 인자로 받는 도우미 안의 drizzle 호출(`insert(t)`) | **놓침**. 같은 인자를 SQL 템플릿의 표 자리에 넣으면 `(unknown table)` |
| 함수가 돌려준 질의에 건 drizzle 잠금(`candidates(tx).for("update")`), `` .from(sql`…`) `` 조각에 건 drizzle 잠금 | `(unknown table)` 쓰기 |
| SQL 잠금의 OF가 M5가 찾은 표나 별칭이 아닌 경우(서브쿼리 별칭, JOIN이나 서브쿼리 뒤에 쉼표로 이어 쓴 표: `FROM a JOIN b ON … , c FOR UPDATE OF c`) | `(unknown table)` 쓰기 |
| OF 없는 SQL 잠금 가운데 FROM이 없는 조각(다른 함수가 넘긴 `` sql`FOR UPDATE` ``를 그 함수 밖에서 이어 붙임) | **놓침** |
| `TRUNCATE a, b`·`LOCK TABLE a, b`의 둘째 표부터 | **놓침**. 첫 표만 쓰기 |
| SQL로 판별되지 않는 일반 문자열의 `MERGE INTO`·`TRUNCATE`·`LOCK TABLE`(`sql` 태그·`sql.raw`·SQL로 읽히는 문자열 밖) | **놓침** |
| 조건식으로 고른 표를 변수에 담은 쓰기(`const target = flag ? a : b; db.delete(target)`) | **놓침** |
| 동사가 M5가 읽지 못하는 템플릿 span에서 오는 SQL(`${verb} INTO turns`) | 읽기 |
| `export * as ns from`, `.then((m) => …)`로 받는 동적 import, 지정자가 리터럴이 아닌 동적 import | **놓침**(쓰기와 읽기 모두) |
| 같은 이름의 변수가 둘인 파일(이름은 범위를 가리지 않고 뒤의 것으로 풂), `let`의 다시 대입 | 뒤의 변수나 첫 대입의 표. 다른 표면 **놓침** |
| 다른 함수나 다른 파일의 호출부가 넘기는 표 이름(`DELETE FROM ${table}`) | `(unknown table)` |
| 다른 파일의 함수가 만들어 돌려준 SQL을 실행하는 호출부(`tx.execute(leaveMentionThreadResets(…))`) | 호출부에서는 **놓침**. 쓰기는 SQL을 만든 파일의 쌍으로 셉니다. 그 파일이 주인 폴더면 주인의 쓰기입니다 |
| 받는 쪽이 drizzle db가 아닌 `.query.<표 이름>` | 읽기(더 막는 쪽) |
| 템플릿이나 `+`를 펼친 경우가 64개를 넘는 SQL | 앞의 64개만 읽음. 나머지는 **놓침** |
