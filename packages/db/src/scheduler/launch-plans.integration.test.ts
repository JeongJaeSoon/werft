import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { LaunchPlanRecord } from "@werft-ai/platform";
import { createTempDatabase, type TempDatabase } from "@werft-ai/testkit";
import { eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresSchedulerStore } from "../index.ts";
import * as schema from "../schema.ts";
import {
  launchPlans,
  sessions,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { TEST_QUEUE } from "../testing/launches.ts";

/**
 * Real PostgreSQL only: PGlite has a single connection, so it cannot show
 * two writers of a plan, or a plan written while a reservation holds the
 * session. Opt in with QUEUE_DATABASE_URL.
 */
const databaseUrl = process.env.QUEUE_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const INSTALLED = { standard: true, highest: false };
const SPEC = {
  image: "sha256:worker",
  queue: TEST_QUEUE,
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};

integration("launch plans under concurrent writers", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let store: ReturnType<typeof createPostgresSchedulerStore>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "launch_plans_race" });
    pool = new Pool({ connectionString: database.url, max: 10 });
    db = drizzle(pool, { schema });
    store = createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: () => pool.connect(),
    });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function waiting(): Promise<string> {
    const id = crypto.randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: "owner-a",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${id}`,
    });
    await db.insert(unassignedSessions).values({ sessionId: id });
    return id;
  }

  const planFor = (sessionId: string): LaunchPlanRecord => ({
    sessionId,
    workspaceId: null,
    agentId: null,
    agentLevel: null,
    installed: INSTALLED,
    outcome: "launch",
    level: "standard",
    runtime: "standard",
    deviation: null,
    decidedBy: "agent_setting",
  });

  const open = async (sessionId: string) =>
    (
      await db
        .select({ id: launchPlans.id })
        .from(launchPlans)
        .where(
          sql`${launchPlans.sessionId} = ${sessionId}
            AND ${launchPlans.workerLaunchId} IS NULL
            AND ${launchPlans.supersededAt} IS NULL`,
        )
    ).length;

  test("a session another transaction holds is skipped, not waited for, and planned once it is free", async () => {
    const sessionId = await waiting();
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE", [
        sessionId,
      ]);
      const started = Date.now();
      expect(await store.recordLaunchPlan(planFor(sessionId))).toBe("skipped");
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(await open(sessionId)).toBe(0);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    expect(await store.recordLaunchPlan(planFor(sessionId))).toBe("written");
  });

  test("two writers of the same plan leave one open plan, and neither fails", async () => {
    const sessionId = await waiting();
    const results = await Promise.all([
      store.recordLaunchPlan(planFor(sessionId)),
      store.recordLaunchPlan(planFor(sessionId)),
    ]);
    expect(results.filter((result) => result === "written")).toHaveLength(1);
    expect(
      results.filter((result) => result !== "written").sort(),
    ).toHaveLength(1);
    expect(await open(sessionId)).toBe(1);
  });

  test("two reservations from one plan make one launch", async () => {
    const sessionId = await waiting();
    await store.recordLaunchPlan(planFor(sessionId));
    const reserve = () =>
      store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: new Date(),
        launchPlan: { installed: INSTALLED },
        sessionId,
        slotLimit: 10,
      });
    const reserved = await Promise.all([reserve(), reserve()]);
    expect(reserved.filter((intent) => intent !== null)).toHaveLength(1);
    expect(
      await db
        .select({ planId: workerLaunches.planId })
        .from(workerLaunches)
        .where(eq(workerLaunches.sessionId, sessionId)),
    ).toHaveLength(1);
    expect(await open(sessionId)).toBe(0);
  });
});
