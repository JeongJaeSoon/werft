import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const MIGRATION = "0527_routine_failed_run_reasons";

let client: PGlite;
let before: string;
const routineId = randomUUID();
let minute = 0;

const insertRun = (
  state: string,
  reason: string | null,
  missedCount = 0,
): Promise<unknown> => {
  minute += 1;
  return client.query(
    `INSERT INTO routine_runs (id, routine_id, scheduled_at, state, reason,
       missed_count, ended_at)
     VALUES ($1, $2, $3, $4, $5, $6,
       CASE WHEN $4 = 'open' THEN NULL ELSE now() END)`,
    [
      randomUUID(),
      routineId,
      new Date(Date.UTC(2026, 11, 1, 0, minute)),
      state,
      reason,
      missedCount,
    ],
  );
};

const runs = async () =>
  (
    await client.query<{ state: string; reason: string | null }>(
      "SELECT state, reason FROM routine_runs ORDER BY scheduled_at",
    )
  ).rows;

let runsBefore: Awaited<ReturnType<typeof runs>>;

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(MIGRATION, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The routine a run names is not what is under test.
  await client.exec("SET session_replication_role = replica");
  // Every kind of row a release before this one could write.
  await insertRun("open", null);
  await insertRun("ended", null);
  await insertRun("failed", null);
  await insertRun("skipped", "previous_run_open");
  await insertRun("skipped", "server_down", 2);
  await insertRun("skipped", "budget_refused");
  runsBefore = await runs();
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe(`${MIGRATION}`, () => {
  test("every run an older release wrote passes the widened CHECK, unchanged and validated", async () => {
    expect(await runs()).toEqual(runsBefore);
    expect(runsBefore).toHaveLength(6);
    const [check] = (
      await client.query<{ convalidated: boolean }>(
        `SELECT convalidated FROM pg_constraint
         WHERE conname = 'routine_runs_reason_check'`,
      )
    ).rows;
    expect(check).toEqual({ convalidated: true });
  });

  test("a failed run takes a reason; an open or ended one still takes none, and a skipped one still needs one", async () => {
    const outcome = (write: Promise<unknown>) =>
      write.then(
        () => "written",
        () => "refused",
      );
    expect(await outcome(insertRun("failed", "budget_refused"))).toBe(
      "written",
    );
    expect(await outcome(insertRun("failed", "agent_stopped"))).toBe("written");
    expect(await outcome(insertRun("ended", "failed"))).toBe("refused");
    expect(await outcome(insertRun("open", "failed"))).toBe("refused");
    expect(await outcome(insertRun("skipped", null))).toBe("refused");
    expect(await outcome(insertRun("failed", "not_a_reason"))).toBe("refused");
  });
});
