import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTopicId,
  conversationCallKeySchema,
} from "@werft-ai/contracts";
import {
  createM1BatchJudge,
  createM1Judge,
  createM1JudgmentRunner,
  fitContext,
  type JudgmentBatch,
  type JudgmentBatchResult,
  type M1Judge,
  type M1Spoken,
  OVERHEARD_FRESH_MS,
  runJudgmentBatches,
  runReplyJudgments,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresM1JudgmentStore } from "../surface/m1-judgments.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import {
  RELEASE_SPEC_SQL_COLUMNS,
  releaseSpecSqlValues,
} from "../testing/spec-pins.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { createPostgresJudgmentBatchStore } from "./judgment-batches.ts";
import {
  dropBufferedInputs,
  dropBufferedMessage,
  dropUnlistenedBuffer,
  editBufferedMessage,
  holdBufferedInput,
  purgeJudgmentBuffer,
} from "./judgment-buffer.ts";

let client: PGlite;
let db: Database;

const WORKSPACE = "00000000-0000-4000-8000-0000000000b4";
const AGENT = "00000000-0000-4000-8000-0000000001b4";
const TEAM = "T0BATCH";
const CHANNEL = "C0BATCH";
const RELEASE = "rel-batch";
const SEC = 1_000;
const MIN = 60 * SEC;

// Real time, so rows the database stamps (their 10 minutes) agree with it.
let base: number;
let topicId: ConversationTopicId;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows a batch reads; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  base = Date.now();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws-batch', 'ws')",
    [WORKSPACE],
  );
  await client.query(
    withAdminTeam(`INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status,
      conversation_rollout, active_release_id, activation_revision)
     VALUES ($1, $2, $3, 'batcher', 'batcher', 'active', 'shadow', $4, 1)`),
    [AGENT, WORKSPACE, randomUUID(), RELEASE],
  );
  await client.query(
    `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
       repository_id, runtime_config_snapshot, effective_tools, policy_pins,
       ${RELEASE_SPEC_SQL_COLUMNS})
     VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
    [RELEASE, AGENT, randomUUID(), "a".repeat(64)],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
      '{}', 'full', 'ready')`,
    [randomUUID(), WORKSPACE, AGENT, randomUUID(), CHANNEL],
  );
  const store = createPostgresConversationStore(db);
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId: WORKSPACE,
    agentId: AGENT,
    teamId: TEAM,
    channelId: CHANNEL,
  });
  const topic = await store.findOrCreateThreadTopic(conversation.id, {
    teamId: TEAM,
    channelId: CHANNEL,
    threadTs: "100.000000",
  });
  topicId = topic.id as ConversationTopicId;
});

afterEach(async () => {
  await client.close();
});

const at = (ms: number) => new Date(base + ms);
let tsSeq = 0;

/** Holds a message received `ms` after the start; returns its ts. */
function post(ms: number, body = "chatter"): Promise<string> {
  return postIn({ channelId: CHANNEL, topicId }, ms, body);
}

/**
 * One more channel the agent (or `agentId`) listens to freely, and a
 * thread's topic in it.
 */
