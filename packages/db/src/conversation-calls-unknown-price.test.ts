import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_MODEL_CALL_LIMIT,
  type ConversationId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  modelRatesSchema,
  type SpecSource,
} from "@werft-ai/contracts";
import {
  type BudgetRoot,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  chargeSettledUsage,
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
import { createPostgresConversationCalls } from "./conversations/conversation-call-store.ts";
import { reserveBudgetIn, saveBudgetLimit } from "./limits/budget-accounts.ts";
import { unknownPriceCallsIn } from "./limits/conversation-calls.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agents,
  budgetAccounts,
  budgetReservations,
  conversationCalls,
  conversations,
  conversationTopics,
  conversationTurnPermits,
  installationConfig,
  memberTeams,
} from "./schema.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { makeFixtureRelease } from "./testing/spec-pins.ts";
import { issueTurnPermit } from "./testing/turn-permit.ts";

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
// What one PRICED call reserves, as conversationCallReserve prices SIZE:
// unknown speed and region at their dearest.
const RESERVE_COST = 0.056832;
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
    // On a public endpoint, the operator's own rates for UNPRICED.
    "conn-rated": {
      provider: {
        kind: "litellm",
        endpoint: "https://llm.example.com",
        auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
      },
      models: [PRICED, UNPRICED],
      network: "public",
      modelRates: {
        [UNPRICED]: { input: 0.5, output: 2, setAt: "2026-12-15T10:00:00Z" },
      },
    },
    // Inside the operator's network, with no billing declared.
    "conn-relay": {
      provider: {
        kind: "litellm",
        endpoint: "http://litellm:4000",
        auth: { kind: "api_key", value: "k", ref: { stored: "c" } },
      },
      models: [PRICED, UNPRICED],
      network: "private",
    },
  },
} as unknown as Pick<SessionCatalog, "connections">;

// The relay's stored row, which a settlement reads its network from.
async function relayRow() {
  await db.insert(schema.providerConnections).values({
    id: "conn-relay",
    definition: {
      kind: "litellm",
      endpoint: "http://litellm:4000",
      auth: { kind: "api_key", stored: "connection:conn-relay" },
    },
    credentialSource: "stored",
    origin: "console",
    network: "private",
  });
}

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

/** Gives the agent a budget it has already spent this month. */
async function spendBudget(agentId: string) {
  await saveBudgetLimit(
    db,
    WORKSPACE,
    { kind: "agent", agentId },
    { costUsd: 1 },
  );
  await db.insert(budgetAccounts).values({
    id: randomUUID() as never,
    workspaceId: WORKSPACE,
    ownerKind: "agent",
    ownerId: agentId,
    periodStart: sql<string>`date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date`,
    spentCostUsd: 1,
  });
}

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
const calls = () => createConversationCalls({ store: store(), catalog });

const person = (userId: string): BudgetRoot => ({ kind: "user", userId });
const agentKey: BudgetRoot = {
  kind: "key",
  keyKind: "agent",
  createdByUserId: null,
};

function issue(
  agentId: string,
  root: BudgetRoot,
  model: string,
  connectionId = "conn-messages",
) {
  return calls().issue({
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
    priceFor: (row) => chargeSettledUsage(answer, row),
  });
}

const callCount = async () =>
  (await db.select({ id: conversationCalls.id }).from(conversationCalls))
    .length;

const costOnly = (agentId: string) =>
  saveBudgetLimit(db, WORKSPACE, { kind: "agent", agentId }, { costUsd: 1 });

