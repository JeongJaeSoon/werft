import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  clientMessageIdSchema,
  conversationCallKeySchema,
  parseUserId,
  type TaskProposalId,
} from "@werft-ai/contracts";
import { type M1Judge, runReplyJudgments } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresM1JudgmentStore } from "../surface/m1-judgments.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresConversationInputStore } from "./conversation-inputs.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { holdBufferedInput, purgeJudgmentBuffer } from "./judgment-buffer.ts";
import { takeSlackTurnInput } from "./slack-turn-inputs.ts";
import { createPostgresTaskProposalStore } from "./task-proposals.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let agentId: string;
let conversationId: ConversationId;

const TEAM = "T0REPLIES";
const CHANNEL = "C0REPLIES";
const RELEASE = "rel-replies";
const SEC = 1_000;
const MIN = 60 * SEC;
const DAY = 24 * 60 * MIN;
const BODY = "the reply text itself";

/** A Slack ts of a post made at `ms`. */
const slackTs = (ms: number) =>
  `${Math.floor(ms / SEC)}.${String((ms % SEC) * 1_000).padStart(6, "0")}`;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows these paths read; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  agentId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws-replies', 'ws')",
    [workspaceId],
  );
  await client.query(
    withAdminTeam(`INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status,
      conversation_rollout, active_release_id, activation_revision)
     VALUES ($1, $2, $3, 'replier', 'replier', 'active', 'shadow', $4, 1)`),
    [agentId, workspaceId, randomUUID(), RELEASE],
  );
  await client.query(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       repository_id, runtime_config_snapshot, effective_tools, policy_pins,
       ${RELEASE_SPEC_SQL_COLUMNS})
     VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
    [RELEASE, agentId, randomUUID(), "a".repeat(64)],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
      '{}', 'full', 'ready')`,
    [randomUUID(), workspaceId, agentId, randomUUID(), CHANNEL],
  );
  conversationId = (
    await createPostgresConversationStore(db).findOrCreateConversation({
      kind: "channel",
      workspaceId,
      agentId,
      teamId: TEAM,
      channelId: CHANNEL,
    })
  ).id;
});

afterEach(async () => {
  await client.close();
});

let threadSeq = 0;

/** A thread's topic of the channel. */
async function thread(): Promise<ConversationTopicId> {
  const threadTs = slackTs(Date.now() - DAY + ++threadSeq * SEC);
  return (
    await createPostgresConversationStore(db).findOrCreateThreadTopic(
      conversationId,
      { teamId: TEAM, channelId: CHANNEL, threadTs },
    )
  ).id as ConversationTopicId;
}

/** A proposal the agent's own turn opened in the thread, now. */
async function propose(
  topicId: ConversationTopicId,
  openForMs = DAY,
): Promise<TaskProposalId> {
  const turnId = randomUUID() as ConversationTurnId;
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id,
       conversation_id, topic_id, origin, state, requester_kind, requester_id)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'agent', $6)`,
    [turnId, workspaceId, agentId, conversationId, topicId, agentId],
  );
  const proposalId = randomUUID() as TaskProposalId;
  const opened = await createPostgresTaskProposalStore(db).openAtomic({
    proposalId,
    workspaceId,
    agentId,
    conversationId,
    topicId,
    turnId,
    sourceTs: slackTs(Date.now() - MIN),
    draft: {
      goal: "fix the flaky test",
      doneWhen: "CI green",
      repository: null,
    },
    openForMs,
    skip: () => null,
  });
  if (opened.outcome !== "opened") throw new Error(opened.outcome);
  return proposalId;
}

/** A person's unmentioned post held in the thread: a reply's when `judged`. */
async function held(
  topicId: ConversationTopicId,
  ts: string,
  judged = false,
): Promise<void> {
  const hold = await db.transaction((tx) =>
    holdBufferedInput(
      tx,
      { workspaceId, agentId, teamId: TEAM },
      {
        topicId,
        channelId: CHANNEL,
        ts,
        buffered: { body: BODY, slackUserId: "U0PERSON" },
        ...(judged ? { judgment: "m1_engaged" as const } : {}),
      },
    ),
  );
  expect(hold.outcome).toBe("held");
}

