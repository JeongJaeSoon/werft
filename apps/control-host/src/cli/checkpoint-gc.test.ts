import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as schema from "@werft-ai/db";
import {
  createPostgresInstallationConfigStore,
  type Database,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { idOf, newWorkspaceAdmin } from "@werft-ai/db/testing/people";
import { queuedSession } from "@werft-ai/db/testing/sessions";
import { fixtureRelease } from "@werft-ai/db/testing/spec-pins";
import { createLogger } from "@werft-ai/observability";
import {
  type CheckpointCollectorDependencies,
  InstallationConfigUnavailableError,
  sessionObjectPrefix,
} from "@werft-ai/platform";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";

import { checkpointGcDatabase, runCheckpointGc } from "./checkpoint-gc.ts";

function logger() {
  const lines: Array<{ fields?: unknown; message: string }> = [];
  return Object.assign(
    createLogger({
      sinks: [
        {
          write({ fields, message }) {
            lines.push({ fields, message });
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
  AWS_SECRET_ACCESS_KEY: "secret",
  S3_BUCKET: "claude-sessions",
};

test.each([
  [{ CHECKPOINT_OBJECT_STORE: "disabled" }, "CHECKPOINT_OBJECT_STORE=disabled"],
  [
    { ...s3, CHECKPOINT_OBJECT_PROTECTION: "unversioned" },
    "CHECKPOINT_OBJECT_PROTECTION=unversioned holds nothing and pins no versions",
  ],
])(
  "a deployment with nothing held exits 0 without touching a store: %p",
  async (environment, reason) => {
    const log = logger();
    let connected = false;

    const code = await runCheckpointGc({
      connect: async () => {
        connected = true;
        throw new Error("must not connect");
      },
      environment,
      logger: log,
    });

    expect(code).toBe(0);
    expect(connected).toBe(false);
    expect(log.lines).toEqual([
      { message: "Checkpoint GC skipped", fields: { reason } },
    ]);
  },
);

const locked = {
  ...s3,
  CHECKPOINT_OBJECT_PROTECTION: "locked",
  DATABASE_URL: "postgresql://unused.invalid/none",
};

/** One held object a failed fork's copy left: what a run that deletes takes. */
async function failedForkLeftover(dryRun: () => Promise<boolean>) {
  const objects = createMemoryCheckpointObjectStore({ versioned: true });
  const forkId = crypto.randomUUID();
  const key = `${sessionObjectPrefix(forkId)}checkpoints/0000000001/fork/left`;
  const put = await objects.putImmutable(key, new TextEncoder().encode("x"));
  if (put.outcome !== "created" || put.version === undefined) {
    throw new Error("the store wrote no version");
  }
  await objects.hold?.(key, put.version);
  const cleaned: string[] = [];
  return {
    cleaned,
    forkId,
    left: () => objects.listVersions(sessionObjectPrefix(forkId)),
    connect: async () => ({
      close: async () => {},
      collector: objects,
      dryRun,
      forks: {
        failedUncleaned: async () => (cleaned.length === 0 ? [forkId] : []),
        markCleaned: async (id: string) => {
          cleaned.push(id);
        },
      },
      objects,
      // No session to collect: only the list is read.
      store: {
        listSessionIds: async () => [],
      } as unknown as CheckpointCollectorDependencies["store"],
    }),
  };
}

const completed = (dryRun: boolean, purged: number) => ({
  message: "Checkpoint GC completed",
  fields: {
    dry_run: dryRun,
    failed: 0,
    failed_fork_objects: purged,
    failed_forks: 1,
    purged: 0,
    sessions: 0,
    settled: 0,
    uploads: 0,
  },
});

test("a pass deletes what a failed fork's copy left, the held versions too, and counts it", async () => {
  const log = logger();
  const fork = await failedForkLeftover(async () => false);

  const code = await runCheckpointGc({
    connect: fork.connect,
    environment: locked,
    logger: log,
  });

  expect(code).toBe(0);
  expect(fork.cleaned).toEqual([fork.forkId]);
  expect(await fork.left()).toEqual([]);
  expect(log.lines).toEqual([completed(false, 1)]);
});

test("the console's dry run, read at the run's start, deletes nothing without --dry-run", async () => {
  const log = logger();
  const fork = await failedForkLeftover(async () => true);

  expect(
    await runCheckpointGc({
      connect: fork.connect,
      environment: locked,
      logger: log,
    }),
  ).toBe(0);
  expect(await fork.left()).toHaveLength(1);
  expect(log.lines).toEqual([completed(true, 1)]);
});

test("--dry-run beats a console that says delete, and does not need to read it", async () => {
  const log = logger();
  let read = 0;
  const fork = await failedForkLeftover(async () => {
    read++;
    return false;
  });

  expect(
    await runCheckpointGc({
      argv: ["--dry-run"],
      connect: fork.connect,
      environment: locked,
      logger: log,
    }),
  ).toBe(0);
  expect(read).toBe(0);
  expect(await fork.left()).toHaveLength(1);
  expect(log.lines).toEqual([completed(true, 1)]);
});

test("a blocked setting deletes nothing and exits 1", async () => {
  const log = logger();
  const fork = await failedForkLeftover(async () => {
    throw new InstallationConfigUnavailableError("checkpoint_gc_dry_run");
  });

  expect(
    await runCheckpointGc({
      connect: fork.connect,
      environment: locked,
      logger: log,
    }),
  ).toBe(1);
  expect(fork.cleaned).toEqual([]);
  expect(await fork.left()).toHaveLength(1);
  expect(log.lines).toEqual([
    {
      message: "Checkpoint GC refused: its setting cannot be read",
      fields: {
        error: new InstallationConfigUnavailableError("checkpoint_gc_dry_run")
          .message,
        setting: "checkpoint_gc_dry_run",
      },
    },
  ]);
});

test("a run reads its dry run from the console's checkpoint_gc_dry_run row, and a refused one blocks it", async () => {
  const client = await migratedPGlite();
  try {
    const db = drizzle(client, { schema: tables }) as unknown as Database;
    const saved = createPostgresInstallationConfigStore(db);
    // The archive's switch says the opposite, so reading it would show.
    await saved.importValue("session_archive_dry_run", false);
    await saved.importValue("checkpoint_gc_dry_run", true);
    expect(await checkpointGcDatabase(db, logger()).dryRun()).toBe(true);

    await client.query("DELETE FROM installation_config");
    await saved.importValue("checkpoint_gc_dry_run", {
      refused_env: "CHECKPOINT_GC_DRY_RUN",
    });
    await expect(checkpointGcDatabase(db, logger()).dryRun()).rejects.toThrow(
      new InstallationConfigUnavailableError("checkpoint_gc_dry_run"),
    );
  } finally {
    await client.close();
  }
});

test("a pass keeps a file an agent handed over, and lets an upload go that no message took in a day", async () => {
  const client = await migratedPGlite();
  try {
    const db = drizzle(client, { schema: tables }) as unknown as Database;
    const me = await newWorkspaceAdmin(db);
    const sessionId = await queuedSession(db, {
      principal: me,
      agentReleaseId: await fixtureRelease(db, me.ownerId),
    });
    const objects = createMemoryCheckpointObjectStore({ versioned: true });
    const put = async (key: string) => {
      const done = await objects.putImmutable(
        key,
        new TextEncoder().encode(key),
      );
      if (done.outcome !== "created") throw new Error(done.outcome);
      return done.version;
    };
    // Of an attempt that is over, so its directory is collected.
    const over = `${sessionObjectPrefix(sessionId)}checkpoints/0000000001/att-over/`;
    const handed = `${over}handed.csv`;
    const version = await put(handed);
    await put(`${over}left`);
    await client.exec("SET session_replication_role = replica");
    await client.query(
      `INSERT INTO attempts (id, session_id, execution_id, lease_epoch,
         execution_generation, auth_revision, state, lease_expires_at)
       VALUES ('att-over', $1, 'exec-over', 0, 1, 0, 'released', now())`,
      [sessionId],
    );
    await client.query(
      `INSERT INTO session_sent_files (id, session_id, turn_sequence,
         attempt_id, position, path, object_key, object_version, sha256, bytes)
       VALUES (gen_random_uuid(), $1, 1, 'att-over', 0, 'out/handed.csv', $2,
         $3, repeat('a', 64), 1)`,
      [sessionId, handed, version],
    );
    await client.exec("SET session_replication_role = origin");
    const files = schema.createPostgresMessageFiles(db);
    const upload = async (name: string) => {
      const id = randomUUID().replaceAll("-", "");
      await files.add({
        id,
        workspaceId: me.ownerId,
        userId: idOf(me),
        name,
        bytes: 1,
        sha256: "a".repeat(64),
      });
      const key = `uploads/${me.ownerId}/${id}`;
      await put(key);
      return key;
    };
    const young = await upload("young");
    await upload("old");
    await client.query(
      `UPDATE message_files SET created_at = now() - interval '25 hours'
       WHERE name = 'old'`,
    );

    const log = logger();
    const code = await runCheckpointGc({
      connect: async () => ({
        ...checkpointGcDatabase(db, log),
        collector: objects,
        objects,
        dryRun: async () => false,
        close: async () => {},
      }),
      environment: locked,
      logger: log,
    });

    expect(code).toBe(0);
    expect(log.lines.at(-1)?.fields).toMatchObject({ purged: 1, uploads: 1 });
    expect(objects.keys().sort()).toEqual([handed, young].sort());
  } finally {
    await client.close();
  }
});

test("refuses an argument other than --dry-run before connecting", async () => {
  await expect(
    runCheckpointGc({
      argv: ["--dry-run=false"],
      connect: async () => {
        throw new Error("must not connect");
      },
      environment: locked,
      logger: logger(),
    }),
  ).rejects.toThrow("Usage: checkpoint-gc.ts [--dry-run]");
});
