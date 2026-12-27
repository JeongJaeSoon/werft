import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationTurnIdSchema,
  scopesForRole,
  slackNoticeText,
  USER_LOCALE_VALUES,
} from "@werft-ai/contracts";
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
  createPostgresSessionControl,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerPendingStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { removeAllRecords } from "../testing/conversation-records.ts";
import { checkpointOf, testWorkerGateway } from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import {
  claimLaunch,
  sampleAppCatalog,
  sessionRow,
} from "../testing/sessions.ts";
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
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { armedWait } from "../testing/waits.ts";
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

/** Its Slack app and the thread the session answers in. */
async function linked(s: SlackAcceptanceStage, sessionId: string) {
  const appId = randomUUID();
  await client.exec("SET session_replication_role = replica");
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
  return appId;
}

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
  const appId = await linked(s, sessionId);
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

const ANSWER = "the login page fails";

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
    body: { text: ANSWER },
    dedupeKey: randomUUID(),
    sources: at.sources,
  });
  expect(queued).toBe("enqueued");
  const claimed = (await outbox.claim({ limit: 50, leaseMs: 60_000 })).find(
    ({ sessionId, body }) => sessionId === at.sessionId && body.text === ANSWER,
  );
  if (claimed === undefined) throw new Error("not claimed");
  const begun = await outbox.beginSend(claimed);
  return typeof begun === "object" ? "sent" : begun;
}

/** The way's session, its first turn run by a worker. */
async function running(s: SlackAcceptanceStage, input: AcceptSessionInput) {
  const made = await accept(input);
  if (made.outcome !== "accepted") throw new Error(made.outcome);
  const sessionId = made.response.session_id;
  await linked(s, sessionId);
  const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
    pending: createPostgresWorkerPendingStore(db),
  });
  const { claimed, worker } = await claimLaunch(db, gateway, sessionId);
  const { input: first } = await gateway.nextInput(
    worker.principal,
    worker.scope,
  );
  if (!first) throw new Error("no input delivered");
  const { auth } = claimed.runtime_config.provider;
  if (auth.kind !== "egress_token") throw new Error("no egress token");
  const { token } = auth;
  return {
    sessionId,
    callModel: () => gateway.authorizeEgress({ token, purpose: "provider" }),
    poll: () =>
      gateway.pendingControl(worker.principal, {
        ...worker.scope,
        answers_after: 0,
      }),
    ask: () =>
      gateway.registerPending(worker.principal, {
        ...worker.scope,
        turn_id: first.turn_id,
        request_id: `req_${randomUUID()}`,
        input_hash: "a".repeat(64),
        request: { kind: "permission", tool: "Bash", input: {} },
      }),
    end: () =>
      gateway.finalize(worker.principal, {
        ...worker.scope,
        turn_id: first.turn_id,
        finalize_key: randomUUID(),
        final_source_sequence: 0,
        terminal: {
          status: "interrupted",
          reason: "error_during_execution",
          result: null,
          usage: null,
        },
        checkpoint: checkpointOf(sessionId, 0),
      }),
    /** The worker leaves as the pause or close it drains for asks. */
    drain: async () => {
      const { control } = await gateway.pendingControl(worker.principal, {
        ...worker.scope,
        answers_after: 0,
      });
      if (control?.kind !== "pause") throw new Error("no drain asked");
      await gateway.release(worker.principal, {
        ...worker.scope,
        reason: "pause",
        pause_control_id: control.control_id,
      });
      await confirmExecutionGone(db, worker.executionId);
    },
  };
}

const interruptsOf = (sessionId: string) =>
  db
    .select({
      kind: schema.controlIntents.kind,
      result: schema.receipts.result,
      actor: schema.receipts.actor,
    })
    .from(schema.controlIntents)
    .innerJoin(
      schema.receipts,
      eq(schema.receipts.id, schema.controlIntents.receiptId),
    )
    .where(eq(schema.controlIntents.sessionId, sessionId));

/** What the session's thread is sent, as Slack would be handed it now. */
async function toldIn(sessionId: string) {
  const outbox = createPostgresSlackOutboxStore(db);
  const told: string[] = [];
  for (const claim of await outbox.claim({ limit: 50, leaseMs: 60_000 })) {
    const begun = await outbox.beginSend(claim);
    if (claim.sessionId === sessionId && typeof begun === "object") {
      told.push(claim.body.text);
    }
  }
  return told;
}

