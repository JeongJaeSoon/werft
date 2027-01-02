// Work a thread's agent hands to others, from the turn that hands it on to
// the one that answers with what came back: the tools, both passes, the woken
// turn's lease and report, and the stops are the real ones.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTopicId,
  type ConversationTurnId,
  type HandoffId,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  followUpArm,
  followUpArmInput,
  followUpQueuedTry,
  followUpTurn,
} from "@werft-ai/db/testing/follow-ups";
import { setWaitBudget, spendBudget } from "@werft-ai/db/testing/waits";
import {
  ANSWER_HANDOFF_TOOL,
  ASK_GIVER_TOOL,
  DECLINE_HANDOFF_TOOL,
  HAND_OFF_TOOL,
  HANDOFF_AGENTS_TOOL,
  READ_HANDOFFS_TOOL,
  RETURNS_LATE_MS,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import {
  cutOffIn,
  hiddenNow,
  hidingBy,
  makeReceiverPrivate,
  receiverSessionOf,
  storeOf,
} from "../testing/handoffs.ts";
import {
  type ThreadHandoffs,
  type ToolAnswer,
  threadHandoffs,
} from "../testing/thread-handoffs.ts";
import {
  REPLY,
  SPAWN,
  type Thread,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";

const FAILED = { outcome: "failed", reason: "engine_failed" } as const;
const QUIET = { queued: 0, given_up: 0, again: 0, failed: 0 };

let w: WokenTurnWorld;
let h: ThreadHandoffs;
let receiver: string;

beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
  h = await threadHandoffs(w);
  receiver = await h.receiver();
}, 60_000);

afterEach(async () => {
  await w.client.close();
});

const sql = (text: string, ...values: unknown[]) =>
  w.client.query(text, values);

/** What the tool answers a turn the person called in the thread. */
async function askedToHand(
  thread: Thread,
  args: Record<string, unknown> = {},
  agentId = receiver,
) {
  const asked = await w.askedTurn(thread.topicId);
  const answer = await h.within(asked.turnId, (held) =>
    h.handOff(held, agentId, args),
  );
  return { ...asked, answer };
}

/** Work handed on from a thread, whose turn is over and whose session works. */
async function handedOn(agents = [receiver]) {
  const thread = await w.newThread();
  const asked = await w.askedTurn(thread.topicId);
  await h.within(asked.turnId, async (held) => {
    for (const agentId of agents) {
      expect(await h.handOff(held, agentId)).toMatchObject({ isError: false });
    }
  });
  await w.answered(asked.turnId);
  await h.apiPass();
  const ids = (await h.given())
    .filter(({ giverTopicId }) => giverTopicId === thread.topicId)
    .map(({ id }) => id);
  const [id] = ids;
  if (id === undefined) throw new Error("nothing was handed on");
  return { thread, asked, id, ids };
}

/** What came back of it, before any turn of the thread took it. */
async function cameBack(agents?: string[]) {
  const made = await handedOn(agents);
  for (const id of made.ids) await h.done(id);
  await h.apiPass();
  return made;
}

const emergencyStop = () =>
  schema.createPostgresAgentEmergencyStopStore(w.db).stop({
    principal: w.admin,
    workspaceId: w.world.workspaceId,
    agentId: w.world.agentId,
    reason: "a leak suspected",
  });

/** The agent on again, as after an owner ended the stop. */
const reenabled = () =>
  sql(
    `UPDATE agents SET status = 'active', emergency_stopped_at = NULL,
       emergency_stopped_by = NULL, emergency_stop_reason = NULL
     WHERE id = $1`,
    w.world.agentId,
  );

const states = async () =>
  (await h.given()).map(({ state, endReason }) => ({ state, endReason }));

const wokenTurns = async () =>
  (
    await w.client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM handoff_wakes",
    )
  ).rows[0]?.n;

const markDeleted = (ts: string) =>
  schema.createPostgresSlackSourceMarkStore(w.db, "disabled").markDeleted({
    workspaceId: w.world.workspaceId,
    teamId: FOLLOW_UP_TEAM,
    channelId: FOLLOW_UP_CHANNEL,
    ts,
    at: new Date(),
  });

