import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createRowDelivery,
  createSlackBotApi,
  drainSlackOutbox,
} from "@werft-ai/chat-slack";
import {
  createPostgresSlackOutboxStore,
  type Database,
  slackOutbox,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { manyThreads } from "@werft-ai/db/testing/many-threads";
import { createLogger } from "@werft-ai/observability";
import { SecretKey } from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, count, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { slackOutboxSharing } from "../wiring/channel-reading.ts";

/**
 * A pass with dozens of posts waiting and fresh statistics, which PostgreSQL
 * guesses costly enough to compile: about ten seconds for one statement, past
 * its timeout, so that no post ever went. PGlite has no JIT to compile with.
 */

const WAITING = 40;
const integration = testDatabaseUrl() ? describe : describe.skip;

integration("an outbox pass over a backlog on PostgreSQL", () => {
  const slack = startFakeSlackApi({ teamId: "T1" });
  const token = randomUUID();
  /** The plan of every statement the pool ran, as `auto_explain` tells it. */
  const plans: string[] = [];
  const asked: { query: string; params: unknown[] }[] = [];
  const JIT = /^\s*JIT:/m;
  const compiled = () => plans.filter((plan) => JIT.test(plan));
  const logger = {
    logQuery: (query: string, params: unknown[]) =>
      void asked.push({ query, params }),
  };
  const largest = () => {
    const [first] = [...asked].sort((a, b) => b.query.length - a.query.length);
    if (!first) throw new Error("no statement");
    return first;
  };
  const planOf = (rows: { "QUERY PLAN": string }[]) =>
    rows.map((row) => row["QUERY PLAN"]).join("\n");
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "slack_outbox_jit" });
    const filling = new Pool({ connectionString: database.url, max: 1 });
    const { appId } = await manyThreads(
      drizzle(filling, { schema }) as unknown as Database,
      { copies: 400, sent: 1_700, waiting: WAITING },
    );
    await filling.end();
    slack.apps.set(appId, {
      appId,
      clientId: "1.1",
      clientSecret: randomUUID(),
      signingSecret: randomUUID(),
      manifest: {},
      botTokens: [token],
    });
    pool = new Pool({
      connectionString: database.url,
      max: 4,
      statement_timeout: 10_000,
      options: [
        "session_preload_libraries=auto_explain",
        "auto_explain.log_min_duration=0",
        "client_min_messages=log",
        "jit=on",
      ]
        .map((setting) => `-c ${setting}`)
        .join(" "),
    });
    pool.on("connect", (client) => {
      client.on("notice", ({ message }) => {
        if (message) plans.push(message);
      });
    });
    db = drizzle(pool, { schema, logger }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    slack.stop();
    await pool.end();
    await database.drop();
  }, 60_000);

  test("compiles nothing on a connection that ran the statement before and keeps its plan", async () => {
    const client = await pool.connect();
    try {
      const store = createPostgresSlackOutboxStore(
        drizzle(client, { schema, logger }) as unknown as Database,
      );
      for (let run = 0; run < 7; run += 1) {
        expect(await store.closeUnaddressed()).toEqual([]);
      }
      expect(plans.length).toBeGreaterThan(0);
      expect(compiled()).toEqual([]);

      // The store's statements are unnamed, so no plan of theirs stays. One
      // kept here was made with JIT on, and is marked to be compiled.
      const { query, params } = largest();
      const given = params.map((value) => {
        if (value === null) return "NULL";
        if (value instanceof Date) return `'${value.toISOString()}'`;
        if (typeof value === "object") throw new Error("no literal for it");
        return client.escapeLiteral(String(value));
      });
      const execute = `EXECUTE closing${given.length ? `(${given.join(", ")})` : ""}`;
      await client.query("SET plan_cache_mode = force_generic_plan");
      await client.query(`PREPARE closing AS ${query}`);
      const { rows } = await client.query<{ "QUERY PLAN": string }>(
        `EXPLAIN ${execute}`,
      );
      expect(planOf(rows)).toMatch(JIT);

      plans.length = 0;
      await client.query("BEGIN");
      await client.query("SET LOCAL jit = off");
      await client.query(execute);
      await client.query("COMMIT");
      const kept = await client.query<{ generic_plans: string }>(
        "SELECT generic_plans FROM pg_prepared_statements WHERE name = 'closing'",
      );
      expect(Number(kept.rows[0]?.generic_plans)).toBe(2);
      expect(plans.length).toBeGreaterThan(0);
      expect(compiled()).toEqual([]);
    } finally {
      client.release(true);
      plans.length = 0;
    }
  }, 60_000);

  test("compiles no statement, ends in time and sends the posts", async () => {
    // The pass's largest statement on a connection as it is would be compiled,
    // so that none was below says something.
    expect(await createPostgresSlackOutboxStore(db).closeUnaddressed()).toEqual(
      [],
    );
    const { rows } = await pool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN ${largest().query}`,
      largest().params,
    );
    expect(planOf(rows)).toMatch(JIT);
    plans.length = 0;

    const api = createSlackBotApi({ apiUrl: slack.url });
    const botToken = async () => token;
    const drain = await drainSlackOutbox({
      outbox: createPostgresSlackOutboxStore(db),
      slack: api,
      botToken,
      // As the role judges it: no one has said who shares the channel.
      sharingOf: slackOutboxSharing({
        db,
        secretKey: SecretKey.fromHex(randomBytes(32).toString("hex"), "test"),
        slack: api,
      }),
      logger: createLogger({ sinks: [] }),
      consoleOrigin: null,
      batchSize: 10,
      leaseMs: 30_000,
      deadline: Date.now() + 45_000,
      delivery: createRowDelivery({
        slack: api,
        botToken,
        consoleOrigin: null,
      }),
    });

    expect(plans.length).toBeGreaterThan(0);
    expect(compiled()).toEqual([]);
    expect(drain.sent).toBeGreaterThanOrEqual(WAITING);
    const [left] = await db
      .select({ n: count() })
      .from(slackOutbox)
      .where(
        and(
          like(slackOutbox.dedupeKey, "many:%"),
          eq(slackOutbox.status, "pending"),
        ),
      );
    expect(left?.n).toBe(0);
  }, 60_000);
});