describe("a conversation call and a model of unknown price, by account and month", () => {
  test("an account with only a cost limit: a call for a model nothing prices is refused, with nothing held", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    expect(await issue(agentId, person(userId), UNPRICED)).toEqual({
      outcome: "refused",
      rootKind: "user",
      accountId: expect.any(String),
      by: "unknown_price_tokens",
    });
    expect(await callCount()).toBe(0);
    expect(await db.select().from(budgetReservations)).toHaveLength(0);
  });

  test("a priced model's calls are as before on an account whose month holds no call of unknown price", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    for (let n = 0; n < 3; n++) {
      const call = await issued(agentId, person(userId), PRICED);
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

  test("a priced call answered by a model nothing prices is marked, never counted as a $0 call, and the account's next call is refused, priced or not; an unmetered one is not judged", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    const first = await issued(agentId, person(userId), PRICED);
    expect(await used(first, usageOf(UNPRICED, 900))).toMatchObject({
      outcome: "settled",
      costUsd: 0,
      pricedBy: "unknown",
    });
    expect(await issue(agentId, person(userId), PRICED)).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
    expect(
      (await issue(agentId, person(userId), UNPRICED, "conn-local")).outcome,
    ).toBe("issued");
    // The account is the agent's: another person's call of it is refused
    // too, and another agent's account has its own month.
    expect((await issue(agentId, person(randomUUID()), PRICED)).outcome).toBe(
      "refused",
    );
    const other = await agentOf();
    expect((await issue(other.agentId, person(userId), PRICED)).outcome).toBe(
      "issued",
    );
  });

  test("a call answered by a model nothing prices that reports no tokens still refuses the account's next call", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    const first = await issued(agentId, person(userId), PRICED);
    expect(
      await used(first, { ...usageOf(UNPRICED, 0), outputTokens: 0 }),
    ).toMatchObject({ outcome: "settled", pricedBy: "unknown" });
    expect(await issue(agentId, person(userId), PRICED)).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
  });

  test("an unmetered connection (billing: none) calls a model nothing prices as before, again and again", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    for (let n = 0; n < 3; n++) {
      const call = await issued(
        agentId,
        person(userId),
        UNPRICED,
        "conn-local",
      );
      expect(await used(call, usageOf(UNPRICED, 900))).toMatchObject({
        outcome: "settled",
        pricedBy: "unmetered",
      });
    }
  });

  test("a relay inside the operator's network calls a model nothing prices at no amount, again and again", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    await relayRow();
    for (let n = 0; n < 3; n++) {
      const call = await issued(
        agentId,
        person(userId),
        UNPRICED,
        "conn-relay",
      );
      expect(await used(call, usageOf(UNPRICED, 900))).toEqual({
        outcome: "settled",
        costUsd: 0,
        unmetered: false,
        model: UNPRICED,
        pricedBy: "unmetered",
      });
    }
    expect(
      (await issue(agentId, person(userId), PRICED, "conn-relay")).outcome,
    ).toBe("issued");
  });

  test("a model the operator gave rates is issued, reserved and settled at them on a public endpoint, and the account's next call is granted", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    await db.insert(schema.providerConnections).values({
      id: "conn-rated",
      definition: {
        kind: "litellm",
        endpoint: "https://llm.example.com",
        auth: { kind: "api_key", stored: "connection:conn-rated" },
      },
      credentialSource: "stored",
      origin: "console",
      network: "public",
      billingOverrides: {
        [UNPRICED]: {
          billing: "per_token",
          rates: modelRatesSchema.parse({ input: "0.5", output: "2" }),
          changed_by: null,
          changed_at: "2026-12-15T10:00:00Z",
        },
      },
    });
    const call = await issued(agentId, person(userId), UNPRICED, "conn-rated");
    // A million in and a hundred thousand out: $0.50 + $0.20.
    expect(
      await used(call, {
        ...usageOf(UNPRICED, 1_000_000),
        outputTokens: 100_000,
        inferenceGeo: "global",
      }),
    ).toEqual({
      outcome: "settled",
      costUsd: 0.7,
      unmetered: false,
      model: UNPRICED,
      pricedBy: "admin",
    });
    expect(
      await db
        .select({
          reservePricedBy: conversationCalls.reservePricedBy,
          pricedBy: conversationCalls.pricedBy,
        })
        .from(conversationCalls),
    ).toEqual([{ reservePricedBy: "admin", pricedBy: "admin" }]);
    expect(
      (await issue(agentId, person(userId), UNPRICED, "conn-rated")).outcome,
    ).toBe("issued");
  });

  test("a report again for a call an older image settled, which stored no label, answers with the rates its connection holds now", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    await db.insert(schema.providerConnections).values({
      id: "conn-rated",
      definition: {
        kind: "litellm",
        endpoint: "https://llm.example.com",
        auth: { kind: "api_key", stored: "connection:conn-rated" },
      },
      credentialSource: "stored",
      origin: "console",
      network: "public",
      billingOverrides: {
        [UNPRICED]: {
          billing: "per_token",
          rates: modelRatesSchema.parse({ input: "0.5", output: "2" }),
          changed_by: null,
          changed_at: "2026-12-15T10:00:00Z",
        },
      },
    });
    const call = await issued(agentId, person(userId), UNPRICED, "conn-rated");
    const exchangeId = randomUUID();
    const granted = await store().authorizeAtomic({
      tokenHash: hashConversationCallToken(call.token),
      exchangeId,
    });
    if (granted.outcome !== "ok") throw new Error(granted.outcome);
    const answer = {
      ...usageOf(UNPRICED, 1_000_000),
      outputTokens: 100_000,
      inferenceGeo: "global" as const,
    };
    const report = () =>
      store().settleAtomic({
        callId: granted.callId,
        exchangeId,
        usage: answer,
        priceFor: (row) => chargeSettledUsage(answer, row),
      });
    expect(await report()).toMatchObject({
      outcome: "settled",
      pricedBy: "admin",
    });
    // As an older image's settlement leaves it.
    await db.update(conversationCalls).set({ pricedBy: null });
    expect(await report()).toEqual({
      outcome: "already_settled",
      costUsd: 0.7,
      unmetered: false,
      model: UNPRICED,
      pricedBy: null,
      rates: {
        [UNPRICED]: { input: 0.5, output: 2, setAt: "2026-12-15T10:00:00Z" },
      },
    });
  });

  test("on a relay inside the operator's network, an alias answered by a priced model is charged as that model", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    await relayRow();
    const call = await issued(agentId, person(userId), UNPRICED, "conn-relay");
    // 900 × $1 and 40 × $5 a million.
    expect(await used(call, usageOf(PRICED, 900))).toEqual({
      outcome: "settled",
      costUsd: 0.0011,
      unmetered: false,
      model: UNPRICED,
      pricedBy: "table",
    });
  });

  test("a reserve an older image held for a model nothing prices refuses the next call, and a row it wrote with no mark is read as priced", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    const first = await issued(agentId, person(userId), PRICED);
    // As an older image issued it, under its allowance.
    await db
      .update(conversationCalls)
      .set({ model: UNPRICED, reservePricedBy: "unknown" })
      .where(eq(conversationCalls.id, first.callId));
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "refused",
    );
    await db
      .update(conversationCalls)
      .set({ reservePricedBy: null })
      .where(eq(conversationCalls.id, first.callId));
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "issued",
    );
  });

  test("a call an older image settled stores no label: issued for a priced model, it counts when the report came to no amount, and not when it came to one", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    const priced = await issued(agentId, person(userId), PRICED);
    await used(priced, usageOf(PRICED, 900));
    const free = await issued(agentId, person(userId), PRICED);
    await used(free, usageOf(UNPRICED, 900));
    // As an older image's settlement leaves them.
    await db.update(conversationCalls).set({ pricedBy: null });
    expect(await issue(agentId, person(userId), PRICED)).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
    await db
      .update(conversationCalls)
      .set({ reservePricedBy: null })
      .where(eq(conversationCalls.id, free.callId));
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "issued",
    );
  });

  test("a call an older image settled at no amount with no tokens, as a failed call leaves, is not counted", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    const failed = await issued(agentId, person(userId), PRICED);
    await used(failed, { ...usageOf(PRICED, 0), outputTokens: 0 });
    // As an older image's settlement leaves it.
    await db
      .update(conversationCalls)
      .set({ pricedBy: null })
      .where(eq(conversationCalls.id, failed.callId));
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "issued",
    );
  });

  test("an account counts all its calls, however long ago in its month they were made: one judged after midnight on last month's account sums last month", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    await used(
      await issued(agentId, person(userId), PRICED),
      usageOf(UNPRICED, 900),
    );
    // As the account's month looks from past its end, the account the same.
    await db.execute(
      sql`UPDATE conversation_calls SET created_at = created_at - interval '40 days'`,
    );
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "refused",
    );
  });

  test("a released call no longer refuses the next", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    const first = await issued(agentId, person(userId), PRICED);
    await db
      .update(conversationCalls)
      .set({
        model: UNPRICED,
        reservePricedBy: "unknown",
        expiresAt: sql`now() - interval '1 minute'`,
      })
      .where(eq(conversationCalls.id, first.callId));
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "refused",
    );
    expect(await store().releaseExpired({ limit: 10, dryRun: false })).toEqual({
      released: 1,
    });
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "issued",
    );
  });

  test("a new month (UTC) starts from nothing: last month's calls count no more", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    await used(
      await issued(agentId, person(userId), PRICED),
      usageOf(UNPRICED, 900),
    );
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "refused",
    );
    // The account as last month left it: the call, made today, is on it.
    await db.execute(
      sql`UPDATE budget_accounts SET period_start = (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') - interval '1 month')::date`,
    );
    expect((await issue(agentId, person(userId), PRICED)).outcome).toBe(
      "issued",
    );
  });

  test("an agent whose team is archived is judged on its own account, apart from another agent's", async () => {
    const one = await agentOf({ teamArchived: true });
    const other = await agentOf({ teamArchived: true });
    await used(
      await issued(one.agentId, agentKey, PRICED),
      usageOf(UNPRICED, 900),
    );
    expect(await issue(one.agentId, agentKey, PRICED)).toEqual({
      outcome: "refused",
      rootKind: "key",
      accountId: expect.any(String),
      by: "unknown_price_tokens",
    });
    expect((await issue(other.agentId, agentKey, PRICED)).outcome).toBe(
      "issued",
    );
  });

  test("an account's calls are found by their ids, however many calls the installation has made", async () => {
    const { agentId } = await agentOf();
    await used(
      await issued(agentId, person(randomUUID()), PRICED),
      usageOf(UNPRICED, 900),
    );
    const [held] = await db.select().from(budgetReservations);
    if (!held?.accountId) throw new Error("the call is on no account");
    // 20,000 more calls, each held on another account.
    await client.exec(`
      INSERT INTO conversation_calls
      SELECT copy.* FROM (SELECT * FROM conversation_calls LIMIT 1) AS one,
        generate_series(1, 20000) AS n,
        jsonb_populate_record(one::conversation_calls, jsonb_build_object(
          'id', gen_random_uuid(), 'exchange_id', gen_random_uuid(),
          'call_key', NULL, 'conversation_id', NULL, 'topic_id', NULL,
          'call_class', NULL, 'release_id', NULL, 'attempt', NULL,
          'token_hash', '\\x' || md5(n::text) || md5(n::text))) AS copy;
      INSERT INTO budget_reservations
      SELECT copy.* FROM (SELECT * FROM budget_reservations LIMIT 1) AS one,
        conversation_calls AS c,
        jsonb_populate_record(one::budget_reservations, jsonb_build_object(
          'call_id', c.id, 'account_id', gen_random_uuid())) AS copy
      WHERE c.id::text <> one.call_id;
      ANALYZE conversation_calls; ANALYZE budget_reservations;`);
    const sent: { query: string; params: unknown[] }[] = [];
    const logged = drizzle(client, {
      schema,
      logger: { logQuery: (query, params) => sent.push({ query, params }) },
    }) as unknown as Database;
    expect(
      await unknownPriceCallsIn(logged, held.accountId, agentId, new Date()),
    ).toBe(1);
    const [statement] = sent;
    if (!statement) throw new Error("nothing was asked");
    const { rows } = await client.query<Record<string, string>>(
      `EXPLAIN ${statement.query}`,
      statement.params,
    );
    const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
    expect(plan).toContain("conversation_calls_pkey");
    expect(plan).not.toContain("Seq Scan on conversation_calls");
  });

  /** A call of unknown price left on no account, as an older image held the call of an agent whose team is archived. */
  async function heldOnNoAccount(agentId: string) {
    await used(await issued(agentId, agentKey, PRICED), usageOf(UNPRICED, 900));
    await db.update(budgetReservations).set({ accountId: null });
  }

  test("a call held on no account counts in its agent's month as the budget time zone cuts it", async () => {
    const { agentId } = await agentOf();
    await heldOnNoAccount(agentId);
    // 23:30 on December 31st in Seoul.
    await db.execute(
      sql`UPDATE conversation_calls SET created_at = '2026-12-31T14:30:00Z' WHERE agent_id = ${agentId}::uuid`,
    );
    const heldAt = (iso: string) =>
      unknownPriceCallsIn(db, null, agentId, new Date(iso));
    expect(await heldAt("2026-12-31T15:00:00.000Z")).toBe(1);
    await db
      .insert(installationConfig)
      .values({ key: "budget_time_zone", value: "Asia/Seoul" });
    expect(await heldAt("2026-12-31T14:59:59.999Z")).toBe(1);
    expect(await heldAt("2026-12-31T15:00:00.000Z")).toBe(0);
  });

  test("a December call, cut in UTC, does not hold January once Asia/Seoul cuts from January", async () => {
    const { agentId } = await agentOf();
    await heldOnNoAccount(agentId);
    // 05:00 on January 1st in Seoul, still December while UTC cuts.
    await db.execute(
      sql`UPDATE conversation_calls SET created_at = '2026-12-31T20:00:00Z' WHERE agent_id = ${agentId}::uuid`,
    );
    // What a save of Asia/Seoul on December 17th writes.
    await db.insert(installationConfig).values([
      { key: "budget_time_zone", value: "Asia/Seoul" },
      {
        key: "budget_time_zone_change",
        value: { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      },
    ]);
    const heldAt = (iso: string) =>
      unknownPriceCallsIn(db, null, agentId, new Date(iso));
    expect({
      december: await heldAt("2026-12-31T23:59:59.000Z"),
      january10: await heldAt("2027-01-10T00:00:00.000Z"),
    }).toEqual({ december: 1, january10: 0 });
  });

  test("a December call, cut in UTC, still does not hold January once America/New_York is saved on January 10th", async () => {
    const { agentId } = await agentOf();
    await heldOnNoAccount(agentId);
    // 05:00 on January 1st in Seoul, still December while UTC cuts.
    await db.execute(
      sql`UPDATE conversation_calls SET created_at = '2026-12-31T20:00:00Z' WHERE agent_id = ${agentId}::uuid`,
    );
    const toSeoul = {
      previous: "UTC",
      applies_from: "2027-01-01T00:00:00.000Z",
    };
    const toNewYork = {
      previous: "Asia/Seoul",
      applies_from: "2027-01-31T15:00:00.000Z",
    };
    const heldAt = (iso: string) =>
      unknownPriceCallsIn(db, null, agentId, new Date(iso));
    // What saves of Asia/Seoul on December 17th and America/New_York on
    // January 10th write; then the same with the second by an older API,
    // which writes the latest change alone.
    for (const history of [[toSeoul, toNewYork], [toSeoul]]) {
      await db
        .delete(installationConfig)
        .where(sql`${installationConfig.key} LIKE 'budget_time_zone%'`);
      await db.insert(installationConfig).values([
        { key: "budget_time_zone", value: "America/New_York" },
        { key: "budget_time_zone_change", value: toNewYork },
        { key: "budget_time_zone_changes", value: history },
      ]);
      expect({
        december: await heldAt("2026-12-31T23:59:59.000Z"),
        january20: await heldAt("2027-01-20T00:00:00.000Z"),
      }).toEqual({ december: 1, january20: 0 });
    }
  });

  test("a report again answers with what its first settlement stored", async () => {
    const { agentId } = await agentOf();
    const call = await issued(agentId, person(randomUUID()), PRICED);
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
    // With the rates on its connection, none here, to read it by.
    expect(await report("unknown")).toMatchObject({
      outcome: "already_settled",
      pricedBy: null,
      rates: {},
    });
  });
});

