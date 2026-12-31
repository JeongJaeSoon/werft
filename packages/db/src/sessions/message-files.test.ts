// Files uploaded in the console, from their upload to the turn that takes them:
// whose they are, which message has them and when an upload is let go of.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { MESSAGE_FILES_MAX, MESSAGE_MAX_BYTES } from "@werft-ai/contracts";
import {
  type Caller,
  createCheckpointCollector,
  type TitleOf,
  type TurnRecord,
  titlesFor,
} from "@werft-ai/platform";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresCheckpointStore,
  createSessionUnitOfWorkWithoutSurface,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { messageFiles, sessions, turns } from "../schema.ts";
import { hidingDm, hidingWorld, webMessage } from "../testing/hiding.ts";
import { idOf, newWorkspaceAdmin } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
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

describe("[보안] a session started by files alone", () => {
  const key = fakeSecret("github-pat");
  const titleOf = async (titleIn?: TitleOf) => {
    const sessionId = await queuedSession(db, {
      principal: me,
      agentReleaseId: await fixtureRelease(db, me.ownerId),
      message: "",
      title: null,
      files: { ids: [await uploaded(`staff-1 ${key}.csv`)] },
      ...(titleIn && { titleIn }),
    });
    const [row] = await db
      .select({ title: sessions.title })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return row?.title;
  };

  test("is named by them, with what the rules find hidden", async () => {
    const titleIn = await titlesFor(
      async () => companyRules({ name: "사번", regex: /staff-\d+/g }),
      { workspaceId: me.ownerId },
    );
    expect(await titleOf(titleIn)).toBe(
      "📎 [Hidden value: 사번] [Hidden key: GitHub].csv",
    );
  });

  test("hides what Werft's own rules find where it is given no others", async () => {
    expect(await titleOf()).toBe("📎 staff-1 [Hidden key: GitHub].csv");
  });

  test("has no title where they could not be checked", async () => {
    expect(await titleOf(async () => null)).toBeNull();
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
      { id: early[1] as string, inputId: first },
      ...late.map((id) => ({ id, inputId: second })),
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

/** Uploads of each kind, a day old but for `young`, and their objects. */
async function uploadsOfEachKind() {
  const objects = createMemoryCheckpointObjectStore({ versioned: true });
  const collector = createCheckpointCollector({
    codecs: {},
    collector: objects,
    objects,
    objectProtection: "locked",
    store: createPostgresCheckpointStore(db),
    uploads: files(),
  });
  const world = await hidingWorld(db);
  const dm = await hidingDm(db, world);
  const kept = ["asked", "taken", "restorable", "stored"];
  const dropped = ["old", "unsent", "deleted", "purged"];
  const ids = new Map<string, string>();
  for (const name of ["young", ...kept, ...dropped]) {
    const id = await uploaded(name);
    ids.set(name, id);
    await objects.putImmutable(
      `uploads/${me.ownerId}/${id}`,
      new TextEncoder().encode(name),
    );
    if (name !== "young") {
      await db
        .update(messageFiles)
        .set({ createdAt: sql`now() - interval '25 hours'` })
        .where(eq(messageFiles.id, id));
    }
  }
  const idOfFile = (name: string) => ids.get(name) as string;
  const inputs = { asked: await webMessage(db, world, dm) };
  await attachMessageFiles(db, [idOfFile("asked")], { inputId: inputs.asked });
  // Of a message no longer there.
  await attachMessageFiles(db, [idOfFile("unsent")], { inputId: randomUUID() });
  for (const name of ["taken", "stored", "restorable", "deleted", "purged"]) {
    const sessionId = await session();
    await attachMessageFiles(db, [idOfFile(name)], {
      sessionId,
      turnSequence: 1,
    });
    if (name === "stored" || name === "deleted") {
      await files().markStored(idOfFile(name));
    }
    if (name === "taken" || name === "stored") continue;
    await seedSessionCleanup(db, {
      sessionId,
      workspaceId: me.ownerId,
      state: name === "restorable" ? "deleted" : "purged",
    });
  }
  return {
    collector,
    /** The files that still have a row, and those whose upload is there. */
    async left() {
      const rows = await db
        .select({ name: messageFiles.name })
        .from(messageFiles);
      const there = objects.keys().map((key) => key.split("/").at(-1));
      return {
        rows: rows.map(({ name }) => name).filter((name) => ids.has(name)),
        uploads: [...ids].flatMap(([name, id]) =>
          there.includes(id) ? [name] : [],
        ),
      };
    },
    all: ["young", ...kept, ...dropped],
    kept: ["young", ...kept],
  };
}

test("an upload is let go of a day after no message took it, and with its message or session; one on its way to a session stays", async () => {
  await db.delete(messageFiles);
  const { collector, left, all, kept } = await uploadsOfEachKind();
  // What a dry run counts is what goes: every upload but those still needed.
  const goes = ["old", "unsent", "deleted", "purged", "stored"].length;
  expect(await collector.purgeUploads({ dryRun: true })).toBe(goes);
  expect((await left()).rows.sort()).toEqual([...all].sort());
  expect(await collector.purgeUploads({ dryRun: false })).toBe(goes);
  const after = await left();
  expect(after.rows.sort()).toEqual([...kept].sort());
  // The session of `stored` has its own copy.
  expect(after.uploads).toEqual(kept.filter((name) => name !== "stored"));
});
