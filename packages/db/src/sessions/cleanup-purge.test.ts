import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_INPUT_SLACK_MIRROR_VALUES,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_RAN_LONG_REASON,
  TURN_WORKER_GONE_REASON,
} from "@werft-ai/contracts";
import {
  SESSION_PURGE_ROWS_PER_STATEMENT,
  type SessionPurgeObjects,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { webInputBodyHash } from "../conversations/conversation-turns.ts";
import { insertHiddenConversation } from "../conversations/hidden-conversation-rows.ts";
import { sessionPurgeParticipation } from "../entry/cleanup.ts";
import { createPostgresWorkerUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { slackSessionCleanupNotices } from "../surface/session-cleanup-notice.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { fixtureUnansweredInput } from "../testing/unanswered-input.ts";
import { readPlatformMetrics } from "../usage/metrics-reader.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";
import {
  createPostgresSessionPurge,
  PURGE_INACTIVE_SESSION,
  PURGED_BY,
  type SessionPurgeParticipation,
} from "./cleanup-purge.ts";
import { createPostgresEgressDenialRead } from "./egress-denials.ts";
import { purgeSessionAgain } from "./purge-again.ts";
import { putAway } from "./put-away.ts";
import { insertSystemReceipt } from "./receipt-writes.ts";
import { INCOMPATIBLE_CHECKPOINT_REASON } from "./restore-failures.ts";
import { checkStorageCounter } from "./storage-counter-check.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const NO_OBJECTS: SessionPurgeObjects = {
  objects: 0,
  archiveObjects: 0,
  objectsLeft: 0,
};

let client: PGlite;
let db: Database;
// What a person or the model wrote, new each test: none of it may stay.
let words: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  words = `words-${randomUUID()}`;
});

afterEach(async () => {
  await client.close();
});

/** Somebody hears of every session here: who does is unused-heard.test.ts's. */
const heard = { ...sessionPurgeParticipation, heard: async () => true };

const purge = (surface: SessionPurgeParticipation = heard) =>
  createPostgresSessionPurge(
    db,
    "disabled",
    slackSessionCloseParticipation,
    surface,
  );

type Seeded = {
  sessionId: string;
  ownerId: string;
  turnId: number;
  attemptId: string;
  executionId: string;
};

const count = async (query: SQL) =>
  Number(rowsOf<{ n: number }>(await db.execute(query))[0]?.n ?? 0);

/** A session closed long ago, its one turn run by one attempt. */
async function closedSession(): Promise<Seeded> {
  const { sessionId, ownerId } = await newPartitionedSession(
    db,
    `purge-${randomUUID()}`,
  );
  const executionId = `exec-${randomUUID()}`;
  const attemptId = `att-${randomUUID()}`;
  await db.execute(sql`
    INSERT INTO executions (id, session_id, backend, generation,
      desired_state, observed_state)
    VALUES (${executionId}, ${sessionId}::uuid, 'local-docker', 1,
      'terminated', 'gone')`);
  await db.execute(sql`
    INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
      execution_generation, auth_revision, state, lease_expires_at, ended_at)
    VALUES (${attemptId}, ${sessionId}::uuid, ${executionId}, 1, 1, 0,
      'exited', now() - interval '44 days', now() - interval '44 days')`);
  await db.execute(sql`
    UPDATE sessions SET admission_state = 'closed', status = 'stopped',
      created_at = now() - interval '45 days',
      last_turn_at = now() - interval '44 days',
      updated_at = now() - interval '44 days',
      title = ${words}, claude_session_id = ${words},
      task_request = ${JSON.stringify({ text: words })}::jsonb
    WHERE id = ${sessionId}::uuid`);
  const [turn] = rowsOf<{ id: number }>(
    await db.execute(sql`
      UPDATE turns SET status = 'completed', attempt_id = ${attemptId},
        created_at = now() - interval '44 days',
        started_at = now() - interval '44 days',
        ended_at = now() - interval '44 days' + interval '90 seconds',
        result_json = ${JSON.stringify({ cost_usd: 0.25, result: words })}::jsonb,
        slack_message = ${JSON.stringify({ channel: "C1", ts: "1.1" })}::jsonb,
        trace_context = ${words},
        sources = ${JSON.stringify({ note: words })}::jsonb
      WHERE session_id = ${sessionId}::uuid RETURNING id`),
  );
  if (!turn) throw new Error("no turn");
  return {
    sessionId,
    ownerId,
    turnId: Number(turn.id),
    attemptId,
    executionId,
  };
}

/** Marks the session deleted, its restore days out `purgeInMs` from now. */
const deleted = (sessionId: string, purgeInMs = -SECOND) =>
  db.execute(sql`
    INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
      last_used_at, notified_at, slack_notice, notice_settled_at,
      delete_after, deleted_at, purge_after)
    SELECT ${sessionId}::uuid, 'deleted', gen_random_uuid(), 30,
      at.purge - interval '37 days', at.purge - interval '14 days',
      'no_thread', at.purge - interval '14 days',
      at.purge - interval '7 days', at.purge - interval '7 days', at.purge
    FROM (SELECT now() + make_interval(secs => ${purgeInMs / SECOND}) AS purge)
      at`);

/** Lets `ms` go by for every cleanup row. */
const pass = (ms: number) =>
  db.execute(sql`
    UPDATE session_cleanups
    SET deleted_at = deleted_at - make_interval(secs => ${ms / SECOND}),
      purge_after = purge_after - make_interval(secs => ${ms / SECOND}),
      purge_claimed_at = purge_claimed_at
        - make_interval(secs => ${ms / SECOND})`);

const stateOf = async (sessionId: string) =>
  rowsOf<{ state: string }>(
    await db.execute(sql`
      SELECT state FROM session_cleanups
      WHERE session_id = ${sessionId}::uuid`),
  )[0]?.state;

const receiptsOf = async (sessionId: string) =>
  rowsOf<{ status: string; actor: unknown; result: Record<string, unknown> }>(
    await db.execute(sql`
      SELECT status, actor, result FROM receipts
      WHERE operation = ${PURGE_INACTIVE_SESSION}
        AND target_ref ->> 'session_id' = ${sessionId}`),
  );

async function receipt(ownerId: string): Promise<string> {
  const id = randomUUID();
  await insertSystemReceipt(db, {
    id,
    ownerId,
    operation: "push",
    targetRef: { session_id: null, turn_id: null, request_id: null },
    status: "succeeded",
    result: {},
    requestId: null,
  });
  return id;
}

/**
 * A row for the session in every purged table, and in the kept ones usage
 * reads: with their text where they hold one. A Slack thread for its lines
 * only when `thread`, as the thread fixture names one place.
 */
