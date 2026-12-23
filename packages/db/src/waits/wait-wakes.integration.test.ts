import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { WaitId } from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresInboundEventStore } from "../inbound/index.ts";
import { createPostgresWaitReadStore, runWaitWakes } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  armedWait,
  checksSeen,
  turnsOf,
  type WaitWorld,
  waitSession,
  waitWorld,
} from "../testing/waits.ts";

/**
 * Servers side by side on separate connections, which PGlite, one statement
 * at a time, cannot show: each wait is read by one and woken once.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;
const SERVERS = 4;

integration("waits read and woken by several servers on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "wait_wakes_it" });
    // A deadlock or a wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=10000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  const atOnce = <T>(run: () => Promise<T>) =>
    Promise.all(Array.from({ length: SERVERS }, run));

  test("one server reads each due wait, and passes at once queue one turn for it", async () => {
    const world = await waitWorld(db);
    const armed: { id: WaitId; at: WaitWorld }[] = [];
    for (let n = 0; n < 5; n += 1) {
      const at = { ...world, sessionId: await waitSession(db, world) };
      armed.push({ id: await armedWait(db, at), at });
    }
    const store = createPostgresWaitReadStore(db);
    const claims = (
      await atOnce(() => store.claimDue({ limit: 10, leaseMs: 120_000 }))
    ).flat();
    expect(claims.map((wait) => wait.id).sort()).toEqual(
      armed.map(({ id }) => id).sort(),
    );
    // Each answer comes twice, as from a server that lost its lease.
    await Promise.all(
      claims.flatMap((wait) => {
        const seen = checksSeen(["lint"]);
        return [store.record(wait, seen), store.record(wait, seen)];
      }),
    );

    const errors: unknown[] = [];
    const passes = await atOnce(() =>
      runWaitWakes(db, (_, error) => errors.push(error)),
    );
    expect(errors).toEqual([]);
    expect(passes.reduce((sum, { woken }) => sum + woken, 0)).toBe(5);
    for (const { id, at } of armed) {
      expect(await turnsOf(db, at.sessionId)).toHaveLength(2);
      const events = await createPostgresInboundEventStore(db).listOfWaits(
        world.workspaceId,
        [id],
        10,
      );
      expect(events.map(({ state }) => state)).toEqual(["delivered"]);
    }
  }, 60_000);
});
