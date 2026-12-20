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
import { budgetAccounts, memberTeams, users, workspaces } from "../schema.ts";
import { createBudgetLedger } from "../testing/budget-ledger.ts";
import { idOf, newTeam, person } from "../testing/people.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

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

async function emailOf(caller: Caller) {
  const [row] = await db
    .select({ email: users.email })
    .from(users)
    .where(sql`${users.id} = ${idOf(caller)}`);
  if (!row) throw new Error("no user");
  return row.email;
}

async function readAll(workspaceId: string, limit?: number) {
  const store = createPostgresTeamStore(db);
  const pages = [];
  let cursor: string | undefined;
  do {
    const page = await store.listBudgets(workspaceId, {
      limit: limit ?? 50,
      ...(cursor === undefined ? {} : { cursor }),
    });
    pages.push(page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return pages;
}

describe("every team's budget this month, with what its account was charged each day", () => {
  test("the days add up to the team's spent: settled calls, an operator's resolve and late reports both ways, a charge dated before the month on its first day; a held call, other accounts, other workspaces and last month are not in them", async () => {
    const { workspaceId, admin } = await workspace();
    const teamId = await newTeam(db, admin);
    const otherTeamId = await newTeam(db, admin);
    const archivedTeamId = await newTeam(db, admin);
    const ledger = createBudgetLedger(db);
    // An agent's key charges the agent's team and runs with no limit set.
    const team: BudgetChoice = {
      rootKind: "key",
      owner: { kind: "team", teamId },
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
      const callId = await reserve(team, held);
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

    await settled(team, { costUsd: 10.5, tokens: 100 });
    const early = await settled(team, { costUsd: 2.25, tokens: 20 });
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
    await reserve(team, { costUsd: 5, tokens: 50 });
    // Charged to someone else.
    await settled(
      { rootKind: "key", owner: { kind: "team", teamId: otherTeamId } },
      { costUsd: 7, tokens: 70 },
    );
    await settled(
      { rootKind: "user", owner: { kind: "user", userId: idOf(admin) } },
      { costUsd: 9, tokens: 90 },
    );
    // Another workspace's account under the team's id.
    const elsewhere = await workspace();
    await settled(team, { costUsd: 11, tokens: 110 }, elsewhere.workspaceId);
    // Last month's account of the team.
    await db.insert(budgetAccounts).values({
      id: randomUUID() as never,
      workspaceId,
      ownerKind: "team",
      ownerId: teamId,
      periodStart:
        sql`(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') - interval '1 month')::date` as never,
      spentCostUsd: 999,
      spentTokens: 999,
    });
    await client.query(
      "UPDATE member_teams SET archived_at = now() WHERE id = $1",
      [archivedTeamId],
    );

    const [page] = await readAll(workspaceId);
    const read = page?.find((row) => row.id === teamId);
    if (!read) throw new Error("team not listed");
    const { periodStart } = read.usage;
    const today = new Date().toISOString().slice(0, 10);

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

    expect(page?.map((row) => row.id).sort()).toEqual(
      [teamId, otherTeamId].sort(),
    );
    expect(page?.find((row) => row.id === otherTeamId)?.days).toEqual([
      { date: today, costUsd: 7, tokens: 70 },
    ]);
    // The other workspace reads none of this workspace's teams.
    expect(await readAll(elsewhere.workspaceId)).toEqual([[]]);
  });

  test("past 100 teams the pages, read on by cursor, hold every live team once, by name", async () => {
    const { workspaceId } = await workspace();
    const order: string[] = [];
    for (let i = 0; i < 105; i++) {
      const id = randomUUID();
      order.push(id);
      // Padded, so the database's collation and this order agree.
      const name = `team-${String(i).padStart(3, "0")}`;
      await db.insert(memberTeams).values({ id, name, workspaceId });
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
        limit: { costUsd: null, tokens: null },
        revision: null,
        usage: { costUsd: { spent: 0, reserved: 0, agentStopped: null } },
        days: [],
      });
    }
  });
});
