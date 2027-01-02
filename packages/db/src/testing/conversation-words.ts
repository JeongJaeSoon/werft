// Test fixtures only: a word put wherever a conversation's words are kept.
import { randomBytes, randomUUID } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { createPostgresSessionPushes } from "../action/session-pushes.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import { inputReceiptError } from "../sessions/finalize-terminal.ts";
import { insertSystemReceipt } from "../sessions/receipt-writes.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  besideAgent,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
} from "./hiding.ts";
import { idOf } from "./people.ts";
import { routineInput } from "./routines.ts";

/**
 * Puts `word` in each row the conversation's own words may be in: the turn,
 * messages, proposals, posts and session, and for a thread the channel's
 * summary, its introduction and a failed event as well. A second summary line
 * and judgment are of the thread `besideTs` too.
 */
export async function putWords(
  db: Database,
  world: HidingWorld,
  topic: HidingTopic,
  word: string,
  at?: { threadTs: string; besideTs: string },
): Promise<void> {
  const { topicId, turnId, sessionId, conversationId } = topic;
  const run = (statement: SQL) => db.execute(statement);
  const own = sql`${world.workspaceId}::uuid, ${world.agentId}::uuid`;
  const said = JSON.stringify({ text: word });
  await run(sql`
    UPDATE conversation_turns SET answer_text = ${word},
      decision_reason = ${word} WHERE id = ${turnId}::uuid`);
  await run(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id,
      input_text)
    VALUES (gen_random_uuid(), ${own}, ${conversationId}::uuid,
      ${topicId}::uuid, 'web_input', 'received', 'user', ${randomUUID()},
      ${word})`);
  await run(sql`
    UPDATE turns SET message = ${word}, edited_message = ${word},
      terminal_reason = ${word},
      talk_before = ${said}::jsonb, result_json = ${said}::jsonb WHERE session_id = ${sessionId}::uuid`);
  await run(sql`
    UPDATE sessions SET title = ${word}, task_request = ${said}::jsonb,
      task_interpretation = ${said}::jsonb, restore_failure_reason = ${word},
      checkpoint_pending_cause = ${JSON.stringify({ kind: "nested_repository", path: word })}::jsonb
    WHERE id = ${sessionId}::uuid`);
  await failed(db, world, sessionId, word);
  await run(sql`
    INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
      topic_id, turn_id, source_ts, draft, state, expires_at)
    VALUES (gen_random_uuid(), ${own}, ${conversationId}::uuid,
      ${topicId}::uuid, ${turnId}::uuid, '1700000000.000001', ${said}::jsonb,
      'open', now() + interval '1 day')`);
  await run(sql`
    INSERT INTO routine_proposals (id, workspace_id, agent_id,
      conversation_id, topic_id, turn_id, installation_id, channel_id, draft,
      state, expires_at)
    VALUES (gen_random_uuid(), ${own}, ${conversationId}::uuid,
      ${topicId}::uuid, ${turnId}::uuid, ${world.installationId}::uuid,
      ${HIDING_CHANNEL}, ${said}::jsonb, 'open', now() + interval '1 day')`);
  await run(sql`
    INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
      root_kind, connection_id, path, model, max_tokens, max_request_bytes,
      expires_at, state, exchange_id, started_at, ended_at, usage, cost_usd,
      tokens, call_key, call_class, attempt, conversation_id, topic_id,
      conversation_turn_id)
    VALUES (gen_random_uuid(), ${own}, ${Buffer.from(turnId)}, 'none', 'c',
      '/v1/messages', 'm', 1, 1, now(), 'settled', ${randomUUID()}, now(),
      now(), '{}'::jsonb, 0.5, 10, ${`${turnId}:m2`}, 'm2', 1,
      ${conversationId}::uuid, ${topicId}::uuid, ${turnId}::uuid)`);

  for (const [decision, column] of [
    ["propose_task", sql`task_draft`],
    ["propose_routine", sql`routine_draft`],
  ] as const) {
    await run(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind,
        requester_id, ended_at, decision, ${column})
      VALUES (gen_random_uuid(), ${own}, ${conversationId}::uuid,
        ${topicId}::uuid, 'm2', 'decided', 'user', ${randomUUID()}, now(),
        ${decision}, ${said}::jsonb)`);
  }
  await run(sql`
    INSERT INTO web_task_drafts (turn_id, body, sources, accepted_body,
      accepted_at)
    VALUES (${turnId}::uuid, ${word}, '{}'::jsonb, ${word}, now())`);
  await run(sql`
    INSERT INTO conversation_turn_repository_reads (turn_id, repository, kind,
      path, commit_sha)
    VALUES (${turnId}::uuid, 'acme/app', 'file', ${`docs/${word}.md`},
      ${randomBytes(20).toString("hex")})`);
  await run(sql`
    INSERT INTO agent_waits (id, workspace_id, agent_id, session_id,
      armed_turn_sequence, target_kind, repository_id, pull_request_number,
      note, state, asked_by_kind, asked_by_id, expires_at)
    VALUES (gen_random_uuid(), ${own}, ${sessionId}::uuid, 1, 'pr_checks',
      'acme/app', 1, ${word}, 'waiting', 'user', ${randomUUID()},
      now() + interval '1 day')`);
  await run(sql`
    INSERT INTO agent_waits (id, workspace_id, agent_id, session_id,
      armed_turn_sequence, target_kind, repository_id, pull_request_number,
      note, state, asked_by_kind, asked_by_id, expires_at, end_reason,
      ended_at)
    VALUES (gen_random_uuid(), ${own}, ${sessionId}::uuid, 1, 'pr_merged',
      'acme/app', 2, ${word}, 'ended', 'user', ${randomUUID()},
      now() + interval '1 day', 'restarted', now())`);
  await run(sql`
    INSERT INTO session_forks (id, owner_id, request_key, source_session_id,
      source_revision, source_manifest_ref, source_manifest_sha256,
      source_manifest_version, first_input, requested_by)
    VALUES (gen_random_uuid(), ${world.workspaceId}, ${randomUUID()},
      ${sessionId}::uuid, 1, 'ref', 'digest', '1', ${word},
      gen_random_uuid())`);
  await run(sql`
    INSERT INTO memory_dropped_paths (session_id, path)
    VALUES (${sessionId}::uuid, ${`notes/${word}.md`})`);
  await run(sql`
    WITH folder AS (
      INSERT INTO memory_folders (workspace_id, agent_id, kind, key,
        slack_team_id, channel_id)
      SELECT ${own}, 'channel', 'channel:T1:' || c, 'T1', c
      FROM (SELECT gen_random_uuid()::text AS c) made RETURNING id)
    INSERT INTO memory_unsaved_files (session_id, path, folder_id, reason,
      lines, attempt_id)
    SELECT ${sessionId}::uuid, ${`notes/${word}.md`}, id, 'path', '{}', 'att'
    FROM folder`);
  await run(sql`
    INSERT INTO memory_harvest_refusals (workspace_id, agent_id, path,
      body_sha256, reason, session_id)
    VALUES (${own}, ${`notes/${word}.md`}, ${randomBytes(32).toString("hex")},
      'path', ${sessionId}::uuid)`);
  await run(sql`
    INSERT INTO memory_harvest_answers (session_id, turn_id, request_sha256,
      answer)
    SELECT t.session_id, t.id, ${randomBytes(32).toString("hex")},
      ${JSON.stringify([{ path: `notes/${word}.md`, outcome: "refused" }])}::jsonb
    FROM turns t WHERE t.session_id = ${sessionId}::uuid LIMIT 1`);
  await achieved(db, world, sessionId, word);
  for (const [columns, values] of [
    [sql`giver_session_id, giver_turn_sequence`, sql`${sessionId}::uuid, 1`],
    [
      sql`giver_topic_id, giver_turn_id, giver_source_ts, conversation_id`,
      sql`${topicId}::uuid, ${turnId}::uuid, '1700000000.000001',
        ${conversationId}::uuid`,
    ],
  ] as const) {
    await handedOn(db, world, { columns, values }, word);
  }

  const webInput = randomUUID();
  await run(sql`
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
      seq, requester_kind, requester_id, client_message_id, slack_mirror, body)
    VALUES (${webInput}::uuid, ${own}, ${topicId}::uuid, 1, 'user',
      ${randomUUID()}, ${randomUUID()}, 'not_target', ${word})`);
  const post = (
    kind: string,
    more: { columns: SQL; values: SQL },
    key: string = randomUUID(),
  ) =>
    run(sql`
      INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
        installation_id, kind, channel_id, body, dedupe_key, status,
        ${more.columns})
      SELECT gen_random_uuid(), ${own}, a.id, ${world.installationId}::uuid,
        ${kind}, ${HIDING_CHANNEL}, ${said}::jsonb, ${key}, 'sent',
        ${more.values}
      FROM slack_apps a WHERE a.agent_id = ${world.agentId}::uuid`);
  await post("input_mirror", {
    columns: sql`thread_ts, input_id`,
    values: sql`'', ${webInput}::uuid`,
  });
  await post("reply", {
    columns: sql`thread_ts, held_for_input_id`,
    values: sql`'', ${webInput}::uuid`,
  });
  if (at === undefined) return;

  const { threadTs, besideTs } = at;
  const place = sql`${HIDING_TEAM}, ${HIDING_CHANNEL}`;
  await run(sql`
    INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
      seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
      requester_id, body, buffer_expires_at)
    VALUES (gen_random_uuid(), ${own}, ${topicId}::uuid, 2, ${place},
      ${threadTs}, 'slack_user', 'U0A', ${word}, now() + interval '1 day')`);
  await run(sql`
    INSERT INTO slack_post_authors (workspace_id, team_id, channel_id, ts,
      author_kind, author_id, files)
    VALUES (${world.workspaceId}::uuid, ${place}, ${threadTs}, 'slack_user',
      'U0A', ${JSON.stringify([{ id: "F0A", name: `${word}.pdf` }])}::jsonb)
    ON CONFLICT (workspace_id, team_id, channel_id, ts)
      DO UPDATE SET files = excluded.files`);
  await run(sql`
    INSERT INTO slack_held_files (workspace_id, team_id, channel_id, ts,
      file_id, position, name, held)
    VALUES (${world.workspaceId}::uuid, ${place}, ${threadTs}, 'F0B', 2,
      ${`${word}.zip`}, 'too_many')
    ON CONFLICT (workspace_id, team_id, channel_id, ts, file_id)
      DO UPDATE SET name = excluded.name`);
  await run(sql`
    INSERT INTO conversation_topic_summaries (id, topic_id, text, from_at)
    VALUES (gen_random_uuid(), ${topicId}::uuid, ${word}, now())`);
  await run(sql`
    INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
      conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
      source_ts, due_at, note, state)
    VALUES (gen_random_uuid(), ${own}, ${conversationId}::uuid,
      ${topicId}::uuid, ${turnId}::uuid, 'slack_user', 'U0A', ${threadTs},
      now() + interval '1 hour', ${word}, 'pending')`);
  await run(sql`
    INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
      channel_id, ts, kind, conversation_turn_id)
    VALUES (${own}, ${place}, ${threadTs}, 'mention', ${turnId}::uuid)`);
  await post("conversation_reply", {
    columns: sql`thread_ts, conversation_turn_id`,
    values: sql`${threadTs}, ${turnId}::uuid`,
  });
  await post("routine_notice", {
    columns: sql`thread_ts, slack_ts`,
    values: sql`'', ${threadTs}`,
  });

  // What a look-around made of the thread's first post, and its posts of it.
  const routines = createPostgresRoutineStore(db);
  const routine = await routines.create(
    routineInput(
      { ...world, sessionId },
      {
        kind: "look_around",
        sources: [
          { id: randomUUID(), kind: "channel", channelId: HIDING_CHANNEL },
        ],
        channelId: HIDING_CHANNEL,
      },
    ),
  );
  const claim = await routines.claim(
    () => ({
      start: Date.now(),
      skipped: null,
      nextRunAt: Date.now() + 86_400_000,
    }),
    { routineId: routine.id },
  );
  if (claim?.run == null) throw new Error("no run");
  await run(sql`
    INSERT INTO routine_proposals (id, workspace_id, agent_id,
      conversation_id, topic_id, turn_id, installation_id, channel_id, draft,
      state, expires_at, started_by_user_id, started_at, routine_id)
    SELECT gen_random_uuid(), ${own}, ${conversationId}::uuid,
      ${topicId}::uuid, ct.id, ${world.installationId}::uuid,
      ${HIDING_CHANNEL}, ${said}::jsonb, 'started', now() + interval '1 day',
      ${idOf(world.member)}::uuid, now(), ${routine.id}::uuid
    FROM conversation_turns ct
    WHERE ct.topic_id = ${topicId}::uuid AND ct.decision = 'propose_routine'`);
  for (const [columns, values] of [
    [sql`session_id, turn_sequence`, sql`${sessionId}::uuid, 1`],
    [sql`topic_id, turn_id`, sql`${topicId}::uuid, ${turnId}::uuid`],
  ] as const) {
    await run(sql`
      INSERT INTO routine_cards (id, workspace_id, agent_id, act, subject,
        routine_id, ${columns}, before, revision, changes, channel_id,
        closed_to_guests)
      VALUES (gen_random_uuid(), ${own}, 'change', ${routine.id},
        ${routine.id}::uuid, ${values}, ${said}::jsonb, 1, ${said}::jsonb,
        ${HIDING_CHANNEL}, false)`);
  }
  const proposalId = randomUUID();
  await run(sql`
    INSERT INTO task_proposals (id, workspace_id, agent_id, source_kind,
      routine_run_id, target_key, draft, state, expires_at)
    VALUES (${proposalId}::uuid, ${own}, 'look_around', ${claim.run.id}::uuid,
      ${`message:${threadTs}`}, ${said}::jsonb, 'open',
      now() + interval '1 day')`);
  await run(sql`
    INSERT INTO task_proposal_sources (proposal_id, workspace_id, team_id,
      channel_id, ts)
    VALUES (${proposalId}::uuid, ${world.workspaceId}::uuid, ${place},
      ${threadTs})`);
  for (const [kind, id] of [
    ["look_around_proposal", proposalId],
    ["look_around_post", claim.run.id],
  ] as const) {
    await post(
      kind,
      { columns: sql`thread_ts`, values: sql`''` },
      `${kind}:${id}`,
    );
  }
  await run(sql`
    INSERT INTO slack_inbound_events (id, workspace_id, agent_id,
      slack_app_id, team_id, app_id, event_id, event_type, status, payload,
      conversation_key)
    SELECT gen_random_uuid(), ${own}, a.id, ${HIDING_TEAM}, a.app_id,
      ${randomUUID()}, 'message', 'failed', ${said}::jsonb,
      a.id::text || ${`:${HIDING_CHANNEL}:${threadTs}`}
    FROM slack_apps a WHERE a.agent_id = ${world.agentId}::uuid`);
  await run(sql`
    INSERT INTO channel_introductions (installation_id, channel_id,
      workspace_id, agent_id, state, queued_at, turn_id, conversation_id,
      topic_id, drafts, posted_ts)
    VALUES (${world.installationId}::uuid, ${HIDING_CHANNEL}, ${own},
      'posted', now(), ${turnId}::uuid, ${conversationId}::uuid,
      ${topicId}::uuid, ${JSON.stringify([{ text: word }])}::jsonb,
      ${threadTs})
    ON CONFLICT DO NOTHING`);
  await run(sql`
    INSERT INTO channel_summaries (workspace_id, team_id, channel_id, version)
    VALUES (${world.workspaceId}::uuid, ${place}, 1) ON CONFLICT DO NOTHING`);
  await run(sql`
    INSERT INTO channel_summary_versions (workspace_id, team_id, channel_id,
      version)
    VALUES (${world.workspaceId}::uuid, ${place}, 1) ON CONFLICT DO NOTHING`);
  for (const refs of [[threadTs], [threadTs, besideTs]]) {
    const line = randomUUID();
    await run(sql`
      INSERT INTO channel_summary_lines (id, workspace_id, team_id,
        channel_id, origin_id, text, written_by_agent_id, from_version,
        posts_only)
      VALUES (${line}::uuid, ${world.workspaceId}::uuid, ${place},
        ${line}::uuid, ${word}, ${world.agentId}::uuid, 1, true)`);
    for (const ts of refs) {
      await run(sql`
        INSERT INTO channel_summary_line_sources (line_id, input_id,
          workspace_id, team_id, channel_id, ts, thread_ts, speaker_kind,
          speaker_id)
        VALUES (${line}::uuid, gen_random_uuid(), ${world.workspaceId}::uuid,
          ${place}, ${ts}, ${ts}, 'slack_user', 'U0A')`);
    }
    await run(sql`
      INSERT INTO conversation_judgments (id, workspace_id, agent_id,
        slack_team_id, slack_channel_id, conversation_id, grade, refs,
        prompt_version, outcome, decision, reason, judged_at)
      VALUES (gen_random_uuid(), ${own}, ${place}, ${conversationId}::uuid,
        'buffer_m1', ${`{${refs.join(",")}}`}::text[], 1, 'judged', 'quiet',
        'out_of_scope', now())`);
  }
}

