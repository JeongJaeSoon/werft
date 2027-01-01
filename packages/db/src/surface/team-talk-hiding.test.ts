import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { parseUserId } from "@werft-ai/contracts";
import type { Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresSessionShareStore } from "../access-control/session-shares.ts";
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { sessionHidingOf } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { idOf, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { talkLines, teamTalkScene, threadIds } from "../testing/team-talk.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
}, 60_000);

afterAll(() => client.close());

const one = async <T>(statement: ReturnType<typeof sql>) =>
  rowsOf<T>(await db.execute(statement))[0];

/**
 * A talk, the team's or a person's DM, with something said in it that opened a
 * session of no thread, and two threads.
 */
async function talkWithThreads(kind: "team" | "dm") {
  const s = await teamTalkScene(db);
  const primaryOwner = await person(db, s.workspaceId, "owner");
  await db.execute(sql`
    UPDATE workspaces SET primary_owner_user_id = ${idOf(primaryOwner)}::uuid
    WHERE id = ${s.workspaceId}::uuid`);
  const mina = await s.teammate();
  const talk =
    kind === "team"
      ? await s.write(mina)
      : await s.person({ linked: false, userId: parseUserId(idOf(mina)) });
  const said = await talk.writeOnWeb("hello all");
  await talk.decided(said.turnId, "Hello.");
  const beside = await s.session(mina, "workspace");
  await db.execute(sql`
    INSERT INTO conversation_turn_sessions (turn_id, session_id)
    VALUES (${said.turnId}::uuid, ${beside}::uuid)`);
  const first = await s.work.askedFor(talk, "sort tickets");
  await s.work.ended(first.sessionId, 1, "Sorted.");
  const second = await s.work.askedFor(talk, "count tickets");
  await s.work.ended(second.sessionId, 1, "Twelve.");
  const hiding = createPostgresConversationHiding(db, "disabled");
  const act = (who: Caller = primaryOwner) => ({
    workspaceId: s.workspaceId,
    userId: idOf(who),
    viewer: {
      userId: idOf(who),
      apiKeyId: null,
      keyAgentId: null,
      agentIds: [s.agentId],
      privateChannels: [],
    },
    principal: who,
    receiptId: randomUUID(),
    reasonWritten: false,
  });
  const byId = (id: string) => ({ by: "id", id }) as const;
  return {
    ...s,
    mina,
    primaryOwner,
    talk,
    said: { ...said.receipt, turnId: said.turnId },
    beside,
    first,
    second,
    act,
    hiding,
    preview: (id: string, by?: Caller) =>
      hiding.preview({ ...act(by), ref: byId(id) }),
    mayHide: async (id: string, by?: Caller) => {
      const done = await hiding.hide({ ...act(by), ref: byId(id) });
      return done.outcome === "refused" ? done.refusal : done.outcome;
    },
    /** By an owner; a DM by its person. */
    async hide(id: string, by = kind === "dm" ? mina : primaryOwner) {
      const done = await hiding.hide({ ...act(by), ref: byId(id) });
      if (done.outcome !== "hidden") throw new Error(JSON.stringify(done));
      return done.hiddenId;
    },
    async book(id: string, by?: Caller) {
      const done = await hiding.scheduleDeletion({
        ...act(by),
        ref: byId(id),
        reason: "personal_data",
      });
      if (done.outcome !== "hidden") throw new Error(JSON.stringify(done));
      return done.hiddenId;
    },
    cancel: async (hiddenId: string, by?: Caller) =>
      (await hiding.cancelDeletion({ ...act(by), hiddenId })).outcome,
    /** Deletes it for good, its days to take it back over. */
    async deleted(id: string, by?: Caller) {
      const hiddenId = await this.book(id, by);
      await db.execute(sql`
        UPDATE hidden_conversations SET delete_after = now()
        WHERE id = ${hiddenId}::uuid`);
      const pass = () =>
        createPostgresConversationDeletion(db, "disabled").run((error) => {
          throw error;
        });
      await pass();
      const job = createPostgresSessionPurge(db, "disabled");
      for (const claim of (await job.claim()).claimed) {
        await job.finish(claim, {
          rows: await job.rows(claim.sessionId),
          objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
        });
      }
      expect(await pass()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    },
    /** Which of the three sessions are hidden now. */
    async hidden() {
      const ids = { beside, first: first.sessionId, second: second.sessionId };
      const found: string[] = [];
      for (const [name, id] of Object.entries(ids)) {
        if ((await sessionHidingOf(db, id)) !== null) found.push(name);
      }
      return found;
    },
    /** What is kept of each part: its messages' words and its session's. */
    async kept() {
      const words = async (topicId: string, sessionId: string) => {
        const row = await one<{ said: string | null; work: string | null }>(sql`
          SELECT (SELECT string_agg(ct.input_text, '|' ORDER BY i.seq)
              FROM conversation_inputs i
              JOIN conversation_turns ct ON ct.id = i.conversation_turn_id
              WHERE i.topic_id = ${topicId}::uuid
                AND NOT EXISTS (SELECT 1 FROM conversation_message_threads mt
                  WHERE mt.message_id = i.id)) AS said,
            (SELECT string_agg(t.message, '|') FROM turns t
              WHERE t.session_id = ${sessionId}::uuid) AS work`);
        // A purged session's turns stay, without a word in them.
        return [row?.said || null, row?.work || null];
      };
      return {
        talk: await words(said.receipt.topicId, beside),
        first: (await words(first.topicId, first.sessionId))[1],
        second: (await words(second.topicId, second.sessionId))[1],
      };
    },
  };
}

describe.each(["team", "dm"] as const)("a %s talk and its threads", (kind) => {
  test("are hidden apart: neither takes the other's sessions with it", async () => {
    const s = await talkWithThreads(kind);
    await s.hide(s.first.sessionId);
    expect(await s.hidden()).toEqual(["first"]);
    await s.hide(s.said.topicId);
    expect(await s.hidden()).toEqual(["beside", "first"]);
  });

  test("are deleted apart: the words and the work of the others are as they were", async () => {
    const s = await talkWithThreads(kind);
    const before = await s.kept();
    expect(before).toEqual({
      talk: ["hello all", "look"],
      first: expect.any(String) as never,
      second: expect.any(String) as never,
    });
    await s.deleted(s.first.topicId);
    expect(await s.kept()).toEqual({ ...before, first: null });
    await s.hide(s.said.topicId);
    await s.deleted(s.said.topicId);
    expect(await s.kept()).toEqual({
      talk: [null, null],
      first: null,
      second: before.second,
    });
  });
});

describe("a team's talk an owner hid a part of", () => {
  test("is read without it, by everyone in it, and goes on", async () => {
    const s = await talkWithThreads("team");
    const jun = await s.teammate();
    const threadHiding = await s.hide(s.first.sessionId);
    for (const reader of [s.mina, jun, s.primaryOwner]) {
      const read = await s.readAs(reader);
      expect(talkLines(read)).toEqual([
        "hello all",
        "count tickets",
        "> Twelve.",
      ]);
      expect(JSON.stringify(read)).not.toContain(s.first.sessionId);
      const threads = await s.threadsAs(reader);
      expect(threadIds(threads)).toEqual([s.second.sessionId]);
      expect(threads.counts).toEqual({ waiting: 0, working: 0, resting: 1 });
    }
    const { topic_id: talkTopic } = await s.readAs(jun);
    expect(talkTopic).toBe(s.said.topicId);
    await s.hide(talkTopic ?? "");
    expect((await s.readAs(jun)).topic_id).toBeNull();
    // What the thread that stays came to is still told in the talk.
    expect(talkLines(await s.readAs(jun))).toEqual(["> Twelve."]);
    expect(threadIds(await s.threadsAs(jun))).toEqual([s.second.sessionId]);
    const { receipt } = await (await s.write(jun)).writeOnWeb("a new day");
    expect((await s.readAs(s.mina)).topic_id).toBe(receipt.topicId);
    expect(talkLines(await s.readAs(s.mina))).toEqual([
      "> Twelve.",
      "a new day",
    ]);
    expect(
      await s.hiding.restore({ ...s.act(), hiddenId: threadHiding }),
    ).toEqual({ outcome: "done" });
    expect(threadIds(await s.threadsAs(jun)).sort()).toEqual(
      [s.first.sessionId, s.second.sessionId].sort(),
    );
  });

  test("lists no thread the cleanup of unused sessions took", async () => {
    const s = await talkWithThreads("team");
    await seedSessionCleanup(db, {
      sessionId: s.first.sessionId,
      workspaceId: s.workspaceId,
      state: "deleted",
    });
    const threads = await s.threadsAs(s.mina);
    expect(threadIds(threads)).toEqual([s.second.sessionId]);
    expect(threads.counts).toEqual({ waiting: 0, working: 0, resting: 1 });
  });
});

describe("a talk whose team no longer manages the agent", () => {
  /** Closed, with an owner who is not the primary one. */
  async function closedTalk() {
    const s = await talkWithThreads("team");
    const owner = await person(db, s.workspaceId, "owner");
    const { teamId: before } = (await one<{ teamId: string }>(sql`
      SELECT managing_team_id AS "teamId" FROM agents
      WHERE id = ${s.agentId}::uuid`)) ?? { teamId: "" };
    const close = async () => s.manage((await s.anotherTeam()).teamId);
    return { ...s, owner, close, open: () => s.manage(before) };
  }
  const UNSEEN = {
    outcome: "found",
    rights: { hide: "unseen", delete: null, writtenReason: false },
    hiddenWithAnother: false,
    conversation: null,
  } as const;

  test("is deleted by its link and not hidden, telling nothing of it, a thread by its own", async () => {
    const s = await closedTalk();
    const { owner } = s;
    expect(await s.preview(s.said.topicId, owner)).toMatchObject({
      rights: { hide: null, delete: null },
      conversation: { requestedByUserId: idOf(s.mina), threadsStay: true },
    });
    await s.close();
    // The owner sees the team's session that was opened in it all the same.
    for (const id of [s.said.topicId, s.beside]) {
      expect(await s.preview(id, owner)).toEqual(UNSEEN);
      expect(await s.mayHide(id, owner)).toBe("unseen");
    }
    expect(await s.preview(s.said.topicId, s.mina)).toEqual({
      outcome: "not_found",
    });
    const before = await s.kept();
    await s.deleted(s.said.topicId, owner);
    expect(await s.kept()).toEqual({ ...before, talk: [null, null] });
    await s.deleted(s.second.sessionId, owner);
    expect(await s.kept()).toEqual({
      talk: [null, null],
      first: before.first,
      second: null,
    });
  });

  test("is as it was before once its deletion is called off, for its team too", async () => {
    const s = await closedTalk();
    const lines = talkLines(await s.readAs(s.mina));
    await s.keepToSelf(s.mina, s.beside);
    await s.close();
    const before = await s.kept();
    const hiddenId = await s.book(s.said.topicId, s.owner);
    expect(await s.hidden()).toEqual(["beside"]);
    expect(await s.hiding.find({ ...s.act(s.owner), hiddenId })).toMatchObject({
      returnsWhenCalledOff: true,
      conversation: null,
    });
    expect(await s.cancel(hiddenId, s.owner)).toBe("done");
    expect(await s.hidden()).toEqual([]);
    expect(await s.hiding.find({ ...s.act(s.owner), hiddenId })).toBeNull();
    expect(await s.preview(s.said.topicId, s.owner)).toEqual(UNSEEN);
    expect(await s.kept()).toEqual(before);
    // One that has begun can be called off no more.
    const again = await s.book(s.said.topicId, s.owner);
    const move = (state: string) =>
      db.execute(sql`
        UPDATE hidden_conversations SET state = ${state}
        WHERE id = ${again}::uuid`);
    await move("deleting");
    expect(
      await s.hiding.find({ ...s.act(s.owner), hiddenId: again }),
    ).toMatchObject({ returnsWhenCalledOff: false });
    await move("delete_scheduled");
    expect(await s.cancel(again, s.owner)).toBe("done");
    await s.open();
    const read = await s.readAs(s.mina);
    expect(read.topic_id).toBe(s.said.topicId);
    expect(talkLines(read)).toEqual(lines);
  });

  test("stays hidden where an owner had hidden it before it closed", async () => {
    const s = await closedTalk();
    const hiddenId = await s.hide(s.said.topicId);
    await s.close();
    const restore = () => s.hiding.restore({ ...s.act(), hiddenId });
    expect(await restore()).toMatchObject({ outcome: "refused" });
    expect(await s.book(s.said.topicId, s.owner)).toBe(hiddenId);
    expect(await s.cancel(hiddenId, s.owner)).toBe("done");
    expect(await s.hidden()).toEqual(["beside"]);
    await s.open();
    expect(await restore()).toEqual({ outcome: "done" });
    expect(await s.hidden()).toEqual([]);
    // Brought back while it is open, it is read and not the one written in.
    const read = await s.readAs(s.mina);
    expect(read.topic_id).toBeNull();
    expect(talkLines(read)).toContain("hello all");
  });

  test("booked while it was open, is as it was before when that is called off, and seen by nobody while it is closed", async () => {
    const s = await closedTalk();
    const hiddenId = await s.book(s.said.topicId, s.owner);
    await s.close();
    expect(await s.cancel(hiddenId, s.owner)).toBe("done");
    expect(await s.hidden()).toEqual([]);
    expect(await s.preview(s.said.topicId, s.owner)).toEqual(UNSEEN);
    expect(await s.preview(s.said.topicId, s.mina)).toEqual({
      outcome: "not_found",
    });
  });

  test("has threads an owner who sees their work hides, and one who does not only deletes", async () => {
    const s = await closedTalk();
    await s.keepToSelf(s.mina, s.second.sessionId);
    await s.close();
    await s.hide(s.first.sessionId, s.owner);
    expect(await s.hidden()).toEqual(["first"]);
    expect(await s.preview(s.second.topicId, s.owner)).toEqual(UNSEEN);
    expect(await s.mayHide(s.second.topicId, s.owner)).toBe("unseen");
    const booked = await s.book(s.second.topicId, s.owner);
    expect(await s.hidden()).toEqual(["first", "second"]);
    expect(await s.cancel(booked, s.owner)).toBe("done");
    expect(await s.hidden()).toEqual(["first"]);
  });

  test("is in the audit list of whoever asked something in it, and of no one else", async () => {
    const s = await talkWithThreads("team");
    const jun = await s.teammate();
    const listed = async (who: Caller) =>
      (
        await createPostgresSessionShareStore(db).auditTargets({
          ownerId: s.workspaceId,
          workspaceId: s.workspaceId,
          userId: idOf(who),
          viewer: s.act().viewer,
          limit: 50,
        })
      ).items.flatMap((item) =>
        item.kind === "conversation"
          ? [[item.conversation_kind, item.id, item.topic_id]]
          : [],
      );
    const talk = ["team", s.talk.conversationId, s.said.topicId];
    expect(await listed(s.mina)).toEqual([talk]);
    expect(await listed(jun)).toEqual([]);
    await s.manage((await s.anotherTeam()).teamId);
    expect(await listed(s.mina)).toEqual([talk]);
  });
});
