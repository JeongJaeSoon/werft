import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import { topicHiddenAt } from "../conversations/hidden-conversations.ts";
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { putWords, rowsHolding } from "../testing/conversation-words.ts";
import {
  actIn,
  besideAgent,
  carriedOn,
  copyOf,
  HIDING_CHANNEL,
  HIDING_TEAM,
  type HidingTopic,
  type HidingWorld,
  hidingDm,
  hidingThread,
  hidingWorld,
  openedSession,
} from "../testing/hiding.ts";
import { idOf } from "../testing/people.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

/** Every row of every table, as text. */
async function everyRow(db: Database) {
  const tables = rowsOf<{ name: string }>(
    await db.execute(sql`
      SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`),
  );
  const all = new Map<string, string[]>();
  for (const { name } of tables) {
    const rows = rowsOf<{ row: string }>(
      await db.execute(
        sql`SELECT t::text AS row FROM ${sql.identifier(name)} t`,
      ),
    );
    all.set(
      name,
      rows.map(({ row }) => row),
    );
  }
  return all;
}

/** A turn, its session and its post at the thread's time in another channel. */
async function sameTimeElsewhere(
  db: Database,
  world: HidingWorld,
  threadTs: string,
  word: string,
): Promise<HidingTopic> {
  const store = createPostgresConversationStore(db);
  const place = { teamId: HIDING_TEAM, channelId: "C0OTHER" };
  const conversation = await store.findOrCreateConversation({
    kind: "channel",
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    ...place,
  });
  const topic = await store.findOrCreateThreadTopic(conversation.id, {
    ...place,
    threadTs,
  });
  const turnId = randomUUID();
  const own = sql`${world.workspaceId}::uuid, ${world.agentId}::uuid`;
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id,
      created_at, ended_at, decision, answer_text)
    VALUES (${turnId}::uuid, ${own}, ${conversation.id}::uuid,
      ${topic.id}::uuid, 'm2', 'decided', 'user', ${idOf(world.member)}, now(),
      now(), 'reply', ${word})`);
  const sessionId = await openedSession(
    db,
    world,
    world.member,
    conversation.id,
  );
  await db.execute(sql`
    INSERT INTO conversation_turn_sessions (turn_id, session_id)
    VALUES (${turnId}::uuid, ${sessionId}::uuid)`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, body, dedupe_key, status, thread_ts,
      conversation_turn_id)
    SELECT gen_random_uuid(), ${own}, a.id, ${world.installationId}::uuid,
      'conversation_reply', ${place.channelId},
      ${JSON.stringify({ text: word })}::jsonb, ${randomUUID()}, 'sent',
      ${threadTs}, ${turnId}::uuid
    FROM slack_apps a WHERE a.agent_id = ${world.agentId}::uuid`);
  return {
    conversationId: conversation.id,
    topicId: topic.id,
    turnId,
    sessionId,
  };
}

