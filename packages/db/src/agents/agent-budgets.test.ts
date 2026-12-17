import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetAmount, BudgetChoice, Caller } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { markBudgetUnknownIn } from "../limits/budget-accounts.ts";
import { resolveUnknownBudget } from "../limits/budget-unknown.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  budgetAccounts,
  installationConfig,
  memberTeams,
  users,
  workspaces,
} from "../schema.ts";
import { createBudgetLedger } from "../testing/budget-ledger.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { idOf, person } from "../testing/people.ts";
import { createPostgresAgentBudgetStore } from "./agent-budget.ts";

let client: PGlite;
let db: Database;

// One database: each test makes its own workspace.
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const micro = (usd: number) => Math.round(usd * 1e6);

async function workspace() {
  const workspaceId = randomUUID();
  const slug = `ws-${workspaceId.slice(0, 8)}`;
  await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
  return { workspaceId, admin: await person(db, workspaceId, "admin") };
}

async function team(workspaceId: string, name: string) {
  const id = randomUUID();
  await db.insert(memberTeams).values({ id, workspaceId, name });
  return id;
}

// Made with no release: a draft never published.
async function agent(workspaceId: string, name: string, teamId: string) {
  const id = randomUUID();
  await fixtureAgent(db, {
    id,
    workspaceId,
    managingTeamId: teamId,
    slug: `agent-${id.slice(0, 8)}`,
    name,
  });
  return id;
}

// The ledger charges people and teams; a team's account handed to the agent
// afterwards is the agent's account as the ledger keeps it.
const handToAgent = (teamId: string, agentId: string) =>
  client.query(
    "UPDATE budget_accounts SET owner_kind = 'agent', owner_id = $2 WHERE owner_kind = 'team' AND owner_id = $1",
    [teamId, agentId],
  );

async function emailOf(caller: Caller) {
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .where(sql`${users.id} = ${idOf(caller)}`);
  if (!row) throw new Error("no user");
  return row.email;
}