describe("work handed on from a thread", () => {
  test("comes back as one turn there, which answers once", async () => {
    const { thread, asked, id } = await handedOn();
    expect(await states()).toEqual([{ state: "working", endReason: null }]);
    expect(await h.wakes()).toEqual(QUIET);
    await h.done(id, "It came to 412.");
    await h.apiPass();
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    // Neither pass again wakes it twice.
    await h.apiPass();
    expect(await h.wakes()).toEqual(QUIET);
    const { turn, turnId } = await w.runNext(REPLY);
    expect(turnId).not.toBe(asked.turnId);
    expect(turn.scope.topic_id).toBe(thread.topicId);
    expect(turn.input.text).toContain("It came to 412.");
    expect(turn.handoff_tools?.map(({ name }) => name)).toContain(
      HAND_OFF_TOOL,
    );
    expect(turn.wait_tools).toBeUndefined();
    expect(turn.follow_up_tools).toBeUndefined();
    await w.endings();
    expect(await h.wakes()).toEqual(QUIET);
    expect(await wokenTurns()).toBe(1);
  });

  test("[보안] what the other agent was told of a package update is told to the turn it wakes, and to one that reads it again", async () => {
    const toldOf = async (id: HandoffId, turnId: ConversationTurnId) => {
      const sessionId = await receiverSessionOf(w.db, id);
      const { rows } = await sql(
        `SELECT r.work_id = $2::uuid AS it, s.closed_to_guests AS closed
         FROM agent_work_reads r JOIN sessions s ON s.id = r.work_id
         WHERE r.turn_id = $1::uuid`,
        turnId,
        sessionId,
      );
      return rows;
    };
    const updates = async (id: HandoffId) => {
      const sessionId = await receiverSessionOf(w.db, id);
      await sql(
        "UPDATE sessions SET closed_to_guests = true, told_channel_ids = '{}' WHERE id = $1",
        sessionId,
      );
      await w.db.insert(schema.catalogRepositories).values({
        id: "app",
        owner: "acme",
        name: "app",
        url: "https://example.invalid/acme/app.git",
        branch: "main",
        authKind: "none",
        source: "console",
      });
      await w.db
        .insert(schema.packageUpdateSessions)
        .values({ sessionId, repositoryId: "app" });
    };
    const { thread, id } = await handedOn();
    await updates(id);
    await h.done(id, "2.3.0 is held.");
    await h.apiPass();
    await h.wakes();
    const { turnId } = await w.runNext(REPLY);
    expect(await toldOf(id, turnId)).toEqual([{ it: true, closed: true }]);

    const again = await w.askedTurn(thread.topicId);
    await h.within(again.turnId, async (held) => {
      await h.call(held, READ_HANDOFFS_TOOL);
      expect(await toldOf(id, again.turnId)).toEqual([]);
      const read = await h.call(held, READ_HANDOFFS_TOOL, { handoff_id: id });
      expect(read.text).toContain("2.3.0 is held.");
    });
    expect(await toldOf(id, again.turnId)).toEqual([
      { it: true, closed: true },
    ]);
  });

  test("past 80% of the budget it comes back still, as the person's; with the whole budget used the thread hears so once, and it comes once there is room, however late", async () => {
    const said = async () =>
      (
        await w.client.query<{ thread_ts: string }>(
          "SELECT thread_ts FROM slack_outbox WHERE body ->> 'text' = $1",
          [SLACK_NOTICE_MESSAGES.en.returnsBudget],
        )
      ).rows;
    const world = w.world as never;
    await spendBudget(w.db, world, 8.5);
    await cameBack();
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    const { rows } = await w.client.query(
      `SELECT p.root_kind, p.requester_user_id FROM handoff_wakes k
       JOIN conversation_turn_permits p ON p.turn_id = k.turn_id`,
    );
    expect(rows).toEqual([
      { root_kind: "user", requester_user_id: w.person.userId },
    ]);
    await w.runNext(REPLY);
    await w.endings();

    await spendBudget(w.db, world, 1.5);
    const { thread } = await cameBack();
    expect(await said()).toEqual([]);
    expect(await h.wakes()).toEqual(QUIET);
    await sql(
      "UPDATE agent_handoffs SET ended_at = now() - make_interval(secs => $1)",
      RETURNS_LATE_MS / 1000 + 1,
    );
    expect(await h.wakes()).toEqual(QUIET);
    // Not given up for what Slack does not say meanwhile either.
    h.now.sharing = null;
    expect(await h.wakes()).toEqual(QUIET);
    h.now.sharing = "internal";
    expect(await said()).toEqual([{ thread_ts: thread.threadTs }]);

    await setWaitBudget(w.db, world, 20);
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    expect(await said()).toHaveLength(1);
  });

  test("given to two agents, waits for both and wakes one turn with both answers", async () => {
    const { ids } = await handedOn([receiver, await h.receiver()]);
    const [first, second] = ids as [HandoffId, HandoffId];
    await h.done(first, "The north sold 200.");
    await h.apiPass();
    expect(await h.wakes()).toEqual(QUIET);
    await h.done(second, "The south sold 212.");
    await h.apiPass();
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    const { turn } = await w.runNext(REPLY);
    expect(turn.input.text).toContain("The north sold 200.");
    expect(turn.input.text).toContain("The south sold 212.");
  });

  test("a question comes back at once, and its answer from the woken turn lets the work go on", async () => {
    const { ids } = await handedOn([receiver, await h.receiver()]);
    const [asking] = ids as [HandoffId];
    await h.receiverCalls(asking, ASK_GIVER_TOOL, {
      question: "Which year?",
    });
    await h.done(asking, "I asked.");
    await h.apiPass();
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    const { turn } = await w.runNext(REPLY, async (held) => {
      expect(
        await h.call(held, ANSWER_HANDOFF_TOOL, {
          handoff_id: asking,
          answer: "This year.",
        }),
      ).toMatchObject({ isError: false });
    });
    expect(turn.input.text).toContain("Which year?");
    await h.apiPass();
    expect((await states())[0]?.state).toBe("working");
    await w.endings();
    expect(await h.wakes()).toEqual(QUIET);
  });

  test("[보안] somebody else's answer goes nowhere, and only the first turn told so is kept", async () => {
    const { thread, id } = await handedOn();
    await h.receiverCalls(id, ASK_GIVER_TOOL, { question: "Which year?" });
    await h.done(id, "I asked.");
    await h.apiPass();
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    await w.runNext(REPLY);
    const other = { kind: "slack_user", id: "U0OTHER" } as const;
    const told: string[] = [];
    for (const toldBefore of [false, true]) {
      const { turnId } = await w.askedTurn(thread.topicId, other);
      told.push(turnId);
      await h.within(turnId, async (held) => {
        const answer = await h.call(held, ANSWER_HANDOFF_TOOL, {
          handoff_id: id,
          answer: "Last year.",
        });
        expect(answer.isError).toBe(true);
        expect(answer.text).toContain('"code":"handoff_not_theirs"');
        expect(answer.text.includes("was said here before")).toBe(toldBefore);
      });
      await w.answered(turnId);
    }
    const { rows } = await sql(
      "SELECT kind, asker_awaited_turn_id AS told FROM handoff_messages WHERE handoff_id = $1 ORDER BY sequence",
      id,
    );
    expect(rows).toEqual([
      { kind: "request", told: null },
      { kind: "question", told: told[0] },
    ]);
  });

  test("declined, it comes back while the other agent still works", async () => {
    const { ids } = await handedOn([receiver, await h.receiver()]);
    const [declined] = ids as [HandoffId];
    await h.receiverCalls(declined, DECLINE_HANDOFF_TOOL, {
      reason: "I cannot reach the ledger.",
    });
    await h.done(declined, "I declined.");
    await h.apiPass();
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    const { turn } = await w.runNext(REPLY);
    expect(turn.input.text).toContain("I cannot reach the ledger.");
  });

  test("the same work goes once, from a turn and from its try after a cut-off; other words of the try are asked about first", async () => {
    const { topicId } = await w.newThread();
    const cut = await w.askedTurn(topicId);
    const inputId = randomUUID();
    const tryOf = (turnId: ConversationTurnId, attempt: number) =>
      followUpQueuedTry(w.db, {
        followUpId: inputId,
        turnId,
        topicId,
        agentId: w.world.agentId,
        attempt,
        ...(attempt === 1
          ? { ended: "runtime_lost" }
          : { state: "leased" as const }),
      });
    await h.within(cut.turnId, async (held) => {
      await h.handOff(held, receiver);
      expect(await h.handOff(held, receiver)).toMatchObject({ isError: false });
    });
    const [first] = await h.given();
    expect(await h.given()).toHaveLength(1);
    await tryOf(cut.turnId, 1);
    await w.answered(cut.turnId);
    const again = await w.askedTurn(topicId);
    await tryOf(again.turnId, 2);
    await h.within(again.turnId, async (held) => {
      expect(await h.handOff(held, receiver)).toMatchObject({
        isError: false,
        text: expect.stringContaining(first?.id as string),
      });
      const other = { request: "Add up the fourth quarter's sales." };
      const asked = await h.handOff(held, receiver, other);
      expect(asked.isError).toBe(true);
      expect(asked.text).toContain(first?.id as string);
      expect(await h.given()).toHaveLength(1);
      expect(
        await h.handOff(held, receiver, { ...other, again: true }),
      ).toMatchObject({ isError: false });
    });
    expect(await h.given()).toHaveLength(2);
  });

  test("in the person's direct messages with the agent, it comes back there", async () => {
    const { workspaceId, agentId } = w.world;
    const conversations = schema.createPostgresConversationStore(w.db);
    const dm = await conversations.findOrCreateConversation({
      kind: "dm",
      workspaceId,
      agentId,
      personUserId: w.person.userId,
    });
    const channelId = "D0ASKER";
    const { id: topicId } = await conversations.findOrCreateThreadTopic(dm.id, {
      teamId: FOLLOW_UP_TEAM,
      channelId,
      threadTs: w.nextTs(),
    });
    await sql(
      "UPDATE surface_bindings SET surface_kind = 'dm', external_surface_id = NULL",
    );
    const { turnId } = await w.askedTurn(topicId);
    await sql(
      "UPDATE conversation_turns SET conversation_id = $2 WHERE id = $1",
      turnId,
      dm.id,
    );
    await sql("UPDATE conversation_engagements SET channel_id = $1", channelId);
    // Nobody shares a DM, so nothing asks who does.
    h.now.sharing = null;
    await h.within(turnId, async (held) =>
      expect(await h.handOff(held, receiver)).toMatchObject({ isError: false }),
    );
    await w.answered(turnId);
    await h.apiPass();
    const [given] = await h.given();
    await h.done(given?.id as HandoffId);
    await h.apiPass();
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    const { turn } = await w.runNext(REPLY);
    expect(turn.scope.topic_id).toBe(topicId);
    expect(turn.input.text).toContain("It came to 412.");
  });

  test("a turn the answer woke may hand work on, for the person who asked first", async () => {
    await cameBack();
    await h.wakes();
    await w.runNext(REPLY, async (held) =>
      expect(await h.handOff(held, receiver)).toMatchObject({ isError: false }),
    );
    const [first, second] = await h.given();
    expect(second?.askedByUserId).toBe(w.person.userId);
    expect(second?.askedAuth).toEqual(first?.askedAuth ?? null);
    expect(second?.giverSourceTs).toBe(first?.giverSourceTs as string);
    await w.endings();
    await h.apiPass();
    await h.done(second?.id as HandoffId, "The other part.");
    await h.apiPass();
    expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
  });

  test("a task the woken turn starts is the person's own, with the agents behind it named", async () => {
    await cameBack();
    await h.wakes();
    await w.runNext(SPAWN);
    await w.endings();
    const { rows } = await w.client.query<{
      requester_kind: string;
      requester_id: string;
      via: unknown;
    }>(
      `SELECT t.requester_kind, t.requester_id, t.requester_auth->'via' AS via
       FROM turns t JOIN sessions s ON s.id = t.session_id
       WHERE s.handed_by_agent_id IS NULL`,
    );
    expect(rows).toEqual([
      {
        requester_kind: "user",
        requester_id: w.person.userId,
        via: [expect.objectContaining({ agent_id: receiver })],
      },
    ]);
  });
});

