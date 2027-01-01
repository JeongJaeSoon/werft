// What a session's own side and its Slack threads do to each other, on one
// agent with a DM and a private channel: a stop, a close, a deleted source.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationIdSchema,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { endUnstartedAgentTurns } from "../conversations/channel-turn-stops.ts";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { lockedDeletedSource } from "../conversations/deleted-sources.ts";
import { conversationSessionSourceParticipation } from "../conversations/index.ts";
import {
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionStops,
  createPostgresTaskCloses,
} from "../index.ts";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  memberships,
  sessionOutcomes,
  sessionShares,
  sessions,
  slackInstallations,
  surfaceBindings,
  turns,
  users,
} from "../schema.ts";
import { deliveredTurnInput } from "../sessions/cut-off-input.ts";
import { closeParkedGroup } from "../sessions/parked-group.ts";
import { rowsOf } from "../statement-rows.ts";
import { removeAllRecords } from "../testing/conversation-records.ts";
import { recordingDatabase } from "../testing/recording-database.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresBoundReplyStore } from "./bound-replies.ts";
import { slackSessionThreadNotices } from "./model-cut-notices.ts";
import { createPostgresSlackThreadStatusStore } from "./slack-thread-status.ts";

const TEAM = "T0THREAD";
const DM = "D0THREAD";
const CHANNEL = "C0THREAD";

let client: PGlite;
let db: Database;
let record: ReturnType<typeof recordingDatabase>["record"];
let ws: string;
let person: string;
let agentId: string;
let release: string;
let installationId: string;
let dmBinding: string;
let channelBinding: string;

beforeEach(async () => {
  client = await migratedPGlite();
  ({ db, record } = recordingDatabase(client));
  ws = randomUUID();
  person = randomUUID();
  installationId = randomUUID();
  dmBinding = randomUUID();
  channelBinding = randomUUID();
  release = await makeFixtureRelease(db, { workspaceId: ws });
  const [row] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, release));
  agentId = row?.agentId as string;
  await db.insert(users).values({
    id: person,
    email: `${person}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  await db
    .insert(memberships)
    .values({ workspaceId: ws, userId: person, role: "member" });
  await db.execute(sql`
    INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url,
      app_id, client_id, agent_id)
    VALUES (${randomUUID()}::uuid, ${ws}::uuid, 'agent', 'created',
      'https://console.example.invalid/slack', 'A0THREAD', 'client',
      ${agentId}::uuid)`);
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId: ws,
    appId: "A0THREAD",
    teamId: TEAM,
  });
  for (const [id, surfaceKind, externalSurfaceId] of [
    [dmBinding, "dm", null],
    [channelBinding, "private_channel", CHANNEL],
  ] as const) {
    await db.insert(surfaceBindings).values({
      id,
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      surfaceKind,
      externalSurfaceId,
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
  }
});
afterEach(() => client.close());

async function session(
  scope: "private" | "workspace" = "private",
): Promise<string> {
  const id = randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: ws,
    workspaceId: ws,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    createdByUserId: person,
    agentReleaseId: release,
    ...sessionPinColumns(),
  });
  await db
    .insert(sessionShares)
    .values({ sessionId: id, ownerId: ws, workspaceId: ws, scope });
  return id;
}

/** An open thread of the session, as a mention or a bind leaves it. */
async function thread(
  sessionId: string,
  ts: string,
  [bindingId, channelId] = [channelBinding, CHANNEL],
): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO session_links (id, workspace_id, owner_id, session_id,
      installation_id, surface_binding_id, surface_ref, channel_id,
      thread_id, opened_by_ts, agent_id, release_id, created_by)
    VALUES (${id}::uuid, ${ws}::uuid, ${ws}, ${sessionId}::uuid,
      ${installationId}::uuid, ${bindingId}::uuid, ${`${channelId}:${ts}`},
      ${channelId}, ${ts}, ${ts}, ${agentId}::uuid, ${release},
      ${person}::uuid)`);
  return id;
}

async function endedAttempt(sessionId: string): Promise<string> {
  const id = `attempt-${randomUUID()}`;
  await db.execute(sql`
    INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
      execution_generation, auth_revision, state, lease_expires_at, ended_at)
    VALUES (${id}, ${sessionId}::uuid, ${`execution-${id}`}, 1, 1, 0, 'ended',
      now(), now())`);
  return id;
}

