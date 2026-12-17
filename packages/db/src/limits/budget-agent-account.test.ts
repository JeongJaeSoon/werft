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
