import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationTopicIdSchema,
  type PlatformPrompt,
} from "@werft-ai/contracts";
import {
  type AcceptSessionInput,
  type AppendMessageInput,
  messageOrigin,
  type SessionInputOrigin,
  type StoredSourceSet,
  sourceSetOf,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  APPEND_MESSAGE,
  CREATE_SESSION,
  conversationTurnInputScope,
  createPostgresSessionUnitOfWork,
  SESSIONS_RESOURCE,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, surfaceBindings } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { seedRows } from "../testing/seeded-rows.ts";
import {
  FIRST_TS,
  SECOND_TS,
  SLACK_CHANNEL,
  SLACK_TEAM,
  type SlackAcceptanceStage,
  slackAcceptanceStage,
  slackMessageAt,
  slackPlaceAt,
  slackReply,
  slackStart,
  slackTask,
  THIRD_TS,
} from "../testing/slack-acceptance.ts";

// What the acceptance of a session's input holds to today, for an input that
// came from Slack: the order its refusals come in, that these refusals leave
// the rows an acceptance writes as they were, that a request sent again is
// answered before any of them is judged, the key space a conversation turn's
// hand-off has to itself, and what an acceptance writes. Each is what a later
// change of the acceptance's shape must leave as it is. The inputs are built
// here, not by the Slack handler (testing/slack-acceptance.ts).

const TEAM = SLACK_TEAM;
const CHANNEL = SLACK_CHANNEL;
const FIRST = FIRST_TS;
const SECOND = SECOND_TS;
const THIRD = THIRD_TS;
const ROOMY = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };
const FULL = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 0 };

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

const uow = () => createPostgresSessionUnitOfWork(db);
const stage = () => slackAcceptanceStage(db);
type Stage = SlackAcceptanceStage;
const message = slackMessageAt;
const place = slackPlaceAt;
const task = slackTask;

const create = (s: Stage, overrides: Partial<AcceptSessionInput> = {}) =>
  uow().acceptInputAtomic(slackStart(s, overrides));

const append = (
  s: Stage,
  sessionId: string,
  overrides: Partial<AppendMessageInput> = {},
) => uow().appendInputAtomic(slackReply(s, sessionId, overrides));

async function created(s: Stage, overrides: Partial<AcceptSessionInput> = {}) {
  const result = await create(s, overrides);
  if (result.outcome !== "accepted") throw new Error(result.outcome);
  return result.response.session_id;
}

const deleteAt = (s: Stage, ts: string, channelId = CHANNEL) =>
  createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: s.workspaceId,
    teamId: TEAM,
    channelId,
    ts,
    at: new Date(),
  });

/** The channel under an emergency stop, as the stop leaves its binding. */
const stopChannel = (s: Stage) =>
  db
    .update(surfaceBindings)
    .set({
      mode: "off",
      emergencyStoppedAt: new Date(),
      emergencyStopReason: "a leak suspected",
    })
    .where(eq(surfaceBindings.id, s.bindingId));

const turnOn = (s: Stage) =>
  db
    .update(surfaceBindings)
    .set({ mode: "on", emergencyStoppedAt: null, emergencyStopReason: null })
    .where(eq(surfaceBindings.id, s.bindingId));