async function request(
  sessionId: string,
  turnId: unknown,
  attemptId: string,
  answered = false,
) {
  await db.execute(sql`
    INSERT INTO pending_requests (request_id, session_id, turn_id, attempt_id,
      kind, payload, input_hash, expires_at, parked_at, answered_at, answer)
    VALUES (${randomUUID()}, ${sessionId}::uuid, ${turnId}, ${attemptId},
      'permission', '{"kind":"permission","tool":"Bash","input":{}}'::jsonb,
      'input', now() + interval '1 hour',
      now(), ${answered ? sql`now(), '{"kind":"permission","decision":"allow"}'::jsonb` : sql`NULL, NULL`})`);
}

const source = (channelId: string, ts: string) => ({
  team_id: TEAM,
  channel_id: channelId,
  ts,
});

test("a claim of thread statuses takes only the rows it picked", async () => {
  const status = async (ts: string, dirty: number) => {
    const link = await thread(await session("workspace"), ts);
    await db.execute(sql`
      INSERT INTO slack_thread_status (session_link_id, dirty_rev, sent_rev)
      VALUES (${link}::uuid, ${dirty}, 1)
      ON CONFLICT (session_link_id) DO UPDATE SET
        dirty_rev = EXCLUDED.dirty_rev, sent_rev = 1, next_at = NULL`);
    return link;
  };
  const changed = await status("600.000001", 2);
  const unchanged = await status("600.000002", 1);
  const claimed = await createPostgresSlackThreadStatusStore(db).claim({
    limit: 100,
    leaseMs: 60_000,
    graceMs: 0,
  });
  expect(claimed.map((claim) => claim.sessionLinkId)).toEqual([changed]);
  expect(
    rowsOf<{ claimed: boolean }>(
      await db.execute(sql`
        SELECT claim_token IS NOT NULL AS claimed FROM slack_thread_status
        WHERE session_link_id = ${unchanged}::uuid`),
    ),
  ).toEqual([{ claimed: false }]);
});

test("a paused session's work follows its channel's stop, and neither a resume nor a start_fresh gets past it", async () => {
  const id = await session("workspace");
  await thread(id, "600.000001");
  await db
    .update(sessions)
    .set({ admissionState: "paused", pausedAt: new Date() })
    .where(eq(sessions.id, id));
  const [row] = await db
    .select({ revision: sessions.revision })
    .from(sessions)
    .where(eq(sessions.id, id));
  const revision = row?.revision as number;
  const held = async () =>
    (await createPostgresBoundReplyStore(db).stoppedWork(id))
      ?.emergencyStopHolds;
  const stop = (emergencyStoppedAt: Date | null) =>
    db
      .update(surfaceBindings)
      .set({
        mode: "off",
        emergencyStoppedAt,
        emergencyStopReason: emergencyStoppedAt && "a leak suspected",
      })
      .where(eq(surfaceBindings.id, channelBinding));

  await stop(new Date());
  expect(await held()).toBe(true);
  const controls = createPostgresSessionControl(db);
  const control = {
    principal: { ownerId: ws },
    sessionId: id,
    payloadHash: "payload",
    now: new Date(),
  };
  expect(
    await controls.resumeAtomic({
      ...control,
      idempotencyKey: randomUUID(),
      expectedRevision: revision,
    }),
  ).toMatchObject({ outcome: "emergency_stopped" });
  expect(
    await controls.decideRecoveryAtomic({
      ...control,
      idempotencyKey: randomUUID(),
      decision: {
        decision: "start_fresh",
        expected_revision: revision,
        reason: "go on",
      },
    }),
  ).toMatchObject({ outcome: "emergency_stopped" });
  await stop(null);
  expect(await held()).toBe(false);
});

test("a pull request merged after a DM hand-off closes the task as completed", async () => {
  const id = await session();
  await db
    .update(sessions)
    .set({ taskClosing: TASK_CLOSING_DEFAULT })
    .where(eq(sessions.id, id));
  await thread(id, "600.000001", [dmBinding, DM]);
  await db.insert(sessionOutcomes).values({
    id: randomUUID(),
    ownerId: ws,
    sessionId: id,
    type: "github_pull_request",
    url: "https://example.invalid/repo/pull/1",
    externalId: "1",
    state: "merged",
    stateChangedAt: new Date(Date.now() + 60_000),
  });
  expect(await createPostgresTaskCloses(db).closeOnPullRequests(10)).toBe(1);
  expect(
    await db
      .select({ reason: sessions.taskClosedReason })
      .from(sessions)
      .where(eq(sessions.id, id)),
  ).toEqual([{ reason: "completed" }]);
});

