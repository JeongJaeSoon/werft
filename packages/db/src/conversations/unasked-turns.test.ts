import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationJudgmentId,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationJudgmentIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  conversationCallReserve,
  createM1Judge,
  derivedSecretKey,
  hashConversationCallToken,
  type M1Judge,
  type M1Record,
  type M1Spoken,
  PERSON_TURN_TAKE_MS,
  runReplyJudgments,
  SecretKey,
  sealWithKey,
  unaskedTurnText,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { installationConfig, memberTeams } from "../schema.ts";
import { createPostgresBoundReplyStore } from "../surface/bound-replies.ts";
import {
  createPostgresJudgmentAnswers,
  recordProposalStart,
} from "../surface/judgment-answers.ts";
import { createPostgresJudgmentReviewStore } from "../surface/judgment-review.ts";
import { createPostgresM1JudgmentStore } from "../surface/m1-judgments.ts";
import { createPostgresMentionTurnRetries } from "../surface/mention-turn-retries.ts";
import { createPostgresShadowDayResultStore } from "../surface/shadow-day-results.ts";
import { createPostgresSlackEmojiStore } from "../surface/slack-emoji-asks.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import { createPostgresJudgmentBatchStore } from "./judgment-batches.ts";
import {
  createPostgresJudgmentBufferStore,
  editBufferedMessage,
  holdBufferedInput,
  purgeJudgmentBuffer,
  tallyStaleTurn,
} from "./judgment-buffer.ts";
import { createPostgresMentionTurnStatuses } from "./mention-turn-statuses.ts";
import { takeSlackTurnInput } from "./slack-turn-inputs.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = "00000000-0000-4000-8000-0000000000e5";
const AGENT = "00000000-0000-4000-8000-0000000001e5";
const TEAM = "T0UNASKED";
const CHANNEL = "C0UNASKED";
const APP = "A0UNASKED";
const MODEL = "claude-haiku-4-5";
const LIMITS = { model: MODEL, maxTokens: 256, maxRequestBytes: 4_096 };

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the turn reads; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

async function fresh() {
  await client.close();
  client = await migratedPGlite();
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}

type Place = {
  teamId: string;
  conversationId: ReturnType<typeof conversationIdSchema.parse>;
  topicId: ConversationTopicId;
  bindingId: string;
  installationId: string;
};

