import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import * as schema from "@werft-ai/db";
import { createPostgresInstallationConfigStore } from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { memoryBucket } from "@werft-ai/db/testing/archive-bucket";
import { createLogger } from "@werft-ai/observability";
import { InstallationConfigUnavailableError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { WAITING_REASON } from "../pass-loop/loop.ts";
import { runSessionArchive } from "./session-archive.ts";

function logger() {
  const lines: Array<{
    fields?: unknown;
    message: string;
    session_id?: string;
  }> = [];
  return Object.assign(
    createLogger({
      sinks: [
        {
          write({ fields, message, session_id }) {
            lines.push({
              fields,
              message,
              ...(session_id === undefined ? {} : { session_id }),
            });
          },
        },
      ],
    }),
    { lines },
  );
}

const s3 = {
  AWS_ACCESS_KEY_ID: "id",
  AWS_REGION: "ap-northeast-1",
  AWS_SECRET_ACCESS_KEY: "placeholder-not-a-secret",
  S3_BUCKET: "claude-sessions",
};
const locked = { ...s3, CHECKPOINT_OBJECT_PROTECTION: "locked" };
const running = { ...locked, DATABASE_URL: "postgres://unused" };

let client: PGlite;
beforeAll(async () => {
  client = await migratedPGlite();
  await deletionsCarriedOut();
});
afterAll(async () => {
  await client.close();
});
beforeEach(async () => {
  await client.exec("DELETE FROM installation_config");
});

const saved = (key: string, value: unknown) =>
  createPostgresInstallationConfigStore(
    drizzle(client, { schema: tables }),
  ).importValue(key, value);

async function deletionsCarriedOut() {
  const db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  await schema.markDeletionsReplayed(db, await schema.servedBy(db));
}

function stores() {
  const calls: string[] = [];
  return {
    calls,
    connect: async () => ({
      db: drizzle(client, { schema: tables }),
      objects: {
        get: async () => undefined,
        hold: async () => {
          calls.push("hold");
        },
        putImmutable: async () => {
          calls.push("put");
          return { outcome: "created" as const, version: "v1" };
        },
      },
      unread: async () => undefined,
      close: async () => {
        calls.push("close");
      },
    }),
  };
}

test.each([
  [{ CHECKPOINT_OBJECT_STORE: "disabled" }, "CHECKPOINT_OBJECT_STORE=disabled"],
  [
    { ...s3, CHECKPOINT_OBJECT_PROTECTION: "unversioned" },
    "CHECKPOINT_OBJECT_PROTECTION=unversioned cannot hold archived events",
  ],
])(
  "exits 0 without connecting when it cannot archive: %p",
  async (environment, reason) => {
    const log = logger();
    const { calls, connect } = stores();
    expect(await runSessionArchive({ connect, environment, logger: log })).toBe(
      0,
    );
    expect(calls).toEqual([]);
    expect(log.lines).toEqual([
      { message: "Session archive skipped", fields: { reason } },
    ]);
  },
);

test("restore is refused where nothing could have been archived", async () => {
  await expect(
    runSessionArchive({
      argv: ["restore", "00000000-0000-0000-0000-000000000001"],
      environment: { CHECKPOINT_OBJECT_STORE: "disabled" },
      logger: logger(),
    }),
  ).rejects.toThrow("Cannot restore archived events");
});

test.each([[["purge"]], [["restore"]], [["restore", "a", "b"]]])(
  "an unknown command line is refused: %p",
  async (argv) => {
    await expect(
      runSessionArchive({ argv, environment: locked, logger: logger() }),
    ).rejects.toThrow("Usage: session-archive.ts");
  },
);

test("with nothing saved it is a dry run at 180 days", async () => {
  const log = logger();
  const { calls, connect } = stores();
  const code = await runSessionArchive({
    connect,
    environment: running,
    logger: log,
  });
  expect(code).toBe(0);
  expect(calls).toEqual(["close"]);
  const nothing = { after_days: 180, bytes: 0, dry_run: true, failed: 0 };
  expect(log.lines).toEqual([
    {
      message: "Session archive completed",
      fields: { ...nothing, chunks: 0, events: 0, sessions: 0 },
    },
    {
      message: "Model call archive completed",
      fields: { ...nothing, calls: 0, days: 0, parts: 0 },
    },
  ]);
});

test("archives by the saved setting, never the env's", async () => {
  await saved("session_archiving", { mode: "move", after_days: 30 });
  const log = logger();
  const { connect } = stores();
  const code = await runSessionArchive({
    connect,
    environment: {
      ...running,
      SESSION_ARCHIVE_AFTER_DAYS: "90",
      SESSION_ARCHIVE_DRY_RUN: "true",
    } as typeof running,
    logger: log,
  });
  expect(code).toBe(0);
  expect(log.lines.at(-1)?.fields).toMatchObject({
    after_days: 30,
    dry_run: false,
  });
});

test("moves old model calls by the same setting, once every server reads them", async () => {
  await saved("session_archiving", { mode: "count", after_days: 30 });
  const db = drizzle(client, { schema: tables });
  const workspaceId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "calls", name: "Calls" });
  // As every day long past is: its calls added up, and counted again.
  const endedAt = new Date(Date.now() - 200 * 86_400_000);
  await db.insert(schema.modelCallAddedDays).values({
    day: endedAt.toISOString().slice(0, 10),
    calls: 1,
    checked: true,
  });
  await db.insert(schema.modelCalls).values({
    exchangeId: randomUUID(),
    kind: "m1",
    workspaceId,
    model: "model-a",
    endedAs: "succeeded",
    endedAt,
  });
  const bucket = memoryBucket();
  let old: string | undefined;
  const run = async () => {
    const log = logger();
    const code = await runSessionArchive({
      connect: async () => ({
        ...(await stores().connect()),
        objects: bucket,
        unread: async () => old,
      }),
      environment: running,
      logger: log,
    });
    return {
      code,
      lines: log.lines.filter(({ message }) =>
        message.startsWith("Model call archive"),
      ),
      left: await db.$count(schema.modelCalls),
      parts: await db.$count(schema.modelCallArchives),
      objects: bucket.objects.size,
    };
  };
  const nothing = { left: 1, parts: 0, objects: 0 };

  const dry = await run();
  expect(dry).toMatchObject({ code: 0, ...nothing });
  expect(dry.lines).toMatchObject([
    { message: "Model call archive would move a day", fields: { calls: 1 } },
    {
      message: "Model call archive completed",
      fields: { after_days: 30, dry_run: true, days: 1, calls: 1, failed: 0 },
    },
  ]);

  await client.exec("DELETE FROM installation_config");
  await saved("session_archiving", { mode: "move", after_days: 30 });
  old = "an older release";
  const waited = await run();
  expect(waited).toMatchObject({ code: 0, ...nothing });
  expect(waited.lines).toMatchObject([
    {
      message: "Model call archive stopped; the next pass goes on",
      fields: { reason: old },
    },
    { message: "Model call archive completed", fields: { calls: 0 } },
  ]);

  old = undefined;
  bucket.fail = "put";
  const failed = await run();
  expect(failed).toMatchObject({ code: 1, ...nothing });
  expect(failed.lines[0]).toMatchObject({
    message: "Model call archive failed for a day",
    fields: {
      day: endedAt.toISOString().slice(0, 10),
      error: "Error: put refused",
    },
  });

  bucket.fail = undefined;
  const moved = await run();
  expect(moved).toMatchObject({ code: 0, left: 0, parts: 1, objects: 1 });
  expect(moved.lines).toMatchObject([
    { message: "Model call archive moved a day", fields: { calls: 1 } },
    { message: "Model call archive completed", fields: { calls: 1, parts: 1 } },
  ]);
});