async function fill(s: Seeded, options = { thread: true }): Promise<void> {
  const { sessionId, ownerId, turnId, attemptId, executionId } = s;
  const id = sql`${sessionId}::uuid`;
  const text = JSON.stringify({ text: words });

  await db.execute(sql`
    INSERT INTO events (session_id, type, payload, turn_id)
    SELECT ${id}, 'assistant', ${text}::jsonb, ${turnId}
    FROM generate_series(1, 3)`);
  await db.execute(sql`
    INSERT INTO queue_messages (session_id, turn_id, kind, payload)
    VALUES (${id}, ${turnId}, 'input', ${text}::jsonb)`);
  await db.execute(sql`
    INSERT INTO session_event_archives (session_id, from_id, through_id,
      object_key, version_id, sha256, event_count, bytes, last_created_at,
      last_occurred_at)
    VALUES (${id}, 1, 2, ${`session-archive/${sessionId}/1`}, 'v1',
      ${randomBytes(32).toString("hex")}, 2, 700, now(), now())`);

  const endedBy = await receipt(ownerId);
  await db.execute(sql`
    INSERT INTO session_endings (receipt_id, session_id, open_push_ids)
    VALUES (${endedBy}::uuid, ${id}, '{}')`);
  await db.execute(sql`
    INSERT INTO session_ending_notices (receipt_id, user_id, asked_as, way)
    VALUES (${endedBy}::uuid, gen_random_uuid(), 'requester', 'inbox')`);

  // Usage: two calls the provider billed, three tool calls, one of them
  // denied by a person.
  const worker = createPostgresWorkerUnitOfWork(db);
  for (const costUsd of [0.5, 1.25]) {
    const recorded = await worker.recordProviderUsageAtomic({
      exchangeId: randomUUID(),
      sessionId,
      attemptId,
      usage: {
        model: "claude-sonnet-5",
        inputTokens: 100,
        outputTokens: 20,
        cacheCreationInputTokens: 3,
        cacheCreation1hInputTokens: 0,
        cacheReadInputTokens: 7,
        speed: "standard",
        inferenceGeo: "global",
        webSearchRequests: 0,
        webFetchRequests: 0,
        codeExecutionRequests: 0,
        estimated: false,
      },
      priceFor: () => ({ costUsd, pricedBy: "table" }),
    });
    expect(recorded.outcome).toBe("recorded");
  }
  const deniedToolUse = `toolu_${randomUUID()}`;
  for (const [index, outcome, toolUseId] of [
    [0, "ok", `toolu_${randomUUID()}`],
    [1, "failed", `toolu_${randomUUID()}`],
    [2, "ok", deniedToolUse],
  ] as const) {
    await db.execute(sql`
      INSERT INTO tool_calls (use_event_id, ord, session_id, attempt_key,
        tool_use_id, name, at, created_at, outcome)
      SELECT coalesce(max(use_event_id), 0) + 1, ${index}, ${id},
        ${attemptId}, ${toolUseId}, 'Bash', now() - interval '44 days',
        now() - interval '44 days', ${outcome}
      FROM tool_calls`);
  }
  await db.execute(sql`
    INSERT INTO tool_descriptions (session_id, name, description, event_id)
    VALUES (${id}, 'mcp__docs__search', 'Searches the docs', 1)`);

  // Requests: one denied, one allowed with its grant, one question.
  const checkpointRef = `sessions/${sessionId}/approval/${randomUUID()}`;
  await db.execute(sql`
    INSERT INTO approval_checkpoints (manifest_ref, session_id, revision,
      manifest_sha256, versions_held, attempt_id, turn_id, answers_through,
      created_at)
    VALUES (${checkpointRef}, ${id}, 1, ${randomBytes(32).toString("hex")},
      false, ${attemptId}, ${turnId}, 0, now())`);
  await db.execute(sql`
    INSERT INTO approval_checkpoint_voids (manifest_ref, session_id,
      attempt_id, voided_at)
    VALUES (${checkpointRef}, ${id}, ${attemptId}, now())`);
  const allowed = `req-${randomUUID()}`;
  for (const [requestId, kind, toolUseId, answer] of [
    [
      `req-${randomUUID()}`,
      "permission",
      deniedToolUse,
      { kind: "permission", decision: "deny", message: words },
    ],
    [allowed, "permission", `toolu_${randomUUID()}`, { decision: "allow" }],
    [`req-${randomUUID()}`, "question", null, { text: words }],
  ] as const) {
    await db.execute(sql`
      INSERT INTO pending_requests (request_id, session_id, turn_id,
        attempt_id, kind, payload, input_hash, expires_at, resolved_at,
        answer, answered_at, tool_use_id, tool, checkpoint_ref)
      VALUES (${requestId}, ${id}, ${turnId}, ${attemptId}, ${kind},
        ${text}::jsonb, ${randomBytes(32).toString("hex")},
        now() - interval '43 days', now() - interval '44 days',
        ${JSON.stringify(answer)}::jsonb, now() - interval '44 days',
        ${toolUseId}, 'Bash', ${checkpointRef})`);
  }
  await db.execute(sql`
    INSERT INTO permission_grants (request_id, session_id, turn_id)
    VALUES (${allowed}, ${id}, ${turnId})`);
  await db.execute(sql`
    INSERT INTO approval_spends (request_id, session_id)
    VALUES (${allowed}, ${id})`);
  await db.execute(sql`
    INSERT INTO no_approver_notices (session_id, request_id)
    VALUES (${id}, ${allowed})`);
  await db.execute(sql`
    INSERT INTO session_progress_notes (session_id, turn_sequence, now)
    VALUES (${id}, 1, ${words})`);
  await db.execute(sql`
    INSERT INTO routine_cards (id, workspace_id, agent_id, act, subject,
      session_id, turn_sequence, changes, target, channel_id,
      closed_to_guests)
    SELECT gen_random_uuid(), a.workspace_id, a.id, 'make', ${words}, ${id}, 1,
      ${text}::jsonb, '{}', 'C0KEPT', false
    FROM sessions s
    JOIN agent_releases r ON r.id = s.agent_release_id
    JOIN agents a ON a.id = r.agent_id
    WHERE s.id = ${id}`);
  await db.execute(sql`
    INSERT INTO session_posts (id, session_id, ask_id, turn_sequence,
      from_session_id, requester_user_id, text, text_hash, servers)
    VALUES (gen_random_uuid(), ${id}, gen_random_uuid(), 1,
      gen_random_uuid(), gen_random_uuid(), ${words}, 'hash', '{docs}')`);
  await db.execute(sql`
    INSERT INTO session_unread_files (session_id, file_id, reason)
    VALUES (${id}, 'F0KEPT', 'too_large')`);
  await db.execute(sql`
    INSERT INTO slack_post_authors (workspace_id, team_id, channel_id, ts,
      author_kind)
    SELECT a.workspace_id, 'T0KEPT', 'C0KEPT', '1792800000.000100', 'unknown'
    FROM sessions s
    JOIN agent_releases r ON r.id = s.agent_release_id
    JOIN agents a ON a.id = r.agent_id
    WHERE s.id = ${id}
    ON CONFLICT DO NOTHING`);
  await db.execute(sql`
    INSERT INTO session_opened_files (session_id, file_id, turn_sequence,
      workspace_id, team_id, channel_id, ts, name)
    SELECT s.id, 'F0OPENED', 1, a.workspace_id, 'T0KEPT', 'C0KEPT',
      '1792800000.000100', ${words}
    FROM sessions s
    JOIN agent_releases r ON r.id = s.agent_release_id
    JOIN agents a ON a.id = r.agent_id
    WHERE s.id = ${id}`);
  await db.execute(sql`
    INSERT INTO session_file_origins (session_id, workspace_id, scope)
    SELECT session_id, workspace_id, 'known' FROM session_opened_files
    WHERE session_id = ${id}`);
  await db.execute(sql`
    INSERT INTO session_sent_files (id, session_id, turn_sequence, attempt_id,
      link_id, position, path)
    VALUES (gen_random_uuid(), ${id}, 1, ${attemptId}, gen_random_uuid(), 1,
      ${words})`);
  await db.execute(sql`
    INSERT INTO message_files (id, workspace_id, user_id, name, bytes, sha256,
      session_id, turn_sequence, position)
    VALUES (replace(gen_random_uuid()::text, '-', ''), gen_random_uuid(),
      gen_random_uuid(), ${words}, 1, 'sha', ${id}, 1, 1)`);

  await db.execute(sql`
    INSERT INTO control_intents (id, session_id, kind, target_turn_id,
      attempt_id, receipt_id, issued_at, settled_at)
    VALUES (gen_random_uuid(), ${id}, 'interrupt', ${turnId}, ${attemptId},
      ${await receipt(ownerId)}::uuid, now(), now())`);
  await db.execute(sql`
    INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host,
      port)
    VALUES (gen_random_uuid(), ${id}, ${attemptId}, ${turnId},
      'example.invalid', 443)`);
  await db.execute(sql`
    INSERT INTO told_errors (session_id, attempt_id, digest, error)
    VALUES (${id}, ${attemptId}, '\\x01', '{"code":"address_not_allowed"}')`);
  await db.execute(sql`
    INSERT INTO tool_call_audits (owner_id, session_id, turn_id, attempt_id,
      call_key, phase, tool_name, decision, basis, source, record_version)
    VALUES (${ownerId}, ${id}, ${turnId}, ${attemptId}, ${randomUUID()},
      'decided', 'Bash', 'allow', 'trusted_tool', 'worker_report', 1)`);
  await db.execute(sql`
    INSERT INTO authz_decisions (id, owner_id, surface, action, resource_kind,
      resource_id, session_id, outcome, reason_code, policy_version,
      request_id)
    VALUES (gen_random_uuid(), ${ownerId}, '{"kind":"api"}'::jsonb,
      'session.read', 'session', ${sessionId}, ${id}, 'deny', 'role', 'v1',
      ${randomUUID()})`);
  await db.execute(sql`
    INSERT INTO egress_accesses (id, session_id, attempt_id, turn_id, route,
      host, port, network, connections)
    VALUES (gen_random_uuid(), ${id}, ${attemptId}, ${turnId}, 'forward',
      'api.example.invalid', 443, 'public', 3)`);
  await db.execute(sql`
    INSERT INTO inbound_events (id, workspace_id, agent_id, source, kind,
      dedupe_key, target_kind, facts, state, turn_session_id, turn_sequence,
      settled_at)
    VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
      'github_read', 'pr_checks', ${randomUUID()}, 'none', '{}', 'delivered',
      ${id}, 1, now())`);
  await db.execute(sql`
    INSERT INTO session_title_requests (session_id, attempt_id, token_hash,
      auth_revision, issued_title, expires_at)
    VALUES (${id}, ${attemptId}, ${randomBytes(32)}, 0, ${words}, now())`);
  // One it prepared, and one sent to it.
  const other = randomUUID();
  const userId = randomUUID();
  await db.execute(sql`
    INSERT INTO users (id, email, display_name)
    VALUES (${userId}::uuid, ${`${userId}@example.invalid`}, 'Someone')`);
  await db.execute(sql`
    INSERT INTO sessions (id, owner_id, repository_mode)
    VALUES (${other}::uuid, ${ownerId}, 'none')`);
  await db.execute(sql`
    INSERT INTO assistant_drafts (id, workspace_id, from_session_id,
      from_turn_sequence, to_session_id, text_hash, name_hash, readers_hash,
      asked_by_user_id)
    SELECT gen_random_uuid(), gen_random_uuid(), ends.a, 1, ends.b,
      'text', 'name', 'readers', ${userId}::uuid
    FROM (VALUES (${id}, ${other}::uuid), (${other}::uuid, ${id})) ends(a, b)`);
  await db.execute(sql`
    INSERT INTO web_read_grants (token_hash, session_id, attempt_id, address,
      network, expires_at)
    VALUES (${randomBytes(32)}, ${id}, ${attemptId},
      'https://page.example.invalid/', 'public', now())`);
  await db.execute(sql`
    INSERT INTO session_repository_attachments (session_id, repository_id,
      attempt_id, branch, status, receipt_id)
    VALUES (${id}, 'other-app', ${attemptId}, 'main', 'pending',
      ${await receipt(ownerId)}::uuid)`);
  await db.execute(sql`
    INSERT INTO session_repository_commands (session_id,repository_id,turn_id,attempt_id,moment,config_commit,config_hash)
    VALUES (${id},'other-app',${turnId},${attemptId},'session_start','c1','h1')`);
  await db.execute(sql`
    INSERT INTO session_repository_pins (session_id, repository_id,
      git_commit)
    VALUES (${id}, 'other-app', ${randomBytes(20).toString("hex")})`);
  await db.execute(sql`
    INSERT INTO session_carried_turns (session_id, position, from_session_id,
      asked, asked_by, answered, said_at, sources)
    SELECT ${id}, p, ${randomUUID()}::uuid, ${words}, ${words}, ${words}, now(),
      ${JSON.stringify({ direct: [words], inherited: [] })}::jsonb
    FROM generate_series(0, 1) p`);
  await db.execute(sql`
    INSERT INTO session_package_versions (session_id, registry, name, version)
    VALUES (${id}, 'npm', 'left-pad', '1.3.0')`);
  await db.execute(sql`
    INSERT INTO session_package_notices (session_id, registry, name, version,
      severity, advisory_id, fixed)
    VALUES (${id}, 'npm', 'left-pad', '1.3.0', 'high', 'GHSA-0', '1.3.1')`);
  await db.execute(sql`
    INSERT INTO catalog_repositories (id, owner, name, url, branch, auth_kind,
      source)
    VALUES ('other-app', 'acme', 'other-app',
      'https://example.invalid/acme/other-app.git', 'main', 'none', 'console')
    ON CONFLICT DO NOTHING`);
  await db.execute(sql`
    INSERT INTO package_update_sessions (session_id, repository_id)
    VALUES (${id}, 'other-app')`);
  await db.execute(sql`
    INSERT INTO session_stops (session_id, idempotency_key, cancelled)
    VALUES (${id}, ${randomUUID()}, 0)`);
  await db.execute(sql`
    INSERT INTO session_signal_windows (session_id, opened_at, egress, refused,
      masked)
    VALUES (${id}, now(), 1, 0, 0)`);
  await db.execute(sql`
    INSERT INTO retired_catalog_mcp_notices (session_id, server)
    VALUES (${id}, 'docs')`);
  const serverId = randomUUID();
  await db.execute(sql`
    INSERT INTO workspace_mcp_servers (id, workspace_id, name, url, auth_kind,
      tool_default)
    SELECT ${serverId}::uuid, a.workspace_id,
      ${`docs-${randomBytes(4).toString("hex")}`},
      'https://docs.example.invalid/mcp', 'none', 'allow_all'
    FROM sessions s
    JOIN agent_releases r ON r.id = s.agent_release_id
    JOIN agents a ON a.id = r.agent_id
    WHERE s.id = ${id}`);
  await db.execute(sql`
    INSERT INTO mcp_account_asks (id, workspace_id, agent_id, server_id,
      session_id, turn_sequence, requester_user_id, requester_slack_user_id,
      slack_team_id, slack_channel_id, slack_thread_ts, offered, opened_at,
      expires_at)
    SELECT gen_random_uuid(), a.workspace_id, a.id, ${serverId}::uuid, ${id},
      1, ${ownerId}::uuid, 'U1', 'T1', 'C1', '1.1', ARRAY['decline'], now(),
      now() + interval '1 day'
    FROM sessions s
    JOIN agent_releases r ON r.id = s.agent_release_id
    JOIN agents a ON a.id = r.agent_id
    WHERE s.id = ${id}`);
  await db.execute(sql`
    INSERT INTO mcp_connection_waits (id, server_id, session_id, turn_sequence,
      requester_user_id, judged_at, since, expires_at)
    VALUES (gen_random_uuid(), ${serverId}::uuid, ${id}, 1, ${ownerId}::uuid,
      now(), now(), now() + interval '1 day')`);

  // A second turn, the first one's continuation.
  const [next] = rowsOf<{ id: number }>(
    await db.execute(sql`
      INSERT INTO turns (session_id, sequence, message, status, started_at,
        ended_at, attempt_id, created_at)
      VALUES (${id}, 2, ${`${words} again`}, 'failed',
        now() - interval '44 days', now() - interval '44 days'
          + interval '30 seconds', ${attemptId}, now() - interval '44 days')
      RETURNING id`),
  );
  await db.execute(sql`
    INSERT INTO turn_continuations (turn_id, parked_turn_id)
    VALUES (${Number(next?.id)}, ${turnId})`);

  // Two checkpoints naming three outputs between them, one of them twice.
  for (const revision of [1, 2]) {
    await db.execute(sql`
      INSERT INTO checkpoints (session_id, revision, manifest_ref,
        manifest_sha256, committed_at)
      VALUES (${id}, ${revision},
        ${`sessions/${sessionId}/checkpoints/${revision}/manifest`},
        ${randomBytes(32).toString("hex")}, now() - interval '44 days')`);
    await db.execute(sql`
      INSERT INTO checkpoint_outputs (session_id, revision, object_key, bytes)
      VALUES (${id}, ${revision}, ${`sessions/${sessionId}/out/a.txt`}, 1000),
        (${id}, ${revision}, ${`sessions/${sessionId}/out/${revision}.txt`},
          250)`);
  }
  await db.execute(sql`
    INSERT INTO checkpoint_output_expiries (session_id, object_key,
      path_sha256, expires_at)
    VALUES (${id}, ${`sessions/${sessionId}/out/a.txt`}, 'path', now())`);
  await db.execute(sql`
    INSERT INTO checkpoint_restore_check (session_id, revision,
      manifest_sha256, candidates_digest, image_digest, image_runtime,
      outcome)
    VALUES (${id}, 1, 'sha', 'candidates', 'image', '{}'::jsonb, 'ok')`);
  await db.execute(sql`
    INSERT INTO checkpoint_bundle_verdicts (session_id, revision,
      verdict_key, prerequisite_revisions)
    VALUES (${id}, 2, 'verdict', ARRAY[1])`);
  await db.execute(sql`
    INSERT INTO checkpoint_file_changes (session_id, revision, position, path,
      additions, deletions, "binary", untracked)
    VALUES (${id}, 2, 0, 'src/a.ts', 3, 1, false, false)`);

  await db.execute(sql`
    INSERT INTO worker_credentials (token_hash, attempt_id, expires_at,
      revoked_at)
    VALUES (${randomBytes(32)}, ${attemptId}, now(), now())`);
  // One launch started for the session, one a pool's that it claimed.
  const launchedId = `exec-${randomUUID()}`;
  await db.execute(sql`
    INSERT INTO worker_launches (execution_id, generation, session_id,
      backend, slot_released_at)
    VALUES (${launchedId}, 1, ${id}, 'local-docker', now()),
      (${executionId}, 1, NULL, 'local-docker', now())`);
  // The plan that launch was used for: kept, naming the launch by id alone.
  await db.execute(sql`
    INSERT INTO launch_plans (session_id, outcome, level, runtime, decided_by,
      installed_standard, installed_highest, worker_launch_id)
    VALUES (${id}, 'launch', 'standard', 'standard', 'agent_setting', true,
      false, ${launchedId})`);
  await db.execute(sql`
    INSERT INTO memory_mounts (attempt_id, document_id, revision, path)
    VALUES (${attemptId}, gen_random_uuid(), 1, 'notes.md')`);

  // A push request the session's turn asked for, and the pull request it
  // opened.
  const pushRequestId = randomUUID();
  const pushReceipt = await receipt(ownerId);
  await db.execute(sql`
    INSERT INTO push_requests (id, owner_id, session_id, repository_id,
      checkpoint_revision, git_commit, target_branch, state, requested_by,
      request_receipt_id, decided_by, decided_at, decision_receipt_id,
      pull_request_intent)
    VALUES (${pushRequestId}::uuid, ${ownerId}, ${id}, 'sample-app', 1,
      ${randomBytes(20).toString("hex")}, ${`agent/${sessionId}`},
      'rejected', '{}'::jsonb, ${pushReceipt}::uuid, '{}'::jsonb, now(),
      ${pushReceipt}::uuid, ${JSON.stringify({ title: words })}::jsonb)`);
  await db.execute(sql`
    INSERT INTO session_pushes (id, owner_id, session_id, turn_sequence,
      request_id, actor, repository_id, ref, commit)
    VALUES (gen_random_uuid(), ${ownerId}, ${id}, 1, ${randomUUID()},
      '{}'::jsonb, 'sample-app', ${`refs/heads/${words}`},
      ${randomBytes(20).toString("hex")})`);
  await db.execute(sql`
    INSERT INTO push_intents (id, owner_id, session_id, turn_id, attempt_id,
      repository_id, target_branch, status, pinned_revision,
      push_request_id, actor)
    VALUES (gen_random_uuid(), ${ownerId}, ${id}, ${turnId}, ${attemptId},
      'sample-app', ${`agent/${sessionId}`}, 'requested', 1,
      ${pushRequestId}::uuid, '{}'::jsonb)`);
  await db.execute(sql`
    INSERT INTO push_follow_ups (push_request_id, session_id, message)
    VALUES (${pushRequestId}::uuid, ${id}, ${words})`);
  await db.execute(sql`
    INSERT INTO session_outcomes (id, session_id, type, url, owner_id,
      repository_id, external_id, state, state_changed_at, metadata,
      receipt_id, created_at)
    VALUES (gen_random_uuid(), ${id}, 'github_pull_request',
      ${`https://example.invalid/pr/${sessionId}`}, ${ownerId}, 'sample-app',
      '7', 'open', now() - interval '44 days',
      ${JSON.stringify({ head: `agent/${sessionId}`, base: "main" })}::jsonb,
      ${pushReceipt}::uuid, now() - interval '44 days')`);
  // The first versions kept the push request on a row of their own table.
  await db.execute(sql`
    UPDATE pull_requests SET push_request_id = ${pushRequestId}::uuid
    WHERE session_id = ${id}`);

  await db.execute(sql`
    INSERT INTO task_thread_mirrors (workspace_id, agent_id,
      installation_id, channel_id, thread_ts, session_id)
    VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'C9',
      ${`${Date.now()}.${randomBytes(3).readUIntBE(0, 3)}`}, ${id})`);
  if (options.thread) {
    await fixtureSessionThread(db, sessionId);
    expect(
      await slackSessionCleanupNotices.tell(db, {
        sessionId,
        noticeId: randomUUID(),
        idleDays: 23,
        deleteAfter: new Date(),
      }),
    ).toBe(true);
  }

  // Rows whose foreign keys name rows no fixture here makes.
  await db.execute(sql`SET session_replication_role = replica`);
  try {
    const workspaceId = randomUUID();
    await db.execute(sql`
      INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
      VALUES (${id}, ${ownerId}, ${workspaceId}::uuid, 'people')`);
    await db.execute(sql`
      INSERT INTO session_share_targets (id, workspace_id, session_id,
        user_id)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, ${id},
        gen_random_uuid())`);
    await db.execute(sql`
      INSERT INTO web_addresses (person_id, session_id, kind, digest)
      VALUES (gen_random_uuid(), ${id}, 'met', ${randomBytes(32)})`);
    // An old web input, which holds a copy of its turn's text.
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, requester_kind, requester_id, turn_id, client_message_id, body,
        slack_mirror)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, gen_random_uuid(),
        gen_random_uuid(), 1, 'user', ${randomUUID()}, ${turnId},
        ${randomUUID()}, ${words},
        ${CONVERSATION_INPUT_SLACK_MIRROR_VALUES[0]})`);
    // One whose text its own turn row holds.
    const inputTurnId = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind,
        requester_id, input_text)
      VALUES (${inputTurnId}::uuid, ${workspaceId}::uuid, gen_random_uuid(),
        gen_random_uuid(), gen_random_uuid(), 'web_input', 'received', 'user',
        ${randomUUID()}, ${words})`);
    await db.execute(sql`
      INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, requester_kind, requester_id, turn_id, client_message_id,
        body_sha256, conversation_turn_id, slack_mirror)
      VALUES (gen_random_uuid(), ${workspaceId}::uuid, gen_random_uuid(),
        gen_random_uuid(), 2, 'user', ${randomUUID()}, ${turnId},
        ${randomUUID()}, ${webInputBodyHash(words)}, ${inputTurnId}::uuid,
        ${CONVERSATION_INPUT_SLACK_MIRROR_VALUES[0]})`);
  } finally {
    await db.execute(sql`SET session_replication_role = origin`);
  }
}

/** How each purged table is asked for a session's rows, where not by session_id. */
const ROWS_OF: Partial<Record<keyof typeof PURGED_BY, (s: Seeded) => SQL>> = {
  pending_requests: (s) => sql`session_id = ${s.sessionId}::uuid
    AND NOT (kind = 'permission' AND (answer ->> 'decision') = 'deny')`,
  session_carried_turns: (s) => sql`session_id = ${s.sessionId}::uuid
    AND (position > 0 OR num_nonnulls(asked, asked_by, answered, sources) > 0)`,
  turn_continuations: (s) => sql`turn_id IN (SELECT t.id FROM turns t
    WHERE t.session_id = ${s.sessionId}::uuid)`,
  assistant_drafts: (s) =>
    sql`${s.sessionId}::uuid IN (from_session_id, to_session_id)`,
  worker_credentials: (s) => sql`attempt_id = ${s.attemptId}`,
  worker_launches: (s) => sql`session_id = ${s.sessionId}::uuid
    OR execution_id = ${s.executionId}`,
  memory_mounts: (s) => sql`attempt_id = ${s.attemptId}`,
  session_ending_notices: (s) => sql`receipt_id IN (
    SELECT e.receipt_id FROM session_endings e
    WHERE e.session_id = ${s.sessionId}::uuid)`,
};

/** The session's rows in each purged table. */
async function purgedRowsOf(s: Seeded): Promise<Record<string, number>> {
  const rows: Record<string, number> = {};
  for (const table of Object.keys(PURGED_BY) as (keyof typeof PURGED_BY)[]) {
    const where = ROWS_OF[table]?.(s) ?? sql`session_id = ${s.sessionId}::uuid`;
    rows[table] = await count(
      sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${where}`,
    );
  }
  return rows;
}