/** A mention in the thread its session's turn took, from `kind`. */
async function mentioned(
  topicId: ConversationTopicId,
  ts: string,
  kind: "user" | "slack_bot",
): Promise<void> {
  const session = await newPartitionedSession(db, `mention-${kind}`);
  await client.query(
    "UPDATE sessions SET status = 'idle', workspace_id = $2 WHERE id = $1",
    [session.sessionId, workspaceId],
  );
  await client.query(
    "UPDATE turns SET requester_kind = $2, requester_id = $3 WHERE session_id = $1",
    [session.sessionId, kind, kind === "user" ? randomUUID() : "B0OTHERBOT"],
  );
  await db.transaction((tx) =>
    takeSlackTurnInput(
      tx,
      { workspaceId, agentId, teamId: TEAM },
      {
        topicId,
        channelId: CHANNEL,
        ts,
        turn: { sessionId: session.sessionId, sequence: 1 },
        engagement: "bound",
      },
    ),
  );
}

type Answered = {
  state: string;
  first_reply_at: string | null;
  replies_recorded: boolean;
};

async function answered(id: TaskProposalId): Promise<Answered> {
  const { rows } = await client.query<{
    state: string;
    first_reply_at: Date | null;
    replies_recorded: boolean;
  }>(
    "SELECT state, first_reply_at, replies_recorded FROM task_proposals WHERE id = $1",
    [id],
  );
  const [row] = rows;
  if (row === undefined) throw new Error(`no proposal ${id}`);
  return {
    state: row.state,
    first_reply_at: row.first_reply_at?.toISOString() ?? null,
    replies_recorded: row.replies_recorded,
  };
}

/** Moves the proposal to its expiry and lets the pass close it. */
async function expire(id: TaskProposalId): Promise<void> {
  await client.query(
    "UPDATE task_proposals SET expires_at = now() WHERE id = $1",
    [id],
  );
  const { expired } = await createPostgresTaskProposalStore(db).expireDue({
    limit: 10,
    dryRun: false,
  });
  expect(expired.map((each) => each.proposalId)).toContain(id);
}

const quiet: Pick<M1Judge, "judge"> = {
  judge: async (subject) => ({
    record: {
      verdict: {
        outcome: "judged",
        decision: "quiet",
        reason: "human_conversation",
      },
      refs: subject.posts.map((each) => each.ts),
      sources: { keys: [], overflow: false },
      releaseId: null,
      callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
      attempts: 1,
      summary: null,
      target: null,
    },
    left: [],
    modelCalled: true,
  }),
};

