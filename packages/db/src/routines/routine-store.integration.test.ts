import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConversationTurnId } from "@werft-ai/contracts";
import type {
  ClaimedRoutine,
  RoutineClaimDecision,
  RoutineRecord,
} from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { personRoutines, ROUTINE_WORDS } from "../testing/person-routines.ts";
import {
  type RoutineWorld,
  RUN_READER,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import { recordChannelFindings } from "./look-around-channels.ts";
import { createPostgresRoutineStore } from "./routine-store.ts";

/**
 * Real PostgreSQL only: PGlite has a single connection, so it cannot show
 * passes racing for one routine. Opt in with QUEUE_DATABASE_URL.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const PASSES = 8;
const DAY = 24 * 60 * 60 * 1000;

const dueOf = (routine: RoutineRecord): number => {
  if (routine.nextRunAt === null) throw new Error("routine has no next run");
  return routine.nextRunAt;
};

integration("routine claims racing on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let world: RoutineWorld;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "routine_race" });
    pool = new Pool({ connectionString: database.url, max: PASSES + 2 });
    db = drizzle(pool, { schema }) as unknown as Database;
    world = await routineWorld(db);
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  });

  async function race(
    decide: (claimed: ClaimedRoutine) => RoutineClaimDecision,
  ) {
    const routine = await createPostgresRoutineStore(db).create(
      routineInput(world),
    );
    const claims = await Promise.all(
      Array.from({ length: PASSES }, () =>
        createPostgresRoutineStore(db).claim(decide),
      ),
    );
    const [counted] = rowsOf<{ runs: string; scheduled: string }>(
      await db.execute(sql`
        SELECT count(*)::text AS runs,
          count(DISTINCT scheduled_at)::text AS scheduled
        FROM routine_runs WHERE routine_id = ${routine.id}::uuid`),
    );
    return {
      routine,
      runs: claims.flatMap((claim) => (claim?.run ? [claim.run] : [])),
      counted,
    };
  }

  test("passes claiming one due routine together open one run and move its next time once", async () => {
    const { routine, runs, counted } = await race(({ routine }) => ({
      start: dueOf(routine),
      skipped: null,
      nextRunAt: dueOf(routine) + DAY,
    }));
    expect(runs.map((run) => run.scheduledAt)).toEqual([dueOf(routine)]);
    expect(counted).toEqual({ runs: "1", scheduled: "1" });
    const [next] = rowsOf<{ next: string }>(
      await db.execute(sql`
        SELECT (extract(epoch FROM next_run_at) * 1000)::bigint::text AS next
        FROM routines WHERE id = ${routine.id}::uuid`),
    );
    expect(next?.next).toBe(String(dueOf(routine) + DAY));
  });

  test("requests with one Idempotency-Key at once make one routine of a person and answer alike", async () => {
    const talk = await dmTalkWorld(db, { kind: "assistant" });
    const person = await talk.person({ linked: false });
    const { store, personOf, auditOf } = personRoutines(db, talk);
    const words = { ...ROUTINE_WORDS, id: randomUUID(), nextRunAt: null };
    const audit = auditOf(person);
    const answers = await Promise.all(
      Array.from({ length: PASSES }, () =>
        store.create(personOf(person), words, {
          ...audit,
          receiptId: randomUUID(),
        }),
      ),
    );
    expect(answers[0]).toMatchObject({ receiptId: expect.any(String) });
    expect(answers).toEqual(answers.map(() => answers[0] as never));
    expect(await store.ofPerson(personOf(person))).toHaveLength(1);
  });

  test("a pass skips a routine another pass holds, and finds nothing when it holds the only due one", async () => {
    // Earlier tests leave routines due; only the two below may be.
    await db.execute(sql`UPDATE routines SET next_run_at = NULL`);
    const store = createPostgresRoutineStore(db);
    const startDue = ({ routine }: ClaimedRoutine): RoutineClaimDecision => ({
      start: dueOf(routine),
      skipped: null,
      nextRunAt: dueOf(routine) + DAY,
    });
    const held = await store.create(
      routineInput(world, { nextRunAt: Date.now() - 120_000 }),
    );
    const free = await store.create(
      routineInput(world, { nextRunAt: Date.now() - 60_000 }),
    );
    // Without SKIP LOCKED the claim waits on `held`; the clock turns that
    // wait into a failure, and the lock is released afterwards either way.
    const claimWithin = async () => {
      const claiming = store.claim(startDue);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const blocked = new Promise<"blocked">((resolve) => {
        timer = setTimeout(() => resolve("blocked"), 2_000);
      });
      try {
        return await Promise.race([claiming, blocked]);
      } finally {
        clearTimeout(timer);
        claiming.catch(() => {});
      }
    };

    const other = await pool.connect();
    let whileHeld: Awaited<ReturnType<typeof claimWithin>>;
    let onlyHeldDue: Awaited<ReturnType<typeof claimWithin>>;
    try {
      await other.query("BEGIN");
      await other.query("SELECT 1 FROM routines WHERE id = $1 FOR UPDATE", [
        held.id,
      ]);
      whileHeld = await claimWithin();
      onlyHeldDue = await claimWithin();
    } finally {
      await other.query("ROLLBACK");
      other.release();
    }

    expect(whileHeld).toMatchObject({
      routine: { id: free.id },
      run: { routineId: free.id, state: "open" },
    });
    expect(onlyHeldDue).toBeNull();
    const [heldRows] = rowsOf<{ runs: string }>(
      await db.execute(sql`
        SELECT count(*)::text AS runs FROM routine_runs
        WHERE routine_id = ${held.id}::uuid`),
    );
    expect(heldRows?.runs).toBe("0");
    // Once the holder lets go, the routine it held is claimable again.
    expect((await store.claim(startDue))?.routine.id).toBe(held.id);
  }, 30_000);

  test("passes that each find the time still due record one row for it", async () => {
    // Every pass leaves the next time where it was, so each one that holds
    // the routine after another committed tries the same scheduled time.
    const { routine, runs, counted } = await race(({ routine }) => ({
      start: dueOf(routine),
      skipped: null,
      nextRunAt: dueOf(routine),
    }));
    expect(runs.map((run) => run.scheduledAt)).toEqual([dueOf(routine)]);
    expect(counted).toEqual({ runs: "1", scheduled: "1" });
  });

  test("a run's session tokens at its end and now read as numbers past 32 bits", async () => {
    const store = createPostgresRoutineStore(db);
    // The races above leave routines due; only this test's are claimed.
    await db.execute(
      sql`UPDATE routines SET state = 'paused', paused_reason = 'person' WHERE state = 'on'`,
    );
    const tokens = (n: number) =>
      db.execute(
        sql`UPDATE sessions SET provider_tokens = ${n} WHERE id = ${world.sessionId}::uuid`,
      );
    const claimed = async () => {
      const routine = await store.create(routineInput(world));
      const claim = await store.claim(({ routine: held }) => ({
        start: dueOf(held),
        skipped: null,
        nextRunAt: dueOf(held) + DAY,
      }));
      if (claim?.run == null || claim.routine.id !== routine.id) {
        throw new Error("no run of the new routine");
      }
      await store.attachRunSession(claim.run.id, {
        sessionId: world.sessionId,
        sessionTokensAtStart: 5_000_000_000,
        turnSequence: 1,
        noticeTs: null,
      });
      return claim.run;
    };
    await tokens(6_000_000_000);
    const ending = await claimed();
    await store.finishRun(ending.id, "ended");
    const open = await claimed();
    await tokens(7_000_000_000);
    const read = async (routineId: string) =>
      (
        await store.runPage(routineId, { viewer: RUN_READER, size: 5 })
      ).runs.map((run) => [run.sessionTokensAtEnd, run.sessionTokensNow]);
    expect([await read(ending.routineId), await read(open.routineId)]).toEqual([
      [[6_000_000_000, null]],
      [[null, 7_000_000_000]],
    ]);
  });

  const waitForLockWaiters = async (count: number) => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const [waiting] = rowsOf<{ waiting: number }>(
        await db.execute(sql`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`),
      );
      if (waiting?.waiting === count) return;
      if (Date.now() > deadline) {
        throw new Error(`${count} backends never waited on a lock`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  describe("a channel's report and what ends its run, at once", () => {
    const FINDINGS = [{ text: "The login page fails.", posts: ["100.000001"] }];

    /** An open run with no session, its one channel's turn still to report. */
    async function waiting() {
      const store = createPostgresRoutineStore(db);
      const routine = await store.create(routineInput(world));
      const turnId = crypto.randomUUID() as ConversationTurnId;
      const [run] = rowsOf<{ id: string }>(
        await db.execute(sql`
          INSERT INTO routine_runs (id, routine_id, scheduled_at, state)
          VALUES (gen_random_uuid(), ${routine.id}::uuid, now(), 'open')
          RETURNING id`),
      );
      if (run === undefined) throw new Error("no run");
      await db.execute(sql`
        INSERT INTO look_around_channels
          (run_id, source_id, channel_id, state, attempt, turn_id)
        VALUES (${run.id}::uuid, gen_random_uuid(), 'C0SUPPORT',
          'turn_queued', 1, ${turnId}::uuid)`);
      const kept = async () =>
        rowsOf<{ findings: unknown }>(
          await db.execute(sql`
            SELECT findings FROM look_around_channels
            WHERE run_id = ${run.id}::uuid`),
        )[0]?.findings;
      return { store, runId: run.id, turnId, kept };
    }

    test.each(["ended", "skipped", "session"] as const)(
      "a report not committed yet is waited for, then let go of (%s)",
      async (by) => {
        const { store, runId, turnId, kept } = await waiting();
        const other = await pool.connect();
        try {
          await other.query("BEGIN");
          await recordChannelFindings(
            drizzle(other, { schema }) as unknown as Database,
            turnId,
            FINDINGS,
          );
          const ending = {
            ended: () => store.finishRun(runId, "ended"),
            skipped: () => store.skipRun(runId, "server_down"),
            session: () =>
              store.attachRunSession(runId, {
                sessionId: world.sessionId,
                sessionTokensAtStart: 0,
                turnSequence: 1,
                noticeTs: null,
              }),
          }[by]();
          await waitForLockWaiters(1);
          await other.query("COMMIT");
          await ending;
          expect(await kept()).toEqual([]);
        } finally {
          await other.query("ROLLBACK").catch(() => {});
          other.release();
        }
      },
      30_000,
    );

    test("a report that waits for its run's end keeps nothing", async () => {
      const { runId, turnId, kept } = await waiting();
      const other = await pool.connect();
      try {
        await other.query("BEGIN");
        await other.query(
          "UPDATE routine_runs SET state = 'ended', ended_at = now() WHERE id = $1",
          [runId],
        );
        const reporting = db.transaction((tx) =>
          recordChannelFindings(tx, turnId, FINDINGS),
        );
        await waitForLockWaiters(1);
        await other.query("COMMIT");
        await reporting;
        expect(await kept()).toEqual([]);
      } finally {
        await other.query("ROLLBACK").catch(() => {});
        other.release();
      }
    }, 30_000);
  });

  describe("two results for one routine that overlap", () => {
    /**
     * A claim records a skipped time while the routine's open run ends failed.
     * A claim passes over a routine whose row another connection holds, and a
     * row inserted for the routine holds it too (the foreign key's lock), so
     * the third connection moves a committed run of the routine onto the
     * skipped time instead: that touches the run only. The claim then holds
     * the routine's row and waits on the moved run, and the run's end, started
     * only then, waits on the claim.
     */
    async function overlap(misses: number) {
      const store = createPostgresRoutineStore(db);
      const routine = await store.create(routineInput(world));
      await db.execute(sql`
        UPDATE routines SET consecutive_misses = ${misses}
        WHERE id = ${routine.id}::uuid`);
      const [open] = rowsOf<{ id: string }>(
        await db.execute(sql`
          INSERT INTO routine_runs (id, routine_id, scheduled_at, state)
          VALUES (gen_random_uuid(), ${routine.id}::uuid,
            now() - interval '2 hours', 'open')
          RETURNING id`),
      );
      const [moved] = rowsOf<{ id: string }>(
        await db.execute(sql`
          INSERT INTO routine_runs (id, routine_id, scheduled_at, state,
            ended_at)
          VALUES (gen_random_uuid(), ${routine.id}::uuid,
            now() - interval '3 hours', 'ended', now())
          RETURNING id`),
      );
      if (open === undefined || moved === undefined) {
        throw new Error("no runs to overlap on");
      }
      const skippedAt = Math.floor(Date.now() / 1000) * 1000 - 3_600_000;

      const other = await pool.connect();
      try {
        await other.query("BEGIN");
        await other.query(
          "UPDATE routine_runs SET scheduled_at = $2::timestamptz WHERE id = $1",
          [moved.id, new Date(skippedAt).toISOString()],
        );
        const claiming = store.claim(
          () => ({
            start: null,
            skipped: { at: skippedAt, reason: "previous_run_open", count: 0 },
            nextRunAt: skippedAt + DAY,
          }),
          { routineId: routine.id },
        );
        await waitForLockWaiters(1);
        const finishing = store.finishRun(open.id, "failed", "failed");
        await waitForLockWaiters(2);
        await other.query("ROLLBACK");
        const [claim, finish] = await Promise.all([claiming, finishing]);
        return { claim, finish, routineId: routine.id };
      } finally {
        await other.query("ROLLBACK").catch(() => {});
        other.release();
      }
    }

    const readRoutine = async (routineId: string) => {
      const [row] = rowsOf<{
        state: string;
        paused_reason: string | null;
        consecutive_misses: number;
      }>(
        await db.execute(sql`
          SELECT state, paused_reason, consecutive_misses
          FROM routines WHERE id = ${routineId}::uuid`),
      );
      return row;
    };

    test("count both misses", async () => {
      const { claim, finish, routineId } = await overlap(0);
      expect([claim?.run?.state, claim?.stopped, finish.stopped]).toEqual([
        "skipped",
        false,
        null,
      ]);
      expect(await readRoutine(routineId)).toEqual({
        state: "on",
        paused_reason: null,
        consecutive_misses: 2,
      });
    }, 30_000);

    test("pause the routine once when the second miss reaches the stop", async () => {
      const { claim, finish, routineId } = await overlap(1);
      expect([claim?.run?.state, claim?.stopped, finish.stopped?.id]).toEqual([
        "skipped",
        false,
        routineId,
      ]);
      expect(await readRoutine(routineId)).toEqual({
        state: "paused",
        paused_reason: "misses",
        consecutive_misses: 3,
      });
    }, 30_000);
  });
});