/** How many rows these tables hold, each written by an acceptance. */
async function written() {
  const [row] = rowsOf<Record<string, number>>(
    await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM sessions) AS sessions,
        (SELECT count(*)::int FROM turns) AS turns,
        (SELECT count(*)::int FROM session_shares) AS shares,
        (SELECT count(*)::int FROM conversation_inputs) AS inputs,
        (SELECT count(*)::int FROM conversation_engagements) AS engagements,
        (SELECT count(*)::int FROM receipts) AS receipts,
        (SELECT count(*)::int FROM idempotency_keys) AS keys,
        (SELECT count(*)::int FROM queue_messages) AS queued,
        (SELECT count(*)::int FROM unassigned_sessions) AS unassigned`),
  );
  return row;
}

/** The session's row and its turns, whole: what a refusal must not touch. */
async function stored(sessionId: string) {
  return rowsOf<{ stored: unknown }>(
    await db.execute(sql`
      SELECT jsonb_build_object(
        'session', to_jsonb(s),
        'turns', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.sequence)
          FROM turns t WHERE t.session_id = s.id)) AS stored
      FROM sessions s WHERE s.id = ${sessionId}::uuid`),
  )[0]?.stored;
}

const NOTHING = {
  sessions: 0,
  turns: 0,
  shares: 0,
  inputs: 0,
  engagements: 0,
  receipts: 0,
  keys: 0,
  queued: 0,
  unassigned: 0,
};

describe("a new session from Slack: the order of its refusals", () => {
  test("a deleted source is said before an emergency stop, the stop before a full installation, that before the task limit; each writes nothing", async () => {
    const s = await stage();
    await deleteAt(s, FIRST);
    await stopChannel(s);
    const all = {
      limits: FULL,
      task: task({ openLimits: { conversation: 0, agent: 0 } }),
    };
    expect((await create(s, all)).outcome).toBe("source_deleted");
    expect(await written()).toEqual(NOTHING);

    // The same request from a message nobody deleted.
    const second = {
      ...all,
      slackMessage: message(SECOND),
      task: task({
        openLimits: { conversation: 0, agent: 0 },
        sources: { direct: [place(SECOND)], inherited: [] },
      }),
    };
    expect((await create(s, second)).outcome).toBe("emergency_stopped");
    expect(await written()).toEqual(NOTHING);

    await turnOn(s);
    expect((await create(s, second)).outcome).toBe("storage_exhausted");
    expect(await written()).toEqual(NOTHING);

    expect(await create(s, { ...second, limits: ROOMY })).toEqual({
      outcome: "task_limit",
      scope: "conversation",
    });
    expect(
      await create(s, {
        ...second,
        limits: ROOMY,
        task: task({
          openLimits: { conversation: 1, agent: 0 },
          sources: { direct: [place(SECOND)], inherited: [] },
        }),
      }),
    ).toEqual({ outcome: "task_limit", scope: "agent" });
    expect(await written()).toEqual(NOTHING);
  });

  test("a task's sources are what is checked for a delete, not its own message alone", async () => {
    const s = await stage();
    await deleteAt(s, THIRD);
    expect(
      (
        await create(s, {
          task: task({
            sources: { direct: [place(FIRST)], inherited: [place(THIRD)] },
          }),
        })
      ).outcome,
    ).toBe("source_deleted");
    expect(await written()).toEqual(NOTHING);
  });

  test("a delete of another message of the channel, or of the same ts in another channel, refuses nothing", async () => {
    const s = await stage();
    await deleteAt(s, SECOND);
    await deleteAt(s, FIRST, "C0ELSE");
    expect((await create(s)).outcome).toBe("accepted");
  });

  test("a stop of another channel refuses nothing", async () => {
    const s = await stage();
    await stopChannel(s);
    expect((await create(s)).outcome).toBe("emergency_stopped");
    expect(
      (
        await create(s, {
          slackMessage: { ...message(FIRST), channel_id: "C0ELSE" },
        })
      ).outcome,
    ).toBe("accepted");
  });

  test("a declared variable with no value is said before a deleted source and a stop, with its receipt", async () => {
    const s = await stage();
    await deleteAt(s, FIRST);
    await stopChannel(s);
    expect((await create(s, { envNames: ["A1_UNSET"] })).outcome).toBe(
      "variables_refused",
    );
    expect(await written()).toEqual({ ...NOTHING, receipts: 1 });
  });
});

describe("a new session from Slack: what an acceptance writes, and when", () => {
  test("the session, its turn, the message as the topic's input and the receipt are written together", async () => {
    const s = await stage();
    await created(s);
    expect(await written()).toEqual({
      sessions: 1,
      turns: 1,
      shares: 0,
      inputs: 1,
      engagements: 1,
      receipts: 1,
      keys: 1,
      queued: 1,
      unassigned: 1,
    });
  });

  test("a task's request names the input its first turn took", async () => {
    const s = await stage();
    const sessionId = await created(s, { task: task() });
    const [row] = rowsOf<{
      task_request: { inputId: string; text: string };
      input_id: string;
      input_turn: number;
    }>(
      await db.execute(sql`
        SELECT s.task_request, i.id AS input_id, t.sequence AS input_turn
        FROM sessions s
        JOIN turns t ON t.session_id = s.id
        JOIN conversation_inputs i ON i.turn_id = t.id
        WHERE s.id = ${sessionId}::uuid`),
    );
    expect(row?.task_request).toEqual({
      inputId: row?.input_id as string,
      text: "write the notes",
    });
    expect(row?.input_turn).toBe(1);
  });

  test("an input that cannot be taken undoes the session and its turn", async () => {
    const s = await stage();
    await expect(
      create(s, {
        slackInput: {
          topicId: conversationTopicIdSchema.parse(randomUUID()),
          engagement: "mention",
        },
      }),
    ).rejects.toThrow("is no topic of the event's agent");
    expect(await written()).toEqual(NOTHING);
  });
});

describe("a new session from Slack: a request sent again", () => {
  test("is answered as it was, whatever came since: a delete, a stop, a full installation, the task limit", async () => {
    const s = await stage();
    const key = randomUUID();
    const first = await create(s, { idempotencyKey: key, task: task() });
    if (first.outcome !== "accepted") throw new Error(first.outcome);

    await deleteAt(s, FIRST);
    await stopChannel(s);
    const before = await written();
    const untouched = await stored(first.response.session_id);
    const again = await create(s, {
      idempotencyKey: key,
      limits: FULL,
      task: task({ openLimits: { conversation: 0, agent: 0 } }),
    });
    expect(again).toEqual({ outcome: "replayed", response: first.response });
    expect(await written()).toEqual(before);
    expect(await stored(first.response.session_id)).toEqual(untouched);
  });

  test("with another body is a conflict, and writes nothing", async () => {
    const s = await stage();
    const key = randomUUID();
    await created(s, { idempotencyKey: key });
    const before = await written();
    expect(
      await create(s, { idempotencyKey: key, payloadHash: "another" }),
    ).toEqual({ outcome: "conflict" });
    expect(await written()).toEqual(before);
  });

  test("is answered to a requester who has since left the workspace, and before a limit is read", async () => {
    const s = await stage();
    const key = randomUUID();
    const first = await create(s, { idempotencyKey: key });
    if (first.outcome !== "accepted") throw new Error(first.outcome);
    await db
      .update(schema.memberships)
      .set({ disabledAt: new Date() })
      .where(eq(schema.memberships.userId, s.userId));
    expect(
      await create(s, {
        idempotencyKey: key,
        limits: () => {
          throw new Error("the limits were read for a replay");
        },
      }),
    ).toEqual({ outcome: "replayed", response: first.response });
    expect((await create(s)).outcome).toBe("actor_inactive");
  });
});

describe("an input to a Slack session: the order of its refusals", () => {
  test("a session stopped for a deleted source says so before an emergency stop, the stop before its admission; a deleted message after a stop and a held checkpoint, before a full installation; each leaves the session as it was", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const before = await written();
    const untouched = await stored(sessionId);

    await deleteAt(s, SECOND);
    expect(await append(s, sessionId, { limits: FULL })).toEqual({
      outcome: "source_deleted",
    });
    const third = {
      idempotencyKey: `${TEAM}:${CHANNEL}:${THIRD}`,
      slackMessage: message(THIRD),
    };
    expect(await append(s, sessionId, { ...third, limits: FULL })).toEqual({
      outcome: "storage_exhausted",
    });
    expect(await stored(sessionId)).toEqual(untouched);

    // On the session as it runs, the reply's own deleted message is said
    // after a stop of its channel, and after a checkpoint that holds work.
    await stopChannel(s);
    expect(await append(s, sessionId)).toEqual({
      outcome: "emergency_stopped",
    });
    expect(await stored(sessionId)).toEqual(untouched);
    await turnOn(s);
    const set = (values: Partial<typeof sessions.$inferInsert>) =>
      db.update(sessions).set(values).where(eq(sessions.id, sessionId));
    await set({ checkpointPendingReason: "a reason no build knows" });
    const held = await stored(sessionId);
    expect(await append(s, sessionId)).toEqual({
      outcome: "checkpoint_unavailable",
      reason: "a reason no build knows",
    });
    expect(await stored(sessionId)).toEqual(held);
    await set({ checkpointPendingReason: null });

    await stopChannel(s);
    await set({ admissionState: "paused" });
    const paused = await stored(sessionId);
    expect(await append(s, sessionId, third)).toEqual({
      outcome: "emergency_stopped",
    });
    await turnOn(s);
    expect(await append(s, sessionId, third)).toEqual({
      outcome: "rejected",
      admissionState: "paused",
    });
    expect(await stored(sessionId)).toEqual(paused);

    await stopChannel(s);
    await set({ sourceDeletedAt: new Date() });
    const stopped = await stored(sessionId);
    expect(await append(s, sessionId, third)).toEqual({
      outcome: "source_deleted",
      sessionStopped: true,
    });
    expect(await stored(sessionId)).toEqual(stopped);
    expect(await written()).toEqual(before);
  });

  test("an input from the web to a session in a stopped channel is refused as well", async () => {
    const s = await stage();
    const sessionId = await created(s);
    await stopChannel(s);
    expect(
      await uow().appendInputAtomic({
        principal: s.caller,
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: "append",
        channel: "web",
        message: "from the console",
        limits: ROOMY,
      }),
    ).toEqual({ outcome: "emergency_stopped" });
  });
});

describe("an input to a Slack session: a request sent again", () => {
  test("is answered as it was, whatever came since; with another body it is a conflict", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const first = await append(s, sessionId);
    if (first.outcome !== "accepted") throw new Error(first.outcome);

    await stopChannel(s);
    await deleteAt(s, SECOND);
    const before = await written();
    const untouched = await stored(sessionId);
    expect(await append(s, sessionId, { limits: FULL })).toEqual({
      outcome: "replayed",
      response: first.response,
    });
    expect(await append(s, sessionId, { payloadHash: "another" })).toEqual({
      outcome: "conflict",
    });
    expect(await written()).toEqual(before);
    expect(await stored(sessionId)).toEqual(untouched);
  });
});

describe("a reply the thread-reply rule judged", () => {
  const judged = (s: Stage) => ({
    slackInput: {
      topicId: s.topicId,
      engagement: "bound" as const,
      judgment: {
        rule: { decision: "reply" as const, reason: "default_reply" as const },
      },
    },
  });

  const judgments = async () =>
    rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT j.grade, j.refs, j.rule_decision, j.rule_reason,
          j.work_session_id::text AS work_session_id, i.slack_ts AS input_ts
        FROM conversation_judgments j
        LEFT JOIN conversation_inputs i ON i.id = j.input_id`),
    );

  test("with the agent's conversation switch off is taken as any reply, and leaves no judgment", async () => {
    const s = await stage();
    const sessionId = await created(s);
    expect((await append(s, sessionId, judged(s))).outcome).toBe("accepted");
    expect(await written()).toMatchObject({ turns: 2, inputs: 2 });
    expect(await judgments()).toEqual([]);
  });

  test("with the switch raised leaves its judgment to make, beside its input, with the rule's answer", async () => {
    const s = await stage();
    await db.execute(sql`
      UPDATE agents SET conversation_rollout = 'shadow'
      WHERE id = ${s.agentId}::uuid`);
    const sessionId = await created(s);
    expect((await append(s, sessionId, judged(s))).outcome).toBe("accepted");
    expect(await judgments()).toEqual([
      {
        grade: "m1_to_task",
        refs: [SECOND],
        rule_decision: "reply",
        rule_reason: "default_reply",
        work_session_id: sessionId,
        input_ts: SECOND,
      },
    ]);
  });
});

