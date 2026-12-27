import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  TASK_PROPOSAL_OPEN_FOR_MS,
  type TaskProposalId,
  type UserId,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresTaskProposalStore,
  openIntroductionProposals,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { seedCardRelease } from "../testing/notice-locale-cases.ts";
import { channelIntroductionDedupeKey } from "./channel-introduction-turns.ts";
import {
  createPostgresConversationProposals,
  taskProposalDedupeKey,
} from "./conversation-proposals.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";
import { createPostgresSlackSourceMarkStore } from "./slack-source-marks.ts";
import {
  createPostgresTaskProposalMessages,
  TASK_PROPOSAL_NOT_POSTED,
} from "./task-proposal-messages.ts";

// An agent's own turn's "propose_task" decision opens its proposal and posts
// it with the [Start] in the topic's thread, together, once; or leaves on the
// turn why nothing was said.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const SLACK_APP = crypto.randomUUID();
const CONVERSATION = crypto.randomUUID();
const TEAM = "T0ACME";
const ROOM = "C0ROOM1";
const DRAFT = {
  goal: "find why the nightly build fails",
  doneWhen: "the cause is written up in the thread",
  repository: null,
  changes: false,
};
const WORDS = "The nightly build keeps failing. I can look into it.";

const rollout = (value: "off" | "shadow" | "on") =>
  client.query("UPDATE agents SET conversation_rollout = $1 WHERE id = $2", [
    value,
    AGENT,
  ]);

/** The agent's live binding of `channelId`, hearing as `listen` says. */
const bind = (channelId: string, listen: "free" | "mention" | "off") =>
  client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode, listen,
       ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', $6, '{}',
       'full', 'ready')`,
    [crypto.randomUUID(), WORKSPACE, AGENT, INSTALL, channelId, listen],
  );

const listen = (value: "free" | "mention" | "off") =>
  client.query(
    "UPDATE surface_bindings SET listen = $1 WHERE agent_id = $2 AND external_surface_id = $3",
    [value, AGENT, ROOM],
  );

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', $3)",
    [INSTALL, WORKSPACE, TEAM],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', 'A0APP', 'client', $3)",
    [SLACK_APP, WORKSPACE, AGENT],
  );
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'notes', 'Notes Agent', $3)",
    ),
    [AGENT, WORKSPACE, crypto.randomUUID()],
  );
  await rollout("on");
  await client.query(
    "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
    [CONVERSATION, WORKSPACE, AGENT, TEAM, ROOM],
  );
  // A proposal is posted only where the channel hears every message.
  await bind(ROOM, "free");
  await bind("U0PERSON", "free");
}, 60_000);

afterAll(() => client.close());

let count = 0;
// Posted long ago: before any proposal of these tests expired.
const oldTs = () => {
  count += 1;
  return `1700000000.${String(count).padStart(6, "0")}`;
};
// Posted now: after a proposal the test moved into the past.
const newTs = () => {
  count += 1;
  return `${Math.floor(Date.now() / 1000)}.${String(count).padStart(6, "0")}`;
};

/** A topic of the conversation in `threadTs`; none placed for null. */
async function topicOf(threadTs: string | null, channelId = ROOM) {
  const topic = crypto.randomUUID();
  await client.query(
    "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)",
    threadTs === null
      ? [topic, WORKSPACE, AGENT, CONVERSATION, null, null, null]
      : [topic, WORKSPACE, AGENT, CONVERSATION, TEAM, channelId, threadTs],
  );
  return topic;
}

/**
 * The agent's own turn in `topic`, ended as given, made of the post
 * `sourceTs` its judgment named; with `evidence`, what it read beside it.
 */
async function turnOf(input: {
  topic: string;
  sourceTs: string | null;
  state?: "decided" | "no_decision" | "voided_by_delete";
  decision?: "propose_task" | "reply" | "no_reply";
  evidence?: string[];
}): Promise<ConversationTurnId> {
  const turn = crypto.randomUUID() as ConversationTurnId;
  const state = input.state ?? "decided";
  const decision =
    state === "decided" ? (input.decision ?? "propose_task") : null;
  const proposes = decision === "propose_task";
  const read = [input.sourceTs, ...(input.evidence ?? [])].filter(
    (ts) => ts !== null,
  );
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, task_draft, sources, slack_installation_id, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', $6, 'agent', $13, $7, $8, $9, $10::jsonb, $11::jsonb, $12, now())`,
    [
      turn,
      WORKSPACE,
      AGENT,
      CONVERSATION,
      input.topic,
      state,
      decision,
      decision === null ? null : "three reports of the same failure",
      proposes || decision === "reply" ? WORDS : null,
      proposes ? JSON.stringify(DRAFT) : null,
      JSON.stringify({
        direct: read.map((ts) => ({ team_id: TEAM, channel_id: ROOM, ts })),
        inherited: [],
      }),
      INSTALL,
      // Its requester is the agent itself.
      AGENT,
    ],
  );
  if (input.sourceTs !== null) {
    await client.query(
      `INSERT INTO conversation_judgments (id, workspace_id, agent_id, conversation_id, grade, slack_team_id, slack_channel_id, refs, prompt_version, outcome, decision, reason, target_ts, turn_id, judged_at)
       VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, ARRAY[$7], 1, 'judged', 'speak', 'needs_agent', $7, $8, now())`,
      [
        crypto.randomUUID(),
        WORKSPACE,
        AGENT,
        CONVERSATION,
        TEAM,
        ROOM,
        input.sourceTs,
        turn,
      ],
    );
  }
  return turn;
}

