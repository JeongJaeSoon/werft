import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  type BudgetRoot,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  conversationCallReserve,
  createConversationCalls,
  hashConversationCallToken,
  type ProviderUsage,
  priceSettledUsage,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { reserveBudgetIn, saveBudgetLimit } from "./limits/budget-accounts.ts";
import { createPostgresConversationCalls } from "./limits/conversation-calls.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  budgetAccounts,
  budgetReservations,
  conversationCalls,
  conversations,
  conversationTopics,
  conversationTurnPermits,
  memberTeams,
} from "./schema.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the calls read; foreign keys are not what is under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

const WORKSPACE = "00000000-0000-4000-8000-0000000000e7";
const SLACK_TEAM = "T0UNPRICED";
const PRICED = "claude-haiku-4-5";
// Neither price table nor the LiteLLM snapshot names it.
const UNPRICED = "werft-test-model-nothing-prices";
const SIZE = { maxTokens: 256, maxRequestBytes: 4_096 };
const RESERVE = conversationCallReserve({ model: UNPRICED, ...SIZE });
// What one call for the unpriced model holds: its tokens and no amount.
const T = RESERVE.tokens;

const catalog = {
  connections: {
    "conn-messages": {
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.invalid",
        auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
      },
      models: [PRICED, UNPRICED],
    },
    "conn-local": {
      provider: {
        kind: "anthropic",
        endpoint: "http://litellm:4000",
        billing: "none",
        auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
      },
      models: [UNPRICED],
    },
  },
} as unknown as Pick<SessionCatalog, "connections">;

const usageOf = (model: string, inputTokens: number): ProviderUsage => ({
  model,
  inputTokens,
  outputTokens: 40,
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

const conversationOf = new Map<string, ConversationId>();

async function agentOf(options: { teamArchived?: boolean } = {}) {
  const teamId = randomUUID();
  const agentId = randomUUID();
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId: WORKSPACE,
    name: `team-${teamId.slice(0, 8)}`,
    ...(options.teamArchived ? { archivedAt: new Date() } : {}),
  });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId: WORKSPACE,
    managingTeamId: teamId,
    slug: `a-${agentId.slice(0, 8)}`,
    name: "agent",
  });
  const conversationId = conversationIdSchema.parse(randomUUID());
  await db.insert(conversations).values({
    id: conversationId,
    workspaceId: WORKSPACE,
    agentId,
    kind: "channel",
    teamId: SLACK_TEAM,
    channelId: `C${agentId.slice(0, 8)}`,
  });
  conversationOf.set(agentId, conversationId);
  return { agentId, teamId, conversationId };
}

const store = () => createPostgresConversationCalls(db);
const callsWith = (limit: number) =>
  createConversationCalls({
    store: store(),
    catalog,
    unknownPriceTokenLimit: async () => limit,
  });

const person = (userId: string): BudgetRoot => ({ kind: "user", userId });
const agentKey: BudgetRoot = {
  kind: "key",
  keyKind: "agent",
  createdByUserId: null,
};

function issue(
  limit: number,
  agentId: string,
  root: BudgetRoot,
  model: string,
  connectionId = "conn-messages",
) {
  return callsWith(limit).issue({
    workspaceId: WORKSPACE,
    agentId,
    conversationId: conversationOf.get(agentId) as ConversationId,
    topicId: null,
    callClass: "m2",
    releaseId: null,
    callKey: conversationCallKeySchema.parse(`${randomUUID()}:m2`),
    attempt: 1,
    root,
    connectionId,
    model,
    ...SIZE,
  });
}

async function issued(...args: Parameters<typeof issue>) {
  const result = await issue(...args);
  if (result.outcome !== "issued") {
    throw new Error(`not issued: ${JSON.stringify(result)}`);
  }
  return result;
}

/** Granted and reported as the gateway prices it: from both models. */
async function used(
  call: { callId: string; token: string },
  answer: ProviderUsage,
) {
  const exchangeId = randomUUID();
  const granted = await store().authorizeAtomic({
    tokenHash: hashConversationCallToken(call.token),
    exchangeId,
  });
  if (granted.outcome !== "ok") throw new Error(granted.outcome);
  return store().settleAtomic({
    callId: granted.callId,
    exchangeId,
    usage: answer,
    priceFor: (row) =>
      row.unmetered
        ? { costUsd: 0, pricedBy: "unmetered" }
        : priceSettledUsage(answer, row.model),
  });
}

const callCount = async () =>
  (await db.select({ id: conversationCalls.id }).from(conversationCalls))
    .length;

