import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { conversationTopicIdSchema } from "@werft-ai/contracts";
import type {
  AcceptSessionInput,
  AppendMessageInput,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessions, surfaceBindings } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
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
import {
  APPEND_MESSAGE,
  CREATE_SESSION,
  conversationTurnInputScope,
  createPostgresSessionUnitOfWork,
  SESSIONS_RESOURCE,
} from "./postgres-unit-of-work.ts";

// What the acceptance of a session's input holds to today, for an input that
// came from Slack: the order its refusals come in, that a refusal writes
// nothing, that a request sent again is answered before anything is judged,
// the key space a conversation turn's hand-off has to itself, and the rows an
// acceptance writes. Each is what a later change of the acceptance's shape
// must leave as it is.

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

const deleteAt = (s: Stage, ts: string) =>
  createPostgresSlackSourceMarkStore(db).markDeleted({
    workspaceId: s.workspaceId,
    teamId: TEAM,
    channelId: CHANNEL,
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

/** How many rows an acceptance writes there are, in the whole database. */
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
        (SELECT count(*)::int FROM idempotency_keys) AS keys`),
  );
  return row;
}

const NOTHING = {
  sessions: 0,
  turns: 0,
  shares: 0,
  inputs: 0,
  engagements: 0,
  receipts: 0,
  keys: 0,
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

  test("a stop of another channel, and a delete of another message, refuse nothing", async () => {
    const s = await stage();
    await deleteAt(s, SECOND);
    await stopChannel(s);
    expect(
      (
        await create(s, {
          slackMessage: { ...message(FIRST), channel_id: "C0ELSE" },
        })
      ).outcome,
    ).toBe("accepted");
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
    const again = await create(s, {
      idempotencyKey: key,
      limits: FULL,
      task: task({ openLimits: { conversation: 0, agent: 0 } }),
    });
    expect(again).toEqual({ outcome: "replayed", response: first.response });
    expect(await written()).toEqual(before);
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
  test("a session stopped for a deleted source says so before an emergency stop, the stop before its admission; a deleted message before a full installation; each writes nothing", async () => {
    const s = await stage();
    const sessionId = await created(s);
    const before = await written();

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

    await stopChannel(s);
    await db
      .update(sessions)
      .set({ admissionState: "paused" })
      .where(eq(sessions.id, sessionId));
    expect(await append(s, sessionId, third)).toEqual({
      outcome: "emergency_stopped",
    });
    await turnOn(s);
    expect(await append(s, sessionId, third)).toEqual({
      outcome: "rejected",
      admissionState: "paused",
    });

    await stopChannel(s);
    await db
      .update(sessions)
      .set({ sourceDeletedAt: new Date() })
      .where(eq(sessions.id, sessionId));
    expect(await append(s, sessionId, third)).toEqual({
      outcome: "source_deleted",
      sessionStopped: true,
    });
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
    expect(await append(s, sessionId, { limits: FULL })).toEqual({
      outcome: "replayed",
      response: first.response,
    });
    expect(await append(s, sessionId, { payloadHash: "another" })).toEqual({
      outcome: "conflict",
    });
    expect(await written()).toEqual(before);
  });
});

describe("a reply the thread-reply rule judged", () => {
  test("is taken as any reply while M1's gate is closed: its input, and no judgment asked for", async () => {
    const s = await stage();
    const sessionId = await created(s);
    expect(
      (
        await append(s, sessionId, {
          slackInput: {
            topicId: s.topicId,
            engagement: "bound",
            judgment: { rule: { decision: "reply", reason: "default_reply" } },
          },
        })
      ).outcome,
    ).toBe("accepted");
    expect(await written()).toMatchObject({ turns: 2, inputs: 2 });
    const [asked] = rowsOf<{ n: number }>(
      await db.execute(
        sql`SELECT count(*)::int AS n FROM conversation_judgments`,
      ),
    );
    expect(asked?.n).toBe(0);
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

    // The same turn under any other key, and another body: its first answer.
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
    const result = await append(
      s,
      sessionId,
      handed(s, turnId, `conversation_route:${turnId}`),
    );
    expect(result.outcome).toBe(outcome);
    if (outcome === "conflict") expect(await written()).toEqual(before);
  });
});

/**
 * Every row an acceptance wrote for the session, with each id replaced by
 * what it names, or by its order of appearance when the write made it.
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
// origin. A change of the contract's shape leaves the file as it is: a host of
// the build before and one of the build after write the same rows to one
// database.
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
