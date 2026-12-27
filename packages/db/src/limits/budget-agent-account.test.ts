import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetAccountId } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { budgetAccounts, budgetLimits } from "../schema.ts";
import {
  budgetLimitOf,
  budgetLimitRowOf,
  reserveBudgetIn,
  saveBudgetLimit,
} from "./budget-accounts.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId}`],
  );
});

afterEach(async () => {
  await client.close();
});

test("an agent's limit row and month account are kept and read back", async () => {
  const agentId = randomUUID();
  const accountId = randomUUID() as BudgetAccountId;

  await db.insert(budgetLimits).values({
    workspaceId,
    subject: "agent",
    subjectId: agentId,
    costUsd: 12.5,
    tokens: 2_000_000,
  });
  await db.insert(budgetAccounts).values({
    id: accountId,
    workspaceId,
    ownerKind: "agent",
    ownerId: agentId,
    periodStart: "2026-12-01",
    spentCostUsd: 3.25,
    spentTokens: 4_000,
    reservedCostUsd: 0.5,
    reservedTokens: 600,
  });

  expect(
    await db
      .select({
        subject: budgetLimits.subject,
        subjectId: budgetLimits.subjectId,
        costUsd: budgetLimits.costUsd,
        tokens: budgetLimits.tokens,
      })
      .from(budgetLimits)
      .where(eq(budgetLimits.workspaceId, workspaceId)),
  ).toEqual([
    { subject: "agent", subjectId: agentId, costUsd: 12.5, tokens: 2_000_000 },
  ]);
  expect(
    await db
      .select({
        ownerKind: budgetAccounts.ownerKind,
        ownerId: budgetAccounts.ownerId,
        periodStart: budgetAccounts.periodStart,
        spentCostUsd: budgetAccounts.spentCostUsd,
        spentTokens: budgetAccounts.spentTokens,
        reservedCostUsd: budgetAccounts.reservedCostUsd,
        reservedTokens: budgetAccounts.reservedTokens,
      })
      .from(budgetAccounts)
      .where(
        and(
          eq(budgetAccounts.workspaceId, workspaceId),
          eq(budgetAccounts.ownerKind, "agent"),
        ),
      ),
  ).toEqual([
    {
      ownerKind: "agent",
      ownerId: agentId,
      periodStart: "2026-12-01",
      spentCostUsd: 3.25,
      spentTokens: 4_000,
      reservedCostUsd: 0.5,
      reservedTokens: 600,
    },
  ]);
});

test("an agent's account is held to the agent's own limit row, not the person default", async () => {
  const agentId = randomUUID();
  const agent = { kind: "agent", agentId } as const;
  await saveBudgetLimit(db, workspaceId, agent, { costUsd: 1 });
  await db.insert(budgetLimits).values({
    workspaceId,
    subject: "person_default",
    costUsd: 1_000,
    tokens: null,
  });
  expect(await budgetLimitRowOf(db, workspaceId, agent)).toMatchObject({
    limit: { costUsd: 1 },
  });
  expect(await budgetLimitOf(db, workspaceId, agent)).toEqual({ costUsd: 1 });
  const reserveOf = (costUsd: number) =>
    reserveBudgetIn(db, {
      callId: randomUUID(),
      workspaceId,
      choice: { rootKind: "user", owner: agent },
      reserve: { costUsd, tokens: 10 },
      unmetered: false,
    });

  const held = await reserveOf(0.75);
  if (held.outcome !== "reserved" || held.accountId === null) {
    throw new Error(`not held on an account: ${held.outcome}`);
  }
  expect(await reserveOf(0.5)).toMatchObject({ outcome: "refused" });
  const [account] = await db
    .select({
      id: budgetAccounts.id,
      ownerKind: budgetAccounts.ownerKind,
      ownerId: budgetAccounts.ownerId,
      reservedCostUsd: budgetAccounts.reservedCostUsd,
    })
    .from(budgetAccounts)
    .where(eq(budgetAccounts.workspaceId, workspaceId));
  expect(account).toEqual({
    id: held.accountId,
    ownerKind: "agent",
    ownerId: agentId,
    reservedCostUsd: 0.75,
  });
});

test("a person's account from before agents had accounts is held to no limit, whatever rows a person once had", async () => {
  const userId = randomUUID();
  await db.insert(budgetLimits).values([
    { workspaceId, subject: "user", subjectId: userId, costUsd: 0, tokens: 0 },
    { workspaceId, subject: "person_default", costUsd: 0, tokens: 0 },
  ]);
  expect(
    await budgetLimitOf(db, workspaceId, { kind: "user", userId }),
  ).toBeNull();
});

test("an owner kind the ledger does not know is an error, never no limit", async () => {
  await expect(
    budgetLimitOf(db, workspaceId, {
      kind: "robot",
      robotId: randomUUID(),
    } as never),
  ).rejects.toThrow("budget limit of unknown subject: robot");
});

test("an amount that is no amount is not saved", async () => {
  const agent = { kind: "agent", agentId: randomUUID() } as const;
  await saveBudgetLimit(db, workspaceId, agent, { costUsd: 5 });
  for (const costUsd of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await expect(
      saveBudgetLimit(db, workspaceId, agent, { costUsd }),
    ).rejects.toThrow(RangeError);
  }
  expect((await budgetLimitRowOf(db, workspaceId, agent))?.limit.costUsd).toBe(
    5,
  );
});

test("a budget is saved and read with the tokens column gone, as the next release leaves it", async () => {
  const agent = { kind: "agent", agentId: randomUUID() } as const;
  await client.query("ALTER TABLE budget_limits DROP COLUMN tokens");
  for (const costUsd of [5, 7]) {
    await saveBudgetLimit(db, workspaceId, agent, { costUsd });
    expect(await budgetLimitOf(db, workspaceId, agent)).toEqual({ costUsd });
  }
});

test("an agent's limit row needs the agent's id, as a team's does", async () => {
  await expect(
    client.query(
      "INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd) VALUES ($1, 'agent', NULL, 10)",
      [workspaceId],
    ),
  ).rejects.toThrow("budget_limits_subject_id_check");
});

test("a kind the ledger does not know is refused by both tables", async () => {
  await expect(
    client.query(
      "INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd) VALUES ($1, 'robot', $2, 10)",
      [workspaceId, randomUUID()],
    ),
  ).rejects.toThrow("budget_limits_subject_check");
  await expect(
    client.query(
      "INSERT INTO budget_accounts (id, workspace_id, owner_kind, owner_id, period_start) VALUES ($1, $2, 'robot', $3, '2026-12-01')",
      [randomUUID(), workspaceId, randomUUID()],
    ),
  ).rejects.toThrow("budget_accounts_owner_kind_check");
});