const costOnly = (userId: string) =>
  saveBudgetLimit(
    db,
    WORKSPACE,
    { kind: "user", userId },
    { costUsd: 1, tokens: null },
  );

describe("a conversation call's limit on tokens of unknown price, by account and month", () => {
  test("an account with only a cost limit: calls for a model nothing prices are issued under the limit and refused once their reserves reach it, with nothing held", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    await issued(3 * T, agentId, person(userId), UNPRICED);
    await issued(3 * T, agentId, person(userId), UNPRICED);
    expect(await issue(3 * T, agentId, person(userId), UNPRICED)).toEqual({
      outcome: "refused",
      rootKind: "user",
      accountId: expect.any(String),
      by: "unknown_price_tokens",
    });
    expect(await callCount()).toBe(2);
    expect(await db.select().from(budgetReservations)).toHaveLength(2);
    const [account] = await db
      .select()
      .from(budgetAccounts)
      .where(eq(budgetAccounts.ownerId, userId));
    // The cost limit never counted them: they hold no amount.
    expect(account).toMatchObject({
      reservedTokens: 2 * T,
      reservedCostUsd: 0,
    });
    const marks = await db
      .select({
        reservePricedBy: conversationCalls.reservePricedBy,
        pricedBy: conversationCalls.pricedBy,
      })
      .from(conversationCalls);
    expect(marks).toEqual([
      { reservePricedBy: "unknown", pricedBy: null },
      { reservePricedBy: "unknown", pricedBy: null },
    ]);
  });

  test("a priced model's calls are as before on an account with no tokens of unknown price, however low the limit", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    for (let n = 0; n < 3; n++) {
      const call = await issued(1, agentId, person(userId), PRICED);
      expect(await used(call, usageOf(PRICED, 900))).toMatchObject({
        outcome: "settled",
        pricedBy: "table",
      });
    }
    const priced = await db
      .select({ pricedBy: conversationCalls.pricedBy })
      .from(conversationCalls);
    expect(priced.every((row) => row.pricedBy === "table")).toBe(true);
  });

  test("once the month's tokens of unknown price reach the limit, a priced call is refused too; an unmetered one is not judged", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    const limit = T + 1;
    const first = await issued(limit, agentId, person(userId), UNPRICED);
    expect(await used(first, usageOf(UNPRICED, 5_000))).toMatchObject({
      outcome: "settled",
      costUsd: 0,
      pricedBy: "unknown",
    });
    expect(await issue(limit, agentId, person(userId), PRICED)).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED, "conn-local"))
        .outcome,
    ).toBe("issued");
    // Another person's account has its own month.
    expect(
      (await issue(limit, agentId, person(randomUUID()), UNPRICED)).outcome,
    ).toBe("issued");
  });

  test("a priced call answered by a model nothing prices is marked at its settlement, and its tokens count", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    const limit = 2_000;
    const call = await issued(limit, agentId, person(userId), PRICED);
    expect(await used(call, usageOf(UNPRICED, 900))).toMatchObject({
      outcome: "settled",
      costUsd: 0,
      pricedBy: "unknown",
    });
    // 940 of 2,000 used: a reserve of more than what is left is refused.
    expect(await issue(limit, agentId, person(userId), UNPRICED)).toMatchObject(
      { outcome: "refused", by: "unknown_price_tokens" },
    );
    expect((await issue(limit, agentId, person(userId), PRICED)).outcome).toBe(
      "issued",
    );
  });

  test("a row an older image wrote, with no mark, is read as priced", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    const limit = T + 1;
    const first = await issued(limit, agentId, person(userId), UNPRICED);
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED)).outcome,
    ).toBe("refused");
    await db
      .update(conversationCalls)
      .set({ reservePricedBy: null })
      .where(eq(conversationCalls.id, first.callId));
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED)).outcome,
    ).toBe("issued");
  });

  test("a call an older image settled stores no label: issued for a priced model, its tokens count when the report came to no amount, and not when it came to one", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    // Room for one reserve and less than the 940 tokens of a report besides.
    const limit = T + 500;
    const priced = await issued(limit, agentId, person(userId), PRICED);
    await used(priced, usageOf(PRICED, 900));
    const free = await issued(limit, agentId, person(userId), PRICED);
    await used(free, usageOf(UNPRICED, 900));
    // As an older image's settlement leaves them.
    await db.update(conversationCalls).set({ pricedBy: null });
    expect(await issue(limit, agentId, person(userId), UNPRICED)).toMatchObject(
      { outcome: "refused", by: "unknown_price_tokens" },
    );
    await db
      .update(conversationCalls)
      .set({ reservePricedBy: null })
      .where(eq(conversationCalls.id, free.callId));
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED)).outcome,
    ).toBe("issued");
  });

  test("an account counts all its calls, however long ago in its month they were made: one judged after midnight on last month's account sums last month", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    const limit = T + 1;
    await issued(limit, agentId, person(userId), UNPRICED);
    // As the account's month looks from past its end, the account the same.
    await db.execute(
      sql`UPDATE conversation_calls SET created_at = created_at - interval '40 days'`,
    );
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED)).outcome,
    ).toBe("refused");
  });

  test("a released call gives its room back", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    const limit = T + 1;
    const first = await issued(limit, agentId, person(userId), UNPRICED);
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED)).outcome,
    ).toBe("refused");
    await db
      .update(conversationCalls)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(conversationCalls.id, first.callId));
    expect(await store().releaseExpired({ limit: 10, dryRun: false })).toEqual({
      released: 1,
    });
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED)).outcome,
    ).toBe("issued");
  });

  test("a new month (UTC) starts from nothing: last month's calls count no more", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    const limit = T + 1;
    await issued(limit, agentId, person(userId), UNPRICED);
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED)).outcome,
    ).toBe("refused");
    // The account as last month left it: the call, made today, is on it.
    await db.execute(
      sql`UPDATE budget_accounts SET period_start = (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') - interval '1 month')::date`,
    );
    expect(
      (await issue(limit, agentId, person(userId), UNPRICED)).outcome,
    ).toBe("issued");
  });

  test("a call held on no account counts against its agent alone, by month", async () => {
    const one = await agentOf({ teamArchived: true });
    const other = await agentOf({ teamArchived: true });
    const limit = T + 1;
    await issued(limit, one.agentId, agentKey, UNPRICED);
    expect(await issue(limit, one.agentId, agentKey, UNPRICED)).toEqual({
      outcome: "refused",
      rootKind: "key",
      accountId: null,
      by: "unknown_price_tokens",
    });
    expect(
      (await issue(limit, other.agentId, agentKey, UNPRICED)).outcome,
    ).toBe("issued");
    await db.execute(
      sql`UPDATE conversation_calls SET created_at = created_at - interval '40 days' WHERE agent_id = ${one.agentId}::uuid`,
    );
    expect((await issue(limit, one.agentId, agentKey, UNPRICED)).outcome).toBe(
      "issued",
    );
  });

  test("a report again answers with what its first settlement stored", async () => {
    const { agentId } = await agentOf();
    const call = await issued(5_000_000, agentId, person(randomUUID()), PRICED);
    const exchangeId = randomUUID();
    await store().authorizeAtomic({
      tokenHash: hashConversationCallToken(call.token),
      exchangeId,
    });
    const report = (pricedBy: "table" | "unknown") =>
      store().settleAtomic({
        callId: call.callId,
        exchangeId,
        usage: usageOf(PRICED, 900),
        priceFor: () => ({ costUsd: 0.001, pricedBy }),
      });
    expect(await report("table")).toMatchObject({
      outcome: "settled",
      pricedBy: "table",
    });
    expect(await report("unknown")).toMatchObject({
      outcome: "already_settled",
      pricedBy: "table",
    });
    // A call an older image settled stored nothing: the gateway reads the
    // answer again.
    await db
      .update(conversationCalls)
      .set({ pricedBy: null })
      .where(eq(conversationCalls.id, call.callId));
    expect(await report("unknown")).toMatchObject({
      outcome: "already_settled",
      pricedBy: null,
    });
  });
});

