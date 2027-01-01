// A file of an earlier thread in a session that goes on from another, once
// the one between them is cleaned up: still hidden and deleted with its thread.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { type ChangedOutput, FORK_REVISION } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createWithheldFilesReader } from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { cleanedUp, deletionDone } from "../testing/cleaned-sessions.ts";
import { rowsHolding } from "../testing/conversation-words.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { actIn, deletedBy, hiddenBy } from "../testing/hiding.ts";
import { person } from "../testing/people.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
let work: ReturnType<typeof dmWork>;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db);
  work = dmWork(db, world);
  await markDeletionsReplayed(db, await servedBy(db));
}, 120_000);
afterAll(() => client.close());

type Dm = Awaited<ReturnType<typeof world.person>>;
const digest = () => randomUUID().replaceAll("-", "").repeat(2);
const PATH = "out/form.md";

async function checkpoint(
  sessionId: string,
  revision: number,
  outputs: ChangedOutput[] | null,
  turn: number | null = null,
) {
  await client.exec("SET session_replication_role = replica");
  await client.query(
    `INSERT INTO checkpoints (session_id, revision, attempt_id, manifest_ref,
       manifest_sha256, turn_id, changed_outputs)
     VALUES ($1, $2, 'a', 'm', 'm', (SELECT t.id FROM turns t
       WHERE t.session_id = $1 AND t.sequence = $3), $4::jsonb)`,
    [sessionId, revision, turn, outputs && JSON.stringify(outputs)],
  );
  await client.exec("SET session_replication_role = origin");
}

/** The session gone on from `from` as its first revision left it. */
async function copyOf(from: string, outputs: ChangedOutput[] | null) {
  const id = randomUUID();
  await client.exec(`
    SET session_replication_role = replica;
    CREATE TEMP TABLE copied AS SELECT * FROM sessions WHERE id = '${from}';
    UPDATE copied SET id = '${id}', forked_from_session_id = '${from}',
      forked_from_revision = 1;
    INSERT INTO sessions SELECT * FROM copied;
    DROP TABLE copied;
    SET session_replication_role = origin;`);
  await checkpoint(id, FORK_REVISION, outputs);
  return id;
}

/** A thread whose file, called `word`, the next one has in out/ as it was. */
async function handedOn(dm: Dm, word = "form") {
  const form = { path: PATH, sha256: digest() };
  const first = await work.askedFor(dm, "make a form");
  await work.ended(first.sessionId, 1, "made it");
  await sends(first.sessionId, form.sha256, `out/${word}.md`);
  const { sessionId } = await work.askedFor(dm, "go on");
  const own = { path: "out/own.md", sha256: digest() };
  await checkpoint(sessionId, 1, [form, own], 1);
  await work.ended(sessionId, 1, "went on");
  return { topicId: first.topicId, sessionId, outputs: [form, own], form };
}

const sends = (sessionId: string, sha256: string, path = PATH) =>
  client.query(
    `INSERT INTO session_sent_files (id, session_id, turn_sequence,
       attempt_id, position, path, sha256, bytes, object_key)
     VALUES (gen_random_uuid(), $1, 1, 'a', 0, $2, $3, 3, $2)`,
    [sessionId, path, sha256],
  );

const why = async (sessionId: string) => {
  const { output } =
    await createWithheldFilesReader(db).withheldFiles(sessionId);
  return [output(PATH), output("out/own.md")];
};
type Why = Awaited<ReturnType<typeof why>>;
const SHOWN: Why = [null, null];
const GONE: Why = ["earlier_thread", null];

const shownAgain = (dm: Dm, hiddenId: string) =>
  createPostgresConversationHiding(db, "disabled").restore({
    ...actIn(world, work.effects(dm).caller),
    hiddenId,
  });