describe("the month a call of unknown price counts in is UTC's, whatever the local zone", () => {
  // UTC+9: from 15:00 UTC on a month's last day, local time is in the next.
  // Both the process and the database session are put there.
  const ZONE = "Asia/Seoul";
  const processZone = process.env.TZ;
  afterEach(() => {
    setSystemTime();
    // `bun test` runs in UTC where nothing set a zone.
    process.env.TZ = processZone ?? "Etc/UTC";
  });

  test.each([
    ["a person's account", false],
    ["an agent's calls on no account", true],
  ] as const)("%s", async (_name, noAccount) => {
    process.env.TZ = ZONE;
    await client.exec(`SET TIME ZONE '${ZONE}'`);
    expect(new Date("2030-11-30T20:00:00Z").getMonth()).toBe(11);
    const caller = async () => ({
      agentId: (await agentOf({ teamArchived: noAccount })).agentId,
      root: noAccount ? agentKey : person(randomUUID()),
    });
    const early = await caller();
    // Its call is made after local midnight, before UTC's.
    const late = await caller();
    const next = ({ agentId, root }: typeof early) =>
      issue(agentId, root, PRICED);
    const answeredUnpriced = async ({ agentId, root }: typeof early) =>
      used(await issued(agentId, root, PRICED), usageOf(UNPRICED, 900));
    const at = async (instant: string) => {
      setSystemTime(new Date(instant));
      // The database reads the faked clock, or the test proves nothing.
      const { rows } = await client.query<{ hour: string }>(
        `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24') AS hour`,
      );
      expect(rows[0]?.hour).toBe(instant.slice(0, 13));
    };
    await at("2030-11-30T10:00:00Z");
    await answeredUnpriced(early);
    // December in Seoul, still November in UTC.
    await at("2030-11-30T20:00:00Z");
    expect(await next(early)).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
    await answeredUnpriced(late);
    await at("2030-11-30T23:00:00Z");
    expect(await next(late)).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
    await at("2030-12-01T00:00:01Z");
    expect((await next(early)).outcome).toBe("issued");
    expect((await next(late)).outcome).toBe("issued");
  });
});

