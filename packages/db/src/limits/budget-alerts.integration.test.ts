import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { BudgetRootKind } from "@werft-ai/contracts";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { workspaces } from "../schema.ts";
import { reserveBudgetIn, saveBudgetLimit } from "./budget-accounts.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("budget lines under reserves that cross them together", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;
  let workspaceId: string;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "budget_alerts_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema }) as NodePgDatabase<
      typeof schema
    > as unknown as Database;
    workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "alerts" });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  // An agent of its own per test, its account held at `spent` of a limit of 10.
  async function agentAt(spent: number) {
    const agentId = randomUUID();
    await saveBudgetLimit(
      db,
      workspaceId,
      { kind: "agent", agentId },
      { costUsd: 10, tokens: null },
    );
    if (spent > 0) await reserve(agentId, spent);
    return agentId;
  }

  const reserve = (
    agentId: string,
    costUsd: number,
    rootKind: BudgetRootKind = "user",
  ) =>
    db.transaction((tx) =>
      reserveBudgetIn(tx, {
        callId: randomUUID(),
        workspaceId,
        choice: { rootKind, owner: { kind: "agent", agentId } },
        reserve: { costUsd, tokens: 0 },
        unmetered: false,
      }),
    );

  const linesOf = async (agentId: string) =>
    (
      await pool.query<{ line: number }>(
        `SELECT al.line FROM agent_budget_alerts al
         JOIN budget_accounts ac ON ac.id = al.account_id
         WHERE ac.owner_id = $1 ORDER BY al.line`,
        [agentId],
      )
    ).rows.map((row) => row.line);

  test("eight reserves that each take the account past 80% keep one 80", async () => {
    const agentId = await agentAt(7.9);
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () => reserve(agentId, 0.2)),
    );
    expect(outcomes.every((o) => o.outcome === "reserved")).toBe(true);
    expect(await linesOf(agentId)).toEqual([80]);
  });

  test("eight calls refused at the whole limit together keep one 100", async () => {
    const agentId = await agentAt(9.9);
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        reserve(agentId, 1, i % 2 === 0 ? "user" : "none"),
      ),
    );
    expect(outcomes.every((o) => o.outcome === "refused")).toBe(true);
    expect(await linesOf(agentId)).toEqual([80, 100]);
  });
});
