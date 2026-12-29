import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationCallId,
  type ConversationId,
  conversationCallKeySchema,
  conversationIdSchema,
} from "@werft-ai/contracts";
import {
  createConversationCalls,
  hashConversationCallToken,
  type ProviderUsage,
  priceSettledUsage,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationCalls } from "../conversations/conversation-call-store.ts";
import { settleDeadUnknownBudget } from "../index.ts";
import { saveBudgetLimit } from "../limits/budget-accounts.ts";
import { unknownPriceCallsIn } from "../limits/conversation-calls.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { budgetAccounts, budgetAdjustments } from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

const PRICED = "claude-haiku-4-5";
// Neither price table nor the LiteLLM snapshot names it.
const UNPRICED = "werft-test-model-nothing-prices";
const SIZE = { maxTokens: 256, maxRequestBytes: 4_096 };
const CONNECTION = "conn-messages";
const catalog = {
  connections: {
    [CONNECTION]: {
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
      },
      models: [PRICED, UNPRICED],
    },
  },
} as unknown as Pick<SessionCatalog, "connections">;

const usageOf = (model: string, inputTokens: number): ProviderUsage => ({
  model,
  inputTokens,
  outputTokens: 10,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "unknown",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: false,
});

const micro = (usd: string | number) => Math.round(Number(usd) * 1e6);