async function place(
  options: { rollout?: "off" | "shadow" | "on"; budgetUsd?: number } = {},
): Promise<Place> {
  const teamId = randomUUID();
  await db
    .insert(memberTeams)
    .values({ id: teamId, workspaceId: WORKSPACE, name: "team" });
  await fixtureAgent(db, {
    id: AGENT,
    workspaceId: WORKSPACE,
    managingTeamId: teamId,
    slug: "agent",
    name: "agent",
    conversationRollout: options.rollout ?? "on",
  });
  const reserve = conversationCallReserve(LIMITS);
  await saveBudgetLimit(
    db,
    WORKSPACE,
    { kind: "agent", agentId: AGENT },
    { costUsd: options.budgetUsd ?? reserve.costUsd * 100 },
  );
  const installationId = randomUUID();
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id)
     VALUES ($1, $2, $3, $4)`,
    [installationId, WORKSPACE, APP, TEAM],
  );
  const bindingId = randomUUID();
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status, m1_judgments_per_hour,
      external_shared_at)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free', '{}',
      'full', 'ready', 12, now())`,
    [bindingId, WORKSPACE, AGENT, installationId, CHANNEL],
  );
  const conversationId = conversationIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
     VALUES ($1, $2, $3, 'channel', $4, $5)`,
    [conversationId, WORKSPACE, AGENT, TEAM, CHANNEL],
  );
  return {
    teamId,
    conversationId,
    topicId: await topic(conversationId, "100.000001"),
    bindingId,
    installationId,
  };
}

async function topic(conversationId: string, threadTs: string) {
  const id = conversationTopicIdSchema.parse(randomUUID());
  await client.query(
    `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
      conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
     VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)`,
    [id, WORKSPACE, AGENT, conversationId, TEAM, CHANNEL, threadTs],
  );
  return id;
}

const onFirstDay = () =>
  client.query(
    "UPDATE agents SET conversation_shadow_since = now() WHERE id = $1",
    [AGENT],
  );

/** A judgment that spoke for `target`, of the posts `refs`: a batch's by default. */
async function spoke(
  at: Place,
  target = "100.000001",
  refs = ["100.000001", "100.000002"],
  grade: "buffer_m1" | "m1_engaged" | "m1" | "m1_to_task" = "buffer_m1",
): Promise<ConversationJudgmentId> {
  const id = conversationJudgmentIdSchema.parse(randomUUID());
  const rule = {
    buffer_m1: [null, null],
    m1_engaged: ["none", "stray_reply"],
    m1: ["reply", "default_reply"],
    m1_to_task: ["reply", "default_reply"],
  }[grade];
  await client.query(
    `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      conversation_id, grade, slack_team_id, slack_channel_id, refs,
      prompt_version, outcome, decision, reason, judged_at, target_ts,
      rule_decision, rule_reason)
     VALUES ($1, $2, $3, $4, $9, $5, $6, $7, 3, 'judged', 'speak',
      'needs_agent', now(), $8, $10, $11)`,
    [
      id,
      WORKSPACE,
      AGENT,
      at.conversationId,
      TEAM,
      CHANNEL,
      refs,
      target,
      grade,
      ...rule,
    ],
  );
  return id;
}

const calls = () => createPostgresConversationCalls(db);

function issue(
  at: Place,
  judgmentId: ConversationJudgmentId,
  overrides: {
    sources?: string[];
    turnId?: ConversationTurnId;
    topicId?: ConversationTopicId;
    retryOf?: ConversationTurnId;
  } = {},
) {
  const turnId =
    overrides.turnId ?? conversationTurnIdSchema.parse(randomUUID());
  const token = `call-${turnId}`;
  return {
    turnId,
    token,
    issued: calls().issueUnsolicitedTurnAtomic({
      judgmentId,
      turnId,
      tokenHash: hashConversationCallToken(token),
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId: at.conversationId,
      topicId: overrides.topicId ?? at.topicId,
      teamId: TEAM,
      channelId: CHANNEL,
      sources: overrides.sources ?? ["100.000001", "100.000002"],
      ...(overrides.retryOf === undefined
        ? {}
        : { retryOf: overrides.retryOf }),
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      ...LIMITS,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: 180_000,
    }),
  };
}

const turnsOf = () =>
  client.query<{
    id: string;
    state: string;
    requester_kind: string;
    requester_id: string;
  }>(
    "SELECT id, state, requester_kind, requester_id FROM conversation_turns WHERE agent_id = $1",
    [AGENT],
  );
const judgmentOf = async (id: ConversationJudgmentId) =>
  (
    await client.query<{ turn_id: string | null; answer: string | null }>(
      "SELECT turn_id, answer FROM conversation_judgments WHERE id = $1",
      [id],
    )
  ).rows[0];

describe("the unasked turn of a judgment that spoke", () => {
  test("rollout on: one running turn of the agent, root none with no requester, tied to its judgment", async () => {
    const at = await place();
    const judgmentId = await spoke(at);
    const { turnId, issued } = issue(at, judgmentId);
    expect((await issued).outcome).toBe("issued");
    expect((await turnsOf()).rows).toEqual([
      {
        id: turnId,
        state: "running",
        requester_kind: "agent",
        requester_id: AGENT,
      },
    ]);
    const permit = await client.query(
      "SELECT root_kind, requester_user_id FROM conversation_turn_permits WHERE turn_id = $1",
      [turnId],
    );
    expect(permit.rows).toEqual([
      { root_kind: "none", requester_user_id: null },
    ]);
    expect(await judgmentOf(judgmentId)).toEqual({
      turn_id: turnId,
      answer: null,
    });
  });

  test("the same judgment again makes no second turn", async () => {
    const at = await place();
    const judgmentId = await spoke(at);
    const first = issue(at, judgmentId);
    expect((await first.issued).outcome).toBe("issued");
    expect((await issue(at, judgmentId).issued).outcome).toBe("duplicate");
    expect((await turnsOf()).rows.map((row) => row.id)).toEqual([first.turnId]);
    expect((await judgmentOf(judgmentId))?.turn_id).toBe(first.turnId);
  });

  test("a judgment whose end is written already, or that did not speak, makes none", async () => {
    const at = await place();
    const ended = await spoke(at);
    await createPostgresJudgmentAnswers(db).notStarted(ended, "not_started");
    expect((await issue(at, ended).issued).outcome).toBe("duplicate");
    const quiet = conversationJudgmentIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
        conversation_id, grade, slack_team_id, slack_channel_id, refs,
        prompt_version, outcome, decision, reason, judged_at)
       VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, '{100.000001}', 3,
        'judged', 'quiet', 'unclear', now())`,
      [quiet, WORKSPACE, AGENT, at.conversationId, TEAM, CHANNEL],
    );
    expect((await issue(at, quiet).issued).outcome).toBe("duplicate");
    expect((await turnsOf()).rows).toEqual([]);
  });

  for (const rollout of ["shadow", "off"] as const) {
    test(`rollout ${rollout}: the judgment is recorded, and no turn is made`, async () => {
      const at = await place({ rollout });
      const judgmentId = await spoke(at);
      expect((await issue(at, judgmentId).issued).outcome).toBe("rollout_off");
      expect((await turnsOf()).rows).toEqual([]);
      expect(await judgmentOf(judgmentId)).toEqual({
        turn_id: null,
        answer: null,
      });
    });
  }

  test("on the agent's first day: a post it only overheard makes no turn, a reply in a thread it took part in does", async () => {
    const at = await place();
    await onFirstDay();
    const overheard = await spoke(at);
    expect((await issue(at, overheard).issued).outcome).toBe("rollout_off");
    expect(await judgmentOf(overheard)).toEqual({
      turn_id: null,
      answer: null,
    });
    const reply = await spoke(at, "100.000001", ["100.000001"], "m1_engaged");
    expect(
      (await issue(at, reply, { sources: ["100.000001"] }).issued).outcome,
    ).toBe("issued");
  });

  test("a post an agent took up from a person's emoji makes none; one only handed to it, or another post of its batch taken up, does not matter", async () => {
    const at = await place();
    const judgmentId = await spoke(at);
    const hand = async (postTs: string, taken: boolean) => {
      const ask = { ts: `2${postTs}`, agentId: randomUUID() };
      await createPostgresSlackEmojiStore(db).claim({
        workspaceId: WORKSPACE,
        teamId: TEAM,
        channelId: CHANNEL,
        postTs,
        ask: "take",
        ...ask,
      });
      if (!taken) return;
      await client.query(
        `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
           channel_id, ts, kind, session_id)
         VALUES ($1, $2, $3, $4, $5, 'mention', $6)`,
        [WORKSPACE, ask.agentId, TEAM, CHANNEL, ask.ts, randomUUID()],
      );
    };
    await hand("100.000001", true);
    expect((await issue(at, judgmentId).issued).outcome).toBe("handed");
    expect((await turnsOf()).rows).toEqual([]);
    await client.exec("DELETE FROM slack_emoji_asks");
    await hand("100.000001", false);
    await hand("100.000002", true);
    expect((await issue(at, judgmentId).issued).outcome).toBe("issued");
  });

  test("a deleted post of its text makes none", async () => {
    const at = await place();
    const judgmentId = await spoke(at);
    await client.query(
      `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
        deleted_at) VALUES ($1, $2, $3, '100.000002', now())`,
      [WORKSPACE, TEAM, CHANNEL],
    );
    expect((await issue(at, judgmentId).issued).outcome).toBe("source_deleted");
    expect((await turnsOf()).rows).toEqual([]);
  });

  for (const [name, change, outcome] of [
    ["listening off", "listen = 'off'", "no_binding"],
    // Since the batch closed: it hears no post it is not called for.
    ["listening for mentions alone", "listen = 'mention'", "no_binding"],
    ["the binding off", "mode = 'off'", "no_binding"],
    [
      "the binding revoked",
      "status = 'revoked', revoked_at = now()",
      "no_binding",
    ],
    [
      "an emergency stop",
      "mode = 'off', emergency_stopped_at = now(), emergency_stop_reason = 'test'",
      "channel_stopped",
    ],
  ] as const) {
    test(`${name}: no turn`, async () => {
      const at = await place();
      const judgmentId = await spoke(at);
      await client.query(
        `UPDATE surface_bindings SET ${change} WHERE id = $1`,
        [at.bindingId],
      );
      expect((await issue(at, judgmentId).issued).outcome).toBe(outcome);
      expect((await turnsOf()).rows).toEqual([]);
    });
  }

  test("an agent turned to not speak first since the batch closed: no turn", async () => {
    const at = await place();
    const judgmentId = await spoke(at);
    const speaksFirst = (enabled: boolean) =>
      client.query(
        `UPDATE agents SET proactive_enabled = $1
         WHERE id = (SELECT agent_id FROM surface_bindings WHERE id = $2)`,
        [enabled, at.bindingId],
      );
    await speaksFirst(false);
    try {
      expect((await issue(at, judgmentId).issued).outcome).toBe("no_binding");
      expect((await turnsOf()).rows).toEqual([]);
    } finally {
      await speaksFirst(true);
    }
  });

  test("an emergency stop of the agent's whole workspace: no turn, as in a stopped channel", async () => {
    const at = await place();
    const judgmentId = await spoke(at);
    // The fixture may name a workspace it writes no row for.
    await client.query(
      `INSERT INTO workspaces (id, slug, name, settings)
       VALUES ($1, 'unasked-stop', 'unasked-stop', '{"kill_switch": true}')
       ON CONFLICT (id) DO UPDATE SET settings = excluded.settings`,
      [WORKSPACE],
    );
    expect((await issue(at, judgmentId).issued).outcome).toBe(
      "channel_stopped",
    );
    expect((await turnsOf()).rows).toEqual([]);
  });

  test("an engaged reply still speaks while the channel hears mentions alone", async () => {
    const at = await place();
    const judgmentId = await spoke(
      at,
      "100.000002",
      ["100.000002"],
      "m1_engaged",
    );
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE id = $1",
      [at.bindingId],
    );
    expect((await issue(at, judgmentId).issued).outcome).toBe("issued");
  });

  /** Work bound to the place's thread, its link open, at `admission`. */
  async function threadWork(
    at: Place,
    admission: "active" | "closing",
    createdAt: string | null = null,
  ) {
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url,
        app_id, client_id, agent_id)
       VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack',
        $3, 'client', $4)
       ON CONFLICT DO NOTHING`,
      [randomUUID(), WORKSPACE, APP, AGENT],
    );
    const { sessionId, ownerId } = await newPartitionedSession(db, "work");
    await client.query(
      "UPDATE sessions SET admission_state = $2 WHERE id = $1",
      [sessionId, admission],
    );
    await client.query(
      `INSERT INTO session_links (id, workspace_id, owner_id, session_id,
        installation_id, surface_binding_id, surface_ref, channel_id,
        thread_id, opened_by_ts, agent_id, release_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '100.000001', '100.000001',
        $9, 'rel-work', COALESCE($10::timestamptz, now()))`,
      [
        randomUUID(),
        WORKSPACE,
        ownerId,
        sessionId,
        at.installationId,
        at.bindingId,
        `${CHANNEL}:100.000001`,
        CHANNEL,
        AGENT,
        createdAt,
      ],
    );
    return sessionId;
  }

  test("a reply of work going on that spoke (m1_to_task) makes none: the work answers it", async () => {
    const at = await place();
    await threadWork(at, "active");
    const judgmentId = await spoke(
      at,
      "100.000002",
      ["100.000002"],
      "m1_to_task",
    );
    expect((await issue(at, judgmentId).issued).outcome).toBe("duplicate");
    expect((await turnsOf()).rows).toEqual([]);
    expect(await judgmentOf(judgmentId)).toEqual({
      turn_id: null,
      answer: null,
    });
  });

  for (const [kind, outcome, turns] of [
    ["btw", "issued", 1],
    ["tell", "duplicate", 0],
  ] as const) {
    test(`a reply of work going on that spoke (m1_to_task), M1 judging it ${kind}: ${outcome}`, async () => {
      const at = await place();
      await threadWork(at, "active");
      const judgmentId = await spoke(
        at,
        "100.000002",
        ["100.000002"],
        "m1_to_task",
      );
      await client.query(
        "UPDATE conversation_judgments SET task_reply_kind = $2 WHERE id = $1",
        [judgmentId, kind],
      );
      expect((await issue(at, judgmentId).issued).outcome).toBe(outcome);
      expect((await turnsOf()).rows).toHaveLength(turns);
    });
  }

  test("only a speak of a reply of work going on holds what it asks", async () => {
    const at = await place();
    const judgmentId = await spoke(at);
    let error: unknown;
    try {
      await client.query(
        "UPDATE conversation_judgments SET task_reply_kind = 'btw' WHERE id = $1",
        [judgmentId],
      );
    } catch (thrown) {
      error = thrown;
    }
    expect(String(error)).toContain(
      "conversation_judgments_task_reply_kind_check",
    );
  });

  test("start is a speak of a reply in a thread the agent took part in (m1_engaged) alone, and what came of it is written once", async () => {
    const at = await place();
    const refused = async (sql: string, id: string, check: string) => {
      let error: unknown;
      try {
        await client.query(sql, [id]);
      } catch (thrown) {
        error = thrown;
      }
      expect(String(error)).toContain(check);
    };
    const ofTask = await spoke(at, "100.000002", ["100.000002"], "m1_to_task");
    await refused(
      "UPDATE conversation_judgments SET task_reply_kind = 'start' WHERE id = $1",
      ofTask,
      "conversation_judgments_task_reply_kind_check",
    );
    const engaged = await spoke(at, "100.000003", ["100.000003"], "m1_engaged");
    await refused(
      "UPDATE conversation_judgments SET task_reply_kind = 'btw' WHERE id = $1",
      engaged,
      "conversation_judgments_task_reply_kind_check",
    );
    // What came of it is a start's alone.
    await recordProposalStart(db, engaged, "started");
    await refused(
      "UPDATE conversation_judgments SET start_result = 'started' WHERE id = $1",
      engaged,
      "conversation_judgments_start_result_check",
    );
    await client.query(
      "UPDATE conversation_judgments SET task_reply_kind = 'start' WHERE id = $1",
      [engaged],
    );
    await recordProposalStart(db, engaged, "already_started");
    await recordProposalStart(db, engaged, "started");
    await refused(
      "UPDATE conversation_judgments SET start_result = 'declined' WHERE id = $1",
      engaged,
      "conversation_judgments_start_result_check",
    );
    const { rows } = await client.query(
      "SELECT task_reply_kind, start_result FROM conversation_judgments WHERE id = $1",
      [engaged],
    );
    expect(rows).toEqual([
      { task_reply_kind: "start", start_result: "already_started" },
    ]);
  });

  for (const [name, admission] of [
    ["closing as it is answered", "closing"],
    ["gone from its thread", null],
  ] as const) {
    test(`a reply held for its work (m1_to_task), that work ${name} (94S-2506): one unasked turn`, async () => {
      const at = await place();
      if (admission !== null) await threadWork(at, admission);
      const judgmentId = await spoke(
        at,
        "100.000002",
        ["100.000002"],
        "m1_to_task",
      );
      expect((await issue(at, judgmentId).issued).outcome).toBe("issued");
      expect((await turnsOf()).rows).toHaveLength(1);
      expect((await issue(at, judgmentId).issued).outcome).toBe("duplicate");
    });
  }

  test("a reply held for its work (m1_to_task) is judged by that work, not one the thread opened after it", async () => {
    const at = await place();
    const held = await threadWork(at, "closing", "2026-01-01T00:00:00Z");
    await heldReply("100.000002");
    // Its link closed, the thread's next mention opened another work.
    await client.query(
      "UPDATE session_links SET closed_at = now(), closed_reason = 'completed' WHERE session_id = $1",
      [held],
    );
    await threadWork(at, "active", "2999-01-01T00:00:00Z");
    const judgmentId = await spoke(
      at,
      "100.000002",
      ["100.000002"],
      "m1_to_task",
    );
    expect((await issue(at, judgmentId).issued).outcome).toBe("issued");
  });

  /** The reply as the judgment buffer holds it, no turn's yet. */
  const heldReply = (ts: string) =>
    client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
        requester_id, body, buffer_expires_at)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, 'slack_user', 'U0POSTER',
        'and the next step', now() + interval '10 minutes')`,
      [randomUUID(), WORKSPACE, AGENT, randomUUID(), TEAM, CHANNEL, ts],
    );

  test("a reply held for its work (m1_to_task) is judged by the session it was held for, though the thread opened another before its hold", async () => {
    const at = await place();
    const held = await threadWork(at, "closing", "2026-01-01T00:00:00Z");
    // Its link closed and the thread's next work opened before the hold.
    await client.query(
      "UPDATE session_links SET closed_at = now(), closed_reason = 'completed' WHERE session_id = $1",
      [held],
    );
    await threadWork(at, "active", "2026-01-02T00:00:00Z");
    await heldReply("100.000002");
    const judgmentId = await spoke(
      at,
      "100.000002",
      ["100.000002"],
      "m1_to_task",
    );
    await client.query(
      "UPDATE conversation_judgments SET work_session_id = $2 WHERE id = $1",
      [judgmentId, held],
    );
    expect((await issue(at, judgmentId).issued).outcome).toBe("issued");
  });

  test.each([
    ["whoever asked for it in Slack", "slack_user", "U0POSTER", null, true],
    [
      "whoever asked for it, by their linked account",
      "user",
      null,
      "U0POSTER",
      true,
    ],
    ["another person in Slack", "slack_user", "U0OTHER", null, false],
    ["another person, linked", "user", null, "U0OTHER", false],
  ] as const)(
    "a reply of work going on is told of as its giver's when by %s",
    async (_, kind, requester, linked, byGiver) => {
      const at = await place();
      const work = await threadWork(at, "active");
      const userId = randomUUID();
      await client.query(
        `UPDATE turns SET requester_kind = $2, requester_id = $3, actor_id = $4
         WHERE session_id = $1 AND sequence = 1`,
        [work, kind, requester ?? userId, requester === null ? userId : null],
      );
      if (linked !== null) {
        await client.query(
          `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
            external_tenant, external_user_id, status, verified_via, verified_at)
           VALUES ($1, $2, $3, 'slack', $4, $5, 'active', 'slack_oidc', now())`,
          [randomUUID(), WORKSPACE, userId, TEAM, linked],
        );
      }
      await heldReply("100.000002");
      const judgmentId = await spoke(
        at,
        "100.000002",
        ["100.000002"],
        "m1_to_task",
      );
      await client.query(
        `UPDATE conversation_judgments SET work_session_id = $2, outcome = NULL,
          decision = NULL, reason = NULL, judged_at = NULL, target_ts = NULL,
          input_id = (SELECT id FROM conversation_inputs WHERE slack_ts = '100.000002')
         WHERE id = $1`,
        [judgmentId, work],
      );
      const [claimed] = await createPostgresM1JudgmentStore(db).claimReplies();
      expect(claimed?.id).toBe(judgmentId);
      expect(claimed?.subject.byGiver ?? false).toBe(byGiver);
    },
  );

  test("a reply held for its work (m1_to_task), that work gone on without the thread: read as closed, one unasked turn", async () => {
    const at = await place();
    const held = await threadWork(at, "active");
    await heldReply("100.000002");
    const judgmentId = await spoke(
      at,
      "100.000002",
      ["100.000002"],
      "m1_to_task",
    );
    await client.query(
      `UPDATE conversation_judgments SET work_session_id = $2,
        input_id = (SELECT id FROM conversation_inputs WHERE slack_ts = '100.000002')
       WHERE id = $1`,
      [judgmentId, held],
    );
    const store = createPostgresM1JudgmentStore(db);
    expect(await store.heldWorkClosed(judgmentId)).toBe(false);
    await client.query(
      "UPDATE session_links SET revoked_at = now(), closed_at = now(), closed_reason = 'abandoned' WHERE session_id = $1",
      [held],
    );
    expect(await store.heldWorkClosed(judgmentId)).toBe(true);
    expect((await issue(at, judgmentId).issued).outcome).toBe("issued");
  });

  test("a reply an unasked turn answered (m1_to_task) is no session's turn, its held row gone since", async () => {
    const at = await place();
    await threadWork(at, "closing");
    await heldReply("100.000002");
    const judgmentId = await spoke(
      at,
      "100.000002",
      ["100.000002"],
      "m1_to_task",
    );
    expect((await issue(at, judgmentId).issued).outcome).toBe("issued");
    // The buffer's limit took its row.
    await client.query(
      "UPDATE conversation_judgments SET input_id = NULL WHERE id = $1",
      [judgmentId],
    );
    await client.query(
      "DELETE FROM conversation_inputs WHERE slack_ts = '100.000002' AND buffer_expires_at IS NOT NULL",
    );
    const session = await newPartitionedSession(db, "answered-take");
    await client.query(
      "UPDATE sessions SET status = 'idle', workspace_id = $2 WHERE id = $1",
      [session.sessionId, WORKSPACE],
    );
    await client.query(
      "UPDATE turns SET requester_kind = 'user', requester_id = $2 WHERE session_id = $1",
      [session.sessionId, randomUUID()],
    );
    await expect(
      db.transaction((tx) =>
        takeSlackTurnInput(
          tx,
          { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
          {
            topicId: at.topicId,
            channelId: CHANNEL,
            ts: "100.000002",
            turn: { sessionId: session.sessionId, sequence: 1 },
            engagement: "bound",
          },
        ),
      ),
    ).rejects.toThrow("answered by an unasked turn");
  });

  test("a closed work's held reply that spoke (m1) makes its one unasked turn", async () => {
    const at = await place();
    await heldReply("100.000002");
    const judgmentId = await spoke(at, "100.000002", ["100.000002"], "m1");
    // The binding hears mentions alone: a bound thread's reply speaks still.
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE id = $1",
      [at.bindingId],
    );
    const { turnId, issued } = issue(at, judgmentId, {
      sources: ["100.000002"],
    });
    expect((await issued).outcome).toBe("issued");
    expect((await turnsOf()).rows).toEqual([
      expect.objectContaining({ id: turnId, requester_kind: "agent" }),
    ]);
  });

  test("a closed work's reply its session took (m1) makes none: one post, one answer", async () => {
    const at = await place();
    const session = await newPartitionedSession(db, "unasked-taken");
    await client.query(
      "UPDATE sessions SET status = 'idle', workspace_id = $2 WHERE id = $1",
      [session.sessionId, WORKSPACE],
    );
    await client.query(
      "UPDATE turns SET requester_kind = 'user', requester_id = $2 WHERE session_id = $1",
      [session.sessionId, randomUUID()],
    );
    await db.transaction((tx) =>
      takeSlackTurnInput(
        tx,
        { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
        {
          topicId: at.topicId,
          channelId: CHANNEL,
          ts: "100.000002",
          turn: { sessionId: session.sessionId, sequence: 1 },
          engagement: "bound",
        },
      ),
    );
    const judgmentId = await spoke(at, "100.000002", ["100.000002"], "m1");
    expect(
      (await issue(at, judgmentId, { sources: ["100.000002"] }).issued).outcome,
    ).toBe("duplicate");
    expect((await turnsOf()).rows).toEqual([]);
    expect(await judgmentOf(judgmentId)).toEqual({
      turn_id: null,
      answer: null,
    });
  });

  for (const [name, change] of [
    [
      "the channel archived",
      "UPDATE conversations SET channel_state = 'archived' WHERE agent_id = $1",
    ],
    ["the agent paused", "UPDATE agents SET status = 'paused' WHERE id = $1"],
  ] as const) {
    test(`${name} since the judgment: no turn`, async () => {
      const at = await place();
      const judgmentId = await spoke(at);
      await client.query(change, [AGENT]);
      expect((await issue(at, judgmentId).issued).outcome).toBe("no_binding");
      expect((await turnsOf()).rows).toEqual([]);
    });
  }

  test("its calls are the agent's own work on the agent's account: refused from 80% of its budget, under the 100% a mention is held to, and at 0 for having none", async () => {
    const reserve = conversationCallReserve(LIMITS);
    for (const [budgetUsd, outcome, refusedBy] of [
      [reserve.costUsd * 100, "ok", null],
      // One call's reserve is five sixths of the budget: past root none's
      // 80%, and under the whole of it.
      [reserve.costUsd * 1.2, "refused", "budget"],
      [0, "refused", "budget_zero"],
    ] as const) {
      await fresh();
      const at = await place({ budgetUsd });
      const { token, issued } = issue(at, await spoke(at));
      expect((await issued).outcome).toBe("issued");
      const granted = await calls().authorizeTurnCallAtomic({
        tokenHash: hashConversationCallToken(token),
        exchangeId: randomUUID(),
        callId: conversationCallIdSchema.parse(randomUUID()),
        reserveFor: () => ({ reserve, unmetered: false, pricedBy: "table" }),
      });
      expect(granted.outcome).toBe(outcome);
      if (granted.outcome === "refused") {
        expect(granted.rootKind).toBe("none");
      }
      const permits = await client.query<{ refused_by: string | null }>(
        "SELECT refused_by FROM conversation_turn_permits",
      );
      expect(permits.rows).toEqual([{ refused_by: refusedBy }]);
      const accounts = await client.query<{ kind: string; id: string }>(
        "SELECT owner_kind AS kind, owner_id AS id FROM budget_accounts",
      );
      expect(accounts.rows).toEqual([{ kind: "agent", id: AGENT }]);
    }
  });
});

