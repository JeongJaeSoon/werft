import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { type Caller, MANAGEMENT_ROLES } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { budgetLimits, workspaces } from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { person } from "../testing/people.ts";
import { createPostgresAgentBudgetStore } from "./agent-budget.ts";

/**
 * Two admins' PUTs of one agent's budget limit on separate connections: the
 * agent row's lock puts the second behind the first, which PGlite, one
 * statement at a time, cannot show.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("agent budget limit writes racing on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agent_budget_it" });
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

  async function world() {
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "budget" });
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `agent-${agentId.slice(0, 8)}`,
      name: "budgeted",
    });
    // No budget yet, in place of the one every test's agent is given.
    await db.delete(budgetLimits).where(eq(budgetLimits.subjectId, agentId));
    const admins = [
      await person(db, workspaceId, "admin"),
      await person(db, workspaceId, "admin"),
    ] as const;
    const store = createPostgresAgentBudgetStore(db);
    const set = (
      by: Caller,
      costUsd: number,
      expectedRevision?: string | null,
    ) =>
      store.set({
        workspaceId,
        agentId,
        principal: by,
        managerRoles: MANAGEMENT_ROLES["agent.budget.manage"] ?? [],
        agentAdmins: false,
        receiptId: randomUUID(),
        limit: { costUsd },
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      });
    const receipts = async () =>
      (
        await pool.query<{ from_cost: number | null; to_cost: number | null }>(
          `SELECT (result->'from'->>'cost_usd')::float8 AS from_cost,
             (result->'to'->>'cost_usd')::float8 AS to_cost
           FROM receipts
           WHERE operation = 'set_agent_budget_limit'
             AND target_ref->'resource'->>'id' = $1`,
          [agentId],
        )
      ).rows;
    return {
      agentId,
      admins,
      set,
      receipts,
      get: () => store.get(workspaceId, agentId),
    };
  }

  async function waitForLockWaiters(count: number) {
    for (let tries = 0; tries < 200; tries++) {
      const { rows } = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
      );
      if ((rows[0]?.n ?? 0) >= count) return;
      await Bun.sleep(10);
    }
    throw new Error(`fewer than ${count} lock waiters`);
  }

  /** Runs both writes while another connection holds the agent's row. */
  async function bothBehindAHolder<T>(agentId: string, writes: () => T[]) {
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM agents WHERE id = $1 FOR UPDATE", [
        agentId,
      ]);
      const pending = writes();
      await waitForLockWaiters(2);
      await holder.query("ROLLBACK");
      return await Promise.all(pending);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
    }
  }

  test("with the revision both read, one write lands and the other is revision_conflict", async () => {
    const { agentId, admins, set, receipts, get } = await world();
    const first = await set(admins[0], 10);
    if (first.outcome !== "set") throw new Error(first.outcome);
    const [a, b] = await bothBehindAHolder(agentId, () => [
      set(admins[0], 20, first.revision),
      set(admins[1], 30, first.revision),
    ]);
    const outcomes = [a?.outcome, b?.outcome].sort();
    expect(outcomes).toEqual(["revision_conflict", "set"]);
    const landed = a?.outcome === "set" ? 20 : 30;
    expect((await get())?.limit).toEqual({ costUsd: landed });
    expect(await receipts()).toHaveLength(2);
  });

  test("without a revision both land in turn: the second's receipt starts from the first's", async () => {
    const { agentId, admins, set, receipts, get } = await world();
    await set(admins[0], 10);
    const results = await bothBehindAHolder(agentId, () => [
      set(admins[0], 20),
      set(admins[1], 30),
    ]);
    expect(results.map((result) => result.outcome)).toEqual(["set", "set"]);
    const rows = await receipts();
    expect(rows).toHaveLength(3);
    // Past the first write's (from 0): one from 10, the other from it.
    const earlier = rows.find((row) => row.from_cost === 10);
    const later = rows.find(
      (row) => row.from_cost !== 0 && row.from_cost !== 10,
    );
    expect(earlier).toBeDefined();
    expect(later?.from_cost).toBe(earlier?.to_cost ?? -1);
    expect((await get())?.limit).toEqual({ costUsd: later?.to_cost ?? -1 });
  });
});
