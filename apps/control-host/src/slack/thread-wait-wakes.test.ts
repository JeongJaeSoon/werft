// A wait from the turn that arms it in a channel's thread to its end: the
// tool, the read's record, the Slack role's pass, and the woken turn's lease
// and report are the real ones. GitHub's answers and Slack's are stand-ins.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationRuntimeId,
  type ConversationTurnLeaseId,
  type SessionId,
  SLACK_NOTICE_MESSAGES,
  scopesForRole,
  USER_LOCALE_VALUES,
  type WaitId,
  type WebSessionId,
} from "@werft-ai/contracts";
import {
  CONVERSATION_WAIT_TOOL,
  type ConversationWaitToolArgs,
} from "@werft-ai/contracts/conversation-waits";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  followUpHeld,
  followUpPost,
  followUpTurn,
} from "@werft-ai/db/testing/follow-ups";
import { teamPerson } from "@werft-ai/db/testing/people";
import { resumedSession, sendInput } from "@werft-ai/db/testing/sessions";
import {
  armedWait,
  checksSeen,
  type WaitWorld,
} from "@werft-ai/db/testing/waits";
import {
  callerFor,
  createConversationWaitTool,
  type LinkedSurfaceKind,
  runReplyJudgments,
  type WaitReading,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  type HeldTurn,
  MINUTE,
  REPLY,
  SPAWN,
  type Thread,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";
import { slackThreadWaitWakes } from "./thread-wait-wakes.ts";

const REPOSITORY = "acme/api";
const FAILED = { outcome: "failed", reason: "engine_failed" } as const;

let w: WokenTurnWorld;
/** Of a connected tool's use, and of calling the agent as a wait wakes it. */
let sharing: "internal" | "external" | null;
let calling: "internal" | "external";
let membership: "member" | "not_member" | "unconfirmed";
let repositories: string[];
/** What Slack says a writer nothing is known of is, and whom it was asked of. */
let kindNow: LinkedSurfaceKind;
let askedOf: string[];

beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  sharing = "internal";
  calling = "internal";
  membership = "member";
  repositories = [REPOSITORY];
  kindNow = "member";
  askedOf = [];
}, 60_000);

afterEach(async () => {
  await w.client.close();
});

const ARGS = {
  action: "wait",
  for: "pr_checks",
  pull_request_number: 412,
  note: "say what the checks say",
} satisfies ConversationWaitToolArgs;

/** The wait tool as the API answers it, called by a turn's lease. */
const callTool = (held: HeldTurn, args: ConversationWaitToolArgs = ARGS) =>
  createConversationWaitTool({
    store: schema.createPostgresConversationReadToolStore(w.db),
    waits: schema.createPostgresConversationWaitStore(w.db),
    sharingOf: async () => sharing,
    timeZoneOf: async () => null,
    budgets: schema.createPostgresAgentBudgetStore(w.db),
    repositories: {
      conversationRepositories: async () => ({
        repositories: repositories.map((id) => {
          const [owner, name] = id.split("/");
          return { id, repo: { owner, name } };
        }),
      }),
    } as never,
    reader: {
      readToArmAsAgent: async () => ({
        kind: "not_yet",
        againInMs: MINUTE,
        baseline: {},
        ignored: [],
      }),
    } as never,
  }).call({
    turnId: held.turnId,
    leaseId: held.leaseId as ConversationTurnLeaseId,
    runtimeId: held.runtimeId as ConversationRuntimeId,
    args,
  });

/** What the tool answers a turn the person called in the thread. */
async function askedToWait(thread: Thread, args?: ConversationWaitToolArgs) {
  const asked = await w.askedTurn(thread.topicId);
  const { holder, release } = await followUpHeld(w.db, asked.turnId);
  const answer = await callTool({ ...holder, turnId: asked.turnId }, args);
  await release();
  await w.answered(asked.turnId);
  return { ...asked, answer };
}

async function waitingThread() {
  const thread = await w.newThread();
  const asked = await askedToWait(thread);
  expect(asked.answer).toMatchObject({ outcome: "waiting" });
  return { thread, asked };
}

/** The API's read of what is waited for, its time come. */
async function reads(reading: WaitReading = checksSeen(["build"])) {
  await w.client.query(
    `UPDATE agent_waits SET next_check_at = now() - interval '1 second'
     WHERE state = 'waiting' AND next_check_at IS NOT NULL`,
  );
  const store = schema.createPostgresWaitReadStore(w.db);
  const due = await store.claimDue({ limit: 10, leaseMs: MINUTE });
  for (const wait of due) await store.record(wait, reading);
  return due.length;
}

/** One pass of the Slack role over the thread waits. */
const pass = () =>
  slackThreadWaitWakes({
    db: w.db,
    secretKey: w.secretKey,
    catalog: w.catalog,
    door: {
      membership: async () => membership,
      slackMembership: async () => membership,
    },
    // What GitHub said is a connected tool's; a reply only calls the agent.
    sharingOf: async (_channel, use) => (use === "tools" ? sharing : calling),
    logger: w.logger,
    claimMs: MINUTE,
    repositoriesOf: async () =>
      repositories.map((id) => ({ id, repo: {} as never })),
    kinds: {
      ask: async ({ slackUserId }) => {
        askedOf.push(slackUserId);
        return kindNow;
      },
    },
  })({ limit: 10, deadline: Date.now() + 30_000 });

/** Leaves whoever asks in the channel `repository` alone, as an admin's save writes it. */
async function limitTo(repository: string) {
  const { agentId, workspaceId } = w.world;
  await w.db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId, scope: "workspace" });
  await w.db.insert(schema.agentCallerLimits).values({
    agentId,
    workspaceId,
    targetKind: "channel",
    channelId: FOLLOW_UP_CHANNEL,
    repositories: [repository],
  });
}

const QUIET = { queued: 0, waiting: 0, held: 0, ended: 0, failed: 0 };

const waits = async () =>
  (
    await w.client.query<{
      state: string;
      held_reason: string | null;
      end_reason: string | null;
      note: string | null;
    }>(
      `SELECT state, held_reason, end_reason, note FROM agent_waits
       ORDER BY created_at`,
    )
  ).rows;

/** What Werft itself said in the thread, in order. */
const said = async (thread: Thread) =>
  (
    await w.client.query<{ text: string }>(
      `SELECT body ->> 'text' AS text FROM slack_outbox
       WHERE thread_ts = $1 AND kind = 'failure_notice' ORDER BY created_at`,
      [thread.threadTs],
    )
  ).rows.map(({ text }) => text);

