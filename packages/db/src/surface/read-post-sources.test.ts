import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { conversationTurnIdSchema, scopesForRole } from "@werft-ai/contracts";
import {
  type AcceptSessionInput,
  type AnswerRequestInput,
  callerFor,
  type StoredSourceSet,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import {
  createPostgresPendingRequests,
  createPostgresSessionUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  FIRST_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackPlaceAt,
  slackStart,
  slackTask,
  slackTaskOrigin,
} from "../testing/slack-acceptance.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import {
  createPostgresSlackSourceMarkStore,
  purgeUnknownSlackSourceMarks,
  SLACK_SOURCE_MARK_UNKNOWN_RETENTION_MS,
} from "./slack-source-marks.ts";

// Work started from a post read in another channel, by read_channel and by a
// look-around, followed to its answer: it waits for an approval, is approved,
// and answers in its thread.

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(() => client.close());

const OTHER = "C0OTHER";
const POST = "1792700000.000100";
const mention = slackPlaceAt(FIRST_TS);
const post = { team_id: SLACK_TEAM, channel_id: OTHER, ts: POST };
const read: StoredSourceSet = { direct: [post], inherited: [] };

async function conversationTurn(s: SlackAcceptanceStage) {
  const id = conversationTurnIdSchema.parse(randomUUID());
  await db.insert(schema.conversationTurns).values({
    id,
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    conversationId: s.conversationId,
    topicId: s.topicId,
    origin: "m2",
    state: "running",
    requesterKind: "slack_user",
    requesterId: "U0ASKER",
  });
  return id;
}

async function readPost(s: SlackAcceptanceStage) {
  const place = { teamId: SLACK_TEAM, channelId: OTHER, ts: POST };
  expect(
    await createPostgresConversationReadToolStore(db).addDirectSources(
      await conversationTurn(s),
      [{ inputId: null, place }],
      [{ place, writer: { kind: "slack_user", id: "U0WRITER" } }],
    ),
  ).toBe(true);
}

const taskFrom = (s: SlackAcceptanceStage, sources: StoredSourceSet) =>
  slackStart(s, { task: slackTask(), origin: slackTaskOrigin(s, sources) });

/** What each way opens its session with, once the post was read. */
const WAYS: Record<
  string,
  (s: SlackAcceptanceStage) => Promise<AcceptSessionInput>
> = {
  "a task of the turn that read it": async (s) => {
    await readPost(s);
    return taskFrom(s, { direct: [mention, post], inherited: [] });
  },
  "a task of a later turn of its thread": async (s) => {
    await readPost(s);
    return taskFrom(s, { direct: [mention], inherited: [post] });
  },
  "the session of a look-around run": async (s) => {
    await readPost(s);
    const { origin: _, ...start } = slackStart(s);
    return {
      ...start,
      readBefore: { sources: read, standings: [], restsOn: read },
    };
  },
  "the task of a look-around run's proposal": async (s) => {
    await readPost(s);
    return {
      ...taskFrom(s, read),
      readBefore: { sources: read, standings: [] },
    };
  },
};

const accept = (input: AcceptSessionInput) =>
  createPostgresSessionUnitOfWork(db).acceptInputAtomic(input);

const deletePost = (s: SlackAcceptanceStage) =>
  createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: s.workspaceId,
    teamId: SLACK_TEAM,
    channelId: OTHER,
    ts: POST,
    at: new Date(),
  });

/** The way's session, waiting for an approval with no worker. */
async function parked(s: SlackAcceptanceStage, input: AcceptSessionInput) {
  const made = await accept(input);
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  const sessionId = made.response.session_id;
  const [turn] = await db
    .select()
    .from(schema.turns)
    .where(eq(schema.turns.sessionId, sessionId));
  if (turn === undefined) throw new Error("no turn");
  // The checkpoint, the app and the thread's link are not what is under test.
  await client.exec("SET session_replication_role = replica");
  await db
    .update(schema.sessions)
    .set({
      admissionState: "paused",
      pauseReason: "awaiting_input",
      checkpointRevision: 1,
    })
    .where(eq(schema.sessions.id, sessionId));
  const requestId = `req-${randomUUID()}`;
  await db.insert(schema.pendingRequests).values({
    requestId,
    sessionId,
    turnId: turn.id,
    attemptId: "attempt-1",
    kind: "permission",
    payload: { kind: "permission", tool_name: "Bash", input: {} } as never,
    inputHash: "hash",
    expiresAt: new Date(Date.now() + 86_400_000),
    parkedAt: new Date(),
  });
  const appId = randomUUID();
  await db.execute(sql`
    INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url,
      app_id, client_id, agent_id)
    SELECT ${appId}::uuid, workspace_id, 'agent', 'created',
      'https://console.example/slack', app_id, 'client', ${s.agentId}::uuid
    FROM slack_installations WHERE id = ${s.installationId}::uuid`);
  await db.execute(sql`
    INSERT INTO session_links (id, workspace_id, owner_id, session_id,
      installation_id, surface_binding_id, surface_ref, channel_id,
      thread_id, opened_by_ts, agent_id, release_id)
    VALUES (${randomUUID()}::uuid, ${s.workspaceId}::uuid, 'owner',
      ${sessionId}::uuid, ${s.installationId}::uuid, ${s.bindingId}::uuid,
      ${`${SLACK_CHANNEL}:${FIRST_TS}`}, ${SLACK_CHANNEL}, ${FIRST_TS},
      ${FIRST_TS}, ${s.agentId}::uuid, ${s.releaseId})`);
  await client.exec("SET session_replication_role = origin");
  return {
    sessionId,
    requestId,
    appId,
    sources: turn.sources as StoredSourceSet | null,
  };
}