describe("a conversation turn's calls on the limit on tokens of unknown price", () => {
  async function permitOf(
    agentId: string,
    conversationId: ConversationId,
    model: string,
  ) {
    const topicId = conversationTopicIdSchema.parse(randomUUID());
    await db.insert(conversationTopics).values({
      id: topicId,
      workspaceId: WORKSPACE,
      agentId,
      conversationId,
      conversationKind: "channel",
      slackTeamId: SLACK_TEAM,
      slackChannelId: `C${agentId.slice(0, 8)}`,
      slackThreadTs: `1764000000.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}`,
    });
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const token = `${CONVERSATION_TURN_PERMIT_TOKEN_PREFIX}${randomUUID()}`;
    const permit = await store().issueTurnPermitAtomic({
      turnId,
      tokenHash: hashConversationCallToken(token),
      workspaceId: WORKSPACE,
      agentId,
      conversationId,
      topicId,
      requester: { kind: "operator", id: "ops@host" },
      releaseId: null,
      root: { kind: "key", keyKind: "operator", createdByUserId: null },
      connectionId: "conn-messages",
      path: "/v1/messages",
      model,
      ...SIZE,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
    });
    if (permit.outcome !== "issued") throw new Error(permit.outcome);
    const call = (limit: number) =>
      store().authorizeTurnCallAtomic({
        tokenHash: hashConversationCallToken(token),
        exchangeId: randomUUID(),
        callId: conversationCallIdSchema.parse(randomUUID()),
        unknownPriceTokenLimit: limit,
        // As the gateway holds a call on the permit.
        reserveFor: (held) => {
          const reserve = conversationCallReserve(held);
          return {
            reserve: { costUsd: reserve.costUsd, tokens: reserve.tokens },
            unmetered: false,
            pricedBy: reserve.pricedBy,
          };
        },
      });
    return { turnId, call };
  }

  test("a turn's calls for a model nothing prices are granted under the team account's limit and refused once it is reached, the permit keeping a budget refusal; a priced turn is refused too", async () => {
    const { agentId, teamId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "team", teamId },
      { costUsd: 5, tokens: null },
    );
    const limit = 2 * T + 1;
    const turn = await permitOf(agentId, conversationId, UNPRICED);
    expect((await turn.call(limit)).outcome).toBe("ok");
    expect((await turn.call(limit)).outcome).toBe("ok");
    expect(await turn.call(limit)).toMatchObject({
      outcome: "refused",
      turnId: turn.turnId,
      rootKind: "key",
      by: "unknown_price_tokens",
    });
    const [permit] = await db
      .select({
        refusal: conversationTurnPermits.refusal,
        refusedBy: conversationTurnPermits.refusedBy,
        unknownPriceToo: conversationTurnPermits.unknownPriceToo,
      })
      .from(conversationTurnPermits)
      .where(eq(conversationTurnPermits.turnId, turn.turnId));
    expect(permit).toEqual({
      refusal: "budget",
      refusedBy: "unknown_price_tokens",
      unknownPriceToo: false,
    });
    expect(await callCount()).toBe(2);
    // The account's month, not the turn: the next turn starts refused, a
    // priced one too.
    const priced = await permitOf(agentId, conversationId, PRICED);
    await db.execute(sql`UPDATE conversation_turn_permits SET refusal = NULL`);
    expect(await priced.call(2 * T)).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
    // Under a higher limit the priced turn's call is granted as before.
    expect((await priced.call(5_000_000)).outcome).toBe("ok");
  });

  test("a turn's call its account's own limit refused keeps that beside the budget refusal", async () => {
    const { agentId, teamId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "team", teamId },
      { costUsd: 0.000001, tokens: null },
    );
    const turn = await permitOf(agentId, conversationId, PRICED);
    expect(await turn.call(5_000_000)).toMatchObject({
      outcome: "refused",
      by: "budget",
    });
    const [permit] = await db
      .select({
        refusal: conversationTurnPermits.refusal,
        refusedBy: conversationTurnPermits.refusedBy,
        unknownPriceToo: conversationTurnPermits.unknownPriceToo,
      })
      .from(conversationTurnPermits)
      .where(eq(conversationTurnPermits.turnId, turn.turnId));
    expect(permit).toEqual({
      refusal: "budget",
      refusedBy: "budget",
      unknownPriceToo: false,
    });
  });

  test("a turn's call its account's limit and the month's tokens of unknown price both refused keeps both: a budget refusal, the tokens of unknown price beside it", async () => {
    const { agentId, teamId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "team", teamId },
      { costUsd: null, tokens: 1 },
    );
    const turn = await permitOf(agentId, conversationId, UNPRICED);
    // The call's own reserve alone reaches the limit on tokens of unknown price.
    expect(await turn.call(T)).toMatchObject({
      outcome: "refused",
      by: "budget",
    });
    const [permit] = await db
      .select({
        refusal: conversationTurnPermits.refusal,
        refusedBy: conversationTurnPermits.refusedBy,
        unknownPriceToo: conversationTurnPermits.unknownPriceToo,
      })
      .from(conversationTurnPermits)
      .where(eq(conversationTurnPermits.turnId, turn.turnId));
    expect(permit).toEqual({
      refusal: "budget",
      refusedBy: "budget",
      unknownPriceToo: true,
    });
    expect(await callCount()).toBe(0);
  });

  test("a priced turn on an account with no tokens of unknown price is granted as before, however low the limit", async () => {
    const { agentId, teamId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "team", teamId },
      { costUsd: 5, tokens: null },
    );
    const turn = await permitOf(agentId, conversationId, PRICED);
    for (let n = 0; n < 3; n++) {
      expect((await turn.call(1)).outcome).toBe("ok");
    }
    const marks = await db
      .select({ reservePricedBy: conversationCalls.reservePricedBy })
      .from(conversationCalls);
    expect(marks.every((row) => row.reservePricedBy === "table")).toBe(true);
  });
});