const turnCount = async () =>
  (
    await w.client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM conversation_turns WHERE requester_kind = 'agent'",
    )
  ).rows[0]?.n;

describe("a wait armed in a thread", () => {
  test("wakes the agent there once when its thing happens, and ends when that turn is done", async () => {
    const { thread, asked } = await waitingThread();
    expect(await said(thread)).toHaveLength(1);
    // Nothing seen yet: nothing to do.
    expect(await pass()).toEqual(QUIET);
    expect(await reads()).toBe(1);
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
    // Neither a pass again nor a read again wakes it twice.
    expect(await reads()).toBe(0);
    expect(await pass()).toEqual(QUIET);
    // Nor another replica's pass that listed the wait before it woke.
    const [{ id }] = (
      await w.client.query<{ id: WaitId }>("SELECT id FROM agent_waits")
    ).rows as [{ id: WaitId }];
    expect(
      await schema.createPostgresThreadWaitWakes(w.db).judge({
        workspaceId: w.world.workspaceId,
        waitId: id,
        block: null,
        asker: "member",
        sharing: "internal",
        turn: null,
        repositoryStands: true,
      }),
    ).toEqual({ outcome: "gone" });
    const { turn, turnId } = await w.runNext(REPLY);
    expect(turn.wait_tools).toEqual([CONVERSATION_WAIT_TOOL]);
    expect(turn.follow_up_tools).toBeUndefined();
    expect(turn.input.text).toContain("say what the checks say");
    expect(turn.input.text).toContain("build");
    expect(turnId).not.toBe(asked.turnId);
    await w.endings();
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    expect(await waits()).toEqual([
      expect.objectContaining({ state: "ended", end_reason: "done" }),
    ]);
    expect(await pass()).toEqual(QUIET);
    expect(await turnCount()).toBe(1);
    // Its own end says nothing: the reply did.
    expect(await said(thread)).toHaveLength(1);
  });

  test("the audit log says who had which agent wait, and in which conversation", async () => {
    const { asked } = await waitingThread();
    const { items } = await schema
      .createPostgresAuditLogReader(w.db)
      .page(w.world.workspaceId, { action: "arm_wait" }, undefined, 10);
    const [turn] = (
      await w.client.query<{ conversation_id: string }>(
        "SELECT conversation_id FROM conversation_turns WHERE id = $1",
        [asked.turnId],
      )
    ).rows;
    const [wait] = (
      await w.client.query<{ asked_by_kind: string; asked_by_id: string }>(
        "SELECT asked_by_kind, asked_by_id FROM agent_waits",
      )
    ).rows;
    expect(wait?.asked_by_kind).toBe("user");
    expect(items).toEqual([
      expect.objectContaining({
        actor: expect.objectContaining({
          user_id: wait?.asked_by_id,
          agent_id: w.world.agentId,
        }),
        target: { kind: "conversation", id: turn?.conversation_id },
      }),
    ]);
  });

  test("the turn it wakes says what a search found for the one that armed it", async () => {
    const { asked } = await waitingThread();
    const foundAt = "2026-12-03T04:12:00.000Z";
    await w.client.query(
      `INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
         channel_id, channel_name, method, posts, read_at)
       VALUES ($1, $2, 'C0PRODUCT', 'product', 'search', 3, $3)`,
      [asked.turnId, FOLLOW_UP_TEAM, foundAt],
    );
    await reads();
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
    const { rows } = await w.client.query<{ found: unknown }>(
      "SELECT found_by_search AS found FROM conversation_turns WHERE requester_kind = 'agent'",
    );
    expect(rows).toEqual([
      {
        found: {
          history: [],
          search: [{ id: "C0PRODUCT", name: "product" }],
          found_at: foundAt,
        },
      },
    ]);
  });

  test("goes on when the turn it woke waits again, for the person who asked first and to the same end date", async () => {
    await waitingThread();
    const ends = () =>
      w.client
        .query<{ expires_at: Date; asked_by_id: string }>(
          "SELECT expires_at, asked_by_id FROM agent_waits",
        )
        .then(({ rows }) => rows);
    const [first] = await ends();
    await reads();
    await pass();
    await w.runNext(REPLY, async (held) =>
      expect(
        await callTool(held, {
          ...ARGS,
          until: new Date(Date.now() + 20 * 86_400_000).toISOString(),
        }),
      ).toMatchObject({ outcome: "waiting" }),
    );
    await w.endings();
    expect(await pass()).toEqual(QUIET);
    expect(await ends()).toEqual([first as NonNullable<typeof first>]);
    expect(first?.asked_by_id).toBe(w.person.userId);
    expect((await waits())[0]?.state).toBe("waiting");
  });

  test("stops at the same failure three times over and says so once; the person writing there starts it again", async () => {
    const { thread } = await waitingThread();
    for (let time = 1; time <= 2; time += 1) {
      await reads();
      expect(await pass()).toEqual({ ...QUIET, queued: 1 });
      await w.runNext(REPLY, (held) => callTool(held));
      await w.endings();
    }
    const before = (await said(thread)).length;
    await reads();
    expect(await pass()).toEqual({ ...QUIET, held: 1 });
    expect(await waits()).toEqual([
      expect.objectContaining({ state: "held", held_reason: "same_failure" }),
    ]);
    expect(await pass()).toEqual(QUIET);
    const lines = await said(thread);
    expect(lines).toHaveLength(before + 1);
    expect(lines.at(-1)).toStartWith("<@U0ASKER> ");
    await followUpPost(w.db, w.world, {
      threadTs: thread.threadTs,
      agoMs: -1_000,
    });
    expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
    await reads();
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
  });

  // One failed check, read again after each turn, is no failure of its own.
  test.each([
    ["passed", []],
    ["failed", ["build"]],
  ])(
    "is tried again after a turn that failed, and stops at the third, the checks having %s",
    async (_, failed) => {
      await waitingThread();
      let turns = 0;
      for (;;) {
        await reads(checksSeen(failed));
        const did = await pass();
        if (did.held === 1) break;
        expect(did).toEqual({ ...QUIET, queued: 1 });
        turns += 1;
        expect(turns).toBeLessThan(5);
        await w.runNext(FAILED);
        await w.endings();
        expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
      }
      expect(turns).toBe(3);
      expect(await waits()).toEqual([
        expect.objectContaining({ state: "held", held_reason: "same_failure" }),
      ]);
      // Nothing is left to be tried again but by the wait.
      const kept = await w.client.query(
        "SELECT 1 FROM conversation_turn_queue WHERE input_kept_until IS NOT NULL",
      );
      expect(kept.rows).toEqual([]);
    },
  );

  test("without a budget it stops and says so, and goes on by itself once there is one", async () => {
    const { thread } = await waitingThread();
    const setBudget = (costUsd: number) =>
      schema.createPostgresAgentBudgetStore(w.db).set({
        workspaceId: w.world.workspaceId,
        agentId: w.world.agentId,
        limit: { costUsd },
        principal: w.admin,
        receiptId: randomUUID(),
        agentAdmins: false,
      });
    await setBudget(0);
    await reads();
    expect(await pass()).toEqual({ ...QUIET, held: 1 });
    expect(await waits()).toEqual([
      expect.objectContaining({ state: "held", held_reason: "budget" }),
    ]);
    expect((await said(thread)).at(-1)).toStartWith("<@U0ASKER> ");
    expect(await pass()).toEqual(QUIET);
    await setBudget(10);
    expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
    await reads();
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
  });

  test("past its end date it ends, and the thread is told once", async () => {
    const { thread } = await waitingThread();
    await w.client.query(
      "UPDATE agent_waits SET created_at = now() - interval '8 days', expires_at = now() - interval '1 second'",
    );
    expect(await reads()).toBe(0);
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    expect((await waits())[0]?.end_reason).toBe("expired");
    expect(await said(thread)).toHaveLength(2);
    expect(await pass()).toEqual(QUIET);
  });

  /** A person turns the only wait off. */
  async function turnedOff() {
    const { rows } = await w.client.query<{ id: string }>(
      "SELECT id FROM agent_waits",
    );
    const off = await schema.createPostgresWaitListStore(w.db).cancelAudited(
      {
        workspaceId: w.world.workspaceId as never,
        id: rows[0]?.id as never,
      },
      { principal: w.admin, receiptId: randomUUID() },
    );
    expect(off?.wait.endReason).toBe("cancelled_by_person");
    return off;
  }

  test("is none for the reviews its thread's task goes on with already, and one for another pull request's", async () => {
    const { thread } = await waitingThread();
    await reads();
    await pass();
    await w.runNext(SPAWN);
    await w.endings();
    await pass();
    const { rows } = await w.client.query<{ id: SessionId }>(
      "SELECT id FROM sessions",
    );
    const sessionId = rows[0]?.id as SessionId;
    const following = await armedWait(
      w.db,
      { ...w.world, sessionId, asker: w.admin } as unknown as WaitWorld,
      {
        target: {
          kind: "pr_review",
          repositoryId: REPOSITORY,
          pullRequestNumber: 412,
        },
        note: null,
        followsReviews: true,
      },
    );
    const review = { ...ARGS, for: "pr_review" } as const;
    expect((await askedToWait(thread, review)).answer).toEqual({
      outcome: "refused",
      reason: "task_follows_reviews",
    });
    const other = { ...review, pull_request_number: 413 };
    expect((await askedToWait(thread, other)).answer).toMatchObject({
      outcome: "waiting",
    });
    await w.client.query(
      `UPDATE agent_waits SET state = 'ended', end_reason = 'cancelled_by_person',
         ended_at = now() WHERE id = $1`,
      [following],
    );
    expect((await askedToWait(thread, review)).answer).toMatchObject({
      outcome: "waiting",
    });
  });

  test("turned off while its turn is in line, that turn never runs and nothing is said", async () => {
    const { thread } = await waitingThread();
    await reads();
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
    expect(await turnedOff()).toMatchObject({ turnGoesOn: false });
    await expect(w.runNext(REPLY)).rejects.toThrow("no turn is in line");
    await w.endings();
    expect(await pass()).toEqual(QUIET);
    expect(await said(thread)).toHaveLength(1);
    const { rows } = await w.client.query(
      "SELECT state, end_reason, decision FROM conversation_turns WHERE requester_kind = 'agent'",
    );
    expect(rows).toEqual([
      { state: "no_decision", end_reason: "interrupted", decision: null },
    ]);
  });

  test("turned off once its turn decided, its answer still comes until that turn's end is done", async () => {
    await waitingThread();
    await reads();
    await pass();
    await w.runNext(REPLY);
    expect(await turnedOff()).toMatchObject({ turnGoesOn: true });
  });

  test("turned off after its turn answered, nothing is left to come", async () => {
    await waitingThread();
    await reads();
    await pass();
    await w.runNext(REPLY);
    await w.endings();
    expect(await turnedOff()).toMatchObject({ turnGoesOn: false });
  });

  test("turned off while its turn runs, that turn waits no more and nothing follows", async () => {
    await waitingThread();
    await reads();
    await pass();
    await w.runNext(REPLY, async (held) => {
      expect(await turnedOff()).toMatchObject({ turnGoesOn: true });
      expect(await callTool(held)).toEqual({
        outcome: "refused",
        reason: "cancelled_by_person",
      });
    });
    await w.endings();
    expect(await pass()).toEqual(QUIET);
    expect(await waits()).toEqual([
      expect.objectContaining({
        state: "ended",
        end_reason: "cancelled_by_person",
      }),
    ]);
  });
});