describe("a woken turn that decided nothing", () => {
  test("leaves the same words to the next, until they keep failing", async () => {
    await cameBack();
    for (let time = 1; time <= 3; time += 1) {
      expect(await h.wakes()).toMatchObject({ queued: 1 });
      const { turn } = await w.runNext(FAILED);
      expect(turn.input.text).toContain("It came to 412.");
      await w.endings();
    }
    expect(await h.wakes()).toEqual({ ...QUIET, given_up: 1 });
    expect(await h.wakes()).toEqual(QUIET);
    expect(await wokenTurns()).toBe(3);
  });

  test("given up on, work that waits for an answer ends with it", async () => {
    const { id } = await handedOn();
    await h.receiverCalls(id, ASK_GIVER_TOOL, { question: "Which year?" });
    await h.done(id, "I asked.");
    await h.apiPass();
    for (let time = 1; time <= 3; time += 1) {
      await h.wakes();
      await w.runNext(FAILED);
      await w.endings();
    }
    await h.wakes();
    expect(await states()).toEqual([
      { state: "ended", endReason: "giver_stopped" },
    ]);
  });

  test("given up on after it answered, work that has asked something new since goes on", async () => {
    const { id } = await handedOn();
    const asks = async (question: string) => {
      await h.receiverCalls(id, ASK_GIVER_TOOL, { question });
      await h.done(id, "I asked.");
      await h.apiPass();
    };
    await asks("Which year?");
    for (let time = 1; time <= 2; time += 1) {
      await h.wakes();
      await w.runNext(FAILED);
      await w.endings();
    }
    await h.wakes();
    await w.runNext(FAILED, async (held) => {
      await h.call(held, ANSWER_HANDOFF_TOOL, {
        handoff_id: id,
        answer: "This year.",
      });
      await h.apiPass();
      await asks("Which currency?");
    });
    await w.endings();
    expect(await h.wakes()).toEqual({ ...QUIET, given_up: 1, queued: 1 });
    const { turn } = await w.runNext(REPLY);
    expect(turn.input.text).toContain("Which currency?");
    expect(turn.input.text).not.toContain("Which year?");
  });
});

