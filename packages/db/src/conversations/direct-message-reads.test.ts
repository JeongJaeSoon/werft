import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationTopicId,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationTopicIdSchema,
  DM_NOT_STARTED_REASON_VALUES,
  type DmTurnEndReason,
  dmConversationMessageSchema,
  dmMessageSchema,
  dmTopicItemSchema,
} from "@werft-ai/contracts";
import {
  AuthorizationUndecidedError,
  callerFor,
  createAuthorizationPolicy,
  createDirectMessageReadService,
  InvalidCursorError,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { sessionVisibleTo } from "../access-control/index.ts";
import { encodeMicrosCursor } from "../cursors.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { storedReason } from "../schema-shared.ts";
import { rowsOf } from "../statement-rows.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresConversationAccess } from "./conversation-access.ts";
import { createPostgresConversationInputStore } from "./conversation-inputs.ts";
import { createPostgresDirectMessageReadStore } from "./direct-message-reads.ts";
import { createPostgresDmTalkReadStore } from "./dm-talk-reads.ts";

let client: PGlite;
let db: Database;
let WORKSPACE: string;
let AGENT: string;
let ME: string;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the reads look at; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  WORKSPACE = randomUUID();
  AGENT = randomUUID();
  ME = randomUUID();
});

afterEach(async () => {
  await client.close();
});

const store = () => createPostgresDirectMessageReadStore(db);
const at = (second: number) =>
  new Date(Date.UTC(2026, 11, 7, 5, 0, second)).toISOString();

async function dm(person = ME, agentId = AGENT): Promise<ConversationId> {
  const id = conversationIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id)
     VALUES ($1, $2, $3, 'dm', $4)`,
    [id, WORKSPACE, agentId, person],
  );
  return id;
}

async function topic(
  conversationId: ConversationId,
  options: { second?: number; thread?: string; agentId?: string } = {},
): Promise<ConversationTopicId> {
  const id = conversationTopicIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
       conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts, created_at)
     VALUES ($1, $2, $3, $4, 'dm', $5, $6, $7, $8)`,
    [
      id,
      WORKSPACE,
      options.agentId ?? AGENT,
      conversationId,
      options.thread === undefined ? null : "T0DM",
      options.thread === undefined ? null : "D0DM",
      options.thread ?? null,
      at(options.second ?? 0),
    ],
  );
  return id;
}

let seq = 0;
async function webInput(
  conversationId: ConversationId,
  topicId: ConversationTopicId,
  text: string,
  options: {
    second?: number;
    mirror?: "not_target" | "pending" | "unconfirmed";
    slackTs?: string;
    notStarted?: string;
  } = {},
): Promise<string> {
  const holder = randomUUID();
  const id = randomUUID();
  seq += 1;
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id, input_text, created_at)
     VALUES ($1, $2, $3, $4, $5, 'web_input', 'received', 'user', $6, $7, $8)`,
    [
      holder,
      WORKSPACE,
      AGENT,
      conversationId,
      topicId,
      ME,
      text,
      at(options.second ?? 0),
    ],
  );
  await client.query(
    `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq,
       requester_kind, requester_id, client_message_id, conversation_turn_id,
       body_sha256, slack_mirror, slack_team_id, slack_channel_id, slack_ts, received_at,
       not_started_reason)
     VALUES ($1, $2, $3, $4, $5, 'user', $6, $7, $8,
       sha256(convert_to($9, 'UTF8')), $10, $11, $12, $13, $14, $15)`,
    [
      id,
      WORKSPACE,
      AGENT,
      topicId,
      seq,
      ME,
      randomUUID(),
      holder,
      text,
      options.mirror ?? "pending",
      options.slackTs === undefined ? null : "T0DM",
      options.slackTs === undefined ? null : "D0DM",
      options.slackTs ?? null,
      at(options.second ?? 0),
      options.notStarted ?? null,
    ],
  );
  return id;
}

type TurnOptions = {
  inputId?: string | null;
  attempt?: number;
  second?: number;
  state?: "running" | "decided" | "no_decision" | "voided_by_delete";
  decision?: "reply" | "no_reply" | "spawn_task";
  answer?: string;
  limit?: "time_limit";
  queue?: "queued" | "leased" | "ended";
  outcome?: unknown;
  /** null: an older image's refusal, which kept no refused_by. */
  refusedBy?: "budget" | "unknown_price_tokens" | null;
  /** The call's reserve, kept when it alone took the budget over its line. */
  reserveCost?: number;
  unknownPriceToo?: boolean;
  engagedTs?: string;
  /** The turn row's own end reason. */
  endReason?: string;
  /** What refused it as it waited. */
  endDetail?: string;
};

async function turn(
  conversationId: ConversationId,
  topicId: ConversationTopicId,
  options: TurnOptions = {},
): Promise<string> {
  const id = randomUUID();
  const state = options.state ?? "decided";
  const decision = state === "decided" ? (options.decision ?? "reply") : null;
  const second = options.second ?? 0;
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
       topic_id, origin, state, requester_kind, requester_id, decision, answer_text,
       limit_reached, limit_reached_by, created_at, ended_at, end_reason,
       end_detail)
     VALUES ($1, $2, $3, $4, $5, 'm2', $6, 'user', $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      id,
      WORKSPACE,
      AGENT,
      conversationId,
      topicId,
      state,
      ME,
      decision,
      decision === "reply" ? (options.answer ?? "an answer") : null,
      options.limit ?? null,
      options.limit === undefined ? null : "runner",
      at(second),
      state === "running" ? null : at(second + 1),
      options.endReason ?? null,
      options.endDetail ?? null,
    ],
  );
  if (options.inputId !== null) {
    const queue = options.queue ?? (state === "running" ? "leased" : "ended");
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
         state, take_by, take_ms, turn_nonce, turn_ciphertext, lease_id, runtime_id,
         lease_expires_at, outcome, ended_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 1000, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        id,
        options.inputId ?? randomUUID(),
        options.attempt ?? 1,
        topicId,
        queue,
        at(second + 30),
        queue === "queued" ? new Uint8Array([1]) : null,
        queue === "queued" ? new Uint8Array([2]) : null,
        queue === "leased" ? randomUUID() : null,
        queue === "leased" ? randomUUID() : null,
        queue === "leased" ? at(second + 60) : null,
        queue === "ended"
          ? JSON.stringify(
              options.outcome ?? { outcome: "completed", text: "" },
            )
          : null,
        queue === "ended" ? at(second + 1) : null,
        at(second),
      ],
    );
  }
  if (options.refusedBy !== undefined) {
    await client.query(
      `INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
         requester_user_id, connection_id, path, model, max_tokens,
         max_request_bytes, call_key, expires_at, refusal, refused_by,
         refused_reserve_cost_usd, unknown_price_too, refused_budget_left_usd)
       VALUES ($1, sha256(convert_to($5, 'UTF8')), 'user', $2, 'c', '/v1/messages',
         'm', 1, 1, 'k:m2', $3, 'budget', $4, $6, $7, $8)`,
      [
        id,
        ME,
        at(second + 60),
        options.refusedBy,
        id,
        options.reserveCost ?? null,
        options.unknownPriceToo ?? null,
        options.reserveCost === undefined ? null : 0.01,
      ],
    );
  }
  if (options.engagedTs !== undefined) {
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, 'T0DM', 'D0DM', $3, 'mention', $4)`,
      [WORKSPACE, AGENT, options.engagedTs, id],
    );
  }
  return id;
}