async function listenTo(channelId: string, agentId = AGENT) {
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
      '{}', 'full', 'ready')`,
    [randomUUID(), WORKSPACE, agentId, randomUUID(), channelId],
  );
  const store = createPostgresConversationStore(db);
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId: WORKSPACE,
    agentId,
    teamId: TEAM,
    channelId,
  });
  const topic = await store.findOrCreateThreadTopic(conversation.id, {
    teamId: TEAM,
    channelId,
    threadTs: "100.000000",
  });
  return { channelId, topicId: topic.id as ConversationTopicId };
}

/** Holds a message of the channel received `ms` after the start. */
async function postIn(
  where: { channelId: string; topicId: ConversationTopicId; agentId?: string },
  ms: number,
  body = "chatter",
): Promise<string> {
  const ts = `200.${String(++tsSeq).padStart(6, "0")}`;
  const held = await db.transaction((tx) =>
    holdBufferedInput(
      tx,
      {
        workspaceId: WORKSPACE,
        agentId: where.agentId ?? AGENT,
        teamId: TEAM,
      },
      {
        topicId: where.topicId,
        channelId: where.channelId,
        ts,
        buffered: { body, slackUserId: "U0PERSON" },
      },
    ),
  );
  expect(held.outcome).toBe("held");
  await client.query(
    "UPDATE conversation_inputs SET received_at = $1 WHERE slack_ts = $2",
    [at(ms).toISOString(), ts],
  );
  return ts;
}

/**
 * A judge that records what it was given and answers as told, removing the
 * posts it judged as a written record does: all but those `left`, unless it
 * answered nothing (`unanswered`) or deferred them. Its catch-up reads every
 * post of its batch, as one whose call answered removes them.
 */
function fakeJudge(
  answer: (batch: JudgmentBatch) => JudgmentBatchResult = () => ({
    modelCalled: true,
    left: [],
  }),
  unanswered = false,
) {
  const judged: JudgmentBatch[] = [];
  const caughtUp: JudgmentBatch[] = [];
  return {
    judged,
    caughtUp,
    judge: {
      async judge(batch: JudgmentBatch) {
        judged.push(batch);
        const result = answer(batch);
        if (!unanswered && result.deferred !== true) {
          const left = new Set(result.left);
          await db.transaction((tx) =>
            dropBufferedInputs(
              tx,
              batch.inputs
                .map((input) => input.inputId)
                .filter((id) => !left.has(id)),
            ),
          );
        }
        return result;
      },
      async catchUp(batch: JudgmentBatch) {
        caughtUp.push(batch);
        await db.transaction((tx) =>
          dropBufferedInputs(
            tx,
            batch.inputs.map((input) => input.inputId),
          ),
        );
        return { modelCalled: false, left: [] };
      },
    },
  };
}

type Logger = { warn(message: string): void };
const quiet: Logger = { warn() {} };

/** One pass at `ms` after the start. */
function pass(
  judge: ReturnType<typeof fakeJudge>["judge"],
  ms: number,
  logger: Logger = quiet,
) {
  return runJudgmentBatches({
    store: createPostgresJudgmentBatchStore(db),
    judge,
    logger,
    deadline: Number.POSITIVE_INFINITY,
    now: () => at(ms),
  });
}

const tsOf = (batch: JudgmentBatch | undefined) =>
  batch?.inputs.map((input) => input.ts);

const heldTs = async () =>
  (
    await client.query<{ slack_ts: string }>(
      "SELECT slack_ts FROM conversation_inputs ORDER BY slack_ts",
    )
  ).rows.map((row) => row.slack_ts);

const tally = async () =>
  (
    await client.query<{
      rate_limited_count: string;
      unjudged_count: string;
    }>(
      "SELECT rate_limited_count, unjudged_count FROM judgment_channel_tallies WHERE agent_id = $1",
      [AGENT],
    )
  ).rows.map((row) => ({
    rateLimited: Number(row.rate_limited_count),
    unjudged: Number(row.unjudged_count),
  }))[0] ?? { rateLimited: 0, unjudged: 0 };

/** The channel's crowded-out count, by channel. */
const crowded = async () =>
  Object.fromEntries(
    (
      await client.query<{ slack_channel_id: string; crowded_count: string }>(
        "SELECT slack_channel_id, crowded_count FROM judgment_channel_tallies WHERE agent_id = $1 ORDER BY 1",
        [AGENT],
      )
    ).rows.map((row) => [row.slack_channel_id, Number(row.crowded_count)]),
  );

/** The channel's unlistened count, by channel; a channel with no row is left out. */
const unlistenedBy = async () =>
  Object.fromEntries(
    (
      await client.query<{
        slack_channel_id: string;
        unlistened_count: string;
      }>(
        "SELECT slack_channel_id, unlistened_count FROM judgment_channel_tallies WHERE agent_id = $1 ORDER BY 1",
        [AGENT],
      )
    ).rows.map((row) => [row.slack_channel_id, Number(row.unlistened_count)]),
  );

/** `count` judgments of the channel that called the model, closed at the start. */
async function judgedBefore(channelId: string, count: number) {
  for (let n = 0; n < count; n++) {
    await client.query(
      `INSERT INTO judgment_batches (id, workspace_id, agent_id,
        conversation_id, slack_team_id, slack_channel_id, release_id, state,
        model_called, closed_at, ended_at)
       SELECT $1, $2, $3, c.id, $4, $5, $6, 'judged', true, $7, $7
       FROM conversations c
       WHERE c.agent_id = $3 AND c.kind = 'channel' AND c.channel_id = $5`,
      [
        randomUUID(),
        WORKSPACE,
        AGENT,
        TEAM,
        channelId,
        RELEASE,
        at(0).toISOString(),
      ],
    );
  }
}

describe("judgment batches", () => {
  test("a batch closes once the channel has been quiet 15 seconds, not at 14", async () => {
    const judge = fakeJudge();
    const first = await post(0);
    const second = await post(5 * SEC);
    expect((await pass(judge.judge, 19 * SEC)).judged).toBe(0);
    expect(judge.judged).toHaveLength(0);
    expect((await pass(judge.judge, 20 * SEC)).judged).toBe(1);
    expect(tsOf(judge.judged[0])).toEqual([first, second]);
    expect(judge.judged[0]).toMatchObject({
      agentId: AGENT,
      teamId: TEAM,
      channelId: CHANNEL,
      releaseId: RELEASE,
    });
    // Judged, they are in no later batch.
    expect((await pass(judge.judge, 40 * SEC)).judged).toBe(0);
  });

  test("talk every 10 seconds closes once, 60 seconds after its first message", async () => {
    const judge = fakeJudge();
    const posted: string[] = [];
    for (let ms = 0; ms <= 50 * SEC; ms += 10 * SEC) {
      posted.push(await post(ms));
      expect((await pass(judge.judge, ms + 9 * SEC)).judged).toBe(0);
    }
    expect((await pass(judge.judge, 59 * SEC)).judged).toBe(0);
    expect((await pass(judge.judge, 60 * SEC)).judged).toBe(1);
    expect(tsOf(judge.judged[0])).toEqual(posted);
  });

  test("more than 10 messages inside 15 seconds do not close a batch by count", async () => {
    const judge = fakeJudge();
    for (let n = 0; n < 12; n++) await post(n * SEC);
    expect((await pass(judge.judge, 11 * SEC)).judged).toBe(0);
    expect((await pass(judge.judge, 25 * SEC)).judged).toBe(0);
    expect((await pass(judge.judge, 26 * SEC)).judged).toBe(1);
    expect(judge.judged[0]?.inputs).toHaveLength(12);
  });

  test("while a judgment runs the next batch waits, then goes", async () => {
    const store = createPostgresJudgmentBatchStore(db);
    await post(0);
    const first = await store.closeNext({ now: at(15 * SEC) });
    expect(first?.outcome).toBe("judging");
    const later = await post(16 * SEC);
    expect(await store.closeNext({ now: at(40 * SEC) })).toBeNull();
    if (!first) throw new Error("no batch");
    expect(
      await store.finish(
        first.batch.id,
        { modelCalled: true, left: [] },
        { now: at(41 * SEC) },
      ),
    ).toBe("finished");
    const next = await store.closeNext({ now: at(41 * SEC) });
    expect(tsOf(next?.batch)).toEqual([later]);
  });

  test("the 13th and the 20th batch in an hour are judged like the first", async () => {
    const judge = fakeJudge();
    const posted: string[] = [];
    for (let n = 0; n < 20; n++) {
      posted.push(await post(n * 20 * SEC));
      expect(await pass(judge.judge, n * 20 * SEC + 15 * SEC)).toEqual({
        judged: 1,
        caughtUp: 0,
        failed: 0,
      });
    }
    expect(tsOf(judge.judged[12])).toEqual(posted.slice(12, 13));
    expect(tsOf(judge.judged[19])).toEqual(posted.slice(19, 20));
    expect(await tally()).toEqual({ rateLimited: 0, unjudged: 0 });
    const { rows } = await client.query<{ state: string; n: number }>(
      "SELECT state, count(*)::int AS n FROM judgment_batches GROUP BY state",
    );
    expect(rows).toEqual([{ state: "judged", n: 20 }]);
  });

  test("the hour's judgments go on counting past 12: a channel judged 13 times goes after one judged 12", async () => {
    const calm = await listenTo("C0CALM");
    await judgedBefore(CHANNEL, 13);
    await judgedBefore(calm.channelId, 12);
    const busy = await post(5 * SEC);
    const quiet = await postIn(calm, 0);
    const store = createPostgresJudgmentBatchStore(db);

    const first = await store.closeNext({ now: at(20 * SEC) });
    expect(tsOf(first?.batch)).toEqual([quiet]);
    if (first)
      await store.finish(first.batch.id, { modelCalled: true, left: [] });
    const second = await store.closeNext({ now: at(21 * SEC) });
    expect(tsOf(second?.batch)).toEqual([busy]);
  });

  describe("a person's reply in a thread the agent is in", () => {
    /** A reply held for its own judgment; returns its ts. */
    async function reply(): Promise<string> {
      const ts = `300.${String(++tsSeq).padStart(6, "0")}`;
      const held = await db.transaction((tx) =>
        holdBufferedInput(
          tx,
          { workspaceId: WORKSPACE, agentId: AGENT, teamId: TEAM },
          {
            topicId,
            channelId: CHANNEL,
            ts,
            buffered: { body: "can you look at this?", slackUserId: "U0P" },
            judgment: "m1_engaged",
          },
        ),
      );
      expect(held.outcome).toBe("held");
      return ts;
    }

    const speaks: Pick<M1Judge, "judge"> = {
      judge: async (subject) => ({
        record: {
          verdict: {
            outcome: "judged",
            decision: "speak",
            reason: "needs_agent",
          },
          refs: subject.posts.map((each) => each.ts),
          sources: { keys: [], overflow: false },
          releaseId: null,
          callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
          attempts: 1,
          summary: null,
          target: subject.posts[0]?.ts ?? null,
        },
        left: [],
        modelCalled: true,
      }),
    };

    async function judgeReplies() {
      const spoken: M1Spoken[] = [];
      const run = await runReplyJudgments({
        store: createPostgresM1JudgmentStore(db),
        judge: speaks,
        speaker: { speak: async (each) => void spoken.push(each) },
        logger: { warn: () => {}, info: () => {} },
        deadline: Number.POSITIVE_INFINITY,
      });
      return { run, spoken: spoken.map((each) => each.target.ts) };
    }

    test("one that comes after the channel's 12 judgments in the hour is judged and answered", async () => {
      await judgedBefore(CHANNEL, 12);
      const ts = await reply();

      expect(await judgeReplies()).toEqual({
        run: { judged: 1, dropped: 0, voided: 0 },
        spoken: [ts],
      });
      const { rows } = await client.query(
        "SELECT grade, outcome, decision, reason FROM conversation_judgments",
      );
      expect(rows).toEqual([
        {
          grade: "m1_engaged",
          outcome: "judged",
          decision: "speak",
          reason: "needs_agent",
        },
      ]);
    });

    test("it counts with the channel's batches: 2 batches and a reply judged go after another channel's 2 batches", async () => {
      const calm = await listenTo("C0CALM");
      await judgedBefore(CHANNEL, 2);
      await judgedBefore(calm.channelId, 2);
      await reply();
      expect((await judgeReplies()).run.judged).toBe(1);
      const busy = await post(5 * SEC);
      const quiet = await postIn(calm, 0);
      const store = createPostgresJudgmentBatchStore(db);

      const first = await store.closeNext({ now: at(20 * SEC) });
      expect(tsOf(first?.batch)).toEqual([quiet]);
      if (first) {
        await store.finish(first.batch.id, { modelCalled: true, left: [] });
      }
      const second = await store.closeNext({ now: at(21 * SEC) });
      expect(tsOf(second?.batch)).toEqual([busy]);
    });
  });

  test("a binding's m1_judgments_per_hour is kept but not read: a channel set to 1 has its second batch judged", async () => {
    const judge = fakeJudge();
    await client.query(
      "UPDATE surface_bindings SET m1_judgments_per_hour = 1 WHERE external_surface_id = $1",
      [CHANNEL],
    );
    const first = await post(0);
    expect((await pass(judge.judge, 15 * SEC)).judged).toBe(1);
    const second = await post(20 * SEC);
    expect(await pass(judge.judge, 35 * SEC)).toEqual({
      judged: 1,
      caughtUp: 0,
      failed: 0,
    });
    expect(judge.judged.map(tsOf)).toEqual([[first], [second]]);
  });

  test("a binding's cap stays within 1 to 60", async () => {
    for (const cap of [0, 61]) {
      await expect(
        client.query(
          "UPDATE surface_bindings SET m1_judgments_per_hour = $1 WHERE external_surface_id = $2",
          [cap, CHANNEL],
        ),
      ).rejects.toThrow(/surface_bindings_m1_judgments_per_hour_check/);
    }
  });

  test("a batch stopped before the model is not counted: 3 of them go before another channel's 1 judged", async () => {
    const calm = await listenTo("C0CALM");
    const stopped = fakeJudge(() => ({ modelCalled: false, left: [] }));
    for (let n = 0; n < 3; n++) {
      await post(n * 20 * SEC);
      await pass(stopped.judge, n * 20 * SEC + 15 * SEC);
    }
    expect(stopped.judged).toHaveLength(3);
    await judgedBefore(calm.channelId, 1);
    const busy = await post(60 * SEC);
    await postIn(calm, 55 * SEC);

    const first = await createPostgresJudgmentBatchStore(db).closeNext({
      now: at(80 * SEC),
    });
    expect(tsOf(first?.batch)).toEqual([busy]);
  });

  test("a judgment that fails is counted, and its messages are caught up a minute after, not dropped", async () => {
    let failing = true;
    const judge = fakeJudge(() => {
      if (failing) throw new Error("judge down");
      return { modelCalled: true, left: [] };
    });
    const warned: string[] = [];
    const failed = await post(0);
    expect(
      await pass(judge.judge, 15 * SEC, {
        warn: (message) => {
          warned.push(message);
        },
      }),
    ).toEqual({ judged: 0, caughtUp: 0, failed: 1 });
    expect(warned).toEqual(["Judgment batch failed"]);
    expect(await heldTs()).toEqual([failed]);
    failing = false;
    // Counted: the channel goes after one not judged, though its post is newer.
    const calm = await listenTo("C0CALM");
    const busy = await post(20 * SEC);
    const quiet = await postIn(calm, 15 * SEC);
    expect((await pass(judge.judge, 40 * SEC)).judged).toBe(2);
    expect(judge.judged.slice(1).map(tsOf)).toEqual([[quiet], [busy]]);
    // The failed batch was the judge's first; no later judgment carried its
    // message, the one catch-up did, a minute after it failed.
    expect(tsOf(judge.judged[0])).toEqual([failed]);
    expect((await pass(judge.judge, 74 * SEC)).caughtUp).toBe(0);
    expect(await pass(judge.judge, 75 * SEC)).toEqual({
      judged: 0,
      caughtUp: 1,
      failed: 0,
    });
    expect(judge.caughtUp.map((batch) => tsOf(batch))).toEqual([[failed]]);
    expect(await heldTs()).not.toContain(failed);
    expect(await tally()).toEqual({ rateLimited: 0, unjudged: 0 });
  });

  test("25 channels judged 12 times with messages an earlier release held back go after one judged less, then at once", async () => {
    const store = createPostgresJudgmentBatchStore(db);
    const conversations = createPostgresConversationStore(db);
    // More blocked channels than a close looks at in one call.
    for (let n = 0; n < 25; n++) {
      const channelId = `C0FULL${String(n).padStart(2, "0")}`;
      await client.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode, listen,
          ceiling_actions, ceiling_disclosure, status)
         VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
          '{}', 'full', 'ready')`,
        [randomUUID(), WORKSPACE, AGENT, randomUUID(), channelId],
      );
      const conversation = await conversations.findOrCreateConversation({
        kind: "channel",
        workspaceId: WORKSPACE,
        agentId: AGENT,
        teamId: TEAM,
        channelId,
      });
      const topic = await conversations.findOrCreateThreadTopic(
        conversation.id,
        { teamId: TEAM, channelId, threadTs: "100.000000" },
      );
      const batch = (state: string) =>
        client.query<{ id: string }>(
          `INSERT INTO judgment_batches (id, workspace_id, agent_id,
            conversation_id, slack_team_id, slack_channel_id, release_id,
            state, model_called, closed_at, ended_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) RETURNING id`,
          [
            randomUUID(),
            WORKSPACE,
            AGENT,
            conversation.id,
            TEAM,
            channelId,
            RELEASE,
            state,
            state === "judged" ? true : null,
            at(0).toISOString(),
          ],
        );
      for (let k = 0; k < 12; k++) {
        await batch("judged");
      }
      const limited = (await batch("rate_limited")).rows[0]?.id;
      await client.query(
        `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
          seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
          requester_id, body, received_at, buffer_expires_at, judgment_batch_id)
         VALUES ($1, $2, $3, $4, 1, $5, $6, '300.000001', 'slack_user',
          'U0PERSON', 'waiting', $7, $8, $9)`,
        [
          randomUUID(),
          WORKSPACE,
          AGENT,
          topic.id,
          TEAM,
          channelId,
          at(-50 * SEC).toISOString(),
          at(9 * MIN).toISOString(),
          limited,
        ],
      );
    }
    const due = await post(10 * SEC);
    const closed = await store.closeNext({ now: at(30 * SEC) });
    expect(closed?.outcome).toBe("judging");
    expect(tsOf(closed?.batch)).toEqual([due]);
    // Then a message an earlier release held back goes at once, judged.
    if (closed) {
      await store.finish(closed.batch.id, { modelCalled: true, left: [] });
    }
    const next = await store.closeNext({ now: at(31 * SEC) });
    expect(next?.outcome).toBe("judging");
    expect(tsOf(next?.batch)).toEqual(["300.000001"]);
  });

  test("a batch a buffered message still points at is kept past the window, the message too, till a catch-up reads it", async () => {
    const judge = fakeJudge(undefined, true);
    const first = await post(0);
    const second = await post(1 * SEC);
    await pass(judge.judge, 16 * SEC);
    const purge = () =>
      purgeJudgmentBuffer(db, {
        limit: 100,
        dryRun: false,
        now: at(61 * MIN),
      });
    expect(await purge()).toEqual({
      expired: 0,
      unjudged: 0,
      unlistened: 0,
      diskDropped: 0,
      diskRead: true,
      batches: 0,
    });
    expect(await heldTs()).toEqual([first, second]);
    expect(await pass(judge.judge, 61 * MIN)).toEqual({
      judged: 0,
      caughtUp: 1,
      failed: 0,
    });
    expect(tsOf(judge.caughtUp[0])).toEqual([first, second]);
    expect(await purge()).toEqual({
      expired: 0,
      unjudged: 0,
      unlistened: 0,
      diskDropped: 0,
      diskRead: true,
      batches: 1,
    });
  });

  test("a judging batch past its deadline is failed and frees the channel", async () => {
    const store = createPostgresJudgmentBatchStore(db);
    await post(0);
    const stuck = await store.closeNext({ now: at(15 * SEC) });
    const later = await post(20 * SEC);
    expect(await store.closeNext({ now: at(2 * MIN) })).toBeNull();
    const next = await store.closeNext({ now: at(2 * MIN + 15 * SEC) });
    expect(tsOf(next?.batch)).toEqual([later]);
    if (!stuck) throw new Error("no batch");
    expect(
      await store.finish(stuck.batch.id, { modelCalled: true, left: [] }),
    ).toBe("late");
  });

  test("messages the judgment left out stay buffered and go to the next batch", async () => {
    let first = true;
    const judge = fakeJudge((batch) => {
      const oldest = batch.inputs[0];
      if (!first || oldest === undefined)
        return { modelCalled: true, left: [] };
      first = false;
      return { modelCalled: true, left: [oldest.inputId] };
    });
    const old = await post(0);
    const kept = await post(1 * SEC);
    // The message left out is already due: the same pass judges it next.
    expect((await pass(judge.judge, 16 * SEC)).judged).toBe(2);
    expect(tsOf(judge.judged[0])).toEqual([old, kept]);
    expect(tsOf(judge.judged[1])).toEqual([old]);
    expect(await heldTs()).toEqual([]);
  });

  test("a message left out is released even when the one judged was deleted meanwhile", async () => {
    const store = createPostgresJudgmentBatchStore(db);
    const old = await post(0);
    const judged = await post(1 * SEC);
    const closed = await store.closeNext({ now: at(16 * SEC) });
    if (!closed) throw new Error("no batch");
    await db.transaction((tx) =>
      dropBufferedMessage(tx, {
        workspaceId: WORKSPACE,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: judged,
      }),
    );
    const oldInput = closed.batch.inputs.find((input) => input.ts === old);
    if (!oldInput) throw new Error("no old input");
    expect(
      await store.finish(
        closed.batch.id,
        { modelCalled: true, left: [oldInput.inputId] },
        { now: at(17 * SEC) },
      ),
    ).toBe("finished");
    const next = await store.closeNext({ now: at(17 * SEC) });
    expect(tsOf(next?.batch)).toEqual([old]);
  });

  test("a batch the judgment left out whole is not judged again; a minute after, a catch-up reads it", async () => {
    const judge = fakeJudge((batch) => ({
      modelCalled: true,
      left: batch.inputs.map((input) => input.inputId),
    }));
    const warned: string[] = [];
    const ts = await post(0);
    expect(
      await pass(judge.judge, 15 * SEC, {
        warn: (message) => {
          warned.push(message);
        },
      }),
    ).toEqual({ judged: 0, caughtUp: 0, failed: 1 });
    expect(warned).toEqual(["Judgment batch left out whole"]);
    const states = await client.query("SELECT state FROM judgment_batches");
    expect(states.rows).toEqual([{ state: "failed" }]);
    expect((await pass(judge.judge, 74 * SEC)).judged).toBe(0);
    expect(await heldTs()).toEqual([ts]);
    expect(await pass(judge.judge, 75 * SEC)).toEqual({
      judged: 0,
      caughtUp: 1,
      failed: 0,
    });
    expect(tsOf(judge.caughtUp[0])).toEqual([ts]);
    expect(await heldTs()).toEqual([]);
  });

  describe("no batch while the channel is not judged", () => {
    const cases: [string, string, unknown[]][] = [
      [
        "the switch is off",
        "UPDATE agents SET conversation_rollout = 'off' WHERE id = $1",
        [AGENT],
      ],
      [
        "the agent has no active release",
        "UPDATE agents SET active_release_id = NULL, activation_revision = -1 WHERE id = $1",
        [AGENT],
      ],
      [
        "the channel listens for mentions only",
        "UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = $1",
        [AGENT],
      ],
      [
        "the channel is archived",
        "UPDATE conversations SET channel_state = 'archived' WHERE agent_id = $1",
        [AGENT],
      ],
    ];
    for (const [name, change, params] of cases) {
      test(name, async () => {
        const judge = fakeJudge();
        await post(0);
        await client.query(change, params);
        expect(await pass(judge.judge, 4 * MIN)).toEqual({
          judged: 0,
          caughtUp: 0,
          failed: 0,
        });
        const batches = await client.query("SELECT 1 FROM judgment_batches");
        expect(batches.rows).toHaveLength(0);
      });
    }
  });

  test("a batch carries an edit's new text, not a message deleted before it closed, and one past its buffer time", async () => {
    const judge = fakeJudge();
    const edited = await post(0, "old text");
    const deleted = await post(1 * SEC);
    const overdue = await post(2 * SEC);
    const kept = await post(3 * SEC);
    const editedAt = new Date();
    await client.query(
      "INSERT INTO edited_sources (workspace_id, team_id, channel_id, ts, edited_at) VALUES ($1, $2, $3, $4, $5)",
      [WORKSPACE, TEAM, CHANNEL, edited, editedAt.toISOString()],
    );
    await db.transaction((tx) =>
      editBufferedMessage(tx, {
        workspaceId: WORKSPACE,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: edited,
        at: editedAt,
        body: "new text",
      }),
    );
    await db.transaction((tx) =>
      dropBufferedMessage(tx, {
        workspaceId: WORKSPACE,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: deleted,
      }),
    );
    await client.query(
      "UPDATE conversation_inputs SET buffer_expires_at = $1 WHERE slack_ts = $2",
      [at(10 * SEC).toISOString(), overdue],
    );
    await pass(judge.judge, 20 * SEC);
    expect(tsOf(judge.judged[0])).toEqual([edited, overdue, kept]);
    expect(judge.judged[0]?.inputs[0]?.body).toBe("new text");
  });

  test("a post edited while judged is handed back with the edit's time; that edit told again voids nothing more", async () => {
    const ts = await post(0, "before");
    const closed = await createPostgresJudgmentBatchStore(db).closeNext({
      now: at(15 * SEC),
    });
    if (closed === null) throw new Error("no batch");
    const { batch } = closed;
    const marks = createPostgresSlackSourceMarkStore(db);
    const edit = {
      workspaceId: WORKSPACE,
      teamId: TEAM,
      channelId: CHANNEL,
      ts,
      at: new Date(),
    };
    const store = createPostgresM1JudgmentStore(db);
    const record = (key: string) => ({
      verdict: {
        outcome: "judged" as const,
        decision: "quiet" as const,
        reason: "human_conversation" as const,
      },
      refs: [ts],
      sources: { keys: [], overflow: false },
      releaseId: RELEASE,
      callKey: conversationCallKeySchema.parse(`${key}:m1`),
      attempts: 1,
      summary: null,
      target: null,
    });
    await marks.markEdited(edit, "after");
    const first = await store.recordBatch(
      batch,
      record(batch.id),
      batch.inputs,
    );
    if (first.outcome !== "voided") throw new Error(first.outcome);
    expect(first.remaining).toMatchObject([
      { ts, body: "after", editedAt: edit.at },
    ]);
    await marks.markEdited(edit, "after");
    expect(
      await store.recordBatch(
        batch,
        record(`${batch.id}-rejudge`),
        first.remaining,
        { final: true, readAt: first.readAt },
      ),
    ).toMatchObject({ outcome: "written" });
  });

  test("an overheard message no judgment took, and one its judgment holds, are both still held past 10 minutes and past an hour: the purge removes and counts none", async () => {
    const store = createPostgresJudgmentBatchStore(db);
    const judging = await post(0);
    expect((await store.closeNext({ now: at(15 * SEC) }))?.outcome).toBe(
      "judging",
    );
    const unjudged = await post(20 * SEC);
    const none = {
      expired: 0,
      unjudged: 0,
      unlistened: 0,
      diskDropped: 0,
      diskRead: true,
      batches: 0,
    };
    for (const ms of [10 * MIN + 5 * SEC, 61 * MIN]) {
      for (const dryRun of [true, false]) {
        expect(
          await purgeJudgmentBuffer(db, { limit: 100, dryRun, now: at(ms) }),
        ).toEqual(none);
      }
    }
    expect(await heldTs()).toEqual([judging, unjudged]);
    expect(await tally()).toEqual({ rateLimited: 0, unjudged: 0 });
  });

  test("an overheard message past its buffer time goes once its channel is no longer heard", async () => {
    await post(0);
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = $1",
      [AGENT],
    );

    expect(
      (
        await purgeJudgmentBuffer(db, {
          limit: 100,
          dryRun: false,
          now: at(11 * MIN),
        })
      ).unlistened,
    ).toBe(1);
    expect(await heldTs()).toEqual([]);
  });

  test("a channel no longer listened to loses its waiting posts and counts exactly as many; a channel still listened to keeps its posts and counts none; the tally holds no text", async () => {
    const other = await listenTo("C0OTHER");
    await post(0, "first words");
    await post(1 * SEC, "second words");
    await post(2 * SEC, "third words");
    const kept = [
      await postIn(other, 3 * SEC, "kept words"),
      await postIn(other, 4 * SEC, "kept words"),
    ];
    await client.query(
      "UPDATE surface_bindings SET mode = 'off' WHERE external_surface_id = $1",
      [CHANNEL],
    );
    expect(
      await db.transaction((tx) =>
        dropUnlistenedBuffer(tx, { agentId: AGENT, channelId: CHANNEL }),
      ),
    ).toBe(3);
    expect(await heldTs()).toEqual(kept);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 3 });
    // Counts and ids only, never a word of a post.
    const rows = await client.query<{ row: string }>(
      "SELECT row_to_json(t)::text AS row FROM judgment_channel_tallies t",
    );
    for (const { row } of rows.rows) expect(row).not.toContain("words");
    // A second removal finds nothing and adds nothing.
    expect(
      await db.transaction((tx) =>
        dropUnlistenedBuffer(tx, { agentId: AGENT, channelId: CHANNEL }),
      ),
    ).toBe(0);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 3 });
  });

  test("posts a judgment already read go uncounted when listening stops; the ones still waiting are counted", async () => {
    // Its judgment called the model and read both, leaving them held.
    const judge = fakeJudge(undefined, true);
    await post(0);
    await post(1 * SEC);
    await pass(judge.judge, 16 * SEC);
    expect(judge.judged).toHaveLength(1);
    await post(20 * SEC);
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = $1",
      [AGENT],
    );
    expect(
      await db.transaction((tx) =>
        dropUnlistenedBuffer(tx, { agentId: AGENT }),
      ),
    ).toBe(3);
    expect(await heldTs()).toEqual([]);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 1 });
  });

  test("a channel that stops being listened to twice counts both removals added together", async () => {
    const stop = () =>
      client.query(
        "UPDATE surface_bindings SET listen = 'mention' WHERE external_surface_id = $1",
        [CHANNEL],
      );
    const drop = () =>
      db.transaction((tx) =>
        dropUnlistenedBuffer(tx, { agentId: AGENT, channelId: CHANNEL }),
      );
    await post(0);
    await post(1 * SEC);
    await stop();
    expect(await drop()).toBe(2);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 2 });
    await client.query(
      "UPDATE surface_bindings SET listen = 'free' WHERE external_surface_id = $1",
      [CHANNEL],
    );
    await post(2 * SEC);
    await post(3 * SEC);
    await post(4 * SEC);
    await stop();
    expect(await drop()).toBe(3);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 5 });
  });

  test("one removal for the whole agent counts each channel's posts on that channel", async () => {
    const other = await listenTo("C0OTHER");
    await post(0);
    await post(1 * SEC);
    await postIn(other, 2 * SEC);
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = $1",
      [AGENT],
    );
    expect(
      await db.transaction((tx) =>
        dropUnlistenedBuffer(tx, { agentId: AGENT }),
      ),
    ).toBe(3);
    expect(await heldTs()).toEqual([]);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 2, C0OTHER: 1 });
  });

  test("one removal for the whole agent leaves the posts of a channel still listened to", async () => {
    const other = await listenTo("C0OTHER");
    await post(0);
    await post(1 * SEC);
    const kept = [await postIn(other, 2 * SEC), await postIn(other, 3 * SEC)];
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE external_surface_id = $1",
      [CHANNEL],
    );
    expect(
      await db.transaction((tx) =>
        dropUnlistenedBuffer(tx, { agentId: AGENT }),
      ),
    ).toBe(2);
    expect(await heldTs()).toEqual(kept);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 2 });
  });

  test("the reconciler's sweep leaves posts a judgment already read uncounted; the ones still waiting are counted", async () => {
    // Its judgment called the model and read both, leaving them held.
    const judge = fakeJudge(undefined, true);
    await post(0);
    await post(1 * SEC);
    await pass(judge.judge, 16 * SEC);
    expect(judge.judged).toHaveLength(1);
    await post(20 * SEC);
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = $1",
      [AGENT],
    );
    expect(
      (
        await purgeJudgmentBuffer(db, {
          limit: 100,
          dryRun: false,
          now: at(2 * MIN),
        })
      ).unlistened,
    ).toBe(3);
    expect(await heldTs()).toEqual([]);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 1 });
  });

  test("the reconciler's sweep counts the posts of a channel no longer listened to as it removes them; a dry run counts nothing", async () => {
    await post(0);
    await post(1 * SEC);
    await client.query(
      "UPDATE surface_bindings SET listen = 'mention' WHERE agent_id = $1",
      [AGENT],
    );
    const purge = (dryRun: boolean) =>
      purgeJudgmentBuffer(db, { limit: 100, dryRun, now: at(2 * MIN) });
    expect((await purge(true)).unlistened).toBe(2);
    expect(await unlistenedBy()).toEqual({});
    expect((await purge(false)).unlistened).toBe(2);
    expect(await heldTs()).toEqual([]);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 2 });
    expect((await purge(false)).unlistened).toBe(0);
    expect(await unlistenedBy()).toEqual({ [CHANNEL]: 2 });
    // The unjudged tally is another count; this sweep adds nothing to it.
    expect(await tally()).toEqual({ rateLimited: 0, unjudged: 0 });
  });

  test("ended batches go once past the cap's window, a judging one stays", async () => {
    const store = createPostgresJudgmentBatchStore(db);
    const judge = fakeJudge();
    await post(0);
    await pass(judge.judge, 15 * SEC);
    await post(20 * SEC);
    await store.closeNext({ now: at(35 * SEC) });
    const purge = (ms: number) =>
      purgeJudgmentBuffer(db, { limit: 100, dryRun: false, now: at(ms) });
    expect((await purge(60 * MIN)).batches).toBe(0);
    expect((await purge(60 * MIN + 20 * SEC)).batches).toBe(1);
    const left = await client.query<{ state: string }>(
      "SELECT state FROM judgment_batches",
    );
    expect(left.rows).toEqual([{ state: "judging" }]);
  });

  describe("beside conversation turns", () => {
    /** A turn of its own topic, leased until `untilMs` after the start. */
    const leased = async (
      priorityClass: "called" | "engaged",
      untilMs = 10 * MIN,
    ) => {
      await client.query(
        `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
           topic_id, state, take_by, take_ms, priority_class, requester_kind,
           requester_id, lease_id, runtime_id, lease_expires_at)
         VALUES ($1, $2, 1, $3, 'leased', $4, 0, $5, 'agent', 'agent-cell',
           $6, $7, $8)`,
        [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          at(0).toISOString(),
          priorityClass,
          randomUUID(),
          randomUUID(),
          at(untilMs).toISOString(),
        ],
      );
    };
    /** A turn of its own topic, waiting to be leased. */
    const waiting = async (
      priorityClass: "called" | "engaged" | "overheard",
    ) => {
      await client.query(
        `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
           topic_id, state, take_by, take_ms, priority_class, requester_kind,
           requester_id, turn_nonce, turn_ciphertext)
         VALUES ($1, $2, 1, $3, 'queued', $4, 30000, $5, 'agent',
           'agent-cell', '\\x00', '\\x00')`,
        [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          at(10 * MIN).toISOString(),
          priorityClass,
        ],
      );
    };
    const close = (ms: number) =>
      createPostgresJudgmentBatchStore(db).closeNext({ now: at(ms) });

    test("with ten called turns out, more than the eight cells that once held judgments back, and called and engaged turns waiting, a batch is closed and judged: its judgment waits for no turn", async () => {
      const ts = await post(0);
      for (let i = 0; i < 10; i += 1) await leased("called");
      await waiting("called");
      await waiting("engaged");
      const judge = fakeJudge();

      await pass(judge.judge, 15 * SEC);
      expect(judge.judged.map((batch) => tsOf(batch))).toEqual([[ts]]);
      expect(await heldTs()).toEqual([]);
    });

    test("with turns out, of two channels' batches the one whose newest message is at 3 minutes is judged first, then the other, a second past them, caught up", async () => {
      const later = await listenTo("C0LATER");
      const first = await post(0);
      const second = await post(1 * SEC);
      const waits = await postIn(later, 2 * SEC);
      for (let i = 0; i < 4; i += 1) await leased("called");
      const now = 2 * SEC + OVERHEARD_FRESH_MS;

      const judged = await close(now);
      expect([judged?.outcome, tsOf(judged?.batch)]).toEqual([
        "judging",
        [waits],
      ]);
      const caught = await close(now);
      expect([caught?.outcome, tsOf(caught?.batch)]).toEqual([
        "catch_up",
        [first, second],
      ]);
    });

    test.each([
      ["beside others: only the others are judged", ["anyone?"], 1],
      ["alone: the model is not called", [], 0],
    ] as const)(
      "a post that names another agent alone, %s, and it leaves the buffer with its reason kept",
      async (_name, others, calls) => {
        const named = await post(0, "<@U0NEXT> look");
        const rest: string[] = [];
        for (const body of others) rest.push(await post(0, body));
        const contents: string[] = [];
        const judge = createM1Judge({
          gate: async () => true,
          bots: async () => ({
            own: ["U0BOT"],
            known: ["U0NEXT"],
            accountOf: async () => "bot",
            questionBefore: async () => null,
          }),
          release: async () => ({
            outcome: "ready",
            releaseId: RELEASE,
            connectionId: "connection-1",
            model: "model-1",
            instructions: "",
          }),
          context: {
            assemble: async (_ref, input) => ({
              ...fitContext({ ...input, fragments: [] }),
              unreadable: 0,
              summaryVersion: 0,
            }),
          },
          executor: {
            run: (async (run: { messages: { content: string }[] }) => {
              contents.push(String(run.messages[0]?.content));
              return {
                outcome: "answered",
                callId: randomUUID(),
                value: { decision: "quiet", reason: "unclear" },
              };
            }) as never,
          },
        });
        await runJudgmentBatches({
          store: createPostgresJudgmentBatchStore(db),
          judge: createM1BatchJudge({
            judge,
            store: createPostgresM1JudgmentStore(db),
          }),
          logger: quiet,
          deadline: Number.POSITIVE_INFINITY,
          now: () => at(15 * SEC),
        });
        expect(contents).toHaveLength(calls);
        expect(contents.join()).not.toContain("U0NEXT");
        const { rows } = await client.query(
          `SELECT outcome, decision, reason, attempts, refs
           FROM conversation_judgments ORDER BY refs`,
        );
        expect(rows).toEqual([
          {
            outcome: "not_called",
            decision: "quiet",
            reason: "addressed_to_other_agent",
            attempts: 0,
            refs: [named],
          },
          ...rest.map((ts) => ({
            outcome: "judged",
            decision: "quiet",
            reason: "unclear",
            attempts: 1,
            refs: [ts],
          })),
        ]);
        expect(
          (
            await client.query(
              "SELECT 1 FROM conversation_inputs WHERE buffer_expires_at IS NOT NULL",
            )
          ).rows,
        ).toEqual([]);
        expect(
          (await client.query("SELECT state FROM judgment_batches")).rows,
        ).toEqual([{ state: "judged" }]);
      },
    );

    describe("a batch's judgment waiting on the provider's limit", () => {
      type Answer = "limit" | { limitFor: number } | "quiet";

      /**
       * A pass at 15 s over the real stores and M1's real judge, whose
       * provider answers `answers` in turn and 429 after them. The judge's
       * clock starts at the pass and goes on by its sleeps; `asleep` runs in
       * each. `calls`: when each call was made, in ms after the start.
       */
      async function judgedAt15s(
        answers: Answer[],
        asleep: (nth: number) => Promise<void> = async () => {},
      ) {
        let elapsed = 15 * SEC;
        let sleeps = 0;
        const calls: number[] = [];
        const judge = createM1Judge({
          gate: async () => true,
          bots: async () => {
            throw new Error("no post names anyone");
          },
          release: async () => ({
            outcome: "ready",
            releaseId: RELEASE,
            connectionId: "connection-429",
            model: "model-429",
            instructions: "",
          }),
          context: {
            assemble: async (_ref, input) => ({
              ...fitContext({ ...input, fragments: [] }),
              unreadable: 0,
              summaryVersion: 0,
            }),
          },
          executor: {
            run: (async () => {
              calls.push(elapsed);
              const next = answers.shift() ?? "limit";
              return next === "quiet"
                ? {
                    outcome: "answered",
                    callId: randomUUID(),
                    value: { decision: "quiet", reason: "unclear" },
                  }
                : {
                    outcome: "provider_error",
                    callId: randomUUID(),
                    status: 429,
                    retryable: true,
                    ...(next === "limit"
                      ? {}
                      : { retryAfterMs: next.limitFor }),
                  };
            }) as never,
          },
          clock: () => base + elapsed,
          sleep: async (ms) => {
            sleeps += 1;
            await asleep(sleeps);
            elapsed += ms;
          },
        });
        const run = await runJudgmentBatches({
          store: createPostgresJudgmentBatchStore(db),
          judge: createM1BatchJudge({
            judge,
            store: createPostgresM1JudgmentStore(db),
          }),
          logger: quiet,
          deadline: Number.POSITIVE_INFINITY,
          now: () => at(15 * SEC),
        });
        const records = (
          await client.query<{
            outcome: string;
            reason: string;
            attempts: number;
          }>("SELECT outcome, reason, attempts FROM conversation_judgments")
        ).rows;
        const batches = (
          await client.query<{ state: string; model_called: boolean }>(
            "SELECT state, model_called FROM judgment_batches",
          )
        ).rows;
        return { run, calls, records, batches, ended: () => elapsed };
      }

      test("429 after 429: each is waited, three of them, the second asking for no wait and so doubling the first's, and a retry-after of a minute, and the batch is judged on the call after them, 90 seconds after its first", async () => {
        await post(0);

        const judged = await judgedAt15s([
          "limit",
          "limit",
          { limitFor: MIN },
          "quiet",
        ]);

        expect(judged.calls).toEqual([15 * SEC, 25 * SEC, 45 * SEC, 105 * SEC]);
        expect(judged.records).toEqual([
          { outcome: "judged", reason: "unclear", attempts: 4 },
        ]);
        expect(judged.batches).toEqual([
          { state: "judged", model_called: true },
        ]);
        expect(await heldTs()).toEqual([]);
        expect(await crowded()).toEqual({});
      }, 60_000);

      test("429 after 429 till its newest post is three minutes old: the batch ends unjudged, its posts kept in the buffer for a catch-up a minute after, counted nowhere, with no judgment recorded, failed or other", async () => {
        const first = await post(0);
        const second = await post(0);

        const judged = await judgedAt15s([]);

        // A call after a wait twice the last, from ten seconds, the last
        // fifteen seconds before its time.
        expect(judged.calls).toEqual(
          [15, 25, 45, 85, 165].map((seconds) => seconds * SEC),
        );
        expect(judged.ended()).toBe(OVERHEARD_FRESH_MS);
        expect(judged.records).toEqual([]);
        expect(await heldTs()).toEqual([first, second]);
        expect(await crowded()).toEqual({});
        expect(await tally()).toEqual({ rateLimited: 0, unjudged: 0 });
        expect(judged.batches).toEqual([
          { state: "judged", model_called: true },
        ]);
        expect(judged.run).toEqual({ judged: 1, caughtUp: 0, failed: 0 });
        // The batch ended at the pass's 15 s.
        const store = createPostgresJudgmentBatchStore(db);
        expect(await store.closeNext({ now: at(74 * SEC) })).toBeNull();
        const caught = await store.closeNext({ now: at(75 * SEC) });
        // Received at once, they are in no set order.
        expect([caught?.outcome, tsOf(caught?.batch)?.sort()]).toEqual([
          "catch_up",
          [first, second],
        ]);
      }, 60_000);

      test("back from a 429 with ten called turns out, taken in its wait, the batch calls again at once and is judged, 10 seconds after its first call", async () => {
        await post(0);

        const judged = await judgedAt15s(["limit", "quiet"], async (nth) => {
          if (nth !== 1) return;
          for (let i = 0; i < 10; i += 1) await leased("called");
        });

        expect(judged.calls).toEqual([15 * SEC, 25 * SEC]);
        expect(judged.records).toEqual([
          { outcome: "judged", reason: "unclear", attempts: 2 },
        ]);
        expect(await crowded()).toEqual({});
      }, 60_000);

      test("a judging batch that waited is taken for dead only two minutes after its wait's end, not after its close: it is not failed while it waits, nor in the two minutes after its wait", async () => {
        const batches = createPostgresJudgmentBatchStore(db);
        const store = createPostgresM1JudgmentStore(db);
        await post(0);
        const closed = await batches.closeNext({ now: at(15 * SEC) });
        if (closed === null) throw new Error("no batch");
        const on = { batch: closed.batch.id };
        const state = async () =>
          (
            await client.query<{ state: string }>(
              "SELECT state FROM judgment_batches",
            )
          ).rows[0]?.state;

        // It waits till 170 s: past two minutes from its close at 15 s.
        await store.waiting(on, at(170 * SEC));
        await batches.closeNext({ now: at(140 * SEC) });
        expect(await state()).toBe("judging");
        expect(await store.waited(on, { now: at(170 * SEC) })).toBe(true);
        // From then it has two minutes.
        await batches.closeNext({ now: at(289 * SEC) });
        expect(await state()).toBe("judging");
        await batches.closeNext({ now: at(291 * SEC) });
        expect(await state()).toBe("failed");
      }, 60_000);
    });

    describe("a replica's passes while a batch's judgment waits on the provider's limit", () => {
      const LIMITED = "connection-limited";
      const FREE = "connection-free";
      const settle = (ms: number) =>
        new Promise((resolve) => setTimeout(resolve, ms));
      /** Whether `found` came true within `withinMs` of real time. */
      const until = async (
        found: () => boolean | Promise<boolean>,
        withinMs = 10 * SEC,
      ) => {
        const end = Date.now() + withinMs;
        while (!(await found())) {
          if (Date.now() >= end) return false;
          await settle(5);
        }
        return true;
      };
      /** Each batch's state, by its channel. */
      const states = async () =>
        Object.fromEntries(
          (
            await client.query<{ slack_channel_id: string; state: string }>(
              "SELECT slack_channel_id, state FROM judgment_batches",
            )
          ).rows.map((row) => [row.slack_channel_id, row.state]),
        );
      const records = async () =>
        (
          await client.query<{
            slack_channel_id: string;
            outcome: string;
            attempts: number;
          }>(
            "SELECT slack_channel_id, outcome, attempts FROM conversation_judgments ORDER BY 1",
          )
        ).rows;

      /** Another agent, on a release of its own, hearing a channel of its own. */
      async function otherAgent() {
        const agentId = randomUUID();
        const release = `rel-${randomUUID()}`;
        await client.query(
          withAdminTeam(`INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status,
            conversation_rollout, active_release_id, activation_revision)
           VALUES ($1, $2, $3, 'other', 'other', 'active', 'shadow', $4, 1)`),
          [agentId, WORKSPACE, randomUUID(), release],
        );
        await client.query(
          `INSERT INTO agent_releases (id, agent_id, version_id, card_sha256,
             repository_id, runtime_config_snapshot, effective_tools, policy_pins,
             ${RELEASE_SPEC_SQL_COLUMNS})
           VALUES ($1, $2, $3, $4, 'sample-app', '{}', '{}', '{}', ${releaseSpecSqlValues()})`,
          [release, agentId, randomUUID(), "b".repeat(64)],
        );
        return { agentId, ...(await listenTo("C0OTHER", agentId)) };
      }

      /**
       * A replica's runner, polling as the API does, over the real stores
       * and M1's real judge. The first agent's connection answers 429 while
       * `limit.on`, any other call a quiet. The runner's and the judge's
       * clock starts at the first pass and goes on by `advance` alone, which
       * ends the judge's sleeps in turn; the database's clock stands at the
       * start meanwhile, so a post due at a pass is dated back from it.
       * `calls`: the connection of each call and when it was made.
       */
      function replica() {
        let elapsed = 0;
        const limit = { on: true };
        const calls: [string, number][] = [];
        const asleep: { till: number; wake: () => void }[] = [];
        // The judgments begun and neither asleep nor ended.
        let awake = 0;
        const real = createM1Judge({
          gate: async () => true,
          bots: async () => {
            throw new Error("no post names anyone");
          },
          release: async (subject) => ({
            outcome: "ready",
            releaseId: RELEASE,
            connectionId: subject.agentId === AGENT ? LIMITED : FREE,
            model: "model",
            instructions: "",
          }),
          context: {
            assemble: async (_ref, input) => ({
              ...fitContext({ ...input, fragments: [] }),
              unreadable: 0,
              summaryVersion: 0,
            }),
          },
          executor: {
            run: (async (call: { connectionId: string }) => {
              calls.push([call.connectionId, elapsed]);
              return call.connectionId === LIMITED && limit.on
                ? {
                    outcome: "provider_error",
                    callId: randomUUID(),
                    status: 429,
                    retryable: true,
                  }
                : {
                    outcome: "answered",
                    callId: randomUUID(),
                    value: { decision: "quiet", reason: "unclear" },
                  };
            }) as never,
          },
          clock: () => base + elapsed,
          sleep: (ms) =>
            new Promise<void>((resolve) => {
              awake -= 1;
              asleep.push({
                till: elapsed + ms,
                wake: () => {
                  awake += 1;
                  resolve();
                },
              });
            }),
        });
        const judge: typeof real = {
          ...real,
          judge: async (subject, options) => {
            awake += 1;
            try {
              return await real.judge(subject, options);
            } finally {
              awake -= 1;
            }
          },
          catchUp: real.catchUp,
        };
        const polling = createM1JudgmentRunner({
          batches: createPostgresJudgmentBatchStore(db),
          store: createPostgresM1JudgmentStore(db),
          judge,
          logger: { info() {}, warn() {} },
          clock: () => base + elapsed,
          recheckMs: 5,
        }).start(10);
        /** Goes on to `ms`, each sleep due by then ended in turn. */
        const advance = async (ms: number) => {
          for (;;) {
            // Every judgment woken sleeps again, or has ended, first.
            await until(() => awake === 0);
            const next = asleep
              .filter((sleep) => sleep.till <= ms)
              .sort((a, b) => a.till - b.till)[0];
            if (next === undefined) break;
            asleep.splice(asleep.indexOf(next), 1);
            elapsed = Math.max(elapsed, next.till);
            next.wake();
          }
          elapsed = ms;
        };
        return {
          limit,
          calls,
          asleep,
          advance,
          /** Lets the judgment still waiting end, then stops the replica. */
          async end() {
            limit.on = false;
            await advance(10 * MIN);
            await polling.stop();
          },
        };
      }

      test("one connection answering 429 after 429: another agent's batch on another connection, due 35 seconds after the first of them and past the pass's 30 seconds, is judged in the pass that finds it, the first batch waiting still; once the limit is gone that one is judged too, on its fourth call", async () => {
        const other = await otherAgent();
        await post(-15 * SEC);
        const scene = replica();
        let found = false;
        let midway: unknown;
        try {
          // The first batch's first call, refused: its judgment waits.
          await until(() => scene.asleep.length === 1);
          await scene.advance(35 * SEC);
          await postIn(other, -15 * SEC);
          found = await until(
            async () => (await states())[other.channelId] === "judged",
            3 * SEC,
          );
          midway = {
            calls: [...scene.calls],
            states: await states(),
          };
          scene.limit.on = false;
          await scene.advance(70 * SEC);
          await until(async () => (await states())[CHANNEL] === "judged");
        } finally {
          await scene.end();
        }

        expect(found).toBe(true);
        expect(midway).toEqual({
          calls: [
            [LIMITED, 0],
            [LIMITED, 10 * SEC],
            [LIMITED, 30 * SEC],
            [FREE, 35 * SEC],
          ],
          states: { [CHANNEL]: "judging", [other.channelId]: "judged" },
        });
        expect(scene.calls.slice(4)).toEqual([[LIMITED, 70 * SEC]]);
        expect(await records()).toEqual([
          { slack_channel_id: CHANNEL, outcome: "judged", attempts: 4 },
          { slack_channel_id: other.channelId, outcome: "judged", attempts: 1 },
        ]);
        expect(await heldTs()).toEqual([]);
        expect(await crowded()).toEqual({});
      }, 60_000);

      test("with one connection's two channels both answered 429, another agent's post on another connection, there from before the pass, is judged in that pass on its one call and not crowded out: the two wait on in the line and end unjudged at three minutes, their posts kept", async () => {
        const other = await otherAgent();
        const second = await listenTo("C0SECOND");
        // The limited connection's two channels are taken first, the newest.
        const mine = await post(-16 * SEC);
        const secondTs = await postIn(second, -17 * SEC);
        await postIn(other, -18 * SEC);
        const scene = replica();
        let found = false;
        let midway: unknown;
        try {
          found = await until(
            async () => (await states())[other.channelId] === "judged",
            3 * SEC,
          );
          await until(() => scene.asleep.length === 2);
          midway = {
            calls: [...scene.calls].sort(),
            states: await states(),
          };
          await scene.advance(OVERHEARD_FRESH_MS - 16 * SEC);
          await until(async () => {
            const now = await states();
            return (
              now[CHANNEL] === "judged" && now[second.channelId] === "judged"
            );
          });
        } finally {
          await scene.end();
        }

        expect(found).toBe(true);
        expect(midway).toEqual({
          calls: [
            [FREE, 0],
            [LIMITED, 0],
            [LIMITED, 0],
          ],
          states: {
            [CHANNEL]: "judging",
            [second.channelId]: "judging",
            [other.channelId]: "judged",
          },
        });
        // The other agent's one call; the two channels' five each.
        expect(
          scene.calls.filter(([connection]) => connection === FREE),
        ).toEqual([[FREE, 0]]);
        expect(scene.calls).toHaveLength(1 + 2 * 5);
        expect(await records()).toEqual([
          { slack_channel_id: other.channelId, outcome: "judged", attempts: 1 },
        ]);
        expect(await heldTs()).toEqual([mine, secondTs]);
        expect(await crowded()).toEqual({});
      }, 60_000);

      test("left in the waiting line with 429 after 429, out of any pass, the batch still ends unjudged once its post is three minutes old: five calls, its post kept in the buffer, counted nowhere, no judgment recorded", async () => {
        const ts = await post(-15 * SEC);
        const scene = replica();
        let ended = false;
        try {
          await until(() => scene.asleep.length === 1);
          await scene.advance(OVERHEARD_FRESH_MS - 15 * SEC);
          ended = await until(
            async () => (await states())[CHANNEL] === "judged",
          );
        } finally {
          await scene.end();
        }

        expect(ended).toBe(true);
        expect(scene.calls).toEqual(
          [0, 10, 30, 70, 150].map((seconds) => [LIMITED, seconds * SEC]),
        );
        expect(await records()).toEqual([]);
        expect(await heldTs()).toEqual([ts]);
        expect(await crowded()).toEqual({});
      }, 60_000);
    });
  });

  describe("which channel's batch first, and which goes unjudged", () => {
    test("of two channels due, the one judged less in the last hour goes first, though the other has the newer message", async () => {
      const calmChannel = await listenTo("C0CALM");
      await judgedBefore(CHANNEL, 3);
      const busy = await post(5 * SEC);
      const calm = await postIn(calmChannel, 0);
      const store = createPostgresJudgmentBatchStore(db);

      const first = await store.closeNext({ now: at(20 * SEC) });
      const second = await store.closeNext({ now: at(20 * SEC) });

      expect([first?.batch.channelId, tsOf(first?.batch)]).toEqual([
        "C0CALM",
        [calm],
      ]);
      expect([second?.batch.channelId, tsOf(second?.batch)]).toEqual([
        CHANNEL,
        [busy],
      ]);
    });

    test("of two channels judged as often, the one with the newer message goes first", async () => {
      const newerChannel = await listenTo("C0NEWER");
      const older = await post(0);
      const newer = await postIn(newerChannel, 30 * SEC);
      const store = createPostgresJudgmentBatchStore(db);

      const first = await store.closeNext({ now: at(50 * SEC) });
      const second = await store.closeNext({ now: at(50 * SEC) });

      expect([first?.batch.channelId, tsOf(first?.batch)]).toEqual([
        "C0NEWER",
        [newer],
      ]);
      expect([second?.batch.channelId, tsOf(second?.batch)]).toEqual([
        CHANNEL,
        [older],
      ]);
    });

    test("a message an earlier release held back in a rate-limited batch, past 3 minutes, is caught up: not judged, not counted crowded out", async () => {
      const judge = fakeJudge();
      const over = await post(0);
      const limited = randomUUID();
      await client.query(
        `INSERT INTO judgment_batches (id, workspace_id, agent_id,
          conversation_id, slack_team_id, slack_channel_id, release_id, state,
          closed_at, ended_at)
         SELECT $1, $2, $3, c.id, $4, $5, $6, 'rate_limited', $7, $7
         FROM conversations c
         WHERE c.agent_id = $3 AND c.kind = 'channel' AND c.channel_id = $5`,
        [
          limited,
          WORKSPACE,
          AGENT,
          TEAM,
          CHANNEL,
          RELEASE,
          at(15 * SEC).toISOString(),
        ],
      );
      await client.query(
        "UPDATE conversation_inputs SET judgment_batch_id = $1 WHERE slack_ts = $2",
        [limited, over],
      );

      expect(await pass(judge.judge, OVERHEARD_FRESH_MS + 1 * SEC)).toEqual({
        judged: 0,
        caughtUp: 1,
        failed: 0,
      });
      expect(tsOf(judge.caughtUp[0])).toEqual([over]);
      expect(judge.judged).toEqual([]);
      expect(await heldTs()).toEqual([]);
      expect(await crowded()).toEqual({});
      expect(await tally()).toEqual({ rateLimited: 0, unjudged: 0 });
    });
  });

  describe("a catch-up and the buffer's disk", () => {
    const hundred = "x".repeat(100);

    /** The database, its first statement failing: the size is not read. */
    function sizeUnread(): Database {
      let failed = false;
      return new Proxy(db, {
        get(target, key) {
          const value = Reflect.get(target, key, target);
          if (key === "execute" && !failed) {
            failed = true;
            return () => Promise.reject(new Error("statement timeout"));
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }

    test("a backlog past 3 minutes, posts that would have made five batches, is caught up in one batch, none judged", async () => {
      const judge = fakeJudge();
      const posted: string[] = [];
      for (let n = 0; n < 5; n++) posted.push(await post(n * 20 * SEC));

      expect(
        await pass(judge.judge, 80 * SEC + OVERHEARD_FRESH_MS + 1 * SEC),
      ).toEqual({ judged: 0, caughtUp: 1, failed: 0 });
      expect(judge.caughtUp.map((batch) => tsOf(batch))).toEqual([posted]);
      expect(judge.judged).toHaveLength(0);
      expect(await heldTs()).toEqual([]);
    });

    test("past half the disk setting a channel's fresh posts are caught up at once, not judged; the half moves with the setting", async () => {
      const store = createPostgresJudgmentBatchStore(db);
      const first = await post(0, hundred);
      const second = await post(1 * SEC, hundred);

      expect(
        await store.closeNext({ now: at(2 * SEC), diskBytes: 401 }),
      ).toBeNull();
      const caught = await store.closeNext({
        now: at(2 * SEC),
        diskBytes: 400,
      });
      expect([caught?.outcome, tsOf(caught?.batch)]).toEqual([
        "catch_up",
        [first, second],
      ]);
    });

    test("past the whole disk setting the oldest overheard posts go unread till the buffer is back under, counted unjudged; the point moves with the setting", async () => {
      await post(0, hundred);
      const second = await post(1 * SEC, hundred);
      const third = await post(2 * SEC, hundred);
      const dry = async (diskBytes: number) =>
        (
          await purgeJudgmentBuffer(db, {
            limit: 100,
            dryRun: true,
            now: at(3 * SEC),
            diskBytes,
          })
        ).diskDropped;

      expect([await dry(300), await dry(200), await dry(100)]).toEqual([
        0, 1, 2,
      ]);
      expect(
        await purgeJudgmentBuffer(db, {
          limit: 100,
          dryRun: false,
          now: at(3 * SEC),
          diskBytes: 200,
        }),
      ).toEqual({
        expired: 0,
        unjudged: 0,
        unlistened: 0,
        diskDropped: 1,
        diskRead: true,
        batches: 0,
      });
      expect(await heldTs()).toEqual([second, third]);
      expect(await tally()).toEqual({ rateLimited: 0, unjudged: 1 });
    });

    test("when the buffer's size cannot be read, no post goes for the disk", async () => {
      const posted = [
        await post(0, hundred),
        await post(1 * SEC, hundred),
        await post(2 * SEC, hundred),
      ];

      expect(
        await purgeJudgmentBuffer(sizeUnread(), {
          limit: 100,
          dryRun: false,
          now: at(3 * SEC),
          diskBytes: 1,
        }),
      ).toEqual({
        expired: 0,
        unjudged: 0,
        unlistened: 0,
        diskDropped: 0,
        diskRead: false,
        batches: 0,
      });
      expect(await heldTs()).toEqual(posted);
      expect(await tally()).toEqual({ rateLimited: 0, unjudged: 0 });
    });

    test("past the whole disk setting the posts of a batch being judged stay", async () => {
      const store = createPostgresJudgmentBatchStore(db);
      const judging = await post(0, hundred);
      expect((await store.closeNext({ now: at(15 * SEC) }))?.outcome).toBe(
        "judging",
      );
      await post(16 * SEC, hundred);
      await post(17 * SEC, hundred);

      expect(
        (
          await purgeJudgmentBuffer(db, {
            limit: 100,
            dryRun: false,
            now: at(18 * SEC),
            diskBytes: 1,
          })
        ).diskDropped,
      ).toBe(2);
      expect(await heldTs()).toEqual([judging]);
      expect(await tally()).toEqual({ rateLimited: 0, unjudged: 2 });
    });

    test("a catch-up's posts removed with no line, as their channel went, are counted unjudged; removed under a line, none is", async () => {
      const batches = createPostgresJudgmentBatchStore(db);
      const store = createPostgresM1JudgmentStore(db);
      const catchUpAt = async (ms: number) => {
        const closed = await batches.closeNext({ now: at(ms) });
        if (closed?.outcome !== "catch_up") throw new Error("no catch-up");
        return closed.batch;
      };
      const idsOf = (batch: JudgmentBatch) =>
        batch.inputs.map((input) => input.inputId);

      await post(0);
      await post(1 * SEC);
      const read = await catchUpAt(OVERHEARD_FRESH_MS + 2 * SEC);
      expect(await store.dropCaughtUp(read, idsOf(read))).toBe(2);
      await batches.finish(read.id, { modelCalled: false, left: [] });
      expect(await heldTs()).toEqual([]);
      expect(await tally()).toEqual({ rateLimited: 0, unjudged: 0 });

      await post(10 * MIN);
      const gone = await post(10 * MIN + 1 * SEC);
      const unread = await catchUpAt(10 * MIN + OVERHEARD_FRESH_MS + 2 * SEC);
      const [first] = idsOf(unread);
      if (first === undefined) throw new Error("no post");
      expect(
        await store.dropCaughtUp(unread, [first], { unjudged: true }),
      ).toBe(1);
      expect(await heldTs()).toEqual([gone]);
      expect(await tally()).toEqual({ rateLimited: 0, unjudged: 1 });
    });
  });
});
