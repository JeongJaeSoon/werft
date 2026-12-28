import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { ConversationTurnId, SessionId } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  EMPTY_SOURCE_SET,
  routeWebTurn,
  type SessionService,
  SessionServiceError,
  spawnWebTask,
  storedSourceSet,
} from "@werft-ai/platform";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTopicTurnContexts } from "../conversations/context-fragments.ts";
import { createPostgresSessionUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { TEST_MODEL } from "../testing/spec-pins.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";
import { createPostgresWebTasks } from "./web-tasks.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

/** The session a start makes, by the real acceptance. */
const createSession: SessionService["createSession"] = async (
  caller,
  { body, idempotencyKey, ...given },
) => {
  const taken = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    principal: caller,
    callerSubject: caller.subject,
    idempotencyKey,
    payloadHash: idempotencyKey,
    repository: "none",
    agentReleaseId: world.releaseId,
    model: TEST_MODEL,
    message: body.message,
    channel: "web",
    limits: { storageLimitBytes: 1e15 },
    ...given,
  } as Parameters<
    ReturnType<typeof createPostgresSessionUnitOfWork>["acceptInputAtomic"]
  >[0]);
  if (taken.outcome === "source_deleted") {
    throw new SessionServiceError("SOURCE_DELETED", "deleted");
  }
  if (!("response" in taken)) throw new Error(taken.outcome);
  return taken.response;
};

/** A message in a session, by the real acceptance: of a turn, or its own. */
const appendMessage: SessionService["appendMessage"] = async (
  caller,
  sessionId,
  { body, ...given },
) => {
  const taken = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: caller,
    callerSubject: caller.subject,
    sessionId,
    payloadHash: given.idempotencyKey,
    message: body.message,
    channel: "web",
    limits: { storageLimitBytes: 1e15 },
    ...given,
  } as Parameters<
    ReturnType<typeof createPostgresSessionUnitOfWork>["appendInputAtomic"]
  >[0]);
  if (!("response" in taken)) throw new Error(taken.outcome);
  return taken.response;
};

function effects(dm: Dm, over: { allowed?: boolean } = {}) {
  const caller: Caller = callerFor(
    userPrincipal(dm.userId, world.workspaceId, "member") as never,
    { kind: "web" },
    crypto.randomUUID(),
  );
  const deps: Parameters<typeof spawnWebTask>[0] = {
    store: createPostgresWebTasks(db, world.secretKey),
    sessions: { createSession, appendMessage },
    authorization: {
      authorize: async () =>
        ({ outcome: "allow", reason_code: "allowed" }) as never,
    },
    requester: async () =>
      over.allowed === false ? "requester_not_allowed" : caller,
    repositoriesOf: async () => null,
    channelReads: {
      standing: async () => ({
        open: true,
        elsewhere: false,
        channels: [],
        found: null,
      }),
    },
    talkBefore: createPostgresTopicTurnContexts(db, async () => null)
      .talkBefore,
    carriedAuthors: async () => [],
    logger: { info() {}, warn() {} },
  };
  return {
    caller,
    spawn: (turnId: ConversationTurnId) => spawnWebTask(deps, turnId),
    route: (turnId: ConversationTurnId) => routeWebTurn(deps, turnId),
  };
}

/** Where each of the DM's messages went, with the thread's work and place. */
const threadsOf = async (dm: Dm) =>
  (
    await client.query<{
      message_id: string;
      topic_id: string;
      session_id: string;
      slack_thread_ts: string | null;
      link_thread: string | null;
    }>(
      `SELECT mt.message_id, th.id AS topic_id, th.session_id,
         th.slack_thread_ts, l.thread_id AS link_thread
       FROM conversation_message_threads mt
       JOIN conversation_topics th ON th.id = mt.topic_id
       LEFT JOIN session_links l ON l.session_id = th.session_id
       WHERE th.conversation_id = $1 ORDER BY mt.placed_at`,
      [dm.conversationId],
    )
  ).rows;

