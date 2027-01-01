// What an earlier release deleted is gone over once by the daily job: a
// conversation is then as empty as one this release deletes.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { purgeDeletedSessions } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { conversationSessionSourceParticipation as sources } from "../conversations/session-source-participation.ts";
import { createPostgresSessionPurge } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { talkToldFirst } from "../sessions/talk-told.ts";
import { putWords, rowsHolding } from "../testing/conversation-words.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import {
  deletedBy,
  hidingDm,
  hidingThread,
  hidingWorld,
  webMessage,
} from "../testing/hiding.ts";
import { person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresSessionFiles } from "./session-files.ts";

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await markDeletionsReplayed(db, await servedBy(db));
}, 120_000);
afterAll(() => client.close());
// A run takes every workspace's, so an earlier test's would be counted.
beforeEach(() => client.exec("DELETE FROM hidden_conversations"));

const digest = () => randomUUID().replaceAll("-", "").repeat(2);

/**
 * The booked deletion as an earlier release left it, done, with all of the
 * words that release would have known of still there as well.
 */
async function doneEarlier(workspaceId: string, hiddenId: string) {
  const { rows } = await client.query<{ id: string }>(
    "SELECT session_id AS id FROM hidden_sessions WHERE hidden_id = $1",
    [hiddenId],
  );
  for (const { id } of rows) {
    await client.query(
      `UPDATE sessions SET admission_state = 'closed', status = 'stopped'
       WHERE id = $1`,
      [id],
    );
    await seedSessionCleanup(db, {
      sessionId: id,
      workspaceId,
      state: "purged",
      purgeAfter: new Date(0),
    });
  }
  await client.query(
    `UPDATE hidden_conversations SET state = 'deleted', deleted_at = now(),
       delete_after = now() - interval '1 hour' WHERE id = $1`,
    [hiddenId],
  );
}

/** What the daily job does with them, in its order. */
async function daily() {
  const onFailure = (error: unknown) => {
    throw error;
  };
  const { earlier: sessions } = await purgeDeletedSessions({
    steps: createPostgresSessionPurge(db, "disabled"),
    objects: null,
    onFailure,
  });
  const { items, ...run } = await createPostgresConversationDeletion(
    db,
    "disabled",
  ).goOverEarlier(onFailure);
  return { ...run, some: items > 0, sessions };
}
const NOTHING = {
  conversations: 0,
  failed: 0,
  inUse: 0,
  sessions: 0,
  some: false,
};

test("[보안] every word left of a thread and of a 1:1 goes, in one run that counts them, and another thread's stay", async () => {
  const world = await hidingWorld(db);
  const [word, kept] = [randomUUID(), randomUUID()];
  const [ts, besideTs] = ["1710000001.000100", "1710000002.000100"];
  const mine = await hidingThread(db, world, ts);
  const beside = await hidingThread(db, world, besideTs);
  const dm = await hidingDm(db, world);
  await putWords(db, world, mine, word, { threadTs: ts, besideTs });
  await putWords(db, world, dm, word);
  await putWords(db, world, beside, kept, {
    threadTs: besideTs,
    besideTs: "1710000003.000100",
  });
  const before = await rowsHolding(db, kept);
  for (const id of [mine.topicId, dm.topicId]) {
    await doneEarlier(
      world.workspaceId,
      await deletedBy(db, world, world.admin, id),
    );
  }
  expect(Object.keys(await rowsHolding(db, word)).length).toBeGreaterThan(20);

  expect(await daily()).toEqual({
    conversations: 2,
    failed: 0,
    inUse: 0,
    sessions: 2,
    some: true,
  });
  expect(await rowsHolding(db, word)).toEqual({});
  expect(await rowsHolding(db, kept)).toEqual(before);
  expect(await daily()).toEqual(NOTHING);
});

test("[보안] what a later thread took from it goes, and that thread keeps its own words and the files it changed", async () => {
  const world = await dmTalkWorld(db);
  const work = dmWork(db, world);
  const owner = await person(db, world.workspaceId, "owner");
  const dm = await world.person({ linked: false });
  const [word, own] = [`w${randomUUID()}`, `o${randomUUID()}`];
  const [same, changed] = [digest(), digest()];
  const sent = (sessionId: string, name: string, sha256: string) =>
    client.query(
      `INSERT INTO session_sent_files (id, session_id, turn_sequence,
         attempt_id, position, path, sha256, bytes, object_key)
       SELECT gen_random_uuid(), $1, 1, 'a', count(*), $2, $3, 3, $2
       FROM session_sent_files WHERE session_id = $1`,
      [sessionId, `out/${name}`, sha256],
    );
  const first = await work.askedFor(dm, "make a form");
  await work.ended(first.sessionId, 1, `made it: ${word}`);
  await sent(first.sessionId, `${word}.md`, same);
  const second = await work.askedFor(dm, "fill it in");
  await work.ended(second.sessionId, 1, `filled: ${own}`);
  await sent(second.sessionId, "same.md", same);
  await sent(second.sessionId, "changed.md", changed);
  const third = (await work.askedFor(dm, "send it")).sessionId;
  const told = () =>
    talkToldFirst(db, sources, {
      id: third,
      workspaceId: world.workspaceId,
    } as never);
  const files = async () =>
    (
      await client.query<{ name: string }>(
        "SELECT name FROM message_files WHERE session_id = $1 ORDER BY name",
        [third],
      )
    ).rows.map(({ name }) => name);
  expect(await files()).toEqual(["changed.md", "same.md", `${word}.md`].sort());
  await doneEarlier(
    world.workspaceId,
    await deletedBy(db, world, owner, first.topicId),
  );

  expect(await daily()).toMatchObject({ conversations: 1, sessions: 1 });
  expect(await rowsHolding(db, word)).toEqual({});
  expect(await files()).toEqual(["changed.md"]);
  expect(await told()).toContain(own);
  const erased = createPostgresSessionFiles(db);
  // Each was handed it as the first had made it.
  expect([
    await erased.erased(second.sessionId),
    await erased.erased(third),
  ]).toEqual([[same], [same]]);
  expect(await daily()).toEqual(NOTHING);
});

test("a 1:1 someone wrote in again since is left as it is, and is not looked at twice", async () => {
  const world = await hidingWorld(db);
  const dm = await hidingDm(db, world);
  await doneEarlier(
    world.workspaceId,
    await deletedBy(db, world, world.admin, dm.topicId),
  );
  const id = await webMessage(db, world, dm);
  await client.query(
    `UPDATE conversation_inputs SET received_at = now() + interval '1 second'
     WHERE id = $1`,
    [id],
  );
  expect(await daily()).toMatchObject({ conversations: 0, inUse: 1 });
  const { rows } = await client.query(
    "SELECT body FROM conversation_inputs WHERE id = $1",
    [id],
  );
  expect(rows).toEqual([{ body: "read it" }]);
  expect(await daily()).toEqual(NOTHING);
});