test("deleting a conversation changes no row of its neighbours", async () => {
  const client = await migratedPGlite();
  try {
    const db = drizzle(client, { schema }) as unknown as Database;
    await markDeletionsReplayed(db, await servedBy(db));
    const world = await hidingWorld(db);
    const far = await hidingWorld(db);
    const [ts, other] = ["1710000001.000100", "1710000002.000100"];
    const word = randomUUID();
    const mine = await hidingThread(db, world, ts);
    await putWords(db, world, mine, word, { threadTs: ts, besideTs: other });
    // Its session was opened from a post of the other thread as well.
    await db.execute(sql`
      UPDATE turns SET sources = jsonb_build_object('direct',
        jsonb_build_array(jsonb_build_object('team_id', ${HIDING_TEAM}::text,
          'channel_id', ${HIDING_CHANNEL}::text, 'ts', ${other}::text)))
      WHERE session_id = ${mine.sessionId}::uuid`);
    // The same thread by another agent is the conversation's too.
    const second = await besideAgent(db, world);
    const theirs = await hidingThread(db, second, ts);
    await putWords(db, second, theirs, word);
    const copy = await copyOf(db, world, mine.sessionId, world.admin);
    const kept = await copyOf(db, world, mine.sessionId, world.admin);
    await db.execute(sql`
      UPDATE sessions SET title = 'kept' WHERE id = ${kept}::uuid`);

    const carried = await carriedOn(
      db,
      world,
      mine.sessionId,
      world.admin,
      undefined,
      word,
    );
    const keptOn = await carriedOn(db, world, mine.sessionId, world.admin);

    const marks = new Map([
      ["a copy the owner kept", [kept]],
      ["a session carried on that the owner kept", [keptOn]],
    ]);
    const beside = async (
      name: string,
      of: HidingWorld,
      topic: HidingTopic,
      threadTs?: string,
    ) => {
      const mark = randomUUID();
      const at = { threadTs: threadTs ?? "", besideTs: "1710000009.000100" };
      await putWords(db, of, topic, mark, threadTs ? at : undefined);
      marks.set(name, [mark, topic.topicId, topic.turnId, topic.sessionId]);
    };
    const another = await hidingThread(db, world, other);
    await beside("another thread", world, another, other);
    await beside(
      "another thread with the other agent",
      second,
      await hidingThread(db, second, other),
      other,
    );
    await beside(
      "the same thread of another workspace",
      far,
      await hidingThread(db, far, ts),
      ts,
    );
    await beside("the member's DM", world, await hidingDm(db, world));
    await beside(
      "the owner's DM",
      world,
      await hidingDm(db, world, world.admin),
    );
    const mark = randomUUID();
    const elsewhere = await sameTimeElsewhere(db, world, ts, mark);
    marks.set("the same time in another channel", [
      mark,
      elsewhere.topicId,
      elsewhere.turnId,
      elsewhere.sessionId,
    ]);

    const hiding = createPostgresConversationHiding(db, "disabled");
    const hide = async (id: string, keep: string[]) => {
      const done = await hiding.hide({
        ...actIn(world, world.primaryOwner),
        ref: { by: "id", id },
        reason: "sensitive",
        keep,
      });
      if (done.outcome !== "hidden") throw new Error(done.outcome);
      return done.hiddenId;
    };
    // Hidden as well, and not booked for deletion.
    await hide(another.sessionId, []);
    const before = await everyRow(db);

    const hiddenId = await hide(mine.sessionId, [kept, keptOn]);
    const [user] = rowsOf<{ hash: string }>(
      await db.execute(sql`
        SELECT password_hash AS hash FROM users
        WHERE id = ${idOf(world.primaryOwner)}::uuid`),
    );
    expect(
      await hiding.scheduleDeletion({
        ...actIn(world, world.primaryOwner),
        hiddenId,
        reason: "personal_data",
        memory: false,
        sessionCount: 4,
        proof: { kind: "password", passwordHash: user?.hash ?? "" },
      }),
    ).toEqual({ outcome: "done" });
    await db.execute(sql`
      UPDATE hidden_conversations SET delete_after = now()
      WHERE state = 'delete_scheduled'`);
    const pass = () =>
      createPostgresConversationDeletion(db, "disabled").run((error) => {
        throw error;
      });
    await pass();
    const job = createPostgresSessionPurge(db, "disabled");
    const purged: string[] = [];
    for (const claim of (await job.claim()).claimed) {
      purged.push(claim.sessionId);
      await job.finish(claim, {
        rows: await job.rows(claim.sessionId),
        objects: { objects: 0, archiveObjects: 0, objectsLeft: 0 },
      });
    }
    expect(await pass()).toEqual({ finished: 1, waiting: 0, failed: 0 });
    expect(purged.sort()).toEqual(
      [mine.sessionId, theirs.sessionId, copy, carried].sort(),
    );
    expect(await rowsHolding(db, word)).toEqual({});
    const hiddenAt = async (topicId: string) =>
      rowsOf<{ at: unknown }>(
        await db.execute(sql`
          SELECT ${topicHiddenAt(sql`${topicId}::uuid`)} AS at`),
      )[0]?.at;
    expect(await hiddenAt(mine.topicId)).not.toBeNull();
    expect(await hiddenAt(elsewhere.topicId)).toBeNull();

    const after = await everyRow(db);
    const compared = new Set<string>();
    const lost: string[] = [];
    for (const [table, rows] of before) {
      const now = new Set(after.get(table));
      for (const row of rows) {
        for (const [name, of] of marks) {
          if (!of.some((one) => row.includes(one))) continue;
          compared.add(name);
          if (!now.has(row)) lost.push(`${table} of ${name}`);
        }
      }
    }
    expect([...compared].sort()).toEqual([...marks.keys()].sort());
    expect(lost).toEqual([]);
  } finally {
    await client.close();
  }
}, 180_000);