describe("a wait for a reply in its thread", () => {
  const FOR_REPLY = {
    action: "wait",
    for: "slack_reply",
    note: "go on with what they answer",
  } satisfies ConversationWaitToolArgs;

  async function waitingForReply() {
    const thread = await w.newThread();
    const { answer } = await askedToWait(thread, FOR_REPLY);
    expect(answer).toMatchObject({ outcome: "waiting" });
    return thread;
  }
  const post = (
    thread: Thread,
    by: Partial<Parameters<typeof followUpPost>[2]> = {},
  ) =>
    followUpPost(w.db, w.world, { threadTs: thread.threadTs, agoMs: 0, ...by });
  const drops = async () =>
    (
      await w.client.query<{ reason: string }>(
        "SELECT reason FROM inbound_events WHERE state = 'dropped' ORDER BY received_at",
      )
    ).rows.map(({ reason }) => reason);

  test("wakes the agent once when a member replies there, GitHub never read, and ends with that turn", async () => {
    const thread = await waitingForReply();
    expect(await said(thread)).toEqual([expect.stringContaining("replies")]);
    // What was written before the wait, and in another thread, is no reply.
    await post(thread, { agoMs: MINUTE });
    await post(await w.newThread());
    expect(await reads()).toBe(0);
    expect(await pass()).toEqual(QUIET);
    await post(thread);
    await post(thread);
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
    expect(await pass()).toEqual(QUIET);
    const { turn } = await w.runNext(REPLY);
    expect(turn.input.text).toContain("Someone replied in the thread");
    expect(turn.input.text).toContain(FOR_REPLY.note);
    expect(turn.input.text).not.toContain("GitHub");
    await w.endings();
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    expect((await waits())[0]?.end_reason).toBe("done");
    expect(await turnCount()).toBe(1);
  });

  test("waits for the next reply when the turn it woke waits again", async () => {
    const thread = await waitingForReply();
    await post(thread);
    await pass();
    await w.runNext(REPLY, async (held) =>
      expect(await callTool(held, FOR_REPLY)).toMatchObject({
        outcome: "waiting",
      }),
    );
    await w.endings();
    expect(await pass()).toEqual(QUIET);
    await post(thread);
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
  });

  test("a bot's post wakes nothing; a guest's and an outsider's are recorded as no person's, and a member's after them wakes", async () => {
    const thread = await waitingForReply();
    await post(thread, { fromBot: true, author: "U0ROBOT" });
    expect(await pass()).toEqual(QUIET);
    expect(await drops()).toEqual([]);
    for (const kind of ["guest", "external"] as const) {
      kindNow = kind;
      await post(thread, { author: `U0${kind}` });
      expect(await pass()).toEqual(QUIET);
    }
    expect(await drops()).toEqual(["not_a_person", "not_a_person"]);
    expect(await turnCount()).toBe(0);
    await post(thread);
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
    // Slack is asked only of whoever nothing is known of.
    expect(askedOf).toEqual(["U0guest", "U0external"]);
  });

  test("while Slack cannot say who wrote it, it wakes nothing and stays", async () => {
    const thread = await waitingForReply();
    await post(thread, { author: "U0NEW" });
    for (const unsure of ["unconfirmed", "unreadable"] as const) {
      kindNow = unsure;
      expect(await pass()).toEqual(QUIET);
    }
    expect((await waits())[0]?.state).toBe("waiting");
    kindNow = "member";
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
  });

  test("a reply that calls the agent gets the one turn it called, and the wait ends with no turn more", async () => {
    const thread = await waitingForReply();
    await post(thread, { unread: true });
    // The mention is not looked at yet: it may be one that calls a turn.
    expect(await pass()).toEqual(QUIET);
    const { turnId } = await w.askedTurn(thread.topicId);
    await w.answered(turnId);
    await w.client.query(
      "UPDATE slack_inbound_events SET status = 'processed'",
    );
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    expect((await waits())[0]?.end_reason).toBe("done");
    expect(await drops()).toEqual(["already_a_turn"]);
    expect(await turnCount()).toBe(0);
  });

  test.each([["quiet", 1] as const, ["speak", 0] as const])(
    "a reply still judged for a turn of its own waits for that; judged %s, the wait wakes %d turn",
    async (decision, queued) => {
      const thread = await waitingForReply();
      const ts = w.nextTs();
      await post(thread);
      const held = await w.db.transaction((tx) =>
        schema.holdBufferedInput(
          tx,
          {
            workspaceId: w.world.workspaceId,
            agentId: w.world.agentId,
            teamId: FOLLOW_UP_TEAM,
          },
          {
            topicId: thread.topicId,
            channelId: FOLLOW_UP_CHANNEL,
            ts,
            buffered: { body: "it is the second one", slackUserId: "U0ASKER" },
            judgment: "m1_engaged",
          },
        ),
      );
      expect(held.outcome).toBe("held");
      expect(await pass()).toEqual(QUIET);
      const { judged } = await runReplyJudgments({
        store: schema.createPostgresM1JudgmentStore(w.db),
        judge: {
          judge: async (subject) => ({
            record: {
              verdict: { outcome: "judged", decision, reason: "needs_agent" },
              refs: subject.posts.map((each) => each.ts),
              sources: { keys: [], overflow: false },
              releaseId: null,
              callKey: `${subject.key}:m1` as never,
              attempts: 1,
              summary: null,
              target: decision === "speak" ? ts : null,
            },
            left: [],
            modelCalled: true,
          }),
        },
        logger: w.logger,
        deadline: Number.POSITIVE_INFINITY,
      });
      expect(judged).toBe(1);
      expect(await pass()).toEqual({ ...QUIET, queued });
    },
  );

  test("the same reply wakes it again after a turn that failed, and it stops when they keep failing", async () => {
    const thread = await waitingForReply();
    await post(thread);
    for (let turns = 1; turns <= 3; turns += 1) {
      expect(await pass()).toEqual({ ...QUIET, queued: 1 });
      await w.runNext(FAILED);
      await w.endings();
      expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
    }
    expect(await pass()).toEqual({ ...QUIET, held: 1 });
    expect(await waits()).toEqual([
      expect.objectContaining({ state: "held", held_reason: "same_failure" }),
    ]);
  });

  test("[보안] as it wakes, the channel and the person who asked are asked of again", async () => {
    const shared = await waitingForReply();
    await post(shared);
    calling = "external";
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    calling = "internal";
    // Another organization came into it since the wait was set.
    const since = await waitingForReply();
    await post(since);
    const sharedAt = (at: string) =>
      w.client.query(
        `UPDATE surface_bindings SET external_shared = true, shared_since = ${at}`,
      );
    await sharedAt("now()");
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    await sharedAt("now() - interval '1 year'");
    const deactivated = await waitingForReply();
    await post(deactivated);
    await w.client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [w.person.userId],
    );
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    expect((await waits()).map((wait) => wait.end_reason)).toEqual([
      "channel_shared",
      "channel_shared",
      "asker_gone",
    ]);
    expect(await turnCount()).toBe(0);
    for (const thread of [shared, since, deactivated]) {
      expect(await said(thread)).toHaveLength(2);
    }
  });

  test("with no reply by its end date it ends and says so; taken back, a reply wakes nothing", async () => {
    const thread = await waitingForReply();
    await w.client.query(
      "UPDATE agent_waits SET created_at = now() - interval '8 days', expires_at = now() - interval '1 second'",
    );
    await post(thread);
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    expect((await said(thread)).at(-1)).toContain("No one replied");
    const other = await waitingForReply();
    const { answer } = await askedToWait(other, {
      action: "cancel",
      for: "slack_reply",
    });
    expect(answer).toEqual({ outcome: "cancelled" });
    await post(other);
    expect(await pass()).toEqual(QUIET);
    expect(await turnCount()).toBe(0);
  });
});

