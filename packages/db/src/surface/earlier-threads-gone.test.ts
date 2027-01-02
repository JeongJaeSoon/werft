// What a thread of a DM took from the ones before it, once one of those is
// hidden or deleted: its words and the files as it handed them on go with it.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ChangedOutput } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { conversationSessionSourceParticipation as sources } from "../conversations/session-source-participation.ts";
import {
  createPostgresMessageFiles,
  createPostgresSessionPurge,
  createWithheldFilesReader,
} from "../index.ts";
import { markDeletionsReplayed, servedBy } from "../memory/deletion-replay.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { talkToldFirst } from "../sessions/talk-told.ts";
import { rowsHolding } from "../testing/conversation-words.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { actIn, deletedBy, hiddenBy } from "../testing/hiding.ts";
import { person } from "../testing/people.ts";
import { createPostgresConversationDeletion } from "./conversation-deletion.ts";
import { createPostgresConversationHiding } from "./conversation-hiding.ts";
import { createPostgresSessionFiles } from "./session-files.ts";
import { withoutWithheldFiles } from "./withheld-files.ts";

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

/** The thread's work ended with `word`, and handed `file` over. */
async function came(
  sessionId: string,
  word: string,
  file?: { name: string; sha256: string },
) {
  await work.ended(sessionId, 1, `made it: ${word}`);
  if (file === undefined) return;
  await client.query(
    `INSERT INTO session_sent_files (id, session_id, turn_sequence,
       attempt_id, position, path, sha256, bytes, object_key)
     VALUES (gen_random_uuid(), $1, 1, 'a', 0, $2, $3, 3, $2)`,
    [sessionId, `out/${file.name}`, file.sha256],
  );
}

/** What the session's first turn wrote to out/, in its checkpoint. */
const wrote = (sessionId: string, outputs: ChangedOutput[]) =>
  client.exec(`
    SET session_replication_role = replica;
    INSERT INTO checkpoints (session_id, revision, attempt_id, manifest_ref,
      manifest_sha256, turn_id, changed_outputs)
    SELECT '${sessionId}', 1, 'a', 'm', 'm', t.id,
      '${JSON.stringify(outputs)}'::jsonb
    FROM turns t WHERE t.session_id = '${sessionId}' AND t.sequence = 1;
    SET session_replication_role = origin;`);

const told = (sessionId: string) =>
  talkToldFirst(db, sources, {
    id: sessionId,
    workspaceId: world.workspaceId,
  } as never);
const filesOf = async (sessionId: string) =>
  (
    await client.query<{ id: string; name: string; bytes: number }>(
      "SELECT id, name, bytes FROM message_files WHERE session_id = $1 ORDER BY position",
      [sessionId],
    )
  ).rows;
const nameless = (list?: readonly { name: string }[]) =>
  list?.map(({ name }) => name) ?? [];
/** What people and the worker are given of the files of its first message. */
async function given(sessionId: string) {
  const [turn] = await withoutWithheldFiles(db, sessionId, [
    { turn_id: "1", files: await filesOf(sessionId) } as never,
  ]);
  const shown = turn as unknown as {
    files?: { name: string }[];
    files_withheld?: string;
  };
  return {
    shown: nameless(shown.files),
    why: shown.files_withheld ?? null,
    worker: nameless(
      (await createPostgresSessionFiles(db).upToTurn(sessionId, 1)) as never,
    ),
  };
}