type Parked = Awaited<ReturnType<typeof parked>>;

async function approve(s: SlackAcceptanceStage, at: Parked) {
  const input: AnswerRequestInput = {
    principal: callerFor(
      {
        kind: "user",
        id: s.userId,
        workspace_id: s.workspaceId,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      randomUUID(),
    ),
    sessionId: at.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: "answer",
    answer: { request_id: at.requestId, kind: "permission", decision: "allow" },
    approval: { surface: "web", decisionId: randomUUID() },
  } as never;
  return (await createPostgresPendingRequests(db).answerAtomic(input)).outcome;
}

/** Whether the answer of the way's first turn is sent to its thread. */
async function answerSent(s: SlackAcceptanceStage, at: Parked) {
  const outbox = createPostgresSlackOutboxStore(db);
  const queued = await outbox.enqueue({
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    appId: at.appId,
    installationId: s.installationId,
    channelId: SLACK_CHANNEL,
    threadTs: FIRST_TS,
    kind: "reply",
    surfaceUserId: null,
    sessionLinkId: null,
    sessionId: at.sessionId,
    body: { text: "the login page fails" },
    dedupeKey: randomUUID(),
    sources: at.sources,
  });
  expect(queued).toBe("enqueued");
  const claimed = (await outbox.claim({ limit: 50, leaseMs: 60_000 })).find(
    ({ sessionId }) => sessionId === at.sessionId,
  );
  if (claimed === undefined) throw new Error("not claimed");
  const begun = await outbox.beginSend(claimed);
  return typeof begun === "object" ? "sent" : begun;
}

const purgePastRetention = async () => {
  await db.execute(sql`
    UPDATE deleted_sources SET marked_at = marked_at
      - ${SLACK_SOURCE_MARK_UNKNOWN_RETENTION_MS + 60_000} * interval '1 millisecond'`);
  await purgeUnknownSlackSourceMarks(db, { limit: 100, dryRun: false });
};

for (const [way, inputOf] of Object.entries(WAYS)) {
  describe(way, () => {
    test("has the post among its sources, and goes on while the post is there", async () => {
      const s = await slackAcceptanceStage(db);
      const at = await parked(s, await inputOf(s));
      expect([
        ...(at.sources?.direct ?? []),
        ...(at.sources?.inherited ?? []),
      ]).toContainEqual(post);
      expect(await approve(s, at)).toBe("accepted");
      expect(await answerSent(s, at)).toBe("sent");
    });

    test("[보안] stops with the post, and stays stopped past the purge of marks", async () => {
      const s = await slackAcceptanceStage(db);
      const at = await parked(s, await inputOf(s));
      await deletePost(s);
      await purgePastRetention();
      const [session] = await db
        .select({ deletedAt: schema.sessions.sourceDeletedAt })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, at.sessionId));
      expect(session?.deletedAt).toBeInstanceOf(Date);
      expect(await approve(s, at)).toBe("source_deleted");
      expect(await answerSent(s, at)).toBe("voided_by_delete");
    });

    test("[보안] is not opened once the post is gone", async () => {
      const s = await slackAcceptanceStage(db);
      const input = await inputOf(s);
      await deletePost(s);
      expect(await accept(input)).toEqual({ outcome: "source_deleted" });
    });
  });
}

test("[보안] a look-around proposal's task is not opened once its card is gone", async () => {
  const s = await slackAcceptanceStage(db);
  await readPost(s);
  await createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: s.workspaceId,
    teamId: SLACK_TEAM,
    channelId: SLACK_CHANNEL,
    ts: FIRST_TS,
    at: new Date(),
  });
  expect(await accept(taskFrom(s, read))).toEqual({
    outcome: "source_deleted",
  });
});
