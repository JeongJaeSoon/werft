import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as schema from "@werft-ai/db";
import {
  createPostgresInstallationConfigStore,
  type Database,
  movedCallsUnread,
} from "@werft-ai/db";
import { API_LISTENER } from "@werft-ai/db/pool";
import * as tables from "@werft-ai/db/schema";
import { createLogger } from "@werft-ai/observability";
import {
  createLocalstackBucket,
  type LocalstackBucket,
  localstackEnabled,
} from "@werft-ai/testkit/localstack";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, type Pool } from "pg";
import { createApiPool } from "../api/pool.ts";
import { PostgresSessionNotifier } from "../api/session-notifier.ts";
import { runSessionArchive } from "./session-archive.ts";

// The job as it is run, over a real database whose connections it looks at
// and a bucket with Object Lock, beside an api's own connections.

const integration =
  testDatabaseUrl() && localstackEnabled() ? describe : describe.skip;
const quiet = createLogger({ sinks: [{ write() {} }] });
const DAY_MS = 86_400_000;

integration("moving old model calls on PostgreSQL", () => {
  let database: TempDatabase;
  let bucket: LocalstackBucket;
  let pool: Pool;
  let db: Database;
  const opened: Array<() => Promise<unknown>> = [];

  beforeEach(async () => {
    [database, bucket] = await Promise.all([
      createTempDatabase({ prefix: "session_archive" }),
      createLocalstackBucket({ objectLock: true, prefix: "session-archive" }),
    ]);
    pool = createApiPool(database.url, quiet);
    db = drizzle(pool, { schema: tables }) as unknown as Database;
    await schema.markDeletionsReplayed(db, await schema.servedBy(db));
    const config = createPostgresInstallationConfigStore(db);
    await config.importValue("session_archive_after_days", 30);
    await config.importValue("session_archive_dry_run", false);
    const workspaceId = randomUUID();
    await db
      .insert(schema.workspaces)
      .values({ id: workspaceId, slug: "calls", name: "Calls" });
    const endedAt = new Date(Date.now() - 40 * DAY_MS);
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
  });

  afterEach(async () => {
    for (const close of opened.splice(0).reverse()) await close();
    await pool.end();
    await Promise.all([database.drop(), bucket.destroy()]);
  });

  /** One run of the job: why it stopped, if it did, and what it left. */
  async function run(databaseUrl = database.url) {
    const lines: Array<{ message: string; fields?: unknown }> = [];
    const code = await runSessionArchive({
      environment: {
        AWS_ACCESS_KEY_ID: bucket.env.accessKeyId,
        AWS_ENDPOINT_URL: bucket.env.endpoint,
        AWS_REGION: bucket.env.region,
        AWS_SECRET_ACCESS_KEY: bucket.env.secretAccessKey,
        CHECKPOINT_OBJECT_PROTECTION: "locked",
        DATABASE_URL: databaseUrl,
        S3_BUCKET: bucket.bucket,
      },
      logger: createLogger({
        sinks: [{ write: (line) => void lines.push(line) }],
      }),
    });
    const stopped = lines.find(({ message }) => message.includes("stopped"));
    return {
      code,
      reason: (stopped?.fields as { reason: string } | undefined)?.reason,
      left: await db.$count(schema.modelCalls),
      parts: await db.$count(schema.modelCallArchives),
    };
  }

  async function api() {
    const notifier = new PostgresSessionNotifier(database.url, quiet);
    await notifier.start();
    opened.push(() => notifier.close());
    await until(async () => (await names()).includes(READS));
  }

  /** A connection as a server or a person opens it; ends it and waits. */
  async function connection(name: string) {
    const client = new Client({
      connectionString: database.url,
      application_name: name,
    });
    await client.connect();
    let open = true;
    const end = async () => {
      if (!open) return;
      open = false;
      await client.end();
      await until(async () => !(await names()).includes(name));
    };
    opened.push(end);
    return { client, end };
  }

  const READS = `${API_LISTENER}+moved-calls`;
  const names = async () =>
    (
      await pool.query<{ name: string }>(
        "SELECT application_name AS name FROM pg_stat_activity WHERE datname = current_database()",
      )
    ).rows.map(({ name }) => name);

  async function until(done: () => Promise<boolean>) {
    for (let tries = 0; tries < 200; tries += 1) {
      if (await done()) return;
      await Bun.sleep(25);
    }
    throw new Error(`still connected: ${(await names()).join(", ")}`);
  }

  const KEPT = { code: 0, left: 1, parts: 0 };

  test("moves them once an api that reads them is up and no older server is", async () => {
    expect(await run()).toEqual({
      ...KEPT,
      reason:
        "no api that reads moved model calls is connected to the database",
    });

    await api();
    const older = await connection(API_LISTENER);
    const kept = await run();
    expect(kept).toMatchObject(KEPT);
    expect(kept.reason).toEndWith(`: ${API_LISTENER}`);
    await older.end();

    expect(await run()).toEqual({
      code: 0,
      left: 0,
      parts: 1,
      reason: undefined,
    });
  }, 60_000);

  test("an api whose notices do not arrive, as through a pooler, is not taken for one that reads them", async () => {
    const notifier = new PostgresSessionNotifier(database.url, quiet, {
      tell: async () => {},
    });
    await notifier.start();
    opened.push(() => notifier.close());
    expect(await names()).toContain(API_LISTENER);
    const kept = await run();
    expect(kept).toMatchObject(KEPT);
    expect(kept.reason).toStartWith("no api that reads");
  }, 60_000);

  test("a DATABASE_URL with a name of its own is still known by its ending", async () => {
    await api();
    const named = new URL(database.url);
    named.searchParams.set("application_name", "acme");
    expect(await run(named.href)).toMatchObject({ left: 0, parts: 1 });
  }, 60_000);

  test("an older server is seen by a database user that may not read others' activity", async () => {
    await api();
    await connection("werft:reconciler");
    const { client } = await connection("job+moved-calls");
    const role = `job_${randomUUID().replaceAll("-", "_")}`;
    await client.query(`CREATE ROLE ${role}`);
    try {
      await client.query(`SET SESSION AUTHORIZATION ${role}`);
      expect(
        await movedCallsUnread(
          drizzle(client, { schema: tables }) as unknown as Database,
        ),
      ).toEndWith(": werft:reconciler");
    } finally {
      await client.query("RESET SESSION AUTHORIZATION");
      await client.query(`DROP ROLE ${role}`);
    }
  }, 60_000);
});