describe("an emergency stop", () => {
  const STOPPED = { state: "held", held_reason: "emergency_stopped" };
  const FOR_REPLY = {
    action: "wait",
    for: "slack_reply",
    note: "go on with what they answer",
  } satisfies ConversationWaitToolArgs;
  const WHAT = ["agent", "channel", "workspace"] as const;

  /** The product's own stop of one of them, made or lifted. */
  async function emergency(
    what: (typeof WHAT)[number],
    turn: "stop" | "lift",
  ): Promise<void> {
    const { workspaceId, agentId } = w.world;
    const by = { principal: w.admin, workspaceId, reason: "a leak suspected" };
    const stop = turn === "stop";
    let did: { outcome: string };
    if (what === "agent") {
      const store = schema.createPostgresAgentEmergencyStopStore(w.db);
      const at = { ...by, agentId };
      did = await (stop ? store.stop(at) : store.reenable(at));
    } else if (what === "workspace") {
      const store = schema.createPostgresWorkspaceEmergencyStopStore(w.db);
      const at = { ...by, actorUserId: w.admin.actor?.userId as string };
      did = await (stop ? store.stop(at) : store.reenable(at));
    } else {
      const store = schema.createPostgresSurfaceBindingStore(w.db);
      const at = { ...by, agentId, bindingId: w.place.bindingId };
      did = await (stop ? store.emergencyStop(at) : store.endEmergencyStop(at));
    }
    expect(["stopped", "reenabled", "ended"]).toContain(did.outcome);
  }

  /** `by` calls the agent in the thread, and it answers. */
  async function called(
    thread: Thread,
    by?: Parameters<WokenTurnWorld["askedTurn"]>[1],
  ) {
    const { turnId } = await w.askedTurn(thread.topicId, by);
    await w.answered(turnId);
  }
  const replies = (thread: Thread) =>
    followUpPost(w.db, w.world, { threadTs: thread.threadTs, agoMs: 0 });
  const mergedSeen: WaitReading = {
    kind: "happened",
    seen: { kind: "pr_merged", pullRequestNumber: 412 },
    facts: { merged: true },
    baseline: {},
    ignored: [],
  };

  test.each([...WHAT])(
    "of the %s holds the thread's waits past its end, until a person calls the agent there; what finished meanwhile wakes one turn",
    async (what) => {
      const thread = await w.newThread();
      await askedToWait(thread, { ...ARGS, for: "pr_merged" });
      await emergency(what, "stop");
      expect(await waits()).toEqual([expect.objectContaining(STOPPED)]);
      const lines = await said(thread);
      expect(await reads(mergedSeen)).toBe(0);
      expect(await pass()).toEqual(QUIET);
      await emergency(what, "lift");
      expect(await reads(mergedSeen)).toBe(0);
      expect(await pass()).toEqual(QUIET);
      // A post that calls no one lifts nothing.
      await replies(thread);
      expect(await pass()).toEqual(QUIET);
      expect(await waits()).toEqual([expect.objectContaining(STOPPED)]);

      const { turnId } = await w.askedTurn(thread.topicId);
      // What the person asked for is done first.
      expect(await pass()).toEqual(QUIET);
      await w.answered(turnId);
      expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
      expect(await waits()).toEqual([
        expect.objectContaining({ state: "waiting", held_reason: null }),
      ]);
      expect(await reads(mergedSeen)).toBe(1);
      expect(await pass()).toEqual({ ...QUIET, queued: 1 });
      expect(await pass()).toEqual(QUIET);
      expect(await turnCount()).toBe(1);
      expect(await said(thread)).toEqual(lines);
    },
  );

  test.each([...WHAT])(
    "of the %s, its reply waits read none written before the call, and the next one wakes them",
    async (what) => {
      const thread = await w.newThread();
      await askedToWait(thread, FOR_REPLY);
      await replies(thread);
      await emergency(what, "stop");
      await replies(thread);
      expect(await pass()).toEqual(QUIET);
      await emergency(what, "lift");
      await replies(thread);
      expect(await pass()).toEqual(QUIET);
      await called(thread);
      expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
      expect(await pass()).toEqual(QUIET);
      expect(await turnCount()).toBe(0);
      await replies(thread);
      expect(await pass()).toEqual({ ...QUIET, queued: 1 });
      expect(await turnCount()).toBe(1);
    },
  );

  test.each([...WHAT])(
    "of the %s and the wake: whichever comes first, no turn runs and one starts after the call",
    async (what) => {
      for (const first of ["the stop", "the wake"]) {
        const thread = await w.newThread();
        await askedToWait(thread);
        await reads();
        if (first === "the wake") {
          expect(await pass()).toEqual({ ...QUIET, queued: 1 });
        }
        await emergency(what, "stop");
        expect((await waits()).at(-1)).toMatchObject(STOPPED);
        await emergency(what, "lift");
        await expect(w.runNext(REPLY)).rejects.toThrow("no turn is in line");
        await w.endings();
        expect(await pass()).toEqual(QUIET);
        await called(thread);
        expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
        expect(await reads()).toBe(1);
        expect(await pass()).toEqual({ ...QUIET, queued: 1 });
        await w.runNext(REPLY);
        await w.endings();
        expect(await pass()).toEqual({ ...QUIET, ended: 1 });
      }
    },
  );

  test("a pass that listed the wait before the stop wakes nothing after it", async () => {
    await waitingThread();
    await reads();
    const [{ id }] = (
      await w.client.query<{ id: WaitId }>("SELECT id FROM agent_waits")
    ).rows as [{ id: WaitId }];
    await emergency("agent", "stop");
    await emergency("agent", "lift");
    expect(
      await schema.createPostgresThreadWaitWakes(w.db).judge({
        workspaceId: w.world.workspaceId,
        waitId: id,
        block: null,
        asker: "member",
        sharing: "internal",
        turn: null,
        repositoryStands: true,
      }),
    ).toEqual({ outcome: "gone" });
    expect(await waits()).toEqual([expect.objectContaining(STOPPED)]);
  });

  test("leaves a wait whose woken turn is done to end as done", async () => {
    await waitingThread();
    await reads();
    await pass();
    await w.runNext(REPLY);
    await w.endings();
    await emergency("agent", "stop");
    await emergency("agent", "lift");
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    expect((await waits())[0]?.end_reason).toBe("done");
  });

  describe.each([...WHAT])("of the %s", (what) => {
    test.each([
      ["an answer", REPLY, []],
      ["a task", SPAWN, ["emergency_stop_notice"]],
    ] as const)(
      "gives up %s a woken turn decided on and holds its wait, which goes on after the call",
      async (_name, decided, told) => {
        const thread = await w.newThread();
        await askedToWait(thread);
        await reads();
        expect(await pass()).toEqual({ ...QUIET, queued: 1 });
        await w.runNext(decided);
        await emergency(what, "stop");
        expect(await waits()).toEqual([expect.objectContaining(STOPPED)]);
        await emergency(what, "lift");
        await w.endings();
        const { rows: posts } = await w.client.query<{ kind: string }>(
          `SELECT kind FROM slack_outbox
           WHERE thread_ts = $1 AND status = 'pending'
             AND kind IN ('conversation_reply', 'emergency_stop_notice')`,
          [thread.threadTs],
        );
        expect(posts.map(({ kind }) => kind)).toEqual([...told]);
        const { rows: opened } = await w.client.query("SELECT 1 FROM sessions");
        expect(opened).toEqual([]);

        expect(await pass()).toEqual(QUIET);
        await called(thread);
        expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
        expect(await reads()).toBe(1);
        expect(await pass()).toEqual({ ...QUIET, queued: 1 });
        await w.runNext(REPLY);
        await w.endings();
        expect(await pass()).toEqual({ ...QUIET, ended: 1 });
      },
    );
  });

  test("[보안] whoever calls has to be one who may have the agent do that work now", async () => {
    const { thread } = await waitingThread();
    await emergency("agent", "stop");
    await emergency("agent", "lift");
    // One with no linked account.
    await called(thread, { kind: "slack_user", id: "U0NOLINK" });
    expect(await pass()).toEqual(QUIET);
    // One since deactivated, who asked for another thing than the wait's.
    const other = await teamPerson(w.db, w.world.workspaceId);
    await called(thread, { kind: "user", id: other });
    await w.client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [other],
    );
    expect(await pass()).toEqual(QUIET);
    // One the channel's limits keep out of the repository.
    await called(thread);
    await limitTo("acme/web");
    expect(await pass()).toEqual(QUIET);
    expect(await waits()).toEqual([expect.objectContaining(STOPPED)]);
    await w.client.query("DELETE FROM agent_caller_limits");
    expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
  });

  test("a call before the last stop is none after it", async () => {
    const { thread } = await waitingThread();
    await emergency("agent", "stop");
    await emergency("agent", "lift");
    await called(thread);
    await emergency("channel", "stop");
    await emergency("channel", "lift");
    expect(await pass()).toEqual(QUIET);
    await called(thread);
    expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
  });

  test("a call in another thread has only that one's wait go on", async () => {
    const { thread } = await waitingThread();
    await waitingThread();
    await emergency("workspace", "stop");
    await emergency("workspace", "lift");
    await called(thread);
    expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
    expect((await waits()).map(({ state }) => state)).toEqual([
      "waiting",
      "held",
    ]);
  });

  describe("with a task open in the thread, that calls go to", () => {
    const sql = (text: string, ...values: unknown[]) =>
      w.client.query(text, values);

    /** A thread whose task did its first turn, and a wait armed in it since. */
    async function taskThread() {
      const { thread } = await waitingThread();
      await reads();
      await pass();
      await w.runNext(SPAWN);
      await w.endings();
      expect(await pass()).toEqual({ ...QUIET, ended: 1 });
      await tookTurns();
      await askedToWait(thread, { ...ARGS, pull_request_number: 413 });
      const { rows } = await w.client.query<{ id: string }>(
        "SELECT id FROM sessions",
      );
      expect(rows).toHaveLength(1);
      return { thread, sessionId: rows[0]?.id as string };
    }
    /** The task's turns in line did their work. */
    async function tookTurns() {
      await sql(
        `UPDATE turns SET status = 'completed', started_at = now(),
           ended_at = now() WHERE status = 'queued'`,
      );
      await sql("DELETE FROM queue_messages");
    }
    async function throughStop() {
      await emergency("agent", "stop");
      await emergency("agent", "lift");
    }
    /** The person, signed in on the web. */
    const onWeb = (userId = w.person.userId) =>
      callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: w.world.workspaceId,
          role: "member",
          scopes: [...scopesForRole("member")],
        },
        { kind: "web" },
        randomUUID(),
        undefined,
        randomUUID() as WebSessionId,
      );
    const last = "(SELECT max(sequence) FROM turns)";
    const held = async () =>
      expect((await waits()).at(-1)).toMatchObject(STOPPED);

    test("one a person sends it has the thread's wait go on once, after its own turn", async () => {
      const { sessionId } = await taskThread();
      await throughStop();
      expect(await pass()).toEqual(QUIET);
      await sendInput(w.db, onWeb(), sessionId, "go on with it");
      expect(await pass()).toEqual(QUIET);
      await tookTurns();
      expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
      expect(await reads()).toBe(1);
      expect(await pass()).toEqual({ ...QUIET, queued: 1 });
      expect(await pass()).toEqual(QUIET);
    });

    test("one it took in with a bot's own does", async () => {
      const { thread, sessionId } = await taskThread();
      await throughStop();
      await sendInput(w.db, onWeb(), sessionId, "from a bot");
      await tookTurns();
      await sql(
        `UPDATE turns SET requester_kind = 'slack_bot', requester_id = 'U0OTHER',
           sent_by_person = false WHERE sequence = ${last}`,
      );
      expect(await pass()).toEqual(QUIET);
      await sql(
        `INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id,
           seq, slack_team_id, slack_channel_id, slack_ts, requester_kind,
           requester_id, turn_id)
         SELECT $1, $2, $3, $4, coalesce(max(i.seq), 0) + 1, $5, $6, $7, 'user',
           $8, (SELECT id FROM turns WHERE sequence = ${last})
         FROM conversation_inputs i WHERE i.topic_id = $4`,
        randomUUID(),
        w.world.workspaceId,
        w.world.agentId,
        thread.topicId,
        FOLLOW_UP_TEAM,
        FOLLOW_UP_CHANNEL,
        w.nextTs(),
        w.person.userId,
      );
      const turnIs = (set: string) =>
        sql(`UPDATE turns SET ${set} WHERE sequence = ${last}`);
      await turnIs("status = 'running'");
      expect(await pass()).toEqual(QUIET);
      await turnIs("status = 'completed', created_at = now() - interval '1 h'");
      expect(await pass()).toEqual(QUIET);
      await turnIs("created_at = now()");
      expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
    });

    test("a person who resumes it does, once its line is done", async () => {
      const { sessionId } = await taskThread();
      await throughStop();
      await sql("UPDATE turns SET status = 'queued' WHERE sequence = 1");
      await resumedSession(w.db, onWeb(), sessionId);
      expect(await pass()).toEqual(QUIET);
      await tookTurns();
      expect(await pass()).toEqual({ ...QUIET, waiting: 1 });
    });

    test("neither does from before the last stop", async () => {
      const { sessionId } = await taskThread();
      await throughStop();
      await sendInput(w.db, onWeb(), sessionId, "go on with it");
      await tookTurns();
      await resumedSession(w.db, onWeb(), sessionId);
      await emergency("workspace", "stop");
      await emergency("workspace", "lift");
      expect(await pass()).toEqual(QUIET);
      await held();
    });

    test("a task a woken turn opens is no one's call", async () => {
      await waitingThread();
      const { thread } = await waitingThread();
      await throughStop();
      // Armed since, so it goes on by itself.
      await askedToWait(thread, { ...ARGS, pull_request_number: 413 });
      await sql(
        `UPDATE conversation_turns SET created_at = now() - interval '1 day'
         WHERE requester_kind = 'user'`,
      );
      await reads();
      expect(await pass()).toEqual({ ...QUIET, queued: 1 });
      await w.runNext(SPAWN);
      await w.endings();
      await tookTurns();
      expect(await pass()).toEqual({ ...QUIET, ended: 1 });
      expect(
        (await waits()).filter(({ state }) => state === "held"),
      ).toHaveLength(2);
    });

    test.each([
      [
        "a key's message",
        `UPDATE turns SET requester_auth = jsonb_set(requester_auth, '{method}',
           '"personal_key"') WHERE sequence = ${last}`,
      ],
      [
        "a bot's",
        `UPDATE turns SET requester_kind = 'slack_bot', requester_id = 'U0OTHER',
           sent_by_person = false WHERE sequence = ${last}`,
      ],
      [
        "what a turn called before the stop handed on to it since",
        `UPDATE turns SET sent_by_person = false, from_person_message = true
         WHERE sequence = ${last}`,
      ],
      [
        "one of someone who may no longer have the agent work",
        `UPDATE memberships SET disabled_at = now() WHERE user_id =
           (SELECT requester_id::uuid FROM turns WHERE sequence = ${last})`,
      ],
      [
        "one in work the thread was detached from",
        "UPDATE session_links SET revoked_at = now()",
      ],
    ])("[보안] %s does not", async (_name, change) => {
      const { sessionId } = await taskThread();
      const other = await teamPerson(w.db, w.world.workspaceId);
      await throughStop();
      await sendInput(w.db, onWeb(other), sessionId, "go on with it");
      await tookTurns();
      await sql(change);
      expect(await pass()).toEqual(QUIET);
      await held();
    });

    test("[보안] a key's resume does not", async () => {
      const { sessionId } = await taskThread();
      await throughStop();
      await resumedSession(w.db, onWeb(), sessionId);
      await sql(
        `UPDATE receipts SET actor = jsonb_set(actor, '{principal,kind}',
           '"api_key"') WHERE operation = 'resume'`,
      );
      expect(await pass()).toEqual(QUIET);
      await held();
    });
  });

  test.each(["stopped", "lifted"])(
    "%s, a wait past its end date ends and the thread is told nothing",
    async (when) => {
      const { thread } = await waitingThread();
      await emergency("agent", "stop");
      if (when === "lifted") await emergency("agent", "lift");
      const lines = await said(thread);
      await w.client.query(
        "UPDATE agent_waits SET created_at = now() - interval '8 days', expires_at = now() - interval '1 second'",
      );
      expect(await pass()).toEqual({ ...QUIET, ended: 1 });
      expect(await waits()).toEqual([
        expect.objectContaining({
          state: "ended",
          end_reason: "expired",
          held_reason: "emergency_stopped",
        }),
      ]);
      expect(await said(thread)).toEqual(lines);
      expect(await pass()).toEqual(QUIET);
    },
  );

  test.each([...WHAT])(
    "of the %s ends no wait an older server left waiting through it: judged again once it is lifted",
    async (what) => {
      const { thread } = await waitingThread();
      const lines = await said(thread);
      await reads();
      await emergency(what, "stop");
      await w.client.query(
        "UPDATE agent_waits SET state = 'waiting', held_reason = NULL, held_at = NULL",
      );
      expect(await pass()).toEqual(QUIET);
      expect(await waits()).toEqual([
        expect.objectContaining({ state: "waiting", end_reason: null }),
      ]);
      await emergency(what, "lift");
      expect(await pass()).toEqual({ ...QUIET, queued: 1 });
      expect(await said(thread)).toEqual(lines);
    },
  );

  test.each([...WHAT])(
    "of the %s holds a wait of a shared channel too, and once a person calls there the sharing ends it",
    async (what) => {
      const { thread } = await waitingThread();
      await reads();
      const lines = await said(thread);
      sharing = "external";
      await emergency(what, "stop");
      expect(await pass()).toEqual(QUIET);
      expect(await waits()).toEqual([expect.objectContaining(STOPPED)]);
      await emergency(what, "lift");
      expect(await pass()).toEqual(QUIET);
      expect(await said(thread)).toEqual(lines);
      await called(thread);
      await pass();
      await reads();
      await pass();
      expect(await waits()).toEqual([
        expect.objectContaining({
          state: "ended",
          end_reason: "channel_shared",
        }),
      ]);
      expect(await turnCount()).toBe(0);
    },
  );

  test("a wait set once it is lifted, a new one or the same again, goes on by itself", async () => {
    const { thread } = await waitingThread();
    await emergency("agent", "stop");
    await emergency("agent", "lift");
    await askedToWait(thread);
    await askedToWait(await w.newThread());
    expect((await waits()).map(({ state }) => state)).toEqual([
      "waiting",
      "waiting",
    ]);
    expect(await reads()).toBe(2);
    expect(await pass()).toEqual({ ...QUIET, queued: 2 });
  });
});