describe("a conversation turn's calls and a model of unknown price", () => {
  async function permitOf(
    agentId: string,
    conversationId: ConversationId,
    model: string,
    releaseId: string | null = null,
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
    const permit = await issueTurnPermit(db, {
      turnId,
      tokenHash: hashConversationCallToken(token),
      workspaceId: WORKSPACE,
      agentId,
      conversationId,
      topicId,
      releaseId,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model,
      ...SIZE,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
    });
    if (permit.outcome !== "issued") throw new Error(permit.outcome);
    const held: unknown[] = [];
    const call = async (waitsForBudget = false) => {
      const exchangeId = randomUUID();
      const callId = conversationCallIdSchema.parse(randomUUID());
      const granted = await store().authorizeTurnCallAtomic({
        ...(waitsForBudget ? { waitsForBudget } : {}),
        tokenHash: hashConversationCallToken(token),
        exchangeId,
        callId,
        // As the gateway holds a call on the permit.
        reserveFor: (permit) => {
          held.push(permit);
          const reserve = conversationCallReserve(permit);
          return {
            reserve: { costUsd: reserve.costUsd, tokens: reserve.tokens },
            unmetered: false,
            pricedBy: reserve.pricedBy,
          };
        },
      });
      return { ...granted, ids: { callId, exchangeId } };
    };
    return { turnId, call, held };
  }

  test("a turn's call is reserved with the runtime its release's row stores", async () => {
    const { agentId, conversationId } = await agentOf();
    const releaseId = await makeFixtureRelease(db, {
      workspaceId: WORKSPACE,
      spec: {
        runtime: { kind: "codex_app_server", version: "0.9.0" },
      } as unknown as Partial<SpecSource>,
    });
    const turn = await permitOf(agentId, conversationId, PRICED, releaseId);
    await turn.call();
    expect(turn.held).toEqual([
      expect.objectContaining({
        releaseSnapshot: expect.objectContaining({
          runtime: { kind: "codex_app_server", version: "0.9.0" },
        }),
      }),
    ]);
  });

  test("a turn's call for a model nothing prices is refused, nothing held, the permit keeping a budget refusal", async () => {
    const { agentId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId },
      { costUsd: 5 },
    );
    const turn = await permitOf(agentId, conversationId, UNPRICED);
    expect(await turn.call()).toMatchObject({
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
    expect(await callCount()).toBe(0);
    expect(await db.select().from(budgetReservations)).toHaveLength(0);
  });

  test("once a priced turn's call is answered by a model nothing prices, the account's next call is refused, the next turn's too", async () => {
    const { agentId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId },
      { costUsd: 5 },
    );
    const turn = await permitOf(agentId, conversationId, PRICED);
    const granted = await turn.call();
    expect(granted.outcome).toBe("ok");
    const answer = usageOf(UNPRICED, 900);
    expect(
      await store().settleAtomic({
        ...granted.ids,
        usage: answer,
        priceFor: (row) =>
          priceSettledUsage(answer, row.requestModel, row.network),
      }),
    ).toMatchObject({ outcome: "settled", costUsd: 0, pricedBy: "unknown" });
    expect(await turn.call()).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
    // The account's month, not the turn: the next turn starts refused.
    const next = await permitOf(agentId, conversationId, PRICED);
    expect(await next.call()).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
  });

  async function deleteAgent(agentId: string) {
    await db
      .update(agents)
      .set({ status: "archived", deletedAt: new Date(), deletedBy: agentId })
      .where(eq(agents.id, agentId));
  }

  test("a turn's call under way when its agent is deleted is charged to that agent's month and to no other account", async () => {
    const { agentId, conversationId } = await agentOf();
    const turn = await permitOf(agentId, conversationId, PRICED);
    const granted = await turn.call();
    expect(granted.outcome).toBe("ok");
    await deleteAgent(agentId);
    const answer = usageOf(PRICED, 900);
    await store().settleAtomic({
      ...granted.ids,
      usage: answer,
      priceFor: (row) =>
        priceSettledUsage(answer, row.requestModel, row.network),
    });
    const [made] = await db
      .select({
        agentId: conversationCalls.agentId,
        costUsd: conversationCalls.costUsd,
        createdAt: conversationCalls.createdAt,
      })
      .from(conversationCalls);
    expect(made?.agentId).toBe(agentId);
    expect(Number(made?.costUsd)).toBeGreaterThan(0);
    expect(await db.select().from(budgetAccounts)).toEqual([
      expect.objectContaining({
        ownerKind: "agent",
        ownerId: agentId,
        periodStart: `${made?.createdAt.toISOString().slice(0, 7)}-01`,
        spentCostUsd: Number(made?.costUsd),
        spentTokens: 940,
        reservedCostUsd: 0,
        reservedTokens: 0,
      }),
    ]);
  });

  test("a turn's call of an agent deleted since its permit is refused, nothing held", async () => {
    const { agentId, conversationId } = await agentOf();
    const turn = await permitOf(agentId, conversationId, PRICED);
    await deleteAgent(agentId);
    expect((await turn.call()).outcome).toBe("invalid_token");
    expect(turn.held).toEqual([]);
    expect(await db.select().from(budgetReservations)).toEqual([]);
  });

  test("a turn's call its account's own limit refused keeps that beside the budget refusal", async () => {
    const { agentId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId },
      { costUsd: 0.000001 },
    );
    const turn = await permitOf(agentId, conversationId, PRICED);
    expect(await turn.call()).toMatchObject({
      outcome: "refused",
      by: "budget",
    });
    const [permit] = await db
      .select({
        refusal: conversationTurnPermits.refusal,
        refusedBy: conversationTurnPermits.refusedBy,
        unknownPriceToo: conversationTurnPermits.unknownPriceToo,
        refusedReserveCostUsd: conversationTurnPermits.refusedReserveCostUsd,
        refusedBudgetLeftUsd: conversationTurnPermits.refusedBudgetLeftUsd,
      })
      .from(conversationTurnPermits)
      .where(eq(conversationTurnPermits.turnId, turn.turnId));
    // Nothing spent under a micro-dollar's line: the reserve took it over.
    expect(permit).toEqual({
      refusal: "budget",
      refusedBy: "budget",
      unknownPriceToo: false,
      refusedReserveCostUsd: RESERVE_COST,
      refusedBudgetLeftUsd: 0.000001,
    });
  });

  describe("while other calls hold what a turn's call needs of the budget", () => {
    // Room for one PRICED call's reserve, not two.
    async function heldByAnother() {
      const { agentId, conversationId } = await agentOf();
      await saveBudgetLimit(
        db,
        WORKSPACE,
        { kind: "agent", agentId },
        { costUsd: 0.1 },
      );
      const turnOf = () => permitOf(agentId, conversationId, PRICED);
      const other = await (await turnOf()).call();
      expect(other.outcome).toBe("ok");
      const settleOther = () => {
        const answer = usageOf(PRICED, 900);
        return store().settleAtomic({
          ...other.ids,
          usage: answer,
          priceFor: (row) =>
            priceSettledUsage(answer, row.requestModel, row.network),
        });
      };
      return { turn: await turnOf(), turnOf, settleOther };
    }
    const permitRow = async (turnId: string) => {
      const [row] = await db
        .select({
          refusal: conversationTurnPermits.refusal,
          refusedBy: conversationTurnPermits.refusedBy,
          held: conversationTurnPermits.refusedBudgetHeld,
          cost: conversationTurnPermits.refusedReserveCostUsd,
          calls: conversationTurnPermits.calls,
        })
        .from(conversationTurnPermits)
        .where(eq(conversationTurnPermits.turnId, turnId as never));
      return row;
    };
    const AMOUNTS = {
      reserveUsd: RESERVE_COST,
      spentUsd: 0,
      heldUsd: RESERVE_COST,
      limitUsd: 0.1,
    };

    test("one that waits is told so with nothing held, and is granted once that call ends, no refusal left on its turn", async () => {
      const { turn, settleOther } = await heldByAnother();
      for (let asked = 0; asked < 2; asked++) {
        expect(await turn.call(true)).toMatchObject({
          outcome: "budget_held",
          turnId: turn.turnId,
        });
      }
      expect(await callCount()).toBe(1);
      expect(await db.select().from(budgetReservations)).toHaveLength(1);
      // A turn that ends meanwhile ends on this.
      expect(await permitRow(turn.turnId)).toEqual({
        refusal: "budget",
        refusedBy: "budget",
        held: true,
        cost: RESERVE_COST,
        calls: 0,
      });
      await settleOther();
      expect((await turn.call(true)).outcome).toBe("ok");
      expect(await permitRow(turn.turnId)).toEqual({
        refusal: null,
        refusedBy: null,
        held: null,
        cost: null,
        calls: 1,
      });
    });

    test("one that does not wait, or waits no longer, is refused with what each amount was, and its turn keeps that it was held", async () => {
      const { turn } = await heldByAnother();
      expect(await turn.call()).toMatchObject({
        outcome: "refused",
        by: "budget",
        held: true,
        amounts: AMOUNTS,
      });
      expect(await permitRow(turn.turnId)).toMatchObject({
        refusal: "budget",
        held: true,
        cost: RESERVE_COST,
      });
    });

    test("three turns waiting on one budget all get their call in turn, and spent and held never reach it", async () => {
      const { turn, turnOf, settleOther } = await heldByAnother();
      const waiting = [turn, await turnOf(), await turnOf()];
      const reached = async () => {
        const [account] = await db.select().from(budgetAccounts);
        return (account?.spentCostUsd ?? 0) + (account?.reservedCostUsd ?? 0);
      };
      await settleOther();
      while (waiting.length > 0) {
        const asked = await Promise.all(waiting.map((one) => one.call(true)));
        expect(await reached()).toBeLessThan(0.1);
        const granted = asked.filter((one) => one.outcome === "ok");
        expect(granted).toHaveLength(1);
        expect(
          asked.filter((one) => one.outcome === "budget_held"),
        ).toHaveLength(waiting.length - 1);
        waiting.splice(
          asked.findIndex((one) => one.outcome === "ok"),
          1,
        );
        const answer = usageOf(PRICED, 900);
        for (const one of granted) {
          await store().settleAtomic({
            ...one.ids,
            usage: answer,
            priceFor: (row) =>
              priceSettledUsage(answer, row.requestModel, row.network),
          });
        }
      }
      expect(await callCount()).toBe(4);
    });

    test("one no other call's end would let through is refused at once though it waits", async () => {
      const { agentId, conversationId } = await agentOf();
      await saveBudgetLimit(
        db,
        WORKSPACE,
        { kind: "agent", agentId },
        { costUsd: 0.01 },
      );
      const turn = await permitOf(agentId, conversationId, PRICED);
      const answer = await turn.call(true);
      expect(answer).toMatchObject({ outcome: "refused", by: "budget" });
      expect(answer).not.toHaveProperty("held");
      expect(await permitRow(turn.turnId)).toMatchObject({ held: null });
    });

    test("one the month's calls of unknown price refuse too is refused at once though it waits: no other call's end would let it through", async () => {
      const { agentId, conversationId } = await agentOf();
      const owner = { kind: "agent", agentId } as const;
      await saveBudgetLimit(db, WORKSPACE, owner, { costUsd: 0.1 });
      const before = await (
        await permitOf(agentId, conversationId, PRICED)
      ).call();
      const answer = usageOf(UNPRICED, 900);
      await store().settleAtomic({
        ...before.ids,
        usage: answer,
        priceFor: (row) =>
          priceSettledUsage(answer, row.requestModel, row.network),
      });
      await reserveBudgetIn(db, {
        callId: randomUUID(),
        workspaceId: WORKSPACE,
        choice: { rootKind: "key", owner },
        reserve: { costUsd: 0.09, tokens: 0 },
        unmetered: false,
      });
      const turn = await permitOf(agentId, conversationId, PRICED);
      expect(await turn.call(true)).toMatchObject({
        outcome: "refused",
        held: true,
      });
    });

    describe("in a seat of the conversation runtimes", () => {
      /** A runtime that is there and runs `turnsAtOnce`. */
      const runtimeOf = (turnsAtOnce: number) =>
        client.query(
          `INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin,
             enrolled_via, runtime_id, turns_at_once, reported_at)
           VALUES (gen_random_uuid(), $1, decode(md5($1), 'hex'), 'enrolled',
             'socket', gen_random_uuid(), $2, now())`,
          [`runtime-${randomUUID()}`, turnsAtOnce],
        );
      /** The turn is leased by a runtime: it holds a seat until its end. */
      const seat = async <T extends { turnId: string }>(turn: T) => {
        await client.query(
          `INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
             topic_id, state, take_by, take_ms, lease_id, runtime_id,
             lease_expires_at)
           VALUES ($1, gen_random_uuid(), 1, gen_random_uuid(), 'leased', now(),
             0, gen_random_uuid(), gen_random_uuid(), now() + interval '3 minutes')`,
          [turn.turnId],
        );
        return turn;
      };
      const waits = { outcome: "budget_held" };
      const refusedAtOnce = { outcome: "refused", by: "budget", held: true };

      test("one turn of an agent waits at a time: the next is refused at once as held, and waits once the first has its call", async () => {
        await runtimeOf(80);
        const { turn, turnOf, settleOther } = await heldByAnother();
        await seat(turn);
        const next = await seat(await turnOf());
        expect(await turn.call(true)).toMatchObject(waits);
        for (let asked = 0; asked < 2; asked++) {
          expect(await next.call(true)).toMatchObject(refusedAtOnce);
          // The one that waits keeps its seat however often it asks.
          expect(await turn.call(true)).toMatchObject(waits);
        }
        expect(await permitRow(next.turnId)).toMatchObject({
          refusal: "budget",
          held: true,
        });
        await settleOther();
        expect((await turn.call(true)).outcome).toBe("ok");
        expect(await next.call(true)).toMatchObject(waits);
      });

      test("one that waits no longer gives its place in the wait to the agent's next turn", async () => {
        await runtimeOf(80);
        const { turn, turnOf } = await heldByAnother();
        await seat(turn);
        const next = await seat(await turnOf());
        expect(await turn.call(true)).toMatchObject(waits);
        expect(await turn.call(false)).toMatchObject(refusedAtOnce);
        expect(await next.call(true)).toMatchObject(waits);
      });

      test("so does one refused for its turn's own number of calls", async () => {
        await runtimeOf(80);
        const { turn, turnOf } = await heldByAnother();
        await seat(turn);
        const next = await seat(await turnOf());
        expect(await turn.call(true)).toMatchObject(waits);
        await client.query(
          "UPDATE conversation_turn_permits SET calls = $1 WHERE turn_id = $2",
          [CONVERSATION_TURN_MODEL_CALL_LIMIT, turn.turnId],
        );
        expect((await turn.call(true)).outcome).toBe("turn_limited");
        expect(await next.call(true)).toMatchObject(waits);
      });

      test.each([
        ["8 turns at once: two agents' turns wait", [8], 2],
        ["two runtimes of 8: four", [8, 8], 4],
        ["3 turns at once: one", [3], 1],
        ["no runtime that says how many: one", [], 1],
      ] as const)(
        "a quarter of all the seats, and at least one, %s, and one more is refused at once until a waiting turn's lease ends",
        async (_, runtimes, room) => {
          for (const turnsAtOnce of runtimes) await runtimeOf(turnsAtOnce);
          const waiting: string[] = [];
          for (let i = 0; i < room; i++) {
            const turn = await seat((await heldByAnother()).turn);
            expect(await turn.call(true)).toMatchObject(waits);
            waiting.push(turn.turnId);
          }
          const more = await seat((await heldByAnother()).turn);
          expect(await more.call(true)).toMatchObject(refusedAtOnce);
          await client.query(
            "UPDATE conversation_turn_queue SET lease_expires_at = now() - interval '1 second' WHERE turn_id = $1",
            [waiting[0]],
          );
          expect(await more.call(true)).toMatchObject(waits);
        },
      );
    });
  });

  test("a turn's call refused where the account had already reached its line keeps no reserve cost", async () => {
    const { agentId, conversationId } = await agentOf();
    await spendBudget(agentId);
    const turn = await permitOf(agentId, conversationId, PRICED);
    expect(await turn.call()).toMatchObject({
      outcome: "refused",
      by: "budget",
    });
    const [permit] = await db
      .select({
        refusal: conversationTurnPermits.refusal,
        refusedBy: conversationTurnPermits.refusedBy,
        refusedReserveCostUsd: conversationTurnPermits.refusedReserveCostUsd,
        refusedBudgetLeftUsd: conversationTurnPermits.refusedBudgetLeftUsd,
      })
      .from(conversationTurnPermits)
      .where(eq(conversationTurnPermits.turnId, turn.turnId));
    expect(permit).toEqual({
      refusal: "budget",
      refusedBy: "budget",
      refusedReserveCostUsd: null,
      refusedBudgetLeftUsd: null,
    });
  });

  test("a turn's call its account's limit and the model's unknown price both refused keeps both: a budget refusal, the unknown price beside it", async () => {
    const { agentId, conversationId } = await agentOf();
    await spendBudget(agentId);
    const turn = await permitOf(agentId, conversationId, UNPRICED);
    expect(await turn.call()).toMatchObject({
      outcome: "refused",
      by: "budget",
    });
    const [permit] = await db
      .select({
        refusal: conversationTurnPermits.refusal,
        refusedBy: conversationTurnPermits.refusedBy,
        unknownPriceToo: conversationTurnPermits.unknownPriceToo,
        refusedReserveCostUsd: conversationTurnPermits.refusedReserveCostUsd,
      })
      .from(conversationTurnPermits)
      .where(eq(conversationTurnPermits.turnId, turn.turnId));
    // Past the line with no amount held: no cost to name.
    expect(permit).toEqual({
      refusal: "budget",
      refusedBy: "budget",
      unknownPriceToo: true,
      refusedReserveCostUsd: null,
    });
    expect(await callCount()).toBe(0);
  });

  test("a priced turn answered under a provider prefix is priced, and the account's next calls are granted", async () => {
    const { agentId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId },
      { costUsd: 5 },
    );
    const turn = await permitOf(agentId, conversationId, PRICED);
    const granted = await turn.call();
    expect(granted.outcome).toBe("ok");
    const answer = usageOf(`anthropic/${PRICED}`, 900);
    expect(
      await store().settleAtomic({
        ...granted.ids,
        usage: answer,
        priceFor: (row) =>
          priceSettledUsage(answer, row.requestModel, row.network),
      }),
      // 900 × $1 and 40 × $5 a million.
    ).toMatchObject({
      outcome: "settled",
      costUsd: 0.0011,
      pricedBy: "table",
    });
    expect((await turn.call()).outcome).toBe("ok");
    const next = await permitOf(agentId, conversationId, PRICED);
    expect((await next.call()).outcome).toBe("ok");
  });

  test("a priced turn on an account whose month holds no call of unknown price is granted as before", async () => {
    const { agentId, conversationId } = await agentOf();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId },
      { costUsd: 5 },
    );
    const turn = await permitOf(agentId, conversationId, PRICED);
    for (let n = 0; n < 3; n++) {
      expect((await turn.call()).outcome).toBe("ok");
    }
    const marks = await db
      .select({ reservePricedBy: conversationCalls.reservePricedBy })
      .from(conversationCalls);
    expect(marks.every((row) => row.reservePricedBy === "table")).toBe(true);
  });
});