async function deleted(hiddenId: string) {
  await db.execute(sql`UPDATE hidden_conversations
    SET delete_after = now() - interval '1 minute'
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
  expect((await pass()).finished).toBe(1);
}

/** Two threads before, and one that goes on from both with an own upload. */
async function goesOn(dm: Dm) {
  const words = [`a${randomUUID()}`, `b${randomUUID()}`] as const;
  const files = words.map((word) => ({ name: `${word}.md`, sha256: digest() }));
  const before = [];
  for (const [at, word] of words.entries()) {
    const thread = await work.askedFor(dm, "make a form");
    await came(thread.sessionId, word, files[at]);
    before.push(thread);
  }
  const own = await work.uploaded(dm, "own.txt", new Uint8Array([1, 2]));
  const next = await work.askedFor(dm, "fill it in", [own]);
  const [first, second] = before;
  const [a, b] = files;
  if (!first || !second || !a || !b) throw new Error("no threads");
  return { words, a, b, first, second, next: next.sessionId };
}

test("[보안] what a hidden thread came to is told no more to the one that goes on from it, its files are given to nobody, and both are back with it", async () => {
  const dm = await world.person({ linked: false });
  const { words, a, b, first, next } = await goesOn(dm);
  await wrote(next, [
    { path: "out/same.md", sha256: a.sha256 },
    { path: "out/filled.md", sha256: digest() },
  ]);
  const all = { shown: ["own.txt", b.name, a.name], why: null };
  expect(await given(next)).toMatchObject(all);
  const hiddenId = await hiddenBy(
    db,
    world,
    work.effects(dm).caller,
    first.topicId,
  );
  const talk = await told(next);
  expect(words.map((word) => talk?.includes(word))).toEqual([false, true]);
  expect(await given(next)).toEqual({
    shown: ["own.txt", b.name],
    why: "earlier_thread",
    worker: expect.not.arrayContaining([a.name]),
  });
  const kept = await createPostgresSessionFiles(db).kept(next);
  expect(kept.size).toBe(3);
  const withheld = await createWithheldFilesReader(db).withheldFiles(next);
  expect(withheld.unnamed).toEqual(["earlier_thread"]);
  expect([
    withheld.output("out/same.md"),
    withheld.output("out/filled.md"),
  ]).toEqual(["earlier_thread", null]);

  // A thread opened meanwhile is not told of it either.
  const later = await work.askedFor(dm, "another");
  expect(await told(later.sessionId)).not.toContain(words[0]);

  await createPostgresConversationHiding(db, "disabled").restore({
    ...actIn(world, work.effects(dm).caller),
    hiddenId,
  });
  expect(await told(next)).toContain(words[0]);
  expect(await given(next)).toMatchObject(all);
});

test("[보안] a thread deleted takes its words and files out of the one that goes on from it, which keeps its own and another's", async () => {
  const owner = await person(db, world.workspaceId, "owner");
  const dm = await world.person({ linked: false });
  const { words, a, b, first, next } = await goesOn(dm);
  await wrote(next, [
    { path: "out/same.md", sha256: a.sha256 },
    { path: "out/filled.md", sha256: digest() },
  ]);
  await db.execute(sql`UPDATE sessions
    SET checkpoint_collection_settled_at = now() WHERE id = ${next}::uuid`);
  const copy = await copyOf(next, 1, []);
  const erased = (of: string) => createPostgresSessionFiles(db).erased(of);
  const booked = await deletedBy(db, world, owner, first.topicId);
  expect(await erased(next)).toEqual([]);
  await deleted(booked);
  expect(await rowsHolding(db, words[0])).toEqual({});
  // Its worker takes them out of its workspace, and a copy's out of that one.
  expect([await erased(next), await erased(copy)]).toEqual([
    [a.sha256],
    [a.sha256],
  ]);
  expect(await told(next)).toContain(words[1]);
  expect(nameless(await filesOf(next))).toEqual(["own.txt", b.name]);
  // The collection of stored objects looks at the session again.
  const { rows } = await client.query(
    "SELECT checkpoint_collection_settled_at AS settled FROM sessions WHERE id = $1",
    [next],
  );
  expect(rows).toEqual([{ settled: null }]);
  const withheld = await createWithheldFilesReader(db).withheldFiles(next);
  expect([
    withheld.output("out/same.md"),
    withheld.output("out/filled.md"),
  ]).toEqual(["earlier_thread", null]);
});

/** What a later turn of the session wrote to out/, in its checkpoint. */
async function wroteThen(
  dm: Dm,
  sessionId: string,
  turn: number,
  outputs: ChangedOutput[],
) {
  await work.ended(sessionId, turn - 1, "done so far");
  await work.saidInThread(dm, sessionId, "go on");
  await client.exec(`
    SET session_replication_role = replica;
    INSERT INTO checkpoints (session_id, revision, attempt_id, manifest_ref,
      manifest_sha256, turn_id, changed_outputs)
    SELECT '${sessionId}', ${turn}, 'a${turn}', 'm', 'm', t.id,
      '${JSON.stringify(outputs)}'::jsonb
    FROM turns t WHERE t.session_id = '${sessionId}'
      AND t.sequence = ${turn};
    SET session_replication_role = origin;`);
}

/** The session gone on from `from` as its revision left it. */
async function copyOf(
  from: string,
  revision: number,
  outputs: ChangedOutput[],
) {
  const id = randomUUID();
  await client.exec(`
    SET session_replication_role = replica;
    CREATE TEMP TABLE copied AS SELECT * FROM sessions WHERE id = '${from}';
    UPDATE copied SET id = '${id}', forked_from_session_id = '${from}',
      forked_from_revision = ${revision};
    INSERT INTO sessions SELECT * FROM copied;
    DROP TABLE copied;
    INSERT INTO checkpoints (session_id, revision, attempt_id, manifest_ref,
      manifest_sha256, changed_outputs)
    VALUES ('${id}', 1, 'f', 'm', 'm', '${JSON.stringify(outputs)}'::jsonb);
    SET session_replication_role = origin;`);
  return id;
}

test.each(["hidden", "deleted"] as const)(
  "[보안] of a path that held an earlier thread's file and then the session's own, only that file goes with the thread %s",
  async (how) => {
    const owner = await person(db, world.workspaceId, "owner");
    const dm = await world.person({ linked: false });
    const path = "out/form.md";
    const theirs = { path, sha256: digest() };
    const own = { path, sha256: digest() };
    const first = await work.askedFor(dm, "make a form");
    await came(first.sessionId, "one", {
      name: "form.md",
      sha256: theirs.sha256,
    });
    const next = (await work.askedFor(dm, "fill it in")).sessionId;
    await wrote(next, [theirs]);
    await wroteThen(dm, next, 2, [
      own,
      { path: "out/second.md", sha256: own.sha256 },
    ]);
    const filled = await copyOf(next, 2, [own]);
    await wroteThen(dm, next, 3, [theirs]);
    const back = await copyOf(next, 3, [theirs]);
    const sent = async (turn: number, sha256: string) =>
      client.query(
        `INSERT INTO session_sent_files (id, session_id, turn_sequence,
           attempt_id, position, path, sha256, bytes, object_key)
         VALUES (gen_random_uuid(), $1, $2, 'a', 5, 'out/sent.md', $3, 3, 'k')`,
        [next, turn, sha256],
      );
    await sent(1, theirs.sha256);
    await sent(2, own.sha256);
    const id =
      how === "hidden"
        ? await hiddenBy(db, world, work.effects(dm).caller, first.topicId)
        : await deletedBy(db, world, owner, first.topicId);
    if (how === "deleted") await deleted(id);

    const reader = createWithheldFilesReader(db);
    const { output } = await reader.withheldFiles(next);
    const key = (revision: number) => `s/checkpoints/${revision}/${path}`;
    expect([1, 2, 3].map((n) => output(path, { key: key(n) }))).toEqual([
      "earlier_thread",
      null,
      "earlier_thread",
    ]);
    expect([1, 2, 3].map((turn) => output(path, { turn }))).toEqual([
      "earlier_thread",
      null,
      "earlier_thread",
    ]);
    expect(output(path)).toBe("earlier_thread");
    expect(output("out/second.md")).toBeNull();
    expect([1, 2].map((turn) => output("out/sent.md", { turn }))).toEqual([
      "earlier_thread",
      null,
    ]);
    expect((await reader.withheldFiles(filled)).output(path)).toBeNull();
    expect((await reader.withheldFiles(back)).output(path)).toBe(
      "earlier_thread",
    );
  },
);

test.each(["hidden", "deleted"] as const)(
  "[보안] the name of a file passed on through two threads is told no more with the first %s",
  async (how) => {
    const owner = await person(db, world.workspaceId, "owner");
    const dm = await world.person({ linked: false });
    const word = `n${randomUUID()}`;
    const file = { name: `${word}.md`, sha256: digest() };
    const first = await work.askedFor(dm, "make a form");
    await came(first.sessionId, "one", file);
    const second = await work.askedFor(dm, "fill it in");
    await came(second.sessionId, "two", file);
    await client.query(
      `INSERT INTO session_sent_files (id, session_id, turn_sequence,
         attempt_id, position, path, sha256, bytes, object_key)
       VALUES (gen_random_uuid(), $1, 1, 'a', 1, 'out/own.md', $2, 3, 'c')`,
      [second.sessionId, digest()],
    );
    const third = (await work.askedFor(dm, "send it")).sessionId;
    // As with more threads between than are told: the first has no line.
    await client.query(
      `UPDATE turns SET talk_before = jsonb_set(talk_before, '{earlier}',
         (SELECT jsonb_agg(e) FROM jsonb_array_elements(talk_before->'earlier') e
           WHERE e->>'session_id' <> $2))
       WHERE session_id = $1 AND sequence = 1`,
      [third, first.sessionId],
    );
    expect(await told(third)).toContain(`Files: ${file.name}, own.md\n`);
    const id =
      how === "hidden"
        ? await hiddenBy(db, world, work.effects(dm).caller, first.topicId)
        : await deletedBy(db, world, owner, first.topicId);
    if (how === "deleted") await deleted(id);
    const talk = await told(third);
    expect(talk).toContain("made it: two\n| Files: own.md\n");
    expect(talk).not.toContain(word);
    const { rows } = await client.query<{ holds: boolean }>(
      `SELECT talk_before::text LIKE '%' || $2 || '%' AS holds
       FROM turns WHERE session_id = $1 AND sequence = 1`,
      [third, word],
    );
    expect(rows).toEqual([{ holds: how === "hidden" }]);
  },
);

test("a thread told of nothing but the deleted one is told nothing", async () => {
  const owner = await person(db, world.workspaceId, "owner");
  const dm = await world.person({ linked: false });
  const word = `w${randomUUID()}`;
  const first = await work.askedFor(dm, "make a form");
  await came(first.sessionId, word, { name: `${word}.md`, sha256: digest() });
  const next = await work.askedFor(dm, "fill it in");
  await client.query(
    'UPDATE turns SET talk_before = talk_before || \'{"text": ""}\' WHERE session_id = $1',
    [next.sessionId],
  );
  expect(await told(next.sessionId)).toContain(word);
  await deleted(await deletedBy(db, world, owner, first.topicId));
  expect(await told(next.sessionId)).toBeNull();
  expect(await rowsHolding(db, word)).toEqual({});
});

test("[보안] a file passed on as it was goes with the thread it first came from, and one changed on the way stays", async () => {
  const owner = await person(db, world.workspaceId, "owner");
  const dm = await world.person({ linked: false });
  const same = { name: `s${randomUUID()}.md`, sha256: digest() };
  const first = await work.askedFor(dm, "make a form");
  await came(first.sessionId, "one", same);
  const second = await work.askedFor(dm, "fill it in");
  await came(second.sessionId, "two", { ...same, name: "renamed.md" });
  await client.query(
    `INSERT INTO session_sent_files (id, session_id, turn_sequence,
       attempt_id, position, path, sha256, bytes, object_key)
     VALUES (gen_random_uuid(), $1, 1, 'a', 1, 'out/changed.md', $2, 3, 'c')`,
    [second.sessionId, digest()],
  );
  const third = await work.askedFor(dm, "send it");
  expect(nameless(await filesOf(third.sessionId))).toContain("renamed.md");
  const hiddenId = await deletedBy(db, world, owner, first.topicId);
  expect((await given(third.sessionId)).shown).toEqual(["changed.md"]);
  const own = {
    workspaceId: world.workspaceId,
    userId: dm.userId,
  };
  const ids = (await filesOf(third.sessionId)).map(({ id }) => id);
  const again = await createPostgresMessageFiles(db).ofOwner(own, ids);
  expect(nameless(again)).toEqual(["changed.md"]);
  await deleted(hiddenId);
  expect(nameless(await filesOf(third.sessionId))).toEqual(["changed.md"]);
  expect(await told(third.sessionId)).toContain("made it: two");
});

/** A session given work by `giver`, in its first turn. */
async function givenWorkBy(giver: string) {
  const id = await copyOf(giver, 1, []);
  await client.exec(`
    SET session_replication_role = replica;
    UPDATE sessions SET forked_from_session_id = NULL,
      forked_from_revision = NULL WHERE id = '${id}';
    INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
      receiver_agent_id, giver_session_id, giver_turn_sequence, send_key,
      asked_by_user_id, person_wrote_at, state, receiver_session_id, opened_at)
    VALUES (gen_random_uuid(), '${world.workspaceId}', '${world.agentId}',
      gen_random_uuid(), '${giver}', 1, '${id}', gen_random_uuid(), now(),
      'working', '${id}', now());
    SET session_replication_role = origin;`);
  return id;
}

/** A file came with a message in Slack, as `scope` has it. */
const inSlack = (
  sessionId: string,
  scope: "given" | "sent",
  sha256: string,
  ts = world.nextTs(),
) =>
  client.query(
    `INSERT INTO session_file_origins (session_id, workspace_id, team_id,
       channel_id, ts, scope, file_id, file_sha256)
     VALUES ($1, $2, $3, 'D0MINE', $4, $5,
       CASE WHEN $5 = 'given' THEN 'F0MINE' END, $6)`,
    [sessionId, world.workspaceId, world.teamId, ts, scope, sha256],
  );

const bytesOf = (sha: string) => createHash("sha256").update(sha).digest("hex");

test.each(["uploaded", "given", "sent"] as const)(
  "a file a message of the session still there brought too, %s, is not among what its worker and those of its copies erase",
  async (how) => {
    const owner = await person(db, world.workspaceId, "owner");
    const dm = await world.person({ linked: false });
    const text = randomUUID();
    const both = bytesOf(text);
    const passedOn = digest();
    const first = await work.askedFor(dm, "make a form");
    await came(first.sessionId, "one", { name: "form.md", sha256: both });
    await client.query(
      `INSERT INTO session_sent_files (id, session_id, turn_sequence,
         attempt_id, position, path, sha256, bytes, object_key)
       VALUES (gen_random_uuid(), $1, 1, 'a', 1, 'out/other.md', $2, 3, 'c')`,
      [first.sessionId, passedOn],
    );
    const own =
      how === "uploaded"
        ? [await work.uploaded(dm, "mine.md", new TextEncoder().encode(text))]
        : [];
    const next = (await work.askedFor(dm, "use my form", own)).sessionId;
    if (how !== "uploaded") await inSlack(next, how, both);
    await wrote(next, []);
    const sessions = [next, await copyOf(next, 1, []), await givenWorkBy(next)];
    await deleted(await deletedBy(db, world, owner, first.topicId));
    for (const of of sessions) {
      expect(await createPostgresSessionFiles(db).erased(of)).toEqual([
        passedOn,
      ]);
    }
  },
);

test("a file that came with a message deleted in Slack is not erased with those of an earlier thread", async () => {
  const owner = await person(db, world.workspaceId, "owner");
  const dm = await world.person({ linked: false });
  const passedOn = digest();
  const first = await work.askedFor(dm, "make a form");
  await came(first.sessionId, "one", { name: "form.md", sha256: passedOn });
  const next = (await work.askedFor(dm, "use it")).sessionId;
  const ts = world.nextTs();
  await inSlack(next, "sent", digest(), ts);
  await client.query(
    `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts,
       deleted_at) VALUES ($1, $2, 'D0MINE', $3, now())`,
    [world.workspaceId, world.teamId, ts],
  );
  await deleted(await deletedBy(db, world, owner, first.topicId));
  expect(await createPostgresSessionFiles(db).erased(next)).toEqual([passedOn]);
});

test("a file a later thread passed on stays with that one deleted, and goes with the thread it first came from", async () => {
  const owner = await person(db, world.workspaceId, "owner");
  const dm = await world.person({ linked: false });
  const same = digest();
  const handed = async (name: string) => {
    const thread = await work.askedFor(dm, "make a form");
    await came(thread.sessionId, name, { name, sha256: same });
    return thread.topicId;
  };
  const first = await handed("form.md");
  const later = await handed("again.md");
  const next = (await work.askedFor(dm, "use it")).sessionId;
  const erased = () => createPostgresSessionFiles(db).erased(next);
  await deleted(await deletedBy(db, world, owner, later));
  expect(await erased()).toEqual([]);
  await deleted(await deletedBy(db, world, owner, first));
  expect(await erased()).toEqual([same]);
});