describe("what became of a judgment that spoke", () => {
  async function ended(
    end: Parameters<typeof endedConversationTurn>[1]["end"] | null,
    refusal: string | null = null,
    stale = false,
  ) {
    const at = await place();
    const judgmentId = await spoke(at);
    const { turnId, issued } = issue(at, judgmentId);
    expect((await issued).outcome).toBe("issued");
    if (refusal !== null) {
      await client.query(
        "UPDATE conversation_turn_permits SET refusal = $2 WHERE turn_id = $1",
        [turnId, refusal],
      );
    }
    if (end !== null) {
      expect(await endedConversationTurn(db, { turnId, end })).toBe(true);
    }
    const answers = createPostgresJudgmentAnswers(db);
    const first = await answers.ended(turnId, stale);
    const again = await answers.ended(turnId, stale);
    return { first, again, answer: (await judgmentOf(judgmentId))?.answer };
  }
  const staleTally = async () =>
    (
      await client.query<{
        workspaceId: string;
        agentId: string;
        teamId: string;
        channelId: string;
        stale: number;
      }>(
        `SELECT workspace_id AS "workspaceId", agent_id AS "agentId",
           slack_team_id AS "teamId", slack_channel_id AS "channelId",
           stale_count::int AS stale
         FROM judgment_channel_tallies`,
      )
    ).rows;

  test("a turn dropped stale adds one to its channel's tally with its end, once; an end of another kind adds none", async () => {
    expect(await ended({ state: "no_decision" })).toMatchObject({
      first: true,
      answer: "no_decision",
    });
    expect(await staleTally()).toEqual([]);
    await fresh();

    expect(await ended({ state: "no_decision" }, null, true)).toEqual({
      first: true,
      again: false,
      answer: "no_decision",
    });
    // The pass that ran again for the same turn counted nothing more.
    const [tally] = await staleTally();
    expect(tally?.stale).toBe(1);

    // The channel's next one adds to the same row.
    if (tally === undefined) throw new Error("no tally");
    await tallyStaleTurn(db, tally);
    expect((await staleTally()).map((row) => row.stale)).toEqual([2]);
  });

  test("a reply is replied, another decision no_reply, written once", async () => {
    expect(
      await ended({
        state: "decided",
        decision: "reply",
        reason: "asked",
        answer: "the doc is in the wiki",
      }),
    ).toEqual({ first: true, again: false, answer: "replied" });
    await fresh();
    expect(
      await ended({
        state: "decided",
        decision: "no_reply",
        reason: "nothing to add",
        answer: null,
      }),
    ).toEqual({ first: true, again: false, answer: "no_reply" });
  });

  test("no decision is no_decision; one the budget refused, budget_refused; a delete's, source_deleted", async () => {
    for (const [end, refusal, answer] of [
      [{ state: "no_decision" }, null, "no_decision"],
      [{ state: "no_decision" }, "budget", "budget_refused"],
      [{ state: "voided_by_delete" }, null, "source_deleted"],
    ] as const) {
      await fresh();
      expect(await ended(end as never, refusal)).toEqual({
        first: true,
        again: false,
        answer,
      });
    }
  });

  test("a running turn writes nothing yet", async () => {
    expect(await ended(null)).toEqual({
      first: false,
      again: false,
      answer: null,
    });
  });

  test("why no turn was made is written once, and never over a turn's", async () => {
    const at = await place();
    const answers = createPostgresJudgmentAnswers(db);
    const notMade = await spoke(at);
    await answers.notStarted(notMade, "channel_stopped");
    await answers.notStarted(notMade, "not_started");
    expect((await judgmentOf(notMade))?.answer).toBe("channel_stopped");
    const made = await spoke(at);
    expect((await issue(at, made).issued).outcome).toBe("issued");
    await answers.notStarted(made, "source_deleted");
    expect((await judgmentOf(made))?.answer).toBeNull();
  });
});

describe("the endings pass and an unasked turn", () => {
  test("is due once its writer lets it go, marked unsolicited", async () => {
    const at = await place();
    const { turnId, issued } = issue(at, await spoke(at));
    expect((await issued).outcome).toBe("issued");
    const statuses = createPostgresMentionTurnStatuses(db);
    // Its writer's until queued.
    expect(await statuses.due(10, 60_000, new Date())).toEqual([]);
    await statuses.releaseReset(turnId);
    const [due, ...others] = await statuses.due(10, 60_000, new Date());
    expect(others).toEqual([]);
    expect(due).toMatchObject({
      turnId,
      agentId: AGENT,
      thread: { teamId: TEAM, channelId: CHANNEL, threadTs: "100.000001" },
      unsolicited: true,
    });
  });

  test("a turn waiting in its queue for a place, or out with a runtime, is not due until something of it is: its take time up, too late to hand out, its lease run out", async () => {
    const at = await place();
    const { turnId, issued } = issue(at, await spoke(at));
    expect((await issued).outcome).toBe("issued");
    const statuses = createPostgresMentionTurnStatuses(db);
    await statuses.releaseReset(turnId);
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
         topic_id, state, take_by, take_ms, priority_class, requester_kind,
         requester_id, turn_nonce, turn_ciphertext)
       VALUES ($1, $2, 1, $3, 'queued', now() + interval '30 seconds', 30000,
         'overheard', 'agent', $4, '\\x00', '\\x00')`,
      [turnId, randomUUID(), at.topicId, AGENT],
    );
    const due = async () =>
      (await statuses.due(10, 60_000, new Date())).map((turn) => turn.turnId);
    const set = (assignments: string) =>
      client.query(
        `UPDATE conversation_turn_queue SET ${assignments} WHERE turn_id = $1`,
        [turnId],
      );

    // Waiting with take time left: however many wait so, the pass sees none.
    expect(await due()).toEqual([]);
    await set("take_by = now() - interval '1 second'");
    expect(await due()).toEqual([turnId]);
    await set(
      `take_by = now() + interval '30 seconds',
       usable_until = now() + make_interval(secs => ${CONVERSATION_TURN_LEASE_MS / 1000 - 1})`,
    );
    expect(await due()).toEqual([turnId]);
    await set(
      `usable_until = NULL, state = 'leased', lease_id = '${randomUUID()}',
       runtime_id = '${randomUUID()}', turn_nonce = NULL,
       turn_ciphertext = NULL,
       lease_expires_at = now() + interval '30 seconds'`,
    );
    expect(await due()).toEqual([]);
    await set("lease_expires_at = now() - interval '1 second'");
    expect(await due()).toEqual([turnId]);
  });

  test("a mention's turn of the thread is not superseded by a newer unasked one", async () => {
    const at = await place();
    const mention = conversationTurnIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
        topic_id, origin, state, requester_kind, requester_id, decision,
        slack_installation_id, created_at, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'slack_user', 'U1',
        'no_reply', $6, now() - interval '1 minute', now())`,
      [
        mention,
        WORKSPACE,
        AGENT,
        at.conversationId,
        at.topicId,
        at.installationId,
      ],
    );
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
        channel_id, ts, kind, conversation_turn_id)
       VALUES ($1, $2, $3, $4, '100.000009', 'mention', $5)`,
      [WORKSPACE, AGENT, TEAM, CHANNEL, mention],
    );
    const { issued } = issue(at, await spoke(at));
    expect((await issued).outcome).toBe("issued");
    const statuses = createPostgresMentionTurnStatuses(db);
    // Its thread is set back to active: no newer mention holds "processing".
    expect(await statuses.claimReset(mention, 60_000)).toBe("send");
  });

  const newerMention = async (at: Place) => {
    const mention = conversationTurnIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id,
        topic_id, origin, state, requester_kind, requester_id,
        slack_installation_id, created_at, slack_status_claimed_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'slack_user', 'U1', $6,
        now() + interval '1 second', now())`,
      [
        mention,
        WORKSPACE,
        AGENT,
        at.conversationId,
        at.topicId,
        at.installationId,
      ],
    );
    return mention;
  };
  const threadRows = async () =>
    (await client.query("SELECT thread_ts FROM mention_thread_statuses")).rows;

  test("its end leaves no thread to set again, though a newer mention holds it", async () => {
    const at = await place();
    const { turnId, issued } = issue(at, await spoke(at));
    expect((await issued).outcome).toBe("issued");
    await newerMention(at);
    const statuses = createPostgresMentionTurnStatuses(db);
    expect(await statuses.confirmReset(turnId)).toBe(false);
    expect(await threadRows()).toEqual([]);
  });

  test("a thread's status to set waits on no unasked turn of it", async () => {
    const at = await place();
    await client.query(
      `INSERT INTO mention_thread_statuses (workspace_id, agent_id,
        slack_installation_id, team_id, channel_id, thread_ts)
       VALUES ($1, $2, $3, $4, $5, '100.000001')`,
      [WORKSPACE, AGENT, at.installationId, TEAM, CHANNEL],
    );
    // Claimed by its writer, as every unasked turn is when made.
    const { issued } = issue(at, await spoke(at));
    expect((await issued).outcome).toBe("issued");
    const statuses = createPostgresMentionTurnStatuses(db);
    const claimed = await statuses.claimThreads(10, 60_000);
    expect(claimed.map((row) => row.thread.threadTs)).toEqual(["100.000001"]);
  });
});