test("moves nothing until the api has carried out the recorded deletions", async () => {
  await saved("session_archiving", { mode: "move", after_days: 180 });
  const run = async () => {
    const log = logger();
    const { connect } = stores();
    expect(
      await runSessionArchive({ connect, environment: running, logger: log }),
    ).toBe(0);
    return log.lines;
  };
  await client.exec("DELETE FROM deletion_replay");
  expect(await run()).toEqual([
    { message: "Session archive skipped", fields: { reason: WAITING_REASON } },
  ]);
  await deletionsCarriedOut();
  expect((await run()).at(-1)?.message).toBe("Model call archive completed");
});

test("off skips archiving after the read", async () => {
  await saved("session_archiving", { mode: "off" });
  const log = logger();
  const { calls, connect } = stores();
  expect(
    await runSessionArchive({ connect, environment: running, logger: log }),
  ).toBe(0);
  expect(calls).toEqual(["close"]);
  expect(log.lines.at(-1)).toEqual({
    message: "Session archive skipped",
    fields: { reason: "session_archiving is off" },
  });
});

test("a blocked setting refuses the whole run and names only the key", async () => {
  await saved("session_archiving", { refused_env: "X" });
  const log = logger();
  const { calls, connect } = stores();
  expect(
    await runSessionArchive({ connect, environment: running, logger: log }),
  ).toBe(1);
  expect(calls).toEqual(["close"]);
  expect(log.lines.at(-1)).toEqual({
    message: "Session archive refused: its settings cannot be read",
    fields: {
      error: new InstallationConfigUnavailableError("session_archiving")
        .message,
      setting: "session_archiving",
    },
  });
});

test("settings that cannot be read refuse the run", async () => {
  const log = logger();
  const closed: string[] = [];
  const code = await runSessionArchive({
    connect: async () => ({
      db: {
        select: () => {
          throw new Error("connection refused");
        },
      } as never,
      objects: {
        get: async () => undefined,
        hold: async () => undefined,
        putImmutable: async () => ({
          outcome: "created" as const,
          version: "v1",
        }),
      },
      unread: async () => undefined,
      close: async () => {
        closed.push("close");
      },
    }),
    environment: running,
    logger: log,
  });
  expect(code).toBe(1);
  expect(closed).toEqual(["close"]);
  expect(log.lines.at(-1)).toMatchObject({
    message: "Session archive refused: its settings cannot be read",
    fields: { setting: null },
  });
});

test("restore runs whatever the settings say", async () => {
  await saved("session_archiving", { refused_env: "X" });
  const log = logger();
  const { connect } = stores();
  const sessionId = "00000000-0000-0000-0000-000000000001";
  expect(
    await runSessionArchive({
      argv: ["restore", sessionId],
      connect,
      environment: running,
      logger: log,
    }),
  ).toBe(0);
  expect(log.lines.at(-1)).toEqual({
    message: "Session archive restored",
    session_id: sessionId,
    fields: { chunks: 0, events: 0 },
  });
});