describe("a person's post in a proposal's thread", () => {
  test("an unmentioned reply judged quiet is the proposal's answer still once its buffered row is gone", async () => {
    const topicId = await thread();
    const id = await propose(topicId);
    const replyMs = Date.now() + 2 * SEC;
    const ts = slackTs(replyMs);
    await held(topicId, ts, true);

    const run = await runReplyJudgments({
      store: createPostgresM1JudgmentStore(db),
      judge: quiet,
      speaker: {
        speak: async () => {
          throw new Error("a quiet reply is not spoken to");
        },
      },
      logger: { warn: () => {}, info: () => {} },
      deadline: Number.POSITIVE_INFINITY,
    });
    expect(run).toEqual({ judged: 1, dropped: 0, voided: 0 });
    await purgeJudgmentBuffer(db, {
      limit: 100,
      dryRun: false,
      now: new Date(Date.now() + 11 * MIN),
    });
    const buffered = await client.query(
      "SELECT 1 FROM conversation_inputs WHERE slack_ts = $1",
      [ts],
    );
    expect(buffered.rows).toEqual([]);
    const judgments = await client.query(
      "SELECT grade, decision FROM conversation_judgments",
    );
    expect(judgments.rows).toEqual([
      { grade: "m1_engaged", decision: "quiet" },
    ]);

    await expire(id);
    expect(await answered(id)).toEqual({
      state: "expired",
      first_reply_at: new Date(replyMs).toISOString(),
      replies_recorded: true,
    });
  });

  test("a person's mention, asking or only read, is an answer; another bot's mention is none", async () => {
    const byPerson = await thread();
    const byBot = await thread();
    const personsProposal = await propose(byPerson);
    const botsProposal = await propose(byBot);
    const personMs = Date.now() + 2 * SEC;
    await mentioned(byPerson, slackTs(personMs), "user");
    await mentioned(byBot, slackTs(Date.now() + 3 * SEC), "slack_bot");

    await expire(personsProposal);
    await expire(botsProposal);
    expect(await answered(personsProposal)).toEqual({
      state: "expired",
      first_reply_at: new Date(personMs).toISOString(),
      replies_recorded: true,
    });
    expect(await answered(botsProposal)).toEqual({
      state: "expired",
      first_reply_at: null,
      replies_recorded: true,
    });
  });

  test("a person's web post in the thread is an answer, taken when it is written", async () => {
    const topicId = await thread();
    const id = await propose(topicId);
    const userId = parseUserId(randomUUID());
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
      [userId, `${userId}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [workspaceId, userId],
    );
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, 'U0PERSON', 'slack_oidc', now())",
      [randomUUID(), workspaceId, userId, TEAM],
    );
    const before = Date.now();
    const taken = await createPostgresConversationInputStore(db).takeWebInput({
      workspaceId,
      agentId,
      requesterUserId: userId,
      conversationId,
      topicId,
      clientMessageId: clientMessageIdSchema.parse(`msg-${randomUUID()}`),
      body: BODY,
    });
    expect(taken.outcome).toBe("taken");
    const after = Date.now();

    const { first_reply_at } = await answered(id);
    const at =
      first_reply_at === null ? Number.NaN : Date.parse(first_reply_at);
    expect(at).toBeGreaterThanOrEqual(before - SEC);
    expect(at).toBeLessThanOrEqual(after + SEC);
  });

  test("only the first post between its opening and its expiry counts, and of its own thread alone", async () => {
    const outside = await thread();
    const answeredThread = await thread();
    const elsewhere = await thread();
    const unanswered = await propose(outside, MIN);
    const id = await propose(answeredThread, MIN);
    const now = Date.now();
    // Before the proposal, and past its expiry: neither is an answer.
    await held(outside, slackTs(now - 5 * SEC));
    await held(outside, slackTs(now + 2 * MIN));
    // A thread with no proposal.
    await held(elsewhere, slackTs(now + 1 * SEC));
    await held(answeredThread, slackTs(now + 2 * SEC));
    await held(answeredThread, slackTs(now + 3 * SEC), true);

    expect(await answered(unanswered)).toEqual({
      state: "open",
      first_reply_at: null,
      replies_recorded: true,
    });
    expect(await answered(id)).toEqual({
      state: "open",
      first_reply_at: new Date(now + 2 * SEC).toISOString(),
      replies_recorded: true,
    });
  });

  test("a proposal an older release opened records no reply and stays plainly expired", async () => {
    const topicId = await thread();
    const id = randomUUID() as TaskProposalId;
    // As a release before the column writes it: replies_recorded unnamed.
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
         topic_id, turn_id, source_ts, draft, state, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb, 'open',
         now() + interval '1 day')`,
      [
        id,
        workspaceId,
        agentId,
        conversationId,
        topicId,
        randomUUID(),
        slackTs(Date.now() - MIN),
      ],
    );
    await held(topicId, slackTs(Date.now() + 2 * SEC), true);

    await expire(id);
    expect(await answered(id)).toEqual({
      state: "expired",
      first_reply_at: null,
      replies_recorded: false,
    });
  });

  test("a reply leaves its time alone on the proposal: no text, no poster, no ts", async () => {
    const topicId = await thread();
    const id = await propose(topicId);
    const replyMs = Date.now() + 2 * SEC;
    await held(topicId, slackTs(replyMs), true);

    const columns = await client.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'task_proposals' ORDER BY ordinal_position",
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual([
      "id",
      "workspace_id",
      "agent_id",
      "conversation_id",
      "topic_id",
      "turn_id",
      "source_ts",
      "draft",
      "state",
      "opened_at",
      "expires_at",
      "started_by_user_id",
      "started_at",
      "started_session_id",
      "ended_at",
      "sources_overflow",
      "withdrawn_reason",
      // A reply that started it, and only that: a reply that did not leaves
      // it empty.
      "start_reply_ts",
      "first_reply_at",
      "replies_recorded",
      // A look-around proposal's own, never a reply's.
      "source_kind",
      "routine_run_id",
      "target_key",
      // Its place among its turn's proposals.
      "seq",
      "importance",
      "start_post_ts",
      "start_post_claimed_at",
      "target_state",
      "target_checked_at",
      "pressed_at",
      // A digest of what others changed on GitHub, never a reply.
      "undated_changes",
    ]);
    const { rows } = await client.query<{ row: string }>(
      "SELECT row_to_json(p)::text AS row FROM task_proposals p WHERE id = $1",
      [id],
    );
    const stored = rows[0]?.row ?? "";
    expect(stored).not.toContain(BODY);
    expect(stored).not.toContain("U0PERSON");
    expect(stored).not.toContain(slackTs(replyMs));
    expect(await answered(id)).toEqual({
      state: "open",
      first_reply_at: new Date(replyMs).toISOString(),
      replies_recorded: true,
    });
  });
});
