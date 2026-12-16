import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SchedulerPassRecord } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import {
  readSchedulerPassTotals,
  recordSchedulerPass,
} from "./scheduler-pass-totals.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

const pass: SchedulerPassRecord = {
  durationMs: 3_000,
  outcome: "completed",
  launches: 2,
  reconciled: 5,
  idleStops: 1,
  workspacesScanned: 7,
  phaseMs: { reconcile: 500, make_room: 250, fill: 1_250, workspaces: 1_000 },
};

integration("the scheduler's pass totals on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "pass_totals_it" });
    pool = new Pool({ connectionString: database.url, max: 3 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  test("two first passes at once make one row holding both, then a third adds on", async () => {
    await Promise.all([
      recordSchedulerPass(db, pass),
      recordSchedulerPass(db, pass),
    ]);
    await recordSchedulerPass(db, { ...pass, durationMs: 12_000 });

    const totals = await readSchedulerPassTotals(db);
    expect(totals).toMatchObject({
      completed: 3,
      more: 0,
      durationSeconds: 18,
      launches: 6,
      reconciled: 15,
      idleStops: 3,
      workspacesScanned: 21,
      phaseSeconds: {
        reconcile: 1.5,
        make_room: 0.75,
        fill: 3.75,
        workspaces: 3,
      },
    });
    expect(totals?.durationLe).toEqual([0, 0, 0, 0, 0, 2, 2, 3, 3, 3, 3]);
  });
});