/** The 1st after today in `zone`: the day a refusal told now lifts on. */
function nextFirstIn(zone: string): string {
  const [year, month] = new Date()
    .toLocaleDateString("en-CA", { timeZone: zone })
    .split("-")
    .map(Number);
  return new Date(Date.UTC(year ?? 0, month ?? 0, 1))
    .toISOString()
    .slice(0, 10);
}

/** An English notice as told now in UTC: "the 1st of next month" is that day. */
const toldNow = (text: string) =>
  text.replaceAll("the 1st of next month", nextFirstIn("UTC"));

describe("an unasked turn the budget refused, told in its thread", () => {
  /** An unasked turn of a `grade` judgment, ended with no decision on `refusal`. */
  async function refused(
    grade: "m1_engaged" | "buffer_m1",
    refusal: "budget" | "concurrency" = "budget",
  ) {
    const at = await place();
    await client.query(
      `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id,
         redirect_url)
       VALUES ($1, $2, 'agent', $3, 'creating', $4, 'https://example.test')`,
      [randomUUID(), WORKSPACE, AGENT, APP],
    );
    const { turnId, issued } = issue(
      at,
      await spoke(at, "100.000001", ["100.000001"], grade),
    );
    expect((await issued).outcome).toBe("issued");
    await client.query(
      "UPDATE conversation_turn_permits SET refusal = $2 WHERE turn_id = $1",
      [turnId, refusal],
    );
    expect(
      await endedConversationTurn(db, {
        turnId,
        end: { state: "no_decision" },
      }),
    ).toBe(true);
    return turnId;
  }
  const retries = () =>
    createPostgresMentionTurnRetries(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
  const lines = async () =>
    (
      await client.query<{ text: string; thread_ts: string }>(
        "SELECT body->>'text' AS text, thread_ts FROM slack_outbox",
      )
    ).rows;

  const AGENT_LIMIT_LINE = toldNow(
    "The agent's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the limit",
  );

  test("a person's reply (m1_engaged) is told the agent's budget line once, in the post's thread", async () => {
    const turnId = await refused("m1_engaged");
    expect(await retries().tell(turnId, "budget")).toBe("enqueued");
    // Another pass on the same turn: the turn's one line, not a second.
    expect(await retries().tell(turnId, "budget")).toBe("duplicate");
    expect(await lines()).toEqual([
      { text: AGENT_LIMIT_LINE, thread_ts: "100.000001" },
    ]);
  });

  /** The permit's refusal as a grant of this image keeps it. */
  const keptAs = (
    turnId: string,
    fields: { reserve: number | null; unknownPriceToo?: boolean },
  ) =>
    client.query(
      `UPDATE conversation_turn_permits SET refused_by = 'budget',
         refused_reserve_cost_usd = $2, unknown_price_too = $3
       WHERE turn_id = $1`,
      [turnId, fields.reserve, fields.unknownPriceToo ?? false],
    );

  test("a reply only the call's reserve refused is told too little is left, with no amount, not the limit reached", async () => {
    const turnId = await refused("m1_engaged");
    await keptAs(turnId, { reserve: 2.8672 });
    expect(await retries().tell(turnId, "budget")).toBe("enqueued");
    expect(await lines()).toEqual([
      {
        text: "This agent has a little of this month's budget left, but too little for one call, so I did not answer. Mention me and it is handled as a person's request. If that doesn't work either, ask a workspace owner to raise its monthly budget",
        thread_ts: "100.000001",
      },
    ]);
  });

  test("a reply the agent's other work held the budget from is told so, and that a mention makes it a person's", async () => {
    const turnId = await refused("m1_engaged");
    await keptAs(turnId, { reserve: 2.8672 });
    await client.query(
      "UPDATE conversation_turn_permits SET refused_budget_held = true WHERE turn_id = $1",
      [turnId],
    );
    expect(await retries().tell(turnId, "budget")).toBe("enqueued");
    expect((await lines())[0]?.text).toBe(
      SLACK_NOTICE_MESSAGES.en.budgetHeldUnasked,
    );
  });

  test.each([
    ["shared with another organization", "external_shared = true"],
    ["whose sharing was never heard", "external_shared_at = NULL"],
    ["no longer connected", "status = 'revoked', revoked_at = now()"],
  ])(
    "in a channel %s, a reply only the call's reserve refused is told no reason",
    async (_what, change) => {
      const turnId = await refused("m1_engaged");
      await keptAs(turnId, { reserve: 2.8672 });
      await client.query(`UPDATE surface_bindings SET ${change}`);
      expect(await retries().tell(turnId, "budget")).toBe("enqueued");
      expect(await lines()).toEqual([
        {
          text: SLACK_NOTICE_MESSAGES.en.budgetUntold,
          thread_ts: "100.000001",
        },
      ]);
    },
  );

  test("a reply whose account spent to its line keeps the limit's line", async () => {
    const turnId = await refused("m1_engaged");
    await keptAs(turnId, { reserve: null });
    expect(await retries().tell(turnId, "budget")).toBe("enqueued");
    expect(await lines()).toEqual([
      { text: AGENT_LIMIT_LINE, thread_ts: "100.000001" },
    ]);
  });

  test("a reply whose account spent to its line names the budget time zone its month lifts in", async () => {
    await db
      .insert(installationConfig)
      .values({ key: "budget_time_zone", value: "Asia/Seoul" });
    const turnId = await refused("m1_engaged");
    await keptAs(turnId, { reserve: null, unknownPriceToo: true });
    expect(await retries().tell(turnId, "budget")).toBe("enqueued");
    expect(await lines()).toEqual([
      {
        text: `The agent's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on ${nextFirstIn("Asia/Seoul")} (Asia/Seoul); a workspace owner can raise the budget limit sooner. If the model has no known price, switch to one with a known price or ask a workspace owner`,
        thread_ts: "100.000001",
      },
    ]);
  });

  test("a refusal an older image kept (no refused_by, no reserve cost) keeps the limit's line", async () => {
    const turnId = await refused("m1_engaged");
    const [permit] = (
      await client.query<{ refused_by: string | null; cost: string | null }>(
        `SELECT refused_by, refused_reserve_cost_usd::text AS cost
         FROM conversation_turn_permits WHERE turn_id = $1`,
        [turnId],
      )
    ).rows;
    expect(permit).toEqual({ refused_by: null, cost: null });
    expect(await retries().tell(turnId, "budget")).toBe("enqueued");
    expect(await lines()).toEqual([
      { text: AGENT_LIMIT_LINE, thread_ts: "100.000001" },
    ]);
  });

  test("a reserve refusal a model of unknown price refused too keeps the line naming both", async () => {
    const turnId = await refused("m1_engaged");
    await keptAs(turnId, { reserve: 2.8672, unknownPriceToo: true });
    expect(await retries().tell(turnId, "budget")).toBe("enqueued");
    expect(await lines()).toEqual([
      {
        text: toldNow(
          "The agent's monthly budget limit was reached, and either the model has no known price or this budget had a call this month whose cost could not be counted, so the model was not called. The budget limit and the second case lift on the 1st of next month (UTC); a workspace owner can raise the budget limit sooner. If the model has no known price, switch to one with a known price or ask a workspace owner",
        ),
        thread_ts: "100.000001",
      },
    ]);
  });

  test("an overheard post's turn (buffer_m1) stays quiet", async () => {
    const turnId = await refused("buffer_m1");
    expect(await retries().tell(turnId, "budget")).toBe("silent");
    expect(await lines()).toEqual([]);
  });

  test("a By The Way turn (m1_to_task) stays quiet: its reply goes back to the work", async () => {
    const turnId = await refused("m1_engaged");
    // Made a By The Way verdict after its turn, which needs no work here.
    await client.query(
      `UPDATE conversation_judgments SET grade = 'm1_to_task',
         rule_decision = 'reply', rule_reason = 'default_reply',
         task_reply_kind = 'btw'
       WHERE turn_id = $1`,
      [turnId],
    );
    expect(await retries().tell(turnId, "budget")).toBe("silent");
    expect(await lines()).toEqual([]);
  });

  test("a reply's turn is told no other last line: it holds no mention", async () => {
    const turnId = await refused("m1_engaged", "concurrency");
    for (const line of ["failed", "too_large", "expired"] as const) {
      expect(await retries().tell(turnId, line)).toBe("silent");
    }
    expect(await lines()).toEqual([]);
  });
});

describe("a reply that calls another agent alone", () => {
  const REPLY = "100.000005";
  const BODY = "<@U0NEXT> and on Friday?";
  // Fails the test when the model is called.
  const threads: (string | undefined)[] = [];
  const byRule = createM1Judge({
    gate: async () => true,
    bots: async ({ threadTs }) => {
      threads.push(threadTs);
      return {
        own: ["U0AGENT"],
        known: ["U0NEXT"],
        accountOf: async () => "bot",
        questionBefore: async () => null,
      };
    },
    release: async () => ({
      outcome: "ready",
      releaseId: "release-1",
      connectionId: "connection-1",
      model: "model-1",
      instructions: "",
    }),
    context: {
      assemble: async () => {
        throw new Error("no context is read");
      },
    },
    executor: {
      run: async () => {
        throw new Error("no model is called");
      },
    },
  });
  const judge = async (by: Pick<M1Judge, "judge"> = byRule) => {
    const spoken: M1Spoken[] = [];
    await runReplyJudgments({
      store: createPostgresM1JudgmentStore(db),
      judge: by,
      speaker: { speak: async (each) => void spoken.push(each) },
      logger: { warn: () => {}, info: () => {} },
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(spoken).toEqual([]);
    return (
      await client.query(
        "SELECT grade, outcome, decision, reason FROM conversation_judgments",
      )
    ).rows;
  };
  const leftToIt = (grade: string) => [
    {
      grade,
      outcome: "not_called",
      decision: "quiet",
      reason: "addressed_to_other_agent",
    },
  ];
  const engagedReply = (at: Place) =>
    db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
        {
          topicId: at.topicId,
          channelId: CHANNEL,
          ts: REPLY,
          buffered: { body: BODY, slackUserId: "U0P" },
          judgment: "m1_engaged",
        },
      ),
    );

  test("in a thread the agent took part in: no model, no turn, and the reason kept", async () => {
    await engagedReply(await place());
    threads.length = 0;
    expect(await judge()).toEqual(leftToIt("m1_engaged"));
    // The thread whose message before it is looked at.
    expect(threads).toEqual(["100.000001"]);
  });

  test("edited to ask the agent before its record is written: judged again on the new text", async () => {
    await engagedReply(await place());
    let looks = 0;
    const rows = await judge({
      judge: async (subject, options) => {
        looks += 1;
        if (looks > 1) {
          expect(subject.posts.map((post) => post.body)).toEqual(["anyone?"]);
          return {
            record: {
              verdict: {
                outcome: "judged",
                decision: "quiet",
                reason: "unclear",
              },
              refs: [REPLY],
              sources: { keys: [], overflow: false },
              releaseId: "release-1",
              callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
              attempts: 1,
              summary: null,
              target: null,
            },
            left: [],
            modelCalled: true,
          };
        }
        const first = await byRule.judge(subject, options);
        const editedAt = new Date();
        await client.query(
          "INSERT INTO edited_sources (workspace_id, team_id, channel_id, ts, edited_at) VALUES ($1, $2, $3, $4, $5)",
          [WORKSPACE, TEAM, CHANNEL, REPLY, editedAt.toISOString()],
        );
        await db.transaction((tx) =>
          editBufferedMessage(tx, {
            workspaceId: WORKSPACE,
            teamId: TEAM,
            channelId: CHANNEL,
            ts: REPLY,
            at: editedAt,
            body: "anyone?",
          }),
        );
        return first;
      },
    });
    expect(looks).toBe(2);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason: "voided_by_edit" }),
        expect.objectContaining({ outcome: "judged", reason: "unclear" }),
      ]),
    );
  });

  test("in a thread of work going on: the work does not get it", async () => {
    const at = await place();
    const fence = { id: randomUUID(), claimToken: randomUUID() };
    await client.query(
      `INSERT INTO slack_inbound_events (id, workspace_id, agent_id,
        slack_app_id, team_id, app_id, event_id, event_type, status, payload,
        claim_token, lease_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'message', 'received', '{}', $8,
        now() + interval '5 minutes')`,
      [
        fence.id,
        WORKSPACE,
        AGENT,
        randomUUID(),
        TEAM,
        APP,
        randomUUID(),
        fence.claimToken,
      ],
    );
    const look = () =>
      createPostgresBoundReplyStore(db).taskReply({
        kind: "channel",
        workspaceId: WORKSPACE,
        agentId: AGENT,
        teamId: TEAM,
        channelId: CHANNEL,
        fence,
        topicId: at.topicId,
        ts: REPLY,
        body: BODY,
        slackUserId: "U0P",
        rule: { decision: "skip", reason: "addressed_to_other_user" },
        waitMs: 30_000,
        sessionId: randomUUID(),
        stopKeyPrefix: "slack-stop:",
      });
    expect(await look()).toBe("waiting");
    expect(await judge()).toEqual(leftToIt("m1_to_task"));
    expect(await look()).toBe("quiet");
    // Its held text gone, the record still answers for it.
    expect(await look()).toBe("quiet");
  });

  test("handed to an agent by an emoji, once that is work: the thread's own work does not get it, unless it was called", async () => {
    const at = await place();
    const fence = { id: randomUUID(), claimToken: randomUUID() };
    await client.query(
      `INSERT INTO slack_inbound_events (id, workspace_id, agent_id,
        slack_app_id, team_id, app_id, event_id, event_type, status, payload,
        claim_token, lease_expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'message', 'received', '{}', $8,
        now() + interval '5 minutes')`,
      [
        fence.id,
        WORKSPACE,
        AGENT,
        randomUUID(),
        TEAM,
        APP,
        randomUUID(),
        fence.claimToken,
      ],
    );
    const look = (ts: string, mentioned?: true) =>
      createPostgresBoundReplyStore(db).taskReply({
        kind: "channel",
        workspaceId: WORKSPACE,
        agentId: AGENT,
        teamId: TEAM,
        channelId: CHANNEL,
        fence,
        topicId: at.topicId,
        ts,
        body: BODY,
        slackUserId: "U0P",
        rule: { decision: "skip", reason: "addressed_to_other_user" },
        waitMs: 0,
        sessionId: randomUUID(),
        stopKeyPrefix: "slack-stop:",
        ...(mentioned ? { mentioned } : {}),
      });
    const other = randomUUID();
    for (const postTs of [REPLY, "100.000006", "100.000007"]) {
      await createPostgresSlackEmojiStore(db).claim({
        workspaceId: WORKSPACE,
        teamId: TEAM,
        channelId: CHANNEL,
        postTs,
        ask: "take",
        ts: `2${postTs}`,
        agentId: other,
      });
    }
    // Not with its agent yet: judged as any other, no longer than that takes.
    expect(await look("100.000007")).toBe("waiting");
    expect(await look("100.000007")).toBe("session");
    const turnId = randomUUID();
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6)`,
      [turnId, WORKSPACE, other, at.conversationId, at.topicId, randomUUID()],
    );
    await client.query(
      `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
         channel_id, ts, kind, conversation_turn_id)
       SELECT workspace_id, agent_id, team_id, channel_id, ts, 'mention', $1
       FROM slack_emoji_asks`,
      [turnId],
    );
    expect(await look(REPLY)).toBe("waiting");
    expect(await look(REPLY)).toBe("waiting");
    await client.query(
      `UPDATE conversation_turns SET state = 'decided', decision = 'reply',
         ended_at = now() WHERE id = $1`,
      [turnId],
    );
    expect(await look(REPLY)).toBe("quiet");
    expect(await look("100.000006", true)).not.toBe("quiet");
  });
});

describe("a reply whose judgment could not be read", () => {
  const REPLY = "100.000005";
  const MID_THREAD = "100.000003";
  const BOT = "U0AGENT";
  const unread: Pick<M1Judge, "judge"> = {
    judge: async (subject) => ({
      record: {
        verdict: { outcome: "failed", decision: "quiet", reason: "malformed" },
        refs: subject.posts.map((post) => post.ts),
        sources: { keys: [], overflow: false },
        releaseId: null,
        callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
        attempts: 2,
        summary: null,
        target: null,
      },
      left: [],
      modelCalled: true,
      unread: true,
    }),
  };

  /** A mention at `ts` that a conversation turn answers. */
  async function mention(
    at: Pick<Place, "conversationId" | "topicId">,
    ts: string,
    of: {
      agentId?: string;
      channelId?: string;
      retryOf?: ConversationTurnId;
    } = {},
  ): Promise<ConversationTurnId> {
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const issued = await calls().issueMentionTurnAtomic({
      turnId,
      tokenHash: hashConversationCallToken(randomUUID()),
      workspaceId: WORKSPACE,
      agentId: of.agentId ?? AGENT,
      conversationId: at.conversationId,
      topicId: at.topicId,
      requesterUserId: randomUUID(),
      written: [],
      installationId: randomUUID(),
      message: { teamId: TEAM, channelId: of.channelId ?? CHANNEL, ts },
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      ...LIMITS,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
      ...(of.retryOf === undefined ? {} : { retryOf: of.retryOf }),
    });
    expect(issued.outcome).toBe("issued");
    return turnId;
  }

  /** The thread's place in another conversation, its first message's ts the same. */
  async function placeOf(agentId: string, channelId: string) {
    const conversationId = conversationIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
       VALUES ($1, $2, $3, 'channel', $4, $5)`,
      [conversationId, WORKSPACE, agentId, TEAM, channelId],
    );
    const topicId = conversationTopicIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id,
        conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts)
       VALUES ($1, $2, $3, $4, 'channel', $5, $6, '100.000001')`,
      [topicId, WORKSPACE, agentId, conversationId, TEAM, channelId],
    );
    return { conversationId, topicId };
  }

  const hold = (at: Place, ts: string, body: string) =>
    db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
        {
          topicId: at.topicId,
          channelId: CHANNEL,
          ts,
          buffered: { body, slackUserId: "U0P" },
          judgment: "m1_engaged",
        },
      ),
    );

  /** What the held replies' judgments, as `judge` makes them, spoke. */
  async function judge(by: Pick<M1Judge, "judge"> = unread) {
    const spoken: M1Spoken[] = [];
    await runReplyJudgments({
      store: createPostgresM1JudgmentStore(db),
      judge: by,
      speaker: { speak: async (each) => void spoken.push(each) },
      logger: { warn: () => {}, info: () => {} },
      deadline: Number.POSITIVE_INFINITY,
    });
    return spoken;
  }

  /** A held reply in the thread at `place()`, called in as `call` writes. */
  async function judged(
    call: (at: Place) => Promise<unknown>,
    editedTo?: string,
  ) {
    const at = await place();
    await client.query(
      `INSERT INTO agent_identities (id, workspace_id, agent_id, provider,
        installation_id, external_principal_id, credential_ref)
       VALUES ($1, $2, $3, 'slack_bot', $4, $5, 'bot-ref')`,
      [randomUUID(), WORKSPACE, AGENT, at.installationId, BOT],
    );
    await call(at);
    await hold(at, REPLY, "and on Friday?");
    if (editedTo !== undefined) {
      const editedAt = new Date();
      await client.query(
        "INSERT INTO edited_sources (workspace_id, team_id, channel_id, ts, edited_at) VALUES ($1, $2, $3, $4, $5)",
        [WORKSPACE, TEAM, CHANNEL, REPLY, editedAt.toISOString()],
      );
      await db.transaction((tx) =>
        editBufferedMessage(tx, {
          workspaceId: WORKSPACE,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: REPLY,
          at: editedAt,
          body: editedTo,
        }),
      );
    }
    return { at, spoken: await judge() };
  }
  const records = async () =>
    (
      await client.query(
        `SELECT outcome, decision, reason, target_ts, turn_id
         FROM conversation_judgments WHERE agent_id = $1`,
        [AGENT],
      )
    ).rows;

  test("in a thread a mention called the agent in: one unasked turn, and the record it is tied to says it was unread", async () => {
    const { at, spoken } = await judged((at) => mention(at, "100.000001"));
    expect(spoken.map((each) => each.target.ts)).toEqual([REPLY]);
    const [first] = spoken;
    if (first === undefined) throw new Error("one");
    const { turnId, issued } = issue(at, first.judgmentId, {
      sources: [REPLY],
    });
    expect((await issued).outcome).toBe("issued");
    expect(await records()).toEqual([
      {
        outcome: "failed",
        decision: "speak",
        reason: "malformed",
        target_ts: REPLY,
        turn_id: turnId,
      },
    ]);
    // Judged and answered once: neither is done again.
    expect(await createPostgresM1JudgmentStore(db).claimReplies()).toEqual([]);
    expect(
      (await issue(at, first.judgmentId, { sources: [REPLY] }).issued).outcome,
    ).toBe("duplicate");
    // The mention's turn, and the reply's one.
    expect((await turnsOf()).rows).toHaveLength(2);
  });

  test.each<[string, (at: Place) => Promise<unknown>]>([
    ["a conversation turn answers", (at) => mention(at, MID_THREAD)],
    [
      "a conversation turn's retry answers",
      async (at) => {
        const first = await mention(at, MID_THREAD);
        await client.query(
          `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
            topic_id, state, take_by, take_ms, outcome, ended_at)
           SELECT id, gen_random_uuid(), 1, topic_id, 'ended', now(), 0,
             '{}'::jsonb, now()
           FROM conversation_turns WHERE id = $1`,
          [first],
        );
        await mention(at, MID_THREAD, { retryOf: first });
      },
    ],
    [
      "a session took",
      async (at) => {
        const { sessionId } = await newPartitionedSession(db, "called-mid");
        await client.query(
          "UPDATE sessions SET status = 'idle', workspace_id = $2 WHERE id = $1",
          [sessionId, WORKSPACE],
        );
        await client.query(
          "UPDATE turns SET requester_kind = 'user', requester_id = $2 WHERE session_id = $1",
          [sessionId, randomUUID()],
        );
        await db.transaction((tx) =>
          takeSlackTurnInput(
            tx,
            { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
            {
              topicId: at.topicId,
              channelId: CHANNEL,
              ts: MID_THREAD,
              turn: { sessionId, sequence: 1 },
              engagement: "mention",
            },
          ),
        );
      },
    ],
  ])(
    "in a thread called in by a later message of it, which %s: answered",
    async (_name, call) => {
      const { spoken } = await judged(call);
      expect(spoken.map((each) => each.target.ts)).toEqual([REPLY]);
    },
  );

  test("edited to name the agent beside another person: answered", async () => {
    const { spoken } = await judged(
      (at) => mention(at, "100.000001"),
      `<@U0BEA> <@${BOT}> and on Friday?`,
    );
    expect(spoken).toHaveLength(1);
  });

  test("the agent spoke first in the thread, or a mention called it after the reply or in another thread or channel, or called another agent: quiet, no turn", async () => {
    const otherAgent = randomUUID();
    const quiet: ((at: Place) => Promise<unknown>)[] = [
      () =>
        client.query(
          `INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
            channel_id, ts, kind, conversation_turn_id)
           VALUES ($1, $2, $3, $4, '100.000001', 'proactive', $5)`,
          [WORKSPACE, AGENT, TEAM, CHANNEL, randomUUID()],
        ),
      (at) => mention(at, "100.000009"),
      async (at) =>
        mention(
          {
            ...at,
            topicId: await topic(at.conversationId, "90.000001"),
          },
          "90.000001",
        ),
      async () => {
        const channelId = "C0ELSEWHERE";
        await mention(await placeOf(AGENT, channelId), "100.000001", {
          channelId,
        });
      },
      async (at) => {
        await fixtureAgent(db, {
          id: otherAgent,
          workspaceId: WORKSPACE,
          managingTeamId: at.teamId,
          slug: "other",
          name: "other",
          conversationRollout: "on",
        });
        await mention(await placeOf(otherAgent, CHANNEL), "100.000001", {
          agentId: otherAgent,
        });
      },
    ];
    for (const call of quiet) {
      await fresh();
      const { spoken } = await judged(call);
      expect(spoken).toEqual([]);
      expect(await records()).toEqual([
        {
          outcome: "failed",
          decision: "quiet",
          reason: "malformed",
          target_ts: null,
          turn_id: null,
        },
      ]);
    }
  });

  test("a mention later in a thread makes the thread the agent's from that mention on: not for the posts before it, nor for another thread or person's agent", async () => {
    const at = await place();
    const engaged = (ts: string, threadTs = "100.000001", agentId = AGENT) =>
      createPostgresJudgmentBufferStore(db).engagedThread({
        kind: "channel",
        workspaceId: WORKSPACE,
        agentId,
        teamId: TEAM,
        channelId: CHANNEL,
        threadTs,
        ts,
      });
    expect(await engaged(REPLY)).toBe(false);
    await mention(at, MID_THREAD);
    expect(await engaged(REPLY)).toBe(true);
    expect(await engaged("100.000002")).toBe(false);
    expect(await engaged(REPLY, "90.000001")).toBe(false);
    expect(await engaged(REPLY, "100.000001", randomUUID())).toBe(false);
    await client.query(
      "UPDATE conversation_engagements SET created_at = now() - interval '15 days'",
    );
    expect(await engaged(REPLY)).toBe(false);
  });

  /** Each reply's ts, and whether its record says a later one's answer took it. */
  const takenAlong = async (at: Place) =>
    (
      await createPostgresJudgmentReviewStore(db).recent({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        viewer: {
          userId: randomUUID(),
          agentIds: [AGENT],
          presentIn: [at.conversationId],
        },
        since: new Date(0),
        limit: 50,
      })
    )
      .map((item) => [item.ts, item.answeredWithLater] as const)
      .sort(([a], [b]) => a.localeCompare(b));

  test("several waiting in a thread: the last to answer is answered alone, the earlier ones its context and so on their records; one before the call, or naming others alone, is neither", async () => {
    const at = await place();
    // Held before the call, as in a thread the agent spoke in.
    await hold(at, "100.000002", "before the call");
    await mention(at, MID_THREAD);
    // Slack can bring a later post first.
    await hold(at, "100.000006", "three");
    await hold(at, "100.000004", "one");
    await hold(at, REPLY, "two");
    await hold(at, "100.000007", "<@U0BEA> and you?");
    const spoken = await judge();
    expect(spoken.map(({ target, context }) => ({ target, context }))).toEqual([
      {
        target: expect.objectContaining({ ts: "100.000006", body: "three" }),
        context: [
          { ts: "100.000004", body: "one" },
          { ts: REPLY, body: "two" },
        ],
      },
    ]);
    const none = [
      ["100.000002", false],
      ["100.000004", false],
      [REPLY, false],
      ["100.000006", false],
      ["100.000007", false],
    ] as const;
    expect(await takenAlong(at)).toEqual([...none]);
    const [last] = spoken;
    if (last === undefined) throw new Error("one");
    const { turnId, issued } = issue(at, last.judgmentId, {
      sources: ["100.000006", "100.000004", REPLY],
    });
    expect((await issued).outcome).toBe("issued");
    // Not said before the answer is.
    expect(await takenAlong(at)).toEqual([...none]);
    await endedConversationTurn(db, {
      turnId,
      end: { state: "decided", decision: "reply", reason: null, answer: "ok" },
    });
    await createPostgresJudgmentAnswers(db).ended(turnId, false);
    expect(await takenAlong(at)).toEqual([
      ["100.000002", false],
      ["100.000004", true],
      [REPLY, true],
      ["100.000006", false],
      ["100.000007", false],
    ]);
    // Each judged once: none is left to judge or to answer.
    expect(await judge()).toEqual([]);
    // Another agent's answer in the same thread takes none of this one's along.
    await client.query(
      "UPDATE conversation_judgments SET agent_id = $2 WHERE id = $1",
      [last.judgmentId, randomUUID()],
    );
    expect((await takenAlong(at)).filter(([, along]) => along)).toEqual([]);
  });

  /**
   * Judges what waits by a clock each judgment moves by `tookMs` and each
   * write by a second, another replica letting go of what lapsed meanwhile
   * unless `alone`.
   */
  async function judgeSlowly(
    tookMs: number,
    by: (ts: string) => Pick<M1Judge, "judge"> = () => unread,
    alone = false,
  ) {
    const store = createPostgresM1JudgmentStore(db);
    const start = Date.now();
    let now = start;
    const judged: string[] = [];
    const spoken: M1Spoken[] = [];
    const passes = async (ms: number) => {
      now += ms;
      if (alone) return;
      await store.claimReplies({
        now: new Date(now),
        skip: [{ agentId: AGENT, teamId: TEAM, channelId: CHANNEL }],
      });
    };
    const run = () =>
      runReplyJudgments({
        store: {
          ...store,
          claimReplies: () => store.claimReplies({ now: new Date(now) }),
          finishReply: async (...args) => {
            const written = await store.finishReply(...args);
            await passes(1_000);
            return written;
          },
        },
        judge: {
          judge: async (subject, options) => {
            const ts = subject.posts[0]?.ts ?? "";
            judged.push(ts);
            await passes(tookMs);
            return by(ts).judge(subject, options);
          },
        },
        speaker: { speak: async (each) => void spoken.push(each) },
        logger: { warn: () => {}, info: () => {} },
        clock: () => now,
        deadline: start + 30 * 60_000,
      });
    await run();
    // The runner's next pass.
    now += 30_000;
    await run();
    return { judged, spoken };
  }
  const open = async () =>
    (
      await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM conversation_judgments WHERE outcome IS NULL",
      )
    ).rows[0]?.n;

  test.each([
    ["more waiting than one claim has time for", 15_000, false],
    ["the same with one replica", 15_000, true],
    ["a claim that ends as the last is judged", 11_950, false],
  ])(
    "%s: each is judged once, and the last is answered once with the rest its context",
    async (_name, tookMs, alone) => {
      const at = await place();
      await mention(at, MID_THREAD);
      const all = Array.from({ length: 10 }, (_, n) => `100.0000${10 + n}`);
      for (const ts of all) await hold(at, ts, ts);
      const { judged, spoken } = await judgeSlowly(tookMs, undefined, alone);
      expect(judged).toEqual(all);
      expect(
        spoken.map(({ target, context }) => [
          target.ts,
          context.map((post) => post.ts),
        ]),
      ).toEqual([["100.000019", all.slice(0, -1)]]);
      expect(await open()).toBe(0);
    },
  );

  test("a verdict that comes after its claim was let go is written, and its reply is not judged again", async () => {
    const at = await place();
    await mention(at, MID_THREAD);
    await hold(at, "100.000004", "one");
    await hold(at, REPLY, "two");
    const quiet: Pick<M1Judge, "judge"> = {
      judge: async (subject, options) => {
        const {
          record,
          unread: _,
          ...rest
        } = await unread.judge(subject, options);
        if (record === null) throw new Error("a record");
        return {
          ...rest,
          record: {
            ...record,
            verdict: {
              outcome: "judged",
              decision: "quiet",
              reason: "human_conversation",
            },
          },
        };
      },
    };
    const { judged } = await judgeSlowly(130_000, () => quiet);
    expect(judged).toEqual(["100.000004", REPLY]);
    expect(await open()).toBe(0);
  });

  test("a claim let go before its unread replies are answered answers none of them: the next claim does, once", async () => {
    const at = await place();
    await mention(at, MID_THREAD);
    await hold(at, "100.000004", "one");
    await hold(at, REPLY, "two");
    const store = createPostgresM1JudgmentStore(db);
    const judged: string[] = [];
    const spoken: [by: string, target: string, context: string[]][] = [];
    const runAs = (
      by: string,
      clock: () => number,
      finishReply: typeof store.finishReply,
    ) =>
      runReplyJudgments({
        store: {
          ...store,
          claimReplies: () => store.claimReplies({ now: new Date(clock()) }),
          finishReply,
        },
        judge: {
          judge: (subject, options) => {
            judged.push(subject.posts[0]?.ts ?? "");
            return unread.judge(subject, options);
          },
        },
        speaker: {
          speak: async ({ target, context }) =>
            void spoken.push([by, target.ts, context.map(({ ts }) => ts)]),
        },
        logger: { warn: () => {}, info: () => {} },
        clock,
        deadline: Number.POSITIVE_INFINITY,
      });
    const start = Date.now();
    const lapsed = start + 121_000;
    const written: unknown[] = [];
    await runAs(
      "late",
      () => start,
      async (...args) => {
        const first = written.length === 0;
        // Another replica lets the claim go right before the first write, and
        // claims what is left right after it.
        if (first) {
          await store.claimReplies({
            now: new Date(lapsed),
            skip: [{ agentId: AGENT, teamId: TEAM, channelId: CHANNEL }],
          });
        }
        const result = await store.finishReply(...args);
        written.push(result);
        if (first) await runAs("next", () => lapsed, store.finishReply);
        return result;
      },
    );
    expect(written).toHaveLength(2);
    expect(written).not.toContain("written");
    expect(judged).toEqual(["100.000004", REPLY]);
    expect(spoken).toEqual([["next", REPLY, ["100.000004"]]]);
    expect(await open()).toBe(0);
  });

  test("one whose judgment waited out the provider is judged again alone,the one before it staying judged", async () => {
    const at = await place();
    await mention(at, MID_THREAD);
    await hold(at, "100.000004", "one");
    await hold(at, REPLY, "two");
    let waits = 2;
    const { judged, spoken } = await judgeSlowly(1_000, (ts) =>
      ts === REPLY && waits-- > 0
        ? {
            judge: async () => ({
              record: null,
              left: [],
              modelCalled: true,
              waitedOut: true,
            }),
          }
        : unread,
    );
    expect(judged).toEqual(["100.000004", REPLY, REPLY, REPLY]);
    expect(
      spoken.map(({ target, context }) => [
        target.ts,
        context.map((post) => post.ts),
      ]),
    ).toEqual([[REPLY, ["100.000004"]]]);
    expect(await open()).toBe(0);
  });

  test("one edited after it was judged unread is judged again, on its new text", async () => {
    const at = await place();
    await mention(at, MID_THREAD);
    await hold(at, REPLY, "two");
    const store = createPostgresM1JudgmentStore(db);
    const [claimed] = await store.claimReplies();
    if (claimed === undefined) throw new Error("one");
    const { record } = await unread.judge(claimed.subject, {
      wait: {} as never,
    });
    if (record === null) throw new Error("a record");
    await store.keepUnread(claimed.id, record, null);
    const later = (ms: number) =>
      store.claimReplies({ now: new Date(Date.now() + ms) });
    expect((await later(121_000)).map((each) => each.unread)).toEqual([record]);
    const editedAt = new Date();
    await client.query(
      "INSERT INTO edited_sources (workspace_id, team_id, channel_id, ts, edited_at) VALUES ($1, $2, $3, $4, $5)",
      [WORKSPACE, TEAM, CHANNEL, REPLY, editedAt.toISOString()],
    );
    await db.transaction((tx) =>
      editBufferedMessage(tx, {
        workspaceId: WORKSPACE,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: REPLY,
        at: editedAt,
        body: "<@U0BEA> and you?",
      }),
    );
    const [again] = await later(242_000);
    expect(again?.subject.posts[0]?.body).toBe("<@U0BEA> and you?");
    expect(again?.unread).toBeUndefined();
  });

  test("each of several answered together counts once among the posts judged", async () => {
    const at = await place();
    await mention(at, MID_THREAD);
    await hold(at, "100.000004", "one");
    await hold(at, REPLY, "two");
    await hold(at, "100.000006", "three");
    expect(await judge()).toHaveLength(1);
    const { judged } = await createPostgresShadowDayResultStore(db).tally({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      viewer: {
        userId: randomUUID(),
        agentIds: [AGENT],
        presentIn: [at.conversationId],
      },
      startedAt: new Date(0),
      endedAt: new Date(Date.now() + 60_000),
    });
    expect(judged).toBe(3);
  });

  test("one the answer had no room for is not recorded as answered with it", async () => {
    const at = await place();
    await mention(at, MID_THREAD);
    await hold(at, "100.000004", "a".repeat(7_000));
    await hold(at, REPLY, "b".repeat(7_000));
    await hold(at, "100.000006", "c".repeat(7_000));
    const [last] = await judge();
    if (last === undefined) throw new Error("one");
    const fitted = unaskedTurnText(last.target, last.context);
    if (fitted === null) throw new Error("fits");
    const { turnId, issued } = issue(at, last.judgmentId, {
      sources: [...fitted.sources],
    });
    expect((await issued).outcome).toBe("issued");
    await endedConversationTurn(db, {
      turnId,
      end: { state: "decided", decision: "reply", reason: null, answer: "ok" },
    });
    await createPostgresJudgmentAnswers(db).ended(turnId, false);
    const read = new Set(fitted.sources);
    expect(read.has("100.000004") && read.has(REPLY)).toBe(false);
    expect(await takenAlong(at)).toEqual([
      ["100.000004", read.has("100.000004")],
      [REPLY, read.has(REPLY)],
      ["100.000006", false],
    ]);
  });

  test("the last one deleted while the others are judged: the one before it is answered", async () => {
    const at = await place();
    await mention(at, MID_THREAD);
    await hold(at, "100.000004", "one");
    await hold(at, REPLY, "two");
    await hold(at, "100.000006", "three");
    const spoken = await judge({
      judge: async (subject, options) => {
        if (subject.posts[0]?.ts === "100.000006") {
          await client.query(
            "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at) VALUES ($1, $2, $3, $4, now())",
            [WORKSPACE, TEAM, CHANNEL, "100.000006"],
          );
        }
        return unread.judge(subject, options);
      },
    });
    expect(
      spoken.map(({ target, context }) => [
        target.ts,
        context.map((post) => post.ts),
      ]),
    ).toEqual([[REPLY, ["100.000004"]]]);
  });

  test("a failure of another reason, or of an overheard batch, cannot be recorded as speaking", async () => {
    const at = await place();
    const engaged = await spoke(at, REPLY, [REPLY], "m1_engaged");
    const batch = await spoke(at);
    for (const [id, reason] of [
      [engaged, "timed_out"],
      [batch, "malformed"],
    ] as const) {
      let error: unknown;
      try {
        await client.query(
          "UPDATE conversation_judgments SET outcome = 'failed', reason = $2 WHERE id = $1",
          [id, reason],
        );
      } catch (thrown) {
        error = thrown;
      }
      expect(String(error)).toContain("conversation_judgments_verdict_check");
    }
  });

  test("each answer not in its shape adds one to its channel's tally", async () => {
    const at = await place();
    const callId = conversationCallIdSchema.parse(randomUUID());
    const issued = await calls().issueAtomic({
      callId,
      tokenHash: hashConversationCallToken(randomUUID()),
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId: at.conversationId,
      topicId: null,
      callClass: "m1",
      releaseId: null,
      callKey: conversationCallKeySchema.parse(`${randomUUID()}:m1`),
      attempt: 1,
      root: { kind: "none" },
      connectionId: "conn-messages",
      path: "/v1/messages",
      ...LIMITS,
      reserve: conversationCallReserve(LIMITS),
      unmetered: false,
      pricedBy: "table",
      ttlMs: 120_000,
    });
    expect(issued.outcome).toBe("issued");
    await calls().countMalformed({ callId });
    await calls().countMalformed({ callId });
    const { rows } = await client.query(
      `SELECT slack_channel_id, malformed_count::int AS malformed
       FROM judgment_channel_tallies WHERE agent_id = $1`,
      [AGENT],
    );
    expect(rows).toEqual([{ slack_channel_id: CHANNEL, malformed: 2 }]);
  });
});

describe("conversation_judgments' unasked columns (migration)", () => {
  const insert = (fields: {
    decision: "speak" | "quiet" | null;
    reason: string;
    target?: string | null;
    turnId?: string | null;
    answer?: string | null;
    refs?: (string | null)[];
  }) =>
    client.query(
      `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
        conversation_id, grade, slack_team_id, slack_channel_id, refs,
        prompt_version, outcome, decision, reason, judged_at, target_ts,
        turn_id, answer)
       VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, $12,
        3, 'judged', $7, $8, now(), $9, $10, $11)`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        randomUUID(),
        TEAM,
        CHANNEL,
        fields.decision,
        fields.reason,
        fields.target ?? null,
        fields.turnId ?? null,
        fields.answer ?? null,
        fields.refs ?? ["100.000001", "100.000002"],
      ],
    );

  test("a record of before, with none of them, still reads", async () => {
    await insert({ decision: "speak", reason: "needs_agent" });
    await insert({ decision: "quiet", reason: "unclear" });
  });

  test("quiet with invalid_target is a record; speak with it is not", async () => {
    await insert({ decision: "quiet", reason: "invalid_target" });
    await expect(
      insert({ decision: "speak", reason: "invalid_target" }),
    ).rejects.toThrow();
  });

  test("a judged record with no decision holds no target", async () => {
    await expect(
      insert({ decision: null, reason: "needs_agent", target: "100.000002" }),
    ).rejects.toThrow();
  });

  test("a target not among the refs is refused, a null among them too", async () => {
    await expect(
      insert({
        decision: "speak",
        reason: "needs_agent",
        target: "100.000009",
        refs: ["100.000001", null],
      }),
    ).rejects.toThrow();
  });

  test("a target is one of the refs, and only a speak's", async () => {
    await insert({
      decision: "speak",
      reason: "needs_agent",
      target: "100.000002",
    });
    for (const bad of [
      { decision: "speak", reason: "needs_agent", target: "100.000009" },
      { decision: "quiet", reason: "unclear", target: "100.000001" },
    ] as const) {
      await expect(insert(bad)).rejects.toThrow();
    }
  });

  test("a turn or an answer needs a target; an answer is one of the list", async () => {
    for (const bad of [
      { decision: "speak", reason: "needs_agent", turnId: randomUUID() },
      { decision: "speak", reason: "needs_agent", answer: "replied" },
      {
        decision: "speak",
        reason: "needs_agent",
        target: "100.000001",
        answer: "sent",
      },
    ] as const) {
      await expect(insert(bad)).rejects.toThrow();
    }
    await insert({
      decision: "speak",
      reason: "needs_agent",
      target: "100.000001",
      answer: "not_started",
    });
  });

  test("one judgment per turn; any number with none", async () => {
    const turnId = randomUUID();
    const tied = {
      decision: "speak",
      reason: "needs_agent",
      target: "100.000001",
    } as const;
    await insert({ ...tied, turnId });
    await expect(insert({ ...tied, turnId })).rejects.toThrow(
      "conversation_judgments_turn_uniq",
    );
    for (let n = 0; n < 3; n++) await insert(tied);
  });

  // A turn's row goes only with its conversation (cascade), which takes
  // the judgment too; SET NULL keeps a judgment whose turn alone goes.
  test("a deleted turn empties its judgment's turn and keeps the record", async () => {
    const fk = await client.query<{ rule: string; columns: string }>(
      `SELECT confdeltype AS rule, pg_get_constraintdef(oid) AS columns
       FROM pg_constraint WHERE conname = 'conversation_judgments_turn_fk'`,
    );
    expect(fk.rows).toEqual([
      {
        rule: "n",
        columns:
          "FOREIGN KEY (turn_id) REFERENCES conversation_turns(id) ON DELETE SET NULL",
      },
    ]);
  });
});

describe("a closed work's thread reply that spoke", () => {
  test("a reply held again by a second event of it is answered once", async () => {
    const at = await place();
    const first = await spoke(at, "100.000007", ["100.000007"], "m1");
    expect(
      (await issue(at, first, { sources: ["100.000007"] }).issued).outcome,
    ).toBe("issued");
    const again = await spoke(at, "100.000007", ["100.000007"], "m1");
    expect(
      (await issue(at, again, { sources: ["100.000007"] }).issued).outcome,
    ).toBe("duplicate");
    expect(await judgmentOf(again)).toEqual({ turn_id: null, answer: null });
  });

  test("a post a batch holds stays the batch's when a session's turn takes it", async () => {
    const at = await place();
    const session = await newPartitionedSession(db, "unasked-batched");
    await client.query(
      "UPDATE sessions SET status = 'idle', workspace_id = $2 WHERE id = $1",
      [session.sessionId, WORKSPACE],
    );
    await client.query(
      "UPDATE turns SET requester_kind = 'user', requester_id = $2 WHERE session_id = $1",
      [session.sessionId, randomUUID()],
    );
    await db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
        {
          topicId: at.topicId,
          channelId: CHANNEL,
          ts: "100.000006",
          buffered: { body: "where is the deploy doc?", slackUserId: "U0P" },
          // A work's judgment beside it, as a shadow append can write.
          judgment: {
            grade: "m1_to_task",
            rule: { decision: "reply", reason: "default_reply" },
          },
        },
      ),
    );
    await client.query(
      "UPDATE conversation_inputs SET judgment_batch_id = $1 WHERE slack_ts = '100.000006'",
      [randomUUID()],
    );
    await db.transaction((tx) =>
      takeSlackTurnInput(
        tx,
        { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
        {
          topicId: at.topicId,
          channelId: CHANNEL,
          ts: "100.000006",
          turn: { sessionId: session.sessionId, sequence: 1 },
          engagement: "bound",
        },
      ),
    );
    const { rows } = await client.query(
      "SELECT turn_id, judgment_batch_id IS NOT NULL AS batched, buffer_expires_at IS NOT NULL AS held FROM conversation_inputs WHERE slack_ts = '100.000006'",
    );
    expect(rows).toEqual([{ turn_id: null, batched: true, held: true }]);
  });

  test("the session takes it as its one turn; M1's speak makes no unasked turn", async () => {
    const at = await place();
    const session = await newPartitionedSession(db, "unasked-closed");
    await client.query(
      "UPDATE sessions SET status = 'idle', admission_state = 'closed', workspace_id = $2 WHERE id = $1",
      [session.sessionId, WORKSPACE],
    );
    await client.query(
      "UPDATE turns SET requester_kind = 'user', requester_id = $2 WHERE session_id = $1",
      [session.sessionId, randomUUID()],
    );
    await db.transaction((tx) =>
      takeSlackTurnInput(
        tx,
        { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
        {
          topicId: at.topicId,
          channelId: CHANNEL,
          ts: "100.000005",
          turn: { sessionId: session.sessionId, sequence: 1 },
          engagement: "bound",
          judgment: { rule: { decision: "reply", reason: "default_reply" } },
        },
      ),
    );
    const judge: Pick<M1Judge, "judge"> = {
      judge: async (subject) => ({
        record: {
          verdict: {
            outcome: "judged",
            decision: "speak",
            reason: "needs_agent",
          },
          refs: subject.posts.map((post) => post.ts),
          sources: { keys: [], overflow: false },
          releaseId: null,
          callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
          attempts: 1,
          summary: null,
          target: "100.000005",
        },
        left: [],
        modelCalled: true,
      }),
    };
    const spoken: M1Spoken[] = [];
    const run = await runReplyJudgments({
      store: createPostgresM1JudgmentStore(db),
      judge,
      speaker: { speak: async (each) => void spoken.push(each) },
      logger: { warn: () => {}, info: () => {} },
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(run.judged).toBe(1);
    const judged = await client.query<{
      grade: string;
      decision: string;
      turn_id: string | null;
      answer: string | null;
    }>(
      "SELECT grade, decision, turn_id, answer FROM conversation_judgments WHERE agent_id = $1",
      [AGENT],
    );
    expect(judged.rows).toEqual([
      { grade: "m1", decision: "speak", turn_id: null, answer: null },
    ]);
    expect(spoken).toEqual([]);
    expect((await turnsOf()).rows).toEqual([]);
    const sessionTurns = await client.query(
      "SELECT sequence FROM turns WHERE session_id = $1",
      [session.sessionId],
    );
    expect(sessionTurns.rows).toEqual([{ sequence: 1 }]);
  });
});

describe("a batch that spoke keeps its post's topic for the turn", () => {
  const POST = "100.000009";
  /** A post held in a thread of its own, judged in a batch that spoke for it. */
  async function judged(agent: "on" | "shadow" | "first day") {
    const at = await place({ rollout: agent === "shadow" ? "shadow" : "on" });
    if (agent === "first day") await onFirstDay();
    // A batch is closed for an agent with a release only.
    await client.query(
      "UPDATE agents SET status = 'active', active_release_id = 'rel-unasked', activation_revision = 1 WHERE id = $1",
      [AGENT],
    );
    await client.query(
      `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
         repository_id, runtime_config_snapshot, effective_tools, policy_pins,
         ${RELEASE_SPEC_SQL_COLUMNS})
       VALUES ('rel-unasked', $1, $2, $3, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
      [AGENT, randomUUID(), "a".repeat(64)],
    );
    const topicId = await topic(at.conversationId, POST);
    const held = await db.transaction((tx) =>
      holdBufferedInput(
        tx,
        { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
        {
          topicId,
          channelId: CHANNEL,
          ts: POST,
          buffered: { body: "where is the deploy doc?", slackUserId: "U0P" },
        },
      ),
    );
    expect(held.outcome).toBe("held");
    await client.query(
      "UPDATE conversation_inputs SET received_at = now() - interval '20 seconds'",
    );
    const closed = await createPostgresJudgmentBatchStore(db).closeNext();
    if (closed?.outcome !== "judging") {
      throw new Error(`no batch to judge: ${JSON.stringify(closed)}`);
    }
    const record: M1Record = {
      verdict: { outcome: "judged", decision: "speak", reason: "needs_agent" },
      refs: [POST],
      sources: { keys: [], overflow: false },
      releaseId: null,
      callKey: conversationCallKeySchema.parse(`${closed.batch.id}:m1`),
      attempts: 1,
      summary: null,
      target: POST,
    };
    const written = await createPostgresM1JudgmentStore(db).recordBatch(
      closed.batch,
      record,
      closed.batch.inputs,
    );
    if (written.outcome !== "written") throw new Error(written.outcome);
    return { at, topicId, judgmentId: written.judgmentId };
  }
  const topicThere = async (id: ConversationTopicId) =>
    (
      await client.query("SELECT 1 FROM conversation_topics WHERE id = $1", [
        id,
      ])
    ).rows.length === 1;

  const rowThere = async () =>
    (
      await client.query(
        "SELECT 1 FROM conversation_inputs WHERE slack_ts = $1",
        [POST],
      )
    ).rows.length === 1;

  test("rollout on: the post's row stays till its answer has started, its topic for the turn", async () => {
    const { at, topicId, judgmentId } = await judged("on");
    expect(await rowThere()).toBe(true);
    const { issued } = issue(at, judgmentId, { topicId, sources: [POST] });
    expect((await issued).outcome).toBe("issued");
    await createPostgresM1JudgmentStore(db).answerStarted(judgmentId);
    expect(await rowThere()).toBe(false);
    expect(await topicThere(topicId)).toBe(true);
  });

  test("rollout on, no turn made: the empty topic goes with the post's row", async () => {
    const { topicId, judgmentId } = await judged("on");
    await createPostgresM1JudgmentStore(db).answerStarted(judgmentId);
    expect(await rowThere()).toBe(false);
    expect(await topicThere(topicId)).toBe(false);
  });

  test.each(["shadow", "first day"] as const)(
    "%s: no turn comes, and the topic goes with the post",
    async (agent) => {
      const { at, topicId, judgmentId } = await judged(agent);
      expect(await topicThere(topicId)).toBe(false);
      // The rollout is told, not the topic gone: nothing is written on it.
      const { issued } = issue(at, judgmentId, { topicId, sources: [POST] });
      expect((await issued).outcome).toBe("rollout_off");
    },
  );
});