describe("[보안] which turn of a conversation hands work on", () => {
  const refusedWith = (answer: ToolAnswer, code: string) => {
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain(`"code":"${code}"`);
  };

  test.each([
    ["another organization shares", "external" as const],
    ["nobody can say who shares", null],
  ])("none in a channel %s", async (_name, sharing) => {
    h.now.sharing = sharing;
    const { answer } = await askedToHand(await w.newThread());
    refusedWith(answer, "shared_channel");
    expect(await h.given()).toEqual([]);
  });

  test("none of a person with no linked account", async () => {
    const thread = await w.newThread();
    const { turnId } = await w.askedTurn(thread.topicId);
    await sql(
      `UPDATE conversation_turns SET requester_kind = 'slack_user',
         requester_id = 'U0ASKER',
         slack_subject = slack_subject #- '{subject,linked_account}'
       WHERE id = $1`,
      turnId,
    );
    refusedWith(
      await h.within(turnId, (held) => h.handOff(held, receiver)),
      "account_not_linked",
    );
    expect(await h.given()).toEqual([]);
  });

  test("none of the agent's own, which no post called", async () => {
    const thread = await w.newThread();
    const { turnId } = await w.askedTurn(thread.topicId);
    await sql("DELETE FROM conversation_engagements");
    refusedWith(
      await h.within(turnId, (held) => h.handOff(held, receiver)),
      "no_person_asked",
    );
  });

  test("none of a turn a follow-up woke, though a person's words set it", async () => {
    const { topicId } = await w.newThread();
    const asked = await w.askedTurn(topicId);
    const armed = await followUpArm(
      w.db,
      followUpArmInput(w.world, asked.turnId, {
        askedBy: { kind: "user", id: w.person.userId },
        sourceTs: asked.ts,
      }),
    );
    expect(armed.outcome).toBe("armed");
    await w.answered(asked.turnId);
    const turnId = await followUpTurn(w.db, w.world, topicId);
    await sql("UPDATE conversation_follow_ups SET woken_turn_id = $1", turnId);
    refusedWith(
      await h.within(turnId, (held) => h.handOff(held, receiver)),
      "started_by_a_wait",
    );
    expect(await h.given()).toEqual([]);
  });

  test("none on the web's one-to-one conversation", async () => {
    const { workspaceId, agentId } = w.world;
    const store = schema.createPostgresConversationStore(w.db);
    const dm = await store.findOrCreateConversation({
      kind: "dm",
      workspaceId,
      agentId,
      personUserId: w.person.userId,
    });
    const topicId = randomUUID() as ConversationTopicId;
    await w.db.insert(schema.conversationTopics).values({
      id: topicId,
      workspaceId,
      agentId,
      conversationId: dm.id,
      conversationKind: "dm",
    });
    const turnId = await followUpTurn(
      w.db,
      { ...w.world, conversationId: dm.id },
      topicId,
    );
    await sql(
      "UPDATE conversation_turns SET requester_kind = 'user', requester_id = $2 WHERE id = $1",
      turnId,
      w.person.userId,
    );
    refusedWith(
      await h.within(turnId, (held) => h.handOff(held, receiver)),
      "web_conversation",
    );
  });

  test("none that read another channel this thread may not be told of", async () => {
    const thread = await w.newThread();
    h.now.reads = { open: false, elsewhere: true, channels: ["C0OTHER"] };
    refusedWith((await askedToHand(thread)).answer, "read_elsewhere");
    expect(await h.given()).toEqual([]);
  });

  test.each([[["C0OTHER"]], [[]]])(
    "[보안] work handed on from what is closed to guests is closed to them, told of the channels %j",
    async (channels) => {
      h.now.reads = { open: true, elsewhere: true, channels };
      const { turnId, answer } = await askedToHand(await w.newThread());
      expect(answer.isError).toBe(false);
      const [given] = await h.given();
      expect(given?.toldChannels).toEqual({ channels });
      await w.answered(turnId);
      await h.apiPass();
      const [session] = await w.db
        .select({
          closed: schema.sessions.closedToGuests,
          channels: schema.sessions.toldChannelIds,
        })
        .from(schema.sessions)
        .where(
          eq(
            schema.sessions.id,
            await receiverSessionOf(w.db, given?.id as HandoffId),
          ),
        );
      expect(session).toEqual({ closed: true, channels });
    },
  );

  test("none that ended, or whose agent was stopped, after its call came in", async () => {
    const handedBy = async (turnId: ConversationTurnId, topicId: string) =>
      (
        await storeOf(w.db).hand({
          workspaceId: w.world.workspaceId,
          giverAgentId: w.world.agentId,
          receiverAgentId: receiver,
          giver: {
            at: "conversation",
            conversationId: w.world.conversationId,
            topicId,
            turnId,
            earlierTurnIds: [],
            sourceTs: "1700000000.000001",
            askedPosts: null,
            shareScope: null,
            sources: null,
            textAuthors: [],
          },
          asker: { userId: w.person.userId, auth: null },
          personWroteAt: new Date(),
          toldChannels: null,
          title: "The third quarter",
          request: { text: "Add it up.", key: "call" },
        })
      ).outcome;
    const { topicId } = await w.newThread();
    const over = await w.askedTurn(topicId);
    await w.answered(over.turnId);
    expect(await handedBy(over.turnId, topicId)).toBe("stopped");
    const running = await w.askedTurn(topicId);
    await sql(
      `UPDATE agents SET status = 'paused', emergency_stopped_at = now(),
         emergency_stopped_by = $2, emergency_stop_reason = 'a leak suspected'
       WHERE id = $1`,
      w.world.agentId,
      w.person.userId,
    );
    expect(await handedBy(running.turnId, topicId)).toBe("stopped");
    await reenabled();
    expect(await handedBy(running.turnId, topicId)).toBe("handed");
  });

  test("an agent the person may not use is neither listed nor told apart from one that is not there", async () => {
    const thread = await w.newThread();
    const { turnId } = await w.askedTurn(thread.topicId);
    await makeReceiverPrivate(w.db, {
      workspaceId: w.world.workspaceId,
      receiver: { agentId: receiver },
    });
    const answers = await h.within(turnId, async (held) => ({
      list: await h.call(held, HANDOFF_AGENTS_TOOL),
      hidden: await h.handOff(held, receiver),
      missing: await h.handOff(held, randomUUID()),
    }));
    expect(answers.list.text).not.toContain(receiver);
    expect(answers.hidden).toEqual(answers.missing);
    expect(answers.hidden.isError).toBe(true);
  });
});

