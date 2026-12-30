import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { Caller, WorkerGateway } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { findPgError } from "../control-shared.ts";
import { createPostgresSessionStops } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { backendPid, waitsOn } from "../testing/lock-wait.ts";
import { sendInput } from "../testing/sessions.ts";
import {
  AT_HOLD,
  HELD,
  REMINDER_NOTE,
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

    const { hides, inThread, sets, stateOf, toRest, wake, work } =
      stoppedThreads(() => ({ db, gateway, owner }));

    const stopping = async () => {
      const { worker, world } = await inThread();
      const followUp = await sets(world);
      return { followUp, worker, stop: await toRest(worker, how) };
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
      whileItWaits: (tx: Database) => Promise<unknown> = async () => {},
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
        await whileItWaits(tx);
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

    /** Once `second` waits for the session, its reminders are still free. */
    const waitsForSession = (
      sessionId: string,
      second: () => Promise<unknown>,
    ) =>
      beside(
        async (tx) => {
          await tx.execute(
            sql`SELECT 1 FROM sessions WHERE id = ${sessionId}::uuid FOR UPDATE`,
          );
          return tx;
        },
        second,
        (tx) =>
          tx.execute(
            sql`SELECT 1 FROM conversation_follow_ups FOR UPDATE NOWAIT`,
          ),
      );

    const rowOf = async (followUp: { id: string }) =>
      rowsOf<{ state: string; note: string | null }>(
        await db.execute(sql`
          SELECT state, note FROM conversation_follow_ups
          WHERE id = ${followUp.id}::uuid`),
      )[0];

    test("a hide has the session before its reminders, as a stop does", async () => {
      const { worker } = await stopping();
      await waitsForSession(worker.sessionId, () => hides(worker.sessionId));
    });

    test("the stop first, then a hide: the reminder is over and its note gone", async () => {
      const { followUp, worker, stop } = await stopping();
      await beside(stop, () => hides(worker.sessionId));
      expect(await rowOf(followUp)).toEqual({ state: "cancelled", note: null });
    });

    test("a stop and a hide at once: both are done", async () => {
      for (let round = 0; round < ROUNDS; round++) {
        ({ owner, gateway } = await stoppedThreadOwner(db));
        const { followUp, worker, stop } = await stopping();
        await wake(followUp);
        await Promise.all([
          hides(worker.sessionId),
          // One hidden already is no one's to stop, which it then says.
          stop(db).catch((error) => {
            expect(findPgError(error, "40P01")).toBeUndefined();
          }),
        ]);
        expect(await rowOf(followUp)).toEqual({
          state: "cancelled",
          note: null,
        });
      }
    }, 60_000);

    /** Stopped with a reminder held, and the person's next words in line. */
    const wordsInLine = async () => {
      const { followUp, worker, stop } = await stopping();
      await stop(db);
      expect(await wake(followUp)).toMatchObject({
        outcome: expect.stringMatching(/^(held|gone)$/),
      });
      expect(await stateOf(followUp)).toEqual(AT_HOLD);
      await sendInput(db, owner, worker.sessionId, "go on");
      await work.ends(worker);
      return { followUp, worker };
    };

    /** A stop of what waits in line. */
    const stopsLine = (sessionId: string, on = db) =>
      createPostgresSessionStops(on).cancelQueued({
        principal: owner,
        sessionId,
        idempotencyKey: randomUUID(),
      });

    test("a turn handed out has the session before its reminders", async () => {
      const { worker } = await wordsInLine();
      await waitsForSession(worker.sessionId, () => work.handed(worker));
    });

    test("the stop first, then the next turn: none goes out, and the reminder is held", async () => {
      const { followUp, worker } = await wordsInLine();
      const [, handed] = await beside(
        (tx) => stopsLine(worker.sessionId, tx),
        () => work.handed(worker),
      );
      expect(handed).toBeNull();
      expect(await stateOf(followUp)).toEqual(AT_HOLD);
    });

    test("a stop and the next turn at once: the reminder went with the turn or is held", async () => {
      for (let round = 0; round < ROUNDS; round++) {
        ({ owner, gateway } = await stoppedThreadOwner(db));
        const { followUp, worker } = await wordsInLine();
        const [handed] = await Promise.all([
          work.handed(worker),
          stopsLine(worker.sessionId),
        ]);
        const { state } = await stateOf(followUp);
        expect(state).toBe(handed === null ? "held" : "woken");
        if (handed !== null) expect(handed.message).toContain(REMINDER_NOTE);
      }
    }, 60_000);
  },
);