describe("reserveBudgetIn asks the judgment of unknown price whatever the limit says", () => {
  // The four meetings of the account's limit and the judgment: refused when
  // either refuses, as before; asked in all four. The limit's refusal says
  // the reserve took it past its line, what the reserve was and what was left.
  const byReserve = {
    reason: "reserve",
    reserveCostUsd: 2,
    leftUsd: 1,
  } as const;
  test.each([
    [true, true, { outcome: "reserved" }],
    [true, false, { outcome: "refused", by: "unknown_price_tokens" }],
    [false, true, { outcome: "refused", limitBy: byReserve }],
    [
      false,
      false,
      {
        outcome: "refused",
        alsoBy: "unknown_price_tokens",
        limitBy: byReserve,
      },
    ],
  ] as const)(
    "limit admits %p, judgment admits %p",
    async (limitAdmits, judgmentAdmits, expected) => {
      const agentId = randomUUID();
      await saveBudgetLimit(
        db,
        WORKSPACE,
        { kind: "agent", agentId },
        { costUsd: 1 },
      );
      const asked: (string | null)[] = [];
      const result = await db.transaction((tx) =>
        reserveBudgetIn(
          tx,
          {
            callId: randomUUID(),
            workspaceId: WORKSPACE,
            choice: { rootKind: "key", owner: { kind: "agent", agentId } },
            reserve: { costUsd: limitAdmits ? 0 : 2, tokens: T },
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
        const { accountId: _, amounts, ...reasons } = result;
        expect<unknown>(reasons).toEqual(expected);
        expect(amounts).toEqual(
          limitAdmits
            ? undefined
            : { reserveUsd: 2, spentUsd: 0, heldUsd: 0, limitUsd: 1 },
        );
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

  test("answered by a model nothing prices, its tokens count, the row keeps the mark, and the next call is refused", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    const call = await issued(agentId, person(userId), PRICED);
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
    expect(await accountOf(agentId)).toMatchObject({
      spentTokens: 1_000 + SIZE.maxTokens,
      spentCostUsd: 0,
    });
    expect(await issue(agentId, person(userId), PRICED)).toMatchObject({
      outcome: "refused",
      by: "unknown_price_tokens",
    });
  });

  test("for a priced model, it is charged an amount and its tokens", async () => {
    const { agentId } = await agentOf();
    const userId = randomUUID();
    await costOnly(agentId);
    const call = await issued(agentId, person(userId), PRICED);
    const settled = await used(call, estimatedOf(PRICED));
    expect(settled).toMatchObject({ outcome: "settled", pricedBy: "table" });
    const account = await accountOf(agentId);
    expect(account?.spentCostUsd).toBeGreaterThan(0);
    expect(account?.spentTokens).toBe(1_000 + SIZE.maxTokens);
  });
});
