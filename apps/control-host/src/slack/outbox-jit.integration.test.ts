import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createRowDelivery,
  createSlackBotApi,
  drainSlackOutbox,
} from "@werft-ai/chat-slack";
import * as schema from "@werft-ai/db";
import {
  createPostgresSlackOutboxStore,
  type Database,
  slackOutbox,
} from "@werft-ai/db";
import { manyThreads } from "@werft-ai/db/testing/many-threads";
import { createLogger } from "@werft-ai/observability";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, count, eq, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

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
  const compiled = () => plans.filter((plan) => /^\s*JIT:/m.test(plan));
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
    db = drizzle(pool, {
      schema,
      logger: {
        logQuery: (query, params) => void asked.push({ query, params }),
      },
    }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    slack.stop();
    await pool.end();
    await database.drop();
  }, 60_000);

  test("compiles no statement, ends in time and sends the posts", async () => {
    // The pass's largest statement on a connection as it is would be compiled,
    // so that none was below says something.
    expect(await createPostgresSlackOutboxStore(db).closeUnaddressed()).toEqual(
      [],
    );
    const [largest] = asked.toSorted((a, b) => b.query.length - a.query.length);
    if (!largest) throw new Error("no statement");
    const { rows } = await pool.query<{ "QUERY PLAN": string }>(
      `EXPLAIN ${largest.query}`,
      largest.params,
    );
    expect(rows.map((row) => row["QUERY PLAN"]).join("\n")).toMatch(
      /^\s*JIT:/m,
    );
    plans.length = 0;

    const api = createSlackBotApi({ apiUrl: slack.url });
    const botToken = async () => token;
    const drain = await drainSlackOutbox({
      outbox: createPostgresSlackOutboxStore(db),
      slack: api,
      botToken,
      sharingOf: async () => null,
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