test("a stop's cancel of a thread's queued input marks the thread's status", async () => {
  const id = await session("workspace");
  const link = await thread(id, "600.000001");
  await db
    .insert(turns)
    .values({ sessionId: id, sequence: 1, message: "wait", status: "queued" });
  const rev = async () =>
    rowsOf<{ rev: number }>(
      await db.execute(sql`
        SELECT coalesce(max(dirty_rev), 0)::int AS rev FROM slack_thread_status
        WHERE session_link_id = ${link}::uuid`),
    )[0]?.rev as number;
  const before = await rev();
  expect(
    await createPostgresSessionStops(db).cancelQueued({
      principal: { ownerId: ws },
      sessionId: id,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ outcome: "cancelled", cancelled: 1 });
  expect(await rev()).toBeGreaterThan(before);
});

// A statement's text goes to the trace as it stands, so an id written into it
// instead of passed as a parameter would reach the collector.
test("a thread's session and its request are listed, searched and read, with no id in a statement's text", async () => {
  const id = await session();
  await thread(id, "600.000001", [dmBinding, DM]);
  await db
    .update(sessions)
    .set({ title: "a2- search", titleSource: "derived", status: "idle" })
    .where(eq(sessions.id, id));
  const attempt = await endedAttempt(id);
  const [turn] = await db
    .insert(turns)
    .values({
      sessionId: id,
      sequence: 1,
      message: "asked",
      status: "completed",
      attemptId: attempt,
      sources: { direct: [source(DM, "600.000001")], inherited: [] },
    })
    .returning({ id: turns.id });
  await request(id, turn?.id, attempt);
  const viewer = { userId: person, apiKeyId: null, agentIds: [] };
  const pending = createPostgresPendingRequests(db);
  const reader = createPostgresSessionReader(db);
  const read: unknown[] = [];
  const sent = await record(async () => {
    read.push((await pending.listOpen(ws, id))?.length);
    read.push((await pending.listOpenAcross(ws, viewer, 10)).length);
    // A term that also passes as an id's beginning, so the id is asked too.
    const found = await reader.listSessions(
      ws,
      { limit: 10, q: "a2-" } as never,
      viewer,
    );
    read.push(...found.items.map((item) => item.id));
    read.push((await reader.getSession(ws, id, viewer))?.id);
  });
  expect([read, sent.at(-1)]).toEqual([[1, 1, id, id], expect.any(String)]);
  expect(
    sent.filter((text) => /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/i.test(text)),
  ).toEqual([]);
});

test("a parked turn that was answered goes on with the sources it had", async () => {
  const id = await session();
  const attempt = await endedAttempt(id);
  const direct = [source(DM, "600.000001")];
  const [turn] = await db
    .insert(turns)
    .values({
      sessionId: id,
      sequence: 1,
      message: "ask",
      status: "completed",
      sources: { direct, inherited: [] },
    })
    .returning({ id: turns.id });
  await request(id, turn?.id, attempt, true);
  const carried = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(sessions)
      .where(eq(sessions.id, id))
      .for("update");
    if (!row) throw new Error("no parked session");
    return closeParkedGroup(
      tx as unknown as Database,
      row,
      { by: "answer", at: new Date() },
      {
        ...conversationSessionSourceParticipation,
        notices: slackSessionThreadNotices,
      },
    );
  });
  expect(carried as unknown).toEqual({
    outcome: "ok",
    resumed: true,
    waitingFor: 0,
  });
  const [next] = await db
    .select({ sources: turns.sources })
    .from(turns)
    .where(and(eq(turns.sessionId, id), eq(turns.sequence, 2)));
  expect(JSON.stringify(next?.sources)).toContain("600.000001");
});

