// Files uploaded in the console, from their upload to the turn that takes them:
// whose they are, which message has them and when an upload is let go of.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { MESSAGE_FILES_MAX, MESSAGE_MAX_BYTES } from "@werft-ai/contracts";
import type { Caller, TurnRecord } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { messageFiles, turns } from "../schema.ts";
import { idOf, newWorkspaceAdmin } from "../testing/people.ts";
import { queuedSession } from "../testing/sessions.ts";
import { fixtureRelease } from "../testing/spec-pins.ts";
import {
  attachMessageFiles,
  createPostgresMessageFiles,
  forgetFilesOfInputs,
  untakenFilesOf,
  withMessageFiles,
} from "./message-files.ts";

const LIMITS = { storageLimitBytes: 1e15 };

let client: PGlite;
let db: Database;
let me: Caller;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  me = await newWorkspaceAdmin(db);
}, 60_000);
afterAll(async () => {
  await client.close();
});

const files = () => createPostgresMessageFiles(db);

async function uploaded(
  name: string,
  owner: { workspaceId?: string; userId?: string } = {},
) {
  const id = randomUUID().replaceAll("-", "");
  await files().add({
    id,
    workspaceId: me.ownerId,
    userId: idOf(me),
    name,
    bytes: 3,
    sha256: "a".repeat(64),
    ...owner,
  });
  return id;
}

const session = async () =>
  queuedSession(db, {
    principal: me,
    agentReleaseId: await fixtureRelease(db, me.ownerId),
  });

const send = (sessionId: string, message: string, ids: string[]) =>
  createSessionUnitOfWorkWithoutSurface(db).appendInputAtomic({
    principal: me,
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    message,
    files: { ids },
    limits: LIMITS,
  });

const turnsOf = (sessionId: string) =>
  db
    .select({ sequence: turns.sequence, message: turns.message })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);

const filesOf = async (sessionId: string, ...sequences: number[]) => {
  const records = sequences.map(
    (sequence) =>
      ({ turn_id: String(sequence), source_deleted_at: null }) as TurnRecord,
  );
  return (await withMessageFiles(db, sessionId, records)).map((turn) =>
    turn.files?.map(({ name }) => name),
  );
};

describe("a message to a session", () => {
  test("takes its files in its own order, and names them under its text", async () => {
    const sessionId = await session();
    const [b, a] = [await uploaded("b.csv"), await uploaded("a.csv")];
    expect((await send(sessionId, "compare", [b, a])).outcome).toBe("accepted");
    expect((await turnsOf(sessionId)).at(-1)?.message).toBe(
      "compare\n\n📎 b.csv, a.csv",
    );
    expect(await filesOf(sessionId, 1, 2)).toEqual([
      undefined,
      ["b.csv", "a.csv"],
    ]);
  });

  test("[보안] takes no file of another person, another workspace or another message, and then none of its own", async () => {
    const sessionId = await session();
    const sent = await uploaded("sent.csv");
    await send(sessionId, "read", [sent]);
    const mine = await uploaded("mine.csv");
    const elsewhere = await uploaded("elsewhere.csv", {
      workspaceId: randomUUID(),
    });
    const before = await turnsOf(sessionId);
    const theirs = await uploaded("theirs.csv", { userId: randomUUID() });
    for (const other of [elsewhere, theirs, sent, "f".repeat(32)]) {
      expect(await send(sessionId, "read", [mine, other])).toEqual({
        outcome: "file_unavailable",
      });
    }
    expect(await turnsOf(sessionId)).toEqual(before);
    // Nor is one's name told, but their own sent file's to a message sent twice.
    const names = (id: string) =>
      files().namesOf({ workspaceId: me.ownerId, userId: idOf(me) }, [id]);
    expect(await names(sent)).toEqual(["sent.csv"]);
    for (const other of [elsewhere, theirs]) {
      expect(await names(other)).toBeNull();
    }
    expect((await send(sessionId, "read", [mine])).outcome).toBe("accepted");
  });

  test("whose files' names do not fit under it is refused, and keeps its files unsent", async () => {
    const sessionId = await session();
    const id = await uploaded("a.csv");
    const full = "x".repeat(MESSAGE_MAX_BYTES);
    expect(await send(sessionId, full, [id])).toEqual({
      outcome: "message_too_large",
    });
    expect((await send(sessionId, "x", [id])).outcome).toBe("accepted");
  });

  test("shows its files on the turn that ran it again, and on neither once its source was deleted", async () => {
    const sessionId = await session();
    await send(sessionId, "read", [await uploaded("a.csv")]);
    await db.insert(turns).values({
      sessionId,
      sequence: 3,
      message: "read",
      status: "queued",
      prependedTurn: 2,
      prependSkipReason: "retry",
    });
    expect(await filesOf(sessionId, 2, 3)).toEqual([["a.csv"], ["a.csv"]]);
    const [deleted] = await withMessageFiles(db, sessionId, [
      {
        turn_id: "2",
        source_deleted_at: "2026-12-01T00:00:00.000Z",
      } as TurnRecord,
    ]);
    expect(deleted?.files).toBeUndefined();
  });
});

describe("the files of a DM's messages", () => {
  test("are handed to a session newest first past the most one message takes, in the messages' order", async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    const early = [await uploaded("0"), await uploaded("1")];
    const late = await Promise.all(
      Array.from({ length: MESSAGE_FILES_MAX - 1 }, (_, at) =>
        uploaded(`late ${at}`),
      ),
    );
    await attachMessageFiles(db, early, { inputId: first });
    await attachMessageFiles(db, late, { inputId: second });
    expect(await untakenFilesOf(db, [first, second])).toEqual([
      early[1] as string,
      ...late,
    ]);
  });

  test("[보안] go with their message when it is deleted, but for those a session has", async () => {
    const inputId = randomUUID();
    const [alone, taken] = [await uploaded("alone"), await uploaded("taken")];
    await attachMessageFiles(db, [alone, taken], { inputId });
    const sessionId = await session();
    await attachMessageFiles(db, [taken], { sessionId, turnSequence: 1 });
    await forgetFilesOfInputs(db, sql`(${inputId}::uuid)`);
    expect(await untakenFilesOf(db, [inputId])).toEqual([]);
    expect(await files().waiting([alone, taken])).toEqual(new Set([taken]));
  });
});

test("an upload no message took is let go of after a day; one a message has waits until its session has a copy", async () => {
  const [young, old, asked, taken] = [
    await uploaded("young"),
    await uploaded("old"),
    await uploaded("asked"),
    await uploaded("taken"),
  ];
  await attachMessageFiles(db, [asked], { inputId: randomUUID() });
  const sessionId = await session();
  await attachMessageFiles(db, [taken], { sessionId, turnSequence: 1 });
  for (const id of [old, asked, taken]) {
    await db
      .update(messageFiles)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(eq(messageFiles.id, id));
  }
  const all = [young, old, asked, taken];
  expect(await files().dropUnsent({ dryRun: true })).toBe(1);
  expect(await files().waiting(all)).toEqual(new Set(all));
  expect(await files().dropUnsent({ dryRun: false })).toBe(1);
  expect(await files().waiting(all)).toEqual(new Set([young, asked, taken]));
  await files().markStored(taken);
  expect(await files().waiting(all)).toEqual(new Set([young, asked]));
});
