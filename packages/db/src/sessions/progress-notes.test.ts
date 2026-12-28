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

test("a secret in a note is not kept, and a note that could not be checked leaves the last one", async () => {
  const call = await runningTurn();
  const pat = fakeSecret("github-pat");
  expect(await write(call, { ...NOTE, now: `trying ${pat}` })).toBe(true);
  const kept = await progressNoteOf(db, call.sessionId);
  expect(unsaid(kept?.now ?? "", pat)).toBe("trying [Hidden key: GitHub]");
  await expect(
    whileChecksFail(() => write(call, { ...NOTE, now: "on to the next" })),
  ).rejects.toThrow();
  expect(await progressNoteOf(db, call.sessionId)).toEqual(kept);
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
