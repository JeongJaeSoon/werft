import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationTopicId,
  ConversationTurnId,
  SessionId,
  WebSessionId,
} from "@werft-ai/contracts";
import {
  EMPTY_SOURCE_SET,
  SOURCE_SET_LIMIT,
  sourceSetOf,
  storedSourceSet,
  turnBegunBy,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { revokeLoginSession } from "../access-control/login-sessions.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresTalkFoldStore } from "../conversations/topic-summaries.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { attachMessageFiles } from "../sessions/message-files.ts";
import { ownAccountHolder } from "../sessions/session-mcp-audience.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { createPostgresConversationTasks } from "./conversation-tasks.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let effects: ReturnType<typeof dmWork>["effects"];
let threadsOf: ReturnType<typeof dmWork>["threadsOf"];
let createSession: ReturnType<typeof dmWork>["createSession"];
let saidInThread: ReturnType<typeof dmWork>["saidInThread"];
let uploaded: ReturnType<typeof dmWork>["uploaded"];

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  ({ effects, threadsOf, createSession, saidInThread, uploaded } = dmWork(
    db,
    world,
  ));
}, 60_000);

afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;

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
      const { rows } = await client.query<{
        message: string;
        talk: string;
        sources: string;
      }>(
        `SELECT t.message, t.talk_before ->> 'text' AS talk,
           t.sources::text AS sources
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
      expect(first?.message).not.toContain("Friday");
      expect(first?.talk).toContain("the launch is Friday");
      expect(first?.talk).toContain("noted, Friday");
      expect(first?.talk).not.toContain("secret plan");
      expect(first?.talk).not.toContain("noodles");
      expect(first?.sources).toContain(before.inputId);
    });

    test("and how the request was read, after months of a talk that read more posts than one session lists", async () => {
      const dm = await world.person({ linked: false });
      const reads = createPostgresConversationReadToolStore(db);
      const post = (ts: string) => ({
        inputId: null,
        place: { teamId: world.teamId, channelId: "C0NEWS", ts },
      });
      const readPosts: string[] = [];
      let topicId = "" as ConversationTopicId;
      for (let day = 0; day < 140; day += 1) {
        const { receipt, turnId } = await dm.writeOnWeb(
          `day ${day}, any news?`,
        );
        ({ topicId } = receipt);
        const read = [world.nextTs(), world.nextTs()];
        expect(await reads.addDirectSources(turnId, read.map(post), [])).toBe(
          true,
        );
        readPosts.push(...read);
        await dm.decided(turnId, `news of day ${day}`);
      }
      const folds = createPostgresTalkFoldStore(db);
      for (let stretch = 0; stretch < 2; stretch += 1) {
        const { messages, readAt } = await folds.read(topicId, 50);
        const text = `notes of stretch ${stretch}`;
        expect(await folds.add(topicId, { text, messages, readAt })).toBe(true);
      }
      expect(readPosts.length).toBeGreaterThan(SOURCE_SET_LIMIT);

      const { receipt, turnId } = await dm.writeOnWeb("그럼 그대로 진행해 줘");
      await dm.askedForWork(turnId);
      expect(await effects(dm).spawn(turnId)).toBe("opened");
      const { rows } = await client.query<{
        message: string;
        stays_private: boolean;
        sources: unknown;
      }>(
        `SELECT t.message, s.stays_private, t.sources
         FROM conversation_turn_sessions l
         JOIN turns t ON t.session_id = l.session_id
         JOIN sessions s ON s.id = l.session_id
         WHERE l.turn_id = $1`,
        [turnId],
      );
      const first = rows[0];
      expect(first?.message).toContain("Goal: look");
      expect(first?.stays_private).toBe(true);
      const { direct, inherited, overflow } = sourceSetOf(first?.sources);
      expect(overflow).toBe(false);
      expect(direct.map(({ inputId }) => inputId)).toEqual([receipt.inputId]);
      // The answers it was told of are named by every post they came from.
      const named = inherited.map(({ place }) => place?.ts);
      expect(named).toEqual(expect.arrayContaining(readPosts.slice(-40)));
    }, 60_000);

    test("and with the files sent just before it, whose message it then comes from too", async () => {
      const dm = await world.person({ linked: false });
      const file = await uploaded(dm, "march.csv", new Uint8Array(3));
      const sent = await dm.writeOnWeb("here it is");
      await attachMessageFiles(db, [file], { inputId: sent.receipt.inputId });
      await dm.decided(sent.turnId, "what shall I do with it?");
      const { receipt, turnId } = await dm.writeOnWeb("sum it up");
      await dm.askedForWork(turnId);
      expect(await effects(dm).spawn(turnId)).toBe("opened");
      const [thread] = await threadsOf(dm);
      const { rows } = await client.query<{ id: string; sources: unknown }>(
        `SELECT f.id, t.sources FROM message_files f
         JOIN turns t ON t.session_id = f.session_id
         WHERE f.session_id = $1`,
        [thread?.session_id],
      );
      expect(rows.map(({ id }) => id)).toEqual([file]);
      const { direct } = sourceSetOf(rows[0]?.sources);
      expect(direct.map(({ inputId }) => inputId).sort()).toEqual(
        [sent.receipt.inputId, receipt.inputId].sort(),
      );
      // Not as one only read, whose deletion leaves the file.
      expect(direct.some(({ read }) => read)).toBe(false);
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
      expect(first?.talk).toContain("what is new?");
      expect(first?.talk).not.toContain("the merger");
    });
  });

  test("[보안] is not opened from a talk that is another person's", async () => {
    const dm = await world.person({ linked: false });
    const other = await world.person({ linked: false });
    const { turnId } = await dm.writeOnWeb("look into it");
    await dm.askedForWork(turnId);
    await client.query(
      "UPDATE conversation_turns SET requester_id = $2 WHERE id = $1",
      [turnId, other.userId],
    );
    expect(await effects(dm).spawn(turnId)).toBe("none");
    expect(await threadsOf(dm)).toEqual([]);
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

describe("[보안] work a web message starts is its person's own", () => {
  type Turn = {
    requester_auth: Record<string, unknown> | null;
    requester_kind: string;
    from_person_message: boolean | null;
  };
  /** The turns of the work, and whose own accounts it may use now. */
  const standing = async (sessionId: string) => {
    const { rows } = await client.query<Turn>(
      `SELECT requester_auth, requester_kind, from_person_message
       FROM turns WHERE session_id = $1 ORDER BY sequence`,
      [sessionId],
    );
    return {
      turns: rows,
      holder: await ownAccountHolder(db, world.workspaceId, sessionId, {
        own: [],
        counted: [],
      }),
    };
  };
  /** What the console starts for them in that sign-in. */
  const inConsole = async (dm: Dm, signIn?: WebSessionId) => {
    const { caller } = effects(dm, signIn === undefined ? {} : { signIn });
    const made = await createSession(caller, {
      idempotencyKey: crypto.randomUUID(),
      body: { message: "look" },
      shareScope: "private",
    });
    return made.session_id;
  };
  const threadOf = async (dm: Dm) =>
    (await threadsOf(dm)).at(-1)?.session_id as string;

  const ends = {
    "still on": async () => {},
    "signed out of": (dm: Dm, signIn: WebSessionId) =>
      revokeLoginSession(db, dm.userId, signIn),
    "run out": (_: Dm, signIn: WebSessionId) =>
      client.query(
        "UPDATE web_sessions SET expires_at = now() - interval '1 hour' WHERE id = $1",
        [signIn],
      ),
  };
  test.each(Object.keys(ends) as (keyof typeof ends)[])(
    "uses their accounts as what the console started does, the sign-in %s",
    async (state) => {
      const dm = await world.person({ linked: false });
      const signIn = await dm.signIn();
      const console = await inConsole(dm, signIn);
      const { turnId } = await dm.writeOnWeb("look into it");
      await dm.askedForWork(turnId);
      await ends[state](dm, signIn);
      expect(await effects(dm).spawn(turnId)).toBe("opened");
      const work = await threadOf(dm);

      const started = await standing(work);
      const direct = await standing(console);
      expect(started.holder).toBe(dm.userId);
      expect(direct.holder).toBe(dm.userId);
      expect(started.turns).toMatchObject([
        {
          requester_auth: { method: "web_session", web_session_id: signIn },
          // A turn a person waits on, handed on from their message.
          from_person_message: true,
        },
      ]);
      expect(direct.turns[0]?.requester_auth).toEqual(
        started.turns[0]?.requester_auth as never,
      );

      const more = await dm.writeOnWeb("and the logs");
      await dm.askedForWork(more.turnId, work);
      expect(await effects(dm).route(more.turnId)).toBe("routed");
      const { turns, holder } = await standing(work);
      expect(holder).toBe(dm.userId);
      expect(turns[1]).toMatchObject({
        requester_auth: { method: "web_session", web_session_id: signIn },
        from_person_message: true,
      });
      // Handed on to another agent, it is work a person began.
      for (const { requester_auth, requester_kind } of turns) {
        expect(
          turnBegunBy({
            kind: requester_kind,
            auth: requester_auth as never,
          }).begunByPerson,
        ).toBe(true);
      }
    },
  );

  test("lends nothing, and starts nothing more, once they are no member", async () => {
    const dm = await world.person({ linked: false });
    const console = await inConsole(dm, await dm.signIn());
    const first = await dm.writeOnWeb("look into it");
    await dm.askedForWork(first.turnId);
    await effects(dm).spawn(first.turnId);
    const work = await threadOf(dm);
    const second = await dm.writeOnWeb("and the logs");
    await dm.askedForWork(second.turnId);
    await client.query(
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
      [dm.userId],
    );
    expect((await standing(work)).holder).toBeNull();
    expect((await standing(console)).holder).toBeNull();
    expect(await effects(dm).spawn(second.turnId)).toBe("refused");
  });

  test.each(["another person's", "no"] as const)(
    "lends nobody's accounts for a message that names %s sign-in",
    async (named) => {
      const [dm, other] = [
        await world.person({ linked: false }),
        await world.person({ linked: false }),
      ];
      const theirs = await other.signIn();
      if (named === "another person's") dm.writesIn(theirs);
      const { turnId } = await dm.writeOnWeb("look into it");
      await dm.askedForWork(turnId);
      expect(await effects(dm).spawn(turnId)).toBe("opened");
      const { turns, holder } = await standing(await threadOf(dm));
      expect(holder).toBeNull();
      expect(turns).toMatchObject([
        { requester_auth: null, from_person_message: false },
      ]);
    },
  );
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
    await saidInThread(dm, thread.session_id, "in the thread");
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
    const told = async (
      turn: number,
      over: {
        kind?: "reply" | "failure_notice" | "notice";
        channelId?: string;
        threadTs?: string;
      } = {},
    ) => {
      // What went out before is not in the way of this one.
      await client.query("DELETE FROM slack_outbox WHERE session_id = $1", [
        thread.session_id,
      ]);
      const dedupeKey = `${over.kind ?? "reply"}:${links[0]?.id}:${turn}`;
      await world.outbox.enqueue({
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        appId: world.slackAppId,
        installationId: world.installationId,
        kind: "reply",
        channelId: dm.channelId,
        threadTs: ts,
        surfaceUserId: over.kind === "notice" ? "U0PERSON" : null,
        sessionLinkId: links[0]?.id ?? null,
        sessionId: thread.session_id,
        body: { text: "done" },
        dedupeKey,
        sources: { direct: [], inherited: [] },
        sourcesTurn: turn,
        ...over,
      } as Parameters<typeof world.outbox.enqueue>[0]);
      const claims = await world.outbox.claim({ limit: 10, leaseMs: 60_000 });
      const row = claims.find((each) => each.dedupeKey === dedupeKey);
      if (row === undefined) throw new Error("nothing to send");
      const begun = await world.outbox.beginSend(row);
      if (typeof begun !== "object") throw new Error(`not sent: ${begun}`);
      const foot = await world.outbox.postFoot?.(row.id);
      return { inTalk: begun.alsoInTalk === true, answers: foot?.answers };
    };
    expect(await told(1)).toEqual({ inTalk: true, answers: null });
    expect(await told(2)).toEqual({ inTalk: false, answers: null });
    expect(await told(3)).toEqual({ inTalk: true, answers: "and the logs" });
    // The message it goes on with stands above the thread.
    expect(await told(4)).toEqual({ inTalk: true, answers: null });

    // Its end is told there, not what it says on the way, nor a post of it
    // that goes to another place than the thread's own.
    const inTalk = async (...of: Parameters<typeof told>) =>
      (await told(...of)).inTalk;
    expect(await inTalk(1, { kind: "failure_notice" })).toBe(true);
    expect(await inTalk(1, { kind: "notice" })).toBe(false);
    expect(await inTalk(1, { threadTs: world.nextTs() })).toBe(false);
    expect(await inTalk(1, { channelId: "D0ELSEWHERE" })).toBe(false);

    // Deleted in Slack, the words are not said again.
    const { ts: gone } = await dm.mirrored(third.receipt.inputId);
    await client.query(
      `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
       VALUES ($1, $2, $3, $4, now())`,
      [world.workspaceId, world.teamId, dm.channelId, gone],
    );
    expect(await told(3)).toEqual({ inTalk: true, answers: null });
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

    const made = await createSession(effects(dm).caller, {
      idempotencyKey: crypto.randomUUID(),
      body: { message: "look" },
    });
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