/** Work handed to another agent of the workspace, which has not begun. */
async function handedOn(
  db: Database,
  world: HidingWorld,
  giver: { columns: SQL; values: SQL },
  word: string,
): Promise<void> {
  const id = randomUUID();
  const { agentId: receiverId } = await besideAgent(db, world);
  await db.execute(sql`
    INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
      receiver_agent_id, send_key, title, asked_posts, asked_by_user_id,
      person_wrote_at, next_open_at, ${giver.columns})
    VALUES (${id}::uuid, ${world.workspaceId}::uuid, ${world.agentId}::uuid,
      ${receiverId}::uuid, ${randomUUID()}, ${word},
      ${JSON.stringify([{ team_id: "T1", channel_id: "C1", ts: "1793000000.000001", text: word }])}::jsonb,
      ${idOf(world.member)}::uuid, now(), now(), ${giver.values})`);
  await db.execute(sql`
    INSERT INTO handoff_messages (handoff_id, sequence, kind, written_key,
      body)
    VALUES (${id}::uuid, 1, 'request', 'request', ${word})`);
}

/**
 * What failed in the session, by its words: a call a person denied, an
 * attempt, the input it was at, and the pushes that were refused.
 */
async function failed(
  db: Database,
  world: HidingWorld,
  sessionId: string,
  word: string,
): Promise<void> {
  const path = `docs/${word}.md`;
  const said = `cannot open ${path}`;
  const attemptId = randomUUID();
  await db.execute(sql`
    INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
      execution_generation, auth_revision, state, lease_expires_at, ended_at,
      end_reason)
    VALUES (${attemptId}, ${sessionId}::uuid, ${randomUUID()}, 1, 1, 0,
      'exited', now(), now(), ${said})`);
  await db.execute(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
      kind, payload, input_hash, expires_at, resolved_at, answered_at,
      settled_at, answer, tool_use_id)
    SELECT ${randomUUID()}, session_id, id, ${attemptId}, 'permission',
      ${JSON.stringify({ path })}::jsonb, 'hash', now(), now(), now(), now(),
      ${JSON.stringify({ decision: "deny", message: word })}::jsonb,
      ${randomUUID()}
    FROM turns WHERE session_id = ${sessionId}::uuid LIMIT 1`);
  await insertSystemReceipt(db, {
    id: randomUUID(),
    ownerId: world.workspaceId,
    operation: "append_message",
    targetRef: { session_id: sessionId, turn_id: "1", request_id: null },
    status: "failed",
    error: inputReceiptError({ status: "failed", reason: said }),
    requestId: null,
  });
  const commit = () => randomBytes(20).toString("hex");
  await createPostgresSessionPushes(db).end({
    id: null,
    unknown: false,
    ownerId: world.workspaceId,
    sessionId,
    turnId: "1",
    actor: {
      principal: { kind: "user", id: idOf(world.member) },
      actor_user_id: idOf(world.member),
      agent_id: null,
    },
    requestId: randomUUID(),
    repositoryId: "app",
    command: { ref: "refs/heads/fix/it", previous: null, commit: commit() },
    policyApproval: null,
    policyFields: null,
    outcome: { state: "failed", refusal: "secret_found", files: [path] },
    reason: `files: ${path}`,
  });
  // One GitHub turned down, on a branch named after what was said.
  await db.execute(sql`
    INSERT INTO session_pushes (id, owner_id, session_id, turn_sequence,
      request_id, actor, repository_id, ref, commit, state, reason, ended_at)
    VALUES (gen_random_uuid(), ${world.workspaceId}, ${sessionId}::uuid, 1,
      ${randomUUID()}, '{}'::jsonb, 'app', ${`refs/heads/fix/${word}`},
      ${commit()}, 'refused', ${said}, now())`);
}

/**
 * A finished judgment of the session, with what it achieved by its own words
 * and by a file. Past the foreign keys: the rules are not under test.
 */
const achieved = (
  db: Database,
  world: HidingWorld,
  sessionId: string,
  word: string,
) =>
  db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    const judgment = randomUUID();
    const path = `out/${word}.md`;
    await tx.execute(sql`
      INSERT INTO achievement_judgments (id, workspace_id, owner_id,
        session_id, trigger, status, evidence_ids, next_attempt_at)
      VALUES (${judgment}::uuid, ${world.workspaceId}::uuid,
        ${world.workspaceId}, ${sessionId}::uuid, 'idle', 'succeeded',
        ARRAY[${path}], now())`);
    for (const [kind, title, evidence, payload] of [
      ["conversation", word, null, null],
      ["out_file", path, path, JSON.stringify({ path })],
    ] as const) {
      await tx.execute(sql`
        INSERT INTO session_achievements (id, workspace_id, owner_id,
          session_id, agent_id, rule_id, rule_family_id, type_id, title, link,
          evidence_kind, evidence_id, payload, judge, judgment_id,
          review_state, review_note)
        VALUES (gen_random_uuid(), ${world.workspaceId}::uuid,
          ${world.workspaceId}, ${sessionId}::uuid, ${world.agentId}::uuid,
          gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), ${title},
          ${`/sessions/${sessionId}`}, ${kind}, ${evidence},
          ${payload}::jsonb, 'always', ${judgment}::uuid, 'confirmed',
          ${word})`);
    }
  });

/** How many rows hold the text, by the `table.column` it is in. */
export async function rowsHolding(
  db: Database,
  text: string,
): Promise<Record<string, number>> {
  const tables = rowsOf<{ name: string }>(
    await db.execute(sql`
      SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`),
  );
  const found: Record<string, number> = {};
  // Not one UNION ALL of them: each nests the ones before, and near 300 that
  // is deeper than PGlite's stack.
  for (const { name } of tables) {
    const columns = rowsOf<{ name: string; n: number }>(
      await db.execute(sql`
        SELECT kv.key AS name, count(*)::int AS n
        FROM ${sql.identifier(name)} t, jsonb_each_text(to_jsonb(t)) kv
        WHERE strpos(kv.value, ${text}) > 0 GROUP BY kv.key`),
    );
    for (const column of columns) found[`${name}.${column.name}`] = column.n;
  }
  return found;
}