describe("[보안] as it wakes, the server asks again", () => {
  const sql = (text: string, ...values: unknown[]) =>
    w.client.query(text, values);

  test("the turn in line is handed to no one once the person who asked is a guest, and the wait ends for that", async () => {
    await waitingThread();
    await reads();
    expect(await pass()).toEqual({ ...QUIET, queued: 1 });
    await sql(
      "UPDATE slack_people_kinds SET kind = 'guest', seen_at = now() WHERE slack_user_id = $1",
      w.person.slackUserId,
    );
    kindNow = "guest";
    await expect(w.runNext(REPLY)).rejects.toThrow("no turn is in line");
    await w.endings();
    expect(await pass()).toEqual({ ...QUIET, ended: 1 });
    expect((await waits())[0]?.end_reason).toBe("asker_gone");
  });

  test.each([
    [
      "another organization shares the channel now",
      "channel_shared",
      true,
      async () => {
        sharing = "external";
      },
    ],
    [
      "the person who asked was deactivated",
      "asker_gone",
      true,
      () =>
        sql(
          "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
          w.person.userId,
        ),
    ],
    [
      "the person who asked left the private channel",
      "asker_gone",
      true,
      async () => {
        membership = "not_member";
        await sql(
          "UPDATE surface_bindings SET surface_kind = 'private_channel'",
        );
      },
    ],
    [
      "the repository is no longer the agent's",
      "repository_gone",
      true,
      async () => {
        repositories = [];
      },
    ],
    [
      "whoever asks in the channel may not have it work in the repository",
      "asker_gone",
      true,
      () => limitTo("acme/web"),
    ],
    [
      "the agent is out of the channel",
      "place_gone",
      false,
      () =>
        sql(
          "UPDATE surface_bindings SET revoked_at = now(), status = 'revoked'",
        ),
    ],
  ])(
    "%s: it ends, says why once, and wakes no turn",
    async (_name, reason, told, change) => {
      const { thread } = await waitingThread();
      await reads();
      await change();
      expect(await pass()).toEqual({ ...QUIET, ended: 1 });
      expect(await waits()).toEqual([
        expect.objectContaining({ state: "ended", end_reason: reason }),
      ]);
      expect(await turnCount()).toBe(0);
      const lines = await said(thread);
      expect(lines).toHaveLength(told ? 2 : 1);
      if (told) expect(lines[1]).toStartWith("<@U0ASKER> ");
      expect(await pass()).toEqual(QUIET);
    },
  );

  test.each([
    [
      "who shares the channel is not known",
      () => {
        sharing = null;
      },
      () => {
        sharing = "internal";
      },
    ],
    [
      "Slack does not say who is in the private channel",
      async () => {
        membership = "unconfirmed";
        await sql(
          "UPDATE surface_bindings SET surface_kind = 'private_channel'",
        );
      },
      () => {
        membership = "member";
      },
    ],
    [
      "the agent is paused",
      () => sql("UPDATE agents SET status = 'paused'"),
      () => sql("UPDATE agents SET status = 'active'"),
    ],
    [
      "the agent answers no one in Slack for now",
      () => sql("UPDATE agents SET conversation_rollout = 'shadow'"),
      () => sql("UPDATE agents SET conversation_rollout = 'on'"),
    ],
  ])(
    "%s: it wakes no turn and stays, to go on once that passes",
    async (_name, change, back) => {
      await waitingThread();
      await reads();
      await change();
      expect(await pass()).toEqual(QUIET);
      expect((await waits())[0]?.state).toBe("waiting");
      expect(await turnCount()).toBe(0);
      await back();
      expect(await pass()).toEqual({ ...QUIET, queued: 1 });
    },
  );
});

