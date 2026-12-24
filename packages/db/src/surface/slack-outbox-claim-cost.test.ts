import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// A claim with very many rows waiting, as after Slack was out of reach: what
// PostgreSQL guesses it costs, against the cost it starts compiling a
// statement at, and that it takes the first rows that may go, in order.

const JIT_ABOVE_COST = 100_000;
const WAITING = 20_000;

let client: PGlite;
let db: Database;
let world: RoutineWorld;
const seen: { query: string; params: unknown[] }[] = [];

/** Whether the row `n` seeded below may be sent now. */
const mayGo = (n: number) =>
  n % 13 !== 0 && n % 11 !== 0 && n % 7 !== 0 && n % 5 !== 0;

beforeAll(async () => {
  client = await migratedPGlite();
  // PGlite starts with it off, which PostgreSQL does not.
  await client.exec("SET enable_seqscan = on");
  db = drizzle(client, {
    schema,
    logger: {
      logQuery: (query, params) => void seen.push({ query, params }),
    },
  }) as unknown as Database;
  world = await routineWorld(db);
  // Rows the statement reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  // Of every 13 one is sent, of every 11 one is another's claim, of every 7
  // one is of a channel Slack holds back, and of every 5 one goes later. A
  // claim of every 17 has lapsed.
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id,
       kind, channel_id, thread_ts, body, dedupe_key, status, slack_ts, claim_token,
       lease_expires_at, next_attempt_at)
     SELECT gen_random_uuid(), $1::uuid, $2::uuid, gen_random_uuid(), $3::uuid, 'reply',
       CASE WHEN n % 7 = 0 THEN 'C0BUSY' ELSE 'C0' || n % 50 END, n || '.000001',
       '{"text":"a"}', 'reply:' || n, CASE WHEN n % 13 = 0 THEN 'sent' ELSE 'pending' END,
       CASE WHEN n % 13 = 0 THEN n || '.000002' END,
       CASE WHEN n % 13 <> 0 AND (n % 11 = 0 OR n % 17 = 0) THEN gen_random_uuid() END,
       CASE WHEN n % 13 <> 0 AND n % 11 = 0 THEN now() + interval '1 hour'
         WHEN n % 13 <> 0 AND n % 17 = 0 THEN now() - interval '1 second' END,
       CASE WHEN n % 5 = 0 THEN now() + interval '1 hour'
         WHEN n % 3 = 0 THEN now() - interval '1 second' END
     FROM generate_series(1, $4::int) n ORDER BY n`,
    [world.workspaceId, world.agentId, world.installationId, WAITING],
  );
  await client.query(
    `INSERT INTO slack_outbox_rate_blocks (installation_id, scope, blocked_until)
     VALUES ($1, 'channel:C0BUSY', now() + interval '1 hour')`,
    [world.installationId],
  );
}, 180_000);

afterAll(() => client.close());

class Undo extends Error {}

/** The keys a claim of `limit` takes; put back after. */
async function claimed(limit: number) {
  let keys: string[] = [];
  await db
    .transaction(async (tx) => {
      const rows = await createPostgresSlackOutboxStore(
        tx as unknown as Database,
      ).claim({ limit, leaseMs: 30_000 });
      keys = rows.map(({ dedupeKey }) => dedupeKey);
      throw new Undo();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Undo)) throw error;
    });
  return keys;
}

describe(`${WAITING} rows waiting`, () => {
  test("a claim takes the first that may go, in order, and no other", async () => {
    const may = Array.from({ length: WAITING }, (_, index) => index + 1)
      .filter(mayGo)
      .map((n) => `reply:${n}`);
    for (const limit of [1, 20, WAITING]) {
      expect(await claimed(limit)).toEqual(may.slice(0, limit));
    }
  }, 60_000);

  for (const analyzed of [false, true]) {
    test(`every statement of a claim stays under the cost of compiling it, ${analyzed ? "tables analyzed" : "tables never analyzed"}`, async () => {
      if (analyzed) await client.exec("ANALYZE");
      seen.length = 0;
      expect(await claimed(20)).toHaveLength(20);
      const sent = seen
        .splice(0)
        .filter(({ query }) => /^\s*(WITH|SELECT|UPDATE)/i.test(query));
      expect(sent.length).toBeGreaterThan(1);
      for (const { query, params } of sent) {
        const { rows } = await client.query<Record<string, string>>(
          `EXPLAIN ${query}`,
          params,
        );
        const cost = Number(
          /\.\.([\d.]+) rows=/.exec(rows[0]?.["QUERY PLAN"] ?? "")?.[1],
        );
        expect(cost).toBeLessThan(JIT_ABOVE_COST);
      }
    }, 60_000);
  }
});
