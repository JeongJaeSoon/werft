import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { parseUserId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresTalkFoldStore } from "../conversations/topic-summaries.ts";
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { rowsHolding } from "../testing/conversation-words.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { idOf } from "../testing/people.ts";
import { teamTalkScene } from "../testing/team-talk.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
}, 60_000);

afterAll(() => client.close());

type Hiding = {
  workspaceId: string;
  /** Null for a session no conversation opened. */
  topicId: string | null;
  sessionIds: string[];
};

/**
 * `rowsHolding`, but for the fixture's own key of an append, which has its
 * words where the product has a digest of them.
 */
async function wordsLeft(word: string) {
  const { "idempotency_keys.payload_hash": _, ...left } = await rowsHolding(
    db,
    word,
  );
  return left;
}

const talkToldTo = async (sessionId: string) =>
  rowsOf<{ talk: unknown }>(
    await db.execute(sql`
      SELECT talk_before AS talk FROM turns
      WHERE session_id = ${sessionId}::uuid AND sequence = 1`),
  )[0]?.talk;

/**
 * Hidden as an owner's hiding leaves it: written here, so that these tests are
 * of the deletion alone.
 */
async function hidden({ workspaceId, topicId, sessionIds }: Hiding) {
  const id = randomUUID();
  await db.execute(sql`
    INSERT INTO hidden_conversations (id, workspace_id, session_id, topic_id,
      slack_team_id, slack_channel_id, slack_thread_ts, state, reason,
      hider_saw, hidden_at)
    SELECT ${id}::uuid, ${workspaceId}::uuid, ${sessionIds[0] ?? null}::uuid,
      tp.id,
      CASE WHEN tp.slack_thread_ts IS NOT NULL THEN tp.slack_team_id END,
      CASE WHEN tp.slack_thread_ts IS NOT NULL THEN tp.slack_channel_id END,
      tp.slack_thread_ts, 'hidden', 'sensitive', true, now()
    FROM (SELECT ${topicId}::uuid AS id) of
    LEFT JOIN conversation_topics tp ON tp.id = of.id`);
  for (const sessionId of sessionIds) {
    await db.execute(sql`
      INSERT INTO hidden_sessions (hidden_id, session_id, relation)
      VALUES (${id}::uuid, ${sessionId}::uuid, 'own')`);
  }
  return id;
}

const booked = (hiddenId: string) =>
  db.execute(sql`
    UPDATE hidden_conversations SET state = 'delete_scheduled',
      delete_reason = 'personal_data', delete_after = now() + interval '7 days'
    WHERE id = ${hiddenId}::uuid`);

const pass = () =>
  createPostgresConversationDeletion(db, "disabled").run((error) => {
    throw error;
  });

async function deleted(hiddenId: string) {
  await booked(hiddenId);
  await db.execute(sql`
    UPDATE hidden_conversations SET delete_after = now()
    WHERE id = ${hiddenId}::uuid`);
  const first = await pass();
  const job = createPostgresSessionPurge(db, "disabled");
  for (const claim of (await job.claim()).claimed) {
    await job.finish(claim, {
      rows: await job.rows(claim.sessionId),
      objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
    });
  }
  const last = await pass();
  expect(first.finished + last.finished).toBe(1);
}

/** Its days go by, every step of it is carried out. */
const remove = async (hiding: Hiding) => deleted(await hidden(hiding));

/** An agent's talk with its team, or a person's own with it, in no Slack. */
async function talkOf(kind: "team" | "dm") {
  const s = await teamTalkScene(db);
  const mina = await s.teammate();
  const talk =
    kind === "team"
      ? await s.write(mina)
      : await s.person({ linked: false, userId: parseUserId(idOf(mina)) });
  /** A thread whose work `text` asked for, its first turn over. */
  const thread = async (text: string) => {
    const asked = await s.work.askedFor(talk, text);
    await s.work.ended(asked.sessionId, 1, "Done.");
    return asked;
  };
  return { ...s, talk, thread };
}