async function readAll(workspaceId: string, limit?: number) {
  const store = createPostgresAgentBudgetStore(db);
  const pages = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(workspaceId, {
      limit: limit ?? 50,
      ...(cursor === undefined ? {} : { cursor }),
    });
    pages.push(page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return pages;
}

/**
 * Runs `then` with the database's clock_timestamp() standing at `iso`: a
 * clock_timestamp() on the search path ahead of pg_catalog's.
 */
async function at<T>(iso: string, then: () => Promise<T>): Promise<T> {
  const path = (await client.query<{ search_path: string }>("SHOW search_path"))
    .rows[0]?.search_path;
  await client.exec(`CREATE SCHEMA IF NOT EXISTS frozen_clock;
    CREATE OR REPLACE FUNCTION frozen_clock.clock_timestamp()
      RETURNS timestamptz LANGUAGE sql VOLATILE
      AS 'SELECT current_setting(''frozen_clock.at'')::timestamptz';
    SET frozen_clock.at = '${iso}';
    SET search_path = ${path}, frozen_clock, pg_catalog`);
  try {
    return await then();
  } finally {
    await client.exec(`SET search_path = ${path}`);
  }
}

describe("every agent's budget this month, with what its account was charged each day", () => {
  test("the days add up to the agent's spent: settled calls, an operator's resolve and late reports both ways, a charge dated before the month on its first day; a held call, other accounts, other workspaces and last month are not in them", async () => {
    const { workspaceId, admin } = await workspace();
    const liveTeamId = await team(workspaceId, "research");
    const archivedTeamId = await team(workspaceId, "gone");
    const agentId = await agent(workspaceId, "release keeper", liveTeamId);
    const otherAgentId = await agent(workspaceId, "triage", archivedTeamId);
    const deletedAgentId = await agent(workspaceId, "deleted", liveTeamId);
    const ledger = createBudgetLedger(db);
    const charged = randomUUID();
    const otherCharged = randomUUID();
    const mine: BudgetChoice = {
      rootKind: "key",
      owner: { kind: "team", teamId: charged },
    };

    const reserve = async (
      choice: BudgetChoice,
      amount: BudgetAmount,
      inWorkspace = workspaceId,
    ) => {
      const callId = randomUUID();
      const reserved = await ledger.reserve({
        callId,
        workspaceId: inWorkspace,
        choice,
        reserve: amount,
        unmetered: false,
      });
      expect(reserved.outcome).toBe("reserved");
      return callId;
    };
    const settled = async (
      choice: BudgetChoice,
      amount: BudgetAmount,
      inWorkspace = workspaceId,
    ) => {
      const callId = await reserve(choice, amount, inWorkspace);
      expect(await ledger.settle({ callId, actual: amount })).toBe("settled");
      return callId;
    };
    // Held with no end, closed by the operator at what it held, then
    // reported late at `reported`.
    const resolvedThenReported = async (
      held: BudgetAmount,
      reported: BudgetAmount,
    ) => {
      const callId = await reserve(mine, held);
      await db.transaction((tx) => markBudgetUnknownIn(tx, callId, true));
      expect(
        await resolveUnknownBudget(db, {
          callIds: [callId],
          by: await emailOf(admin),
          resolution: "spent",
          reason: null,
          dryRun: false,
          runId: randomUUID(),
        }),
      ).toMatchObject({ outcome: "resolved" });
      expect(await ledger.settle({ callId, actual: reported })).toBe(
        "adjusted",
      );
    };

    await settled(mine, { costUsd: 10.5, tokens: 100 });
    const early = await settled(mine, { costUsd: 2.25, tokens: 20 });
    // Ended before the month turned, on this month's account.
    await client.query(
      `UPDATE budget_reservations
       SET ended_at = (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '1 hour'
       WHERE call_id = $1`,
      [early],
    );
    await resolvedThenReported(
      { costUsd: 3, tokens: 30 },
      { costUsd: 4.5, tokens: 45 },
    );
    await resolvedThenReported(
      { costUsd: 2, tokens: 20 },
      { costUsd: 1, tokens: 10 },
    );
    // Held, not charged.
    await reserve(mine, { costUsd: 5, tokens: 50 });
    // Charged to someone else.
    await settled(
      { rootKind: "key", owner: { kind: "team", teamId: otherCharged } },
      { costUsd: 7, tokens: 70 },
    );
    await settled(
      { rootKind: "user", owner: { kind: "user", userId: idOf(admin) } },
      { costUsd: 9, tokens: 90 },
    );
    // Another workspace's account under the agent's id, and that
    // workspace's own agent.
    const elsewhere = await workspace();
    const elsewhereAgentId = await agent(
      elsewhere.workspaceId,
      "release keeper",
      await team(elsewhere.workspaceId, "research"),
    );
    await settled(mine, { costUsd: 11, tokens: 110 }, elsewhere.workspaceId);
    await handToAgent(charged, agentId);
    await handToAgent(otherCharged, otherAgentId);
    // Last month's account of the agent.
    await db.insert(budgetAccounts).values({
      id: randomUUID() as never,
      workspaceId,
      ownerKind: "agent",
      ownerId: agentId,
      periodStart:
        sql`(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') - interval '1 month')::date` as never,
      spentCostUsd: 999,
      spentTokens: 999,
    });
    // Past the trigger that keeps an agent's team: a row the read must
    // still survive.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      "UPDATE member_teams SET archived_at = now() WHERE id = $1",
      [archivedTeamId],
    );
    await client.exec("SET session_replication_role = origin");
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [deletedAgentId, idOf(admin)],
    );

    const [page] = await readAll(workspaceId);
    const read = page?.find((row) => row.id === agentId);
    if (!read) throw new Error("agent not listed");
    const { periodStart } = read.usage;
    const today = new Date().toISOString().slice(0, 10);

    expect(read).toMatchObject({
      name: "release keeper",
      team: { id: liveTeamId, name: "research" },
      limit: { costUsd: null, tokens: null },
      revision: null,
    });
    // 10.5 + 2.25 + (3 + 1.5) + (2 - 1)
    expect(read.usage.costUsd).toMatchObject({ spent: 18.25, reserved: 5 });
    expect(read.usage.tokens).toMatchObject({ spent: 175, reserved: 50 });
    expect(micro(read.days.reduce((sum, day) => sum + day.costUsd, 0))).toBe(
      micro(read.usage.costUsd.spent),
    );
    expect(read.days.reduce((sum, day) => sum + day.tokens, 0)).toBe(
      read.usage.tokens.spent,
    );
    expect(read.days).toEqual(
      today === periodStart
        ? [{ date: periodStart, costUsd: 18.25, tokens: 175 }]
        : [
            { date: periodStart, costUsd: 2.25, tokens: 20 },
            { date: today, costUsd: 16, tokens: 155 },
          ],
    );

    // The deleted agent is left out; the one whose team was archived has none.
    expect(page?.map((row) => row.name)).toEqual(["release keeper", "triage"]);
    expect(page?.find((row) => row.id === otherAgentId)).toMatchObject({
      team: null,
      days: [{ date: today, costUsd: 7, tokens: 70 }],
    });
    // Each workspace reads its own agents alone.
    expect(
      (await readAll(elsewhere.workspaceId)).flat().map((row) => row.id),
    ).toEqual([elsewhereAgentId]);
  });

  test("days are cut in the installation's budget time zone, like the month", async () => {
    const { workspaceId } = await workspace();
    const teamId = await team(workspaceId, "research");
    const agentId = await agent(workspaceId, "release keeper", teamId);
    const charged = randomUUID();
    const choice: BudgetChoice = {
      rootKind: "key",
      owner: { kind: "team", teamId: charged },
    };
    const ledger = createBudgetLedger(db);
    // UTC+14: 23:00 and 01:00 the next day there are both Dec 1 in UTC.
    await db
      .insert(installationConfig)
      .values({ key: "budget_time_zone", value: "Pacific/Kiritimati" });
    try {
      for (const [iso, amount] of [
        ["2026-12-01T09:00:00Z", { costUsd: 1.5, tokens: 10 }],
        ["2026-12-01T11:00:00Z", { costUsd: 2.25, tokens: 20 }],
      ] as const) {
        await at(iso, async () => {
          const callId = randomUUID();
          await ledger.reserve({
            callId,
            workspaceId,
            choice,
            reserve: amount,
            unmetered: false,
          });
          expect(await ledger.settle({ callId, actual: amount })).toBe(
            "settled",
          );
        });
      }
      await handToAgent(charged, agentId);

      const page = await at("2026-12-15T00:00:00Z", () =>
        createPostgresAgentBudgetStore(db).list(workspaceId, { limit: 50 }),
      );
      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.usage.periodStart).toBe("2026-12-01");
      expect(page.items[0]?.days).toEqual([
        { date: "2026-12-01", costUsd: 1.5, tokens: 10 },
        { date: "2026-12-02", costUsd: 2.25, tokens: 20 },
      ]);
    } finally {
      await client.query(
        "DELETE FROM installation_config WHERE key = 'budget_time_zone'",
      );
    }
  });

  test("past 100 agents the pages, read on by cursor, hold every agent once, by name", async () => {
    const { workspaceId } = await workspace();
    const teamId = await team(workspaceId, "research");
    const order: string[] = [];
    for (let i = 0; i < 105; i++) {
      // Padded, so the database's collation and this order agree.
      order.push(
        await agent(workspaceId, `agent-${String(i).padStart(3, "0")}`, teamId),
      );
    }

    for (const [limit, sizes] of [
      [100, [100, 5]],
      [50, [50, 50, 5]],
    ] as const) {
      const pages = await readAll(workspaceId, limit);
      expect(pages.map((items) => items.length)).toEqual([...sizes]);
      const read = pages.flat();
      expect(read.map((row) => row.id)).toEqual(order);
      expect(read[0]).toMatchObject({
        team: { id: teamId, name: "research" },
        limit: { costUsd: null, tokens: null },
        revision: null,
        usage: {
          costUsd: { spent: 0, reserved: 0, agentStopped: null, stopped: null },
        },
        days: [],
      });
    }
  });
});