describe("[보안] a turn may wait only", () => {
  const refused = (reason: string) => ({
    outcome: "refused" as const,
    reason,
  });

  test.each([
    [
      "in a channel no other organization shares",
      "external_shared_channel",
      () => {
        sharing = "external";
      },
    ],
    [
      "in a channel whose audience is known",
      "audience_unconfirmed",
      () => {
        sharing = null;
      },
    ],
    [
      "for a person who may use the agent now",
      "not_readable",
      () =>
        w.client.query(
          "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
          [w.person.userId],
        ),
    ],
    [
      "on a repository the agent may work in for that channel",
      "not_readable",
      () => limitTo("acme/web"),
    ],
    [
      "on a repository of the agent's, whether or not there is such a pull request",
      "not_readable",
      () => {
        repositories = ["acme/web"];
      },
    ],
  ])("%s", async (_name, reason, change) => {
    await change();
    const { answer } = await askedToWait(await w.newThread(), {
      ...ARGS,
      repository: REPOSITORY,
    });
    expect(answer).toEqual(refused(reason));
    expect(await waits()).toEqual([]);
  });
});

test.each(USER_LOCALE_VALUES)(
  "a DM waits for nothing: however often its turn tries, the person reads once, in their language (%s), where they can ask for it",
  async (locale) => {
    await w.client.query("UPDATE users SET locale = $1 WHERE id = $2", [
      locale,
      w.person.userId,
    ]);
    const { workspaceId, agentId } = w.world;
    const store = schema.createPostgresConversationStore(w.db);
    const dm = await store.findOrCreateConversation({
      kind: "dm",
      workspaceId,
      agentId,
      personUserId: w.person.userId,
    });
    const topic = await store.findOrCreateThreadTopic(dm.id, {
      teamId: FOLLOW_UP_TEAM,
      channelId: "D0ASKER",
      threadTs: w.nextTs(),
    });
    const turnId = await followUpTurn(
      w.db,
      { ...w.world, conversationId: dm.id },
      topic.id,
    );
    await w.client.query(
      `UPDATE conversation_turns SET requester_kind = 'user', requester_id = $2,
         slack_installation_id = $3 WHERE id = $1`,
      [turnId, w.person.userId, w.place.installationId],
    );
    const { holder } = await followUpHeld(w.db, turnId);
    for (const args of [ARGS, { ...ARGS, for: "pr_merged" as const }]) {
      expect(await callTool({ ...holder, turnId }, args)).toEqual({
        outcome: "refused",
        reason: "dm_not_supported",
      });
    }
    expect(await waits()).toEqual([]);
    const { rows } = await w.client.query(
      "SELECT channel_id, body ->> 'text' AS text FROM slack_outbox",
    );
    expect(rows).toEqual([
      {
        channel_id: "D0ASKER",
        text: SLACK_NOTICE_MESSAGES[locale].waitNotInDm,
      },
    ]);
  },
);