const readTopic = (
  conversationId: ConversationId,
  topicId: ConversationTopicId,
  cursor?: string,
  limit = 50,
) =>
  store().topic({
    workspaceId: WORKSPACE,
    conversationId,
    topicId,
    cursor,
    limit,
  });

describe("the person's DM conversation", () => {
  test("is the DM row of that agent and person alone, and none is made", async () => {
    const mine = await dm();
    await dm(randomUUID());
    await dm(ME, randomUUID());
    const find = (agentId: string, personUserId: string) =>
      store().dmConversation({ workspaceId: WORKSPACE, agentId, personUserId });
    expect(await find(AGENT, ME)).toBe(mine);
    expect(await find(AGENT, randomUUID())).toBeNull();
    const count = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM conversations",
    );
    expect(count.rows[0]?.n).toBe(3);
  });

  test("of one person's DMs with two agents, each agent finds its own", async () => {
    const other = randomUUID();
    const withOther = await dm(ME, other);
    const mine = await dm();
    const find = (agentId: string) =>
      store().dmConversation({
        workspaceId: WORKSPACE,
        agentId,
        personUserId: ME,
      });
    expect([await find(AGENT), await find(other)]).toEqual([mine, withOther]);
  });
});

describe("a DM topic's messages", () => {
  test("a web message whose kept text is gone has no body and is unavailable, in the list's preview too", async () => {
    const c = await dm();
    const t = await topic(c);
    await webInput(c, t, "kept for a while", { second: 1 });
    await client.query(
      "DELETE FROM conversation_turns WHERE topic_id = $1 AND origin = 'web_input'",
      [t],
    );
    const [message] = (await readTopic(c, t))?.messages ?? [];
    expect([message?.body, message?.body_state]).toEqual([null, "unavailable"]);
    const { items } = await store().topics({
      workspaceId: WORKSPACE,
      conversationId: c,
      cursor: undefined,
      limit: 50,
    });
    expect(items[0]?.first_message).toEqual({
      source: "web",
      preview: null,
      body_state: "unavailable",
    });
  });

  test("a web message carries its text and its mirror; a posted one its Slack place", async () => {
    const c = await dm();
    // A web topic's thread is its first posted message's.
    const t = await topic(c, { thread: "1765083604.000200" });
    await webInput(c, t, "first", { second: 1, mirror: "not_target" });
    await webInput(c, t, "second", { second: 2, mirror: "pending" });
    await webInput(c, t, "third", { second: 3, mirror: "unconfirmed" });
    await webInput(c, t, "fourth", {
      second: 4,
      mirror: "pending",
      slackTs: "1765083604.000200",
    });
    const read = await readTopic(c, t);
    const messages = read?.messages ?? [];
    for (const message of messages) dmMessageSchema.parse(message);
    expect(messages.map((m) => [m.body, m.body_state, m.mirror])).toEqual([
      ["first", null, "not_target"],
      ["second", null, "pending"],
      ["third", null, "unconfirmed"],
      ["fourth", null, "posted"],
    ]);
    expect(messages[3]?.slack).toEqual({
      ts: "1765083604.000200",
      url: "https://slack.com/archives/D0DM/p1765083604000200",
    });
    expect(messages[0]?.slack).toBeNull();
    expect(
      messages.every((m) => m.source === "web" && m.turns.length === 0),
    ).toBe(true);
    expect(messages.every((m) => m.not_started === null)).toBe(true);
    expect(read?.topic.slack_thread).toEqual({
      url: "https://slack.com/archives/D0DM/p1765083604000200",
    });
    expect(read?.agentId).toBe(AGENT);
    expect(read?.thread).toEqual({
      teamId: "T0DM",
      channelId: "D0DM",
      ts: "1765083604.000200",
    });
  });

  test("a web message no turn answered carries the refusal kept from its start; one that got a turn since, or kept none, carries null", async () => {
    const c = await dm();
    const t = await topic(c);
    await webInput(c, t, "off", { second: 1, notStarted: "dm_off" });
    const later = await webInput(c, t, "paused, then sent again", {
      second: 2,
      notStarted: "agent_paused",
    });
    await turn(c, t, { inputId: later, second: 3 });
    await webInput(c, t, "before refusals were kept", { second: 4 });
    const messages = (await readTopic(c, t))?.messages ?? [];
    for (const message of messages) dmMessageSchema.parse(message);
    expect(
      messages.map((m) => [m.body, m.not_started, m.turns.length]),
    ).toEqual([
      ["off", { reason: "dm_off" }, 0],
      ["paused, then sent again", null, 1],
      ["before refusals were kept", null, 0],
    ]);
  });

  test("a web input keeps any start refusal a DM read names, the latest over the first, and no other: the column's check is DM_NOT_STARTED_REASON_VALUES without can_start", async () => {
    const c = await dm();
    const t = await topic(c);
    const input = conversationInputIdSchema.parse(
      await webInput(c, t, "hello"),
    );
    const inputs = createPostgresConversationInputStore(db);
    const kept = DM_NOT_STARTED_REASON_VALUES.filter(
      (reason) => reason !== "can_start",
    );
    for (const reason of kept) {
      await inputs.keepNotStarted({
        workspaceId: WORKSPACE,
        inputId: input,
        reason,
      });
      expect((await readTopic(c, t))?.messages[0]?.not_started, reason).toEqual(
        {
          reason,
        },
      );
    }
    const [check] = rowsOf<{ def: string }>(
      await db.execute(sql`
        SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'conversation_inputs_not_started_reason_check'`),
    );
    const allowed = [...(check?.def ?? "").matchAll(/'([a-z_]+)'::text/g)].map(
      (match) => match[1],
    );
    expect([...allowed].sort()).toEqual(kept.map(storedReason).sort());
    for (const reason of ["can_start", "dm_turned_off"]) {
      const refused = await client
        .query(
          "UPDATE conversation_inputs SET not_started_reason = $2 WHERE id = $1",
          [input, reason],
        )
        .then(
          () => null,
          (error: unknown) => String(error),
        );
      expect(refused, reason).toContain(
        "conversation_inputs_not_started_reason_check",
      );
    }
  });

  test("keeping a start refusal writes only the named workspace's input: another workspace's input id is left unwritten", async () => {
    const workspaceA = WORKSPACE;
    const cA = await dm();
    const inputA = await webInput(cA, await topic(cA), "in workspace A");
    WORKSPACE = randomUUID();
    AGENT = randomUUID();
    const workspaceB = WORKSPACE;
    const cB = await dm();
    const inputB = await webInput(cB, await topic(cB), "in workspace B");
    const reasonOf = async (id: string) =>
      rowsOf<{ not_started_reason: string | null }>(
        await db.execute(
          sql`SELECT not_started_reason FROM conversation_inputs WHERE id = ${id}::uuid`,
        ),
      )[0]?.not_started_reason;
    const inputs = createPostgresConversationInputStore(db);

    await inputs.keepNotStarted({
      workspaceId: workspaceA,
      inputId: conversationInputIdSchema.parse(inputB),
      reason: "dm_off",
    });
    expect(workspaceB).not.toBe(workspaceA);
    expect(await reasonOf(inputB)).toBeNull();

    await inputs.keepNotStarted({
      workspaceId: workspaceA,
      inputId: conversationInputIdSchema.parse(inputA),
      reason: "dm_off",
    });
    expect(await reasonOf(inputA)).toBe("dm_off");
    expect(await reasonOf(inputB)).toBeNull();
  });

  test("a topic is held to be a DM's by its own row: a DM conversation's is, a channel conversation's is not", async () => {
    const c = await dm();
    const t = await topic(c, { thread: "1765083600.000100" });
    expect((await readTopic(c, t))?.dm).toBe(true);

    const channel = conversationIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', 'T0DM', 'D0DM')`,
      [channel, WORKSPACE, AGENT],
    );
    const inChannel = conversationTopicIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
         conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'channel', 'T0DM', 'D0DM', '1765083601.000100')`,
      [inChannel, WORKSPACE, AGENT, channel],
    );
    const read = await readTopic(channel, inChannel);
    expect(read?.thread).toEqual({
      teamId: "T0DM",
      channelId: "D0DM",
      ts: "1765083601.000100",
    });
    expect(read?.dm).toBe(false);
  });

  test("a topic with no Slack thread names none to read Slack from", async () => {
    const c = await dm();
    const t = await topic(c);
    await webInput(c, t, "only here", { second: 1, mirror: "not_target" });
    const read = await readTopic(c, t);
    expect(read?.thread).toBeNull();
    expect(read?.topic.slack_thread).toBeNull();
  });

  test("a Slack message comes with no body, not loaded, at its mention's place", async () => {
    const c = await dm();
    const t = await topic(c, { thread: "1765083600.000100" });
    const turnId = await turn(c, t, {
      second: 5,
      engagedTs: "1765083600.000100",
      answer: "hello back",
    });
    const read = await readTopic(c, t);
    expect(read?.messages).toHaveLength(1);
    const [message] = read?.messages ?? [];
    expect(message).toMatchObject({
      source: "slack",
      body: null,
      body_state: "not_loaded",
      mirror: null,
      not_started: null,
      slack: {
        ts: "1765083600.000100",
        url: "https://slack.com/archives/D0DM/p1765083600000100",
      },
      sent_at: at(5),
    });
    expect(message?.turns.map((x) => [x.id, x.answer])).toEqual([
      [turnId, "hello back"],
    ]);
  });

  test("a message's tries are its turns, first first, each as it stands", async () => {
    const c = await dm();
    const t = await topic(c);
    const input = await webInput(c, t, "question", { second: 1 });
    await turn(c, t, {
      inputId: input,
      attempt: 3,
      second: 9,
      state: "running",
      queue: "queued",
    });
    await turn(c, t, {
      inputId: input,
      attempt: 1,
      second: 2,
      state: "no_decision",
      outcome: { outcome: "failed", reason: "not_taken" },
    });
    await turn(c, t, {
      inputId: input,
      attempt: 2,
      second: 5,
      state: "running",
      queue: "leased",
    });
    const [message] = (await readTopic(c, t))?.messages ?? [];
    expect(
      message?.turns.map((x) => [x.attempt, x.state, x.end_reason]),
    ).toEqual([
      [1, "ended", "not_taken"],
      [2, "running", null],
      [3, "waiting", null],
    ]);
    expect(message?.turns[2]?.waiting).toEqual({
      since: at(9),
      reason: "queued",
    });
    expect(message?.turns[1]?.waiting).toBeNull();
    expect(message?.turns[0]?.ended_at).toBe(at(3));
    expect((await readTopic(c, t))?.topic.open).toBe(true);
  });

  test("each end reads as its reason", async () => {
    const c = await dm();
    const t = await topic(c);
    const cases: [TurnOptions, DmTurnEndReason][] = [
      [{ state: "decided", decision: "no_reply" }, "decided"],
      [{ state: "voided_by_delete" }, "deleted"],
      [{ state: "no_decision", refusedBy: "budget" }, "budget"],
      [
        { state: "no_decision", refusedBy: "unknown_price_tokens" },
        "unknown_price_tokens",
      ],
      [{ state: "no_decision", limit: "time_limit" }, "time_limit"],
      [
        {
          state: "no_decision",
          outcome: { outcome: "failed", reason: "stale" },
        },
        "not_taken",
      ],
      [
        {
          state: "no_decision",
          outcome: { outcome: "failed", reason: "lease_expired" },
        },
        "lease_expired",
      ],
      [
        {
          state: "no_decision",
          outcome: { outcome: "failed", reason: "emergency_stopped" },
        },
        "stopped",
      ],
      [
        {
          state: "no_decision",
          outcome: { outcome: "failed", reason: "rollout_lowered" },
        },
        "stopped",
      ],
      [
        {
          state: "no_decision",
          outcome: { outcome: "failed", reason: "engine_error" },
        },
        "failed",
      ],
      [
        {
          state: "no_decision",
          outcome: {
            outcome: "failed",
            reason: "engine_failed",
            detail: "output_blocked",
          },
        },
        "output_blocked",
      ],
      [
        {
          state: "no_decision",
          queue: "ended",
          outcome: { outcome: "completed", text: "" },
        },
        "failed",
      ],
      [
        {
          state: "no_decision",
          outcome: { outcome: "failed", reason: "dm_turned_off" },
          endReason: "dm_turned_off",
        },
        "dm_turned_off",
      ],
      ...(
        [
          ["requester_not_allowed", "no_right"],
          ["requester_unconfirmed", "unconfirmed"],
          ["agent_inactive", "stopped"],
          ["rollout_off", "stopped"],
          ["dm_off", "dm_turned_off"],
        ] as const
      ).map(([endDetail, reason]): [TurnOptions, DmTurnEndReason] => [
        {
          state: "no_decision",
          outcome: { outcome: "failed", reason: "lease_expired" },
          endReason: "lease_expired",
          endDetail,
        },
        reason,
      ]),
      // Off before the queue held it: the turn row's reason alone.
      [
        { state: "no_decision", inputId: null, endReason: "not_queued" },
        "failed",
      ],
      [
        { state: "no_decision", inputId: null, endReason: "dm_turned_off" },
        "dm_turned_off",
      ],
    ];
    for (const [index, [options]] of cases.entries()) {
      await turn(c, t, { ...options, second: index * 2 });
    }
    const messages = (await readTopic(c, t))?.messages ?? [];
    expect(messages.map((m) => m.turns[0]?.end_reason)).toEqual(
      cases.map(([, reason]) => reason),
    );
    // The topic's last turn reads the same.
    const { items } = await store().topics({
      workspaceId: WORKSPACE,
      conversationId: c,
      cursor: undefined,
      limit: 50,
    });
    expect(items[0]?.last_turn?.end_reason).toBe("dm_turned_off");
    expect(messages.map((m) => m.turns[0]?.answer ?? null)).toEqual(
      cases.map(() => null),
    );
    expect((await readTopic(c, t))?.topic.open).toBe(false);
  });

  test("a budget end names the call's reserve only when that reserve alone refused it; a spent budget, an older image's row and an unknown price name none", async () => {
    const c = await dm();
    const t = await topic(c);
    const cases: [TurnOptions, DmTurnEndReason, string | null][] = [
      [
        { state: "no_decision", refusedBy: "budget", reserveCost: 2.871234 },
        "budget",
        "2.871234",
      ],
      [{ state: "no_decision", refusedBy: "budget" }, "budget", null],
      [{ state: "no_decision", refusedBy: null }, "budget", null],
      [
        {
          state: "no_decision",
          refusedBy: "budget",
          reserveCost: 0.056832,
          unknownPriceToo: true,
        },
        "budget",
        null,
      ],
      [
        {
          state: "no_decision",
          refusedBy: "unknown_price_tokens",
          reserveCost: 0.056832,
        },
        "unknown_price_tokens",
        null,
      ],
    ];
    for (const [index, [options]] of cases.entries()) {
      await turn(c, t, { ...options, second: index * 2 });
    }
    const messages = (await readTopic(c, t))?.messages ?? [];
    expect(
      messages.map((m) => [
        m.turns[0]?.end_reason,
        m.turns[0]?.refusal_reserve_cost_usd,
        m.turns[0]?.budget_short,
        m.turns[0]?.budget_left_usd,
      ]),
    ).toEqual(
      cases.map(([, reason, cost]) => [
        reason,
        cost,
        cost === null ? undefined : true,
        cost === null ? null : "0.010000",
      ]),
    );
    const heldOf = async () =>
      ((await readTopic(c, t))?.messages ?? []).map(
        (m) => m.turns[0]?.budget_held,
      );
    expect(await heldOf()).toEqual(cases.map(() => undefined));
    await client.query(
      "UPDATE conversation_turn_permits SET refused_budget_held = true",
    );
    expect(await heldOf()).toEqual(
      cases.map(([, , cost]) => (cost === null ? undefined : true)),
    );
  });

  test("a turn the queue never named is a message of its own, with no input or try", async () => {
    const c = await dm();
    const t = await topic(c);
    const turnId = await turn(c, t, { inputId: null, second: 3 });
    const [message] = (await readTopic(c, t))?.messages ?? [];
    expect(message?.id).toBeNull();
    expect(message?.source).toBe("slack");
    expect(message?.slack).toBeNull();
    expect(message?.turns.map((x) => [String(x.id), x.attempt])).toEqual([
      [turnId, null],
    ]);
  });

  test("pages back from the newest, oldest first, and refuses a cursor it did not mint", async () => {
    const c = await dm();
    const t = await topic(c);
    for (const second of [1, 2, 3, 4, 5]) {
      await webInput(c, t, `m${second}`, { second });
    }
    const first = await readTopic(c, t, undefined, 2);
    expect(first?.messages.map((m) => m.body)).toEqual(["m4", "m5"]);
    const second = await readTopic(c, t, first?.nextCursor ?? undefined, 2);
    expect(second?.messages.map((m) => m.body)).toEqual(["m2", "m3"]);
    const third = await readTopic(c, t, second?.nextCursor ?? undefined, 2);
    expect(third?.messages.map((m) => m.body)).toEqual(["m1"]);
    expect(third?.nextCursor).toBeNull();
    await expect(readTopic(c, t, "not-a-cursor")).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });

  test("reads nothing of a topic outside the conversation named", async () => {
    const mine = await dm();
    const theirs = await dm(randomUUID());
    const otherAgents = await dm(ME, randomUUID());
    const theirTopic = await topic(theirs);
    await webInput(theirs, theirTopic, "not yours");
    const otherAgentTopic = await topic(otherAgents);
    expect(await readTopic(mine, theirTopic)).toBeNull();
    expect(await readTopic(mine, otherAgentTopic)).toBeNull();
    expect(
      await store().topic({
        workspaceId: randomUUID(),
        conversationId: theirs,
        topicId: theirTopic,
        cursor: undefined,
        limit: 50,
      }),
    ).toBeNull();
  });
});

describe("a DM's topic list", () => {
  const list = (conversationId: ConversationId, cursor?: string, limit = 50) =>
    store().topics({ workspaceId: WORKSPACE, conversationId, cursor, limit });

  test("is the conversation's topics, newest start first, paged", async () => {
    const c = await dm();
    const other = await dm(randomUUID());
    await topic(other, { second: 9 });
    const old = await topic(c, { second: 1 });
    const mid = await topic(c, { second: 2 });
    const fresh = await topic(c, { second: 3 });
    const first = await list(c, undefined, 2);
    expect(first.items.map((x) => x.id)).toEqual([fresh, mid]);
    const second = await list(c, first.nextCursor ?? undefined, 2);
    expect(second.items.map((x) => x.id)).toEqual([old]);
    expect(second.nextCursor).toBeNull();
    for (const item of [...first.items, ...second.items]) {
      dmTopicItemSchema.parse(item);
    }
    await expect(list(c, "nope")).rejects.toBeInstanceOf(InvalidCursorError);
  });

  test("names its first message, its latest activity, whether it is open and its last turn", async () => {
    const c = await dm();
    const web = await topic(c, { second: 0 });
    const long = "x".repeat(250);
    const input = await webInput(c, web, `\n  ${long}\nsecond line`, {
      second: 1,
    });
    await turn(c, web, {
      inputId: input,
      second: 4,
      state: "running",
      queue: "queued",
    });
    const slack = await topic(c, { second: 10, thread: "1765083610.000100" });
    await turn(c, slack, { second: 11, engagedTs: "1765083610.000100" });
    await webInput(c, slack, "later web message", { second: 20 });
    const empty = await topic(c, { second: 30 });

    const { items } = await list(c);
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(web)).toMatchObject({
      started_at: at(0),
      last_activity_at: at(4),
      first_message: {
        source: "web",
        preview: "x".repeat(200),
        body_state: null,
      },
      open: true,
      last_turn: { state: "waiting", decision: null, end_reason: null },
      slack_thread: null,
    });
    expect(byId.get(slack)).toMatchObject({
      last_activity_at: at(20),
      first_message: {
        source: "slack",
        preview: null,
        body_state: "not_loaded",
      },
      open: false,
      last_turn: { state: "ended", decision: "reply", end_reason: "decided" },
      slack_thread: {
        url: "https://slack.com/archives/D0DM/p1765083610000100",
      },
    });
    expect(byId.get(empty)).toMatchObject({
      last_activity_at: at(30),
      first_message: null,
      open: false,
      last_turn: null,
    });
  });
});

const readMessages = (
  conversationId: ConversationId,
  cursor?: string,
  limit = 50,
) =>
  store().messages({ workspaceId: WORKSPACE, conversationId, cursor, limit });

describe("a DM's messages across its topics", () => {
  test("reads one agent's direct messages across topics newest first with a cursor", async () => {
    const c = await dm();
    const [first, second, third] = [
      await topic(c, { second: 0 }),
      await topic(c, { second: 1, thread: "1765083600.000100" }),
      await topic(c, { second: 2 }),
    ];
    // Topics take turns, and two messages share a time.
    await webInput(c, first, "m1", { second: 1 });
    await turn(c, second, { second: 2, engagedTs: "1765083600.000100" });
    await webInput(c, third, "m3", { second: 3 });
    await webInput(c, first, "m4", { second: 3 });
    await webInput(c, second, "m5", { second: 5 });

    const all = await readMessages(c);
    expect(all.nextCursor).toBeNull();
    expect(all.messages.map((m) => m.sent_at)).toEqual([1, 2, 3, 3, 5].map(at));
    expect(all.messages.map((m) => [m.topic_id, m.body])).toEqual(
      expect.arrayContaining([
        [first, "m1"],
        [second, null],
        [third, "m3"],
        [first, "m4"],
        [second, "m5"],
      ]),
    );
    for (const message of all.messages) {
      dmConversationMessageSchema.parse(message);
    }

    for (const limit of [1, 2, 3]) {
      const paged: typeof all.messages = [];
      let cursor: string | undefined;
      do {
        const page = await readMessages(c, cursor, limit);
        expect(page.messages.length).toBeLessThanOrEqual(limit);
        expect([...page.places.keys()].sort()).toEqual(
          [...new Set(page.messages.map((m) => m.topic_id))].sort(),
        );
        paged.unshift(...page.messages);
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      expect(paged).toEqual(all.messages);
    }
    await expect(readMessages(c, "not-a-cursor")).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });

  test("gives a message the same body, turns and place its topic's read does, a retried one once at its first try", async () => {
    const c = await dm();
    const t = await topic(c, { thread: "1765083600.000100" });
    const web = await webInput(c, t, "web", { second: 1, mirror: "pending" });
    await turn(c, t, { inputId: web, second: 1 });
    const slackInput = randomUUID();
    await turn(c, t, {
      inputId: slackInput,
      attempt: 1,
      second: 2,
      state: "no_decision",
    });
    await webInput(c, t, "between", { second: 3 });
    await turn(c, t, {
      inputId: slackInput,
      attempt: 2,
      second: 4,
      engagedTs: "1765083600.000100",
    });
    const { messages, places } = await readMessages(c);
    const one = await readTopic(c, t);
    expect(
      messages.map(({ topic_id: _, session_ids: __, ...message }) => message),
    ).toEqual(one?.messages ?? []);
    expect(messages.map((m) => m.turns.length)).toEqual([1, 2, 0]);
    expect(places.get(t)).toEqual({
      agentId: AGENT,
      thread: { teamId: "T0DM", channelId: "D0DM", ts: "1765083600.000100" },
      dm: true,
    });
    // The pages agree that the retried message stands at its first try.
    const last = await readMessages(c, undefined, 2);
    expect(last.messages.map((m) => m.turns.length)).toEqual([2, 0]);
  });

  test("is open while a turn of any topic waits or runs, on the page or not", async () => {
    const c = await dm();
    const old = await topic(c);
    const running = await turn(c, old, { second: 1, state: "running" });
    await webInput(c, await topic(c, { second: 2 }), "newest", { second: 3 });
    const page = await readMessages(c, undefined, 1);
    expect([page.messages[0]?.body, page.open]).toEqual(["newest", true]);
    await client.query(
      "UPDATE conversation_turns SET state = 'decided', decision = 'no_reply', ended_at = now() WHERE id = $1",
      [running],
    );
    expect((await readMessages(c)).open).toBe(false);
  });

  test("refuses another person's direct messages: neither they nor their cursor tell anything", async () => {
    const mine = await dm();
    const own = await topic(mine);
    await webInput(mine, own, "mine", { second: 1 });
    const theirs = await dm(randomUUID());
    const theirTopic = await topic(theirs);
    await webInput(theirs, theirTopic, "theirs 2", { second: 2 });
    await turn(theirs, theirTopic, { second: 3, state: "running" });
    const otherAgents = await dm(ME, randomUUID());
    await webInput(otherAgents, await topic(otherAgents), "elsewhere", {
      second: 4,
    });

    const alone = await readMessages(mine);
    expect([alone.messages.map((m) => m.body), alone.open]).toEqual([
      ["mine"],
      false,
    ]);
    // A cursor names a time and an id. Theirs reads as any other after mine.
    const minted = (await readMessages(theirs, undefined, 1)).nextCursor;
    const made = encodeMicrosCursor({
      us: String(Date.parse(at(2)) * 1000),
      id: randomUUID(),
    });
    expect(await readMessages(mine, minted ?? undefined)).toEqual(alone);
    expect(await readMessages(mine, made)).toEqual(alone);
    // Past every time there is: read from the newest, not refused by a cast.
    expect(
      await readMessages(
        mine,
        encodeMicrosCursor({ us: "9".repeat(20), id: randomUUID() }),
      ),
    ).toEqual(alone);

    const elsewhere = await store().messages({
      workspaceId: randomUUID(),
      conversationId: mine,
      cursor: undefined,
      limit: 50,
    });
    expect(elsewhere).toEqual({
      places: new Map(),
      messages: [],
      nextCursor: null,
      hiddenTopics: [],
      open: false,
    });
  });
});

describe("a topic started in Slack that no conversation turn took", () => {
  const THREAD = "1765083640.000100";
  const APP = "A0DMAPP";
  const list = (conversationId: ConversationId) =>
    store().topics({
      workspaceId: WORKSPACE,
      conversationId,
      cursor: undefined,
      limit: 50,
    });

  /** A session of `by`, private to them as a DM's task is. */
  async function dmSession(by = ME): Promise<string> {
    const id = randomUUID();
    await db.insert(schema.sessions).values({
      id,
      ownerId: WORKSPACE,
      workspaceId: WORKSPACE,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: by,
      agentReleaseId: "rel",
      ...sessionPinColumns(),
    });
    await db.insert(schema.sessionShares).values({
      sessionId: id,
      ownerId: WORKSPACE,
      workspaceId: WORKSPACE,
      scope: "private",
    });
    return id;
  }

  /** The link the thread's task session holds, with the agent's app. */
  async function taskLink(
    sessionId: string,
    options: { thread?: string; agentId?: string; closed?: boolean } = {},
  ) {
    const agentId = options.agentId ?? AGENT;
    const appId = `${APP}${agentId.slice(0, 4)}`;
    // One app and install per agent, however many links it holds.
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
         redirect_url)
       VALUES ($1, $2, 'agent', $3, 'creating', $4, 'https://example.test')
       ON CONFLICT (app_id) DO NOTHING`,
      [randomUUID(), WORKSPACE, agentId, appId],
    );
    await client.query(
      `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
       SELECT $1, $2, $3, 'T0DM' WHERE NOT EXISTS (
         SELECT 1 FROM slack_installations WHERE app_id = $3)`,
      [randomUUID(), WORKSPACE, appId],
    );
    const [installation] = (
      await client.query<{ id: string }>(
        "SELECT id FROM slack_installations WHERE app_id = $1",
        [appId],
      )
    ).rows;
    const installationId = installation?.id;
    const thread = options.thread ?? THREAD;
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
         installation_id, surface_binding_id, surface_ref, channel_id,
         thread_id, opened_by_ts, agent_id, release_id, closed_at, closed_reason)
       VALUES ($1, $2::uuid, $2::text, $3, $4, $5, $6, 'D0DM', $7, $7, $8, 'rel',
         CASE WHEN $9 THEN now() END, CASE WHEN $9 THEN 'completed' END)`,
      [
        randomUUID(),
        WORKSPACE,
        sessionId,
        installationId,
        randomUUID(),
        `D0DM:${thread}`,
        thread,
        agentId,
        options.closed ?? false,
      ],
    );
  }

  test("shows as started in Slack, its first message not_loaded, and names the task session its thread opened", async () => {
    const c = await dm();
    const t = await topic(c, { second: 40, thread: THREAD });
    const session = await dmSession();
    // A link closed since still names the task the thread went to.
    await taskLink(session, { closed: true });

    const [item] = (await list(c)).items;
    expect(dmTopicItemSchema.parse(item)).toEqual({
      id: t,
      started_at: at(40),
      last_activity_at: at(40),
      first_message: {
        source: "slack",
        preview: null,
        body_state: "not_loaded",
      },
      open: false,
      last_turn: null,
      slack_thread: {
        url: "https://slack.com/archives/D0DM/p1765083640000100",
      },
      task_session_id: session,
    });

    const read = await readTopic(c, t);
    expect(read?.topic.task_session_id).toBe(session);
    expect(read?.messages.map((m) => dmMessageSchema.parse(m))).toEqual([
      {
        id: null,
        source: "slack",
        sent_at: at(40),
        body: null,
        body_state: "not_loaded",
        slack: {
          ts: THREAD,
          url: "https://slack.com/archives/D0DM/p1765083640000100",
        },
        mirror: null,
        not_started: null,
        turns: [],
      },
    ]);
    expect(read?.thread).toEqual({
      teamId: "T0DM",
      channelId: "D0DM",
      ts: THREAD,
    });
  });

  test("names no task session when its thread opened none, or only another agent's or another thread's did", async () => {
    const c = await dm();
    const t = await topic(c, { second: 40, thread: THREAD });
    await taskLink(await dmSession(), { agentId: randomUUID() });
    await taskLink(await dmSession(), { thread: "1765083641.000100" });

    const [item] = (await list(c)).items;
    expect(item?.first_message).toEqual({
      source: "slack",
      preview: null,
      body_state: "not_loaded",
    });
    expect(item?.task_session_id).toBeNull();
    const read = await readTopic(c, t);
    expect(read?.topic.task_session_id).toBeNull();
    expect(read?.messages.map((m) => [m.source, m.body_state])).toEqual([
      ["slack", "not_loaded"],
    ]);
  });

  test("a topic a conversation turn took reads as before: its turn's message alone, no task session", async () => {
    const c = await dm();
    const t = await topic(c, { second: 40, thread: THREAD });
    await turn(c, t, { second: 41, engagedTs: THREAD });
    await taskLink(await dmSession());

    const [item] = (await list(c)).items;
    expect(item?.task_session_id).toBeNull();
    expect(item?.last_turn).toEqual({
      state: "ended",
      decision: "reply",
      end_reason: "decided",
    });
    const read = await readTopic(c, t);
    expect(read?.topic.task_session_id).toBeNull();
    expect(read?.messages).toHaveLength(1);
    expect(read?.messages[0]?.sent_at).toBe(at(41));
    expect(read?.messages[0]?.turns).toHaveLength(1);
  });

  test("a web topic whose thread is its own message's mirror gains no Slack message", async () => {
    const c = await dm();
    const t = await topic(c, { second: 40, thread: THREAD });
    await webInput(c, t, "from the web", { second: 40, slackTs: THREAD });

    const [item] = (await list(c)).items;
    expect(item?.first_message).toEqual({
      source: "web",
      preview: "from the web",
      body_state: null,
    });
    expect(item?.task_session_id).toBeNull();
    const read = await readTopic(c, t);
    expect(read?.messages.map((m) => m.source)).toEqual(["web"]);
  });

  test("a web message written later into it follows its Slack first message", async () => {
    const c = await dm();
    const t = await topic(c, { second: 40, thread: THREAD });
    await webInput(c, t, "later from the web", { second: 50 });

    const [item] = (await list(c)).items;
    expect(item?.first_message).toEqual({
      source: "slack",
      preview: null,
      body_state: "not_loaded",
    });
    const read = await readTopic(c, t);
    expect(read?.messages.map((m) => m.source)).toEqual(["slack", "web"]);
  });

  test("another person's such topic is neither listed nor read in mine", async () => {
    const mine = await dm();
    const theirs = await dm(randomUUID());
    const t = await topic(theirs, { second: 40, thread: THREAD });
    await taskLink(await dmSession());

    expect((await list(mine)).items).toEqual([]);
    expect(await readTopic(mine, t)).toBeNull();
  });

  test("the task session it names opens for the person whose DM it is, and for no other member", async () => {
    const c = await dm();
    await topic(c, { second: 40, thread: THREAD });
    const session = await dmSession();
    await taskLink(session);
    const [item] = (await list(c)).items;
    expect(item?.task_session_id).toBe(session);

    const sees = async (userId: string) =>
      rowsOf(
        await db.execute(sql`
          SELECT sessions.id FROM sessions
          WHERE sessions.id = ${session}::uuid
            AND ${sessionVisibleTo(db, { userId, apiKeyId: null, agentIds: [], privateChannels: [] })}`),
      ).length === 1;
    expect([await sees(ME), await sees(randomUUID())]).toEqual([true, false]);
  });

  test("names no session the person whose DM it is cannot see, though their own thread links it", async () => {
    const c = await dm();
    const open = await topic(c, { second: 40, thread: THREAD });
    const invisible = await topic(c, {
      second: 41,
      thread: "1765083641.000100",
    });
    const mine = await dmSession();
    await taskLink(mine);
    await taskLink(await dmSession(randomUUID()), {
      thread: "1765083641.000100",
    });

    const byId = new Map(
      (await list(c)).items.map((item) => [item.id, item.task_session_id]),
    );
    expect([byId.get(open), byId.get(invisible)]).toEqual([mine, null]);
    expect([
      (await readTopic(c, open))?.topic.task_session_id,
      (await readTopic(c, invisible))?.topic.task_session_id,
    ]).toEqual([mine, null]);
  });

  test("names no task session the cleanup of unused sessions hid, until it is restored", async () => {
    const c = await dm();
    const t = await topic(c, { second: 40, thread: THREAD });
    const session = await dmSession();
    await taskLink(session);
    const named = async () => [
      (await list(c)).items[0]?.task_session_id,
      (await readTopic(c, t))?.topic.task_session_id,
    ];
    expect(await named()).toEqual([session, session]);
    for (const state of ["deleted", "purging", "purged"] as const) {
      await seedSessionCleanup(db, {
        sessionId: session,
        workspaceId: WORKSPACE,
        state,
      });
      expect(await named(), state).toEqual([null, null]);
    }
    await seedSessionCleanup(db, {
      sessionId: session,
      workspaceId: WORKSPACE,
      state: "restored",
    });
    expect(await named()).toEqual([session, session]);
  });

  test("names each message's topic and the session the topic opened", async () => {
    const c = await dm();
    const root = await topic(c, { second: 1, thread: THREAD });
    const task = await dmSession();
    await taskLink(task);
    const web = await topic(c, { second: 2 });
    const input = await webInput(c, web, "do both", { second: 2 });
    const spawned = await turn(c, web, {
      inputId: input,
      second: 3,
      decision: "spawn_task",
    });
    await webInput(c, web, "thanks", { second: 5 });
    const [one, two, hidden, theirs] = [
      await dmSession(),
      await dmSession(),
      await dmSession(),
      await dmSession(randomUUID()),
    ];
    for (const [index, session] of [one, two, hidden, theirs].entries()) {
      await client.query(
        `INSERT INTO conversation_turn_sessions (turn_id, session_id, created_at)
         VALUES ($1, $2, $3)`,
        [spawned, session, at(10 + index)],
      );
    }
    await seedSessionCleanup(db, {
      sessionId: hidden,
      workspaceId: WORKSPACE,
      state: "deleted",
    });
    expect(
      (await readMessages(c)).messages.map((m) => [m.topic_id, m.session_ids]),
    ).toEqual([
      [root, [task]],
      [web, [one, two]],
      [web, []],
    ]);
  });

  test("names no session where the conversation is no one person's, though the whole workspace sees it", async () => {
    const channel = conversationIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', 'T0DM', 'D0DM')`,
      [channel, WORKSPACE, AGENT],
    );
    const t = conversationTopicIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
         conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'channel', 'T0DM', 'D0DM', $5)`,
      [t, WORKSPACE, AGENT, channel, THREAD],
    );
    const spawned = await turn(channel, t, { decision: "spawn_task" });
    const open = await dmSession();
    await client.query("DELETE FROM session_shares WHERE session_id = $1", [
      open,
    ]);
    await client.query(
      "INSERT INTO conversation_turn_sessions (turn_id, session_id) VALUES ($1, $2)",
      [spawned, open],
    );
    expect(
      (await readMessages(channel)).messages.map((m) => m.session_ids),
    ).toEqual([[]]);
  });
});

describe("the DM read service on these rows", () => {
  function service(decisionLog: "up" | "down") {
    const base = store();
    const read: string[] = [];
    const down = new Error("decision log unreachable");
    const authorization = createAuthorizationPolicy({
      identity: {
        reread: async (s) => ({ status: "ok", principal: s.principal }),
      },
      agents: {
        agentOf: async () => null,
        relationTo: async () => null,
        usageOf: async () => ({ allowed: true, basis: "public", teamId: null }),
      },
      conversations: createPostgresConversationAccess(db, {
        members: { subject: async () => null },
        channelMembers: { isMember: async () => false },
      }),
      decisions: {
        record: async () => {
          if (decisionLog === "down") throw down;
        },
      },
      storageUnavailable: (error) => error === down,
    });
    const reads = createDirectMessageReadService({
      authorization,
      store: {
        ...base,
        topics: async (input) => {
          read.push("topics");
          return base.topics(input);
        },
        topic: async (input) => {
          read.push("topic");
          return base.topic(input);
        },
      },
      talks: createPostgresDmTalkReadStore(db),
      postTexts: {
        texts: async () => {
          read.push("slack");
          return new Map();
        },
      },
      agents: { get: async () => null },
      catalog: { connections: {} },
      runtimeKinds: [],
      channelNames: async () => new Set(),
    });
    return { reads, read };
  }
  const me = () =>
    callerFor(userPrincipal(ME, WORKSPACE, "member"), { kind: "web" }, "r");

  test("reads no topic when the policy cannot record its allow, and reads it once it can", async () => {
    const c = await dm();
    const t = await topic(c);
    await turn(c, t);
    const query = { limit: 50 };
    const undecided = service("down");
    const refusals = await Promise.all([
      undecided.reads.listTopics(me(), AGENT, query).catch((e: unknown) => e),
      undecided.reads.readTopic(me(), AGENT, t, query).catch((e: unknown) => e),
    ]);
    for (const refusal of refusals) {
      expect(refusal).toBeInstanceOf(AuthorizationUndecidedError);
    }
    expect(undecided.read).toEqual([]);

    const decided = service("up");
    expect(
      (await decided.reads.listTopics(me(), AGENT, query)).items.map(
        (item) => item.id,
      ),
    ).toEqual([t]);
    expect(
      (await decided.reads.readTopic(me(), AGENT, t, query)).topic.id,
    ).toBe(t);
    expect(decided.read).toEqual(["topics", "topic"]);
  });

  test("a topic no conversation turn took reads its Slack first message from Slack on the person's own read", async () => {
    const c = await dm();
    const t = await topic(c, { thread: "1765083650.000100" });
    const { reads, read } = service("up");
    const answer = await reads.readTopic(me(), AGENT, t, { limit: 50 });
    expect(read).toEqual(["topic", "slack"]);
    // The fake Slack read finds nothing.
    expect(answer.messages.map((m) => [m.source, m.body_state])).toEqual([
      ["slack", "unavailable"],
    ]);
  });
});