test("a cut-off web input comes first in the turn after it", async () => {
  const id = await session();
  await db.execute(sql`
    INSERT INTO installation_config (key, value)
    VALUES ('cut_turn_retry_since', to_jsonb(clock_timestamp() - interval '1 minute'))`);
  const attempt = await endedAttempt(id);
  await db.insert(turns).values([
    {
      sessionId: id,
      sequence: 1,
      attemptId: attempt,
      message: "the cut-off input",
      status: "failed",
      terminalReason: "worker_ownership_lost",
    },
    { sessionId: id, sequence: 2, message: "next", status: "queued" },
  ]);
  const [turn] = await db
    .select()
    .from(turns)
    .where(and(eq(turns.sessionId, id), eq(turns.sequence, 2)));
  if (!turn) throw new Error("no turn after the cut-off one");
  const { message } = await db.transaction((tx) =>
    deliveredTurnInput(
      tx as unknown as Database,
      {
        turn,
        attemptId: "the-next-attempt",
        workspaceId: ws,
        redelivery: false,
      },
      conversationSessionSourceParticipation,
    ),
  );
  expect(message).toBe(
    "The request that was not finished:\n\nthe cut-off input\n\nThe new request:\n\nnext",
  );
});

test("[보안] a source deleted from under an earlier turn is found when the later turn's own set was cut short", async () => {
  const id = await session();
  await db.insert(turns).values({
    sessionId: id,
    sequence: 1,
    message: "before",
    status: "completed",
    sources: { direct: [source(DM, "600.000001")], inherited: [] },
  });
  await db.execute(sql`
    INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
    VALUES (${ws}::uuid, ${TEAM}, ${DM}, '600.000001', now())`);
  const found = (overflow: boolean) =>
    db.transaction((tx) =>
      lockedDeletedSource(tx, {
        workspaceId: ws,
        sessionId: id,
        sources: {
          direct: [source(DM, "600.000002")],
          inherited: [],
          overflow,
        },
        throughTurn: 1,
      }),
    );
  expect(await found(true)).toMatchObject({ ts: "600.000001" });
  expect(await found(false)).toBeNull();
});

/** The channel's conversation, which its records and turns are kept under. */
const channelConversation = async () =>
  conversationIdSchema.parse(
    (
      await createPostgresConversationStore(db).findOrCreateConversation({
        kind: "channel",
        workspaceId: ws,
        agentId,
        teamId: TEAM,
        channelId: CHANNEL,
      })
    ).id,
  );

test("a delete of a channel's records marks no message a turn names as its source", async () => {
  const id = await session("workspace");
  await db.insert(turns).values({
    sessionId: id,
    sequence: 1,
    message: "waiting",
    status: "queued",
    sources: { direct: [source(CHANNEL, "600.000001")], inherited: [] },
  });
  const conversation = await channelConversation();
  for (const ts of ["600.000001", "600.000002"]) {
    await db.execute(sql`
      INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
        channel_id, ts, kind, session_id)
      VALUES (${ws}::uuid, ${agentId}::uuid, ${TEAM}, ${CHANNEL}, ${ts},
        'mention', ${id}::uuid)`);
  }
  await removeAllRecords(db, conversation);
  expect(
    rowsOf<{ ts: string }>(
      await db.execute(sql`SELECT ts FROM deleted_sources`),
    ),
  ).toEqual([{ ts: "600.000002" }]);
});

test("a lowered rollout ends a turn still in the queue and leaves the one a runtime took", async () => {
  const conversation = await channelConversation();
  const topic = (
    await createPostgresConversationStore(db).findOrCreateThreadTopic(
      conversation,
      { teamId: TEAM, channelId: CHANNEL, threadTs: "600.000001" },
    )
  ).id;
  const turn = async (state: "queued" | "leased") => {
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind,
        requester_id, slack_installation_id)
      VALUES (${id}::uuid, ${ws}::uuid, ${agentId}::uuid,
        ${conversation}::uuid, ${topic}::uuid, 'm2', 'running',
        'slack_user', 'U0PERSON', ${installationId}::uuid)`);
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
        topic_id, state, take_by, take_ms, turn_nonce, turn_ciphertext,
        lease_id, runtime_id, lease_expires_at)
      VALUES (${id}::uuid, ${randomUUID()}::uuid, 1, ${topic}::uuid,
        ${state}, now() + interval '1 minute', 60000,
        ${
          state === "queued"
            ? sql`'\\x01', '\\x02', NULL, NULL, NULL`
            : sql`NULL, NULL, ${randomUUID()}::uuid, ${randomUUID()}::uuid, now() + interval '1 minute'`
        })`);
    return id;
  };
  const queued = await turn("queued");
  await turn("leased");
  expect(
    await db.transaction((tx) =>
      endUnstartedAgentTurns(tx, agentId, "rollout_lowered"),
    ),
  ).toEqual([queued]);
});
