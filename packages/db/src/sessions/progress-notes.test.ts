import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { ProgressNoteText } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  fakeSecret,
  unsaid,
  whileChecksFail,
} from "@werft-ai/testkit/secret-shapes";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  createPostgresProgressNoteStore,
  progressNoteOf,
} from "./progress-notes.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // Only the rows a note reads.
  await client.exec("SET session_replication_role = replica");
}, 60_000);
afterAll(() => client.close());

const NOTE: ProgressNoteText = {
  plan: null,
  now: "checking staging",
  changed: "retries three times",
  learned: null,
  blockedOn: null,
};

async function runningTurn(sessionId: string = randomUUID(), sequence = 1) {
  const attemptId = `att_${randomUUID()}`;
  await client.query(
    `INSERT INTO turns (session_id, sequence, message, status, attempt_id)
     VALUES ($1, $2, 'go', 'running', $3)`,
    [sessionId, sequence, attemptId],
  );
  return { sessionId, attemptId };
}
const write = (call: { sessionId: string; attemptId: string }, note = NOTE) =>
  createPostgresProgressNoteStore(db).write(call, note);
const revisionOf = async (sessionId: string) =>
  (
    await client.query<{ revision: number }>(
      "SELECT revision FROM session_progress_notes WHERE session_id = $1",
      [sessionId],
    )
  ).rows[0]?.revision;

test("a note takes the last one's place; the same words again are no news", async () => {
  const call = await runningTurn();
  expect(await write(call)).toBe(true);
  const first = await revisionOf(call.sessionId);
  const at = (await progressNoteOf(db, call.sessionId))?.updatedAt;
  expect(await write(call)).toBe(true);
  expect(await revisionOf(call.sessionId)).toBe(first as number);
  expect((await progressNoteOf(db, call.sessionId))?.updatedAt).toEqual(
    at as Date,
  );

  expect(await write(call, { ...NOTE, changed: null })).toBe(true);
  expect(await revisionOf(call.sessionId)).toBe((first as number) + 1);
  expect(await progressNoteOf(db, call.sessionId)).toMatchObject({
    now: NOTE.now,
    changed: null,
  });
});

const STEPS: NonNullable<ProgressNoteText["steps"]> = [
  { title: "Find the cause", state: "done" },
  { title: "Check staging", state: "now" },
];

test("the steps come back as they were written, and an earlier release reads the row as the current one's", async () => {
  const call = await runningTurn();
  const note = { ...NOTE, steps: STEPS, now: "Check staging" };
  await write(call, note);
  expect(await progressNoteOf(db, call.sessionId)).toMatchObject(note);
  // What it shows of a row: `now`, else `plan`.
  const { rows } = await client.query(
    "SELECT coalesce(now, plan) AS shown FROM session_progress_notes WHERE session_id = $1",
    [call.sessionId],
  );
  expect(rows).toEqual([{ shown: "Check staging" }]);

  // A step that moved on under the same `now` is news.
  const first = (await revisionOf(call.sessionId)) as number;
  await write(call, { ...note, steps: STEPS.slice(1) });
  expect(await revisionOf(call.sessionId)).toBe(first + 1);

  // One an earlier release wrote since has its words and no steps.
  const earlier = { ...NOTE, plan: "Retry three times.", now: null };
  await write(call, earlier);
  const read = await progressNoteOf(db, call.sessionId);
  expect(read).toMatchObject(earlier);
  expect(read?.steps).toBeUndefined();
});

test("a kept note holds nothing the outbox's jsonb refuses, whichever step it was in", async () => {
  const [nul, half] = [String.fromCharCode(0), String.fromCharCode(0xd83d)];
  for (const state of ["done", "now", "left"] as const) {
    for (const odd of [nul, half]) {
      const call = await runningTurn();
      const said = `Read${odd} it`;
      const steps = [
        { title: said, state },
        { title: "Fix 👍", state: "left" as const },
      ];
      expect(
        await write(call, { ...NOTE, steps, now: said, learned: said }),
      ).toBe(true);
      const kept = await progressNoteOf(db, call.sessionId);
      expect(kept?.steps?.map(({ title }) => title)).toEqual([
        "Read\ufffd it",
        "Fix 👍",
      ]);
      await client.query("SELECT $1::jsonb", [JSON.stringify(kept)]);
    }
  }
});

test("a secret in a note is not kept, and a note that could not be checked leaves the last one", async () => {
  const call = await runningTurn();
  const pat = fakeSecret("github-pat");
  const title = `trying ${pat}`;
  expect(
    await write(call, {
      ...NOTE,
      steps: [{ title, state: "now" }],
      now: title,
    }),
  ).toBe(true);
  const kept = await progressNoteOf(db, call.sessionId);
  for (const said of [kept?.now, kept?.steps?.[0]?.title]) {
    expect(unsaid(said ?? "", pat)).toBe("trying [Hidden key: GitHub]");
  }
  await expect(
    whileChecksFail(() => write(call, { ...NOTE, now: "on to the next" })),
  ).rejects.toThrow();
  expect(await progressNoteOf(db, call.sessionId)).toEqual(kept);
});

test("a call made once its turn ended writes while its worker is the session's, and not after", async () => {
  const call = await runningTurn();
  await client.query(
    `INSERT INTO sessions (id, owner_id, repository_mode, execution_id)
     VALUES ($1, $2, 'none', 'exe-1')`,
    [call.sessionId, randomUUID()],
  );
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
       execution_generation, auth_revision, state, lease_expires_at)
     VALUES ($1, $2, 'exe-1', 1, 1, 0, 'running', now())`,
    [call.attemptId, call.sessionId],
  );
  await client.query(
    "UPDATE turns SET status = 'completed', ended_at = now() WHERE session_id = $1",
    [call.sessionId],
  );
  expect(await write(call)).toBe(true);
  const first = await revisionOf(call.sessionId);
  for (const gone of ["execution_id = 'exe-2'", "admission_state = 'closed'"]) {
    await client.query(`UPDATE sessions SET ${gone} WHERE id = $1`, [
      call.sessionId,
    ]);
    expect(await write(call, { ...NOTE, changed: gone })).toBe(false);
    await client.query(
      "UPDATE sessions SET execution_id = 'exe-1' WHERE id = $1",
      [call.sessionId],
    );
  }
  expect(await revisionOf(call.sessionId)).toBe(first as number);
});

test("a call whose turn is over, or another session's, writes nothing", async () => {
  const call = await runningTurn();
  const other = await runningTurn();
  expect(await write({ ...call, attemptId: other.attemptId })).toBe(false);
  await client.query(
    "UPDATE turns SET status = 'completed' WHERE session_id = $1",
    [call.sessionId],
  );
  expect(await write(call)).toBe(false);
  expect(await progressNoteOf(db, call.sessionId)).toBeNull();
});
