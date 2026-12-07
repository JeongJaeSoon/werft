import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as schema from "@werft-ai/db";
import { sessions } from "@werft-ai/db";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const integration = testDatabaseUrl() ? describe : describe.skip;

// The child reconciler sweeps every row in the database it is pointed at and
// the test asserts on the whole sweep (`purged_count`). Pointed at the shared
// QUEUE_DATABASE_URL, that sweep also picks up rows left by an interrupted run
// or seeded by another checkout running this suite at the same time. A
// database of its own is the only state these assertions can speak for.
integration("reconciler process on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  // Open, on no worker, and holding a variable value copied 31 days ago.
  const staleEnvSessionId = crypto.randomUUID();

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "reconciler_it" });
    pool = new Pool({ connectionString: database.url });
    db = drizzle(pool, { schema });
    await db.insert(sessions).values({
      id: staleEnvSessionId,
      ownerId: "reconciler-owner",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${staleEnvSessionId}`,
      envStart: {
        entries: [
          {
            name: "STALE_ONE",
            scope: "agent",
            kind: "plain",
            version: 1,
            value: "stale-value",
          },
        ],
        skipped: [],
        captured_at: new Date(
          Date.now() - 31 * 24 * 60 * 60 * 1000,
        ).toISOString(),
      },
    });
  }, 60_000);

  afterAll(async () => {
    try {
      await pool.end();
    } finally {
      await database.drop();
    }
  }, 60_000);

  async function runChild(extra: Record<string, string>) {
    // HEARTBEAT_TTL_SEC comes only from `extra`: whatever the shell running
    // the suite holds must not decide which case this is.
    const { HEARTBEAT_TTL_SEC: _inherited, ...inherited } = process.env;
    const child = Bun.spawn(
      [
        process.execPath,
        "run",
        `${import.meta.dir}/../main.ts`,
        "reconciler",
        "--once",
      ],
      {
        env: {
          ...inherited,
          DATABASE_URL: database.url,
          RECONCILER_BATCH_SIZE: "10",
          RECONCILER_DRY_RUN: "false",
          ...extra,
        },
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    const exitCode = await Promise.race([
      child.exited,
      Bun.sleep(5_000).then(() => {
        child.kill();
        throw new Error("Reconciler process did not exit");
      }),
    ]);
    return {
      exitCode,
      stdout: await new Response(child.stdout).text(),
      stderr: await new Response(child.stderr).text(),
    };
  }

  async function staleSnapshot() {
    const [stale] = await db
      .select({ snapshot: sessions.envStart })
      .from(sessions)
      .where(eq(sessions.id, staleEnvSessionId));
    return stale?.snapshot;
  }

  test("a HEARTBEAT_TTL_SEC of its own stops the process before it touches a row", async () => {
    const { exitCode, stderr } = await runChild({ HEARTBEAT_TTL_SEC: "1" });
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("HEARTBEAT_TTL_SEC is read by the API only");
    expect(JSON.stringify(await staleSnapshot())).toContain("stale-value");
  });

  test("runs the lease pass and the purges once, and exits zero", async () => {
    const { exitCode, stdout, stderr } = await runChild({});

    expect(exitCode, stderr).toBe(0);
    expect(stdout).toContain("Expired lease reconciliation completed");
    // The same pass drops the value an open session kept past retention and
    // leaves the name.
    expect(stdout).toContain("Expired session variable values purged");
    expect(stdout).toContain("Failed Slack inbound payloads purged");
    expect(stdout).toContain('"purged_count":1');
    const snapshot = await staleSnapshot();
    expect(snapshot).toMatchObject({ entries: [{ name: "STALE_ONE" }] });
    expect(JSON.stringify(snapshot)).not.toContain("stale-value");
  });
});
