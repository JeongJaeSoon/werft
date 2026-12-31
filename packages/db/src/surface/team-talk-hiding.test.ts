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
    all: who === primaryOwner,
    principal: who,
    receiptId: randomUUID(),
  });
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
    async hide(id: string, by?: Caller) {
      const done = await hiding.hide({
        ...act(by),
        ref: { by: "id", id },
        reason: "sensitive",
        keep: [],
      });
      if (done.outcome !== "hidden") throw new Error(done.outcome);
      return done.hiddenId;
    },
    /** Deletes what is hidden for good, its days to take it back over. */
    async deleted(hiddenId: string, sessionCount: number) {
      const user = await one<{ hash: string }>(sql`
        SELECT password_hash AS hash FROM users
        WHERE id = ${idOf(primaryOwner)}::uuid`);
      expect(
        await hiding.scheduleDeletion({
          ...act(),
          hiddenId,
          reason: "personal_data",
          sessionCount,
          proof: { kind: "password", passwordHash: user?.hash ?? "" },
        }),
      ).toEqual({ outcome: "done" });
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
          SELECT (SELECT string_agg(i.body, '|' ORDER BY i.seq)
              FROM conversation_inputs i WHERE i.topic_id = ${topicId}::uuid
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
    await s.deleted(await s.hide(s.first.topicId), 1);
    expect(await s.kept()).toEqual({ ...before, first: null });
    await s.deleted(await s.hide(s.said.topicId), 1);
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
  test("is hidden and deleted by its link, a thread by its own, and tells an owner who cannot see it nothing", async () => {
    const s = await talkWithThreads("team");
    const owner = await person(db, s.workspaceId, "owner");
    const found = () =>
      s.hiding.preview({
        ...s.act(owner),
        ref: { by: "id", id: s.said.topicId },
      });
    expect(await found()).toMatchObject({
      outcome: "found",
      conversation: { requestedByUserId: idOf(s.mina) },
    });
    // An owner sees the team's own work of any time, and so what they see of it.
    await s.keepToSelf(s.mina, s.beside);
    expect(await found()).toMatchObject({ conversation: { sessions: [] } });
    await s.manage((await s.anotherTeam()).teamId);
    expect(await found()).toEqual({ outcome: "found", conversation: null });
    const before = await s.kept();
    await s.deleted(await s.hide(s.said.topicId, owner), 1);
    expect(await s.kept()).toEqual({ ...before, talk: [null, null] });
    await s.deleted(await s.hide(s.second.sessionId, owner), 1);
    expect(await s.kept()).toEqual({
      talk: [null, null],
      first: before.first,
      second: null,
    });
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