describe("reserveBudgetIn asks the judgment of unknown price whatever the limit says", () => {
  // The four meetings of the account's limit and the judgment: refused when
  // either refuses, as before; asked in all four.
  test.each([
    [true, true, { outcome: "reserved" }],
    [true, false, { outcome: "refused", by: "unknown_price_tokens" }],
    [false, true, { outcome: "refused" }],
    [false, false, { outcome: "refused", alsoBy: "unknown_price_tokens" }],
  ] as const)(
    "limit admits %p, judgment admits %p",
    async (limitAdmits, judgmentAdmits, expected) => {
      const teamId = randomUUID();
      if (!limitAdmits) {
        await saveBudgetLimit(
          db,
          WORKSPACE,
          { kind: "team", teamId },
          { costUsd: null, tokens: 1 },
        );
      }
      const asked: (string | null)[] = [];
      const result = await db.transaction((tx) =>
        reserveBudgetIn(
          tx,
          {
            callId: randomUUID(),
            workspaceId: WORKSPACE,
            choice: { rootKind: "key", owner: { kind: "team", teamId } },
            reserve: { costUsd: 0, tokens: T },
            unmetered: false,
          },
          async (accountId) => {
            asked.push(accountId);
            return judgmentAdmits;
          },
        ),
      );
      expect(result).toMatchObject(expected);
      if (result.outcome === "refused") {
        // Exactly the reasons expected: no `by` or `alsoBy` beside them.
        const { accountId: _, ...reasons } = result;
        expect<unknown>(reasons).toEqual(expected);
      }
      expect(asked).toHaveLength(1);
      expect(asked[0]).toEqual(expect.any(String));
      const held = await db.select().from(budgetReservations);
      expect(held).toHaveLength(expected.outcome === "reserved" ? 1 : 0);
    },
  );
});

