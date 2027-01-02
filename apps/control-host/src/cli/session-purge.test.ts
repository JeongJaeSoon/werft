import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { createPostgresInstallationConfigStore } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { hidingWorld } from "@werft-ai/db/testing/hiding";
import { createLogger } from "@werft-ai/observability";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { bucketServer } from "../testing/bucket-server.ts";
import { runSessionPurge } from "./session-purge.ts";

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

const records = bucketServer();
const bucket = records.environment;
const DATABASE_URL = "postgres://unused";
const locked = {
  ...bucket,
  CHECKPOINT_OBJECT_PROTECTION: "locked",
  DATABASE_URL,
};

let client: PGlite;
/** Its owners hear of every session. */
let workspaceId: string;
beforeAll(async () => {
  client = await migratedPGlite();
  ({ workspaceId } = await hidingWorld(drizzle(client, { schema })));
});
afterAll(async () => {
  await records.stop();
  await client.close();
});
beforeEach(async () => {
  records.keys.length = 0;
  records.state.failing = null;
  await client.exec(
    "DELETE FROM receipts; DELETE FROM session_cleanups; DELETE FROM events; DELETE FROM sessions; DELETE FROM installation_config",
  );
  await saved(30);
});

/** The cleanup's period as an owner saved it, over what was saved before. */
const saved = async (value: unknown) => {
  await client.exec("DELETE FROM installation_config");
  await createPostgresInstallationConfigStore(
    drizzle(client, { schema }),
  ).importValue("session_cleanup_after_days", value);
};

const rows = async <T>(query: string, params: unknown[] = []) =>
  (await client.query<T>(query, params)).rows;