describe("a channel's buffer drops no overheard post by count", () => {
  const tsOf = (n: number) => `200.${String(n).padStart(6, "0")}`;
  const holdMany = async (at: Place, count: number) => {
    for (let n = 1; n <= count; n += 1) {
      const held = await db.transaction((tx) =>
        holdBufferedInput(
          tx,
          { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
          {
            topicId: at.topicId,
            channelId: CHANNEL,
            ts: tsOf(n),
            buffered: { body: "chatter", slackUserId: "U0P" },
          },
        ),
      );
      expect(held.outcome).toBe("held");
    }
  };
  const heldTs = async () =>
    (
      await client.query<{ slack_ts: string }>(
        "SELECT slack_ts FROM conversation_inputs WHERE buffer_expires_at IS NOT NULL ORDER BY slack_ts::numeric",
      )
    ).rows.map((row) => row.slack_ts);

  test("150 overheard posts of one channel within ten minutes all stay, and one batch takes all 150 to be judged", async () => {
    const at = await place();
    // A batch is closed for an agent with a release only.
    await client.query(
      "UPDATE agents SET status = 'active', active_release_id = 'rel-unasked', activation_revision = 1 WHERE id = $1",
      [AGENT],
    );
    await client.query(
      `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
         repository_id, runtime_config_snapshot, effective_tools, policy_pins,
         ${RELEASE_SPEC_SQL_COLUMNS})
       VALUES ('rel-unasked', $1, $2, $3, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
      [AGENT, randomUUID(), "a".repeat(64)],
    );
    await holdMany(at, 150);
    const held = await heldTs();
    expect(held).toHaveLength(150);
    expect(held[0]).toBe("200.000001");
    expect(held.at(-1)).toBe("200.000150");
    await client.query(
      "UPDATE conversation_inputs SET received_at = now() - interval '20 seconds'",
    );
    const closed = await createPostgresJudgmentBatchStore(db).closeNext();
    if (closed?.outcome !== "judging") {
      throw new Error(`no batch to judge: ${JSON.stringify(closed)}`);
    }
    expect(closed.batch.inputs).toHaveLength(150);
  });

  test("past ten minutes, unjudged, the 150 posts all stay too", async () => {
    const at = await place();
    await holdMany(at, 150);
    const later = (ms: number) =>
      purgeJudgmentBuffer(db, {
        limit: 1000,
        dryRun: false,
        now: new Date(Date.now() + ms),
      });
    expect((await later(9 * 60_000)).expired).toBe(0);
    expect((await later(10 * 60_000 + 1000)).expired).toBe(0);
    expect(await heldTs()).toHaveLength(150);
  });
});

describe("an unasked turn its topic's place was refused, tried again", () => {
  const secret = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
  const retries = () => createPostgresMentionTurnRetries(db, secret);

  /**
   * An unasked turn of a `grade` judgment, queued in `priorityClass` with its
   * input kept, ended with no decision on `refusal`.
   */
  async function refusedTry(
    options: {
      grade?: "m1_engaged" | "buffer_m1";
      priorityClass?: "called" | "engaged" | "overheard";
      refusal?: "concurrency" | "budget";
      reason?: string;
    } = {},
  ) {
    const at = await place();
    const judgmentId = await spoke(
      at,
      "100.000001",
      ["100.000001"],
      options.grade ?? "m1_engaged",
    );
    const { turnId, issued } = issue(at, judgmentId, {
      sources: ["100.000001"],
    });
    expect((await issued).outcome).toBe("issued");
    await client.query(
      "UPDATE conversation_turn_permits SET refusal = $2 WHERE turn_id = $1",
      [turnId, options.refusal ?? "concurrency"],
    );
    expect(
      await endedConversationTurn(db, {
        turnId,
        end: { state: "no_decision" },
      }),
    ).toBe(true);
    const kept = sealWithKey(
      derivedSecretKey(secret, "conversation-turn-queue"),
      Buffer.from(`conversation_turn_queue|${turnId}`, "utf8"),
      JSON.stringify({ input: { text: "can someone check the deploy?" } }),
    );
    const inputId = conversationInputIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
         topic_id, state, take_by, take_ms, priority_class, requester_kind,
         requester_id, turn_nonce, turn_ciphertext, input_kept_until, outcome,
         ended_at)
       VALUES ($1, $2, 1, $3, 'ended', now(), 30000, $4, 'agent', $5, $6, $7,
         now() + interval '1 hour', $8, now())`,
      [
        turnId,
        inputId,
        at.topicId,
        options.priorityClass ?? "engaged",
        AGENT,
        kept.nonce,
        kept.ciphertext,
        JSON.stringify({
          outcome: "failed",
          reason: options.reason ?? "concurrency",
        }),
      ],
    );
    return { at, judgmentId, turnId, inputId };
  }
  const sourcesOf = async (turnId: ConversationTurnId) =>
    (
      await client.query<{ sources: unknown }>(
        "SELECT sources FROM conversation_turns WHERE id = $1",
        [turnId],
      )
    ).rows[0]?.sources;

  test("its next try's request is its judgment's, in the class its try was queued in, from the input its try kept", async () => {
    const { at, judgmentId, turnId, inputId } = await refusedTry({
      priorityClass: "overheard",
      grade: "buffer_m1",
    });

    expect(await retries().unaskedRequestOf(turnId)).toEqual({
      judgmentId,
      priorityClass: "overheard",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId: at.conversationId,
      topicId: at.topicId,
      teamId: TEAM,
      channelId: CHANNEL,
      target: { inputId, ts: "100.000001" },
      text: "can someone check the deploy?",
      sources: [],
      attempt: 1,
    });
  });

  test("a By The Way question's try (called), one whose judgment's end is written, or one with no input kept has none", async () => {
    const called = await refusedTry({ priorityClass: "called" });
    expect(await retries().unaskedRequestOf(called.turnId)).toBeNull();

    await fresh();
    const answered = await refusedTry();
    await client.query(
      "UPDATE conversation_judgments SET answer = 'no_decision' WHERE id = $1",
      [answered.judgmentId],
    );
    expect(await retries().unaskedRequestOf(answered.turnId)).toBeNull();

    await fresh();
    const gone = await refusedTry();
    await client.query(
      `UPDATE conversation_turn_queue SET turn_nonce = NULL,
         turn_ciphertext = NULL, input_kept_until = NULL
       WHERE turn_id = $1`,
      [gone.turnId],
    );
    expect(await retries().unaskedRequestOf(gone.turnId)).toBeNull();
  });

  test("its next try takes the judgment off it, its answer still open, and holds the posts it held; a second pass's try again is a duplicate", async () => {
    const { at, judgmentId, turnId } = await refusedTry();
    const again = issue(at, judgmentId, {
      sources: [],
      retryOf: turnId,
    });

    expect((await again.issued).outcome).toBe("issued");
    expect(await judgmentOf(judgmentId)).toEqual({
      turn_id: again.turnId,
      answer: null,
    });
    expect(await sourcesOf(again.turnId)).toEqual(await sourcesOf(turnId));
    const second = issue(at, judgmentId, { sources: [], retryOf: turnId });
    expect((await second.issued).outcome).toBe("duplicate");
    expect(await judgmentOf(judgmentId)).toEqual({
      turn_id: again.turnId,
      answer: null,
    });
  });

  test("a try not refused its place, or one a stop ended, is followed by none", async () => {
    const budget = await refusedTry({ refusal: "budget" });
    const afterBudget = issue(budget.at, budget.judgmentId, {
      retryOf: budget.turnId,
    });
    expect((await afterBudget.issued).outcome).toBe("duplicate");
    expect((await judgmentOf(budget.judgmentId))?.turn_id).toBe(budget.turnId);

    await fresh();
    const stopped = await refusedTry({ reason: "emergency_stopped" });
    const afterStop = issue(stopped.at, stopped.judgmentId, {
      retryOf: stopped.turnId,
    });
    expect((await afterStop.issued).outcome).toBe("duplicate");
    expect((await judgmentOf(stopped.judgmentId))?.turn_id).toBe(
      stopped.turnId,
    );
  });

  /** M1 judging a reply of the topic's thread now: its call holds the place. */
  async function judgingOn(at: Place) {
    const inputId = randomUUID();
    await client.query(
      `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
        seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
        requester_id, body, buffer_expires_at)
       VALUES ($1, $2, $3, $4, 1, $5, $6, '100.000003', 'slack_user',
        'U0POSTER', 'and another thing', now() + interval '10 minutes')`,
      [inputId, WORKSPACE, AGENT, at.topicId, TEAM, CHANNEL],
    );
    const id = randomUUID();
    await client.query(
      `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
        conversation_id, grade, slack_team_id, slack_channel_id, refs,
        prompt_version, input_id, claimed_at, rule_decision, rule_reason)
       VALUES ($1, $2, $3, $4, 'm1_engaged', $5, $6, ARRAY['100.000003'], 3,
        $7, now(), 'none', 'stray_reply')`,
      [id, WORKSPACE, AGENT, at.conversationId, TEAM, CHANNEL, inputId],
    );
    return id;
  }

  /** A `grade` turn refused its place while M1 judged a reply of its thread. */
  async function answeredAfterJudgment(
    grade: "m1_engaged" | "buffer_m1",
    priorityClass: "engaged" | "overheard",
  ) {
    const { at, judgmentId, turnId } = await refusedTry({
      grade,
      priorityClass,
    });
    const judging = await judgingOn(at);
    const request = await retries().unaskedRequestOf(turnId);
    if (request === null) throw new Error("no next try to write");
    const again = issue(at, judgmentId, { sources: [], retryOf: turnId });
    expect((await again.issued).outcome).toBe("issued");
    // Queued as the api queues a try again of it: its class, the next
    // attempt, an input id of its own.
    const queue = createPostgresConversationTurnQueue(db, secret);
    const now = new Date();
    const queued = await queue.enqueue(
      {
        turn_id: again.turnId,
        scope: {
          workspace_id: WORKSPACE,
          agent_id: AGENT,
          conversation_id: at.conversationId,
          topic_id: at.topicId,
        },
        model: MODEL,
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: {
            kind: "egress_token",
            token: `wec_${randomUUID()}`,
          },
        },
        call: { max_tokens: 256 },
        input: { id: randomUUID(), text: request.text },
        fresh_input: { id: randomUUID(), text: request.text },
      },
      {
        inputId: conversationInputIdSchema.parse(randomUUID()),
        attempt: request.attempt + 1,
        priorityClass: request.priorityClass,
        requester: { kind: "agent", id: AGENT },
        takeBy: new Date(now.getTime() + PERSON_TURN_TAKE_MS),
        now,
      },
    );
    expect(queued).toBe("queued");
    const lease = () =>
      queue.lease({
        runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
        now: new Date(),
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });

    expect(await lease()).toBeNull();
    await client.query(
      `UPDATE conversation_judgments SET outcome = 'judged',
           decision = 'quiet', reason = 'human_conversation', judged_at = now()
         WHERE id = $1`,
      [judging],
    );
    const handed = await lease();
    expect({
      turnId: handed?.turn_id,
      text: handed?.input.text,
    }).toEqual({
      turnId: again.turnId,
      text: "can someone check the deploy?",
    });
    const { rows } = await client.query<{
      priority_class: string;
      attempt: number;
    }>(
      "SELECT priority_class, attempt FROM conversation_turn_queue WHERE turn_id = $1",
      [again.turnId],
    );
    expect(rows).toEqual([{ priority_class: priorityClass, attempt: 2 }]);
    expect(await judgmentOf(judgmentId)).toEqual({
      turn_id: again.turnId,
      answer: null,
    });
  }

  test("a m1_engaged turn refused its place while M1 judged a reply of its thread is answered after that judgment: its next try queued in engaged, waiting while the judgment holds the place, handed out once it is over", () =>
    answeredAfterJudgment("m1_engaged", "engaged"));

  test("a buffer_m1 turn refused its place while M1 judged a reply of its thread is answered after that judgment: its next try queued in overheard, waiting while the judgment holds the place, handed out once it is over", () =>
    answeredAfterJudgment("buffer_m1", "overheard"));
});