describe("a conversation call the proxy estimated because its answer named no token", () => {
  // What the proxy reports for an answer with `usage: {}`: the request's
  // bytes as input and its cap as output, marked estimated.
  const estimatedOf = (model: string): ProviderUsage => ({
    ...usageOf(model, 1_000),
    outputTokens: SIZE.maxTokens,
    estimated: true,
  });
  const accountOf = async (userId: string) =>
    (
      await db
        .select()
        .from(budgetAccounts)
        .where(eq(budgetAccounts.ownerId, userId))
    )[0];

  test("for a model nothing prices, its tokens count toward the month's limit and the row keeps the mark", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    const limit = T + 1_000 + SIZE.maxTokens;
    const call = await issued(limit, agentId, person(userId), UNPRICED);
    expect(await used(call, estimatedOf(UNPRICED))).toMatchObject({
      outcome: "settled",
      costUsd: 0,
      pricedBy: "unknown",
    });
    const [row] = await db
      .select({
        usage: conversationCalls.usage,
        tokens: conversationCalls.tokens,
      })
      .from(conversationCalls);
    expect(row?.usage?.estimated).toBe(true);
    expect(row?.tokens).toBe(1_000 + SIZE.maxTokens);
    expect(await accountOf(userId)).toMatchObject({
      spentTokens: 1_000 + SIZE.maxTokens,
      spentCostUsd: 0,
    });
    // Its 1,256 settled leave less than one more reserve.
    expect(await issue(limit, agentId, person(userId), UNPRICED)).toMatchObject(
      { outcome: "refused", by: "unknown_price_tokens" },
    );
  });

  test("for a priced model, it is charged an amount and its tokens", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(userId);
    const call = await issued(1, agentId, person(userId), PRICED);
    const settled = await used(call, estimatedOf(PRICED));
    expect(settled).toMatchObject({ outcome: "settled", pricedBy: "table" });
    const account = await accountOf(userId);
    expect(account?.spentCostUsd).toBeGreaterThan(0);
    expect(account?.spentTokens).toBe(1_000 + SIZE.maxTokens);
  });
});