const DELETED = slackNoticeText("en", { message: "outsideSourceDeleted" });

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

    test("[보안] a turn that runs stops with the post, and the thread is told once", async () => {
      const s = await slackAcceptanceStage(db);
      const turn = await running(s, await inputOf(s));
      await turn.callModel();
      await deletePost(s);
      await deletePost(s);
      expect(await interruptsOf(turn.sessionId)).toEqual([
        {
          kind: "interrupt",
          result: { reason: "source_deleted" },
          actor: null,
        },
      ]);
      expect((await turn.poll()).control).toMatchObject({ kind: "interrupt" });
      await expect(turn.callModel()).rejects.toThrow();
      await expect(turn.ask()).rejects.toThrow();
      await turn.end();
      expect(
        await db
          .select({
            status: schema.turns.status,
            reason: schema.turns.terminalReason,
            admission: schema.sessions.admissionState,
          })
          .from(schema.turns)
          .innerJoin(
            schema.sessions,
            eq(schema.sessions.id, schema.turns.sessionId),
          )
          .where(eq(schema.turns.sessionId, turn.sessionId)),
      ).toEqual([
        {
          status: "interrupted",
          reason: "source_deleted",
          admission: "pausing",
        },
      ]);
      expect((await turn.poll()).control).toMatchObject({ kind: "pause" });
      expect(await toldIn(turn.sessionId)).toEqual([DELETED]);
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

const mentionMark = (s: SlackAcceptanceStage) => ({
  workspaceId: s.workspaceId,
  teamId: SLACK_TEAM,
  channelId: SLACK_CHANNEL,
  ts: FIRST_TS,
  at: new Date(),
});

test("[보안] a turn that runs stops with the message that asked for it, and goes on when that is edited", async () => {
  const s = await slackAcceptanceStage(db);
  const marks = createPostgresSlackSourceMarkStore(db);
  const turn = await running(s, slackStart(s));
  await marks.markEdited(mentionMark(s));
  expect(await interruptsOf(turn.sessionId)).toEqual([]);
  await turn.callModel();
  await marks.markDeleted(mentionMark(s));
  expect(await interruptsOf(turn.sessionId)).toHaveLength(1);
  await turn.end();
  expect(
    await db
      .select({ error: schema.receipts.error })
      .from(schema.receipts)
      .where(
        sql`${schema.receipts.operation} = 'create_session' AND ${schema.receipts.targetRef}->>'session_id' = ${turn.sessionId}`,
      ),
  ).toMatchObject([{ error: { code: "SOURCE_DELETED" } }]);
});

test("[보안] the turn of a session being closed stops with the message, and the session closes as asked", async () => {
  const s = await slackAcceptanceStage(db);
  const turn = await running(s, slackStart(s));
  const admission = async () => {
    const { admissionState, revision, ownerId } = await sessionRow(
      db,
      turn.sessionId,
    );
    return { admissionState, revision, ownerId };
  };
  const { ownerId, revision } = await admission();
  const closed = await createPostgresSessionControl(db).closeAtomic({
    principal: { ownerId },
    sessionId: turn.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: "close",
    expectedRevision: revision,
    reason: null,
    now: new Date(),
  });
  expect(closed.outcome).toBe("accepted");
  await turn.callModel();
  await createPostgresSlackSourceMarkStore(db).markDeleted(mentionMark(s));
  expect((await admission()).admissionState).toBe("closing");
  await expect(turn.callModel()).rejects.toThrow();
  expect((await turn.poll()).control).toMatchObject({ kind: "interrupt" });
  await turn.end();
  await turn.drain();
  expect((await admission()).admissionState).toBe("closed");
  expect(await toldIn(turn.sessionId)).not.toContain(DELETED);
});

test.each([
  ["with nothing left to do is stopped without a word", null, []],
  ["parked on a person's answer is stopped and told", "parked", [DELETED]],
  ["that waits for something outside is stopped and told", "waits", [DELETED]],
] as const)("a session %s", async (_what, left, told) => {
  const s = await slackAcceptanceStage(db);
  const turn = await running(s, slackStart(s));
  await db
    .update(schema.turns)
    .set({ status: "completed", endedAt: new Date() })
    .where(eq(schema.turns.sessionId, turn.sessionId));
  if (left === "parked") {
    await db
      .update(schema.sessions)
      .set({ admissionState: "paused", pauseReason: "awaiting_input" })
      .where(eq(schema.sessions.id, turn.sessionId));
  }
  if (left === "waits") {
    await armedWait(db, {
      ...s,
      sessionId: turn.sessionId,
      asker: { ownerId: s.workspaceId, actor: { userId: randomUUID() } },
    } as never);
  }
  await createPostgresSlackSourceMarkStore(db).markDeleted(mentionMark(s));
  expect(await interruptsOf(turn.sessionId)).toEqual([]);
  expect(await toldIn(turn.sessionId)).toEqual([...told]);
});

test("[보안] a turn that runs stops, and its thread is told, when an administrator removes the records it read from", async () => {
  const s = await slackAcceptanceStage(db);
  const earlier = { team_id: SLACK_TEAM, channel_id: SLACK_CHANNEL, ts: POST };
  await db.insert(schema.conversationEngagements).values({
    workspaceId: s.workspaceId,
    agentId: s.agentId,
    teamId: SLACK_TEAM,
    channelId: SLACK_CHANNEL,
    ts: POST,
    kind: "mention",
    conversationTurnId: await conversationTurn(s),
  });
  const turn = await running(
    s,
    taskFrom(s, { direct: [mention], inherited: [earlier] }),
  );
  expect(await removeAllRecords(db, s.conversationId)).toMatchObject({
    sessionsStopped: [turn.sessionId],
  });
  expect(await interruptsOf(turn.sessionId)).toHaveLength(1);
  await expect(turn.callModel()).rejects.toThrow();
  expect(await toldIn(turn.sessionId)).toEqual([DELETED]);
});

test("the line of a deleted source is said in every language", () => {
  const lines = USER_LOCALE_VALUES.map((locale) =>
    slackNoticeText(locale, { message: "outsideSourceDeleted" }),
  );
  expect(new Set(lines).size).toBe(3);
});