// The conversation cost the breakdown reads against what the budget ledger
// spent on the same calls: a call closed with no end and its late report are
// in both, and a timed-out call keeps the cost incomplete.
describe("the breakdown's conversation cost against the budget ledger", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;
  let userId: string;
  let agent: { agentId: string; conversationId: ConversationId };

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [workspaceId, `ws-${workspaceId}`],
    );
    const teamId = randomUUID();
    await client.query(
      "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'team')",
      [teamId, workspaceId],
    );
    userId = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, 'usage-admin@example.com', 'Owner')",
      [userId],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [workspaceId, userId],
    );
    await client.query(
      "INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id) VALUES ($1, $2, 'T0LATE', 'C0LATE')",
      [randomUUID(), workspaceId],
    );
    const agentId = randomUUID();
    await client.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name) VALUES ($1, $2, $3, $4, 'agent')",
      ),
      [agentId, workspaceId, teamId, `agent-${agentId}`],
    );
    const conversationId = conversationIdSchema.parse(randomUUID());
    await client.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', 'T0LATE', 'C0LATE')",
      [conversationId, workspaceId, agentId],
    );
    agent = { agentId, conversationId };
  });

  afterEach(async () => {
    await client.close();
  });

  const store = () => createPostgresConversationCalls(db);

  const limitCost = (costUsd: number) =>
    saveBudgetLimit(
      db,
      workspaceId,
      { kind: "agent", agentId: agent.agentId },
      { costUsd },
    );

  const issue = (model: string) =>
    createConversationCalls({ store: store(), catalog }).issue({
      workspaceId,
      agentId: agent.agentId,
      conversationId: agent.conversationId,
      topicId: null,
      callClass: "m2",
      releaseId: null,
      callKey: conversationCallKeySchema.parse(`${randomUUID()}:m2`),
      attempt: 1,
      root: { kind: "user", userId },
      connectionId: CONNECTION,
      model,
      ...SIZE,
    });

  async function granted(model: string) {
    const issued = await issue(model);
    if (issued.outcome !== "issued") throw new Error(issued.outcome);
    const exchangeId = randomUUID();
    const grant = await store().authorizeAtomic({
      tokenHash: hashConversationCallToken(issued.token),
      exchangeId,
    });
    if (grant.outcome !== "ok") throw new Error(grant.outcome);
    return { callId: issued.callId, exchangeId, model };
  }

  type Call = { callId: ConversationCallId; exchangeId: string; model: string };

  // Priced as the gateway prices it, or at a fixed amount.
  const report = (call: Call, inputTokens: number, costUsd?: number) =>
    store().settleAtomic({
      callId: call.callId,
      exchangeId: call.exchangeId,
      usage: usageOf(call.model, inputTokens),
      priceFor: (row) =>
        costUsd === undefined
          ? priceSettledUsage(
              usageOf(call.model, inputTokens),
              row.requestModel,
              row.network,
            )
          : { costUsd, pricedBy: "table" },
    });

  // In flight past the lease with no report, and closed a day after its end
  // was marked unknown, at what it held.
  async function closedUnknown(model: string) {
    const call = await granted(model);
    await client.query(
      "UPDATE conversation_calls SET started_at = now() - interval '1 day' WHERE id = $1",
      [call.callId],
    );
    await store().markUnknown({ limit: 1_000, dryRun: false });
    await client.query(
      "UPDATE budget_reservations SET unknown_at = now() - interval '25 hours' WHERE call_id = $1",
      [call.callId],
    );
    expect(
      await settleDeadUnknownBudget(db, { limit: 10, dryRun: false }),
    ).toMatchObject([{ callId: call.callId, callKind: "conversation" }]);
    return call;
  }

  const period = () => ({
    since: new Date(Date.now() - 86_400_000),
    until: new Date(Date.now() + 86_400_000),
  });

  const conversation = async () => {
    const record = await createPostgresUsageReader(db).usageBreakdown(
      { kind: "installation" },
      period(),
      "agent",
    );
    const figures = record.totals.conversation;
    if (!figures) throw new Error("no conversation figures");
    return {
      cost: micro(figures.costUsd),
      incomplete: figures.incompleteCallCount,
      calls: figures.callCount,
    };
  };

  // The series and the people read the calls as the breakdown does.
  const seriesAndPeople = async () => {
    const reader = createPostgresUsageReader(db);
    const series = await reader.usageSeries(
      { kind: "installation" },
      period(),
      "day",
    );
    const people = await reader.usagePeople({ ownerId: workspaceId }, period());
    return {
      series: series.buckets.reduce(
        (sum, b) => sum + micro(b.conversationCostUsd),
        0,
      ),
      seriesIncomplete: series.buckets.reduce(
        (sum, b) => sum + b.conversationIncompleteCallCount,
        0,
      ),
      people: micro(people.totals.costUsd),
      peopleIncomplete: people.totals.incompleteCallCount,
    };
  };

  const ledger = async () => {
    const rows = await db
      .select({
        cost: sql<string>`sum(${budgetAccounts.spentCostUsd})::text`,
        tokens: sql<string>`sum(${budgetAccounts.spentTokens})::text`,
      })
      .from(budgetAccounts)
      .where(eq(budgetAccounts.workspaceId, workspaceId));
    return {
      cost: micro(rows[0]?.cost ?? 0),
      tokens: Number(rows[0]?.tokens ?? 0),
    };
  };

  test("a call closed with no report costs what the ledger charged; its late report then replaces that on both sides", async () => {
    await limitCost(10);
    const settled = await granted(PRICED);
    expect(await report(settled, 100, 0.002)).toMatchObject({
      outcome: "settled",
    });
    const closed = await closedUnknown(PRICED);
    const { cost: charged } = await ledger();
    expect(charged).toBeGreaterThan(2_000);
    expect(await conversation()).toEqual({
      cost: charged,
      incomplete: 0,
      calls: 2,
    });
    expect(await seriesAndPeople()).toEqual({
      series: charged,
      seriesIncomplete: 0,
      people: charged,
      peopleIncomplete: 0,
    });

    expect(await report(closed, 300, 0.005)).toMatchObject({
      outcome: "settled",
    });
    const [adjustment] = await db
      .select()
      .from(budgetAdjustments)
      .where(eq(budgetAdjustments.callId, closed.callId));
    expect(micro(adjustment?.reportedCostUsd ?? 0)).toBe(5_000);
    expect(await conversation()).toEqual({
      cost: 7_000,
      incomplete: 0,
      calls: 2,
    });
    expect((await ledger()).cost).toBe(7_000);
    expect(await seriesAndPeople()).toEqual({
      series: 7_000,
      seriesIncomplete: 0,
      people: 7_000,
      peopleIncomplete: 0,
    });

    // The same report again adjusts nothing more, on either side.
    expect(await report(closed, 300, 0.005)).toMatchObject({
      outcome: "already_settled",
    });
    expect((await conversation()).cost).toBe(7_000);
    expect((await ledger()).cost).toBe(7_000);
  });

  test("a late report of unknown price on a closed call: no amount on either side, its tokens on the limit of unknown price", async () => {
    await limitCost(10);
    const settled = await granted(PRICED);
    await report(settled, 100, 0.002);
    // Asked for a priced model; the late answer names one nothing prices.
    const closed = { ...(await closedUnknown(PRICED)), model: UNPRICED };
    const before = await ledger();
    expect(await report(closed, 300)).toMatchObject({
      outcome: "settled",
      pricedBy: "unknown",
    });
    // Its amount is unknown: in no sum, and the cost is no less complete
    // than a settled call of unknown price leaves it.
    expect(await conversation()).toEqual({
      cost: 2_000,
      incomplete: 0,
      calls: 2,
    });
    // Whose calls they are says how many of them that is.
    const { people, totals } = await createPostgresUsageReader(db).usagePeople(
      { ownerId: workspaceId },
      period(),
    );
    const asked = {
      callCount: 2,
      costUsd: "0.002000",
      incompleteCallCount: 0,
      unknownPriceCallCount: 1,
    };
    expect(people).toEqual([{ userId, label: "Owner", ...asked }]);
    expect(totals).toEqual(asked);
    // What the close charged from the priced reserve gives way to the
    // report: its amount is unknown, so in no sum.
    expect(before.cost).toBeGreaterThan(2_000);
    expect((await ledger()).cost).toBe(2_000);
    // Marked unknown: one call, which refuses the account's next call.
    const [account] = await db
      .select({ id: budgetAccounts.id })
      .from(budgetAccounts)
      .where(eq(budgetAccounts.workspaceId, workspaceId));
    expect(
      await unknownPriceCallsIn(
        db,
        account?.id ?? null,
        agent.agentId,
        new Date(),
      ),
    ).toBe(1);
  });

  test("the budget judges by the adjustment too: a closed call's late report past the limit refuses the next call", async () => {
    // Room for two calls' reserves ($0.056832 each), not for one on top of $0.07.
    await limitCost(0.12);
    const closed = await closedUnknown(PRICED);
    const fits = await issue(PRICED);
    if (fits.outcome !== "issued") throw new Error(fits.outcome);
    expect(await store().giveUpAtomic({ callId: fits.callId })).toEqual({
      outcome: "released",
    });
    await report(closed, 300, 0.07);
    expect((await ledger()).cost).toBe(70_000);
    expect((await conversation()).cost).toBe(70_000);
    expect(await issue(PRICED)).toMatchObject({
      outcome: "refused",
      by: "budget",
    });
  });

  test("a timed-out call keeps the cost incomplete until a late report settles it", async () => {
    const call = await granted(PRICED);
    expect(await store().giveUpAtomic({ callId: call.callId })).toEqual({
      outcome: "timed_out",
    });
    expect(await conversation()).toEqual({ cost: 0, incomplete: 1, calls: 1 });
    await report(call, 100, 0.003);
    expect(await conversation()).toEqual({
      cost: 3_000,
      incomplete: 0,
      calls: 1,
    });
  });
});