describe("a reply that takes the thread's other replies with it (94S-2536)", () => {
  /** The agent's Slack inbox: each call leaves one post's row in it. */
  async function inboxOf(s: Stage) {
    const slackAppId = randomUUID();
    await db.execute(sql`
      INSERT INTO slack_apps (
        id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url
      ) VALUES (
        ${slackAppId}::uuid, ${s.workspaceId}::uuid, 'agent', ${s.agentId}::uuid,
        'created', 'A0INBOX', '1.1', 'https://console.example/cb'
      )`);
    return async (status: "received" | "processed" = "received") => {
      const id = randomUUID();
      await db.execute(sql`
        INSERT INTO slack_inbound_events (
          id, workspace_id, agent_id, slack_app_id, team_id, app_id,
          event_id, event_type, status, payload
        ) VALUES (
          ${id}::uuid, ${s.workspaceId}::uuid, ${s.agentId}::uuid,
          ${slackAppId}::uuid, ${TEAM}, 'A0INBOX', ${`Ev${id}`}, 'message',
          ${status}, ${status === "received" ? "{}" : null}::jsonb
        )`);
      return id;
    };
  }

  /** The row's status, and whether its payload is still kept. */
  const inboxRow = async (id: string) =>
    rowsOf<{ status: string; payload: boolean }>(
      await db.execute(sql`
        SELECT status, payload IS NOT NULL AS payload
        FROM slack_inbound_events WHERE id = ${id}::uuid`),
    )[0];
  const ENDED = { status: "processed", payload: false };

  /** The topic's inputs the session's turns took, in the topic's order. */
  const inputsOf = async (sessionId: string) =>
    rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT i.slack_ts AS ts, i.topic_id::text AS topic, i.requester_kind,
          i.requester_id, t.sequence
        FROM conversation_inputs i JOIN turns t ON t.id = i.turn_id
        WHERE t.session_id = ${sessionId}::uuid
        ORDER BY i.seq`),
    );

  const bound = (s: Stage, more: object) => ({
    slackInput: { topicId: s.topicId, engagement: "bound" as const, ...more },
  });

  test("the replies it carries are its topic's inputs beside its own, each under its poster, and their inbox rows end with it", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const inbox = await inboxOf(s);
    const carriedRow = await inbox();
    const result = await append(
      s,
      sessionId,
      bound(s, {
        carried: [
          {
            ts: THIRD,
            requester: { kind: "slack_user", id: "U0CONTEXT" },
            inboundEventId: carriedRow,
          },
        ],
      }),
    );
    expect(result.outcome).toBe("accepted");
    const own = { requester_kind: "user", requester_id: s.userId };
    expect(await inputsOf(sessionId)).toEqual([
      { ts: FIRST, topic: s.topicId, ...own, sequence: 1 },
      { ts: SECOND, topic: s.topicId, ...own, sequence: 2 },
      {
        ts: THIRD,
        topic: s.topicId,
        requester_kind: "slack_user",
        requester_id: "U0CONTEXT",
        sequence: 2,
      },
    ]);
    expect(await inboxRow(carriedRow)).toEqual(ENDED);
  });

  test("a turn that names its own post's inbox row (`ownInboundEventId`) ends that row with it", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const ownRow = await (await inboxOf(s))();
    const result = await append(
      s,
      sessionId,
      bound(s, { ownInboundEventId: ownRow }),
    );
    expect(result.outcome).toBe("accepted");
    expect(await inboxRow(ownRow)).toEqual(ENDED);
  });

  test("given by its origin (94S-2631), the posts it carries and its own post's row end the same", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const inbox = await inboxOf(s);
    const carriedRow = await inbox();
    const ownRow = await inbox();
    const {
      slackMessage: _m,
      slackInput: _i,
      ...rest
    } = slackReply(s, sessionId);
    const result = await uow().appendInputAtomic({
      ...rest,
      origin: messageOrigin(message(SECOND), {
        topic: {
          topicId: s.topicId,
          engagement: "bound",
          carried: [
            {
              ts: THIRD,
              requester: { kind: "slack_user", id: "U0CONTEXT" },
              inboundEventId: carriedRow,
            },
          ],
          ownInboundEventId: ownRow,
        },
      }),
    });
    expect(result.outcome).toBe("accepted");
    const own = { requester_kind: "user", requester_id: s.userId };
    expect(await inputsOf(sessionId)).toEqual([
      { ts: FIRST, topic: s.topicId, ...own, sequence: 1 },
      { ts: SECOND, topic: s.topicId, ...own, sequence: 2 },
      {
        ts: THIRD,
        topic: s.topicId,
        requester_kind: "slack_user",
        requester_id: "U0CONTEXT",
        sequence: 2,
      },
    ]);
    expect(await inboxRow(carriedRow)).toEqual(ENDED);
    expect(await inboxRow(ownRow)).toEqual(ENDED);
  });

  test("a turn whose own post's inbox row is no longer waiting is undone, and writes nothing", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const ownRow = await (await inboxOf(s))("processed");
    const before = await written();
    const was = await stored(sessionId);
    await expect(
      append(s, sessionId, bound(s, { ownInboundEventId: ownRow })),
    ).rejects.toThrow("is no longer waiting");
    expect(await written()).toEqual(before);
    expect(await stored(sessionId)).toEqual(was);
  });
});

describe("an input a conversation turn hands to a session: its key space", () => {
  const handed = (s: Stage, turnId: string, key: string) => ({
    idempotencyKey: key,
    conversationTurnId: turnId,
    slackInput: {
      topicId: s.topicId,
      engagement: "mention" as const,
    },
    carriedSources: { direct: [place(THIRD)], inherited: [] },
  });

  /** The conversation turn, decided to hand its message to the session. */
  async function decided(
    s: Stage,
    sessionId: string,
    turnId: string,
    effect: string | null,
  ) {
    await client.exec("SET session_replication_role = replica");
    await db.execute(sql`
      INSERT INTO conversation_turns (
        id, workspace_id, agent_id, conversation_id, origin, state,
        requester_kind, requester_id, decision, ended_at,
        routed_session_id, task_effect
      ) VALUES (
        ${turnId}::uuid, ${s.workspaceId}::uuid, ${s.agentId}::uuid,
        ${s.conversationId}::uuid, 'm2', 'decided', 'user', ${s.userId},
        'route_to_task', now(), ${sessionId}::uuid, ${effect}
      )`);
    await client.exec("SET session_replication_role = DEFAULT");
  }

  const keys = async () =>
    rowsOf<{ operation: string; resource: string; key: string }>(
      await db.execute(sql`
        SELECT operation, resource, key FROM idempotency_keys
        ORDER BY operation, resource, key`),
    );

  test("the turn is the key, in a space no key a caller sends can name", async () => {
    const s = await stage();
    const link = randomUUID();
    const sessionId = await created(s, { idempotencyKey: link });
    const turnId = randomUUID();
    const first = await append(
      s,
      sessionId,
      handed(s, turnId, `conversation_route:${turnId}`),
    );
    if (first.outcome !== "accepted") throw new Error(first.outcome);
    expect(conversationTurnInputScope(sessionId)).toBe(
      `${sessionId}:conversation_turn`,
    );
    expect(await keys()).toEqual([
      {
        operation: APPEND_MESSAGE,
        resource: `${sessionId}:conversation_turn`,
        key: turnId,
      },
      { operation: CREATE_SESSION, resource: SESSIONS_RESOURCE, key: link },
    ]);

    // The same turn under any other key: its first answer. With another body:
    // a conflict.
    expect(await append(s, sessionId, handed(s, turnId, "another"))).toEqual({
      outcome: "replayed",
      response: first.response,
    });
    expect(
      await append(s, sessionId, {
        ...handed(s, turnId, "another"),
        payloadHash: "another",
      }),
    ).toEqual({ outcome: "conflict" });

    // A caller's own key spelled as the turn's id is a key of the session's
    // own space: a new input.
    const own = await append(s, sessionId, {
      idempotencyKey: turnId,
      slackMessage: message(THIRD),
    });
    expect(own.outcome).toBe("accepted");
    expect(
      (await keys()).filter((row) => row.operation === APPEND_MESSAGE),
    ).toEqual([
      { operation: APPEND_MESSAGE, resource: sessionId, key: turnId },
      {
        operation: APPEND_MESSAGE,
        resource: `${sessionId}:conversation_turn`,
        key: turnId,
      },
    ]);
  });

  test.each([
    ["refused", "conflict"],
    ["failed", "conflict"],
    ["voided", "conflict"],
    ["routed", "accepted"],
    [null, "accepted"],
  ] as const)("a turn whose task effect is %p: %s", async (effect, outcome) => {
    const s = await stage();
    const sessionId = await created(s);
    const before = await written();
    const turnId = randomUUID();
    await decided(s, sessionId, turnId, effect);
    const result = await append(
      s,
      sessionId,
      handed(s, turnId, `conversation_route:${turnId}`),
    );
    expect(result.outcome).toBe(outcome);
    if (outcome === "conflict") expect(await written()).toEqual(before);
  });

  test("a hand-off accepted before its turn ended otherwise is answered as it was", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const turnId = randomUUID();
    const input = handed(s, turnId, `conversation_route:${turnId}`);
    const first = await append(s, sessionId, input);
    if (first.outcome !== "accepted") throw new Error(first.outcome);
    await decided(s, sessionId, turnId, "refused");
    expect(await append(s, sessionId, input)).toEqual({
      outcome: "replayed",
      response: first.response,
    });
  });

  test("a hand-off carrying a source Slack deleted is refused, and writes nothing", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const before = await written();
    const untouched = await stored(sessionId);
    await deleteAt(s, THIRD);
    const turnId = randomUUID();
    expect(
      await append(
        s,
        sessionId,
        handed(s, turnId, `conversation_route:${turnId}`),
      ),
    ).toEqual({ outcome: "source_deleted" });
    expect(await written()).toEqual(before);
    expect(await stored(sessionId)).toEqual(untouched);
  });
});

/**
 * What the acceptances wrote for the session, as far as these columns go,
 * with each id replaced by what it names, or by its order of appearance when
 * the write made it.
 */
async function rowsWritten(
  s: Stage,
  sessionId: string,
  named: Record<string, string> = {},
) {
  const read = async (query: ReturnType<typeof sql>) =>
    rowsOf<Record<string, unknown>>(await db.execute(query));
  const id = sql`${sessionId}::uuid`;
  const rows = {
    sessions: await read(sql`
      SELECT owner_id, workspace_id, channel, parent_conversation_id, title,
        title_source, status, admission_state, repository_mode, model,
        preview, created_by_user_id, created_by_api_key_id, usage_basis,
        usage_team_id IS NOT NULL AS usage_team, requester_kind, requester_id,
        caller_limit, caller_limit_digest, platform_prompt, task_request,
        task_interpretation, task_closing, source_deleted_at
      FROM sessions WHERE id = ${id}`),
    session_shares: await read(sql`
      SELECT owner_id, workspace_id, scope FROM session_shares
      WHERE session_id = ${id}`),
    turns: await read(sql`
      SELECT sequence, message, status, actor_id, channel, slack_message,
        sources, usage_basis, usage_team_id IS NOT NULL AS usage_team,
        requester_kind, requester_id, requester_auth, caller_channel,
        caller_limit_digest, prepended_turn, prepend_skip_reason,
        trace_context
      FROM turns WHERE session_id = ${id} ORDER BY sequence`),
    conversation_inputs: await read(sql`
      SELECT i.id, i.workspace_id, i.agent_id, i.topic_id, i.seq,
        i.slack_team_id, i.slack_channel_id, i.slack_ts, i.requester_kind,
        i.requester_id, t.sequence AS turn
      FROM conversation_inputs i JOIN turns t ON t.id = i.turn_id
      WHERE t.session_id = ${id} ORDER BY i.topic_id, i.seq`),
    conversation_engagements: await read(sql`
      SELECT workspace_id, agent_id, team_id, channel_id, ts, kind
      FROM conversation_engagements WHERE session_id = ${id} ORDER BY ts`),
    queue_messages: await read(sql`
      SELECT t.sequence AS turn, q.kind, q.payload, q.claimed_by
      FROM queue_messages q JOIN turns t ON t.id = q.turn_id
      WHERE q.session_id = ${id} ORDER BY q.id`),
    unassigned_sessions: await read(sql`
      SELECT partition FROM unassigned_sessions WHERE session_id = ${id}`),
    acceptances: await read(sql`
      SELECT k.principal, k.operation, k.resource, k.key, k.payload_hash,
        r.owner_id, r.actor, r.request_id IS NOT NULL AS request,
        r.operation AS receipt_operation, r.target_ref, r.result
      FROM idempotency_keys k JOIN receipts r ON r.id = k.receipt_id
      WHERE r.target_ref->>'session_id' = ${sessionId}
      ORDER BY (r.target_ref->>'turn_id')::int`),
  };
  const names: Record<string, string> = {
    [s.workspaceId]: "<workspace>",
    [s.agentId]: "<agent>",
    [s.userId]: "<user>",
    [s.installationId]: "<installation>",
    [s.conversationId]: "<conversation>",
    [s.topicId]: "<topic>",
    [s.linkedAccountId]: "<linked account>",
    [sessionId]: "<session>",
    ...named,
  };
  let made = 0;
  const text = JSON.stringify(rows).replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
    (found) => {
      names[found] ??= `<made ${++made}>`;
      return names[found] as string;
    },
  );
  return JSON.parse(text) as unknown;
}

// The rows as main wrote them before the session contract moved to a neutral
// origin, for these inputs and these columns. A change of the contract's
// shape leaves the file as it is.
const GOLDEN = join(
  import.meta.dir,
  "../../../../tests/fixtures/golden/db/session-acceptance.json",
);

describe("the rows an acceptance writes (golden)", () => {
  const LINK = "00000000-0000-4000-8000-0000000000a1";
  const TURN = "00000000-0000-4000-8000-0000000000a2";
  let golden: Record<string, unknown>;

  beforeEach(async () => {
    golden = (await Bun.file(GOLDEN).json()) as Record<string, unknown>;
  });

  test("a session a Slack mention opens, then a reply in its thread", async () => {
    const s = await stage();
    const sessionId = await created(s, { idempotencyKey: LINK });
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.slackCreate,
    );
    expect((await append(s, sessionId)).outcome).toBe("accepted");
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.slackAppend,
    );
  });

  test("a task a conversation turn opens in a private channel, then a turn handed to it", async () => {
    const s = await stage();
    const sessionId = await created(s, {
      idempotencyKey: LINK,
      shareScope: "private_channel",
      task: task(),
    });
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.taskCreate,
    );
    const handed = await append(s, sessionId, {
      idempotencyKey: `conversation_route:${TURN}`,
      conversationTurnId: TURN,
      slackInput: {
        topicId: s.topicId,
        engagement: "mention",
      },
      carriedSources: { direct: [place(THIRD)], inherited: [] },
    });
    expect(handed.outcome).toBe("accepted");
    expect(
      await rowsWritten(s, sessionId, {
        [LINK]: "<link>",
        [TURN]: "<conversation turn>",
      }),
    ).toEqual(golden.handedAppend);
  });
});

describe("an input given by its origin (94S-2631)", () => {
  const LINK = "00000000-0000-4000-8000-0000000000a1";
  const TURN = "00000000-0000-4000-8000-0000000000a2";
  let golden: Record<string, unknown>;

  beforeEach(async () => {
    golden = (await Bun.file(GOLDEN).json()) as Record<string, unknown>;
  });

  /** The input without the old form's Slack fields. */
  function byOrigin<T extends AcceptSessionInput | AppendMessageInput>(
    input: T,
  ): T {
    const { slackMessage: _m, slackInput: _i, ...rest } = input;
    return rest as T;
  }
  const createBy = (s: Stage, more: Partial<AcceptSessionInput>) =>
    uow().acceptInputAtomic(byOrigin(slackStart(s, more)));
  const appendBy = (
    s: Stage,
    sessionId: string,
    more: Partial<AppendMessageInput>,
  ) => uow().appendInputAtomic(byOrigin(slackReply(s, sessionId, more)));
  async function createdBy(s: Stage, more: Partial<AcceptSessionInput>) {
    const result = await createBy(s, more);
    if (result.outcome !== "accepted") throw new Error(result.outcome);
    return result.response.session_id;
  }

  const mention = (s: Stage) => ({
    topicId: s.topicId,
    engagement: "mention" as const,
  });
  const bound = (s: Stage) => ({
    topicId: s.topicId,
    engagement: "bound" as const,
  });

  test("a Slack mention's session, then a reply in its thread, write the rows the old form writes", async () => {
    const s = await stage();
    const sessionId = await createdBy(s, {
      idempotencyKey: LINK,
      origin: messageOrigin(message(FIRST), { topic: mention(s) }),
    });
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.slackCreate,
    );
    const reply = await appendBy(s, sessionId, {
      origin: messageOrigin(message(SECOND), { topic: bound(s) }),
    });
    expect(reply.outcome).toBe("accepted");
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.slackAppend,
    );
  });

  test("a task a conversation turn opens, then a turn handed to it, write the rows the old form writes", async () => {
    const s = await stage();
    const { sources = null, ...opened } = task();
    const sessionId = await createdBy(s, {
      idempotencyKey: LINK,
      shareScope: "private_channel",
      task: opened,
      origin: messageOrigin(message(FIRST), { topic: mention(s), sources }),
    });
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.taskCreate,
    );
    const handed = await appendBy(s, sessionId, {
      idempotencyKey: `conversation_route:${TURN}`,
      conversationTurnId: TURN,
      origin: messageOrigin(message(SECOND), {
        topic: mention(s),
        sources: { direct: [place(THIRD)], inherited: [] },
      }),
    });
    expect(handed.outcome).toBe("accepted");
    expect(
      await rowsWritten(s, sessionId, {
        [LINK]: "<link>",
        [TURN]: "<conversation turn>",
      }),
    ).toEqual(golden.handedAppend);
  });

  test("a reply carrying a post beside its own, handed on by no conversation turn, keeps the sources the old form keeps: in either form, and with the forms taking turns in one session (94S-2747)", async () => {
    const FOURTH = "1792800000.000400";
    const FIFTH = "1792800000.000500";
    // Each a reply in the thread and the post it takes together with it.
    const replies = [
      { own: SECOND, carried: THIRD },
      { own: FOURTH, carried: FIFTH },
    ];
    const topicOf = (s: Stage, carried: string) => ({
      ...bound(s),
      carried: [
        {
          ts: carried,
          requester: { kind: "slack_user" as const, id: "U0CONTEXT" },
          inboundEventId: null,
        },
      ],
    });
    const sourcesOfReply = (carried: string) => ({
      direct: [place(carried)],
      inherited: [],
    });
    const writer = {
      old: (s: Stage, sessionId: string, r: (typeof replies)[number]) =>
        append(s, sessionId, {
          idempotencyKey: `${TEAM}:${CHANNEL}:${r.own}`,
          slackMessage: message(r.own),
          slackInput: topicOf(s, r.carried),
          carriedSources: sourcesOfReply(r.carried),
        }),
      origin: (s: Stage, sessionId: string, r: (typeof replies)[number]) =>
        appendBy(s, sessionId, {
          idempotencyKey: `${TEAM}:${CHANNEL}:${r.own}`,
          origin: messageOrigin(message(r.own), {
            topic: topicOf(s, r.carried),
            sources: sourcesOfReply(r.carried),
          }),
        }),
    };
    const read = async (query: ReturnType<typeof sql>) =>
      rowsOf<Record<string, unknown>>(await db.execute(query));
    type Key = { ts: string; team_id: string; channel_id: string };
    type Kept = { direct: Key[]; inherited: Key[] };
    const kept: Record<string, unknown> = {};
    for (const forms of [
      ["old", "old"],
      ["origin", "origin"],
      ["old", "origin"],
      ["origin", "old"],
    ] as const) {
      const s = await stage();
      const sessionId = await created(s);
      for (const [i, form] of forms.entries()) {
        const reply = replies[i];
        if (!reply) throw new Error("no reply");
        expect((await writer[form](s, sessionId, reply)).outcome).toBe(
          "accepted",
        );
      }
      const inputs = await read(sql`
        SELECT i.id::text AS id, i.slack_ts AS ts, i.requester_kind,
          i.requester_id, t.sequence
        FROM conversation_inputs i JOIN turns t ON t.id = i.turn_id
        WHERE t.session_id = ${sessionId}::uuid ORDER BY i.seq`);
      const tsOf = new Map(inputs.map((input) => [input.id, input.ts]));
      // A key's input is the session's input of its message, or it is named.
      const keys = (list: (Key & { input_id?: string })[]) =>
        list.map(({ input_id, ...key }) => ({
          ...key,
          input: tsOf.get(input_id) === key.ts ? "its" : input_id,
        }));
      const turns = await read(sql`
        SELECT sequence, sources FROM turns
        WHERE session_id = ${sessionId}::uuid ORDER BY sequence`);
      kept[forms.join(" then ")] = {
        sources: turns.map(({ sequence, sources }) => ({
          sequence,
          direct: keys((sources as Kept).direct),
          inherited: keys((sources as Kept).inherited),
        })),
        inputs: inputs.map(({ id: _id, requester_id, ...input }) => ({
          ...input,
          requester: requester_id === s.userId ? "member" : requester_id,
        })),
      };
    }
    const at = (...ts: string[]) =>
      ts.map((t) => ({ ...place(t), input: "its" }));
    const member = { requester_kind: "user", requester: "member" };
    const context = { requester_kind: "slack_user", requester: "U0CONTEXT" };
    // Each turn's direct sources are its own post and the one it carries;
    // what it inherits is every earlier turn's.
    expect(kept["old then old"]).toEqual({
      sources: [
        { sequence: 1, direct: at(FIRST), inherited: [] },
        { sequence: 2, direct: at(SECOND, THIRD), inherited: at(FIRST) },
        {
          sequence: 3,
          direct: at(FOURTH, FIFTH),
          inherited: at(FIRST, SECOND, THIRD),
        },
      ],
      inputs: [
        { ts: FIRST, ...member, sequence: 1 },
        { ts: SECOND, ...member, sequence: 2 },
        { ts: THIRD, ...context, sequence: 2 },
        { ts: FOURTH, ...member, sequence: 3 },
        { ts: FIFTH, ...context, sequence: 3 },
      ],
    });
    expect(kept["origin then origin"]).toEqual(kept["old then old"]);
    expect(kept["old then origin"]).toEqual(kept["old then old"]);
    expect(kept["origin then old"]).toEqual(kept["old then old"]);
  });

  test("what a conversation turn read, kept by an earlier build in no shape a reader reads, is read as nothing in either form: the task opens and takes its hand-off", async () => {
    // A ts in no form Slack gives, as an earlier build's parser let one in.
    const unreadable = {
      direct: [{ team_id: TEAM, channel_id: CHANNEL, ts: "1792800000" }],
      inherited: [],
    } as unknown as StoredSourceSet;
    const kept: Record<string, unknown> = {};
    for (const form of ["old", "origin"] as const) {
      const s = await stage();
      const { sources: _s, ...opened } = task();
      const sessionId =
        form === "old"
          ? await created(s, {
              idempotencyKey: LINK,
              task: { ...opened, sources: unreadable },
            })
          : await createdBy(s, {
              idempotencyKey: LINK,
              task: opened,
              origin: messageOrigin(message(FIRST), {
                topic: mention(s),
                sources: unreadable,
              }),
            });
      const handOff = {
        idempotencyKey: `conversation_route:${TURN}`,
        conversationTurnId: TURN,
      };
      const handed =
        form === "old"
          ? await append(s, sessionId, {
              ...handOff,
              slackInput: mention(s),
              carriedSources: unreadable,
            })
          : await appendBy(s, sessionId, {
              ...handOff,
              origin: messageOrigin(message(SECOND), {
                topic: mention(s),
                sources: unreadable,
              }),
            });
      expect(handed.outcome).toBe("accepted");
      const turns = rowsOf<{ sequence: number; sources: unknown }>(
        await db.execute(sql`
          SELECT sequence, sources FROM turns
          WHERE session_id = ${sessionId}::uuid ORDER BY sequence`),
      );
      // As every reader reads the column.
      kept[form] = turns.map(({ sequence, sources }) => {
        const set = sourceSetOf(sources);
        const keys = (list: typeof set.direct) =>
          list.map((key) => ({ ...key.slack, input: key.inputId !== null }));
        return {
          sequence,
          direct: keys(set.direct),
          inherited: keys(set.inherited),
        };
      });
    }
    const its = (ts: string) => ({
      teamId: TEAM,
      channelId: CHANNEL,
      ts,
      input: true,
    });
    expect(kept.old).toEqual([
      { sequence: 1, direct: [], inherited: [] },
      { sequence: 2, direct: [its(SECOND)], inherited: [] },
    ]);
    expect(kept.origin).toEqual(kept.old);
  });

  test("a reply, in either form, names its input in an outbox row that holds its message", async () => {
    for (const form of ["old", "origin"] as const) {
      const s = await stage();
      const sessionId = await created(s);
      await client.query("SET session_replication_role = replica");
      const outboxId = randomUUID();
      await db.insert(schema.slackOutbox).values({
        id: outboxId,
        workspaceId: s.workspaceId,
        agentId: s.agentId,
        slackAppId: randomUUID(),
        installationId: s.installationId,
        kind: "reply",
        channelId: CHANNEL,
        threadTs: FIRST,
        sessionId,
        body: { text: "done" },
        dedupeKey: randomUUID(),
        sources: { direct: [place(SECOND)], inherited: [] },
      });
      await client.query("SET session_replication_role = origin");
      const reply =
        form === "old"
          ? await append(s, sessionId)
          : await appendBy(s, sessionId, {
              origin: messageOrigin(message(SECOND), { topic: bound(s) }),
            });
      expect(reply.outcome).toBe("accepted");
      const [input] = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT id::text FROM conversation_inputs WHERE slack_ts = ${SECOND}
            AND topic_id = ${s.topicId}::uuid`),
      );
      if (input === undefined) throw new Error("no input for the reply");
      const [outbox] = await db
        .select({ sources: schema.slackOutbox.sources })
        .from(schema.slackOutbox)
        .where(eq(schema.slackOutbox.id, outboxId));
      expect(outbox?.sources as unknown).toEqual({
        direct: [{ input_id: input.id, ...place(SECOND) }],
        inherited: [],
      });
    }
  });

  /** A Slack origin as another surface, or a build that knows none, sends it. */
  const as = (
    origin: SessionInputOrigin,
    surface: string,
  ): SessionInputOrigin => ({ ...origin, surface });
  const REFUSED = "the acceptance takes no input of this origin";

  test("an input's, refused, writes nothing", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const origin = messageOrigin(message(SECOND), { topic: bound(s) });
    const before = await written();
    const was = await stored(sessionId);
    for (const more of [
      // A surface no build knows.
      { origin: as(origin, "teams") },
      // A surface known, not Slack's part's to read.
      { origin: as(origin, "web"), channel: "web" },
      // Another surface than the request's.
      { origin, channel: "api" },
      // A place that is no Slack message.
      { origin: { ...origin, ref: { ts: SECOND } as never } },
      // An intake Slack cannot read.
      { origin: { ...origin, intake: { topic: "t" } } },
    ] satisfies Partial<AppendMessageInput>[]) {
      await expect(appendBy(s, sessionId, more)).rejects.toThrow(REFUSED);
    }
    // Given beside one of the old form's fields, or with no surface.
    const given = byOrigin(slackReply(s, sessionId, { origin }));
    const { channel: _channel, ...unplaced } = given;
    for (const input of [
      { ...given, slackMessage: message(SECOND) },
      { ...given, slackInput: bound(s) },
      { ...given, carriedSources: null },
      unplaced,
    ]) {
      await expect(uow().appendInputAtomic(input)).rejects.toThrow(REFUSED);
    }
    expect(await written()).toEqual(before);
    expect(await stored(sessionId)).toEqual(was);
  });

  test("a new session's, refused, writes nothing; what a conversation turn read is a task's alone", async () => {
    const s = await stage();
    const origin = messageOrigin(message(FIRST), { topic: mention(s) });
    for (const more of [
      { origin: as(origin, "teams") },
      // What a conversation turn read, for a session that is no task.
      {
        origin: messageOrigin(message(FIRST), {
          topic: mention(s),
          sources: { direct: [place(FIRST)], inherited: [] },
        }),
      },
      // A task's sources in the old form beside an origin.
      { origin, task: task() },
    ] satisfies Partial<AcceptSessionInput>[]) {
      await expect(createBy(s, more)).rejects.toThrow(REFUSED);
    }
    // Given beside one of the old form's fields.
    const given = byOrigin(slackStart(s, { origin }));
    for (const input of [
      { ...given, slackMessage: message(FIRST) },
      { ...given, slackInput: mention(s) },
    ]) {
      await expect(uow().acceptInputAtomic(input)).rejects.toThrow(REFUSED);
    }
    expect(await written()).toEqual(NOTHING);
  });

  test("a request sent again is answered before its origin is read", async () => {
    const s = await stage();
    const origin = messageOrigin(message(FIRST), { topic: mention(s) });
    const first = await createBy(s, { idempotencyKey: LINK, origin });
    if (first.outcome !== "accepted") throw new Error(first.outcome);
    expect(
      await createBy(s, { idempotencyKey: LINK, origin: as(origin, "teams") }),
    ).toEqual({ outcome: "replayed", response: first.response });
  });
});

