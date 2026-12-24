import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetAmount, BudgetChoice } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  budgetAccounts,
  budgetAdjustments,
  budgetReservations,
  conversationCalls,
  installationConfig,
  providerUsage,
  sessions,
} from "../schema.ts";
import { usageEstimated } from "../sessions/index.ts";
import { createBudgetLedger } from "../testing/budget-ledger.ts";
import { budgetUsageOf as usageWith } from "./budget-accounts.ts";
import {
  BUDGET_TIME_ZONE_CHANGE_KEY,
  BUDGET_TIME_ZONE_KEY,
} from "./budget-month.ts";

const budgetUsageOf = (
  db: Database,
  workspaceId: string,
  owner: Parameters<typeof usageWith>[2],
  limit: Parameters<typeof usageWith>[3],
) => usageWith(db, workspaceId, owner, limit, usageEstimated);

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Sessions, attempts, agents and workspaces are not under test; skip
  // their foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterEach(async () => {
  await client.close();
});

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

const workspaceId = crypto.randomUUID();

function thisMonth(): string {
  const now = new Date();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${now.getUTCFullYear()}-${month}-01`;
}

function newTeam() {
  const owner = { kind: "team" as const, teamId: crypto.randomUUID() };
  const choice: BudgetChoice = { rootKind: "key", owner };
  return { owner, choice };
}

// A call charged to the team's account through the ledger; left running
// (held, not charged) unless settled.
async function charge(
  choice: BudgetChoice,
  amount: BudgetAmount,
  settled = true,
): Promise<{ callId: string; accountId: string }> {
  const ledger = createBudgetLedger(db);
  const callId = crypto.randomUUID();
  const reserved = await ledger.reserve({
    callId,
    workspaceId,
    choice,
    reserve: amount,
    unmetered: false,
  });
  if (reserved.outcome !== "reserved" || reserved.accountId === null)
    throw new Error(`not reserved: ${JSON.stringify(reserved)}`);
  if (settled)
    expect(await ledger.settle({ callId, actual: amount })).toBe("settled");
  return { callId, accountId: reserved.accountId };
}

// The session call's usage row, as the proxy's report records it.
async function sessionCall(
  exchangeId: string,
  input: { costUsd: number; estimated: boolean; preview?: boolean },
) {
  const sessionId = crypto.randomUUID();
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: workspaceId,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    preview: input.preview ?? false,
  });
  await db.insert(providerUsage).values({
    exchangeId,
    sessionId,
    attemptId: `att-${crypto.randomUUID()}`,
    model: "claude-sonnet-5",
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    estimated: input.estimated,
    costUsd: input.costUsd,
    pricedBy: "table",
  });
}

describe("a team's budget usage this month, read from its ledger account", () => {
  test("a $100 limit with $83.20 spent, $3.20 of it estimated: 83.2 spent, 1 estimated call, the agent's own work stopped", async () => {
    const { owner, choice } = newTeam();
    const reported = await charge(choice, { costUsd: 80, tokens: 1000 });
    await sessionCall(reported.callId, { costUsd: 80, estimated: false });
    const estimated = await charge(choice, { costUsd: 3.2, tokens: 50 });
    await sessionCall(estimated.callId, { costUsd: 3.2, estimated: true });

    expect(
      await budgetUsageOf(db, workspaceId, owner, {
        costUsd: 100,
        tokens: null,
      }),
    ).toEqual({
      periodStart: thisMonth(),
      timeZone: "UTC",
      agentStopPercent: 80,
      estimatedCallCount: 1,
      costUsd: { spent: 83.2, reserved: 0, agentStopped: true, stopped: false },
      convertedCostUsd: 0,
      convertedInWorkspace: false,
      tokens: { spent: 1050, reserved: 0, agentStopped: null, stopped: null },
    });
  });

  test("the usage names the budget time zone that cut the month", async () => {
    const { owner } = newTeam();
    await db
      .insert(installationConfig)
      .values({ key: BUDGET_TIME_ZONE_KEY, value: "Asia/Seoul" });

    const usage = await budgetUsageOf(db, workspaceId, owner, {
      costUsd: 100,
      tokens: null,
    });

    expect(usage.timeZone).toBe("Asia/Seoul");
  });

  test("in the month a change takes over, the usage names the zone whose 1st began it", async () => {
    const { owner } = newTeam();
    const usageAt = (iso: string) =>
      at(iso, async () => {
        const { periodStart, timeZone } = await budgetUsageOf(
          db,
          workspaceId,
          owner,
          { costUsd: 100, tokens: null },
        );
        return { periodStart, timeZone };
      });
    // UTC to Asia/Seoul (east), saved May 17th: June began at 00:00 June 1st UTC.
    await db.insert(installationConfig).values([
      { key: BUDGET_TIME_ZONE_KEY, value: "Asia/Seoul" },
      {
        key: BUDGET_TIME_ZONE_CHANGE_KEY,
        value: { previous: "UTC", applies_from: "2026-06-01T00:00:00.000Z" },
      },
    ]);
    expect(await usageAt("2026-06-10T00:00:00.000Z")).toEqual({
      periodStart: "2026-06-01",
      timeZone: "UTC",
    });
    expect(await usageAt("2026-07-10T00:00:00.000Z")).toEqual({
      periodStart: "2026-07-01",
      timeZone: "Asia/Seoul",
    });
    // Asia/Seoul to UTC (west), saved June 10th: past the change, June's
    // tail began at 00:00 June 1st in Seoul.
    await db.delete(installationConfig);
    await db.insert(installationConfig).values([
      { key: BUDGET_TIME_ZONE_KEY, value: "UTC" },
      {
        key: BUDGET_TIME_ZONE_CHANGE_KEY,
        value: {
          previous: "Asia/Seoul",
          applies_from: "2026-06-30T15:00:00.000Z",
        },
      },
    ]);
    expect(await usageAt("2026-06-30T20:00:00.000Z")).toEqual({
      periodStart: "2026-06-01",
      timeZone: "Asia/Seoul",
    });
  });

  test("$70 spent is under 80% of $100, but $15 held by a running call takes the stop past it", async () => {
    const { owner, choice } = newTeam();
    await charge(choice, { costUsd: 70, tokens: 10 });
    await charge(choice, { costUsd: 15, tokens: 10 }, false);

    expect(
      await budgetUsageOf(db, workspaceId, owner, {
        costUsd: 100,
        tokens: 1_000_000,
      }),
    ).toMatchObject({
      costUsd: { spent: 70, reserved: 15, agentStopped: true },
      tokens: { spent: 10, reserved: 10, agentStopped: false },
    });
  });

  test("$70 spent and nothing held stays under the stop", async () => {
    const { owner, choice } = newTeam();
    await charge(choice, { costUsd: 70, tokens: 10 });

    expect(
      (
        await budgetUsageOf(db, workspaceId, owner, {
          costUsd: 100,
          tokens: null,
        })
      ).costUsd,
    ).toEqual({ spent: 70, reserved: 0, agentStopped: false, stopped: false });
  });

  test("a part with no limit has spent alone: no stop is judged on it", async () => {
    const { owner, choice } = newTeam();
    await charge(choice, { costUsd: 12.5, tokens: 300 });

    expect(
      await budgetUsageOf(db, workspaceId, owner, {
        costUsd: null,
        tokens: null,
      }),
    ).toMatchObject({
      costUsd: { spent: 12.5, reserved: 0, agentStopped: null },
      tokens: { spent: 300, reserved: 0, agentStopped: null },
    });
  });

  test("a preview session's call charged to the team is in the total", async () => {
    const { owner, choice } = newTeam();
    const preview = await charge(choice, { costUsd: 12.5, tokens: 100 });
    await sessionCall(preview.callId, {
      costUsd: 12.5,
      estimated: false,
      preview: true,
    });
    const run = await charge(choice, { costUsd: 7.5, tokens: 100 });
    await sessionCall(run.callId, { costUsd: 7.5, estimated: false });

    expect(
      await budgetUsageOf(db, workspaceId, owner, {
        costUsd: 100,
        tokens: null,
      }),
    ).toMatchObject({
      costUsd: { spent: 20, reserved: 0, agentStopped: false },
      tokens: { spent: 200 },
    });
  });

  test("last month's account is not read: with no row this month the team has spent nothing", async () => {
    const { owner } = newTeam();
    await db.insert(budgetAccounts).values({
      id: crypto.randomUUID() as never,
      workspaceId,
      ownerKind: "team",
      ownerId: owner.teamId,
      periodStart:
        sql`(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') - interval '1 month')::date` as never,
      spentCostUsd: 999,
      spentTokens: 999,
    });

    expect(
      await budgetUsageOf(db, workspaceId, owner, {
        costUsd: 100,
        tokens: 100,
      }),
    ).toEqual({
      periodStart: thisMonth(),
      timeZone: "UTC",
      agentStopPercent: 80,
      estimatedCallCount: 0,
      costUsd: { spent: 0, reserved: 0, agentStopped: false, stopped: false },
      convertedCostUsd: 0,
      convertedInWorkspace: false,
      tokens: { spent: 0, reserved: 0, agentStopped: false, stopped: false },
    });
  });

  test("estimated calls: the reconciler's estimate with no late report and a conversation call's estimated usage count; a late report or a reported usage does not", async () => {
    const { owner, choice } = newTeam();
    const { accountId } = await charge(choice, { costUsd: 1, tokens: 10 });
    const resolved = (callId: string) =>
      db.insert(budgetReservations).values({
        callId,
        workspaceId,
        accountId: accountId as never,
        rootKind: "key",
        unmetered: false,
        costUsd: 1,
        tokens: 10,
        state: "resolved",
        settledCostUsd: 1,
        settledTokens: 10,
        endedAt: new Date(),
        resolution: "estimated",
      });
    const settled = (callId: string) =>
      db.insert(budgetReservations).values({
        callId,
        workspaceId,
        accountId: accountId as never,
        rootKind: "key",
        unmetered: false,
        costUsd: 1,
        tokens: 10,
        state: "settled",
        settledCostUsd: 1,
        settledTokens: 10,
        endedAt: new Date(),
      });
    const conversationCall = (id: string, estimated: boolean) =>
      db.insert(conversationCalls).values({
        id: id as never,
        workspaceId,
        agentId: crypto.randomUUID(),
        tokenHash: Buffer.from(id),
        rootKind: "key",
        connectionId: "anthropic",
        path: "/v1/messages",
        model: "claude-sonnet-5",
        maxTokens: 1024,
        maxRequestBytes: 4096,
        state: "settled",
        exchangeId: crypto.randomUUID(),
        expiresAt: new Date(),
        startedAt: new Date(),
        endedAt: new Date(),
        usage: {
          model: "claude-sonnet-5",
          inputTokens: 10,
          outputTokens: 0,
          cacheCreationInputTokens: 0,
          cacheCreation1hInputTokens: 0,
          cacheReadInputTokens: 0,
          speed: "standard",
          inferenceGeo: "unknown",
          webSearchRequests: 0,
          webFetchRequests: 0,
          codeExecutionRequests: 0,
          estimated,
        },
        costUsd: 1,
        tokens: 10,
      });

    const estimate = crypto.randomUUID();
    await resolved(estimate);
    const reportedLate = crypto.randomUUID();
    await resolved(reportedLate);
    await db.insert(budgetAdjustments).values({
      callId: reportedLate,
      workspaceId,
      accountId: accountId as never,
      reportedCostUsd: 2,
      reportedTokens: 20,
      costUsd: 1,
      tokens: 10,
    });
    const talkEstimated = crypto.randomUUID();
    await settled(talkEstimated);
    await conversationCall(talkEstimated, true);
    const talkReported = crypto.randomUUID();
    await settled(talkReported);
    await conversationCall(talkReported, false);

    expect(
      (
        await budgetUsageOf(db, workspaceId, owner, {
          costUsd: null,
          tokens: null,
        })
      ).estimatedCallCount,
    ).toBe(2);
  });
});