const proposals = (openForMs = TASK_PROPOSAL_OPEN_FOR_MS) =>
  createPostgresConversationProposals(db, { openForMs: async () => openForMs });

const effectOf = async (turnId: string) =>
  (
    await client.query<{
      decision: string | null;
      task_effect: string | null;
      task_draft: unknown;
    }>(
      "SELECT decision, task_effect, task_draft FROM conversation_turns WHERE id = $1",
      [turnId],
    )
  ).rows[0];

const proposalsOf = async (topic: string) =>
  (
    await client.query<{
      id: string;
      turn_id: string;
      state: string;
      source_ts: string;
      draft: unknown;
    }>(
      "SELECT id, turn_id, state, source_ts, draft FROM task_proposals WHERE topic_id = $1 ORDER BY opened_at, id",
      [topic],
    )
  ).rows;

const rowsOfTurn = async (turnId: string) =>
  (
    await client.query<{
      kind: string;
      channel_id: string;
      thread_ts: string;
      session_id: string | null;
      session_link_id: string | null;
      body: { text: string; proposal_id?: string; locale?: string };
      dedupe_key: string;
      sources: unknown;
    }>("SELECT * FROM slack_outbox WHERE conversation_turn_id = $1", [turnId])
  ).rows;

describe("an agent's own turn's propose_task decision", () => {
  test("opens its proposal and enqueues its post with that proposal's id, together and once, in the topic's thread", async () => {
    const threadTs = oldTs();
    const sourceTs = oldTs();
    const topic = await topicOf(threadTs);
    const turnId = await turnOf({ topic, sourceTs });

    expect(await proposals().propose(turnId)).toBe("proposed");
    // Run again (a pass that died after it committed): nothing is added.
    expect(await proposals().propose(turnId)).toBe("none");

    const opened = await proposalsOf(topic);
    expect(opened).toEqual([
      {
        id: expect.any(String),
        turn_id: turnId,
        state: "open",
        source_ts: sourceTs,
        draft: DRAFT,
      },
    ]);
    const rows = await rowsOfTurn(turnId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "task_proposal",
      channel_id: ROOM,
      thread_ts: threadTs,
      session_id: null,
      session_link_id: null,
      dedupe_key: taskProposalDedupeKey(turnId),
      body: {
        text: WORDS,
        proposal_id: opened[0]?.id,
        // Its task goes on in this thread.
        starts: { changes: false, new_thread: false },
      },
    });
    expect(await effectOf(turnId)).toMatchObject({
      decision: "propose_task",
      task_effect: "proposed",
    });
  });

  test.each([
    ["결제 시험이 자주 실패해서 원인을 찾아보면 어떨까요?", null, "ko"],
    ["決済のテストの原因を調べてもよいですか。", null, "ja"],
    ["The checkout test is flaky. Shall I look into it?", null, "en"],
    // The language its release fixed goes before its words'.
    ["The checkout test is flaky. Shall I look into it?", "ko", "ko"],
  ] as const)(
    "the card of %j, its agent fixed to %s, is in %s",
    async (words, card, locale) => {
      const topic = await topicOf(oldTs());
      const turnId = await turnOf({ topic, sourceTs: oldTs() });
      const releaseId = `rel-${crypto.randomUUID()}`;
      await seedCardRelease(client, { releaseId, agentId: AGENT, card });
      await client.query(
        "UPDATE conversation_turns SET answer_text = $1, release_id = $2 WHERE id = $3",
        [words, releaseId, turnId],
      );
      expect(await proposals().propose(turnId)).toBe("proposed");
      expect((await rowsOfTurn(turnId))[0]?.body.locale).toBe(locale);
    },
  );

  test("a proposal stays open as long as the installation says when it opens", async () => {
    const topic = await topicOf(oldTs());
    const turnId = await turnOf({ topic, sourceTs: oldTs() });
    expect(await proposals(90 * 60 * 1000).propose(turnId)).toBe("proposed");
    const [row] = (
      await client.query<{ open_ms: string }>(
        "SELECT (extract(epoch FROM expires_at - opened_at) * 1000)::bigint AS open_ms FROM task_proposals WHERE turn_id = $1",
        [turnId],
      )
    ).rows;
    expect(Number(row?.open_ms)).toBe(90 * 60 * 1000);
  });

  test("the messages the turn read, the ones its proposal rests on among them, are the proposal's sources and its post's: places alone", async () => {
    const sourceTs = oldTs();
    const evidence = [oldTs(), oldTs()];
    const topic = await topicOf(oldTs());
    const turnId = await turnOf({ topic, sourceTs, evidence });
    expect(await proposals().propose(turnId)).toBe("proposed");

    const [proposal] = await proposalsOf(topic);
    const refs = (
      await client.query(
        "SELECT * FROM task_proposal_sources WHERE proposal_id = $1 ORDER BY ts",
        [proposal?.id],
      )
    ).rows;
    // Every column there is: no text of any message beside its place.
    expect(refs).toEqual(
      [sourceTs, ...evidence].sort().map((ts) => ({
        proposal_id: proposal?.id,
        workspace_id: WORKSPACE,
        team_id: TEAM,
        channel_id: ROOM,
        ts,
      })),
    );
    // The post is held to the same messages: a delete of one voids its send.
    expect((await rowsOfTurn(turnId))[0]?.sources).toEqual({
      direct: [sourceTs, ...evidence].map((ts) => ({
        team_id: TEAM,
        channel_id: ROOM,
        ts,
      })),
      inherited: [],
    });
  });

  test("a thread with an open proposal gets no second one: open_proposal on the turn, no row and no post", async () => {
    const topic = await topicOf(oldTs());
    const first = await turnOf({ topic, sourceTs: oldTs() });
    expect(await proposals().propose(first)).toBe("proposed");

    const second = await turnOf({ topic, sourceTs: newTs() });
    expect(await proposals().propose(second)).toBe("open_proposal");
    expect(await proposals().propose(second)).toBe("none");
    expect((await proposalsOf(topic)).map((row) => row.turn_id)).toEqual([
      first,
    ]);
    expect(await rowsOfTurn(second)).toEqual([]);
    expect(await effectOf(second)).toMatchObject({
      decision: "propose_task",
      task_effect: "open_proposal",
      task_draft: DRAFT,
    });
  });

  test("after an expired proposal only a message posted since is proposed on: expired_without_new_signal for an older one", async () => {
    const topic = await topicOf(oldTs());
    const first = await turnOf({ topic, sourceTs: oldTs() });
    expect(await proposals().propose(first)).toBe("proposed");
    await client.query(
      "UPDATE task_proposals SET opened_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE turn_id = $1",
      [first],
    );

    const stale = await turnOf({ topic, sourceTs: oldTs() });
    expect(await proposals().propose(stale)).toBe("expired_without_new_signal");
    expect(await rowsOfTurn(stale)).toEqual([]);
    expect((await effectOf(stale))?.task_effect).toBe(
      "expired_without_new_signal",
    );

    const fresh = await turnOf({ topic, sourceTs: newTs() });
    expect(await proposals().propose(fresh)).toBe("proposed");
    expect((await proposalsOf(topic)).map((row) => row.turn_id)).toEqual([
      first,
      fresh,
    ]);
    expect(await rowsOfTurn(fresh)).toHaveLength(1);
  });

  test("while the agent's rollout is not on the decision is all that is kept: rollout_not_on, no proposal and no post, then or later", async () => {
    for (const lowered of ["shadow", "off"] as const) {
      const topic = await topicOf(oldTs());
      const turnId = await turnOf({ topic, sourceTs: oldTs() });
      await rollout(lowered);
      try {
        expect(await proposals().propose(turnId)).toBe("rollout_not_on");
      } finally {
        await rollout("on");
      }
      // On again: the effect was written, so nothing is said after all.
      expect(await proposals().propose(turnId)).toBe("none");
      expect(await proposalsOf(topic)).toEqual([]);
      expect(await rowsOfTurn(turnId)).toEqual([]);
      expect(await effectOf(turnId)).toEqual({
        decision: "propose_task",
        task_effect: "rollout_not_on",
        task_draft: DRAFT,
      });
    }
  });

  test("a channel turned to mentions alone since the turn was taken gets no proposal and no post", async () => {
    for (const lowered of ["mention", "off"] as const) {
      const topic = await topicOf(oldTs());
      const turnId = await turnOf({ topic, sourceTs: oldTs() });
      await listen(lowered);
      try {
        expect(await proposals().propose(turnId)).toBe("channel_mention_only");
      } finally {
        await listen("free");
      }
      // Every message heard again: the effect was written, nothing is said.
      expect(await proposals().propose(turnId)).toBe("none");
      expect(await proposalsOf(topic)).toEqual([]);
      expect(await rowsOfTurn(turnId)).toEqual([]);
      expect(await effectOf(turnId)).toEqual({
        decision: "propose_task",
        task_effect: "channel_mention_only",
        task_draft: DRAFT,
      });
    }
  });

  test("a muted thread gets no proposal and no post", async () => {
    const topic = await topicOf(oldTs());
    const turnId = await turnOf({ topic, sourceTs: oldTs() });
    await client.query(
      "UPDATE conversation_topics SET muted_at = now() WHERE id = $1",
      [topic],
    );
    expect(await proposals().propose(turnId)).toBe("muted");
    expect(await proposalsOf(topic)).toEqual([]);
    expect(await rowsOfTurn(turnId)).toEqual([]);
    expect((await effectOf(turnId))?.task_effect).toBe("muted");
  });

  test("an agent turned to not speak first since the turn was taken gets no proposal and no post", async () => {
    const topic = await topicOf(oldTs());
    const turnId = await turnOf({ topic, sourceTs: oldTs() });
    await client.query(
      "UPDATE agents SET proactive_enabled = false WHERE id = $1",
      [AGENT],
    );
    try {
      expect(await proposals().propose(turnId)).toBe("channel_mention_only");
    } finally {
      await client.query(
        "UPDATE agents SET proactive_enabled = true WHERE id = $1",
        [AGENT],
      );
    }
    expect(await proposalsOf(topic)).toEqual([]);
    expect(await rowsOfTurn(turnId)).toEqual([]);
  });

  test("a channel with no live binding of the agent's gets no proposal and no post", async () => {
    await client.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE agent_id = $1 AND external_surface_id = $2",
      [AGENT, ROOM],
    );
    try {
      const topic = await topicOf(oldTs());
      const turnId = await turnOf({ topic, sourceTs: oldTs() });
      expect(await proposals().propose(turnId)).toBe("channel_mention_only");
      expect(await proposalsOf(topic)).toEqual([]);
      expect(await rowsOfTurn(turnId)).toEqual([]);
    } finally {
      await client.query(
        "UPDATE surface_bindings SET status = 'ready', revoked_at = NULL WHERE agent_id = $1 AND external_surface_id = $2",
        [AGENT, ROOM],
      );
    }
  });

  test("a topic with no Slack thread, or a turn no judgment named a post for, proposes nothing: no_thread", async () => {
    const unplaced = await topicOf(null);
    const placed = await topicOf(oldTs());
    for (const turnId of [
      await turnOf({ topic: unplaced, sourceTs: oldTs() }),
      await turnOf({ topic: placed, sourceTs: null }),
    ]) {
      expect(await proposals().propose(turnId)).toBe("no_thread");
      expect(await rowsOfTurn(turnId)).toEqual([]);
      expect((await effectOf(turnId))?.task_effect).toBe("no_thread");
    }
    expect(await proposalsOf(unplaced)).toEqual([]);
    expect(await proposalsOf(placed)).toEqual([]);
  });

  test("a turn a follow-up woke proposes from the post the follow-up rests on", async () => {
    const threadTs = oldTs();
    const sourceTs = oldTs();
    const topic = await topicOf(threadTs);
    const turnId = await turnOf({ topic, sourceTs: null });
    // As the wake leaves it while its turn runs: pending, naming the turn.
    await client.query(
      `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
         conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
         source_ts, created_at, due_at, state, note, woken_turn_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'slack_user', 'U0ASKER', $7,
         now() - interval '2 hours', now() - interval '1 minute', 'pending',
         'look at the build', $8)`,
      [
        crypto.randomUUID(),
        WORKSPACE,
        AGENT,
        CONVERSATION,
        topic,
        crypto.randomUUID(),
        sourceTs,
        turnId,
      ],
    );
    expect(await proposals().propose(turnId)).toBe("proposed");
    expect(await proposalsOf(topic)).toEqual([
      {
        id: expect.any(String),
        turn_id: turnId,
        state: "open",
        source_ts: sourceTs,
        draft: DRAFT,
      },
    ]);
    expect(await rowsOfTurn(turnId)).toMatchObject([
      { kind: "task_proposal", channel_id: ROOM, thread_ts: threadTs },
    ]);
  });

  test("any other decision, none, or one a delete voided proposes nothing and writes no effect", async () => {
    const topic = await topicOf(oldTs());
    for (const turn of [
      { decision: "reply" as const },
      { decision: "no_reply" as const },
      { state: "no_decision" as const },
      { state: "voided_by_delete" as const },
    ]) {
      const turnId = await turnOf({ topic, sourceTs: oldTs(), ...turn });
      expect(await proposals().propose(turnId)).toBe("none");
      expect(await rowsOfTurn(turnId)).toEqual([]);
      expect((await effectOf(turnId))?.task_effect).toBeNull();
    }
    expect(await proposalsOf(topic)).toEqual([]);
  });

  test("a delete of a message the proposal rests on withdraws it while it is open, and of an unrelated message leaves it open", async () => {
    const sourceTs = oldTs();
    const evidence = oldTs();
    const topic = await topicOf(oldTs());
    const turnId = await turnOf({ topic, sourceTs, evidence: [evidence] });
    expect(await proposals().propose(turnId)).toBe("proposed");
    const marks = createPostgresSlackSourceMarkStore(db);
    const deleted = (ts: string) =>
      marks.markDeleted({
        workspaceId: WORKSPACE,
        teamId: TEAM,
        channelId: ROOM,
        ts,
        at: new Date(),
      });

    await deleted(oldTs());
    expect((await proposalsOf(topic)).map((row) => row.state)).toEqual([
      "open",
    ]);
    // Not the post it answers: one it only named as what it rests on.
    await deleted(evidence);
    expect((await proposalsOf(topic)).map((row) => row.state)).toEqual([
      "withdrawn",
    ]);
    // Delivered again, the delete changes nothing more.
    await deleted(evidence);
    expect((await proposalsOf(topic)).map((row) => row.state)).toEqual([
      "withdrawn",
    ]);
  });

  test("a post that cannot be enqueued leaves no proposal behind, and the turn's effect unwritten for the next pass", async () => {
    // A Slack user's id as the channel: the outbox takes no such row.
    const topic = await topicOf(oldTs(), "U0PERSON");
    const turnId = await turnOf({ topic, sourceTs: oldTs() });
    await expect(proposals().propose(turnId)).rejects.toThrow();
    expect(await proposalsOf(topic)).toEqual([]);
    expect(await rowsOfTurn(turnId)).toEqual([]);
    expect((await effectOf(turnId))?.task_effect).toBeNull();
  });
});