describe("[보안] as it comes back, the server asks again", () => {
  test.each([
    [
      "another organization shares the channel now",
      async () => {
        h.now.sharing = "external";
      },
    ],
    [
      "another organization came into the channel since the work was handed on",
      () =>
        sql(
          "UPDATE surface_bindings SET external_shared = true, shared_since = now()",
        ),
    ],
    [
      "the person who asked was deactivated",
      () =>
        sql(
          "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
          w.person.userId,
        ),
    ],
    [
      "the person who asked left the private channel",
      async () => {
        h.now.membership = "not_member";
        await sql(
          "UPDATE surface_bindings SET surface_kind = 'private_channel'",
        );
      },
    ],
    ...(["guest", "external"] as const).map(
      (kind): [string, () => Promise<unknown>] => [
        `the person who asked is ${kind} to the workspace now`,
        () =>
          sql(
            `UPDATE slack_people_kinds SET kind = $1, seen_at = now()
             WHERE slack_user_id = 'U0ASKER'`,
            kind,
          ),
      ],
    ),
    [
      "the agent is out of the channel",
      () =>
        sql(
          "UPDATE surface_bindings SET revoked_at = now(), status = 'revoked'",
        ),
    ],
  ])("%s: no turn is woken, now or later", async (_name, change) => {
    await cameBack();
    await change();
    expect(await h.wakes()).toEqual({ ...QUIET, given_up: 1 });
    expect(await wokenTurns()).toBe(0);
    // Its own end stands: only the telling of it was given up.
    expect(await states()).toEqual([{ state: "ended", endReason: "done" }]);
    h.now.sharing = "internal";
    h.now.membership = "member";
    expect(await h.wakes()).toEqual(QUIET);
  });

  test.each([
    [
      "who shares the channel is not known",
      async () => {
        h.now.sharing = null;
      },
      async () => {
        h.now.sharing = "internal";
      },
    ],
    [
      "what the person who asked is to the workspace is not known",
      async () => {
        await sql("DELETE FROM slack_people_kinds");
        await sql(
          "UPDATE agent_handoffs SET asked_auth = asked_auth - 'slack_user_kind'",
        );
      },
      () =>
        sql(
          `INSERT INTO slack_people_kinds
             (installation_id, slack_user_id, kind, seen_at)
           VALUES ($1, 'U0ASKER', 'member', now())`,
          w.place.installationId,
        ),
    ],
    [
      "the agent answers no one in Slack for now",
      () => sql("UPDATE agents SET conversation_rollout = 'shadow'"),
      () => sql("UPDATE agents SET conversation_rollout = 'on'"),
    ],
    [
      "the agent is paused",
      () => sql("UPDATE agents SET status = 'paused'"),
      () => sql("UPDATE agents SET status = 'active'"),
    ],
    [
      // As words that came back while the stop was written.
      "an emergency stop holds the channel",
      () =>
        sql(
          `UPDATE surface_bindings SET mode = 'off',
             emergency_stopped_at = now(),
             emergency_stop_reason = 'a leak suspected'`,
        ),
      () =>
        sql(
          `UPDATE surface_bindings SET mode = 'on',
             emergency_stopped_at = NULL, emergency_stop_reason = NULL`,
        ),
    ],
  ])(
    "%s: it wakes no turn yet, and does once that passes",
    async (_name, change, back) => {
      await cameBack();
      await change();
      expect(await h.wakes()).toEqual(QUIET);
      await back();
      expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
    },
  );

  test("[보안] in a channel Slack never tells of, it is given up late, and the thread hears so once", async () => {
    const { thread } = await cameBack();
    h.now.sharing = null;
    const said = async () =>
      (
        await w.client.query<{ thread_ts: string }>(
          "SELECT thread_ts FROM slack_outbox WHERE body ->> 'text' = $1",
          [SLACK_NOTICE_MESSAGES.en.returnsUnconfirmed],
        )
      ).rows;
    expect(await h.wakes()).toEqual(QUIET);
    expect(await said()).toEqual([]);
    await sql(
      "UPDATE agent_handoffs SET ended_at = now() - make_interval(secs => $1)",
      RETURNS_LATE_MS / 1000 + 1,
    );
    expect(await h.wakes()).toEqual({ ...QUIET, given_up: 1 });
    expect(await h.wakes()).toEqual(QUIET);
    expect(await said()).toEqual([{ thread_ts: thread.threadTs }]);
    expect(await wokenTurns()).toBe(0);
  });

  test("the post that asked is deleted: nothing of the work is told", async () => {
    const { asked } = await cameBack();
    await markDeleted(asked.ts);
    expect(await h.wakes()).toEqual({ ...QUIET, given_up: 1 });
    expect(await wokenTurns()).toBe(0);
    const { rows } = await w.client.query<{ body: string | null }>(
      "SELECT body FROM handoff_messages",
    );
    expect(rows.map(({ body }) => body)).toEqual([null, null]);
  });
});