/** The session's rows in the kept tables a purge must not lose one of. */
async function keptRowsOf(s: Seeded): Promise<Record<string, number>> {
  const rows: Record<string, number> = {};
  for (const table of [
    "sessions",
    "turns",
    "attempts",
    "provider_usage",
    "egress_denials",
    "tool_call_audits",
    "authz_decisions",
    "tool_calls",
    "tool_descriptions",
    "pull_requests",
    "session_outcomes",
    "session_links",
    "conversation_inputs",
    "session_cleanups",
    "egress_accesses",
    "launch_plans",
    "inbound_events",
  ]) {
    const column =
      table === "sessions"
        ? sql`id`
        : table === "conversation_inputs"
          ? sql`turn_id`
          : table === "inbound_events"
            ? sql`turn_session_id`
            : sql`session_id`;
    const of =
      table === "conversation_inputs"
        ? sql`${s.turnId}`
        : sql`${s.sessionId}::uuid`;
    rows[table] = await count(
      sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${column} = ${of}`,
    );
  }
  return rows;
}

const withoutReadAt = <T>(value: T): T =>
  JSON.parse(
    JSON.stringify(value, (key, inner) =>
      key === "readAt" ? undefined : inner,
    ),
  );

/**
 * Every figure of use and cost a reader gives, for the session and all,
 * over `period`.
 */
async function figures(s: Seeded, period: { since: Date; until: Date }) {
  const usage = createPostgresUsageReader(db);
  const metrics = await readPlatformMetrics(db, {
    budget: null,
    buckets: [1, 60, 3_600],
    storageLimitBytes: null,
  });
  return withoutReadAt({
    summary: await usage.usageSummary({ kind: "installation" }, period),
    byAgent: await usage.usageSummaryGroups(
      { kind: "installation" },
      period,
      "agent",
    ),
    session: await usage.sessionUsage(s.ownerId, s.sessionId),
    settledTurns: metrics.settledTurns,
    failedTurns: metrics.failedTurns,
    outcomeUnknownTurns: metrics.outcomeUnknownTurns,
    toolCalls: metrics.toolCalls,
    providerUsage: metrics.providerUsage,
    heldRepliesUnanswered: metrics.heldRepliesUnanswered,
    totals: rowsOf(
      await db.execute(sql`
        SELECT to_jsonb(t) AS row FROM provider_usage_totals t
        ORDER BY to_jsonb(t)::text`),
    ),
    outcomes: rowsOf(
      await db.execute(sql`
        SELECT name, outcome, calls FROM tool_call_outcomes
        ORDER BY name, outcome`),
    ),
    ledger: rowsOf(
      await db.execute(sql`
        SELECT cost_usd::text, provider_tokens FROM sessions
        WHERE id = ${s.sessionId}::uuid`),
    ),
  });
}

const storedBytes = () =>
  count(sql`
    SELECT bytes::int AS n FROM storage_usage WHERE scope = 'installation'`);

const keptOutputBytes = () =>
  count(sql`
    SELECT kept_bytes::int AS n FROM checkpoint_output_totals
    WHERE scope = 'installation'`);

/** One run: every session it claims, purged to its end. */
async function run() {
  const { claimed, waiting } = await purge().claim();
  for (const claim of claimed) {
    const rows = await purge().rows(claim.sessionId);
    expect(await purge().finish(claim, { rows, objects: NO_OBJECTS })).toBe(
      true,
    );
  }
  return { claimed, waiting };
}

describe("claiming a deleted session for its purge", () => {
  test("a deleted session is kept whole for seven days: purged at 7 days, not at 6 days 23 hours", async () => {
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId, HOUR);
    const before = await purgedRowsOf(s);

    expect(await run()).toEqual({ claimed: [], waiting: 0 });
    expect(await stateOf(s.sessionId)).toBe("deleted");
    expect(await purgedRowsOf(s)).toEqual(before);

    await pass(HOUR + SECOND);
    expect(await run()).toEqual({
      claimed: [{ sessionId: s.sessionId, takenOver: false }],
      waiting: 0,
    });
    expect(await stateOf(s.sessionId)).toBe("purged");
  });

  test("a session still closing is not purged, nor one still open: it waits", async () => {
    for (const admissionState of ["closing", "paused", "stopped"]) {
      const s = await closedSession();
      await db.execute(sql`
        UPDATE sessions SET admission_state = ${admissionState}::admission_state
        WHERE id = ${s.sessionId}::uuid`);
      await deleted(s.sessionId);
      expect(await run()).toEqual({ claimed: [], waiting: 1 });
      expect(await stateOf(s.sessionId)).toBe("deleted");
      await db.execute(sql`
        DELETE FROM session_cleanups WHERE session_id = ${s.sessionId}::uuid`);
    }
  });

  test("a session whose workspace is still kept is not purged", async () => {
    const s = await closedSession();
    await deleted(s.sessionId);
    await db.execute(sql`
      UPDATE sessions SET workspace_retained_until = now() + interval '1 day'
      WHERE id = ${s.sessionId}::uuid`);
    expect(await run()).toEqual({ claimed: [], waiting: 1 });

    await db.execute(sql`
      UPDATE sessions SET workspace_retained_until = now() - interval '1 second',
        workspace_reclaim_id = ${randomUUID()}
      WHERE id = ${s.sessionId}::uuid`);
    expect(await run()).toEqual({ claimed: [], waiting: 1 });
    expect(await stateOf(s.sessionId)).toBe("deleted");

    await db.execute(sql`
      UPDATE sessions SET workspace_reclaim_id = NULL
      WHERE id = ${s.sessionId}::uuid`);
    expect((await run()).claimed).toHaveLength(1);
  });

  test("a deleted session something keeps is not purged, whatever keeps it; a push request an earlier version left undecided keeps none", async () => {
    const undecided = await closedSession();
    const pushReceipt = await receipt(undecided.ownerId);
    await db.execute(sql`
      INSERT INTO push_requests (id, owner_id, session_id, repository_id,
        checkpoint_revision, git_commit, target_branch, requested_by,
        request_receipt_id)
      VALUES (gen_random_uuid(), ${undecided.ownerId},
        ${undecided.sessionId}::uuid, 'sample-app', 1,
        ${randomBytes(20).toString("hex")},
        ${`agent/${undecided.sessionId}`}, '{}'::jsonb,
        ${pushReceipt}::uuid)`);
    const launched = await closedSession();
    await db.execute(sql`
      INSERT INTO worker_launches (execution_id, generation, session_id,
        backend)
      VALUES (${`exec-${randomUUID()}`}, 1, ${launched.sessionId}::uuid,
        'local-docker')`);
    const unanswered = await closedSession();
    await fixtureUnansweredInput(
      db,
      unanswered.sessionId,
      new Date(Date.now() + DAY),
    );
    // Hidden while its days ran; one hidden once they were over is not kept.
    const hidden = await closedSession();
    const hiddenId = randomUUID();
    await insertHiddenConversation(db, {
      id: hiddenId,
      workspaceId: randomUUID(),
      sessionId: hidden.sessionId,
      topicId: null,
      thread: null,
      reason: "other",
      userId: null,
      saw: false,
      at: new Date(Date.now() - DAY),
    });
    await putAway(db, {
      cause: "person_hid",
      hiddenId,
      sessions: [{ sessionId: hidden.sessionId, relation: "own" }],
    });
    const kept = [launched, unanswered, hidden];
    for (const s of [undecided, ...kept]) await deleted(s.sessionId);

    expect(await run()).toEqual({
      claimed: [{ sessionId: undecided.sessionId, takenOver: false }],
      waiting: 3,
    });
    for (const s of kept) {
      expect(await stateOf(s.sessionId)).toBe("deleted");
    }
  });

  test("one whose thread is not told yet is not purged, however long ago it was booked", async () => {
    const s = await closedSession();
    await deleted(s.sessionId);
    const notice = (state: "pending" | "sent") =>
      db.execute(sql`
        UPDATE session_cleanups SET slack_notice = ${state}
        WHERE session_id = ${s.sessionId}::uuid`);
    await notice("pending");
    // It takes no place in the run's list either, which another then misses.
    const looked = spyOn(db, "transaction");
    expect(await purge().claim()).toEqual({ claimed: [], waiting: 0 });
    expect(looked).not.toHaveBeenCalled();
    await notice("sent");
    expect((await purge().claim()).claimed).toHaveLength(1);
  });

  test("nor is one whose thread is to be told again since the run listed it", async () => {
    for (const s of [await closedSession(), await closedSession()]) {
      await deleted(s.sessionId);
    }
    // As the first of the two is taken, the other's notice is open again.
    const meanwhile = purge({
      ...heard,
      heard: async (tx, sessionId) => {
        await tx.execute(sql`
          UPDATE session_cleanups SET slack_notice = 'pending'
          WHERE session_id <> ${sessionId}::uuid`);
        return true;
      },
    });
    expect((await meanwhile.claim()).claimed).toHaveLength(1);
  });

  test("two runs at once claim a session once", async () => {
    const s = await closedSession();
    await deleted(s.sessionId);
    const [one, other] = await Promise.all([purge().claim(), purge().claim()]);
    expect([...one.claimed, ...other.claimed]).toEqual([
      { sessionId: s.sessionId, takenOver: false },
    ]);
  });

  test("a claim 14 minutes old is left to its run, and one 15 minutes old is taken over", async () => {
    const s = await closedSession();
    await deleted(s.sessionId);
    expect((await purge().claim()).claimed).toHaveLength(1);

    await pass(14 * MINUTE);
    expect(await purge().claim()).toEqual({ claimed: [], waiting: 0 });

    await pass(MINUTE + SECOND);
    expect(await purge().claim()).toEqual({
      claimed: [{ sessionId: s.sessionId, takenOver: true }],
      waiting: 0,
    });
    // Taken over a moment ago: the next run leaves it again.
    expect((await purge().claim()).claimed).toEqual([]);
  });

  test("who could read the session is written down as its purge begins, on every way to one, and stays once its share is gone", async () => {
    const share = async (s: Seeded, scope: string | null) => {
      await db.execute(sql`
        DELETE FROM session_shares WHERE session_id = ${s.sessionId}::uuid`);
      if (scope === null) return;
      await db.execute(sql`SET session_replication_role = replica`);
      await db.execute(sql`
        INSERT INTO session_shares (session_id, owner_id, workspace_id, scope)
        VALUES (${s.sessionId}::uuid, ${s.ownerId}, ${randomUUID()}::uuid,
          ${scope})`);
      await db.execute(sql`SET session_replication_role = origin`);
    };
    const written = async (s: Seeded) =>
      rowsOf<{ share_scope: string | null }>(
        await db.execute(sql`
          SELECT share_scope FROM session_cleanups
          WHERE session_id = ${s.sessionId}::uuid`),
      )[0]?.share_scope;
    const again = (s: Seeded) =>
      purgeSessionAgain(db, {
        v: 1,
        id: randomUUID(),
        kind: "session_purged",
        session_id: s.sessionId,
      });

    const [waited, unshared, restored, noticed] = [
      await closedSession(),
      await closedSession(),
      await closedSession(),
      await closedSession(),
    ];
    await share(waited, "private_channel");
    await share(restored, "people");
    await share(noticed, "private");
    for (const s of [waited, unshared, noticed]) await deleted(s.sessionId);
    expect(await written(waited)).toBeNull();

    await again(restored);
    await again(noticed);
    expect((await purge().claim()).claimed).toHaveLength(4);
    const all = async () => [
      await written(waited),
      await written(unshared),
      await written(restored),
      await written(noticed),
    ];
    const scopes = ["private_channel", "workspace", "people", "private"];
    expect(await all()).toEqual(scopes);

    // Stopped once the shares had gone, and taken over.
    for (const s of [waited, restored, noticed]) await share(s, null);
    await pass(15 * MINUTE + SECOND);
    for (const s of [restored, noticed]) await again(s);
    expect((await run()).claimed).toHaveLength(4);
    expect(await all()).toEqual(scopes);
  });

  test("the rows of a session not being purged are refused, and none goes", async () => {
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId);
    const before = await purgedRowsOf(s);
    await expect(purge().rows(s.sessionId)).rejects.toThrow(
      "the session is not being purged",
    );
    await expect(purge().rows(randomUUID())).rejects.toThrow(
      "the session is not being purged",
    );
    expect(await purgedRowsOf(s)).toEqual(before);
  });

  test("a purge without its surface's part is refused before any statement", () => {
    expect(() =>
      createPostgresSessionPurge(
        db,
        "disabled",
        slackSessionCloseParticipation,
        undefined as unknown as SessionPurgeParticipation,
      ),
    ).toThrow("a session purge needs its surface's part");
  });
});

describe("the rows of a purged session", () => {
  test("no row of the session is left in a purged table, and another session's rows stay", async () => {
    const s = await closedSession();
    const other = await closedSession();
    await fill(s);
    await fill(other, { thread: false });
    await deleted(s.sessionId);
    const before = await purgedRowsOf(s);
    const untouched = await purgedRowsOf(other);
    // The fixture leaves no purged table of the session empty.
    expect(Object.entries(before).filter(([, rows]) => rows === 0)).toEqual([]);

    await run();
    expect(
      Object.entries(await purgedRowsOf(s)).filter(([, rows]) => rows > 0),
    ).toEqual([]);
    expect(await purgedRowsOf(other)).toEqual(untouched);
    // Which session it carried on is still told, on one row.
    expect(
      await count(sql`SELECT count(*)::int AS n FROM session_carried_turns
        WHERE session_id = ${s.sessionId}::uuid`),
    ).toBe(1);
  });

  test("a kept table loses no row, and the sessions row stays", async () => {
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId);
    const before = await keptRowsOf(s);
    expect(before).toMatchObject({
      sessions: 1,
      turns: 2,
      attempts: 1,
      egress_accesses: 1,
      egress_denials: 1,
      tool_call_audits: 1,
      authz_decisions: 1,
      launch_plans: 1,
      inbound_events: 1,
    });
    await run();
    expect(await keptRowsOf(s)).toEqual(before);
  });

  test("a launch plan stays with the id of its launch, whose row the purge deleted", async () => {
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId);
    const named = async () =>
      rowsOf<{ worker_launch_id: string }>(
        await db.execute(sql`
          SELECT worker_launch_id FROM launch_plans
          WHERE session_id = ${s.sessionId}::uuid`),
      ).map((row) => row.worker_launch_id);
    const [launchedId] = await named();
    expect(launchedId).toStartWith("exec-");
    await run();
    expect(await named()).toEqual([launchedId ?? ""]);
    expect(
      await count(
        sql`SELECT count(*)::int AS n FROM worker_launches
            WHERE execution_id = ${launchedId ?? ""}`,
      ),
    ).toBe(0);
  });

  describe("its refusals", () => {
    /** The workspace and agent the session's release names, as the reads join them. */
    async function workspaceAndAgentOf(s: Seeded) {
      const [row] = rowsOf<{ workspace_id: string | null; agent_id: string }>(
        await db.execute(sql`
          SELECT s.workspace_id, r.agent_id FROM sessions s
          JOIN agent_releases r ON r.id = s.agent_release_id
          WHERE s.id = ${s.sessionId}::uuid`),
      );
      if (!row) throw new Error("no release");
      if (row.workspace_id !== null) {
        return { workspaceId: row.workspace_id, agentId: row.agent_id };
      }
      const [agent] = rowsOf<{ workspace_id: string }>(
        await db.execute(sql`
          SELECT workspace_id FROM agents WHERE id = ${row.agent_id}::uuid`),
      );
      if (!agent) throw new Error("no agent");
      await db.execute(sql`
        UPDATE sessions SET workspace_id = ${agent.workspace_id}::uuid
        WHERE id = ${s.sessionId}::uuid`);
      return { workspaceId: agent.workspace_id, agentId: row.agent_id };
    }

    const refusedDaysAgo = (s: Seeded, host: string, days: number) =>
      db.execute(sql`
        INSERT INTO egress_denials (id, session_id, attempt_id, turn_id, host,
          port, created_at)
        VALUES (gen_random_uuid(), ${s.sessionId}::uuid, ${s.attemptId},
          ${s.turnId}, ${host}, 443,
          now() - make_interval(days => ${days}::int))`);

    test("still read as an agent's and a workspace's refused addresses once the session is purged", async () => {
      const s = await closedSession();
      await fill(s);
      await deleted(s.sessionId);
      const { workspaceId, agentId } = await workspaceAndAgentOf(s);
      const read = createPostgresEgressDenialRead(db);
      const viewer = { userId: null, apiKeyId: null, agentIds: [agentId] };
      const before = await read.summaries({ workspaceId, viewer, limit: 10 });
      expect(before?.items).toEqual([
        expect.objectContaining({
          agent_id: agentId,
          host: "example.invalid",
          port: 443,
        }),
      ]);
      // No one views a deleted session, so no turn of it is counted.
      expect(before?.items[0]).not.toHaveProperty("denied_turns");

      await run();
      expect(await read.summaries({ workspaceId, viewer, limit: 10 })).toEqual(
        before,
      );
      expect(
        await read.summaries({ workspaceId, agentId, viewer, limit: 10 }),
      ).toEqual(before);
    });

    test("stay past the workspace's audit retention once the session is purged", async () => {
      const s = await closedSession();
      await fill(s);
      await deleted(s.sessionId);
      await refusedDaysAgo(s, "old.invalid", 100);
      await run();
      expect(await stateOf(s.sessionId)).toBe("purged");
      expect(
        rowsOf<{ host: string }>(
          await db.execute(sql`
            SELECT host FROM egress_denials
            WHERE session_id = ${s.sessionId}::uuid ORDER BY host`),
        ).map((row) => row.host),
      ).toEqual(["example.invalid", "old.invalid"]);
    });

    test("are not counted among the rows its receipt says the purge deleted", async () => {
      const refused = await closedSession();
      const plain = await closedSession();
      await fill(refused, { thread: false });
      await fill(plain, { thread: false });
      await refusedDaysAgo(refused, "a.invalid", 1);
      await refusedDaysAgo(refused, "b.invalid", 1);
      await deleted(refused.sessionId);
      await deleted(plain.sessionId);

      const other = new Map<string, number>();
      for (const claim of (await purge().claim()).claimed) {
        other.set(claim.sessionId, (await purge().rows(claim.sessionId)).other);
      }
      expect(other.get(refused.sessionId)).toBe(other.get(plain.sessionId));
      expect(
        await count(sql`
          SELECT count(*)::int AS n FROM egress_denials
          WHERE session_id = ${refused.sessionId}::uuid`),
      ).toBe(3);
    });
  });

  test("usage and cost of a purged session read as before", async () => {
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId);
    const period = {
      since: new Date(Date.now() - 400 * DAY),
      until: new Date(Date.now() + DAY),
    };
    const before = await figures(s, period);
    // The fixture is read: the cost is there, a call counts as denied.
    expect(before.ledger).toEqual([
      { cost_usd: "1.750000", provider_tokens: 260 },
    ]);
    expect(before.toolCalls).toContainEqual(
      expect.objectContaining({ name: "Bash", outcome: "denied", count: 1 }),
    );
    expect(before.session).toMatchObject({ reportedTurnCount: 1 });

    await run();
    expect(await figures(s, period)).toEqual(before);
  });

  test("the skeleton holds nothing a person or the model wrote", async () => {
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId);
    const holding = (table: string, where: SQL) =>
      count(sql`
        SELECT count(*)::int AS n FROM ${sql.identifier(table)} t
        WHERE ${where} AND to_jsonb(t)::text LIKE ${`%${words}%`}`);
    const of = sql`t.session_id = ${s.sessionId}::uuid`;
    expect(await holding("turns", of)).toBe(2);
    expect(await holding("pending_requests", of)).toBe(3);
    // A web message's words: an old input's own copy, and a turn row's.
    const inputs = sql`t.turn_id = ${s.turnId}`;
    const inputTurns = sql`t.id IN (SELECT conversation_turn_id
      FROM conversation_inputs WHERE turn_id = ${s.turnId})`;
    expect(await holding("conversation_inputs", inputs)).toBe(1);
    expect(await holding("conversation_turns", inputTurns)).toBe(1);

    await run();
    expect(await holding("sessions", sql`t.id = ${s.sessionId}::uuid`)).toBe(0);
    expect(await holding("turns", of)).toBe(0);
    expect(await holding("pending_requests", of)).toBe(0);
    expect(await holding("conversation_inputs", inputs)).toBe(0);
    expect(await holding("conversation_turns", inputTurns)).toBe(0);

    expect(
      rowsOf(
        await db.execute(sql`
          SELECT sequence, message, status, result_json, slack_message,
            trace_context, sources, requester_auth, started_at IS NOT NULL AS timed
          FROM turns WHERE session_id = ${s.sessionId}::uuid
          ORDER BY sequence`),
      ),
    ).toEqual([
      {
        sequence: 1,
        message: "",
        status: "completed",
        result_json: { cost_usd: 0.25 },
        slack_message: null,
        trace_context: null,
        // It had sources, which the purge emptied: no set of none.
        sources: { direct: [], inherited: [], overflow: true },
        requester_auth: null,
        timed: true,
      },
      {
        sequence: 2,
        message: "",
        status: "failed",
        result_json: null,
        slack_message: null,
        trace_context: null,
        sources: null,
        requester_auth: null,
        timed: true,
      },
    ]);
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT kind, payload, input_hash, answer, answered_by, tool,
            checkpoint_ref, tool_use_id IS NOT NULL AS names_its_call
          FROM pending_requests WHERE session_id = ${s.sessionId}::uuid`),
      ),
    ).toEqual([
      {
        kind: "permission",
        payload: {},
        input_hash: "",
        answer: { decision: "deny" },
        answered_by: null,
        tool: "Bash",
        checkpoint_ref: null,
        names_its_call: true,
      },
    ]);
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT title, claude_session_id, task_request,
            runtime_spec, spec_source, spec_source_digest, spec_digest,
            platform_prompt, checkpoint_revision, owner_id, model,
            cost_usd::text, admission_state, repository_mode,
            repo_url IS NOT NULL AS names_its_repository
          FROM sessions WHERE id = ${s.sessionId}::uuid`),
      ),
    ).toEqual([
      {
        title: null,
        claude_session_id: null,
        task_request: null,
        runtime_spec: null,
        spec_source: null,
        spec_source_digest: null,
        spec_digest: null,
        platform_prompt: null,
        checkpoint_revision: null,
        owner_id: s.ownerId,
        model: expect.any(String),
        cost_usd: "1.750000",
        admission_state: "closed",
        repository_mode: "repository",
        names_its_repository: true,
      },
    ]);
    expect(
      rowsOf(
        await db.execute(sql`
          SELECT i.body, t.input_text FROM conversation_inputs i
          LEFT JOIN conversation_turns t ON t.id = i.conversation_turn_id
          WHERE i.turn_id = ${s.turnId} ORDER BY i.seq`),
      ),
    ).toEqual([
      { body: "", input_text: null },
      { body: null, input_text: "" },
    ]);
  });

  test("a reason column keeps the platform's codes and loses words written there", async () => {
    const coded = await closedSession();
    const worded = await closedSession();
    for (const s of [coded, worded]) {
      await fill(s, { thread: false });
      await db.execute(sql`
        INSERT INTO turns (session_id, sequence, message, status, started_at,
          ended_at, attempt_id, created_at)
        SELECT session_id, 3, message, status, started_at, ended_at,
          attempt_id, created_at
        FROM turns WHERE session_id = ${s.sessionId}::uuid AND sequence = 2`);
      await deleted(s.sessionId);
    }
    const reasons = (
      s: Seeded,
      turn: [string, string, string],
      session: string,
    ) =>
      db.execute(sql`
        WITH turned AS (
          UPDATE turns SET terminal_reason = CASE sequence
            WHEN 1 THEN ${turn[0]} WHEN 2 THEN ${turn[1]} ELSE ${turn[2]} END
          WHERE session_id = ${s.sessionId}::uuid RETURNING 1)
        UPDATE sessions SET restore_failure_count = 1,
          restore_failure_reason = ${session},
          execution_revoked_at = now() - interval '44 days',
          execution_revoked_reason = ${session}
        WHERE id = ${s.sessionId}::uuid`);
    await reasons(
      coded,
      [
        TURN_RAN_LONG_REASON,
        TURN_EMERGENCY_STOPPED_REASON,
        TURN_WORKER_GONE_REASON,
      ],
      INCOMPATIBLE_CHECKPOINT_REASON,
    );
    await reasons(
      worded,
      [
        `${words}: what the engine said`,
        `${words}: a worker's account`,
        `${words}: a lost worker's account`,
      ],
      `${words}: why an operator stopped it`,
    );
    const period = {
      since: new Date(Date.now() - 400 * DAY),
      until: new Date(Date.now() + DAY),
    };
    const before = [
      await figures(coded, period),
      await figures(worded, period),
    ];
    const left = async (s: Seeded) => ({
      turns: rowsOf(
        await db.execute(sql`
          SELECT terminal_reason FROM turns
          WHERE session_id = ${s.sessionId}::uuid ORDER BY sequence`),
      ),
      session: rowsOf(
        await db.execute(sql`
          SELECT restore_failure_reason, execution_revoked_reason,
            execution_revoked_at IS NOT NULL AS revoked
          FROM sessions WHERE id = ${s.sessionId}::uuid`),
      ),
    });

    await run();
    expect(await left(coded)).toEqual({
      turns: [
        { terminal_reason: TURN_RAN_LONG_REASON },
        { terminal_reason: TURN_EMERGENCY_STOPPED_REASON },
        { terminal_reason: TURN_WORKER_GONE_REASON },
      ],
      // An operator's revocation is words whatever they say.
      session: [
        {
          restore_failure_reason: INCOMPATIBLE_CHECKPOINT_REASON,
          execution_revoked_reason: "",
          revoked: true,
        },
      ],
    });
    expect(await left(worded)).toEqual({
      turns: [
        { terminal_reason: null },
        { terminal_reason: null },
        { terminal_reason: null },
      ],
      session: [
        {
          restore_failure_reason: null,
          execution_revoked_reason: "",
          revoked: true,
        },
      ],
    });
    expect([
      await figures(coded, period),
      await figures(worded, period),
    ]).toEqual(before);
  });

  test("the stored bytes fall by the text emptied and the outputs no longer kept, once", async () => {
    const other = await closedSession();
    await fill(other, { thread: false });
    const bytesBefore = await storedBytes();
    const outputsBefore = await keptOutputBytes();
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId);
    const text =
      Buffer.byteLength("first input") + Buffer.byteLength(`${words} again`);
    // The counter is the bytes the turns hold, before the purge and after.
    const counted = async () => {
      const check = await checkStorageCounter(db, { timeoutMs: 10_000 });
      if (check.outcome !== "checked") throw new Error(check.outcome);
      expect(check.counterBytes).toBe(check.actualBytes);
      return check.counterBytes;
    };
    expect(await counted()).toBe(bytesBefore + text);
    // Two outputs of 250 and one of 1,000 that both checkpoints name.
    expect(await keptOutputBytes()).toBe(outputsBefore + 1_500);

    const [claim] = (await purge().claim()).claimed;
    if (!claim) throw new Error("not claimed");
    await purge().rows(s.sessionId);
    expect(await counted()).toBe(bytesBefore);
    expect(await keptOutputBytes()).toBe(outputsBefore);

    // Run again, as a run that takes it over would: nothing more is given back.
    await purge().rows(s.sessionId);
    expect(await counted()).toBe(bytesBefore);
    expect(await keptOutputBytes()).toBe(outputsBefore);
  });

  test("a pull request the session opened stays listed, no longer naming its push request once the purge ends; another session's still does", async () => {
    const other = await closedSession();
    await fill(other, { thread: false });
    const s = await closedSession();
    await fill(s);
    const url = `https://example.invalid/pr/${s.sessionId}`;
    // Another whose state was never read is kept as any is.
    await db.execute(sql`
      INSERT INTO session_outcomes (id, session_id, type, url, owner_id, state,
        state_changed_at, metadata)
      SELECT gen_random_uuid(), session_id, 'github_pull_request_unread',
        url || '/unread', owner_id, state, state_changed_at, metadata
      FROM session_outcomes WHERE session_id = ${s.sessionId}::uuid AND url = ${url}`);
    await deleted(s.sessionId);
    const kept = async () =>
      rowsOf(
        await db.execute(sql`
          SELECT type, url, metadata FROM session_outcomes
          WHERE session_id = ${s.sessionId}::uuid ORDER BY url`),
      );
    const before = await kept();
    expect(before).toMatchObject([
      { type: "github_pull_request", url },
      { type: "github_pull_request_unread", url: `${url}/unread` },
    ]);

    const requestOf = async ({ sessionId }: Seeded) =>
      rowsOf(
        await db.execute(sql`
          SELECT url, push_request_id, number FROM pull_requests
          WHERE session_id = ${sessionId}::uuid`),
      );
    const named = [{ push_request_id: expect.any(String) }];
    const [claim] = (await purge().claim()).claimed;
    if (!claim) throw new Error("not claimed");
    expect(await requestOf(s)).toMatchObject(named);
    const rows = await purge().rows(s.sessionId);
    await purge().finish(claim, { rows, objects: NO_OBJECTS });
    expect(await kept()).toEqual(before);
    expect(await requestOf(s)).toEqual([
      { url, push_request_id: null, number: 7 },
    ]);
    expect(await requestOf(other)).toMatchObject(named);
  });

  test("a session with more events than one statement takes loses them all", async () => {
    const s = await closedSession();
    await deleted(s.sessionId);
    const events = SESSION_PURGE_ROWS_PER_STATEMENT + 1;
    await db.execute(sql`
      INSERT INTO events (session_id, type, payload)
      SELECT ${s.sessionId}::uuid, 'assistant', '{}'::jsonb
      FROM generate_series(1, ${events}::int)`);
    await purge().claim();
    expect((await purge().rows(s.sessionId)).events).toBe(events);
    expect(
      await count(sql`
        SELECT count(*)::int AS n FROM events
        WHERE session_id = ${s.sessionId}::uuid`),
    ).toBe(0);
  });
});