describe("an expired proposal's post", () => {
  const messages = () => createPostgresTaskProposalMessages(db);
  const cards = () => {
    const store = createPostgresSlackOutboxStore(db).cards;
    if (store === undefined) throw new Error("no card store");
    return store;
  };

  /** A proposal opened and, unless told, posted in a thread of its own. */
  async function proposed(posted = true) {
    const topic = await topicOf(oldTs());
    const turnId = await turnOf({ topic, sourceTs: oldTs() });
    expect(await proposals().propose(turnId)).toBe("proposed");
    if (posted) {
      await client.query(
        "UPDATE slack_outbox SET status = 'sent', slack_ts = $2 WHERE conversation_turn_id = $1",
        [turnId, oldTs()],
      );
    }
    const [row] = await proposalsOf(topic);
    if (row === undefined) throw new Error("no proposal");
    return { topic, turnId, proposalId: row.id as TaskProposalId };
  }

  const pastExpiry = (proposalId: string) =>
    client.query(
      "UPDATE task_proposals SET opened_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = $1",
      [proposalId],
    );

  /** Expires every open proposal past its time, as the reconciler does. */
  const expireDue = async () =>
    (
      await createPostgresTaskProposalStore(db).expireDue({
        limit: 100,
        dryRun: false,
      })
    ).expired;

  const postOf = async (turnId: string) =>
    (
      await client.query<{
        status: string;
        settle_state: string | null;
        error_code: string | null;
      }>(
        "SELECT status, settle_state, error_code FROM slack_outbox WHERE conversation_turn_id = $1",
        [turnId],
      )
    ).rows[0];

  test("closeExpired marks that proposal's posted message due, and no other's", async () => {
    const expiring = await proposed();
    const other = await proposed();
    await pastExpiry(expiring.proposalId);
    const expired = await expireDue();
    const closing = expired.find((p) => p.proposalId === expiring.proposalId);
    if (closing === undefined) throw new Error("not expired");

    await messages().closeExpired(closing);
    expect(await postOf(expiring.turnId)).toMatchObject({
      status: "sent",
      settle_state: "due",
    });
    expect(await postOf(other.turnId)).toMatchObject({ settle_state: null });
  });

  test("closeExpired of a proposal whose post was never sent throws not_posted, and that post goes nowhere", async () => {
    const waiting = await proposed(false);
    await pastExpiry(waiting.proposalId);
    const closing = (await expireDue()).find(
      (p) => p.proposalId === waiting.proposalId,
    );
    if (closing === undefined) throw new Error("not expired");

    await expect(messages().closeExpired(closing)).rejects.toThrow(
      TASK_PROPOSAL_NOT_POSTED,
    );
    await createPostgresSlackOutboxStore(db).closeUnaddressed();
    expect(await postOf(waiting.turnId)).toEqual({
      status: "failed",
      settle_state: null,
      error_code: "not_addressed",
    });
  });

  test("the card pass marks an expired proposal's posted card due, never an open or started one, and reads its state", async () => {
    const expiring = await proposed();
    const open = await proposed();
    const started = await proposed();
    expect(
      await createPostgresTaskProposalStore(db).startAtomic({
        proposalId: started.proposalId as TaskProposalId,
        agentId: AGENT,
        starter: crypto.randomUUID() as UserId,
      }),
    ).toMatchObject({ outcome: "started" });
    await pastExpiry(expiring.proposalId);
    await pastExpiry(started.proposalId);
    await expireDue();

    await cards().markDue();
    expect(await postOf(expiring.turnId)).toMatchObject({
      settle_state: "due",
    });
    expect(await postOf(open.turnId)).toMatchObject({ settle_state: null });
    expect(await postOf(started.turnId)).toMatchObject({ settle_state: null });

    const claimed = await cards().claim({
      limit: 10,
      leaseMs: 60_000,
      graceMs: 30_000,
    });
    const mine = claimed.filter(
      (claim) => claim.dedupeKey === taskProposalDedupeKey(expiring.turnId),
    );
    expect(mine).toHaveLength(1);
    const [claim] = mine;
    if (claim === undefined) throw new Error("not claimed");
    expect(claim.body).toMatchObject({ text: WORDS });
    expect(await cards().proposal(claim)).toEqual({
      state: "expired",
      sessionId: null,
      starterSlackUserId: null,
    });
  });

  const linkSlack = (userId: string, teamId: string, slackUserId: string) =>
    client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, $5, 'slack_oidc', now())",
      [crypto.randomUUID(), WORKSPACE, userId, teamId, slackUserId],
    );

  /** Started by a new person; its session recorded unless told. */
  async function startedBy(proposalId: string, sessionOpened = true) {
    const starter = crypto.randomUUID() as UserId;
    const store = createPostgresTaskProposalStore(db);
    expect(
      await store.startAtomic({
        proposalId: proposalId as TaskProposalId,
        agentId: AGENT,
        starter,
      }),
    ).toMatchObject({ outcome: "started" });
    const sessionId = crypto.randomUUID();
    if (sessionOpened) {
      await store.recordSession({
        proposalId: proposalId as TaskProposalId,
        agentId: AGENT,
        sessionId: sessionId as never,
      });
    }
    return { starter, sessionId };
  }

  const claimOf = async (turnId: string) => {
    const claimed = await cards().claim({
      limit: 10,
      leaseMs: 60_000,
      graceMs: 30_000,
    });
    const claim = claimed.find(
      (c) =>
        c.dedupeKey === taskProposalDedupeKey(turnId as ConversationTurnId),
    );
    if (claim === undefined) throw new Error("not claimed");
    return claim;
  };

  test("closeStarted marks that started proposal's posted message due, and no other's; the card pass reads its session and its starter's Slack account in the post's team", async () => {
    const starting = await proposed();
    const other = await proposed();
    const { starter, sessionId } = await startedBy(starting.proposalId);
    await linkSlack(starter, "T0ELSEWHERE", "U0ELSEWHERE");
    await linkSlack(starter, TEAM, "U0STARTER");

    await messages().closeStarted({
      proposalId: starting.proposalId,
      turnId: starting.turnId as ConversationTurnId,
      agentId: AGENT,
    });
    expect(await postOf(starting.turnId)).toMatchObject({
      status: "sent",
      settle_state: "due",
    });
    expect(await postOf(other.turnId)).toMatchObject({ settle_state: null });

    expect(await cards().proposal(await claimOf(starting.turnId))).toEqual({
      state: "started",
      sessionId,
      starterSlackUserId: "U0STARTER",
    });
  });

  test("a starter with no Slack account in the post's team is read as none, and a session not opened as none", async () => {
    const starting = await proposed();
    const { starter } = await startedBy(starting.proposalId, false);
    await linkSlack(starter, "T0ELSEWHERE", "U0ELSEWHERE2");

    await messages().closeStarted({
      proposalId: starting.proposalId,
      turnId: starting.turnId as ConversationTurnId,
      agentId: AGENT,
    });
    expect(await cards().proposal(await claimOf(starting.turnId))).toEqual({
      state: "started",
      sessionId: null,
      starterSlackUserId: null,
    });
  });

  test("closeStarted of a proposal whose post was never sent throws not_posted", async () => {
    const waiting = await proposed(false);
    await startedBy(waiting.proposalId);
    await expect(
      messages().closeStarted({
        proposalId: waiting.proposalId,
        turnId: waiting.turnId as ConversationTurnId,
        agentId: AGENT,
      }),
    ).rejects.toThrow(TASK_PROPOSAL_NOT_POSTED);
    expect(await postOf(waiting.turnId)).toMatchObject({ settle_state: null });
  });

  /** An introduction's post of three tasks, sent, in a thread of its own. */
  async function introduced() {
    const topic = await topicOf(oldTs());
    const turnId = await turnOf({ topic, sourceTs: oldTs() });
    const ids = [1, 2, 3].map(() => crypto.randomUUID() as TaskProposalId);
    await openIntroductionProposals(db, {
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId: CONVERSATION as ConversationId,
      topicId: topic as ConversationTopicId,
      turnId,
      team: { teamId: TEAM, channelId: ROOM },
      postTs: oldTs(),
      proposals: ids.map((id) => ({ id, draft: DRAFT })),
      sources: null,
      openForMs: TASK_PROPOSAL_OPEN_FOR_MS,
    });
    await createPostgresSlackOutboxStore(db).enqueue({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      appId: SLACK_APP,
      installationId: INSTALL,
      kind: "channel_introduction",
      channelId: ROOM,
      threadTs: "",
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: { text: WORDS },
      dedupeKey: channelIntroductionDedupeKey(turnId),
      sources: null,
      conversationTurnId: turnId,
    });
    await client.query(
      "UPDATE slack_outbox SET status = 'sent', slack_ts = $2 WHERE conversation_turn_id = $1",
      [turnId, oldTs()],
    );
    return { turnId, ids };
  }

  const introductionOf = async (turnId: string) => {
    const claimed = await cards().claim({
      limit: 50,
      leaseMs: 60_000,
      graceMs: 30_000,
    });
    const claim = claimed.find(
      (c) =>
        c.dedupeKey ===
        channelIntroductionDedupeKey(turnId as ConversationTurnId),
    );
    if (claim === undefined) throw new Error("not claimed");
    return cards().introduction(claim);
  };

  test("an introduction's post is marked due once one of its tasks starts, and its card reads every task in the order offered", async () => {
    const { turnId, ids } = await introduced();
    const other = await introduced();
    const [first, second, third] = ids as [
      TaskProposalId,
      TaskProposalId,
      TaskProposalId,
    ];
    const { starter, sessionId } = await startedBy(second);
    await linkSlack(starter, TEAM, "U0INTRODUCER");
    await messages().closeStarted({
      proposalId: second,
      turnId: turnId as ConversationTurnId,
      agentId: AGENT,
    });
    expect(await postOf(turnId)).toMatchObject({ settle_state: "due" });
    expect(await postOf(other.turnId)).toMatchObject({ settle_state: null });

    const open = { sessionId: null, starterSlackUserId: null };
    expect(await introductionOf(turnId)).toEqual([
      { proposalId: first, state: "open", ...open },
      {
        proposalId: second,
        state: "started",
        sessionId,
        starterSlackUserId: "U0INTRODUCER",
      },
      { proposalId: third, state: "open", ...open },
    ]);
  });

  test("an introduction's post is marked due when its tasks expire, and its card reads them as expired", async () => {
    const { turnId, ids } = await introduced();
    for (const id of ids) await pastExpiry(id);
    const expired = (await expireDue()).filter((p) => p.turnId === turnId);
    expect(expired).toHaveLength(3);
    const [closing] = expired;
    if (closing === undefined) throw new Error("not expired");
    await messages().closeExpired(closing);
    expect(await postOf(turnId)).toMatchObject({ settle_state: "due" });
    expect((await introductionOf(turnId)).map((item) => item.state)).toEqual([
      "expired",
      "expired",
      "expired",
    ]);
  });
});