describe("what the giver's thread is shown of it", () => {
  const read = (
    turnId: ConversationTurnId,
    args: Record<string, unknown> = {},
  ) => h.within(turnId, (held) => h.call(held, READ_HANDOFFS_TOOL, args));
  /** What is said beside the handoff's own ID, whose digits are random. */
  const besideId = (text: string, id: string) => text.replaceAll(id, "");

  test("a later turn there reads it; a turn of another thread finds nothing", async () => {
    const { thread, id } = await cameBack();
    await h.wakes();
    await w.runNext(REPLY);
    await w.endings();
    const later = await w.askedTurn(thread.topicId);
    expect((await read(later.turnId, { handoff_id: id })).text).toContain(
      "It came to 412.",
    );
    const other = await w.askedTurn((await w.newThread()).topicId);
    const elsewhere = await read(other.turnId, { handoff_id: id });
    expect(besideId(elsewhere.text, id)).not.toContain("412");
    expect((await read(other.turnId)).text).toBe(
      "Nothing was handed on from here.",
    );
  });

  test.each([
    ["deleted", ({ ts }: { ts: string }) => markDeleted(ts)],
    [
      "hidden with its thread",
      (_post: unknown, thread: Thread) =>
        hidingBy(w.db, w.world.workspaceId, w.admin).hide(thread.topicId),
    ],
  ] as const)(
    "[보안] the title rests on the post that asked: once that is %s, so is the answer of a turn that read the list",
    async (_name, goes) => {
      const { thread, asked } = await handedOn();
      const reader = await w.askedTurn(thread.topicId);
      expect((await read(reader.turnId)).text).toContain("The third quarter");
      const { rows } = await sql(
        "SELECT sources -> 'direct' AS direct FROM conversation_turns WHERE id = $1",
        reader.turnId,
      );
      expect(JSON.stringify(rows)).toContain(asked.ts);
      await w.answered(reader.turnId);
      await sql(
        `UPDATE conversation_turns SET decision = 'reply',
           answer_text = 'I gave out: The third quarter' WHERE id = $1`,
        reader.turnId,
      );
      const next = await w.askedTurn(thread.topicId);
      const answers = async () => {
        const { rows } = await w.client.query<{ conversation_id: string }>(
          "SELECT conversation_id FROM conversation_turns WHERE id = $1",
          [next.turnId],
        );
        const ended = await schema
          .createPostgresConversationReadToolStore(w.db)
          .endedTurns({
            turn: {
              turnId: next.turnId,
              topicId: thread.topicId,
              conversationId: rows[0]?.conversation_id,
              workspaceId: w.world.workspaceId,
              agentId: w.world.agentId,
            } as never,
            topicOnly: true,
            limit: 10,
          });
        return ended.map(({ answer }) => answer);
      };
      expect(await answers()).toContain("I gave out: The third quarter");
      await goes(asked, thread);
      expect(await answers()).not.toContain("I gave out: The third quarter");
    },
  );

  // An invitation another organization has yet to take is told as external.
  test.each([
    ["shared or invited", "external"],
    ["not known", null],
  ] as const)(
    "[보안] %s: a later turn there reads that it is done, and why its words are left out",
    async (_name, sharing) => {
      const { thread, id } = await cameBack();
      await h.wakes();
      await w.runNext(REPLY);
      await w.endings();
      const later = await w.askedTurn(thread.topicId);
      h.now.sharing = sharing;
      const { text } = await read(later.turnId, { handoff_id: id });
      expect(text).toContain("third quarter");
      expect(text).toContain("It did the work.");
      expect(text).toContain("another organization may read the channel");
      expect(besideId(text, id)).not.toContain("412");
      expect((await read(later.turnId)).text).toContain(id);
      h.now.sharing = "internal";
      expect((await read(later.turnId, { handoff_id: id })).text).toContain(
        "It came to 412.",
      );
    },
  );

  test("[보안] the tool of work cut off midway is named only where the company alone reads", async () => {
    const { thread, id } = await handedOn();
    await cutOffIn(w.db, await receiverSessionOf(w.db, id), "create_issue");
    await h.apiPass();
    await h.wakes();
    await w.runNext(REPLY);
    await w.endings();
    const later = await w.askedTurn(thread.topicId);
    for (const args of [{}, { handoff_id: id }]) {
      for (const sharing of ["external", null] as const) {
        h.now.sharing = sharing;
        const { text } = await read(later.turnId, args);
        expect(text).toContain("cut off midway");
        expect(text).not.toContain("create_issue");
      }
      h.now.sharing = "internal";
      expect((await read(later.turnId, args)).text).toContain("create_issue");
    }
  });

  test("[보안] work told of another channel is named without its words to a turn that did not read it", async () => {
    h.now.reads = { open: true, elsewhere: true, channels: ["C0OTHER"] };
    const { thread, id } = await cameBack();
    await h.wakes();
    await w.runNext(REPLY);
    await w.endings();
    h.now.reads = { open: true, elsewhere: false, channels: [] };
    const later = await w.askedTurn(thread.topicId);
    const { text } = await read(later.turnId, { handoff_id: id });
    expect(text).toContain(id);
    expect(besideId(text, id)).not.toContain("412");
    expect(text).not.toContain("third quarter");
  });

  test("[보안] a turn woken by such work answers for the channels its giver's turn read", async () => {
    h.now.reads = { open: true, elsewhere: true, channels: ["C0OTHER"] };
    const { asked } = await cameBack();
    const read = (channel: string, refused: string | null) =>
      sql(
        `INSERT INTO conversation_turn_channel_reads
           (turn_id, team_id, channel_id, method, posts, refused)
         VALUES ($1, $2, $3, 'history', 2, $4)`,
        asked.turnId,
        FOLLOW_UP_TEAM,
        channel,
        refused,
      );
    await read("C0OTHER", null);
    await read("C0HELD", "withheld");
    await read("C0NEVER", "channel_off");
    expect(await h.wakes()).toMatchObject({ queued: 1 });
    const { turnId } = await w.runNext(REPLY);
    const { rows } = await w.client.query(
      `SELECT channel_id FROM conversation_turn_channel_reads
       WHERE turn_id = $1 ORDER BY channel_id`,
      [turnId],
    );
    expect(rows).toEqual([{ channel_id: "C0HELD" }, { channel_id: "C0OTHER" }]);
  });

  test.each([
    ["the one that comes back", 1, 0],
    ["one still going", 0, 0],
    ["one left for the next message", 40, 39],
  ])(
    "[보안] a turn told the title of work that was told of another channel answers for it: %s",
    async (_, titled, before) => {
      const title = "What the other channel plans";
      const thread = await w.newThread();
      const asked = await w.askedTurn(thread.topicId);
      const other = await h.receiver();
      await h.within(asked.turnId, async (held) => {
        for (let n = 0; n <= before; n += 1) {
          expect(
            await h.handOff(held, receiver, { request: `Add up part ${n}.` }),
          ).toMatchObject({ isError: false });
          // One turn's calls do not reach what one message holds.
          await sql(
            "UPDATE conversation_turn_permits SET tool_calls = 0 WHERE turn_id = $1",
            asked.turnId,
          );
        }
        await sql(
          `INSERT INTO conversation_turn_channel_reads
           (turn_id, team_id, channel_id, method, posts)
         VALUES ($1, $2, 'C0OTHER', 'history', 2)`,
          asked.turnId,
          FOLLOW_UP_TEAM,
        );
        h.now.reads = { open: true, elsewhere: true, channels: ["C0OTHER"] };
        expect(await h.handOff(held, other, { title })).toMatchObject({
          isError: false,
        });
      });
      await w.answered(asked.turnId);
      await h.apiPass();
      const given = await h.given();
      expect(given.map(({ toldChannels }) => toldChannels)).toEqual([
        ...Array(before + 1).fill(null),
        { channels: ["C0OTHER"] },
      ]);
      const asks = async (id: HandoffId) => {
        await h.receiverCalls(id, ASK_GIVER_TOOL, { question: "Which year?" });
        await h.done(id, "I asked.");
      };
      if (before === 0) {
        const back = given[titled];
        if (back === undefined) throw new Error("not handed on");
        await asks(back.id);
      } else {
        for (const { id } of given) await h.done(id);
      }
      await h.apiPass();
      expect(await h.wakes()).toMatchObject({ queued: 1 });
      const { turn, turnId } = await w.runNext(REPLY);
      expect(turn.input.text).toContain(title);
      const { rows } = await w.client.query(
        "SELECT channel_id FROM conversation_turn_channel_reads WHERE turn_id = $1",
        [turnId],
      );
      expect(rows).toEqual([{ channel_id: "C0OTHER" }]);
    },
  );

  test.each([
    ["of another channel", ["C0OTHER"], false],
    ["of its own channel alone", [FOLLOW_UP_CHANNEL], null],
    ["of a place that is not known", null, false],
    ["of a package update", [], true],
  ])("[보안] and for the work it was told of: %s", async (_, channels, of) => {
    const { asked } = await cameBack();
    const workId = crypto.randomUUID();
    await sql(
      "INSERT INTO agent_work_reads (turn_id, work_id, channel_ids, of_update) VALUES ($1, $2, $3, $4)",
      asked.turnId,
      workId,
      channels,
      of,
    );
    expect(await h.wakes()).toMatchObject({ queued: 1 });
    const { turnId } = await w.runNext(REPLY);
    const { rows } = await w.client.query(
      "SELECT work_id, channel_ids, of_update FROM agent_work_reads WHERE turn_id = $1",
      [turnId],
    );
    expect(rows).toEqual([
      { work_id: workId, channel_ids: channels, of_update: of },
    ]);
  });
});

