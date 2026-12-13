import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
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
      countsAsMiss: false,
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

  test("passes that each find the time still due record one row for it", async () => {
    // Every pass leaves the next time where it was, so each one that holds
    // the routine after another committed tries the same scheduled time.
    const { routine, runs, counted } = await race(({ routine }) => ({
      start: dueOf(routine),
      skipped: null,
      nextRunAt: dueOf(routine),
      countsAsMiss: false,
    }));
    expect(runs.map((run) => run.scheduledAt)).toEqual([dueOf(routine)]);
    expect(counted).toEqual({ runs: "1", scheduled: "1" });
  });
});