/** A person's talk in Slack, which Slack has shown already. */
async function talkInSlack() {
  const world = await dmTalkWorld(db);
  const dm = await world.person();
  await dm.writeInSlack("so the DM is known");
  return { ...world, dm, work: dmWork(db, world) };
}

const inPlace = (
  { workspaceId }: { workspaceId: string },
  thread: { topicId: string; sessionId: string },
): Hiding => ({
  workspaceId,
  topicId: thread.topicId,
  sessionIds: [thread.sessionId],
});

describe.each(["team", "dm"] as const)("of a %s talk", (kind) => {
  test("a thread goes with what asked for its work and what was said in it, once its days are over", async () => {
    const s = await talkOf(kind);
    const [word, kept] = [randomUUID(), randomUUID()];
    const mine = await s.thread(`look into ${word}`);
    await s.work.saidInThread(s.talk, mine.sessionId, `and ${word}`);
    const beside = await s.thread(`look into ${kept}`);
    const before = await rowsHolding(db, kept);
    const held = await rowsHolding(db, word);
    expect(held).toMatchObject({
      "conversation_turns.input_text": 1,
      // The thread after it was told what was said before.
      "turns.talk_before": 1,
    });

    const id = await hidden(inPlace(s, mine));
    expect(await rowsHolding(db, word)).toEqual(held);
    await booked(id);
    expect(await pass()).toEqual({ finished: 0, waiting: 0, failed: 0 });
    expect(await rowsHolding(db, word)).toEqual(held);

    await deleted(id);
    expect(await wordsLeft(word)).toEqual({});
    expect(await rowsHolding(db, kept)).toEqual(before);
    expect(await talkToldTo(beside.sessionId)).toMatchObject({
      text: "",
      direct: [{ input_id: mine.messageId }],
    });
  });

  test("the talk itself goes with every word written in it, and a thread keeps its own", async () => {
    const s = await talkOf(kind);
    const [word, kept] = [randomUUID(), randomUUID()];
    const said = await s.talk.writeOnWeb(`hello ${word}`);
    await s.talk.decided(said.turnId, `You said ${word}.`);
    const thread = await s.thread("look into it");
    await s.work.saidInThread(s.talk, thread.sessionId, kept);
    const before = await rowsHolding(db, kept);
    expect(await rowsHolding(db, word)).toMatchObject({
      "turns.talk_before": 1,
    });
    await remove({
      workspaceId: s.workspaceId,
      topicId: said.receipt.topicId,
      sessionIds: [],
    });
    expect(await rowsHolding(db, word)).toEqual({});
    expect(await rowsHolding(db, kept)).toEqual(before);
  });

  /** A message that asked for one thread's work, put in another as well. */
  async function inTwoThreads() {
    const s = await talkOf(kind);
    const word = randomUUID();
    const first = await s.thread(word);
    const second = await s.thread("look into it");
    await db.execute(sql`
      INSERT INTO conversation_message_threads (message_id, topic_id,
        floor_topic_id, placed_by)
      SELECT message_id, ${second.topicId}::uuid, floor_topic_id, 'person'
      FROM conversation_message_threads
      WHERE message_id = ${first.messageId}::uuid`);
    return { s, word, first, second };
  }

  test("a message in two threads stays until both are deleted", async () => {
    const { s, word, first, second } = await inTwoThreads();
    await remove(inPlace(s, first));
    expect(await rowsHolding(db, word)).toMatchObject({
      "conversation_turns.input_text": 1,
    });
    await remove(inPlace(s, second));
    expect(await wordsLeft(word)).toEqual({});
  });

  test("a message moved to another thread goes with that one", async () => {
    const { s, word, first, second } = await inTwoThreads();
    await db.execute(sql`
      UPDATE conversation_message_threads SET moved_at = now()
      WHERE topic_id = ${first.topicId}::uuid`);
    await remove(inPlace(s, second));
    expect(await rowsHolding(db, word)).not.toHaveProperty([
      "conversation_turns.input_text",
    ]);
  });
});