const PROMPT: PlatformPrompt = {
  prompt_revision: 3,
  agent_identity: { name: "notes", description: "Writes the notes" },
  origin_surface: "slack_channel",
  language: "ko",
  repository: null,
};

// Every row of one such session, each column as main stored it before the
// session contract moved to a neutral origin: what an earlier build leaves
// for this one to go on from.
const OLD_ROWS = join(
  import.meta.dir,
  "../../../../tests/fixtures/golden/db/slack-session-rows-before-a1.json",
);

describe("a session with a platform prompt, made here or left by an earlier build (golden)", () => {
  const LINK = "00000000-0000-4000-8000-0000000000a1";
  let golden: Record<string, unknown>;

  beforeEach(async () => {
    golden = (await Bun.file(GOLDEN).json()) as Record<string, unknown>;
  });

  /** The session as the earlier build wrote it, in this stage. */
  async function left(s: Stage) {
    const old = (await Bun.file(OLD_ROWS).json()) as {
      rows: Record<string, Record<string, unknown>[]>;
      storage_usage: { scope: string; bytes: number }[];
    };
    const seeded = await seedRows(db, old.rows, {
      "<workspace>": s.workspaceId,
      "<agent>": s.agentId,
      "<user>": s.userId,
      "<installation>": s.installationId,
      "<conversation>": s.conversationId,
      "<topic>": s.topicId,
      "<linked account>": s.linkedAccountId,
      "<release>": s.releaseId,
    });
    for (const usage of old.storage_usage) {
      await db.execute(sql`
        UPDATE storage_usage SET bytes = ${usage.bytes}
        WHERE scope = ${usage.scope}`);
    }
    return {
      sessionId: seeded.ids["<session>"] as string,
      rows: seeded.rows,
    };
  }

  /** The session's row but for the time of its last change. */
  async function sessionRow(sessionId: string) {
    const { session } = (await stored(sessionId)) as {
      session: Record<string, unknown>;
    };
    const { updated_at: _, ...rest } = session;
    return rest;
  }

  test("made here, the prompt is stored as given, and a reply leaves it so", async () => {
    const s = await stage();
    const sessionId = await created(s, {
      idempotencyKey: LINK,
      platformPrompt: PROMPT,
    });
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.promptedCreate,
    );
    expect((await append(s, sessionId)).outcome).toBe("accepted");
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.promptedAppend,
    );
  });

  test("left by an earlier build, its rows read as the ones made here, and a reply writes what it writes here and leaves the session's row as it was", async () => {
    const s = await stage();
    const { sessionId } = await left(s);
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.promptedCreate,
    );
    const row = await sessionRow(sessionId);
    expect((await append(s, sessionId)).outcome).toBe("accepted");
    expect(await rowsWritten(s, sessionId, { [LINK]: "<link>" })).toEqual(
      golden.promptedAppend,
    );
    expect(await sessionRow(sessionId)).toEqual(row);
  });

  test("left by an earlier build, the request that made it is answered, sent again, as that build answered it", async () => {
    const s = await stage();
    const { rows } = await left(s);
    const before = await written();
    const again: unknown = await create(s, {
      idempotencyKey: LINK,
      platformPrompt: PROMPT,
    });
    expect(again).toEqual({
      outcome: "replayed",
      response: rows.receipts?.[0]?.result,
    });
    expect(await written()).toEqual(before);
  });
});
