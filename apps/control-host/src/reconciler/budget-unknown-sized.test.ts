import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type BudgetAccountId,
  type ConversationCallClass,
  type ConversationCallId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  budgetAccounts,
  budgetAdjustments,
  budgetReservations,
  conversationCalls,
  createPostgresConversationCalls,
  type Database,
  PROVIDER_CALL_MAX_MS,
  saveBudgetLimit,
  settleDeadUnknownBudget,
} from "@werft-ai/db";
import { withAdminTeam } from "@werft-ai/db/testing/fixture-agent";
import {
  chargeSettledUsage,
  conversationCallReserve,
  hashConversationCallToken,
  type ProviderUsage,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";

const MODEL = "claude-haiku-4-5";
const LIMITS = { model: MODEL, maxTokens: 256, maxRequestBytes: 4_096 };
const RESERVE = conversationCallReserve(LIMITS);
const CONNECTION = "conn-messages";
const PAST_MAX = `${PROVIDER_CALL_MAX_MS + 60_000} milliseconds`;

function usage(inputTokens: number, outputTokens: number): ProviderUsage {
  return {
    model: MODEL,
    inputTokens,
    outputTokens,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    speed: "unknown",
    inferenceGeo: "unknown",
    webSearchRequests: 0,
    webFetchRequests: 0,
    codeExecutionRequests: 0,
    estimated: true,
  };
}

// A quarter of the request's 4,096 bytes in, nothing out, priced as a report.
const ESTIMATE_TOKENS = 1_024;
const ESTIMATE_COST = chargeSettledUsage(usage(ESTIMATE_TOKENS, 0), {
  unmetered: false,
  network: "public",
  requestModel: MODEL,
  rates: {},
}).costUsd;

/**
 * A conversation call of no turn whose issue sized it to its one request (an
 * m1 judgment, a summary) and whose end is unknown: the reconciler settles it
 * at a quarter of its request's bytes in and nothing out, as estimated, once
 * its lease and PROVIDER_CALL_MAX_MS passed. Any other call of no turn keeps
 * its hold for an operator.
 */
describe("a sized conversation call of no turn, of unknown end", () => {
  let pool: PGlite;
  let db: Database;
  let workspaceId: string;
  const TEAM = "T0SIZED";
  const CHANNEL = "C0SIZED";

  beforeAll(async () => {
    pool = await migratedPGlite();
    db = drizzle(pool, { schema }) as unknown as Database;
    workspaceId = crypto.randomUUID();
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'Sized')",
      [workspaceId, `ws-${workspaceId}`],
    );
    await pool.query(
      "INSERT INTO channel_contexts (id, workspace_id, team_id, channel_id) VALUES ($1, $2, $3, $4)",
      [crypto.randomUUID(), workspaceId, TEAM, CHANNEL],
    );
  }, 60_000);

  afterAll(async () => {
    await pool.close();
  });

  const store = () => createPostgresConversationCalls(db);
  const settle = (unknownEnded?: () => Promise<void>) =>
    settleDeadUnknownBudget(db, {
      limit: 1_000,
      dryRun: false,
      ...(unknownEnded === undefined ? {} : { unknownEnded }),
    });

  const reservationOf = async (callId: string) =>
    (
      await db
        .select()
        .from(budgetReservations)
        .where(eq(budgetReservations.callId, callId))
    )[0];
  const accountOf = async (callId: string) => {
    const accountId = (await reservationOf(callId))?.accountId;
    if (!accountId) throw new Error("no reservation on an account");
    const [account] = await db
      .select()
      .from(budgetAccounts)
      .where(eq(budgetAccounts.id, accountId as BudgetAccountId));
    if (!account) throw new Error("no account");
    return account;
  };
  const callState = async (callId: ConversationCallId) =>
    (
      await db
        .select({ state: conversationCalls.state })
        .from(conversationCalls)
        .where(eq(conversationCalls.id, callId))
    )[0]?.state;
  const receiptsOf = async (callId: string) =>
    (
      await pool.query<{ result: Record<string, unknown> }>(
        "SELECT result FROM receipts WHERE operation = 'resolve_unknown_budget' AND result->>'call_id' = $1",
        [callId],
      )
    ).rows;

  /**
   * An agent's own call of `callClass`, issued with no turn and held on its
   * team's account (a team of its own, so no other call moves that account),
   * granted, started `startedAgo` ago, and left with its end unknown: timed
   * out, as its caller gives it up, or still in flight, as the lease marks it.
   */
  async function sizedCall(input: {
    callClass: ConversationCallClass;
    startedAgo?: string;
    inFlight?: boolean;
    unmetered?: boolean;
  }) {
    const teamId = crypto.randomUUID();
    await pool.query(
      "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, $3)",
      [teamId, workspaceId, `team-${teamId}`],
    );
    await saveBudgetLimit(
      db,
      workspaceId,
      { kind: "team", teamId },
      { costUsd: null, tokens: 10_000_000 },
    );
    const agentId = crypto.randomUUID();
    await pool.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name) VALUES ($1, $2, $3, $4, 'agent')",
      ),
      [agentId, workspaceId, teamId, `agent-${agentId}`],
    );
    const conversationId = conversationIdSchema.parse(crypto.randomUUID());
    await pool.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
      [conversationId, workspaceId, agentId, TEAM, CHANNEL],
    );
    const tokenHash = hashConversationCallToken(crypto.randomUUID());
    const callId = conversationCallIdSchema.parse(crypto.randomUUID());
    const issued = await store().issueAtomic({
      callId,
      tokenHash,
      workspaceId,
      agentId,
      conversationId,
      topicId: null,
      callClass: input.callClass,
      releaseId: null,
      callKey: conversationCallKeySchema.parse(
        `${crypto.randomUUID()}:${input.callClass}`,
      ),
      attempt: 1,
      root: { kind: "none" },
      connectionId: CONNECTION,
      path: "/v1/messages",
      ...LIMITS,
      reserve: { costUsd: RESERVE.costUsd, tokens: RESERVE.tokens },
      unmetered: input.unmetered ?? false,
      pricedBy: "table",
      ttlMs: 120_000,
    });
    expect(issued.outcome).toBe("issued");
    const exchangeId = crypto.randomUUID();
    const granted = await store().authorizeAtomic({ tokenHash, exchangeId });
    expect(granted.outcome).toBe("ok");
    await pool.query(
      "UPDATE conversation_calls SET started_at = now() - $2::interval WHERE id = $1",
      [callId, input.startedAgo ?? PAST_MAX],
    );
    if (input.inFlight) {
      await store().markUnknown({ limit: 1_000, dryRun: false });
    } else {
      expect(await store().giveUpAtomic({ callId })).toEqual({
        outcome: "timed_out",
      });
    }
    const held = await reservationOf(callId);
    expect(held?.unknownAt).not.toBeNull();
    expect(held?.tokens).toBe(RESERVE.tokens);
    return { callId, exchangeId };
  }

  test("an m1 call is settled at a quarter of its request's bytes in and nothing out; its account moves by exactly that", async () => {
    expect(ESTIMATE_COST).toBeGreaterThan(0);
    expect(ESTIMATE_COST).toBeLessThan(RESERVE.costUsd);
    const call = await sizedCall({ callClass: "m1" });
    const before = await accountOf(call.callId);
    const lines = await settle();
    expect(lines).toContainEqual({
      callId: call.callId,
      callKind: "conversation",
      accountId: before.id,
      charged: { costUsd: ESTIMATE_COST, tokens: ESTIMATE_TOKENS },
      receiptId: expect.any(String),
    });
    expect(await reservationOf(call.callId)).toMatchObject({
      state: "resolved",
      resolution: "estimated",
      settledCostUsd: ESTIMATE_COST,
      settledTokens: ESTIMATE_TOKENS,
    });
    const after = await accountOf(call.callId);
    expect(after.reservedTokens).toBe(before.reservedTokens - RESERVE.tokens);
    expect(after.spentTokens).toBe(before.spentTokens + ESTIMATE_TOKENS);
    expect(after.reservedCostUsd).toBeCloseTo(
      before.reservedCostUsd - RESERVE.costUsd,
      6,
    );
    expect(after.spentCostUsd).toBeCloseTo(
      before.spentCostUsd + ESTIMATE_COST,
      6,
    );
    expect(await callState(call.callId)).toBe("resolved");
    const [receipt, ...more] = await receiptsOf(call.callId);
    expect(more).toHaveLength(0);
    expect(receipt?.result).toMatchObject({
      call_kind: "conversation",
      conversation_turn_id: null,
      resolution: "estimated",
      by: "reconciler",
      held_tokens: RESERVE.tokens,
      charged_tokens: ESTIMATE_TOKENS,
    });
    expect(
      (await settle()).filter((line) => line.callId === call.callId),
    ).toEqual([]);
  });

  test("an unmetered m1 call is settled at its tokens and no cost", async () => {
    const call = await sizedCall({ callClass: "m1", unmetered: true });
    await settle();
    expect(await reservationOf(call.callId)).toMatchObject({
      resolution: "estimated",
      settledCostUsd: 0,
      settledTokens: ESTIMATE_TOKENS,
    });
  });

  test("a summary call is settled the same way, and an m1 call still in flight too, told in its transaction", async () => {
    const summary = await sizedCall({ callClass: "summary" });
    const inFlight = await sizedCall({ callClass: "m1", inFlight: true });
    expect(await callState(inFlight.callId)).toBe("in_flight");
    let told = 0;
    await settle(async () => {
      told += 1;
    });
    expect(told).toBe(1);
    for (const call of [summary, inFlight]) {
      expect(await reservationOf(call.callId)).toMatchObject({
        resolution: "estimated",
        settledTokens: ESTIMATE_TOKENS,
      });
      expect(await callState(call.callId)).toBe("resolved");
    }
  });

  test("a call started within PROVIDER_CALL_MAX_MS, an m2 call of no turn, and a row of no class keep the hold", async () => {
    const recent = await sizedCall({
      callClass: "m1",
      startedAgo: "10 minutes",
    });
    // An m2 call's turn deleted: its max_request_bytes is a cap, not its bytes.
    const turnless = await sizedCall({ callClass: "m2" });
    // Issued by an image from before call classes.
    const unclassed = await sizedCall({ callClass: "summary" });
    await pool.query(
      "UPDATE conversation_calls SET call_class = NULL, call_key = NULL, attempt = NULL, conversation_id = NULL, topic_id = NULL, release_id = NULL WHERE id = $1",
      [unclassed.callId],
    );
    await settle();
    for (const call of [recent, turnless, unclassed]) {
      expect(await reservationOf(call.callId)).toMatchObject({
        state: "reserved",
        resolution: null,
      });
      expect(await callState(call.callId)).toBe("timed_out");
      expect(await receiptsOf(call.callId)).toHaveLength(0);
    }
  });

  test("a late report replaces the estimate with what it says, once", async () => {
    const call = await sizedCall({ callClass: "m1" });
    await settle();
    const before = await accountOf(call.callId);
    const report = () =>
      store().settleAtomic({
        callId: call.callId,
        exchangeId: call.exchangeId,
        usage: { ...usage(5, 5), speed: "standard", estimated: false },
        priceFor: () => ({ costUsd: 0.001, pricedBy: "table" }),
      });
    expect((await report()).outcome).toBe("settled");
    expect((await report()).outcome).toBe("already_settled");
    const after = await accountOf(call.callId);
    expect(after.spentTokens).toBe(before.spentTokens + 10 - ESTIMATE_TOKENS);
    expect(after.spentCostUsd).toBeCloseTo(
      before.spentCostUsd + 0.001 - ESTIMATE_COST,
      6,
    );
    expect(after.reservedTokens).toBe(before.reservedTokens);
    const adjustments = await db
      .select()
      .from(budgetAdjustments)
      .where(eq(budgetAdjustments.callId, call.callId));
    expect(adjustments).toHaveLength(1);
    expect((await reservationOf(call.callId))?.resolution).toBe("estimated");
  });

  test("a dry run says the same charge and changes nothing", async () => {
    const call = await sizedCall({ callClass: "summary" });
    const before = await accountOf(call.callId);
    const lines = await settleDeadUnknownBudget(db, {
      limit: 1_000,
      dryRun: true,
    });
    expect(lines).toContainEqual({
      callId: call.callId,
      callKind: "conversation",
      accountId: before.id,
      charged: { costUsd: ESTIMATE_COST, tokens: ESTIMATE_TOKENS },
      receiptId: null,
    });
    expect((await reservationOf(call.callId))?.state).toBe("reserved");
    expect(await accountOf(call.callId)).toEqual(before);
    expect(await receiptsOf(call.callId)).toHaveLength(0);
  });
});