test.each(["before", "while"] as const)(
  "[보안] a file the session has through one cleaned up %s its thread is hidden goes with the thread, and is back with it",
  async (when) => {
    const dm = await world.person({ linked: false });
    const word = `n${randomUUID()}`;
    const { topicId, sessionId, outputs } = await handedOn(dm, word);
    const copy = await copyOf(sessionId, outputs);
    const again = await copyOf(copy, outputs);
    const both = async () => [await why(copy), await why(again)];
    if (when === "before") await cleanedUp(db, sessionId);
    expect(await both()).toEqual([SHOWN, SHOWN]);
    const hide = () => hiddenBy(db, world, work.effects(dm).caller, topicId);
    const hiddenId = await hide();
    if (when === "while") await cleanedUp(db, sessionId);
    expect(await both()).toEqual([GONE, GONE]);
    // The one in the middle of the two is cleaned up as well.
    await cleanedUp(db, copy);
    expect(await why(again)).toEqual(GONE);
    await shownAgain(dm, hiddenId);
    expect(await why(again)).toEqual(SHOWN);
    await hide();
    expect(await why(again)).toEqual(GONE);
    // What is left of the file in the one cleaned up does not say its name.
    const { rows } = await client.query(
      "SELECT name, from_key, input_id FROM message_files WHERE session_id = $1",
      [sessionId],
    );
    expect(rows).toEqual([{ name: "", from_key: null, input_id: null }]);
  },
);

test.each(["before", "while", "after"] as const)(
  "[보안] a file the session has through one cleaned up %s its thread is deleted is gone for good",
  async (when) => {
    const owner = await person(db, world.workspaceId, "owner");
    const dm = await world.person({ linked: false });
    const word = `n${randomUUID()}`;
    const { topicId, sessionId, outputs } = await handedOn(dm, word);
    const copy = await copyOf(sessionId, outputs);
    if (when === "before") await cleanedUp(db, sessionId);
    const hiddenId = await deletedBy(db, world, owner, topicId);
    if (when === "while") await cleanedUp(db, sessionId);
    await deletionDone(db, hiddenId);
    expect(await why(copy)).toEqual(GONE);
    if (when === "after") await cleanedUp(db, sessionId);
    const [theirs, own] = await why(copy);
    expect(theirs).not.toBeNull();
    expect(own).toBeNull();
    expect(await rowsHolding(db, word)).toEqual({});
  },
);

test("[보안] where it is not known what the session took from one cleaned up, all of that goes while the thread is hidden, and is back with it", async () => {
  const dm = await world.person({ linked: false });
  const { topicId, sessionId } = await handedOn(dm);
  const copy = await copyOf(sessionId, null);
  await cleanedUp(db, sessionId);
  expect(await why(copy)).toEqual(SHOWN);
  const hiddenId = await hiddenBy(db, world, work.effects(dm).caller, topicId);
  expect(await why(copy)).toEqual(["source_emptied", "source_emptied"]);
  await shownAgain(dm, hiddenId);
  expect(await why(copy)).toEqual(SHOWN);
});

test("[보안] a file a session has through another and hands over goes with its thread from the one opened after it too", async () => {
  const dm = await world.person({ linked: false });
  const { topicId, sessionId, form, outputs } = await handedOn(dm);
  const after = await work.askedFor(dm, "one more");
  await db.execute(sql`UPDATE sessions SET forked_from_session_id =
      ${sessionId}::uuid, forked_from_revision = 1
    WHERE id = ${after.sessionId}::uuid`);
  await client.query("DELETE FROM message_files WHERE session_id = $1", [
    after.sessionId,
  ]);
  await checkpoint(after.sessionId, FORK_REVISION, outputs);
  await work.ended(after.sessionId, 1, "done");
  await sends(after.sessionId, form.sha256, "out/given.md");
  const last = (await work.askedFor(dm, "send it")).sessionId;
  await checkpoint(last, 1, [form], 1);
  expect(await why(last)).toEqual(SHOWN);
  await hiddenBy(db, world, work.effects(dm).caller, topicId);
  expect(await why(last)).toEqual(GONE);
});