describe("a thread's wait ends with what it rests on", () => {
  const ended = expect.objectContaining({
    state: "ended",
    end_reason: "place_gone",
    note: null,
  });

  test("the agent's app is closed: its note goes with it, and nothing wakes", async () => {
    await waitingThread();
    await reads();
    await schema.closeSlackApp(w.db, {
      workspaceId: w.world.workspaceId,
      slackAppId: randomUUID(),
      appId: null,
      agentId: w.world.agentId,
      closedBy: null,
    });
    expect(await waits()).toEqual([ended]);
    expect(await pass()).toEqual(QUIET);
    expect(await turnCount()).toBe(0);
  });

  test("[보안] the post that asked is deleted: its note goes, and a turn it woke but did not start does not run", async () => {
    const { asked } = await waitingThread();
    await reads();
    await pass();
    await schema
      .createPostgresSlackSourceMarkStore(w.db, "disabled")
      .markDeleted({
        workspaceId: w.world.workspaceId,
        teamId: FOLLOW_UP_TEAM,
        channelId: FOLLOW_UP_CHANNEL,
        ts: asked.ts,
        at: new Date(),
      });
    expect(await waits()).toEqual([ended]);
    await expect(w.runNext(REPLY)).rejects.toThrow("no turn is in line");
    expect(await pass()).toEqual(QUIET);
  });
});
