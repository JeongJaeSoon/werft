import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  SCHEDULER_PASS_DURATION_BUCKETS,
  type SchedulerPassRecord,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  readSchedulerPassTotals,
  recordSchedulerPass,
} from "./scheduler-pass-totals.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

const pass = (
  overrides: Partial<SchedulerPassRecord> = {},
): SchedulerPassRecord => ({
  durationMs: 3_000,
  outcome: "completed",
  launches: 2,
  reconciled: 5,
  idleStops: 1,
  workspacesScanned: 7,
  phaseMs: { reconcile: 500, make_room: 250, fill: 1_250, workspaces: 1_000 },
  ...overrides,
});

describe("the scheduler's pass totals", () => {
  test("none before the first pass, and the first pass makes the row", async () => {
    expect(await readSchedulerPassTotals(db)).toBeNull();

    await recordSchedulerPass(db, pass());

    expect(await readSchedulerPassTotals(db)).toMatchObject({
      completed: 1,
      more: 0,
      failed: 0,
      durationSeconds: 3,
      launches: 2,
      reconciled: 5,
      idleStops: 1,
      workspacesScanned: 7,
      phaseSeconds: {
        reconcile: 0.5,
        make_room: 0.25,
        fill: 1.25,
        workspaces: 1,
      },
    });
  });

  test("a 3 s pass counts in the 5 s bucket and every one above it, none below", async () => {
    await recordSchedulerPass(db, pass({ durationMs: 3_000 }));

    const totals = await readSchedulerPassTotals(db);
    expect(
      SCHEDULER_PASS_DURATION_BUCKETS.map((bound, i) => [
        bound,
        totals?.durationLe[i],
      ]),
    ).toEqual(
      SCHEDULER_PASS_DURATION_BUCKETS.map((bound) => [
        bound,
        bound >= 5 ? 1 : 0,
      ]),
    );
  });

  test("passes in turn add up, field by field and bucket by bucket", async () => {
    await recordSchedulerPass(db, pass({ durationMs: 3_000 }));
    await recordSchedulerPass(
      db,
      pass({
        durationMs: 12_000,
        outcome: "more",
        launches: 3,
        reconciled: 4,
        idleStops: 0,
        workspacesScanned: 9,
        phaseMs: {
          reconcile: 1_000,
          make_room: 0,
          fill: 10_000,
          workspaces: 500,
        },
      }),
    );
    // A third, so every field is added to a row that already holds it.
    await recordSchedulerPass(db, pass({ durationMs: 3_000 }));
    // Failed twice, so the failures add up too.
    const failed = pass({ durationMs: 3_000, outcome: "failed" });
    await recordSchedulerPass(db, failed);
    await recordSchedulerPass(db, failed);

    const totals = await readSchedulerPassTotals(db);
    expect(totals).toMatchObject({
      completed: 2,
      more: 1,
      failed: 2,
      durationSeconds: 24,
      launches: 11,
      reconciled: 24,
      idleStops: 4,
      workspacesScanned: 37,
      phaseSeconds: {
        reconcile: 3,
        make_room: 1,
        fill: 15,
        workspaces: 4.5,
      },
    });
    // The 12 s pass is past the 10 s line: count − le{10} is 1.
    const ten = SCHEDULER_PASS_DURATION_BUCKETS.indexOf(10);
    expect(totals?.durationLe[ten]).toBe(4);
    expect(totals?.durationLe.at(-1)).toBe(5);
    expect(totals?.durationLe[0]).toBe(0);
  });

  test("the last pass's end moves to the database's now", async () => {
    await recordSchedulerPass(db, pass());
    await db.execute(
      sql`UPDATE scheduler_pass_totals SET last_pass_end_at = now() - interval '1 hour'`,
    );
    const before = await readSchedulerPassTotals(db);

    await recordSchedulerPass(db, pass());

    const after = await readSchedulerPassTotals(db);
    expect(after?.lastPassEndAt.getTime()).toBeGreaterThan(
      (before?.lastPassEndAt.getTime() ?? 0) + 30 * 60_000,
    );
  });
});