describe("of a talk that is in Slack too", () => {
  test("a thread goes with the web message it is under, and that message's copy and answer", async () => {
    const s = await talkInSlack();
    const word = randomUUID();
    const { receipt, turnId } = await s.dm.writeOnWeb(`what is ${word}?`);
    const { ts } = await s.dm.mirrored(receipt.inputId);
    await s.dm.decided(turnId, `It is ${word}.`);
    expect(await s.replies.post(turnId)).toBe("enqueued");
    // A reply under it in Slack made the thread: no work put it there.
    const reply = await s.dm.writeInSlack("go on", ts);
    await s.dm.decided(reply.turnId, `More of ${word}.`);
    expect(await s.replies.post(reply.turnId)).toBe("enqueued");
    expect(await rowsHolding(db, word)).toMatchObject({
      "conversation_turns.input_text": 1,
      "slack_outbox.body": 3,
    });
    await remove({
      workspaceId: s.workspaceId,
      topicId: reply.topicId,
      sessionIds: [],
    });
    expect(await rowsHolding(db, word)).toEqual({});
  });

  test("the talk's summary loses what was made of the message a thread is under, and keeps the rest", async () => {
    const s = await talkInSlack();
    const [word, kept] = [randomUUID(), randomUUID()];
    const said = await s.dm.writeInSlack("look");
    const reply = await s.dm.writeInSlack("go on", said.ts);
    const other = await s.dm.writeInSlack("something else");
    const folds = createPostgresTalkFoldStore(db);
    const { messages, readAt } = await folds.read(said.topicId, 50);
    const summedUp = (text: string, { messageId }: typeof said) =>
      folds.add(said.topicId, {
        text,
        messages: messages.filter(({ id }) => id === messageId),
        readAt,
      });
    expect(await summedUp(word, said)).toBe(true);
    expect(await summedUp(kept, other)).toBe(true);
    await remove({
      workspaceId: s.workspaceId,
      topicId: reply.topicId,
      sessionIds: [],
    });
    expect(await rowsHolding(db, word)).toEqual({});
    expect(await rowsHolding(db, kept)).toEqual({
      "conversation_topic_summaries.text": 1,
    });
  });

  test.each(["the thread under it", "the talk"])(
    "a message written in Slack is no longer told to other work once %s is deleted",
    async (which) => {
      const s = await talkInSlack();
      const [word, kept] = [randomUUID(), randomUUID()];
      const said = await s.dm.writeInSlack("look");
      const reply = await s.dm.writeInSlack("go on", said.ts);
      const other = await s.dm.writeInSlack("something else");
      const told = async (text: string, ts: string) => {
        const work = await s.work.askedFor(s.dm, "look into it");
        const place = {
          team_id: s.teamId,
          channel_id: s.dm.channelId,
          ts,
        };
        await db.execute(sql`
          UPDATE turns SET talk_before =
            ${JSON.stringify({ text, direct: [place] })}::jsonb
          WHERE session_id = ${work.sessionId}::uuid`);
      };
      await told(word, said.ts);
      await told(kept, other.ts);
      const thread = which === "the thread under it";
      await remove({
        workspaceId: s.workspaceId,
        topicId: thread ? reply.topicId : said.topicId,
        sessionIds: [],
      });
      expect(await rowsHolding(db, word)).toEqual({});
      expect(await rowsHolding(db, kept)).toEqual(
        thread ? { "turns.talk_before": 1 } : {},
      );
    },
  );
});

test("a session begun on the web, in no conversation, goes with what was written in it", async () => {
  const s = await talkInSlack();
  const word = randomUUID();
  const { session_id: sessionId } = await s.work.createSession(
    s.work.effects(s.dm).caller,
    {
      idempotencyKey: randomUUID(),
      body: { agent_release_id: s.releaseId, message: `look into ${word}` },
    },
  );
  await s.work.ended(sessionId, 1, "Done.");
  await s.work.saidInThread(s.dm, sessionId, `and ${word}`);
  expect(await rowsHolding(db, word)).toMatchObject({ "turns.message": 2 });
  await remove({
    workspaceId: s.workspaceId,
    topicId: null,
    sessionIds: [sessionId],
  });
  expect(await wordsLeft(word)).toEqual({});
});