describe("work a web message of the talk asks for", () => {
  test("opens a thread of its own that is the person's alone, with no Slack to be in", async () => {
    const dm = await world.person({ linked: false });
    const { receipt, turnId } = await dm.writeOnWeb("look into it");
    await dm.askedForWork(turnId);
    expect(await effects(dm).spawn(turnId)).toBe("opened");
    // Run again, it is the same work.
    expect(await effects(dm).spawn(turnId)).toBe("none");

    const [thread, ...others] = await threadsOf(dm);
    expect(others).toEqual([]);
    expect(thread).toMatchObject({
      message_id: receipt.inputId,
      slack_thread_ts: null,
      link_thread: null,
    });
    expect(thread?.topic_id).not.toBe(receipt.topicId);
    const { rows } = await client.query(
      `SELECT sh.scope, s.parent_conversation_id, s.created_by_user_id,
         s.task_request, t.requester_id
       FROM sessions s JOIN turns t ON t.session_id = s.id
       JOIN session_shares sh ON sh.session_id = s.id WHERE s.id = $1`,
      [thread?.session_id],
    );
    expect(rows).toMatchObject([
      {
        scope: "private",
        parent_conversation_id: dm.conversationId,
        created_by_user_id: dm.userId,
        task_request: { inputId: receipt.inputId, text: "look into it" },
        requester_id: dm.userId,
      },
    ]);
  });

  test.each(["before", "after"] as const)(
    "is in the thread under the message in Slack, posted there %s the work opened",
    async (posted) => {
      const dm = await world.person();
      await dm.writeInSlack("so the DM is known");
      const { receipt, turnId } = await dm.writeOnWeb("look into it");
      await dm.askedForWork(turnId);
      let ts = "";
      if (posted === "before") ({ ts } = await dm.mirrored(receipt.inputId));
      expect(await effects(dm).spawn(turnId)).toBe("opened");
      if (posted === "after") ({ ts } = await dm.mirrored(receipt.inputId));
      expect(await threadsOf(dm)).toMatchObject([
        {
          message_id: receipt.inputId,
          slack_thread_ts: ts,
          link_thread: ts,
        },
      ]);
      // Its question stands above the thread: it is not posted again in it.
      const owed = await world.outbox.unpostedInstructions(100);
      const [thread] = await threadsOf(dm);
      expect(
        owed.filter((each) => each.sessionId === thread?.session_id),
      ).toEqual([]);
    },
  );

  test("goes to the thread a reply under the message made first", async () => {
    const dm = await world.person();
    await dm.writeInSlack("so the DM is known");
    const { receipt, turnId } = await dm.writeOnWeb("look into it");
    await dm.askedForWork(turnId);
    expect(await effects(dm).spawn(turnId)).toBe("opened");
    const next = world.nextTs();
    const seconds = Number(next.split(".")[1]) + 2;
    const post = `1700000000.${String(seconds).padStart(6, "0")}`;
    const reply = await dm.writeInSlack("any news?", post);
    const { ts } = await dm.mirrored(receipt.inputId);
    expect(ts).toBe(post);
    expect(await threadsOf(dm)).toMatchObject([
      { topic_id: reply.topicId, slack_thread_ts: ts, link_thread: ts },
    ]);
  });

  describe("starts knowing the talk before it", () => {
    /** What the opened work's first turn was given, and all of its sources. */
    const given = async (turnId: ConversationTurnId) => {
      const { rows } = await client.query<{ message: string; sources: string }>(
        `SELECT t.message, t.sources::text AS sources
         FROM conversation_turn_sessions l
         JOIN turns t ON t.session_id = l.session_id
         WHERE l.turn_id = $1`,
        [turnId],
      );
      return rows[0];
    };
    const said = async (dm: Dm, text: string, answer: string) => {
      const { receipt, turnId } = await dm.writeOnWeb(text);
      await dm.decided(turnId, answer);
      return { inputId: receipt.inputId, turnId };
    };

    test("[보안] and no word of another person's, nor what came after", async () => {
      const [dm, other] = [await world.person(), await world.person()];
      const before = await said(dm, "the launch is Friday", "noted, Friday");
      await said(other, "my own secret plan", "kept to us");
      const { turnId } = await dm.writeOnWeb("look into it");
      await dm.askedForWork(turnId);
      await said(dm, "and lunch?", "noodles");
      expect(await effects(dm).spawn(turnId)).toBe("opened");
      const first = await given(turnId);
      expect(first?.message.startsWith("look into it")).toBe(true);
      expect(first?.message).toContain("the launch is Friday");
      expect(first?.message).toContain("noted, Friday");
      expect(first?.message).not.toContain("secret plan");
      expect(first?.message).not.toContain("noodles");
      expect(first?.sources).toContain(before.inputId);
    });

    test("[보안] but not an answer made from another channel", async () => {
      const dm = await world.person();
      const { turnId: asked } = await said(dm, "what is new?", "the merger");
      await client.query(
        `UPDATE conversation_turns SET sources = $2 WHERE id = $1`,
        [
          asked,
          storedSourceSet({
            ...EMPTY_SOURCE_SET,
            direct: [
              {
                inputId: null,
                place: {
                  teamId: world.teamId,
                  channelId: "C0OTHER",
                  ts: world.nextTs(),
                },
              },
            ],
          }),
        ],
      );
      const { turnId } = await dm.writeOnWeb("look into it");
      await dm.askedForWork(turnId);
      expect(await effects(dm).spawn(turnId)).toBe("opened");
      const first = await given(turnId);
      expect(first?.message).toContain("what is new?");
      expect(first?.message).not.toContain("the merger");
    });
  });

  test("[보안] is not opened for someone who may no longer ask it", async () => {
    const dm = await world.person();
    const { turnId } = await dm.writeOnWeb("look into it");
    await dm.askedForWork(turnId);
    expect(await effects(dm, { allowed: false }).spawn(turnId)).toBe("refused");
    expect(await threadsOf(dm)).toEqual([]);
  });

  test("handed to work of another thread, is that thread's too", async () => {
    const dm = await world.person({ linked: false });
    const first = await dm.writeOnWeb("look into it");
    await dm.askedForWork(first.turnId);
    await effects(dm).spawn(first.turnId);
    const [opened] = await threadsOf(dm);
    const second = await dm.writeOnWeb("and the logs");
    await dm.askedForWork(second.turnId, opened?.session_id);
    expect(await effects(dm).route(second.turnId)).toBe("routed");
    expect(await threadsOf(dm)).toMatchObject([
      { message_id: first.receipt.inputId, topic_id: opened?.topic_id },
      { message_id: second.receipt.inputId, topic_id: opened?.topic_id },
    ]);
    const { rows } = await client.query(
      "SELECT sequence, message FROM turns WHERE session_id = $1 ORDER BY sequence",
      [opened?.session_id],
    );
    expect(rows).toMatchObject([
      { sequence: 1 },
      { sequence: 2, message: "and the logs" },
    ]);
  });
});