describe("a stop reaches the work handed on from a thread", () => {
  const STOPPED = { state: "ended", endReason: "giver_stopped" } as const;
  let slackAppId: string;
  beforeEach(async () => {
    const [app] = await w.db
      .select({ id: schema.slackApps.id })
      .from(schema.slackApps)
      .where(eq(schema.slackApps.agentId, w.world.agentId));
    slackAppId = app?.id ?? "";
  });
  const threadOf = ({ threadTs }: Thread) => ({
    agentId: w.world.agentId,
    teamId: FOLLOW_UP_TEAM,
    channelId: FOLLOW_UP_CHANNEL,
    threadTs,
  });
  const line = (thread: Thread, onceKey: string) => ({
    workspaceId: w.world.workspaceId,
    agentId: w.world.agentId,
    appId: slackAppId,
    installationId: w.place.installationId,
    kind: "failure_notice" as const,
    channelId: FOLLOW_UP_CHANNEL,
    threadTs: thread.threadTs,
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: { tells: "workStopped" as const, text: "Stopped." },
    dedupeKey: onceKey,
  });

  test("the person's stop word ends it and the session that does it, says so once, and nothing wakes", async () => {
    const { thread, id } = await handedOn();
    const store = schema.createPostgresThreadConversationReads(w.db);
    const stop = (key = "stop:1") =>
      store.stopHandedOn(
        threadOf(thread),
        w.person.slackUserId,
        line(thread, key),
      );
    expect(await stop()).toBe(true);
    // The post's other event: the same stop, said once.
    expect(await stop()).toBe(true);
    expect(await stop("stop:2")).toBe(false);
    const { rows } = await w.client.query("SELECT 1 FROM slack_outbox");
    expect(rows).toHaveLength(1);
    expect(await states()).toEqual([STOPPED]);
    await h.apiPass();
    const [session] = await w.db
      .select({ admission: schema.sessions.admissionState })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, await receiverSessionOf(w.db, id)));
    expect(session?.admission).toBe("closed");
    expect(await h.wakes()).toEqual(QUIET);
  });

  test("a stop word read again does not end what was handed on after it", async () => {
    const { thread } = await handedOn();
    const store = schema.createPostgresThreadConversationReads(w.db);
    const stop = () =>
      store.stopHandedOn(
        threadOf(thread),
        w.person.slackUserId,
        line(thread, "stop:1"),
      );
    await stop();
    const asked = await w.askedTurn(thread.topicId);
    await h.within(asked.turnId, (held) => h.handOff(held, receiver));
    expect(await stop()).toBe(true);
    expect((await states()).map(({ state }) => state)).toEqual([
      "ended",
      "opening",
    ]);
  });

  test("[보안] someone else's stop word ends nothing", async () => {
    const { thread } = await handedOn();
    const store = schema.createPostgresThreadConversationReads(w.db);
    expect(
      await store.stopHandedOn(
        threadOf(thread),
        "U0OTHER",
        line(thread, "stop:1"),
      ),
    ).toBe(false);
    expect((await states())[0]?.state).toBe("working");
  });

  test("an emergency stop of the agent: turned on again, nothing wakes by itself, and a turn a person calls there goes on from what had come back", async () => {
    const back = await cameBack();
    await handedOn();
    await emergencyStop();
    expect(await h.wakes()).toEqual(QUIET);
    await reenabled();
    await h.apiPass();
    expect(await h.wakes()).toEqual(QUIET);
    expect(await wokenTurns()).toBe(0);
    expect((await states()).at(-1)).toEqual(STOPPED);
    const { turnId } = await w.askedTurn(back.thread.topicId);
    const { text } = await h.within(turnId, (held) =>
      h.call(held, READ_HANDOFFS_TOOL, { handoff_id: back.id }),
    );
    expect(text).toContain("It came to 412.");
  });

  test("an emergency stop of the channel ends what its threads handed on and what came back, for good", async () => {
    await cameBack();
    const { id } = await handedOn();
    const store = schema.createPostgresSurfaceBindingStore(w.db);
    const stopped = await store.emergencyStop({
      principal: w.admin,
      workspaceId: w.world.workspaceId,
      agentId: w.world.agentId,
      bindingId: w.place.bindingId,
      reason: "a leak suspected",
    });
    expect(stopped.outcome).toBe("stopped");
    expect((await states()).at(-1)).toEqual(STOPPED);
    const sessionId = await receiverSessionOf(w.db, id);
    const { rows: turns } = await w.client.query(
      "SELECT 1 FROM turns WHERE session_id = $1 AND ended_at IS NULL",
      [sessionId],
    );
    expect(turns).toEqual([]);
    await sql(
      `UPDATE surface_bindings SET mode = 'on', emergency_stopped_at = NULL,
         emergency_stopped_by = NULL, emergency_stop_reason = NULL,
         emergency_stop_prior_mode = NULL`,
    );
    await h.apiPass();
    const [session] = await w.db
      .select({ admission: schema.sessions.admissionState })
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId));
    expect(session?.admission).toBe("closed");
    expect(await h.wakes()).toEqual(QUIET);
    expect(await wokenTurns()).toBe(0);
  });

  test("a turn the answer woke that an emergency stop ended is not woken again", async () => {
    await cameBack();
    await h.wakes();
    await emergencyStop();
    await reenabled();
    expect(await h.wakes()).toEqual({ ...QUIET, given_up: 1 });
    expect(await h.wakes()).toEqual(QUIET);
    expect(await wokenTurns()).toBe(1);
  });

  test("an answer the woken turn gave that an emergency stop kept unsaid wakes no other, and a turn a person calls there reads what had come back", async () => {
    const back = await cameBack();
    await h.wakes();
    const { turnId } = await w.runNext(REPLY);
    await emergencyStop();
    const { rows } = await w.client.query<{ given_up: boolean }>(
      "SELECT given_up_at IS NOT NULL AS given_up FROM conversation_turns WHERE id = $1",
      [turnId],
    );
    expect(rows).toEqual([{ given_up: true }]);
    await reenabled();
    expect(await h.wakes()).toEqual(QUIET);
    expect(await wokenTurns()).toBe(1);
    const asked = await w.askedTurn(back.thread.topicId);
    const { text } = await h.within(asked.turnId, (held) =>
      h.call(held, READ_HANDOFFS_TOOL, { handoff_id: back.id }),
    );
    expect(text).toContain("It came to 412.");
  });

  describe("[보안] an owner hides the thread", () => {
    const hiding = () => hidingBy(w.db, w.world.workspaceId, w.admin);

    test("while the work goes on: it ends, its session is hidden too, and no answer of it wakes a turn", async () => {
      const { thread, id } = await handedOn();
      const sessionId = await receiverSessionOf(w.db, id);
      const hiddenId = await hiding().hide(thread.topicId);
      expect(await states()).toEqual([STOPPED]);
      expect(await hiddenNow(w.db, sessionId)).toBe(true);
      await h.apiPass();
      await hiding().restore(hiddenId);
      await h.apiPass();
      expect(await h.wakes()).toEqual(QUIET);
      expect(await wokenTurns()).toBe(0);
    });

    test("found by the session that does the work, it is the same thread", async () => {
      const { id } = await handedOn();
      await hiding().hide(await receiverSessionOf(w.db, id));
      const { rows } = await sql(
        "SELECT slack_thread_ts IS NOT NULL AS thread FROM hidden_conversations",
      );
      expect(rows).toEqual([{ thread: true }]);
      expect(await states()).toEqual([STOPPED]);
    });

    test("as a pass gives the answer back to be told again: no turn is told of it", async () => {
      const { thread } = await cameBack();
      await hiding().hide(thread.topicId);
      expect(await h.wakes()).toEqual(QUIET);
      await sql("UPDATE agent_handoffs SET end_told_at = NULL");
      expect(await h.wakes()).toEqual({ ...QUIET, given_up: 1 });
      expect(await wokenTurns()).toBe(0);
    });

    test("while a turn the answer woke waits to run: it is not woken again, however soon the thread is restored", async () => {
      const { thread } = await cameBack();
      expect(await h.wakes()).toEqual({ ...QUIET, queued: 1 });
      await hiding().restore(await hiding().hide(thread.topicId));
      expect(await h.wakes()).toEqual(QUIET);
      expect(await wokenTurns()).toBe(1);
    });

    test("a turn an answer woke in another thread still runs", async () => {
      const { thread } = await cameBack();
      const other = await cameBack();
      expect(await h.wakes()).toEqual({ ...QUIET, queued: 2 });
      await hiding().hide(thread.topicId);
      const { rows } = await sql(
        `SELECT t.topic_id, k.state FROM handoff_wakes k
         JOIN conversation_turns t ON t.id = k.turn_id ORDER BY k.state`,
      );
      expect(rows).toEqual([
        { topic_id: thread.topicId, state: "given_up" },
        { topic_id: other.thread.topicId, state: "open" },
      ]);
    });

    test("once the woken turn answered: what it was told stays told", async () => {
      const { thread } = await cameBack();
      await h.wakes();
      await w.runNext(FAILED);
      await w.endings();
      expect(await h.wakes()).toMatchObject({ queued: 1 });
      await w.runNext(REPLY);
      await hiding().restore(await hiding().hide(thread.topicId));
      expect(await h.wakes()).toEqual(QUIET);
      const { rows } = await sql(
        "SELECT state FROM handoff_wakes ORDER BY attempt",
      );
      expect(rows).toEqual([{ state: "again" }, { state: "taken" }]);
    });

    test("before the work began: it ends and opens no session", async () => {
      const thread = await w.newThread();
      const asked = await w.askedTurn(thread.topicId);
      await h.within(asked.turnId, (held) => h.handOff(held, receiver));
      await w.answered(asked.turnId);
      await hiding().hide(thread.topicId);
      await h.apiPass();
      const [given] = await h.given();
      expect(given?.endReason).toBe("giver_stopped");
      expect(given?.receiverSessionId).toBeNull();
    });
  });

  test("the agent's Slack app is closed", async () => {
    await handedOn();
    await schema.closeSlackApp(w.db, {
      workspaceId: w.world.workspaceId,
      slackAppId: randomUUID(),
      appId: null,
      agentId: w.world.agentId,
      closedBy: null,
    });
    expect(await states()).toEqual([STOPPED]);
    expect(await h.wakes()).toEqual(QUIET);
  });
});