/** A closed session, deleted as long unused, whose restore days ran out. */
async function dueSession(): Promise<string> {
  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO sessions (id, workspace_id, owner_id, repo_url, branch, status, admission_state, title)
     VALUES ($1, $2, 'owner-purge', 'https://example.invalid/r.git', 'main',
       'stopped', 'closed', 'a title a person wrote')`,
    [id, workspaceId],
  );
  await client.query(
    `INSERT INTO events (session_id, type, payload)
     VALUES ($1, 'status', '{"phase": "done"}')`,
    [id],
  );
  await client.query(
    `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
       last_used_at, notified_at, slack_notice, deleted_at, purge_after)
     VALUES ($1, 'deleted', gen_random_uuid(), 30, now() - interval '45 days',
       now() - interval '15 days', 'sent', now() - interval '8 days',
       now() - interval '1 day')`,
    [id],
  );
  return id;
}

const stateOf = async (sessionId: string) => ({
  cleanup: (
    await rows<{ state: string }>(
      "SELECT state FROM session_cleanups WHERE session_id = $1",
      [sessionId],
    )
  )[0]?.state,
  events: (
    await rows("SELECT 1 FROM events WHERE session_id = $1", [sessionId])
  ).length,
  title: (
    await rows<{ title: string | null }>(
      "SELECT title FROM sessions WHERE id = $1",
      [sessionId],
    )
  )[0]?.title,
  receipts: (
    await rows<{ result: Record<string, unknown> }>(
      `SELECT result FROM receipts WHERE operation = 'purge_inactive_session'
         AND target_ref ->> 'session_id' = $1`,
      [sessionId],
    )
  ).map(({ result }) => ({
    objects: result.objects,
    archive_objects: result.archive_objects,
    objects_left: result.objects_left,
  })),
});

/** The stores a run is handed; `objects` answers as the real one would. */
function stores(
  purgeSession: (
    sessionId: string,
  ) => Promise<{ archiveObjects: number; objects: number } | null>,
) {
  const calls: string[] = [];
  return {
    calls,
    connect: async () => ({
      db: drizzle(client, { schema }),
      objects: {
        async purgeSession(sessionId: string) {
          calls.push(`objects ${sessionId}`);
          return purgeSession(sessionId);
        },
        purgeUploads: async () => 0,
      },
      close: async () => {
        calls.push("close");
      },
    }),
  };
}

const NOTHING = {
  purged_count: 0,
  taken_over_count: 0,
  waiting_count: 0,
  failed_count: 0,
  events: 0,
  turns: 0,
  checkpoints: 0,
  other_rows: 0,
  objects: 0,
  archive_objects: 0,
  objects_not_counted_count: 0,
  uploads: 0,
  conversations_deleted_count: 0,
  conversations_waiting_count: 0,
  conversations_failed_count: 0,
};

test("with no session due it exits 0, and its one line counts nothing", async () => {
  const log = logger();
  const { calls, connect } = stores(async () => {
    throw new Error("no session to ask about");
  });

  // Keyless, as a deployment that signs with its role: no key is needed to
  // read the settings.
  const {
    AWS_ACCESS_KEY_ID: _id,
    AWS_SECRET_ACCESS_KEY: _secret,
    ...environment
  } = locked;
  expect(await runSessionPurge({ connect, environment, logger: log })).toBe(0);

  expect(calls).toEqual(["close"]);
  expect(log.lines).toEqual([
    { message: "Session purge completed", fields: NOTHING },
  ]);
});

test("a due session loses its objects and rows and keeps one receipt, and no line names it", async () => {
  const sessionId = await dueSession();
  const log = logger();
  const { calls, connect } = stores(async () => ({
    archiveObjects: 1,
    objects: 4,
  }));

  expect(
    await runSessionPurge({ connect, environment: locked, logger: log }),
  ).toBe(0);

  expect(calls).toEqual([`objects ${sessionId}`, "close"]);
  expect(await stateOf(sessionId)).toEqual({
    cleanup: "purged",
    events: 0,
    title: null,
    receipts: [{ objects: 4, archive_objects: 1, objects_left: 0 }],
  });
  expect(log.lines).toEqual([
    {
      message: "Session purge completed",
      fields: {
        ...NOTHING,
        purged_count: 1,
        events: 1,
        objects: 4,
        archive_objects: 1,
      },
    },
  ]);
  expect(JSON.stringify(log.lines)).not.toContain(sessionId);
});

test("a run that cannot read the cleanup's setting touches no object or row, writes no receipt, exits 1, and its line names only the key", async () => {
  const sessionId = await dueSession();
  await saved({ refused_env: "X" });
  const log = logger();
  const { calls, connect } = stores(async () => {
    throw new Error("must not be asked");
  });

  expect(
    await runSessionPurge({ connect, environment: locked, logger: log }),
  ).toBe(1);

  expect(calls).toEqual(["close"]);
  expect(await stateOf(sessionId)).toEqual({
    cleanup: "deleted",
    events: 1,
    title: "a title a person wrote",
    receipts: [],
  });
  expect(log.lines).toEqual([
    {
      message: "Session purge refused: its setting cannot be read",
      fields: {
        error:
          "session_cleanup_after_days has no value this release accepts; save it in Workspace settings > Runtime > Session rules",
        setting: "session_cleanup_after_days",
      },
    },
  ]);
  expect(JSON.stringify(log.lines)).not.toContain(sessionId);
});

test("the next run that can read the setting purges the same session, a run late and nothing lost", async () => {
  const sessionId = await dueSession();
  await saved({ refused_env: "X" });
  const { connect } = stores(async () => ({ archiveObjects: 0, objects: 2 }));
  expect(
    await runSessionPurge({ connect, environment: locked, logger: logger() }),
  ).toBe(1);

  await saved(30);
  expect(
    await runSessionPurge({ connect, environment: locked, logger: logger() }),
  ).toBe(0);
  expect(await stateOf(sessionId)).toEqual({
    cleanup: "purged",
    events: 0,
    title: null,
    receipts: [{ objects: 2, archive_objects: 0, objects_left: 0 }],
  });
});

test.each([0, 90])(
  "with the period now %d days, one it would not delete is let go and keeps its objects, and a purge that began goes on",
  async (days) => {
    const kept = await dueSession();
    const begun = await dueSession();
    await client.query(
      `UPDATE session_cleanups SET state = 'purging',
         purge_claimed_at = now() - interval '1 day' WHERE session_id = $1`,
      [begun],
    );
    await saved(days);
    const { calls, connect } = stores(async () => ({
      archiveObjects: 0,
      objects: 2,
    }));
    expect(
      await runSessionPurge({ connect, environment: locked, logger: logger() }),
    ).toBe(0);
    expect(calls).toEqual([`objects ${begun}`, "close"]);
    expect(await stateOf(kept)).toMatchObject({
      cleanup: "restored",
      title: "a title a person wrote",
    });
    expect((await stateOf(begun)).cleanup).toBe("purged");
  },
);

test.each([
  [{ CHECKPOINT_OBJECT_STORE: "disabled" }, "CHECKPOINT_OBJECT_STORE=disabled"],
  [
    { ...bucket, CHECKPOINT_OBJECT_PROTECTION: "unversioned" },
    "CHECKPOINT_OBJECT_PROTECTION=unversioned names no versions to delete",
  ],
])(
  "a deployment that holds no versions purges the rows and never asks its store: %p",
  async (storage, reason) => {
    const sessionId = await dueSession();
    const log = logger();
    const { calls, connect } = stores(async () => {
      throw new Error("must not be asked");
    });

    expect(
      await runSessionPurge({
        connect,
        environment: { ...storage, DATABASE_URL },
        logger: log,
      }),
    ).toBe(0);

    expect(calls).toEqual(["close"]);
    expect(await stateOf(sessionId)).toEqual({
      cleanup: "purged",
      events: 0,
      title: null,
      receipts: [
        { objects: 0, archive_objects: 0, objects_left: "not_counted" },
      ],
    });
    expect(log.lines).toEqual([
      {
        message: "Session purge leaves objects where they are",
        fields: { reason },
      },
      {
        message: "Session purge completed",
        fields: {
          ...NOTHING,
          purged_count: 1,
          events: 1,
          objects_not_counted_count: 1,
        },
      },
    ]);
  },
);

test.each(["locked", "unversioned"])(
  "a purge is recorded in the bucket the API writes to: %s",
  async (protection) => {
    const sessionId = await dueSession();
    const { connect } = stores(async () => ({ archiveObjects: 0, objects: 0 }));
    const environment = {
      ...locked,
      CHECKPOINT_OBJECT_PROTECTION: protection,
    };
    expect(
      await runSessionPurge({ connect, environment, logger: logger() }),
    ).toBe(0);
    expect(records.keys).toEqual([`deletions/session/${sessionId}.json`]);
  },
);

test("while the bucket takes no record nothing of a session is deleted, the run says the rest waits, and exits 1", async () => {
  const due = [await dueSession(), await dueSession()];
  records.state.failing = 403;
  const log = logger();
  const { calls, connect } = stores(async () => {
    throw new Error("must not be asked");
  });

  expect(
    await runSessionPurge({ connect, environment: locked, logger: log }),
  ).toBe(1);

  expect(calls).toEqual(["close"]);
  const states = [await stateOf(due[0] ?? ""), await stateOf(due[1] ?? "")];
  // The one it stopped at has begun, and is shown to nobody again.
  expect(states.map(({ cleanup }) => cleanup).sort()).toEqual([
    "deleted",
    "purging",
  ]);
  for (const state of states) {
    expect(state).toMatchObject({
      events: 1,
      title: "a title a person wrote",
      receipts: [],
    });
  }
  expect(log.lines.map(({ message }) => message)).toEqual([
    "The object store refused a deletion record",
    "Session purge stopped until its next run: a deletion record could not be written, so what is left stays past its day",
    "Session purge completed",
  ]);
});

test("a session whose objects could not be deleted keeps every row, and the run exits 1", async () => {
  const sessionId = await dueSession();
  const log = logger();
  const { connect } = stores(async () => {
    throw new Error("AccessDenied");
  });

  expect(
    await runSessionPurge({ connect, environment: locked, logger: log }),
  ).toBe(1);

  expect(await stateOf(sessionId)).toEqual({
    cleanup: "purging",
    events: 1,
    title: "a title a person wrote",
    receipts: [],
  });
  expect(log.lines).toEqual([
    {
      message: "Session purge failed",
      fields: { error: "Error: AccessDenied" },
    },
    {
      message: "Session purge completed",
      fields: { ...NOTHING, failed_count: 1 },
    },
  ]);
});

test("without a database address it refuses before it connects", async () => {
  const { calls, connect } = stores(async () => null);

  await expect(
    runSessionPurge({
      connect,
      environment: { ...bucket, CHECKPOINT_OBJECT_PROTECTION: "locked" },
      logger: logger(),
    }),
  ).rejects.toThrow("DATABASE_URL is required");

  expect(calls).toEqual([]);
});

test("a storage setting it cannot read refuses the run rather than leaving objects behind", async () => {
  const { calls, connect } = stores(async () => null);

  await expect(
    runSessionPurge({
      connect,
      environment: { ...locked, CHECKPOINT_OBJECT_PROTECTION: "sometimes" },
      logger: logger(),
    }),
  ).rejects.toThrow("CHECKPOINT_OBJECT_PROTECTION must be");

  expect(calls).toEqual([]);
});