describe("ending a purge", () => {
  test("its receipt names the system, the times and the counts, and nothing a person wrote", async () => {
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId);
    const [claim] = (await purge().claim()).claimed;
    if (!claim) throw new Error("not claimed");
    const rows = await purge().rows(s.sessionId);
    expect(rows).toMatchObject({ events: 3, turns: 2, checkpoints: 2 });
    expect(rows.other).toBeGreaterThan(20);
    expect(
      await purge().finish(claim, {
        rows,
        objects: { objects: 4, archiveObjects: 1, objectsLeft: "not_counted" },
      }),
    ).toBe(true);

    const [row] = rowsOf<{
      state: string;
      deleted_at: Date | string;
      purged_at: Date | string;
    }>(
      await db.execute(sql`
        SELECT state, deleted_at, purged_at FROM session_cleanups
        WHERE session_id = ${s.sessionId}::uuid`),
    );
    expect(row?.state).toBe("purged");
    const receipts = await receiptsOf(s.sessionId);
    expect(receipts).toEqual([
      {
        status: "succeeded",
        actor: null,
        result: {
          cause: "unused",
          by: "inactive_cleanup",
          deleted_at: new Date(row?.deleted_at ?? 0).toISOString(),
          purged_at: new Date(row?.purged_at ?? 0).toISOString(),
          taken_over: false,
          events: 3,
          turns: 2,
          checkpoints: 2,
          other_rows: rows.other,
          objects: 4,
          archive_objects: 1,
          objects_left: "not_counted",
        },
      },
    ]);
    expect(JSON.stringify(receipts)).not.toContain(words);
  });

  test("a purge ended twice writes one receipt", async () => {
    const s = await closedSession();
    await deleted(s.sessionId);
    const [claim] = (await purge().claim()).claimed;
    if (!claim) throw new Error("not claimed");
    const rows = await purge().rows(s.sessionId);
    const done = { rows, objects: NO_OBJECTS };
    expect(
      await Promise.all([
        purge().finish(claim, done),
        purge().finish(claim, done),
      ]),
    ).toEqual([true, false]);
    expect(await purge().finish(claim, done)).toBe(false);
    expect(await receiptsOf(s.sessionId)).toHaveLength(1);
  });

  test("a purge stopped before its last step leaves no receipt and is finished by the next run with one", async () => {
    const s = await closedSession();
    await fill(s);
    await deleted(s.sessionId);
    const whole = await closedSession();
    await fill(whole, { thread: false });

    // The first run stops part way: its surface's part fails.
    const stopping: SessionPurgeParticipation = {
      heard: async () => true,
      async begin() {},
      async clear() {
        throw new Error("stopped");
      },
      async purged() {},
    };
    const [claim] = (await purge(stopping).claim()).claimed;
    if (!claim) throw new Error("not claimed");
    await expect(purge(stopping).rows(s.sessionId)).rejects.toThrow("stopped");
    expect(await stateOf(s.sessionId)).toBe("purging");
    expect(await receiptsOf(s.sessionId)).toEqual([]);

    // The next run leaves it while the claim stands, then takes it over.
    expect(await run()).toEqual({ claimed: [], waiting: 0 });
    await pass(15 * MINUTE + SECOND);
    expect(await run()).toEqual({
      claimed: [{ sessionId: s.sessionId, takenOver: true }],
      waiting: 0,
    });

    expect(await stateOf(s.sessionId)).toBe("purged");
    expect(
      Object.entries(await purgedRowsOf(s)).filter(([, rows]) => rows > 0),
    ).toEqual([]);
    const receipts = await receiptsOf(s.sessionId);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.result).toMatchObject({ taken_over: true, turns: 2 });
    // And the same as a purge that never stopped leaves: an untouched
    // session's rows are all still there.
    expect(
      Object.values(await purgedRowsOf(whole)).filter((rows) => rows > 0)
        .length,
    ).toBeGreaterThan(25);
  });

  test("a purged session is not claimed again", async () => {
    const s = await closedSession();
    await deleted(s.sessionId);
    expect((await run()).claimed).toHaveLength(1);
    await pass(30 * DAY);
    expect(await run()).toEqual({ claimed: [], waiting: 0 });
    expect(await receiptsOf(s.sessionId)).toHaveLength(1);
  });
});