describe("the tables' propose_task rules", () => {
  const outboxRow = (over: Record<string, unknown>) => {
    const row = {
      kind: "task_proposal",
      thread_ts: oldTs(),
      conversation_turn_id: crypto.randomUUID(),
      session_id: null,
      ...over,
    };
    return client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, conversation_turn_id, session_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '{"text":"x"}'::jsonb, $9, $10, $11)`,
      [
        crypto.randomUUID(),
        WORKSPACE,
        AGENT,
        SLACK_APP,
        INSTALL,
        row.kind,
        ROOM,
        row.thread_ts,
        `rule:${crypto.randomUUID()}`,
        row.conversation_turn_id,
        row.session_id,
      ],
    );
  };

  test("a task_proposal outbox row names its turn, holds no session and goes in a thread", async () => {
    await outboxRow({});
    await expect(outboxRow({ conversation_turn_id: null })).rejects.toThrow(
      /slack_outbox_conversation_reply_check/,
    );
    await expect(outboxRow({ thread_ts: "" })).rejects.toThrow(
      /slack_outbox_conversation_reply_check/,
    );
    await expect(
      outboxRow({ session_id: crypto.randomUUID() }),
    ).rejects.toThrow(/slack_outbox_conversation_reply_check/);
    // No other kind takes a turn's id through the widened rule.
    await expect(outboxRow({ kind: "reply" })).rejects.toThrow(
      /slack_outbox_conversation_reply_check/,
    );
  });

  test("a propose_task turn keeps a proposal's effect alone, and no other decision keeps one", async () => {
    const topic = await topicOf(oldTs());
    const proposing = await turnOf({ topic, sourceTs: oldTs() });
    const replying = await turnOf({
      topic,
      sourceTs: oldTs(),
      decision: "reply",
    });
    const set = (turnId: string, effect: string) =>
      client.query(
        "UPDATE conversation_turns SET task_effect = $2 WHERE id = $1",
        [turnId, effect],
      );
    // A new task's effect is not a proposal's: a proposal opens no task.
    await expect(set(proposing, "opened")).rejects.toThrow(
      /conversation_turns_task_check/,
    );
    await expect(set(replying, "proposed")).rejects.toThrow(
      /conversation_turns_task_check/,
    );
    await expect(
      client.query(
        "UPDATE conversation_turns SET task_draft = $2::jsonb WHERE id = $1",
        [replying, JSON.stringify(DRAFT)],
      ),
    ).rejects.toThrow(/conversation_turns_task_check/);
    await set(proposing, "proposed");
  });
});
