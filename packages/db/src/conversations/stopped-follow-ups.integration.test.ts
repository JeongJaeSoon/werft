import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { Caller, WorkerGateway } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import {
  AT_HOLD,
  HELD,
  RESTS,
  stoppedThreadOwner,
  stoppedThreads,
} from "../testing/stopped-threads.ts";

/**
 * Real PostgreSQL only: PGlite has a single connection, so it cannot show a
 * stop beside a reminder whose time comes at that moment. Whichever has the
 * session first, the reminder is held in the end and no turn of it goes on.
 */
const integration = testDatabaseUrl() ? describe : describe.skip;
const ROUNDS = 5;

integration.each([...RESTS])(
  "work a person %s as its reminder comes due, on PostgreSQL",
  (how) => {
    let database: TempDatabase;
    let pool: Pool;
    let db: Database;
    let owner: Caller;
    let gateway: WorkerGateway;

    beforeAll(async () => {
      database = await createTempDatabase({ prefix: "stopped_follow_ups" });
      pool = new Pool({ connectionString: database.url, max: 8 });
      db = drizzle(pool, { schema }) as unknown as Database;
    }, 120_000);

    afterAll(async () => {
      await pool?.end();
      await database?.drop();
    });

    beforeEach(async () => {
      ({ owner, gateway } = await stoppedThreadOwner(db));
    });

    const { inThread, sets, stateOf, toRest, wake } = stoppedThreads(() => ({
      db,
      gateway,
      owner,
    }));

    const stopping = async () => {
      const { worker, world } = await inThread();
      const followUp = await sets(world);
      return { followUp, stop: await toRest(worker, how) };
    };

    /** The turns the agent's own reminder began, by state. */
    const ownTurns = async () =>
      rowsOf<{ state: string }>(
        await db.execute(sql`
          SELECT state FROM conversation_turns
          WHERE workspace_id = ${owner.ownerId}::uuid
            AND requester_kind = 'agent'`),
      ).map(({ state }) => state);

    /** `first` in a transaction the other is seen to wait for, then `second`. */
    async function beside<First, Second>(
      first: (tx: Database) => Promise<First>,
      second: () => Promise<Second>,
    ): Promise<[First, Second]> {
      let settled = false;
      let after: Promise<Second> | undefined;
      const had = await db.transaction(async (tx) => {
        const done = await first(tx);
        after = second().finally(() => {
          settled = true;
        });
        after.catch(() => {});
        expect(await waitsOn(db, await backendPid(tx), () => settled)).toBe(
          true,
        );
        return done;
      });
      if (after === undefined) throw new Error("the second never began");
      return [had, await after];
    }

    test("the stop first: the wake waits for it and starts no turn", async () => {
      const { followUp, stop } = await stopping();
      const [, woke] = await beside(stop, () => wake(followUp));
      // The stop may have held it itself, and then the pass finds none.
      expect([HELD, { outcome: "gone" }]).toContainEqual(woke);
      expect(await ownTurns()).toEqual([]);
      expect(await stateOf(followUp)).toEqual(AT_HOLD);
    });

    test("the wake first: the stop waits for it and ends the turn it started", async () => {
      const { followUp, stop } = await stopping();
      const [woke] = await beside(
        (tx) => wake(followUp, {}, tx),
        () => stop(db),
      );
      expect(woke.outcome).toBe("issued");
      expect(await ownTurns()).toEqual(["no_decision"]);
      expect(await stateOf(followUp)).toEqual(AT_HOLD);
    });

    test("both at once: no turn is left at work, and the reminder is held", async () => {
      for (let round = 0; round < ROUNDS; round++) {
        ({ owner, gateway } = await stoppedThreadOwner(db));
        const { followUp, stop } = await stopping();
        await Promise.all([stop(db), wake(followUp)]);
        expect(await ownTurns()).not.toContain("running");
        await wake(followUp);
        expect(await stateOf(followUp)).toEqual(AT_HOLD);
      }
    }, 60_000);
  },
);