describe("what the work of a thread says", () => {
  test("is told in the DM too when it answers the DM, and in the thread alone when asked there", async () => {
    const dm = await world.person();
    await dm.writeInSlack("so the DM is known");
    const first = await dm.writeOnWeb("look into it");
    const { ts } = await dm.mirrored(first.receipt.inputId);
    await dm.askedForWork(first.turnId);
    await effects(dm).spawn(first.turnId);
    const [thread] = await threadsOf(dm);
    if (thread === undefined) throw new Error("no thread");
    await appendMessage(effects(dm).caller, thread.session_id, {
      idempotencyKey: crypto.randomUUID(),
      body: { message: "in the thread", mode: "enqueue" },
    });
    const third = await dm.writeOnWeb("and the logs");
    await dm.askedForWork(third.turnId, thread.session_id);
    await effects(dm).route(third.turnId);
    // The work woke by itself, to go on with what the DM asked first.
    await client.query(
      `INSERT INTO turns (session_id, sequence, message, status, asked_sequence)
       VALUES ($1, 4, 'go on', 'completed', 1)`,
      [thread.session_id],
    );

    const { rows: links } = await client.query<{ id: string }>(
      "SELECT id FROM session_links WHERE session_id = $1",
      [thread.session_id],
    );
    const told = async (turn: number) => {
      // What went out before is not in the way of this one.
      await client.query("DELETE FROM slack_outbox WHERE kind = 'reply'");
      const dedupeKey = `reply:${links[0]?.id}:${turn}`;
      await world.outbox.enqueue({
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        appId: world.slackAppId,
        installationId: world.installationId,
        kind: "reply",
        channelId: dm.channelId,
        threadTs: ts,
        surfaceUserId: null,
        sessionLinkId: links[0]?.id ?? null,
        sessionId: thread.session_id,
        body: { tells: "answer", text: "done" },
        dedupeKey,
        sources: EMPTY_SOURCE_SET,
        sourcesTurn: turn,
      });
      const claims = await world.outbox.claim({ limit: 10, leaseMs: 60_000 });
      const row = claims.find((each) => each.dedupeKey === dedupeKey);
      if (row === undefined) throw new Error("nothing to send");
      const begun = await world.outbox.beginSend(row);
      if (typeof begun !== "object") throw new Error(`not sent: ${begun}`);
      return begun.alsoInTalk === true;
    };
    expect(await told(1)).toBe(true);
    expect(await told(2)).toBe(false);
    expect(await told(3)).toBe(true);
    expect(await told(4)).toBe(true);
  });
});

describe("work a Slack message of the talk asks for", () => {
  const tasks = () => createPostgresConversationTasks(db, world.secretKey);

  test("is asked for in the thread under the message, and that is where the message went", async () => {
    const dm = await world.person();
    const { ts, turnId, messageId, topicId } =
      await dm.writeInSlack("look into it");
    await dm.askedForWork(turnId);
    const task = await tasks().pending(turnId);
    if (task === null) throw new Error("no task");
    expect(task.thread).toMatchObject({ threadTs: ts, messageTs: ts });
    const thread = await tasks().threadOf(task);
    expect(thread).not.toBe(topicId);

    const made = await createSession(
      callerFor(
        userPrincipal(dm.userId, world.workspaceId, "member") as never,
        { kind: "web" },
        crypto.randomUUID(),
      ),
      { idempotencyKey: crypto.randomUUID(), body: { message: "look" } },
    );
    await tasks().settle(
      task,
      { effect: "opened", sessionId: made.session_id as SessionId },
      null,
    );
    expect(await threadsOf(dm)).toMatchObject([
      {
        message_id: messageId,
        topic_id: thread,
        session_id: made.session_id,
        slack_thread_ts: ts,
      },
    ]);
  });

  test("refused, is said in the talk, and no thread is made of it", async () => {
    const dm = await world.person();
    const { turnId } = await dm.writeInSlack("look into it");
    await dm.askedForWork(turnId);
    const task = await tasks().pending(turnId);
    if (task === null) throw new Error("no task");
    await tasks().settle(
      task,
      { effect: "refused" },
      { message: "taskNoRight" },
    );
    expect(await dm.posted()).toMatchObject([
      { kind: "conversation_reply", thread_ts: "", body: { in_talk: true } },
    ]);
    expect(await threadsOf(dm)).toEqual([]);
  });
});
