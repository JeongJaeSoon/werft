import { afterEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  ADMISSION_STATE_VALUES,
  AUTHORIZATION_ACTION_VALUES,
  actionAppliesTo,
  CREDENTIAL_REF_PATTERN as CONTRACT_CREDENTIAL_REF_PATTERN,
  RESOURCE_KIND_VALUES as CONTRACT_RESOURCE_KIND_VALUES,
  RECEIPT_STATUS_VALUES,
  SESSION_STATUS_VALUES,
} from "@werft-ai/contracts";
import { SURFACE_OUTBOX_KIND_VALUES } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import {
  admissionState,
  CREDENTIAL_REF_PATTERN,
  checkpoints,
  events,
  GRANT_ACTION_RESOURCE_KINDS,
  GRANT_ACTION_VALUES,
  GRANT_RESOURCE_KIND_VALUES,
  idempotencyKeys,
  receiptStatus,
  receipts,
  sessionStatus,
  sessions,
} from "./schema.ts";

const databases: PGlite[] = [];

// A copy of a database migrated once per process: each test still gets its
// own, without paying for the migrations again.
async function migratedDatabase() {
  const client = await migratedPGlite();
  databases.push(client);
  return { client, db: drizzle(client) };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.close()));
});

describe("database schema", () => {
  test("uses the contract session status values", () => {
    expect(sessionStatus.enumValues).toEqual([...SESSION_STATUS_VALUES]);
    expect(CREDENTIAL_REF_PATTERN).toBe(CONTRACT_CREDENTIAL_REF_PATTERN);
  });

  test("uses the contract admission and receipt status values", () => {
    expect(admissionState.enumValues).toEqual([...ADMISSION_STATE_VALUES]);
    expect(receiptStatus.enumValues).toEqual([...RECEIPT_STATUS_VALUES]);
  });

  test("the Slack outbox takes a row of every kind and of no other", async () => {
    const { client } = await migratedDatabase();
    // The rows a post names are not what is under test.
    await client.exec("SET session_replication_role = replica");
    const post = (kind: string) =>
      client.query(
        `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
           installation_id, kind, channel_id, thread_ts, body, dedupe_key,
           slack_user_id, input_id, progress_key, conversation_turn_id)
         VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
           gen_random_uuid(), gen_random_uuid(), $1::text, 'C0ROOM',
           CASE WHEN $1 = 'channel_introduction' THEN '' ELSE '1.1' END,
           '{"text":"x"}', $1,
           CASE WHEN $1 = 'notice' THEN 'U0PERSON' END,
           CASE WHEN $1 = 'input_mirror' THEN gen_random_uuid() END,
           CASE WHEN $1 IN ('progress', 'handoff_line') THEN 'line' END,
           CASE WHEN $1 IN ('conversation_reply', 'task_proposal',
             'routine_proposal') THEN gen_random_uuid() END)`,
        [kind],
      );
    for (const kind of SURFACE_OUTBOX_KIND_VALUES) await post(kind);
    const { rows } = await client.query<{ kind: string }>(
      "SELECT kind FROM slack_outbox",
    );
    expect(rows.map(({ kind }) => kind).sort()).toEqual(
      [...SURFACE_OUTBOX_KIND_VALUES].sort(),
    );
    await expect(post("other")).rejects.toThrow("slack_outbox_kind_check");
  });

  test("grants hold only actions the contract defines", () => {
    const contract: readonly string[] = AUTHORIZATION_ACTION_VALUES;
    expect(
      GRANT_ACTION_VALUES.filter((action) => !contract.includes(action)),
    ).toEqual([]);
  });

  test("grants name only resource kinds the contract defines", () => {
    const known: readonly string[] = CONTRACT_RESOURCE_KIND_VALUES;
    expect(
      GRANT_RESOURCE_KIND_VALUES.filter((kind) => !known.includes(kind)),
    ).toEqual([]);
  });

  test("grants admit an action on a resource kind exactly when the contract does", () => {
    const disagree = GRANT_ACTION_VALUES.flatMap((action) =>
      GRANT_RESOURCE_KIND_VALUES.filter(
        (kind) =>
          GRANT_ACTION_RESOURCE_KINDS[action].includes(kind) !==
          actionAppliesTo(action, kind),
      ).map((kind) => `${action} on ${kind}`),
    );
    expect(disagree).toEqual([]);
  });

  test("applies the migration twice without changing the schema", async () => {
    const { client, db } = await migratedDatabase();
    await migrate(db, { migrationsFolder: `${import.meta.dir}/../migrations` });

    const result = await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    );
    expect(result.rows.map(({ tablename }) => tablename)).toEqual([
      "achievement_categories",
      "achievement_judgment_exchanges",
      "achievement_judgment_usage",
      "achievement_judgments",
      "achievement_rules",
      "achievement_types",
      "agent_activation_events",
      "agent_admin_teams",
      "agent_admins",
      "agent_api_connections",
      "agent_budget_alerts",
      "agent_caller_limits",
      "agent_github_settings",
      "agent_handoffs",
      "agent_identities",
      "agent_pull_request_settings",
      "agent_pushed_branches",
      "agent_releases",
      "agent_team_changes",
      "agent_team_periods",
      "agent_usage",
      "agent_usage_targets",
      "agent_versions",
      "agent_waits",
      "agent_workspace_mcp_server_tools",
      "agent_workspace_mcp_servers",
      "agent_workspace_mcp_servers_off",
      "agents",
      "api_connection_fields",
      "api_connection_hosts",
      "api_connection_keys",
      "api_connections",
      "api_keys",
      "applied_deletion_records",
      "approval_checkpoint_voids",
      "approval_checkpoints",
      "approval_spends",
      "attempts",
      "audit_export_backfills",
      "audit_export_bundles",
      "audit_export_marks",
      "audit_export_start",
      "audit_export_status",
      "auth_attempt_windows",
      "authz_decision_repeats",
      "authz_decisions",
      "bootstrap_token_uses",
      "budget_accounts",
      "budget_adjustments",
      "budget_limits",
      "budget_reservations",
      "catalog_repositories",
      "catalog_repository_github_apps",
      "channel_contexts",
      "channel_introductions",
      "channel_summaries",
      "channel_summary_line_sources",
      "channel_summary_lines",
      "channel_summary_versions",
      "checkpoint_bundle_verdicts",
      "checkpoint_file_changes",
      "checkpoint_output_objects",
      "checkpoint_output_totals",
      "checkpoint_outputs",
      "checkpoint_restore_check",
      "checkpoints",
      "code_channels",
      "control_intents",
      "conversation_calls",
      "conversation_engagements",
      "conversation_follow_ups",
      "conversation_hide_requests",
      "conversation_inputs",
      "conversation_judgments",
      "conversation_message_threads",
      "conversation_repository_read_tallies",
      "conversation_runtime_reports",
      "conversation_runtime_tokens",
      "conversation_topic_sessions",
      "conversation_topic_summaries",
      "conversation_topic_summary_sources",
      "conversation_topics",
      "conversation_turn_channel_reads",
      "conversation_turn_permits",
      "conversation_turn_queue",
      "conversation_turn_repository_reads",
      "conversation_turn_sessions",
      "conversation_turns",
      "conversations",
      "credential_bindings",
      "deleted_sources",
      "deletion_replay",
      "edited_sources",
      "egress_access_reporters",
      "egress_accesses",
      "egress_allow_request_agents",
      "egress_allow_requests",
      "egress_bundle_entries",
      "egress_bundle_places",
      "egress_bundles",
      "egress_cas",
      "egress_denials",
      "egress_requests",
      "events",
      "execution_queue_samples",
      "execution_seats",
      "executions",
      "extension_attachments",
      "extension_bundles",
      "github_app_manifest_states",
      "github_apps",
      "github_installation_links",
      "github_installation_snapshots",
      "github_installation_states",
      "github_packages_settings",
      "github_webhook_deliveries",
      "github_webhook_mismatches",
      "github_webhook_settings",
      "github_workflow_dispatches",
      "github_workspace_settings",
      "grants",
      "handoff_lines",
      "handoff_messages",
      "handoff_wakes",
      "hidden_conversations",
      "hidden_sessions",
      "idempotency_keys",
      "inbound_events",
      "installation_component_addresses",
      "installation_config",
      "installation_host_addresses",
      "invites",
      "isolation_checks",
      "judgment_batches",
      "judgment_buffer_overflows",
      "judgment_channel_tallies",
      "key_custody",
      "launch_plans",
      "linked_accounts",
      "login_methods",
      "login_providers",
      "login_settings",
      "look_around_channels",
      "look_around_marks",
      "lost_checkpoint_notices",
      "mcp_account_asks",
      "member_team_members",
      "member_teams",
      "memberships",
      "memory_candidate_releases",
      "memory_candidates",
      "memory_derivations",
      "memory_documents",
      "memory_dropped_paths",
      "memory_folders",
      "memory_harvest_answers",
      "memory_harvest_refusals",
      "memory_index_lines",
      "memory_mounts",
      "memory_moves",
      "memory_promotions",
      "memory_revisions",
      "memory_tombstones",
      "memory_workspace_settings",
      "mention_thread_statuses",
      "message_files",
      "model_call_added_days",
      "model_call_archives",
      "model_call_day_hours",
      "model_call_day_places",
      "model_call_day_sums",
      "model_calls",
      "monitoring_connections",
      "monitoring_metric_turns",
      "monitoring_signal_states",
      "neutral_field_progress",
      "no_approver_notices",
      "outcome_refresh_quotas",
      "package_advisory_list",
      "package_versions",
      "password_resets",
      "pending_deletion_records",
      "pending_requests",
      "permission_grants",
      "person_routine_runs",
      "person_routines",
      "provider_call_line",
      "provider_connections",
      "provider_exchanges",
      "provider_line_outs",
      "provider_refusals",
      "provider_throttles",
      "provider_usage",
      "provider_usage_totals",
      "pull_requests",
      "push_follow_ups",
      "push_intents",
      "push_requests",
      "queue_messages",
      "receipts",
      "repository_configs",
      "repository_docker_notices",
      "retired_catalog_mcp",
      "retired_catalog_mcp_notices",
      "routine_proposals",
      "routine_runs",
      "routines",
      "scheduler_pass_totals",
      "secret_values",
      "session_achievements",
      "session_carried_turns",
      "session_cleanup_sweep",
      "session_cleanups",
      "session_commit_attributions",
      "session_ending_notices",
      "session_endings",
      "session_event_archives",
      "session_forks",
      "session_links",
      "session_model_usage",
      "session_opened_files",
      "session_outcomes",
      "session_package_versions",
      "session_pre_metering_cost",
      "session_progress_notes",
      "session_pushes",
      "session_repository_attachments",
      "session_repository_commands",
      "session_repository_pins",
      "session_sent_files",
      "session_share_targets",
      "session_shares",
      "session_signal_windows",
      "session_stops",
      "session_title_requests",
      "session_unread_files",
      "sessions",
      "settings_generation",
      "setup_links",
      "skill_default_installs",
      "skill_git_sources",
      "skill_repositories",
      "skill_repository_skills",
      "slack_app_cleanups",
      "slack_app_questions",
      "slack_apps",
      "slack_channel_kind_checks",
      "slack_channel_lifecycle",
      "slack_channel_member_cache",
      "slack_config_tokens",
      "slack_emoji_asks",
      "slack_finish_tells",
      "slack_held_files",
      "slack_inbound_events",
      "slack_install_states",
      "slack_installations",
      "slack_member_check_failures",
      "slack_member_notices",
      "slack_outbox",
      "slack_outbox_rate_blocks",
      "slack_people_kinds",
      "slack_people_reads",
      "slack_post_authors",
      "slack_request_marks",
      "slack_settings",
      "slack_thread_bot_turns",
      "slack_thread_status",
      "slack_uninstall_purges",
      "storage_usage",
      "surface_bindings",
      "task_proposal_skips",
      "task_proposal_sources",
      "task_proposals",
      "task_thread_mirrors",
      "telemetry_sender_tokens",
      "thread_personal_sessions",
      "tool_call_audits",
      "tool_call_days",
      "tool_call_outcomes",
      "tool_call_progress",
      "tool_calls",
      "tool_descriptions",
      "turn_continuations",
      "turn_failed_totals",
      "turn_settled_totals",
      "turns",
      "unassigned_sessions",
      "user_photos",
      "users",
      "view_marks",
      "web_addresses",
      "web_read_grants",
      "web_sessions",
      "web_task_drafts",
      "worker_credentials",
      "worker_image_packages",
      "worker_image_refusals",
      "worker_launches",
      "worker_startup_totals",
      "workers",
      "workspace_mcp_connections",
      "workspace_mcp_server_icons",
      "workspace_mcp_servers",
      "workspace_permission_policies",
      "workspaces",
      "written_web_addresses",
    ]);
  });

  test("applies defaults to the new session control columns", async () => {
    const { db } = await migratedDatabase();
    const sessionId = crypto.randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${sessionId}`,
    });

    const [session] = await db
      .select({
        admissionState: sessions.admissionState,
        revision: sessions.revision,
        leaseEpoch: sessions.leaseEpoch,
      })
      .from(sessions);
    expect(session).toEqual({
      admissionState: "active",
      revision: 0,
      leaseEpoch: 0,
    });
  });

  test("enforces idempotency and checkpoint composite primary keys", async () => {
    const { db } = await migratedDatabase();
    const sessionId = crypto.randomUUID();
    const receiptId = crypto.randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${sessionId}`,
    });
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: "owner",
      operation: "create_session",
      targetRef: { session_id: sessionId },
    });
    const idempotencyKey = {
      principal: "owner",
      operation: "create_session",
      resource: sessionId,
      key: "request-1",
      payloadHash: "hash",
      receiptId,
    };
    await db.insert(idempotencyKeys).values(idempotencyKey);
    let idempotencyError: unknown;
    try {
      await db.insert(idempotencyKeys).values(idempotencyKey);
    } catch (error) {
      idempotencyError = error;
    }
    expect(idempotencyError).toBeDefined();

    const checkpoint = {
      sessionId,
      revision: 1,
      manifestRef: "s3://bucket/manifest.json",
      manifestSha256: "sha256",
    };
    await db.insert(checkpoints).values(checkpoint);
    let checkpointError: unknown;
    try {
      await db.insert(checkpoints).values(checkpoint);
    } catch (error) {
      checkpointError = error;
    }
    expect(checkpointError).toBeDefined();
  });

  test("dedups worker events per session attempt", async () => {
    const { db } = await migratedDatabase();
    const sessionIds = [crypto.randomUUID(), crypto.randomUUID()];
    for (const id of sessionIds) {
      await db.insert(sessions).values({
        id,
        ownerId: "owner",
        repoUrl: "https://example.invalid/repo.git",
        branch: `session/${id}`,
      });
    }
    const event = (sessionId: string) => ({
      sessionId,
      type: "status",
      payload: { phase: "running" },
      attemptId: "a1",
      sourceSequence: 0,
    });
    await db.insert(events).values(sessionIds.map(event));
    await expect(
      db
        .insert(events)
        .values(event(sessionIds[0] as string))
        .execute(),
    ).rejects.toThrow();
  });

  test("keeps event ids monotonic within a session", async () => {
    const { db } = await migratedDatabase();
    const sessionId = crypto.randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${sessionId}`,
    });
    const inserted = await db
      .insert(events)
      .values([
        { sessionId, type: "status", payload: { sequence: 1 } },
        { sessionId, type: "status", payload: { sequence: 2 } },
        { sessionId, type: "status", payload: { sequence: 3 } },
      ])
      .returning({ id: events.id });
    expect(inserted.map(({ id }) => id)).toEqual([1, 2, 3]);
  });

  test("stores only a key hash and keeps the partial pod index", async () => {
    const { client } = await migratedDatabase();
    const columns = await client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'api_keys' ORDER BY column_name",
    );
    expect(columns.rows.map(({ column_name }) => column_name)).toEqual([
      "agent_id",
      "created_at",
      "created_by_user_id",
      "expires_at",
      "id",
      "key_hash",
      "kind",
      "last_used_at",
      "lifetime_applied_at",
      "name",
      "owner_id",
      "revoked_at",
      "scopes",
      "workspace_id",
    ]);
    const index = await client.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE indexname = 'sessions_pod_uniq'",
    );
    expect(index.rows[0]?.indexdef).toContain("WHERE (pod_id IS NOT NULL)");
  });

  test("keeps the indexes an owner's line reads", async () => {
    const { client } = await migratedDatabase();
    const indexes = await client.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('turns_queued_owner_idx', 'worker_launches_owner_reserved_idx', 'worker_launches_owner_released_idx') ORDER BY indexname",
    );
    expect(
      indexes.rows.map(({ indexname, indexdef }) => [
        indexname,
        indexdef.slice(indexdef.indexOf(" USING ")),
      ]),
    ).toEqual([
      [
        "turns_queued_owner_idx",
        " USING btree (queue_owner) WHERE (status = 'queued'::text)",
      ],
      [
        "worker_launches_owner_released_idx",
        " USING btree (queue_owner, slot_released_at DESC NULLS LAST)",
      ],
      [
        "worker_launches_owner_reserved_idx",
        " USING btree (queue_owner, slot_reserved_at DESC NULLS LAST)",
      ],
    ]);
  });

  test("keeps the indexes the home timeline reads", async () => {
    const { client } = await migratedDatabase();
    const indexes = await client.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('conversation_turns_workspace_reply_idx', 'pending_requests_created_at_idx', 'turns_ended_at_idx') ORDER BY indexname",
    );
    expect(
      indexes.rows.map(({ indexname, indexdef }) => [
        indexname,
        indexdef.slice(indexdef.indexOf(" USING ")),
      ]),
    ).toEqual([
      [
        "conversation_turns_workspace_reply_idx",
        " USING btree (workspace_id, ended_at) WHERE (decision = 'reply'::text)",
      ],
      ["pending_requests_created_at_idx", " USING btree (created_at)"],
      [
        "turns_ended_at_idx",
        " USING btree (ended_at) WHERE (ended_at IS NOT NULL)",
      ],
    ]);
  });
});
